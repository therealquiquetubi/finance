import { databaseDate, monthBounds, monthForTimeZone, shiftMonth, todayInTimeZone } from '../../lib/dates.js'
import { formatMoney } from '../../lib/money.js'
import { readId } from '../../lib/validation.js'
import { listAccounts } from '../accounts/accounts.repository.js'
import { ACCOUNT_TYPES } from '../accounts/accounts.service.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { listCategories } from '../categories/categories.repository.js'
import { listGoals } from '../goals/goals.repository.js'
import { fundingPlanForDate } from '../scheduled-funding/scheduled-funding.repository.js'
import { applyOccurrenceFunding, createFundingTemplate, excludeOccurrenceFunding, fundingReview,
  overrideOccurrenceFunding } from '../scheduled-funding/scheduled-funding.service.js'
import { scheduledProjectAllocationsForOccurrence } from '../projects/projects.repository.js'
import { findSeries, latestOccurrenceAction, listScheduledSeries, matchingCandidates } from './scheduled.repository.js'
import { addScheduledVersion, createScheduledSeries, endScheduledSeries, generateSeriesOccurrences, matchOccurrence, occurrenceFor, postOccurrence, reopenOccurrence, skipOccurrence } from './scheduled.service.js'

const CADENCES = [
  ['one_time', 'One-time'], ['weekly', 'Weekly'], ['biweekly', 'Every 14 days'],
  ['twice_monthly', 'Twice monthly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']
]

function idFrom(request) {
  try { return readId(request.params.id) } catch { throw Object.assign(new Error('Scheduled transaction not found'), { statusCode: 404 }) }
}

function occurrenceDate(request) {
  const value = request.params.date
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
  return value
}

async function formOptions(app, userId) {
  const [accounts, categories] = await Promise.all([
    listAccounts(app.db, userId, { includeArchived: false }), listCategories(app.db, userId, { includeArchived: false })
  ])
  return { accounts: accounts.map((row) => ({ ...row, typeLabel: ACCOUNT_TYPES[row.type].label })), categories }
}

function versionValues(version, series) {
  if (!version) return { kind: 'expense', cadence: 'monthly', dayOne: 1, categoryIds: [''], splitAmounts: [''] }
  return { name: series.name, startDate: databaseDate(series.start_date), effectiveFrom: '', kind: version.kind,
    cadence: version.cadence, totalAmount: formatMoney(version.amount_minor), description: version.description,
    notes: version.notes, accountId: version.account_id, sourceAccountId: version.account_id,
    destinationAccountId: version.destination_account_id, dayOne: version.day_one, dayTwo: version.day_two,
    categoryIds: version.splits.map((split) => String(split.category_id)),
    splitAmounts: version.splits.map((split) => formatMoney(split.amount_minor)) }
}

function submittedValues(input) {
  const ids = input.categoryId === undefined ? [''] : Array.isArray(input.categoryId) ? input.categoryId : [input.categoryId]
  const amounts = input.splitAmount === undefined ? [''] : Array.isArray(input.splitAmount) ? input.splitAmount : [input.splitAmount]
  return { ...input, categoryIds: ids, splitAmounts: amounts }
}

async function renderForm(app, request, reply, data) {
  const options = await formOptions(app, request.auth.user.id)
  return reply.code(data.statusCode ?? 200).viewAsync('pages/scheduled/form.njk', {
    cadences: CADENCES, today: todayInTimeZone(app.config.finance.timeZone), ...options,
    ...authenticatedViewContext(request), ...data
  })
}

function presentOccurrence(item, today) {
  return { ...item, name: item.series.name, description: item.version.description,
    kind: item.version.kind, amount: formatMoney(item.version.amount_minor, { currency: true }),
    overdue: item.date < today && item.state === 'unresolved', upcoming: item.date >= today && item.state === 'unresolved' }
}

