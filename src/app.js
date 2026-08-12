import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cookie from '@fastify/cookie'
import formbody from '@fastify/formbody'
import multipart from '@fastify/multipart'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import fastifyView from '@fastify/view'
import Fastify from 'fastify'
import nunjucks from 'nunjucks'
import { authRoutes } from './modules/auth/auth.routes.js'
import { resolveAuthentication } from './modules/auth/auth.service.js'
import { accountsRoutes } from './modules/accounts/accounts.routes.js'
import { categoriesRoutes } from './modules/categories/categories.routes.js'
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js'
import { healthRoutes } from './modules/health/health.routes.js'
import { transactionsRoutes } from './modules/transactions/transactions.routes.js'
import { budgetsRoutes } from './modules/budgets/budgets.routes.js'
import { scheduledRoutes } from './modules/scheduled/scheduled.routes.js'
import { goalsRoutes } from './modules/goals/goals.routes.js'
import { projectsRoutes } from './modules/projects/projects.routes.js'
import { mortgagesRoutes } from './modules/mortgages/mortgages.routes.js'
import { projectionsRoutes } from './modules/projections/projections.routes.js'
import { scenarioPlanningRoutes } from './modules/scenario-planning/scenario-planning.routes.js'
import { importsRoutes } from './modules/imports/imports.routes.js'
import { IMPORT_LIMITS } from './lib/statement-import.js'

const sourceDirectory = path.dirname(fileURLToPath(import.meta.url))
const htmxDirectory = path.dirname(fileURLToPath(import.meta.resolve('htmx.org')))

export async function buildApp({ config, pool, logger } = {}) {
  if (!config) throw new Error('buildApp requires config')
  if (!pool) throw new Error('buildApp requires pool')

  const app = Fastify({
    logger: logger ?? {
      level: config.logLevel,
      redact: ['req.headers.cookie', 'req.headers.authorization']
    },
    trustProxy: config.app.trustProxy,
    bodyLimit: 64 * 1024
  })

  app.decorate('config', config)
  app.decorate('db', pool)
  app.decorateRequest('auth', null)

  await app.register(cookie, {
    secret: config.auth.cookieSecret,
    hook: 'onRequest'
  })
  await app.register(formbody)
  await app.register(multipart, { attachFieldsToBody: 'keyValues', limits: { fileSize: IMPORT_LIMITS.fileSize, files: 1, fields: 12, parts: 13 } })
  await app.register(helmet, {
    hsts: config.auth.cookieSecure,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"]
      }
    }
  })
  await app.register(rateLimit, { global: false })
  await app.register(fastifyView, {
    engine: { nunjucks },
    root: path.join(sourceDirectory, 'views'),
    viewExt: 'njk',
    options: {
      autoescape: true,
      noCache: config.nodeEnv !== 'production'
    }
  })
  await app.register(fastifyStatic, {
    root: path.join(sourceDirectory, 'public'),
    prefix: '/assets/',
    cacheControl: config.nodeEnv === 'production',
    maxAge: config.nodeEnv === 'production' ? '1d' : 0
  })
  await app.register(fastifyStatic, {
    root: htmxDirectory,
    prefix: '/assets/vendor/',
    decorateReply: false,
    wildcard: false,
    allowedPath: (pathName) => pathName === '/htmx.min.js',
    cacheControl: true,
    immutable: true,
    maxAge: '30d'
  })

  await app.register(healthRoutes)
  await app.register(authRoutes)
  await app.register(dashboardRoutes)
  await app.register(accountsRoutes)
  await app.register(categoriesRoutes)
  await app.register(transactionsRoutes)
  await app.register(budgetsRoutes)
  await app.register(scheduledRoutes)
  await app.register(goalsRoutes)
  await app.register(projectsRoutes)
  await app.register(mortgagesRoutes)
  await app.register(projectionsRoutes)
  await app.register(scenarioPlanningRoutes)
  await app.register(importsRoutes)

  app.get('/', async (request, reply) => {
    const auth = await resolveAuthentication(request, reply)
    return reply.redirect(auth ? '/dashboard' : '/login')
  })

  app.setNotFoundHandler(async (_request, reply) => {
    return reply.code(404).viewAsync('pages/error.njk', {
      title: 'Page not found',
      statusCode: 404,
      message: 'The page you requested does not exist.'
    })
  })

  app.setErrorHandler(async (error, request, reply) => {
    const statusCode = error.statusCode && error.statusCode < 500 ? error.statusCode : 500
    if (statusCode >= 500) request.log.error({ err: error }, 'Request failed')

    if (reply.sent) return
    return reply.code(statusCode).viewAsync('pages/error.njk', {
      title: statusCode === 500 ? 'Something went wrong' : 'Request rejected',
      statusCode,
      message: statusCode === 500
        ? 'The application could not complete the request.'
        : error.message
    })
  })

  return app
}
