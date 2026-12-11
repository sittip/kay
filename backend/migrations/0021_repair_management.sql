-- File: backend/migrations/0021_repair_management.sql
-- V3-C: Repair Management (docs/12 §5).
--   * asset_status is rebuilt for V3: IN_STOCK, ASSIGNED, REPAIR_REQUESTED, UNDER_REPAIR, WAITING_PARTS,
--     REPAIRED, RETIRED, DISPOSED. Existing rows: IN_REPAIR -> UNDER_REPAIR, DAMAGED -> IN_STOCK (the
--     condition keeps DAMAGED / BROKEN), LOST -> RETIRED with retirement_code LOST.
--   * An asset in a repair status sits either on its slot (location, no holder) or with its holder
--     (an issued device reported broken by the employee), never both.
--   * repair_requests replaces asset_repairs (same ids, so asset_history.repair_id keeps pointing at
--     the right job). Numbers REP-YYYY-000001; the old RPR number is kept in legacy_no.
--   * repair_status_history, repair_logs, repair_log_parts (quantity only), notifications (in-app),
--     attachments.tag (BEFORE / AFTER photos).
--   * fn_next_document_no gains p_width; role permissions move from asset.repair to repair.*.
-- Mirrored in docs/database/schema.sql (section 18).

-- Up Migration
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'REPAIR_REQUESTED';
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'REPAIR_UPDATED';
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'REPAIR_CLOSED';
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'RETIRED';

-- ---------------------------------------------------------------- numbering: optional width
DROP FUNCTION fn_next_document_no(text, text);
CREATE FUNCTION fn_next_document_no(p_prefix text, p_period text DEFAULT to_char(now(), 'YYYYMM'), p_width int DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO document_sequences(prefix, period, last_value)
  VALUES (p_prefix, p_period, 1)
  ON CONFLICT (prefix, period)
  DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
  RETURNING last_value INTO v;
  IF p_period = '' THEN
    RETURN p_prefix || '-' || lpad(v::text, coalesce(p_width, 6), '0');
  END IF;
  RETURN p_prefix || '-' || p_period || '-' || lpad(v::text, coalesce(p_width, 5), '0');
END $$;

-- ---------------------------------------------------------------- asset status rebuild
DROP TRIGGER trg_asset_status_transition ON assets;
DROP FUNCTION fn_asset_status_transition();
DROP FUNCTION fn_asset_transition_allowed(asset_status, asset_status);
ALTER TABLE assets DROP CONSTRAINT chk_asset_in_stock;
ALTER TABLE assets DROP CONSTRAINT chk_asset_assigned;
ALTER TABLE assets DROP CONSTRAINT chk_asset_holder_only_assigned;
ALTER TABLE assets DROP CONSTRAINT chk_asset_disposed;
ALTER TABLE assets DROP CONSTRAINT chk_asset_disposed_no_location;
ALTER TABLE assets DROP CONSTRAINT chk_asset_custody;
ALTER TABLE assets DROP CONSTRAINT chk_asset_voided;
DROP INDEX idx_assets_warranty;
ALTER TABLE asset_repairs DROP CONSTRAINT chk_repair_status_before;
ALTER TABLE asset_repairs DROP COLUMN status_before;

CREATE TYPE asset_retirement_code AS ENUM ('LOST', 'UNREPAIRABLE', 'OBSOLETE', 'OTHER');
ALTER TABLE assets ADD COLUMN retired_at timestamptz;
ALTER TABLE assets ADD COLUMN retirement_code asset_retirement_code;
ALTER TABLE assets ADD COLUMN retirement_note text;
UPDATE assets SET retired_at = updated_at, retirement_code = 'LOST' WHERE status = 'LOST';
UPDATE assets SET condition = 'DAMAGED' WHERE status = 'DAMAGED' AND condition NOT IN ('DAMAGED', 'BROKEN');

CREATE TYPE asset_status_v3 AS ENUM (
  'IN_STOCK', 'ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'RETIRED', 'DISPOSED'
);
CREATE FUNCTION fn_tmp_asset_status_v3(s asset_status) RETURNS asset_status_v3 LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE s::text WHEN 'IN_REPAIR' THEN 'UNDER_REPAIR' WHEN 'DAMAGED' THEN 'IN_STOCK' WHEN 'LOST' THEN 'RETIRED' ELSE s::text END)::asset_status_v3
$$;
ALTER TABLE assets ALTER COLUMN status DROP DEFAULT;
ALTER TABLE assets ALTER COLUMN status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(status);
ALTER TABLE asset_history ALTER COLUMN from_status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(from_status);
ALTER TABLE asset_history ALTER COLUMN to_status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(to_status);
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
CREATE INDEX idx_assets_warranty ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'RETIRED');

