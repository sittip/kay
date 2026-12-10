-- =============================================================================
-- File: docs/database/schema-verification.sql
-- Phase 1 design verification: exercises the inventory business rules that
-- the schema enforces at database level. Run on an empty DB after schema.sql:
--   psql -v ON_ERROR_STOP=1 -f schema.sql -f schema-verification.sql
-- Every block either succeeds or asserts the expected failure. Rolls back.
-- =============================================================================
\pset tuples_only on
BEGIN;

-- ---------- fixtures ---------------------------------------------------------
INSERT INTO roles(id, code, name, is_system) VALUES
  ('00000000-0000-0000-0000-000000000001', 'SUPER_ADMIN', 'Super Admin', true);
INSERT INTO users(id, email, full_name, role_id) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.com', 'Admin', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-0000000000a2', 'emp1@example.com',  'Employee 1', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-0000000000a3', 'emp2@example.com',  'Employee 2', '00000000-0000-0000-0000-000000000001');
INSERT INTO units(id, code, name) VALUES ('00000000-0000-0000-0000-0000000000b1', 'PCS', 'Piece');
INSERT INTO categories(id, code, name, item_type) VALUES
  ('00000000-0000-0000-0000-0000000000c1', 'IT', 'IT Equipment', 'IT_EQUIPMENT'),
  ('00000000-0000-0000-0000-0000000000c2', 'OFF', 'Office Supplies', 'OFFICE_SUPPLY');
INSERT INTO products(id, sku, name, category_id, item_type, unit_id, tracking_type, is_asset, min_stock) VALUES
  ('00000000-0000-0000-0000-0000000000d1', 'PEN-001', 'Blue pen', '00000000-0000-0000-0000-0000000000c2', 'OFFICE_SUPPLY', '00000000-0000-0000-0000-0000000000b1', 'QUANTITY', false, 10),
  ('00000000-0000-0000-0000-0000000000d2', 'NB-001',  'Notebook 14"', '00000000-0000-0000-0000-0000000000c1', 'IT_EQUIPMENT', '00000000-0000-0000-0000-0000000000b1', 'SERIALIZED', true, 1);
INSERT INTO warehouses(id, code, name, branch_code) VALUES
  ('00000000-0000-0000-0000-0000000000e1', 'WH-BKK', 'Bangkok HQ', 'BKK'),
  ('00000000-0000-0000-0000-0000000000e2', 'WH-CNX', 'Chiang Mai', 'CNX');

