-- File: backend/migrations/0016_asset_lifecycle.sql
-- Phase 7: Asset lifecycle rules enforced by the database.
--   * fn_asset_status_transition: only the transitions of the asset state machine (docs/05 §5.0) are
--     accepted, even from raw SQL. DISPOSED is terminal. IN_REPAIR is entered only while the asset has
--     an open repair and left only after that repair is closed, so "IN_REPAIR" and "open repair"
--     can never disagree.
--   * asset_repairs.status_before: the status a cancelled repair returns the asset to.
--   * idx_repairs_asset: repair history of one asset.
-- Mirrored in docs/database/schema.sql (section 14).

-- Up Migration
ALTER TABLE asset_repairs ADD COLUMN status_before asset_status;
ALTER TABLE asset_repairs ADD CONSTRAINT chk_repair_status_before
  CHECK (status_before IS NULL OR status_before IN ('IN_STOCK', 'DAMAGED'));
CREATE INDEX idx_repairs_asset ON asset_repairs(asset_id, sent_at DESC);

CREATE OR REPLACE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'  THEN p_to IN ('ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED')
    WHEN 'ASSIGNED'  THEN p_to IN ('IN_STOCK', 'DAMAGED', 'LOST')
    WHEN 'IN_REPAIR' THEN p_to IN ('IN_STOCK', 'DAMAGED')
    WHEN 'DAMAGED'   THEN p_to IN ('IN_STOCK', 'IN_REPAIR', 'DISPOSED', 'LOST')
    WHEN 'LOST'      THEN p_to IN ('IN_STOCK')
    ELSE false                                   -- DISPOSED is terminal
  END
$$;

CREATE OR REPLACE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status = 'IN_REPAIR' AND NOT EXISTS (
       SELECT 1 FROM asset_repairs r WHERE r.asset_id = NEW.id AND r.status IN ('OPEN', 'IN_PROGRESS')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair to be IN_REPAIR', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF OLD.status = 'IN_REPAIR' AND EXISTS (
       SELECT 1 FROM asset_repairs r WHERE r.asset_id = NEW.id AND r.status IN ('OPEN', 'IN_PROGRESS')) THEN
    RAISE EXCEPTION 'Asset % still has an open repair', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_asset_status_transition
  BEFORE UPDATE OF status ON assets
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fn_asset_status_transition();

-- Down Migration
DROP TRIGGER IF EXISTS trg_asset_status_transition ON assets;
DROP FUNCTION IF EXISTS fn_asset_status_transition();
DROP FUNCTION IF EXISTS fn_asset_transition_allowed(asset_status, asset_status);
DROP INDEX IF EXISTS idx_repairs_asset;
ALTER TABLE asset_repairs DROP CONSTRAINT IF EXISTS chk_repair_status_before;
ALTER TABLE asset_repairs DROP COLUMN IF EXISTS status_before;
