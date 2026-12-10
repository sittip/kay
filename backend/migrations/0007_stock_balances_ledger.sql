-- File: backend/migrations/0007_stock_balances_ledger.sql
-- Balances, immutable ledger, ledger->balance apply trigger
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 6. BALANCES + LEDGER
-- =============================================================================
-- Current on-hand per product per SLOT. Written ONLY by fn_ledger_apply().
CREATE TABLE stock_balances (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id     uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id   uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  location_id    uuid NOT NULL,
  quantity       numeric(18,4) NOT NULL DEFAULT 0,
  avg_cost       numeric(18,4) NOT NULL DEFAULT 0,   -- moving weighted-average cost
  total_value    numeric(20,4) NOT NULL DEFAULT 0,
  last_movement_at timestamptz,
  version        bigint NOT NULL DEFAULT 0,          -- optimistic concurrency for UI
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_balance_location FOREIGN KEY (location_id, warehouse_id)
    REFERENCES warehouse_locations(id, warehouse_id) ON DELETE RESTRICT,
  CONSTRAINT uq_balance_product_location UNIQUE (product_id, location_id),
  CONSTRAINT chk_balance_non_negative CHECK (quantity >= 0),   -- NO NEGATIVE STOCK
  CONSTRAINT chk_balance_value_non_negative CHECK (total_value >= 0),
  CONSTRAINT chk_balance_avg_cost CHECK (avg_cost >= 0)
);
CREATE INDEX idx_balances_wh_product ON stock_balances(warehouse_id, product_id);
CREATE INDEX idx_balances_location   ON stock_balances(location_id) WHERE quantity > 0;
CREATE INDEX idx_balances_product    ON stock_balances(product_id) WHERE quantity > 0;

