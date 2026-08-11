CREATE TABLE scheduled_transaction_series (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  series_type text NOT NULL,
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_series_type_valid CHECK (series_type IN ('one_time', 'recurring')),
  CONSTRAINT scheduled_series_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
  CONSTRAINT scheduled_series_end_valid CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT scheduled_series_user_id_id_unique UNIQUE (user_id, id)
);

CREATE INDEX scheduled_series_user_idx ON scheduled_transaction_series (user_id, start_date, id);

CREATE TABLE scheduled_transaction_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  series_id bigint NOT NULL,
  effective_from date NOT NULL,
  kind text NOT NULL,
  cadence text NOT NULL,
  amount_minor bigint NOT NULL,
  description text NOT NULL,
  notes text,
  account_id bigint,
  destination_account_id bigint,
  day_one smallint,
  day_two smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_versions_kind_valid CHECK (kind IN ('income', 'expense', 'transfer')),
  CONSTRAINT scheduled_versions_cadence_valid CHECK (cadence IN ('one_time', 'weekly', 'biweekly', 'twice_monthly', 'monthly', 'yearly')),
  CONSTRAINT scheduled_versions_amount_positive CHECK (amount_minor > 0),
  CONSTRAINT scheduled_versions_description_valid CHECK (length(btrim(description)) BETWEEN 1 AND 200 AND description = btrim(description)),
  CONSTRAINT scheduled_versions_notes_valid CHECK (notes IS NULL OR length(notes) <= 2000),
  CONSTRAINT scheduled_versions_days_valid CHECK (
    (cadence = 'monthly' AND day_one BETWEEN 1 AND 32 AND day_two IS NULL) OR
    (cadence = 'twice_monthly' AND day_one BETWEEN 1 AND 32 AND day_two BETWEEN 1 AND 32 AND day_one <> day_two) OR
    (cadence NOT IN ('monthly', 'twice_monthly') AND day_one IS NULL AND day_two IS NULL)
  ),
  CONSTRAINT scheduled_versions_accounts_shape CHECK (
    (kind IN ('income', 'expense') AND account_id IS NOT NULL AND destination_account_id IS NULL) OR
    (kind = 'transfer' AND account_id IS NOT NULL AND destination_account_id IS NOT NULL AND account_id <> destination_account_id)
  ),
  CONSTRAINT scheduled_versions_series_fk FOREIGN KEY (user_id, series_id)
    REFERENCES scheduled_transaction_series(user_id, id),
  CONSTRAINT scheduled_versions_account_fk FOREIGN KEY (user_id, account_id)
    REFERENCES accounts(user_id, id),
  CONSTRAINT scheduled_versions_destination_fk FOREIGN KEY (user_id, destination_account_id)
    REFERENCES accounts(user_id, id),
  CONSTRAINT scheduled_versions_user_id_id_unique UNIQUE (user_id, id)
);

CREATE INDEX scheduled_versions_series_effective_idx
  ON scheduled_transaction_versions (series_id, effective_from, id);

CREATE TABLE scheduled_transaction_splits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  version_id bigint NOT NULL,
  category_id bigint NOT NULL,
  amount_minor bigint NOT NULL,
  CONSTRAINT scheduled_splits_positive CHECK (amount_minor > 0),
  CONSTRAINT scheduled_splits_version_fk FOREIGN KEY (user_id, version_id)
    REFERENCES scheduled_transaction_versions(user_id, id) ON DELETE CASCADE,
  CONSTRAINT scheduled_splits_category_fk FOREIGN KEY (user_id, category_id)
    REFERENCES categories(user_id, id),
  CONSTRAINT scheduled_splits_version_category_unique UNIQUE (version_id, category_id)
);

