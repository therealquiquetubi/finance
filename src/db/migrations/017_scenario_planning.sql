ALTER TABLE projection_scenarios ADD COLUMN scope text NOT NULL DEFAULT 'standalone';
ALTER TABLE projection_scenarios ADD CONSTRAINT projection_scenarios_scope_valid
  CHECK (scope IN ('standalone','family_shared','family_decision','family_outcome'));
DROP INDEX projection_scenario_name_unique;
CREATE UNIQUE INDEX projection_scenario_name_unique ON projection_scenarios(user_id,lower(name))
  WHERE archived_at IS NULL AND scope='standalone';

CREATE TABLE scenario_families (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  name text NOT NULL,
  notes text,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_families_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_families_name_valid CHECK(length(btrim(name)) BETWEEN 1 AND 100 AND name=btrim(name)),
  CONSTRAINT scenario_families_notes_valid CHECK(notes IS NULL OR length(notes)<=4000)
);
CREATE UNIQUE INDEX scenario_families_name_unique ON scenario_families(user_id,lower(name)) WHERE archived_at IS NULL;

CREATE TABLE scenario_family_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  family_id bigint NOT NULL,
  revision_number integer NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  horizon_months integer NOT NULL DEFAULT 36,
  simulation_runs integer NOT NULL DEFAULT 1000,
  seed bigint NOT NULL,
  scorecard_reviewed_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_revisions_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_revisions_family_fk FOREIGN KEY(user_id,family_id) REFERENCES scenario_families(user_id,id),
  CONSTRAINT scenario_revisions_number_unique UNIQUE(family_id,revision_number),
  CONSTRAINT scenario_revisions_status_valid CHECK(status IN ('draft','decided')),
  CONSTRAINT scenario_revisions_horizon_valid CHECK(horizon_months IN (12,36,60,120)),
  CONSTRAINT scenario_revisions_runs_valid CHECK(simulation_runs BETWEEN 250 AND 5000),
  CONSTRAINT scenario_revisions_decided_valid CHECK((status='draft' AND decided_at IS NULL) OR (status='decided' AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX scenario_revisions_one_draft ON scenario_family_revisions(family_id) WHERE status='draft';

CREATE TABLE scenario_nodes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  revision_id bigint NOT NULL,
  parent_id bigint,
  projection_scenario_id bigint NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  notes text,
  probability_basis_points integer,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_nodes_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_nodes_revision_fk FOREIGN KEY(user_id,revision_id) REFERENCES scenario_family_revisions(user_id,id) ON DELETE CASCADE,
  CONSTRAINT scenario_nodes_parent_fk FOREIGN KEY(user_id,parent_id) REFERENCES scenario_nodes(user_id,id),
  CONSTRAINT scenario_nodes_projection_fk FOREIGN KEY(user_id,projection_scenario_id) REFERENCES projection_scenarios(user_id,id),
  CONSTRAINT scenario_nodes_projection_unique UNIQUE(projection_scenario_id),
  CONSTRAINT scenario_nodes_kind_valid CHECK(kind IN ('shared','decision','outcome')),
  CONSTRAINT scenario_nodes_name_valid CHECK(length(btrim(name)) BETWEEN 1 AND 100 AND name=btrim(name)),
  CONSTRAINT scenario_nodes_notes_valid CHECK(notes IS NULL OR length(notes)<=4000),
  CONSTRAINT scenario_nodes_probability_valid CHECK(
    (kind='outcome' AND probability_basis_points BETWEEN 1 AND 10000) OR
    (kind<>'outcome' AND probability_basis_points IS NULL))
);
CREATE UNIQUE INDEX scenario_nodes_one_shared ON scenario_nodes(revision_id) WHERE kind='shared' AND archived_at IS NULL;
CREATE UNIQUE INDEX scenario_nodes_sibling_name ON scenario_nodes(revision_id,coalesce(parent_id,0),lower(name)) WHERE archived_at IS NULL;
CREATE INDEX scenario_nodes_revision_idx ON scenario_nodes(revision_id,kind,position,id);

ALTER TABLE projection_scenario_adjustments ADD CONSTRAINT projection_adjustments_user_id_id_unique UNIQUE(user_id,id);

CREATE TABLE scenario_risk_factors (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  revision_id bigint NOT NULL,
  name text NOT NULL,
  description text,
  template_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_risk_factors_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_risk_factors_revision_fk FOREIGN KEY(user_id,revision_id) REFERENCES scenario_family_revisions(user_id,id) ON DELETE CASCADE,
  CONSTRAINT scenario_risk_factors_name_valid CHECK(length(btrim(name)) BETWEEN 1 AND 100),
  CONSTRAINT scenario_risk_factors_description_valid CHECK(description IS NULL OR length(description)<=1000),
  CONSTRAINT scenario_risk_factors_template_valid CHECK(template_key IS NULL OR template_key IN ('job_loss','bonus_delay','emergency_expense','inflation_pressure','rate_increase'))
);
CREATE UNIQUE INDEX scenario_risk_factors_name_unique ON scenario_risk_factors(revision_id,lower(name));

CREATE TABLE scenario_uncertain_inputs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  revision_id bigint NOT NULL,
  node_id bigint NOT NULL,
  adjustment_id bigint,
  risk_factor_id bigint,
  label text NOT NULL,
  target_field text NOT NULL,
  value_type text NOT NULL,
  direction text NOT NULL DEFAULT 'with',
  occurrence_probability_basis_points integer NOT NULL DEFAULT 10000,
  low_numeric bigint,
  expected_numeric bigint,
  high_numeric bigint,
  low_date date,
  expected_date date,
  high_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_inputs_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_inputs_revision_fk FOREIGN KEY(user_id,revision_id) REFERENCES scenario_family_revisions(user_id,id) ON DELETE CASCADE,
  CONSTRAINT scenario_inputs_node_fk FOREIGN KEY(user_id,node_id) REFERENCES scenario_nodes(user_id,id) ON DELETE CASCADE,
  CONSTRAINT scenario_inputs_adjustment_fk FOREIGN KEY(user_id,adjustment_id) REFERENCES projection_scenario_adjustments(user_id,id) ON DELETE CASCADE,
  CONSTRAINT scenario_inputs_factor_fk FOREIGN KEY(user_id,risk_factor_id) REFERENCES scenario_risk_factors(user_id,id),
  CONSTRAINT scenario_inputs_label_valid CHECK(length(btrim(label)) BETWEEN 1 AND 200),
  CONSTRAINT scenario_inputs_target_valid CHECK(target_field IN ('amount','effective_from','effective_through','income_growth','expense_growth')),
  CONSTRAINT scenario_inputs_type_valid CHECK(value_type IN ('money','date','basis_points','duration_days')),
  CONSTRAINT scenario_inputs_direction_valid CHECK(direction IN ('with','opposite')),
  CONSTRAINT scenario_inputs_probability_valid CHECK(occurrence_probability_basis_points BETWEEN 0 AND 10000),
  CONSTRAINT scenario_inputs_range_valid CHECK(
    (value_type='date' AND low_numeric IS NULL AND expected_numeric IS NULL AND high_numeric IS NULL AND
      low_date<=expected_date AND expected_date<=high_date) OR
    (value_type<>'date' AND low_date IS NULL AND expected_date IS NULL AND high_date IS NULL AND
      low_numeric<=expected_numeric AND expected_numeric<=high_numeric)),
  CONSTRAINT scenario_inputs_shape_valid CHECK(
    (target_field IN ('amount','effective_from','effective_through') AND adjustment_id IS NOT NULL) OR
    (target_field IN ('income_growth','expense_growth') AND adjustment_id IS NULL))
);
CREATE INDEX scenario_inputs_revision_idx ON scenario_uncertain_inputs(revision_id,node_id,id);

