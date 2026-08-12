import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAnnualGrowth, budgetResidualEvents, carriedBudgetMonths, runProjection } from '../src/lib/projection-engine.js'

test('annual projection growth uses exact January steps', () => {
  assert.equal(applyAnnualGrowth(10001n, 500, 1), 10501n)
  assert.equal(applyAnnualGrowth(10000n, -10000, 2), 0n)
  const months = carriedBudgetMonths({ fromMonth: '2026-12', months: 3, incomeGrowthBasisPoints: 1000,
    budgetItems: [{ month: '2026-12', categoryId: 1, kind: 'income', amountMinor: 100000n }] })
  assert.equal(months[1].items[0].amountMinor, 110000n)
})

test('explicit budgets replace carried plans and residuals avoid scheduled duplication', () => {
  const months = carriedBudgetMonths({ fromMonth: '2026-08', months: 3, budgetItems: [
    { month: '2026-08', categoryId: 1, kind: 'expense', amountMinor: 100000n },
    { month: '2026-10', categoryId: 1, kind: 'expense', amountMinor: 140000n }
  ] })
  assert.equal(months[1].items[0].amountMinor, 100000n); assert.equal(months[2].items[0].amountMinor, 140000n)
  const events = budgetResidualEvents({ today: '2026-08-11', budgetMonths: months,
    activity: [{ month: '2026-08', categoryId: 1, amountMinor: 75000n }], defaultExpenseAccountId: 9 })
  assert.equal(events[0].date, '2026-08-11'); assert.equal(events[0].amountMinor, 25000n)
})

test('projection separates committed and planned cash and preserves transfer neutrality', () => {
  const result = runProjection({ today: '2026-08-11', months: 1, accounts: [
    { id: 1, balanceMinor: 100000n, accountClass: 'asset', liquid: true },
    { id: 2, balanceMinor: 0n, accountClass: 'asset', liquid: true }
  ], events: [
    { date: '2026-08-12', layer: 'committed', kind: 'transfer', accountId: 1, destinationAccountId: 2, amountMinor: 20000n },
    { date: '2026-08-13', layer: 'planned', kind: 'expense', accountId: 1, amountMinor: 30000n }
  ] })
  assert.equal(result.committed.rows[0].cashMinor, 100000n)
  assert.equal(result.planned.rows[0].cashMinor, 70000n)
  assert.equal(result.committed.rows[0].netWorthMinor, 100000n)
})

test('fund projections retain intent, cap feasibility, and continue through cash shortfalls', () => {
  const result = runProjection({ today: '2026-08-11', months: 1, accounts: [
    { id: 1, balanceMinor: 50000n, accountClass: 'asset', liquid: true }
  ], events: [
    { date: '2026-08-12', layer: 'planned', kind: 'fund_request', accountId: 1, amountMinor: 60000n, label: 'Goal' },
    { date: '2026-08-13', layer: 'planned', kind: 'expense', accountId: 1, amountMinor: 70000n, label: 'Repair' }
  ] })
  assert.equal(result.planned.rows[0].intendedReservedMinor, 60000n)
  assert.equal(result.planned.rows[0].feasibleReservedMinor, 50000n)
  assert.deepEqual(result.planned.warnings.map((item) => item.code), ['deferred_allocation', 'negative_account'])
})
