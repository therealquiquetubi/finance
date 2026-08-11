import { withTransaction } from '../../db/pool.js'
import { databaseDate, monthBounds, monthForTimeZone, shiftMonth, todayInTimeZone, validateFinancialDate } from '../../lib/dates.js'
import { parseMoney } from '../../lib/money.js'
import { readId, readText } from '../../lib/validation.js'
import { createGoalRecord, findFund, findGoal, fundAccountBalanceAt, insertFundEvent, liquidAccount,
  liquidAccountAvailableAt, setGoalStatus, updateGoalRecord } from './goals.repository.js'

function formError(message, statusCode = 422) { return Object.assign(new Error(message), { statusCode }) }
const PRIORITIES = new Set(['low', 'normal', 'high'])
const STATUSES = new Set(['active', 'paused', 'completed'])

function validOptionalDate(value, label) {
  if (!value) return null
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null
  if (!parsed || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
    throw formError(`Enter a valid ${label}`)
  }
  return value
}

function goalValues(input, { timeZone, isNew = false }) {
  const name = readText(input.name, { label: 'Goal name', maxLength: 100 })
  const description = readText(input.description, { label: 'Description', required: false, maxLength: 2000 })
  const targetMinor = parseMoney(input.targetAmount)
  const plannedMonthlyMinor = input.plannedMonthlyAmount?.trim() ? parseMoney(input.plannedMonthlyAmount) : null
  const targetDate = validOptionalDate(input.targetDate, 'target date')
  const openedOn = isNew ? validOptionalDate(input.openedOn, 'opening date') ?? todayInTimeZone(timeZone) : null
  const priority = PRIORITIES.has(input.priority) ? input.priority : 'normal'
  if (targetDate && openedOn && targetDate < openedOn) throw formError('Target date cannot predate the fund opening')
  return { name, description, targetMinor, plannedMonthlyMinor, targetDate, openedOn, priority }
}

export function createGoal(pool, { userId, input, timeZone }) {
  const values = goalValues(input, { timeZone, isNew: true })
  if (values.openedOn > todayInTimeZone(timeZone)) throw formError('Fund opening date cannot be in the future')
  return withTransaction(pool, (client) => createGoalRecord(client, { userId, values }))
}

export function editGoal(pool, { userId, goalId, input, timeZone }) {
  const values = goalValues(input, { timeZone })
  return withTransaction(pool, async (client) => {
    const goal = await findGoal(client, userId, goalId, { forUpdate: true })
    if (!goal) return null
    if (goal.archived_at) throw formError('Archived goals cannot be edited', 409)
    if (values.targetDate && values.targetDate < databaseDate(goal.opened_on)) throw formError('Target date cannot predate the fund opening')
    await updateGoalRecord(client, { userId, goalId, fundId: goal.fund_id, values })
    return goalId
  })
}

function movementDate(input, timeZone) {
  return validateFinancialDate(input.effectiveDate || todayInTimeZone(timeZone), { timeZone })
}

async function assertIncomingAvailable(client, { userId, accountId, date, amountMinor }) {
  const account = await liquidAccount(client, userId, accountId, { forUpdate: true })
  if (!account || account.archived_at) throw formError('Choose an active liquid account')
  const available = await liquidAccountAvailableAt(client, userId, accountId, date)
  if (BigInt(available.balance_minor) - BigInt(available.allocated_minor) < amountMinor) {
    throw formError('This account does not have enough unallocated money on that date')
  }
  return account
}

export function allocateToFund(pool, { userId, fundId, input, timeZone }) {
  const amountMinor = parseMoney(input.amount); const date = movementDate(input, timeZone)
  const accountId = readId(input.accountId, 'Account')
  const note = readText(input.note, { label: 'Note', required: false, maxLength: 2000 })
  return withTransaction(pool, async (client) => {
    const fund = await findFund(client, userId, fundId, { forUpdate: true })
    if (!fund) return null
    if (fund.archived_at) throw formError('Archived funds cannot receive allocations', 409)
    await assertIncomingAvailable(client, { userId, accountId, date, amountMinor })
    return insertFundEvent(client, { userId, kind: 'allocate', date, note,
      entries: [{ fundId, accountId, amountMinor }] })
  })
}

export function releaseFromFund(pool, { userId, fundId, input, timeZone }) {
  const amountMinor = parseMoney(input.amount); const date = movementDate(input, timeZone)
  const accountId = readId(input.accountId, 'Account')
  const note = readText(input.note, { label: 'Note', required: false, maxLength: 2000 })
  return withTransaction(pool, async (client) => {
    const fund = await findFund(client, userId, fundId, { forUpdate: true })
    if (!fund) return null
    await liquidAccount(client, userId, accountId, { forUpdate: true })
    if (await fundAccountBalanceAt(client, userId, fundId, accountId, date) < amountMinor) {
      throw formError('The fund does not have that much allocated in this account')
    }
    return insertFundEvent(client, { userId, kind: 'release', date, note,
      entries: [{ fundId, accountId, amountMinor: -amountMinor }] })
  })
}

