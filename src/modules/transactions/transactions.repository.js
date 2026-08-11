export async function findSelectableAccount(database, userId, accountId) {
  const result = await database.query(
    `SELECT a.id, a.name, a.type, a.ledger_account_id, la.account_class
     FROM accounts a
     JOIN ledger_accounts la ON la.id = a.ledger_account_id
     WHERE a.user_id = $1 AND a.id = $2 AND a.archived_at IS NULL`,
    [userId, accountId]
  )
  return result.rows[0] ?? null
}

export async function findSelectableCategories(database, userId, categoryIds, kind) {
  const result = await database.query(
    `SELECT id, name, kind, ledger_account_id
     FROM categories
     WHERE user_id = $1 AND id = ANY($2::bigint[]) AND kind = $3 AND archived_at IS NULL`,
    [userId, categoryIds, kind]
  )
  return result.rows
}

export async function findTransaction(database, userId, transactionId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT t.*,
       reversed.id AS reversal_id,
       replacement.id AS replacement_id
     FROM transactions t
     LEFT JOIN transactions reversed ON reversed.reversal_of_transaction_id = t.id
     LEFT JOIN transactions replacement ON replacement.replacement_for_transaction_id = t.id
     WHERE t.user_id = $1 AND t.id = $2
     ${forUpdate ? 'FOR UPDATE OF t' : ''}`,
    [userId, transactionId]
  )
  if (!result.rows[0]) return null

  const entries = await database.query(
    `SELECT le.ledger_account_id, le.amount_minor, la.account_class, la.system_code,
       a.id AS account_id, a.name AS account_name, a.type AS account_type,
       c.id AS category_id, c.name AS category_name, c.kind AS category_kind
     FROM ledger_entries le
     JOIN ledger_accounts la ON la.id = le.ledger_account_id
     LEFT JOIN accounts a ON a.ledger_account_id = le.ledger_account_id
     LEFT JOIN categories c ON c.ledger_account_id = le.ledger_account_id
     WHERE le.user_id = $1 AND le.transaction_id = $2
     ORDER BY le.id`,
    [userId, transactionId]
  )
  return { ...result.rows[0], entries: entries.rows }
}

export async function listTransactions(database, userId, filters = {}) {
  const conditions = ['t.user_id = $1']
  const parameters = [userId]
  const add = (value) => {
    parameters.push(value)
    return `$${parameters.length}`
  }

  if (!filters.includeAudit) {
    conditions.push(`t.kind <> 'reversal'`)
    conditions.push(`NOT EXISTS (SELECT 1 FROM transactions rv WHERE rv.reversal_of_transaction_id = t.id)`)
  }
  if (filters.kind) conditions.push(`t.kind = ${add(filters.kind)}`)
  if (filters.from) conditions.push(`t.transaction_date >= ${add(filters.from)}::date`)
  if (filters.through) conditions.push(`t.transaction_date <= ${add(filters.through)}::date`)
  if (filters.query) {
    const parameter = add(`%${filters.query}%`)
    conditions.push(`(t.description ILIKE ${parameter} OR COALESCE(t.notes, '') ILIKE ${parameter})`)
  }
  if (filters.accountId) {
    conditions.push(`EXISTS (
      SELECT 1 FROM ledger_entries filter_entry
      JOIN accounts filter_account ON filter_account.ledger_account_id = filter_entry.ledger_account_id
      WHERE filter_entry.transaction_id = t.id
        AND filter_account.user_id = t.user_id
        AND filter_account.id = ${add(filters.accountId)}
    )`)
  }
  if (filters.categoryId) {
    conditions.push(`EXISTS (
      SELECT 1 FROM ledger_entries filter_entry
      JOIN categories filter_category ON filter_category.ledger_account_id = filter_entry.ledger_account_id
      WHERE filter_entry.transaction_id = t.id
        AND filter_category.user_id = t.user_id
        AND filter_category.id = ${add(filters.categoryId)}
    )`)
  }

  const page = Math.max(1, Number(filters.page) || 1)
  const pageSize = Math.min(50, Math.max(1, Number(filters.pageSize) || 50))
  const limit = add(pageSize)
  const offset = add((page - 1) * pageSize)
  const result = await database.query(
    `SELECT t.id, t.kind, t.transaction_date, t.description, t.notes, t.created_at,
       t.reversal_of_transaction_id, t.replacement_for_transaction_id,
       max(abs(le.amount_minor)) AS amount_minor,
       count(*) OVER() AS total_count
     FROM transactions t
     JOIN ledger_entries le ON le.transaction_id = t.id
     WHERE ${conditions.join(' AND ')}
     GROUP BY t.id
     ORDER BY t.transaction_date DESC, t.id DESC
     LIMIT ${limit} OFFSET ${offset}`,
    parameters
  )
  return {
    rows: result.rows,
    total: Number(result.rows[0]?.total_count ?? 0),
    page,
    pageSize
  }
}
