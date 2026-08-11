export async function findBudget(database, userId, month) {
  const result = await database.query(
    `SELECT id, user_id, to_char(budget_month, 'YYYY-MM') AS month, notes, created_at, updated_at
     FROM budgets WHERE user_id = $1 AND budget_month = $2::date`, [userId, `${month}-01`]
  )
  return result.rows[0] ?? null
}

export async function listBudgetCategories(database, userId) {
  const result = await database.query(
    `SELECT id, name, kind, archived_at FROM categories
     WHERE user_id = $1 ORDER BY kind DESC, lower(name)`, [userId]
  )
  return result.rows
}

export async function budgetCategoryReport(database, userId, month) {
  const result = await database.query(
    `WITH actual AS (
       SELECT c.id AS category_id,
         CASE WHEN c.kind = 'income' THEN -COALESCE(sum(le.amount_minor) FILTER (WHERE t.id IS NOT NULL), 0)
              ELSE COALESCE(sum(le.amount_minor) FILTER (WHERE t.id IS NOT NULL), 0) END AS actual_minor
       FROM categories c
       LEFT JOIN ledger_entries le ON le.ledger_account_id = c.ledger_account_id
       LEFT JOIN transactions t ON t.id = le.transaction_id
         AND t.status = 'posted' AND t.transaction_date >= $2::date
         AND t.transaction_date < ($2::date + interval '1 month')
       WHERE c.user_id = $1 GROUP BY c.id
     )
     SELECT c.id, c.name, c.kind, c.archived_at,
       COALESCE(bi.planned_minor, 0) AS planned_minor,
       COALESCE(actual.actual_minor, 0) AS actual_minor,
       (bi.id IS NULL) AS unbudgeted
     FROM categories c
     LEFT JOIN budgets b ON b.user_id = c.user_id AND b.budget_month = $2::date
     LEFT JOIN budget_items bi ON bi.budget_id = b.id AND bi.category_id = c.id
     LEFT JOIN actual ON actual.category_id = c.id
     WHERE c.user_id = $1 AND (bi.id IS NOT NULL OR actual.actual_minor <> 0 OR c.archived_at IS NULL)
     ORDER BY c.kind DESC, lower(c.name)`, [userId, `${month}-01`]
  )
  return result.rows
}

export async function saveBudgetRecord(client, { userId, month, notes, items }) {
  const budget = await client.query(
    `INSERT INTO budgets (user_id, budget_month, notes) VALUES ($1, $2::date, $3)
     ON CONFLICT (user_id, budget_month) DO UPDATE SET notes = EXCLUDED.notes, updated_at = now()
     RETURNING id`, [userId, `${month}-01`, notes]
  )
  const budgetId = budget.rows[0].id
  await client.query(`DELETE FROM budget_items WHERE user_id = $1 AND budget_id = $2`, [userId, budgetId])
  for (const item of items) {
    await client.query(
      `INSERT INTO budget_items (user_id, budget_id, category_id, planned_minor)
       VALUES ($1, $2, $3, $4)`, [userId, budgetId, item.categoryId, item.plannedMinor.toString()]
    )
  }
  return budgetId
}

export async function copyPreviousBudgetRecord(client, { userId, sourceMonth, targetMonth }) {
  const existing = await client.query(
    `SELECT count(*) AS count FROM budget_items bi JOIN budgets b ON b.id = bi.budget_id
     WHERE b.user_id = $1 AND b.budget_month = $2::date`, [userId, `${targetMonth}-01`]
  )
  if (Number(existing.rows[0].count) > 0) return { copied: false, reason: 'target_has_items' }
  const source = await client.query(
    `SELECT bi.category_id, bi.planned_minor, c.archived_at
     FROM budgets b JOIN budget_items bi ON bi.budget_id = b.id
     JOIN categories c ON c.id = bi.category_id
     WHERE b.user_id = $1 AND b.budget_month = $2::date`, [userId, `${sourceMonth}-01`]
  )
  const active = source.rows.filter((row) => !row.archived_at)
  if (source.rows.length === 0) return { copied: false, reason: 'source_empty' }
  const target = await client.query(
    `INSERT INTO budgets (user_id, budget_month) VALUES ($1, $2::date)
     ON CONFLICT (user_id, budget_month) DO UPDATE SET updated_at = now() RETURNING id`,
    [userId, `${targetMonth}-01`]
  )
  for (const row of active) {
    await client.query(
      `INSERT INTO budget_items (user_id, budget_id, category_id, planned_minor) VALUES ($1, $2, $3, $4)`,
      [userId, target.rows[0].id, row.category_id, row.planned_minor]
    )
  }
  return { copied: true, count: active.length, skipped: source.rows.length - active.length }
}

export async function twelveMonthActuals(database, userId, throughMonth) {
  const result = await database.query(
    `WITH months AS (
       SELECT generate_series($2::date - interval '11 months', $2::date, interval '1 month')::date AS month
     ), totals AS (
       SELECT date_trunc('month', t.transaction_date)::date AS month, c.kind,
         CASE WHEN c.kind = 'income' THEN -sum(le.amount_minor) ELSE sum(le.amount_minor) END AS amount
       FROM transactions t JOIN ledger_entries le ON le.transaction_id = t.id
       JOIN categories c ON c.ledger_account_id = le.ledger_account_id
       WHERE t.user_id = $1 AND t.transaction_date >= $2::date - interval '11 months'
         AND t.transaction_date < $2::date + interval '1 month'
       GROUP BY 1, c.kind
     )
     SELECT to_char(months.month, 'YYYY-MM') AS month,
       COALESCE((SELECT amount FROM totals WHERE totals.month = months.month AND kind = 'income'), 0) AS income_minor,
       COALESCE((SELECT amount FROM totals WHERE totals.month = months.month AND kind = 'expense'), 0) AS expense_minor
     FROM months ORDER BY months.month`, [userId, `${throughMonth}-01`]
  )
  return result.rows
}

export async function cashBalancesThrough(database, userId, through) {
  const result = await database.query(
    `SELECT a.id, a.name, a.type, COALESCE(sum(le.amount_minor) FILTER (WHERE t.id IS NOT NULL), 0) AS balance_minor
     FROM accounts a LEFT JOIN ledger_entries le ON le.ledger_account_id = a.ledger_account_id
     LEFT JOIN transactions t ON t.id = le.transaction_id AND t.transaction_date <= $2::date
     WHERE a.user_id = $1 AND a.archived_at IS NULL AND a.type IN ('checking', 'savings', 'cash')
     GROUP BY a.id ORDER BY lower(a.name)`, [userId, through]
  )
  return result.rows
}
