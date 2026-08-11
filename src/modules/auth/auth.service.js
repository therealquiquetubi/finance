import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  createSessionRecord,
  deleteSession,
  findActiveSession,
  findUserByEmail
} from './auth.repository.js'
import { normalizeEmail, passwordNeedsRehash, verifyPassword } from './password.js'

const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export function hashSessionToken(token) {
  return createHash('sha256').update(token, 'utf8').digest()
}

export function createCsrfToken(sessionToken, cookieSecret) {
  return createHmac('sha256', cookieSecret)
    .update(`csrf:${sessionToken}`, 'utf8')
    .digest('base64url')
}

export function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

export async function authenticateCredentials(database, { email, password }) {
  const user = await findUserByEmail(database, normalizeEmail(email))
  if (!user || !user.is_active) return null
  if (!(await verifyPassword(user.password_hash, password))) return null

  return {
    id: user.id,
    email: user.email,
    passwordNeedsRehash: passwordNeedsRehash(user.password_hash)
  }
}

export async function issueSession(database, { userId, ttlSeconds }) {
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashSessionToken(token)
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000)
  await createSessionRecord(database, { tokenHash, userId, expiresAt })
  return { token, tokenHash, expiresAt }
}

export async function resolveSession(database, token) {
  if (typeof token !== 'string' || !SESSION_TOKEN_PATTERN.test(token)) return null
  const tokenHash = hashSessionToken(token)
  const record = await findActiveSession(database, tokenHash)
  if (!record) return null

  return {
    token,
    tokenHash,
    expiresAt: record.expires_at,
    user: {
      id: record.user_id,
      email: record.email
    }
  }
}

export function revokeSession(database, tokenHash) {
  return deleteSession(database, tokenHash)
}

export function assertAllowedOrigin(request) {
  const origin = request.headers.origin
  if (origin && origin !== request.server.config.app.origin) {
    const error = new Error('Invalid request origin')
    error.statusCode = 403
    throw error
  }
}

export async function assertAuthenticatedCsrf(request) {
  assertAllowedOrigin(request)
  const submitted = request.body?.csrfToken
  const expected = createCsrfToken(request.auth.token, request.server.config.auth.cookieSecret)
  if (!constantTimeEqual(submitted, expected)) {
    const error = new Error('The request could not be verified.')
    error.statusCode = 403
    throw error
  }
}

export function authenticatedViewContext(request) {
  return {
    user: request.auth.user,
    csrfToken: createCsrfToken(request.auth.token, request.server.config.auth.cookieSecret)
  }
}

export async function resolveAuthentication(request, reply) {
  if (request.auth !== null) return request.auth

  const config = request.server.config
  const token = request.cookies[config.auth.sessionCookieName]
  const auth = await resolveSession(request.server.db, token)
  request.auth = auth

  if (!auth && token) clearSessionCookie(reply, config)
  return auth
}

export async function requireAuthentication(request, reply) {
  const auth = await resolveAuthentication(request, reply)
  if (!auth) return reply.redirect('/login')
  reply.header('Cache-Control', 'no-store')
}

export function setSessionCookie(reply, config, session) {
  reply.setCookie(config.auth.sessionCookieName, session.token, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.auth.cookieSecure,
    maxAge: config.auth.sessionTtlSeconds
  })
}

export function clearSessionCookie(reply, config) {
  reply.clearCookie(config.auth.sessionCookieName, {
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: config.auth.cookieSecure
  })
}
