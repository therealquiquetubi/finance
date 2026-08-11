import { withTransaction } from '../../db/pool.js'
import { databaseDate, todayInTimeZone, validateFinancialDate } from '../../lib/dates.js'
import { parseMoney, sumMoney } from '../../lib/money.js'
import { generateOccurrences, validateScheduleRule } from '../../lib/recurrence.js'
import { asArray, readId, readText } from '../../lib/validation.js'
import { postJournal } from '../ledger/ledger.service.js'
import { prepareJournal } from '../transactions/transactions.service.js'
import { findTransaction } from '../transactions/transactions.repository.js'
import { addOccurrenceAction, findSeries, insertSeries, insertVersion, latestOccurrenceAction } from './scheduled.repository.js'
import { occurrenceActions } from './scheduled.repository.js'

function formError(message, statusCode = 422) { return Object.assign(new Error(message), { statusCode }) }

function validDate(value, label = 'Date') {
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null
  if (!parsed || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
    throw formError(`Enter a valid ${label.toLowerCase()}`)
  }
  return value
}

async function parseRule(database, { userId, input, effectiveFrom }) {
  const cadence = input.cadence
  const kind = input.kind
  const amountMinor = parseMoney(input.totalAmount)
  const accountId = readId(input.accountId ?? input.sourceAccountId, kind === 'transfer' ? 'Source account' : 'Account')
  const destinationAccountId = kind === 'transfer' ? readId(input.destinationAccountId, 'Destination account') : null
  const dayOne = ['monthly', 'twice_monthly'].includes(cadence) ? Number(input.dayOne) : null
  const dayTwo = cadence === 'twice_monthly' ? Number(input.dayTwo) : null
  const rule = validateScheduleRule({ kind, cadence, amountMinor, accountId, destinationAccountId, dayOne, dayTwo,
    effectiveFrom: validDate(effectiveFrom, 'effective date'),
    description: readText(input.description, { label: 'Description', maxLength: 200 }),
    notes: readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 }) })
  if (kind === 'transfer' && accountId === destinationAccountId) throw formError('Source and destination accounts must differ')
  const accountIds = destinationAccountId ? [accountId, destinationAccountId] : [accountId]
  const accounts = await database.query(
    `SELECT count(*) AS count FROM accounts WHERE user_id = $1 AND id = ANY($2::bigint[]) AND archived_at IS NULL`, [userId, accountIds]
  )
  if (Number(accounts.rows[0].count) !== accountIds.length) throw formError('Choose active accounts')
  const categoryIds = kind === 'transfer' ? [] : asArray(input.categoryId).map((value) => readId(value, 'Category'))
  const amounts = kind === 'transfer' ? [] : asArray(input.splitAmount)
  if (kind !== 'transfer' && (!categoryIds.length || categoryIds.length !== amounts.length)) throw formError('Add at least one complete category split')
  if (new Set(categoryIds).size !== categoryIds.length) throw formError('Use each category only once')
  const splitAmounts = amounts.map((value) => parseMoney(value))
  if (sumMoney(splitAmounts) !== amountMinor && kind !== 'transfer') throw formError('Category splits must equal the total amount')
  if (categoryIds.length) {
    const categories = await database.query(
      `SELECT count(*) AS count FROM categories WHERE user_id = $1 AND id = ANY($2::bigint[]) AND kind = $3 AND archived_at IS NULL`,
      [userId, categoryIds, kind]
    )
    if (Number(categories.rows[0].count) !== categoryIds.length) throw formError(`Choose active ${kind} categories`)
  }
  return { rule, splits: categoryIds.map((categoryId, index) => ({ categoryId, amountMinor: splitAmounts[index] })) }
}

export function createScheduledSeries(pool, { userId, input }) {
  const startDate = validDate(input.startDate, 'start date')
  return withTransaction(pool, async (client) => {
    const parsed = await parseRule(client, { userId, input, effectiveFrom: startDate })
    const name = readText(input.name, { label: 'Name', maxLength: 100 })
    return insertSeries(client, { userId, input: { ...input, name, startDate }, ...parsed })
  })
}