CREATE TABLE scenario_criteria (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  revision_id bigint NOT NULL,
  name text NOT NULL,
  metric text NOT NULL,
  criterion_type text NOT NULL,
  direction text NOT NULL,
  threshold_minor bigint,
  unacceptable_minor bigint,
  ideal_minor bigint,
  required_probability_basis_points integer,
  weight_basis_points integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_criteria_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_criteria_revision_fk FOREIGN KEY(user_id,revision_id) REFERENCES scenario_family_revisions(user_id,id) ON DELETE CASCADE,
  CONSTRAINT scenario_criteria_name_valid CHECK(length(btrim(name)) BETWEEN 1 AND 100),
  CONSTRAINT scenario_criteria_metric_valid CHECK(metric IN ('minimum_cash','minimum_free_cash','ending_net_worth','ending_debt','ending_savings','goal_funding')),
  CONSTRAINT scenario_criteria_type_valid CHECK(criterion_type IN ('guardrail','preference')),
  CONSTRAINT scenario_criteria_direction_valid CHECK(direction IN ('higher','lower')),
  CONSTRAINT scenario_criteria_shape_valid CHECK(
    (criterion_type='guardrail' AND threshold_minor IS NOT NULL AND required_probability_basis_points BETWEEN 1 AND 10000 AND weight_basis_points IS NULL) OR
    (criterion_type='preference' AND unacceptable_minor IS NOT NULL AND ideal_minor IS NOT NULL AND unacceptable_minor<>ideal_minor AND
      weight_basis_points BETWEEN 1 AND 10000 AND threshold_minor IS NULL AND required_probability_basis_points IS NULL))
);
CREATE UNIQUE INDEX scenario_criteria_name_unique ON scenario_criteria(revision_id,lower(name));

