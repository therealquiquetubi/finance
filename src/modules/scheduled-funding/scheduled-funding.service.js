import { withTransaction } from '../../db/pool.js'
import { databaseDate, todayInTimeZone } from '../../lib/dates.js'
import { projectedShare } from '../../lib/goal-calculations.js'
import { parseMoney } from '../../lib/money.js'
import { asArray, readId } from '../../lib/validation.js'
import { findFund, insertFundEvent, liquidAccount, liquidAccountAvailableAt } from '../goals/goals.repository.js'
import { findSeries, latestOccurrenceAction } from '../scheduled/scheduled.repository.js'
import { generateSeriesOccurrences, occurrenceFor } from '../scheduled/scheduled.service.js'
import { findTransaction } from '../transactions/transactions.repository.js'
import { fundingPlanForDate, insertFundingVersion, insertOccurrenceFundingVersion, realizedFundingEvent } from './scheduled-funding.repository.js'

function formError(message, statusCode = 422) { return Object.assign(new Error(message), { statusCode }) }

function validDate(value, label = 'effective date') {
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null
  if (!parsed || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
    throw formError(`Enter a valid ${label}`)
  }
  return value
}

function parsePercent(value) {
  const match = String(value ?? '').trim().match(/^(\d{1,3})(?:\.(\d{1,2}))?$/)
  if (!match) throw formError('Enter percentages from 0.01 through 100.00')
  const basisPoints = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  if (basisPoints < 1 || basisPoints > 10000) throw formError('Enter percentages from 0.01 through 100.00')
  return basisPoints
}

function parseShares(input, { allowEmpty = false, amountField = 'sharePercent' } = {}) {
  const ids = asArray(input.fundId).map((value) => String(value ?? '').trim())
  const values = asArray(input[amountField]).map((value) => String(value ?? '').trim())
  if (allowEmpty && ids.every((value) => !value) && values.every((value) => !value)) return []
  if (!ids.length || ids.length !== values.length) {
    throw formError('Add complete goal funding rows')
  }
  const pairs = ids.map((fundId, index) => ({ fundId, value: values[index] })).filter((pair) => pair.fundId || pair.value)
  if (!pairs.length || pairs.some((pair) => !pair.fundId || !pair.value)) throw formError('Add complete goal funding rows')
  const shares = pairs.map((pair) => ({ fundId: readId(pair.fundId, 'Goal'), basisPoints: parsePercent(pair.value) }))
  if (new Set(shares.map((share) => String(share.fundId))).size !== shares.length) throw formError('Use each goal only once')
  if (shares.reduce((sum, share) => sum + share.basisPoints, 0) > 10000) throw formError('Goal funding cannot exceed 100 percent')
  return shares
}

async function validateIncomeSeries(client, userId, seriesId, date, { forUpdate = false } = {}) {
  const series = await findSeries(client, userId, seriesId, { forUpdate })
  if (!series) return null
  const version = series.versions.filter((item) => databaseDate(item.effective_from) <= date).at(-1)
  if (!version || version.kind !== 'income') throw formError('Only expected income can fund goals')
  return series
}

async function validateFunds(client, userId, shares) {
  for (const share of [...shares].sort((a, b) => Number(a.fundId) - Number(b.fundId))) {
    const fund = await findFund(client, userId, share.fundId, { forUpdate: true })
    if (!fund || fund.archived_at) throw formError('Choose active goals')
  }
}

export function createFundingTemplate(pool, { userId, seriesId, input, timeZone }) {
  const today = todayInTimeZone(timeZone); const effectiveFrom = validDate(input.effectiveFrom || today)
  if (effectiveFrom < today) throw formError('Funding plan changes must take effect today or later')
  const shares = parseShares(input, { allowEmpty: true })
  return withTransaction(pool, async (client) => {
    if (!await validateIncomeSeries(client, userId, seriesId, effectiveFrom, { forUpdate: true })) return null
    await validateFunds(client, userId, shares)
    await insertFundingVersion(client, { userId, seriesId, effectiveFrom, shares })
    return seriesId
  })
}

export function overrideOccurrenceFunding(pool, { userId, seriesId, date, input }) {
  const shares = parseShares(input)
  return withTransaction(pool, async (client) => {
    if (!await validateIncomeSeries(client, userId, seriesId, date, { forUpdate: true })) return null
    if (!await occurrenceFor(client, { userId, seriesId, date })) return null
    await validateFunds(client, userId, shares)
    await insertOccurrenceFundingVersion(client, { userId, seriesId, date, mode: 'custom', shares })
    return seriesId
  })
}

export function excludeOccurrenceFunding(pool, { userId, seriesId, date }) {
  return withTransaction(pool, async (client) => {
    if (!await validateIncomeSeries(client, userId, seriesId, date, { forUpdate: true })) return null
    if (!await occurrenceFor(client, { userId, seriesId, date })) return null
    await insertOccurrenceFundingVersion(client, { userId, seriesId, date, mode: 'excluded' })
    return seriesId
  })
}

