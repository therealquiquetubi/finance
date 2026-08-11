import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { monthForTimeZone, todayInTimeZone } from '../src/lib/dates.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCsrfToken, issueSession } from '../src/modules/auth/auth.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

const form = (payload) => new URLSearchParams(payload).toString()

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 2 HTTP behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('budget and scheduled HTML flows enforce authentication and CSRF', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = (await database.pool.query(`INSERT INTO users (email, password_hash) VALUES ('phase2@example.com', 'x') RETURNING id`)).rows[0].id
    const config = testConfig(); const timeZone = config.finance.timeZone
    const session = await issueSession(database.pool, { userId, ttlSeconds: config.auth.sessionTtlSeconds })
    const csrfToken = createCsrfToken(session.token, config.auth.cookieSecret)
    const headers = { origin: config.app.origin, cookie: `${config.auth.sessionCookieName}=${session.token}`,
      'content-type': 'application/x-www-form-urlencoded' }
    const app = await buildApp({ config, pool: database.pool, logger: false }); context.after(() => app.close())
    const month = monthForTimeZone(timeZone); const today = todayInTimeZone(timeZone)
    const account = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '0', openingDate: `${month}-01`
    } })
    const category = await createCategory(database.pool, { userId, input: { name: 'Rent', kind: 'expense' } })

    assert.equal((await app.inject({ method: 'GET', url: `/budgets/${month}` })).statusCode, 302)
    const budget = await app.inject({ method: 'POST', url: `/budgets/${month}`, headers,
      payload: form({ csrfToken, categoryId: category, plannedAmount: '500.00', notes: '' }) })
    assert.equal(budget.statusCode, 303)
    const report = await app.inject({ method: 'GET', url: `/budgets/${month}`, headers })
    assert.equal(report.statusCode, 200, report.body); assert.match(report.body, /Plan/); assert.match(report.body, /Expected/); assert.match(report.body, /Actual/)

    const rejected = await app.inject({ method: 'POST', url: '/scheduled', headers,
      payload: form({ name: 'No CSRF', startDate: today }) })
    assert.equal(rejected.statusCode, 403)
    const created = await app.inject({ method: 'POST', url: '/scheduled', headers, payload: form({ csrfToken,
      name: 'Rent due', startDate: today, kind: 'expense', cadence: 'one_time', totalAmount: '100',
      description: 'Rent due', accountId: account, categoryId: category, splitAmount: '100' }) })
    assert.equal(created.statusCode, 303)
    const id = created.headers.location.split('/').at(-1)
    const review = await app.inject({ method: 'GET', url: `/scheduled/${id}/occurrences/${today}/review`, headers })
    assert.equal(review.statusCode, 200); assert.match(review.body, /Post exactly as planned/)
    const posted = await app.inject({ method: 'POST', url: `/scheduled/${id}/occurrences/${today}/post`, headers,
      payload: form({ csrfToken }) })
    assert.equal(posted.statusCode, 303); assert.match(posted.headers.location, /^\/transactions\//)
  })
}
