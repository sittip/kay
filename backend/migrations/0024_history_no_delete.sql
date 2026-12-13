-- File: backend/migrations/0024_history_no_delete.sql
-- ASSET HUB Phase 2 (data integrity, business rule 18: never delete receipt / issue / return /
-- transfer / repair history). The ledger, posted documents, asset_history and audit_logs were already
-- protected; these tables were not (no API deletes them, but plain SQL could):
--   repair_requests, repair_logs, repair_log_parts, repair_status_history  (repair history)
--   asset_assignments                                                      (who held an asset)
--   stock_adjustments                                                      (adjustment reasons)
--   stock_counts       (a posted count with no variance has no adjustment row, so the FK from
--                       stock_adjustments alone did not protect it; counts are cancelled, never deleted)
-- Rows can still be updated (statuses, closing an assignment); only DELETE and TRUNCATE are refused.
-- Mistakes are corrected by cancel / reverse / adjustment (business rule 19).

-- Up Migration
CREATE FUNCTION fn_history_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is history and cannot be deleted; cancel, reverse or adjust instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation', HINT = 'HISTORY_IMMUTABLE';
END $$;
CREATE TRIGGER trg_repair_requests_no_delete BEFORE DELETE ON repair_requests
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_requests_no_truncate BEFORE TRUNCATE ON repair_requests
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_logs_no_delete BEFORE DELETE ON repair_logs
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_logs_no_truncate BEFORE TRUNCATE ON repair_logs
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_log_parts_no_delete BEFORE DELETE ON repair_log_parts
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_log_parts_no_truncate BEFORE TRUNCATE ON repair_log_parts
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_status_history_no_delete BEFORE DELETE ON repair_status_history
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_status_history_no_truncate BEFORE TRUNCATE ON repair_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_asset_assignments_no_delete BEFORE DELETE ON asset_assignments
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_asset_assignments_no_truncate BEFORE TRUNCATE ON asset_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_adjustments_no_delete BEFORE DELETE ON stock_adjustments
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_adjustments_no_truncate BEFORE TRUNCATE ON stock_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_counts_no_delete BEFORE DELETE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_counts_no_truncate BEFORE TRUNCATE ON stock_counts
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();

-- Down Migration
DROP TRIGGER trg_stock_counts_no_truncate ON stock_counts;
DROP TRIGGER trg_stock_counts_no_delete ON stock_counts;
DROP TRIGGER trg_stock_adjustments_no_truncate ON stock_adjustments;
DROP TRIGGER trg_stock_adjustments_no_delete ON stock_adjustments;
DROP TRIGGER trg_asset_assignments_no_truncate ON asset_assignments;
DROP TRIGGER trg_asset_assignments_no_delete ON asset_assignments;
DROP TRIGGER trg_repair_status_history_no_truncate ON repair_status_history;
DROP TRIGGER trg_repair_status_history_no_delete ON repair_status_history;
DROP TRIGGER trg_repair_log_parts_no_truncate ON repair_log_parts;
DROP TRIGGER trg_repair_log_parts_no_delete ON repair_log_parts;
DROP TRIGGER trg_repair_logs_no_truncate ON repair_logs;
DROP TRIGGER trg_repair_logs_no_delete ON repair_logs;
DROP TRIGGER trg_repair_requests_no_truncate ON repair_requests;
DROP TRIGGER trg_repair_requests_no_delete ON repair_requests;
DROP FUNCTION fn_history_no_delete();
