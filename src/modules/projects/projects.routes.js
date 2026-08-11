import { databaseDate, monthBounds, monthForTimeZone, shiftMonth, todayInTimeZone } from '../../lib/dates.js'
import { cumulativeProjectSeries, projectCostSummary, projectFundingSummary, taskProgress } from '../../lib/project-calculations.js'
import { formatMoney } from '../../lib/money.js'
import { readId } from '../../lib/validation.js'
import { listAccounts } from '../accounts/accounts.repository.js'
import { assertAuthenticatedCsrf, authenticatedViewContext, requireAuthentication } from '../auth/auth.service.js'
import { fundOverview, listGoals } from '../goals/goals.repository.js'
import { latestOccurrenceAction, listScheduledSeries } from '../scheduled/scheduled.repository.js'
import { generateSeriesOccurrences, occurrenceFor } from '../scheduled/scheduled.service.js'
import { addCostItem, addPhase, addTask, changeProjectStatus, convertScheduledAllocation, createProject,
  createProjectDraw, editProject, setExpenseAllocations, setScheduledAllocations, updateCostItem,
  updatePhase, updateTask } from './projects.service.js'
import { expenseCandidates, findProject, listProjects, paymentCandidates, projectActualAllocations,
  projectDraws, projectPlan, projectScheduledAllocations } from './projects.repository.js'

function notFound() { return Object.assign(new Error('Project not found'), { statusCode: 404 }) }
function id(value, label = 'Project') { try { return readId(value, label) } catch { throw notFound() } }
function projectId(request) { return id(request.params.id) }
function money(value) { return formatMoney(value, { currency: true }) }
function pct(value) { return value === null ? 'N/A' : `${(Number(value) / 100).toFixed(1)}%` }

async function projectFormOptions(app, userId) {
  const goals = await listGoals(app.db, userId)
  const used = await app.db.query(`SELECT fund_id FROM projects WHERE user_id=$1 AND archived_at IS NULL`, [userId])
  const usedIds = new Set(used.rows.map((row) => String(row.fund_id)))
  return { goalFunds: goals.filter((goal) => !usedIds.has(String(goal.fund_id))) }
}

function projectValues(row = {}) {
  return { name: row.name ?? '', description: row.description ?? '', notes: row.notes ?? '',
    startDate: row.start_date ? databaseDate(row.start_date) : '',
    targetCompletionDate: row.target_completion_date ? databaseDate(row.target_completion_date) : '',
    fundingTargetOverride: row.funding_target_override_minor === null || row.funding_target_override_minor === undefined
      ? '' : formatMoney(row.funding_target_override_minor), fundMode: row.owns_fund === false ? 'existing' : 'dedicated',
    fundId: row.fund_id ?? '', fundName: '' }
}

async function renderForm(app, request, reply, data) {
  return reply.code(data.statusCode ?? 200).viewAsync('pages/projects/form.njk', {
    ...await projectFormOptions(app, request.auth.user.id), ...authenticatedViewContext(request), ...data
  })
}

function presentProject(row) {
  const progress = taskProgress(row.task_weight === undefined ? [] : [
    { status: 'completed', weight: row.completed_weight },
    { status: 'in_progress', weight: BigInt(row.task_weight) - BigInt(row.completed_weight) }
  ])
  return { ...row, original: row.original_budget_minor === null ? 'Not baselined' : money(row.original_budget_minor),
    currentEstimate: money(row.current_estimate_minor ?? 0), fundBalance: money(row.fund_balance_minor ?? 0),
    progressLabel: pct(progress.basisPoints), visualPercent: progress.visualPercent }
}

