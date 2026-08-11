import { buildApp } from '../../src/app.js'
import { loadConfig } from '../../src/config.js'

export function testConfig(overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://finance:test@localhost:5432/finance_test',
    APP_ORIGIN: 'http://finance.test',
    COOKIE_SECRET: '12345678901234567890123456789012',
    LOG_LEVEL: 'silent',
    ...overrides
  })
}

export function makePool({ query } = {}) {
  const pool = {
    query: query ?? (async () => ({ rows: [] })),
    async connect() {
      return {
        query: pool.query,
        release() {}
      }
    }
  }
  return pool
}

export function createTestApp({ pool = makePool(), config = testConfig() } = {}) {
  return buildApp({ config, pool, logger: false })
}
