CREATE TABLE projection_scenarios (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  name text NOT NULL,
  notes text,
  income_growth_basis_points integer,
  expense_growth_basis_points integer,
  is_active boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projection_scenarios_user_id_id_unique UNIQUE (user_id,id),
  CONSTRAINT projection_scenarios_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name=btrim(name)),
  CONSTRAINT projection_scenarios_notes_valid CHECK (notes IS NULL OR length(notes)<=4000),
  CONSTRAINT projection_scenarios_growth_valid CHECK (
    (income_growth_basis_points IS NULL OR income_growth_basis_points BETWEEN -10000 AND 100000) AND
    (expense_growth_basis_points IS NULL OR expense_growth_basis_points BETWEEN -10000 AND 100000))
);
CREATE UNIQUE INDEX projection_scenario_name_unique ON projection_scenarios(user_id,lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX projection_scenario_active_unique ON projection_scenarios(user_id) WHERE is_active AND archived_at IS NULL;

CREATE TABLE projection_scenario_adjustments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  scenario_id bigint NOT NULL,
  kind text NOT NULL,
  mode text,
  label text,
  effective_from date NOT NULL,
  effective_through date,
  amount_minor bigint,
  inside_budget boolean NOT NULL DEFAULT false,
  category_id bigint,
  scheduled_series_id bigint,
  goal_id bigint,
  cost_item_id bigint,
  mortgage_id bigint,
  mortgage_scenario_id bigint,
  account_id bigint,
  destination_account_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projection_adjustments_kind_valid CHECK (kind IN
    ('budget','scheduled','goal','project_cost','mortgage_strategy','income','expense','transfer','goal_allocation','mortgage_payment')),
  CONSTRAINT projection_adjustments_dates_valid CHECK (effective_through IS NULL OR effective_through>=effective_from),
  CONSTRAINT projection_adjustments_amount_valid CHECK (amount_minor IS NULL OR amount_minor>=0),
  CONSTRAINT projection_adjustments_label_valid CHECK (label IS NULL OR length(label)<=200),
  CONSTRAINT projection_adjustments_scenario_fk FOREIGN KEY (user_id,scenario_id) REFERENCES projection_scenarios(user_id,id) ON DELETE CASCADE,
  CONSTRAINT projection_adjustments_category_fk FOREIGN KEY (user_id,category_id) REFERENCES categories(user_id,id),
  CONSTRAINT projection_adjustments_series_fk FOREIGN KEY (user_id,scheduled_series_id) REFERENCES scheduled_transaction_series(user_id,id),
  CONSTRAINT projection_adjustments_goal_fk FOREIGN KEY (user_id,goal_id) REFERENCES financial_goals(user_id,id),
  CONSTRAINT projection_adjustments_cost_fk FOREIGN KEY (user_id,cost_item_id) REFERENCES project_cost_items(user_id,id),
  CONSTRAINT projection_adjustments_mortgage_fk FOREIGN KEY (user_id,mortgage_id) REFERENCES mortgages(user_id,id),
  CONSTRAINT projection_adjustments_mortgage_scenario_fk FOREIGN KEY (user_id,mortgage_scenario_id) REFERENCES mortgage_scenarios(user_id,id),
  CONSTRAINT projection_adjustments_account_fk FOREIGN KEY (user_id,account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT projection_adjustments_destination_fk FOREIGN KEY (user_id,destination_account_id) REFERENCES accounts(user_id,id)
);
CREATE INDEX projection_adjustments_scenario_idx ON projection_scenario_adjustments(scenario_id,kind,effective_from,id);

CREATE FUNCTION validate_projection_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind='budget' AND NOT (NEW.category_id IS NOT NULL AND NEW.amount_minor IS NOT NULL AND NEW.mode='replace') THEN
    RAISE EXCEPTION 'budget adjustment requires a category and replacement amount';
  ELSIF NEW.kind='scheduled' AND NOT (NEW.scheduled_series_id IS NOT NULL AND NEW.mode IN ('exclude','replace') AND
    (NEW.mode='exclude' OR NEW.amount_minor IS NOT NULL)) THEN
    RAISE EXCEPTION 'scheduled adjustment has an invalid shape';
  ELSIF NEW.kind='goal' AND NOT (NEW.goal_id IS NOT NULL AND NEW.amount_minor IS NOT NULL) THEN
    RAISE EXCEPTION 'goal adjustment requires a goal and monthly amount';
  ELSIF NEW.kind='project_cost' AND NOT (NEW.cost_item_id IS NOT NULL AND NEW.mode IN ('budget_covered','separate','excluded')) THEN
    RAISE EXCEPTION 'project adjustment has an invalid shape';
  ELSIF NEW.kind='mortgage_strategy' AND NOT (NEW.mortgage_id IS NOT NULL AND NEW.mode IN ('active','contractual','saved') AND
    (NEW.mode<>'saved' OR NEW.mortgage_scenario_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'mortgage strategy adjustment has an invalid shape';
  ELSIF NEW.kind IN ('income','expense') AND NOT (NEW.amount_minor>0 AND NEW.account_id IS NOT NULL AND NEW.category_id IS NOT NULL) THEN
    RAISE EXCEPTION 'income and expense events require amount, account, and category';
  ELSIF NEW.kind='transfer' AND NOT (NEW.amount_minor>0 AND NEW.account_id IS NOT NULL AND NEW.destination_account_id IS NOT NULL AND NEW.account_id<>NEW.destination_account_id) THEN
    RAISE EXCEPTION 'transfer event requires distinct accounts';
  ELSIF NEW.kind='goal_allocation' AND NOT (NEW.amount_minor>0 AND NEW.account_id IS NOT NULL AND NEW.goal_id IS NOT NULL) THEN
    RAISE EXCEPTION 'goal allocation requires a goal and account';
  ELSIF NEW.kind='mortgage_payment' AND NOT (NEW.amount_minor>0 AND NEW.mortgage_id IS NOT NULL AND NEW.mode IN ('tracked_account','payroll_withheld','employer_funded') AND
    (NEW.mode<>'tracked_account' OR NEW.account_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'mortgage payment has an invalid shape';
  END IF;
  IF NEW.kind='scheduled' AND NEW.mode='replace' AND NEW.amount_minor<=0 THEN
    RAISE EXCEPTION 'scheduled replacement amount must be positive';
  END IF;
  IF NEW.kind IN ('income','expense') AND (SELECT kind FROM categories WHERE id=NEW.category_id)<>NEW.kind THEN
    RAISE EXCEPTION 'scenario category kind does not match the event';
  END IF;
  IF EXISTS(SELECT 1 FROM accounts WHERE id IN(NEW.account_id,NEW.destination_account_id) AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'scenario events require active accounts';
  END IF;
  IF NEW.kind='mortgage_strategy' AND NEW.mode='saved' AND
    (SELECT mortgage_id FROM mortgage_scenarios WHERE id=NEW.mortgage_scenario_id)<>NEW.mortgage_id THEN
    RAISE EXCEPTION 'saved strategy belongs to another mortgage';
  END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER projection_adjustments_validate AFTER INSERT OR UPDATE ON projection_scenario_adjustments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_projection_adjustment();
