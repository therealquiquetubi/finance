import { asArray, readId } from '../../lib/validation.js'
import { formatMoney } from '../../lib/money.js'
import { databaseDate, todayInTimeZone } from '../../lib/dates.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { findProjectionScenario, listProjectionScenarios, projectionOptions, projectionProfile } from './projections.repository.js'
import { activateScenario, addScenarioAdjustment, archiveScenario, portfolioProjection, removeScenarioAdjustment,
  saveCostProjection, saveMortgageProjectionSource, saveProfile, saveProjectProjection, saveScenario } from './projections.service.js'

function notFound(){return Object.assign(new Error('Projection resource not found'),{statusCode:404})}
function id(value,label='Resource'){try{return readId(value,label)}catch{throw notFound()}}
const money=(value)=>formatMoney(value,{currency:true})
const percent=(points)=>points===null||points===undefined?'':`${(Number(points)/100).toFixed(2)}`
function scenarioIds(query){return [...new Set(asArray(query.scenario).filter((value)=>/^\d+$/.test(String(value))).map(String))]}
function presentRun(run){const rows=run.planned.rows;const maximum=rows.reduce((max,row)=>{const value=row.cashMinor<0n?-row.cashMinor:row.cashMinor;return value>max?value:max},1n)
  return {...run,committed:{...run.committed,rows:run.committed.rows.map((row)=>presentRow(row,maximum))},planned:{...run.planned,rows:rows.map((row)=>presentRow(row,maximum))}}}
function presentRow(row,maximum){return {...row,cash:money(row.cashMinor),freeCash:money(row.freeCashMinor),reserved:money(row.feasibleReservedMinor),assets:money(row.assetsMinor),
  liabilities:money(row.liabilitiesMinor),mortgage:money(row.mortgageMinor),netWorth:money(row.netWorthMinor),bar:Number((row.cashMinor<0n?-row.cashMinor:row.cashMinor)*100n/maximum)}}
function presentWarnings(run){return [...run.warnings,...run.committed.warnings,...run.planned.warnings].map((warning)=>({...warning,amount:warning.amountMinor===undefined?null:money(warning.amountMinor),
  message:{deferred_allocation:'A planned fund allocation was deferred by available cash.',negative_account:'A projected account balance becomes negative.',
    unclassified_project_cost:'A project cost needs a projection classification.',undated_project_cost:'A project cost needs a planned date.',mortgage_missing_rate:'A mortgage rate period is missing.',mortgage_horizon:'A mortgage remains open after its payoff horizon.',
    mortgage_cash_unconfigured:'A mortgage payment needs an explicit cash source.'}[warning.code]??warning.code.replaceAll('_',' ')}))}

async function settingsData(app,request,extra={}){const [profile,options]=await Promise.all([projectionProfile(app.db,request.auth.user.id),projectionOptions(app.db,request.auth.user.id)])
  return {title:'Projection settings',profile:{...profile,incomeGrowth:percent(profile?.income_growth_basis_points??0),expenseGrowth:percent(profile?.expense_growth_basis_points??0)},options,
    today:todayInTimeZone(app.config.finance.timeZone),...authenticatedViewContext(request),...extra}}
async function formData(app,request,scenario={},extra={}){return {title:scenario.id?`Edit ${scenario.name}`:'New projection scenario',scenario,
  values:{name:scenario.name??'',notes:scenario.notes??'',incomeGrowth:percent(scenario.income_growth_basis_points),expenseGrowth:percent(scenario.expense_growth_basis_points),...extra.values},
  ...authenticatedViewContext(request),...extra}}

