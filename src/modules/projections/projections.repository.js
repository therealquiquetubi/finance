export async function projectionProfile(database, userId) {
  return (await database.query(`SELECT * FROM projection_profiles WHERE user_id=$1`, [userId])).rows[0] ?? null
}

export async function saveProjectionProfile(client, { userId, values }) {
  await client.query(`INSERT INTO projection_profiles(user_id,default_income_account_id,default_expense_account_id,
    default_goal_account_id,income_growth_basis_points,expense_growth_basis_points)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id) DO UPDATE SET
      default_income_account_id=EXCLUDED.default_income_account_id,
      default_expense_account_id=EXCLUDED.default_expense_account_id,
      default_goal_account_id=EXCLUDED.default_goal_account_id,
      income_growth_basis_points=EXCLUDED.income_growth_basis_points,
      expense_growth_basis_points=EXCLUDED.expense_growth_basis_points,updated_at=now()`,
  [userId, values.defaultIncomeAccountId, values.defaultExpenseAccountId, values.defaultGoalAccountId,
    values.incomeGrowthBasisPoints, values.expenseGrowthBasisPoints])
}

export async function projectionAccounts(database, userId, today) {
  return (await database.query(`SELECT account.id,account.name,account.type,ledger.account_class,
    COALESCE(sum(entry.amount_minor) FILTER(WHERE transaction.id IS NOT NULL),0) AS balance_minor
    FROM accounts account JOIN ledger_accounts ledger ON ledger.id=account.ledger_account_id
    LEFT JOIN ledger_entries entry ON entry.ledger_account_id=ledger.id
    LEFT JOIN transactions transaction ON transaction.id=entry.transaction_id AND transaction.transaction_date<=$2::date
    WHERE account.user_id=$1 AND account.archived_at IS NULL
    GROUP BY account.id,ledger.account_class ORDER BY lower(account.name)`, [userId,today])).rows
}

export async function projectionBudgetItems(database, userId, through) {
  return (await database.query(`SELECT to_char(budget.budget_month,'YYYY-MM') AS month,item.category_id,
    category.name,category.kind,item.planned_minor FROM budgets budget
    JOIN budget_items item ON item.budget_id=budget.id JOIN categories category ON category.id=item.category_id
    WHERE budget.user_id=$1 AND budget.budget_month<=$2::date ORDER BY budget.budget_month,item.category_id`, [userId,through])).rows
}

export async function projectionCategories(database,userId){return (await database.query(
  `SELECT id,name,kind,archived_at FROM categories WHERE user_id=$1 ORDER BY id`,[userId])).rows}

export async function projectionActualActivity(database, userId, from, through) {
  return (await database.query(`SELECT to_char(date_trunc('month',transaction.transaction_date),'YYYY-MM') AS month,
    category.id AS category_id,category.kind,
    CASE WHEN category.kind='income' THEN -sum(entry.amount_minor) ELSE sum(entry.amount_minor) END AS amount_minor
    FROM transactions transaction JOIN ledger_entries entry ON entry.transaction_id=transaction.id
    JOIN categories category ON category.ledger_account_id=entry.ledger_account_id
    WHERE transaction.user_id=$1 AND transaction.transaction_date BETWEEN $2::date AND $3::date
    GROUP BY 1,category.id,category.kind`, [userId,from,through])).rows
}

export async function projectionReservations(database, userId) {
  return (await database.query(`SELECT entry.account_id,entry.fund_id,goal.id AS goal_id,sum(entry.amount_minor) AS amount_minor
    FROM fund_allocation_entries entry LEFT JOIN financial_goals goal ON goal.fund_id=entry.fund_id
    WHERE entry.user_id=$1 GROUP BY entry.account_id,entry.fund_id,goal.id HAVING sum(entry.amount_minor)<>0`, [userId])).rows
}

export async function projectionGoals(database, userId) {
  return (await database.query(`SELECT goal.*,fund.name FROM financial_goals goal JOIN funds fund ON fund.id=goal.fund_id
    WHERE goal.user_id=$1 AND goal.status='active' AND fund.archived_at IS NULL
    ORDER BY CASE goal.priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,goal.target_date NULLS LAST,goal.id`, [userId])).rows
}

export async function projectionProjectCosts(database, userId) {
  return (await database.query(`SELECT item.id,item.project_id,item.name,item.estimated_minor,item.planned_date,item.status,
    project.name AS project_name,setting.classification,setting.category_id,
    COALESCE(setting.account_id,project_setting.default_account_id) AS account_id,
    EXISTS(SELECT 1 FROM project_scheduled_allocation_events event JOIN project_scheduled_allocation_entries entry ON entry.event_id=event.id
      WHERE event.project_id=project.id AND entry.cost_item_id=item.id AND entry.amount_minor>0) AS scheduled
    FROM project_cost_items item JOIN projects project ON project.id=item.project_id
    LEFT JOIN project_cost_projection_settings setting ON setting.cost_item_id=item.id
    LEFT JOIN project_projection_settings project_setting ON project_setting.project_id=project.id
    WHERE item.user_id=$1 AND item.archived_at IS NULL AND item.status IN ('planned','committed')
      AND project.archived_at IS NULL AND project.status IN ('planning','active','paused')
    ORDER BY item.planned_date NULLS LAST,item.id`, [userId])).rows
}