export function addScheduledVersion(pool, { userId, seriesId, input, timeZone }) {
  return withTransaction(pool, async (client) => {
    const series = await findSeries(client, userId, seriesId, { forUpdate: true })
    if (!series) return null
    const today = todayInTimeZone(timeZone)
    const effectiveFrom = series.series_type === 'one_time'
      ? databaseDate(series.start_date)
      : validDate(input.effectiveFrom || today, 'effective date')
    if (effectiveFrom < today) throw formError('Rule changes must take effect today or later')
    if (effectiveFrom < databaseDate(series.start_date)) throw formError('Rule changes cannot predate the series')
    const parsed = await parseRule(client, { userId, input, effectiveFrom })
    if ((series.series_type === 'one_time') !== (parsed.rule.cadence === 'one_time')) throw formError('The schedule type cannot be changed')
    await insertVersion(client, { userId, seriesId, ...parsed })
    return seriesId
  })
}

export async function occurrenceFor(database, { userId, seriesId, date }) {
  const series = await findSeries(database, userId, seriesId)
  if (!series) return null
  const occurrence = generateOccurrences({
    series: { id: series.id, startDate: databaseDate(series.start_date), endDate: series.end_date ? databaseDate(series.end_date) : null },
    versions: series.versions.map((version) => ({ ...version, effectiveFrom: databaseDate(version.effective_from),
      amountMinor: BigInt(version.amount_minor), dayOne: version.day_one, dayTwo: version.day_two })),
    from: date, through: date
  })[0]
  return occurrence ? { series, ...occurrence } : null
}

export async function generateSeriesOccurrences(database, { userId, seriesList, from, through, maxMonths = 24, maxOccurrences = 1000 }) {
  const occurrences = []
  for (const summary of seriesList) {
    const series = summary.versions ? summary : await findSeries(database, userId, summary.id)
    if (!series) continue
    const generated = generateOccurrences({
      series: { id: series.id, startDate: databaseDate(series.start_date), endDate: series.end_date ? databaseDate(series.end_date) : null },
      versions: series.versions.map((version) => ({ ...version, effectiveFrom: databaseDate(version.effective_from),
        amountMinor: BigInt(version.amount_minor), dayOne: version.day_one, dayTwo: version.day_two })),
      from, through, maxMonths, maxOccurrences
    })
    if (occurrences.length + generated.length > maxOccurrences) {
      throw formError(`Occurrence result cannot exceed ${maxOccurrences} items`)
    }
    occurrences.push(...generated.map((occurrence) => ({ ...occurrence, series })))
  }
  const actions = await occurrenceActions(database, userId, seriesList.map((series) => series.id), from, through)
  const actionMap = new Map(actions.map((action) => [`${action.series_id}:${databaseDate(action.occurrence_date)}`, action]))
  return occurrences.map((occurrence) => {
    const latestAction = actionMap.get(`${occurrence.seriesId}:${occurrence.date}`) ?? null
    let state = latestAction?.action ?? 'unresolved'
    if (latestAction && ['posted', 'matched'].includes(latestAction.action)) {
      if (latestAction.effective_reversal_id) state = 'reversed'
      else if (String(latestAction.effective_transaction_id) !== String(latestAction.transaction_id)) state = 'corrected'
    }
    if (latestAction?.action === 'reopened') state = 'unresolved'
    return { ...occurrence, latestAction, state }
  }).sort((a, b) => a.date.localeCompare(b.date) || Number(a.seriesId) - Number(b.seriesId))
}

function assertResolvable(latest) {
  if (!latest || latest.action === 'reopened') return
  if ((latest.action === 'posted' || latest.action === 'matched') && latest.effective_reversal_id) return
  throw formError('This occurrence is already resolved', 409)
}

