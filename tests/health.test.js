import assert from 'node:assert/strict'
import test from 'node:test'
import { createTestApp, makePool } from './helpers/build-test-app.js'

test('liveness does not query PostgreSQL', async (context) => {
  const pool = makePool({ query: async () => { throw new Error('must not be called') } })
  const app = await createTestApp({ pool })
  context.after(() => app.close())

  const response = await app.inject({ method: 'GET', url: '/health/live' })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { status: 'ok' })
})

test('readiness reports database success and failure', async (context) => {
  let healthy = true
  const pool = makePool({
    query: async () => {
      if (!healthy) throw new Error('database unavailable')
      return { rows: [{ '?column?': 1 }] }
    }
  })
  const app = await createTestApp({ pool })
  context.after(() => app.close())

  const ready = await app.inject({ method: 'GET', url: '/health/ready' })
  assert.equal(ready.statusCode, 200)
  assert.deepEqual(ready.json(), { status: 'ready' })

  healthy = false
  const unready = await app.inject({ method: 'GET', url: '/health/ready' })
  assert.equal(unready.statusCode, 503)
  assert.deepEqual(unready.json(), { status: 'unready' })
})
