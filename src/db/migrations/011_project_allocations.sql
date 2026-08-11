CREATE TABLE project_expense_allocation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  root_transaction_id bigint NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_expense_event_note_valid CHECK (note IS NULL OR length(note) <= 2000),
  CONSTRAINT project_expense_event_project_fk FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id),
  CONSTRAINT project_expense_event_transaction_fk FOREIGN KEY (user_id, root_transaction_id) REFERENCES transactions(user_id, id),
  CONSTRAINT project_expense_event_user_id_id_unique UNIQUE (user_id, id)
);
CREATE TABLE project_expense_allocation_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  event_id bigint NOT NULL,
  cost_item_id bigint,
  amount_minor bigint NOT NULL,
  CONSTRAINT project_expense_entry_nonzero CHECK (amount_minor <> 0),
  CONSTRAINT project_expense_entry_event_fk FOREIGN KEY (user_id, event_id)
    REFERENCES project_expense_allocation_events(user_id, id),
  CONSTRAINT project_expense_entry_item_fk FOREIGN KEY (user_id, cost_item_id)
    REFERENCES project_cost_items(user_id, id)
);
CREATE UNIQUE INDEX project_expense_entry_target_unique
  ON project_expense_allocation_entries (event_id, COALESCE(cost_item_id, 0));
CREATE INDEX project_expense_root_idx ON project_expense_allocation_events (root_transaction_id, project_id, id);

CREATE TABLE project_scheduled_allocation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  series_id bigint NOT NULL,
  occurrence_date date NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_scheduled_event_note_valid CHECK (note IS NULL OR length(note) <= 2000),
  CONSTRAINT project_scheduled_event_project_fk FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id),
  CONSTRAINT project_scheduled_event_series_fk FOREIGN KEY (user_id, series_id)
    REFERENCES scheduled_transaction_series(user_id, id),
  CONSTRAINT project_scheduled_event_user_id_id_unique UNIQUE (user_id, id)
);
CREATE TABLE project_scheduled_allocation_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  event_id bigint NOT NULL,
  cost_item_id bigint,
  amount_minor bigint NOT NULL,
  CONSTRAINT project_scheduled_entry_nonzero CHECK (amount_minor <> 0),
  CONSTRAINT project_scheduled_entry_event_fk FOREIGN KEY (user_id, event_id)
    REFERENCES project_scheduled_allocation_events(user_id, id),
  CONSTRAINT project_scheduled_entry_item_fk FOREIGN KEY (user_id, cost_item_id)
    REFERENCES project_cost_items(user_id, id)
);
CREATE UNIQUE INDEX project_scheduled_entry_target_unique
  ON project_scheduled_allocation_entries (event_id, COALESCE(cost_item_id, 0));
CREATE INDEX project_scheduled_occurrence_idx
  ON project_scheduled_allocation_events (series_id, occurrence_date, project_id, id);

CREATE TABLE project_fund_draws (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  project_id bigint NOT NULL,
  fund_event_id bigint NOT NULL UNIQUE,
  expense_root_transaction_id bigint NOT NULL,
  payment_transaction_id bigint NOT NULL,
  amount_minor bigint NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_fund_draw_amount_positive CHECK (amount_minor > 0),
  CONSTRAINT project_fund_draw_note_valid CHECK (note IS NULL OR length(note) <= 2000),
  CONSTRAINT project_fund_draw_project_fk FOREIGN KEY (user_id, project_id) REFERENCES projects(user_id, id),
  CONSTRAINT project_fund_draw_event_fk FOREIGN KEY (user_id, fund_event_id)
    REFERENCES fund_allocation_events(user_id, id),
  CONSTRAINT project_fund_draw_expense_fk FOREIGN KEY (user_id, expense_root_transaction_id)
    REFERENCES transactions(user_id, id),
  CONSTRAINT project_fund_draw_payment_fk FOREIGN KEY (user_id, payment_transaction_id)
    REFERENCES transactions(user_id, id)
);
CREATE INDEX project_fund_draw_project_idx ON project_fund_draws (project_id, expense_root_transaction_id, id);

CREATE TRIGGER project_expense_events_immutable BEFORE UPDATE OR DELETE ON project_expense_allocation_events
  FOR EACH ROW EXECUTE FUNCTION prevent_project_history_mutation();
