import { todayInTimeZone } from '../../lib/dates.js'
import { formatMoney } from '../../lib/money.js'
import { asArray, readId } from '../../lib/validation.js'
import { listAccounts } from '../accounts/accounts.repository.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { listCategories } from '../categories/categories.repository.js'
import { findTransaction, listTransactions } from './transactions.repository.js'
import { presentTransaction, presentTransactionRow, transactionToFormValues } from './transaction-presenters.js'
import { correctTransaction, createTransaction, reverseTransaction } from './transactions.service.js'
import { listProjects, projectPlan, transactionProjectAllocations } from '../projects/projects.repository.js'
import { transactionImportEvidence } from '../imports/imports.repository.js'

const NEW_KINDS = [['expense', 'Expense'], ['income', 'Income'], ['transfer', 'Transfer']]

function idFrom(request) {
  try { return readId(request.params.id) } catch { throw Object.assign(new Error('Transaction not found'), { statusCode: 404 }) }
}

function optionalId(value, label) {
  if (!value) return undefined
  try { return readId(value, label) } catch { throw Object.assign(new Error(`${label} filter is invalid`), { statusCode: 400 }) }
}

function optionalDate(value) {
  if (!value) return undefined
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw Object.assign(new Error('Date filter is invalid'), { statusCode: 400 })
  }
  return value
}

async function formOptions(app, userId) {
  const [accounts, categories, projects] = await Promise.all([
    listAccounts(app.db, userId, { includeArchived: false }),
    listCategories(app.db, userId, { includeArchived: false }), listProjects(app.db, userId)
  ])
  const projectOptions = []
  for (const project of projects) {
    const plan = await projectPlan(app.db, userId, project.id)
    projectOptions.push({ ...project, items: plan.items.filter((item) => item.status !== 'canceled' && !item.archived_at) })
  }
  return { accounts, categories, projects: projectOptions }
}

async function renderForm(app, request, reply, data) {
  const options = await formOptions(app, request.auth.user.id)
  const categoryIds = asArray(data.values?.categoryId)
  const splitAmounts = asArray(data.values?.splitAmount)
  const projectIds = asArray(data.values?.projectId)
  const values = {
    ...data.values,
    categoryIds: categoryIds.length ? categoryIds : [''],
    splitAmounts: splitAmounts.length ? splitAmounts : [''],
    projectIds: [...projectIds, '', '', '', ''].slice(0, Math.max(4, projectIds.length)),
    projectCostItemIds: asArray(data.values?.projectCostItemId),
    projectAmounts: asArray(data.values?.projectAmount)
  }
  return reply.code(data.statusCode ?? 200).viewAsync('pages/transactions/form.njk', {
    ...data, values, ...options, today: todayInTimeZone(app.config.finance.timeZone),
    ...authenticatedViewContext(request)
  })
}

function filterState(query) {
  const kinds = new Set(['income', 'expense', 'transfer', 'opening_balance', 'reversal'])
  const kind = query.kind && kinds.has(query.kind) ? query.kind : undefined
  return {
    account: optionalId(query.account, 'Account'),
    category: optionalId(query.category, 'Category'),
    kind,
    from: optionalDate(query.from),
    through: optionalDate(query.through),
    q: typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '',
    audit: query.audit === '1',
    page: /^\d+$/.test(query.page ?? '') ? Math.max(1, Number(query.page)) : 1
  }
}

function paginationUrl(filters, page) {
  const parameters = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (key !== 'page' && value !== undefined && value !== '' && value !== false) {
      parameters.set(key, value === true ? '1' : String(value))
    }
  }
  parameters.set('page', String(page))
  return `/transactions?${parameters}`
}

