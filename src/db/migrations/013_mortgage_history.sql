CREATE TABLE mortgage_statement_periods (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id), mortgage_id bigint NOT NULL,
  replaces_statement_id bigint,
  period_start date NOT NULL, period_end date NOT NULL,
  opening_principal_minor bigint NOT NULL, opening_interest_minor bigint NOT NULL, opening_fees_minor bigint NOT NULL,
  opening_unapplied_minor bigint NOT NULL,
  interest_charged_minor bigint NOT NULL DEFAULT 0, fees_charged_minor bigint NOT NULL DEFAULT 0,
  employee_payment_minor bigint NOT NULL DEFAULT 0, employer_payment_minor bigint NOT NULL DEFAULT 0,
  voluntary_payment_minor bigint NOT NULL DEFAULT 0, institution_credit_minor bigint NOT NULL DEFAULT 0,
  other_payment_minor bigint NOT NULL DEFAULT 0,
  principal_applied_minor bigint NOT NULL DEFAULT 0, interest_applied_minor bigint NOT NULL DEFAULT 0,
  fees_applied_minor bigint NOT NULL DEFAULT 0,
  principal_adjustment_minor bigint NOT NULL DEFAULT 0, interest_adjustment_minor bigint NOT NULL DEFAULT 0,
  fees_adjustment_minor bigint NOT NULL DEFAULT 0,
  closing_principal_minor bigint NOT NULL, closing_interest_minor bigint NOT NULL, closing_fees_minor bigint NOT NULL,
  closing_unapplied_minor bigint NOT NULL,
  note text, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_statement_mortgage_fk FOREIGN KEY(user_id,mortgage_id) REFERENCES mortgages(user_id,id),
  CONSTRAINT mortgage_statement_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT mortgage_statement_replaces_fk FOREIGN KEY(user_id,replaces_statement_id) REFERENCES mortgage_statement_periods(user_id,id),
  CONSTRAINT mortgage_statement_replaces_unique UNIQUE(replaces_statement_id),
  CONSTRAINT mortgage_statement_dates_valid CHECK(period_end>=period_start),
  CONSTRAINT mortgage_statement_nonnegative CHECK(opening_principal_minor>=0 AND opening_interest_minor>=0 AND opening_fees_minor>=0 AND
    opening_unapplied_minor>=0 AND interest_charged_minor>=0 AND fees_charged_minor>=0 AND employee_payment_minor>=0 AND
    employer_payment_minor>=0 AND voluntary_payment_minor>=0 AND institution_credit_minor>=0 AND other_payment_minor>=0 AND
    principal_applied_minor>=0 AND interest_applied_minor>=0 AND fees_applied_minor>=0 AND closing_principal_minor>=0 AND
    closing_interest_minor>=0 AND closing_fees_minor>=0 AND closing_unapplied_minor>=0),
  CONSTRAINT mortgage_statement_principal_equation CHECK(closing_principal_minor=opening_principal_minor+principal_adjustment_minor-principal_applied_minor),
  CONSTRAINT mortgage_statement_interest_equation CHECK(closing_interest_minor=opening_interest_minor+interest_charged_minor+interest_adjustment_minor-interest_applied_minor),
  CONSTRAINT mortgage_statement_fees_equation CHECK(closing_fees_minor=opening_fees_minor+fees_charged_minor+fees_adjustment_minor-fees_applied_minor),
  CONSTRAINT mortgage_statement_payment_equation CHECK(closing_unapplied_minor=opening_unapplied_minor+employee_payment_minor+employer_payment_minor+
    voluntary_payment_minor+institution_credit_minor+other_payment_minor-principal_applied_minor-interest_applied_minor-fees_applied_minor),
  CONSTRAINT mortgage_statement_note_valid CHECK(note IS NULL OR length(note)<=4000)
);
CREATE INDEX mortgage_statement_period_idx ON mortgage_statement_periods(mortgage_id,period_end,id);

