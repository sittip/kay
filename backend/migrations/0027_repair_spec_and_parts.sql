-- File: backend/migrations/0027_repair_spec_and_parts.sql
-- ASSET HUB Phase 5: repair workflow per spec and spare parts that move real stock.
--   * repair_request_status gains DIAGNOSING (spec "Diagnosing", between Received and In Progress) and
--     UNREPAIRABLE (spec "Unrepairable": a request completed with outcome NOT_REPAIRED). COMPLETED now always
--     means repaired. The codes of the other statuses stay (display names follow the spec: New = REPAIR_REQUESTED,
--     In Progress = UNDER_REPAIR). Open requests already COMPLETED / NOT_REPAIRED become UNREPAIRABLE (audited).
--     The type is rebuilt (a value added with ALTER TYPE cannot be used in the same transaction).
--   * repair_requests.diagnosed_at: when diagnosis started.
--   * stock_transactions.repair_id: spare parts are issued (STOCK_OUT) and unused ones returned (RETURN) through
--     the stock engine, as normal documents linked to the repair. A parts issue needs a request still being
--     worked on (RECEIVED, DIAGNOSING, UNDER_REPAIR, WAITING_PARTS) — checked here for every writer.
-- Mirrored in docs/database/schema.sql (section 24).

-- Up Migration
ALTER TABLE repair_requests DROP CONSTRAINT chk_repair_completed, DROP CONSTRAINT chk_repair_closed, DROP CONSTRAINT chk_repair_cancelled;
DROP INDEX uq_repair_active_asset;
DROP INDEX idx_repair_requests_status;
ALTER TABLE repair_requests ALTER COLUMN status DROP DEFAULT;

INSERT INTO audit_logs(actor_id, actor_email, action, entity_type, entity_id, warehouse_id, old_values, new_values, request_id)
SELECT NULL, NULL, 'REPAIR.STATUS_MIGRATED', 'repair_requests', r.id, r.warehouse_id,
       jsonb_build_object('status', 'COMPLETED', 'outcome', r.outcome),
       jsonb_build_object('status', 'UNREPAIRABLE', 'repairNo', r.repair_no, 'reason', 'migration 0027: not repaired = Unrepairable'),
       'migration-0027'
  FROM repair_requests r WHERE r.status = 'COMPLETED' AND r.outcome = 'NOT_REPAIRED';

CREATE TYPE repair_request_status_v2 AS ENUM (
  'REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS', 'COMPLETED', 'UNREPAIRABLE', 'CLOSED', 'CANCELLED'
);
ALTER TABLE repair_requests ALTER COLUMN status TYPE repair_request_status_v2
  USING (CASE WHEN status = 'COMPLETED' AND outcome = 'NOT_REPAIRED' THEN 'UNREPAIRABLE' ELSE status::text END)::repair_request_status_v2;
ALTER TABLE repair_status_history ALTER COLUMN from_status TYPE repair_request_status_v2 USING from_status::text::repair_request_status_v2;
ALTER TABLE repair_status_history ALTER COLUMN to_status TYPE repair_request_status_v2 USING to_status::text::repair_request_status_v2;
DROP TYPE repair_request_status;
ALTER TYPE repair_request_status_v2 RENAME TO repair_request_status;
ALTER TABLE repair_requests ALTER COLUMN status SET DEFAULT 'REPAIR_REQUESTED';
ALTER TABLE repair_requests ADD COLUMN diagnosed_at timestamptz;

ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_completed CHECK (
  status NOT IN ('COMPLETED', 'UNREPAIRABLE', 'CLOSED') OR (completed_at IS NOT NULL AND outcome IS NOT NULL AND condition_after IS NOT NULL));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_outcome_status CHECK (
  (status <> 'COMPLETED' OR outcome = 'REPAIRED') AND (status <> 'UNREPAIRABLE' OR outcome = 'NOT_REPAIRED'));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL AND closed_by IS NOT NULL));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_cancelled CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL));
CREATE UNIQUE INDEX uq_repair_active_asset ON repair_requests(asset_id)
  WHERE status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS');
CREATE INDEX idx_repair_requests_status ON repair_requests(status, due_at);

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

