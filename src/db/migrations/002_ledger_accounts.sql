CREATE TABLE ledger_accounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  account_class text NOT NULL,
  system_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_accounts_class_valid CHECK (
    account_class IN ('asset', 'liability', 'income', 'expense', 'equity')
  ),
  CONSTRAINT ledger_accounts_system_valid CHECK (
    system_code IS NULL OR
    (system_code = 'opening_balance_equity' AND account_class = 'equity')
  ),
  CONSTRAINT ledger_accounts_user_id_id_unique UNIQUE (user_id, id)
);

CREATE UNIQUE INDEX ledger_accounts_user_system_unique
  ON ledger_accounts (user_id, system_code)
  WHERE system_code IS NOT NULL;

CREATE INDEX ledger_accounts_user_idx ON ledger_accounts (user_id);
