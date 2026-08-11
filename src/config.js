import { assertTimeZone } from './lib/dates.js'

const NODE_ENVIRONMENTS = new Set(['development', 'test', 'production'])
const LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])

function readString(env, name, { defaultValue, required = false, secret = false } = {}) {
  const value = env[name] ?? defaultValue

  if (value === undefined || value === '') {
    if (required) {
      throw new Error(`Missing required environment variable: ${name}`)
    }
    return value
  }

  if (typeof value !== 'string') {
    throw new Error(`Environment variable ${name} must be a string`)
  }

  const normalized = value.trim()
  if (!secret && normalized.length === 0 && required) {
    throw new Error(`Environment variable ${name} must not be empty`)
  }
  return secret ? value : normalized
}

function readInteger(env, name, defaultValue, { min, max }) {
  const raw = readString(env, name, { defaultValue: String(defaultValue) })
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Environment variable ${name} must be an integer`)
  }

  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Environment variable ${name} must be between ${min} and ${max}`)
  }
  return value
}

function readBoolean(env, name, defaultValue) {
  const raw = readString(env, name, { defaultValue: String(defaultValue) }).toLowerCase()
  if (raw !== 'true' && raw !== 'false') {
    throw new Error(`Environment variable ${name} must be true or false`)
  }
  return raw === 'true'
}

function readUrl(env, name, { required = false, protocols }) {
  const raw = readString(env, name, { required })
  if (!raw) return undefined

  let value
  try {
    value = new URL(raw)
  } catch {
    throw new Error(`Environment variable ${name} must be a valid URL`)
  }

  if (!protocols.includes(value.protocol)) {
    throw new Error(`Environment variable ${name} must use ${protocols.join(' or ')}`)
  }
  return value
}

export function loadConfig(env = process.env, { mode = 'app' } = {}) {
  const nodeEnv = readString(env, 'NODE_ENV', { defaultValue: 'development' })
  if (!NODE_ENVIRONMENTS.has(nodeEnv)) {
    throw new Error('Environment variable NODE_ENV must be development, test, or production')
  }

  const databaseUrl = readUrl(env, 'DATABASE_URL', {
    required: true,
    protocols: ['postgres:', 'postgresql:']
  })

  const appMode = mode === 'app'
  const appOrigin = readUrl(env, 'APP_ORIGIN', {
    required: appMode,
    protocols: ['http:', 'https:']
  })
  if (appOrigin && appOrigin.href !== `${appOrigin.origin}/`) {
    throw new Error('Environment variable APP_ORIGIN must not include a path, query, or fragment')
  }

  const cookieSecret = readString(env, 'COOKIE_SECRET', {
    required: appMode,
    secret: true
  })
  if (cookieSecret && Buffer.byteLength(cookieSecret, 'utf8') < 32) {
    throw new Error('Environment variable COOKIE_SECRET must contain at least 32 bytes')
  }

  const logLevel = readString(env, 'LOG_LEVEL', { defaultValue: 'info' })
  if (!LOG_LEVELS.has(logLevel)) {
    throw new Error('Environment variable LOG_LEVEL is invalid')
  }

  const trustProxyRaw = readString(env, 'TRUST_PROXY', { defaultValue: 'false' })
  if (!['false', 'true', 'loopback'].includes(trustProxyRaw)) {
    throw new Error('Environment variable TRUST_PROXY must be false, true, or loopback')
  }

  const sessionCookieName = readString(env, 'SESSION_COOKIE_NAME', {
    defaultValue: 'finance_session'
  })
  if (!/^[A-Za-z0-9_-]+$/.test(sessionCookieName)) {
    throw new Error('Environment variable SESSION_COOKIE_NAME contains invalid characters')
  }

  return Object.freeze({
    nodeEnv,
    isProduction: nodeEnv === 'production',
    app: Object.freeze({
      host: readString(env, 'APP_HOST', { defaultValue: '127.0.0.1' }),
      port: readInteger(env, 'APP_PORT', 3000, { min: 1, max: 65535 }),
      origin: appOrigin?.origin,
      trustProxy: trustProxyRaw === 'false' ? false : trustProxyRaw === 'true' ? true : 'loopback'
    }),
    database: Object.freeze({
      url: databaseUrl.href,
      poolMax: readInteger(env, 'DB_POOL_MAX', 5, { min: 1, max: 50 }),
      connectionTimeoutMs: readInteger(env, 'DB_CONNECTION_TIMEOUT_MS', 5000, {
        min: 100,
        max: 60000
      })
    }),
    auth: Object.freeze({
      cookieSecret,
      sessionCookieName,
      sessionTtlSeconds: readInteger(env, 'SESSION_TTL_SECONDS', 43200, {
        min: 300,
        max: 604800
      }),
      cookieSecure: readBoolean(env, 'COOKIE_SECURE', false)
    }),
    finance: Object.freeze({
      timeZone: assertTimeZone(readString(env, 'APP_TIMEZONE', {
        defaultValue: 'America/Mexico_City'
      })),
      currencyCode: 'MXN'
    }),
    logLevel
  })
}
