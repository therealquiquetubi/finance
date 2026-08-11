import { withTransaction } from '../../db/pool.js'
import { databaseDate, todayInTimeZone, validateFinancialDate } from '../../lib/dates.js'
import { parseMoney } from '../../lib/money.js'
import { asArray, readId, readText } from '../../lib/validation.js'
import { findFund, fundAccountBalanceAt, insertFundEvent, liquidAccount } from '../goals/goals.repository.js'
import { occurrenceFor } from '../scheduled/scheduled.service.js'
import { latestOccurrenceAction } from '../scheduled/scheduled.repository.js'
import { findTransaction } from '../transactions/transactions.repository.js'
import { currentExpenseAllocation, currentScheduledAllocation, findProject, insertExpenseAllocationEvent,
  insertScheduledAllocationEvent, rootTransactionId, transactionProjectAllocations } from './projects.repository.js'

function formError(message, statusCode = 422) { return Object.assign(new Error(message), { statusCode }) }
const PROJECT_STATUSES = new Set(['planning','active','paused','completed','canceled','archived'])

function validDate(value, label, { optional = true } = {}) {
  if (!value && optional) return null
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null
  if (!date || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw formError(`Enter a valid ${label}`)
  return value
}

function projectValues(input) {
  const startDate = validDate(input.startDate, 'start date')
  const targetCompletionDate = validDate(input.targetCompletionDate, 'target completion date')
  if (startDate && targetCompletionDate && targetCompletionDate < startDate) throw formError('Target completion cannot predate the start')
  return { name: readText(input.name, { label: 'Project name', maxLength: 100 }),
    description: readText(input.description, { label: 'Description', required: false, maxLength: 2000 }),
    notes: readText(input.notes, { label: 'Notes', required: false, maxLength: 10000 }), startDate, targetCompletionDate,
    fundingTargetOverrideMinor: input.fundingTargetOverride?.trim()
      ? parseMoney(input.fundingTargetOverride, { allowZero: true }) : null }
}

export function createProject(pool, { userId, input, timeZone }) {
  const values = projectValues(input); const openedOn = todayInTimeZone(timeZone)
  return withTransaction(pool, async (client) => {
    let fundId; let ownsFund
    if (input.fundMode === 'existing') {
      fundId = readId(input.fundId, 'Fund'); ownsFund = false
      const fund = await client.query(
        `SELECT fund.id FROM funds fund JOIN financial_goals goal ON goal.fund_id = fund.id
         WHERE fund.user_id = $1 AND fund.id = $2 AND fund.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM projects project WHERE project.fund_id = fund.id AND project.archived_at IS NULL)
         FOR UPDATE OF fund`, [userId, fundId]
      )
      if (!fund.rows[0]) throw formError('Choose an available active goal fund')
    } else {
      ownsFund = true
      const name = readText(input.fundName || `${values.name} project`, { label: 'Fund name', maxLength: 100 })
      fundId = (await client.query(
        `INSERT INTO funds (user_id, name, description, opened_on) VALUES ($1, $2, $3, $4::date) RETURNING id`,
        [userId, name, `Dedicated fund for ${values.name}`, openedOn])).rows[0].id
    }
    const project = await client.query(
      `INSERT INTO projects (user_id, fund_id, owns_fund, name, description, notes, start_date,
         target_completion_date, funding_target_override_minor)
       VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9) RETURNING id`,
      [userId, fundId, ownsFund, values.name, values.description, values.notes, values.startDate,
        values.targetCompletionDate, values.fundingTargetOverrideMinor?.toString() ?? null]
    )
    await client.query(`INSERT INTO project_phases (user_id, project_id, name) VALUES ($1,$2,'General')`, [userId, project.rows[0].id])
    await client.query(`INSERT INTO project_status_events (user_id, project_id, status, effective_date)
      VALUES ($1,$2,'planning',$3::date)`, [userId, project.rows[0].id, openedOn])
    return project.rows[0].id
  })
}

export function editProject(pool, { userId, projectId, input }) {
  const values = projectValues(input)
  return withTransaction(pool, async (client) => {
    const project = await findProject(client, userId, projectId, { forUpdate: true }); if (!project) return null
    if (project.archived_at) throw formError('Archived projects cannot be edited', 409)
    await client.query(`UPDATE projects SET name=$3, description=$4, notes=$5, start_date=$6::date,
      target_completion_date=$7::date, funding_target_override_minor=$8, updated_at=now()
      WHERE user_id=$1 AND id=$2`, [userId, projectId, values.name, values.description, values.notes,
      values.startDate, values.targetCompletionDate, values.fundingTargetOverrideMinor?.toString() ?? null])
    return projectId
  })
}

export function changeProjectStatus(pool, { userId, projectId, status, input, timeZone }) {
  if (!PROJECT_STATUSES.has(status)) throw formError('Choose a valid project status')
  const today = todayInTimeZone(timeZone)
  return withTransaction(pool, async (client) => {
    const project = await findProject(client, userId, projectId, { forUpdate: true }); if (!project) return null
    if (project.archived_at) throw formError('Archived projects cannot change status', 409)
    if (status === 'active' && !project.activated_at) {
      const items = await client.query(`SELECT * FROM project_cost_items WHERE user_id=$1 AND project_id=$2
        AND archived_at IS NULL AND status <> 'canceled' FOR UPDATE`, [userId, projectId])
      if (!items.rows.length || items.rows.some((item) => item.estimated_minor === null)) {
        throw formError('Estimate every active cost item before activation')
      }
      const original = items.rows.reduce((sum, item) => sum + BigInt(item.estimated_minor), 0n)
      await client.query(`UPDATE project_cost_items SET baseline_minor=estimated_minor,
        baseline_planned_date=planned_date, updated_at=now() WHERE user_id=$1 AND project_id=$2
        AND archived_at IS NULL AND status <> 'canceled'`, [userId, projectId])
      await client.query(`UPDATE projects SET activated_at=now(), original_budget_minor=$3,
        status='active', updated_at=now() WHERE user_id=$1 AND id=$2`, [userId, projectId, original.toString()])
    } else {
      if (project.status === 'planning' && status !== 'canceled') throw formError('Activate or cancel a planning project')
      if (status === 'archived') {
        if (!['completed','canceled'].includes(project.status)) throw formError('Complete or cancel the project before archiving')
        const scheduled = await client.query(
          `SELECT COALESCE(sum(entry.amount_minor),0) AS amount_minor
           FROM project_scheduled_allocation_events event
           JOIN project_scheduled_allocation_entries entry ON entry.event_id=event.id
           WHERE event.project_id=$1 AND event.occurrence_date >= $2::date`, [projectId, today]
        )
        if (BigInt(scheduled.rows[0].amount_minor) !== 0n) throw formError('Remove future scheduled allocations before archiving')
        if (project.owns_fund && BigInt(project.fund_balance_minor) !== 0n) throw formError('Release or transfer the dedicated fund before archiving')
      }
      const completion = status === 'completed' ? validDate(input.actualCompletionDate || today, 'completion date', { optional: false }) : null
      await client.query(`UPDATE projects SET status=$3,
        actual_completion_date=CASE WHEN $3='completed' THEN $4::date WHEN status='completed' THEN NULL ELSE actual_completion_date END,
        archived_at=CASE WHEN $3='archived' THEN now() ELSE archived_at END, updated_at=now()
        WHERE user_id=$1 AND id=$2`, [userId, projectId, status, completion])
      if (status === 'archived' && project.owns_fund) {
        await client.query(`UPDATE funds SET archived_at=now(),updated_at=now() WHERE user_id=$1 AND id=$2`, [userId, project.fund_id])
      }
    }
    await client.query(`INSERT INTO project_status_events (user_id, project_id, status, effective_date, note)
      VALUES ($1,$2,$3,$4::date,$5)`, [userId, projectId, status, today,
      readText(input.note, { label: 'Note', required: false, maxLength: 2000 })])
    return projectId
  })
}

export async function addPhase(database, { userId, projectId, input }) {
  const project = await findProject(database, userId, projectId); if (!project) return null
  if (project.archived_at) throw formError('Archived projects cannot be edited', 409)
  const result = await database.query(`INSERT INTO project_phases (user_id, project_id, name, description, sort_order)
    VALUES ($1,$2,$3,$4,$5) RETURNING id`, [userId, projectId,
    readText(input.name, { label: 'Phase name', maxLength: 100 }),
    readText(input.description, { label: 'Description', required: false, maxLength: 2000 }), Number(input.sortOrder) || 0])
  return result.rows[0].id
}

export async function updatePhase(database, { userId, projectId, phaseId, input }) {
  const status = ['planned','active','completed','canceled'].includes(input.status) ? input.status : 'planned'
  const result = await database.query(`UPDATE project_phases phase SET name=$4,description=$5,status=$6,
    sort_order=$7,updated_at=now() WHERE user_id=$1 AND project_id=$2 AND id=$3
    AND EXISTS (SELECT 1 FROM projects project WHERE project.id=phase.project_id AND project.archived_at IS NULL) RETURNING id`,
  [userId, projectId, phaseId, readText(input.name, { label: 'Phase name', maxLength: 100 }),
    readText(input.description, { label: 'Description', required: false, maxLength: 2000 }), status, Number(input.sortOrder) || 0])
  return result.rows[0]?.id ?? null
}

export async function addTask(database, { userId, projectId, input }) {
  const phaseId = readId(input.phaseId, 'Phase')
  const phase = await database.query(`SELECT phase.id FROM project_phases phase JOIN projects project ON project.id=phase.project_id
    WHERE phase.user_id=$1 AND phase.project_id=$2 AND phase.id=$3 AND phase.archived_at IS NULL AND project.archived_at IS NULL`, [userId, projectId, phaseId])
  if (!phase.rows[0]) return null
  const weight = Number(input.weight || 1); if (!Number.isInteger(weight) || weight < 1 || weight > 1000) throw formError('Weight must be from 1 through 1000')
  const result = await database.query(`INSERT INTO project_tasks
    (user_id,project_id,phase_id,name,status,weight,due_date,notes,sort_order)
    VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9) RETURNING id`, [userId, projectId, phaseId,
    readText(input.name, { label: 'Task name', maxLength: 200 }),
    ['not_started','in_progress','blocked','completed','canceled'].includes(input.status) ? input.status : 'not_started',
    weight, validDate(input.dueDate, 'due date'), readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 }), Number(input.sortOrder) || 0])
  return result.rows[0].id
}

