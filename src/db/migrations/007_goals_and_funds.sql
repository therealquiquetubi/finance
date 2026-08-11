CREATE TABLE funds (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  name text NOT NULL,
  description text,
  opened_on date NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT funds_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
  CONSTRAINT funds_description_valid CHECK (description IS NULL OR length(description) <= 2000),
  CONSTRAINT funds_user_id_id_unique UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX funds_active_name_unique ON funds (user_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE financial_goals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  fund_id bigint NOT NULL UNIQUE,
  target_minor bigint NOT NULL,
  target_date date,
  planned_monthly_minor bigint,
  priority text NOT NULL DEFAULT 'normal',
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goals_target_positive CHECK (target_minor > 0),
  CONSTRAINT goals_planned_positive CHECK (planned_monthly_minor IS NULL OR planned_monthly_minor > 0),
  CONSTRAINT goals_priority_valid CHECK (priority IN ('low', 'normal', 'high')),
  CONSTRAINT goals_status_valid CHECK (status IN ('active', 'paused', 'completed')),
  CONSTRAINT goals_user_fund_fk FOREIGN KEY (user_id, fund_id) REFERENCES funds(user_id, id),
  CONSTRAINT goals_user_id_id_unique UNIQUE (user_id, id)
);
CREATE INDEX goals_user_status_idx ON financial_goals (user_id, status, priority, target_date);

CREATE TABLE fund_allocation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  kind text NOT NULL,
  effective_date date NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fund_events_kind_valid CHECK (kind IN ('allocate', 'release', 'transfer', 'rebalance', 'income_allocation')),
  CONSTRAINT fund_events_note_valid CHECK (note IS NULL OR length(note) <= 2000),
  CONSTRAINT fund_events_user_id_id_unique UNIQUE (user_id, id)
);

CREATE TABLE fund_allocation_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  event_id bigint NOT NULL,
  fund_id bigint NOT NULL,
  account_id bigint NOT NULL,
  amount_minor bigint NOT NULL,
  CONSTRAINT fund_entries_nonzero CHECK (amount_minor <> 0),
  CONSTRAINT fund_entries_event_fk FOREIGN KEY (user_id, event_id) REFERENCES fund_allocation_events(user_id, id),
  CONSTRAINT fund_entries_fund_fk FOREIGN KEY (user_id, fund_id) REFERENCES funds(user_id, id),
  CONSTRAINT fund_entries_account_fk FOREIGN KEY (user_id, account_id) REFERENCES accounts(user_id, id),
  CONSTRAINT fund_entries_event_target_unique UNIQUE (event_id, fund_id, account_id)
);
CREATE INDEX fund_entries_fund_idx ON fund_allocation_entries (fund_id, account_id, event_id);
CREATE INDEX fund_entries_account_idx ON fund_allocation_entries (account_id, fund_id, event_id);

CREATE FUNCTION prevent_fund_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fund allocation history is immutable'; END; $$;
CREATE TRIGGER fund_events_immutable BEFORE UPDATE OR DELETE ON fund_allocation_events
  FOR EACH ROW EXECUTE FUNCTION prevent_fund_history_mutation();
CREATE TRIGGER fund_entries_immutable BEFORE UPDATE OR DELETE ON fund_allocation_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_fund_history_mutation();

CREATE FUNCTION validate_fund_event() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE event_row fund_allocation_events%ROWTYPE; entry_count integer; positive_count integer;
  negative_count integer; amount_total numeric; fund_count integer; account_count integer; invalid_count integer;
BEGIN
  IF TG_TABLE_NAME = 'fund_allocation_events' THEN
    SELECT * INTO event_row FROM fund_allocation_events WHERE id = COALESCE(NEW.id, OLD.id);
  ELSE
    SELECT * INTO event_row FROM fund_allocation_events WHERE id = COALESCE(NEW.event_id, OLD.event_id);
  END IF;
  IF NOT FOUND THEN RETURN COALESCE(NEW, OLD); END IF;
  SELECT count(*), count(*) FILTER (WHERE amount_minor > 0), count(*) FILTER (WHERE amount_minor < 0),
    COALESCE(sum(amount_minor::numeric), 0), count(DISTINCT fund_id), count(DISTINCT account_id)
  INTO entry_count, positive_count, negative_count, amount_total, fund_count, account_count
  FROM fund_allocation_entries WHERE event_id = event_row.id;
  IF (event_row.kind = 'allocate' AND NOT (entry_count = 1 AND positive_count = 1)) OR
     (event_row.kind = 'release' AND NOT (entry_count = 1 AND negative_count = 1)) OR
     (event_row.kind = 'transfer' AND NOT (entry_count = 2 AND fund_count = 2 AND account_count = 1 AND amount_total = 0)) OR
     (event_row.kind = 'rebalance' AND NOT (entry_count = 2 AND fund_count = 1 AND account_count = 2 AND amount_total = 0)) OR
     (event_row.kind = 'income_allocation' AND NOT (entry_count >= 1 AND positive_count = entry_count AND account_count = 1)) THEN
    RAISE EXCEPTION 'invalid fund allocation event shape';
  END IF;
  SELECT count(*) INTO invalid_count FROM fund_allocation_entries entry
    JOIN funds fund ON fund.id = entry.fund_id JOIN accounts account ON account.id = entry.account_id
    WHERE entry.event_id = event_row.id AND entry.amount_minor > 0
      AND (fund.archived_at IS NOT NULL OR account.archived_at IS NOT NULL OR account.type NOT IN ('checking','savings','cash'));
  IF invalid_count <> 0 THEN RAISE EXCEPTION 'positive allocations require active liquid accounts and funds'; END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT entry.fund_id, entry.account_id,
        sum(entry.amount_minor) OVER (PARTITION BY entry.fund_id, entry.account_id
          ORDER BY event.effective_date, event.id ROWS UNBOUNDED PRECEDING) AS running
      FROM fund_allocation_entries entry JOIN fund_allocation_events event ON event.id = entry.event_id
      WHERE entry.user_id = event_row.user_id
    ) timeline WHERE running < 0
  ) THEN RAISE EXCEPTION 'fund allocation timeline cannot become negative'; END IF;
  IF EXISTS (SELECT 1 FROM fund_allocation_entries entry JOIN funds fund ON fund.id = entry.fund_id
    WHERE entry.event_id = event_row.id AND event_row.effective_date < fund.opened_on) THEN
    RAISE EXCEPTION 'fund movement cannot predate fund opening';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE CONSTRAINT TRIGGER fund_events_validate AFTER INSERT ON fund_allocation_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_fund_event();
CREATE CONSTRAINT TRIGGER fund_entries_validate AFTER INSERT ON fund_allocation_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_fund_event();
