-- File: backend/migrations/0025_lots.sql
-- ASSET HUB Phase 3: Lot management (spec section 4, business rules 8 and 9).
--
--   lots          one row per receipt line (kind RECEIPT, lot number given on receipt or
--                 "<receipt no>-<line>"), plus one OPENING lot per (product, warehouse) for stock that
--                 cannot be traced to a receipt (stock from before lots, found on counts / adjustments).
--   lot_balances  on hand per (lot, slot); changed only by stock_ledger inserts (like stock_balances).
--   stock_ledger.lot_id  required on every NEW ledger row (CHECK ... NOT VALID: the immutable history
--                 written before this migration keeps lot_id NULL and is not rewritten).
--   assets.lot_id the lot each serialized item came from.
--
-- Invariants (enforced here, not only in the API):
--   * SUM(lot_balances.quantity) of a (product, slot) = stock_balances.quantity (deferred check at commit)
--   * a lot never goes below zero at a slot (INSUFFICIENT_LOT_STOCK)
--   * a ledger row's lot belongs to its product, and an asset moves with its own lot
--   * lots cannot be deleted, and their identity (product, number, kind, receipt) cannot change
--
-- Backfill (rows already in the database): one RECEIPT lot per (posted or reversed receipt, product);
-- serialized stock is placed by asset, quantity stock by "what remains is the newest receipts into
-- that slot" (FIFO); the rest goes to the OPENING lot. The migration stops if the totals do not match.

-- Up Migration
CREATE TABLE lots (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id             uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id           uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  lot_no                 citext NOT NULL,
  kind                   text NOT NULL DEFAULT 'RECEIPT',
  receipt_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  supplier_id            uuid REFERENCES suppliers(id) ON DELETE RESTRICT,
  received_at            timestamptz NOT NULL DEFAULT now(),
  received_quantity      numeric(18,4),
  brand                  text,
  model                  text,
  specification          text,
  warranty_start         date,
  warranty_end           date,
  remarks                text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by             uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_lots_product_lot_no UNIQUE (product_id, lot_no),
  CONSTRAINT chk_lots_kind CHECK (kind IN ('RECEIPT', 'OPENING')),
  CONSTRAINT chk_lots_lot_no CHECK (lot_no::text ~ '^\S(.*\S)?$' AND length(lot_no) <= 60),
  CONSTRAINT chk_lots_receipt CHECK (
    (kind = 'RECEIPT' AND receipt_transaction_id IS NOT NULL AND received_quantity > 0)
    OR (kind = 'OPENING' AND receipt_transaction_id IS NULL AND received_quantity IS NULL)),
  CONSTRAINT chk_lots_warranty CHECK (warranty_end IS NULL OR warranty_start IS NULL OR warranty_end >= warranty_start)
);
CREATE INDEX idx_lots_product_received ON lots(product_id, received_at);
CREATE INDEX idx_lots_receipt ON lots(receipt_transaction_id);
CREATE INDEX idx_lots_warehouse ON lots(warehouse_id);
CREATE TRIGGER trg_lots_updated_at BEFORE UPDATE ON lots FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TABLE lot_balances (
  lot_id       uuid NOT NULL REFERENCES lots(id) ON DELETE RESTRICT,
  location_id  uuid NOT NULL REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  product_id   uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  quantity     numeric(18,4) NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lot_id, location_id),
  CONSTRAINT chk_lot_balance_non_negative CHECK (quantity >= 0)
);
CREATE INDEX idx_lot_balances_product_location ON lot_balances(product_id, location_id);
CREATE INDEX idx_lot_balances_warehouse ON lot_balances(warehouse_id) WHERE quantity > 0;

ALTER TABLE stock_ledger ADD COLUMN lot_id uuid REFERENCES lots(id) ON DELETE RESTRICT;
CREATE INDEX idx_ledger_lot ON stock_ledger(lot_id, posted_at) WHERE lot_id IS NOT NULL;
ALTER TABLE assets ADD COLUMN lot_id uuid REFERENCES lots(id) ON DELETE RESTRICT;
CREATE INDEX idx_assets_lot ON assets(lot_id);

