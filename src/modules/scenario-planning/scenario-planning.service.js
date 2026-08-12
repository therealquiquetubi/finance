import {createHash,randomBytes} from 'node:crypto'
import {withTransaction} from '../../db/pool.js'
import {databaseDate,todayInTimeZone} from '../../lib/dates.js'
import {parseMoney} from '../../lib/money.js'
import {deterministicUnit,sampleUncertainInput,summarizeSimulation} from '../../lib/scenario-simulation.js'
import {readId,readText} from '../../lib/validation.js'
import {portfolioProjection} from '../projections/projections.service.js'
import {findProjectionScenario} from '../projections/projections.repository.js'
import {findScenarioFamily} from './scenario-planning.repository.js'

const HORIZONS=new Set([12,36,60,120]),TEMPLATES=new Set(['job_loss','bonus_delay','emergency_expense','inflation_pressure','rate_increase'])
const error=(message,statusCode=422)=>Object.assign(new Error(message),{statusCode})
const seed=()=>randomBytes(6).readUIntBE(0,6)
const percent=(value,label)=>{const match=String(value??'').trim().match(/^(100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)$/);if(!match)throw error(`Enter a valid ${label}`);return Math.round(Number(value)*100)}
const id=(value,label)=>readId(value,label)
const money=(value,label,{zero=true,negative=false}={})=>{try{return parseMoney(String(value),{allowZero:zero,allowNegative:negative})}catch{throw error(`Enter a valid ${label}`)}}
const bigintJson=(_key,value)=>typeof value==='bigint'?value.toString():value

