import assert from 'node:assert/strict'
import test from 'node:test'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { createMortgage,addMortgageRate,addMortgageRule,activateMortgage,addMortgageStatement,
  saveMortgageScenario,activateMortgageScenario,mortgageProjection,setMortgageLink } from '../src/modules/mortgages/mortgages.service.js'
import { findMortgage,mortgageLiabilitySummary,mortgageLinks,mortgageStatements } from '../src/modules/mortgages/mortgages.repository.js'
import { correctTransaction,createTransaction,reverseTransaction } from '../src/modules/transactions/transactions.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

const timeZone='America/Mexico_City'
async function user(pool,email){return (await pool.query(`INSERT INTO users(email,password_hash) VALUES($1,'test') RETURNING id`,[email])).rows[0].id}
const mortgageInput={name:'Home mortgage',reference:'BANK-1',originalPrincipal:'150000',originationDate:'2024-01-01',termMonths:'240',trackingAsOf:'2026-01-31',
  openingPrincipal:'100000',openingInterest:'0',openingFees:'0',openingUnapplied:'0',broughtEmployee:'12000',broughtEmployer:'6000',broughtVoluntary:'1000',broughtInterest:'8000',broughtFees:'0',notes:''}

if(!process.env.TEST_DATABASE_URL)test('Phase 5 PostgreSQL behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('mortgages reconcile immutable statements, project rules and scenarios, and audit linked cash',async(context)=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=await user(database.pool,'mortgage@example.com'),otherId=await user(database.pool,'other-mortgage@example.com')
  const mortgageId=await createMortgage(database.pool,{userId,input:mortgageInput})
  await addMortgageRate(database.pool,{userId,mortgageId,input:{effectiveFrom:'2026-01-01',endDate:'',annualRate:'12.00',note:''}})
  const employeeSeriesId=await addMortgageRule(database.pool,{userId,mortgageId,input:{name:'Payroll deduction',kind:'employee',effectiveFrom:'2026-01-01',endDate:'',amountType:'fixed',amount:'1500',
    cadence:'monthly',anchorDate:'2026-01-15',dayOne:'15',dayTwo:'last',applicationCadence:'monthly',applicationAnchorMonth:'2026-01',applicationDay:'last',applicationOrder:'fees_interest_principal'}})
  await addMortgageRule(database.pool,{userId,mortgageId,input:{name:'Employer match',kind:'employer',effectiveFrom:'2026-01-01',endDate:'',amountType:'fixed',amount:'500',
    applicationCadence:'monthly',applicationAnchorMonth:'2026-01',applicationDay:'last',applicationOrder:'principal_only'}})
  await assert.rejects(database.pool.query(`UPDATE mortgage_rule_versions SET note='changed' WHERE series_id=$1`,[employeeSeriesId]),/immutable/)
  await assert.rejects(database.pool.query(`INSERT INTO mortgage_rule_versions(user_id,series_id,effective_from,amount_type,salary_base_minor,share_basis_points,application_anchor_month,application_day)
    VALUES($1,$2,'2026-04-01','salary_percent',100000,500,'2026-04-01',0)`,[userId,employeeSeriesId]),/employee rule requires/)
  await activateMortgage(database.pool,{userId,mortgageId})
  assert.equal((await findMortgage(database.pool,userId,mortgageId)).status,'active')
  const statementInput={periodStart:'2026-02-01',periodEnd:'2026-02-28',openingPrincipal:'100000',openingInterest:'0',openingFees:'0',openingUnapplied:'0',
    interestCharged:'1000',feesCharged:'0',employeePayment:'1500',employerPayment:'500',voluntaryPayment:'0',institutionCredit:'0',otherPayment:'0',principalApplied:'1000',interestApplied:'1000',feesApplied:'0',
    principalAdjustment:'0',interestAdjustment:'0',feesAdjustment:'0',closingPrincipal:'99000',closingInterest:'0',closingFees:'0',closingUnapplied:'0',note:'February statement'}
  assert.equal(await addMortgageStatement(database.pool,{userId:otherId,mortgageId,input:statementInput}),null)
  const statementId=await addMortgageStatement(database.pool,{userId,mortgageId,input:statementInput})
  await assert.rejects(database.pool.query(`UPDATE mortgage_statement_periods SET note='changed' WHERE id=$1`,[statementId]),/immutable/)
  const correctionId=await addMortgageStatement(database.pool,{userId,mortgageId,replacesStatementId:statementId,input:{periodStart:'2026-02-01',periodEnd:'2026-02-28',openingPrincipal:'100000',openingInterest:'0',openingFees:'0',openingUnapplied:'0',
    interestCharged:'900',feesCharged:'0',employeePayment:'1500',employerPayment:'500',voluntaryPayment:'0',institutionCredit:'0',otherPayment:'0',principalApplied:'1100',interestApplied:'900',feesApplied:'0',
    principalAdjustment:'0',interestAdjustment:'0',feesAdjustment:'0',closingPrincipal:'98900',closingInterest:'0',closingFees:'0',closingUnapplied:'0',note:'Corrected February'}})
  assert.equal((await mortgageStatements(database.pool,userId,mortgageId)).at(0).id,correctionId)
  assert.equal((await mortgageLiabilitySummary(database.pool,userId)).liabilityMinor,9890000n)

  const scenarioId=await saveMortgageScenario(database.pool,{userId,mortgageId,input:{name:'Extra monthly',notes:'',componentKind:'monthly_extra',componentAmount:'500',componentStart:'2026-03-01',componentEnd:'',componentDay:'last',componentDate:'',componentMonth:''}})
  await activateMortgageScenario(database.pool,{userId,mortgageId,scenarioId})
  const baseline=await mortgageProjection(database.pool,{userId,mortgageId,scenarioId:null}),strategy=await mortgageProjection(database.pool,{userId,mortgageId})
  assert.equal(strategy.scenario.name,'Extra monthly');assert.ok(strategy.result.totalInterestMinor<baseline.result.totalInterestMinor)
  assert.ok(strategy.result.contractualResidualMinor>=0n)

  const accountId=await createAccount(database.pool,{userId,timeZone,input:{name:'Checking',type:'checking',openingBalance:'5000',openingDate:'2026-01-01'}})
  const categoryId=await createCategory(database.pool,{userId,input:{name:'Mortgage payment',kind:'expense'}})
  const transactionId=await createTransaction(database.pool,{userId,timeZone,input:{kind:'expense',transactionDate:'2026-02-28',description:'Bank debit',accountId,totalAmount:'1000',categoryId,splitAmount:'1000'}})
  await setMortgageLink(database.pool,{userId,mortgageId,statementId:correctionId,input:{transactionId,source:'employee',amount:'1000',note:''}})
  const replacementId=await correctTransaction(database.pool,{userId,transactionId,timeZone,input:{kind:'expense',transactionDate:'2026-02-28',description:'Correct bank debit',accountId,totalAmount:'900',categoryId,splitAmount:'900'}})
  let links=await mortgageLinks(database.pool,userId,mortgageId);assert.equal(String(links[0].effective_transaction_id),String(replacementId));assert.equal(links[0].outflow_minor,'90000')
  await reverseTransaction(database.pool,{userId,transactionId:replacementId});links=await mortgageLinks(database.pool,userId,mortgageId);assert.ok(links[0].reversal_id)
})
