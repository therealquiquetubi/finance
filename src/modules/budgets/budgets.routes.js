import { monthBounds, monthForTimeZone, shiftMonth, validateMonth, isPastMonth, todayInTimeZone } from '../../lib/dates.js'
import { categoryVariance, formatRate, occurrenceAccountEffects, savingsSummary } from '../../lib/financial-calculations.js'
import { formatMoney } from '../../lib/money.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { budgetCategoryReport, cashBalancesThrough, findBudget, listBudgetCategories, twelveMonthActuals } from './budgets.repository.js'
import { copyPreviousBudget, saveBudget } from './budgets.service.js'
import { listScheduledSeries } from '../scheduled/scheduled.repository.js'
import { generateSeriesOccurrences } from '../scheduled/scheduled.service.js'

function monthFrom(request) {
  try { return validateMonth(request.params.month) } catch { throw Object.assign(new Error('Budget month not found'), { statusCode: 404 }) }
}

function money(value) { return formatMoney(value, { currency: true }) }

function monthLabel(month) {
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`))
}

function presentSummary(summary) {
  return {
    income: money(summary.incomeMinor), expenses: money(summary.expenseMinor), savings: money(summary.savingsMinor),
    rate: formatRate(summary.savingsRateBasisPoints)
  }
}

async function pageData(app, request, month, extra = {}) {
  const userId = request.auth.user.id
  const currentMonth = monthForTimeZone(app.config.finance.timeZone)
  const today = todayInTimeZone(app.config.finance.timeZone)
  const [budget, rows, categories, trend, series] = await Promise.all([
    findBudget(app.db, userId, month), budgetCategoryReport(app.db, userId, month),
    listBudgetCategories(app.db, userId), twelveMonthActuals(app.db, userId, month), listScheduledSeries(app.db, userId)
  ])
  const bounds = monthBounds(month)
  const scheduled = month < currentMonth ? [] : await generateSeriesOccurrences(app.db, {
    userId, seriesList: series, from: bounds.from, through: bounds.through
  })
  const unresolved = scheduled.filter((item) => item.state === 'unresolved')
  const expectedCategory = new Map()
  for (const occurrence of unresolved) {
    if (!['income', 'expense'].includes(occurrence.version.kind)) continue
    for (const split of occurrence.version.splits) {
      const key = String(split.category_id)
      expectedCategory.set(key, (expectedCategory.get(key) ?? 0n) + BigInt(split.amount_minor))
    }
  }
  const plannedIncome = rows.filter((row) => row.kind === 'income').reduce((sum, row) => sum + BigInt(row.planned_minor), 0n)
  const plannedExpense = rows.filter((row) => row.kind === 'expense').reduce((sum, row) => sum + BigInt(row.planned_minor), 0n)
  const actualIncome = rows.filter((row) => row.kind === 'income').reduce((sum, row) => sum + BigInt(row.actual_minor), 0n)
  const actualExpense = rows.filter((row) => row.kind === 'expense').reduce((sum, row) => sum + BigInt(row.actual_minor), 0n)
  const planned = savingsSummary(plannedIncome, plannedExpense)
  const actual = savingsSummary(actualIncome, actualExpense)
  const remainingIncome = unresolved.filter((item) => item.version.kind === 'income').reduce((sum, item) => sum + BigInt(item.version.amount_minor), 0n)
  const remainingExpense = unresolved.filter((item) => item.version.kind === 'expense').reduce((sum, item) => sum + BigInt(item.version.amount_minor), 0n)
  const expected = month < currentMonth ? actual : savingsSummary(
    (month === currentMonth ? actualIncome : 0n) + remainingIncome,
    (month === currentMonth ? actualExpense : 0n) + remainingExpense
  )
  const maxCategory = rows.reduce((max, row) => {
    const value = BigInt(row.planned_minor) > BigInt(row.actual_minor) ? BigInt(row.planned_minor) : BigInt(row.actual_minor)
    return value > max ? value : max
  }, 1n)
  const presentedRows = rows.map((row) => {
    const variance = categoryVariance(row.kind, row.planned_minor, row.actual_minor)
    const expectedMinor = month < currentMonth ? BigInt(row.actual_minor)
      : (month === currentMonth ? BigInt(row.actual_minor) : 0n) + (expectedCategory.get(String(row.id)) ?? 0n)
    return { ...row, planned: money(row.planned_minor), actual: money(row.actual_minor),
      expected: money(expectedMinor), expected_minor: expectedMinor.toString(),
      remaining: money(variance.remainingMinor), variance: money(variance.varianceMinor),
      plannedWidth: Number(BigInt(row.planned_minor) * 100n / maxCategory),
      actualWidth: Number(BigInt(row.actual_minor) * 100n / maxCategory) }
  })
  let values = Object.fromEntries(rows.map((row) => [String(row.id), formatMoney(row.planned_minor)]))
  if (extra.submitted) {
    const submittedIds = Array.isArray(extra.submitted.categoryId) ? extra.submitted.categoryId : [extra.submitted.categoryId]
    const submittedAmounts = Array.isArray(extra.submitted.plannedAmount) ? extra.submitted.plannedAmount : [extra.submitted.plannedAmount]
    values = Object.fromEntries(submittedIds.map((id, index) => [String(id), submittedAmounts[index] ?? '']))
  }
  const trendPresented = trend.map((row) => {
    const summary = savingsSummary(row.income_minor, row.expense_minor)
    const max = BigInt(row.income_minor) > BigInt(row.expense_minor) ? BigInt(row.income_minor) : BigInt(row.expense_minor)
    const boundedRate = summary.savingsRateBasisPoints === null ? 0n
      : summary.savingsRateBasisPoints < -10000n ? -10000n
        : summary.savingsRateBasisPoints > 10000n ? 10000n : summary.savingsRateBasisPoints
    return { ...row, label: monthLabel(row.month), income: money(row.income_minor), expense: money(row.expense_minor),
      savingsRate: formatRate(summary.savingsRateBasisPoints), rateChartValue: Number(boundedRate) / 100, maxMinor: max }
  })
  const trendMax = trendPresented.reduce((max, row) => row.maxMinor > max ? row.maxMinor : max, 1n)
  for (const row of trendPresented) {
    row.incomeWidth = Number(BigInt(row.income_minor) * 100n / trendMax)
    row.expenseWidth = Number(BigInt(row.expense_minor) * 100n / trendMax)
  }
  let cash = []
  let openingEffects = new Map()
  let closingEffects = new Map()
  let cashForecastUnavailable = false
  if (month < currentMonth) {
    cash = (await cashBalancesThrough(app.db, userId, bounds.through)).map((account) => ({ ...account,
      actual: money(account.balance_minor), opening: null, projected: null }))
  } else {
    const actualCash = await cashBalancesThrough(app.db, userId, today)
    closingEffects = occurrenceAccountEffects(unresolved)
    if (month > currentMonth) {
      const openingRangeMonths = (Number(month.slice(0, 4)) - Number(currentMonth.slice(0, 4))) * 12 + Number(month.slice(5, 7)) - Number(currentMonth.slice(5, 7))
      if (openingRangeMonths < 24) {
        const before = await generateSeriesOccurrences(app.db, { userId, seriesList: series, from: today, through: monthBounds(shiftMonth(month, -1)).through })
        openingEffects = occurrenceAccountEffects(before.filter((item) => item.state === 'unresolved'))
      } else cashForecastUnavailable = true
    }
    cash = actualCash.map((account) => {
      const actualMinor = BigInt(account.balance_minor); const openingMinor = actualMinor + (openingEffects.get(String(account.id)) ?? 0n)
      return { ...account, actual: money(actualMinor), opening: month > currentMonth ? (cashForecastUnavailable ? 'N/A' : money(openingMinor)) : null,
        projected: cashForecastUnavailable ? 'N/A' : money(openingMinor + (closingEffects.get(String(account.id)) ?? 0n)) }
    })
  }
  const cashTotals = {
    actual: money(cash.reduce((sum, account) => sum + BigInt(account.balance_minor), 0n)),
    opening: month > currentMonth ? (cashForecastUnavailable ? 'N/A' : money(cash.reduce((sum, account) => {
      const base = BigInt(account.balance_minor) + (openingEffects.get(String(account.id)) ?? 0n)
      return sum + base
    }, 0n))) : null,
    projected: month >= currentMonth ? (cashForecastUnavailable ? 'N/A' : money(cash.reduce((sum, account) => {
      const base = BigInt(account.balance_minor) + (openingEffects.get(String(account.id)) ?? 0n)
      return sum + base + (closingEffects.get(String(account.id)) ?? 0n)
    }, 0n))) : null
  }
  return {
    title: `${monthLabel(month)} budget`, month, monthLabel: monthLabel(month), budget,
    previousMonth: shiftMonth(month, -1), nextMonth: shiftMonth(month, 1),
    locked: isPastMonth(month, app.config.finance.timeZone), categories, values,
    rows: presentedRows, planned: presentSummary(planned), actual: presentSummary(actual),
    expected: presentSummary(expected), trend: trendPresented, bounds, cash,
    cashTotals, cashForecastUnavailable, currentMonth,
    ...authenticatedViewContext(request), ...extra
  }
}

export async function budgetsRoutes(app) {
  app.get('/budgets', { preHandler: requireAuthentication }, async (_request, reply) =>
    reply.redirect(`/budgets/${monthForTimeZone(app.config.finance.timeZone)}`))

  app.get('/budgets/:month', { preHandler: requireAuthentication }, async (request, reply) => {
    let noticeMessage = request.query.notice === 'saved' ? 'Budget saved.' : null
    const copied = /^copied-(\d+)-skipped-(\d+)$/.exec(request.query.notice ?? '')
    if (copied) noticeMessage = `Copied ${copied[1]} budget items; skipped ${copied[2]} archived categories.`
    return reply.viewAsync('pages/budgets/month.njk', await pageData(app, request, monthFrom(request), { noticeMessage }))
  })

  app.post('/budgets/:month', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const month = monthFrom(request)
    try {
      await saveBudget(app.db, { userId: request.auth.user.id, month, input: request.body,
        timeZone: app.config.finance.timeZone })
      return reply.redirect(`/budgets/${month}?notice=saved`, 303)
    } catch (error) {
      if (error.statusCode === 409) throw error
      return reply.code(error.statusCode ?? 422).viewAsync('pages/budgets/month.njk',
        await pageData(app, request, month, { error: error.message, submitted: request.body }))
    }
  })

  app.post('/budgets/:month/copy-previous', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const month = monthFrom(request)
    const result = await copyPreviousBudget(app.db, { userId: request.auth.user.id, month,
      timeZone: app.config.finance.timeZone })
    if (!result.copied) {
      const message = result.reason === 'target_has_items' ? 'This month already has budget items' : 'The previous month has no items to copy'
      return reply.code(409).viewAsync('pages/budgets/month.njk', await pageData(app, request, month, { error: message }))
    }
    return reply.redirect(`/budgets/${month}?notice=copied-${result.count}-skipped-${result.skipped}`, 303)
  })
}