export async function updateTask(database, { userId, projectId, taskId, input }) {
  const status = input.status
  if (!['not_started','in_progress','blocked','completed','canceled'].includes(status)) throw formError('Choose a valid task status')
  const weight = Number(input.weight || 1)
  if (!Number.isInteger(weight) || weight < 1 || weight > 1000) throw formError('Weight must be from 1 through 1000')
  const result = await database.query(`UPDATE project_tasks task SET name=$4,status=$5, weight=$6, due_date=$7::date,
    notes=$8, updated_at=now() WHERE user_id=$1 AND project_id=$2 AND id=$3
    AND EXISTS (SELECT 1 FROM projects project WHERE project.id=task.project_id AND project.archived_at IS NULL) RETURNING id`,
  [userId, projectId, taskId, readText(input.name, { label: 'Task name', maxLength: 200 }), status, weight, validDate(input.dueDate, 'due date'),
    readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 })])
  return result.rows[0]?.id ?? null
}

export async function addCostItem(database, { userId, projectId, input }) {
  const phaseId = readId(input.phaseId, 'Phase'); const taskId = input.taskId ? readId(input.taskId, 'Task') : null
  const estimate = input.estimatedAmount?.trim() ? parseMoney(input.estimatedAmount, { allowZero: true }) : null
  const phase = await database.query(`SELECT phase.id FROM project_phases phase JOIN projects project ON project.id=phase.project_id
    WHERE phase.user_id=$1 AND phase.project_id=$2 AND phase.id=$3 AND phase.archived_at IS NULL AND project.archived_at IS NULL`, [userId, projectId, phaseId])
  if (!phase.rows[0]) return null
  if (taskId && !(await database.query(`SELECT id FROM project_tasks WHERE user_id=$1 AND project_id=$2 AND phase_id=$3 AND id=$4`, [userId, projectId, phaseId, taskId])).rows[0]) throw formError('Choose a task in the selected phase')
  const project = await findProject(database, userId, projectId)
  const result = await database.query(`INSERT INTO project_cost_items
    (user_id,project_id,phase_id,task_id,name,status,estimated_minor,baseline_minor,planned_date,baseline_planned_date,notes,sort_order)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,$12) RETURNING id`, [userId, projectId, phaseId, taskId,
    readText(input.name, { label: 'Cost item name', maxLength: 200 }),
    ['planned','committed','complete','canceled'].includes(input.status) ? input.status : 'planned', estimate?.toString() ?? null,
    project.activated_at ? '0' : null, validDate(input.plannedDate, 'planned date'), project.activated_at ? validDate(input.plannedDate, 'planned date') : null,
    readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 }), Number(input.sortOrder) || 0])
  return result.rows[0].id
}

