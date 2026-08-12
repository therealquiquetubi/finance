CREATE TABLE projection_profiles (
  user_id bigint PRIMARY KEY REFERENCES users(id),
  default_income_account_id bigint,
  default_expense_account_id bigint,
  default_goal_account_id bigint,
  income_growth_basis_points integer NOT NULL DEFAULT 0,
  expense_growth_basis_points integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projection_profiles_growth_valid CHECK (
    income_growth_basis_points BETWEEN -10000 AND 100000 AND
    expense_growth_basis_points BETWEEN -10000 AND 100000),
  CONSTRAINT projection_profile_income_fk FOREIGN KEY (user_id,default_income_account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT projection_profile_expense_fk FOREIGN KEY (user_id,default_expense_account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT projection_profile_goal_fk FOREIGN KEY (user_id,default_goal_account_id) REFERENCES accounts(user_id,id)
);

CREATE TABLE project_projection_settings (
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint PRIMARY KEY,
  default_account_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_projection_project_fk FOREIGN KEY (user_id,project_id) REFERENCES projects(user_id,id),
  CONSTRAINT project_projection_account_fk FOREIGN KEY (user_id,default_account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT project_projection_user_project_unique UNIQUE (user_id,project_id)
);

CREATE TABLE project_cost_projection_settings (
  user_id bigint NOT NULL REFERENCES users(id),
  cost_item_id bigint PRIMARY KEY,
  classification text NOT NULL,
  category_id bigint,
  account_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_cost_projection_kind_valid CHECK (classification IN ('budget_covered','separate','excluded')),
  CONSTRAINT project_cost_projection_shape CHECK (
    (classification='budget_covered' AND category_id IS NOT NULL AND account_id IS NULL) OR
    (classification='separate' AND category_id IS NULL) OR
    (classification='excluded' AND category_id IS NULL AND account_id IS NULL)),
  CONSTRAINT project_cost_projection_item_fk FOREIGN KEY (user_id,cost_item_id) REFERENCES project_cost_items(user_id,id),
  CONSTRAINT project_cost_projection_category_fk FOREIGN KEY (user_id,category_id) REFERENCES categories(user_id,id),
  CONSTRAINT project_cost_projection_account_fk FOREIGN KEY (user_id,account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT project_cost_projection_user_item_unique UNIQUE (user_id,cost_item_id)
);

ALTER TABLE mortgage_rule_versions ADD CONSTRAINT mortgage_rule_versions_user_id_id_unique UNIQUE (user_id,id);
ALTER TABLE mortgage_scenario_components ADD CONSTRAINT mortgage_scenario_components_user_id_id_unique UNIQUE (user_id,id);

CREATE TABLE mortgage_rule_projection_sources (
  user_id bigint NOT NULL REFERENCES users(id),
  rule_version_id bigint PRIMARY KEY,
  cash_source text NOT NULL,
  account_id bigint,
  scheduled_series_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_rule_projection_source_valid CHECK (cash_source IN
    ('tracked_account','scheduled_series','payroll_withheld','employer_funded','liability_only')),
  CONSTRAINT mortgage_rule_projection_source_shape CHECK (
    (cash_source='tracked_account' AND account_id IS NOT NULL AND scheduled_series_id IS NULL) OR
    (cash_source='scheduled_series' AND scheduled_series_id IS NOT NULL AND account_id IS NULL) OR
    (cash_source IN ('payroll_withheld','employer_funded','liability_only') AND account_id IS NULL AND scheduled_series_id IS NULL)),
  CONSTRAINT mortgage_rule_projection_version_fk FOREIGN KEY (user_id,rule_version_id) REFERENCES mortgage_rule_versions(user_id,id),
  CONSTRAINT mortgage_rule_projection_account_fk FOREIGN KEY (user_id,account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT mortgage_rule_projection_series_fk FOREIGN KEY (user_id,scheduled_series_id) REFERENCES scheduled_transaction_series(user_id,id),
  CONSTRAINT mortgage_rule_projection_user_version_unique UNIQUE (user_id,rule_version_id)
);

CREATE TABLE mortgage_component_projection_sources (
  user_id bigint NOT NULL REFERENCES users(id),
  component_id bigint PRIMARY KEY,
  cash_source text NOT NULL,
  account_id bigint,
  scheduled_series_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_component_projection_source_valid CHECK (cash_source IN
    ('tracked_account','scheduled_series','payroll_withheld','employer_funded','liability_only')),
  CONSTRAINT mortgage_component_projection_source_shape CHECK (
    (cash_source='tracked_account' AND account_id IS NOT NULL AND scheduled_series_id IS NULL) OR
    (cash_source='scheduled_series' AND scheduled_series_id IS NOT NULL AND account_id IS NULL) OR
    (cash_source IN ('payroll_withheld','employer_funded','liability_only') AND account_id IS NULL AND scheduled_series_id IS NULL)),
  CONSTRAINT mortgage_component_projection_component_fk FOREIGN KEY (user_id,component_id) REFERENCES mortgage_scenario_components(user_id,id) ON DELETE CASCADE,
  CONSTRAINT mortgage_component_projection_account_fk FOREIGN KEY (user_id,account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT mortgage_component_projection_series_fk FOREIGN KEY (user_id,scheduled_series_id) REFERENCES scheduled_transaction_series(user_id,id),
  CONSTRAINT mortgage_component_projection_user_component_unique UNIQUE (user_id,component_id)
);

CREATE FUNCTION validate_projection_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM accounts WHERE id IN (NEW.default_income_account_id,NEW.default_expense_account_id,NEW.default_goal_account_id)
      AND (archived_at IS NOT NULL OR (id=NEW.default_goal_account_id AND type NOT IN ('checking','savings','cash')))
  ) THEN RAISE EXCEPTION 'projection defaults require active accounts and a liquid goal account'; END IF;
  RETURN NEW;
END; $$;
CREATE FUNCTION validate_project_cost_projection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.category_id IS NOT NULL AND
    (SELECT kind FROM categories WHERE id=NEW.category_id)<>'expense' THEN
    RAISE EXCEPTION 'budget-covered project costs require an expense category';
  END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER projection_profiles_validate AFTER INSERT OR UPDATE ON projection_profiles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_projection_profile();
CREATE CONSTRAINT TRIGGER project_cost_projection_validate AFTER INSERT OR UPDATE ON project_cost_projection_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_cost_projection();
