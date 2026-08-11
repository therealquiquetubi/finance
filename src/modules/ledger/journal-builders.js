import { sumMoney } from '../../lib/money.js'

export function assertBalancedEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    throw new Error('A transaction requires at least two entries')
  }
  const ids = new Set()
  for (const entry of entries) {
    if (BigInt(entry.amountMinor) === 0n) throw new Error('Journal entries cannot be zero')
    if (ids.has(String(entry.ledgerAccountId))) {
      throw new Error('A ledger account may appear only once in a transaction')
    }
    ids.add(String(entry.ledgerAccountId))
  }
  if (sumMoney(entries.map((entry) => entry.amountMinor)) !== 0n) {
    throw new Error('Journal entries must balance')
  }
  return entries
}

function categoryEntries(splits, sign) {
  return splits.map((split) => ({
    ledgerAccountId: split.ledgerAccountId,
    amountMinor: BigInt(split.amountMinor) * sign
  }))
}

export function buildExpenseJournal({ accountLedgerId, splits }) {
  const total = sumMoney(splits.map((split) => split.amountMinor))
  return assertBalancedEntries([
    { ledgerAccountId: accountLedgerId, amountMinor: -total },
    ...categoryEntries(splits, 1n)
  ])
}

export function buildIncomeJournal({ accountLedgerId, splits }) {
  const total = sumMoney(splits.map((split) => split.amountMinor))
  return assertBalancedEntries([
    { ledgerAccountId: accountLedgerId, amountMinor: total },
    ...categoryEntries(splits, -1n)
  ])
}

export function buildTransferJournal({ sourceLedgerId, destinationLedgerId, amountMinor }) {
  const amount = BigInt(amountMinor)
  return assertBalancedEntries([
    { ledgerAccountId: sourceLedgerId, amountMinor: -amount },
    { ledgerAccountId: destinationLedgerId, amountMinor: amount }
  ])
}

export function buildOpeningBalanceJournal({ accountLedgerId, equityLedgerId, accountClass, balanceMinor }) {
  const displayBalance = BigInt(balanceMinor)
  const ledgerAmount = accountClass === 'liability' ? -displayBalance : displayBalance
  return assertBalancedEntries([
    { ledgerAccountId: accountLedgerId, amountMinor: ledgerAmount },
    { ledgerAccountId: equityLedgerId, amountMinor: -ledgerAmount }
  ])
}