CREATE TABLE scheduled_occurrence_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  series_id bigint NOT NULL,
  occurrence_date date NOT NULL,
  action text NOT NULL,
  transaction_id bigint,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_actions_action_valid CHECK (action IN ('posted', 'matched', 'skipped', 'reopened')),
  CONSTRAINT scheduled_actions_shape CHECK (
    (action IN ('posted', 'matched') AND transaction_id IS NOT NULL) OR
    (action IN ('skipped', 'reopened') AND transaction_id IS NULL)
  ),
  CONSTRAINT scheduled_actions_note_valid CHECK (note IS NULL OR length(note) <= 2000),
  CONSTRAINT scheduled_actions_series_fk FOREIGN KEY (user_id, series_id)
    REFERENCES scheduled_transaction_series(user_id, id),
  CONSTRAINT scheduled_actions_transaction_fk FOREIGN KEY (user_id, transaction_id)
    REFERENCES transactions(user_id, id)
);

CREATE INDEX scheduled_actions_occurrence_idx
  ON scheduled_occurrence_actions (series_id, occurrence_date, id DESC);
CREATE UNIQUE INDEX scheduled_actions_transaction_unique
  ON scheduled_occurrence_actions (transaction_id) WHERE transaction_id IS NOT NULL;

CREATE FUNCTION validate_scheduled_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  version_row scheduled_transaction_versions%ROWTYPE;
  series_row scheduled_transaction_series%ROWTYPE;
  split_total bigint;
  split_count integer;
  invalid_categories integer;
BEGIN
  IF TG_TABLE_NAME = 'scheduled_transaction_versions' THEN
    SELECT * INTO version_row FROM scheduled_transaction_versions WHERE id = COALESCE(NEW.id, OLD.id);
  ELSE
    SELECT * INTO version_row FROM scheduled_transaction_versions WHERE id = COALESCE(NEW.version_id, OLD.version_id);
  END IF;
  IF NOT FOUND THEN RETURN COALESCE(NEW, OLD); END IF;
  SELECT * INTO series_row FROM scheduled_transaction_series WHERE id = version_row.series_id;
  IF version_row.effective_from < series_row.start_date THEN
    RAISE EXCEPTION 'version cannot take effect before series start';
  END IF;
  IF (series_row.series_type = 'one_time') <> (version_row.cadence = 'one_time') THEN
    RAISE EXCEPTION 'series type and cadence do not match';
  END IF;
  IF EXISTS (SELECT 1 FROM accounts WHERE id IN (version_row.account_id, version_row.destination_account_id) AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'scheduled accounts must be active';
  END IF;
  SELECT COALESCE(sum(amount_minor), 0), count(*) INTO split_total, split_count
    FROM scheduled_transaction_splits WHERE version_id = version_row.id;
  IF version_row.kind IN ('income', 'expense') AND (split_count = 0 OR split_total <> version_row.amount_minor) THEN
    RAISE EXCEPTION 'scheduled category splits must equal total amount';
  END IF;
  IF version_row.kind = 'transfer' AND split_count <> 0 THEN
    RAISE EXCEPTION 'scheduled transfers cannot have category splits';
  END IF;
  SELECT count(*) INTO invalid_categories
    FROM scheduled_transaction_splits split
    JOIN categories category ON category.id = split.category_id
    WHERE split.version_id = version_row.id AND (category.kind <> version_row.kind OR category.archived_at IS NOT NULL);
  IF invalid_categories <> 0 THEN RAISE EXCEPTION 'scheduled split category kind does not match'; END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE CONSTRAINT TRIGGER scheduled_versions_validate
  AFTER INSERT OR UPDATE ON scheduled_transaction_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_scheduled_version();
CREATE CONSTRAINT TRIGGER scheduled_splits_validate
  AFTER INSERT OR UPDATE OR DELETE ON scheduled_transaction_splits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_scheduled_version();

CREATE FUNCTION prevent_scheduled_version_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'scheduled transaction versions are immutable'; END; $$;
CREATE TRIGGER scheduled_versions_immutable
  BEFORE UPDATE OR DELETE ON scheduled_transaction_versions
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_version_mutation();
CREATE TRIGGER scheduled_splits_immutable
  BEFORE UPDATE OR DELETE ON scheduled_transaction_splits
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_version_mutation();
CREATE TRIGGER scheduled_actions_immutable
  BEFORE UPDATE OR DELETE ON scheduled_occurrence_actions
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_version_mutation();
