CREATE TABLE transactions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  kind text NOT NULL,
  transaction_date date NOT NULL,
  description text NOT NULL,
  notes text,
  status text NOT NULL DEFAULT 'draft',
  reversal_of_transaction_id bigint,
  replacement_for_transaction_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  CONSTRAINT transactions_kind_valid CHECK (
    kind IN ('opening_balance', 'income', 'expense', 'transfer', 'reversal')
  ),
  CONSTRAINT transactions_description_valid CHECK (
    length(btrim(description)) BETWEEN 1 AND 200 AND description = btrim(description)
  ),
  CONSTRAINT transactions_notes_valid CHECK (notes IS NULL OR length(notes) <= 2000),
  CONSTRAINT transactions_status_valid CHECK (status IN ('draft', 'posted')),
  CONSTRAINT transactions_posted_at_valid CHECK (
    (status = 'draft' AND posted_at IS NULL) OR (status = 'posted' AND posted_at IS NOT NULL)
  ),
  CONSTRAINT transactions_reversal_shape CHECK (
    (kind = 'reversal' AND reversal_of_transaction_id IS NOT NULL AND replacement_for_transaction_id IS NULL) OR
    (kind <> 'reversal' AND reversal_of_transaction_id IS NULL)
  ),
  CONSTRAINT transactions_user_id_id_unique UNIQUE (user_id, id),
  CONSTRAINT transactions_reversal_fk FOREIGN KEY (user_id, reversal_of_transaction_id)
    REFERENCES transactions(user_id, id),
  CONSTRAINT transactions_replacement_fk FOREIGN KEY (user_id, replacement_for_transaction_id)
    REFERENCES transactions(user_id, id)
);

CREATE UNIQUE INDEX transactions_one_reversal
  ON transactions (reversal_of_transaction_id)
  WHERE reversal_of_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX transactions_one_replacement
  ON transactions (replacement_for_transaction_id)
  WHERE replacement_for_transaction_id IS NOT NULL;
CREATE INDEX transactions_user_date_idx ON transactions (user_id, transaction_date DESC, id DESC);

CREATE TABLE ledger_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  transaction_id bigint NOT NULL,
  ledger_account_id bigint NOT NULL,
  amount_minor bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_entries_nonzero CHECK (amount_minor <> 0),
  CONSTRAINT ledger_entries_transaction_fk FOREIGN KEY (user_id, transaction_id)
    REFERENCES transactions(user_id, id),
  CONSTRAINT ledger_entries_account_fk FOREIGN KEY (user_id, ledger_account_id)
    REFERENCES ledger_accounts(user_id, id),
  CONSTRAINT ledger_entries_transaction_account_unique UNIQUE (transaction_id, ledger_account_id)
);

CREATE INDEX ledger_entries_ledger_account_idx ON ledger_entries (ledger_account_id, transaction_id);

CREATE FUNCTION prevent_posted_transaction_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'posted transactions are immutable';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER transactions_prevent_posted_mutation
  BEFORE UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_transaction_mutation();

CREATE FUNCTION protect_posted_entries() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
BEGIN
  SELECT status INTO parent_status FROM transactions
    WHERE id = COALESCE(NEW.transaction_id, OLD.transaction_id);
  IF parent_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'entries may only change while a transaction is draft';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER ledger_entries_protect_posted
  BEFORE INSERT OR UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION protect_posted_entries();

CREATE FUNCTION validate_transaction_posting() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entry_count integer;
  entry_total numeric;
  account_count integer;
  category_count integer;
  other_count integer;
  negative_count integer;
  positive_count integer;
  target_kind text;
  target_status text;
