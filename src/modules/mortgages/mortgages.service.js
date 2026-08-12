import { withTransaction } from '../../db/pool.js'
import { databaseDate, monthBounds, shiftMonth, todayInTimeZone } from '../../lib/dates.js'
import { amortizeMortgage, generateMortgageRuleEvents } from '../../lib/mortgage-calculations.js'
import { parseMoney } from '../../lib/money.js'
import { asArray,readId,readText } from '../../lib/validation.js'
import { rootTransactionId } from '../projects/projects.repository.js'
import { findMortgage,findMortgageScenario,findMortgageStatement,mortgageLinks,mortgageRates,mortgageRules,
  mortgageScenarios,mortgageStatements } from './mortgages.repository.js'

function formError(message,statusCode=422){return Object.assign(new Error(message),{statusCode})}
function date(value,label,{optional=false}={}){if(!value&&optional)return null;if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw formError(`Enter a valid ${label}`)
  const parsed=new Date(`${value}T00:00:00Z`);if(Number.isNaN(parsed.valueOf())||parsed.toISOString().slice(0,10)!==value)throw formError(`Enter a valid ${label}`);return value}
function money(value,{optional=false,signed=false}={}){if(optional&&!String(value??'').trim())return null;return parseMoney(String(value??''),{allowZero:true,allowNegative:signed})}
function rateBasisPoints(value){const match=/^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(value??'').trim());if(!match)throw formError('Enter an annual rate with no more than two decimals')
  const result=Number(match[1])*100+Number((match[2]??'').padEnd(2,'0'));if(result>100000)throw formError('Annual rate is too large');return result}
function day(value,label){if(value==='last'||value==='0'||!value)return 0;const result=Number(value);if(!Number.isInteger(result)||result<1||result>31)throw formError(`${label} must be from 1 through 31 or last day`);return result}

function mortgageInput(input){const origination=date(input.originationDate,'origination date');const tracking=date(input.trackingAsOf,'tracking date')
  if(tracking<origination)throw formError('Tracking date cannot predate origination')
  const term=Number(input.termMonths);if(!Number.isInteger(term)||term<1||term>1200)throw formError('Term must be from 1 through 1200 months')
  return {name:readText(input.name,{label:'Mortgage name',maxLength:100}),reference:readText(input.reference,{label:'Reference',required:false,maxLength:100}),
    original:money(input.originalPrincipal),origination,term,tracking,openingPrincipal:money(input.openingPrincipal),
    openingInterest:money(input.openingInterest||'0'),openingFees:money(input.openingFees||'0'),openingUnapplied:money(input.openingUnapplied||'0'),
    broughtEmployee:money(input.broughtEmployee,{optional:true}),broughtEmployer:money(input.broughtEmployer,{optional:true}),
    broughtVoluntary:money(input.broughtVoluntary,{optional:true}),broughtInterest:money(input.broughtInterest,{optional:true}),
    broughtFees:money(input.broughtFees,{optional:true}),notes:readText(input.notes,{label:'Notes',required:false,maxLength:10000})}}

