import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCsrfToken, issueSession } from '../src/modules/auth/auth.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

const form=payload=>new URLSearchParams(payload).toString()
function multipart(boundary,fields,file) {
  const parts=[]
  for(const [name,value] of Object.entries(fields))parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
  parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="statement.csv"\r\nContent-Type: text/csv\r\n\r\n${file}\r\n--${boundary}--\r\n`)
  return Buffer.from(parts.join(''))
}

if(!process.env.TEST_DATABASE_URL)test('Phase 8 HTTP behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('statement pages enforce auth/CSRF and accept a bounded multipart CSV',async context=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=(await database.pool.query("INSERT INTO users(email,password_hash) VALUES('phase8-http@example.com','x') RETURNING id")).rows[0].id
  const config=testConfig(),session=await issueSession(database.pool,{userId,ttlSeconds:config.auth.sessionTtlSeconds}),csrfToken=createCsrfToken(session.token,config.auth.cookieSecret)
  const headers={origin:config.app.origin,cookie:`${config.auth.sessionCookieName}=${session.token}`,'content-type':'application/x-www-form-urlencoded'}
  const accountId=await createAccount(database.pool,{userId,timeZone:config.finance.timeZone,input:{name:'Checking',type:'checking',openingBalance:'0',openingDate:'2026-08-01'}})
  const app=await buildApp({config,pool:database.pool,logger:false});context.after(()=>app.close())
  assert.equal((await app.inject({method:'GET',url:'/imports'})).statusCode,302)
  assert.equal((await app.inject({method:'POST',url:'/imports',headers,payload:form({accountId})})).statusCode,403)
  const profile=await app.inject({method:'POST',url:'/imports/profiles',headers,payload:form({csrfToken,name:'HTTP CSV',accountClass:'asset',defaultAccountId:accountId,delimiter:',',encoding:'utf8',dateFormat:'YYYY-MM-DD',decimalSeparator:'.',amountMode:'signed',ledgerDateField:'transaction',signMultiplier:'1',postingDateColumn:'0',transactionDateColumn:'0',descriptionColumn:'1',amountColumn:'2',debitColumn:'',creditColumn:'',externalIdColumn:'3',runningBalanceColumn:''})})
  assert.equal(profile.statusCode,303,profile.body)
  const profileId=(await database.pool.query('SELECT id FROM statement_import_profiles WHERE user_id=$1',[userId])).rows[0].id
  const created=await app.inject({method:'POST',url:'/imports',headers,payload:form({csrfToken,accountId,periodFrom:'2026-08-01',periodThrough:'2026-08-31',openingBalance:'0',closingBalance:'25',notes:''})})
  assert.equal(created.statusCode,303,created.body);const statementId=created.headers.location.split('/').at(-1)
  const boundary='phase8-boundary',payload=multipart(boundary,{csrfToken,profileId},'date,description,amount,id\n2026-08-05,Deposit,25.00,http-1\n')
  const uploaded=await app.inject({method:'POST',url:`/imports/${statementId}/upload`,headers:{origin:config.app.origin,cookie:headers.cookie,'content-type':`multipart/form-data; boundary=${boundary}`},payload})
  assert.equal(uploaded.statusCode,303,uploaded.body)
  const page=await app.inject({method:'GET',url:`/imports/${statementId}`,headers});assert.equal(page.statusCode,200,page.body);assert.match(page.body,/Deposit/);assert.match(page.body,/\$25\.00 MXN/);assert.match(page.body,/Difference/)
})
