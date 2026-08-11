CREATE TABLE budgets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  budget_month date NOT NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budgets_month_first_day CHECK (budget_month = date_trunc('month', budget_month)::date),
  CONSTRAINT budgets_notes_valid CHECK (notes IS NULL OR length(notes) <= 2000),
  CONSTRAINT budgets_user_month_unique UNIQUE (user_id, budget_month),
  CONSTRAINT budgets_user_id_id_unique UNIQUE (user_id, id)
);

CREATE TABLE budget_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  budget_id bigint NOT NULL,
  category_id bigint NOT NULL,
  planned_minor bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_items_positive CHECK (planned_minor > 0),
  CONSTRAINT budget_items_budget_fk FOREIGN KEY (user_id, budget_id)
    REFERENCES budgets(user_id, id) ON DELETE CASCADE,
  CONSTRAINT budget_items_category_fk FOREIGN KEY (user_id, category_id)
    REFERENCES categories(user_id, id),
  CONSTRAINT budget_items_budget_category_unique UNIQUE (budget_id, category_id)
);

CREATE INDEX budget_items_user_category_idx ON budget_items (user_id, category_id);

CREATE FUNCTION touch_budget_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE budgets SET updated_at = now() WHERE id = COALESCE(NEW.budget_id, OLD.budget_id);
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER budget_items_touch_budget
  AFTER INSERT OR UPDATE OR DELETE ON budget_items
  FOR EACH ROW EXECUTE FUNCTION touch_budget_updated_at();
