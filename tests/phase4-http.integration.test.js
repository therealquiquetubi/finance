import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { todayInTimeZone } from '../src/lib/dates.js'
import { createAccount } from '../src/modules/accounts/accounts.service.js'
import { createCsrfToken, issueSession } from '../src/modules/auth/auth.service.js'
import { createCategory } from '../src/modules/categories/categories.service.js'
import { projectPlan } from '../src/modules/projects/projects.repository.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

const form = (payload) => new URLSearchParams(payload).toString()

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 4 HTTP behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('project HTML flows enforce authentication, CSRF, ownership, and render reports', async (context) => {
    const database = await createIsolatedTestDatabase(); context.after(() => database.close())
    const userId = (await database.pool.query(`INSERT INTO users (email,password_hash) VALUES ('phase4@example.com','x') RETURNING id`)).rows[0].id
    const otherId = (await database.pool.query(`INSERT INTO users (email,password_hash) VALUES ('other4@example.com','x') RETURNING id`)).rows[0].id
    const config = testConfig(); const timeZone = config.finance.timeZone; const today = todayInTimeZone(timeZone)
    const session = await issueSession(database.pool, { userId, ttlSeconds: config.auth.sessionTtlSeconds })
    const csrfToken = createCsrfToken(session.token, config.auth.cookieSecret)
    const headers = { origin: config.app.origin, cookie: `${config.auth.sessionCookieName}=${session.token}`,
      'content-type': 'application/x-www-form-urlencoded' }
    const app = await buildApp({ config, pool: database.pool, logger: false }); context.after(() => app.close())
    const accountId = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '1000', openingDate: today
    } })
    const categoryId = await createCategory(database.pool, { userId, input: { name: 'Project supplies', kind: 'expense' } })

    assert.equal((await app.inject({ method: 'GET', url: '/projects' })).statusCode, 302)
    assert.equal((await app.inject({ method: 'POST', url: '/projects', headers,
      payload: form({ name: 'No CSRF', fundMode: 'dedicated' }) })).statusCode, 403)
    const created = await app.inject({ method: 'POST', url: '/projects', headers, payload: form({ csrfToken,
      name: 'Studio', description: 'Build a recording studio', fundMode: 'dedicated', fundName: 'Studio reserve', startDate: today }) })
    assert.equal(created.statusCode, 303, created.body)
    const projectId = created.headers.location.split('/').at(-1)
    const phaseId = (await projectPlan(database.pool, userId, projectId)).phases[0].id
    const cost = await app.inject({ method: 'POST', url: `/projects/${projectId}/cost-items`, headers,
      payload: form({ csrfToken, phaseId, name: 'Acoustic panels', estimatedAmount: '400', plannedDate: today }) })
    assert.equal(cost.statusCode, 303, cost.body)
    const activated = await app.inject({ method: 'POST', url: `/projects/${projectId}/status`, headers,
      payload: form({ csrfToken, status: 'active' }) })
    assert.equal(activated.statusCode, 303, activated.body)
    const detail = await app.inject({ method: 'GET', url: `/projects/${projectId}`, headers })
    assert.equal(detail.statusCode, 200, detail.body)
    assert.match(detail.body, /Original budget/); assert.match(detail.body, /Cumulative cost timeline/)
    const transactionForm = await app.inject({ method: 'GET', url: '/transactions/new?kind=expense', headers })
    assert.equal(transactionForm.statusCode, 200, transactionForm.body); assert.match(transactionForm.body, /Project allocation/)
    const transaction = await app.inject({ method: 'POST', url: '/transactions', headers, payload: form({ csrfToken,
      kind: 'expense', transactionDate: today, description: 'Panels', accountId, totalAmount: '100',
      categoryId, splitAmount: '100', projectAllocationMode: 'replace', projectId, projectCostItemId: '', projectAmount: '100' }) })
    assert.equal(transaction.statusCode, 303, transaction.body)
    assert.match((await app.inject({ method: 'GET', url: `/projects/${projectId}`, headers })).body, /Panels/)

    const foreignFund = (await database.pool.query(`INSERT INTO funds (user_id,name,opened_on) VALUES ($1,'Private project',$2) RETURNING id`, [otherId, today])).rows[0].id
    const foreignProject = (await database.pool.query(`INSERT INTO projects (user_id,fund_id,owns_fund,name) VALUES ($1,$2,true,'Private') RETURNING id`, [otherId, foreignFund])).rows[0].id
    assert.equal((await app.inject({ method: 'GET', url: `/projects/${foreignProject}`, headers })).statusCode, 404)
    const dashboard = await app.inject({ method: 'GET', url: '/dashboard', headers })
    assert.equal(dashboard.statusCode, 200, dashboard.body); assert.match(dashboard.body, /Studio/)
  })
}
