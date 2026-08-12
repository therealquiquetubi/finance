import { withTransaction } from '../../db/pool.js'
import { databaseDate, monthBounds, shiftMonth, todayInTimeZone } from '../../lib/dates.js'
import { budgetResidualEvents, carriedBudgetMonths, runProjection } from '../../lib/projection-engine.js'
import { parseMoney } from '../../lib/money.js'
import { readId, readText } from '../../lib/validation.js'
import { listScheduledSeries } from '../scheduled/scheduled.repository.js'
import { generateSeriesOccurrences } from '../scheduled/scheduled.service.js'
import { expectedFunding } from '../scheduled-funding/scheduled-funding.service.js'
import { listMortgages } from '../mortgages/mortgages.repository.js'
import { mortgageProjection } from '../mortgages/mortgages.service.js'
import { findProjectionScenario, listProjectionScenarios, projectionAccounts, projectionActualActivity, projectionCategories,
  projectionBudgetItems, projectionGoals, projectionProfile, projectionProjectCosts, projectionReservations,
  projectionScenariosByIds, saveProjectionProfile } from './projections.repository.js'

const HORIZONS=new Set([12,36,60,120])
function formError(message,statusCode=422){return Object.assign(new Error(message),{statusCode})}
function optionalId(value,label){return String(value??'').trim()?readId(value,label):null}
function date(value,label){if(typeof value!=='string'||!/^(\d{4})-(\d{2})-(\d{2})$/.test(value))throw formError(`Enter a valid ${label}`)
  const parsed=new Date(`${value}T00:00:00Z`);if(Number.isNaN(parsed.valueOf())||parsed.toISOString().slice(0,10)!==value)throw formError(`Enter a valid ${label}`);return value}
function rate(value,label){const match=String(value??'0').trim().match(/^(-?)(\d{1,4})(?:\.(\d{1,2}))?$/);if(!match)throw formError(`Enter a valid ${label}`)
  const points=(match[1]? -1:1)*(Number(match[2])*100+Number((match[3]??'').padEnd(2,'0')));if(points< -10000||points>100000)throw formError(`${label} must be from -100.00% through 1000.00%`);return points}

export function saveProfile(pool,{userId,input}){const values={defaultIncomeAccountId:optionalId(input.defaultIncomeAccountId,'Income account'),
  defaultExpenseAccountId:optionalId(input.defaultExpenseAccountId,'Spending account'),defaultGoalAccountId:optionalId(input.defaultGoalAccountId,'Goal account'),
  incomeGrowthBasisPoints:rate(input.incomeGrowth,'Income growth'),expenseGrowthBasisPoints:rate(input.expenseGrowth,'Expense growth')}
  return withTransaction(pool,(client)=>saveProjectionProfile(client,{userId,values}))}

export function saveScenario(pool,{userId,scenarioId=null,input}){const values={name:readText(input.name,{label:'Scenario name',maxLength:100}),
  notes:readText(input.notes,{label:'Notes',required:false,maxLength:4000}),income:input.incomeGrowth?.trim()?rate(input.incomeGrowth,'Income growth'):null,
  expense:input.expenseGrowth?.trim()?rate(input.expenseGrowth,'Expense growth'):null}
  return withTransaction(pool,async(client)=>{let id=scenarioId
    if(id){if(!await findProjectionScenario(client,userId,id,{forUpdate:true}))return null
      await client.query(`UPDATE projection_scenarios SET name=$3,notes=$4,income_growth_basis_points=$5,expense_growth_basis_points=$6,updated_at=now()
        WHERE user_id=$1 AND id=$2`,[userId,id,values.name,values.notes,values.income,values.expense])}
    else id=(await client.query(`INSERT INTO projection_scenarios(user_id,name,notes,income_growth_basis_points,expense_growth_basis_points)
      VALUES($1,$2,$3,$4,$5) RETURNING id`,[userId,values.name,values.notes,values.income,values.expense])).rows[0].id
    return id})}

