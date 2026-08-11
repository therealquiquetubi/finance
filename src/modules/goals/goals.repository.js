export async function listGoals(database, userId, { includeArchived = false } = {}) {
  const result = await database.query(
    `SELECT goal.*, fund.name, fund.description, fund.opened_on, fund.archived_at,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry
         WHERE entry.fund_id = fund.id), 0) AS allocated_minor
     FROM financial_goals goal JOIN funds fund ON fund.id = goal.fund_id
     WHERE goal.user_id = $1 AND ($2::boolean OR fund.archived_at IS NULL)
     ORDER BY fund.archived_at NULLS FIRST,
       CASE goal.priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
       goal.target_date NULLS LAST, lower(fund.name)`, [userId, includeArchived]
  )
  return result.rows
}

export async function findGoal(database, userId, goalId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT goal.*, fund.name, fund.description, fund.opened_on, fund.archived_at,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry
         WHERE entry.fund_id = fund.id), 0) AS allocated_minor
     FROM financial_goals goal JOIN funds fund ON fund.id = goal.fund_id
     WHERE goal.user_id = $1 AND goal.id = $2 ${forUpdate ? 'FOR UPDATE OF goal, fund' : ''}`,
    [userId, goalId]
  )
  return result.rows[0] ?? null
}

export async function findFund(database, userId, fundId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT fund.*, goal.id AS goal_id, goal.status, goal.target_minor,
       project.id AS project_id, project.status AS project_status
     FROM funds fund LEFT JOIN financial_goals goal ON goal.fund_id = fund.id
     LEFT JOIN projects project ON project.fund_id = fund.id AND project.archived_at IS NULL
     WHERE fund.user_id = $1 AND fund.id = $2 ${forUpdate ? 'FOR UPDATE OF fund' : ''}`, [userId, fundId]
  )
  return result.rows[0] ?? null
}

export async function createGoalRecord(client, { userId, values }) {
  const fund = await client.query(
    `INSERT INTO funds (user_id, name, description, opened_on) VALUES ($1, $2, $3, $4::date) RETURNING id`,
    [userId, values.name, values.description, values.openedOn]
  )
  const goal = await client.query(
    `INSERT INTO financial_goals (user_id, fund_id, target_minor, target_date, planned_monthly_minor, priority)
     VALUES ($1, $2, $3, $4::date, $5, $6) RETURNING id`,
    [userId, fund.rows[0].id, values.targetMinor.toString(), values.targetDate,
      values.plannedMonthlyMinor?.toString() ?? null, values.priority]
  )
  return goal.rows[0].id
}

export async function updateGoalRecord(client, { userId, goalId, fundId, values }) {
  await client.query(`UPDATE funds SET name = $3, description = $4, updated_at = now() WHERE user_id = $1 AND id = $2`,
    [userId, fundId, values.name, values.description])
  await client.query(
    `UPDATE financial_goals SET target_minor = $3, target_date = $4::date,
       planned_monthly_minor = $5, priority = $6, updated_at = now()
     WHERE user_id = $1 AND id = $2`, [userId, goalId, values.targetMinor.toString(), values.targetDate,
      values.plannedMonthlyMinor?.toString() ?? null, values.priority]
  )
}

