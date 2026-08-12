import assert from 'node:assert/strict'
import test from 'node:test'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

if(!process.env.TEST_DATABASE_URL)test('Phase 6 database behavior',{skip:'TEST_DATABASE_URL is not configured'},()=>{})
else test('projection settings and live scenarios are user scoped and never create ledger facts',async(context)=>{
  const database=await createIsolatedTestDatabase();context.after(()=>database.close())
  const first=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('p6-a@example.com','x') RETURNING id`)).rows[0].id
  const second=(await database.pool.query(`INSERT INTO users(email,password_hash) VALUES('p6-b@example.com','x') RETURNING id`)).rows[0].id
  const ledger=(await database.pool.query(`INSERT INTO ledger_accounts(user_id,account_class) VALUES($1,'asset') RETURNING id`,[first])).rows[0].id
  const account=(await database.pool.query(`INSERT INTO accounts(user_id,ledger_account_id,name,type) VALUES($1,$2,'Main','checking') RETURNING id`,[first,ledger])).rows[0].id
  const categoryLedger=(await database.pool.query(`INSERT INTO ledger_accounts(user_id,account_class) VALUES($1,'income') RETURNING id`,[first])).rows[0].id
  const category=(await database.pool.query(`INSERT INTO categories(user_id,ledger_account_id,name,kind) VALUES($1,$2,'Bonus','income') RETURNING id`,[first,categoryLedger])).rows[0].id
  await database.pool.query(`INSERT INTO projection_profiles(user_id,default_income_account_id,default_expense_account_id,default_goal_account_id,income_growth_basis_points)
    VALUES($1,$2,$2,$2,500)`,[first,account])
  const scenario=(await database.pool.query(`INSERT INTO projection_scenarios(user_id,name,is_active) VALUES($1,'Raise',true) RETURNING id`,[first])).rows[0].id
  await database.pool.query(`INSERT INTO projection_scenario_adjustments(user_id,scenario_id,kind,label,effective_from,amount_minor,category_id,account_id)
    VALUES($1,$2,'income','Expected raise','2026-12-15',100000,$3,$4)`,[first,scenario,category,account])
  assert.equal((await database.pool.query(`SELECT count(*) FROM transactions WHERE user_id=$1`,[first])).rows[0].count,'0')
  await assert.rejects(database.pool.query(`INSERT INTO projection_scenario_adjustments(user_id,scenario_id,kind,label,effective_from,amount_minor,category_id,account_id)
    VALUES($1,$2,'income','Cross user','2026-12-15',100,$3,$4)`,[second,scenario,category,account]),/foreign key|violates/i)
  await assert.rejects(database.pool.query(`INSERT INTO projection_scenarios(user_id,name,is_active) VALUES($1,'Second active',true)`,[first]),/unique/i)
})
