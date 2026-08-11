export async function dashboardSummary(database, userId, { from, through }) {
  const result = await database.query(
    `WITH active_balances AS (
       SELECT la.account_class, COALESCE(sum(le.amount_minor), 0) AS ledger_balance
       FROM accounts a
       JOIN ledger_accounts la ON la.id = a.ledger_account_id
       LEFT JOIN ledger_entries le ON le.ledger_account_id = a.ledger_account_id
       WHERE a.user_id = $1 AND a.archived_at IS NULL
       GROUP BY a.id, la.account_class
     ), period_categories AS (
       SELECT la.account_class, COALESCE(sum(le.amount_minor), 0) AS amount
       FROM ledger_entries le
       JOIN ledger_accounts la ON la.id = le.ledger_account_id
       JOIN transactions t ON t.id = le.transaction_id
       WHERE le.user_id = $1
         AND la.account_class IN ('income', 'expense')
         AND t.transaction_date BETWEEN $2::date AND $3::date
       GROUP BY la.account_class
     )
     SELECT
       COALESCE((SELECT sum(ledger_balance) FROM active_balances WHERE account_class = 'asset'), 0) AS assets_minor,
       -COALESCE((SELECT sum(ledger_balance) FROM active_balances WHERE account_class = 'liability'), 0) AS liabilities_minor,
       COALESCE((SELECT sum(ledger_balance) FROM active_balances), 0) AS net_worth_minor,
       -COALESCE((SELECT sum(amount) FROM period_categories WHERE account_class = 'income'), 0) AS income_minor,
       COALESCE((SELECT sum(amount) FROM period_categories WHERE account_class = 'expense'), 0) AS expense_minor`,
    [userId, from, through]
  )
  return result.rows[0]
}
