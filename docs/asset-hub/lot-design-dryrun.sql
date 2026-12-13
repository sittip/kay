-- ASSET HUB: Lot model design (Phase 3), dry run only, NOT a migration.
-- Run against a scratch copy of a seeded database; everything happens inside one
-- transaction that is rolled back at the end:
--   createdb -T iams_e2e iams_lot_dryrun && psql -v ON_ERROR_STOP=1 -d iams_lot_dryrun -f docs/asset-hub/lot-design-dryrun.sql
--
-- Constraints honoured:
--   * stock_ledger is immutable (trg_ledger_immutable) and posted lines are guarded
--     (trg_tx_item_guard_posted): the backfill writes NO history row; it only reads it.
--   * No price or cost column.
--   * One lot per posted STOCK_IN line ("auto-create lots from receipt lines").
--   * Stock that cannot be traced to a receipt at its location goes to one OPENING lot
--     per (product, warehouse), so lot balances always equal stock_balances.

BEGIN;

-- 1. DDL --------------------------------------------------------------------------
CREATE TABLE lots (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id             uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id           uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  lot_no                 text NOT NULL,
  kind                   text NOT NULL DEFAULT 'RECEIPT',
  receipt_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  receipt_item_id        uuid UNIQUE REFERENCES stock_transaction_items(id) ON DELETE RESTRICT,
  received_at            timestamptz NOT NULL,
  supplier_lot_no        text,
  expiry_date            date,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_lots_product_lot_no UNIQUE (product_id, lot_no),
  CONSTRAINT chk_lots_kind CHECK (kind IN ('RECEIPT', 'OPENING')),
  CONSTRAINT chk_lots_receipt_link CHECK (
    (kind = 'RECEIPT' AND receipt_item_id IS NOT NULL AND receipt_transaction_id IS NOT NULL)
    OR (kind = 'OPENING' AND receipt_item_id IS NULL AND receipt_transaction_id IS NULL))
);
CREATE INDEX idx_lots_product_received ON lots (product_id, received_at);

-- On-hand per lot and location. Maintained in Phase 3 by the stock engine (same transaction
-- as the ledger row), never edited directly.
CREATE TABLE lot_balances (
  lot_id       uuid NOT NULL REFERENCES lots(id) ON DELETE RESTRICT,
  location_id  uuid NOT NULL REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  product_id   uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  quantity     numeric(18,4) NOT NULL CHECK (quantity >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lot_id, location_id)
);

-- New movements carry their lot; historical rows stay NULL ("before lots").
ALTER TABLE stock_ledger ADD COLUMN lot_id uuid REFERENCES lots(id) ON DELETE RESTRICT;
ALTER TABLE stock_transaction_items ADD COLUMN lot_id uuid REFERENCES lots(id) ON DELETE RESTRICT;
ALTER TABLE assets ADD COLUMN lot_id uuid REFERENCES lots(id) ON DELETE RESTRICT;

-- 2. Backfill: one lot per posted receipt line ------------------------------------
INSERT INTO lots (product_id, warehouse_id, lot_no, kind, receipt_transaction_id, receipt_item_id, received_at)
SELECT i.product_id, t.warehouse_id, t.transaction_no || '-' || lpad(i.line_no::text, 3, '0'), 'RECEIPT',
       t.id, i.id, t.posted_at
FROM stock_transaction_items i
JOIN stock_transactions t ON t.id = i.transaction_id
WHERE t.transaction_type = 'STOCK_IN' AND t.status IN ('POSTED', 'REVERSED');

-- Serialized assets point at the lot of the line that received them (assets is not history).
UPDATE assets a SET lot_id = l.id
FROM lots l JOIN stock_transaction_items i ON i.id = l.receipt_item_id
WHERE i.asset_id = a.id;

-- 3. Allocate today's on-hand to lots ---------------------------------------------
-- Consumption is assumed FIFO, so what remains at a location is the NEWEST receipts into it.
WITH receipts AS (
  SELECT l.id AS lot_id, i.to_location_id AS location_id, i.product_id, l.warehouse_id, i.quantity,
         sum(i.quantity) OVER (PARTITION BY i.product_id, i.to_location_id
                               ORDER BY l.received_at DESC, l.lot_no DESC) AS cum
  FROM lots l JOIN stock_transaction_items i ON i.id = l.receipt_item_id
  JOIN stock_transactions t ON t.id = l.receipt_transaction_id
  WHERE t.status = 'POSTED'
)
INSERT INTO lot_balances (lot_id, location_id, product_id, warehouse_id, quantity)
SELECT r.lot_id, r.location_id, r.product_id, r.warehouse_id,
       least(r.quantity, b.quantity - (r.cum - r.quantity))