export async function updateCostItem(database, { userId, projectId, itemId, input }) {
  const estimate = input.estimatedAmount?.trim() ? parseMoney(input.estimatedAmount, { allowZero: true }) : null
  const status = ['planned','committed','complete','canceled'].includes(input.status) ? input.status : 'planned'
  const result = await database.query(`UPDATE project_cost_items item SET name=$4,status=$5,estimated_minor=$6,
    planned_date=$7::date,notes=$8,updated_at=now() WHERE user_id=$1 AND project_id=$2 AND id=$3
    AND EXISTS (SELECT 1 FROM projects project WHERE project.id=item.project_id AND project.archived_at IS NULL) RETURNING id`,
  [userId, projectId, itemId, readText(input.name, { label: 'Cost item name', maxLength: 200 }), status,
    estimate?.toString() ?? null, validDate(input.plannedDate, 'planned date'),
    readText(input.notes, { label: 'Notes', required: false, maxLength: 2000 })])
  return result.rows[0]?.id ?? null
}

function desiredEntries(input, amountName) {
  const ids = asArray(input.costItemId); const amounts = asArray(input[amountName])
  if (ids.length !== amounts.length) throw formError('Add complete project allocation rows')
  const entries = []
  for (let index = 0; index < ids.length; index += 1) {
    if (!String(amounts[index] ?? '').trim()) continue
    entries.push({ costItemId: ids[index] ? readId(ids[index], 'Cost item') : null,
      amountMinor: parseMoney(amounts[index], { allowZero: true }) })
  }
  if (new Set(entries.map((entry) => entry.costItemId === null ? 'unplanned' : String(entry.costItemId))).size !== entries.length) {
    throw formError('Use each project cost item only once')
  }
  return entries
}

