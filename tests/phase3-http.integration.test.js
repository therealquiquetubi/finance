import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { todayInTimeZone } from '../src/lib/dates.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCsrfToken, issueSession } from '../src/modules/auth/auth.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { findGoal } from '../src/modules/goals/goals.repository.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

const form = (payload) => new URLSearchParams(payload).toString()

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 3 HTTP behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('goal and received-income allocation HTML flows enforce CSRF and ownership', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = (await database.pool.query(`INSERT INTO users (email, password_hash) VALUES ('phase3@example.com', 'x') RETURNING id`)).rows[0].id
    const otherId = (await database.pool.query(`INSERT INTO users (email, password_hash) VALUES ('other3@example.com', 'x') RETURNING id`)).rows[0].id
    const config = testConfig(); const timeZone = config.finance.timeZone; const today = todayInTimeZone(timeZone)
    const session = await issueSession(database.pool, { userId, ttlSeconds: config.auth.sessionTtlSeconds })
    const csrfToken = createCsrfToken(session.token, config.auth.cookieSecret)
    const headers = { origin: config.app.origin, cookie: `${config.auth.sessionCookieName}=${session.token}`,
      'content-type': 'application/x-www-form-urlencoded' }
    const app = await buildApp({ config, pool: database.pool, logger: false }); context.after(() => app.close())
    const accountId = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '500', openingDate: today
    } })
    const categoryId = await createCategory(database.pool, { userId, input: { name: 'Bonus', kind: 'income' } })

    assert.equal((await app.inject({ method: 'GET', url: '/goals' })).statusCode, 302)
    assert.equal((await app.inject({ method: 'POST', url: '/goals', headers,
      payload: form({ name: 'Missing CSRF', targetAmount: '100' }) })).statusCode, 403)
    const created = await app.inject({ method: 'POST', url: '/goals', headers, payload: form({ csrfToken,
      name: 'Emergency', targetAmount: '1000', plannedMonthlyAmount: '50', priority: 'high', openedOn: today }) })
    assert.equal(created.statusCode, 303, created.body)
    const goalId = created.headers.location.split('/').at(-1); const goal = await findGoal(database.pool, userId, goalId)
    const detail = await app.inject({ method: 'GET', url: `/goals/${goalId}`, headers })
    assert.equal(detail.statusCode, 200, detail.body); assert.match(detail.body, /Planned ETA/); assert.match(detail.body, /Backing accounts/)
    const allocated = await app.inject({ method: 'POST', url: `/funds/${goal.fund_id}/contributions`, headers,
      payload: form({ csrfToken, accountId, amount: '200', effectiveDate: today }) })
    assert.equal(allocated.statusCode, 303)

    const foreignGoal = (await database.pool.query(
      `INSERT INTO funds (user_id, name, opened_on) VALUES ($1, 'Private', $2) RETURNING id`, [otherId, today]
    )).rows[0]
    const foreignId = (await database.pool.query(
      `INSERT INTO financial_goals (user_id, fund_id, target_minor) VALUES ($1, $2, 100) RETURNING id`, [otherId, foreignGoal.id]
    )).rows[0].id
    assert.equal((await app.inject({ method: 'GET', url: `/goals/${foreignId}`, headers })).statusCode, 404)

    const schedule = await app.inject({ method: 'POST', url: '/scheduled', headers, payload: form({ csrfToken,
      name: 'PTU', startDate: today, kind: 'income', cadence: 'one_time', totalAmount: '300',
      description: 'PTU', accountId, categoryId, splitAmount: '300' }) })
    const seriesId = schedule.headers.location.split('/').at(-1)
    const template = await app.inject({ method: 'POST', url: `/scheduled/${seriesId}/funding-versions`, headers,
      payload: form({ csrfToken, effectiveFrom: today, fundId: goal.fund_id, sharePercent: '50' }) })
    assert.equal(template.statusCode, 303, template.body)
    const posted = await app.inject({ method: 'POST', url: `/scheduled/${seriesId}/occurrences/${today}/post`, headers,
      payload: form({ csrfToken }) })
    assert.equal(posted.statusCode, 303)
    const review = await app.inject({ method: 'GET', url: `/scheduled/${seriesId}/occurrences/${today}/funding-review`, headers })
    assert.equal(review.statusCode, 200, review.body); assert.match(review.body, /Actual receipt/); assert.match(review.body, /150\.00/)
    const applied = await app.inject({ method: 'POST', url: `/scheduled/${seriesId}/occurrences/${today}/funding-apply`, headers,
      payload: form({ csrfToken, fundId: goal.fund_id, amount: '150' }) })
    assert.equal(applied.statusCode, 303, applied.body)
  })
}