-- The OPENING lot of a (product, warehouse), created on first use.
CREATE FUNCTION fn_opening_lot(p_product uuid, p_warehouse uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO lots(product_id, warehouse_id, lot_no, kind, received_at)
  SELECT p_product, w.id, 'OPENING-' || w.code, 'OPENING', '2000-01-01T00:00:00Z'
    FROM warehouses w WHERE w.id = p_warehouse
  ON CONFLICT (product_id, lot_no) DO NOTHING;
  SELECT l.id INTO v_id FROM lots l JOIN warehouses w ON l.lot_no = 'OPENING-' || w.code
   WHERE l.product_id = p_product AND w.id = p_warehouse;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'No warehouse %', p_warehouse USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN v_id;
END $$;

-- ---- Backfill ---------------------------------------------------------------------------------
-- 1. One RECEIPT lot per (receipt, product).
INSERT INTO lots(product_id, warehouse_id, lot_no, kind, receipt_transaction_id, supplier_id, received_at,
                 received_quantity, brand, model, created_by)
SELECT g.product_id, t.warehouse_id,
       t.transaction_no || '-' || lpad(dense_rank() OVER (PARTITION BY t.id ORDER BY g.first_line)::text, 3, '0'),
       'RECEIPT', t.id, t.supplier_id, COALESCE(t.posted_at, t.created_at), g.qty, p.brand, p.model, t.created_by
  FROM (SELECT i.transaction_id, i.product_id, min(i.line_no) AS first_line, sum(i.quantity) AS qty
          FROM stock_transaction_items i GROUP BY i.transaction_id, i.product_id) g
  JOIN stock_transactions t ON t.id = g.transaction_id
  JOIN products p ON p.id = g.product_id
 WHERE t.transaction_type = 'STOCK_IN' AND t.status IN ('POSTED', 'REVERSED');

-- 2. Received assets belong to their receipt's lot.
UPDATE assets a SET lot_id = l.id
  FROM lots l
 WHERE l.receipt_transaction_id = a.receipt_transaction_id AND l.product_id = a.product_id;

-- 3. Serialized stock: where each asset is now (net ledger quantity per asset and slot).
CREATE TEMP TABLE tmp_asset_stock ON COMMIT DROP AS
SELECT l.asset_id, l.product_id, l.warehouse_id, l.location_id
  FROM stock_ledger l
 WHERE l.asset_id IS NOT NULL
 GROUP BY l.asset_id, l.product_id, l.warehouse_id, l.location_id
HAVING sum(l.quantity_change) > 0;

UPDATE assets a SET lot_id = fn_opening_lot(s.product_id, s.warehouse_id)
  FROM tmp_asset_stock s WHERE s.asset_id = a.id AND a.lot_id IS NULL;
UPDATE assets a SET lot_id = fn_opening_lot(a.product_id, a.warehouse_id)
 WHERE a.lot_id IS NULL AND a.warehouse_id IS NOT NULL;

INSERT INTO lot_balances(lot_id, location_id, product_id, warehouse_id, quantity)
SELECT a.lot_id, s.location_id, s.product_id, s.warehouse_id, count(*)
  FROM tmp_asset_stock s JOIN assets a ON a.id = s.asset_id
 GROUP BY a.lot_id, s.location_id, s.product_id, s.warehouse_id;

-- 4. Quantity stock: what remains in a slot is the newest posted receipts into it (FIFO).
WITH receipts AS (
  SELECT lt.id AS lot_id, i.to_location_id AS location_id, i.product_id, t.warehouse_id, sum(i.quantity) AS qty,
         max(lt.received_at) AS received_at, lt.lot_no
    FROM stock_transaction_items i
    JOIN stock_transactions t ON t.id = i.transaction_id AND t.transaction_type = 'STOCK_IN' AND t.status = 'POSTED'
    JOIN lots lt ON lt.receipt_transaction_id = t.id AND lt.product_id = i.product_id
    JOIN products p ON p.id = i.product_id AND p.tracking_type = 'QUANTITY'
   GROUP BY lt.id, i.to_location_id, i.product_id, t.warehouse_id, lt.lot_no
), ranked AS (
  SELECT r.*, sum(r.qty) OVER (PARTITION BY r.product_id, r.location_id ORDER BY r.received_at DESC, r.lot_no DESC) AS cum
    FROM receipts r
)
INSERT INTO lot_balances(lot_id, location_id, product_id, warehouse_id, quantity)
SELECT r.lot_id, r.location_id, r.product_id, r.warehouse_id, least(r.qty, b.quantity - (r.cum - r.qty))
  FROM ranked r
  JOIN stock_balances b ON b.product_id = r.product_id AND b.location_id = r.location_id
 WHERE b.quantity - (r.cum - r.qty) > 0;

-- 5. Whatever is still unexplained goes to the OPENING lot of its warehouse.
CREATE TEMP TABLE tmp_lot_remainder ON COMMIT DROP AS
SELECT b.product_id, b.warehouse_id, b.location_id,
       b.quantity - COALESCE((SELECT sum(lb.quantity) FROM lot_balances lb
                               WHERE lb.product_id = b.product_id AND lb.location_id = b.location_id), 0) AS qty
  FROM stock_balances b;
INSERT INTO lot_balances(lot_id, location_id, product_id, warehouse_id, quantity)
SELECT fn_opening_lot(r.product_id, r.warehouse_id), r.location_id, r.product_id, r.warehouse_id, r.qty
  FROM tmp_lot_remainder r WHERE r.qty > 0
ON CONFLICT (lot_id, location_id) DO UPDATE SET quantity = lot_balances.quantity + EXCLUDED.quantity;

-- 6. Stop the migration if lots and balances do not reconcile.
DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT b.product_id, b.location_id FROM stock_balances b
      LEFT JOIN (SELECT product_id, location_id, sum(quantity) AS q FROM lot_balances GROUP BY 1, 2) x
        ON x.product_id = b.product_id AND x.location_id = b.location_id
     WHERE b.quantity <> COALESCE(x.q, 0)
    UNION ALL
    SELECT lb.product_id, lb.location_id FROM lot_balances lb
     WHERE lb.quantity > 0 AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.product_id = lb.product_id AND b.location_id = lb.location_id)
  ) bad;
  IF n > 0 THEN
    RAISE EXCEPTION 'Lot backfill does not reconcile with stock_balances at % (product, slot) pair(s)', n;
  END IF;
