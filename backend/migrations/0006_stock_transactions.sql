-- File: backend/migrations/0006_stock_transactions.sql
-- Stock transaction headers and lines with posted-document guards
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
-- =============================================================================
-- 5. STOCK TRANSACTIONS (document header + lines)
-- =============================================================================
CREATE TABLE stock_transactions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_no        text NOT NULL UNIQUE,
  transaction_type      transaction_type NOT NULL,
  status                transaction_status NOT NULL DEFAULT 'DRAFT',
  idempotency_key       text UNIQUE,         -- client-generated UUID: prevents duplicate submit
  transaction_date      date NOT NULL DEFAULT CURRENT_DATE,
  warehouse_id          uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,     -- source / main
  to_warehouse_id       uuid REFERENCES warehouses(id) ON DELETE RESTRICT,              -- TRANSFER only
  supplier_id           uuid REFERENCES suppliers(id) ON DELETE RESTRICT,               -- STOCK_IN
  reference_doc_no      text,                -- PO / invoice / delivery note
  requester_id          uuid REFERENCES users(id) ON DELETE RESTRICT,                   -- STOCK_OUT / RETURN: employee
  requester_department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  issued_by             uuid REFERENCES users(id) ON DELETE RESTRICT,                   -- staff who handed over
  purpose               text,
  reference_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,  -- RETURN -> original STOCK_OUT
  reversal_of_id        uuid UNIQUE REFERENCES stock_transactions(id) ON DELETE RESTRICT, -- REVERSAL -> original (max 1)
  reversal_reason       text,
  remarks               text,
  total_quantity        numeric(18,4) NOT NULL DEFAULT 0,
  total_value           numeric(20,4) NOT NULL DEFAULT 0,
  posted_at             timestamptz,
  posted_by             uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by            uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_tx_posted_fields CHECK (
    (status IN ('POSTED', 'REVERSED') AND posted_at IS NOT NULL AND posted_by IS NOT NULL)
    OR status IN ('DRAFT', 'CANCELLED')),
  CONSTRAINT chk_tx_transfer_target CHECK (
    (transaction_type = 'TRANSFER') = (to_warehouse_id IS NOT NULL)
    OR (transaction_type = 'REVERSAL')),
  CONSTRAINT chk_tx_stock_out_requester CHECK (
    transaction_type NOT IN ('STOCK_OUT', 'RETURN') OR requester_id IS NOT NULL),
  CONSTRAINT chk_tx_stock_out_purpose CHECK (
    transaction_type <> 'STOCK_OUT' OR coalesce(btrim(purpose), '') <> ''),
  CONSTRAINT chk_tx_reversal_link CHECK (
    (transaction_type = 'REVERSAL') = (reversal_of_id IS NOT NULL)),
  CONSTRAINT chk_tx_reversal_reason CHECK (
    transaction_type <> 'REVERSAL' OR coalesce(btrim(reversal_reason), '') <> ''),
  CONSTRAINT chk_tx_not_self_reference CHECK (
    reference_transaction_id IS DISTINCT FROM id AND reversal_of_id IS DISTINCT FROM id),
  CONSTRAINT chk_tx_totals CHECK (total_quantity >= 0)
);
CREATE INDEX idx_tx_type_date      ON stock_transactions(transaction_type, transaction_date DESC);
CREATE INDEX idx_tx_warehouse_date ON stock_transactions(warehouse_id, transaction_date DESC);
CREATE INDEX idx_tx_to_warehouse   ON stock_transactions(to_warehouse_id) WHERE to_warehouse_id IS NOT NULL;
CREATE INDEX idx_tx_requester      ON stock_transactions(requester_id, transaction_date DESC) WHERE requester_id IS NOT NULL;
CREATE INDEX idx_tx_supplier       ON stock_transactions(supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX idx_tx_reference      ON stock_transactions(reference_transaction_id) WHERE reference_transaction_id IS NOT NULL;
CREATE INDEX idx_tx_status         ON stock_transactions(status);

CREATE TABLE stock_transaction_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id     uuid NOT NULL REFERENCES stock_transactions(id) ON DELETE CASCADE,
  line_no            integer NOT NULL,
  product_id         uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  asset_id           uuid,                     -- FK added after assets table (SERIALIZED lines)
  serial_number      text,                     -- for STOCK_IN of new serialized items before asset exists
  from_location_id   uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,  -- OUT side
  to_location_id     uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,  -- IN side
  quantity           numeric(18,4) NOT NULL,
  unit_cost          numeric(18,4) NOT NULL DEFAULT 0,
  total_cost         numeric(20,4) GENERATED ALWAYS AS (round(quantity * unit_cost, 4)) STORED,
  condition          asset_condition,          -- RETURN: inspected condition
  reference_item_id  uuid REFERENCES stock_transaction_items(id) ON DELETE RESTRICT,  -- RETURN -> issued line
  returned_quantity  numeric(18,4) NOT NULL DEFAULT 0,  -- on STOCK_OUT lines: qty returned so far
  remarks            text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_tx_item_line UNIQUE (transaction_id, line_no),
  CONSTRAINT chk_tx_item_quantity CHECK (quantity > 0),
  CONSTRAINT chk_tx_item_cost CHECK (unit_cost >= 0),
  CONSTRAINT chk_tx_item_location CHECK (from_location_id IS NOT NULL OR to_location_id IS NOT NULL),
  CONSTRAINT chk_tx_item_serial_qty CHECK (
    (asset_id IS NULL AND serial_number IS NULL) OR quantity = 1),
  CONSTRAINT chk_tx_item_returned CHECK (returned_quantity >= 0 AND returned_quantity <= quantity),
  CONSTRAINT chk_tx_item_move_differs CHECK (
    from_location_id IS NULL OR to_location_id IS NULL OR from_location_id <> to_location_id)
);
CREATE INDEX idx_tx_items_tx        ON stock_transaction_items(transaction_id);
CREATE INDEX idx_tx_items_product   ON stock_transaction_items(product_id);
CREATE INDEX idx_tx_items_asset     ON stock_transaction_items(asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX idx_tx_items_reference ON stock_transaction_items(reference_item_id) WHERE reference_item_id IS NOT NULL;
-- Same serial cannot appear twice in one document
CREATE UNIQUE INDEX uq_tx_items_serial_in_tx
  ON stock_transaction_items(transaction_id, product_id, serial_number) WHERE serial_number IS NOT NULL;
CREATE UNIQUE INDEX uq_tx_items_asset_in_tx
  ON stock_transaction_items(transaction_id, asset_id) WHERE asset_id IS NOT NULL;

-- Posted documents are immutable except POSTED -> REVERSED (+ updated_at/updated_by).
CREATE OR REPLACE FUNCTION fn_tx_guard_posted() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Cannot delete transaction % in status %', OLD.transaction_no, OLD.status
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('POSTED', 'REVERSED', 'CANCELLED') THEN
    IF OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
       AND (to_jsonb(NEW) - 'status' - 'updated_at' - 'updated_by')
         = (to_jsonb(OLD) - 'status' - 'updated_at' - 'updated_by') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Transaction % is % and cannot be modified', OLD.transaction_no, OLD.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_tx_guard_posted
  BEFORE UPDATE OR DELETE ON stock_transactions
  FOR EACH ROW EXECUTE FUNCTION fn_tx_guard_posted();
CREATE TRIGGER trg_tx_updated_at BEFORE UPDATE ON stock_transactions
  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Lines of a non-draft document are immutable, except STOCK_OUT.returned_quantity bookkeeping.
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
CREATE TRIGGER trg_tx_item_guard_posted
  BEFORE INSERT OR UPDATE OR DELETE ON stock_transaction_items
  FOR EACH ROW EXECUTE FUNCTION fn_tx_item_guard_posted();
-- NOTE: The service inserts items while header is DRAFT, then posts header in the
-- same DB transaction (DRAFT -> POSTED), so INSERT on POSTED headers is rejected.

-- Down Migration
DROP TABLE IF EXISTS stock_transaction_items, stock_transactions;
DROP FUNCTION IF EXISTS fn_tx_item_guard_posted();
DROP FUNCTION IF EXISTS fn_tx_guard_posted();
