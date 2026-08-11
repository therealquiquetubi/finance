CREATE TABLE accounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  ledger_account_id bigint NOT NULL UNIQUE,
  name text NOT NULL,
  type text NOT NULL,
  currency_code char(3) NOT NULL DEFAULT 'MXN',
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
  CONSTRAINT accounts_type_valid CHECK (
    type IN ('checking', 'savings', 'cash', 'credit_card', 'loan', 'other_asset', 'other_liability')
  ),
  CONSTRAINT accounts_currency_mxn CHECK (currency_code = 'MXN'),
  CONSTRAINT accounts_user_ledger_fk FOREIGN KEY (user_id, ledger_account_id)
    REFERENCES ledger_accounts(user_id, id),
  CONSTRAINT accounts_user_id_id_unique UNIQUE (user_id, id)
);

CREATE UNIQUE INDEX accounts_active_name_unique
  ON accounts (user_id, lower(name))
  WHERE archived_at IS NULL;
CREATE INDEX accounts_user_idx ON accounts (user_id);

CREATE TABLE categories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  ledger_account_id bigint NOT NULL UNIQUE,
  name text NOT NULL,
  kind text NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT categories_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name = btrim(name)),
  CONSTRAINT categories_kind_valid CHECK (kind IN ('income', 'expense')),
  CONSTRAINT categories_user_ledger_fk FOREIGN KEY (user_id, ledger_account_id)
    REFERENCES ledger_accounts(user_id, id),
  CONSTRAINT categories_user_id_id_unique UNIQUE (user_id, id)
);

CREATE UNIQUE INDEX categories_active_name_unique
  ON categories (user_id, lower(name))
  WHERE archived_at IS NULL;
CREATE INDEX categories_user_idx ON categories (user_id);

CREATE FUNCTION validate_account_ledger_class() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actual_class text;
  expected_class text;
BEGIN
  SELECT account_class INTO actual_class
    FROM ledger_accounts
    WHERE id = NEW.ledger_account_id AND user_id = NEW.user_id;
  expected_class := CASE WHEN NEW.type IN ('checking', 'savings', 'cash', 'other_asset')
    THEN 'asset' ELSE 'liability' END;
  IF actual_class IS DISTINCT FROM expected_class THEN
    RAISE EXCEPTION 'account ledger class must be %', expected_class;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounts_validate_ledger_class
  BEFORE INSERT OR UPDATE OF user_id, ledger_account_id, type ON accounts
  FOR EACH ROW EXECUTE FUNCTION validate_account_ledger_class();

CREATE FUNCTION validate_category_ledger_class() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actual_class text;
BEGIN
  SELECT account_class INTO actual_class
    FROM ledger_accounts
    WHERE id = NEW.ledger_account_id AND user_id = NEW.user_id;
  IF actual_class IS DISTINCT FROM NEW.kind THEN
    RAISE EXCEPTION 'category ledger class must be %', NEW.kind;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER categories_validate_ledger_class
  BEFORE INSERT OR UPDATE OF user_id, ledger_account_id, kind ON categories
  FOR EACH ROW EXECUTE FUNCTION validate_category_ledger_class();
