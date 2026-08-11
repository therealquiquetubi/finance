import { withTransaction } from '../../db/pool.js'
import { validateFinancialDate } from '../../lib/dates.js'
import { parseMoney } from '../../lib/money.js'
import { readText } from '../../lib/validation.js'
import { buildOpeningBalanceJournal } from '../ledger/journal-builders.js'
import { findOrCreateOpeningEquity } from '../ledger/ledger.repository.js'
import { postJournal } from '../ledger/ledger.service.js'
import {
  archiveAccount as archiveAccountRecord,
  findAccount,
  insertAccount,
  insertLedgerAccount,
  updateAccount,
  updateLedgerClass
} from './accounts.repository.js'

export const ACCOUNT_TYPES = Object.freeze({
  checking: { label: 'Checking', accountClass: 'asset' },
  savings: { label: 'Savings', accountClass: 'asset' },
  cash: { label: 'Cash', accountClass: 'asset' },
  credit_card: { label: 'Credit card', accountClass: 'liability' },
  loan: { label: 'Loan', accountClass: 'liability' },
  other_asset: { label: 'Other asset', accountClass: 'asset' },
  other_liability: { label: 'Other liability', accountClass: 'liability' }
})

function validateAccountInput(input) {
  const name = readText(input.name, { label: 'Account name', maxLength: 100 })
  if (!ACCOUNT_TYPES[input.type]) throw new Error('Choose a valid account type')
  return { name, type: input.type, accountClass: ACCOUNT_TYPES[input.type].accountClass }
}

export async function createAccount(pool, { userId, input, timeZone }) {
  const values = validateAccountInput(input)
  const openingBalance = input.openingBalance?.trim()
    ? parseMoney(input.openingBalance, { allowNegative: true, allowZero: true })
    : 0n
  const openingDate = validateFinancialDate(input.openingDate, { timeZone })

  return withTransaction(pool, async (client) => {
    const ledgerAccountId = await insertLedgerAccount(client, { userId, accountClass: values.accountClass })
    const accountId = await insertAccount(client, { userId, ledgerAccountId, ...values })
    if (openingBalance !== 0n) {
      const equityLedgerId = await findOrCreateOpeningEquity(client, userId)
      await postJournal(client, {
        userId,
        kind: 'opening_balance',
        transactionDate: openingDate,
        description: `Opening balance — ${values.name}`,
        notes: null,
        entries: buildOpeningBalanceJournal({
          accountLedgerId: ledgerAccountId,
          equityLedgerId,
          accountClass: values.accountClass,
          balanceMinor: openingBalance
        })
      })
    }
    return accountId
  })
}

export async function editAccount(pool, { userId, accountId, input }) {
  const values = validateAccountInput(input)
  return withTransaction(pool, async (client) => {
    const account = await findAccount(client, userId, accountId, { forUpdate: true })
    if (!account) return null
    if (account.archived_at) throw Object.assign(new Error('Archived accounts cannot be edited'), { statusCode: 409 })
    if (['checking', 'savings', 'cash'].includes(account.type) && !['checking', 'savings', 'cash'].includes(values.type)) {
      const allocations = await client.query(
        `SELECT COALESCE(sum(amount_minor), 0) AS amount_minor FROM fund_allocation_entries
         WHERE user_id = $1 AND account_id = $2`, [userId, accountId]
      )
      if (BigInt(allocations.rows[0].amount_minor) !== 0n) {
        throw Object.assign(new Error('Move or release this account’s fund allocations before changing its type'), { statusCode: 409 })
      }
    }
    if (account.account_class !== values.accountClass) {
      if (BigInt(account.entry_count) > 0n) {
        throw Object.assign(new Error('An account with transaction history cannot change between asset and liability'), { statusCode: 409 })
      }
      await updateLedgerClass(client, account.ledger_account_id, values.accountClass)
    }
    await updateAccount(client, { userId, accountId, name: values.name, type: values.type })
    return accountId
  })
}

export async function archiveAccount(pool, { userId, accountId, confirmed }) {
  if (!confirmed) throw Object.assign(new Error('Confirm that you want to archive this account'), { statusCode: 422 })
  return withTransaction(pool, async (client) => {
    const account = await findAccount(client, userId, accountId, { forUpdate: true })
    if (!account) return null
    const allocations = await client.query(
      `SELECT COALESCE(sum(amount_minor), 0) AS amount_minor FROM fund_allocation_entries
       WHERE user_id = $1 AND account_id = $2`, [userId, accountId]
    )
    if (BigInt(allocations.rows[0].amount_minor) !== 0n) {
      throw Object.assign(new Error('Move or release all fund allocations before archiving this account'), { statusCode: 409 })
    }
    if (!account.archived_at) await archiveAccountRecord(client, { userId, accountId })
    return account
  })
}