export async function transactionsRoutes(app) {
  app.get('/transactions', { preHandler: requireAuthentication }, async (request, reply) => {
    const filters = filterState(request.query)
    const result = await listTransactions(app.db, request.auth.user.id, {
      accountId: filters.account, categoryId: filters.category, kind: filters.kind,
      from: filters.from, through: filters.through, query: filters.q,
      includeAudit: filters.audit, page: filters.page
    })
    result.rows = result.rows.map(presentTransactionRow)
    const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize))
    const pageData = {
      result, totalPages,
      prevUrl: result.page > 1 ? paginationUrl(filters, result.page - 1) : null,
      nextUrl: result.page < totalPages ? paginationUrl(filters, result.page + 1) : null
    }
    if (request.headers['hx-request'] === 'true') {
      return reply.viewAsync('partials/transaction-results.njk', pageData)
    }
    const options = await formOptions(app, request.auth.user.id)
    return reply.viewAsync('pages/transactions/index.njk', {
      title: 'Transactions', filters, ...options, ...pageData, ...authenticatedViewContext(request)
    })
  })

  app.get('/transactions/new', { preHandler: requireAuthentication }, (request, reply) => renderForm(app, request, reply, {
    title: 'Add transaction', heading: 'Add transaction', action: '/transactions', submitLabel: 'Post transaction',
    cancelUrl: '/transactions', transactionKinds: NEW_KINDS,
    values: { kind: request.query.kind && ['income', 'expense', 'transfer'].includes(request.query.kind) ? request.query.kind : 'expense' }
  }))

  app.post('/transactions', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    try {
      const transactionId = await createTransaction(app.db, { userId: request.auth.user.id,
        input: request.body, timeZone: app.config.finance.timeZone })
      return reply.redirect(`/transactions/${transactionId}`, 303)
    } catch (error) {
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422,
        title: 'Add transaction', heading: 'Add transaction', action: '/transactions',
        submitLabel: 'Post transaction', cancelUrl: '/transactions', transactionKinds: NEW_KINDS,
        values: request.body, error: error.message })
    }
  })

  app.get('/transactions/:id', { preHandler: requireAuthentication }, async (request, reply) => {
    const transaction = await findTransaction(app.db, request.auth.user.id, idFrom(request))
    if (!transaction) throw Object.assign(new Error('Transaction not found'), { statusCode: 404 })
    const view = presentTransaction(transaction)
    const [projectAllocations,importEvidence] = await Promise.all([transactionProjectAllocations(app.db, request.auth.user.id, transaction.id),transactionImportEvidence(app.db,request.auth.user.id,transaction.id)])
    return reply.viewAsync('pages/transactions/detail.njk', {
      title: view.description, transaction: view,
      projectAllocations: projectAllocations.map((row) => ({ ...row, amount: formatMoney(row.amount_minor, { currency: true }) })),
      importEvidence:importEvidence.map(row=>({...row,effect:formatMoney(row.account_effect_minor,{currency:true})})),
      ...authenticatedViewContext(request)
    })
  })

  app.get('/transactions/:id/edit', { preHandler: requireAuthentication }, async (request, reply) => {
    const transaction = await findTransaction(app.db, request.auth.user.id, idFrom(request))
    if (!transaction) throw Object.assign(new Error('Transaction not found'), { statusCode: 404 })
    if (transaction.kind === 'reversal' || transaction.reversal_id) {
      throw Object.assign(new Error('This transaction cannot be corrected'), { statusCode: 409 })
    }
    const label = presentTransaction(transaction).kindLabel
    const projectAllocations = await transactionProjectAllocations(app.db, request.auth.user.id, transaction.id)
    const values = transactionToFormValues(transaction)
    values.projectId = projectAllocations.map((row) => String(row.project_id))
    values.projectCostItemId = projectAllocations.map((row) => row.cost_item_id ? String(row.cost_item_id) : '')
    values.projectAmount = projectAllocations.map((row) => formatMoney(row.amount_minor))
    return renderForm(app, request, reply, {
      title: `Correct ${transaction.description}`, heading: `Correct ${transaction.description}`,
      action: `/transactions/${transaction.id}/correct`, submitLabel: 'Post correction',
      cancelUrl: `/transactions/${transaction.id}`, transactionKinds: [[transaction.kind, label]],
      lockKind: true, values
    })
  })

  app.post('/transactions/:id/correct', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const transactionId = idFrom(request)
    try {
      const replacementId = await correctTransaction(app.db, { userId: request.auth.user.id,
        transactionId, input: request.body, timeZone: app.config.finance.timeZone })
      if (!replacementId) throw Object.assign(new Error('Transaction not found'), { statusCode: 404 })
      return reply.redirect(`/transactions/${replacementId}`, 303)
    } catch (error) {
      if (error.statusCode === 404) throw error
      const original = await findTransaction(app.db, request.auth.user.id, transactionId)
      const kind = original?.kind ?? request.body.kind
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422,
        title: 'Correct transaction', heading: 'Correct transaction',
        action: `/transactions/${transactionId}/correct`, submitLabel: 'Post correction',
        cancelUrl: `/transactions/${transactionId}`, transactionKinds: [[kind, kind.replace('_', ' ')]],
        lockKind: true, values: request.body, error: error.message })
    }
  })

  app.post('/transactions/:id/reverse', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const transactionId = idFrom(request)
    const reversalId = await reverseTransaction(app.db, { userId: request.auth.user.id, transactionId })
    if (!reversalId) throw Object.assign(new Error('Transaction not found'), { statusCode: 404 })
    return reply.redirect(`/transactions/${reversalId}`, 303)
  })
}
