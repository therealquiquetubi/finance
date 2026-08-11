import assert from 'node:assert/strict'
import test from 'node:test'
import { createUser } from '../src/modules/auth/auth.repository.js'
import { hashSessionToken } from '../src/modules/auth/auth.service.js'
import { hashPassword } from '../src/modules/auth/password.js'
import { createTestApp, testConfig } from './helpers/build-test-app.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

function hiddenValue(html, name) {
  const match = html.match(new RegExp(`name="${name}" value="([^"]+)"`))
  assert.ok(match, `Expected hidden input ${name}`)
  return match[1]
}

function cookiePair(response, name) {
  const headers = response.headers['set-cookie']
  const values = Array.isArray(headers) ? headers : [headers]
  const cookie = values.find((value) => value?.startsWith(`${name}=`))
  assert.ok(cookie, `Expected cookie ${name}`)
  return cookie.split(';', 1)[0]
}

if (!process.env.TEST_DATABASE_URL) {
  test('authentication integration flow', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('authentication, CSRF, session expiry, and logout flow', async (context) => {
    const database = await createIsolatedTestDatabase()
    context.after(() => database.close())

    const password = 'correct horse battery staple'
    await createUser(database.pool, {
      email: 'owner@example.com',
      passwordHash: await hashPassword(password)
    })

    const config = testConfig({ TEST_DATABASE_URL: process.env.TEST_DATABASE_URL })
    const app = await createTestApp({ pool: database.pool, config })
    context.after(() => app.close())

    const fabricatedSession = await app.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: `finance_session=${'x'.repeat(43)}` }
    })
    assert.equal(fabricatedSession.statusCode, 302)
    assert.equal(fabricatedSession.headers.location, '/login')

    const expiredToken = 'e'.repeat(43)
    const userResult = await database.pool.query(
      `SELECT id FROM users WHERE email = 'owner@example.com'`
    )
    await database.pool.query(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
       VALUES ($1, $2, now() - interval '2 hours', now() - interval '1 hour')`,
      [hashSessionToken(expiredToken), userResult.rows[0].id]
    )
    const expiredSession = await app.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: `finance_session=${expiredToken}` }
    })
    assert.equal(expiredSession.statusCode, 302)
    assert.equal(expiredSession.headers.location, '/login')

    const loginPage = await app.inject({ method: 'GET', url: '/login' })
    const loginCsrf = hiddenValue(loginPage.body, 'csrfToken')
    const loginCookie = cookiePair(loginPage, 'finance_session_login_csrf')

    const invalidCsrf = await app.inject({
      method: 'POST',
      url: '/login',
      headers: {
        origin: config.app.origin,
        cookie: loginCookie,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        email: 'owner@example.com',
        password,
        csrfToken: 'invalid'
      }).toString()
    })
    assert.equal(invalidCsrf.statusCode, 403)

    const wrongPasswordPage = await app.inject({ method: 'GET', url: '/login' })
    const wrongPasswordCsrf = hiddenValue(wrongPasswordPage.body, 'csrfToken')
    const wrongPasswordCookie = cookiePair(wrongPasswordPage, 'finance_session_login_csrf')
    const wrongPassword = await app.inject({
      method: 'POST',
      url: '/login',
      headers: {
        origin: config.app.origin,
        cookie: wrongPasswordCookie,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        email: 'owner@example.com',
        password: 'this password is incorrect',
        csrfToken: wrongPasswordCsrf
      }).toString()
    })
    assert.equal(wrongPassword.statusCode, 401)
    assert.match(wrongPassword.body, /The email or password is incorrect\./)

    const wrongOriginPage = await app.inject({ method: 'GET', url: '/login' })
    const wrongOriginCsrf = hiddenValue(wrongOriginPage.body, 'csrfToken')
    const wrongOriginCookie = cookiePair(wrongOriginPage, 'finance_session_login_csrf')
    const wrongOrigin = await app.inject({
      method: 'POST',
      url: '/login',
      headers: {
        origin: 'http://attacker.test',
        cookie: wrongOriginCookie,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        email: 'owner@example.com',
        password,
        csrfToken: wrongOriginCsrf
      }).toString()
    })
    assert.equal(wrongOrigin.statusCode, 403)

    const refreshedLogin = await app.inject({ method: 'GET', url: '/login' })
    const refreshedCsrf = hiddenValue(refreshedLogin.body, 'csrfToken')
    const refreshedCookie = cookiePair(refreshedLogin, 'finance_session_login_csrf')

    const login = await app.inject({
      method: 'POST',
      url: '/login',
      headers: {
        origin: config.app.origin,
        cookie: refreshedCookie,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({
        email: 'OWNER@example.com',
        password,
        csrfToken: refreshedCsrf
      }).toString()
    })
    assert.equal(login.statusCode, 303)
    assert.equal(login.headers.location, '/dashboard')
    const sessionCookie = cookiePair(login, 'finance_session')
    const sessionSetCookie = (Array.isArray(login.headers['set-cookie'])
      ? login.headers['set-cookie']
      : [login.headers['set-cookie']]
    ).find((value) => value.startsWith('finance_session='))
    assert.match(sessionSetCookie, /HttpOnly/)
    assert.match(sessionSetCookie, /SameSite=Strict/)
    assert.doesNotMatch(sessionSetCookie, /; Secure/)

    const dashboard = await app.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: sessionCookie }
    })
    assert.equal(dashboard.statusCode, 200)
    assert.match(dashboard.body, /owner@example\.com/)
    assert.equal(dashboard.headers['cache-control'], 'no-store')
    const logoutCsrf = hiddenValue(dashboard.body, 'csrfToken')

    const logout = await app.inject({
      method: 'POST',
      url: '/logout',
      headers: {
        origin: config.app.origin,
        cookie: sessionCookie,
        'content-type': 'application/x-www-form-urlencoded'
      },
      payload: new URLSearchParams({ csrfToken: logoutCsrf }).toString()
    })
    assert.equal(logout.statusCode, 303)
    assert.equal(logout.headers.location, '/login')

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: sessionCookie }
    })
    assert.equal(afterLogout.statusCode, 302)
    assert.equal(afterLogout.headers.location, '/login')
  })
}
