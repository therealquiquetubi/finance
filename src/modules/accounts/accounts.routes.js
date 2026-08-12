import { todayInTimeZone } from '../../lib/dates.js'
import { formatMoney } from '../../lib/money.js'
import { readId } from '../../lib/validation.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { listTransactions } from '../transactions/transactions.repository.js'
import { presentTransactionRow } from '../transactions/transaction-presenters.js'
import { fundOverview } from '../goals/goals.repository.js'
import { findAccount, listAccounts } from './accounts.repository.js'
import { ACCOUNT_TYPES, archiveAccount, createAccount, editAccount } from './accounts.service.js'
import { accountStatementHistory } from '../imports/imports.repository.js'

const accountTypes = Object.entries(ACCOUNT_TYPES).map(([value, definition]) => [value, definition.label])

function idFrom(request) {
  try { return readId(request.params.id) } catch { throw Object.assign(new Error('Account not found'), { statusCode: 404 }) }
}

function friendlyError(error) {
  return error.code === '23505' ? 'An active account already uses that name' : error.message
}

function presentAccount(account) {
  return { ...account, typeLabel: ACCOUNT_TYPES[account.type]?.label ?? account.type,
    balance: formatMoney(account.balance_minor, { currency: true }) }
}

function formData(request, values, extra = {}) {
  return { accountTypes, values, ...extra, ...authenticatedViewContext(request) }
}

export async function accountsRoutes(app) {
  app.get('/accounts', { preHandler: requireAuthentication }, async (request, reply) => {
    const accounts = await listAccounts(app.db, request.auth.user.id)
    return reply.viewAsync('pages/accounts/index.njk', { title: 'Accounts',
      ...authenticatedViewContext(request), accounts: accounts.map(presentAccount) })
  })

  app.get('/accounts/new', { preHandler: requireAuthentication }, async (request, reply) => reply.viewAsync('pages/accounts/form.njk', formData(request, { type: 'checking' }, {
    title: 'Add account', heading: 'Add account', action: '/accounts', submitLabel: 'Create account',
    cancelUrl: '/accounts', isNew: true, today: todayInTimeZone(app.config.finance.timeZone)
  })))

  app.post('/accounts', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    try {
      const accountId = await createAccount(app.db, { userId: request.auth.user.id,
        input: request.body, timeZone: app.config.finance.timeZone })
      return reply.redirect(`/accounts/${accountId}`, 303)
    } catch (error) {
      if (error.statusCode && error.statusCode !== 422) throw error
      return reply.code(422).viewAsync('pages/accounts/form.njk', formData(request, request.body, {
        title: 'Add account', heading: 'Add account', action: '/accounts', submitLabel: 'Create account',
        cancelUrl: '/accounts', isNew: true, today: todayInTimeZone(app.config.finance.timeZone),
        error: friendlyError(error)
      }))
    }
  })

  app.get('/accounts/:id', { preHandler: requireAuthentication }, async (request, reply) => {
    const account = await findAccount(app.db, request.auth.user.id, idFrom(request))
    if (!account) throw Object.assign(new Error('Account not found'), { statusCode: 404 })
    const [history, overview, statements] = await Promise.all([
      listTransactions(app.db, request.auth.user.id, { accountId: account.id, includeAudit: true, pageSize: 20 }),
      fundOverview(app.db, request.auth.user.id),accountStatementHistory(app.db,request.auth.user.id,account.id)
    ])
    history.rows = history.rows.map(presentTransactionRow)
    const fundAccount = overview.find((item) => String(item.id) === String(account.id))
    return reply.viewAsync('pages/accounts/detail.njk', { title: account.name,
      account: presentAccount(account), history, fundAccount: fundAccount ? {
        allocated: formatMoney(fundAccount.allocated_minor, { currency: true }),
        available: formatMoney(BigInt(fundAccount.balance_minor) - BigInt(fundAccount.allocated_minor), { currency: true }),
        shortfall: BigInt(fundAccount.allocated_minor) > BigInt(fundAccount.balance_minor),
        funds: fundAccount.funds.map((fund) => ({ ...fund, amount: formatMoney(fund.amount_minor, { currency: true }) }))
      } : null, statements, ...authenticatedViewContext(request) })
  })

  app.get('/accounts/:id/edit', { preHandler: requireAuthentication }, async (request, reply) => {
    const account = await findAccount(app.db, request.auth.user.id, idFrom(request))
    if (!account) throw Object.assign(new Error('Account not found'), { statusCode: 404 })
    return reply.viewAsync('pages/accounts/form.njk', formData(request, account, {
      title: `Edit ${account.name}`, heading: `Edit ${account.name}`, action: `/accounts/${account.id}/edit`,
      submitLabel: 'Save account', cancelUrl: `/accounts/${account.id}`, isNew: false
    }))
  })

  app.post('/accounts/:id/edit', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const accountId = idFrom(request)
    try {
      const result = await editAccount(app.db, { userId: request.auth.user.id, accountId, input: request.body })
      if (!result) throw Object.assign(new Error('Account not found'), { statusCode: 404 })
      return reply.redirect(`/accounts/${accountId}`, 303)
    } catch (error) {
      if (error.statusCode === 404) throw error
      return reply.code(error.statusCode ?? 422).viewAsync('pages/accounts/form.njk', formData(request, request.body, {
        title: 'Edit account', heading: 'Edit account', action: `/accounts/${accountId}/edit`,
        submitLabel: 'Save account', cancelUrl: `/accounts/${accountId}`, isNew: false,
        error: friendlyError(error)
      }))
    }
  })

  app.post('/accounts/:id/archive', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const accountId = idFrom(request)
    const account = await archiveAccount(app.db, { userId: request.auth.user.id, accountId,
      confirmed: request.body.confirmArchive === 'yes' })
    if (!account) throw Object.assign(new Error('Account not found'), { statusCode: 404 })
    return reply.redirect(`/accounts/${accountId}`, 303)
  })
}
