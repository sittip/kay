-- File: backend/migrations/0026_asset_status_damaged.sql
-- ASSET HUB Phase 4: asset status DAMAGED (spec "Damaged").
--   * asset_status gains DAMAGED. An asset on a slot without a holder and outside a repair is IN_STOCK when
--     its condition is usable (NEW / GOOD / FAIR) and DAMAGED when it is DAMAGED / BROKEN — so a damaged
--     asset can never be issued (issues take IN_STOCK only). Enforced by chk_asset_in_stock / chk_asset_damaged.
--   * DAMAGED -> IN_STOCK (inspected: condition back to usable), REPAIR_REQUESTED, RETIRED, DISPOSED.
--     Entered from IN_STOCK (condition edited), ASSIGNED (returned broken), a repair status (closed /
--     cancelled / not repaired and still broken) and RETIRED (a retirement reversed).
--   * The type is rebuilt (not ALTER TYPE ... ADD VALUE): a value added in a transaction cannot be used in
--     the same transaction, and migrations run in one.
--   * Existing IN_STOCK assets in a DAMAGED / BROKEN condition become DAMAGED (one audit entry each).
-- Mirrored in docs/database/schema.sql (section 23).

-- Up Migration
DROP TRIGGER trg_asset_status_transition ON assets;
DROP FUNCTION fn_asset_status_transition();
DROP FUNCTION fn_asset_transition_allowed(asset_status, asset_status);
ALTER TABLE assets DROP CONSTRAINT chk_asset_in_stock, DROP CONSTRAINT chk_asset_assigned, DROP CONSTRAINT chk_asset_holder_status,
  DROP CONSTRAINT chk_asset_repair_custody, DROP CONSTRAINT chk_asset_disposed, DROP CONSTRAINT chk_asset_off_books,
  DROP CONSTRAINT chk_asset_retired, DROP CONSTRAINT chk_asset_voided;
ALTER TABLE repair_requests DROP CONSTRAINT chk_repair_status_before;
DROP INDEX idx_assets_warranty;
ALTER TABLE assets ALTER COLUMN status DROP DEFAULT;

INSERT INTO audit_logs(actor_id, actor_email, action, entity_type, entity_id, warehouse_id, old_values, new_values, request_id)
SELECT NULL, NULL, 'ASSET.STATUS_MIGRATED', 'assets', a.id, a.warehouse_id,
       jsonb_build_object('status', 'IN_STOCK', 'condition', a.condition),
       jsonb_build_object('status', 'DAMAGED', 'assetCode', a.asset_code::text, 'reason', 'migration 0026: damaged assets cannot be issued'),
       'migration-0026'
  FROM assets a WHERE a.status = 'IN_STOCK' AND a.condition IN ('DAMAGED', 'BROKEN');

CREATE TYPE asset_status_v4 AS ENUM (
  'IN_STOCK', 'ASSIGNED', 'DAMAGED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'RETIRED', 'DISPOSED'
);
ALTER TABLE assets ALTER COLUMN status TYPE asset_status_v4
  USING (CASE WHEN status = 'IN_STOCK' AND condition IN ('DAMAGED', 'BROKEN') THEN 'DAMAGED' ELSE status::text END)::asset_status_v4;
ALTER TABLE asset_history ALTER COLUMN from_status TYPE asset_status_v4 USING from_status::text::asset_status_v4;
ALTER TABLE asset_history ALTER COLUMN to_status TYPE asset_status_v4 USING to_status::text::asset_status_v4;
ALTER TABLE repair_requests ALTER COLUMN asset_status_before TYPE asset_status_v4 USING asset_status_before::text::asset_status_v4;
DROP TYPE asset_status;
ALTER TYPE asset_status_v4 RENAME TO asset_status;
ALTER TABLE assets ALTER COLUMN status SET DEFAULT 'IN_STOCK';

ALTER TABLE assets ADD CONSTRAINT chk_asset_in_stock CHECK (
  status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL AND condition NOT IN ('DAMAGED', 'BROKEN')));
ALTER TABLE assets ADD CONSTRAINT chk_asset_damaged CHECK (
  status <> 'DAMAGED' OR (location_id IS NOT NULL AND current_holder_id IS NULL AND condition IN ('DAMAGED', 'BROKEN')));
