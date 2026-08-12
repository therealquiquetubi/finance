import { currentMonthBounds, monthBounds, monthForTimeZone, shiftMonth, todayInTimeZone } from '../../lib/dates.js'
import { formatRate, savingsSummary } from '../../lib/financial-calculations.js'
import { formatMoney } from '../../lib/money.js'
import { listAccounts } from '../accounts/accounts.repository.js'
import { ACCOUNT_TYPES } from '../accounts/accounts.service.js'
import { authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { listTransactions } from '../transactions/transactions.repository.js'
import { presentTransactionRow } from '../transactions/transaction-presenters.js'
import { dashboardSummary } from './dashboard.repository.js'
import { budgetCategoryReport } from '../budgets/budgets.repository.js'
import { listScheduledSeries } from '../scheduled/scheduled.repository.js'
import { generateSeriesOccurrences } from '../scheduled/scheduled.service.js'
import { listGoals } from '../goals/goals.repository.js'
import { goalProgress } from '../../lib/goal-calculations.js'
import { taskProgress } from '../../lib/project-calculations.js'
import { listProjects } from '../projects/projects.repository.js'
import { mortgageLiabilitySummary } from '../mortgages/mortgages.repository.js'
import { mortgageProjection } from '../mortgages/mortgages.service.js'
import { listProjectionScenarios } from '../projections/projections.repository.js'
import { portfolioProjection } from '../projections/projections.service.js'
import { activeProjectionChoice } from '../scenario-planning/scenario-planning.repository.js'
import { reconciliationSummary } from '../imports/imports.repository.js'

export async function dashboardRoutes(app) {
  app.get('/dashboard', { preHandler: requireAuthentication }, async (request, reply) => {
    const userId = request.auth.user.id
    const month = currentMonthBounds(app.config.finance.timeZone)
    const currentMonth = monthForTimeZone(app.config.finance.timeZone)
    const today = todayInTimeZone(app.config.finance.timeZone)
    const projectionPromise=listProjectionScenarios(app.db,userId).then((items)=>portfolioProjection(app.db,{userId,timeZone:app.config.finance.timeZone,horizon:12,
      scenarioIds:items.find((item)=>item.is_active)?.id?[items.find((item)=>item.is_active).id]:[]}))
    const [summary, accounts, recent, budgetRows, series, goals, projects, mortgageSummary,portfolio,activeChoice,reconciliation] = await Promise.all([
      dashboardSummary(app.db, userId, month),
      listAccounts(app.db, userId, { includeArchived: false }),
      listTransactions(app.db, userId, { pageSize: 8 }),
      budgetCategoryReport(app.db, userId, currentMonth),
      listScheduledSeries(app.db, userId), listGoals(app.db, userId), listProjects(app.db, userId),
      mortgageLiabilitySummary(app.db, userId),projectionPromise,activeProjectionChoice(app.db,userId),reconciliationSummary(app.db,userId)
    ])
    const mortgageForecast = mortgageSummary.primary
      ? await mortgageProjection(app.db, { userId, mortgageId: mortgageSummary.primary.id })
      : null
    summary.mortgage_liabilities_minor = mortgageSummary.liabilityMinor
    summary.liabilities_minor = BigInt(summary.liabilities_minor) + mortgageSummary.liabilityMinor
    summary.net_worth_minor = BigInt(summary.net_worth_minor) - mortgageSummary.liabilityMinor
    const occurrences = await generateSeriesOccurrences(app.db, { userId, seriesList: series,
      from: monthBounds(shiftMonth(currentMonth, -11)).from, through: monthBounds(shiftMonth(currentMonth, 1)).through })
    const unresolved = occurrences.filter((item) => item.state === 'unresolved')
    const plannedIncome = budgetRows.filter((row) => row.kind === 'income').reduce((sum, row) => sum + BigInt(row.planned_minor), 0n)
    const plannedExpense = budgetRows.filter((row) => row.kind === 'expense').reduce((sum, row) => sum + BigInt(row.planned_minor), 0n)
    const planned = savingsSummary(plannedIncome, plannedExpense)
    const actual = savingsSummary(summary.income_minor, summary.expense_minor)
    const remainingIncome = unresolved.filter((item) => item.date.slice(0, 7) === currentMonth && item.version.kind === 'income').reduce((sum, item) => sum + BigInt(item.version.amount_minor), 0n)
    const remainingExpense = unresolved.filter((item) => item.date.slice(0, 7) === currentMonth && item.version.kind === 'expense').reduce((sum, item) => sum + BigInt(item.version.amount_minor), 0n)
    const expected = savingsSummary(actual.incomeMinor + remainingIncome, actual.expenseMinor + remainingExpense)
    const presentSavings = (value) => ({ savings: formatMoney(value.savingsMinor, { currency: true }), rate: formatRate(value.savingsRateBasisPoints) })
    const occurrenceRows = unresolved.filter((item) => item.date < today || item.date <= monthBounds(shiftMonth(currentMonth, 1)).through)
      .slice(0, 8).map((item) => ({ ...item, name: item.series.name,
        amount: formatMoney(item.version.amount_minor, { currency: true }), overdue: item.date < today }))
    return reply.viewAsync('pages/dashboard.njk', {
      title: 'Dashboard',
      summary: Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, formatMoney(value, { currency: true })])),
      accounts: accounts.map((account) => ({ ...account,
        typeLabel: ACCOUNT_TYPES[account.type].label,
        balance: formatMoney(account.balance_minor, { currency: true }) })),
      transactions: recent.rows.map(presentTransactionRow),
      monthLabel: new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(`${month.from}T00:00:00Z`)),
      budget: { planned: presentSavings(planned), expected: presentSavings(expected), actual: presentSavings(actual),
        expenseVariance: formatMoney(actual.expenseMinor - planned.expenseMinor, { currency: true }), month: currentMonth },
      occurrences: occurrenceRows,
      mortgage: mortgageSummary.primary ? {
        count: mortgageSummary.mortgages.length,
        total: formatMoney(mortgageSummary.liabilityMinor, { currency: true }),
        id: mortgageSummary.primary.id,
        name: mortgageSummary.primary.name,
        balance: formatMoney(BigInt(mortgageSummary.primary.current_principal_minor) +
          BigInt(mortgageSummary.primary.current_interest_minor) + BigInt(mortgageSummary.primary.current_fees_minor), { currency: true }),
        payoffDate: mortgageForecast?.result.payoffDate ?? 'No payoff within projection horizon',
        warning: mortgageForecast?.result.warning ?? null
      } : null,
      goals: goals.slice(0, 4).map((goal) => { const progress = goalProgress(goal.allocated_minor, goal.target_minor); return {
        ...goal, allocated: formatMoney(goal.allocated_minor, { currency: true }), target: formatMoney(goal.target_minor, { currency: true }),
        percent: `${(Number(progress.progressBasisPoints) / 100).toFixed(1)}%`, visualPercent: progress.visualPercent,
        needsAttention: goal.status === 'active' && BigInt(goal.planned_monthly_minor ?? 0) === 0n
      } }),
      projects: projects.filter((project) => ['active','paused','planning'].includes(project.status)).slice(0, 4).map((project) => {
        const progress = taskProgress([{ status: 'completed', weight: project.completed_weight },
          { status: 'in_progress', weight: BigInt(project.task_weight) - BigInt(project.completed_weight) }])
        const current = BigInt(project.current_estimate_minor); const fund = BigInt(project.fund_balance_minor)
        return { ...project, current: formatMoney(current, { currency: true }), fund: formatMoney(fund, { currency: true }),
          progress: progress.basisPoints === null ? 'N/A' : `${(Number(progress.basisPoints) / 100).toFixed(1)}%`,
          visualPercent: progress.visualPercent, fundingAttention: current > fund }
      }),
      projection: (()=>{const baseline=portfolio.baseline.planned.rows.at(-1),comparison=portfolio.comparisons[0],scenarioRow=comparison?.result.planned.rows.at(-1)
        const warning=[...portfolio.baseline.warnings,...portfolio.baseline.planned.warnings][0]
        return {through:baseline.month,cash:formatMoney(baseline.cashMinor,{currency:true}),freeCash:formatMoney(baseline.freeCashMinor,{currency:true}),
          netWorth:formatMoney(baseline.netWorthMinor,{currency:true}),warning:warning?.code?.replaceAll('_',' ')??null,
          scenario:comparison?{id:comparison.scenario.id,name:comparison.scenario.name,cash:formatMoney(scenarioRow.cashMinor,{currency:true}),
            netWorth:formatMoney(scenarioRow.netWorthMinor,{currency:true})}:null,
          decision:activeChoice?.decision_snapshot_id?(()=>{const row=activeChoice.result_summary.rows.at(-1);return {familyId:activeChoice.family_id,name:activeChoice.family_name,
            branch:activeChoice.branch_name,month:row.month,cashP10:formatMoney(row.cash.p10,{currency:true}),cashP50:formatMoney(row.cash.p50,{currency:true}),cashP90:formatMoney(row.cash.p90,{currency:true})}})():null}})(),
      reconciliation,
      ...authenticatedViewContext(request)
    })
  })
}
