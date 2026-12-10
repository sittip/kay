-- File: backend/migrations/0017_stock_movements.sql
-- Phase 8: transfer / return / adjustment / stock count / reversal.
--   * fn_ledger_apply: an IN movement into an inactive slot carries HINT LOCATION_INACTIVE (API error code).
--   * fn_tx_item_guard_posted: ignores total_cost (NULL in NEW for a BEFORE trigger) so
--     returned_quantity can be updated on a posted issue line.
--   * assets.voided_at: assets created by a receipt that was later reversed. They become DISPOSED and
--     leave the (product, serial) uniqueness, so the corrected receipt can use the same serial numbers.
--   * stock_count_items.book_qty: the balance at the moment a line is counted (locked read). The
--     variance — and the count adjustment — is counted_qty - book_qty, so movements that happen while
--     the warehouse is being counted are neither lost nor counted twice. system_qty stays the snapshot.
--   * stock count life cycle enforced in the database (fn_stock_count_transition) and count lines
--     editable only while the count is DRAFT / IN_PROGRESS (fn_stock_count_item_guard).
--   * stock_counts.cancelled_*: who cancelled a count and why.
-- Mirrored in docs/database/schema.sql (section 15).

-- Up Migration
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

-- Posted lines: only returned_quantity may change. total_cost is a stored generated column, which
-- is still NULL in NEW inside a BEFORE trigger, so it is left out of the comparison.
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

-- Assets voided by the reversal of their receipt
ALTER TABLE assets ADD COLUMN voided_at timestamptz;
ALTER TABLE assets ADD CONSTRAINT chk_asset_voided CHECK (voided_at IS NULL OR status = 'DISPOSED');
ALTER TABLE assets DROP CONSTRAINT uq_asset_product_serial;
CREATE UNIQUE INDEX uq_asset_product_serial ON assets(product_id, serial_number) WHERE voided_at IS NULL;

-- Stock count: book quantity at counting time
DROP INDEX idx_count_items_variance;
ALTER TABLE stock_count_items DROP COLUMN variance_value;
ALTER TABLE stock_count_items DROP COLUMN variance_qty;
ALTER TABLE stock_count_items ADD COLUMN book_qty numeric(18,4);
ALTER TABLE stock_count_items ADD CONSTRAINT chk_count_item_book CHECK (
  (counted_qty IS NULL) = (book_qty IS NULL) AND (book_qty IS NULL OR book_qty >= 0));
ALTER TABLE stock_count_items ADD COLUMN variance_qty numeric(18,4)
  GENERATED ALWAYS AS (counted_qty - book_qty) STORED;
ALTER TABLE stock_count_items ADD COLUMN variance_value numeric(20,4)
  GENERATED ALWAYS AS (round((counted_qty - book_qty) * unit_cost, 4)) STORED;
ALTER TABLE stock_count_items ADD CONSTRAINT chk_count_item_asset_qty CHECK (
  asset_id IS NULL OR ((counted_qty IS NULL OR counted_qty IN (0, 1)) AND system_qty IN (0, 1)));
CREATE INDEX idx_count_items_variance
  ON stock_count_items(stock_count_id) WHERE counted_qty IS DISTINCT FROM book_qty;
CREATE INDEX idx_count_items_location ON stock_count_items(stock_count_id, location_id);

ALTER TABLE stock_counts ADD COLUMN cancelled_at timestamptz;
ALTER TABLE stock_counts ADD COLUMN cancelled_by uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE stock_counts ADD COLUMN cancel_reason text;
ALTER TABLE stock_counts ADD CONSTRAINT chk_count_cancelled CHECK (
  (status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
                            AND coalesce(btrim(cancel_reason), '') <> ''));
ALTER TABLE stock_counts ADD CONSTRAINT chk_count_completed CHECK (
  status NOT IN ('COMPLETED', 'POSTED') OR (completed_at IS NOT NULL AND completed_by IS NOT NULL));