-- Assets on a slot hold stock there, whatever their status (in stock or in repair at the slot).
CREATE OR REPLACE FUNCTION fn_location_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_active boolean;
  warehouse_active boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.warehouse_id <> OLD.warehouse_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.level <> OLD.level THEN
      RAISE EXCEPTION 'The position of location % in the tree cannot change', OLD.full_code
        USING ERRCODE = 'check_violation', HINT = 'LOCATION_STRUCTURE_LOCKED';
    END IF;
    IF OLD.is_active AND NOT NEW.is_active THEN
      IF EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = NEW.id AND b.quantity > 0)
         OR EXISTS (SELECT 1 FROM assets a WHERE a.location_id = NEW.id) THEN
        RAISE EXCEPTION 'Location % still holds stock', NEW.full_code
          USING ERRCODE = 'check_violation', HINT = 'LOCATION_HAS_STOCK';
      END IF;
    END IF;
  END IF;

  IF NEW.is_active AND (TG_OP = 'INSERT' OR NOT OLD.is_active) THEN
    SELECT is_active INTO warehouse_active FROM warehouses WHERE id = NEW.warehouse_id FOR SHARE;
    IF NOT warehouse_active THEN
      RAISE EXCEPTION 'Warehouse of location % is inactive', NEW.full_code
        USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_INACTIVE';
    END IF;
    IF NEW.parent_id IS NOT NULL THEN
      SELECT is_active INTO parent_active FROM warehouse_locations WHERE id = NEW.parent_id FOR SHARE;
      IF NOT parent_active THEN
        RAISE EXCEPTION 'Parent of location % is inactive', NEW.full_code
          USING ERRCODE = 'check_violation', HINT = 'LOCATION_PARENT_INACTIVE';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION fn_warehouse_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'Warehouse code % cannot change', OLD.code
      USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_CODE_LOCKED';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active THEN
    IF EXISTS (SELECT 1 FROM stock_balances b WHERE b.warehouse_id = NEW.id AND b.quantity > 0)
       OR EXISTS (SELECT 1 FROM assets a WHERE a.warehouse_id = NEW.id AND a.location_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Warehouse % still holds stock', NEW.code
        USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_HAS_STOCK';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- repair requests
CREATE TYPE repair_problem_type AS ENUM (
  'POWER_FAILURE', 'HARDWARE_FAILURE', 'NETWORK_PROBLEM', 'DISPLAY_PROBLEM', 'SOFTWARE_PROBLEM', 'PHYSICAL_DAMAGE', 'OTHER'
);
CREATE TYPE repair_priority AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
CREATE TYPE repair_request_status AS ENUM (
  'REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS', 'COMPLETED', 'CLOSED', 'CANCELLED'
);
CREATE TYPE repair_outcome AS ENUM ('REPAIRED', 'NOT_REPAIRED');

CREATE TABLE repair_requests (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_no              text NOT NULL UNIQUE,
  legacy_no              text UNIQUE,
  asset_id               uuid NOT NULL REFERENCES assets(id),
  reporter_id            uuid NOT NULL REFERENCES users(id),
  department_id          uuid REFERENCES departments(id),
  warehouse_id           uuid REFERENCES warehouses(id),
  problem_type           repair_problem_type NOT NULL DEFAULT 'OTHER',
  problem_detail         text NOT NULL,
  priority               repair_priority NOT NULL DEFAULT 'NORMAL',
  status                 repair_request_status NOT NULL DEFAULT 'REPAIR_REQUESTED',
  asset_status_before    asset_status NOT NULL,
  assigned_technician_id uuid REFERENCES users(id),
  outcome                repair_outcome,
  result                 text,
  condition_after        asset_condition,
  vendor_name            text,
  supplier_id            uuid REFERENCES suppliers(id),
  is_warranty_claim      boolean NOT NULL DEFAULT false,
  reported_at            timestamptz NOT NULL DEFAULT now(),
  due_at                 timestamptz NOT NULL,
  received_at            timestamptz,
  started_at             timestamptz,
  completed_at           timestamptz,
  completed_by           uuid REFERENCES users(id),
  closed_at              timestamptz,
  closed_by              uuid REFERENCES users(id),
  cancelled_at           timestamptz,
  cancelled_by           uuid REFERENCES users(id),
  cancel_reason          text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  version                bigint NOT NULL DEFAULT 1,
  CONSTRAINT chk_repair_status_before CHECK (asset_status_before IN ('IN_STOCK', 'ASSIGNED')),
  CONSTRAINT chk_repair_due CHECK (due_at >= reported_at),
  CONSTRAINT chk_repair_completed CHECK (
    status NOT IN ('COMPLETED', 'CLOSED') OR (completed_at IS NOT NULL AND outcome IS NOT NULL AND condition_after IS NOT NULL)),
  CONSTRAINT chk_repair_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL AND closed_by IS NOT NULL)),
  CONSTRAINT chk_repair_cancelled CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE UNIQUE INDEX uq_repair_active_asset ON repair_requests(asset_id)
  WHERE status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS');
