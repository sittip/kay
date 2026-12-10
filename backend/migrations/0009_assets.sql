-- File: backend/migrations/0009_assets.sql
-- Assets, assignments, repairs, history + asset FKs on stock tables
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 8. ASSETS
-- =============================================================================
CREATE TABLE assets (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_code         citext NOT NULL UNIQUE,        -- AST-000123
  product_id         uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  serial_number      citext NOT NULL,
  qr_code            text NOT NULL UNIQUE,          -- "AST:<asset_code>"
  barcode            citext UNIQUE,
  status             asset_status NOT NULL DEFAULT 'IN_STOCK',
  condition          asset_condition NOT NULL DEFAULT 'NEW',
  warehouse_id       uuid REFERENCES warehouses(id) ON DELETE RESTRICT,         -- where it is (if in stock / repair origin)
  location_id        uuid,
  current_holder_id  uuid REFERENCES users(id) ON DELETE RESTRICT,              -- when ASSIGNED
  current_department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  supplier_id        uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  receipt_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  purchase_date      date,
  purchase_cost      numeric(18,4) NOT NULL DEFAULT 0,
  warranty_start     date,
  warranty_end       date,
  disposed_at        timestamptz,
  disposal_method    text,          -- SOLD, SCRAPPED, DONATED, WRITTEN_OFF
  disposal_value     numeric(18,4),
  disposal_reason    text,
  notes              text,
  version            bigint NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_asset_location FOREIGN KEY (location_id, warehouse_id)
    REFERENCES warehouse_locations(id, warehouse_id) ON DELETE RESTRICT,
  CONSTRAINT uq_asset_product_serial UNIQUE (product_id, serial_number),
  CONSTRAINT chk_asset_cost CHECK (purchase_cost >= 0),
  CONSTRAINT chk_asset_warranty CHECK (warranty_end IS NULL OR warranty_start IS NULL OR warranty_end >= warranty_start),
  -- State consistency
  CONSTRAINT chk_asset_in_stock CHECK (
    status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL)),
  CONSTRAINT chk_asset_assigned CHECK (
    status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL)),
  CONSTRAINT chk_asset_holder_only_assigned CHECK (
    current_holder_id IS NULL OR status = 'ASSIGNED'),
  CONSTRAINT chk_asset_disposed CHECK (
    (status = 'DISPOSED') = (disposed_at IS NOT NULL)),
  CONSTRAINT chk_asset_disposed_no_location CHECK (
    status NOT IN ('DISPOSED', 'LOST') OR location_id IS NULL),
  CONSTRAINT chk_asset_custody CHECK (
    status NOT IN ('IN_REPAIR', 'DAMAGED') OR (location_id IS NOT NULL AND current_holder_id IS NULL))
);
CREATE INDEX idx_assets_product   ON assets(product_id);
CREATE INDEX idx_assets_status    ON assets(status);
CREATE INDEX idx_assets_holder    ON assets(current_holder_id) WHERE current_holder_id IS NOT NULL;
CREATE INDEX idx_assets_location  ON assets(location_id) WHERE location_id IS NOT NULL;
CREATE INDEX idx_assets_warehouse ON assets(warehouse_id);
CREATE INDEX idx_assets_warranty  ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'LOST');
CREATE INDEX idx_assets_serial_trgm ON assets USING gin ((serial_number::text) gin_trgm_ops);
CREATE TRIGGER trg_assets_updated_at BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Asset may only reference SERIALIZED products
CREATE OR REPLACE FUNCTION fn_asset_validate_product() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT tracking_type FROM products WHERE id = NEW.product_id) <> 'SERIALIZED' THEN
    RAISE EXCEPTION 'Assets require a SERIALIZED product' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_asset_validate_product
  BEFORE INSERT OR UPDATE OF product_id ON assets
  FOR EACH ROW EXECUTE FUNCTION fn_asset_validate_product();

ALTER TABLE stock_transaction_items
  ADD CONSTRAINT fk_tx_item_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;
ALTER TABLE stock_ledger
  ADD CONSTRAINT fk_ledger_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;
ALTER TABLE stock_count_items
  ADD CONSTRAINT fk_count_item_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;
ALTER TABLE stock_adjustments
  ADD CONSTRAINT fk_adjustment_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;