async function createLayer(client,{userId,revisionId,kind,name,parentId=null,probability=null,position=0,source=null}){
  const internal=`family-${revisionId}-${kind}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const scenario=(await client.query(`INSERT INTO projection_scenarios(user_id,name,notes,income_growth_basis_points,expense_growth_basis_points,scope)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[userId,internal,source?.notes??null,source?.income_growth_basis_points??null,source?.expense_growth_basis_points??null,`family_${kind}`])).rows[0]
  if(source)await client.query(`INSERT INTO projection_scenario_adjustments(user_id,scenario_id,kind,mode,label,effective_from,effective_through,amount_minor,inside_budget,
    category_id,scheduled_series_id,goal_id,cost_item_id,mortgage_id,mortgage_scenario_id,account_id,destination_account_id)
    SELECT user_id,$3,kind,mode,label,effective_from,effective_through,amount_minor,inside_budget,category_id,scheduled_series_id,goal_id,cost_item_id,mortgage_id,mortgage_scenario_id,account_id,destination_account_id
    FROM projection_scenario_adjustments WHERE user_id=$1 AND scenario_id=$2`,[userId,source.id,scenario.id])
  return (await client.query(`INSERT INTO scenario_nodes(user_id,revision_id,parent_id,projection_scenario_id,kind,name,notes,probability_basis_points,position)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[userId,revisionId,parentId,scenario.id,kind,name,source?.notes??null,probability,position])).rows[0].id
}

export function createScenarioFamily(pool,{userId,input}){const name=readText(input.name,{label:'Family name',maxLength:100}),notes=readText(input.notes,{label:'Notes',required:false,maxLength:4000})
  const horizon=Number(input.horizon??36),runs=Number(input.simulationRuns??1000);if(!HORIZONS.has(horizon))throw error('Choose a supported horizon');if(!Number.isInteger(runs)||runs<250||runs>5000)throw error('Simulation runs must be from 250 through 5000')
  return withTransaction(pool,async(client)=>{const family=(await client.query(`INSERT INTO scenario_families(user_id,name,notes) VALUES($1,$2,$3) RETURNING id`,[userId,name,notes])).rows[0]
    const revision=(await client.query(`INSERT INTO scenario_family_revisions(user_id,family_id,revision_number,horizon_months,simulation_runs,seed) VALUES($1,$2,1,$3,$4,$5) RETURNING id`,[userId,family.id,horizon,runs,seed()])).rows[0]
    await createLayer(client,{userId,revisionId:revision.id,kind:'shared',name:'Shared assumptions'})
    await client.query(`INSERT INTO scenario_criteria(user_id,revision_id,name,metric,criterion_type,direction,threshold_minor,required_probability_basis_points)
      VALUES($1,$2,'Keep free cash nonnegative','minimum_free_cash','guardrail','higher',0,9000)`,[userId,revision.id])
    await client.query(`INSERT INTO scenario_criteria(user_id,revision_id,name,metric,criterion_type,direction,unacceptable_minor,ideal_minor,weight_basis_points) VALUES
      ($1,$2,'Cash safety','minimum_free_cash','preference','higher',0,10000000,2500),
      ($1,$2,'Ending net worth','ending_net_worth','preference','higher',0,100000000,2500),
      ($1,$2,'Debt reduction','ending_debt','preference','lower',100000000,0,2500),
      ($1,$2,'Goal funding','goal_funding','preference','higher',0,10000000,2500)`,[userId,revision.id])
    return family.id})}

export function addDecisionBranch(pool,{userId,familyId,input,sourceScenarioId=null}){const name=readText(input.name,{label:'Branch name',maxLength:100})
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;if(family.revision.status!=='draft')throw error('Create a revision before editing this decision')
    if(family.nodes.filter((row)=>row.kind==='decision').length>=5)throw error('A family can compare at most five decision branches')
    let source=null;if(sourceScenarioId){source=await findProjectionScenario(client,userId,sourceScenarioId);if(!source||source.scope!=='standalone')throw error('Choose an available standalone scenario')}
    return createLayer(client,{userId,revisionId:family.revision.id,kind:'decision',name,parentId:null,source,position:family.nodes.filter((row)=>row.kind==='decision').length})})}

export function addOutcome(pool,{userId,familyId,branchId,input}){const name=readText(input.name,{label:'Outcome name',maxLength:100}),probability=percent(input.probability,'probability')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;const branch=family.nodes.find((row)=>String(row.id)===String(branchId)&&row.kind==='decision');if(!branch)throw error('Decision branch not found',404)
    if(family.nodes.filter((row)=>String(row.parent_id)===String(branch.id)&&row.kind==='outcome').length>=5)throw error('A decision can have at most five chance outcomes')
    return createLayer(client,{userId,revisionId:family.revision.id,kind:'outcome',name,parentId:branch.id,probability,position:family.nodes.filter((row)=>String(row.parent_id)===String(branch.id)).length})})}

export function addRiskFactor(pool,{userId,familyId,input}){const name=readText(input.name,{label:'Risk factor name',maxLength:100}),description=readText(input.description,{label:'Description',required:false,maxLength:1000}),template=input.templateKey||null
  if(template&&!TEMPLATES.has(template))throw error('Choose a valid stress template')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null
    await client.query(`INSERT INTO scenario_risk_factors(user_id,revision_id,name,description,template_key) VALUES($1,$2,$3,$4,$5)`,[userId,family.revision.id,name,description,template]);return familyId})}

export function addUncertainInput(pool,{userId,familyId,input}){const valueType=input.valueType,targetField=input.targetField
  if(!['money','date','basis_points','duration_days'].includes(valueType))throw error('Choose an uncertainty value type')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null
    const node=family.nodes.find((row)=>String(row.id)===String(input.nodeId));if(!node)throw error('Choose a scenario layer')
    const adjustmentId=targetField==='income_growth'||targetField==='expense_growth'?null:id(input.adjustmentId,'Adjustment')
    if(adjustmentId&&!node.adjustments.some((row)=>String(row.id)===String(adjustmentId)))throw error('Choose an adjustment from this layer')
    const factorId=String(input.riskFactorId??'').trim()?id(input.riskFactorId,'Risk factor'):null
    const probability=percent(input.occurrenceProbability??'100','occurrence probability'),direction=input.direction==='opposite'?'opposite':'with'
    const label=readText(input.label,{label:'Uncertainty label',maxLength:200});let numeric=[null,null,null],dates=[null,null,null]
    if(valueType==='date'){dates=[input.lowValue,input.expectedValue,input.highValue];if(!dates.every((v)=>/^\d{4}-\d{2}-\d{2}$/.test(v))||!(dates[0]<=dates[1]&&dates[1]<=dates[2]))throw error('Date ranges must be ordered')}
    else {numeric=valueType==='money'?[money(input.lowValue,'low value'),money(input.expectedValue,'expected value'),money(input.highValue,'high value')]:[BigInt(input.lowValue),BigInt(input.expectedValue),BigInt(input.highValue)];if(!(numeric[0]<=numeric[1]&&numeric[1]<=numeric[2]))throw error('Ranges must be ordered')}
    await client.query(`INSERT INTO scenario_uncertain_inputs(user_id,revision_id,node_id,adjustment_id,risk_factor_id,label,target_field,value_type,direction,occurrence_probability_basis_points,
      low_numeric,expected_numeric,high_numeric,low_date,expected_date,high_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::date,$15::date,$16::date)`,
      [userId,family.revision.id,node.id,adjustmentId,factorId,label,targetField,valueType,direction,probability,...numeric.map((v)=>v?.toString()??null),...dates]);return familyId})}

export function reviewScorecard(pool,{userId,familyId}){return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null
  await client.query(`UPDATE scenario_family_revisions SET scorecard_reviewed_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2 AND status='draft'`,[userId,family.revision.id]);return familyId})}

export function updateFamilyDraft(pool,{userId,familyId,input}){const horizon=Number(input.horizon),runs=Number(input.simulationRuns);if(!HORIZONS.has(horizon))throw error('Choose a supported horizon');if(!Number.isInteger(runs)||runs<250||runs>5000)throw error('Simulation runs must be from 250 through 5000')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;if(family.revision.status!=='draft')throw error('Create a revision before changing configuration')
    await client.query(`UPDATE scenario_family_revisions SET horizon_months=$3,simulation_runs=$4,scorecard_reviewed_at=NULL,updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,family.revision.id,horizon,runs]);return familyId})}