CREATE INDEX idx_repair_requests_asset ON repair_requests(asset_id, reported_at DESC);
CREATE INDEX idx_repair_requests_status ON repair_requests(status, due_at);
CREATE INDEX idx_repair_requests_reporter ON repair_requests(reporter_id, reported_at DESC);
CREATE INDEX idx_repair_requests_technician ON repair_requests(assigned_technician_id) WHERE assigned_technician_id IS NOT NULL;
CREATE INDEX idx_repair_requests_warehouse ON repair_requests(warehouse_id);
CREATE TRIGGER trg_repair_requests_updated_at BEFORE UPDATE ON repair_requests
  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TABLE repair_status_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_id    uuid NOT NULL REFERENCES repair_requests(id),
  from_status  repair_request_status,
  to_status    repair_request_status NOT NULL,
  remark       text,
  changed_by   uuid NOT NULL REFERENCES users(id),
  changed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_repair_status_history ON repair_status_history(repair_id, changed_at);

CREATE TABLE repair_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_id     uuid NOT NULL REFERENCES repair_requests(id),
  inspected_at  timestamptz NOT NULL DEFAULT now(),
  performed_by  uuid NOT NULL REFERENCES users(id),
  findings      text,
  action_taken  text,
  result        text,
  remarks       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid NOT NULL REFERENCES users(id),
  CONSTRAINT chk_repair_log_content CHECK (coalesce(findings, action_taken, result, remarks) IS NOT NULL)
);
CREATE INDEX idx_repair_logs ON repair_logs(repair_id, inspected_at);

CREATE TABLE repair_log_parts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  log_id      uuid NOT NULL REFERENCES repair_logs(id) ON DELETE CASCADE,
  part_name   text NOT NULL,
  quantity    numeric(18,4) NOT NULL,
  unit        text,
  product_id  uuid REFERENCES products(id),
  CONSTRAINT chk_repair_part_qty CHECK (quantity > 0)
);
CREATE INDEX idx_repair_log_parts ON repair_log_parts(log_id);

