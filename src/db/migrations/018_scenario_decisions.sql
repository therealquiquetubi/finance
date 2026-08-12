CREATE TABLE scenario_decision_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  family_id bigint NOT NULL,
  revision_id bigint NOT NULL,
  chosen_node_id bigint NOT NULL,
  rationale text NOT NULL,
  as_of_date date NOT NULL,
  horizon_months integer NOT NULL,
  simulation_runs integer NOT NULL,
  seed bigint NOT NULL,
  schema_version integer NOT NULL DEFAULT 1,
  payload_hash text NOT NULL,
  input_manifest jsonb NOT NULL,
  result_summary jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scenario_snapshots_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT scenario_snapshots_family_fk FOREIGN KEY(user_id,family_id) REFERENCES scenario_families(user_id,id),
  CONSTRAINT scenario_snapshots_revision_fk FOREIGN KEY(user_id,revision_id) REFERENCES scenario_family_revisions(user_id,id),
  CONSTRAINT scenario_snapshots_node_fk FOREIGN KEY(user_id,chosen_node_id) REFERENCES scenario_nodes(user_id,id),
  CONSTRAINT scenario_snapshots_revision_unique UNIQUE(revision_id),
  CONSTRAINT scenario_snapshots_rationale_valid CHECK(length(btrim(rationale)) BETWEEN 1 AND 4000),
  CONSTRAINT scenario_snapshots_hash_valid CHECK(payload_hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE projection_active_choices (
  user_id bigint PRIMARY KEY REFERENCES users(id),
  scenario_id bigint,
  decision_snapshot_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projection_active_scenario_fk FOREIGN KEY(user_id,scenario_id) REFERENCES projection_scenarios(user_id,id),
  CONSTRAINT projection_active_decision_fk FOREIGN KEY(user_id,decision_snapshot_id) REFERENCES scenario_decision_snapshots(user_id,id),
  CONSTRAINT projection_active_choice_valid CHECK((scenario_id IS NOT NULL)::integer+(decision_snapshot_id IS NOT NULL)::integer=1)
);
INSERT INTO projection_active_choices(user_id,scenario_id)
  SELECT user_id,id FROM projection_scenarios WHERE is_active AND archived_at IS NULL;

CREATE FUNCTION prevent_snapshot_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'decision snapshots are immutable'; END; $$;
CREATE TRIGGER scenario_snapshots_immutable BEFORE UPDATE OR DELETE ON scenario_decision_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_snapshot_changes();

CREATE FUNCTION validate_decision_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision_family bigint; revision_status text; node_revision bigint; node_kind text;
BEGIN
  SELECT family_id,status INTO revision_family,revision_status FROM scenario_family_revisions WHERE id=NEW.revision_id AND user_id=NEW.user_id;
  SELECT revision_id,kind INTO node_revision,node_kind FROM scenario_nodes WHERE id=NEW.chosen_node_id AND user_id=NEW.user_id;
  IF revision_family IS DISTINCT FROM NEW.family_id OR node_revision IS DISTINCT FROM NEW.revision_id OR node_kind IS DISTINCT FROM 'decision' THEN
    RAISE EXCEPTION 'decision snapshot resources must belong to the same family revision';
  END IF;
  IF revision_status<>'decided' THEN RAISE EXCEPTION 'decision snapshot requires a decided revision'; END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER scenario_snapshots_validate AFTER INSERT ON scenario_decision_snapshots DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_decision_snapshot();