export function createMortgage(pool,{userId,input}){const value=mortgageInput(input);return withTransaction(pool,async(client)=>{
  const result=await client.query(`INSERT INTO mortgages(user_id,name,reference,original_principal_minor,origination_date,term_months,notes,
    tracking_as_of,opening_principal_minor,opening_interest_minor,opening_fees_minor,opening_unapplied_minor,brought_employee_minor,
    brought_employer_minor,brought_voluntary_minor,brought_interest_minor,brought_fees_minor)
    VALUES($1,$2,$3,$4,$5::date,$6,$7,$8::date,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,[userId,value.name,value.reference,
    value.original.toString(),value.origination,value.term,value.notes,value.tracking,value.openingPrincipal.toString(),value.openingInterest.toString(),
    value.openingFees.toString(),value.openingUnapplied.toString(),value.broughtEmployee?.toString()??null,value.broughtEmployer?.toString()??null,
    value.broughtVoluntary?.toString()??null,value.broughtInterest?.toString()??null,value.broughtFees?.toString()??null]);return result.rows[0].id})}

export function editMortgage(pool,{userId,mortgageId,input}){const value=mortgageInput(input);return withTransaction(pool,async(client)=>{
  const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null;if(mortgage.archived_at)throw formError('Archived mortgages cannot be edited',409)
  await client.query(`UPDATE mortgages SET name=$3,reference=$4,original_principal_minor=$5,origination_date=$6::date,term_months=$7,notes=$8,
    tracking_as_of=$9::date,opening_principal_minor=$10,opening_interest_minor=$11,opening_fees_minor=$12,opening_unapplied_minor=$13,
    brought_employee_minor=$14,brought_employer_minor=$15,brought_voluntary_minor=$16,brought_interest_minor=$17,brought_fees_minor=$18,updated_at=now()
    WHERE user_id=$1 AND id=$2`,[userId,mortgageId,value.name,value.reference,value.original.toString(),value.origination,value.term,value.notes,value.tracking,
    value.openingPrincipal.toString(),value.openingInterest.toString(),value.openingFees.toString(),value.openingUnapplied.toString(),
    value.broughtEmployee?.toString()??null,value.broughtEmployer?.toString()??null,value.broughtVoluntary?.toString()??null,
    value.broughtInterest?.toString()??null,value.broughtFees?.toString()??null]);return mortgageId})}

export function addMortgageRate(pool,{userId,mortgageId,input}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  const from=date(input.effectiveFrom,'effective date'),end=date(input.endDate,'end date',{optional:true});if(end&&end<from)throw formError('Rate end cannot predate its start')
  const overlap=await client.query(`SELECT 1 FROM mortgage_rate_periods WHERE mortgage_id=$1 AND daterange(effective_from,COALESCE(end_date,'infinity'::date),'[]') && daterange($2::date,COALESCE($3::date,'infinity'::date),'[]')`,[mortgageId,from,end])
  if(overlap.rows.length)throw formError('Mortgage rate periods cannot overlap')
  return (await client.query(`INSERT INTO mortgage_rate_periods(user_id,mortgage_id,effective_from,end_date,annual_rate_basis_points,note)
    VALUES($1,$2,$3::date,$4::date,$5,$6) RETURNING id`,[userId,mortgageId,from,end,rateBasisPoints(input.annualRate),
    readText(input.note,{label:'Note',required:false,maxLength:2000})])).rows[0].id})}

function ruleValue(input,kind){const effectiveFrom=date(input.effectiveFrom,'effective date'),endDate=date(input.endDate,'end date',{optional:true});if(endDate&&endDate<effectiveFrom)throw formError('Rule end cannot predate its start')
  const amountType=kind==='employer'&&input.amountType==='salary_percent'?'salary_percent':'fixed'
  const amountMinor=amountType==='fixed'?money(input.amount):null,salaryBaseMinor=amountType==='salary_percent'?money(input.salaryBase):null
  const share=amountType==='salary_percent'?rateBasisPoints(input.sharePercent):null
  const cadence=kind==='employee'?(input.cadence||'monthly'):null;if(kind==='employee'&&!['weekly','every_14_days','twice_monthly','monthly'].includes(cadence))throw formError('Choose a payroll cadence')
  const applicationCadence=input.applicationCadence==='bimonthly'?'bimonthly':'monthly'
  const anchorMonth=`${String(input.applicationAnchorMonth||effectiveFrom.slice(0,7))}-01`
  const dayOne=kind==='employee'?day(input.dayOne||15,'First payroll day'):null,dayTwo=kind==='employee'&&cadence==='twice_monthly'?day(input.dayTwo||'last','Second payroll day'):null
  if(cadence==='twice_monthly'&&dayOne===dayTwo)throw formError('Twice-monthly payroll days must be distinct')
  return {effectiveFrom,endDate,amountType,amountMinor,salaryBaseMinor,share,cadence,anchorDate:kind==='employee'?date(input.anchorDate||effectiveFrom,'payroll anchor'):null,
    dayOne,dayTwo,
    applicationCadence,anchorMonth,applicationDay:day(input.applicationDay||'last','Application day'),
    applicationOrder:['principal_only','fees_interest_principal'].includes(input.applicationOrder)?input.applicationOrder:(kind==='employer'?'principal_only':'fees_interest_principal'),
    note:readText(input.note,{label:'Note',required:false,maxLength:2000})}}

export function addMortgageRule(pool,{userId,mortgageId,input}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  const kind=['employee','employer','voluntary','fee'].includes(input.kind)?input.kind:null;if(!kind)throw formError('Choose a rule type')
  let seriesId=input.seriesId?readId(input.seriesId,'Rule'):null
  if(seriesId){const found=await client.query(`SELECT kind FROM mortgage_rule_series WHERE user_id=$1 AND mortgage_id=$2 AND id=$3 AND archived_at IS NULL`,[userId,mortgageId,seriesId]);if(!found.rows[0])return null;if(found.rows[0].kind!==kind)throw formError('Rule type cannot change')}
  else seriesId=(await client.query(`INSERT INTO mortgage_rule_series(user_id,mortgage_id,kind,name) VALUES($1,$2,$3,$4) RETURNING id`,[userId,mortgageId,kind,
    readText(input.name,{label:'Rule name',maxLength:100})])).rows[0].id
  const value=ruleValue(input,kind)
  await client.query(`INSERT INTO mortgage_rule_versions(user_id,series_id,effective_from,end_date,amount_type,amount_minor,salary_base_minor,
    share_basis_points,cadence,anchor_date,day_one,day_two,application_cadence,application_anchor_month,application_day,application_order,note)
    VALUES($1,$2,$3::date,$4::date,$5,$6,$7,$8,$9,$10::date,$11,$12,$13,$14::date,$15,$16,$17)`,[userId,seriesId,value.effectiveFrom,value.endDate,
    value.amountType,value.amountMinor?.toString()??null,value.salaryBaseMinor?.toString()??null,value.share,value.cadence,value.anchorDate,value.dayOne,value.dayTwo,
    value.applicationCadence,value.anchorMonth,value.applicationDay,value.applicationOrder,value.note]);return seriesId})}

export function activateMortgage(pool,{userId,mortgageId}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  if(mortgage.status!=='draft')throw formError('Only a draft mortgage can be activated',409)
  const [rate,rules]=await Promise.all([client.query(`SELECT 1 FROM mortgage_rate_periods WHERE mortgage_id=$1 AND effective_from<=$2::date AND (end_date IS NULL OR end_date>=$2::date)`,[mortgageId,databaseDate(mortgage.tracking_as_of)]),
    client.query(`SELECT 1 FROM mortgage_rule_series series JOIN mortgage_rule_versions version ON version.series_id=series.id
      WHERE series.mortgage_id=$1 AND series.kind IN('employee','employer','voluntary') AND series.archived_at IS NULL
        AND version.effective_from<=$2::date AND (version.end_date IS NULL OR version.end_date>=$2::date)`,[mortgageId,databaseDate(mortgage.tracking_as_of)])])
  if(!rate.rows.length)throw formError('Add an interest rate covering the opening snapshot')
  if(!rules.rows.length)throw formError('Add at least one payment rule')
  const primary=(await client.query(`SELECT 1 FROM mortgages WHERE user_id=$1 AND is_primary AND archived_at IS NULL`,[userId])).rows.length===0
  await client.query(`UPDATE mortgages SET status='active',is_primary=$3,activated_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,mortgageId,primary]);return mortgageId})}

