CREATE TABLE scheduled_funding_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  series_id bigint NOT NULL,
  effective_from date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_funding_series_fk FOREIGN KEY (user_id, series_id)
    REFERENCES scheduled_transaction_series(user_id, id),
  CONSTRAINT scheduled_funding_user_id_id_unique UNIQUE (user_id, id)
);
CREATE INDEX scheduled_funding_versions_idx ON scheduled_funding_versions (series_id, effective_from, id);

CREATE TABLE scheduled_funding_shares (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  version_id bigint NOT NULL,
  fund_id bigint NOT NULL,
  share_basis_points integer NOT NULL,
  CONSTRAINT scheduled_funding_share_valid CHECK (share_basis_points BETWEEN 1 AND 10000),
  CONSTRAINT scheduled_funding_share_version_fk FOREIGN KEY (user_id, version_id)
    REFERENCES scheduled_funding_versions(user_id, id),
  CONSTRAINT scheduled_funding_share_fund_fk FOREIGN KEY (user_id, fund_id) REFERENCES funds(user_id, id),
  CONSTRAINT scheduled_funding_share_unique UNIQUE (version_id, fund_id)
);

CREATE TABLE scheduled_funding_occurrence_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  series_id bigint NOT NULL,
  occurrence_date date NOT NULL,
  mode text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scheduled_funding_occurrence_mode CHECK (mode IN ('custom', 'excluded')),
  CONSTRAINT scheduled_funding_occurrence_series_fk FOREIGN KEY (user_id, series_id)
    REFERENCES scheduled_transaction_series(user_id, id),
  CONSTRAINT scheduled_funding_occurrence_user_id_id_unique UNIQUE (user_id, id)
);
CREATE INDEX scheduled_funding_occurrence_idx
  ON scheduled_funding_occurrence_versions (series_id, occurrence_date, id DESC);

CREATE TABLE scheduled_funding_occurrence_shares (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  occurrence_version_id bigint NOT NULL,
  fund_id bigint NOT NULL,
  share_basis_points integer NOT NULL,
  CONSTRAINT scheduled_funding_occurrence_share_valid CHECK (share_basis_points BETWEEN 1 AND 10000),
  CONSTRAINT scheduled_funding_occurrence_share_version_fk FOREIGN KEY (user_id, occurrence_version_id)
    REFERENCES scheduled_funding_occurrence_versions(user_id, id),
  CONSTRAINT scheduled_funding_occurrence_share_fund_fk FOREIGN KEY (user_id, fund_id) REFERENCES funds(user_id, id),
  CONSTRAINT scheduled_funding_occurrence_share_unique UNIQUE (occurrence_version_id, fund_id)
);

ALTER TABLE fund_allocation_events
  ADD COLUMN scheduled_series_id bigint,
  ADD COLUMN scheduled_occurrence_date date,
  ADD COLUMN source_transaction_id bigint,
  ADD COLUMN source_amount_minor bigint,
  ADD COLUMN source_account_id bigint,
  ADD CONSTRAINT fund_event_series_fk FOREIGN KEY (user_id, scheduled_series_id)
    REFERENCES scheduled_transaction_series(user_id, id),
  ADD CONSTRAINT fund_event_source_transaction_fk FOREIGN KEY (user_id, source_transaction_id)
    REFERENCES transactions(user_id, id),
  ADD CONSTRAINT fund_event_source_account_fk FOREIGN KEY (user_id, source_account_id)
    REFERENCES accounts(user_id, id),
  ADD CONSTRAINT fund_event_income_source_shape CHECK (
    (kind = 'income_allocation' AND scheduled_series_id IS NOT NULL AND scheduled_occurrence_date IS NOT NULL
      AND source_transaction_id IS NOT NULL AND source_amount_minor > 0 AND source_account_id IS NOT NULL) OR
    (kind <> 'income_allocation' AND scheduled_series_id IS NULL AND scheduled_occurrence_date IS NULL
      AND source_transaction_id IS NULL AND source_amount_minor IS NULL AND source_account_id IS NULL)
  );
CREATE UNIQUE INDEX fund_event_occurrence_realized_unique
  ON fund_allocation_events (scheduled_series_id, scheduled_occurrence_date)
  WHERE scheduled_series_id IS NOT NULL;

CREATE FUNCTION prevent_scheduled_funding_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'scheduled funding history is immutable'; END; $$;
CREATE TRIGGER scheduled_funding_versions_immutable BEFORE UPDATE OR DELETE ON scheduled_funding_versions
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_funding_mutation();
CREATE TRIGGER scheduled_funding_shares_immutable BEFORE UPDATE OR DELETE ON scheduled_funding_shares
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_funding_mutation();
CREATE TRIGGER scheduled_funding_occurrence_versions_immutable BEFORE UPDATE OR DELETE ON scheduled_funding_occurrence_versions
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_funding_mutation();
CREATE TRIGGER scheduled_funding_occurrence_shares_immutable BEFORE UPDATE OR DELETE ON scheduled_funding_occurrence_shares
  FOR EACH ROW EXECUTE FUNCTION prevent_scheduled_funding_mutation();

CREATE FUNCTION validate_scheduled_funding() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE target_id bigint; total integer; mode_value text; invalid integer;
BEGIN
  IF TG_TABLE_NAME = 'scheduled_funding_versions' THEN target_id := COALESCE(NEW.id, OLD.id);
  ELSE target_id := COALESCE(NEW.version_id, OLD.version_id); END IF;
  SELECT COALESCE(sum(share_basis_points), 0), count(*) FILTER (WHERE fund.archived_at IS NOT NULL)
    INTO total, invalid FROM scheduled_funding_shares share JOIN funds fund ON fund.id = share.fund_id
    WHERE share.version_id = target_id;
  IF total > 10000 THEN RAISE EXCEPTION 'scheduled funding shares cannot exceed 100 percent'; END IF;
  IF invalid <> 0 THEN RAISE EXCEPTION 'scheduled funding requires active funds'; END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE CONSTRAINT TRIGGER scheduled_funding_versions_validate AFTER INSERT ON scheduled_funding_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_scheduled_funding();
CREATE CONSTRAINT TRIGGER scheduled_funding_shares_validate AFTER INSERT ON scheduled_funding_shares
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_scheduled_funding();

CREATE FUNCTION validate_scheduled_funding_occurrence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE target_id bigint; total integer; share_count integer; mode_value text;
BEGIN
  IF TG_TABLE_NAME = 'scheduled_funding_occurrence_versions' THEN target_id := COALESCE(NEW.id, OLD.id);
  ELSE target_id := COALESCE(NEW.occurrence_version_id, OLD.occurrence_version_id); END IF;
  SELECT mode INTO mode_value FROM scheduled_funding_occurrence_versions WHERE id = target_id;
  SELECT COALESCE(sum(share_basis_points), 0), count(*) INTO total, share_count
    FROM scheduled_funding_occurrence_shares WHERE occurrence_version_id = target_id;
  IF total > 10000 OR (mode_value = 'excluded' AND share_count <> 0) OR (mode_value = 'custom' AND share_count = 0) THEN
    RAISE EXCEPTION 'invalid occurrence funding shares';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE CONSTRAINT TRIGGER scheduled_funding_occurrence_versions_validate
  AFTER INSERT ON scheduled_funding_occurrence_versions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_scheduled_funding_occurrence();
CREATE CONSTRAINT TRIGGER scheduled_funding_occurrence_shares_validate
  AFTER INSERT ON scheduled_funding_occurrence_shares DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_scheduled_funding_occurrence();