function deltas(current, desired) {
  const old = new Map(current.map((entry) => [entry.cost_item_id === null ? 'unplanned' : String(entry.cost_item_id), BigInt(entry.amount_minor)]))
  const wanted = new Map(desired.map((entry) => [entry.costItemId === null ? 'unplanned' : String(entry.costItemId), entry.amountMinor]))
  const output = []
  for (const key of new Set([...old.keys(), ...wanted.keys()])) {
    const delta = (wanted.get(key) ?? 0n) - (old.get(key) ?? 0n)
    if (delta) output.push({ costItemId: key === 'unplanned' ? null : key, amountMinor: delta })
  }
  return output
}

async function validateDesiredItems(client, userId, projectId, desired) {
  const ids = desired.filter((entry) => entry.costItemId).map((entry) => entry.costItemId)
  if (!ids.length) return
  const result = await client.query(`SELECT count(*) AS count FROM project_cost_items WHERE user_id=$1 AND project_id=$2 AND id=ANY($3::bigint[])`, [userId, projectId, ids])
  if (Number(result.rows[0].count) !== ids.length) throw formError('Choose cost items from this project')
}

export async function setTransactionProjectAllocations(client, { userId, projectId, transactionId, input, note = null }) {
  const project = await findProject(client, userId, projectId, { forUpdate: true }); if (!project) return null
  if (project.archived_at) throw formError('Archived projects cannot receive actual costs')
  const rootId = await rootTransactionId(client, userId, transactionId); if (!rootId) return null
  const transaction = await findTransaction(client, userId, transactionId)
  if (!transaction || transaction.kind !== 'expense' || transaction.reversal_id) throw formError('Choose an effective expense transaction')
  const desired = desiredEntries(input, 'projectAmount'); await validateDesiredItems(client, userId, projectId, desired)
  const current = await currentExpenseAllocation(client, userId, projectId, rootId)
  await insertExpenseAllocationEvent(client, { userId, projectId, rootId, entries: deltas(current, desired), note })
  return rootId
}

