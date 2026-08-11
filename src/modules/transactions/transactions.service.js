import { withTransaction } from '../../db/pool.js'
import { validateFinancialDate } from '../../lib/dates.js'
import { parseMoney, sumMoney } from '../../lib/money.js'
import { asArray, readId, readText } from '../../lib/validation.js'
import {
  buildExpenseJournal,
  buildIncomeJournal,
  buildOpeningBalanceJournal,
  buildTransferJournal
} from '../ledger/journal-builders.js'
import { findOrCreateOpeningEquity } from '../ledger/ledger.repository.js'
import { postJournal } from '../ledger/ledger.service.js'
import {
  findSelectableAccount,
  findSelectableCategories,
  findTransaction
} from './transactions.repository.js'
import { applyTransactionProjectInput } from '../projects/projects.service.js'

function formError(message, statusCode = 422) {
  return Object.assign(new Error(message), { statusCode })
}

async function buildCategoryTransaction(database, { userId, kind, input }) {
  const accountId = readId(input.accountId, 'Account')
  const account = await findSelectableAccount(database, userId, accountId)
  if (!account) throw formError('Choose an active account')

  const categoryIds = asArray(input.categoryId).map((value) => readId(value, 'Category'))
  const amounts = asArray(input.splitAmount)
  if (categoryIds.length === 0 || categoryIds.length !== amounts.length) {
    throw formError('Add at least one complete category split')
  }
  if (new Set(categoryIds).size !== categoryIds.length) {
    throw formError('Use each category only once')
  }

  const total = parseMoney(input.totalAmount)
  const splitAmounts = amounts.map((amount) => parseMoney(amount))
  if (sumMoney(splitAmounts) !== total) throw formError('Category splits must equal the total amount')

  const categories = await findSelectableCategories(database, userId, categoryIds, kind)
  if (categories.length !== categoryIds.length) throw formError(`Choose active ${kind} categories`)
  const categoriesById = new Map(categories.map((category) => [String(category.id), category]))
  const splits = categoryIds.map((id, index) => ({
    ledgerAccountId: categoriesById.get(String(id)).ledger_account_id,
    amountMinor: splitAmounts[index]
  }))

  return {
    entries: kind === 'expense'
      ? buildExpenseJournal({ accountLedgerId: account.ledger_account_id, splits })
      : buildIncomeJournal({ accountLedgerId: account.ledger_account_id, splits })
  }
}

async function buildTransfer(database, { userId, input }) {
  const sourceId = readId(input.sourceAccountId, 'Source account')
  const destinationId = readId(input.destinationAccountId, 'Destination account')
  if (sourceId === destinationId) throw formError('Source and destination accounts must differ')
  const [source, destination] = await Promise.all([
    findSelectableAccount(database, userId, sourceId),
    findSelectableAccount(database, userId, destinationId)
  ])
  if (!source || !destination) throw formError('Choose two active accounts')
  return {
    entries: buildTransferJournal({
      sourceLedgerId: source.ledger_account_id,
      destinationLedgerId: destination.ledger_account_id,
      amountMinor: parseMoney(input.totalAmount)
    })
  }
}

async function buildOpening(database, { userId, input }) {
  const account = await findSelectableAccount(database, userId, readId(input.accountId, 'Account'))
  if (!account) throw formError('Choose an active account')
  const balanceMinor = parseMoney(input.totalAmount, { allowNegative: true })
  const equityLedgerId = await findOrCreateOpeningEquity(database, userId)
  return {
    entries: buildOpeningBalanceJournal({
      accountLedgerId: account.ledger_account_id,
      equityLedgerId,
      accountClass: account.account_class,
      balanceMinor
    })
  }
}

export async function prepareJournal(database, { userId, input, timeZone, allowOpening = false }) {
  const allowedKinds = allowOpening
    ? ['income', 'expense', 'transfer', 'opening_balance']
    : ['income', 'expense', 'transfer']
  if (!allowedKinds.includes(input.kind)) throw formError('Choose a valid transaction type')

  const base = {
    userId,
    kind: input.kind,
    transactionDate: validateFinancialDate(input.transactionDate, { timeZone }),
    description: readText(input.description, { label: 'Description', maxLength: 200 }),
    notes: readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 })
  }
  let details
  if (input.kind === 'income' || input.kind === 'expense') {
    details = await buildCategoryTransaction(database, { userId, kind: input.kind, input })
  } else if (input.kind === 'transfer') {
    details = await buildTransfer(database, { userId, input })
  } else {
    details = await buildOpening(database, { userId, input })
  }
  return { ...base, ...details }
}

export function createTransaction(pool, { userId, input, timeZone }) {
  return withTransaction(pool, async (client) => {
    const journal = await prepareJournal(client, { userId, input, timeZone })
    const transactionId = await postJournal(client, journal)
    if (journal.kind === 'expense') await applyTransactionProjectInput(client, { userId, transactionId, input })
    return transactionId
  })
}

function assertCorrectable(original) {
  if (!original) return
  if (original.kind === 'reversal') throw formError('Reversal transactions cannot be changed', 409)
  if (original.reversal_id) throw formError('This transaction has already been reversed', 409)
}

async function postReversal(client, original, userId) {
  return postJournal(client, {
    userId,
    kind: 'reversal',
    transactionDate: original.transaction_date instanceof Date
      ? original.transaction_date.toISOString().slice(0, 10)
      : String(original.transaction_date),
    description: `Reversal — ${original.description}`.slice(0, 200),
    notes: `Reverses transaction #${original.id}`,
    reversalOfTransactionId: original.id,
    entries: original.entries.map((entry) => ({
      ledgerAccountId: entry.ledger_account_id,
      amountMinor: -BigInt(entry.amount_minor)
    }))
  })
}

export function correctTransaction(pool, { userId, transactionId, input, timeZone }) {
  return withTransaction(pool, async (client) => {
    const original = await findTransaction(client, userId, transactionId, { forUpdate: true })
    if (!original) return null
    assertCorrectable(original)
    const replacement = await prepareJournal(client, {
      userId,
      input,
      timeZone,
      allowOpening: original.kind === 'opening_balance'
    })
    await postReversal(client, original, userId)
    const replacementId = await postJournal(client, {
      ...replacement,
      replacementForTransactionId: original.id
    })
    if (replacement.kind === 'expense') await applyTransactionProjectInput(client, { userId, transactionId: replacementId, input })
    return replacementId
  })
}

export function reverseTransaction(pool, { userId, transactionId }) {
  return withTransaction(pool, async (client) => {
    const original = await findTransaction(client, userId, transactionId, { forUpdate: true })
    if (!original) return null
    assertCorrectable(original)
    return postReversal(client, original, userId)
  })
}
