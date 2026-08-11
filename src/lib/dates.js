const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH_PATTERN = /^(\d{4})-(\d{2})$/

export function assertTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format()
  } catch {
    throw new Error('Environment variable APP_TIMEZONE must be a valid IANA timezone')
  }
  return timeZone
}

export function todayInTimeZone(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function validateFinancialDate(value, { timeZone, now = new Date() }) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new Error('Enter a valid date')
  }
  const [, year, month, day] = DATE_PATTERN.exec(value)
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`)
  if (
    Number(year) !== date.getUTCFullYear() ||
    Number(month) !== date.getUTCMonth() + 1 ||
    Number(day) !== date.getUTCDate()
  ) {
    throw new Error('Enter a valid date')
  }
  if (value > todayInTimeZone(timeZone, now)) {
    throw new Error('Future-dated transactions are not supported')
  }
  return value
}

export function currentMonthBounds(timeZone, now = new Date()) {
  const today = todayInTimeZone(timeZone, now)
  return { from: `${today.slice(0, 7)}-01`, through: today }
}

export function validateMonth(value) {
  if (typeof value !== 'string' || !MONTH_PATTERN.test(value)) {
    throw new Error('Enter a valid month')
  }
  const [, year, month] = MONTH_PATTERN.exec(value)
  if (Number(month) < 1 || Number(month) > 12) throw new Error('Enter a valid month')
  return `${year}-${month}`
}

export function monthForTimeZone(timeZone, now = new Date()) {
  return todayInTimeZone(timeZone, now).slice(0, 7)
}

export function monthBounds(month) {
  const normalized = validateMonth(month)
  const [year, monthNumber] = normalized.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return { from: `${normalized}-01`, through: `${normalized}-${String(lastDay).padStart(2, '0')}` }
}

export function shiftMonth(month, offset) {
  const normalized = validateMonth(month)
  if (!Number.isSafeInteger(offset)) throw new Error('Month offset must be an integer')
  const [year, monthNumber] = normalized.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + offset, 1))
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`
}

export function isPastMonth(month, timeZone, now = new Date()) {
  return validateMonth(month) < monthForTimeZone(timeZone, now)
}

export function databaseDate(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  const normalized = String(value).slice(0, 10)
  if (!DATE_PATTERN.test(normalized)) throw new Error('Database returned an invalid date')
  return normalized
}
