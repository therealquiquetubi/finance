export async function listImportAccounts(database, userId, { includeArchived = false } = {}) {
  const result = await database.query(`SELECT a.id,a.name,a.type,a.archived_at,a.ledger_account_id,la.account_class
    FROM accounts a JOIN ledger_accounts la ON la.id=a.ledger_account_id
    WHERE a.user_id=$1 AND a.type IN ('checking','savings','credit_card') AND ($2::boolean OR a.archived_at IS NULL)
    ORDER BY a.archived_at NULLS FIRST,lower(a.name),a.id`, [userId, includeArchived])
  return result.rows
}

export async function listProfiles(database, userId, { includeArchived = false } = {}) {
  const result = await database.query(`SELECT p.*,a.name AS default_account_name FROM statement_import_profiles p
    LEFT JOIN accounts a ON a.id=p.default_account_id WHERE p.user_id=$1 AND ($2::boolean OR p.archived_at IS NULL)
    ORDER BY p.archived_at NULLS FIRST,lower(p.name),p.id`, [userId, includeArchived])
  return result.rows
}

export async function findProfile(database, userId, profileId) {
  const result = await database.query('SELECT * FROM statement_import_profiles WHERE user_id=$1 AND id=$2', [userId, profileId])
  return result.rows[0] ?? null
}

export async function listStatements(database, userId) {
  const result = await database.query(`SELECT s.*,a.name AS account_name,v.period_from,v.period_through,v.opening_balance_minor,v.closing_balance_minor,
      count(r.id)::integer AS row_count,count(r.id) FILTER (WHERE r.status IN ('pending','reviewed'))::integer AS unresolved_count
    FROM account_statements s JOIN accounts a ON a.id=s.account_id
    JOIN LATERAL (SELECT * FROM account_statement_versions x WHERE x.statement_id=s.id ORDER BY x.version_number DESC LIMIT 1) v ON true
    LEFT JOIN statement_import_rows r ON r.statement_id=s.id
    WHERE s.user_id=$1 GROUP BY s.id,a.name,v.id ORDER BY v.period_through DESC,s.id DESC`, [userId])
  return result.rows
}

export async function findStatement(database, userId, statementId, { forUpdate = false } = {}) {
  const result = await database.query(`SELECT s.*,a.name AS account_name,a.type AS account_type,a.archived_at AS account_archived_at,a.ledger_account_id,la.account_class,
      v.id AS version_id,v.version_number,v.period_from,v.period_through,v.opening_balance_minor,v.closing_balance_minor,v.notes
    FROM account_statements s JOIN accounts a ON a.id=s.account_id JOIN ledger_accounts la ON la.id=a.ledger_account_id
    JOIN LATERAL (SELECT * FROM account_statement_versions x WHERE x.statement_id=s.id ORDER BY x.version_number DESC LIMIT 1) v ON true
    WHERE s.user_id=$1 AND s.id=$2 ${forUpdate ? 'FOR UPDATE OF s' : ''}`, [userId, statementId])
  return result.rows[0] ?? null
}

export async function statementRows(database, userId, statementId) {
  const result = await database.query(`SELECT r.*,rv.resolution,rv.transaction_id AS review_transaction_id,rv.paired_row_id,rv.kind AS review_kind,rv.category_splits,
      rv.destination_account_id,rv.scheduled_series_id,rv.scheduled_occurrence_date,rv.note AS review_note,
      la.action AS latest_action,la.transaction_id AS action_transaction_id,la.note AS action_note
    FROM statement_import_rows r LEFT JOIN statement_import_row_reviews rv ON rv.row_id=r.id
    LEFT JOIN LATERAL (SELECT a.* FROM statement_import_row_actions a WHERE a.row_id=r.id ORDER BY a.created_at DESC,a.id DESC LIMIT 1) la ON true
    WHERE r.user_id=$1 AND r.statement_id=$2 ORDER BY r.ledger_date,r.source_ordinal,r.id`, [userId, statementId])
  return result.rows
}

export async function findRow(database, userId, rowId, { forUpdate = false } = {}) {
  const result = await database.query(`SELECT r.*,batch.profile_id,s.status AS statement_status,s.account_id,a.name AS account_name,a.ledger_account_id,la.account_class,
      rv.resolution,rv.transaction_id AS review_transaction_id,rv.paired_row_id,rv.scheduled_series_id,rv.scheduled_occurrence_date,rv.kind AS review_kind,rv.category_splits,rv.destination_account_id,rv.note AS review_note
    FROM statement_import_rows r JOIN statement_import_batches batch ON batch.id=r.batch_id JOIN account_statements s ON s.id=r.statement_id JOIN accounts a ON a.id=s.account_id JOIN ledger_accounts la ON la.id=a.ledger_account_id
    LEFT JOIN statement_import_row_reviews rv ON rv.row_id=r.id WHERE r.user_id=$1 AND r.id=$2 ${forUpdate ? 'FOR UPDATE OF r' : ''}`, [userId, rowId])
  return result.rows[0] ?? null
}

