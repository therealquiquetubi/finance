import assert from 'node:assert/strict'
import test from 'node:test'
import {buildApp} from '../src/app.js'
import {createCsrfToken,issueSession} from '../src/modules/auth/auth.service.js'
import {createIsolatedTestDatabase} from './helpers/test-database.js'
import {testConfig} from './helpers/build-test-app.js'

const form=(payload)=>new URLSearchParams(payload).toString()
if(!process.env.TEST_DATABASE_URL)test('Phase 7 HTTP behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('scenario-planning pages enforce security and expose accessible decision workflow',async(context)=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('phase7-http@example.com','x') RETURNING id`)).rows[0].id
  const config=testConfig(),session=await issueSession(database.pool,{userId,ttlSeconds:config.auth.sessionTtlSeconds}),csrfToken=createCsrfToken(session.token,config.auth.cookieSecret)
  const headers={origin:config.app.origin,cookie:`${config.auth.sessionCookieName}=${session.token}`,'content-type':'application/x-www-form-urlencoded'}
  const app=await buildApp({config,pool:database.pool,logger:false});context.after(()=>app.close())
  assert.equal((await app.inject({method:'GET',url:'/scenario-planning'})).statusCode,302)
  assert.equal((await app.inject({method:'POST',url:'/scenario-planning',headers,payload:form({name:'Unsafe'})})).statusCode,403)
  const created=await app.inject({method:'POST',url:'/scenario-planning',headers,payload:form({csrfToken,name:'Home decision',notes:'Rent or buy',horizon:'12',simulationRuns:'250'})})
  assert.equal(created.statusCode,303,created.body);const familyId=created.headers.location.split('/').at(-1)
  const branch=await app.inject({method:'POST',url:`/scenario-planning/${familyId}/branches`,headers,payload:form({csrfToken,name:'Continue renting'})});assert.equal(branch.statusCode,303,branch.body)
  let page=await app.inject({method:'GET',url:`/scenario-planning/${familyId}`,headers});assert.equal(page.statusCode,200,page.body);assert.match(page.body,/Decision tree/);assert.match(page.body,/Continue renting/);assert.match(page.body,/Scorecard/)
  const evaluated=await app.inject({method:'POST',url:`/scenario-planning/${familyId}/evaluate`,headers,payload:form({csrfToken})});assert.equal(evaluated.statusCode,200,evaluated.body);assert.match(evaluated.body,/Comparison results/);assert.match(evaluated.body,/P10/)
  assert.equal((await database.pool.query(`SELECT count(*) FROM transactions WHERE user_id=$1`,[userId])).rows[0].count,'0')
})