CREATE FUNCTION validate_scenario_revision_lock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE shared_count integer; decision_count integer; invalid_outcomes integer; preference_total integer;
BEGIN
  IF OLD.status='decided' THEN RAISE EXCEPTION 'decided scenario revisions are immutable'; END IF;
  IF NEW.status='decided' THEN
    SELECT count(*) FILTER(WHERE kind='shared'),count(*) FILTER(WHERE kind='decision') INTO shared_count,decision_count
      FROM scenario_nodes WHERE revision_id=NEW.id AND archived_at IS NULL;
    IF shared_count<>1 OR decision_count<1 THEN RAISE EXCEPTION 'a decision requires shared assumptions and at least one decision branch'; END IF;
    SELECT count(*) INTO invalid_outcomes FROM (
      SELECT parent_id,count(*) AS count,sum(probability_basis_points) AS total FROM scenario_nodes
      WHERE revision_id=NEW.id AND kind='outcome' AND archived_at IS NULL GROUP BY parent_id
      HAVING count(*)<2 OR count(*)>5 OR sum(probability_basis_points)<>10000) invalid;
    IF invalid_outcomes>0 THEN RAISE EXCEPTION 'chance outcomes must contain two through five entries totaling 100 percent'; END IF;
    SELECT coalesce(sum(weight_basis_points),0) INTO preference_total FROM scenario_criteria
      WHERE revision_id=NEW.id AND criterion_type='preference';
    IF preference_total<>10000 THEN RAISE EXCEPTION 'preference weights must total 100 percent'; END IF;
    IF NEW.scorecard_reviewed_at IS NULL THEN RAISE EXCEPTION 'review the scorecard before deciding'; END IF;
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER scenario_revision_lock_validate BEFORE UPDATE ON scenario_family_revisions
  FOR EACH ROW EXECUTE FUNCTION validate_scenario_revision_lock();

CREATE FUNCTION prevent_decided_scenario_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision_status text;
BEGIN
  SELECT status INTO revision_status FROM scenario_family_revisions WHERE id=coalesce(NEW.revision_id,OLD.revision_id);
  IF revision_status='decided' THEN RAISE EXCEPTION 'decided scenario revisions are immutable'; END IF;
  RETURN coalesce(NEW,OLD);
