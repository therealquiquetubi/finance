export async function listScheduledSeries(database, userId) {
  const result = await database.query(
    `SELECT s.*, v.kind, v.cadence, v.amount_minor, v.description
     FROM scheduled_transaction_series s
     JOIN LATERAL (SELECT * FROM scheduled_transaction_versions WHERE series_id = s.id ORDER BY effective_from DESC, id DESC LIMIT 1) v ON true
     WHERE s.user_id = $1 ORDER BY (s.end_date IS NOT NULL), s.start_date, lower(s.name)`, [userId]
  )
  return result.rows
}

export async function findSeries(database, userId, seriesId, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT * FROM scheduled_transaction_series WHERE user_id = $1 AND id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [userId, seriesId]
  )
  if (!result.rows[0]) return null
  const versions = await database.query(
    `SELECT v.*, a.name AS account_name, destination.name AS destination_account_name
     FROM scheduled_transaction_versions v
     JOIN accounts a ON a.id = v.account_id
     LEFT JOIN accounts destination ON destination.id = v.destination_account_id
     WHERE v.user_id = $1 AND v.series_id = $2 ORDER BY v.effective_from, v.id`, [userId, seriesId]
  )
  const splits = await database.query(
    `SELECT split.*, c.name AS category_name, c.kind AS category_kind
     FROM scheduled_transaction_splits split JOIN categories c ON c.id = split.category_id
     WHERE split.user_id = $1 AND split.version_id = ANY($2::bigint[]) ORDER BY split.id`,
    [userId, versions.rows.map((row) => row.id)]
  )
  const byVersion = new Map()
  for (const split of splits.rows) {
    const key = String(split.version_id)
    if (!byVersion.has(key)) byVersion.set(key, [])
    byVersion.get(key).push(split)
  }
  return { ...result.rows[0], versions: versions.rows.map((row) => ({ ...row, splits: byVersion.get(String(row.id)) ?? [] })) }
}

export async function insertSeries(client, { userId, input, rule, splits }) {
  const series = await client.query(
    `INSERT INTO scheduled_transaction_series (user_id, series_type, name, start_date)
     VALUES ($1, $2, $3, $4::date) RETURNING id`, [userId, rule.cadence === 'one_time' ? 'one_time' : 'recurring', input.name, input.startDate]
  )
  await insertVersion(client, { userId, seriesId: series.rows[0].id, rule, splits })
  return series.rows[0].id
}

export async function insertVersion(client, { userId, seriesId, rule, splits }) {
  const result = await client.query(
    `INSERT INTO scheduled_transaction_versions
       (user_id, series_id, effective_from, kind, cadence, amount_minor, description, notes,
        account_id, destination_account_id, day_one, day_two)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [userId, seriesId, rule.effectiveFrom, rule.kind, rule.cadence, rule.amountMinor.toString(),
      rule.description, rule.notes, rule.accountId, rule.destinationAccountId, rule.dayOne, rule.dayTwo]
  )
  for (const split of splits) {
    await client.query(
      `INSERT INTO scheduled_transaction_splits (user_id, version_id, category_id, amount_minor)
       VALUES ($1, $2, $3, $4)`, [userId, result.rows[0].id, split.categoryId, split.amountMinor.toString()]
    )
  }
  return result.rows[0].id
}

export async function occurrenceActions(database, userId, seriesIds, from, through) {
  if (!seriesIds.length) return []
  const result = await database.query(
    `SELECT DISTINCT ON (action.series_id, action.occurrence_date)
       action.*, transaction.description AS transaction_description,
       linked.effective_transaction_id, linked.effective_reversal_id
     FROM scheduled_occurrence_actions action
     LEFT JOIN transactions transaction ON transaction.id = action.transaction_id
     LEFT JOIN LATERAL (
       WITH RECURSIVE chain AS (
         SELECT transaction.id, 0 AS depth
         WHERE transaction.id IS NOT NULL
         UNION ALL
         SELECT replacement.id, chain.depth + 1
         FROM chain JOIN transactions replacement ON replacement.replacement_for_transaction_id = chain.id
       )
       SELECT chain.id AS effective_transaction_id,
         (SELECT id FROM transactions reversal WHERE reversal.reversal_of_transaction_id = chain.id) AS effective_reversal_id
       FROM chain ORDER BY chain.depth DESC LIMIT 1
     ) linked ON true
     WHERE action.user_id = $1 AND action.series_id = ANY($2::bigint[])
       AND action.occurrence_date BETWEEN $3::date AND $4::date
     ORDER BY action.series_id, action.occurrence_date, action.id DESC`, [userId, seriesIds, from, through]
  )
  return result.rows
}

export async function latestOccurrenceAction(database, userId, seriesId, date, { forUpdate = false } = {}) {
  const result = await database.query(
    `SELECT action.*, linked.effective_transaction_id, linked.effective_reversal_id
     FROM scheduled_occurrence_actions action
     LEFT JOIN LATERAL (
       WITH RECURSIVE chain AS (
         SELECT transaction.id, 0 AS depth FROM transactions transaction WHERE transaction.id = action.transaction_id
         UNION ALL
         SELECT replacement.id, chain.depth + 1
         FROM chain JOIN transactions replacement ON replacement.replacement_for_transaction_id = chain.id
       )
       SELECT chain.id AS effective_transaction_id,
         (SELECT id FROM transactions reversal WHERE reversal.reversal_of_transaction_id = chain.id) AS effective_reversal_id
       FROM chain ORDER BY chain.depth DESC LIMIT 1
     ) linked ON true
     WHERE action.user_id = $1 AND action.series_id = $2 AND action.occurrence_date = $3::date
     ORDER BY action.id DESC LIMIT 1 ${forUpdate ? 'FOR UPDATE OF action' : ''}`, [userId, seriesId, date]
  )
  return result.rows[0] ?? null
}

export async function addOccurrenceAction(client, { userId, seriesId, date, action, transactionId, note }) {
  const result = await client.query(
    `INSERT INTO scheduled_occurrence_actions (user_id, series_id, occurrence_date, action, transaction_id, note)
     VALUES ($1, $2, $3::date, $4, $5, $6) RETURNING id`, [userId, seriesId, date, action, transactionId, note]
  )
  return result.rows[0].id
}

export async function matchingCandidates(database, userId, { kind, date }) {
  const result = await database.query(
    `SELECT t.id, t.kind, t.transaction_date, t.description, max(abs(le.amount_minor)) AS amount_minor,
       abs(t.transaction_date - $3::date) AS date_distance
     FROM transactions t JOIN ledger_entries le ON le.transaction_id = t.id
     WHERE t.user_id = $1 AND t.kind = $2 AND t.status = 'posted' AND t.kind <> 'reversal'
       AND NOT EXISTS (SELECT 1 FROM transactions rv WHERE rv.reversal_of_transaction_id = t.id)
       AND NOT EXISTS (SELECT 1 FROM scheduled_occurrence_actions a WHERE a.transaction_id = t.id)
     GROUP BY t.id ORDER BY (abs(t.transaction_date - $3::date) <= 7) DESC, date_distance, t.transaction_date DESC
     LIMIT 50`, [userId, kind, date]
  )
  return result.rows
}