export function activateScenario(pool,{userId,scenarioId}){return withTransaction(pool,async(client)=>{if(!await findProjectionScenario(client,userId,scenarioId,{forUpdate:true}))return null
  await client.query(`UPDATE projection_scenarios SET is_active=false,updated_at=now() WHERE user_id=$1`,[userId]);await client.query(`UPDATE projection_scenarios SET is_active=true,updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,scenarioId]);
  await client.query(`INSERT INTO projection_active_choices(user_id,scenario_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET scenario_id=EXCLUDED.scenario_id,decision_snapshot_id=NULL,updated_at=now()`,[userId,scenarioId]);return scenarioId})}
export function archiveScenario(pool,{userId,scenarioId}){return withTransaction(pool,async(client)=>{if(!await findProjectionScenario(client,userId,scenarioId,{forUpdate:true}))return null
  await client.query(`UPDATE projection_scenarios SET is_active=false,archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,scenarioId]);
  await client.query(`DELETE FROM projection_active_choices WHERE user_id=$1 AND scenario_id=$2`,[userId,scenarioId]);return scenarioId})}

export function addScenarioAdjustment(pool,{userId,scenarioId,input}){return withTransaction(pool,async(client)=>{if(!await findProjectionScenario(client,userId,scenarioId,{forUpdate:true}))return null
  const kind=input.kind,mode=input.mode||null,from=date(input.effectiveFrom,'effective date'),through=input.effectiveThrough?.trim()?date(input.effectiveThrough,'end date'):null
  if(through&&through<from)throw formError('End date cannot predate the effective date')
  const amount=String(input.amount??'').trim()?parseMoney(String(input.amount),{allowZero:['budget','goal'].includes(kind)}):null
  const fields={categoryId:optionalId(input.categoryId,'Category'),seriesId:optionalId(input.scheduledSeriesId,'Scheduled series'),goalId:optionalId(input.goalId,'Goal'),
    costItemId:optionalId(input.costItemId,'Cost item'),mortgageId:optionalId(input.mortgageId,'Mortgage'),mortgageScenarioId:optionalId(input.mortgageScenarioId,'Mortgage strategy'),
    accountId:optionalId(input.accountId,'Account'),destinationId:optionalId(input.destinationAccountId,'Destination account')}
  await client.query(`INSERT INTO projection_scenario_adjustments(user_id,scenario_id,kind,mode,label,effective_from,effective_through,
    amount_minor,inside_budget,category_id,scheduled_series_id,goal_id,cost_item_id,mortgage_id,mortgage_scenario_id,account_id,destination_account_id)
    VALUES($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,[userId,scenarioId,kind,mode,
      readText(input.label,{label:'Label',required:false,maxLength:200}),from,through,amount?.toString()??null,input.insideBudget==='on',fields.categoryId,fields.seriesId,
      fields.goalId,fields.costItemId,fields.mortgageId,fields.mortgageScenarioId,fields.accountId,fields.destinationId]);return scenarioId})}
export function removeScenarioAdjustment(pool,{userId,scenarioId,adjustmentId}){return withTransaction(pool,async(client)=>{if(!await findProjectionScenario(client,userId,scenarioId,{forUpdate:true}))return null
  await client.query(`DELETE FROM projection_scenario_adjustments WHERE user_id=$1 AND scenario_id=$2 AND id=$3`,[userId,scenarioId,adjustmentId]);return scenarioId})}

export function saveProjectProjection(pool,{userId,projectId,input}){const accountId=optionalId(input.defaultAccountId,'Default project account');return withTransaction(pool,async(client)=>{
  const project=(await client.query(`SELECT id FROM projects WHERE user_id=$1 AND id=$2 AND archived_at IS NULL FOR UPDATE`,[userId,projectId])).rows[0];if(!project)return null
  await client.query(`INSERT INTO project_projection_settings(user_id,project_id,default_account_id) VALUES($1,$2,$3)
    ON CONFLICT(project_id) DO UPDATE SET default_account_id=EXCLUDED.default_account_id,updated_at=now()`,[userId,projectId,accountId]);return projectId})}

export function saveCostProjection(pool,{userId,projectId,costItemId,input}){if(!['budget_covered','separate','excluded'].includes(input.classification))throw formError('Choose a projection classification')
  const categoryId=input.classification==='budget_covered'?readId(input.categoryId,'Expense category'):null
  const accountId=input.classification==='separate'?optionalId(input.accountId,'Spending account'):null
  return withTransaction(pool,async(client)=>{const item=(await client.query(`SELECT id FROM project_cost_items WHERE user_id=$1 AND project_id=$2 AND id=$3 AND archived_at IS NULL FOR UPDATE`,[userId,projectId,costItemId])).rows[0];if(!item)return null
    await client.query(`INSERT INTO project_cost_projection_settings(user_id,cost_item_id,classification,category_id,account_id) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(cost_item_id) DO UPDATE SET classification=EXCLUDED.classification,category_id=EXCLUDED.category_id,account_id=EXCLUDED.account_id,updated_at=now()`,
      [userId,costItemId,input.classification,categoryId,accountId]);return projectId})}

export function saveMortgageProjectionSource(pool,{userId,ruleVersionId,input}){if(!['tracked_account','scheduled_series','payroll_withheld','employer_funded','liability_only'].includes(input.cashSource))throw formError('Choose a mortgage cash source')
  const accountId=input.cashSource==='tracked_account'?readId(input.accountId,'Account'):null,seriesId=input.cashSource==='scheduled_series'?readId(input.scheduledSeriesId,'Scheduled series'):null
  return withTransaction(pool,async(client)=>{const version=(await client.query(`SELECT id FROM mortgage_rule_versions WHERE user_id=$1 AND id=$2 FOR UPDATE`,[userId,ruleVersionId])).rows[0];if(!version)return null
    await client.query(`INSERT INTO mortgage_rule_projection_sources(user_id,rule_version_id,cash_source,account_id,scheduled_series_id) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(rule_version_id) DO UPDATE SET cash_source=EXCLUDED.cash_source,account_id=EXCLUDED.account_id,scheduled_series_id=EXCLUDED.scheduled_series_id,updated_at=now()`,
      [userId,ruleVersionId,input.cashSource,accountId,seriesId]);return ruleVersionId})}

function applyBudgetOverrides(months,scenario,categories){for(const adjustment of scenario?.adjustments?.filter((row)=>row.kind==='budget')??[]){
  for(const month of months){if(month.month<databaseDate(adjustment.effective_from).slice(0,7)||adjustment.effective_through&&month.month>databaseDate(adjustment.effective_through).slice(0,7))continue
    const existing=month.items.find((item)=>String(item.category_id??item.categoryId)===String(adjustment.category_id));const category=categories.get(String(adjustment.category_id));
    if(existing)existing.amountMinor=BigInt(adjustment.amount_minor);else if(category)month.items.push({month:month.month,categoryId:category.id,name:category.name,kind:category.kind,amountMinor:BigInt(adjustment.amount_minor)})}}
}

function scenarioEvents(scenario,today){const events=[];for(const adjustment of scenario?.adjustments??[]){if(!['income','expense','transfer','goal_allocation','mortgage_payment'].includes(adjustment.kind))continue
  const original=databaseDate(adjustment.effective_from);const eventDate=original<today?today:original;const common={date:eventDate,layer:'planned',amountMinor:BigInt(adjustment.amount_minor),
    accountId:adjustment.account_id,destinationAccountId:adjustment.destination_account_id,label:adjustment.label??`Scenario ${adjustment.kind}`,source:'scenario',sourceId:adjustment.id}
  if(adjustment.kind==='goal_allocation')events.push({...common,kind:'fund_request',goalId:adjustment.goal_id})
  else if(adjustment.kind==='mortgage_payment')events.push({...common,kind:'mortgage_payment',mortgageEffectMinor:adjustment.amount_minor})
  else events.push({...common,kind:adjustment.kind,categoryId:adjustment.category_id})}return events}

async function mortgageEvents(database,{userId,mortgages,scenario,today,through}){const events=[],warnings=[];let opening=0n
  for(const mortgage of mortgages.filter((row)=>row.status==='active')){opening+=BigInt(mortgage.current_principal_minor)+BigInt(mortgage.current_interest_minor)+BigInt(mortgage.current_fees_minor)
    const choice=scenario?.adjustments?.find((row)=>row.kind==='mortgage_strategy'&&String(row.mortgage_id)===String(mortgage.id));let scenarioId
    if(choice?.mode==='contractual')scenarioId=null;else if(choice?.mode==='saved')scenarioId=choice.mortgage_scenario_id;else scenarioId=undefined
    const baselineProjection=await mortgageProjection(database,{userId,mortgageId:mortgage.id,scenarioId:null});if(!baselineProjection)continue
    const plannedProjection=scenarioId===null?baselineProjection:await mortgageProjection(database,{userId,mortgageId:mortgage.id,scenarioId})
    const ruleSources=(await database.query(`SELECT series.id AS series_id,version.effective_from,
      (lead(version.effective_from) OVER(PARTITION BY series.id ORDER BY version.effective_from)-1) AS effective_through,
      source.cash_source,source.account_id,source.scheduled_series_id,series.kind
      FROM mortgage_rule_series series JOIN mortgage_rule_versions version ON version.series_id=series.id
      LEFT JOIN mortgage_rule_projection_sources source ON source.rule_version_id=version.id
      WHERE series.user_id=$1 AND series.mortgage_id=$2`,[userId,mortgage.id])).rows
    const componentSources=(await database.query(`SELECT source.*,component.id FROM mortgage_scenario_components component
      LEFT JOIN mortgage_component_projection_sources source ON source.component_id=component.id
      WHERE component.user_id=$1 AND component.scenario_id=$2`,[userId,plannedProjection?.scenario?.id??null])).rows
    const sourceFor=(payment)=>{if(payment.componentId)return componentSources.find((item)=>String(item.id)===String(payment.componentId))
      return ruleSources.filter((item)=>String(item.series_id)===String(payment.ruleId)&&databaseDate(item.effective_from)<=payment.date&&
        (!item.effective_through||databaseDate(item.effective_through)>=payment.date)).at(-1)}
    const addCash=(payment,layer)=>{const source=sourceFor(payment),inferred=source?.cash_source??(payment.source==='employee'?'payroll_withheld':payment.source==='employer'?'employer_funded':null)
      if(inferred==='tracked_account')events.push({date:payment.date,layer,kind:'expense',amountMinor:payment.amountMinor,
        accountId:source.account_id,label:`${mortgage.name} payment`,source:'mortgage_cash',sourceId:`${mortgage.id}:${payment.date}:${payment.ruleId??payment.componentId}`})
      else if(!inferred&&['voluntary','scenario'].includes(payment.source))warnings.push({code:'mortgage_cash_unconfigured',label:`${mortgage.name} ${payment.source} payment`,date:payment.date})
      return {source,inferred}}
    const baselinePayments=baselineProjection.events.filter((item)=>item.date>=today&&item.date<=through)
    for(const payment of baselinePayments)addCash(payment,'committed')
    for(const payment of (plannedProjection?.events??[]).filter((item)=>item.componentId&&item.date>=today&&item.date<=through))addCash(payment,'planned')
    if(plannedProjection?.scenario?.disable_baseline_voluntary){for(const payment of baselinePayments.filter((item)=>item.source==='voluntary')){
      const {source,inferred}=sourceFor(payment)?{source:sourceFor(payment),inferred:sourceFor(payment).cash_source}:{source:null,inferred:null}
      if(inferred==='tracked_account')events.push({date:payment.date,layer:'planned',kind:'income',amountMinor:payment.amountMinor,accountId:source.account_id,
        label:`${mortgage.name} strategy removes baseline payment`,source:'mortgage_cash_reversal'})}}
    const reductions=(projection)=>{const result=new Map();let prior=BigInt(mortgage.current_principal_minor)+BigInt(mortgage.current_interest_minor)+BigInt(mortgage.current_fees_minor)
      for(const row of projection.result.rows){if(row.closeDate<today)continue;if(row.closeDate>through)break;const closing=BigInt(row.principalMinor)+BigInt(row.accruedInterestMinor)+BigInt(row.accruedFeesMinor)
        result.set(row.closeDate,prior-closing);prior=closing}return result}
    const committedReductions=reductions(baselineProjection),plannedReductions=reductions(plannedProjection??baselineProjection)
    for(const [dateValue,reduction] of committedReductions)events.push({date:dateValue,layer:'committed',kind:'mortgage_payment',amountMinor:0n,
      mortgageEffectMinor:reduction,label:`${mortgage.name} balance change`,source:'mortgage',sourceId:mortgage.id})
    for(const [dateValue,reduction] of plannedReductions){const delta=reduction-(committedReductions.get(dateValue)??0n);if(delta)events.push({date:dateValue,layer:'planned',kind:'mortgage_payment',amountMinor:0n,
      mortgageEffectMinor:delta,label:`${mortgage.name} strategy difference`,source:'mortgage_strategy',sourceId:mortgage.id})}
    if(baselineProjection.result.warning)warnings.push({code:`mortgage_${baselineProjection.result.warning}`,label:mortgage.name})
    if(plannedProjection?.result.warning&&plannedProjection.result.warning!==baselineProjection.result.warning)warnings.push({code:`mortgage_${plannedProjection.result.warning}`,label:mortgage.name})
  }
  return {events,warnings,opening}}

async function buildOne(database,{userId,today,months,profile,accounts,budgetItems,categories:categoryRows,actual,series,occurrences,reservations,goals,projects,mortgages,scenario}){
  const through=monthBounds(shiftMonth(today.slice(0,7),months-1)).through;const categories=new Map(categoryRows.filter((item)=>!item.archived_at).map((item)=>[String(item.id),item]))
  const incomeGrowth=scenario?.income_growth_basis_points??profile?.income_growth_basis_points??0,expenseGrowth=scenario?.expense_growth_basis_points??profile?.expense_growth_basis_points??0
  const budgetMonths=carriedBudgetMonths({fromMonth:today.slice(0,7),months,budgetItems:budgetItems.map((item)=>({...item,amountMinor:item.planned_minor})),
    incomeGrowthBasisPoints:incomeGrowth,expenseGrowthBasisPoints:expenseGrowth});applyBudgetOverrides(budgetMonths,scenario,categories)
  const scheduleOverrides=scenario?.adjustments?.filter((row)=>row.kind==='scheduled')??[];const activity=actual.map((item)=>({month:item.month,categoryId:item.category_id,amountMinor:item.amount_minor}));const events=[]
  for(const occurrence of occurrences){let amount=BigInt(occurrence.version.amount_minor);const override=scheduleOverrides.filter((row)=>String(row.scheduled_series_id)===String(occurrence.seriesId)&&
      databaseDate(row.effective_from)<=occurrence.date&&(!row.effective_through||databaseDate(row.effective_through)>=occurrence.date)).at(-1);if(override?.mode==='exclude')continue;if(override?.mode==='replace')amount=BigInt(override.amount_minor)
    const dateValue=occurrence.date<today?today:occurrence.date;const version=occurrence.version;events.push({date:dateValue,layer:'committed',kind:version.kind,amountMinor:amount,
      accountId:version.account_id,destinationAccountId:version.destination_account_id,label:occurrence.series.name,source:'scheduled',sourceId:`${occurrence.seriesId}:${occurrence.date}`})
    if(['income','expense'].includes(version.kind)){const original=BigInt(version.amount_minor);let remaining=amount;version.splits.forEach((split,index)=>{const share=index===version.splits.length-1?remaining:original?BigInt(split.amount_minor)*amount/original:0n;remaining-=share
      activity.push({month:occurrence.date.slice(0,7),categoryId:split.category_id,amountMinor:share})})}}
  for(const adjustment of scenario?.adjustments?.filter((row)=>row.inside_budget&&['income','expense'].includes(row.kind))??[])
    activity.push({month:databaseDate(adjustment.effective_from).slice(0,7),categoryId:adjustment.category_id,amountMinor:adjustment.amount_minor})
  events.push(...budgetResidualEvents({today,budgetMonths,activity,defaultIncomeAccountId:profile?.default_income_account_id,
    defaultExpenseAccountId:profile?.default_expense_account_id}))
  const goalOverrides=scenario?.adjustments?.filter((row)=>row.kind==='goal')??[]
  for(const goal of goals){for(let offset=0;offset<months;offset+=1){const month=shiftMonth(today.slice(0,7),offset),close=monthBounds(month).through
      const override=goalOverrides.filter((row)=>String(row.goal_id)===String(goal.id)&&databaseDate(row.effective_from)<=close&&(!row.effective_through||databaseDate(row.effective_through)>=close)).at(-1)
      const amount=BigInt(override?.amount_minor??goal.planned_monthly_minor??0);if(amount>0n)events.push({date:close,layer:'planned',kind:'fund_request',amountMinor:amount,
        accountId:override?.account_id??profile?.default_goal_account_id,label:`${goal.name} contribution`,goalId:goal.id,targetMinor:goal.target_minor,priority:goal.priority,fundOrder:1,source:'goal'})}}
  const projectOverrides=scenario?.adjustments?.filter((row)=>row.kind==='project_cost')??[]
  const warnings=[];for(const item of projects){const override=projectOverrides.filter((row)=>String(row.cost_item_id)===String(item.id)).at(-1);const classification=override?.mode??item.classification
    const plannedDate=override?.effective_from?databaseDate(override.effective_from):(item.planned_date&&databaseDate(item.planned_date));if(item.scheduled||classification==='budget_covered'||classification==='excluded')continue
    if(!classification||!plannedDate){warnings.push({code:!classification?'unclassified_project_cost':'undated_project_cost',label:`${item.project_name}: ${item.name}`});continue}
    const amount=BigInt(override?.amount_minor??item.estimated_minor??0);if(classification==='separate'&&amount>0n)events.push({date:plannedDate<today?today:plannedDate,layer:'planned',kind:'expense',amountMinor:amount,
      accountId:override?.account_id??item.account_id??profile?.default_expense_account_id,label:`${item.project_name}: ${item.name}`,source:'project',sourceId:item.id})}
  events.push(...scenarioEvents(scenario,today))
  const funding=await expectedFunding(database,{userId,seriesList:series,from:today,through});for(const injection of funding){const occurrence=occurrences.find((item)=>String(item.seriesId)===String(injection.seriesId)&&item.date===injection.date)
    const override=scheduleOverrides.filter((row)=>String(row.scheduled_series_id)===String(injection.seriesId)&&databaseDate(row.effective_from)<=injection.date&&(!row.effective_through||databaseDate(row.effective_through)>=injection.date)).at(-1);if(override?.mode==='exclude')continue
    const amount=override?.mode==='replace'?BigInt(injection.amountMinor)*BigInt(override.amount_minor)/BigInt(occurrence?.version.amount_minor??override.amount_minor):BigInt(injection.amountMinor)
    const goal=goals.find((item)=>String(item.fund_id)===String(injection.fundId));events.push({date:injection.date,layer:'planned',kind:'fund_request',amountMinor:amount,
      accountId:occurrence?.version.account_id??profile?.default_goal_account_id,label:`${injection.seriesName} earmark for ${injection.fundName}`,
      goalId:goal?.id,targetMinor:goal?.target_minor,priority:goal?.priority,fundOrder:0,source:'expected_funding',sourceId:`${injection.seriesId}:${injection.date}`})}
  const mortgage=await mortgageEvents(database,{userId,mortgages,scenario,today,through});events.push(...mortgage.events);warnings.push(...mortgage.warnings)
  const result=runProjection({today,months,accounts,openingMortgageMinor:mortgage.opening,openingReservations:reservations,events});result.warnings=warnings
  result.goals=goals.map((goal)=>{const intended=result.planned.rows.find((row)=>(row.goalIntent.get(String(goal.id))??0n)>=BigInt(goal.target_minor));const feasible=result.planned.rows.find((row)=>(row.goalFeasible.get(String(goal.id))??0n)>=BigInt(goal.target_minor))
    return {id:goal.id,name:goal.name,intendedEta:intended?monthBounds(intended.month).through:null,feasibleEta:feasible?monthBounds(feasible.month).through:null}})
  return result}

export async function portfolioProjection(database,{userId,timeZone,horizon=12,scenarioIds=[],scenarioObjects=[]}){const months=Number(horizon);if(!HORIZONS.has(months))throw formError('Choose a 12-month, 3-year, 5-year, or 10-year horizon')
  if(scenarioIds.length>3||scenarioObjects.length>5)throw formError('Compare at most five planning branches');const today=todayInTimeZone(timeZone),through=monthBounds(shiftMonth(today.slice(0,7),months-1)).through
  const [profile,rawAccounts,budgetItems,categories,actual,series,reservations,goals,projects,mortgages,scenarios,availableScenarios]=await Promise.all([
    projectionProfile(database,userId),projectionAccounts(database,userId,today),projectionBudgetItems(database,userId,through),projectionCategories(database,userId),
    projectionActualActivity(database,userId,monthBounds(today.slice(0,7)).from,today),listScheduledSeries(database,userId),projectionReservations(database,userId),
    projectionGoals(database,userId),projectionProjectCosts(database,userId),listMortgages(database,userId),projectionScenariosByIds(database,userId,scenarioIds),listProjectionScenarios(database,userId)])
  const occurrences=(await generateSeriesOccurrences(database,{userId,seriesList:series,from:today,through,maxMonths:120,maxOccurrences:25000})).filter((item)=>item.state==='unresolved')
  const accounts=rawAccounts.map((row)=>({id:row.id,name:row.name,type:row.type,accountClass:row.account_class,balanceMinor:row.balance_minor,liquid:['checking','savings','cash'].includes(row.type)}))
  const common={userId,today,months,profile,accounts,budgetItems,categories,actual,series,occurrences,reservations:reservations.map((row)=>({accountId:row.account_id,amountMinor:row.amount_minor,goalId:row.goal_id})),goals,projects,mortgages}
  const baseline=await buildOne(database,{...common,scenario:null});const comparisons=[];for(const scenario of [...scenarios,...scenarioObjects])comparisons.push({scenario,result:await buildOne(database,{...common,scenario})})
  return {today,months,through,profile,accounts,baseline,comparisons,availableScenarios}
}
