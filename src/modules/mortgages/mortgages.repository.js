export async function listMortgages(database, userId, { includeArchived = false } = {}) {
  const result = await database.query(`SELECT mortgage.*, latest.period_end AS latest_statement_date,
    COALESCE(latest.closing_principal_minor,mortgage.opening_principal_minor,0) AS current_principal_minor,
    COALESCE(latest.closing_interest_minor,mortgage.opening_interest_minor,0) AS current_interest_minor,
    COALESCE(latest.closing_fees_minor,mortgage.opening_fees_minor,0) AS current_fees_minor,
    scenario.id AS active_scenario_id,scenario.name AS active_scenario_name
    FROM mortgages mortgage
    LEFT JOIN LATERAL (SELECT statement.* FROM mortgage_statement_periods statement
      WHERE statement.mortgage_id=mortgage.id AND NOT EXISTS(SELECT 1 FROM mortgage_statement_periods replacement
        WHERE replacement.replaces_statement_id=statement.id) ORDER BY statement.period_end DESC,statement.id DESC LIMIT 1) latest ON true
    LEFT JOIN mortgage_scenarios scenario ON scenario.mortgage_id=mortgage.id AND scenario.is_active AND scenario.archived_at IS NULL
    WHERE mortgage.user_id=$1 AND ($2::boolean OR mortgage.archived_at IS NULL)
    ORDER BY mortgage.archived_at NULLS FIRST,mortgage.is_primary DESC,lower(mortgage.name)`, [userId, includeArchived])
  return result.rows
}

export async function findMortgage(database, userId, mortgageId, { forUpdate = false } = {}) {
  const result = await database.query(`SELECT mortgage.*, latest.id AS latest_statement_id,latest.period_end AS latest_statement_date,
    COALESCE(latest.closing_principal_minor,mortgage.opening_principal_minor,0) AS current_principal_minor,
    COALESCE(latest.closing_interest_minor,mortgage.opening_interest_minor,0) AS current_interest_minor,
    COALESCE(latest.closing_fees_minor,mortgage.opening_fees_minor,0) AS current_fees_minor,
    COALESCE(latest.closing_unapplied_minor,mortgage.opening_unapplied_minor,0) AS current_unapplied_minor
    FROM mortgages mortgage LEFT JOIN LATERAL (SELECT statement.* FROM mortgage_statement_periods statement
      WHERE statement.mortgage_id=mortgage.id AND NOT EXISTS(SELECT 1 FROM mortgage_statement_periods replacement
        WHERE replacement.replaces_statement_id=statement.id) ORDER BY statement.period_end DESC,statement.id DESC LIMIT 1) latest ON true
    WHERE mortgage.user_id=$1 AND mortgage.id=$2 ${forUpdate ? 'FOR UPDATE OF mortgage' : ''}`, [userId,mortgageId])
  return result.rows[0] ?? null
}

export async function mortgageRates(database, userId, mortgageId) {
  return (await database.query(`SELECT * FROM mortgage_rate_periods WHERE user_id=$1 AND mortgage_id=$2 ORDER BY effective_from,id`, [userId,mortgageId])).rows
}

export async function mortgageRules(database, userId, mortgageId) {
  const result = await database.query(`SELECT series.id AS series_id,series.kind,series.name,series.archived_at,version.*,
    (lead(version.effective_from) OVER(PARTITION BY series.id ORDER BY version.effective_from)-1) AS next_end_date
    FROM mortgage_rule_series series JOIN mortgage_rule_versions version ON version.series_id=series.id
    WHERE series.user_id=$1 AND series.mortgage_id=$2 ORDER BY series.id,version.effective_from`, [userId,mortgageId])
  return result.rows
}

export async function mortgageStatements(database, userId, mortgageId, { includeAudit = false } = {}) {
  const result = await database.query(`SELECT statement.*,
    EXISTS(SELECT 1 FROM mortgage_statement_periods replacement WHERE replacement.replaces_statement_id=statement.id) AS replaced,
    previous.closing_principal_minor AS previous_principal_minor,previous.closing_interest_minor AS previous_interest_minor,
    previous.closing_fees_minor AS previous_fees_minor,previous.closing_unapplied_minor AS previous_unapplied_minor
    FROM mortgage_statement_periods statement
    LEFT JOIN LATERAL (SELECT prior.* FROM mortgage_statement_periods prior WHERE prior.mortgage_id=statement.mortgage_id
      AND prior.period_end<statement.period_start AND NOT EXISTS(SELECT 1 FROM mortgage_statement_periods r WHERE r.replaces_statement_id=prior.id)
      ORDER BY prior.period_end DESC,prior.id DESC LIMIT 1) previous ON true
    WHERE statement.user_id=$1 AND statement.mortgage_id=$2 AND ($3::boolean OR NOT EXISTS(
      SELECT 1 FROM mortgage_statement_periods replacement WHERE replacement.replaces_statement_id=statement.id))
    ORDER BY statement.period_end DESC,statement.id DESC`, [userId,mortgageId,includeAudit])
  return result.rows
}