-- Existing repairs: same ids, numbered by reporting order within each year.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM asset_repairs ORDER BY sent_at, repair_no LOOP
    INSERT INTO repair_requests(
      id, repair_no, legacy_no, asset_id, reporter_id, warehouse_id, problem_type, problem_detail, priority, status,
      asset_status_before, outcome, result, condition_after, vendor_name, supplier_id, is_warranty_claim,
      reported_at, due_at, received_at, started_at, completed_at, completed_by, closed_at, closed_by,
      cancelled_at, cancelled_by, cancel_reason, created_at)
    SELECT r.id,
           fn_next_document_no('REP', to_char(r.sent_at AT TIME ZONE 'Asia/Bangkok', 'YYYY'), 6),
           r.repair_no, r.asset_id, r.created_by, a.warehouse_id, 'OTHER', r.problem, 'NORMAL',
           CASE r.status::text WHEN 'COMPLETED' THEN 'CLOSED' WHEN 'CANCELLED' THEN 'CANCELLED' ELSE 'UNDER_REPAIR' END::repair_request_status,
           'IN_STOCK',
           CASE WHEN r.status = 'COMPLETED' THEN
             CASE WHEN r.condition_after IN ('DAMAGED', 'BROKEN') THEN 'NOT_REPAIRED' ELSE 'REPAIRED' END::repair_outcome END,
           CASE WHEN r.status = 'COMPLETED' THEN r.result END,
           r.condition_after, r.vendor_name, r.supplier_id, r.is_warranty_claim,
           r.sent_at, r.sent_at + interval '168 hours', r.sent_at, r.sent_at,
           CASE WHEN r.status = 'COMPLETED' THEN r.completed_at END,
           CASE WHEN r.status = 'COMPLETED' THEN r.completed_by END,
           CASE WHEN r.status = 'COMPLETED' THEN r.completed_at END,
           CASE WHEN r.status = 'COMPLETED' THEN coalesce(r.completed_by, r.created_by) END,
           CASE WHEN r.status = 'CANCELLED' THEN coalesce(r.completed_at, r.created_at) END,
           CASE WHEN r.status = 'CANCELLED' THEN coalesce(r.completed_by, r.created_by) END,
           CASE WHEN r.status = 'CANCELLED' THEN coalesce(r.result, '-') END,
           r.created_at
      FROM assets a WHERE a.id = r.asset_id;
  END LOOP;
END $$;
INSERT INTO repair_status_history(repair_id, from_status, to_status, remark, changed_by, changed_at)
SELECT id, NULL, status, 'migrated from ' || legacy_no, reporter_id, coalesce(closed_at, cancelled_at, reported_at)
  FROM repair_requests;

ALTER TABLE asset_history DROP CONSTRAINT asset_history_repair_id_fkey;
ALTER TABLE asset_history ADD CONSTRAINT asset_history_repair_id_fkey FOREIGN KEY (repair_id) REFERENCES repair_requests(id);
DROP TABLE asset_repairs;
DROP TYPE repair_status;

-- Exactly the transitions of the V3 asset state machine (docs/05 §5.0). Repair statuses are entered
-- only with a repair request that is not closed / cancelled, and left for service only once no
-- request is still active.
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

-- ---------------------------------------------------------------- notifications & attachments
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type         text NOT NULL,
  title        text NOT NULL,
  body         text,
  link         text,
  entity_type  text,
  entity_id    uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz
);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX idx_notifications_unread ON notifications(user_id) WHERE read_at IS NULL;

ALTER TABLE attachments ADD COLUMN tag text;
ALTER TABLE attachments ADD CONSTRAINT chk_attachment_tag CHECK (tag IS NULL OR tag IN ('BEFORE', 'AFTER'));

-- ---------------------------------------------------------------- role permissions
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.manage","repair.assign","repair.close","asset.override"]'::jsonb
 WHERE code = 'INVENTORY_ADMIN';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read"]'::jsonb
 WHERE code = 'WAREHOUSE_STAFF';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.assign","repair.close"]'::jsonb
 WHERE code = 'ASSET_OFFICER';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.manage","repair.close"]'::jsonb
 WHERE code = 'TECHNICIAN';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request"]'::jsonb
 WHERE code = 'EMPLOYEE';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.read"]'::jsonb
 WHERE code = 'VIEWER';
