-- File: backend/migrations/0019_remove_financial_data.sql
-- V3: the system holds no prices or monetary values (quantities, statuses, history and locations only).
--   * fn_ledger_apply: quantity-only. Still locks the balance row (FOR UPDATE), refuses negative stock
--     (HINT INSUFFICIENT_STOCK) and inactive slots for IN movements, and records balance_qty_after.
--   * Dropped: products.unit_price, departments.cost_center, stock_transactions.total_value,
--     stock_transaction_items.unit_cost/total_cost, stock_balances.avg_cost/total_value,
--     stock_ledger.unit_cost/value_change/balance_value_after/avg_cost_after,
--     stock_count_items.unit_cost/variance_value, assets.purchase_cost/disposal_value, asset_repairs.cost.
--   * v_stock_reconciliation / v_product_stock_summary: quantities only.
--   * Destructive: the dropped values are lost. The down migration restores the columns with 0 / NULL,
--     not the old figures. Take a backup first (ops/deploy/deploy.sh does so before migrating).
-- Mirrored in docs/database/schema.sql (section 17).

-- Up Migration
DROP VIEW v_stock_reconciliation;
DROP VIEW v_product_stock_summary;

-- Ledger keeps quantities only: lock the balance row, refuse negative stock, record the balance after.
CREATE OR REPLACE FUNCTION fn_ledger_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  b stock_balances%ROWTYPE;
  loc_level location_level;
  loc_active boolean;
  new_qty numeric(18,4);
BEGIN
  SELECT level, is_active INTO loc_level, loc_active
    FROM warehouse_locations WHERE id = NEW.location_id;
  IF loc_level IS DISTINCT FROM 'SLOT' THEN
    RAISE EXCEPTION 'Stock can only be stored in a SLOT location' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.direction = 'IN' AND NOT loc_active THEN
    RAISE EXCEPTION 'Location is inactive' USING ERRCODE = 'check_violation', HINT = 'LOCATION_INACTIVE';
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
  ELSE
    IF b.quantity < NEW.quantity THEN
      RAISE EXCEPTION 'Insufficient stock: product %, location %, on hand %, requested %',
        NEW.product_id, NEW.location_id, b.quantity, NEW.quantity
        USING ERRCODE = 'check_violation', HINT = 'INSUFFICIENT_STOCK';
    END IF;
    new_qty := b.quantity - NEW.quantity;
  END IF;

  NEW.balance_qty_after := new_qty;

  UPDATE stock_balances
     SET quantity = new_qty,
         last_movement_at = NEW.posted_at,
         version = version + 1,
         updated_at = now()
   WHERE id = b.id;
  RETURN NEW;
END $$;

-- Posted lines: only returned_quantity may change.
CREATE OR REPLACE FUNCTION fn_tx_item_guard_posted() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s transaction_status;
BEGIN
  SELECT status INTO s FROM stock_transactions
   WHERE id = COALESCE(NEW.transaction_id, OLD.transaction_id);
  IF s IS NULL OR s = 'DRAFT' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'returned_quantity') = (to_jsonb(OLD) - 'returned_quantity') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Items of a % transaction cannot be modified', s
    USING ERRCODE = 'restrict_violation';
END $$;

ALTER TABLE products DROP CONSTRAINT chk_products_unit_price;
ALTER TABLE products DROP COLUMN unit_price;
ALTER TABLE departments DROP COLUMN cost_center;
ALTER TABLE stock_transactions DROP COLUMN total_value;
ALTER TABLE stock_transaction_items DROP CONSTRAINT chk_tx_item_cost;
ALTER TABLE stock_transaction_items DROP COLUMN total_cost;
ALTER TABLE stock_transaction_items DROP COLUMN unit_cost;
ALTER TABLE stock_balances DROP CONSTRAINT chk_balance_value_non_negative;
ALTER TABLE stock_balances DROP CONSTRAINT chk_balance_avg_cost;
ALTER TABLE stock_balances DROP COLUMN avg_cost;
ALTER TABLE stock_balances DROP COLUMN total_value;
ALTER TABLE stock_ledger DROP CONSTRAINT chk_ledger_cost;
ALTER TABLE stock_ledger DROP COLUMN unit_cost;
ALTER TABLE stock_ledger DROP COLUMN value_change;
ALTER TABLE stock_ledger DROP COLUMN balance_value_after;
ALTER TABLE stock_ledger DROP COLUMN avg_cost_after;
ALTER TABLE stock_count_items DROP COLUMN variance_value;
ALTER TABLE stock_count_items DROP COLUMN unit_cost;
ALTER TABLE assets DROP CONSTRAINT chk_asset_cost;
ALTER TABLE assets DROP COLUMN purchase_cost;
ALTER TABLE assets DROP COLUMN disposal_value;
ALTER TABLE asset_repairs DROP CONSTRAINT chk_repair_cost;
ALTER TABLE asset_repairs DROP COLUMN cost;

-- Reconciliation compares quantities only (must always return 0 rows).
CREATE VIEW v_stock_reconciliation AS
SELECT b.product_id, b.location_id, b.quantity AS balance_qty,
       COALESCE(l.ledger_qty, 0) AS ledger_qty
  FROM stock_balances b
  LEFT JOIN (
    SELECT product_id, location_id, SUM(quantity_change) AS ledger_qty
      FROM stock_ledger GROUP BY product_id, location_id
  ) l ON l.product_id = b.product_id AND l.location_id = b.location_id
 WHERE b.quantity <> COALESCE(l.ledger_qty, 0);

