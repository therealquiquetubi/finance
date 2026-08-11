import assert from 'node:assert/strict'
import test from 'node:test'
import { monthForTimeZone, todayInTimeZone } from '../src/lib/dates.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCategory, archiveCategory } from '../src/modules/categories/categories.service.js'
import { budgetCategoryReport } from '../src/modules/budgets/budgets.repository.js'
import { copyPreviousBudget, saveBudget } from '../src/modules/budgets/budgets.service.js'
import { createScheduledSeries, generateSeriesOccurrences, matchOccurrence, postOccurrence, reopenOccurrence, skipOccurrence } from '../src/modules/scheduled/scheduled.service.js'
import { correctTransaction, createTransaction, reverseTransaction } from '../src/modules/transactions/transactions.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

const timeZone = 'America/Mexico_City'

async function user(pool, email) {
  return (await pool.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'test') RETURNING id`, [email])).rows[0].id
}

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 2 PostgreSQL behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('monthly budgets are independent, copy once, lock history, and report ledger actuals', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = await user(database.pool, 'budget@example.com')
    const income = await createCategory(database.pool, { userId, input: { name: 'Salary', kind: 'income' } })
    const expense = await createCategory(database.pool, { userId, input: { name: 'Food', kind: 'expense' } })
    const archived = await createCategory(database.pool, { userId, input: { name: 'Old', kind: 'expense' } })
    await saveBudget(database.pool, { userId, month: '2026-08', timeZone, now: new Date('2026-08-11T12:00:00Z'), input: {
      categoryId: [income, expense, archived], plannedAmount: ['1000', '300', '25'], notes: 'Baseline'
    } })
    await archiveCategory(database.pool, { userId, categoryId: archived })
    assert.deepEqual(await copyPreviousBudget(database.pool, { userId, month: '2026-09', timeZone,
      now: new Date('2026-08-11T12:00:00Z') }), { copied: true, count: 2, skipped: 1 })
    assert.equal((await copyPreviousBudget(database.pool, { userId, month: '2026-09', timeZone,
      now: new Date('2026-08-11T12:00:00Z') })).reason, 'target_has_items')
    assert.throws(() => saveBudget(database.pool, { userId, month: '2026-07', timeZone,
      now: new Date('2026-08-11T12:00:00Z'), input: { categoryId: expense, plannedAmount: '1' } }), /read-only/)

    const account = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '0', openingDate: '2026-08-01'
    } })
    await createTransaction(database.pool, { userId, timeZone, input: { kind: 'expense', transactionDate: '2026-08-10',
      description: 'Lunch', accountId: account, totalAmount: '12.00', categoryId: expense, splitAmount: '12.00' } })
    await createTransaction(database.pool, { userId, timeZone, input: { kind: 'expense', transactionDate: '2026-07-10',
      description: 'Prior lunch', accountId: account, totalAmount: '99.00', categoryId: expense, splitAmount: '99.00' } })
    const report = await budgetCategoryReport(database.pool, userId, '2026-08')
    assert.equal(report.find((row) => String(row.id) === String(expense)).actual_minor, '1200')
  })

  test('scheduled occurrences post atomically, match, skip, reopen, and never auto-post', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = await user(database.pool, 'schedule@example.com')
    const today = todayInTimeZone(timeZone); const month = monthForTimeZone(timeZone)
    const account = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Cash', type: 'cash', openingBalance: '0', openingDate: `${month}-01`
    } })
    const category = await createCategory(database.pool, { userId, input: { name: 'Work', kind: 'income' } })
    const recurring = await createScheduledSeries(database.pool, { userId, input: { name: 'Client', startDate: `${month}-01`,
      kind: 'income', cadence: 'monthly', dayOne: Number(today.slice(-2)), totalAmount: '50.00', description: 'Invoice',
      accountId: account, categoryId: category, splitAmount: '50.00' } })
    assert.equal(Number((await database.pool.query(`SELECT count(*) AS count FROM transactions WHERE user_id = $1`, [userId])).rows[0].count), 0)
    const transactionId = await postOccurrence(database.pool, { userId, seriesId: recurring, date: today, timeZone })
    assert.ok(transactionId)
    assert.equal((await database.pool.query(`SELECT action FROM scheduled_occurrence_actions WHERE series_id = $1`, [recurring])).rows[0].action, 'posted')
    const replacement = await correctTransaction(database.pool, { userId, transactionId, timeZone, input: {
      kind: 'income', transactionDate: today, description: 'Invoice corrected', accountId: account,
      totalAmount: '55', categoryId: category, splitAmount: '55'
    } })
    let generated = await generateSeriesOccurrences(database.pool, { userId, seriesList: [{ id: recurring }], from: today, through: today })
    assert.equal(generated[0].state, 'corrected')
    await reverseTransaction(database.pool, { userId, transactionId: replacement })
    generated = await generateSeriesOccurrences(database.pool, { userId, seriesList: [{ id: recurring }], from: today, through: today })
    assert.equal(generated[0].state, 'reversed')
    assert.equal(await reopenOccurrence(database.pool, { userId, seriesId: recurring, date: today }), true)

    const oneTimeDate = today
    const oneTime = await createScheduledSeries(database.pool, { userId, input: { name: 'Bonus', startDate: oneTimeDate,
      kind: 'income', cadence: 'one_time', totalAmount: '70', description: 'Bonus', accountId: account,
      categoryId: category, splitAmount: '70' } })
    const real = await createTransaction(database.pool, { userId, timeZone, input: { kind: 'income', transactionDate: today,
      description: 'Real bonus', accountId: account, totalAmount: '75', categoryId: category, splitAmount: '75' } })
    assert.equal(await matchOccurrence(database.pool, { userId, seriesId: oneTime, date: today, transactionId: real }), real)

    const skipped = await createScheduledSeries(database.pool, { userId, input: { name: 'Maybe', startDate: today,
      kind: 'income', cadence: 'one_time', totalAmount: '1', description: 'Maybe', accountId: account,
      categoryId: category, splitAmount: '1' } })
    assert.equal(await skipOccurrence(database.pool, { userId, seriesId: skipped, date: today, note: 'Not now' }), true)
    assert.equal(await reopenOccurrence(database.pool, { userId, seriesId: skipped, date: today }), true)
    await assert.rejects(database.pool.query(
      `UPDATE scheduled_occurrence_actions SET note = 'changed' WHERE series_id = $1`, [skipped]
    ), /immutable/)
  })
}