-- Custom roles that could repair keep an equivalent: request, read and manage.
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.manage"]'::jsonb
 WHERE permissions ? 'asset.repair';
-- jsonb || keeps duplicates; make each list unique again.
UPDATE roles SET permissions = (SELECT jsonb_agg(DISTINCT p) FROM jsonb_array_elements_text(permissions) p)
 WHERE jsonb_array_length(permissions) > 0;

-- Down Migration
-- Approximate reverse: repair requests go back to asset_repairs (problem detail, RPR number when known),
-- REPAIR_REQUESTED / WAITING_PARTS / UNDER_REPAIR assets become IN_REPAIR, REPAIRED -> IN_STOCK,
-- RETIRED -> LOST. Assets in repair with a holder cannot be represented and stop the rollback.
UPDATE roles SET permissions = (SELECT coalesce(jsonb_agg(DISTINCT p), '[]'::jsonb) FROM jsonb_array_elements_text(
         (permissions - 'repair.request' - 'repair.read' - 'repair.manage' - 'repair.assign' - 'repair.close' - 'asset.override')
         || CASE WHEN permissions ?| array['repair.manage', 'repair.close'] THEN '["asset.repair"]'::jsonb ELSE '[]'::jsonb END) p)
 WHERE permissions ?| array['repair.request', 'repair.read', 'repair.manage', 'repair.assign', 'repair.close', 'asset.override'];

ALTER TABLE attachments DROP CONSTRAINT IF EXISTS chk_attachment_tag;
ALTER TABLE attachments DROP COLUMN IF EXISTS tag;
DROP TABLE IF EXISTS notifications;

DROP TRIGGER trg_asset_status_transition ON assets;
DROP FUNCTION fn_asset_status_transition();
DROP FUNCTION fn_asset_transition_allowed(asset_status, asset_status);

CREATE TYPE repair_status AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');
CREATE TABLE asset_repairs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_no        text NOT NULL UNIQUE,
  asset_id         uuid NOT NULL REFERENCES assets(id),
  status           repair_status NOT NULL DEFAULT 'OPEN',
  problem          text NOT NULL,
  vendor_name      text,
  supplier_id      uuid REFERENCES suppliers(id),
  is_warranty_claim boolean NOT NULL DEFAULT false,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  result           text,
  condition_after  asset_condition,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id),
  completed_by     uuid REFERENCES users(id),
  CONSTRAINT chk_repair_completed CHECK (status <> 'COMPLETED' OR (completed_at IS NOT NULL AND condition_after IS NOT NULL))
);
CREATE UNIQUE INDEX uq_asset_open_repair ON asset_repairs(asset_id) WHERE status IN ('OPEN', 'IN_PROGRESS');
CREATE INDEX idx_repairs_status ON asset_repairs(status);
INSERT INTO asset_repairs(id, repair_no, asset_id, status, problem, vendor_name, supplier_id, is_warranty_claim, sent_at,
                          completed_at, result, condition_after, created_at, created_by, completed_by)
SELECT id, coalesce(legacy_no, repair_no), asset_id,
       CASE WHEN status IN ('COMPLETED', 'CLOSED') THEN 'COMPLETED' WHEN status = 'CANCELLED' THEN 'CANCELLED' ELSE 'IN_PROGRESS' END::repair_status,
       problem_detail, vendor_name, supplier_id, is_warranty_claim, reported_at,
       CASE WHEN status IN ('COMPLETED', 'CLOSED') THEN completed_at WHEN status = 'CANCELLED' THEN cancelled_at END,
       CASE WHEN status = 'CANCELLED' THEN cancel_reason ELSE result END,
       condition_after, created_at, reporter_id,
       CASE WHEN status IN ('COMPLETED', 'CLOSED') THEN completed_by WHEN status = 'CANCELLED' THEN cancelled_by END
  FROM repair_requests;