-- Spare parts: stock documents of a repair.
ALTER TABLE stock_transactions ADD COLUMN repair_id uuid REFERENCES repair_requests(id) ON DELETE RESTRICT;
ALTER TABLE stock_transactions ADD CONSTRAINT chk_tx_repair_type CHECK (repair_id IS NULL OR transaction_type IN ('STOCK_OUT', 'RETURN'));
CREATE INDEX idx_stock_transactions_repair ON stock_transactions(repair_id) WHERE repair_id IS NOT NULL;

CREATE FUNCTION fn_tx_repair_parts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s repair_request_status;
BEGIN
  SELECT status INTO s FROM repair_requests WHERE id = NEW.repair_id;
  IF NEW.transaction_type = 'STOCK_OUT' AND s NOT IN ('RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS') THEN
    RAISE EXCEPTION 'Spare parts can be issued only while the repair is being worked on (status %)', s
      USING ERRCODE = 'check_violation', HINT = 'REPAIR_INVALID_STATUS';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_tx_repair_parts_guard
  BEFORE INSERT ON stock_transactions
  FOR EACH ROW WHEN (NEW.repair_id IS NOT NULL)
  EXECUTE FUNCTION fn_tx_repair_parts_guard();

-- Down Migration
-- DIAGNOSING goes back to RECEIVED, UNREPAIRABLE to COMPLETED (outcome NOT_REPAIRED keeps the meaning).
-- Parts documents stay; only their link to the repair is dropped.
DROP TRIGGER trg_tx_repair_parts_guard ON stock_transactions;
DROP FUNCTION fn_tx_repair_parts_guard();
DROP INDEX idx_stock_transactions_repair;
ALTER TABLE stock_transactions DROP CONSTRAINT chk_tx_repair_type;
ALTER TABLE stock_transactions DROP COLUMN repair_id;

ALTER TABLE repair_requests DROP CONSTRAINT chk_repair_completed, DROP CONSTRAINT chk_repair_outcome_status,
  DROP CONSTRAINT chk_repair_closed, DROP CONSTRAINT chk_repair_cancelled;
DROP INDEX uq_repair_active_asset;
DROP INDEX idx_repair_requests_status;
ALTER TABLE repair_requests ALTER COLUMN status DROP DEFAULT;
ALTER TABLE repair_requests DROP COLUMN diagnosed_at;

CREATE TYPE repair_request_status_v1 AS ENUM (
  'REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS', 'COMPLETED', 'CLOSED', 'CANCELLED'
);
CREATE FUNCTION fn_tmp_repair_status_v1(s repair_request_status) RETURNS repair_request_status_v1 LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE s::text WHEN 'DIAGNOSING' THEN 'RECEIVED' WHEN 'UNREPAIRABLE' THEN 'COMPLETED' ELSE s::text END)::repair_request_status_v1
$$;
ALTER TABLE repair_requests ALTER COLUMN status TYPE repair_request_status_v1 USING fn_tmp_repair_status_v1(status);
ALTER TABLE repair_status_history ALTER COLUMN from_status TYPE repair_request_status_v1 USING fn_tmp_repair_status_v1(from_status);
ALTER TABLE repair_status_history ALTER COLUMN to_status TYPE repair_request_status_v1 USING fn_tmp_repair_status_v1(to_status);
DROP FUNCTION fn_tmp_repair_status_v1(repair_request_status);
DROP TYPE repair_request_status;
ALTER TYPE repair_request_status_v1 RENAME TO repair_request_status;
ALTER TABLE repair_requests ALTER COLUMN status SET DEFAULT 'REPAIR_REQUESTED';

ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_completed CHECK (
  status NOT IN ('COMPLETED', 'CLOSED') OR (completed_at IS NOT NULL AND outcome IS NOT NULL AND condition_after IS NOT NULL));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL AND closed_by IS NOT NULL));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_cancelled CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL));
CREATE UNIQUE INDEX uq_repair_active_asset ON repair_requests(asset_id)
  WHERE status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS');
CREATE INDEX idx_repair_requests_status ON repair_requests(status, due_at);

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
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;
