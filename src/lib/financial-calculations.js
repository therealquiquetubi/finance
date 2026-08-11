import { sumMoney } from './money.js'

export function savingsSummary(income, expenses) {
  const incomeMinor = BigInt(income)
  const expenseMinor = BigInt(expenses)
  const savingsMinor = incomeMinor - expenseMinor
  return {
    incomeMinor,
    expenseMinor,
    savingsMinor,
    savingsRateBasisPoints: incomeMinor === 0n ? null : (savingsMinor * 10000n) / incomeMinor
  }
}

export function categoryVariance(kind, planned, actual) {
  const plannedMinor = BigInt(planned)
  const actualMinor = BigInt(actual)
  const remainingMinor = kind === 'income'
    ? actualMinor - plannedMinor
    : plannedMinor - actualMinor
  return { plannedMinor, actualMinor, remainingMinor, varianceMinor: actualMinor - plannedMinor }
}

export function totalByKind(items, kind, field = 'planned_minor') {
  return sumMoney(items.filter((item) => item.kind === kind).map((item) => item[field] ?? 0))
}

export function formatRate(basisPoints) {
  if (basisPoints === null || basisPoints === undefined) return 'N/A'
  const points = BigInt(basisPoints)
  const sign = points < 0n ? '-' : ''
  const absolute = points < 0n ? -points : points
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}%`
}

export function occurrenceAccountEffects(occurrences) {
  const effects = new Map()
  const add = (id, amount) => effects.set(String(id), (effects.get(String(id)) ?? 0n) + BigInt(amount))
  for (const occurrence of occurrences) {
    const version = occurrence.version
    const amount = BigInt(version.amount_minor ?? version.amountMinor)
    if (version.kind === 'income') add(version.account_id, amount)
    if (version.kind === 'expense') add(version.account_id, -amount)
    if (version.kind === 'transfer') {
      add(version.account_id, -amount)
      add(version.destination_account_id, amount)
    }
  }
  return effects
}