export function transferBetweenFunds(pool, { userId, input, timeZone }) {
  const amountMinor = parseMoney(input.amount); const date = movementDate(input, timeZone)
  const sourceFundId = readId(input.sourceFundId, 'Source fund'); const destinationFundId = readId(input.destinationFundId, 'Destination fund')
  const accountId = readId(input.accountId, 'Account')
  if (sourceFundId === destinationFundId) throw formError('Choose two different funds')
  return withTransaction(pool, async (client) => {
    const locked = new Map()
    for (const id of [sourceFundId, destinationFundId].sort((a, b) => Number(a) - Number(b))) {
      locked.set(String(id), await findFund(client, userId, id, { forUpdate: true }))
    }
    const source = locked.get(String(sourceFundId)); const destination = locked.get(String(destinationFundId))
    if (!source || !destination) return null
    if (destination.archived_at) throw formError('Destination fund must be active')
    await liquidAccount(client, userId, accountId, { forUpdate: true })
    if (await fundAccountBalanceAt(client, userId, sourceFundId, accountId, date) < amountMinor) throw formError('Source fund has insufficient allocation')
    return insertFundEvent(client, { userId, kind: 'transfer', date,
      note: readText(input.note, { label: 'Note', required: false, maxLength: 2000 }), entries: [
        { fundId: sourceFundId, accountId, amountMinor: -amountMinor },
        { fundId: destinationFundId, accountId, amountMinor }
      ] })
  })
}

export function rebalanceFund(pool, { userId, fundId, input, timeZone }) {
  const amountMinor = parseMoney(input.amount); const date = movementDate(input, timeZone)
  const sourceAccountId = readId(input.sourceAccountId, 'Source account'); const destinationAccountId = readId(input.destinationAccountId, 'Destination account')
  if (sourceAccountId === destinationAccountId) throw formError('Choose two different accounts')
  return withTransaction(pool, async (client) => {
    const fund = await findFund(client, userId, fundId, { forUpdate: true }); if (!fund) return null
    const accounts = new Map()
    for (const id of [sourceAccountId, destinationAccountId].sort((a, b) => Number(a) - Number(b))) {
      accounts.set(String(id), await liquidAccount(client, userId, id, { forUpdate: true }))
    }
    const sourceAccount = accounts.get(String(sourceAccountId)); const destinationAccount = accounts.get(String(destinationAccountId))
    if (!sourceAccount || !destinationAccount || sourceAccount.archived_at || destinationAccount.archived_at) {
      throw formError('Choose active liquid accounts')
    }
    if (await fundAccountBalanceAt(client, userId, fundId, sourceAccountId, date) < amountMinor) throw formError('Source account has insufficient fund allocation')
    const available = await liquidAccountAvailableAt(client, userId, destinationAccountId, date)
    if (BigInt(available.balance_minor) - BigInt(available.allocated_minor) < amountMinor) {
      throw formError('This account does not have enough unallocated money on that date')
    }
    return insertFundEvent(client, { userId, kind: 'rebalance', date,
      note: readText(input.note, { label: 'Note', required: false, maxLength: 2000 }), entries: [
        { fundId, accountId: sourceAccountId, amountMinor: -amountMinor },
        { fundId, accountId: destinationAccountId, amountMinor }
      ] })
  })
}

export async function changeGoalStatus(database, { userId, goalId, status }) {
  if (!STATUSES.has(status)) throw formError('Choose a valid goal status')
  const goal = await findGoal(database, userId, goalId)
  if (!goal) return null
  if (goal.archived_at) throw formError('Archived goals cannot change status', 409)
  return setGoalStatus(database, userId, goalId, status)
}

export function archiveGoal(pool, { userId, goalId, confirmed, timeZone }) {
  if (!confirmed) throw formError('Confirm that you want to archive this goal')
  return withTransaction(pool, async (client) => {
    const goal = await findGoal(client, userId, goalId, { forUpdate: true }); if (!goal) return null
    if (BigInt(goal.allocated_minor) !== 0n) throw formError('Release or transfer all allocated money before archiving', 409)
    const project = await client.query(`SELECT 1 FROM projects WHERE fund_id=$1 AND archived_at IS NULL LIMIT 1`, [goal.fund_id])
    if (project.rows.length) throw formError('Archive the project using this goal fund first', 409)
    const today = todayInTimeZone(timeZone)
    const activePlans = await client.query(
      `SELECT 1 FROM scheduled_funding_shares share JOIN scheduled_funding_versions version ON version.id = share.version_id
       JOIN scheduled_transaction_series series ON series.id = version.series_id
       WHERE share.fund_id = $1 AND version.id = (SELECT id FROM scheduled_funding_versions newer
         WHERE newer.series_id = version.series_id ORDER BY effective_from DESC, id DESC LIMIT 1)
         AND (series.end_date IS NULL OR series.end_date >= $2::date) LIMIT 1`, [goal.fund_id, today]
    )
    if (activePlans.rows.length) throw formError('Remove this goal from future income funding plans before archiving', 409)
    const activeOverrides = await client.query(
      `SELECT 1 FROM scheduled_funding_occurrence_shares share
       JOIN scheduled_funding_occurrence_versions version ON version.id = share.occurrence_version_id
       WHERE share.fund_id = $1 AND version.occurrence_date >= $2::date
         AND version.id = (SELECT id FROM scheduled_funding_occurrence_versions newer
           WHERE newer.series_id = version.series_id AND newer.occurrence_date = version.occurrence_date
           ORDER BY newer.id DESC LIMIT 1) LIMIT 1`, [goal.fund_id, today]
    )
    if (activeOverrides.rows.length) throw formError('Remove this goal from future occurrence funding plans before archiving', 409)
    await client.query(`UPDATE funds SET archived_at = now(), updated_at = now() WHERE user_id = $1 AND id = $2`, [userId, goal.fund_id])
    return goalId
  })
}

export function contributionWindowBounds(window, timeZone) {
  const size = [3, 6, 12].includes(Number(window)) ? Number(window) : 6
  const current = monthForTimeZone(timeZone)
  return { size, from: monthBounds(shiftMonth(current, -(size - 1))).from, through: monthBounds(current).through }
}
