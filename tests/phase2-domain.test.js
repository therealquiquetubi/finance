import assert from 'node:assert/strict'
import test from 'node:test'
import { categoryVariance, formatRate, occurrenceAccountEffects, savingsSummary } from '../src/lib/financial-calculations.js'
import { isPastMonth, monthBounds, shiftMonth } from '../src/lib/dates.js'
import { generateOccurrences, occursOn } from '../src/lib/recurrence.js'

test('budget savings, rates, and category variances stay exact', () => {
  assert.deepEqual(savingsSummary(10000n, 7500n), {
    incomeMinor: 10000n, expenseMinor: 7500n, savingsMinor: 2500n, savingsRateBasisPoints: 2500n
  })
  assert.equal(savingsSummary(0n, 100n).savingsRateBasisPoints, null)
  assert.equal(formatRate(-1250n), '-12.50%')
  assert.deepEqual(categoryVariance('expense', 1000n, 1200n).remainingMinor, -200n)
  assert.deepEqual(categoryVariance('income', 1000n, 1200n).remainingMinor, 200n)
})

test('month helpers handle short months and application-timezone locking', () => {
  assert.deepEqual(monthBounds('2028-02'), { from: '2028-02-01', through: '2028-02-29' })
  assert.equal(shiftMonth('2026-01', -1), '2025-12')
  assert.equal(isPastMonth('2026-07', 'America/Mexico_City', new Date('2026-08-01T06:00:00Z')), true)
})

test('supported recurrence cadences clamp and anchor correctly', () => {
  const base = { kind: 'expense', amountMinor: 100n }
  assert.equal(occursOn({ ...base, cadence: 'weekly' }, '2026-01-01', '2026-01-15'), true)
  assert.equal(occursOn({ ...base, cadence: 'biweekly' }, '2026-01-01', '2026-01-08'), false)
  assert.equal(occursOn({ ...base, cadence: 'monthly', dayOne: 31 }, '2026-01-31', '2026-02-28'), true)
  assert.equal(occursOn({ ...base, cadence: 'twice_monthly', dayOne: 15, dayTwo: 32 }, '2026-01-01', '2026-02-28'), true)
  assert.equal(occursOn({ ...base, cadence: 'yearly' }, '2024-02-29', '2025-02-28'), true)
  assert.equal(occursOn({ ...base, cadence: 'one_time' }, '2026-04-03', '2026-04-03'), true)
})

test('occurrence generation respects versions, end dates, and limits', () => {
  const series = { id: 4, startDate: '2026-01-01', endDate: '2026-02-20' }
  const versions = [
    { id: 1, effectiveFrom: '2026-01-01', cadence: 'monthly', dayOne: 5, kind: 'income', amountMinor: 1n },
    { id: 2, effectiveFrom: '2026-02-01', cadence: 'monthly', dayOne: 10, kind: 'income', amountMinor: 2n }
  ]
  assert.deepEqual(generateOccurrences({ series, versions, from: '2026-01-01', through: '2026-03-31' }).map((item) => item.date), ['2026-01-05', '2026-02-10'])
  assert.throws(() => generateOccurrences({ series, versions, from: '2026-01-01', through: '2028-03-01' }), /24 months/)
})

test('forecast account effects preserve transfer neutrality', () => {
  const effects = occurrenceAccountEffects([
    { version: { kind: 'income', amount_minor: 1000, account_id: 1 } },
    { version: { kind: 'expense', amount_minor: 300, account_id: 1 } },
    { version: { kind: 'transfer', amount_minor: 200, account_id: 1, destination_account_id: 2 } }
  ])
  assert.deepEqual(Object.fromEntries(effects), { 1: 500n, 2: 200n })
})