ALTER TABLE assets ADD CONSTRAINT chk_asset_assigned CHECK (
  status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_holder_status CHECK (
  current_holder_id IS NULL OR status IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'));
ALTER TABLE assets ADD CONSTRAINT chk_asset_repair_custody CHECK (
  status NOT IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
  OR ((location_id IS NOT NULL) <> (current_holder_id IS NOT NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_disposed CHECK ((status = 'DISPOSED') = (disposed_at IS NOT NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_off_books CHECK (
  status NOT IN ('RETIRED', 'DISPOSED') OR (location_id IS NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_retired CHECK (
  (status <> 'RETIRED' OR (retired_at IS NOT NULL AND retirement_code IS NOT NULL))
  AND (retired_at IS NULL OR status IN ('RETIRED', 'DISPOSED'))
  AND ((retired_at IS NULL) = (retirement_code IS NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_voided CHECK (voided_at IS NULL OR status = 'DISPOSED');
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_status_before CHECK (asset_status_before IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED'));
CREATE INDEX idx_assets_warranty ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'RETIRED');

-- The asset state machine (docs/asset-hub/05 §3.4). Repair statuses still need an open repair request.
CREATE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'         THEN p_to IN ('ASSIGNED', 'DAMAGED', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED')
    WHEN 'ASSIGNED'         THEN p_to IN ('IN_STOCK', 'DAMAGED', 'REPAIR_REQUESTED')
    WHEN 'DAMAGED'          THEN p_to IN ('IN_STOCK', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED')
    WHEN 'REPAIR_REQUESTED' THEN p_to IN ('UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'UNDER_REPAIR'     THEN p_to IN ('WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'WAITING_PARTS'    THEN p_to IN ('UNDER_REPAIR', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'REPAIRED'         THEN p_to IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'RETIRED'          THEN p_to IN ('IN_STOCK', 'DAMAGED', 'DISPOSED')
    ELSE false                                   -- DISPOSED is terminal
  END
$$;

CREATE FUNCTION fn_asset_status_transition() RETURNS trigger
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
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_asset_status_transition
  BEFORE UPDATE OF status ON assets
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fn_asset_status_transition();

-- Down Migration
-- DAMAGED assets go back to IN_STOCK (their condition stays DAMAGED / BROKEN, as before 0026).
DROP TRIGGER trg_asset_status_transition ON assets;
DROP FUNCTION fn_asset_status_transition();
DROP FUNCTION fn_asset_transition_allowed(asset_status, asset_status);
ALTER TABLE assets DROP CONSTRAINT chk_asset_in_stock, DROP CONSTRAINT chk_asset_damaged, DROP CONSTRAINT chk_asset_assigned,
  DROP CONSTRAINT chk_asset_holder_status, DROP CONSTRAINT chk_asset_repair_custody, DROP CONSTRAINT chk_asset_disposed,
  DROP CONSTRAINT chk_asset_off_books, DROP CONSTRAINT chk_asset_retired, DROP CONSTRAINT chk_asset_voided;
ALTER TABLE repair_requests DROP CONSTRAINT chk_repair_status_before;
DROP INDEX idx_assets_warranty;
ALTER TABLE assets ALTER COLUMN status DROP DEFAULT;

CREATE TYPE asset_status_v3 AS ENUM (
  'IN_STOCK', 'ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'RETIRED', 'DISPOSED'
);
CREATE FUNCTION fn_tmp_asset_status_v3(s asset_status) RETURNS asset_status_v3 LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE s::text WHEN 'DAMAGED' THEN 'IN_STOCK' ELSE s::text END)::asset_status_v3
$$;
ALTER TABLE assets ALTER COLUMN status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(status);
ALTER TABLE asset_history ALTER COLUMN from_status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(from_status);
ALTER TABLE asset_history ALTER COLUMN to_status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(to_status);
ALTER TABLE repair_requests ALTER COLUMN asset_status_before TYPE asset_status_v3 USING fn_tmp_asset_status_v3(asset_status_before);
DROP FUNCTION fn_tmp_asset_status_v3(asset_status);
DROP TYPE asset_status;
ALTER TYPE asset_status_v3 RENAME TO asset_status;
ALTER TABLE assets ALTER COLUMN status SET DEFAULT 'IN_STOCK';

ALTER TABLE assets ADD CONSTRAINT chk_asset_in_stock CHECK (
  status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_assigned CHECK (
  status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_holder_status CHECK (
  current_holder_id IS NULL OR status IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'));
ALTER TABLE assets ADD CONSTRAINT chk_asset_repair_custody CHECK (
  status NOT IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
  OR ((location_id IS NOT NULL) <> (current_holder_id IS NOT NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_disposed CHECK ((status = 'DISPOSED') = (disposed_at IS NOT NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_off_books CHECK (
  status NOT IN ('RETIRED', 'DISPOSED') OR (location_id IS NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_retired CHECK (
  (status <> 'RETIRED' OR (retired_at IS NOT NULL AND retirement_code IS NOT NULL))
  AND (retired_at IS NULL OR status IN ('RETIRED', 'DISPOSED'))
  AND ((retired_at IS NULL) = (retirement_code IS NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_voided CHECK (voided_at IS NULL OR status = 'DISPOSED');
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_status_before CHECK (asset_status_before IN ('IN_STOCK', 'ASSIGNED'));
CREATE INDEX idx_assets_warranty ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'RETIRED');

CREATE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'         THEN p_to IN ('ASSIGNED', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED')
    WHEN 'ASSIGNED'         THEN p_to IN ('IN_STOCK', 'REPAIR_REQUESTED')
    WHEN 'REPAIR_REQUESTED' THEN p_to IN ('UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED')
    WHEN 'UNDER_REPAIR'     THEN p_to IN ('WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED')
    WHEN 'WAITING_PARTS'    THEN p_to IN ('UNDER_REPAIR', 'REPAIRED', 'IN_STOCK', 'ASSIGNED')
    WHEN 'REPAIRED'         THEN p_to IN ('IN_STOCK', 'ASSIGNED')
    WHEN 'RETIRED'          THEN p_to IN ('IN_STOCK', 'DISPOSED')
    ELSE false
  END
$$;

CREATE FUNCTION fn_asset_status_transition() RETURNS trigger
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
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_asset_status_transition
  BEFORE UPDATE OF status ON assets
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fn_asset_status_transition();