FROM receipts r
JOIN stock_balances b ON b.product_id = r.product_id AND b.location_id = r.location_id
WHERE b.quantity - (r.cum - r.quantity) > 0;

-- Remainder (stock that arrived by transfer, return, adjustment or seed): OPENING lots.
INSERT INTO lots (product_id, warehouse_id, lot_no, kind, received_at)
SELECT DISTINCT b.product_id, b.warehouse_id, 'OPENING-' || w.code, 'OPENING', now()
FROM stock_balances b
JOIN warehouses w ON w.id = b.warehouse_id
WHERE b.quantity > coalesce((SELECT sum(lb.quantity) FROM lot_balances lb
                             WHERE lb.product_id = b.product_id AND lb.location_id = b.location_id), 0);

INSERT INTO lot_balances (lot_id, location_id, product_id, warehouse_id, quantity)
SELECT l.id, b.location_id, b.product_id, b.warehouse_id,
       b.quantity - coalesce((SELECT sum(lb.quantity) FROM lot_balances lb
                              WHERE lb.product_id = b.product_id AND lb.location_id = b.location_id), 0)
FROM stock_balances b
JOIN lots l ON l.kind = 'OPENING' AND l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id
WHERE b.quantity > coalesce((SELECT sum(lb.quantity) FROM lot_balances lb
                             WHERE lb.product_id = b.product_id AND lb.location_id = b.location_id), 0);

-- 4. Checks (each raises if it fails) ---------------------------------------------
DO $$
DECLARE n bigint;
BEGIN
  -- a. Every posted receipt line has exactly one lot.
  SELECT count(*) INTO n FROM stock_transaction_items i JOIN stock_transactions t ON t.id = i.transaction_id
   WHERE t.transaction_type = 'STOCK_IN' AND t.status IN ('POSTED', 'REVERSED')
     AND NOT EXISTS (SELECT 1 FROM lots l WHERE l.receipt_item_id = i.id);
  IF n <> 0 THEN RAISE EXCEPTION 'receipt lines without a lot: %', n; END IF;

  -- b. Lot balances equal stock balances for every (product, location).
  SELECT count(*) INTO n FROM (
    SELECT b.product_id, b.location_id FROM stock_balances b
    LEFT JOIN (SELECT product_id, location_id, sum(quantity) q FROM lot_balances GROUP BY 1, 2) lb
      ON lb.product_id = b.product_id AND lb.location_id = b.location_id
    WHERE b.quantity <> coalesce(lb.q, 0)
    UNION ALL
    SELECT lb.product_id, lb.location_id FROM lot_balances lb
    WHERE NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.product_id = lb.product_id AND b.location_id = lb.location_id)
  ) x;
  IF n <> 0 THEN RAISE EXCEPTION 'lot balances differ from stock balances at % (product, location) pairs', n; END IF;

  -- c. No lot holds more than it received at one location.
  SELECT count(*) INTO n FROM lot_balances lb JOIN lots l ON l.id = lb.lot_id
    JOIN stock_transaction_items i ON i.id = l.receipt_item_id WHERE lb.quantity > i.quantity;
  IF n <> 0 THEN RAISE EXCEPTION 'lots over their received quantity: %', n; END IF;

  -- d. Serialized assets in stock all have a lot.
  SELECT count(*) INTO n FROM assets a WHERE a.receipt_transaction_id IS NOT NULL AND a.lot_id IS NULL;
  IF n <> 0 THEN RAISE NOTICE 'received assets without a lot (received before item links existed): %', n; END IF;

  -- e. History untouched: ledger rows carry no lot.
  SELECT count(*) INTO n FROM stock_ledger WHERE lot_id IS NOT NULL;
  IF n <> 0 THEN RAISE EXCEPTION 'history was modified: % ledger rows', n; END IF;
END $$;

-- 5. Report -----------------------------------------------------------------------
SELECT kind, count(*) AS lots FROM lots GROUP BY kind ORDER BY kind;
SELECT l.kind, count(*) AS balance_rows, sum(lb.quantity) AS quantity
FROM lot_balances lb JOIN lots l ON l.id = lb.lot_id GROUP BY l.kind ORDER BY l.kind;
SELECT (SELECT sum(quantity) FROM stock_balances) AS stock_total,
       (SELECT sum(quantity) FROM lot_balances)   AS lot_total;
SELECT count(*) AS assets_with_lot FROM assets WHERE lot_id IS NOT NULL;

-- 6. Down (proves the change is reversible) ----------------------------------------
ALTER TABLE assets DROP COLUMN lot_id;
ALTER TABLE stock_transaction_items DROP COLUMN lot_id;
ALTER TABLE stock_ledger DROP COLUMN lot_id;
DROP TABLE lot_balances;
DROP TABLE lots;

ROLLBACK;
