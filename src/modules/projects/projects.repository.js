export async function listProjects(database, userId, { includeArchived = false } = {}) {
  const result = await database.query(
    `SELECT project.*, fund.name AS fund_name,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry WHERE entry.fund_id = project.fund_id), 0) AS fund_balance_minor,
       COALESCE((SELECT sum(item.estimated_minor) FROM project_cost_items item
         WHERE item.project_id = project.id AND item.status <> 'canceled' AND item.archived_at IS NULL), 0) AS current_estimate_minor,
       COALESCE((SELECT sum(allocation.amount_minor) FROM project_expense_allocation_events event
         JOIN project_expense_allocation_entries allocation ON allocation.event_id = event.id
         WHERE event.project_id = project.id), 0) AS linked_actual_minor,
       COALESCE((SELECT sum(task.weight) FROM project_tasks task
         WHERE task.project_id = project.id AND task.status <> 'canceled' AND task.archived_at IS NULL), 0) AS task_weight,
       COALESCE((SELECT sum(task.weight) FROM project_tasks task
         WHERE task.project_id = project.id AND task.status = 'completed' AND task.archived_at IS NULL), 0) AS completed_weight
     FROM projects project JOIN funds fund ON fund.id = project.fund_id
     WHERE project.user_id = $1 AND ($2::boolean OR project.archived_at IS NULL)
     ORDER BY project.archived_at NULLS FIRST,
       CASE project.status WHEN 'active' THEN 1 WHEN 'paused' THEN 2 WHEN 'planning' THEN 3 ELSE 4 END,
       project.target_completion_date NULLS LAST, lower(project.name)`, [userId, includeArchived]
  )
  return result.rows
}

