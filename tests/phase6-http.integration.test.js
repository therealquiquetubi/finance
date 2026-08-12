import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { createCsrfToken,issueSession } from '../src/modules/auth/auth.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

const form=(payload)=>new URLSearchParams(payload).toString()
if(!process.env.TEST_DATABASE_URL)test('Phase 6 HTTP behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('projection pages enforce security, save live overlays, and remain read only',async(context)=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('phase6@example.com','x') RETURNING id`)).rows[0].id
  const otherId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('phase6-other@example.com','x') RETURNING id`)).rows[0].id
  const asset=(await database.pool.query(`INSERT INTO ledger_accounts(user_id,account_class) VALUES($1,'asset') RETURNING id`,[userId])).rows[0].id
  const accountId=(await database.pool.query(`INSERT INTO accounts(user_id,ledger_account_id,name,type) VALUES($1,$2,'Main checking','checking') RETURNING id`,[userId,asset])).rows[0].id
  const income=(await database.pool.query(`INSERT INTO ledger_accounts(user_id,account_class) VALUES($1,'income') RETURNING id`,[userId])).rows[0].id
  const categoryId=(await database.pool.query(`INSERT INTO categories(user_id,ledger_account_id,name,kind) VALUES($1,$2,'Bonus','income') RETURNING id`,[userId,income])).rows[0].id
  const config=testConfig(),session=await issueSession(database.pool,{userId,ttlSeconds:config.auth.sessionTtlSeconds}),csrfToken=createCsrfToken(session.token,config.auth.cookieSecret)
  const headers={origin:config.app.origin,cookie:`${config.auth.sessionCookieName}=${session.token}`,'content-type':'application/x-www-form-urlencoded'}
  const app=await buildApp({config,pool:database.pool,logger:false});context.after(()=>app.close())
  assert.equal((await app.inject({method:'GET',url:'/projections'})).statusCode,302)
  let page=await app.inject({method:'GET',url:'/projections',headers});assert.equal(page.statusCode,200,page.body);assert.match(page.body,/Committed expectations/);assert.match(page.body,/Monthly baseline/)
  assert.equal((await app.inject({method:'POST',url:'/projections/settings',headers,payload:form({incomeGrowth:'5',expenseGrowth:'4'})})).statusCode,403)
  const settings=await app.inject({method:'POST',url:'/projections/settings',headers,payload:form({csrfToken,defaultIncomeAccountId:accountId,defaultExpenseAccountId:accountId,defaultGoalAccountId:accountId,incomeGrowth:'5',expenseGrowth:'4'})})
  assert.equal(settings.statusCode,303,settings.body)
  const created=await app.inject({method:'POST',url:'/projections/scenarios',headers,payload:form({csrfToken,name:'Year-end upside',notes:'Bonus alternative',incomeGrowth:'6',expenseGrowth:'4'})})
  assert.equal(created.statusCode,303,created.body);const scenarioId=created.headers.location.split('/').at(-1)
  const adjustment=await app.inject({method:'POST',url:`/projections/scenarios/${scenarioId}/adjustments`,headers,payload:form({csrfToken,kind:'income',mode:'',label:'Extra Christmas bonus',amount:'10000',effectiveFrom:'2026-12-15',effectiveThrough:'',categoryId,accountId,insideBudget:'on'})})
  assert.equal(adjustment.statusCode,303,adjustment.body)
  page=await app.inject({method:'GET',url:`/projections?scenario=${scenarioId}`,headers});assert.equal(page.statusCode,200,page.body);assert.match(page.body,/Year-end upside/);assert.match(page.body,/Scenario comparison/)
  const foreign=(await database.pool.query(`INSERT INTO projection_scenarios(user_id,name) VALUES($1,'Private') RETURNING id`,[otherId])).rows[0].id
  assert.equal((await app.inject({method:'GET',url:`/projections/scenarios/${foreign}`,headers})).statusCode,404)
  assert.equal((await database.pool.query(`SELECT count(*) FROM transactions WHERE user_id=$1`,[userId])).rows[0].count,'0')
})