export async function projectsRoutes(app) {
  app.get('/projects', { preHandler: requireAuthentication }, async (request, reply) => {
    const projects = (await listProjects(app.db, request.auth.user.id, { includeArchived: request.query.archived === '1' })).map(presentProject)
    return reply.viewAsync('pages/projects/index.njk', { title: 'Projects', projects, ...authenticatedViewContext(request) })
  })

  app.get('/projects/new', { preHandler: requireAuthentication }, (request, reply) => renderForm(app, request, reply, {
    title: 'Add project', heading: 'Add project', action: '/projects', submitLabel: 'Create project', cancelUrl: '/projects',
    isNew: true, values: projectValues()
  }))

  app.post('/projects', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    try {
      const result = await createProject(app.db, { userId: request.auth.user.id, input: request.body,
        timeZone: app.config.finance.timeZone })
      return reply.redirect(`/projects/${result}`, 303)
    } catch (error) {
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422, title: 'Add project', heading: 'Add project',
        action: '/projects', submitLabel: 'Create project', cancelUrl: '/projects', isNew: true,
        values: request.body, error: error.code === '23505' ? 'That project or fund name is already in use' : error.message })
    }
  })

  app.get('/projects/:id', { preHandler: requireAuthentication }, async (request, reply) => {
    const pid = projectId(request); const project = await findProject(app.db, request.auth.user.id, pid); if (!project) throw notFound()
    const [plan, actualRows, scheduledRows, draws, candidates, payments, overview, accounts, series] = await Promise.all([
      projectPlan(app.db, request.auth.user.id, pid), projectActualAllocations(app.db, request.auth.user.id, pid),
      projectScheduledAllocations(app.db, request.auth.user.id, pid), projectDraws(app.db, request.auth.user.id, pid),
      expenseCandidates(app.db, request.auth.user.id), paymentCandidates(app.db, request.auth.user.id),
      fundOverview(app.db, request.auth.user.id), listAccounts(app.db, request.auth.user.id, { includeArchived: false }),
      listScheduledSeries(app.db, request.auth.user.id)
    ])
    for (const task of plan.tasks) task.dueDateValue = task.due_date ? databaseDate(task.due_date) : ''
    for (const item of plan.items) {
      item.plannedDateValue = item.planned_date ? databaseDate(item.planned_date) : ''
      item.estimatedInput = item.estimated_minor === null ? '' : formatMoney(item.estimated_minor)
      item.baseline = item.baseline_minor === null ? '—' : money(item.baseline_minor)
    }
    const currentMonth = monthForTimeZone(app.config.finance.timeZone)
    const occurrenceOptions = await generateSeriesOccurrences(app.db, { userId: request.auth.user.id, seriesList: series,
      from: monthBounds(currentMonth).from, through: monthBounds(shiftMonth(currentMonth, 23)).through })
    let expectedMinor = 0n
    const scheduled = []
    for (const row of scheduledRows) {
      const action = await latestOccurrenceAction(app.db, request.auth.user.id, row.series_id, databaseDate(row.occurrence_date))
      const generated = await occurrenceFor(app.db, { userId: request.auth.user.id, seriesId: row.series_id,
        date: databaseDate(row.occurrence_date) })
      const openAction = !action || action.action === 'reopened'
      const unresolved = openAction && generated?.version.kind === 'expense'
      if (unresolved) expectedMinor += BigInt(row.allocated_minor)
      scheduled.push({ ...row, date: databaseDate(row.occurrence_date), amount: money(row.allocated_minor),
        amountInput: formatMoney(row.allocated_minor), action, unresolved,
        reconciliation: openAction && (!generated || generated.version.kind !== 'expense' ||
          BigInt(row.allocated_minor) > BigInt(generated.version.amount_minor)) })
    }
    const effectiveActual = actualRows.filter((row) => row.effective_kind === 'expense' && !row.reversal_id)
    const actualMinor = effectiveActual.reduce((sum, row) => sum + BigInt(row.allocated_minor), 0n)
    const actualTotals = new Map()
    for (const row of actualRows) actualTotals.set(String(row.root_transaction_id),
      (actualTotals.get(String(row.root_transaction_id)) ?? 0n) + BigInt(row.allocated_minor))
    const creditActualMinor = effectiveActual.filter((row) => ['credit_card','other_liability'].includes(row.account_type))
      .reduce((sum, row) => sum + BigInt(row.allocated_minor), 0n)
    const creditDrawMinor = draws.filter((row) => String(row.payment_transaction_id) !== String(row.expense_root_transaction_id) &&
      !row.payment_reversal_id && !row.payment_replacement_id)
      .reduce((sum, row) => sum + BigInt(row.amount_minor), 0n)
    const cost = projectCostSummary({ originalMinor: project.original_budget_minor ?? 0, actualMinor,
      items: plan.items.map((item) => ({ status: item.status, estimatedMinor: item.estimated_minor === null ? null : BigInt(item.estimated_minor) })) })
    const funding = projectFundingSummary({ currentEstimateMinor: cost.currentMinor, actualMinor,
      creditActualMinor, creditDrawMinor, fundBalanceMinor: project.fund_balance_minor,
      targetOverrideMinor: project.funding_target_override_minor })
    const progress = taskProgress(plan.tasks.map((task) => ({ status: task.status, weight: task.weight })))
    const phaseMap = new Map(plan.phases.map((phase) => [String(phase.id), { ...phase, tasks: [], items: [],
      baselineMinor: 0n, currentMinor: 0n, actualMinor: 0n }]))
    for (const task of plan.tasks) phaseMap.get(String(task.phase_id))?.tasks.push(task)
    for (const item of plan.items) { const phase = phaseMap.get(String(item.phase_id)); if (!phase) continue
      phase.items.push(item); phase.baselineMinor += BigInt(item.baseline_minor ?? 0)
      if (item.status !== 'canceled') phase.currentMinor += BigInt(item.estimated_minor ?? 0) }
    for (const row of effectiveActual) if (row.cost_item_id) {
      const item = plan.items.find((candidate) => String(candidate.id) === String(row.cost_item_id)); const phase = item && phaseMap.get(String(item.phase_id))
      if (phase) phase.actualMinor += BigInt(row.allocated_minor)
    }
    const phaseMaximum = [...phaseMap.values()].reduce((maximum, phase) => {
      for (const value of [phase.baselineMinor, phase.currentMinor, phase.actualMinor]) if (value > maximum) maximum = value
      return maximum
    }, 0n)
    const chartPercent = (value) => phaseMaximum ? Number(BigInt(value) * 100n / phaseMaximum) : 0
    const today = todayInTimeZone(app.config.finance.timeZone)
    const datedValues = [project.start_date && databaseDate(project.start_date), project.target_completion_date && databaseDate(project.target_completion_date),
      ...plan.items.flatMap((item) => [item.baseline_planned_date && databaseDate(item.baseline_planned_date), item.planned_date && databaseDate(item.planned_date)]),
      ...effectiveActual.map((row) => databaseDate(row.transaction_date))].filter(Boolean).sort()
    let firstMonth = (datedValues[0] ?? today).slice(0, 7)
    let lastMonth = (datedValues.at(-1) ?? today).slice(0, 7)
    if (lastMonth < firstMonth) [firstMonth, lastMonth] = [lastMonth, firstMonth]
    const months = []
    for (let month = firstMonth; month <= lastMonth && months.length < 120; month = shiftMonth(month, 1)) months.push(month)
    const cumulative = cumulativeProjectSeries({ months,
      baselineItems: plan.items.filter((item) => item.status !== 'canceled' && item.baseline_minor !== null)
        .map((item) => ({ date: item.baseline_planned_date ? databaseDate(item.baseline_planned_date) : (project.start_date ? databaseDate(project.start_date) : today), amountMinor: item.baseline_minor })),
      currentItems: plan.items.filter((item) => item.status !== 'canceled' && item.estimated_minor !== null)
        .map((item) => ({ date: item.planned_date ? databaseDate(item.planned_date) : (project.target_completion_date ? databaseDate(project.target_completion_date) : today), amountMinor: item.estimated_minor })),
      actuals: effectiveActual.map((row) => ({ date: databaseDate(row.transaction_date), amountMinor: row.allocated_minor }))
    })
    const cumulativeMaximum = cumulative.reduce((maximum, row) => {
      for (const value of [row.baselineMinor, row.currentMinor, row.actualMinor]) if (value > maximum) maximum = value
      return maximum
    }, 0n)
    const fundAccountRows = overview.map((account) => ({ ...account,
      amountMinor: account.funds.find((fund) => String(fund.fund_id) === String(project.fund_id))?.amount_minor ?? 0 }))
      .filter((account) => BigInt(account.amountMinor) > 0n)
    return reply.viewAsync('pages/projects/detail.njk', { title: project.name, project, plan,
      phases: [...phaseMap.values()].map((phase) => ({ ...phase, baseline: money(phase.baselineMinor),
        current: money(phase.currentMinor), actual: money(phase.actualMinor), baselinePercent: chartPercent(phase.baselineMinor),
        currentPercent: chartPercent(phase.currentMinor), actualPercent: chartPercent(phase.actualMinor) })),
      cumulative: cumulative.map((row) => ({ ...row, baseline: money(row.baselineMinor), current: money(row.currentMinor),
        actual: money(row.actualMinor), baselinePercent: cumulativeMaximum ? Number(row.baselineMinor * 100n / cumulativeMaximum) : 0,
        currentPercent: cumulativeMaximum ? Number(row.currentMinor * 100n / cumulativeMaximum) : 0,
        actualPercent: cumulativeMaximum ? Number(row.actualMinor * 100n / cumulativeMaximum) : 0 })),
      actuals: actualRows.map((row) => ({ ...row, date: databaseDate(row.transaction_date), amount: money(row.allocated_minor),
        reconciliation: row.effective_kind !== 'expense' || row.reversal_id ||
          actualTotals.get(String(row.root_transaction_id)) > BigInt(row.effective_amount_minor) })),
      scheduled, draws: draws.map((row) => ({ ...row, amount: money(row.amount_minor), date: databaseDate(row.transaction_date),
        reconciliation: Boolean(row.payment_reversal_id || row.payment_replacement_id) })),
      candidates: candidates.map((row) => ({ ...row, date: databaseDate(row.transaction_date), amount: money(row.amount_minor) })),
      payments: payments.map((row) => ({ ...row, date: databaseDate(row.transaction_date), amount: money(row.amount_minor) })),
      occurrenceOptions: occurrenceOptions.filter((item) => item.version.kind === 'expense' && item.state === 'unresolved')
        .map((item) => ({ ...item, name: item.series.name, amount: money(item.version.amount_minor) })),
      fundAccounts: fundAccountRows.map((row) => ({ ...row, amount: money(row.amountMinor) })),
      liquidAccounts: accounts.filter((account) => ['checking','savings','cash'].includes(account.type)),
      summary: { original: project.original_budget_minor === null ? 'Not baselined' : money(cost.originalMinor),
        current: money(cost.currentMinor), expected: money(expectedMinor), actual: money(cost.actualMinor),
        remaining: money(cost.remainingMinor), estimateVariance: money(cost.estimateVarianceMinor),
        actualVariance: money(cost.actualVarianceMinor), progress: pct(progress.basisPoints), progressVisual: progress.visualPercent,
        fundBalance: money(funding.fundBalanceMinor), fundingTarget: money(funding.targetMinor),
        fundingShortfall: money(funding.shortfallMinor), hasFundingShortfall: funding.shortfallMinor > 0n,
        fundingProgress: pct(funding.basisPoints), fundingVisual: funding.visualPercent,
        unpaidCredit: money(funding.unpaidCreditMinor) }, today,
      ...authenticatedViewContext(request) })
  })

  app.get('/projects/:id/edit', { preHandler: requireAuthentication }, async (request, reply) => {
    const project = await findProject(app.db, request.auth.user.id, projectId(request)); if (!project) throw notFound()
    return renderForm(app, request, reply, { title: `Edit ${project.name}`, heading: `Edit ${project.name}`,
      action: `/projects/${project.id}/edit`, submitLabel: 'Save project', cancelUrl: `/projects/${project.id}`,
      isNew: false, values: projectValues(project) })
  })
  app.post('/projects/:id/edit', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid = projectId(request)
    try { if (!await editProject(app.db, { userId: request.auth.user.id, projectId: pid, input: request.body })) throw notFound()
      return reply.redirect(`/projects/${pid}`, 303)
    } catch (error) { if (error.statusCode === 404) throw error
      return renderForm(app, request, reply, { statusCode: error.statusCode ?? 422, title: 'Edit project', heading: 'Edit project',
        action: `/projects/${pid}/edit`, submitLabel: 'Save project', cancelUrl: `/projects/${pid}`, isNew: false,
        values: request.body, error: error.message }) }
  })

  app.post('/projects/:id/status', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid = projectId(request); if (!await changeProjectStatus(app.db, { userId: request.auth.user.id, projectId: pid,
      status: request.body.status, input: request.body, timeZone: app.config.finance.timeZone })) throw notFound()
    return reply.redirect(request.body.status === 'archived' ? '/projects' : `/projects/${pid}`, 303)
  })

  app.post('/projects/:id/phases', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await addPhase(app.db,{userId:request.auth.user.id,projectId:pid,input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/phases/:phaseId', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await updatePhase(app.db,{userId:request.auth.user.id,projectId:pid,phaseId:id(request.params.phaseId,'Phase'),input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/tasks', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await addTask(app.db,{userId:request.auth.user.id,projectId:pid,input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/tasks/:taskId', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await updateTask(app.db,{userId:request.auth.user.id,projectId:pid,taskId:id(request.params.taskId,'Task'),input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/cost-items', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await addCostItem(app.db,{userId:request.auth.user.id,projectId:pid,input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/cost-items/:itemId', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await updateCostItem(app.db,{userId:request.auth.user.id,projectId:pid,itemId:id(request.params.itemId,'Cost item'),input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/expense-allocations', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await setExpenseAllocations(app.db,{userId:request.auth.user.id,projectId:pid,
      transactionId:id(request.body.transactionId,'Transaction'),input:request.body,note:request.body.note})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/scheduled-allocations', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); const [seriesId, date] = String(request.body.occurrenceKey ?? '').split(':')
    if (!await setScheduledAllocations(app.db,{userId:request.auth.user.id,projectId:pid,
      seriesId:id(seriesId,'Series'),date,input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/scheduled-allocations/:seriesId/:date/convert', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await convertScheduledAllocation(app.db,{userId:request.auth.user.id,projectId:pid,
      seriesId:id(request.params.seriesId,'Series'),date:request.params.date,input:request.body})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
  app.post('/projects/:id/funding-draws', { preHandler: [requireAuthentication, assertAuthenticatedCsrf] }, async (request, reply) => {
    const pid=projectId(request); if (!await createProjectDraw(app.db,{userId:request.auth.user.id,projectId:pid,
      input:request.body,timeZone:app.config.finance.timeZone})) throw notFound()
    return reply.redirect(`/projects/${pid}`,303)
  })
}