function plannedInput(occurrence, date) {
  const version = occurrence.version
  const base = { kind: version.kind, transactionDate: date, description: version.description, notes: version.notes,
    totalAmount: (BigInt(version.amount_minor) / 100n).toString() + '.' + String(BigInt(version.amount_minor) % 100n).padStart(2, '0') }
  if (version.kind === 'transfer') return { ...base, sourceAccountId: version.account_id, destinationAccountId: version.destination_account_id }
  return { ...base, accountId: version.account_id, categoryId: version.splits.map((split) => split.category_id),
    splitAmount: version.splits.map((split) => `${BigInt(split.amount_minor) / 100n}.${String(BigInt(split.amount_minor) % 100n).padStart(2, '0')}`) }
}

export function postOccurrence(pool, { userId, seriesId, date, input, timeZone }) {
  return withTransaction(pool, async (client) => {
    validateFinancialDate(date, { timeZone })
    if (!await findSeries(client, userId, seriesId, { forUpdate: true })) return null
    const occurrence = await occurrenceFor(client, { userId, seriesId, date })
    if (!occurrence) return null
    const latest = await latestOccurrenceAction(client, userId, seriesId, date, { forUpdate: true })
    assertResolvable(latest)
    const journal = await prepareJournal(client, { userId, input: input?.kind ? input : plannedInput(occurrence, date), timeZone })
    const transactionId = await postJournal(client, journal)
    await addOccurrenceAction(client, { userId, seriesId, date, action: 'posted', transactionId, note: null })
    return transactionId
  })
}

export function matchOccurrence(pool, { userId, seriesId, date, transactionId }) {
  return withTransaction(pool, async (client) => {
    if (!await findSeries(client, userId, seriesId, { forUpdate: true })) return null
    const occurrence = await occurrenceFor(client, { userId, seriesId, date })
    if (!occurrence) return null
    assertResolvable(await latestOccurrenceAction(client, userId, seriesId, date, { forUpdate: true }))
    const transaction = await findTransaction(client, userId, transactionId, { forUpdate: true })
    if (!transaction || transaction.kind !== occurrence.version.kind || transaction.kind === 'reversal' || transaction.reversal_id) {
      throw formError('Choose a compatible effective transaction')
    }
    await addOccurrenceAction(client, { userId, seriesId, date, action: 'matched', transactionId, note: null })
    return transactionId
  })
}

export function skipOccurrence(pool, { userId, seriesId, date, note }) {
  return withTransaction(pool, async (client) => {
    if (!await findSeries(client, userId, seriesId, { forUpdate: true })) return null
    if (!await occurrenceFor(client, { userId, seriesId, date })) return null
    assertResolvable(await latestOccurrenceAction(client, userId, seriesId, date, { forUpdate: true }))
    await addOccurrenceAction(client, { userId, seriesId, date, action: 'skipped', transactionId: null,
      note: readText(note, { label: 'Note', required: false, maxLength: 2000 }) })
    return true
  })
}

export function reopenOccurrence(pool, { userId, seriesId, date }) {
  return withTransaction(pool, async (client) => {
    if (!await findSeries(client, userId, seriesId, { forUpdate: true })) return null
    if (!await occurrenceFor(client, { userId, seriesId, date })) return null
    const latest = await latestOccurrenceAction(client, userId, seriesId, date, { forUpdate: true })
    const allowed = latest?.action === 'skipped' || (latest && ['posted', 'matched'].includes(latest.action) && latest.effective_reversal_id)
    if (!allowed) throw formError('This occurrence cannot be reopened', 409)
    await addOccurrenceAction(client, { userId, seriesId, date, action: 'reopened', transactionId: null, note: null })
    return true
  })
}

export async function endScheduledSeries(database, { userId, seriesId, endDate, timeZone }) {
  const date = endDate ? validDate(endDate, 'end date') : todayInTimeZone(timeZone)
  const result = await database.query(
    `UPDATE scheduled_transaction_series SET end_date = $3::date, archived_at = now(), updated_at = now()
     WHERE user_id = $1 AND id = $2 AND start_date <= $3::date RETURNING id`, [userId, seriesId, date]
  )
  return result.rows[0]?.id ?? null
}