-- Location hierarchy WH-BKK: A > 01 > 01 > 01/02 ; WH-CNX: A > 01 > 01 > 01
INSERT INTO warehouse_locations(id, warehouse_id, parent_id, level, code, full_code, qr_code) VALUES
  ('00000000-0000-0000-0000-000000000f01', '00000000-0000-0000-0000-0000000000e1', NULL, 'ZONE', 'A', 'A', 'LOC:WH-BKK:A'),
  ('00000000-0000-0000-0000-000000000f02', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f01', 'RACK', '01', 'A-01', 'LOC:WH-BKK:A-01'),
  ('00000000-0000-0000-0000-000000000f03', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f02', 'SHELF', '01', 'A-01-01', 'LOC:WH-BKK:A-01-01'),
  ('00000000-0000-0000-0000-000000000f04', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f03', 'SLOT', '01', 'A-01-01-01', 'LOC:WH-BKK:A-01-01-01'),
  ('00000000-0000-0000-0000-000000000f05', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f03', 'SLOT', '02', 'A-01-01-02', 'LOC:WH-BKK:A-01-01-02'),
  ('00000000-0000-0000-0000-000000000f11', '00000000-0000-0000-0000-0000000000e2', NULL, 'ZONE', 'A', 'A', 'LOC:WH-CNX:A'),
  ('00000000-0000-0000-0000-000000000f12', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-000000000f11', 'RACK', '01', 'A-01', 'LOC:WH-CNX:A-01'),
  ('00000000-0000-0000-0000-000000000f13', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-000000000f12', 'SHELF', '01', 'A-01-01', 'LOC:WH-CNX:A-01-01'),
  ('00000000-0000-0000-0000-000000000f14', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-000000000f13', 'SLOT', '01', 'A-01-01-01', 'LOC:WH-CNX:A-01-01-01');

-- Helper: assert that a statement fails
CREATE FUNCTION pg_temp.expect_error(sql text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE sql;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'PASS (rejected as expected): % -> %', label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % was accepted', label;
END $$;

-- ---------- R1: hierarchy validation ----------------------------------------
SELECT pg_temp.expect_error($$
  INSERT INTO warehouse_locations(warehouse_id, parent_id, level, code, full_code, qr_code)
  VALUES ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f01', 'SLOT', 'X', 'A-X', 'LOC:X')
$$, 'SLOT directly under ZONE');
SELECT pg_temp.expect_error($$
  INSERT INTO warehouse_locations(warehouse_id, parent_id, level, code, full_code, qr_code)
  VALUES ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f03', 'SLOT', '09', 'A-01-01-01', 'LOC:dup')
$$, 'duplicate slot full_code in warehouse');

-- ---------- R2: STOCK_IN 100 pens @ 5.00 ------------------------------------
INSERT INTO stock_transactions(id, transaction_no, transaction_type, warehouse_id, created_by, idempotency_key)
VALUES ('10000000-0000-0000-0000-000000000001', fn_next_document_no('RCV'), 'STOCK_IN',
        '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a1', 'idem-1');
INSERT INTO stock_transaction_items(id, transaction_id, line_no, product_id, to_location_id, quantity, unit_cost)
VALUES ('11000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 1,
        '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000f04', 100, 5);
UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = '00000000-0000-0000-0000-0000000000a1'
 WHERE id = '10000000-0000-0000-0000-000000000001';
INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
                         location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
VALUES ('10000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001', 'STOCK_IN', 'IN',
        '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f04',
        100, 5, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1');

DO $$ BEGIN
  ASSERT (SELECT quantity FROM stock_balances WHERE location_id = '00000000-0000-0000-0000-000000000f04') = 100, 'balance 100';
  ASSERT (SELECT total_value FROM stock_balances WHERE location_id = '00000000-0000-0000-0000-000000000f04') = 500, 'value 500';
  RAISE NOTICE 'PASS: stock in updated balance via ledger';
END $$;

-- ---------- R3: duplicate submission (idempotency key) ----------------------
SELECT pg_temp.expect_error($$
  INSERT INTO stock_transactions(transaction_no, transaction_type, warehouse_id, created_by, idempotency_key)
  VALUES ('RCV-DUP', 'STOCK_IN', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a1', 'idem-1')
$$, 'duplicate idempotency key');
SELECT pg_temp.expect_error($$
  INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
    location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
  VALUES ('10000000-0000-0000-0000-000000000001', '11000000-0000-0000-0000-000000000001', 'STOCK_IN', 'IN',
    '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f04',
    100, 5, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1')
$$, 'double posting same line');

-- ---------- R4: immutability ------------------------------------------------
SELECT pg_temp.expect_error($$ UPDATE stock_ledger SET quantity = 1 $$, 'update ledger');
SELECT pg_temp.expect_error($$ DELETE FROM stock_ledger $$, 'delete ledger');
SELECT pg_temp.expect_error($$ UPDATE stock_balances SET quantity = 999 $$, 'direct balance update');
SELECT pg_temp.expect_error($$ UPDATE stock_transactions SET remarks = 'x' WHERE id = '10000000-0000-0000-0000-000000000001' $$, 'edit posted header');
SELECT pg_temp.expect_error($$ UPDATE stock_transaction_items SET quantity = 1 WHERE id = '11000000-0000-0000-0000-000000000001' $$, 'edit posted line');

-- ---------- R5: no negative stock -------------------------------------------
INSERT INTO stock_transactions(id, transaction_no, transaction_type, warehouse_id, requester_id, purpose, created_by)
VALUES ('10000000-0000-0000-0000-000000000002', fn_next_document_no('ISS'), 'STOCK_OUT',
        '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000a2', 'Office use', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO stock_transaction_items(id, transaction_id, line_no, product_id, from_location_id, quantity)
VALUES ('11000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 1,
        '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000f04', 30);
UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = '00000000-0000-0000-0000-0000000000a1'
 WHERE id = '10000000-0000-0000-0000-000000000002';
SELECT pg_temp.expect_error($$
  INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
    location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
  VALUES ('10000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000002', 'STOCK_OUT', 'OUT',
    '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f04',
    101, 0, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1')
$$, 'issue 101 from 100');
INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
  location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
VALUES ('10000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000002', 'STOCK_OUT', 'OUT',
  '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f04',
  30, 0, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1');

-- ---------- R6: atomic transfer WH-BKK slot -> WH-CNX slot (20 pcs) ----------
INSERT INTO stock_transactions(id, transaction_no, transaction_type, warehouse_id, to_warehouse_id, created_by)
VALUES ('10000000-0000-0000-0000-000000000003', fn_next_document_no('TRF'), 'TRANSFER',
        '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO stock_transaction_items(id, transaction_id, line_no, product_id, from_location_id, to_location_id, quantity)
VALUES ('11000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', 1,
        '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000f04', '00000000-0000-0000-0000-000000000f14', 20);
UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = '00000000-0000-0000-0000-0000000000a1'
 WHERE id = '10000000-0000-0000-0000-000000000003';
INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
  location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
VALUES ('10000000-0000-0000-0000-000000000003', '11000000-0000-0000-0000-000000000003', 'TRANSFER', 'OUT',
  '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f04',
  20, 0, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1');
-- destination valued at source avg cost (service passes ledger OUT unit_cost)
INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
  location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
VALUES ('10000000-0000-0000-0000-000000000003', '11000000-0000-0000-0000-000000000003', 'TRANSFER', 'IN',
  '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-000000000f14',
  20, 5, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1');

-- location / warehouse mismatch must be rejected (composite FK)
SELECT pg_temp.expect_error($$
  INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
    location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
  VALUES ('10000000-0000-0000-0000-000000000003', '11000000-0000-0000-0000-000000000002', 'TRANSFER', 'IN',
    '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f14',
    1, 5, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1')
$$, 'slot from another warehouse');
-- stock only in SLOT level
SELECT pg_temp.expect_error($$
  INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
    location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
  VALUES ('10000000-0000-0000-0000-000000000003', '11000000-0000-0000-0000-000000000002', 'TRANSFER', 'IN',
    '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f03',
    1, 5, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1')
$$, 'stock in SHELF (non-slot)');

DO $$ BEGIN
  ASSERT (SELECT quantity FROM stock_balances WHERE location_id = '00000000-0000-0000-0000-000000000f04') = 50, 'BKK 50';
  ASSERT (SELECT quantity FROM stock_balances WHERE location_id = '00000000-0000-0000-0000-000000000f14') = 20, 'CNX 20';
  ASSERT (SELECT total_value FROM stock_balances WHERE location_id = '00000000-0000-0000-0000-000000000f14') = 100, 'CNX value 100';
  RAISE NOTICE 'PASS: transfer moved qty and value atomically';
END $$;

-- ---------- R7: reversal ----------------------------------------------------
INSERT INTO stock_transactions(id, transaction_no, transaction_type, warehouse_id, reversal_of_id, reversal_reason, created_by)
VALUES ('10000000-0000-0000-0000-000000000004', fn_next_document_no('REV'), 'REVERSAL',
        '00000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-000000000002', 'Wrong requester', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO stock_transaction_items(id, transaction_id, line_no, product_id, to_location_id, quantity, unit_cost)
VALUES ('11000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000004', 1,
        '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000f04', 30, 5);
UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = '00000000-0000-0000-0000-0000000000a1'
 WHERE id = '10000000-0000-0000-0000-000000000004';
INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
  location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, created_by)
VALUES ('10000000-0000-0000-0000-000000000004', '11000000-0000-0000-0000-000000000004', 'REVERSAL', 'IN',
  '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f04',
  30, 5, 0, 0, 0, 0, '00000000-0000-0000-0000-0000000000a1');
UPDATE stock_transactions SET status = 'REVERSED' WHERE id = '10000000-0000-0000-0000-000000000002';
SELECT pg_temp.expect_error($$
  INSERT INTO stock_transactions(transaction_no, transaction_type, warehouse_id, reversal_of_id, reversal_reason, created_by)
  VALUES ('REV-DUP', 'REVERSAL', '00000000-0000-0000-0000-0000000000e1', '10000000-0000-0000-0000-000000000002', 'again', '00000000-0000-0000-0000-0000000000a1')
$$, 'second reversal of same document');

-- ---------- R8: assets: one holder at a time --------------------------------
INSERT INTO assets(id, asset_code, product_id, serial_number, qr_code, warehouse_id, location_id, purchase_cost)
VALUES ('20000000-0000-0000-0000-000000000001', fn_next_document_no('AST', ''), '00000000-0000-0000-0000-0000000000d2',
        'SN-0001', 'AST:SN-0001', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f05', 30000);
SELECT pg_temp.expect_error($$
  INSERT INTO assets(asset_code, product_id, serial_number, qr_code, warehouse_id, location_id)
  VALUES ('AST-X', '00000000-0000-0000-0000-0000000000d1', 'SN-9', 'AST:SN-9', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f05')
$$, 'asset on QUANTITY product');
SELECT pg_temp.expect_error($$
  INSERT INTO assets(asset_code, product_id, serial_number, qr_code, warehouse_id, location_id)
  VALUES ('AST-Y', '00000000-0000-0000-0000-0000000000d2', 'sn-0001', 'AST:Y', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000f05')
$$, 'duplicate serial (case-insensitive)');
SELECT pg_temp.expect_error($$
  UPDATE assets SET status = 'ASSIGNED' WHERE id = '20000000-0000-0000-0000-000000000001'
$$, 'ASSIGNED without holder');

INSERT INTO asset_assignments(asset_id, assignee_id, issue_transaction_id, issue_item_id, assigned_by, condition_on_issue)
VALUES ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a2',
        '10000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 'NEW');
SELECT pg_temp.expect_error($$
  INSERT INTO asset_assignments(asset_id, assignee_id, issue_transaction_id, issue_item_id, assigned_by, condition_on_issue)
  VALUES ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a3',
          '10000000-0000-0000-0000-000000000002', '11000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 'NEW')
$$, 'assign same asset to second employee');

-- ---------- R9: reconciliation ----------------------------------------------
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM v_stock_reconciliation) = 0, 'balance must equal ledger';
  ASSERT (SELECT quantity FROM stock_balances WHERE location_id = '00000000-0000-0000-0000-000000000f04') = 80, 'BKK 80 after reversal';
  ASSERT fn_next_document_no('RCV') LIKE 'RCV-' || to_char(now(), 'YYYYMM') || '-00002', 'sequence increments';
  RAISE NOTICE 'PASS: balances reconcile with ledger; numbering OK';
END $$;

ROLLBACK;
