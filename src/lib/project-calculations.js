export function taskProgress(tasks) {
  const eligible = tasks.filter((task) => task.status !== 'canceled')
  const totalWeight = eligible.reduce((sum, task) => sum + BigInt(task.weight ?? 1), 0n)
  const completedWeight = eligible.filter((task) => task.status === 'completed')
    .reduce((sum, task) => sum + BigInt(task.weight ?? 1), 0n)
  const basisPoints = totalWeight ? completedWeight * 10000n / totalWeight : null
  return { totalWeight, completedWeight, basisPoints,
    visualPercent: basisPoints === null ? 0 : Number((basisPoints > 10000n ? 10000n : basisPoints) / 100n) }
}

export function projectCostSummary({ originalMinor = 0n, items = [], actualMinor = 0n }) {
  const original = BigInt(originalMinor ?? 0); const actual = BigInt(actualMinor ?? 0)
  const current = items.filter((item) => item.status !== 'canceled' && item.estimatedMinor !== null)
    .reduce((sum, item) => sum + BigInt(item.estimatedMinor), 0n)
  return { originalMinor: original, currentMinor: current, actualMinor: actual,
    remainingMinor: current > actual ? current - actual : 0n,
    estimateVarianceMinor: current - original, actualVarianceMinor: actual - original,
    overEstimateMinor: actual > current ? actual - current : 0n }
}

export function projectFundingSummary({ currentEstimateMinor, actualMinor, creditActualMinor = 0n,
  creditDrawMinor = 0n, fundBalanceMinor = 0n, targetOverrideMinor = null }) {
  const estimate = BigInt(currentEstimateMinor); const actual = BigInt(actualMinor)
  const reserve = BigInt(fundBalanceMinor); const credit = BigInt(creditActualMinor); const drawn = BigInt(creditDrawMinor)
  const plannedRemaining = estimate > actual ? estimate - actual : 0n
  const unpaidCredit = credit > drawn ? credit - drawn : 0n
  const derivedTarget = plannedRemaining + unpaidCredit
  const target = targetOverrideMinor === null ? derivedTarget : BigInt(targetOverrideMinor)
  const basisPoints = target > 0n ? reserve * 10000n / target : null
  return { plannedRemainingMinor: plannedRemaining, unpaidCreditMinor: unpaidCredit,
    derivedTargetMinor: derivedTarget, targetMinor: target, fundBalanceMinor: reserve,
    shortfallMinor: target > reserve ? target - reserve : 0n, excessMinor: reserve > target ? reserve - target : 0n,
    basisPoints, visualPercent: basisPoints === null ? 100 : Number((basisPoints > 10000n ? 10000n : basisPoints) / 100n) }
}

export function cumulativeProjectSeries({ months, baselineItems = [], currentItems = [], actuals = [] }) {
  const add = (rows, month, field) => rows.filter((row) => row.date?.slice(0, 7) === month)
    .reduce((sum, row) => sum + BigInt(row[field]), 0n)
  let baseline = 0n; let current = 0n; let actual = 0n
  return months.map((month) => {
    baseline += add(baselineItems, month, 'amountMinor')
    current += add(currentItems, month, 'amountMinor')
    actual += add(actuals, month, 'amountMinor')
    return { month, baselineMinor: baseline, currentMinor: current, actualMinor: actual }
  })
}