export async function findProject(database, userId, projectId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT project.*, fund.name AS fund_name, fund.opened_on AS fund_opened_on, fund.archived_at AS fund_archived_at,
       goal.id AS goal_id, goal.status AS goal_status,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry WHERE entry.fund_id = project.fund_id), 0) AS fund_balance_minor
     FROM projects project JOIN funds fund ON fund.id = project.fund_id
     LEFT JOIN financial_goals goal ON goal.fund_id = fund.id
     WHERE project.user_id = $1 AND project.id = $2 ${forUpdate ? 'FOR UPDATE OF project, fund' : ''}`,
    [userId, projectId]
  )
  return result.rows[0] ?? null
}

export async function projectPlan(database, userId, projectId) {
  const [phases, tasks, items, statusEvents] = await Promise.all([
    database.query(`SELECT * FROM project_phases WHERE user_id = $1 AND project_id = $2
      ORDER BY archived_at NULLS FIRST, sort_order, id`, [userId, projectId]),
    database.query(`SELECT * FROM project_tasks WHERE user_id = $1 AND project_id = $2
      ORDER BY archived_at NULLS FIRST, phase_id, sort_order, id`, [userId, projectId]),
    database.query(`SELECT * FROM project_cost_items WHERE user_id = $1 AND project_id = $2
      ORDER BY archived_at NULLS FIRST, phase_id, sort_order, id`, [userId, projectId]),
    database.query(`SELECT * FROM project_status_events WHERE user_id = $1 AND project_id = $2 ORDER BY id DESC`, [userId, projectId])
  ])
  return { phases: phases.rows, tasks: tasks.rows, items: items.rows, statusEvents: statusEvents.rows }
}

export async function projectActualAllocations(database, userId, projectId) {
  const result = await database.query(
    `SELECT event.root_transaction_id, entry.cost_item_id, item.name AS cost_item_name,
       sum(entry.amount_minor) AS allocated_minor, effective.id AS effective_transaction_id,
       effective.kind AS effective_kind, effective.transaction_date, effective.description,
       effective.amount_minor AS effective_amount_minor, effective.reversal_id,
       effective.account_type, effective.account_id
     FROM project_expense_allocation_events event
     JOIN project_expense_allocation_entries entry ON entry.event_id = event.id
     LEFT JOIN project_cost_items item ON item.id = entry.cost_item_id
     LEFT JOIN LATERAL (
       WITH RECURSIVE chain AS (
         SELECT transaction.id, transaction.kind, transaction.transaction_date, transaction.description, 0 AS depth
         FROM transactions transaction WHERE transaction.id = event.root_transaction_id
         UNION ALL SELECT replacement.id, replacement.kind, replacement.transaction_date, replacement.description, chain.depth + 1
         FROM chain JOIN transactions replacement ON replacement.replacement_for_transaction_id = chain.id
       ) SELECT chain.*, max(abs(ledger.amount_minor)) AS amount_minor,
         (SELECT id FROM transactions reversal WHERE reversal.reversal_of_transaction_id = chain.id) AS reversal_id,
         max(account.type) FILTER (WHERE account.id IS NOT NULL) AS account_type,
         max(account.id) FILTER (WHERE account.id IS NOT NULL) AS account_id
       FROM chain JOIN ledger_entries ledger ON ledger.transaction_id = chain.id
       LEFT JOIN accounts account ON account.ledger_account_id = ledger.ledger_account_id
       GROUP BY chain.id, chain.kind, chain.transaction_date, chain.description, chain.depth
       ORDER BY chain.depth DESC LIMIT 1
     ) effective ON true
     WHERE event.user_id = $1 AND event.project_id = $2
     GROUP BY event.root_transaction_id, entry.cost_item_id, item.name, effective.id, effective.kind,
       effective.transaction_date, effective.description, effective.amount_minor, effective.reversal_id,
       effective.account_type, effective.account_id
     HAVING sum(entry.amount_minor) <> 0 ORDER BY effective.transaction_date DESC, event.root_transaction_id DESC`, [userId, projectId]
  )
  return result.rows
}

export async function projectScheduledAllocations(database, userId, projectId) {
  const result = await database.query(
    `SELECT event.series_id, event.occurrence_date, series.name AS series_name, entry.cost_item_id,
       item.name AS cost_item_name, sum(entry.amount_minor) AS allocated_minor
     FROM project_scheduled_allocation_events event
     JOIN project_scheduled_allocation_entries entry ON entry.event_id = event.id
     JOIN scheduled_transaction_series series ON series.id = event.series_id
     LEFT JOIN project_cost_items item ON item.id = entry.cost_item_id
     WHERE event.user_id = $1 AND event.project_id = $2
     GROUP BY event.series_id, event.occurrence_date, series.name, entry.cost_item_id, item.name
     HAVING sum(entry.amount_minor) <> 0 ORDER BY event.occurrence_date, series.name`, [userId, projectId]
  )
  return result.rows
}

export async function projectDraws(database, userId, projectId) {
  const result = await database.query(
    `SELECT draw.*, payment.description AS payment_description, payment.transaction_date,
       (SELECT id FROM transactions reversal WHERE reversal.reversal_of_transaction_id=payment.id) AS payment_reversal_id,
       (SELECT id FROM transactions replacement WHERE replacement.replacement_for_transaction_id=payment.id) AS payment_replacement_id,
       expense.description AS expense_description, entry.account_id, account.name AS account_name
     FROM project_fund_draws draw JOIN transactions payment ON payment.id = draw.payment_transaction_id
     JOIN transactions expense ON expense.id = draw.expense_root_transaction_id
     JOIN fund_allocation_entries entry ON entry.event_id = draw.fund_event_id
     JOIN accounts account ON account.id = entry.account_id
     WHERE draw.user_id = $1 AND draw.project_id = $2 ORDER BY draw.id DESC`, [userId, projectId]
  )
  return result.rows
}

export async function rootTransactionId(database, userId, transactionId) {
  const result = await database.query(
    `WITH RECURSIVE ancestors AS (
       SELECT id, replacement_for_transaction_id, 0 AS depth FROM transactions WHERE user_id = $1 AND id = $2
       UNION ALL SELECT parent.id, parent.replacement_for_transaction_id, ancestors.depth + 1
       FROM ancestors JOIN transactions parent ON parent.id = ancestors.replacement_for_transaction_id
     ) SELECT id FROM ancestors ORDER BY depth DESC LIMIT 1`, [userId, transactionId]
  )
  return result.rows[0]?.id ?? null
}

export async function currentExpenseAllocation(database, userId, projectId, rootId) {
  const result = await database.query(
    `SELECT entry.cost_item_id, sum(entry.amount_minor) AS amount_minor
     FROM project_expense_allocation_events event JOIN project_expense_allocation_entries entry ON entry.event_id = event.id
     WHERE event.user_id = $1 AND event.project_id = $2 AND event.root_transaction_id = $3
     GROUP BY entry.cost_item_id HAVING sum(entry.amount_minor) <> 0`, [userId, projectId, rootId]
  )
  return result.rows
}

export async function insertExpenseAllocationEvent(client, { userId, projectId, rootId, entries, note }) {
  if (!entries.length) return null
  const event = await client.query(
    `INSERT INTO project_expense_allocation_events (user_id, project_id, root_transaction_id, note)
     VALUES ($1, $2, $3, $4) RETURNING id`, [userId, projectId, rootId, note]
  )
  for (const entry of entries) await client.query(
    `INSERT INTO project_expense_allocation_entries (user_id, event_id, cost_item_id, amount_minor)
     VALUES ($1, $2, $3, $4)`, [userId, event.rows[0].id, entry.costItemId, entry.amountMinor.toString()]
  )
  return event.rows[0].id
}

export async function currentScheduledAllocation(database, userId, projectId, seriesId, date) {
  const result = await database.query(
    `SELECT entry.cost_item_id, sum(entry.amount_minor) AS amount_minor
     FROM project_scheduled_allocation_events event JOIN project_scheduled_allocation_entries entry ON entry.event_id = event.id
     WHERE event.user_id = $1 AND event.project_id = $2 AND event.series_id = $3 AND event.occurrence_date = $4::date
     GROUP BY entry.cost_item_id HAVING sum(entry.amount_minor) <> 0`, [userId, projectId, seriesId, date]
  )
  return result.rows
}

export async function insertScheduledAllocationEvent(client, { userId, projectId, seriesId, date, entries, note }) {
  if (!entries.length) return null
  const event = await client.query(
    `INSERT INTO project_scheduled_allocation_events (user_id, project_id, series_id, occurrence_date, note)
     VALUES ($1, $2, $3, $4::date, $5) RETURNING id`, [userId, projectId, seriesId, date, note]
  )
  for (const entry of entries) await client.query(
    `INSERT INTO project_scheduled_allocation_entries (user_id, event_id, cost_item_id, amount_minor)
     VALUES ($1, $2, $3, $4)`, [userId, event.rows[0].id, entry.costItemId, entry.amountMinor.toString()]
  )
  return event.rows[0].id
}

export async function expenseCandidates(database, userId, { limit = 100 } = {}) {
  const result = await database.query(
    `SELECT transaction.id, transaction.transaction_date, transaction.description,
       max(abs(entry.amount_minor)) AS amount_minor
     FROM transactions transaction JOIN ledger_entries entry ON entry.transaction_id = transaction.id
     WHERE transaction.user_id = $1 AND transaction.kind = 'expense' AND transaction.status = 'posted'
       AND NOT EXISTS (SELECT 1 FROM transactions reversal WHERE reversal.reversal_of_transaction_id = transaction.id)
       AND NOT EXISTS (SELECT 1 FROM transactions replacement WHERE replacement.replacement_for_transaction_id = transaction.id)
     GROUP BY transaction.id ORDER BY transaction.transaction_date DESC, transaction.id DESC LIMIT $2`, [userId, limit]
  )
  return result.rows
}

export async function paymentCandidates(database, userId, { limit = 100 } = {}) {
  const result = await database.query(
    `SELECT transaction.id, transaction.kind, transaction.transaction_date, transaction.description,
       max(abs(entry.amount_minor)) AS amount_minor
     FROM transactions transaction JOIN ledger_entries entry ON entry.transaction_id = transaction.id
     WHERE transaction.user_id = $1 AND transaction.kind IN ('expense','transfer') AND transaction.status='posted'
       AND NOT EXISTS (SELECT 1 FROM transactions reversal WHERE reversal.reversal_of_transaction_id=transaction.id)
       AND NOT EXISTS (SELECT 1 FROM transactions replacement WHERE replacement.replacement_for_transaction_id=transaction.id)
     GROUP BY transaction.id ORDER BY transaction.transaction_date DESC, transaction.id DESC LIMIT $2`, [userId, limit]
  )
  return result.rows
}

export async function transactionProjectAllocations(database, userId, transactionId) {
  const rootId = await rootTransactionId(database, userId, transactionId)
  if (!rootId) return []
  const result = await database.query(
    `SELECT event.project_id, project.name AS project_name, entry.cost_item_id,
       item.name AS cost_item_name, sum(entry.amount_minor) AS amount_minor
     FROM project_expense_allocation_events event
     JOIN project_expense_allocation_entries entry ON entry.event_id=event.id
     JOIN projects project ON project.id=event.project_id
     LEFT JOIN project_cost_items item ON item.id=entry.cost_item_id
     WHERE event.user_id=$1 AND event.root_transaction_id=$2
     GROUP BY event.project_id,project.name,entry.cost_item_id,item.name HAVING sum(entry.amount_minor)<>0
     ORDER BY project.name,item.name NULLS FIRST`, [userId, rootId]
  )
  return result.rows
}

export async function scheduledProjectAllocationsForOccurrence(database, userId, seriesId, date) {
  const result = await database.query(
    `SELECT event.project_id, project.name AS project_name, entry.cost_item_id,
       item.name AS cost_item_name, sum(entry.amount_minor) AS amount_minor
     FROM project_scheduled_allocation_events event
     JOIN project_scheduled_allocation_entries entry ON entry.event_id=event.id
     JOIN projects project ON project.id=event.project_id
     LEFT JOIN project_cost_items item ON item.id=entry.cost_item_id
     WHERE event.user_id=$1 AND event.series_id=$2 AND event.occurrence_date=$3::date
     GROUP BY event.project_id,project.name,entry.cost_item_id,item.name HAVING sum(entry.amount_minor)<>0
     ORDER BY project.name,item.name NULLS FIRST`, [userId, seriesId, date]
  )
  return result.rows
}