async function receiptFor(database, userId, seriesId, date, { forUpdate = false } = {}) {
  const action = await latestOccurrenceAction(database, userId, seriesId, date, { forUpdate })
  if (!action || !['posted', 'matched'].includes(action.action) || action.effective_reversal_id) return null
  const transaction = await findTransaction(database, userId, action.effective_transaction_id, { forUpdate })
  if (!transaction || transaction.kind !== 'income' || transaction.reversal_id) return null
  const accountEntry = transaction.entries.find((entry) => entry.account_id && ['checking', 'savings', 'cash'].includes(entry.account_type))
  if (!accountEntry || BigInt(accountEntry.amount_minor) <= 0n) throw formError('The linked income must arrive in a liquid account', 409)
  return { action, transaction, accountId: accountEntry.account_id, amountMinor: BigInt(accountEntry.amount_minor) }
}

export async function fundingReview(database, { userId, seriesId, date }) {
  const occurrence = await occurrenceFor(database, { userId, seriesId, date })
  if (!occurrence || occurrence.version.kind !== 'income') return null
  const [plan, receipt, realized] = await Promise.all([
    fundingPlanForDate(database, userId, seriesId, date), receiptFor(database, userId, seriesId, date),
    realizedFundingEvent(database, userId, seriesId, date)
  ])
  return { occurrence, plan, receipt, realized,
    reconciliationRequired: Boolean(realized && (!receipt || String(receipt.transaction.id) !== String(realized.source_transaction_id)
      || receipt.amountMinor !== BigInt(realized.source_amount_minor) || String(receipt.accountId) !== String(realized.source_account_id))),
    suggestions: receipt ? plan.shares.map((share) => ({ ...share,
      amountMinor: projectedShare(receipt.amountMinor, share.basisPoints) })) : [] }
}

export function applyOccurrenceFunding(pool, { userId, seriesId, date, input, timeZone }) {
  const ids = asArray(input.fundId); const amounts = asArray(input.amount)
  if (!ids.length || ids.length !== amounts.length) throw formError('Add complete goal allocation rows')
  const entries = ids.map((id, index) => ({ fundId: readId(id, 'Goal'), amountMinor: parseMoney(amounts[index]) }))
  if (new Set(entries.map((entry) => String(entry.fundId))).size !== entries.length) throw formError('Use each goal only once')
  return withTransaction(pool, async (client) => {
    if (!await validateIncomeSeries(client, userId, seriesId, date, { forUpdate: true })) return null
    if (await realizedFundingEvent(client, userId, seriesId, date)) throw formError('This income has already been allocated', 409)
    const receipt = await receiptFor(client, userId, seriesId, date, { forUpdate: true })
    if (!receipt) throw formError('Post or match the income before allocating it', 409)
    const total = entries.reduce((sum, entry) => sum + entry.amountMinor, 0n)
    if (total > receipt.amountMinor) throw formError('Goal allocations cannot exceed the actual income')
    await validateFunds(client, userId, entries)
    const account = await liquidAccount(client, userId, receipt.accountId, { forUpdate: true })
    if (!account || account.archived_at) throw formError('The receiving account must remain active')
    const today = todayInTimeZone(timeZone)
    const available = await liquidAccountAvailableAt(client, userId, receipt.accountId, today)
    if (BigInt(available.balance_minor) - BigInt(available.allocated_minor) < total) {
      throw formError('The receiving account no longer has enough unallocated cash')
    }
    return insertFundEvent(client, { userId, kind: 'income_allocation', date: today,
      note: `Allocated from ${receipt.transaction.description}`, source: { seriesId, occurrenceDate: date,
        transactionId: receipt.transaction.id, amountMinor: receipt.amountMinor, accountId: receipt.accountId },
      entries: entries.map((entry) => ({ ...entry, accountId: receipt.accountId })) })
  })
}

export async function expectedFunding(database, { userId, seriesList, from, through }) {
  const occurrences = await generateSeriesOccurrences(database, { userId, seriesList, from, through,
    maxMonths: 120, maxOccurrences: 25000 })
  const injections = []
  for (const occurrence of occurrences) {
    if (occurrence.version.kind !== 'income' || occurrence.state !== 'unresolved') continue
    if (await realizedFundingEvent(database, userId, occurrence.seriesId, occurrence.date)) continue
    const plan = await fundingPlanForDate(database, userId, occurrence.seriesId, occurrence.date)
    if (plan.excluded) continue
    for (const share of plan.shares) injections.push({ fundId: share.fundId, fundName: share.fundName,
      seriesId: occurrence.seriesId, seriesName: occurrence.series.name, date: occurrence.date,
      amountMinor: projectedShare(occurrence.version.amount_minor, share.basisPoints), basisPoints: share.basisPoints })
  }
  return injections
}
