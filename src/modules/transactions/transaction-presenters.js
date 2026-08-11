import { displayAccountBalance, formatMoney } from '../../lib/money.js'

export function dateValue(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

export function kindLabel(kind) {
  return ({ income: 'Income', expense: 'Expense', transfer: 'Transfer',
    opening_balance: 'Opening balance', reversal: 'Reversal' })[kind] ?? kind
}

export function presentTransactionRow(row) {
  return { ...row, date: dateValue(row.transaction_date), kindLabel: kindLabel(row.kind),
    amount: formatMoney(row.amount_minor, { currency: true }) }
}

export function presentTransaction(transaction) {
  const amountMinor = transaction.entries.reduce((largest, entry) => {
    const amount = BigInt(entry.amount_minor)
    const absolute = amount < 0n ? -amount : amount
    return absolute > largest ? absolute : largest
  }, 0n)
  return {
    ...transaction,
    date: dateValue(transaction.transaction_date),
    kindLabel: kindLabel(transaction.kind),
    amount: formatMoney(amountMinor, { currency: true }),
    canCorrect: transaction.kind !== 'reversal' && !transaction.reversal_id,
    entries: transaction.entries.map((entry) => ({ ...entry,
      label: entry.account_name ?? entry.category_name ?? 'Opening balance equity',
      amount: formatMoney(entry.amount_minor, { currency: true }) }))
  }
}

export function transactionToFormValues(transaction) {
  const values = { kind: transaction.kind, transactionDate: dateValue(transaction.transaction_date),
    description: transaction.description, notes: transaction.notes ?? '' }
  const accountEntries = transaction.entries.filter((entry) => entry.account_id)
  const categoryEntries = transaction.entries.filter((entry) => entry.category_id)
  if (transaction.kind === 'transfer') {
    const source = accountEntries.find((entry) => BigInt(entry.amount_minor) < 0n)
    const destination = accountEntries.find((entry) => BigInt(entry.amount_minor) > 0n)
    values.sourceAccountId = source?.account_id
    values.destinationAccountId = destination?.account_id
    values.totalAmount = formatMoney(source ? -BigInt(source.amount_minor) : 0n)
  } else if (transaction.kind === 'opening_balance') {
    const account = accountEntries[0]
    values.accountId = account?.account_id
    values.totalAmount = formatMoney(account
      ? displayAccountBalance(account.account_class, account.amount_minor) : 0n)
  } else {
    const account = accountEntries[0]
    values.accountId = account?.account_id
    values.totalAmount = formatMoney(account ? (BigInt(account.amount_minor) < 0n
      ? -BigInt(account.amount_minor) : BigInt(account.amount_minor)) : 0n)
    values.categoryId = categoryEntries.map((entry) => String(entry.category_id))
    values.splitAmount = categoryEntries.map((entry) => {
      const amount = BigInt(entry.amount_minor)
      return formatMoney(amount < 0n ? -amount : amount)
    })
  }
  return values
}
