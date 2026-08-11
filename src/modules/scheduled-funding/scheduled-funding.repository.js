export async function fundingPlanForDate(database, userId, seriesId, date) {
  const override = await database.query(
    `SELECT version.id, version.mode, share.fund_id, share.share_basis_points, fund.name AS fund_name
     FROM scheduled_funding_occurrence_versions version
     LEFT JOIN scheduled_funding_occurrence_shares share ON share.occurrence_version_id = version.id
     LEFT JOIN funds fund ON fund.id = share.fund_id
     WHERE version.user_id = $1 AND version.series_id = $2 AND version.occurrence_date = $3::date
       AND version.id = (SELECT id FROM scheduled_funding_occurrence_versions latest
         WHERE latest.user_id = $1 AND latest.series_id = $2 AND latest.occurrence_date = $3::date
         ORDER BY latest.id DESC LIMIT 1)
     ORDER BY lower(fund.name) NULLS LAST`, [userId, seriesId, date]
  )
  if (override.rows.length) {
    return { source: 'occurrence', excluded: override.rows[0].mode === 'excluded',
      shares: override.rows.filter((row) => row.fund_id).map((row) => ({ fundId: row.fund_id,
        basisPoints: Number(row.share_basis_points), fundName: row.fund_name })) }
  }
  const template = await database.query(
    `SELECT version.id, share.fund_id, share.share_basis_points, fund.name AS fund_name
     FROM scheduled_funding_versions version
     LEFT JOIN scheduled_funding_shares share ON share.version_id = version.id
     LEFT JOIN funds fund ON fund.id = share.fund_id
     WHERE version.user_id = $1 AND version.series_id = $2 AND version.effective_from <= $3::date
       AND version.id = (SELECT id FROM scheduled_funding_versions latest
         WHERE latest.user_id = $1 AND latest.series_id = $2 AND latest.effective_from <= $3::date
         ORDER BY latest.effective_from DESC, latest.id DESC LIMIT 1)
     ORDER BY lower(fund.name) NULLS LAST`, [userId, seriesId, date]
  )
  return { source: 'template', excluded: false,
    shares: template.rows.filter((row) => row.fund_id).map((row) => ({ fundId: row.fund_id,
      basisPoints: Number(row.share_basis_points), fundName: row.fund_name })) }
}

export async function insertFundingVersion(client, { userId, seriesId, effectiveFrom, shares }) {
  const version = await client.query(
    `INSERT INTO scheduled_funding_versions (user_id, series_id, effective_from)
     VALUES ($1, $2, $3::date) RETURNING id`, [userId, seriesId, effectiveFrom]
  )
  for (const share of shares) {
    await client.query(
      `INSERT INTO scheduled_funding_shares (user_id, version_id, fund_id, share_basis_points)
       VALUES ($1, $2, $3, $4)`, [userId, version.rows[0].id, share.fundId, share.basisPoints]
    )
  }
  return version.rows[0].id
}

export async function insertOccurrenceFundingVersion(client, { userId, seriesId, date, mode, shares = [] }) {
  const version = await client.query(
    `INSERT INTO scheduled_funding_occurrence_versions (user_id, series_id, occurrence_date, mode)
     VALUES ($1, $2, $3::date, $4) RETURNING id`, [userId, seriesId, date, mode]
  )
  for (const share of shares) {
    await client.query(
      `INSERT INTO scheduled_funding_occurrence_shares
         (user_id, occurrence_version_id, fund_id, share_basis_points)
       VALUES ($1, $2, $3, $4)`, [userId, version.rows[0].id, share.fundId, share.basisPoints]
    )
  }
  return version.rows[0].id
}

export async function realizedFundingEvent(database, userId, seriesId, date) {
  const result = await database.query(
    `SELECT event.*, transaction.description AS transaction_description
     FROM fund_allocation_events event JOIN transactions transaction ON transaction.id = event.source_transaction_id
     WHERE event.user_id = $1 AND event.scheduled_series_id = $2
       AND event.scheduled_occurrence_date = $3::date`, [userId, seriesId, date]
  )
  return result.rows[0] ?? null
}