export function setExpenseAllocations(pool, args) {
  return withTransaction(pool, (client) => setTransactionProjectAllocations(client, args))
}

export async function applyTransactionProjectInput(client, { userId, transactionId, input }) {
  if (input.projectAllocationMode !== 'replace') return
  const projectIds = asArray(input.projectId); const itemIds = asArray(input.projectCostItemId); const amounts = asArray(input.projectAmount)
  if (projectIds.length !== itemIds.length || projectIds.length !== amounts.length) throw formError('Add complete project allocation rows')
  const existing = await transactionProjectAllocations(client, userId, transactionId)
  const grouped = new Map(existing.map((row) => [String(row.project_id), []]))
  for (let index = 0; index < projectIds.length; index += 1) {
    if (!String(projectIds[index] ?? '').trim() && !String(amounts[index] ?? '').trim()) continue
    if (!String(projectIds[index] ?? '').trim() || !String(amounts[index] ?? '').trim()) throw formError('Add complete project allocation rows')
    const pid = readId(projectIds[index], 'Project')
    if (!grouped.has(String(pid))) grouped.set(String(pid), [])
    grouped.get(String(pid)).push({ costItemId: itemIds[index] ?? '', projectAmount: amounts[index] ?? '' })
  }
  for (const [pid, rows] of grouped) {
    await setTransactionProjectAllocations(client, { userId, projectId: pid, transactionId,
      input: { costItemId: rows.map((row) => row.costItemId), projectAmount: rows.map((row) => row.projectAmount) },
      note: 'Updated with transaction form' })
  }
}

export function setScheduledAllocations(pool, { userId, projectId, seriesId, date, input }) {
  return withTransaction(pool, async (client) => {
    const project = await findProject(client, userId, projectId, { forUpdate: true }); if (!project) return null
    if (project.archived_at) throw formError('Archived projects cannot receive expected costs', 409)
    const occurrence = await occurrenceFor(client, { userId, seriesId, date })
    if (!occurrence || occurrence.version.kind !== 'expense') throw formError('Choose a scheduled expense occurrence')
    const desired = desiredEntries(input, 'projectAmount'); await validateDesiredItems(client, userId, projectId, desired)
    const total = desired.reduce((sum, entry) => sum + entry.amountMinor, 0n)
    if (total > BigInt(occurrence.version.amount_minor)) throw formError('Project allocations exceed the scheduled expense')
    const current = await currentScheduledAllocation(client, userId, projectId, seriesId, date)
    await insertScheduledAllocationEvent(client, { userId, projectId, seriesId, date,
      entries: deltas(current, desired), note: readText(input.note, { label: 'Note', required: false, maxLength: 2000 }) })
    return projectId
  })
}