CREATE TRIGGER project_expense_entries_immutable BEFORE UPDATE OR DELETE ON project_expense_allocation_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_project_history_mutation();
CREATE TRIGGER project_scheduled_events_immutable BEFORE UPDATE OR DELETE ON project_scheduled_allocation_events
  FOR EACH ROW EXECUTE FUNCTION prevent_project_history_mutation();
CREATE TRIGGER project_scheduled_entries_immutable BEFORE UPDATE OR DELETE ON project_scheduled_allocation_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_project_history_mutation();
CREATE TRIGGER project_fund_draws_immutable BEFORE UPDATE OR DELETE ON project_fund_draws
  FOR EACH ROW EXECUTE FUNCTION prevent_project_history_mutation();

CREATE FUNCTION validate_project_expense_event() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE event_value bigint; event_row project_expense_allocation_events%ROWTYPE;
  positive_count integer; effective_kind text; effective_amount bigint; effective_reversal bigint; root_parent bigint;
BEGIN
  IF TG_TABLE_NAME = 'project_expense_allocation_events' THEN event_value := NEW.id;
  ELSE event_value := NEW.event_id; END IF;
  SELECT * INTO event_row FROM project_expense_allocation_events WHERE id = event_value;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT replacement_for_transaction_id INTO root_parent FROM transactions WHERE id = event_row.root_transaction_id;
  IF root_parent IS NOT NULL THEN RAISE EXCEPTION 'project expense allocation must use the transaction root'; END IF;
  IF EXISTS (SELECT 1 FROM project_expense_allocation_entries entry
    LEFT JOIN project_cost_items item ON item.id = entry.cost_item_id
    WHERE entry.event_id = event_value AND entry.cost_item_id IS NOT NULL
      AND (item.project_id <> event_row.project_id OR item.user_id <> event_row.user_id)) THEN
    RAISE EXCEPTION 'project expense item belongs to another project';
  END IF;
  IF EXISTS (SELECT 1 FROM (
    SELECT event.project_id, event.root_transaction_id, entry.cost_item_id,
      sum(entry.amount_minor) AS amount_minor
    FROM project_expense_allocation_events event JOIN project_expense_allocation_entries entry ON entry.event_id = event.id
    WHERE event.user_id = event_row.user_id GROUP BY event.project_id, event.root_transaction_id, entry.cost_item_id
  ) balance WHERE amount_minor < 0) THEN RAISE EXCEPTION 'project expense allocation cannot become negative'; END IF;
  SELECT count(*) FILTER (WHERE amount_minor > 0) INTO positive_count
    FROM project_expense_allocation_entries WHERE event_id = event_value;
  IF positive_count > 0 THEN
    WITH RECURSIVE chain AS (
      SELECT transaction.id, transaction.kind, 0 AS depth FROM transactions transaction
      WHERE transaction.id = event_row.root_transaction_id
      UNION ALL SELECT replacement.id, replacement.kind, chain.depth + 1 FROM chain
      JOIN transactions replacement ON replacement.replacement_for_transaction_id = chain.id
    ) SELECT chain.kind,
      (SELECT max(abs(entry.amount_minor)) FROM ledger_entries entry WHERE entry.transaction_id = chain.id),
      (SELECT id FROM transactions reversal WHERE reversal.reversal_of_transaction_id = chain.id)
      INTO effective_kind, effective_amount, effective_reversal FROM chain ORDER BY depth DESC LIMIT 1;
    IF effective_kind <> 'expense' OR effective_reversal IS NOT NULL OR
      (SELECT COALESCE(sum(entry.amount_minor), 0) FROM project_expense_allocation_events event
       JOIN project_expense_allocation_entries entry ON entry.event_id = event.id
       WHERE event.user_id = event_row.user_id AND event.root_transaction_id = event_row.root_transaction_id) > effective_amount THEN
      RAISE EXCEPTION 'project allocations exceed the effective expense';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER project_expense_events_validate AFTER INSERT ON project_expense_allocation_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_expense_event();
CREATE CONSTRAINT TRIGGER project_expense_entries_validate AFTER INSERT ON project_expense_allocation_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_expense_event();

CREATE FUNCTION validate_project_scheduled_event() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE event_value bigint; event_row project_scheduled_allocation_events%ROWTYPE;
  positive_count integer; scheduled_kind text; scheduled_amount bigint;
