import assert from 'node:assert/strict'
import test from 'node:test'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { reverseTransaction } from '../src/modules/transactions/transactions.service.js'
import { createScheduledSeries } from '../src/modules/scheduled/scheduled.service.js'
import { closeStatement, createProfile, createStatement, importBatch, reopenRow, reopenStatement, resolveRows, saveReview } from '../src/modules/imports/imports.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

if (!process.env.TEST_DATABASE_URL) test('Phase 8 database behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
else test('statement imports remain staged, resolve atomically, reconcile exactly, and break after reversal', async context => {
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const userId=(await database.pool.query("INSERT INTO users(email,password_hash) VALUES('phase8@example.com','x') RETURNING id")).rows[0].id
  const otherId=(await database.pool.query("INSERT INTO users(email,password_hash) VALUES('phase8-other@example.com','x') RETURNING id")).rows[0].id
  const accountId=await createAccount(database.pool,{userId,timeZone:'America/Mexico_City',input:{name:'Checking',type:'checking',openingBalance:'0',openingDate:'2026-08-01'}})
  const incomeId=await createCategory(database.pool,{userId,input:{name:'Salary',kind:'income'}})
  const expenseId=await createCategory(database.pool,{userId,input:{name:'Food',kind:'expense'}})
  const scheduledId=await createScheduledSeries(database.pool,{userId,input:{name:'Expected salary',startDate:'2026-08-05',kind:'income',cadence:'one_time',totalAmount:'100',description:'Expected salary',accountId,categoryId:incomeId,splitAmount:'100'}})
  const statementId=await createStatement(database.pool,{userId,input:{accountId,periodFrom:'2026-08-01',periodThrough:'2026-08-31',openingBalance:'0',closingBalance:'60',notes:''}})
  const profileId=await createProfile(database.pool,{userId,input:{name:'Bank CSV',accountClass:'asset',defaultAccountId:accountId,delimiter:',',encoding:'utf8',dateFormat:'YYYY-MM-DD',decimalSeparator:'.',amountMode:'signed',ledgerDateField:'transaction',signMultiplier:'1',postingDateColumn:'0',transactionDateColumn:'0',descriptionColumn:'1',amountColumn:'2',debitColumn:'',creditColumn:'',externalIdColumn:'3',runningBalanceColumn:''}})
  const csv=Buffer.from('date,description,amount,id\n2026-08-05,Salary,100.00,pay-1\n2026-08-06,Lunch,-40.00,food-1\n')
  await importBatch(database.pool,{userId,statementId,profileId,filename:'august.csv',buffer:csv})
  assert.equal((await database.pool.query('SELECT count(*) FROM transactions WHERE user_id=$1',[userId])).rows[0].count,'0','import never posts silently')
  await assert.rejects(importBatch(database.pool,{userId,statementId,profileId,filename:'copy.csv',buffer:csv}),/exact file/i)
  const rows=(await database.pool.query('SELECT * FROM statement_import_rows WHERE statement_id=$1 ORDER BY source_ordinal',[statementId])).rows
  await saveReview(database.pool,{userId,rowId:rows[0].id,input:{resolution:'scheduled',scheduledSeriesId:scheduledId,scheduledOccurrenceDate:'2026-08-05',note:''}})
  await saveReview(database.pool,{userId,rowId:rows[1].id,input:{resolution:'post',kind:'expense',categoryId:expenseId,splitAmount:'40.00',note:''}})
  await resolveRows(database.pool,{userId,statementId,rowIds:rows.map(row=>row.id),timeZone:'America/Mexico_City'})
  assert.equal((await database.pool.query('SELECT count(*) FROM transactions WHERE user_id=$1',[userId])).rows[0].count,'2')
  assert.equal((await database.pool.query("SELECT count(*) FROM scheduled_occurrence_actions WHERE series_id=$1 AND action='posted'",[scheduledId])).rows[0].count,'1')
  await closeStatement(database.pool,{userId,statementId,note:'Matches bank statement'})
  assert.equal((await database.pool.query('SELECT status FROM account_statements WHERE id=$1',[statementId])).rows[0].status,'closed')
  await assert.rejects(database.pool.query("UPDATE statement_import_rows SET status='reviewed' WHERE id=$1",[rows[0].id]),/closed statement/i)
  await assert.rejects(database.pool.query('INSERT INTO account_statements(user_id,account_id) VALUES($1,$2)',[otherId,accountId]),/foreign key/i)
  const linked=(await database.pool.query('SELECT transaction_id FROM statement_import_row_actions WHERE row_id=$1',[rows[0].id])).rows[0].transaction_id
  await reverseTransaction(database.pool,{userId,transactionId:linked})
  assert.equal((await database.pool.query('SELECT status FROM account_statements WHERE id=$1',[statementId])).rows[0].status,'broken')
  assert.equal((await database.pool.query("SELECT count(*) FROM statement_reconciliation_actions WHERE statement_id=$1 AND action='broken'",[statementId])).rows[0].count,'1')
  await reopenStatement(database.pool,{userId,statementId,note:'Repair reversed link'})
  await assert.rejects(closeStatement(database.pool,{userId,statementId,note:''}),/reversed/i)
  await reopenRow(database.pool,{userId,rowId:rows[0].id,note:'Choose replacement'})
  assert.equal((await database.pool.query('SELECT status FROM statement_import_rows WHERE id=$1',[rows[0].id])).rows[0].status,'pending')
  assert.equal((await database.pool.query("SELECT action FROM statement_import_row_actions WHERE row_id=$1 ORDER BY id DESC LIMIT 1",[rows[0].id])).rows[0].action,'reopened')
})
