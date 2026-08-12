export async function listScenarioFamilies(database,userId,{includeArchived=false}={}){
  return (await database.query(`SELECT family.*,revision.id AS revision_id,revision.revision_number,revision.status,revision.horizon_months,
    revision.simulation_runs,(SELECT count(*) FROM scenario_nodes node WHERE node.revision_id=revision.id AND node.kind='decision' AND node.archived_at IS NULL) AS branch_count,
    snapshot.id AS snapshot_id,(active.decision_snapshot_id=snapshot.id) AS is_active
    FROM scenario_families family
    LEFT JOIN LATERAL(SELECT * FROM scenario_family_revisions row WHERE row.family_id=family.id ORDER BY (row.status='draft') DESC,row.revision_number DESC LIMIT 1) revision ON true
    LEFT JOIN scenario_decision_snapshots snapshot ON snapshot.revision_id=revision.id
    LEFT JOIN projection_active_choices active ON active.user_id=family.user_id
    WHERE family.user_id=$1 AND ($2::boolean OR family.archived_at IS NULL)
    ORDER BY family.archived_at NULLS FIRST,lower(family.name)`,[userId,includeArchived])).rows
}

export async function findScenarioFamily(database,userId,familyId,{revisionId=null,forUpdate=false}={}){
  const family=(await database.query(`SELECT * FROM scenario_families WHERE user_id=$1 AND id=$2 ${forUpdate?'FOR UPDATE':''}`,[userId,familyId])).rows[0]
  if(!family)return null
  const revision=(await database.query(`SELECT * FROM scenario_family_revisions WHERE user_id=$1 AND family_id=$2
    ${revisionId?'AND id=$3':''} ORDER BY (status='draft') DESC,revision_number DESC LIMIT 1 ${forUpdate?'FOR UPDATE':''}`,
    revisionId?[userId,familyId,revisionId]:[userId,familyId])).rows[0]
  if(!revision)return {...family,revision:null,nodes:[],factors:[],inputs:[],criteria:[]}
  const nodes=await database.query(`SELECT node.*,scenario.income_growth_basis_points,scenario.expense_growth_basis_points,scenario.notes AS scenario_notes
      FROM scenario_nodes node JOIN projection_scenarios scenario ON scenario.id=node.projection_scenario_id
      WHERE node.user_id=$1 AND node.revision_id=$2 AND node.archived_at IS NULL ORDER BY node.position,node.id`,[userId,revision.id])
  const factors=await database.query(`SELECT * FROM scenario_risk_factors WHERE user_id=$1 AND revision_id=$2 ORDER BY lower(name)`,[userId,revision.id])
  const inputs=await database.query(`SELECT input.*,adjustment.kind AS adjustment_kind,adjustment.mode AS adjustment_mode,adjustment.effective_from,
      adjustment.amount_minor AS adjustment_amount_minor,adjustment.scheduled_series_id FROM scenario_uncertain_inputs input
      LEFT JOIN projection_scenario_adjustments adjustment ON adjustment.id=input.adjustment_id
      WHERE input.user_id=$1 AND input.revision_id=$2 ORDER BY input.id`,[userId,revision.id])
  const criteria=await database.query(`SELECT * FROM scenario_criteria WHERE user_id=$1 AND revision_id=$2 ORDER BY criterion_type,name`,[userId,revision.id])
  const snapshot=await database.query(`SELECT * FROM scenario_decision_snapshots WHERE user_id=$1 AND revision_id=$2`,[userId,revision.id])
  const active=await database.query(`SELECT * FROM projection_active_choices WHERE user_id=$1`,[userId])
  const revisions=await database.query(`SELECT id,revision_number,status,created_at,decided_at FROM scenario_family_revisions WHERE user_id=$1 AND family_id=$2 ORDER BY revision_number DESC`,[userId,familyId])
  for(const node of nodes.rows)node.adjustments=(await database.query(`SELECT * FROM projection_scenario_adjustments WHERE user_id=$1 AND scenario_id=$2 ORDER BY effective_from,id`,[userId,node.projection_scenario_id])).rows
  return {...family,revision,nodes:nodes.rows,factors:factors.rows,inputs:inputs.rows,criteria:criteria.rows,snapshot:snapshot.rows[0]??null,
    isActive:Boolean(snapshot.rows[0]&&String(active.rows[0]?.decision_snapshot_id)===String(snapshot.rows[0].id)),revisions:revisions.rows}
}

export async function activeProjectionChoice(database,userId){
  return (await database.query(`SELECT active.*,snapshot.family_id,snapshot.revision_id,snapshot.result_summary,snapshot.as_of_date,
    family.name AS family_name,node.name AS branch_name FROM projection_active_choices active
    LEFT JOIN scenario_decision_snapshots snapshot ON snapshot.id=active.decision_snapshot_id
    LEFT JOIN scenario_families family ON family.id=snapshot.family_id LEFT JOIN scenario_nodes node ON node.id=snapshot.chosen_node_id
    WHERE active.user_id=$1`,[userId])).rows[0]??null
}
