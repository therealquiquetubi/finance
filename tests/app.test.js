import assert from 'node:assert/strict'
import test from 'node:test'
import { createTestApp } from './helpers/build-test-app.js'

test('root redirects unauthenticated users to login', async (context) => {
  const app = await createTestApp()
  context.after(() => app.close())

  const response = await app.inject({ method: 'GET', url: '/' })
  assert.equal(response.statusCode, 302)
  assert.equal(response.headers.location, '/login')
})

test('login and empty dashboard foundations render local assets', async (context) => {
  const app = await createTestApp()
  context.after(() => app.close())

  const login = await app.inject({ method: 'GET', url: '/login' })
  assert.equal(login.statusCode, 200)
  assert.match(login.body, /name="csrfToken"/)
  assert.match(login.body, /\/assets\/vendor\/htmx\.min\.js/)

  const htmx = await app.inject({ method: 'GET', url: '/assets/vendor/htmx.min.js' })
  assert.equal(htmx.statusCode, 200)

  const unapprovedAsset = await app.inject({ method: 'GET', url: '/assets/vendor/htmx.js' })
  assert.equal(unapprovedAsset.statusCode, 404)
})

test('unknown routes render the HTML error page', async (context) => {
  const app = await createTestApp()
  context.after(() => app.close())

  const response = await app.inject({ method: 'GET', url: '/does-not-exist' })
  assert.equal(response.statusCode, 404)
  assert.match(response.body, /Page not found/)
})

test('login attempts are rate limited without an external store', async (context) => {
  const app = await createTestApp()
  context.after(() => app.close())

  const loginPage = await app.inject({ method: 'GET', url: '/login' })
  const setCookie = Array.isArray(loginPage.headers['set-cookie'])
    ? loginPage.headers['set-cookie'][0]
    : loginPage.headers['set-cookie']
  const cookie = setCookie.split(';', 1)[0]

  for (let attempt = 1; attempt <= 11; attempt += 1) {
    const response = await app.inject({
      method: 'POST',
      url: '/login',
      headers: {
        origin: 'http://finance.test',
        cookie,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        email: 'owner@example.com',
        password: 'this password is incorrect',
        csrfToken: 'invalid'
      }).toString()
    })

    assert.equal(response.statusCode, attempt <= 10 ? 403 : 429)
  }
})
