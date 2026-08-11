import assert from 'node:assert/strict'
import test from 'node:test'
import { todayInTimeZone } from '../src/lib/dates.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { findGoal } from '../src/modules/goals/goals.repository.js'
import { allocateToFund, createGoal, releaseFromFund, transferBetweenFunds } from '../src/modules/goals/goals.service.js'
import { applyOccurrenceFunding, createFundingTemplate, expectedFunding, fundingReview } from '../src/modules/scheduled-funding/scheduled-funding.service.js'
import { listScheduledSeries } from '../src/modules/scheduled/scheduled.repository.js'
import { createScheduledSeries, postOccurrence } from '../src/modules/scheduled/scheduled.service.js'
import { reverseTransaction } from '../src/modules/transactions/transactions.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

const timeZone = 'America/Mexico_City'
async function user(pool, email) {
  return (await pool.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'test') RETURNING id`, [email])).rows[0].id
}

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 3 PostgreSQL behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('fund allocations remain virtual, bounded by cash, movable, and append-only', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = await user(database.pool, 'funds@example.com'); const today = todayInTimeZone(timeZone)
    const accountId = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '1000', openingDate: today
    } })
    const firstId = await createGoal(database.pool, { userId, timeZone, input: { name: 'Emergency', targetAmount: '2000', openedOn: today } })
    const secondId = await createGoal(database.pool, { userId, timeZone, input: { name: 'Travel', targetAmount: '800', openedOn: today } })
    const first = await findGoal(database.pool, userId, firstId); const second = await findGoal(database.pool, userId, secondId)
    const before = Number((await database.pool.query(`SELECT count(*) AS count FROM transactions WHERE user_id = $1`, [userId])).rows[0].count)
    await allocateToFund(database.pool, { userId, fundId: first.fund_id, timeZone,
      input: { accountId, amount: '600', effectiveDate: today } })
    assert.equal(Number((await database.pool.query(`SELECT count(*) AS count FROM transactions WHERE user_id = $1`, [userId])).rows[0].count), before)
    await assert.rejects(allocateToFund(database.pool, { userId, fundId: second.fund_id, timeZone,
      input: { accountId, amount: '401', effectiveDate: today } }), /enough unallocated/)
    await transferBetweenFunds(database.pool, { userId, timeZone, input: { sourceFundId: first.fund_id,
      destinationFundId: second.fund_id, accountId, amount: '100', effectiveDate: today } })
    await releaseFromFund(database.pool, { userId, fundId: first.fund_id, timeZone,
      input: { accountId, amount: '50', effectiveDate: today } })
    assert.equal((await findGoal(database.pool, userId, firstId)).allocated_minor, '45000')
    assert.equal((await findGoal(database.pool, userId, secondId)).allocated_minor, '10000')
    await assert.rejects(database.pool.query(`UPDATE fund_allocation_entries SET amount_minor = 1 WHERE user_id = $1`, [userId]), /immutable/)
  })

  test('expected income earmarks project by percentage and apply actual receipts explicitly', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = await user(database.pool, 'bonus@example.com'); const today = todayInTimeZone(timeZone)
    const accountId = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Payroll', type: 'checking', openingBalance: '0', openingDate: today
    } })
    const categoryId = await createCategory(database.pool, { userId, input: { name: 'Bonus', kind: 'income' } })
    const goalId = await createGoal(database.pool, { userId, timeZone, input: { name: 'Home', targetAmount: '5000', openedOn: today } })
    const goal = await findGoal(database.pool, userId, goalId)
    const seriesId = await createScheduledSeries(database.pool, { userId, input: { name: 'Christmas bonus', startDate: today,
      kind: 'income', cadence: 'one_time', totalAmount: '1000', description: 'Christmas bonus', accountId,
      categoryId, splitAmount: '1000' } })
    await createFundingTemplate(database.pool, { userId, seriesId, timeZone,
      input: { effectiveFrom: today, fundId: goal.fund_id, sharePercent: '60' } })
    const projected = await expectedFunding(database.pool, { userId,
      seriesList: await listScheduledSeries(database.pool, userId), from: today, through: today })
    assert.equal(projected[0].amountMinor, 60000n)
    const transactionId = await postOccurrence(database.pool, { userId, seriesId, date: today, timeZone,
      input: { kind: 'income', transactionDate: today, description: 'Actual bonus', accountId,
        totalAmount: '1200', categoryId, splitAmount: '1200' } })
    const review = await fundingReview(database.pool, { userId, seriesId, date: today })
    assert.equal(review.suggestions[0].amountMinor, 72000n)
    await applyOccurrenceFunding(database.pool, { userId, seriesId, date: today, timeZone,
      input: { fundId: goal.fund_id, amount: '720' } })
    assert.equal((await findGoal(database.pool, userId, goalId)).allocated_minor, '72000')
    await assert.rejects(applyOccurrenceFunding(database.pool, { userId, seriesId, date: today, timeZone,
      input: { fundId: goal.fund_id, amount: '1' } }), /already been allocated/)
    await reverseTransaction(database.pool, { userId, transactionId })
    assert.equal((await fundingReview(database.pool, { userId, seriesId, date: today })).reconciliationRequired, true)
  })
}
