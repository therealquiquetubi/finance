import assert from 'node:assert/strict'
import test from 'node:test'
import { cumulativeProjectSeries, projectCostSummary, projectFundingSummary, taskProgress } from '../src/lib/project-calculations.js'

test('weighted task progress excludes canceled work', () => {
  assert.deepEqual(taskProgress([{ status: 'completed', weight: 3 }, { status: 'in_progress', weight: 1 },
    { status: 'canceled', weight: 10 }]), { totalWeight: 4n, completedWeight: 3n,
    basisPoints: 7500n, visualPercent: 75 })
  assert.equal(taskProgress([]).basisPoints, null)
})

test('project cost totals preserve baseline and expose overruns', () => {
  const result = projectCostSummary({ originalMinor: 10000n, actualMinor: 14000n,
    items: [{ estimatedMinor: 9000n, status: 'planned' }, { estimatedMinor: 2000n, status: 'canceled' }] })
  assert.equal(result.currentMinor, 9000n); assert.equal(result.remainingMinor, 0n)
  assert.equal(result.estimateVarianceMinor, -1000n); assert.equal(result.actualVarianceMinor, 4000n)
  assert.equal(result.overEstimateMinor, 5000n)
})

test('project funding includes undrawn card commitments and supports an override', () => {
  const result = projectFundingSummary({ currentEstimateMinor: 100000n, actualMinor: 30000n,
    creditActualMinor: 20000n, creditDrawMinor: 5000n, fundBalanceMinor: 60000n })
  assert.equal(result.derivedTargetMinor, 85000n); assert.equal(result.shortfallMinor, 25000n)
  assert.equal(projectFundingSummary({ ...result, currentEstimateMinor: 100000n, actualMinor: 30000n,
    creditActualMinor: 20000n, creditDrawMinor: 5000n, fundBalanceMinor: 60000n,
    targetOverrideMinor: 50000n }).excessMinor, 10000n)
})

test('cumulative project series rolls exact monthly amounts forward', () => {
  assert.deepEqual(cumulativeProjectSeries({ months: ['2026-08','2026-09'],
    baselineItems: [{ date: '2026-08-10', amountMinor: 100n }],
    currentItems: [{ date: '2026-09-01', amountMinor: 120n }],
    actuals: [{ date: '2026-08-12', amountMinor: 80n }, { date: '2026-09-02', amountMinor: 30n }] }), [
    { month: '2026-08', baselineMinor: 100n, currentMinor: 0n, actualMinor: 80n },
    { month: '2026-09', baselineMinor: 100n, currentMinor: 120n, actualMinor: 110n }
  ])
})