export async function projectionsRoutes(app){
  app.get('/projections',{preHandler:requireAuthentication},async(request,reply)=>{const selected=scenarioIds(request.query);const horizon=Number(request.query.horizon??12)
    const projection=await portfolioProjection(app.db,{userId:request.auth.user.id,timeZone:app.config.finance.timeZone,horizon,scenarioIds:selected})
    return reply.viewAsync('pages/projections/index.njk',{title:'Projections',projection:{...projection,baseline:presentRun(projection.baseline),
      comparisons:projection.comparisons.map((item)=>({...item,result:presentRun(item.result)}))},warnings:presentWarnings(projection.baseline),selected,horizon,
      ...authenticatedViewContext(request)})})
  app.get('/projections/month/:month',{preHandler:requireAuthentication},async(request,reply)=>{const month=String(request.params.month);if(!/^\d{4}-\d{2}$/.test(month))throw notFound()
    const projection=await portfolioProjection(app.db,{userId:request.auth.user.id,timeZone:app.config.finance.timeZone,horizon:Number(request.query.horizon??12),scenarioIds:scenarioIds(request.query)})
    const row=projection.baseline.planned.rows.find((item)=>item.month===month);if(!row)throw notFound();return reply.viewAsync('pages/projections/month.njk',{title:`${month} projection`,month,row:presentRow(row,1n),
      events:projection.baseline.planned.events.filter((item)=>item.date.startsWith(month)).map((item)=>({...item,amount:money(item.amountMinor)})),...authenticatedViewContext(request)})})
  app.get('/projections/settings',{preHandler:requireAuthentication},async(request,reply)=>reply.viewAsync('pages/projections/settings.njk',await settingsData(app,request)))
  app.post('/projections/settings',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{try{await saveProfile(app.db,{userId:request.auth.user.id,input:request.body});return reply.redirect('/projections/settings?notice=saved',303)}catch(error){return reply.code(error.statusCode??422).viewAsync('pages/projections/settings.njk',await settingsData(app,request,{error:error.message}))}})
  app.get('/projections/scenarios/new',{preHandler:requireAuthentication},async(request,reply)=>reply.viewAsync('pages/projections/scenario-form.njk',await formData(app,request)))
  app.post('/projections/scenarios',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{try{const scenarioId=await saveScenario(app.db,{userId:request.auth.user.id,input:request.body});return reply.redirect(`/projections/scenarios/${scenarioId}`,303)}catch(error){return reply.code(error.statusCode??422).viewAsync('pages/projections/scenario-form.njk',await formData(app,request,{}, {error:error.message,values:request.body}))}})
  app.get('/projections/scenarios/:id',{preHandler:requireAuthentication},async(request,reply)=>{const scenario=await findProjectionScenario(app.db,request.auth.user.id,id(request.params.id,'Scenario'));if(!scenario)throw notFound();const options=await projectionOptions(app.db,request.auth.user.id)
    return reply.viewAsync('pages/projections/scenario.njk',{title:scenario.name,scenario:{...scenario,adjustments:scenario.adjustments.map((row)=>({...row,effectiveFrom:databaseDate(row.effective_from),effectiveThrough:row.effective_through&&databaseDate(row.effective_through),amount:row.amount_minor===null?null:money(row.amount_minor)}))},options,
      today:todayInTimeZone(app.config.finance.timeZone),...authenticatedViewContext(request)})})
  app.get('/projections/scenarios/:id/edit',{preHandler:requireAuthentication},async(request,reply)=>{const scenario=await findProjectionScenario(app.db,request.auth.user.id,id(request.params.id,'Scenario'));if(!scenario)throw notFound();return reply.viewAsync('pages/projections/scenario-form.njk',await formData(app,request,scenario))})
  app.post('/projections/scenarios/:id',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const scenarioId=id(request.params.id,'Scenario');try{if(!await saveScenario(app.db,{userId:request.auth.user.id,scenarioId,input:request.body}))throw notFound();return reply.redirect(`/projections/scenarios/${scenarioId}`,303)}catch(error){if(error.statusCode===404)throw error;return reply.code(error.statusCode??422).viewAsync('pages/projections/scenario-form.njk',await formData(app,request,{id:scenarioId},{error:error.message,values:request.body}))}})
  app.post('/projections/scenarios/:id/adjustments',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const scenarioId=id(request.params.id,'Scenario');if(!await addScenarioAdjustment(app.db,{userId:request.auth.user.id,scenarioId,input:request.body}))throw notFound();return reply.redirect(`/projections/scenarios/${scenarioId}`,303)})
  app.post('/projections/scenarios/:id/adjustments/:adjustmentId/remove',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const scenarioId=id(request.params.id,'Scenario');if(!await removeScenarioAdjustment(app.db,{userId:request.auth.user.id,scenarioId,adjustmentId:id(request.params.adjustmentId,'Adjustment')}))throw notFound();return reply.redirect(`/projections/scenarios/${scenarioId}`,303)})
  app.post('/projections/scenarios/:id/activate',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const scenarioId=id(request.params.id,'Scenario');if(!await activateScenario(app.db,{userId:request.auth.user.id,scenarioId}))throw notFound();return reply.redirect(`/projections/scenarios/${scenarioId}`,303)})
  app.post('/projections/scenarios/:id/archive',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const scenarioId=id(request.params.id,'Scenario');if(!await archiveScenario(app.db,{userId:request.auth.user.id,scenarioId}))throw notFound();return reply.redirect('/projections',303)})
  app.post('/projects/:id/projection-settings',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const projectId=id(request.params.id,'Project');if(!await saveProjectProjection(app.db,{userId:request.auth.user.id,projectId,input:request.body}))throw notFound();return reply.redirect('/projections/settings',303)})
  app.post('/projects/:id/cost-items/:costItemId/projection',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{const projectId=id(request.params.id,'Project');if(!await saveCostProjection(app.db,{userId:request.auth.user.id,projectId,costItemId:id(request.params.costItemId,'Cost item'),input:request.body}))throw notFound();return reply.redirect('/projections/settings',303)})
  app.post('/projections/mortgage-sources/:ruleVersionId',{preHandler:[requireAuthentication,assertAuthenticatedCsrf]},async(request,reply)=>{if(!await saveMortgageProjectionSource(app.db,{userId:request.auth.user.id,ruleVersionId:id(request.params.ruleVersionId,'Mortgage rule'),input:request.body}))throw notFound();return reply.redirect('/projections/settings',303)})
}
