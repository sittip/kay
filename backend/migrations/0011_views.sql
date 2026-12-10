-- File: backend/migrations/0011_views.sql
-- Reconciliation and reporting views
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 10. REPORTING VIEWS
-- =============================================================================
-- Reconciliation: must always return 0 rows (used by health check + tests)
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

-- Serialized: assets held in a slot (IN_STOCK, IN_REPAIR, DAMAGED) must equal balance quantity.
-- Only IN_STOCK assets are available to issue; IN_REPAIR/DAMAGED stay on the books at their slot.
CREATE VIEW v_asset_balance_mismatch AS
SELECT b.product_id, b.location_id, b.quantity AS balance_qty, COUNT(a.id) AS asset_count
  FROM stock_balances b
  JOIN products p ON p.id = b.product_id AND p.tracking_type = 'SERIALIZED'
  LEFT JOIN assets a ON a.product_id = b.product_id AND a.location_id = b.location_id
 GROUP BY b.product_id, b.location_id, b.quantity
HAVING b.quantity <> COUNT(a.id);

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

-- Down Migration
DROP VIEW IF EXISTS v_product_stock_summary, v_asset_balance_mismatch, v_stock_reconciliation;