export function updateCriterion(pool,{userId,familyId,criterionId,input}){return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null
  const criterion=family.criteria.find((row)=>String(row.id)===String(criterionId));if(!criterion)throw error('Criterion not found',404)
  const name=readText(input.name,{label:'Criterion name',maxLength:100});if(criterion.criterion_type==='guardrail')await client.query(`UPDATE scenario_criteria SET name=$4,threshold_minor=$5,required_probability_basis_points=$6,updated_at=now() WHERE user_id=$1 AND revision_id=$2 AND id=$3`,[userId,family.revision.id,criterionId,name,money(input.threshold,'threshold',{negative:true}).toString(),percent(input.requiredProbability,'required probability')])
  else await client.query(`UPDATE scenario_criteria SET name=$4,unacceptable_minor=$5,ideal_minor=$6,weight_basis_points=$7,updated_at=now() WHERE user_id=$1 AND revision_id=$2 AND id=$3`,[userId,family.revision.id,criterionId,name,money(input.unacceptable,'unacceptable value',{negative:true}).toString(),money(input.ideal,'ideal value',{negative:true}).toString(),percent(input.weight,'weight')])
  await client.query(`UPDATE scenario_family_revisions SET scorecard_reviewed_at=NULL,updated_at=now() WHERE id=$1`,[family.revision.id]);return familyId})}

export function addCriterion(pool,{userId,familyId,input}){const name=readText(input.name,{label:'Criterion name',maxLength:100}),type=input.criterionType,direction=input.direction
  const metrics=new Set(['minimum_cash','minimum_free_cash','ending_net_worth','ending_debt','ending_savings','goal_funding']);if(!metrics.has(input.metric)||!['guardrail','preference'].includes(type)||!['higher','lower'].includes(direction))throw error('Choose a valid criterion shape')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null
    if(type==='guardrail')await client.query(`INSERT INTO scenario_criteria(user_id,revision_id,name,metric,criterion_type,direction,threshold_minor,required_probability_basis_points) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[userId,family.revision.id,name,input.metric,type,direction,money(input.threshold,'threshold',{negative:true}).toString(),percent(input.requiredProbability,'required probability')])
    else await client.query(`INSERT INTO scenario_criteria(user_id,revision_id,name,metric,criterion_type,direction,unacceptable_minor,ideal_minor,weight_basis_points) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[userId,family.revision.id,name,input.metric,type,direction,money(input.unacceptable,'unacceptable value',{negative:true}).toString(),money(input.ideal,'ideal value',{negative:true}).toString(),percent(input.weight,'weight')])
    await client.query(`UPDATE scenario_family_revisions SET scorecard_reviewed_at=NULL,updated_at=now() WHERE id=$1`,[family.revision.id]);return familyId})}

export function removePlanningResource(pool,{userId,familyId,kind,resourceId}){const tables={factor:'scenario_risk_factors',input:'scenario_uncertain_inputs'};if(!tables[kind])throw error('Unsupported resource')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;await client.query(`DELETE FROM ${tables[kind]} WHERE user_id=$1 AND revision_id=$2 AND id=$3`,[userId,family.revision.id,resourceId]);return familyId})}