export function setPrimaryMortgage(pool,{userId,mortgageId}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null;if(mortgage.status!=='active')throw formError('Choose an active mortgage')
  await client.query(`UPDATE mortgages SET is_primary=false,updated_at=now() WHERE user_id=$1 AND is_primary`,[userId]);await client.query(`UPDATE mortgages SET is_primary=true,updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,mortgageId]);return mortgageId})}

export function payOffMortgage(pool,{userId,mortgageId}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  if(BigInt(mortgage.current_principal_minor)+BigInt(mortgage.current_interest_minor)+BigInt(mortgage.current_fees_minor)!==0n)throw formError('The reconciled mortgage balance must be zero',409)
  await client.query(`UPDATE mortgages SET status='paid_off',is_primary=false,paid_off_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,mortgageId])
  if(mortgage.is_primary)await client.query(`UPDATE mortgages SET is_primary=true,updated_at=now() WHERE id=(SELECT id FROM mortgages WHERE user_id=$1 AND status='active' AND archived_at IS NULL ORDER BY id LIMIT 1)`,[userId])
  return mortgageId})}

export function archiveMortgage(pool,{userId,mortgageId}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  if(mortgage.status!=='paid_off')throw formError('Pay off the mortgage before archiving',409);await client.query(`UPDATE mortgages SET status='archived',archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2`,[userId,mortgageId]);return mortgageId})}

