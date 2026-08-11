import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hashPassword,
  normalizeEmail,
  passwordNeedsRehash,
  validateEmail,
  validatePassword,
  verifyPassword
} from '../src/modules/auth/password.js'
import {
  constantTimeEqual,
  createCsrfToken,
  hashSessionToken
} from '../src/modules/auth/auth.service.js'

test('email normalization and validation are deterministic', () => {
  assert.equal(normalizeEmail('  Owner@Example.COM '), 'owner@example.com')
  assert.equal(validateEmail('Owner@Example.COM'), 'owner@example.com')
  assert.throws(() => validateEmail('not-an-email'), /valid email/)
})

test('password validation enforces the Phase 0 minimum', () => {
  assert.equal(validatePassword('correct horse battery staple'), 'correct horse battery staple')
  assert.throws(() => validatePassword('too-short'), /at least 12/)
})

test('Argon2id hashes verify and retain the configured work factors', async () => {
  const password = 'correct horse battery staple'
  const hash = await hashPassword(password)

  assert.match(hash, /^\$argon2id\$v=19\$m=19456,p=1,t=2\$/)
  assert.equal(await verifyPassword(hash, password), true)
  assert.equal(await verifyPassword(hash, 'not the password'), false)
  assert.equal(passwordNeedsRehash(hash), false)
})

test('session hashing and CSRF derivation are stable and constant-time comparable', () => {
  const tokenHash = hashSessionToken('a'.repeat(43))
  assert.equal(tokenHash.length, 32)

  const csrf = createCsrfToken('a'.repeat(43), '12345678901234567890123456789012')
  assert.equal(constantTimeEqual(csrf, csrf), true)
  assert.equal(constantTimeEqual(csrf, `${csrf}x`), false)
})