export function archiveNode(pool,{userId,familyId,nodeId}){return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;const node=family.nodes.find((row)=>String(row.id)===String(nodeId)&&row.kind!=='shared');if(!node)throw error('Scenario node not found',404)
  await client.query(`UPDATE scenario_nodes SET archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,nodeId]);if(node.kind==='decision')await client.query(`UPDATE scenario_nodes SET archived_at=now(),updated_at=now() WHERE user_id=$1 AND parent_id=$2`,[userId,nodeId]);return familyId})}

export function createFamilyRevision(pool,{userId,familyId}){return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;if(family.revision.status!=='decided')throw error('Finish the current draft before creating a revision')
  const next=(await client.query(`INSERT INTO scenario_family_revisions(user_id,family_id,revision_number,horizon_months,simulation_runs,seed)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[userId,familyId,family.revision.revision_number+1,family.revision.horizon_months,family.revision.simulation_runs,family.revision.seed])).rows[0]
  const nodeMap=new Map(),factorMap=new Map(),adjustmentMap=new Map()
  for(const old of family.nodes){const parentId=old.parent_id?nodeMap.get(String(old.parent_id)):null;const nodeId=await createLayer(client,{userId,revisionId:next.id,kind:old.kind,name:old.name,parentId,probability:old.probability_basis_points,position:old.position,source:{id:old.projection_scenario_id,notes:old.scenario_notes,income_growth_basis_points:old.income_growth_basis_points,expense_growth_basis_points:old.expense_growth_basis_points}});nodeMap.set(String(old.id),nodeId)
    const fresh=(await client.query(`SELECT projection_scenario_id FROM scenario_nodes WHERE id=$1`,[nodeId])).rows[0];const newAdjustments=(await client.query(`SELECT id FROM projection_scenario_adjustments WHERE scenario_id=$1 ORDER BY effective_from,id`,[fresh.projection_scenario_id])).rows
    old.adjustments.forEach((adjustment,index)=>adjustmentMap.set(String(adjustment.id),newAdjustments[index]?.id))}
  for(const factor of family.factors){const fresh=(await client.query(`INSERT INTO scenario_risk_factors(user_id,revision_id,name,description,template_key) VALUES($1,$2,$3,$4,$5) RETURNING id`,[userId,next.id,factor.name,factor.description,factor.template_key])).rows[0];factorMap.set(String(factor.id),fresh.id)}
  await client.query(`INSERT INTO scenario_criteria(user_id,revision_id,name,metric,criterion_type,direction,threshold_minor,unacceptable_minor,ideal_minor,required_probability_basis_points,weight_basis_points)
    SELECT user_id,$2,name,metric,criterion_type,direction,threshold_minor,unacceptable_minor,ideal_minor,required_probability_basis_points,weight_basis_points FROM scenario_criteria WHERE user_id=$1 AND revision_id=$3`,[userId,next.id,family.revision.id])
  for(const input of family.inputs)await client.query(`INSERT INTO scenario_uncertain_inputs(user_id,revision_id,node_id,adjustment_id,risk_factor_id,label,target_field,value_type,direction,occurrence_probability_basis_points,low_numeric,expected_numeric,high_numeric,low_date,expected_date,high_date)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,[userId,next.id,nodeMap.get(String(input.node_id)),input.adjustment_id?adjustmentMap.get(String(input.adjustment_id)):null,input.risk_factor_id?factorMap.get(String(input.risk_factor_id)):null,input.label,input.target_field,input.value_type,input.direction,input.occurrence_probability_basis_points,input.low_numeric,input.expected_numeric,input.high_numeric,input.low_date,input.expected_date,input.high_date])
  return next.id})}

function compose(nodes){const adjustments=[];let income=null,expense=null
  for(const node of nodes){if(node.income_growth_basis_points!==null)income=node.income_growth_basis_points;if(node.expense_growth_basis_points!==null)expense=node.expense_growth_basis_points;adjustments.push(...node.adjustments)}
  return {id:nodes.map((row)=>row.id).join('-'),name:nodes.at(-1).name,income_growth_basis_points:income,expense_growth_basis_points:expense,adjustments}
}
function criteriaForEngine(rows){return rows.map((row)=>({id:row.id,name:row.name,metric:row.metric,criterionType:row.criterion_type,direction:row.direction,threshold:row.threshold_minor,
  unacceptable:row.unacceptable_minor,ideal:row.ideal_minor,requiredProbabilityBasisPoints:row.required_probability_basis_points,weightBasisPoints:row.weight_basis_points}))}
function applyEffect(result,kind,delta,from){for(const row of result){if(from&&row.month<from)continue
  if(kind==='income'){row.cashMinor+=delta;row.freeCashMinor+=delta;row.netWorthMinor+=delta}
  else if(kind==='expense'){row.cashMinor-=delta;row.freeCashMinor-=delta;row.netWorthMinor-=delta}
  else if(kind==='goal_allocation'||kind==='fund_request'){row.freeCashMinor-=delta;row.feasibleReservedMinor+=delta}
  else if(kind==='mortgage_payment'){row.cashMinor-=delta;row.freeCashMinor-=delta;row.liabilitiesMinor-=delta}}}
function applyInputs(rows,events,inputs,sampled){const result=rows.map((row)=>({...row}));for(let index=0;index<inputs.length;index++){const input=inputs[index],value=sampled[index]
    if(input.target_field==='amount'){
      const base=BigInt(input.adjustment_amount_minor??input.expected_numeric),replacement=value===null?0n:BigInt(value)
      if(input.adjustment_kind==='scheduled'){const matching=events.filter((event)=>['scheduled','expected_funding'].includes(event.source)&&String(event.sourceId??'').startsWith(`${input.scheduled_series_id}:`))
        for(const event of matching){const eventBase=BigInt(event.amountMinor),delta=event.source==='expected_funding'?(base?eventBase*(replacement-base)/base:0n):replacement-base;applyEffect(result,event.kind,delta,event.date.slice(0,7))}}
      else applyEffect(result,input.adjustment_kind,replacement-base,databaseDate(input.effective_from)?.slice(0,7))
    }else if(['effective_from','effective_through'].includes(input.target_field)&&input.adjustment_amount_minor!==null){const baseDate=databaseDate(input.effective_from),amount=BigInt(input.adjustment_amount_minor)
      applyEffect(result,input.adjustment_kind,-amount,baseDate.slice(0,7));if(value)applyEffect(result,input.adjustment_kind,amount,String(value).slice(0,7))}
  }return result}

export async function evaluateFamily(database,{userId,familyId,timeZone}){const family=await findScenarioFamily(database,userId,familyId);if(!family)return null
  const shared=family.nodes.find((row)=>row.kind==='shared'),decisions=family.nodes.filter((row)=>row.kind==='decision');if(!decisions.length)throw error('Add at least one decision branch')
  const weightTotal=family.criteria.filter((row)=>row.criterion_type==='preference').reduce((sum,row)=>sum+Number(row.weight_basis_points),0);if(weightTotal!==10000)throw error('Preference weights must total 100%')
  const work=family.revision.simulation_runs*decisions.length*family.revision.horizon_months;if(work>600000)throw error('This evaluation is too large; reduce runs, branches, or horizon')
  const definitions=[];for(const decision of decisions){const outcomes=family.nodes.filter((row)=>row.kind==='outcome'&&String(row.parent_id)===String(decision.id));if(outcomes.length&&(outcomes.length<2||outcomes.reduce((sum,row)=>sum+row.probability_basis_points,0)!==10000))throw error(`${decision.name} needs two through five outcomes totaling 100%`)
    definitions.push({decision,outcomes,base:compose([shared,decision]),outcomeScenarios:outcomes.map((outcome)=>({node:outcome,scenario:compose([shared,decision,outcome])}))})}
  const scenarioObjects=definitions.flatMap((item)=>item.outcomes.length?item.outcomeScenarios.map((row)=>row.scenario):[item.base])
  const portfolio=await portfolioProjection(database,{userId,timeZone,horizon:family.revision.horizon_months,scenarioObjects})
  let cursor=0;const results=[];for(const definition of definitions){const variants=definition.outcomes.length?definition.outcomeScenarios.map((row)=>({node:row.node,run:portfolio.comparisons[cursor++].result})):[{node:null,run:portfolio.comparisons[cursor++].result}]
    const runRows=[];for(let runIndex=0;runIndex<family.revision.simulation_runs;runIndex++){let variant=variants[0];if(definition.outcomes.length){const draw=deterministicUnit(family.revision.seed,'outcome',definition.decision.id,runIndex)*10000;let cumulative=0;variant=variants.find((item)=>{cumulative+=item.node.probability_basis_points;return draw<cumulative})??variants.at(-1)}
      const nodeIds=new Set([shared.id,definition.decision.id,variant.node?.id].filter(Boolean).map(String)),inputs=family.inputs.filter((row)=>nodeIds.has(String(row.node_id))),factors=new Map()
      const sampled=inputs.map((input)=>sampleUncertainInput({id:input.id,valueType:input.value_type,lowNumeric:input.low_numeric,expectedNumeric:input.expected_numeric,highNumeric:input.high_numeric,
        lowDate:databaseDate(input.low_date),expectedDate:databaseDate(input.expected_date),highDate:databaseDate(input.high_date),riskFactorId:input.risk_factor_id,direction:input.direction,
        occurrenceProbabilityBasisPoints:input.occurrence_probability_basis_points},{seed:family.revision.seed,runIndex,factorUnits:factors}))
      runRows.push(applyInputs(variant.run.planned.rows,variant.run.planned.events,inputs,sampled))}
    results.push({branch:definition.decision,summary:summarizeSimulation(runRows,criteriaForEngine(family.criteria))})}
  return {family,baseline:portfolio.baseline,results,asOf:todayInTimeZone(timeZone)}
}

export async function decideFamily(pool,{userId,familyId,timeZone,input}){const evaluation=await evaluateFamily(pool,{userId,familyId,timeZone});const chosen=evaluation.results.find((row)=>String(row.branch.id)===String(input.branchId));if(!chosen)throw error('Choose a decision branch')
  const rationale=readText(input.rationale,{label:'Decision rationale',maxLength:4000}),manifest={family:evaluation.family.name,revision:evaluation.family.revision.revision_number,nodes:evaluation.family.nodes,factors:evaluation.family.factors,inputs:evaluation.family.inputs,criteria:evaluation.family.criteria}
  const summary=chosen.summary,payload=JSON.stringify({manifest,summary},bigintJson),hash=createHash('sha256').update(payload).digest('hex')
  return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family)return null;if(family.revision.status!=='draft')throw error('This revision is already decided')
    const snapshot=(await client.query(`INSERT INTO scenario_decision_snapshots(user_id,family_id,revision_id,chosen_node_id,rationale,as_of_date,horizon_months,simulation_runs,seed,payload_hash,input_manifest,result_summary)
      VALUES($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11::jsonb,$12::jsonb) RETURNING id`,[userId,familyId,family.revision.id,chosen.branch.id,rationale,evaluation.asOf,family.revision.horizon_months,family.revision.simulation_runs,family.revision.seed,hash,JSON.stringify(manifest,bigintJson),JSON.stringify(summary,bigintJson)])).rows[0]
    await client.query(`UPDATE scenario_family_revisions SET status='decided',decided_at=now(),updated_at=now() WHERE id=$1`,[family.revision.id])
    if(input.activate==='on'){await client.query(`UPDATE projection_scenarios SET is_active=false WHERE user_id=$1`,[userId]);await client.query(`INSERT INTO projection_active_choices(user_id,decision_snapshot_id) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET scenario_id=NULL,decision_snapshot_id=EXCLUDED.decision_snapshot_id,updated_at=now()`,[userId,snapshot.id])}
    return snapshot.id})}

export function activateDecision(pool,{userId,familyId}){return withTransaction(pool,async(client)=>{const family=await findScenarioFamily(client,userId,familyId,{forUpdate:true});if(!family?.snapshot)return null
  await client.query(`UPDATE projection_scenarios SET is_active=false WHERE user_id=$1`,[userId]);await client.query(`INSERT INTO projection_active_choices(user_id,decision_snapshot_id) VALUES($1,$2)
    ON CONFLICT(user_id) DO UPDATE SET scenario_id=NULL,decision_snapshot_id=EXCLUDED.decision_snapshot_id,updated_at=now()`,[userId,family.snapshot.id]);return familyId})}

export function archiveFamily(pool,{userId,familyId}){return withTransaction(pool,async(client)=>{const row=(await client.query(`UPDATE scenario_families SET archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2 AND archived_at IS NULL RETURNING id`,[userId,familyId])).rows[0];if(!row)return null
  await client.query(`DELETE FROM projection_active_choices active USING scenario_decision_snapshots snapshot WHERE active.user_id=$1 AND active.decision_snapshot_id=snapshot.id AND snapshot.family_id=$2`,[userId,familyId]);return familyId})}