export async function findMortgageStatement(database, userId, mortgageId, statementId) {
  const result = await database.query(`SELECT * FROM mortgage_statement_periods WHERE user_id=$1 AND mortgage_id=$2 AND id=$3`, [userId,mortgageId,statementId])
  return result.rows[0] ?? null
}

export async function mortgageScenarios(database, userId, mortgageId, { includeArchived = false } = {}) {
  const scenarios = (await database.query(`SELECT * FROM mortgage_scenarios WHERE user_id=$1 AND mortgage_id=$2
    AND ($3::boolean OR archived_at IS NULL) ORDER BY archived_at NULLS FIRST,is_active DESC,lower(name)`, [userId,mortgageId,includeArchived])).rows
  if (!scenarios.length) return []
  const components = (await database.query(`SELECT * FROM mortgage_scenario_components WHERE user_id=$1 AND scenario_id=ANY($2::bigint[])
    ORDER BY scenario_id,id`, [userId,scenarios.map((row)=>row.id)])).rows
  return scenarios.map((scenario)=>({...scenario,components:components.filter((item)=>String(item.scenario_id)===String(scenario.id))}))
}

export async function findMortgageScenario(database,userId,mortgageId,scenarioId,{forUpdate=false}={}) {
  const result=await database.query(`SELECT * FROM mortgage_scenarios WHERE user_id=$1 AND mortgage_id=$2 AND id=$3 ${forUpdate?'FOR UPDATE':''}`,[userId,mortgageId,scenarioId])
  if(!result.rows[0]) return null
  result.rows[0].components=(await database.query(`SELECT * FROM mortgage_scenario_components WHERE user_id=$1 AND scenario_id=$2 ORDER BY id`,[userId,scenarioId])).rows
  return result.rows[0]
}

export async function mortgageTransactionCandidates(database,userId,{limit=100}={}) {
  return (await database.query(`SELECT transaction.id,transaction.kind,transaction.transaction_date,transaction.description,
    max(-entry.amount_minor) FILTER(WHERE entry.amount_minor<0 AND account.type IN('checking','savings','cash')) AS outflow_minor
    FROM transactions transaction JOIN ledger_entries entry ON entry.transaction_id=transaction.id
    LEFT JOIN accounts account ON account.ledger_account_id=entry.ledger_account_id
    WHERE transaction.user_id=$1 AND transaction.kind IN('expense','transfer') AND transaction.status='posted'
      AND NOT EXISTS(SELECT 1 FROM transactions reversal WHERE reversal.reversal_of_transaction_id=transaction.id)
      AND NOT EXISTS(SELECT 1 FROM transactions replacement WHERE replacement.replacement_for_transaction_id=transaction.id)
    GROUP BY transaction.id HAVING max(-entry.amount_minor) FILTER(WHERE entry.amount_minor<0 AND account.type IN('checking','savings','cash'))>0
    ORDER BY transaction.transaction_date DESC,transaction.id DESC LIMIT $2`,[userId,limit])).rows
}

export async function mortgageLinks(database,userId,mortgageId) {
  return (await database.query(`SELECT link.statement_id,link.root_transaction_id,link.source,sum(link.amount_minor) AS amount_minor,
    effective.id AS effective_transaction_id,effective.transaction_date,effective.description,effective.reversal_id,effective.outflow_minor
    FROM mortgage_transaction_link_events link LEFT JOIN LATERAL(
      WITH RECURSIVE chain AS(SELECT transaction.id,transaction.transaction_date,transaction.description,0 depth FROM transactions transaction WHERE transaction.id=link.root_transaction_id
        UNION ALL SELECT replacement.id,replacement.transaction_date,replacement.description,chain.depth+1 FROM chain JOIN transactions replacement ON replacement.replacement_for_transaction_id=chain.id)
      SELECT chain.*,(SELECT id FROM transactions reversal WHERE reversal.reversal_of_transaction_id=chain.id) reversal_id,
        (SELECT max(-entry.amount_minor) FROM ledger_entries entry JOIN accounts account ON account.ledger_account_id=entry.ledger_account_id
          WHERE entry.transaction_id=chain.id AND entry.amount_minor<0 AND account.type IN('checking','savings','cash')) outflow_minor
      FROM chain ORDER BY depth DESC LIMIT 1) effective ON true
    WHERE link.user_id=$1 AND link.mortgage_id=$2 GROUP BY link.statement_id,link.root_transaction_id,link.source,effective.id,
      effective.transaction_date,effective.description,effective.reversal_id,effective.outflow_minor HAVING sum(link.amount_minor)<>0
    ORDER BY effective.transaction_date DESC`,[userId,mortgageId])).rows
}

export async function mortgageLiabilitySummary(database,userId) {
  const mortgages=await listMortgages(database,userId)
  const active=mortgages.filter((row)=>row.status==='active')
  const liabilityMinor=active.reduce((sum,row)=>sum+BigInt(row.current_principal_minor)+BigInt(row.current_interest_minor)+BigInt(row.current_fees_minor),0n)
  return { liabilityMinor, primary: active.find((row)=>row.is_primary) ?? active[0] ?? null, mortgages: active }
}
