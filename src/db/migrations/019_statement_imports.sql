CREATE TABLE statement_import_profiles (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),name text NOT NULL,account_class text NOT NULL,default_account_id bigint,
  delimiter text NOT NULL,encoding text NOT NULL,date_format text NOT NULL,decimal_separator text NOT NULL,amount_mode text NOT NULL,ledger_date_field text NOT NULL,sign_multiplier smallint NOT NULL,
  mapping jsonb NOT NULL,archived_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT import_profiles_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT import_profiles_name_valid CHECK(length(btrim(name)) BETWEEN 1 AND 100),
  CONSTRAINT import_profiles_class_valid CHECK(account_class IN ('asset','liability')),CONSTRAINT import_profiles_delimiter_valid CHECK(delimiter IN (',',';','tab')),
  CONSTRAINT import_profiles_encoding_valid CHECK(encoding IN ('utf8','windows-1252')),CONSTRAINT import_profiles_date_valid CHECK(date_format IN ('YYYY-MM-DD','DD/MM/YYYY','MM/DD/YYYY')),
  CONSTRAINT import_profiles_decimal_valid CHECK(decimal_separator IN ('.',',')),CONSTRAINT import_profiles_amount_valid CHECK(amount_mode IN ('signed','debit_credit')),
  CONSTRAINT import_profiles_ledger_date_valid CHECK(ledger_date_field IN ('transaction','posting')),CONSTRAINT import_profiles_sign_valid CHECK(sign_multiplier IN (-1,1)),
  CONSTRAINT import_profiles_account_fk FOREIGN KEY(user_id,default_account_id) REFERENCES accounts(user_id,id)
);
CREATE UNIQUE INDEX import_profiles_name_unique ON statement_import_profiles(user_id,lower(name)) WHERE archived_at IS NULL;

CREATE TABLE account_statements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),account_id bigint NOT NULL,status text NOT NULL DEFAULT 'open',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_statements_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT account_statements_account_fk FOREIGN KEY(user_id,account_id) REFERENCES accounts(user_id,id),
  CONSTRAINT account_statements_status_valid CHECK(status IN ('open','closed','broken','reopened'))
);
CREATE UNIQUE INDEX account_statements_one_open ON account_statements(account_id) WHERE status IN ('open','reopened');

CREATE TABLE account_statement_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),statement_id bigint NOT NULL,version_number integer NOT NULL,period_from date NOT NULL,period_through date NOT NULL,
  opening_balance_minor bigint NOT NULL,closing_balance_minor bigint NOT NULL,notes text,replaces_version_id bigint,created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT statement_versions_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT statement_versions_statement_fk FOREIGN KEY(user_id,statement_id) REFERENCES account_statements(user_id,id),
  CONSTRAINT statement_versions_replaces_fk FOREIGN KEY(user_id,replaces_version_id) REFERENCES account_statement_versions(user_id,id),CONSTRAINT statement_versions_number_unique UNIQUE(statement_id,version_number),
  CONSTRAINT statement_versions_period_valid CHECK(period_through>=period_from),CONSTRAINT statement_versions_notes_valid CHECK(notes IS NULL OR length(notes)<=2000)
);

CREATE TABLE statement_import_batches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),statement_id bigint NOT NULL,profile_id bigint,filename text NOT NULL,file_hash text NOT NULL,headers jsonb NOT NULL,status text NOT NULL DEFAULT 'mapped',row_count integer NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),voided_at timestamptz,
  CONSTRAINT import_batches_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT import_batches_statement_fk FOREIGN KEY(user_id,statement_id) REFERENCES account_statements(user_id,id),
  CONSTRAINT import_batches_profile_fk FOREIGN KEY(user_id,profile_id) REFERENCES statement_import_profiles(user_id,id),CONSTRAINT import_batches_hash_valid CHECK(file_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT import_batches_status_valid CHECK(status IN ('mapped','voided')),CONSTRAINT import_batches_rows_valid CHECK(row_count BETWEEN 1 AND 10000)
);
CREATE UNIQUE INDEX import_batches_file_unique ON statement_import_batches(statement_id,file_hash) WHERE status='mapped';

CREATE TABLE statement_import_rows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,user_id bigint NOT NULL REFERENCES users(id),statement_id bigint NOT NULL,batch_id bigint NOT NULL,account_id bigint NOT NULL,source_ordinal integer NOT NULL,
  transaction_date date NOT NULL,posting_date date NOT NULL,ledger_date date NOT NULL,description text NOT NULL,normalized_description text NOT NULL,external_id text,
  account_effect_minor bigint NOT NULL,running_balance_minor bigint,row_fingerprint text NOT NULL,status text NOT NULL DEFAULT 'pending',created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT import_rows_user_id_id_unique UNIQUE(user_id,id),CONSTRAINT import_rows_statement_fk FOREIGN KEY(user_id,statement_id) REFERENCES account_statements(user_id,id),
  CONSTRAINT import_rows_batch_fk FOREIGN KEY(user_id,batch_id) REFERENCES statement_import_batches(user_id,id),CONSTRAINT import_rows_account_fk FOREIGN KEY(user_id,account_id) REFERENCES accounts(user_id,id),CONSTRAINT import_rows_ordinal_unique UNIQUE(batch_id,source_ordinal),
  CONSTRAINT import_rows_external_unique UNIQUE(user_id,account_id,external_id),CONSTRAINT import_rows_effect_nonzero CHECK(account_effect_minor<>0),CONSTRAINT import_rows_hash_valid CHECK(row_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT import_rows_status_valid CHECK(status IN ('pending','reviewed','resolved','duplicate','ignored'))
);
CREATE INDEX import_rows_statement_idx ON statement_import_rows(statement_id,status,posting_date,id);

CREATE FUNCTION prevent_import_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'normalized import evidence is immutable'; END; $$;
CREATE TRIGGER import_rows_immutable BEFORE UPDATE OF statement_id,batch_id,account_id,source_ordinal,transaction_date,posting_date,ledger_date,description,normalized_description,external_id,account_effect_minor,running_balance_minor,row_fingerprint ON statement_import_rows FOR EACH ROW EXECUTE FUNCTION prevent_import_evidence_mutation();
