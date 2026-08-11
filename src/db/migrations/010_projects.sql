CREATE TABLE projects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  fund_id bigint NOT NULL,
  owns_fund boolean NOT NULL,
  name text NOT NULL,
  description text,
  notes text,
  status text NOT NULL DEFAULT 'planning',
  start_date date,
  target_completion_date date,
  actual_completion_date date,
  activated_at timestamptz,
  original_budget_minor bigint,
  funding_target_override_minor bigint,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
  CONSTRAINT projects_text_valid CHECK ((description IS NULL OR length(description) <= 2000) AND
    (notes IS NULL OR length(notes) <= 10000)),
  CONSTRAINT projects_status_valid CHECK (status IN ('planning','active','paused','completed','canceled','archived')),
  CONSTRAINT projects_budget_valid CHECK (original_budget_minor IS NULL OR original_budget_minor >= 0),
  CONSTRAINT projects_funding_target_valid CHECK (funding_target_override_minor IS NULL OR funding_target_override_minor >= 0),
  CONSTRAINT projects_activation_shape CHECK ((activated_at IS NULL AND original_budget_minor IS NULL) OR
    (activated_at IS NOT NULL AND original_budget_minor IS NOT NULL)),
  CONSTRAINT projects_user_fund_fk FOREIGN KEY (user_id, fund_id) REFERENCES funds(user_id, id),
  CONSTRAINT projects_user_id_id_unique UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX projects_active_name_unique ON projects (user_id, lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX projects_active_fund_unique ON projects (fund_id) WHERE archived_at IS NULL;
CREATE INDEX projects_user_status_idx ON projects (user_id, status, target_completion_date);

CREATE TABLE project_phases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  name text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'planned',
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_phases_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
  CONSTRAINT project_phases_description_valid CHECK (description IS NULL OR length(description) <= 2000),
  CONSTRAINT project_phases_status_valid CHECK (status IN ('planned','active','completed','canceled')),
  CONSTRAINT project_phases_project_fk FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id),
  CONSTRAINT project_phases_user_project_id_unique UNIQUE (user_id, project_id, id)
);
CREATE UNIQUE INDEX project_phases_active_name_unique ON project_phases (project_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE project_tasks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  phase_id bigint NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'not_started',
  weight integer NOT NULL DEFAULT 1,
  due_date date,
  notes text,
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_tasks_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND name = btrim(name)),
  CONSTRAINT project_tasks_status_valid CHECK (status IN ('not_started','in_progress','blocked','completed','canceled')),
  CONSTRAINT project_tasks_weight_valid CHECK (weight BETWEEN 1 AND 1000),
  CONSTRAINT project_tasks_notes_valid CHECK (notes IS NULL OR length(notes) <= 2000),
  CONSTRAINT project_tasks_phase_fk FOREIGN KEY (user_id, project_id, phase_id)
    REFERENCES project_phases(user_id, project_id, id),
  CONSTRAINT project_tasks_user_project_phase_id_unique UNIQUE (user_id, project_id, phase_id, id)
);
CREATE INDEX project_tasks_project_idx ON project_tasks (project_id, phase_id, status, sort_order, id);

CREATE TABLE project_cost_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  phase_id bigint NOT NULL,
  task_id bigint,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'planned',
  estimated_minor bigint,
  baseline_minor bigint,
  planned_date date,
  baseline_planned_date date,
  notes text,
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_cost_items_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 200 AND name = btrim(name)),
  CONSTRAINT project_cost_items_status_valid CHECK (status IN ('planned','committed','complete','canceled')),
  CONSTRAINT project_cost_items_amounts_valid CHECK ((estimated_minor IS NULL OR estimated_minor >= 0) AND
    (baseline_minor IS NULL OR baseline_minor >= 0)),
  CONSTRAINT project_cost_items_notes_valid CHECK (notes IS NULL OR length(notes) <= 2000),
  CONSTRAINT project_cost_items_phase_fk FOREIGN KEY (user_id, project_id, phase_id)
    REFERENCES project_phases(user_id, project_id, id),
  CONSTRAINT project_cost_items_task_fk FOREIGN KEY (user_id, project_id, phase_id, task_id)
    REFERENCES project_tasks(user_id, project_id, phase_id, id),
  CONSTRAINT project_cost_items_user_id_id_unique UNIQUE (user_id, id)
);
CREATE INDEX project_cost_items_project_idx ON project_cost_items (project_id, phase_id, status, sort_order, id);

CREATE TABLE project_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  status text NOT NULL,
  effective_date date NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_status_events_status_valid CHECK (status IN ('planning','active','paused','completed','canceled','archived')),
  CONSTRAINT project_status_events_note_valid CHECK (note IS NULL OR length(note) <= 2000),
  CONSTRAINT project_status_events_project_fk FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id)
);
CREATE INDEX project_status_events_project_idx ON project_status_events (project_id, id DESC);

CREATE FUNCTION prevent_project_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'project history is immutable'; END; $$;
CREATE TRIGGER project_status_events_immutable BEFORE UPDATE OR DELETE ON project_status_events
  FOR EACH ROW EXECUTE FUNCTION prevent_project_history_mutation();

CREATE FUNCTION protect_project_baseline() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.activated_at IS NOT NULL AND (NEW.activated_at IS DISTINCT FROM OLD.activated_at OR
     NEW.original_budget_minor IS DISTINCT FROM OLD.original_budget_minor) THEN
    RAISE EXCEPTION 'project baseline is immutable after activation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER projects_protect_baseline BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION protect_project_baseline();

CREATE FUNCTION protect_cost_item_baseline() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.baseline_minor IS NOT NULL AND (NEW.baseline_minor IS DISTINCT FROM OLD.baseline_minor OR
     NEW.baseline_planned_date IS DISTINCT FROM OLD.baseline_planned_date) THEN
    RAISE EXCEPTION 'cost item baseline is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_cost_items_protect_baseline BEFORE UPDATE ON project_cost_items
  FOR EACH ROW EXECUTE FUNCTION protect_cost_item_baseline();
