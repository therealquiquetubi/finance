import { withTransaction } from '../../db/pool.js'
import { isPastMonth, shiftMonth, validateMonth } from '../../lib/dates.js'
import { parseMoney } from '../../lib/money.js'
import { asArray, readId, readText } from '../../lib/validation.js'
import { copyPreviousBudgetRecord, saveBudgetRecord } from './budgets.repository.js'

function error(message, statusCode = 422) { return Object.assign(new Error(message), { statusCode }) }

function assertEditable(month, timeZone, now) {
  validateMonth(month)
  if (isPastMonth(month, timeZone, now)) throw error('Past budgets are read-only', 409)
}

export function saveBudget(pool, { userId, month, input, timeZone, now }) {
  assertEditable(month, timeZone, now)
  const categoryIds = asArray(input.categoryId)
  const amounts = asArray(input.plannedAmount)
  if (categoryIds.length !== amounts.length) throw error('Budget rows are incomplete')
  const items = []
  for (let index = 0; index < categoryIds.length; index += 1) {
    const raw = String(amounts[index] ?? '').trim()
    if (!raw || raw === '0' || raw === '0.00') continue
    items.push({ categoryId: readId(categoryIds[index], 'Category'), plannedMinor: parseMoney(raw) })
  }
  if (new Set(items.map((item) => String(item.categoryId))).size !== items.length) throw error('Use each category only once')
  const notes = readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 })
  return withTransaction(pool, async (client) => {
    if (items.length) {
      const owned = await client.query(
        `SELECT count(*) AS count FROM categories WHERE user_id = $1 AND id = ANY($2::bigint[]) AND archived_at IS NULL`,
        [userId, items.map((item) => item.categoryId)]
      )
      if (Number(owned.rows[0].count) !== items.length) throw error('Choose active categories')
    }
    return saveBudgetRecord(client, { userId, month, notes, items })
  })
}

export function copyPreviousBudget(pool, { userId, month, timeZone, now }) {
  assertEditable(month, timeZone, now)
  return withTransaction(pool, (client) => copyPreviousBudgetRecord(client, {
    userId, sourceMonth: shiftMonth(month, -1), targetMonth: month
  }))
}
