-- File: backend/migrations/0030_phase45_limits.sql
-- ASSET HUB: lifting the Phase 4-5 limitations (docs/asset-hub/06-roadmap.md §3).
--   1. Technicians issue / return spare parts themselves ("เบิกใช้อะไหล่ตามสิทธิ์"): permission repair.parts.issue,
--      granted to TECHNICIAN (and SUPER_ADMIN, INVENTORY_ADMIN). The API limits it to the technician assigned to the repair and to
--      warehouses the technician may operate; it does not open any other stock document.
--   2. A stock count records the condition of each counted asset (stock_count_items.counted_condition); posting
--      applies it (found assets come back in that condition, IN_STOCK <-> DAMAGED on the shelf).
--   3. A RETURN of an asset received as DAMAGED can be reversed: DAMAGED -> ASSIGNED is allowed only inside a
--      return reversal (transaction setting iams.return_reversal = 'on').

-- Up Migration
INSERT INTO permissions(code, module) VALUES ('repair.parts.issue', 'repair') ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, 'repair.parts.issue' FROM roles r WHERE r.code IN ('SUPER_ADMIN', 'INVENTORY_ADMIN', 'TECHNICIAN')
ON CONFLICT DO NOTHING;

ALTER TABLE stock_count_items ADD COLUMN counted_condition asset_condition;
ALTER TABLE stock_count_items ADD CONSTRAINT chk_count_item_condition
  CHECK (counted_condition IS NULL OR (asset_id IS NOT NULL AND counted_qty = 1));

CREATE OR REPLACE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- DAMAGED -> ASSIGNED is not a normal move (a damaged asset cannot be issued); only the reversal of a RETURN
  -- may do it, which sets iams.return_reversal for its own transaction (the return was recorded in error).
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status)
     AND NOT (OLD.status = 'DAMAGED' AND NEW.status = 'ASSIGNED' AND COALESCE(current_setting('iams.return_reversal', true), '') = 'on') THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED') AND NOT EXISTS (
       SELECT 1 FROM repair_requests r WHERE r.asset_id = NEW.id AND r.status NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair request to be %', OLD.asset_code, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

-- Down Migration
CREATE OR REPLACE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED') AND NOT EXISTS (
       SELECT 1 FROM repair_requests r WHERE r.asset_id = NEW.id AND r.status NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair request to be %', OLD.asset_code, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE stock_count_items DROP CONSTRAINT chk_count_item_condition;
ALTER TABLE stock_count_items DROP COLUMN counted_condition;

DELETE FROM role_permissions WHERE permission_code = 'repair.parts.issue';
DELETE FROM permissions WHERE code = 'repair.parts.issue';
