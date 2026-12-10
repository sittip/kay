-- File: backend/migrations/0008_stock_counts_adjustments.sql
-- Stock counts and adjustment details
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 7. ADJUSTMENTS & STOCK COUNT
-- =============================================================================
CREATE TABLE stock_counts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_no         text NOT NULL UNIQUE,         -- CNT-202612-00001
  warehouse_id     uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  scope_location_id uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT, -- NULL = whole warehouse
  status           stock_count_status NOT NULL DEFAULT 'DRAFT',
  is_blind         boolean NOT NULL DEFAULT false,  -- hide system qty from counters
  snapshot_at      timestamptz,                     -- when system qty was frozen
  started_at       timestamptz,
  completed_at     timestamptz,
  posted_at        timestamptz,
  adjustment_transaction_id uuid UNIQUE REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  remarks          text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_by     uuid REFERENCES users(id) ON DELETE RESTRICT,
  posted_by        uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_count_posted CHECK (
    status <> 'POSTED' OR (posted_at IS NOT NULL AND posted_by IS NOT NULL)),
  CONSTRAINT chk_count_started CHECK (
    status IN ('DRAFT', 'CANCELLED') OR snapshot_at IS NOT NULL)
);
CREATE INDEX idx_counts_wh_status ON stock_counts(warehouse_id, status);
-- Only one open count per warehouse scope at a time
CREATE UNIQUE INDEX uq_counts_open_scope
  ON stock_counts(warehouse_id, COALESCE(scope_location_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status IN ('DRAFT', 'IN_PROGRESS', 'COMPLETED');

CREATE TABLE stock_count_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_count_id  uuid NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  product_id      uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  location_id     uuid NOT NULL REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  asset_id        uuid,                           -- serialized: one row per expected/found asset
  system_qty      numeric(18,4) NOT NULL DEFAULT 0,  -- snapshot
  counted_qty     numeric(18,4),                     -- NULL = not counted yet
  variance_qty    numeric(18,4) GENERATED ALWAYS AS (counted_qty - system_qty) STORED,
  unit_cost       numeric(18,4) NOT NULL DEFAULT 0,  -- avg cost at snapshot
  variance_value  numeric(20,4) GENERATED ALWAYS AS (round((counted_qty - system_qty) * unit_cost, 4)) STORED,
  is_unexpected   boolean NOT NULL DEFAULT false,   -- found but not in snapshot
  counted_by      uuid REFERENCES users(id) ON DELETE RESTRICT,
  counted_at      timestamptz,
  remarks         text,
  CONSTRAINT chk_count_item_system CHECK (system_qty >= 0),
  CONSTRAINT chk_count_item_counted CHECK (counted_qty IS NULL OR counted_qty >= 0),
  CONSTRAINT chk_count_item_counted_meta CHECK (
    (counted_qty IS NULL) = (counted_at IS NULL))
);
CREATE UNIQUE INDEX uq_count_item_qty
  ON stock_count_items(stock_count_id, product_id, location_id) WHERE asset_id IS NULL;
CREATE UNIQUE INDEX uq_count_item_asset
  ON stock_count_items(stock_count_id, asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX idx_count_items_variance
  ON stock_count_items(stock_count_id) WHERE counted_qty IS DISTINCT FROM system_qty;

-- One row per adjusted line: keeps before/after and reason.
CREATE TABLE stock_adjustments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id      uuid NOT NULL REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  transaction_item_id uuid NOT NULL UNIQUE REFERENCES stock_transaction_items(id) ON DELETE RESTRICT,
  stock_count_id      uuid REFERENCES stock_counts(id) ON DELETE RESTRICT,
  stock_count_item_id uuid REFERENCES stock_count_items(id) ON DELETE RESTRICT,
  product_id          uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  location_id         uuid NOT NULL REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  asset_id            uuid,
  qty_before          numeric(18,4) NOT NULL,
  qty_after           numeric(18,4) NOT NULL,
  qty_difference      numeric(18,4) GENERATED ALWAYS AS (qty_after - qty_before) STORED,
  reason_code         text NOT NULL,   -- DAMAGED, LOST, FOUND, COUNT_VARIANCE, DATA_CORRECTION, EXPIRED, OTHER
  reason              text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_adj_before CHECK (qty_before >= 0),
  CONSTRAINT chk_adj_after  CHECK (qty_after >= 0),
  CONSTRAINT chk_adj_changed CHECK (qty_after <> qty_before),
  CONSTRAINT chk_adj_reason_code CHECK (reason_code IN
    ('DAMAGED', 'LOST', 'FOUND', 'COUNT_VARIANCE', 'DATA_CORRECTION', 'EXPIRED', 'OTHER')),
  CONSTRAINT chk_adj_reason_text CHECK (length(btrim(reason)) >= 3)
);
CREATE INDEX idx_adjustments_tx       ON stock_adjustments(transaction_id);
CREATE INDEX idx_adjustments_product  ON stock_adjustments(product_id, created_at DESC);
CREATE INDEX idx_adjustments_count    ON stock_adjustments(stock_count_id) WHERE stock_count_id IS NOT NULL;

CREATE TRIGGER trg_counts_updated_at      BEFORE UPDATE ON stock_counts        FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Down Migration
DROP TABLE IF EXISTS stock_adjustments, stock_count_items, stock_counts;
