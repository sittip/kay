-- File: backend/migrations/0014_location_integrity.sql
-- Phase 5: database-level guards for warehouses and the location tree.
--   * A location's place in the tree (warehouse, parent, level) never changes after creation:
--     the materialised path / full_code of a whole subtree depend on it.
--   * A warehouse code never changes: location QR payloads embed it ("LOC:<warehouse>:<full_code>").
--   * A location / warehouse holding stock (or in-stock assets) cannot be deactivated.
--   * New or re-activated locations need an active parent and an active warehouse.
--   * Stock can only be received into an active location of an active warehouse. The ledger
--     trigger now takes FOR SHARE locks on both rows, so a concurrent deactivation (which locks
--     them FOR UPDATE) and a receipt are serialised: whichever commits first wins.
-- Errors use check_violation with a HINT the API maps to a dedicated error code.
-- Mirrored in docs/database/schema.sql (section 12).

-- Up Migration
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
-- Fires before trg_location_validate_parent (BEFORE triggers run in name order).
CREATE TRIGGER trg_location_guard
  BEFORE INSERT OR UPDATE ON warehouse_locations
  FOR EACH ROW EXECUTE FUNCTION fn_location_guard();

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
CREATE TRIGGER trg_warehouse_guard
  BEFORE UPDATE ON warehouses
  FOR EACH ROW EXECUTE FUNCTION fn_warehouse_guard();

-- Same as 0007 plus locked active checks for receipts (direction IN).
CREATE OR REPLACE FUNCTION fn_ledger_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  b stock_balances%ROWTYPE;
  loc_level location_level;
  loc_active boolean;
  wh_active boolean;
  new_qty numeric(18,4);
  new_val numeric(20,4);
BEGIN
  IF NEW.direction = 'IN' THEN
    SELECT level, is_active INTO loc_level, loc_active
      FROM warehouse_locations WHERE id = NEW.location_id FOR SHARE;
  ELSE
    SELECT level, is_active INTO loc_level, loc_active
      FROM warehouse_locations WHERE id = NEW.location_id;
  END IF;
  IF loc_level IS DISTINCT FROM 'SLOT' THEN
    RAISE EXCEPTION 'Stock can only be stored in a SLOT location' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.direction = 'IN' THEN
    IF NOT loc_active THEN
      RAISE EXCEPTION 'Location is inactive' USING ERRCODE = 'check_violation', HINT = 'LOCATION_INACTIVE';
    END IF;
    SELECT is_active INTO wh_active FROM warehouses WHERE id = NEW.warehouse_id FOR SHARE;
    IF NOT wh_active THEN
      RAISE EXCEPTION 'Warehouse is inactive' USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_INACTIVE';
    END IF;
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

-- Subtree queries filter by warehouse first.
CREATE INDEX idx_locations_wh_path ON warehouse_locations(warehouse_id, path text_pattern_ops);

-- Down Migration
DROP INDEX IF EXISTS idx_locations_wh_path;
DROP TRIGGER IF EXISTS trg_warehouse_guard ON warehouses;
DROP FUNCTION IF EXISTS fn_warehouse_guard();
DROP TRIGGER IF EXISTS trg_location_guard ON warehouse_locations;
DROP FUNCTION IF EXISTS fn_location_guard();
-- Restore the 0007 version of fn_ledger_apply.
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
