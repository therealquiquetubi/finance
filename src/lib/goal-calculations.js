import { monthBounds, shiftMonth } from './dates.js'

export function ceilDiv(numerator, denominator) {
  const left = BigInt(numerator); const right = BigInt(denominator)
  if (right <= 0n) throw new Error('Denominator must be positive')
  if (left <= 0n) return 0n
  return (left + right - 1n) / right
}

export function goalProgress(allocatedMinor, targetMinor) {
  const allocated = BigInt(allocatedMinor); const target = BigInt(targetMinor)
  if (target <= 0n) throw new Error('Goal target must be positive')
  const remaining = allocated >= target ? 0n : target - allocated
  const basisPoints = allocated * 10000n / target
  return { allocatedMinor: allocated, targetMinor: target, remainingMinor: remaining,
    progressBasisPoints: basisPoints, visualPercent: Number(basisPoints > 10000n ? 100n : basisPoints / 100n) }
}

export function projectedShare(amountMinor, basisPoints) {
  const amount = BigInt(amountMinor); const share = BigInt(basisPoints)
  if (amount < 0n || share < 0n || share > 10000n) throw new Error('Invalid funding share')
  return amount * share / 10000n
}

export function behavioralRate(monthTotals, activeMonths) {
  if (!Number.isInteger(activeMonths) || activeMonths < 1) throw new Error('Active months must be positive')
  const totalMinor = monthTotals.reduce((total, value) => total + BigInt(value), 0n)
  return { totalMinor, activeMonths, monthlyMinor: totalMinor / BigInt(activeMonths) }
}

function dateAtMonthEnd(month) { return monthBounds(month).through }

export function projectGoal({ today, allocatedMinor, targetMinor, monthlyNumerator, monthlyDenominator = 1,
  injections = [], horizonMonths = 120 }) {
  let balance = BigInt(allocatedMinor); const target = BigInt(targetMinor)
  if (balance >= target) return { eta: today, reached: true, months: 0 }
  const numerator = BigInt(monthlyNumerator ?? 0); const denominator = BigInt(monthlyDenominator)
  const byMonth = new Map()
  for (const injection of injections) {
    if (injection.date < today) continue
    const month = injection.date.slice(0, 7)
    if (!byMonth.has(month)) byMonth.set(month, [])
    byMonth.get(month).push({ date: injection.date, amountMinor: BigInt(injection.amountMinor) })
  }
  const startMonth = today.slice(0, 7)
  let contributionRemainder = 0n
  for (let offset = 0; offset < horizonMonths; offset += 1) {
    const month = shiftMonth(startMonth, offset)
    const dated = (byMonth.get(month) ?? []).sort((a, b) => a.date.localeCompare(b.date))
    for (const injection of dated) {
      balance += injection.amountMinor
      if (balance >= target) return { eta: injection.date, reached: true, months: offset }
    }
    if (numerator > 0n) {
      contributionRemainder += numerator
      balance += contributionRemainder / denominator
      contributionRemainder %= denominator
    }
    if (balance >= target) return { eta: dateAtMonthEnd(month), reached: true, months: offset + 1 }
  }
  return { eta: null, reached: false, months: horizonMonths }
}

export function requiredMonthlyContribution({ today, targetDate, allocatedMinor, targetMinor, injections = [] }) {
  const remaining = BigInt(targetMinor) - BigInt(allocatedMinor)
  if (remaining <= 0n) return 0n
  if (!targetDate || targetDate < today) return null
  const currentMonth = today.slice(0, 7); const targetMonth = targetDate.slice(0, 7)
  const [cy, cm] = currentMonth.split('-').map(Number); const [ty, tm] = targetMonth.split('-').map(Number)
  const opportunities = (ty - cy) * 12 + tm - cm + 1
  if (opportunities < 1) return null
  const expected = injections.filter((item) => item.date >= today && item.date <= targetDate)
    .reduce((sum, item) => sum + BigInt(item.amountMinor), 0n)
  return ceilDiv(remaining > expected ? remaining - expected : 0n, BigInt(opportunities))
}
