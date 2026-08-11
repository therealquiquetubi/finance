import { databaseDate, monthBounds, monthForTimeZone, shiftMonth, todayInTimeZone } from '../../lib/dates.js'
import { behavioralRate, goalProgress, projectGoal, requiredMonthlyContribution } from '../../lib/goal-calculations.js'
import { formatMoney } from '../../lib/money.js'
import { readId } from '../../lib/validation.js'
import { listAccounts } from '../accounts/accounts.repository.js'
import { ACCOUNT_TYPES } from '../accounts/accounts.service.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { expectedFunding } from '../scheduled-funding/scheduled-funding.service.js'
import { listScheduledSeries } from '../scheduled/scheduled.repository.js'
import { findFund, findGoal, fundOverview, goalMovements, listGoals, monthlyFundContributions } from './goals.repository.js'
import { allocateToFund, archiveGoal, changeGoalStatus, contributionWindowBounds, createGoal, editGoal,
  rebalanceFund, releaseFromFund, transferBetweenFunds } from './goals.service.js'

function notFound() { return Object.assign(new Error('Goal not found'), { statusCode: 404 }) }
function goalId(request) { try { return readId(request.params.id, 'Goal') } catch { throw notFound() } }
function fundId(request) { try { return readId(request.params.id, 'Fund') } catch { throw notFound() } }
function money(value) { return formatMoney(value, { currency: true }) }
function percent(basisPoints) { return `${(Number(basisPoints) / 100).toFixed(1)}%` }

async function options(app, userId) {
  const accounts = await listAccounts(app.db, userId, { includeArchived: false })
  return { accounts: accounts.filter((account) => ['checking', 'savings', 'cash'].includes(account.type))
    .map((account) => ({ ...account, typeLabel: ACCOUNT_TYPES[account.type].label })) }
}

function formValues(goal = {}) {
  return { name: goal.name ?? '', description: goal.description ?? '',
    targetAmount: goal.target_minor === undefined ? '' : formatMoney(goal.target_minor),
    targetDate: goal.target_date ? databaseDate(goal.target_date) : '',
    plannedMonthlyAmount: goal.planned_monthly_minor ? formatMoney(goal.planned_monthly_minor) : '',
    priority: goal.priority ?? 'normal', openedOn: goal.opened_on ? databaseDate(goal.opened_on) : '' }
}

async function renderForm(app, request, reply, data) {
  return reply.code(data.statusCode ?? 200).viewAsync('pages/goals/form.njk', {
    ...authenticatedViewContext(request), today: todayInTimeZone(app.config.finance.timeZone), ...data
  })
}

async function goalProjection(app, userId, goal, window) {
  const timeZone = app.config.finance.timeZone; const today = todayInTimeZone(timeZone)
  const bounds = contributionWindowBounds(window, timeZone)
  const totals = await monthlyFundContributions(app.db, userId, goal.fund_id, bounds.from, bounds.through)
  const openedMonth = databaseDate(goal.opened_on).slice(0, 7)
  const activeTotals = totals.filter((item) => item.month >= openedMonth).map((item) => item.amount_minor)
  const behavior = behavioralRate(activeTotals.length ? activeTotals : [0n], Math.max(1, activeTotals.length))
  const series = await listScheduledSeries(app.db, userId)
  const through = monthBounds(shiftMonth(monthForTimeZone(timeZone), 119)).through
  const injections = (await expectedFunding(app.db, { userId, seriesList: series, from: today, through }))
    .filter((item) => String(item.fundId) === String(goal.fund_id))
  const common = { today, allocatedMinor: goal.allocated_minor, targetMinor: goal.target_minor, injections }
  return { window: bounds.size, behavior, injections,
    planned: projectGoal({ ...common, monthlyNumerator: goal.planned_monthly_minor ?? 0 }),
    behavioral: projectGoal({ ...common, monthlyNumerator: behavior.totalMinor, monthlyDenominator: behavior.activeMonths }),
    requiredMonthlyMinor: requiredMonthlyContribution({ ...common, targetDate: goal.target_date ? databaseDate(goal.target_date) : null }) }
}

function presentGoal(goal) {
  const progress = goalProgress(goal.allocated_minor, goal.target_minor)
  return { ...goal, ...progress, allocated: money(goal.allocated_minor), target: money(goal.target_minor),
    remaining: money(progress.remainingMinor), progressLabel: percent(progress.progressBasisPoints),
    funded: progress.remainingMinor === 0n, targetDateLabel: goal.target_date ? databaseDate(goal.target_date) : 'No target date' }
}