-- Immutable movement journal. One row per (line, side). Transfer = 2 rows.
CREATE TABLE stock_ledger (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_no            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,  -- strict ordering
  transaction_id      uuid NOT NULL REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  transaction_item_id uuid NOT NULL REFERENCES stock_transaction_items(id) ON DELETE RESTRICT,
  transaction_type    transaction_type NOT NULL,
  direction           ledger_direction NOT NULL,
  product_id          uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id        uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  location_id         uuid NOT NULL,
  asset_id            uuid,                               -- FK added after assets
  quantity            numeric(18,4) NOT NULL,             -- always positive
  quantity_change     numeric(18,4) GENERATED ALWAYS AS
                        (CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END) STORED,
  unit_cost           numeric(18,4) NOT NULL,
  value_change        numeric(20,4) NOT NULL,             -- signed
  balance_qty_after   numeric(18,4) NOT NULL,             -- set by trigger
  balance_value_after numeric(20,4) NOT NULL,             -- set by trigger
  avg_cost_after      numeric(18,4) NOT NULL,             -- set by trigger
  posted_at           timestamptz NOT NULL DEFAULT now(),
  created_by          uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ledger_location FOREIGN KEY (location_id, warehouse_id)
    REFERENCES warehouse_locations(id, warehouse_id) ON DELETE RESTRICT,
  CONSTRAINT uq_ledger_item_side UNIQUE (transaction_item_id, direction),  -- no double posting
  CONSTRAINT chk_ledger_quantity CHECK (quantity > 0),
  CONSTRAINT chk_ledger_cost CHECK (unit_cost >= 0),
  CONSTRAINT chk_ledger_balance CHECK (balance_qty_after >= 0)
);
CREATE INDEX idx_ledger_product_time  ON stock_ledger(product_id, posted_at DESC);
CREATE INDEX idx_ledger_location_time ON stock_ledger(location_id, posted_at DESC);
CREATE INDEX idx_ledger_wh_time       ON stock_ledger(warehouse_id, posted_at DESC);
CREATE INDEX idx_ledger_tx            ON stock_ledger(transaction_id);
CREATE INDEX idx_ledger_asset         ON stock_ledger(asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX idx_ledger_type_time     ON stock_ledger(transaction_type, posted_at DESC);

-- Ledger is append-only.
CREATE OR REPLACE FUNCTION fn_ledger_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock_ledger is append-only; use a REVERSAL transaction'
    USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER trg_ledger_immutable
  BEFORE UPDATE OR DELETE ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_immutable();
CREATE TRIGGER trg_ledger_no_truncate
  BEFORE TRUNCATE ON stock_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION fn_ledger_immutable();

-- Single write path to balances: each ledger insert locks + updates the balance row.
-- Guarantees SUM(ledger.quantity_change) == stock_balances.quantity at all times.
CREATE OR REPLACE FUNCTION fn_ledger_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  b stock_balances%ROWTYPE;
  loc_level location_level;
  loc_active boolean;
  new_qty numeric(18,4);
  new_val numeric(20,4);
BEGIN
  SELECT level, is_active INTO loc_level, loc_active
    FROM warehouse_locations WHERE id = NEW.location_id;
  IF loc_level IS DISTINCT FROM 'SLOT' THEN
    RAISE EXCEPTION 'Stock can only be stored in a SLOT location' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.direction = 'IN' AND NOT loc_active THEN
    RAISE EXCEPTION 'Location is inactive' USING ERRCODE = 'check_violation';
  END IF;

  -- Ensure row exists, then lock it (row-level lock, FOR UPDATE semantics).
  INSERT INTO stock_balances(product_id, warehouse_id, location_id)
  VALUES (NEW.product_id, NEW.warehouse_id, NEW.location_id)
  ON CONFLICT (product_id, location_id) DO NOTHING;

  SELECT * INTO b FROM stock_balances
   WHERE product_id = NEW.product_id AND location_id = NEW.location_id
   FOR UPDATE;

  IF NEW.direction = 'IN' THEN
    new_qty := b.quantity + NEW.quantity;
    new_val := b.total_value + round(NEW.quantity * NEW.unit_cost, 4);
    NEW.value_change := round(NEW.quantity * NEW.unit_cost, 4);
  ELSE
    IF b.quantity < NEW.quantity THEN
      RAISE EXCEPTION 'Insufficient stock: product %, location %, on hand %, requested %',
        NEW.product_id, NEW.location_id, b.quantity, NEW.quantity
        USING ERRCODE = 'check_violation', HINT = 'INSUFFICIENT_STOCK';
    END IF;
    new_qty := b.quantity - NEW.quantity;
    -- OUT is valued at current average cost; last unit takes all remaining value (no drift).
    IF new_qty = 0 THEN
      NEW.value_change := -b.total_value;
    ELSE
      NEW.value_change := -round(NEW.quantity * b.avg_cost, 4);
    END IF;
    NEW.unit_cost := b.avg_cost;
    new_val := b.total_value + NEW.value_change;
  END IF;

  NEW.balance_qty_after   := new_qty;
  NEW.balance_value_after := new_val;
  NEW.avg_cost_after      := CASE WHEN new_qty > 0 THEN round(new_val / new_qty, 4) ELSE 0 END;

  UPDATE stock_balances
     SET quantity = new_qty,
         total_value = new_val,
         avg_cost = NEW.avg_cost_after,
         last_movement_at = NEW.posted_at,
         version = version + 1,
         updated_at = now()
   WHERE id = b.id;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ledger_apply
  BEFORE INSERT ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_apply();

-- Direct writes to balances are blocked unless coming from the ledger trigger.
CREATE OR REPLACE FUNCTION fn_balance_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'stock_balances can only be changed through stock_ledger'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER trg_balance_guard
  BEFORE INSERT OR UPDATE OR DELETE ON stock_balances
  FOR EACH ROW EXECUTE FUNCTION fn_balance_guard();

-- Down Migration
DROP TABLE IF EXISTS stock_ledger, stock_balances;
DROP FUNCTION IF EXISTS fn_balance_guard();
DROP FUNCTION IF EXISTS fn_ledger_apply();
DROP FUNCTION IF EXISTS fn_ledger_immutable();
