CREATE FUNCTION validate_income_allocation_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE event_row fund_allocation_events%ROWTYPE; event_id_value bigint;
  source_kind text; source_value bigint; allocated_value numeric;
BEGIN
  IF TG_TABLE_NAME = 'fund_allocation_events' THEN event_id_value := NEW.id;
  ELSE event_id_value := NEW.event_id; END IF;
  SELECT * INTO event_row FROM fund_allocation_events WHERE id = event_id_value;
  IF NOT FOUND OR event_row.kind <> 'income_allocation' THEN RETURN NEW; END IF;
  SELECT transaction.kind, entry.amount_minor INTO source_kind, source_value
    FROM transactions transaction JOIN ledger_entries entry ON entry.transaction_id = transaction.id
    JOIN accounts account ON account.ledger_account_id = entry.ledger_account_id
    WHERE transaction.user_id = event_row.user_id AND transaction.id = event_row.source_transaction_id
      AND account.id = event_row.source_account_id;
  SELECT COALESCE(sum(amount_minor::numeric), 0) INTO allocated_value
    FROM fund_allocation_entries WHERE event_id = event_row.id;
  IF source_kind <> 'income' OR source_value <> event_row.source_amount_minor OR
     allocated_value > event_row.source_amount_minor THEN
    RAISE EXCEPTION 'invalid income allocation source';
  END IF;
  RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER fund_income_event_source_validate AFTER INSERT ON fund_allocation_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_income_allocation_source();
CREATE CONSTRAINT TRIGGER fund_income_entry_source_validate AFTER INSERT ON fund_allocation_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_income_allocation_source();

CREATE OR REPLACE FUNCTION validate_scheduled_funding_occurrence() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE target_id bigint; total integer; share_count integer; mode_value text; invalid integer;
BEGIN
  IF TG_TABLE_NAME = 'scheduled_funding_occurrence_versions' THEN target_id := COALESCE(NEW.id, OLD.id);
  ELSE target_id := COALESCE(NEW.occurrence_version_id, OLD.occurrence_version_id); END IF;
  SELECT mode INTO mode_value FROM scheduled_funding_occurrence_versions WHERE id = target_id;
  SELECT COALESCE(sum(share.share_basis_points), 0), count(*),
    count(*) FILTER (WHERE fund.archived_at IS NOT NULL) INTO total, share_count, invalid
    FROM scheduled_funding_occurrence_shares share JOIN funds fund ON fund.id = share.fund_id
    WHERE share.occurrence_version_id = target_id;
  IF total > 10000 OR invalid <> 0 OR (mode_value = 'excluded' AND share_count <> 0) OR
     (mode_value = 'custom' AND share_count = 0) THEN
    RAISE EXCEPTION 'invalid occurrence funding shares';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