const statementFields=['openingPrincipal','openingInterest','openingFees','openingUnapplied','interestCharged','feesCharged','employeePayment','employerPayment',
  'voluntaryPayment','institutionCredit','otherPayment','principalApplied','interestApplied','feesApplied','principalAdjustment','interestAdjustment','feesAdjustment',
  'closingPrincipal','closingInterest','closingFees','closingUnapplied']
function statementValue(input){const value={periodStart:date(input.periodStart,'period start'),periodEnd:date(input.periodEnd,'period end')};if(value.periodEnd<value.periodStart)throw formError('Period end cannot predate its start')
  for(const field of statementFields)value[field]=money(input[field]||'0',{signed:field.endsWith('Adjustment')});value.note=readText(input.note,{label:'Note',required:false,maxLength:4000});return value}

export function addMortgageStatement(pool,{userId,mortgageId,input,replacesStatementId=null}){const value=statementValue(input);return withTransaction(pool,async(client)=>{
  const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null;if(mortgage.status!=='active')throw formError('Only active mortgages accept statements',409)
  if(replacesStatementId&&!await findMortgageStatement(client,userId,mortgageId,replacesStatementId))return null
  if(!replacesStatementId){const statements=await mortgageStatements(client,userId,mortgageId);const latest=statements[0]
    const expected=latest?[latest.closing_principal_minor,latest.closing_interest_minor,latest.closing_fees_minor,latest.closing_unapplied_minor]:
      [mortgage.opening_principal_minor,mortgage.opening_interest_minor,mortgage.opening_fees_minor,mortgage.opening_unapplied_minor]
    if([value.openingPrincipal,value.openingInterest,value.openingFees,value.openingUnapplied].some((amount,index)=>amount!==BigInt(expected[index])))throw formError('Opening balances must match the previous effective closing balance')
    if(latest&&value.periodStart<=databaseDate(latest.period_end))throw formError('New statement periods must follow the latest period')}
  const params=[userId,mortgageId,replacesStatementId,value.periodStart,value.periodEnd,...statementFields.map((field)=>value[field].toString()),value.note]
  const result=await client.query(`INSERT INTO mortgage_statement_periods(user_id,mortgage_id,replaces_statement_id,period_start,period_end,
    opening_principal_minor,opening_interest_minor,opening_fees_minor,opening_unapplied_minor,interest_charged_minor,fees_charged_minor,
    employee_payment_minor,employer_payment_minor,voluntary_payment_minor,institution_credit_minor,other_payment_minor,principal_applied_minor,
    interest_applied_minor,fees_applied_minor,principal_adjustment_minor,interest_adjustment_minor,fees_adjustment_minor,closing_principal_minor,
    closing_interest_minor,closing_fees_minor,closing_unapplied_minor,note)
    VALUES($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING id`,params)
  return result.rows[0].id})}