export async function liquidAccount(database, userId, accountId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT account.id, account.name, account.type, account.archived_at,
       COALESCE((SELECT sum(entry.amount_minor) FROM ledger_entries entry
         WHERE entry.ledger_account_id = account.ledger_account_id), 0) AS balance_minor,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry
         WHERE entry.account_id = account.id), 0) AS allocated_minor
     FROM accounts account WHERE account.user_id = $1 AND account.id = $2
       AND account.type IN ('checking','savings','cash') ${forUpdate ? 'FOR UPDATE OF account' : ''}`, [userId, accountId]
  )
  return result.rows[0] ?? null
}

export async function liquidAccountAvailableAt(database, userId, accountId, date) {
  const result = await database.query(
    `SELECT
       COALESCE((SELECT sum(entry.amount_minor) FROM ledger_entries entry
         JOIN transactions transaction ON transaction.id = entry.transaction_id
         WHERE entry.ledger_account_id = account.ledger_account_id AND transaction.transaction_date <= $3::date), 0) AS balance_minor,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry
         JOIN fund_allocation_events event ON event.id = entry.event_id
         WHERE entry.account_id = account.id AND event.effective_date <= $3::date), 0) AS allocated_minor
     FROM accounts account WHERE account.user_id = $1 AND account.id = $2`, [userId, accountId, date]
  )
  return result.rows[0] ?? null
}

export async function fundAccountBalanceAt(database, userId, fundId, accountId, date) {
  const result = await database.query(
    `SELECT COALESCE(sum(entry.amount_minor), 0) AS amount_minor
     FROM fund_allocation_entries entry JOIN fund_allocation_events event ON event.id = entry.event_id
     WHERE entry.user_id = $1 AND entry.fund_id = $2 AND entry.account_id = $3
       AND event.effective_date <= $4::date`, [userId, fundId, accountId, date]
  )
  return BigInt(result.rows[0].amount_minor)
}

export async function insertFundEvent(client, { userId, kind, date, note, entries, source = null }) {
  const event = await client.query(
    `INSERT INTO fund_allocation_events
       (user_id, kind, effective_date, note, scheduled_series_id, scheduled_occurrence_date,
        source_transaction_id, source_amount_minor, source_account_id)
     VALUES ($1, $2, $3::date, $4, $5, $6::date, $7, $8, $9) RETURNING id`,
    [userId, kind, date, note, source?.seriesId ?? null, source?.occurrenceDate ?? null,
      source?.transactionId ?? null, source?.amountMinor?.toString() ?? null, source?.accountId ?? null]
  )
  for (const entry of entries) {
    await client.query(
      `INSERT INTO fund_allocation_entries (user_id, event_id, fund_id, account_id, amount_minor)
       VALUES ($1, $2, $3, $4, $5)`, [userId, event.rows[0].id, entry.fundId, entry.accountId, entry.amountMinor.toString()]
    )
  }
  return event.rows[0].id
}

export async function fundOverview(database, userId) {
  const result = await database.query(
    `SELECT account.id, account.name, account.type, account.archived_at,
       COALESCE((SELECT sum(entry.amount_minor) FROM ledger_entries entry
         WHERE entry.ledger_account_id = account.ledger_account_id), 0) AS balance_minor,
       COALESCE((SELECT sum(entry.amount_minor) FROM fund_allocation_entries entry
         WHERE entry.account_id = account.id), 0) AS allocated_minor
     FROM accounts account WHERE account.user_id = $1 AND account.type IN ('checking','savings','cash')
     ORDER BY account.archived_at NULLS FIRST, lower(account.name)`, [userId]
  )
  const breakdown = await database.query(
    `SELECT entry.account_id, entry.fund_id, fund.name, goal.id AS goal_id,
       project.id AS project_id, sum(entry.amount_minor) AS amount_minor
     FROM fund_allocation_entries entry JOIN funds fund ON fund.id = entry.fund_id
     LEFT JOIN financial_goals goal ON goal.fund_id = fund.id
     LEFT JOIN projects project ON project.fund_id = fund.id AND project.archived_at IS NULL
     WHERE entry.user_id = $1 GROUP BY entry.account_id, entry.fund_id, fund.name, goal.id, project.id
     HAVING sum(entry.amount_minor) <> 0 ORDER BY lower(fund.name)`, [userId]
  )
  const byAccount = new Map()
  for (const row of breakdown.rows) {
    const key = String(row.account_id); if (!byAccount.has(key)) byAccount.set(key, [])
    byAccount.get(key).push(row)
  }
  return result.rows.map((row) => ({ ...row, funds: byAccount.get(String(row.id)) ?? [] }))
}

export async function goalMovements(database, userId, fundId, { limit = 100 } = {}) {
  const result = await database.query(
    `SELECT event.id, event.kind, event.effective_date, event.note, event.created_at,
       sum(entry.amount_minor) AS amount_minor, string_agg(DISTINCT account.name, ', ') AS accounts,
       event.scheduled_series_id, event.scheduled_occurrence_date, event.source_transaction_id
     FROM fund_allocation_events event JOIN fund_allocation_entries entry ON entry.event_id = event.id
     JOIN accounts account ON account.id = entry.account_id
     WHERE event.user_id = $1 AND entry.fund_id = $2
     GROUP BY event.id ORDER BY event.effective_date DESC, event.id DESC LIMIT $3`, [userId, fundId, limit]
  )
  return result.rows
}

export async function monthlyFundContributions(database, userId, fundId, from, through) {
  const result = await database.query(
    `SELECT to_char(month, 'YYYY-MM') AS month, COALESCE(sum(amount_minor), 0) AS amount_minor
     FROM generate_series($3::date, $4::date, interval '1 month') month
     LEFT JOIN (
       SELECT date_trunc('month', event.effective_date)::date AS event_month, entry.amount_minor
       FROM fund_allocation_entries entry JOIN fund_allocation_events event ON event.id = entry.event_id
       WHERE entry.user_id = $1 AND entry.fund_id = $2 AND event.kind <> 'rebalance'
     ) movement ON movement.event_month = month
     GROUP BY month ORDER BY month`, [userId, fundId, from, through]
  )
  return result.rows
}

export async function setGoalStatus(database, userId, goalId, status) {
  const result = await database.query(
    `UPDATE financial_goals SET status = $3, updated_at = now() WHERE user_id = $1 AND id = $2 RETURNING id`,
    [userId, goalId, status]
  )
  return result.rows[0]?.id ?? null
}
