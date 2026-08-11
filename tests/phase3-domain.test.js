import assert from 'node:assert/strict'
import test from 'node:test'
import { behavioralRate, goalProgress, projectGoal, projectedShare, requiredMonthlyContribution } from '../src/lib/goal-calculations.js'

test('goal progress and percentage shares remain exact', () => {
  assert.deepEqual(goalProgress(12500n, 10000n), {
    allocatedMinor: 12500n, targetMinor: 10000n, remainingMinor: 0n, progressBasisPoints: 12500n, visualPercent: 100
  })
  assert.equal(projectedShare(12345n, 3333), 4114n)
})

test('behavioral rate zero-fills active calendar months', () => {
  assert.deepEqual(behavioralRate([1000n, 0n, -100n], 3), { totalMinor: 900n, activeMonths: 3, monthlyMinor: 300n })
})

test('goal projections apply dated injections before month-end contributions', () => {
  const result = projectGoal({ today: '2026-08-11', allocatedMinor: 1000n, targetMinor: 10000n,
    monthlyNumerator: 1000n, injections: [{ date: '2026-10-15', amountMinor: 7000n }] })
  assert.equal(result.eta, '2026-10-15')
  assert.equal(projectGoal({ today: '2026-08-11', allocatedMinor: 0n, targetMinor: 2000n,
    monthlyNumerator: 1000n }).eta, '2026-09-30')
})

test('required monthly contribution subtracts injections before exact ceiling', () => {
  assert.equal(requiredMonthlyContribution({ today: '2026-08-11', targetDate: '2026-10-20', allocatedMinor: 1000n,
    targetMinor: 10000n, injections: [{ date: '2026-09-01', amountMinor: 4000n }] }), 1667n)
  assert.equal(requiredMonthlyContribution({ today: '2026-08-11', targetDate: '2026-07-01', allocatedMinor: 0n,
    targetMinor: 1000n }), null)
})