-- DRAFT -> IN_PROGRESS -> COMPLETED -> POSTED; COMPLETED -> IN_PROGRESS (recount);
-- DRAFT / IN_PROGRESS / COMPLETED -> CANCELLED. POSTED and CANCELLED are final.
CREATE OR REPLACE FUNCTION fn_stock_count_transition_allowed(p_from stock_count_status, p_to stock_count_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'DRAFT'       THEN p_to IN ('IN_PROGRESS', 'CANCELLED')
    WHEN 'IN_PROGRESS' THEN p_to IN ('COMPLETED', 'CANCELLED')
    WHEN 'COMPLETED'   THEN p_to IN ('IN_PROGRESS', 'POSTED', 'CANCELLED')
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION fn_stock_count_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('POSTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Stock count % is % and cannot be modified', OLD.count_no, OLD.status
      USING ERRCODE = 'check_violation', HINT = 'COUNT_INVALID_STATUS';
  END IF;
  IF OLD.status IS DISTINCT FROM NEW.status
     AND NOT fn_stock_count_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Stock count % cannot go from % to %', OLD.count_no, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'COUNT_INVALID_STATUS';
  END IF;
  IF OLD.status <> 'DRAFT' AND (NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
       OR NEW.scope_location_id IS DISTINCT FROM OLD.scope_location_id
       OR NEW.is_blind IS DISTINCT FROM OLD.is_blind
       OR NEW.snapshot_at IS DISTINCT FROM OLD.snapshot_at) THEN
    RAISE EXCEPTION 'The scope of stock count % is fixed once it has started', OLD.count_no
      USING ERRCODE = 'check_violation', HINT = 'COUNT_INVALID_STATUS';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_stock_count_transition
  BEFORE UPDATE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION fn_stock_count_transition();

-- Count lines change only while the count is open for counting (snapshot lines are written at start,
-- while the header is still DRAFT).
CREATE OR REPLACE FUNCTION fn_stock_count_item_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s stock_count_status;
BEGIN
  SELECT status INTO s FROM stock_counts WHERE id = COALESCE(NEW.stock_count_id, OLD.stock_count_id);
  IF s IS NULL OR s IN ('DRAFT', 'IN_PROGRESS') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'Lines of a % stock count cannot be changed', s
    USING ERRCODE = 'check_violation', HINT = 'COUNT_INVALID_STATUS';
END $$;
CREATE TRIGGER trg_stock_count_item_guard
  BEFORE INSERT OR UPDATE OR DELETE ON stock_count_items
  FOR EACH ROW EXECUTE FUNCTION fn_stock_count_item_guard();

-- Down Migration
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
DROP TRIGGER IF EXISTS trg_stock_count_item_guard ON stock_count_items;
DROP FUNCTION IF EXISTS fn_stock_count_item_guard();
DROP TRIGGER IF EXISTS trg_stock_count_transition ON stock_counts;
DROP FUNCTION IF EXISTS fn_stock_count_transition();
DROP FUNCTION IF EXISTS fn_stock_count_transition_allowed(stock_count_status, stock_count_status);
ALTER TABLE stock_counts DROP CONSTRAINT IF EXISTS chk_count_completed;
ALTER TABLE stock_counts DROP CONSTRAINT IF EXISTS chk_count_cancelled;
ALTER TABLE stock_counts DROP COLUMN IF EXISTS cancel_reason;
ALTER TABLE stock_counts DROP COLUMN IF EXISTS cancelled_by;
ALTER TABLE stock_counts DROP COLUMN IF EXISTS cancelled_at;
DROP INDEX IF EXISTS idx_count_items_location;
DROP INDEX IF EXISTS idx_count_items_variance;
ALTER TABLE stock_count_items DROP CONSTRAINT IF EXISTS chk_count_item_asset_qty;
ALTER TABLE stock_count_items DROP COLUMN IF EXISTS variance_value;
ALTER TABLE stock_count_items DROP COLUMN IF EXISTS variance_qty;
ALTER TABLE stock_count_items DROP CONSTRAINT IF EXISTS chk_count_item_book;
ALTER TABLE stock_count_items DROP COLUMN IF EXISTS book_qty;
ALTER TABLE stock_count_items ADD COLUMN variance_qty numeric(18,4)
  GENERATED ALWAYS AS (counted_qty - system_qty) STORED;
ALTER TABLE stock_count_items ADD COLUMN variance_value numeric(20,4)
  GENERATED ALWAYS AS (round((counted_qty - system_qty) * unit_cost, 4)) STORED;
CREATE INDEX idx_count_items_variance
  ON stock_count_items(stock_count_id) WHERE counted_qty IS DISTINCT FROM system_qty;
DROP INDEX IF EXISTS uq_asset_product_serial;
ALTER TABLE assets ADD CONSTRAINT uq_asset_product_serial UNIQUE (product_id, serial_number);
ALTER TABLE assets DROP CONSTRAINT IF EXISTS chk_asset_voided;
ALTER TABLE assets DROP COLUMN IF EXISTS voided_at;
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
