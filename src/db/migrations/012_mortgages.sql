CREATE TABLE mortgages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  name text NOT NULL,
  reference text,
  original_principal_minor bigint NOT NULL,
  origination_date date NOT NULL,
  term_months integer NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  is_primary boolean NOT NULL DEFAULT false,
  notes text,
  tracking_as_of date,
  opening_principal_minor bigint,
  opening_interest_minor bigint,
  opening_fees_minor bigint,
  opening_unapplied_minor bigint,
  brought_employee_minor bigint,
  brought_employer_minor bigint,
  brought_voluntary_minor bigint,
  brought_interest_minor bigint,
  brought_fees_minor bigint,
  activated_at timestamptz,
  paid_off_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgages_user_id_id_unique UNIQUE (user_id,id),
  CONSTRAINT mortgages_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100 AND name=btrim(name)),
  CONSTRAINT mortgages_reference_valid CHECK (reference IS NULL OR length(reference)<=100),
  CONSTRAINT mortgages_principal_valid CHECK (original_principal_minor>0 AND (opening_principal_minor IS NULL OR opening_principal_minor>=0)),
  CONSTRAINT mortgages_opening_valid CHECK ((opening_interest_minor IS NULL OR opening_interest_minor>=0) AND
    (opening_fees_minor IS NULL OR opening_fees_minor>=0) AND (opening_unapplied_minor IS NULL OR opening_unapplied_minor>=0)),
  CONSTRAINT mortgages_brought_valid CHECK ((brought_employee_minor IS NULL OR brought_employee_minor>=0) AND
    (brought_employer_minor IS NULL OR brought_employer_minor>=0) AND (brought_voluntary_minor IS NULL OR brought_voluntary_minor>=0) AND
    (brought_interest_minor IS NULL OR brought_interest_minor>=0) AND (brought_fees_minor IS NULL OR brought_fees_minor>=0)),
  CONSTRAINT mortgages_term_valid CHECK (term_months BETWEEN 1 AND 1200),
  CONSTRAINT mortgages_status_valid CHECK (status IN ('draft','active','paid_off','archived')),
  CONSTRAINT mortgages_notes_valid CHECK (notes IS NULL OR length(notes)<=10000),
  CONSTRAINT mortgages_dates_valid CHECK (tracking_as_of IS NULL OR tracking_as_of>=origination_date)
);
CREATE UNIQUE INDEX mortgages_active_name_unique ON mortgages(user_id,lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX mortgages_primary_unique ON mortgages(user_id) WHERE is_primary AND archived_at IS NULL;
CREATE INDEX mortgages_user_status_idx ON mortgages(user_id,status,archived_at);

CREATE TABLE mortgage_rate_periods (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  mortgage_id bigint NOT NULL,
  effective_from date NOT NULL,
  end_date date,
  annual_rate_basis_points integer NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_rates_mortgage_fk FOREIGN KEY (user_id,mortgage_id) REFERENCES mortgages(user_id,id),
  CONSTRAINT mortgage_rates_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT mortgage_rates_value_valid CHECK (annual_rate_basis_points BETWEEN 0 AND 100000),
  CONSTRAINT mortgage_rates_dates_valid CHECK (end_date IS NULL OR end_date>=effective_from),
  CONSTRAINT mortgage_rates_note_valid CHECK (note IS NULL OR length(note)<=2000),
  CONSTRAINT mortgage_rates_start_unique UNIQUE(mortgage_id,effective_from)
);

CREATE TABLE mortgage_rule_series (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  mortgage_id bigint NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_rule_series_mortgage_fk FOREIGN KEY (user_id,mortgage_id) REFERENCES mortgages(user_id,id),
  CONSTRAINT mortgage_rule_series_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT mortgage_rule_series_kind_valid CHECK (kind IN ('employee','employer','voluntary','fee')),
  CONSTRAINT mortgage_rule_series_name_valid CHECK (length(btrim(name)) BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX mortgage_rule_series_name_unique ON mortgage_rule_series(mortgage_id,lower(name)) WHERE archived_at IS NULL;

CREATE TABLE mortgage_rule_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  series_id bigint NOT NULL,
  effective_from date NOT NULL,
  end_date date,
  amount_type text NOT NULL DEFAULT 'fixed',
  amount_minor bigint,
  salary_base_minor bigint,
  share_basis_points integer,
  cadence text,
  anchor_date date,
  day_one smallint,
  day_two smallint,
  application_cadence text NOT NULL DEFAULT 'monthly',
  application_anchor_month date,
  application_day smallint NOT NULL DEFAULT 0,
  application_order text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_rule_versions_series_fk FOREIGN KEY (user_id,series_id) REFERENCES mortgage_rule_series(user_id,id),
  CONSTRAINT mortgage_rule_versions_dates_valid CHECK (end_date IS NULL OR end_date>=effective_from),
  CONSTRAINT mortgage_rule_versions_amount_type_valid CHECK (amount_type IN ('fixed','salary_percent')),
  CONSTRAINT mortgage_rule_versions_amounts_valid CHECK ((amount_minor IS NULL OR amount_minor>0) AND
    (salary_base_minor IS NULL OR salary_base_minor>0) AND (share_basis_points IS NULL OR share_basis_points BETWEEN 1 AND 10000)),
  CONSTRAINT mortgage_rule_versions_cadence_valid CHECK (cadence IS NULL OR cadence IN ('weekly','every_14_days','twice_monthly','monthly')),
  CONSTRAINT mortgage_rule_versions_days_valid CHECK ((day_one IS NULL OR day_one BETWEEN 0 AND 31) AND
    (day_two IS NULL OR day_two BETWEEN 0 AND 31) AND application_day BETWEEN 0 AND 31),
  CONSTRAINT mortgage_rule_versions_application_valid CHECK (application_cadence IN ('monthly','bimonthly') AND
    (application_order IS NULL OR application_order IN ('fees_interest_principal','principal_only'))),
  CONSTRAINT mortgage_rule_versions_note_valid CHECK (note IS NULL OR length(note)<=2000),
  CONSTRAINT mortgage_rule_versions_effective_unique UNIQUE(series_id,effective_from)
);

CREATE FUNCTION prevent_mortgage_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'mortgage history is immutable'; END; $$;
CREATE TRIGGER mortgage_rates_immutable BEFORE UPDATE OR DELETE ON mortgage_rate_periods
  FOR EACH ROW EXECUTE FUNCTION prevent_mortgage_history_mutation();
CREATE TRIGGER mortgage_rule_versions_immutable BEFORE UPDATE OR DELETE ON mortgage_rule_versions
  FOR EACH ROW EXECUTE FUNCTION prevent_mortgage_history_mutation();

CREATE FUNCTION validate_mortgage_rule_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rule_kind text; owner_id bigint;
BEGIN
  SELECT kind,user_id INTO rule_kind,owner_id FROM mortgage_rule_series WHERE id=NEW.series_id;
  IF NOT FOUND OR owner_id<>NEW.user_id THEN RAISE EXCEPTION 'invalid mortgage rule owner'; END IF;
  IF rule_kind='employee' AND (NEW.amount_type<>'fixed' OR NEW.amount_minor IS NULL OR NEW.cadence IS NULL OR NEW.anchor_date IS NULL OR NEW.day_one IS NULL) THEN
    RAISE EXCEPTION 'employee rule requires a fixed amount and payroll schedule';
  ELSIF rule_kind='employer' AND ((NEW.amount_type='fixed' AND NEW.amount_minor IS NULL) OR
    (NEW.amount_type='salary_percent' AND (NEW.salary_base_minor IS NULL OR NEW.share_basis_points IS NULL))) THEN
    RAISE EXCEPTION 'employer rule requires a fixed amount or salary percentage';
  ELSIF rule_kind IN ('voluntary','fee') AND (NEW.amount_type<>'fixed' OR NEW.amount_minor IS NULL) THEN
    RAISE EXCEPTION 'voluntary and fee rules require a fixed amount';
  END IF;
  IF NEW.cadence='twice_monthly' AND (NEW.day_two IS NULL OR NEW.day_two=NEW.day_one) THEN
    RAISE EXCEPTION 'twice-monthly payroll days must be distinct';
  END IF;
  IF NEW.application_anchor_month IS NULL OR NEW.application_anchor_month<>date_trunc('month',NEW.application_anchor_month)::date THEN
    RAISE EXCEPTION 'application anchor must be the first day of a month';
  END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER mortgage_rule_versions_validate AFTER INSERT ON mortgage_rule_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_mortgage_rule_version();

CREATE FUNCTION protect_mortgage_baseline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.activated_at IS NOT NULL AND (NEW.original_principal_minor IS DISTINCT FROM OLD.original_principal_minor OR
    NEW.origination_date IS DISTINCT FROM OLD.origination_date OR NEW.term_months IS DISTINCT FROM OLD.term_months OR
    NEW.tracking_as_of IS DISTINCT FROM OLD.tracking_as_of OR NEW.opening_principal_minor IS DISTINCT FROM OLD.opening_principal_minor OR
    NEW.opening_interest_minor IS DISTINCT FROM OLD.opening_interest_minor OR NEW.opening_fees_minor IS DISTINCT FROM OLD.opening_fees_minor OR
    NEW.opening_unapplied_minor IS DISTINCT FROM OLD.opening_unapplied_minor OR NEW.activated_at IS DISTINCT FROM OLD.activated_at) THEN
    RAISE EXCEPTION 'mortgage baseline is immutable after activation';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER mortgages_protect_baseline BEFORE UPDATE ON mortgages FOR EACH ROW EXECUTE FUNCTION protect_mortgage_baseline();