ALTER TABLE asset_history DROP CONSTRAINT asset_history_repair_id_fkey;
ALTER TABLE asset_history ADD CONSTRAINT asset_history_repair_id_fkey FOREIGN KEY (repair_id) REFERENCES asset_repairs(id);
DROP TABLE repair_log_parts;
DROP TABLE repair_logs;
DROP TABLE repair_status_history;
DROP TABLE repair_requests;
DROP TYPE repair_outcome;
DROP TYPE repair_request_status;
DROP TYPE repair_priority;
DROP TYPE repair_problem_type;

ALTER TABLE assets DROP CONSTRAINT chk_asset_in_stock;
ALTER TABLE assets DROP CONSTRAINT chk_asset_assigned;
ALTER TABLE assets DROP CONSTRAINT chk_asset_holder_status;
ALTER TABLE assets DROP CONSTRAINT chk_asset_repair_custody;
ALTER TABLE assets DROP CONSTRAINT chk_asset_disposed;
ALTER TABLE assets DROP CONSTRAINT chk_asset_off_books;
ALTER TABLE assets DROP CONSTRAINT chk_asset_retired;
ALTER TABLE assets DROP CONSTRAINT chk_asset_voided;
DROP INDEX idx_assets_warranty;

CREATE TYPE asset_status_v2 AS ENUM ('IN_STOCK', 'ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED');
CREATE FUNCTION fn_tmp_asset_status_v2(s asset_status) RETURNS asset_status_v2 LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE s::text WHEN 'REPAIR_REQUESTED' THEN 'IN_REPAIR' WHEN 'UNDER_REPAIR' THEN 'IN_REPAIR'
                       WHEN 'WAITING_PARTS' THEN 'IN_REPAIR' WHEN 'REPAIRED' THEN 'IN_STOCK' WHEN 'RETIRED' THEN 'LOST'
                       ELSE s::text END)::asset_status_v2
$$;
ALTER TABLE assets ALTER COLUMN status DROP DEFAULT;
ALTER TABLE assets ALTER COLUMN status TYPE asset_status_v2 USING fn_tmp_asset_status_v2(status);
ALTER TABLE asset_history ALTER COLUMN from_status TYPE asset_status_v2 USING fn_tmp_asset_status_v2(from_status);
ALTER TABLE asset_history ALTER COLUMN to_status TYPE asset_status_v2 USING fn_tmp_asset_status_v2(to_status);
DROP FUNCTION fn_tmp_asset_status_v2(asset_status);
DROP TYPE asset_status;
ALTER TYPE asset_status_v2 RENAME TO asset_status;
ALTER TABLE assets ALTER COLUMN status SET DEFAULT 'IN_STOCK';
UPDATE assets SET status = 'DAMAGED' WHERE status = 'IN_STOCK' AND condition IN ('DAMAGED', 'BROKEN');
ALTER TABLE assets DROP COLUMN retirement_note;
ALTER TABLE assets DROP COLUMN retirement_code;
ALTER TABLE assets DROP COLUMN retired_at;
DROP TYPE asset_retirement_code;