export async function scheduledRoutes(app) {
  app.get('/scheduled', { preHandler: requireAuthentication }, async (request, reply) => {
    const today = todayInTimeZone(app.config.finance.timeZone)
    const current = monthForTimeZone(app.config.finance.timeZone)
    const from = monthBounds(shiftMonth(current, -11)).from
    const through = monthBounds(shiftMonth(current, 12)).through
    const series = await listScheduledSeries(app.db, request.auth.user.id)
    const occurrences = await generateSeriesOccurrences(app.db, { userId: request.auth.user.id, seriesList: series, from, through })
    return reply.viewAsync('pages/scheduled/index.njk', { title: 'Scheduled transactions', series,
      occurrences: occurrences.map((item) => presentOccurrence(item, today)), today, ...authenticatedViewContext(request) })
  })

  app.get('/scheduled/new', { preHandler: requireAuthentication }, (request, reply) => renderForm(app, request, reply, {
    title: 'Add scheduled transaction', heading: 'Add scheduled transaction', action: '/scheduled', submitLabel: 'Create schedule',
    cancelUrl: '/scheduled', isNew: true, values: versionValues()
  }))

  app.post('/scheduled', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    try {
      const id = await createScheduledSeries(app.db, { userId: request.auth.user.id, input: request.body })
      return reply.redirect(`/scheduled/${id}`, 303)
    } catch (error) {
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422, title: 'Add scheduled transaction',
        heading: 'Add scheduled transaction', action: '/scheduled', submitLabel: 'Create schedule', cancelUrl: '/scheduled',
        isNew: true, values: submittedValues(request.body), error: error.message })
    }
  })

  app.get('/scheduled/:id', { preHandler: requireAuthentication }, async (request, reply) => {
    const series = await findSeries(app.db, request.auth.user.id, idFrom(request))
    if (!series) throw Object.assign(new Error('Scheduled transaction not found'), { statusCode: 404 })
    const currentMonth = monthForTimeZone(app.config.finance.timeZone)
    const lowerBound = monthBounds(shiftMonth(currentMonth, -11)).from
    const from = databaseDate(series.start_date) > lowerBound ? databaseDate(series.start_date) : lowerBound
    const through = monthBounds(shiftMonth(currentMonth, 12)).through
    const occurrences = from <= through ? await generateSeriesOccurrences(app.db, { userId: request.auth.user.id, seriesList: [series], from, through }) : []
    const fundingPlan = series.versions.at(-1)?.kind === 'income'
      ? await fundingPlanForDate(app.db, request.auth.user.id, series.id, todayInTimeZone(app.config.finance.timeZone)) : null
    return reply.viewAsync('pages/scheduled/detail.njk', { title: series.name, series, fundingPlan,
      goals: await listGoals(app.db, request.auth.user.id),
      occurrences: occurrences.map((item) => presentOccurrence(item, todayInTimeZone(app.config.finance.timeZone))),
      ...authenticatedViewContext(request) })
  })

  app.get('/scheduled/:id/edit', { preHandler: requireAuthentication }, async (request, reply) => {
    const series = await findSeries(app.db, request.auth.user.id, idFrom(request))
    if (!series) throw Object.assign(new Error('Scheduled transaction not found'), { statusCode: 404 })
    const version = series.versions.at(-1)
    const values = versionValues(version, series)
    if (series.series_type === 'one_time') values.effectiveFrom = databaseDate(series.start_date)
    return renderForm(app, request, reply, { title: `Edit ${series.name}`, heading: `New rule for ${series.name}`,
      action: `/scheduled/${series.id}/versions`, submitLabel: 'Save new version', cancelUrl: `/scheduled/${series.id}`,
      isNew: false, lockCadence: series.series_type === 'one_time', values })
  })

  app.post('/scheduled/:id/versions', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request)
    try {
      const result = await addScheduledVersion(app.db, { userId: request.auth.user.id, seriesId: id,
        input: request.body, timeZone: app.config.finance.timeZone })
      if (!result) throw Object.assign(new Error('Scheduled transaction not found'), { statusCode: 404 })
      return reply.redirect(`/scheduled/${id}`, 303)
    } catch (error) {
      if (error.statusCode === 404) throw error
      const series = await findSeries(app.db, request.auth.user.id, id)
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422, title: `Edit ${series.name}`,
        heading: `New rule for ${series.name}`, action: `/scheduled/${id}/versions`, submitLabel: 'Save new version',
        cancelUrl: `/scheduled/${id}`, isNew: false, lockCadence: series.series_type === 'one_time',
        values: submittedValues(request.body), error: error.message })
    }
  })

  app.post('/scheduled/:id/end', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request)
    const result = await endScheduledSeries(app.db, { userId: request.auth.user.id, seriesId: id,
      endDate: request.body.endDate, timeZone: app.config.finance.timeZone })
    if (!result) throw Object.assign(new Error('Scheduled transaction not found'), { statusCode: 404 })
    return reply.redirect(`/scheduled/${id}`, 303)
  })

  app.post('/scheduled/:id/funding-versions', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request)
    if (!await createFundingTemplate(app.db, { userId: request.auth.user.id, seriesId: id, input: request.body,
      timeZone: app.config.finance.timeZone })) throw Object.assign(new Error('Scheduled transaction not found'), { statusCode: 404 })
    return reply.redirect(`/scheduled/${id}`, 303)
  })

  app.get('/scheduled/:id/occurrences/:date/review', { preHandler: requireAuthentication }, async (request, reply) => {
    const seriesId = idFrom(request); const date = occurrenceDate(request)
    const occurrence = await occurrenceFor(app.db, { userId: request.auth.user.id, seriesId, date })
    if (!occurrence) throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    const [latest, candidates, options, goals, fundingPlan, projectAllocations] = await Promise.all([
      latestOccurrenceAction(app.db, request.auth.user.id, seriesId, date),
      matchingCandidates(app.db, request.auth.user.id, { kind: occurrence.version.kind, date }),
      formOptions(app, request.auth.user.id), listGoals(app.db, request.auth.user.id),
      occurrence.version.kind === 'income' ? fundingPlanForDate(app.db, request.auth.user.id, seriesId, date) : null,
      occurrence.version.kind === 'expense'
        ? scheduledProjectAllocationsForOccurrence(app.db, request.auth.user.id, seriesId, date) : []
    ])
    return reply.viewAsync('pages/scheduled/review.njk', { title: `Review ${occurrence.series.name}`,
      occurrence, latest, candidates: candidates.map((row) => ({ ...row, amount: formatMoney(row.amount_minor, { currency: true }) })),
      occurrenceAmount: formatMoney(occurrence.version.amount_minor, { currency: true }),
      values: versionValues(occurrence.version, occurrence.series), today: todayInTimeZone(app.config.finance.timeZone),
      canPost: date <= todayInTimeZone(app.config.finance.timeZone), goals, fundingPlan,
      projectAllocations: projectAllocations.map((row) => ({ ...row, amount: formatMoney(row.amount_minor, { currency: true }) })),
      ...options, ...authenticatedViewContext(request) })
  })

  app.post('/scheduled/:id/occurrences/:date/funding-override', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    if (!await overrideOccurrenceFunding(app.db, { userId: request.auth.user.id, seriesId: id, date, input: request.body })) {
      throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    }
    return reply.redirect(`/scheduled/${id}/occurrences/${date}/review`, 303)
  })

  app.post('/scheduled/:id/occurrences/:date/funding-exclude', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    if (!await excludeOccurrenceFunding(app.db, { userId: request.auth.user.id, seriesId: id, date })) {
      throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    }
    return reply.redirect(`/scheduled/${id}/occurrences/${date}/review`, 303)
  })

  app.get('/scheduled/:id/occurrences/:date/funding-review', { preHandler: requireAuthentication }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    const review = await fundingReview(app.db, { userId: request.auth.user.id, seriesId: id, date })
    if (!review) throw Object.assign(new Error('Income occurrence not found'), { statusCode: 404 })
    return reply.viewAsync('pages/scheduled/funding-review.njk', { title: `Allocate ${review.occurrence.series.name}`,
      review: { ...review, receiptAmount: review.receipt ? formatMoney(review.receipt.amountMinor, { currency: true }) : null,
        suggestions: review.suggestions.map((item) => ({ ...item, amount: formatMoney(item.amountMinor) })) },
      goals: await listGoals(app.db, request.auth.user.id), ...authenticatedViewContext(request) })
  })

  app.post('/scheduled/:id/occurrences/:date/funding-apply', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    if (!await applyOccurrenceFunding(app.db, { userId: request.auth.user.id, seriesId: id, date, input: request.body,
      timeZone: app.config.finance.timeZone })) throw Object.assign(new Error('Income occurrence not found'), { statusCode: 404 })
    return reply.redirect(`/scheduled/${id}`, 303)
  })

  app.post('/scheduled/:id/occurrences/:date/post', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    const transactionId = await postOccurrence(app.db, { userId: request.auth.user.id, seriesId: id, date,
      input: request.body.adjust === 'yes' ? request.body : null, timeZone: app.config.finance.timeZone })
    if (!transactionId) throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    return reply.redirect(`/transactions/${transactionId}`, 303)
  })

  app.post('/scheduled/:id/occurrences/:date/match', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    const transactionId = await matchOccurrence(app.db, { userId: request.auth.user.id, seriesId: id, date,
      transactionId: readId(request.body.transactionId, 'Transaction') })
    if (!transactionId) throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    return reply.redirect(`/scheduled/${id}`, 303)
  })

  app.post('/scheduled/:id/occurrences/:date/skip', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    if (!await skipOccurrence(app.db, { userId: request.auth.user.id, seriesId: id, date, note: request.body.note })) {
      throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    }
    return reply.redirect(`/scheduled/${id}`, 303)
  })

  app.post('/scheduled/:id/occurrences/:date/reopen', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const id = idFrom(request); const date = occurrenceDate(request)
    if (!await reopenOccurrence(app.db, { userId: request.auth.user.id, seriesId: id, date })) {
      throw Object.assign(new Error('Occurrence not found'), { statusCode: 404 })
    }
    return reply.redirect(`/scheduled/${id}/occurrences/${date}/review`, 303)
  })
}