export async function projectionOptions(database, userId) {
  const [accounts,categories,goals,projects,mortgages,series,costItems,mortgageStrategies,mortgageSources] = await Promise.all([
    database.query(`SELECT id,name,type FROM accounts WHERE user_id=$1 AND archived_at IS NULL ORDER BY lower(name)`,[userId]),
    database.query(`SELECT id,name,kind FROM categories WHERE user_id=$1 AND archived_at IS NULL ORDER BY kind,lower(name)`,[userId]),
    database.query(`SELECT goal.id,fund.name FROM financial_goals goal JOIN funds fund ON fund.id=goal.fund_id WHERE goal.user_id=$1 AND fund.archived_at IS NULL ORDER BY lower(fund.name)`,[userId]),
    database.query(`SELECT id,name FROM projects WHERE user_id=$1 AND archived_at IS NULL ORDER BY lower(name)`,[userId]),
    database.query(`SELECT id,name FROM mortgages WHERE user_id=$1 AND archived_at IS NULL ORDER BY lower(name)`,[userId]),
    database.query(`SELECT id,name FROM scheduled_transaction_series WHERE user_id=$1 AND archived_at IS NULL ORDER BY lower(name)`,[userId]),
    database.query(`SELECT item.id,item.name,project.id AS project_id,project.name AS project_name,item.planned_date,item.estimated_minor,
      setting.classification,setting.category_id,setting.account_id FROM project_cost_items item JOIN projects project ON project.id=item.project_id
      LEFT JOIN project_cost_projection_settings setting ON setting.cost_item_id=item.id
      WHERE item.user_id=$1 AND item.archived_at IS NULL AND item.status IN ('planned','committed') AND project.archived_at IS NULL
      ORDER BY lower(project.name),item.sort_order,item.id`,[userId]),
    database.query(`SELECT scenario.id,scenario.name,scenario.mortgage_id,mortgage.name AS mortgage_name FROM mortgage_scenarios scenario
      JOIN mortgages mortgage ON mortgage.id=scenario.mortgage_id WHERE scenario.user_id=$1 AND scenario.archived_at IS NULL
      ORDER BY lower(mortgage.name),lower(scenario.name)`,[userId]),
    database.query(`SELECT version.id AS rule_version_id,series.id AS rule_series_id,series.name,series.kind,mortgage.id AS mortgage_id,
      mortgage.name AS mortgage_name,version.effective_from,source.cash_source,source.account_id,source.scheduled_series_id
      FROM mortgage_rule_versions version JOIN mortgage_rule_series series ON series.id=version.series_id JOIN mortgages mortgage ON mortgage.id=series.mortgage_id
      LEFT JOIN mortgage_rule_projection_sources source ON source.rule_version_id=version.id
      WHERE version.user_id=$1 AND series.archived_at IS NULL AND mortgage.archived_at IS NULL
      ORDER BY lower(mortgage.name),lower(series.name),version.effective_from DESC`,[userId])
  ])
  return { accounts:accounts.rows,categories:categories.rows,goals:goals.rows,projects:projects.rows,mortgages:mortgages.rows,series:series.rows,
    costItems:costItems.rows,mortgageStrategies:mortgageStrategies.rows,mortgageSources:mortgageSources.rows }
}

export async function listProjectionScenarios(database,userId,{includeArchived=false}={}) {
  return (await database.query(`SELECT scenario.*,(SELECT count(*) FROM projection_scenario_adjustments adjustment
    WHERE adjustment.scenario_id=scenario.id) AS adjustment_count FROM projection_scenarios scenario
    WHERE scenario.user_id=$1 AND scenario.scope='standalone' AND ($2::boolean OR scenario.archived_at IS NULL)
    ORDER BY scenario.archived_at NULLS FIRST,scenario.is_active DESC,lower(scenario.name)`,[userId,includeArchived])).rows
}

export async function findProjectionScenario(database,userId,scenarioId,{forUpdate=false}={}) {
  const scenario=(await database.query(`SELECT * FROM projection_scenarios WHERE user_id=$1 AND id=$2 ${forUpdate?'FOR UPDATE':''}`,[userId,scenarioId])).rows[0]
  if(!scenario)return null
  scenario.adjustments=(await database.query(`SELECT * FROM projection_scenario_adjustments WHERE user_id=$1 AND scenario_id=$2 ORDER BY effective_from,id`,[userId,scenarioId])).rows
  return scenario
}

export async function projectionScenariosByIds(database,userId,ids) {
  if(!ids.length)return []
  const scenarios=(await database.query(`SELECT * FROM projection_scenarios WHERE user_id=$1 AND id=ANY($2::bigint[]) AND archived_at IS NULL`,[userId,ids])).rows
  const adjustments=(await database.query(`SELECT * FROM projection_scenario_adjustments WHERE user_id=$1 AND scenario_id=ANY($2::bigint[]) ORDER BY effective_from,id`,[userId,ids])).rows
  return ids.map((id)=>scenarios.find((row)=>String(row.id)===String(id))).filter(Boolean)
    .map((scenario)=>({...scenario,adjustments:adjustments.filter((row)=>String(row.scenario_id)===String(scenario.id))}))
}