CREATE VIEW v_product_stock_summary AS
SELECT p.id AS product_id, p.sku, p.name, p.item_type, p.tracking_type, p.min_stock,
       COALESCE(SUM(b.quantity), 0) AS total_quantity,
       CASE WHEN COALESCE(SUM(b.quantity), 0) = 0 THEN 'OUT_OF_STOCK'
            WHEN COALESCE(SUM(b.quantity), 0) <= p.min_stock THEN 'LOW_STOCK'
            ELSE 'NORMAL' END AS stock_status
  FROM products p
  LEFT JOIN stock_balances b ON b.product_id = p.id
 WHERE p.is_active
 GROUP BY p.id;

-- The costing method setting no longer applies.
DELETE FROM system_settings WHERE key = 'stock.costing_method';

-- Down Migration
DROP VIEW v_stock_reconciliation;
DROP VIEW v_product_stock_summary;

ALTER TABLE asset_repairs ADD COLUMN cost numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE asset_repairs ADD CONSTRAINT chk_repair_cost CHECK (cost >= 0);
ALTER TABLE assets ADD COLUMN purchase_cost numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE assets ADD COLUMN disposal_value numeric(18,4);
ALTER TABLE assets ADD CONSTRAINT chk_asset_cost CHECK (purchase_cost >= 0);
ALTER TABLE stock_count_items ADD COLUMN unit_cost numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_count_items ADD COLUMN variance_value numeric(20,4)
  GENERATED ALWAYS AS (round((counted_qty - book_qty) * unit_cost, 4)) STORED;
ALTER TABLE stock_ledger ADD COLUMN unit_cost numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_ledger ADD COLUMN value_change numeric(20,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_ledger ADD COLUMN balance_value_after numeric(20,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_ledger ADD COLUMN avg_cost_after numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_ledger ALTER COLUMN unit_cost DROP DEFAULT;
ALTER TABLE stock_ledger ALTER COLUMN value_change DROP DEFAULT;
ALTER TABLE stock_ledger ALTER COLUMN balance_value_after DROP DEFAULT;
ALTER TABLE stock_ledger ALTER COLUMN avg_cost_after DROP DEFAULT;
ALTER TABLE stock_ledger ADD CONSTRAINT chk_ledger_cost CHECK (unit_cost >= 0);
ALTER TABLE stock_balances ADD COLUMN avg_cost numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_balances ADD COLUMN total_value numeric(20,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_balances ADD CONSTRAINT chk_balance_value_non_negative CHECK (total_value >= 0);
ALTER TABLE stock_balances ADD CONSTRAINT chk_balance_avg_cost CHECK (avg_cost >= 0);
ALTER TABLE stock_transaction_items ADD COLUMN unit_cost numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE stock_transaction_items ADD COLUMN total_cost numeric(20,4)
  GENERATED ALWAYS AS (round(quantity * unit_cost, 4)) STORED;
ALTER TABLE stock_transaction_items ADD CONSTRAINT chk_tx_item_cost CHECK (unit_cost >= 0);
ALTER TABLE stock_transactions ADD COLUMN total_value numeric(20,4) NOT NULL DEFAULT 0;
ALTER TABLE departments ADD COLUMN cost_center text;
ALTER TABLE products ADD COLUMN unit_price numeric(18,4) NOT NULL DEFAULT 0;
ALTER TABLE products ADD CONSTRAINT chk_products_unit_price CHECK (unit_price >= 0);

CREATE OR REPLACE FUNCTION fn_tx_item_guard_posted() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s transaction_status;
BEGIN
  SELECT status INTO s FROM stock_transactions
   WHERE id = COALESCE(NEW.transaction_id, OLD.transaction_id);
  IF s IS NULL OR s = 'DRAFT' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'returned_quantity' - 'total_cost')
       = (to_jsonb(OLD) - 'returned_quantity' - 'total_cost') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Items of a % transaction cannot be modified', s
    USING ERRCODE = 'restrict_violation';
END $$;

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
    RAISE EXCEPTION 'Location is inactive' USING ERRCODE = 'check_violation', HINT = 'LOCATION_INACTIVE';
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

CREATE VIEW v_stock_reconciliation AS
SELECT b.product_id, b.location_id, b.quantity AS balance_qty,
       COALESCE(l.ledger_qty, 0) AS ledger_qty,
       b.total_value AS balance_value, COALESCE(l.ledger_value, 0) AS ledger_value
  FROM stock_balances b
  LEFT JOIN (
    SELECT product_id, location_id, SUM(quantity_change) AS ledger_qty, SUM(value_change) AS ledger_value
      FROM stock_ledger GROUP BY product_id, location_id
  ) l ON l.product_id = b.product_id AND l.location_id = b.location_id
 WHERE b.quantity <> COALESCE(l.ledger_qty, 0)
    OR b.total_value <> COALESCE(l.ledger_value, 0);

CREATE VIEW v_product_stock_summary AS
SELECT p.id AS product_id, p.sku, p.name, p.item_type, p.tracking_type, p.min_stock,
       COALESCE(SUM(b.quantity), 0)    AS total_quantity,
       COALESCE(SUM(b.total_value), 0) AS total_value,
       CASE WHEN COALESCE(SUM(b.quantity), 0) = 0 THEN 'OUT_OF_STOCK'
            WHEN COALESCE(SUM(b.quantity), 0) <= p.min_stock THEN 'LOW_STOCK'
            ELSE 'NORMAL' END AS stock_status
  FROM products p
  LEFT JOIN stock_balances b ON b.product_id = p.id
 WHERE p.is_active
 GROUP BY p.id;
