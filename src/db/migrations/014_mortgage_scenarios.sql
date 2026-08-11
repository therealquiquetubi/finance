CREATE TABLE mortgage_scenarios (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id), mortgage_id bigint NOT NULL,
  name text NOT NULL, notes text, disable_baseline_voluntary boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT false, archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_scenario_mortgage_fk FOREIGN KEY(user_id,mortgage_id) REFERENCES mortgages(user_id,id),
  CONSTRAINT mortgage_scenario_user_id_id_unique UNIQUE(user_id,id),
  CONSTRAINT mortgage_scenario_name_valid CHECK(length(btrim(name)) BETWEEN 1 AND 100),
  CONSTRAINT mortgage_scenario_note_valid CHECK(notes IS NULL OR length(notes)<=4000)
);
CREATE UNIQUE INDEX mortgage_scenario_name_unique ON mortgage_scenarios(mortgage_id,lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX mortgage_scenario_active_unique ON mortgage_scenarios(mortgage_id) WHERE is_active AND archived_at IS NULL;

CREATE TABLE mortgage_scenario_components (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id), scenario_id bigint NOT NULL,
  kind text NOT NULL, amount_minor bigint NOT NULL, event_date date, start_date date, end_date date,
  day_of_month smallint, month_of_year smallint, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mortgage_component_scenario_fk FOREIGN KEY(user_id,scenario_id) REFERENCES mortgage_scenarios(user_id,id),
  CONSTRAINT mortgage_component_kind_valid CHECK(kind IN ('payroll_increase','monthly_extra','annual_extra','lump_sum')),
  CONSTRAINT mortgage_component_amount_valid CHECK(amount_minor>0),
  CONSTRAINT mortgage_component_dates_valid CHECK(end_date IS NULL OR (start_date IS NOT NULL AND end_date>=start_date)),
  CONSTRAINT mortgage_component_day_valid CHECK(day_of_month IS NULL OR day_of_month BETWEEN 0 AND 31),
  CONSTRAINT mortgage_component_month_valid CHECK(month_of_year IS NULL OR month_of_year BETWEEN 1 AND 12),
  CONSTRAINT mortgage_component_shape_valid CHECK(
    (kind='lump_sum' AND event_date IS NOT NULL) OR
    (kind='monthly_extra' AND start_date IS NOT NULL) OR
    (kind='annual_extra' AND start_date IS NOT NULL AND month_of_year IS NOT NULL) OR
    (kind='payroll_increase' AND start_date IS NOT NULL))
);
