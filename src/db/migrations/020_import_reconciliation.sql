CREATE TABLE import_categorization_rules (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),name text NOT NULL,profile_id bigint,account_id bigint,direction text NOT NULL,match_type text NOT NULL,pattern text NOT NULL,
 minimum_minor bigint,maximum_minor bigint,kind text NOT NULL,category_id bigint NOT NULL,priority integer NOT NULL DEFAULT 100,archived_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT import_rules_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT import_rules_profile_fk FOREIGN KEY(user_id,profile_id) REFERENCES statement_import_profiles(user_id,id),CONSTRAINT import_rules_account_fk FOREIGN KEY(user_id,account_id) REFERENCES accounts(user_id,id),
 CONSTRAINT import_rules_category_fk FOREIGN KEY(user_id,category_id) REFERENCES categories(user_id,id),CONSTRAINT import_rules_direction_valid CHECK(direction IN ('inflow','outflow','either')),
 CONSTRAINT import_rules_match_valid CHECK(match_type IN ('contains','prefix')),CONSTRAINT import_rules_kind_valid CHECK(kind IN ('income','expense')),CONSTRAINT import_rules_range_valid CHECK(minimum_minor IS NULL OR maximum_minor IS NULL OR maximum_minor>=minimum_minor)
);

CREATE TABLE statement_import_row_reviews (
 row_id bigint PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),resolution text NOT NULL,transaction_id bigint,paired_row_id bigint,scheduled_series_id bigint,scheduled_occurrence_date date,
 kind text,category_splits jsonb,destination_account_id bigint,note text,updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT row_reviews_row_fk FOREIGN KEY(user_id,row_id) REFERENCES statement_import_rows(user_id,id),CONSTRAINT row_reviews_transaction_fk FOREIGN KEY(user_id,transaction_id) REFERENCES transactions(user_id,id),
 CONSTRAINT row_reviews_pair_fk FOREIGN KEY(user_id,paired_row_id) REFERENCES statement_import_rows(user_id,id),CONSTRAINT row_reviews_series_fk FOREIGN KEY(user_id,scheduled_series_id) REFERENCES scheduled_transaction_series(user_id,id),
 CONSTRAINT row_reviews_destination_fk FOREIGN KEY(user_id,destination_account_id) REFERENCES accounts(user_id,id),CONSTRAINT row_reviews_resolution_valid CHECK(resolution IN ('match','post','transfer','scheduled','duplicate','ignore'))
);

CREATE TABLE statement_import_row_actions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),row_id bigint NOT NULL,action text NOT NULL,transaction_id bigint,paired_row_id bigint,note text,created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT row_actions_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT row_actions_row_fk FOREIGN KEY(user_id,row_id) REFERENCES statement_import_rows(user_id,id),CONSTRAINT row_actions_transaction_fk FOREIGN KEY(user_id,transaction_id) REFERENCES transactions(user_id,id),
 CONSTRAINT row_actions_pair_fk FOREIGN KEY(user_id,paired_row_id) REFERENCES statement_import_rows(user_id,id),CONSTRAINT row_actions_action_valid CHECK(action IN ('matched','posted','transferred','scheduled','duplicate','ignored','reopened'))
);
CREATE INDEX row_actions_latest_idx ON statement_import_row_actions(row_id,created_at DESC,id DESC);

CREATE TABLE statement_reconciliation_actions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),statement_id bigint NOT NULL,action text NOT NULL,difference_minor bigint NOT NULL DEFAULT 0,note text,created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT reconciliation_actions_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT reconciliation_actions_statement_fk FOREIGN KEY(user_id,statement_id) REFERENCES account_statements(user_id,id),
 CONSTRAINT reconciliation_actions_valid CHECK(action IN ('closed','broken','reopened','revalidated'))
);

CREATE FUNCTION prevent_statement_mutation_after_close() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_statement_id bigint;
BEGIN
  IF TG_TABLE_NAME='statement_import_row_reviews' THEN
    SELECT statement_id INTO target_statement_id FROM statement_import_rows WHERE id=CASE WHEN TG_OP='DELETE' THEN OLD.row_id ELSE NEW.row_id END;
  ELSE
    target_statement_id=CASE WHEN TG_OP='DELETE' THEN OLD.statement_id ELSE NEW.statement_id END;
  END IF;
  IF EXISTS(SELECT 1 FROM account_statements statement WHERE statement.id=target_statement_id AND statement.status='closed') THEN RAISE EXCEPTION 'closed statement evidence is immutable'; END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END; $$;
CREATE TRIGGER statement_versions_closed_lock BEFORE INSERT OR UPDATE OR DELETE ON account_statement_versions FOR EACH ROW EXECUTE FUNCTION prevent_statement_mutation_after_close();
CREATE TRIGGER import_batches_closed_lock BEFORE INSERT OR UPDATE OR DELETE ON statement_import_batches FOR EACH ROW EXECUTE FUNCTION prevent_statement_mutation_after_close();
CREATE TRIGGER import_rows_closed_lock BEFORE INSERT OR UPDATE OR DELETE ON statement_import_rows FOR EACH ROW EXECUTE FUNCTION prevent_statement_mutation_after_close();
CREATE TRIGGER row_reviews_closed_lock BEFORE INSERT OR UPDATE OR DELETE ON statement_import_row_reviews FOR EACH ROW EXECUTE FUNCTION prevent_statement_mutation_after_close();

CREATE FUNCTION prevent_import_action_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'reconciliation audit actions are immutable'; END; $$;
CREATE TRIGGER row_actions_immutable BEFORE UPDATE OR DELETE ON statement_import_row_actions FOR EACH ROW EXECUTE FUNCTION prevent_import_action_mutation();
CREATE TRIGGER reconciliation_actions_immutable BEFORE UPDATE OR DELETE ON statement_reconciliation_actions FOR EACH ROW EXECUTE FUNCTION prevent_import_action_mutation();

CREATE FUNCTION break_reconciliation_after_linked_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected_account bigint; affected_period date;
BEGIN
  IF NEW.status <> 'posted' OR OLD.status = 'posted' OR NEW.kind <> 'reversal' THEN RETURN NEW; END IF;
  SELECT s.account_id,v.period_through INTO affected_account,affected_period
    FROM statement_import_row_actions action
    JOIN statement_import_rows row ON row.id=action.row_id
    JOIN account_statements s ON s.id=row.statement_id
    JOIN LATERAL(SELECT period_through FROM account_statement_versions version WHERE version.statement_id=s.id ORDER BY version_number DESC LIMIT 1)v ON true
    WHERE action.transaction_id=NEW.reversal_of_transaction_id AND action.action IN ('matched','posted','transferred','scheduled')
    ORDER BY action.id DESC LIMIT 1;
  IF affected_account IS NULL THEN RETURN NEW; END IF;
  WITH broken AS (
    UPDATE account_statements s SET status='broken',updated_at=now()
    WHERE s.user_id=NEW.user_id AND s.account_id=affected_account AND s.status='closed' AND
      (SELECT period_through FROM account_statement_versions version WHERE version.statement_id=s.id ORDER BY version_number DESC LIMIT 1)>=affected_period
    RETURNING s.id
  ) INSERT INTO statement_reconciliation_actions(user_id,statement_id,action,note)
    SELECT NEW.user_id,id,'broken','A linked ledger transaction was reversed; this statement and its later chain require review.' FROM broken;
  RETURN NEW;
END; $$;
CREATE TRIGGER transactions_break_reconciliation AFTER UPDATE OF status ON transactions FOR EACH ROW EXECUTE FUNCTION break_reconciliation_after_linked_reversal();