END $$;

-- ---- Rules for every new movement ------------------------------------------------------------
ALTER TABLE stock_ledger ADD CONSTRAINT chk_ledger_lot_required CHECK (lot_id IS NOT NULL) NOT VALID;

-- Runs after fn_ledger_apply (trigger names sort alphabetically): the balance is already locked and
-- checked. A row without a lot (raw SQL, never the stock engine) takes the asset's lot, the OPENING lot
-- (IN) or the oldest single lot that holds the quantity (OUT).
CREATE FUNCTION fn_ledger_lot_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_lot_product uuid;
  v_asset_lot uuid;
  v_qty numeric(18,4);
BEGIN
  IF NEW.asset_id IS NOT NULL THEN
    SELECT lot_id INTO v_asset_lot FROM assets WHERE id = NEW.asset_id;
    IF NEW.lot_id IS NULL THEN
      NEW.lot_id := v_asset_lot;
    ELSIF v_asset_lot IS NOT NULL AND v_asset_lot <> NEW.lot_id THEN
      RAISE EXCEPTION 'Asset % belongs to another lot', NEW.asset_id
        USING ERRCODE = 'check_violation', HINT = 'LOT_ASSET_MISMATCH';
    END IF;
  END IF;

  IF NEW.lot_id IS NULL THEN
    IF NEW.direction = 'IN' THEN
      NEW.lot_id := fn_opening_lot(NEW.product_id, NEW.warehouse_id);
    ELSE
      SELECT lb.lot_id INTO NEW.lot_id
        FROM lot_balances lb JOIN lots l ON l.id = lb.lot_id
       WHERE lb.product_id = NEW.product_id AND lb.location_id = NEW.location_id AND lb.quantity >= NEW.quantity
       ORDER BY (l.kind = 'OPENING') DESC, l.received_at, l.lot_no
       LIMIT 1;
      IF NEW.lot_id IS NULL THEN
        RAISE EXCEPTION 'No single lot holds % of product % in slot %', NEW.quantity, NEW.product_id, NEW.location_id
          USING ERRCODE = 'check_violation', HINT = 'LOT_REQUIRED';
      END IF;
    END IF;
  END IF;

  SELECT product_id INTO v_lot_product FROM lots WHERE id = NEW.lot_id;
  IF v_lot_product IS DISTINCT FROM NEW.product_id THEN
    RAISE EXCEPTION 'Lot % is not a lot of product %', NEW.lot_id, NEW.product_id
      USING ERRCODE = 'check_violation', HINT = 'LOT_PRODUCT_MISMATCH';
  END IF;

  IF NEW.direction = 'IN' THEN
    INSERT INTO lot_balances(lot_id, location_id, product_id, warehouse_id, quantity)
    VALUES (NEW.lot_id, NEW.location_id, NEW.product_id, NEW.warehouse_id, NEW.quantity)
    ON CONFLICT (lot_id, location_id) DO UPDATE
      SET quantity = lot_balances.quantity + EXCLUDED.quantity, updated_at = now();
    IF NEW.asset_id IS NOT NULL AND v_asset_lot IS NULL THEN
      UPDATE assets SET lot_id = NEW.lot_id WHERE id = NEW.asset_id;
    END IF;
  ELSE
    SELECT quantity INTO v_qty FROM lot_balances
     WHERE lot_id = NEW.lot_id AND location_id = NEW.location_id FOR UPDATE;
    IF v_qty IS NULL OR v_qty < NEW.quantity THEN
      RAISE EXCEPTION 'Insufficient stock in lot %: slot %, on hand %, requested %', NEW.lot_id, NEW.location_id, COALESCE(v_qty, 0), NEW.quantity
        USING ERRCODE = 'check_violation', HINT = 'INSUFFICIENT_LOT_STOCK';
    END IF;
    UPDATE lot_balances SET quantity = v_qty - NEW.quantity, updated_at = now()
     WHERE lot_id = NEW.lot_id AND location_id = NEW.location_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_ledger_lot_apply
  BEFORE INSERT ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_lot_apply();

