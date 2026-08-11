const MONEY_PATTERN = /^(-?)(\d+)(?:\.(\d{1,2}))?$/
const POSTGRES_BIGINT_MIN = -9223372036854775808n
const POSTGRES_BIGINT_MAX = 9223372036854775807n

export function parseMoney(value, { allowNegative = false, allowZero = false } = {}) {
  if (typeof value !== 'string') throw new Error('Amount must be text')
  const normalized = value.trim()
  const match = MONEY_PATTERN.exec(normalized)
  if (!match) throw new Error('Enter an amount with no more than two decimal places')

  const [, sign, whole, fraction = ''] = match
  let minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (sign) minor = -minor

  if (!allowNegative && minor < 0n) throw new Error('Amount must not be negative')
  if (!allowZero && minor === 0n) throw new Error('Amount must be greater than zero')
  if (minor < POSTGRES_BIGINT_MIN || minor > POSTGRES_BIGINT_MAX) {
    throw new Error('Amount is too large')
  }
  return minor
}

export function formatMoney(minor, { currency = false } = {}) {
  const value = typeof minor === 'bigint' ? minor : BigInt(minor)
  const sign = value < 0n ? '-' : ''
  const absolute = value < 0n ? -value : value
  const whole = absolute / 100n
  const fraction = String(absolute % 100n).padStart(2, '0')
  const formatted = `${sign}${whole}.${fraction}`
  return currency ? `$${formatted} MXN` : formatted
}

export function sumMoney(values) {
  return values.reduce((total, value) => total + BigInt(value), 0n)
}

export function displayAccountBalance(accountClass, ledgerAmount) {
  const amount = BigInt(ledgerAmount)
  if (accountClass === 'asset') return amount
  if (accountClass === 'liability') return -amount
  throw new Error(`Unsupported account class: ${accountClass}`)
}

export function toDatabaseBigint(value) {
  return BigInt(value).toString()
}