export function convertScheduledAllocation(pool, { userId, projectId, seriesId, date, input }) {
  return withTransaction(pool, async (client) => {
    const action = await latestOccurrenceAction(client, userId, seriesId, date, { forUpdate: true })
    if (!action || !['posted','matched'].includes(action.action) || action.effective_reversal_id) {
      throw formError('Post or match this occurrence before converting it')
    }
    const transactionId = action.effective_transaction_id
    const result = await setTransactionProjectAllocations(client, { userId, projectId, transactionId, input,
      note: `Converted scheduled occurrence ${seriesId}:${date}` })
    if (!result) return null
    const current = await currentScheduledAllocation(client, userId, projectId, seriesId, date)
    const removals = current.map((entry) => ({ costItemId: entry.cost_item_id, amountMinor: -BigInt(entry.amount_minor) }))
    await insertScheduledAllocationEvent(client, { userId, projectId, seriesId, date, entries: removals,
      note: `Converted to transaction ${transactionId}` })
    return transactionId
  })
}

export function createProjectDraw(pool, { userId, projectId, input, timeZone }) {
  const amountMinor = parseMoney(input.amount); const accountId = readId(input.accountId, 'Backing account')
  const expenseId = readId(input.expenseTransactionId, 'Project expense'); const paymentId = readId(input.paymentTransactionId, 'Payment transaction')
  const date = validateFinancialDate(input.effectiveDate || todayInTimeZone(timeZone), { timeZone })
  return withTransaction(pool, async (client) => {
    const project = await findProject(client, userId, projectId, { forUpdate: true }); if (!project) return null
    if (project.archived_at) throw formError('Archived projects cannot draw funds', 409)
    const fund = await findFund(client, userId, project.fund_id, { forUpdate: true }); if (!fund) return null
    const account = await liquidAccount(client, userId, accountId, { forUpdate: true }); if (!account || account.archived_at) throw formError('Choose an active liquid backing account')
    if (await fundAccountBalanceAt(client, userId, project.fund_id, accountId, date) < amountMinor) throw formError('Project fund has insufficient allocation in this account')
    const expenseRoot = await rootTransactionId(client, userId, expenseId); if (!expenseRoot) throw formError('Choose a linked project expense')
    const expense = await findTransaction(client, userId, expenseId, { forUpdate: true })
    if (!expense || expense.kind !== 'expense' || expense.reversal_id || expense.replacement_id) throw formError('Choose an effective project expense')
    const allocations = await currentExpenseAllocation(client, userId, projectId, expenseRoot)
    if (!allocations.length) throw formError('Choose an expense allocated to this project')
    const payment = await findTransaction(client, userId, paymentId, { forUpdate: true })
    if (!payment || !['expense','transfer'].includes(payment.kind) || payment.reversal_id || payment.replacement_id) throw formError('Choose an effective expense or card payment')
    const outgoing = payment.entries.find((entry) => String(entry.account_id) === String(accountId) && BigInt(entry.amount_minor) < 0n)
    if (!outgoing || -BigInt(outgoing.amount_minor) < amountMinor) throw formError('Payment does not draw enough from the backing account')
    if (payment.kind === 'expense') {
      if (String(await rootTransactionId(client, userId, paymentId)) !== String(expenseRoot)) {
        throw formError('A cash expense must be the same transaction as the project expense')
      }
    } else {
      const creditAccounts = expense.entries.filter((entry) => ['credit_card','other_liability'].includes(entry.account_type) && BigInt(entry.amount_minor) < 0n)
        .map((entry) => String(entry.account_id))
      const settlesProjectCredit = payment.entries.some((entry) => creditAccounts.includes(String(entry.account_id)) && BigInt(entry.amount_minor) > 0n)
      if (!settlesProjectCredit) throw formError('Choose a transfer that pays the credit account used for this project expense')
    }
    const eventId = await insertFundEvent(client, { userId, kind: 'release', date,
      note: `Project draw — ${project.name}`, entries: [{ fundId: project.fund_id, accountId, amountMinor: -amountMinor }] })
    await client.query(`INSERT INTO project_fund_draws
      (user_id,project_id,fund_event_id,expense_root_transaction_id,payment_transaction_id,amount_minor,note)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [userId, projectId, eventId, expenseRoot, paymentId, amountMinor.toString(),
      readText(input.note, { label: 'Note', required: false, maxLength: 2000 })])
    return eventId
  })
}