ALTER TABLE assets ADD CONSTRAINT chk_asset_in_stock CHECK (
  status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_assigned CHECK (
  status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_holder_only_assigned CHECK (
  current_holder_id IS NULL OR status = 'ASSIGNED');
ALTER TABLE assets ADD CONSTRAINT chk_asset_disposed CHECK (
  (status = 'DISPOSED') = (disposed_at IS NOT NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_disposed_no_location CHECK (
  status NOT IN ('DISPOSED', 'LOST') OR location_id IS NULL);
ALTER TABLE assets ADD CONSTRAINT chk_asset_custody CHECK (
  status NOT IN ('IN_REPAIR', 'DAMAGED') OR (location_id IS NOT NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_voided CHECK (voided_at IS NULL OR status = 'DISPOSED');
CREATE INDEX idx_assets_warranty ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'LOST');

ALTER TABLE asset_repairs ADD COLUMN status_before asset_status;
ALTER TABLE asset_repairs ADD CONSTRAINT chk_repair_status_before
  CHECK (status_before IS NULL OR status_before IN ('IN_STOCK', 'DAMAGED'));
CREATE INDEX idx_repairs_asset ON asset_repairs(asset_id, sent_at DESC);

CREATE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'  THEN p_to IN ('ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED')
    WHEN 'ASSIGNED'  THEN p_to IN ('IN_STOCK', 'DAMAGED', 'LOST')
    WHEN 'IN_REPAIR' THEN p_to IN ('IN_STOCK', 'DAMAGED')
    WHEN 'DAMAGED'   THEN p_to IN ('IN_STOCK', 'IN_REPAIR', 'DISPOSED', 'LOST')
    WHEN 'LOST'      THEN p_to IN ('IN_STOCK')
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

CREATE OR REPLACE FUNCTION fn_location_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_active boolean;
  warehouse_active boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.warehouse_id <> OLD.warehouse_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NEW.level <> OLD.level THEN
      RAISE EXCEPTION 'The position of location % in the tree cannot change', OLD.full_code
        USING ERRCODE = 'check_violation', HINT = 'LOCATION_STRUCTURE_LOCKED';
    END IF;
    IF OLD.is_active AND NOT NEW.is_active THEN
      IF EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = NEW.id AND b.quantity > 0)
         OR EXISTS (SELECT 1 FROM assets a WHERE a.location_id = NEW.id AND a.status IN ('IN_STOCK', 'IN_REPAIR', 'DAMAGED')) THEN
        RAISE EXCEPTION 'Location % still holds stock', NEW.full_code
          USING ERRCODE = 'check_violation', HINT = 'LOCATION_HAS_STOCK';
      END IF;
    END IF;
  END IF;

  IF NEW.is_active AND (TG_OP = 'INSERT' OR NOT OLD.is_active) THEN
    SELECT is_active INTO warehouse_active FROM warehouses WHERE id = NEW.warehouse_id FOR SHARE;
    IF NOT warehouse_active THEN
      RAISE EXCEPTION 'Warehouse of location % is inactive', NEW.full_code
        USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_INACTIVE';
    END IF;
    IF NEW.parent_id IS NOT NULL THEN
      SELECT is_active INTO parent_active FROM warehouse_locations WHERE id = NEW.parent_id FOR SHARE;
      IF NOT parent_active THEN
        RAISE EXCEPTION 'Parent of location % is inactive', NEW.full_code
          USING ERRCODE = 'check_violation', HINT = 'LOCATION_PARENT_INACTIVE';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION fn_warehouse_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'Warehouse code % cannot change', OLD.code
      USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_CODE_LOCKED';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active THEN
    IF EXISTS (SELECT 1 FROM stock_balances b WHERE b.warehouse_id = NEW.id AND b.quantity > 0)
       OR EXISTS (SELECT 1 FROM assets a WHERE a.warehouse_id = NEW.id AND a.status IN ('IN_STOCK', 'IN_REPAIR', 'DAMAGED')) THEN
      RAISE EXCEPTION 'Warehouse % still holds stock', NEW.code
        USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_HAS_STOCK';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP FUNCTION fn_next_document_no(text, text, int);
CREATE FUNCTION fn_next_document_no(p_prefix text, p_period text DEFAULT to_char(now(), 'YYYYMM'))
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO document_sequences(prefix, period, last_value)
  VALUES (p_prefix, p_period, 1)
  ON CONFLICT (prefix, period)
  DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
  RETURNING last_value INTO v;
  IF p_period = '' THEN
    RETURN p_prefix || '-' || lpad(v::text, 6, '0');
  END IF;
  RETURN p_prefix || '-' || p_period || '-' || lpad(v::text, 5, '0');
END $$;
-- asset_event_type keeps its V3 values (enum values cannot be dropped); they are unused after rollback.