CREATE FUNCTION validate_mortgage_statement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE replaced mortgage_statement_periods%ROWTYPE;
BEGIN
  IF NEW.replaces_statement_id IS NOT NULL THEN
    SELECT * INTO replaced FROM mortgage_statement_periods WHERE id=NEW.replaces_statement_id;
    IF NOT FOUND OR replaced.user_id<>NEW.user_id OR replaced.mortgage_id<>NEW.mortgage_id OR
      replaced.period_start<>NEW.period_start OR replaced.period_end<>NEW.period_end THEN
      RAISE EXCEPTION 'mortgage statement correction must replace the same period';
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM mortgage_statement_periods period
    WHERE period.mortgage_id=NEW.mortgage_id AND period.id<>NEW.id
      AND NOT EXISTS(SELECT 1 FROM mortgage_statement_periods replacement WHERE replacement.replaces_statement_id=period.id)
      AND daterange(period.period_start,period.period_end,'[]') && daterange(NEW.period_start,NEW.period_end,'[]')) THEN
    RAISE EXCEPTION 'mortgage statement periods cannot overlap';
  END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER mortgage_statements_validate AFTER INSERT ON mortgage_statement_periods
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_mortgage_statement();
CREATE TRIGGER mortgage_statements_immutable BEFORE UPDATE OR DELETE ON mortgage_statement_periods
  FOR EACH ROW EXECUTE FUNCTION prevent_mortgage_history_mutation();

CREATE TABLE mortgage_transaction_link_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id), mortgage_id bigint NOT NULL, statement_id bigint NOT NULL,
  root_transaction_id bigint NOT NULL, source text NOT NULL, amount_minor bigint NOT NULL, note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_link_mortgage_fk FOREIGN KEY(user_id,mortgage_id) REFERENCES mortgages(user_id,id),
  CONSTRAINT mortgage_link_statement_fk FOREIGN KEY(user_id,statement_id) REFERENCES mortgage_statement_periods(user_id,id),
  CONSTRAINT mortgage_link_transaction_fk FOREIGN KEY(user_id,root_transaction_id) REFERENCES transactions(user_id,id),
  CONSTRAINT mortgage_link_source_valid CHECK(source IN ('employee','voluntary','other')),
  CONSTRAINT mortgage_link_amount_nonzero CHECK(amount_minor<>0),
  CONSTRAINT mortgage_link_note_valid CHECK(note IS NULL OR length(note)<=2000)
);
CREATE INDEX mortgage_link_root_idx ON mortgage_transaction_link_events(root_transaction_id,mortgage_id,id);
CREATE TRIGGER mortgage_links_immutable BEFORE UPDATE OR DELETE ON mortgage_transaction_link_events
  FOR EACH ROW EXECUTE FUNCTION prevent_mortgage_history_mutation();

CREATE FUNCTION validate_mortgage_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked numeric; outflow bigint; parent bigint;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM mortgage_statement_periods statement WHERE statement.id=NEW.statement_id AND
    statement.mortgage_id=NEW.mortgage_id AND statement.user_id=NEW.user_id) THEN RAISE EXCEPTION 'invalid mortgage statement link'; END IF;
  SELECT replacement_for_transaction_id INTO parent FROM transactions WHERE id=NEW.root_transaction_id;
  IF parent IS NOT NULL THEN RAISE EXCEPTION 'mortgage link must use transaction root'; END IF;
  SELECT COALESCE(sum(amount_minor),0) INTO linked FROM mortgage_transaction_link_events WHERE root_transaction_id=NEW.root_transaction_id;
  IF linked<0 THEN RAISE EXCEPTION 'mortgage transaction link cannot become negative'; END IF;
  IF NEW.amount_minor>0 THEN
    WITH RECURSIVE chain AS (SELECT id,0 depth FROM transactions WHERE id=NEW.root_transaction_id
      UNION ALL SELECT replacement.id,chain.depth+1 FROM chain JOIN transactions replacement ON replacement.replacement_for_transaction_id=chain.id)
    SELECT max(-entry.amount_minor) FILTER(WHERE entry.amount_minor<0 AND account.type IN ('checking','savings','cash')) INTO outflow
      FROM chain JOIN ledger_entries entry ON entry.transaction_id=chain.id LEFT JOIN accounts account ON account.ledger_account_id=entry.ledger_account_id
      WHERE chain.depth=(SELECT max(depth) FROM chain);
    IF outflow IS NULL OR linked>outflow THEN RAISE EXCEPTION 'mortgage links exceed the effective liquid outflow'; END IF;
  END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER mortgage_links_validate AFTER INSERT ON mortgage_transaction_link_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_mortgage_link();
