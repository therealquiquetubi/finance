const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const CADENCES = new Set(['one_time', 'weekly', 'biweekly', 'twice_monthly', 'monthly', 'yearly'])

function parts(value) {
  const match = DATE_PATTERN.exec(String(value))
  if (!match) throw new Error('Enter a valid date')
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error('Enter a valid date')
  }
  return { year, month, day, date }
}

function iso(date) {
  return date.toISOString().slice(0, 10)
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function clampedDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(day, daysInMonth(year, month))).padStart(2, '0')}`
}

export function addDays(value, count) {
  const { date } = parts(value)
  date.setUTCDate(date.getUTCDate() + count)
  return iso(date)
}

export function daysBetween(left, right) {
  return Math.round((parts(right).date - parts(left).date) / 86400000)
}

export function validateScheduleRule(rule) {
  if (!CADENCES.has(rule.cadence)) throw new Error('Choose a valid schedule')
  if (!['income', 'expense', 'transfer'].includes(rule.kind)) throw new Error('Choose a valid transaction type')
  if (BigInt(rule.amountMinor) <= 0n) throw new Error('Amount must be greater than zero')
  if (rule.cadence === 'twice_monthly') {
    const first = Number(rule.dayOne); const second = Number(rule.dayTwo)
    if (!Number.isInteger(first) || first < 1 || first > 32 || !Number.isInteger(second) || second < 1 || second > 32 || first === second) {
      throw new Error('Choose two distinct monthly days')
    }
  }
  if (rule.cadence === 'monthly') {
    const day = Number(rule.dayOne)
    if (!Number.isInteger(day) || day < 1 || day > 32) throw new Error('Choose a valid monthly day')
  }
  return rule
}

function monthlyDayMatches(dateParts, requestedDay) {
  const target = Number(requestedDay) === 32
    ? daysInMonth(dateParts.year, dateParts.month)
    : Math.min(Number(requestedDay), daysInMonth(dateParts.year, dateParts.month))
  return dateParts.day === target
}

export function occursOn(rule, seriesStart, value) {
  validateScheduleRule(rule)
  const candidate = parts(value)
  const start = parts(seriesStart)
  if (value < seriesStart) return false
  if (rule.cadence === 'one_time') return value === seriesStart
  if (rule.cadence === 'weekly') return daysBetween(seriesStart, value) % 7 === 0
  if (rule.cadence === 'biweekly') return daysBetween(seriesStart, value) % 14 === 0
  if (rule.cadence === 'monthly') return monthlyDayMatches(candidate, rule.dayOne ?? start.day)
  if (rule.cadence === 'twice_monthly') {
    return monthlyDayMatches(candidate, rule.dayOne) || monthlyDayMatches(candidate, rule.dayTwo)
  }
  return candidate.month === start.month && candidate.day === Math.min(start.day, daysInMonth(candidate.year, start.month))
}

export function generateOccurrences({ series, versions, from, through, maxMonths = 24, maxOccurrences = 1000 }) {
  parts(from); parts(through); parts(series.startDate)
  if (from > through) throw new Error('Occurrence range is invalid')
  const fromParts = parts(from); const throughParts = parts(through)
  const months = (throughParts.year - fromParts.year) * 12 + throughParts.month - fromParts.month + 1
  if (months > maxMonths) throw new Error(`Occurrence range cannot exceed ${maxMonths} months`)
  const ordered = [...versions].sort((a, b) => String(a.effectiveFrom).localeCompare(String(b.effectiveFrom)))
  const output = []
  const lower = from > series.startDate ? from : series.startDate
  const upper = series.endDate && series.endDate < through ? series.endDate : through
  if (lower > upper) return output
  for (let date = lower; date <= upper; date = addDays(date, 1)) {
    let version = null
    for (const candidate of ordered) {
      if (candidate.effectiveFrom <= date) version = candidate
      else break
    }
    if (version && occursOn(version, series.startDate, date)) {
      output.push({ date, seriesId: series.id, versionId: version.id, version })
      if (output.length > maxOccurrences) throw new Error(`Occurrence result cannot exceed ${maxOccurrences} items`)
    }
  }
  return output
}
