import assert from 'node:assert/strict'
import test from 'node:test'
import { loadConfig } from '../src/config.js'

const validEnvironment = {
  DATABASE_URL: 'postgresql://finance:secret@localhost:5432/finance',
  APP_ORIGIN: 'http://127.0.0.1:3000',
  COOKIE_SECRET: '12345678901234567890123456789012'
}

test('loadConfig parses safe defaults including the financial timezone', () => {
  const config = loadConfig(validEnvironment)

  assert.equal(config.nodeEnv, 'development')
  assert.equal(config.app.host, '127.0.0.1')
  assert.equal(config.app.port, 3000)
  assert.equal(config.app.origin, 'http://127.0.0.1:3000')
  assert.equal(config.database.poolMax, 5)
  assert.equal(config.auth.sessionTtlSeconds, 43200)
  assert.equal(config.auth.cookieSecure, false)
  assert.equal(config.finance.timeZone, 'America/Mexico_City')
  assert.equal(config.finance.currencyCode, 'MXN')
})

test('loadConfig permits database-only commands without application secrets', () => {
  const config = loadConfig(
    { DATABASE_URL: validEnvironment.DATABASE_URL },
    { mode: 'database' }
  )

  assert.equal(config.app.origin, undefined)
  assert.equal(config.auth.cookieSecret, undefined)
})

test('loadConfig rejects missing secrets without including secret values', () => {
  assert.throws(
    () => loadConfig({ DATABASE_URL: validEnvironment.DATABASE_URL, APP_ORIGIN: validEnvironment.APP_ORIGIN }),
    /COOKIE_SECRET/
  )
  assert.throws(
    () => loadConfig({ ...validEnvironment, COOKIE_SECRET: 'short-secret-value' }),
    (error) => error.message.includes('COOKIE_SECRET') && !error.message.includes('short-secret-value')
  )
})

test('loadConfig rejects origins with paths and invalid numeric values', () => {
  assert.throws(
    () => loadConfig({ ...validEnvironment, APP_ORIGIN: 'http://localhost:3000/private' }),
    /APP_ORIGIN/
  )
  assert.throws(
    () => loadConfig({ ...validEnvironment, APP_PORT: 'not-a-number' }),
    /APP_PORT/
  )
  assert.throws(
    () => loadConfig({ ...validEnvironment, APP_TIMEZONE: 'somewhere-invalid' }),
    /APP_TIMEZONE/
  )
})