END; $$;
CREATE TRIGGER scenario_nodes_lock BEFORE INSERT OR UPDATE OR DELETE ON scenario_nodes FOR EACH ROW EXECUTE FUNCTION prevent_decided_scenario_changes();
CREATE TRIGGER scenario_factors_lock BEFORE INSERT OR UPDATE OR DELETE ON scenario_risk_factors FOR EACH ROW EXECUTE FUNCTION prevent_decided_scenario_changes();
CREATE TRIGGER scenario_inputs_lock BEFORE INSERT OR UPDATE OR DELETE ON scenario_uncertain_inputs FOR EACH ROW EXECUTE FUNCTION prevent_decided_scenario_changes();
CREATE TRIGGER scenario_criteria_lock BEFORE INSERT OR UPDATE OR DELETE ON scenario_criteria FOR EACH ROW EXECUTE FUNCTION prevent_decided_scenario_changes();

CREATE FUNCTION prevent_decided_projection_layer_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision_status text; scenario_key bigint;
BEGIN
  scenario_key=CASE WHEN TG_TABLE_NAME='projection_scenarios' THEN coalesce(NEW.id,OLD.id) ELSE coalesce(NEW.scenario_id,OLD.scenario_id) END;
  SELECT revision.status INTO revision_status FROM scenario_nodes node JOIN scenario_family_revisions revision ON revision.id=node.revision_id
    WHERE node.projection_scenario_id=scenario_key;
  IF revision_status='decided' THEN RAISE EXCEPTION 'decided scenario revisions are immutable'; END IF;
  RETURN coalesce(NEW,OLD);
END; $$;
CREATE TRIGGER scenario_layer_scenarios_lock BEFORE UPDATE OR DELETE ON projection_scenarios FOR EACH ROW EXECUTE FUNCTION prevent_decided_projection_layer_changes();
CREATE TRIGGER scenario_layer_adjustments_lock BEFORE INSERT OR UPDATE OR DELETE ON projection_scenario_adjustments FOR EACH ROW EXECUTE FUNCTION prevent_decided_projection_layer_changes();

CREATE FUNCTION validate_scenario_planning_ownership() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE node_row scenario_nodes%ROWTYPE; parent_row scenario_nodes%ROWTYPE; factor_revision bigint; adjustment_scenario bigint;
BEGIN
  IF TG_TABLE_NAME='scenario_nodes' THEN
    IF NEW.kind IN ('shared','decision') AND NEW.parent_id IS NOT NULL THEN RAISE EXCEPTION 'shared and decision nodes cannot have parents'; END IF;
    IF NEW.kind='outcome' THEN SELECT * INTO parent_row FROM scenario_nodes WHERE id=NEW.parent_id AND user_id=NEW.user_id;
      IF NOT FOUND OR parent_row.kind<>'decision' OR parent_row.revision_id<>NEW.revision_id THEN RAISE EXCEPTION 'outcomes require a decision parent in the same revision'; END IF;
    END IF;
  ELSE
    SELECT * INTO node_row FROM scenario_nodes WHERE id=NEW.node_id AND user_id=NEW.user_id;
    IF NOT FOUND OR node_row.revision_id<>NEW.revision_id THEN RAISE EXCEPTION 'uncertain input node belongs to another revision'; END IF;
    IF NEW.risk_factor_id IS NOT NULL THEN SELECT revision_id INTO factor_revision FROM scenario_risk_factors WHERE id=NEW.risk_factor_id AND user_id=NEW.user_id;
      IF factor_revision IS DISTINCT FROM NEW.revision_id THEN RAISE EXCEPTION 'risk factor belongs to another revision'; END IF;
    END IF;
    IF NEW.adjustment_id IS NOT NULL THEN SELECT scenario_id INTO adjustment_scenario FROM projection_scenario_adjustments WHERE id=NEW.adjustment_id AND user_id=NEW.user_id;
      IF adjustment_scenario IS DISTINCT FROM node_row.projection_scenario_id THEN RAISE EXCEPTION 'uncertainty target belongs to another scenario layer'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER scenario_nodes_ownership AFTER INSERT OR UPDATE ON scenario_nodes DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_scenario_planning_ownership();
CREATE CONSTRAINT TRIGGER scenario_inputs_ownership AFTER INSERT OR UPDATE ON scenario_uncertain_inputs DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_scenario_planning_ownership();
