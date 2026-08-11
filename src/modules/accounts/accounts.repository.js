export async function insertLedgerAccount(database, { userId, accountClass }) {
  const result = await database.query(
    `INSERT INTO ledger_accounts (user_id, account_class) VALUES ($1, $2) RETURNING id`,
    [userId, accountClass]
  )
  return result.rows[0].id
}

export async function insertAccount(database, { userId, ledgerAccountId, name, type }) {
  const result = await database.query(
    `INSERT INTO accounts (user_id, ledger_account_id, name, type)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [userId, ledgerAccountId, name, type]
  )
  return result.rows[0].id
}

export async function listAccounts(database, userId, { includeArchived = true } = {}) {
  const result = await database.query(
    `SELECT a.id, a.name, a.type, a.currency_code, a.archived_at,
       la.account_class, a.ledger_account_id,
       CASE WHEN la.account_class = 'liability'
         THEN -COALESCE(sum(le.amount_minor), 0)
         ELSE COALESCE(sum(le.amount_minor), 0)
       END AS balance_minor
     FROM accounts a
     JOIN ledger_accounts la ON la.id = a.ledger_account_id
     LEFT JOIN ledger_entries le ON le.ledger_account_id = a.ledger_account_id
     WHERE a.user_id = $1 AND ($2::boolean OR a.archived_at IS NULL)
     GROUP BY a.id, la.account_class
     ORDER BY a.archived_at NULLS FIRST, lower(a.name), a.id`,
    [userId, includeArchived]
  )
  return result.rows
}

export async function findAccount(database, userId, accountId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT a.id, a.name, a.type, a.currency_code, a.archived_at,
       a.ledger_account_id, la.account_class,
       CASE WHEN la.account_class = 'liability'
         THEN -COALESCE((SELECT sum(le.amount_minor) FROM ledger_entries le
                         WHERE le.ledger_account_id = a.ledger_account_id), 0)
         ELSE COALESCE((SELECT sum(le.amount_minor) FROM ledger_entries le
                        WHERE le.ledger_account_id = a.ledger_account_id), 0)
       END AS balance_minor,
       (SELECT count(*) FROM ledger_entries le
        WHERE le.ledger_account_id = a.ledger_account_id) AS entry_count
     FROM accounts a
     JOIN ledger_accounts la ON la.id = a.ledger_account_id
     WHERE a.user_id = $1 AND a.id = $2
     ${forUpdate ? 'FOR UPDATE OF a, la' : ''}`,
    [userId, accountId]
  )
  return result.rows[0] ?? null
}

export function updateAccount(database, { userId, accountId, name, type }) {
  return database.query(
    `UPDATE accounts SET name = $3, type = $4, updated_at = now()
     WHERE user_id = $1 AND id = $2`,
    [userId, accountId, name, type]
  )
}

export function updateLedgerClass(database, ledgerAccountId, accountClass) {
  return database.query(
    `UPDATE ledger_accounts SET account_class = $2 WHERE id = $1`,
    [ledgerAccountId, accountClass]
  )
}

export function archiveAccount(database, { userId, accountId }) {
  return database.query(
    `UPDATE accounts SET archived_at = now(), updated_at = now()
     WHERE user_id = $1 AND id = $2 AND archived_at IS NULL`,
    [userId, accountId]
  )
}