-- At commit, every (product, slot) a transaction moved must reconcile.
CREATE FUNCTION fn_ledger_lot_reconcile() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_stock numeric(18,4); v_lots numeric(18,4);
BEGIN
  SELECT COALESCE(sum(quantity), 0) INTO v_stock FROM stock_balances WHERE product_id = NEW.product_id AND location_id = NEW.location_id;
  SELECT COALESCE(sum(quantity), 0) INTO v_lots FROM lot_balances WHERE product_id = NEW.product_id AND location_id = NEW.location_id;
  IF v_stock <> v_lots THEN
    RAISE EXCEPTION 'Lot balances (%) differ from the stock balance (%) of product % in slot %', v_lots, v_stock, NEW.product_id, NEW.location_id
      USING ERRCODE = 'check_violation', HINT = 'LOT_BALANCE_MISMATCH';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_ledger_lot_reconcile
  AFTER INSERT ON stock_ledger
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_lot_reconcile();

-- Lot balances change only through the ledger (same rule as stock_balances).
CREATE FUNCTION fn_lot_balance_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'lot_balances can only be changed through stock_ledger' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER trg_lot_balance_guard
  BEFORE INSERT OR UPDATE OR DELETE ON lot_balances
  FOR EACH ROW EXECUTE FUNCTION fn_lot_balance_guard();
CREATE TRIGGER trg_lot_balances_no_truncate BEFORE TRUNCATE ON lot_balances
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();

-- Lots are never deleted; who/what/where a lot is never changes (details such as warranty can).
CREATE FUNCTION fn_lot_identity_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.product_id, NEW.warehouse_id, NEW.lot_no, NEW.kind, NEW.receipt_transaction_id, NEW.received_at, NEW.received_quantity)
     IS DISTINCT FROM (OLD.product_id, OLD.warehouse_id, OLD.lot_no, OLD.kind, OLD.receipt_transaction_id, OLD.received_at, OLD.received_quantity) THEN
    RAISE EXCEPTION 'Lot % cannot change its product, warehouse, number, kind or receipt', OLD.lot_no
      USING ERRCODE = 'check_violation', HINT = 'LOT_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_lot_identity_guard BEFORE UPDATE ON lots FOR EACH ROW EXECUTE FUNCTION fn_lot_identity_guard();
CREATE TRIGGER trg_lots_no_delete BEFORE DELETE ON lots FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_lots_no_truncate BEFORE TRUNCATE ON lots FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();

-- Down Migration
DROP TRIGGER trg_lots_no_truncate ON lots;
DROP TRIGGER trg_lots_no_delete ON lots;
DROP TRIGGER trg_lot_identity_guard ON lots;
DROP FUNCTION fn_lot_identity_guard();
DROP TRIGGER trg_lot_balances_no_truncate ON lot_balances;
DROP TRIGGER trg_lot_balance_guard ON lot_balances;
DROP FUNCTION fn_lot_balance_guard();
DROP TRIGGER trg_ledger_lot_reconcile ON stock_ledger;
DROP FUNCTION fn_ledger_lot_reconcile();
DROP TRIGGER trg_ledger_lot_apply ON stock_ledger;
DROP FUNCTION fn_ledger_lot_apply();
ALTER TABLE stock_ledger DROP CONSTRAINT chk_ledger_lot_required;
DROP FUNCTION fn_opening_lot(uuid, uuid);
DROP INDEX idx_assets_lot;
ALTER TABLE assets DROP COLUMN lot_id;
DROP INDEX idx_ledger_lot;
ALTER TABLE stock_ledger DROP COLUMN lot_id;
DROP TABLE lot_balances;
DROP TABLE lots;