BEGIN
  IF TG_TABLE_NAME = 'project_scheduled_allocation_events' THEN event_value := NEW.id;
  ELSE event_value := NEW.event_id; END IF;
  SELECT * INTO event_row FROM project_scheduled_allocation_events WHERE id = event_value;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM project_scheduled_allocation_entries entry
    LEFT JOIN project_cost_items item ON item.id = entry.cost_item_id
    WHERE entry.event_id = event_value AND entry.cost_item_id IS NOT NULL
      AND (item.project_id <> event_row.project_id OR item.user_id <> event_row.user_id)) THEN
    RAISE EXCEPTION 'scheduled allocation item belongs to another project';
  END IF;
  IF EXISTS (SELECT 1 FROM (
    SELECT event.project_id, event.series_id, event.occurrence_date, entry.cost_item_id,
      sum(entry.amount_minor) AS amount_minor
    FROM project_scheduled_allocation_events event JOIN project_scheduled_allocation_entries entry ON entry.event_id = event.id
    WHERE event.user_id = event_row.user_id GROUP BY event.project_id, event.series_id, event.occurrence_date, entry.cost_item_id
  ) balance WHERE amount_minor < 0) THEN RAISE EXCEPTION 'scheduled allocation cannot become negative'; END IF;
  SELECT count(*) FILTER (WHERE amount_minor > 0) INTO positive_count
    FROM project_scheduled_allocation_entries WHERE event_id = event_value;
  IF positive_count > 0 THEN
    SELECT version.kind, version.amount_minor INTO scheduled_kind, scheduled_amount
      FROM scheduled_transaction_versions version WHERE version.series_id = event_row.series_id
        AND version.effective_from <= event_row.occurrence_date
      ORDER BY version.effective_from DESC, version.id DESC LIMIT 1;
    IF scheduled_kind <> 'expense' OR
      (SELECT COALESCE(sum(entry.amount_minor), 0) FROM project_scheduled_allocation_events event
       JOIN project_scheduled_allocation_entries entry ON entry.event_id = event.id
       WHERE event.user_id = event_row.user_id AND event.series_id = event_row.series_id
         AND event.occurrence_date = event_row.occurrence_date) > scheduled_amount THEN
      RAISE EXCEPTION 'project allocations exceed the scheduled expense';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER project_scheduled_events_validate AFTER INSERT ON project_scheduled_allocation_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_scheduled_event();
CREATE CONSTRAINT TRIGGER project_scheduled_entries_validate AFTER INSERT ON project_scheduled_allocation_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_scheduled_event();

CREATE FUNCTION validate_project_draw() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE project_row projects%ROWTYPE; event_kind text; event_amount bigint; event_account bigint;
  payment_kind text; payment_outflow bigint; actual_amount numeric; drawn_amount numeric;
BEGIN
  SELECT * INTO project_row FROM projects WHERE id = NEW.project_id AND user_id = NEW.user_id;
  SELECT event.kind, -entry.amount_minor, entry.account_id INTO event_kind, event_amount, event_account
    FROM fund_allocation_events event JOIN fund_allocation_entries entry ON entry.event_id = event.id
    WHERE event.id = NEW.fund_event_id AND entry.fund_id = project_row.fund_id;
  SELECT transaction.kind, max(-entry.amount_minor) FILTER (WHERE entry.amount_minor < 0 AND account.id = event_account)
    INTO payment_kind, payment_outflow FROM transactions transaction
    JOIN ledger_entries entry ON entry.transaction_id = transaction.id
    LEFT JOIN accounts account ON account.ledger_account_id = entry.ledger_account_id
    WHERE transaction.id = NEW.payment_transaction_id GROUP BY transaction.kind;
  SELECT COALESCE(sum(entry.amount_minor), 0) INTO actual_amount
    FROM project_expense_allocation_events event JOIN project_expense_allocation_entries entry ON entry.event_id = event.id
    WHERE event.project_id = NEW.project_id AND event.root_transaction_id = NEW.expense_root_transaction_id;
  SELECT COALESCE(sum(amount_minor), 0) INTO drawn_amount FROM project_fund_draws
    WHERE project_id = NEW.project_id AND expense_root_transaction_id = NEW.expense_root_transaction_id;
  IF event_kind <> 'release' OR event_amount <> NEW.amount_minor OR payment_kind NOT IN ('expense','transfer') OR
     payment_outflow IS NULL OR payment_outflow < NEW.amount_minor OR drawn_amount > actual_amount THEN
    RAISE EXCEPTION 'invalid project fund draw';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER project_fund_draws_validate AFTER INSERT ON project_fund_draws
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_draw();
