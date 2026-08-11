import { randomBytes } from 'node:crypto'
import {
  assertAllowedOrigin,
  authenticateCredentials,
  clearSessionCookie,
  constantTimeEqual,
  createCsrfToken,
  issueSession,
  requireAuthentication,
  resolveAuthentication,
  revokeSession,
  setSessionCookie
} from './auth.service.js'

function loginCsrfCookieName(config) {
  return `${config.auth.sessionCookieName}_login_csrf`
}

function setLoginCsrf(reply, config, token) {
  reply.setCookie(loginCsrfCookieName(config), token, {
    path: '/login',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.auth.cookieSecure,
    signed: true,
    maxAge: 600
  })
}

function clearLoginCsrf(reply, config) {
  reply.clearCookie(loginCsrfCookieName(config), {
    path: '/login',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.auth.cookieSecure
  })
}

function validateLoginCsrf(request, submittedToken) {
  const config = request.server.config
  const cookie = request.cookies[loginCsrfCookieName(config)]
  if (!cookie) return false
  const unsigned = request.unsignCookie(cookie)
  return unsigned.valid && constantTimeEqual(unsigned.value, submittedToken)
}

async function renderLogin(reply, config, { email = '', error = null, statusCode = 200 } = {}) {
  const csrfToken = randomBytes(32).toString('base64url')
  setLoginCsrf(reply, config, csrfToken)
  return reply.code(statusCode).viewAsync('pages/login.njk', {
    title: 'Sign in',
    email,
    error,
    csrfToken
  })
}

export async function authRoutes(app) {
  app.get('/login', async (request, reply) => {
    if (await resolveAuthentication(request, reply)) return reply.redirect('/dashboard')
    return renderLogin(reply, app.config)
  })

  app.post(
    '/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '15 minutes'
        }
      }
    },
    async (request, reply) => {
      assertAllowedOrigin(request)
      const email = typeof request.body?.email === 'string' ? request.body.email.trim() : ''
      const password = typeof request.body?.password === 'string' ? request.body.password : ''
      const csrfToken = request.body?.csrfToken

      if (!validateLoginCsrf(request, csrfToken)) {
        return renderLogin(reply, app.config, {
          email,
          error: 'Your form expired. Please try again.',
          statusCode: 403
        })
      }
      clearLoginCsrf(reply, app.config)

      const user = await authenticateCredentials(app.db, { email, password })
      if (!user) {
        return renderLogin(reply, app.config, {
          email,
          error: 'The email or password is incorrect.',
          statusCode: 401
        })
      }

      const session = await issueSession(app.db, {
        userId: user.id,
        ttlSeconds: app.config.auth.sessionTtlSeconds
      })
      setSessionCookie(reply, app.config, session)
      return reply.redirect('/dashboard', 303)
    }
  )

  app.post('/logout', { preHandler: requireAuthentication }, async (request, reply) => {
    assertAllowedOrigin(request)
    const submittedCsrf = request.body?.csrfToken
    const expectedCsrf = createCsrfToken(request.auth.token, app.config.auth.cookieSecret)
    if (!constantTimeEqual(submittedCsrf, expectedCsrf)) {
      return reply.code(403).viewAsync('pages/error.njk', {
        title: 'Request rejected',
        statusCode: 403,
        message: 'The request could not be verified.'
      })
    }

    await revokeSession(app.db, request.auth.tokenHash)
    clearSessionCookie(reply, app.config)
    return reply.redirect('/login', 303)
  })
}