BEGIN
  IF NEW.status <> 'posted' OR OLD.status = 'posted' THEN RETURN NEW; END IF;

  SELECT count(*), COALESCE(sum(amount_minor::numeric), 0),
    count(*) FILTER (WHERE la.account_class IN ('asset', 'liability')),
    count(*) FILTER (WHERE la.account_class = NEW.kind),
    count(*) FILTER (WHERE la.account_class NOT IN ('asset', 'liability', NEW.kind)),
    count(*) FILTER (WHERE le.amount_minor < 0),
    count(*) FILTER (WHERE le.amount_minor > 0)
  INTO entry_count, entry_total, account_count, category_count, other_count,
    negative_count, positive_count
  FROM ledger_entries le
  JOIN ledger_accounts la ON la.id = le.ledger_account_id
  WHERE le.transaction_id = NEW.id;

  IF entry_count < 2 OR entry_total <> 0 THEN
    RAISE EXCEPTION 'posted transaction must have at least two balanced entries';
  END IF;

  IF NEW.kind = 'expense' THEN
    IF account_count <> 1 OR category_count < 1 OR other_count <> 0 OR
       negative_count <> 1 OR positive_count <> category_count OR EXISTS (
         SELECT 1 FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.ledger_account_id
         WHERE le.transaction_id = NEW.id AND (
           (la.account_class IN ('asset', 'liability') AND le.amount_minor >= 0) OR
           (la.account_class = 'expense' AND le.amount_minor <= 0)
         )
       ) THEN
      RAISE EXCEPTION 'invalid expense journal';
    END IF;
  ELSIF NEW.kind = 'income' THEN
    IF account_count <> 1 OR category_count < 1 OR other_count <> 0 OR
       positive_count <> 1 OR negative_count <> category_count OR EXISTS (
         SELECT 1 FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.ledger_account_id
         WHERE le.transaction_id = NEW.id AND (
           (la.account_class IN ('asset', 'liability') AND le.amount_minor <= 0) OR
           (la.account_class = 'income' AND le.amount_minor >= 0)
         )
       ) THEN
      RAISE EXCEPTION 'invalid income journal';
    END IF;
  ELSIF NEW.kind = 'transfer' THEN
    IF account_count <> 2 OR entry_count <> 2 OR negative_count <> 1 OR positive_count <> 1 THEN
      RAISE EXCEPTION 'invalid transfer journal';
    END IF;
  ELSIF NEW.kind = 'opening_balance' THEN
    IF entry_count <> 2 OR account_count <> 1 OR NOT EXISTS (
      SELECT 1 FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.ledger_account_id
      WHERE le.transaction_id = NEW.id AND la.system_code = 'opening_balance_equity'
    ) THEN
      RAISE EXCEPTION 'invalid opening balance journal';
    END IF;
  ELSIF NEW.kind = 'reversal' THEN
    SELECT kind, status INTO target_kind, target_status FROM transactions
      WHERE id = NEW.reversal_of_transaction_id AND user_id = NEW.user_id;
    IF target_status IS DISTINCT FROM 'posted' OR target_kind = 'reversal' OR EXISTS (
      (SELECT ledger_account_id, amount_minor::numeric FROM ledger_entries WHERE transaction_id = NEW.id
       EXCEPT
       SELECT ledger_account_id, -amount_minor::numeric FROM ledger_entries WHERE transaction_id = NEW.reversal_of_transaction_id)
      UNION ALL
      (SELECT ledger_account_id, -amount_minor::numeric FROM ledger_entries WHERE transaction_id = NEW.reversal_of_transaction_id
       EXCEPT
       SELECT ledger_account_id, amount_minor::numeric FROM ledger_entries WHERE transaction_id = NEW.id)
    ) THEN
      RAISE EXCEPTION 'invalid reversal journal';
    END IF;
  END IF;

  IF NEW.replacement_for_transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM transactions original
    JOIN transactions reversal ON reversal.reversal_of_transaction_id = original.id
    WHERE original.id = NEW.replacement_for_transaction_id
      AND original.user_id = NEW.user_id
      AND original.status = 'posted'
      AND original.kind <> 'reversal'
      AND reversal.status = 'posted'
  ) THEN
    RAISE EXCEPTION 'replacement requires a posted reversal of its original';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER transactions_validate_posting
  BEFORE UPDATE OF status ON transactions
  FOR EACH ROW EXECUTE FUNCTION validate_transaction_posting();

CREATE FUNCTION require_posted_transaction_at_commit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM transactions WHERE id = NEW.id AND status <> 'posted') THEN
    RAISE EXCEPTION 'draft transactions cannot survive commit';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER transactions_require_posted
  AFTER INSERT OR UPDATE ON transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_posted_transaction_at_commit();
