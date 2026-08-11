import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApp } from '../src/app.js'
import { createCsrfToken, issueSession } from '../src/modules/auth/auth.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'
import { testConfig } from './helpers/build-test-app.js'

function form(payload) {
  return new URLSearchParams(payload).toString()
}

if (!process.env.TEST_DATABASE_URL) {
  test('Phase 1 HTTP behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('authenticated account, category, transaction, dashboard, and HTMX flow', async (context) => {
    const database = await createIsolatedTestDatabase()
    context.after(() => database.close())
    const user = await database.pool.query(
      `INSERT INTO users (email, password_hash) VALUES ('owner@example.com', 'test') RETURNING id`
    )
    const other = await database.pool.query(
      `INSERT INTO users (email, password_hash) VALUES ('other@example.com', 'test') RETURNING id`
    )
    const config = testConfig()
    const session = await issueSession(database.pool, {
      userId: user.rows[0].id, ttlSeconds: config.auth.sessionTtlSeconds
    })
    const csrfToken = createCsrfToken(session.token, config.auth.cookieSecret)
    const headers = {
      origin: config.app.origin,
      cookie: `${config.auth.sessionCookieName}=${session.token}`,
      'content-type': 'application/x-www-form-urlencoded'
    }
    const app = await buildApp({ config, pool: database.pool, logger: false })
    context.after(() => app.close())

    const newAccount = await app.inject({ method: 'GET', url: '/accounts/new', headers })
    assert.equal(newAccount.statusCode, 200)
    assert.match(newAccount.body, /Opening balance/)

    const rejected = await app.inject({ method: 'POST', url: '/categories', headers,
      payload: form({ name: 'Unverified', kind: 'expense' }) })
    assert.equal(rejected.statusCode, 403)

    const accountResponse = await app.inject({ method: 'POST', url: '/accounts', headers,
      payload: form({ csrfToken, name: 'Checking', type: 'checking', openingBalance: '500.00', openingDate: '2026-08-01' }) })
    assert.equal(accountResponse.statusCode, 303)
    const accountId = accountResponse.headers.location.split('/').at(-1)

    const categoryResponse = await app.inject({ method: 'POST', url: '/categories', headers,
      payload: form({ csrfToken, name: 'Groceries', kind: 'expense' }) })
    assert.equal(categoryResponse.statusCode, 303)
    const category = await database.pool.query(`SELECT id FROM categories WHERE user_id = $1`, [user.rows[0].id])

    const newTransaction = await app.inject({ method: 'GET', url: '/transactions/new', headers })
    assert.equal(newTransaction.statusCode, 200)
    assert.match(newTransaction.body, /Category splits/)

    const transactionResponse = await app.inject({ method: 'POST', url: '/transactions', headers,
      payload: form({ csrfToken, kind: 'expense', transactionDate: '2026-08-01', description: 'Food',
        notes: 'Weekly shop', accountId, totalAmount: '25.00', categoryId: category.rows[0].id,
        splitAmount: '25.00' }) })
    assert.equal(transactionResponse.statusCode, 303)
    const transactionId = transactionResponse.headers.location.split('/').at(-1)

    const detail = await app.inject({ method: 'GET', url: `/transactions/${transactionId}`, headers })
    assert.equal(detail.statusCode, 200)
    assert.match(detail.body, /Food/)
    assert.match(detail.body, /Groceries/)

    const dashboard = await app.inject({ method: 'GET', url: '/dashboard', headers })
    assert.equal(dashboard.statusCode, 200)
    assert.match(dashboard.body, /\$475\.00 MXN/)

    const partial = await app.inject({ method: 'GET', url: '/transactions?q=Food',
      headers: { ...headers, 'hx-request': 'true' } })
    assert.equal(partial.statusCode, 200)
    assert.match(partial.body, /Food/)
    assert.doesNotMatch(partial.body, /<!doctype html>/)

    const foreignAccount = await database.pool.query(
      `INSERT INTO ledger_accounts (user_id, account_class) VALUES ($1, 'asset') RETURNING id`, [other.rows[0].id]
    )
    const foreign = await database.pool.query(
      `INSERT INTO accounts (user_id, ledger_account_id, name, type) VALUES ($1, $2, 'Other cash', 'cash') RETURNING id`,
      [other.rows[0].id, foreignAccount.rows[0].id]
    )
    const hidden = await app.inject({ method: 'GET', url: `/accounts/${foreign.rows[0].id}`, headers })
    assert.equal(hidden.statusCode, 404)
  })
}
