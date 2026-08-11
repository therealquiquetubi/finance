import assert from 'node:assert/strict'
import test from 'node:test'
import { todayInTimeZone } from '../src/lib/dates.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { allocateToFund } from '../src/modules/goals/goals.service.js'
import { findProject, projectActualAllocations, projectDraws, projectPlan,
  projectScheduledAllocations } from '../src/modules/projects/projects.repository.js'
import { addCostItem, changeProjectStatus, createProject, createProjectDraw,
  setExpenseAllocations, setScheduledAllocations, updateCostItem } from '../src/modules/projects/projects.service.js'
import { createScheduledSeries } from '../src/modules/scheduled/scheduled.service.js'
import { correctTransaction, createTransaction, reverseTransaction } from '../src/modules/transactions/transactions.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

const timeZone = 'America/Mexico_City'
async function user(pool, email) {
  return (await pool.query(`INSERT INTO users (email,password_hash) VALUES ($1,'test') RETURNING id`, [email])).rows[0].id
}

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 4 PostgreSQL behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('projects baseline plans, expected costs, actual allocations, corrections, and explicit fund draws', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = await user(database.pool, 'projects@example.com'); const otherId = await user(database.pool, 'other-projects@example.com')
    const today = todayInTimeZone(timeZone)
    const accountId = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '2000', openingDate: today
    } })
    const cardId = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Credit card', type: 'credit_card', openingBalance: '0', openingDate: today
    } })
    const expenseCategoryId = await createCategory(database.pool, { userId, input: { name: 'Renovation', kind: 'expense' } })
    const projectId = await createProject(database.pool, { userId, timeZone, input: {
      name: 'Kitchen', description: 'Renovate the kitchen', fundMode: 'dedicated', fundName: 'Kitchen reserve', startDate: today
    } })
    const plan = await projectPlan(database.pool, userId, projectId); const phaseId = plan.phases[0].id
    const itemId = await addCostItem(database.pool, { userId, projectId, input: {
      phaseId, name: 'Cabinets', estimatedAmount: '500', plannedDate: today
    } })
    await changeProjectStatus(database.pool, { userId, projectId, status: 'active', input: {}, timeZone })
    assert.equal((await findProject(database.pool, userId, projectId)).original_budget_minor, '50000')
    await updateCostItem(database.pool, { userId, projectId, itemId, input: {
      name: 'Cabinets', status: 'committed', estimatedAmount: '650', plannedDate: today
    } })
    const changed = await projectPlan(database.pool, userId, projectId)
    assert.equal(changed.items[0].baseline_minor, '50000'); assert.equal(changed.items[0].estimated_minor, '65000')
    await assert.rejects(database.pool.query(`UPDATE project_cost_items SET baseline_minor=1 WHERE id=$1`, [itemId]), /baseline is immutable/)

    const project = await findProject(database.pool, userId, projectId)
    await allocateToFund(database.pool, { userId, fundId: project.fund_id, timeZone,
      input: { accountId, amount: '500', effectiveDate: today } })
    const seriesId = await createScheduledSeries(database.pool, { userId, input: {
      name: 'Countertop', startDate: today, kind: 'expense', cadence: 'one_time', totalAmount: '200',
      description: 'Countertop deposit', accountId, categoryId: expenseCategoryId, splitAmount: '200'
    } })
    await setScheduledAllocations(database.pool, { userId, projectId, seriesId, date: today,
      input: { costItemId: itemId, projectAmount: '200' } })
    assert.equal((await projectScheduledAllocations(database.pool, userId, projectId))[0].allocated_minor, '20000')

    const transactionId = await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'expense', transactionDate: today, description: 'Cabinet payment', accountId, totalAmount: '300',
      categoryId: expenseCategoryId, splitAmount: '300', projectAllocationMode: 'replace', projectId,
      projectCostItemId: itemId, projectAmount: '300'
    } })
    assert.equal((await projectActualAllocations(database.pool, userId, projectId))[0].allocated_minor, '30000')
    const replacementId = await correctTransaction(database.pool, { userId, transactionId, timeZone, input: {
      kind: 'expense', transactionDate: today, description: 'Correct cabinet payment', accountId,
      totalAmount: '350', categoryId: expenseCategoryId, splitAmount: '350'
    } })
    const corrected = (await projectActualAllocations(database.pool, userId, projectId))[0]
    assert.equal(String(corrected.effective_transaction_id), String(replacementId)); assert.equal(corrected.effective_amount_minor, '35000')
    await createProjectDraw(database.pool, { userId, projectId, timeZone, input: {
      expenseTransactionId: replacementId, paymentTransactionId: replacementId, accountId,
      amount: '300', effectiveDate: today, note: 'Paid from project reserve'
    } })
    assert.equal((await projectDraws(database.pool, userId, projectId))[0].amount_minor, '30000')
    const creditExpenseId = await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'expense', transactionDate: today, description: 'Cabinet hardware on card', accountId: cardId,
      totalAmount: '100', categoryId: expenseCategoryId, splitAmount: '100', projectAllocationMode: 'replace',
      projectId, projectCostItemId: itemId, projectAmount: '100'
    } })
    const cardPaymentId = await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'transfer', transactionDate: today, description: 'Pay project card charge',
      sourceAccountId: accountId, destinationAccountId: cardId, totalAmount: '100'
    } })
    await createProjectDraw(database.pool, { userId, projectId, timeZone, input: {
      expenseTransactionId: creditExpenseId, paymentTransactionId: cardPaymentId, accountId,
      amount: '100', effectiveDate: today
    } })
    assert.equal((await projectDraws(database.pool, userId, projectId)).length, 2)
    assert.equal(await setExpenseAllocations(database.pool, { userId: otherId, projectId, transactionId: replacementId,
      input: { costItemId: '', projectAmount: '1' } }), null)
    await reverseTransaction(database.pool, { userId, transactionId: replacementId })
    assert.ok((await projectActualAllocations(database.pool, userId, projectId))
      .some((row) => String(row.effective_transaction_id) === String(replacementId) && row.reversal_id))
  })
}
