import argon2 from 'argon2'

export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_BYTES = 1024

const ARGON2_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
  hashLength: 32
})

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function validateEmail(value) {
  const email = normalizeEmail(value)
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid email address.')
  }
  return email
}

export function validatePassword(value) {
  if (typeof value !== 'string' || [...value].length < PASSWORD_MIN_LENGTH) {
    throw new Error(`Password must contain at least ${PASSWORD_MIN_LENGTH} characters.`)
  }
  if (Buffer.byteLength(value, 'utf8') > PASSWORD_MAX_BYTES) {
    throw new Error('Password is too long.')
  }
  return value
}

export function hashPassword(password) {
  return argon2.hash(validatePassword(password), ARGON2_OPTIONS)
}

export async function verifyPassword(passwordHash, password) {
  if (typeof passwordHash !== 'string' || typeof password !== 'string') return false
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) return false

  try {
    return await argon2.verify(passwordHash, password)
  } catch {
    return false
  }
}

export function passwordNeedsRehash(passwordHash) {
  return argon2.needsRehash(passwordHash, ARGON2_OPTIONS)
}
