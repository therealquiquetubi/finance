import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { createCsrfToken,issueSession } from '../src/modules/auth/auth.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

const form=(payload)=>new URLSearchParams(payload).toString()
if(!process.env.TEST_DATABASE_URL)test('Phase 5 HTTP behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('mortgage HTML flows enforce auth, CSRF and ownership and render actual/projected reports',async(context)=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('phase5@example.com','x') RETURNING id`)).rows[0].id
  const otherId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('other5@example.com','x') RETURNING id`)).rows[0].id
  const config=testConfig(),session=await issueSession(database.pool,{userId,ttlSeconds:config.auth.sessionTtlSeconds}),csrfToken=createCsrfToken(session.token,config.auth.cookieSecret)
  const headers={origin:config.app.origin,cookie:`${config.auth.sessionCookieName}=${session.token}`,'content-type':'application/x-www-form-urlencoded'}
  const app=await buildApp({config,pool:database.pool,logger:false});context.after(()=>app.close())
  assert.equal((await app.inject({method:'GET',url:'/mortgages'})).statusCode,302)
  assert.equal((await app.inject({method:'POST',url:'/mortgages',headers,payload:form({name:'No CSRF'})})).statusCode,403)
  const created=await app.inject({method:'POST',url:'/mortgages',headers,payload:form({csrfToken,name:'Home mortgage',reference:'BANK-1',originalPrincipal:'150000',originationDate:'2024-01-01',termMonths:'240',trackingAsOf:'2026-01-31',openingPrincipal:'100000',openingInterest:'0',openingFees:'0',openingUnapplied:'0',broughtEmployee:'',broughtEmployer:'',broughtVoluntary:'',broughtInterest:'',broughtFees:'',notes:''})})
  assert.equal(created.statusCode,303,created.body);const mortgageId=created.headers.location.split('/').at(-1)
  let detail=await app.inject({method:'GET',url:`/mortgages/${mortgageId}`,headers});assert.equal(detail.statusCode,200,detail.body);assert.match(detail.body,/Actual statement balance and estimated payoff remain separate/)
  const rate=await app.inject({method:'POST',url:`/mortgages/${mortgageId}/rates`,headers,payload:form({csrfToken,effectiveFrom:'2026-01-01',endDate:'',annualRate:'12',note:''})});assert.equal(rate.statusCode,303,rate.body)
  const rule=await app.inject({method:'POST',url:`/mortgages/${mortgageId}/rules`,headers,payload:form({csrfToken,name:'Payroll deduction',kind:'employee',effectiveFrom:'2026-01-01',endDate:'',amountType:'fixed',amount:'2000',salaryBase:'',sharePercent:'5',cadence:'monthly',anchorDate:'2026-01-15',dayOne:'15',dayTwo:'last',applicationCadence:'monthly',applicationAnchorMonth:'2026-01',applicationDay:'last',applicationOrder:'fees_interest_principal',note:''})});assert.equal(rule.statusCode,303,rule.body)
  const ruleId=(await database.pool.query(`SELECT id FROM mortgage_rule_series WHERE mortgage_id=$1`,[mortgageId])).rows[0].id
  const ruleForm=await app.inject({method:'GET',url:`/mortgages/${mortgageId}/rules/${ruleId}/edit`,headers});assert.equal(ruleForm.statusCode,200,ruleForm.body);assert.match(ruleForm.body,/Add effective-dated rule version/)
  const version=await app.inject({method:'POST',url:`/mortgages/${mortgageId}/rules/${ruleId}/versions`,headers,payload:form({csrfToken,kind:'employee',effectiveFrom:'2026-03-01',endDate:'',amountType:'fixed',amount:'2200',salaryBase:'',sharePercent:'',cadence:'monthly',anchorDate:'2026-03-15',dayOne:'15',dayTwo:'last',applicationCadence:'monthly',applicationAnchorMonth:'2026-03',applicationDay:'last',applicationOrder:'fees_interest_principal',note:'Raise'})});assert.equal(version.statusCode,303,version.body)
  assert.equal((await app.inject({method:'POST',url:`/mortgages/${mortgageId}/activate`,headers,payload:form({csrfToken})})).statusCode,303)
  const statement=await app.inject({method:'POST',url:`/mortgages/${mortgageId}/statements`,headers,payload:form({csrfToken,periodStart:'2026-02-01',periodEnd:'2026-02-28',openingPrincipal:'100000',openingInterest:'0',openingFees:'0',openingUnapplied:'0',interestCharged:'1000',feesCharged:'0',employeePayment:'2000',employerPayment:'0',voluntaryPayment:'0',institutionCredit:'0',otherPayment:'0',principalApplied:'1000',interestApplied:'1000',feesApplied:'0',principalAdjustment:'0',interestAdjustment:'0',feesAdjustment:'0',closingPrincipal:'99000',closingInterest:'0',closingFees:'0',closingUnapplied:'0',note:''})})
  assert.equal(statement.statusCode,303,statement.body)
  const scenario=await app.inject({method:'POST',url:`/mortgages/${mortgageId}/scenarios`,headers,payload:form({csrfToken,name:'Extra payments',notes:'',componentKind:'monthly_extra',componentAmount:'500',componentDate:'',componentStart:'2026-03-01',componentEnd:'',componentDay:'last',componentMonth:''})});assert.equal(scenario.statusCode,303,scenario.body)
  detail=await app.inject({method:'GET',url:`/mortgages/${mortgageId}`,headers});assert.equal(detail.statusCode,200,detail.body);assert.match(detail.body,/Statement history/);assert.match(detail.body,/Projected principal and cumulative interest/);assert.match(detail.body,/Extra payments/)
  const dashboard=await app.inject({method:'GET',url:'/dashboard',headers});assert.equal(dashboard.statusCode,200,dashboard.body);assert.match(dashboard.body,/Mortgage liabilities/);assert.match(dashboard.body,/Home mortgage/)
  const foreign=(await database.pool.query(`INSERT INTO mortgages(user_id,name,original_principal_minor,origination_date,term_months) VALUES($1,'Private',10000,'2026-01-01',12) RETURNING id`,[otherId])).rows[0].id
  assert.equal((await app.inject({method:'GET',url:`/mortgages/${foreign}`,headers})).statusCode,404)
})