export async function goalsRoutes(app) {
  app.get('/goals', { preHandler: requireAuthentication }, async (request, reply) => {
    const goals = (await listGoals(app.db, request.auth.user.id)).map(presentGoal)
    return reply.viewAsync('pages/goals/index.njk', { title: 'Goals', goals, ...authenticatedViewContext(request) })
  })

  app.get('/goals/new', { preHandler: requireAuthentication }, (request, reply) => renderForm(app, request, reply, {
    title: 'Add goal', heading: 'Add a financial goal', action: '/goals', submitLabel: 'Create goal',
    cancelUrl: '/goals', isNew: true, values: formValues()
  }))

  app.post('/goals', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    try {
      const id = await createGoal(app.db, { userId: request.auth.user.id, input: request.body, timeZone: app.config.finance.timeZone })
      return reply.redirect(`/goals/${id}`, 303)
    } catch (error) {
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422, title: 'Add goal',
        heading: 'Add a financial goal', action: '/goals', submitLabel: 'Create goal', cancelUrl: '/goals',
        isNew: true, values: request.body, error: error.message })
    }
  })

  app.get('/goals/:id', { preHandler: requireAuthentication }, async (request, reply) => {
    const goal = await findGoal(app.db, request.auth.user.id, goalId(request)); if (!goal) throw notFound()
    const [overview, movements, projection, formOptions] = await Promise.all([
      fundOverview(app.db, request.auth.user.id), goalMovements(app.db, request.auth.user.id, goal.fund_id),
      goalProjection(app, request.auth.user.id, goal, request.query.window), options(app, request.auth.user.id)
    ])
    const accounts = overview.map((account) => ({ ...account,
      fundAmountMinor: account.funds.find((fund) => String(fund.fund_id) === String(goal.fund_id))?.amount_minor ?? 0 }))
      .filter((account) => BigInt(account.fundAmountMinor) !== 0n || !account.archived_at)
      .map((account) => ({ ...account, fundAmount: money(account.fundAmountMinor), available: money(BigInt(account.balance_minor) - BigInt(account.allocated_minor)) }))
    return reply.viewAsync('pages/goals/detail.njk', { title: goal.name, goal: presentGoal(goal), accounts,
      liquidAccounts: formOptions.accounts, allGoals: await listGoals(app.db, request.auth.user.id),
      movements: movements.map((item) => ({ ...item, date: databaseDate(item.effective_date), amount: money(item.amount_minor) })),
      projection: { ...projection, behavioralAmount: money(projection.behavior.monthlyMinor),
        plannedEta: projection.planned.eta ?? 'Beyond 10 years', behavioralEta: projection.behavioral.eta ?? 'Beyond 10 years',
        requiredMonthly: projection.requiredMonthlyMinor === null ? 'N/A' : money(projection.requiredMonthlyMinor),
        injections: projection.injections.map((item) => ({ ...item, amount: money(item.amountMinor) })) },
      today: todayInTimeZone(app.config.finance.timeZone), ...authenticatedViewContext(request) })
  })

  app.get('/goals/:id/edit', { preHandler: requireAuthentication }, async (request, reply) => {
    const goal = await findGoal(app.db, request.auth.user.id, goalId(request)); if (!goal) throw notFound()
    return renderForm(app, request, reply, { title: `Edit ${goal.name}`, heading: `Edit ${goal.name}`,
      action: `/goals/${goal.id}/edit`, submitLabel: 'Save goal', cancelUrl: `/goals/${goal.id}`,
      isNew: false, values: formValues(goal) })
  })

  app.post('/goals/:id/edit', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = goalId(request)
    try {
      if (!await editGoal(app.db, { userId: request.auth.user.id, goalId: id, input: request.body, timeZone: app.config.finance.timeZone })) throw notFound()
      return reply.redirect(`/goals/${id}`, 303)
    } catch (error) {
      if (error.statusCode === 404) throw error
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422, title: 'Edit goal', heading: 'Edit goal',
        action: `/goals/${id}/edit`, submitLabel: 'Save goal', cancelUrl: `/goals/${id}`, isNew: false,
        values: request.body, error: error.message })
    }
  })

  app.post('/goals/:id/status', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = goalId(request); if (!await changeGoalStatus(app.db, { userId: request.auth.user.id, goalId: id, status: request.body.status })) throw notFound()
    return reply.redirect(`/goals/${id}`, 303)
  })

  app.post('/goals/:id/archive', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = goalId(request); if (!await archiveGoal(app.db, { userId: request.auth.user.id, goalId: id,
      confirmed: request.body.confirm === 'yes', timeZone: app.config.finance.timeZone })) throw notFound()
    return reply.redirect('/goals', 303)
  })

  const movement = (service, idSelector) => async (request, reply) => {
    const id = idSelector(request)
    const fund = await findFund(app.db, request.auth.user.id, id); if (!fund?.goal_id) throw notFound()
    const result = await service(app.db, { userId: request.auth.user.id, fundId: id, input: request.body,
      timeZone: app.config.finance.timeZone })
    if (!result) throw notFound()
    const requested = String(request.body.returnTo ?? '')
    const returnTo = /^\/(?:goals|projects)\/\d+$/.test(requested)
      ? requested : fund.project_id ? `/projects/${fund.project_id}` : `/goals/${fund.goal_id}`
    return reply.redirect(returnTo, 303)
  }
  app.post('/funds/:id/contributions', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] },
    movement(allocateToFund, fundId))
  app.post('/funds/:id/releases', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] },
    movement(releaseFromFund, fundId))
  app.post('/funds/:id/rebalances', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] },
    movement(rebalanceFund, fundId))
  app.post('/funds/transfers', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    if (!await transferBetweenFunds(app.db, { userId: request.auth.user.id, input: request.body, timeZone: app.config.finance.timeZone })) throw notFound()
    const destination = await findFund(app.db, request.auth.user.id, readId(request.body.destinationFundId, 'Destination fund'))
    const requested = String(request.body.returnTo ?? '')
    return reply.redirect(/^\/(?:goals|projects)\/\d+$/.test(requested) ? requested
      : destination.project_id ? `/projects/${destination.project_id}` : `/goals/${destination.goal_id}`, 303)
  })

  app.get('/funds', { preHandler: requireAuthentication }, async (request, reply) => {
    const accounts = (await fundOverview(app.db, request.auth.user.id)).map((account) => ({ ...account,
      balance: money(account.balance_minor), allocated: money(account.allocated_minor),
      available: money(BigInt(account.balance_minor) - BigInt(account.allocated_minor)),
      shortfall: BigInt(account.allocated_minor) > BigInt(account.balance_minor),
      funds: account.funds.map((fund) => ({ ...fund, amount: money(fund.amount_minor) })) }))
    return reply.viewAsync('pages/funds/index.njk', { title: 'Fund overview', accounts, ...authenticatedViewContext(request) })
  })
}