CREATE TABLE asset_assignments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id           uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  assignee_id        uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id      uuid REFERENCES departments(id) ON DELETE RESTRICT,
  issue_transaction_id  uuid NOT NULL REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  issue_item_id      uuid NOT NULL REFERENCES stock_transaction_items(id) ON DELETE RESTRICT,
  return_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  assigned_at        timestamptz NOT NULL DEFAULT now(),
  assigned_by        uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  expected_return_at date,
  returned_at        timestamptz,
  received_by        uuid REFERENCES users(id) ON DELETE RESTRICT,
  condition_on_issue asset_condition NOT NULL,
  condition_on_return asset_condition,
  remarks            text,
  CONSTRAINT chk_assignment_return CHECK (
    (returned_at IS NULL AND return_transaction_id IS NULL AND condition_on_return IS NULL)
    OR (returned_at IS NOT NULL AND return_transaction_id IS NOT NULL AND condition_on_return IS NOT NULL)),
  CONSTRAINT chk_assignment_dates CHECK (returned_at IS NULL OR returned_at >= assigned_at)
);
-- RULE: an asset can have at most ONE open assignment
CREATE UNIQUE INDEX uq_asset_open_assignment ON asset_assignments(asset_id) WHERE returned_at IS NULL;
CREATE INDEX idx_assignments_assignee ON asset_assignments(assignee_id, assigned_at DESC);
CREATE INDEX idx_assignments_asset    ON asset_assignments(asset_id, assigned_at DESC);

CREATE TABLE asset_repairs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_no        text NOT NULL UNIQUE,          -- RPR-202612-00001
  asset_id         uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  status           repair_status NOT NULL DEFAULT 'OPEN',
  problem          text NOT NULL,
  vendor_name      text,
  supplier_id      uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  is_warranty_claim boolean NOT NULL DEFAULT false,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  cost             numeric(18,4) NOT NULL DEFAULT 0,
  result           text,
  condition_after  asset_condition,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_by     uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_repair_cost CHECK (cost >= 0),
  CONSTRAINT chk_repair_completed CHECK (
    status <> 'COMPLETED' OR (completed_at IS NOT NULL AND condition_after IS NOT NULL))
);
CREATE UNIQUE INDEX uq_asset_open_repair ON asset_repairs(asset_id) WHERE status IN ('OPEN', 'IN_PROGRESS');
CREATE INDEX idx_repairs_status ON asset_repairs(status);

-- Full event timeline of an asset (append-only)
CREATE TABLE asset_history (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id          uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  event_type        asset_event_type NOT NULL,
  from_status       asset_status,
  to_status         asset_status,
  from_warehouse_id uuid REFERENCES warehouses(id) ON DELETE RESTRICT,
  to_warehouse_id   uuid REFERENCES warehouses(id) ON DELETE RESTRICT,
  from_location_id  uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  to_location_id    uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  from_holder_id    uuid REFERENCES users(id) ON DELETE RESTRICT,
  to_holder_id      uuid REFERENCES users(id) ON DELETE RESTRICT,
  condition         asset_condition,
  transaction_id    uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  assignment_id     uuid REFERENCES asset_assignments(id) ON DELETE RESTRICT,
  repair_id         uuid REFERENCES asset_repairs(id) ON DELETE RESTRICT,
  details           jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  performed_by      uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_asset_history_asset ON asset_history(asset_id, occurred_at DESC);
CREATE INDEX idx_asset_history_event ON asset_history(event_type, occurred_at DESC);
CREATE TRIGGER trg_asset_history_immutable
  BEFORE UPDATE OR DELETE ON asset_history
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_immutable();

-- Down Migration
DROP TABLE IF EXISTS asset_history, asset_repairs, asset_assignments;
ALTER TABLE stock_adjustments       DROP CONSTRAINT IF EXISTS fk_adjustment_asset;
ALTER TABLE stock_count_items       DROP CONSTRAINT IF EXISTS fk_count_item_asset;
ALTER TABLE stock_ledger            DROP CONSTRAINT IF EXISTS fk_ledger_asset;
ALTER TABLE stock_transaction_items DROP CONSTRAINT IF EXISTS fk_tx_item_asset;
DROP TABLE IF EXISTS assets;
DROP FUNCTION IF EXISTS fn_asset_validate_product();
