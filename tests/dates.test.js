import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertTimeZone,
  currentMonthBounds,
  todayInTimeZone,
  validateFinancialDate
} from '../src/lib/dates.js'

test('dates use the configured financial timezone', () => {
  const now = new Date('2026-08-01T04:30:00Z')
  assert.equal(todayInTimeZone('America/Mexico_City', now), '2026-07-31')
  assert.deepEqual(currentMonthBounds('America/Mexico_City', now), {
    from: '2026-07-01',
    through: '2026-07-31'
  })
})

test('financial dates reject invalid and future values', () => {
  const options = { timeZone: 'America/Mexico_City', now: new Date('2026-08-11T18:00:00Z') }
  assert.equal(validateFinancialDate('2026-08-11', options), '2026-08-11')
  assert.throws(() => validateFinancialDate('2026-02-30', options), /valid date/)
  assert.throws(() => validateFinancialDate('2026-08-12', options), /Future-dated/)
  assert.throws(() => assertTimeZone('not/a-zone'), /APP_TIMEZONE/)
})