export async function ledgerCandidates(database, userId, row) {
  const result = await database.query(`SELECT t.id,t.transaction_date,t.kind,t.description,
      CASE WHEN $4='liability' THEN -le.amount_minor ELSE le.amount_minor END AS account_effect_minor
    FROM transactions t JOIN ledger_entries le ON le.transaction_id=t.id AND le.ledger_account_id=$3
    LEFT JOIN transactions rev ON rev.reversal_of_transaction_id=t.id AND rev.status='posted'
    WHERE t.user_id=$1 AND t.status='posted' AND t.kind<>'reversal' AND rev.id IS NULL
      AND t.transaction_date BETWEEN $2::date-7 AND $2::date+7
      AND NOT EXISTS(SELECT 1 FROM statement_import_row_actions ra WHERE ra.transaction_id=t.id AND ra.action IN ('matched','posted','transferred','scheduled'))
    ORDER BY abs(t.transaction_date-$2::date),t.id`, [userId, row.ledger_date, row.ledger_account_id, row.account_class])
  return result.rows
}

export async function pairedRowCandidates(database,userId,row) {
  const result=await database.query(`SELECT other.id,other.ledger_date,other.description,other.account_effect_minor,a.name AS account_name,la.account_class
    FROM statement_import_rows other JOIN account_statements s ON s.id=other.statement_id JOIN accounts a ON a.id=s.account_id JOIN ledger_accounts la ON la.id=a.ledger_account_id
    WHERE other.user_id=$1 AND other.id<>$2 AND other.status IN ('pending','reviewed') AND abs(other.ledger_date-$3::date)<=7
      AND (CASE WHEN la.account_class='liability' THEN -other.account_effect_minor ELSE other.account_effect_minor END)=
          -(CASE WHEN $5='liability' THEN -$4::bigint ELSE $4::bigint END)
    ORDER BY abs(other.ledger_date-$3::date),other.id`,[userId,row.id,row.ledger_date,row.account_effect_minor,row.account_class])
  return result.rows
}

export async function listRules(database,userId,{includeArchived=false}={}) {
  const result=await database.query(`SELECT r.*,c.name AS category_name,a.name AS account_name,p.name AS profile_name FROM import_categorization_rules r
    JOIN categories c ON c.id=r.category_id LEFT JOIN accounts a ON a.id=r.account_id LEFT JOIN statement_import_profiles p ON p.id=r.profile_id
    WHERE r.user_id=$1 AND ($2::boolean OR r.archived_at IS NULL) ORDER BY r.archived_at NULLS FIRST,r.priority,lower(r.name),r.id`,[userId,includeArchived]);return result.rows
}

export async function reconciliationSummary(database,userId) {
  const result=await database.query(`SELECT count(*) FILTER(WHERE status IN ('open','reopened'))::integer AS open_count,count(*) FILTER(WHERE status='broken')::integer AS broken_count,
    (SELECT count(*)::integer FROM statement_import_rows row WHERE row.user_id=$1 AND row.status IN ('pending','reviewed')) AS pending_rows FROM account_statements WHERE user_id=$1`,[userId]);return result.rows[0]
}

export async function accountStatementHistory(database,userId,accountId) {
  const result=await database.query(`SELECT s.id,s.status,v.period_from,v.period_through,v.closing_balance_minor FROM account_statements s
    JOIN LATERAL(SELECT * FROM account_statement_versions version WHERE version.statement_id=s.id ORDER BY version_number DESC LIMIT 1)v ON true
    WHERE s.user_id=$1 AND s.account_id=$2 ORDER BY v.period_through DESC,s.id DESC`,[userId,accountId]);return result.rows
}

export async function transactionImportEvidence(database,userId,transactionId) {
  const result=await database.query(`SELECT action.action,row.id AS row_id,row.description,row.ledger_date,row.account_effect_minor,s.id AS statement_id,a.name AS account_name
    FROM statement_import_row_actions action JOIN statement_import_rows row ON row.id=action.row_id JOIN account_statements s ON s.id=row.statement_id JOIN accounts a ON a.id=s.account_id
    WHERE action.user_id=$1 AND action.transaction_id=$2 ORDER BY action.id`,[userId,transactionId]);return result.rows
}