export function setMortgageLink(pool,{userId,mortgageId,statementId,input}){return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  if(!await findMortgageStatement(client,userId,mortgageId,statementId))return null
  const transactionId=readId(input.transactionId,'Transaction'),rootId=await rootTransactionId(client,userId,transactionId);if(!rootId)return null
  const source=['employee','voluntary','other'].includes(input.source)?input.source:'voluntary',desired=money(input.amount)
  const links=await mortgageLinks(client,userId,mortgageId);const current=links.filter((row)=>String(row.statement_id)===String(statementId)&&String(row.root_transaction_id)===String(rootId)&&row.source===source)
    .reduce((sum,row)=>sum+BigInt(row.amount_minor),0n);const delta=desired-current;if(!delta)return rootId
  await client.query(`INSERT INTO mortgage_transaction_link_events(user_id,mortgage_id,statement_id,root_transaction_id,source,amount_minor,note)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[userId,mortgageId,statementId,rootId,source,delta.toString(),readText(input.note,{label:'Note',required:false,maxLength:2000})]);return rootId})}

function scenarioValue(input){const kinds=asArray(input.componentKind),amounts=asArray(input.componentAmount),dates=asArray(input.componentDate),starts=asArray(input.componentStart),ends=asArray(input.componentEnd),days=asArray(input.componentDay),months=asArray(input.componentMonth)
  const components=[];for(let index=0;index<kinds.length;index+=1){if(!kinds[index]&&!String(amounts[index]??'').trim())continue;if(!['payroll_increase','monthly_extra','annual_extra','lump_sum'].includes(kinds[index]))throw formError('Choose a scenario adjustment')
    const month=kinds[index]==='annual_extra'?Number(months[index]):null;if(kinds[index]==='annual_extra'&&(!Number.isInteger(month)||month<1||month>12))throw formError('Annual extra month must be from 1 through 12')
    components.push({kind:kinds[index],amount:money(amounts[index]),eventDate:kinds[index]==='lump_sum'?date(dates[index],'lump-sum date'):null,
      startDate:kinds[index]!=='lump_sum'?date(starts[index],'component start date'):null,endDate:date(ends[index],'component end date',{optional:true}),
      day:['monthly_extra','annual_extra'].includes(kinds[index])?day(days[index]||'last','Payment day'):null,month})}
  if(!components.length)throw formError('Add at least one scenario adjustment')
  return {name:readText(input.name,{label:'Scenario name',maxLength:100}),notes:readText(input.notes,{label:'Notes',required:false,maxLength:4000}),disable:input.disableBaselineVoluntary==='on',components}}

export function saveMortgageScenario(pool,{userId,mortgageId,scenarioId=null,input}){const value=scenarioValue(input);return withTransaction(pool,async(client)=>{const mortgage=await findMortgage(client,userId,mortgageId,{forUpdate:true});if(!mortgage)return null
  let id=scenarioId;if(id){if(!await findMortgageScenario(client,userId,mortgageId,id,{forUpdate:true}))return null;await client.query(`UPDATE mortgage_scenarios SET name=$4,notes=$5,disable_baseline_voluntary=$6,updated_at=now() WHERE user_id=$1 AND mortgage_id=$2 AND id=$3`,[userId,mortgageId,id,value.name,value.notes,value.disable]);await client.query(`DELETE FROM mortgage_scenario_components WHERE user_id=$1 AND scenario_id=$2`,[userId,id])}
  else id=(await client.query(`INSERT INTO mortgage_scenarios(user_id,mortgage_id,name,notes,disable_baseline_voluntary) VALUES($1,$2,$3,$4,$5) RETURNING id`,[userId,mortgageId,value.name,value.notes,value.disable])).rows[0].id
  for(const component of value.components)await client.query(`INSERT INTO mortgage_scenario_components(user_id,scenario_id,kind,amount_minor,event_date,start_date,end_date,day_of_month,month_of_year)
    VALUES($1,$2,$3,$4,$5::date,$6::date,$7::date,$8,$9)`,[userId,id,component.kind,component.amount.toString(),component.eventDate,component.startDate,component.endDate,component.day,component.month])
  return id})}

export function activateMortgageScenario(pool,{userId,mortgageId,scenarioId}){return withTransaction(pool,async(client)=>{if(!await findMortgageScenario(client,userId,mortgageId,scenarioId,{forUpdate:true}))return null
  await client.query(`UPDATE mortgage_scenarios SET is_active=false,updated_at=now() WHERE user_id=$1 AND mortgage_id=$2`,[userId,mortgageId]);await client.query(`UPDATE mortgage_scenarios SET is_active=true,updated_at=now() WHERE user_id=$1 AND mortgage_id=$2 AND id=$3`,[userId,mortgageId,scenarioId]);return scenarioId})}
export function archiveMortgageScenario(pool,{userId,mortgageId,scenarioId}){return withTransaction(pool,async(client)=>{if(!await findMortgageScenario(client,userId,mortgageId,scenarioId,{forUpdate:true}))return null
  await client.query(`UPDATE mortgage_scenarios SET is_active=false,archived_at=now(),updated_at=now() WHERE user_id=$1 AND mortgage_id=$2 AND id=$3`,[userId,mortgageId,scenarioId]);return scenarioId})}

export async function mortgageProjection(database,{userId,mortgageId,scenarioId=undefined}){const mortgage=await findMortgage(database,userId,mortgageId);if(!mortgage)return null
  const [rates,rawRules,scenarios]=await Promise.all([mortgageRates(database,userId,mortgageId),mortgageRules(database,userId,mortgageId),mortgageScenarios(database,userId,mortgageId)])
  const asOf=mortgage.latest_statement_date?databaseDate(mortgage.latest_statement_date):databaseDate(mortgage.tracking_as_of)
  const rules=rawRules.filter((row)=>!row.archived_at).map((row)=>{const ends=[row.end_date&&databaseDate(row.end_date),row.next_end_date&&databaseDate(row.next_end_date)].filter(Boolean).sort();return {id:row.series_id,kind:row.kind,effectiveFrom:databaseDate(row.effective_from),
    endDate:ends[0]??null,amountType:row.amount_type,
    amountMinor:row.amount_minor,salaryBaseMinor:row.salary_base_minor,shareBasisPoints:row.share_basis_points,cadence:row.cadence,
    anchorDate:row.anchor_date?databaseDate(row.anchor_date):databaseDate(row.effective_from),dayOne:row.day_one||15,dayTwo:row.day_two||'last',
    applicationCadence:row.application_cadence,applicationAnchorMonth:databaseDate(row.application_anchor_month).slice(0,7),applicationDay:row.application_day||'last',
    applicationOrder:row.application_order}})
  const scenario=scenarioId===null?null:scenarioId?scenarios.find((item)=>String(item.id)===String(scenarioId)):scenarios.find((item)=>item.is_active)
  const scenarioComponents=(scenario?.components??[]).filter((item)=>item.kind!=='payroll_increase').map((item)=>({id:item.id,kind:item.kind,date:item.event_date&&databaseDate(item.event_date),
    startDate:item.start_date&&databaseDate(item.start_date),endDate:item.end_date&&databaseDate(item.end_date),day:item.day_of_month||'last',month:item.month_of_year,amountMinor:item.amount_minor}))
  for(const component of scenario?.components?.filter((item)=>item.kind==='payroll_increase')??[]){const employee=rules.find((rule)=>rule.kind==='employee');if(employee)rules.push({...employee,id:`scenario-${component.id}`,componentId:component.id,effectiveFrom:databaseDate(component.start_date),endDate:component.end_date?databaseDate(component.end_date):null,amountMinor:component.amount_minor})}
  const projectionRules=scenario?.disable_baseline_voluntary?rules.filter((rule)=>rule.kind!=='voluntary'):rules
  const through=monthBounds(shiftMonth(asOf.slice(0,7),599)).through
  const events=generateMortgageRuleEvents({from:asOf,through,rules:projectionRules.filter((rule)=>rule.kind!=='fee'),scenarioComponents})
  const feeRules=projectionRules.filter((rule)=>rule.kind==='fee')
  const result=amortizeMortgage({asOfDate:asOf,principalMinor:mortgage.current_principal_minor,
    accruedInterestMinor:mortgage.current_interest_minor,accruedFeesMinor:mortgage.current_fees_minor,
    ratePeriods:rates.map((row)=>({effectiveFrom:databaseDate(row.effective_from),endDate:row.end_date&&databaseDate(row.end_date),annualRateBasisPoints:row.annual_rate_basis_points})),
    paymentEvents:events,feeRules})
  const contractualMonth=shiftMonth(databaseDate(mortgage.origination_date).slice(0,7),Number(mortgage.term_months)-1)
  const contractualRow=[...result.rows].reverse().find((row)=>row.month<=contractualMonth)
  result.contractualEndMonth=contractualMonth
  result.contractualResidualMinor=contractualRow?contractualRow.principalMinor+contractualRow.accruedInterestMinor+contractualRow.accruedFeesMinor:null
  return {mortgage,scenario,events,result}}
