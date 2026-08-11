export async function insertCategory(database, { userId, ledgerAccountId, name, kind }) {
  const result = await database.query(
    `INSERT INTO categories (user_id, ledger_account_id, name, kind)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [userId, ledgerAccountId, name, kind]
  )
  return result.rows[0].id
}

export async function listCategories(database, userId, { includeArchived = true } = {}) {
  const result = await database.query(
    `SELECT c.id, c.name, c.kind, c.archived_at, c.ledger_account_id,
       count(le.id) AS entry_count
     FROM categories c
     LEFT JOIN ledger_entries le ON le.ledger_account_id = c.ledger_account_id
     WHERE c.user_id = $1 AND ($2::boolean OR c.archived_at IS NULL)
     GROUP BY c.id
     ORDER BY c.archived_at NULLS FIRST, c.kind, lower(c.name), c.id`,
    [userId, includeArchived]
  )
  return result.rows
}

export async function findCategory(database, userId, categoryId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT c.id, c.name, c.kind, c.archived_at, c.ledger_account_id,
       (SELECT count(*) FROM ledger_entries le
        WHERE le.ledger_account_id = c.ledger_account_id) AS entry_count
     FROM categories c
     WHERE c.user_id = $1 AND c.id = $2
     ${forUpdate ? 'FOR UPDATE OF c' : ''}`,
    [userId, categoryId]
  )
  return result.rows[0] ?? null
}

export function updateCategory(database, { userId, categoryId, name, kind }) {
  return database.query(
    `UPDATE categories SET name = $3, kind = $4, updated_at = now()
     WHERE user_id = $1 AND id = $2`,
    [userId, categoryId, name, kind]
  )
}

export function archiveCategory(database, { userId, categoryId }) {
  return database.query(
    `UPDATE categories SET archived_at = now(), updated_at = now()
     WHERE user_id = $1 AND id = $2 AND archived_at IS NULL`,
    [userId, categoryId]
  )
}
