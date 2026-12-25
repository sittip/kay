-- =============================================================================
-- File: docs/database/schema.sql
-- Enterprise Inventory & Asset Management System — Reference Schema (Phase 1)
-- Target: PostgreSQL 15+ (Supabase compatible)
--
-- This is the canonical schema design. In Phase 2 it is split into ordered
-- migration files under backend/prisma|src/database/migrations without changes
-- to table/column names, so API and Frontend stay consistent.
--
-- Conventions
--   * UUID primary keys (gen_random_uuid())
--   * NUMERIC(18,4) for quantities (no prices or monetary values: see section 17)
--   * timestamptz everywhere, snake_case names
--   * Soft-disable via is_active; hard delete only for drafts
--   * Ledger + audit logs are append-only (enforced by triggers)
--   * stock_balances are ONLY changed by the stock_ledger insert trigger
-- =============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- fuzzy search on names/SKU
CREATE EXTENSION IF NOT EXISTS citext;     -- case-insensitive codes / emails

-- -----------------------------------------------------------------------------
-- ENUM TYPES
-- -----------------------------------------------------------------------------
CREATE TYPE item_type AS ENUM (
  'IT_EQUIPMENT', 'SPARE_PART', 'OFFICE_SUPPLY', 'CONSUMABLE', 'TOOL_EQUIPMENT'
);
CREATE TYPE tracking_type AS ENUM ('QUANTITY', 'SERIALIZED');
CREATE TYPE location_level AS ENUM ('ZONE', 'RACK', 'SHELF', 'SLOT');
CREATE TYPE transaction_type AS ENUM (
  'STOCK_IN',        -- receive from supplier
  'STOCK_OUT',       -- issue to employee
  'TRANSFER',        -- warehouse->warehouse or slot->slot
  'RETURN',          -- return of previously issued items
  'ADJUSTMENT',      -- manual adjustment
  'COUNT_ADJUSTMENT',-- adjustment generated from stock count
  'REVERSAL'         -- reversal of a posted transaction
);
CREATE TYPE transaction_status AS ENUM ('DRAFT', 'POSTED', 'REVERSED', 'CANCELLED');
CREATE TYPE ledger_direction AS ENUM ('IN', 'OUT');
CREATE TYPE asset_status AS ENUM (
  'IN_STOCK', 'ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED'
);
CREATE TYPE asset_condition AS ENUM ('NEW', 'GOOD', 'FAIR', 'DAMAGED', 'BROKEN');
CREATE TYPE asset_event_type AS ENUM (
  'CREATED', 'RECEIVED', 'ASSIGNED', 'RETURNED', 'TRANSFERRED',
  'REPAIR_SENT', 'REPAIR_COMPLETED', 'STATUS_CHANGED', 'ADJUSTED',
  'DISPOSED', 'UPDATED'
);
CREATE TYPE stock_count_status AS ENUM (
  'DRAFT', 'IN_PROGRESS', 'COMPLETED', 'POSTED', 'CANCELLED'
);
CREATE TYPE repair_status AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- -----------------------------------------------------------------------------
-- GENERIC TRIGGER: updated_at
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- =============================================================================
-- 1. IDENTITY & ORGANISATION
-- =============================================================================
CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext NOT NULL UNIQUE,     -- SUPER_ADMIN, INVENTORY_ADMIN, WAREHOUSE_STAFF, EMPLOYEE, VIEWER
  name         text   NOT NULL,
  name_th      text,
  description  text,
  permissions  jsonb  NOT NULL DEFAULT '[]'::jsonb,  -- ["stock.in.create", "stock.adjust", ...]
  is_system    boolean NOT NULL DEFAULT false,       -- system roles cannot be deleted
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_roles_permissions_array CHECK (jsonb_typeof(permissions) = 'array')
);

CREATE TABLE departments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext NOT NULL UNIQUE,
  name         text   NOT NULL,
  name_th      text,
  parent_id    uuid REFERENCES departments(id) ON DELETE RESTRICT,
  cost_center  text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_departments_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id   uuid UNIQUE,                -- Supabase auth.users.id (NULL = employee record without login)
  employee_code  citext UNIQUE,
  email          citext UNIQUE,
  full_name      text NOT NULL,
  full_name_th   text,
  phone          text,
  position       text,
  role_id        uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  department_id  uuid REFERENCES departments(id) ON DELETE SET NULL,
  avatar_url     text,
  locale         text NOT NULL DEFAULT 'th',
  is_active      boolean NOT NULL DEFAULT true,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_users_locale CHECK (locale IN ('th', 'en')),
  CONSTRAINT chk_users_login_needs_email CHECK (auth_user_id IS NULL OR email IS NOT NULL)
);
CREATE INDEX idx_users_role        ON users(role_id);
CREATE INDEX idx_users_department  ON users(department_id);
CREATE INDEX idx_users_name_trgm   ON users USING gin (full_name gin_trgm_ops);

-- =============================================================================
-- 2. MASTER DATA
-- =============================================================================
CREATE TABLE categories (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         citext NOT NULL UNIQUE,
  name         text NOT NULL,
  name_th      text,
  item_type    item_type NOT NULL,           -- one of the 5 product groups
  parent_id    uuid REFERENCES categories(id) ON DELETE RESTRICT,
  description  text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_categories_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX idx_categories_parent ON categories(parent_id);
CREATE INDEX idx_categories_item_type ON categories(item_type);

CREATE TABLE units (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          citext NOT NULL UNIQUE,     -- PCS, BOX, M, ROLL, SET, REAM
  name          text NOT NULL,
  name_th       text,
  allow_decimal boolean NOT NULL DEFAULT false,  -- e.g. metres of LAN cable = true
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE suppliers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            citext NOT NULL UNIQUE,
  name            text NOT NULL,
  tax_id          text,
  contact_name    text,
  phone           text,
  email           citext,
  address         text,
  payment_terms   text,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by      uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_suppliers_name_trgm ON suppliers USING gin (name gin_trgm_ops);

CREATE TABLE products (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku              citext NOT NULL UNIQUE,
  barcode          citext UNIQUE,
  name             text NOT NULL,
  name_th          text,
  description      text,
  category_id      uuid NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  item_type        item_type NOT NULL,       -- denormalised from category for fast filtering
  unit_id          uuid NOT NULL REFERENCES units(id) ON DELETE RESTRICT,
  tracking_type    tracking_type NOT NULL DEFAULT 'QUANTITY',
  brand            text,
  model            text,
  specifications   jsonb NOT NULL DEFAULT '{}'::jsonb,
  image_path       text,                     -- Supabase Storage object path
  unit_price       numeric(18,4) NOT NULL DEFAULT 0,   -- standard / reference price
  min_stock        numeric(18,4) NOT NULL DEFAULT 0,
  max_stock        numeric(18,4),
  reorder_point    numeric(18,4),
  default_supplier_id uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  warranty_months  integer,
  is_asset         boolean NOT NULL DEFAULT false,     -- generate asset_code on receipt
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_products_unit_price  CHECK (unit_price >= 0),
  CONSTRAINT chk_products_min_stock   CHECK (min_stock >= 0),
  CONSTRAINT chk_products_max_stock   CHECK (max_stock IS NULL OR max_stock >= min_stock),
  CONSTRAINT chk_products_reorder     CHECK (reorder_point IS NULL OR reorder_point >= 0),
  CONSTRAINT chk_products_warranty    CHECK (warranty_months IS NULL OR warranty_months >= 0),
  CONSTRAINT chk_products_asset_serialized CHECK (is_asset = false OR tracking_type = 'SERIALIZED'),
  CONSTRAINT chk_products_specs_object CHECK (jsonb_typeof(specifications) = 'object')
);
CREATE INDEX idx_products_category    ON products(category_id);
CREATE INDEX idx_products_item_type   ON products(item_type) WHERE is_active;
CREATE INDEX idx_products_tracking    ON products(tracking_type);
CREATE INDEX idx_products_name_trgm   ON products USING gin (name gin_trgm_ops);
CREATE INDEX idx_products_name_th_trgm ON products USING gin (name_th gin_trgm_ops);
CREATE INDEX idx_products_sku_trgm    ON products USING gin ((sku::text) gin_trgm_ops);

-- =============================================================================
-- 3. WAREHOUSE & LOCATION
-- =============================================================================
CREATE TABLE warehouses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          citext NOT NULL UNIQUE,
  name          text NOT NULL,
  name_th       text,
  branch_code   citext NOT NULL,            -- branch / site
  branch_name   text,
  address       text,
  manager_id    uuid REFERENCES users(id) ON DELETE SET NULL,  -- warehouse custodian
  phone         text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by    uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_warehouses_branch ON warehouses(branch_code);

-- Warehouse-level permissions (which user may operate in which warehouse)
CREATE TABLE user_warehouse_access (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  warehouse_id  uuid NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
  can_view      boolean NOT NULL DEFAULT true,
  can_operate   boolean NOT NULL DEFAULT false,  -- stock in/out/transfer/return
  can_adjust    boolean NOT NULL DEFAULT false,  -- adjustment / post stock count
  is_custodian  boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_user_warehouse UNIQUE (user_id, warehouse_id)
);
CREATE INDEX idx_uwa_warehouse ON user_warehouse_access(warehouse_id);

-- Hierarchy: Warehouse > ZONE > RACK > SHELF > SLOT (adjacency list + materialised path)
CREATE TABLE warehouse_locations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id   uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  parent_id      uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  level          location_level NOT NULL,
  code           citext NOT NULL,            -- local code, e.g. "A", "01", "03", "05"
  full_code      citext NOT NULL,            -- e.g. "A-01-03-05" (unique in warehouse)
  name           text,
  path           text NOT NULL,              -- "/<zoneId>/<rackId>/..." for subtree queries
  qr_code        text NOT NULL UNIQUE,       -- payload e.g. "LOC:<warehouse_code>:<full_code>"
  capacity       numeric(18,4),              -- max quantity (in capacity_unit) for SLOT
  capacity_unit_id uuid REFERENCES units(id) ON DELETE SET NULL,
  max_weight_kg  numeric(12,3),
  sort_order     integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT uq_location_full_code UNIQUE (warehouse_id, full_code),
  CONSTRAINT uq_location_sibling_code UNIQUE (warehouse_id, parent_id, code),
  CONSTRAINT chk_location_zone_root CHECK ((level = 'ZONE') = (parent_id IS NULL)),
  CONSTRAINT chk_location_capacity CHECK (capacity IS NULL OR capacity > 0),
  CONSTRAINT chk_location_weight CHECK (max_weight_kg IS NULL OR max_weight_kg > 0),
  CONSTRAINT uq_location_id_warehouse UNIQUE (id, warehouse_id)  -- target for composite FKs
);
CREATE INDEX idx_locations_parent    ON warehouse_locations(parent_id);
CREATE INDEX idx_locations_wh_level  ON warehouse_locations(warehouse_id, level) WHERE is_active;
CREATE INDEX idx_locations_path      ON warehouse_locations(path text_pattern_ops);

-- Parent must be exactly one level above and in the same warehouse.
CREATE OR REPLACE FUNCTION fn_location_validate_parent() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  p warehouse_locations%ROWTYPE;
  expected location_level;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.path := '/' || NEW.id::text;
    RETURN NEW;
  END IF;
  SELECT * INTO p FROM warehouse_locations WHERE id = NEW.parent_id;
  IF p.warehouse_id <> NEW.warehouse_id THEN
    RAISE EXCEPTION 'Parent location belongs to another warehouse' USING ERRCODE = 'check_violation';
  END IF;
  expected := CASE p.level WHEN 'ZONE' THEN 'RACK'::location_level
                           WHEN 'RACK' THEN 'SHELF'::location_level
                           WHEN 'SHELF' THEN 'SLOT'::location_level END;
  IF expected IS NULL OR NEW.level <> expected THEN
    RAISE EXCEPTION 'Invalid hierarchy: % cannot be child of %', NEW.level, p.level
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.path := p.path || '/' || NEW.id::text;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_location_validate_parent
  BEFORE INSERT OR UPDATE OF parent_id, level, warehouse_id ON warehouse_locations
  FOR EACH ROW EXECUTE FUNCTION fn_location_validate_parent();

-- =============================================================================
-- 4. DOCUMENT NUMBERING
-- =============================================================================
CREATE TABLE document_sequences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prefix      text NOT NULL,          -- RCV, ISS, TRF, RTN, ADJ, CNA, REV, CNT, AST
  period      text NOT NULL,          -- YYYYMM ('' for non-periodic e.g. asset codes)
  last_value  bigint NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_document_sequence UNIQUE (prefix, period),
  CONSTRAINT chk_document_sequence_positive CHECK (last_value >= 0)
);

-- Atomic, gap-tolerant number generator: RCV-202612-00001
CREATE OR REPLACE FUNCTION fn_next_document_no(p_prefix text, p_period text DEFAULT to_char(now(), 'YYYYMM'))
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO document_sequences(prefix, period, last_value)
  VALUES (p_prefix, p_period, 1)
  ON CONFLICT (prefix, period)
  DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
  RETURNING last_value INTO v;
  IF p_period = '' THEN
    RETURN p_prefix || '-' || lpad(v::text, 6, '0');
  END IF;
  RETURN p_prefix || '-' || p_period || '-' || lpad(v::text, 5, '0');
END $$;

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

-- =============================================================================
-- 8. ASSETS
-- =============================================================================
CREATE TABLE assets (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_code         citext NOT NULL UNIQUE,        -- AST-000123
  product_id         uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  serial_number      citext NOT NULL,
  qr_code            text NOT NULL UNIQUE,          -- "AST:<asset_code>"
  barcode            citext UNIQUE,
  status             asset_status NOT NULL DEFAULT 'IN_STOCK',
  condition          asset_condition NOT NULL DEFAULT 'NEW',
  warehouse_id       uuid REFERENCES warehouses(id) ON DELETE RESTRICT,         -- where it is (if in stock / repair origin)
  location_id        uuid,
  current_holder_id  uuid REFERENCES users(id) ON DELETE RESTRICT,              -- when ASSIGNED
  current_department_id uuid REFERENCES departments(id) ON DELETE RESTRICT,
  supplier_id        uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  receipt_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  purchase_date      date,
  purchase_cost      numeric(18,4) NOT NULL DEFAULT 0,
  warranty_start     date,
  warranty_end       date,
  disposed_at        timestamptz,
  disposal_method    text,          -- SOLD, SCRAPPED, DONATED, WRITTEN_OFF
  disposal_value     numeric(18,4),
  disposal_reason    text,
  notes              text,
  version            bigint NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_asset_location FOREIGN KEY (location_id, warehouse_id)
    REFERENCES warehouse_locations(id, warehouse_id) ON DELETE RESTRICT,
  CONSTRAINT uq_asset_product_serial UNIQUE (product_id, serial_number),
  CONSTRAINT chk_asset_cost CHECK (purchase_cost >= 0),
  CONSTRAINT chk_asset_warranty CHECK (warranty_end IS NULL OR warranty_start IS NULL OR warranty_end >= warranty_start),
  -- State consistency
  CONSTRAINT chk_asset_in_stock CHECK (
    status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL)),
  CONSTRAINT chk_asset_assigned CHECK (
    status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL)),
  CONSTRAINT chk_asset_holder_only_assigned CHECK (
    current_holder_id IS NULL OR status = 'ASSIGNED'),
  CONSTRAINT chk_asset_disposed CHECK (
    (status = 'DISPOSED') = (disposed_at IS NOT NULL)),
  CONSTRAINT chk_asset_disposed_no_location CHECK (
    status NOT IN ('DISPOSED', 'LOST') OR location_id IS NULL),
  CONSTRAINT chk_asset_custody CHECK (
    status NOT IN ('IN_REPAIR', 'DAMAGED') OR (location_id IS NOT NULL AND current_holder_id IS NULL))
);
CREATE INDEX idx_assets_product   ON assets(product_id);
CREATE INDEX idx_assets_status    ON assets(status);
CREATE INDEX idx_assets_holder    ON assets(current_holder_id) WHERE current_holder_id IS NOT NULL;
CREATE INDEX idx_assets_location  ON assets(location_id) WHERE location_id IS NOT NULL;
CREATE INDEX idx_assets_warehouse ON assets(warehouse_id);
CREATE INDEX idx_assets_warranty  ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'LOST');
CREATE INDEX idx_assets_serial_trgm ON assets USING gin ((serial_number::text) gin_trgm_ops);
CREATE TRIGGER trg_assets_updated_at BEFORE UPDATE ON assets
  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Asset may only reference SERIALIZED products
CREATE OR REPLACE FUNCTION fn_asset_validate_product() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT tracking_type FROM products WHERE id = NEW.product_id) <> 'SERIALIZED' THEN
    RAISE EXCEPTION 'Assets require a SERIALIZED product' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_asset_validate_product
  BEFORE INSERT OR UPDATE OF product_id ON assets
  FOR EACH ROW EXECUTE FUNCTION fn_asset_validate_product();

ALTER TABLE stock_transaction_items
  ADD CONSTRAINT fk_tx_item_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;
ALTER TABLE stock_ledger
  ADD CONSTRAINT fk_ledger_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;
ALTER TABLE stock_count_items
  ADD CONSTRAINT fk_count_item_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;
ALTER TABLE stock_adjustments
  ADD CONSTRAINT fk_adjustment_asset FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE RESTRICT;

CREATE TABLE asset_assignments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id           uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  assignee_id        uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  department_id      uuid REFERENCES departments(id) ON DELETE RESTRICT,
  issue_transaction_id  uuid NOT NULL REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  issue_item_id      uuid NOT NULL REFERENCES stock_transaction_items(id) ON DELETE RESTRICT,
  return_transaction_id uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  assigned_at        timestamptz NOT NULL DEFAULT now(),
  assigned_by        uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  expected_return_at date,
  returned_at        timestamptz,
  received_by        uuid REFERENCES users(id) ON DELETE RESTRICT,
  condition_on_issue asset_condition NOT NULL,
  condition_on_return asset_condition,
  remarks            text,
  CONSTRAINT chk_assignment_return CHECK (
    (returned_at IS NULL AND return_transaction_id IS NULL AND condition_on_return IS NULL)
    OR (returned_at IS NOT NULL AND return_transaction_id IS NOT NULL AND condition_on_return IS NOT NULL)),
  CONSTRAINT chk_assignment_dates CHECK (returned_at IS NULL OR returned_at >= assigned_at)
);
-- RULE: an asset can have at most ONE open assignment
CREATE UNIQUE INDEX uq_asset_open_assignment ON asset_assignments(asset_id) WHERE returned_at IS NULL;
CREATE INDEX idx_assignments_assignee ON asset_assignments(assignee_id, assigned_at DESC);
CREATE INDEX idx_assignments_asset    ON asset_assignments(asset_id, assigned_at DESC);

CREATE TABLE asset_repairs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_no        text NOT NULL UNIQUE,          -- RPR-202612-00001
  asset_id         uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  status           repair_status NOT NULL DEFAULT 'OPEN',
  problem          text NOT NULL,
  vendor_name      text,
  supplier_id      uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  is_warranty_claim boolean NOT NULL DEFAULT false,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  cost             numeric(18,4) NOT NULL DEFAULT 0,
  result           text,
  condition_after  asset_condition,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  completed_by     uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT chk_repair_cost CHECK (cost >= 0),
  CONSTRAINT chk_repair_completed CHECK (
    status <> 'COMPLETED' OR (completed_at IS NOT NULL AND condition_after IS NOT NULL))
);
CREATE UNIQUE INDEX uq_asset_open_repair ON asset_repairs(asset_id) WHERE status IN ('OPEN', 'IN_PROGRESS');
CREATE INDEX idx_repairs_status ON asset_repairs(status);

-- Full event timeline of an asset (append-only)
CREATE TABLE asset_history (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id          uuid NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  event_type        asset_event_type NOT NULL,
  from_status       asset_status,
  to_status         asset_status,
  from_warehouse_id uuid REFERENCES warehouses(id) ON DELETE RESTRICT,
  to_warehouse_id   uuid REFERENCES warehouses(id) ON DELETE RESTRICT,
  from_location_id  uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  to_location_id    uuid REFERENCES warehouse_locations(id) ON DELETE RESTRICT,
  from_holder_id    uuid REFERENCES users(id) ON DELETE RESTRICT,
  to_holder_id      uuid REFERENCES users(id) ON DELETE RESTRICT,
  condition         asset_condition,
  transaction_id    uuid REFERENCES stock_transactions(id) ON DELETE RESTRICT,
  assignment_id     uuid REFERENCES asset_assignments(id) ON DELETE RESTRICT,
  repair_id         uuid REFERENCES asset_repairs(id) ON DELETE RESTRICT,
  details           jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  performed_by      uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_asset_history_asset ON asset_history(asset_id, occurred_at DESC);
CREATE INDEX idx_asset_history_event ON asset_history(event_type, occurred_at DESC);
CREATE TRIGGER trg_asset_history_immutable
  BEFORE UPDATE OR DELETE ON asset_history
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_immutable();

-- =============================================================================
-- 9. AUDIT, ATTACHMENTS, SETTINGS
-- =============================================================================
CREATE TABLE audit_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_email  citext,                  -- denormalised: survives user deletion
  action       text NOT NULL,           -- e.g. STOCK_OUT.POST, PRODUCT.UPDATE, AUTH.LOGIN
  entity_type  text NOT NULL,           -- table / aggregate name
  entity_id    uuid,
  warehouse_id uuid REFERENCES warehouses(id) ON DELETE SET NULL,
  old_values   jsonb,
  new_values   jsonb,
  ip_address   inet,
  user_agent   text,
  request_id   text,
  CONSTRAINT chk_audit_action CHECK (length(action) BETWEEN 3 AND 100)
);
CREATE INDEX idx_audit_time    ON audit_logs(occurred_at DESC);
CREATE INDEX idx_audit_entity  ON audit_logs(entity_type, entity_id, occurred_at DESC);
CREATE INDEX idx_audit_actor   ON audit_logs(actor_id, occurred_at DESC);
CREATE INDEX idx_audit_action  ON audit_logs(action, occurred_at DESC);
CREATE TRIGGER trg_audit_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION fn_ledger_immutable();

CREATE TABLE attachments (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type    text NOT NULL,         -- STOCK_TRANSACTION, PRODUCT, ASSET, ASSET_REPAIR, STOCK_COUNT
  entity_id      uuid NOT NULL,
  bucket         text NOT NULL,         -- Supabase Storage bucket
  storage_path   text NOT NULL,         -- <entity_type>/<entity_id>/<uuid>.<ext>
  file_name      text NOT NULL,         -- original (sanitised) name
  mime_type      text NOT NULL,
  size_bytes     bigint NOT NULL,
  checksum_sha256 text NOT NULL,
  description    text,
  uploaded_at    timestamptz NOT NULL DEFAULT now(),
  uploaded_by    uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  deleted_at     timestamptz,
  deleted_by     uuid REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT uq_attachment_path UNIQUE (bucket, storage_path),
  CONSTRAINT chk_attachment_entity CHECK (entity_type IN
    ('STOCK_TRANSACTION', 'PRODUCT', 'ASSET', 'ASSET_REPAIR', 'STOCK_COUNT', 'SUPPLIER')),
  CONSTRAINT chk_attachment_size CHECK (size_bytes > 0 AND size_bytes <= 20971520),  -- 20 MB
  CONSTRAINT chk_attachment_mime CHECK (mime_type IN (
    'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  CONSTRAINT chk_attachment_checksum CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE INDEX idx_attachments_entity ON attachments(entity_type, entity_id) WHERE deleted_at IS NULL;

CREATE TABLE system_settings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key          citext NOT NULL UNIQUE,     -- e.g. company.name, stock.allow_backdate_days
  value        jsonb NOT NULL,
  value_type   text NOT NULL,              -- STRING, NUMBER, BOOLEAN, JSON
  description  text,
  is_public    boolean NOT NULL DEFAULT false,  -- readable by non-admins
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_settings_type CHECK (value_type IN ('STRING', 'NUMBER', 'BOOLEAN', 'JSON'))
);

-- updated_at triggers for remaining mutable tables
CREATE TRIGGER trg_roles_updated_at       BEFORE UPDATE ON roles               FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_departments_updated_at BEFORE UPDATE ON departments         FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_users_updated_at       BEFORE UPDATE ON users               FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_categories_updated_at  BEFORE UPDATE ON categories          FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_units_updated_at       BEFORE UPDATE ON units               FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_suppliers_updated_at   BEFORE UPDATE ON suppliers           FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_products_updated_at    BEFORE UPDATE ON products            FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_warehouses_updated_at  BEFORE UPDATE ON warehouses          FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_locations_updated_at   BEFORE UPDATE ON warehouse_locations FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_counts_updated_at      BEFORE UPDATE ON stock_counts        FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_settings_updated_at    BEFORE UPDATE ON system_settings     FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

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

-- =============================================================================
-- 11. MASTER DATA INTEGRITY (Phase 4, migration 0013)
-- =============================================================================
CREATE OR REPLACE FUNCTION fn_categories_validate() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_type item_type;
BEGIN
  -- Serialise tree changes so two concurrent re-parentings cannot build a cycle together.
  PERFORM pg_advisory_xact_lock(hashtext('iams.category-tree'));
  IF NEW.parent_id IS NOT NULL THEN
    SELECT item_type INTO parent_type FROM categories WHERE id = NEW.parent_id;
    IF parent_type IS NOT NULL AND parent_type <> NEW.item_type THEN
      RAISE EXCEPTION 'Category % must have the same item type as its parent', NEW.code
        USING ERRCODE = 'check_violation', HINT = 'CATEGORY_ITEM_TYPE_MISMATCH';
    END IF;
    IF TG_OP = 'UPDATE' AND EXISTS (
      WITH RECURSIVE up AS (
        SELECT c.id, c.parent_id FROM categories c WHERE c.id = NEW.parent_id
        UNION
        SELECT c.id, c.parent_id FROM categories c JOIN up ON c.id = up.parent_id
      )
      SELECT 1 FROM up WHERE up.id = NEW.id
    ) THEN
      RAISE EXCEPTION 'Category % cannot be moved under its own descendant', NEW.code
        USING ERRCODE = 'check_violation', HINT = 'CATEGORY_CYCLE';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.item_type <> OLD.item_type
     AND EXISTS (SELECT 1 FROM categories c WHERE c.parent_id = NEW.id AND c.item_type <> NEW.item_type) THEN
    RAISE EXCEPTION 'Category % has sub-categories of another item type', NEW.code
      USING ERRCODE = 'check_violation', HINT = 'CATEGORY_ITEM_TYPE_MISMATCH';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_categories_validate
  BEFORE INSERT OR UPDATE OF parent_id, item_type ON categories
  FOR EACH ROW EXECUTE FUNCTION fn_categories_validate();

-- Keeps the denormalised products.item_type in step when a category's type changes.
CREATE OR REPLACE FUNCTION fn_categories_sync_products() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE products SET item_type = NEW.item_type WHERE category_id = NEW.id AND item_type <> NEW.item_type;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_categories_sync_products
  AFTER UPDATE OF item_type ON categories
  FOR EACH ROW WHEN (OLD.item_type IS DISTINCT FROM NEW.item_type)
  EXECUTE FUNCTION fn_categories_sync_products();

CREATE OR REPLACE FUNCTION fn_products_set_item_type() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  SELECT item_type INTO NEW.item_type FROM categories WHERE id = NEW.category_id;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_products_set_item_type
  BEFORE INSERT OR UPDATE OF category_id, item_type ON products
  FOR EACH ROW EXECUTE FUNCTION fn_products_set_item_type();

CREATE OR REPLACE FUNCTION fn_departments_validate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('iams.department-tree'));
  IF TG_OP = 'UPDATE' AND NEW.parent_id IS NOT NULL AND EXISTS (
    WITH RECURSIVE up AS (
      SELECT d.id, d.parent_id FROM departments d WHERE d.id = NEW.parent_id
      UNION
      SELECT d.id, d.parent_id FROM departments d JOIN up ON d.id = up.parent_id
    )
    SELECT 1 FROM up WHERE up.id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Department % cannot be moved under its own descendant', NEW.code
      USING ERRCODE = 'check_violation', HINT = 'DEPARTMENT_CYCLE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_departments_validate
  BEFORE INSERT OR UPDATE OF parent_id ON departments
  FOR EACH ROW EXECUTE FUNCTION fn_departments_validate();

CREATE INDEX idx_departments_parent ON departments(parent_id);
CREATE INDEX idx_products_barcode_trgm ON products USING gin ((barcode::text) gin_trgm_ops);

-- =============================================================================
-- 12. LOCATION INTEGRITY (Phase 5, migration 0014)
--   location position / warehouse code immutable, no deactivation while holding stock,
--   active parent + warehouse required, locked active checks for receipts in fn_ledger_apply
-- =============================================================================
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

-- =============================================================================
-- 13. STOCK ENGINE (Phase 6, migration 0015)
-- =============================================================================
ALTER TABLE stock_transactions ADD COLUMN request_hash text;
ALTER TABLE stock_transactions ADD CONSTRAINT chk_tx_request_hash
  CHECK (request_hash IS NULL OR request_hash ~ '^[a-f0-9]{64}$');
CREATE INDEX idx_tx_created_by ON stock_transactions(created_by, created_at DESC);
CREATE INDEX idx_tx_posted_at  ON stock_transactions(posted_at DESC) WHERE posted_at IS NOT NULL;

-- =============================================================================
-- 14. ASSET LIFECYCLE (Phase 7, migration 0016)
-- =============================================================================
ALTER TABLE asset_repairs ADD COLUMN status_before asset_status;
ALTER TABLE asset_repairs ADD CONSTRAINT chk_repair_status_before
  CHECK (status_before IS NULL OR status_before IN ('IN_STOCK', 'DAMAGED'));
CREATE INDEX idx_repairs_asset ON asset_repairs(asset_id, sent_at DESC);

CREATE OR REPLACE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'  THEN p_to IN ('ASSIGNED', 'IN_REPAIR', 'DAMAGED', 'LOST', 'DISPOSED')
    WHEN 'ASSIGNED'  THEN p_to IN ('IN_STOCK', 'DAMAGED', 'LOST')
    WHEN 'IN_REPAIR' THEN p_to IN ('IN_STOCK', 'DAMAGED')
    WHEN 'DAMAGED'   THEN p_to IN ('IN_STOCK', 'IN_REPAIR', 'DISPOSED', 'LOST')
    WHEN 'LOST'      THEN p_to IN ('IN_STOCK')
    ELSE false                                   -- DISPOSED is terminal
  END
$$;

CREATE OR REPLACE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status = 'IN_REPAIR' AND NOT EXISTS (
       SELECT 1 FROM asset_repairs r WHERE r.asset_id = NEW.id AND r.status IN ('OPEN', 'IN_PROGRESS')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair to be IN_REPAIR', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF OLD.status = 'IN_REPAIR' AND EXISTS (
       SELECT 1 FROM asset_repairs r WHERE r.asset_id = NEW.id AND r.status IN ('OPEN', 'IN_PROGRESS')) THEN
    RAISE EXCEPTION 'Asset % still has an open repair', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_asset_status_transition
  BEFORE UPDATE OF status ON assets
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fn_asset_status_transition();

-- =============================================================================
-- 15. STOCK MOVEMENTS & COUNT (Phase 8, migration 0017)
-- =============================================================================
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

-- =============================================================================
-- 16. REPORTS (Phase 9, migration 0018)
-- =============================================================================
CREATE TABLE report_jobs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_key    varchar(50)  NOT NULL,
  format        varchar(10)  NOT NULL,
  params        jsonb        NOT NULL DEFAULT '{}'::jsonb,
  scope         jsonb        NOT NULL,
  locale        varchar(5)   NOT NULL DEFAULT 'th',
  status        varchar(20)  NOT NULL DEFAULT 'QUEUED',
  row_count     integer,
  file_name     varchar(200),
  mime_type     varchar(100),
  file_size     integer,
  content       bytea,
  error_code    varchar(60),
  error_message text,
  created_by    uuid         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  expires_at    timestamptz  NOT NULL DEFAULT now() + interval '1 day',
  CONSTRAINT chk_report_jobs_format CHECK (format IN ('xlsx', 'pdf')),
  CONSTRAINT chk_report_jobs_status CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED')),
  CONSTRAINT chk_report_jobs_done CHECK (status <> 'DONE' OR (content IS NOT NULL AND file_name IS NOT NULL AND finished_at IS NOT NULL)),
  CONSTRAINT chk_report_jobs_rows CHECK (row_count IS NULL OR row_count >= 0)
);
COMMENT ON TABLE report_jobs IS 'Background report exports (xlsx / pdf); files kept until expires_at';
CREATE INDEX idx_report_jobs_user ON report_jobs (created_by, created_at DESC);
CREATE INDEX idx_report_jobs_queue ON report_jobs (created_at) WHERE status = 'QUEUED';
CREATE INDEX idx_report_jobs_expires ON report_jobs (expires_at);

CREATE INDEX idx_ledger_posted_at ON stock_ledger (posted_at);

-- =============================================================================
-- 17. V3: NO FINANCIAL DATA (migration 0019)
-- =============================================================================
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

-- =============================================================================
-- 18. V3: REPAIR MANAGEMENT (migration 0021)
--   V3 asset statuses, repair requests (REP-YYYY-000001) with status history, logs and parts
--   (quantity only), in-app notifications, attachment tags, repair.* permissions.
-- =============================================================================
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'REPAIR_REQUESTED';
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'REPAIR_UPDATED';
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'REPAIR_CLOSED';
ALTER TYPE asset_event_type ADD VALUE IF NOT EXISTS 'RETIRED';

-- ---------------------------------------------------------------- numbering: optional width
DROP FUNCTION fn_next_document_no(text, text);
CREATE FUNCTION fn_next_document_no(p_prefix text, p_period text DEFAULT to_char(now(), 'YYYYMM'), p_width int DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO document_sequences(prefix, period, last_value)
  VALUES (p_prefix, p_period, 1)
  ON CONFLICT (prefix, period)
  DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
  RETURNING last_value INTO v;
  IF p_period = '' THEN
    RETURN p_prefix || '-' || lpad(v::text, coalesce(p_width, 6), '0');
  END IF;
  RETURN p_prefix || '-' || p_period || '-' || lpad(v::text, coalesce(p_width, 5), '0');
END $$;

-- ---------------------------------------------------------------- asset status rebuild
DROP TRIGGER trg_asset_status_transition ON assets;
DROP FUNCTION fn_asset_status_transition();
DROP FUNCTION fn_asset_transition_allowed(asset_status, asset_status);
ALTER TABLE assets DROP CONSTRAINT chk_asset_in_stock;
ALTER TABLE assets DROP CONSTRAINT chk_asset_assigned;
ALTER TABLE assets DROP CONSTRAINT chk_asset_holder_only_assigned;
ALTER TABLE assets DROP CONSTRAINT chk_asset_disposed;
ALTER TABLE assets DROP CONSTRAINT chk_asset_disposed_no_location;
ALTER TABLE assets DROP CONSTRAINT chk_asset_custody;
ALTER TABLE assets DROP CONSTRAINT chk_asset_voided;
DROP INDEX idx_assets_warranty;
ALTER TABLE asset_repairs DROP CONSTRAINT chk_repair_status_before;
ALTER TABLE asset_repairs DROP COLUMN status_before;

CREATE TYPE asset_retirement_code AS ENUM ('LOST', 'UNREPAIRABLE', 'OBSOLETE', 'OTHER');
ALTER TABLE assets ADD COLUMN retired_at timestamptz;
ALTER TABLE assets ADD COLUMN retirement_code asset_retirement_code;
ALTER TABLE assets ADD COLUMN retirement_note text;
UPDATE assets SET retired_at = updated_at, retirement_code = 'LOST' WHERE status = 'LOST';
UPDATE assets SET condition = 'DAMAGED' WHERE status = 'DAMAGED' AND condition NOT IN ('DAMAGED', 'BROKEN');

CREATE TYPE asset_status_v3 AS ENUM (
  'IN_STOCK', 'ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'RETIRED', 'DISPOSED'
);
CREATE FUNCTION fn_tmp_asset_status_v3(s asset_status) RETURNS asset_status_v3 LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE s::text WHEN 'IN_REPAIR' THEN 'UNDER_REPAIR' WHEN 'DAMAGED' THEN 'IN_STOCK' WHEN 'LOST' THEN 'RETIRED' ELSE s::text END)::asset_status_v3
$$;
ALTER TABLE assets ALTER COLUMN status DROP DEFAULT;
ALTER TABLE assets ALTER COLUMN status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(status);
ALTER TABLE asset_history ALTER COLUMN from_status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(from_status);
ALTER TABLE asset_history ALTER COLUMN to_status TYPE asset_status_v3 USING fn_tmp_asset_status_v3(to_status);
DROP FUNCTION fn_tmp_asset_status_v3(asset_status);
DROP TYPE asset_status;
ALTER TYPE asset_status_v3 RENAME TO asset_status;
ALTER TABLE assets ALTER COLUMN status SET DEFAULT 'IN_STOCK';

ALTER TABLE assets ADD CONSTRAINT chk_asset_in_stock CHECK (
  status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_assigned CHECK (
  status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_holder_status CHECK (
  current_holder_id IS NULL OR status IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'));
ALTER TABLE assets ADD CONSTRAINT chk_asset_repair_custody CHECK (
  status NOT IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
  OR ((location_id IS NOT NULL) <> (current_holder_id IS NOT NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_disposed CHECK ((status = 'DISPOSED') = (disposed_at IS NOT NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_off_books CHECK (
  status NOT IN ('RETIRED', 'DISPOSED') OR (location_id IS NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_retired CHECK (
  (status <> 'RETIRED' OR (retired_at IS NOT NULL AND retirement_code IS NOT NULL))
  AND (retired_at IS NULL OR status IN ('RETIRED', 'DISPOSED'))
  AND ((retired_at IS NULL) = (retirement_code IS NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_voided CHECK (voided_at IS NULL OR status = 'DISPOSED');
CREATE INDEX idx_assets_warranty ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'RETIRED');

-- Assets on a slot hold stock there, whatever their status (in stock or in repair at the slot).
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
         OR EXISTS (SELECT 1 FROM assets a WHERE a.location_id = NEW.id) THEN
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

CREATE OR REPLACE FUNCTION fn_warehouse_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'Warehouse code % cannot change', OLD.code
      USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_CODE_LOCKED';
  END IF;
  IF OLD.is_active AND NOT NEW.is_active THEN
    IF EXISTS (SELECT 1 FROM stock_balances b WHERE b.warehouse_id = NEW.id AND b.quantity > 0)
       OR EXISTS (SELECT 1 FROM assets a WHERE a.warehouse_id = NEW.id AND a.location_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Warehouse % still holds stock', NEW.code
        USING ERRCODE = 'check_violation', HINT = 'WAREHOUSE_HAS_STOCK';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- repair requests
CREATE TYPE repair_problem_type AS ENUM (
  'POWER_FAILURE', 'HARDWARE_FAILURE', 'NETWORK_PROBLEM', 'DISPLAY_PROBLEM', 'SOFTWARE_PROBLEM', 'PHYSICAL_DAMAGE', 'OTHER'
);
CREATE TYPE repair_priority AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
CREATE TYPE repair_request_status AS ENUM (
  'REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS', 'COMPLETED', 'CLOSED', 'CANCELLED'
);
CREATE TYPE repair_outcome AS ENUM ('REPAIRED', 'NOT_REPAIRED');

CREATE TABLE repair_requests (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_no              text NOT NULL UNIQUE,
  legacy_no              text UNIQUE,
  asset_id               uuid NOT NULL REFERENCES assets(id),
  reporter_id            uuid NOT NULL REFERENCES users(id),
  department_id          uuid REFERENCES departments(id),
  warehouse_id           uuid REFERENCES warehouses(id),
  problem_type           repair_problem_type NOT NULL DEFAULT 'OTHER',
  problem_detail         text NOT NULL,
  priority               repair_priority NOT NULL DEFAULT 'NORMAL',
  status                 repair_request_status NOT NULL DEFAULT 'REPAIR_REQUESTED',
  asset_status_before    asset_status NOT NULL,
  assigned_technician_id uuid REFERENCES users(id),
  outcome                repair_outcome,
  result                 text,
  condition_after        asset_condition,
  vendor_name            text,
  supplier_id            uuid REFERENCES suppliers(id),
  is_warranty_claim      boolean NOT NULL DEFAULT false,
  reported_at            timestamptz NOT NULL DEFAULT now(),
  due_at                 timestamptz NOT NULL,
  received_at            timestamptz,
  started_at             timestamptz,
  completed_at           timestamptz,
  completed_by           uuid REFERENCES users(id),
  closed_at              timestamptz,
  closed_by              uuid REFERENCES users(id),
  cancelled_at           timestamptz,
  cancelled_by           uuid REFERENCES users(id),
  cancel_reason          text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  version                bigint NOT NULL DEFAULT 1,
  CONSTRAINT chk_repair_status_before CHECK (asset_status_before IN ('IN_STOCK', 'ASSIGNED')),
  CONSTRAINT chk_repair_due CHECK (due_at >= reported_at),
  CONSTRAINT chk_repair_completed CHECK (
    status NOT IN ('COMPLETED', 'CLOSED') OR (completed_at IS NOT NULL AND outcome IS NOT NULL AND condition_after IS NOT NULL)),
  CONSTRAINT chk_repair_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL AND closed_by IS NOT NULL)),
  CONSTRAINT chk_repair_cancelled CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE UNIQUE INDEX uq_repair_active_asset ON repair_requests(asset_id)
  WHERE status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS');
CREATE INDEX idx_repair_requests_asset ON repair_requests(asset_id, reported_at DESC);
CREATE INDEX idx_repair_requests_status ON repair_requests(status, due_at);
CREATE INDEX idx_repair_requests_reporter ON repair_requests(reporter_id, reported_at DESC);
CREATE INDEX idx_repair_requests_technician ON repair_requests(assigned_technician_id) WHERE assigned_technician_id IS NOT NULL;
CREATE INDEX idx_repair_requests_warehouse ON repair_requests(warehouse_id);
CREATE TRIGGER trg_repair_requests_updated_at BEFORE UPDATE ON repair_requests
  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TABLE repair_status_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_id    uuid NOT NULL REFERENCES repair_requests(id),
  from_status  repair_request_status,
  to_status    repair_request_status NOT NULL,
  remark       text,
  changed_by   uuid NOT NULL REFERENCES users(id),
  changed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_repair_status_history ON repair_status_history(repair_id, changed_at);

CREATE TABLE repair_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_id     uuid NOT NULL REFERENCES repair_requests(id),
  inspected_at  timestamptz NOT NULL DEFAULT now(),
  performed_by  uuid NOT NULL REFERENCES users(id),
  findings      text,
  action_taken  text,
  result        text,
  remarks       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid NOT NULL REFERENCES users(id),
  CONSTRAINT chk_repair_log_content CHECK (coalesce(findings, action_taken, result, remarks) IS NOT NULL)
);
CREATE INDEX idx_repair_logs ON repair_logs(repair_id, inspected_at);

CREATE TABLE repair_log_parts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  log_id      uuid NOT NULL REFERENCES repair_logs(id) ON DELETE CASCADE,
  part_name   text NOT NULL,
  quantity    numeric(18,4) NOT NULL,
  unit        text,
  product_id  uuid REFERENCES products(id),
  CONSTRAINT chk_repair_part_qty CHECK (quantity > 0)
);
CREATE INDEX idx_repair_log_parts ON repair_log_parts(log_id);

-- Existing repairs: same ids, numbered by reporting order within each year.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM asset_repairs ORDER BY sent_at, repair_no LOOP
    INSERT INTO repair_requests(
      id, repair_no, legacy_no, asset_id, reporter_id, warehouse_id, problem_type, problem_detail, priority, status,
      asset_status_before, outcome, result, condition_after, vendor_name, supplier_id, is_warranty_claim,
      reported_at, due_at, received_at, started_at, completed_at, completed_by, closed_at, closed_by,
      cancelled_at, cancelled_by, cancel_reason, created_at)
    SELECT r.id,
           fn_next_document_no('REP', to_char(r.sent_at AT TIME ZONE 'Asia/Bangkok', 'YYYY'), 6),
           r.repair_no, r.asset_id, r.created_by, a.warehouse_id, 'OTHER', r.problem, 'NORMAL',
           CASE r.status::text WHEN 'COMPLETED' THEN 'CLOSED' WHEN 'CANCELLED' THEN 'CANCELLED' ELSE 'UNDER_REPAIR' END::repair_request_status,
           'IN_STOCK',
           CASE WHEN r.status = 'COMPLETED' THEN
             CASE WHEN r.condition_after IN ('DAMAGED', 'BROKEN') THEN 'NOT_REPAIRED' ELSE 'REPAIRED' END::repair_outcome END,
           CASE WHEN r.status = 'COMPLETED' THEN r.result END,
           r.condition_after, r.vendor_name, r.supplier_id, r.is_warranty_claim,
           r.sent_at, r.sent_at + interval '168 hours', r.sent_at, r.sent_at,
           CASE WHEN r.status = 'COMPLETED' THEN r.completed_at END,
           CASE WHEN r.status = 'COMPLETED' THEN r.completed_by END,
           CASE WHEN r.status = 'COMPLETED' THEN r.completed_at END,
           CASE WHEN r.status = 'COMPLETED' THEN coalesce(r.completed_by, r.created_by) END,
           CASE WHEN r.status = 'CANCELLED' THEN coalesce(r.completed_at, r.created_at) END,
           CASE WHEN r.status = 'CANCELLED' THEN coalesce(r.completed_by, r.created_by) END,
           CASE WHEN r.status = 'CANCELLED' THEN coalesce(r.result, '-') END,
           r.created_at
      FROM assets a WHERE a.id = r.asset_id;
  END LOOP;
END $$;
INSERT INTO repair_status_history(repair_id, from_status, to_status, remark, changed_by, changed_at)
SELECT id, NULL, status, 'migrated from ' || legacy_no, reporter_id, coalesce(closed_at, cancelled_at, reported_at)
  FROM repair_requests;

ALTER TABLE asset_history DROP CONSTRAINT asset_history_repair_id_fkey;
ALTER TABLE asset_history ADD CONSTRAINT asset_history_repair_id_fkey FOREIGN KEY (repair_id) REFERENCES repair_requests(id);
DROP TABLE asset_repairs;
DROP TYPE repair_status;

-- Exactly the transitions of the V3 asset state machine (docs/05 §5.0). Repair statuses are entered
-- only with a repair request that is not closed / cancelled, and left for service only once no
-- request is still active.
CREATE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'         THEN p_to IN ('ASSIGNED', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED')
    WHEN 'ASSIGNED'         THEN p_to IN ('IN_STOCK', 'REPAIR_REQUESTED')
    WHEN 'REPAIR_REQUESTED' THEN p_to IN ('UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED')
    WHEN 'UNDER_REPAIR'     THEN p_to IN ('WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED')
    WHEN 'WAITING_PARTS'    THEN p_to IN ('UNDER_REPAIR', 'REPAIRED', 'IN_STOCK', 'ASSIGNED')
    WHEN 'REPAIRED'         THEN p_to IN ('IN_STOCK', 'ASSIGNED')
    WHEN 'RETIRED'          THEN p_to IN ('IN_STOCK', 'DISPOSED')
    ELSE false                                   -- DISPOSED is terminal
  END
$$;

CREATE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED') AND NOT EXISTS (
       SELECT 1 FROM repair_requests r WHERE r.asset_id = NEW.id AND r.status NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair request to be %', OLD.asset_code, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_asset_status_transition
  BEFORE UPDATE OF status ON assets
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fn_asset_status_transition();

-- ---------------------------------------------------------------- notifications & attachments
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type         text NOT NULL,
  title        text NOT NULL,
  body         text,
  link         text,
  entity_type  text,
  entity_id    uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz
);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX idx_notifications_unread ON notifications(user_id) WHERE read_at IS NULL;

ALTER TABLE attachments ADD COLUMN tag text;
ALTER TABLE attachments ADD CONSTRAINT chk_attachment_tag CHECK (tag IS NULL OR tag IN ('BEFORE', 'AFTER'));

-- ---------------------------------------------------------------- role permissions
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.manage","repair.assign","repair.close","asset.override"]'::jsonb
 WHERE code = 'INVENTORY_ADMIN';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read"]'::jsonb
 WHERE code = 'WAREHOUSE_STAFF';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.assign","repair.close"]'::jsonb
 WHERE code = 'ASSET_OFFICER';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.manage","repair.close"]'::jsonb
 WHERE code = 'TECHNICIAN';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request"]'::jsonb
 WHERE code = 'EMPLOYEE';
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.read"]'::jsonb
 WHERE code = 'VIEWER';
-- Custom roles that could repair keep an equivalent: request, read and manage.
UPDATE roles SET permissions = (permissions - 'asset.repair') || '["repair.request","repair.read","repair.manage"]'::jsonb
 WHERE permissions ? 'asset.repair';
-- jsonb || keeps duplicates; make each list unique again.
UPDATE roles SET permissions = (SELECT jsonb_agg(DISTINCT p) FROM jsonb_array_elements_text(permissions) p)
 WHERE jsonb_array_length(permissions) > 0;

-- =============================================================================
-- 19. ASSET HUB: RBAC CATALOGUE (migration 0022)
--   permission catalogue + role_permissions (replaces roles.permissions jsonb), roles.warehouse_scope
-- =============================================================================
CREATE TYPE warehouse_scope AS ENUM ('ALL', 'VIEW_ALL', 'ASSIGNED');

CREATE TABLE permissions (
  code         text PRIMARY KEY,
  module       text NOT NULL,
  description  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_permissions_code CHECK (code ~ '^[a-z]+(\.[a-z]+)+$'),
  CONSTRAINT chk_permissions_module CHECK (module = split_part(code, '.', 1))
);

INSERT INTO permissions(code, module)
SELECT c, split_part(c, '.', 1)
  FROM unnest(ARRAY[
    'user.read', 'user.manage', 'role.manage', 'settings.manage', 'audit.read',
    'master.read', 'master.manage', 'product.read', 'product.manage', 'product.import',
    'warehouse.read', 'warehouse.manage', 'location.manage', 'inventory.read',
    'stock.in.create', 'stock.out.create', 'stock.out.self', 'stock.transfer.create', 'stock.return.create',
    'stock.adjust.create', 'stock.reverse', 'stock.count.manage', 'stock.count.post',
    'asset.read', 'asset.read.own', 'asset.manage', 'asset.issue', 'asset.dispose', 'asset.override',
    'repair.request', 'repair.read', 'repair.manage', 'repair.assign', 'repair.close',
    'dashboard.read', 'report.read', 'report.export'
  ]) AS c;

CREATE TABLE role_permissions (
  role_id          uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code  text NOT NULL REFERENCES permissions(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  granted_at       timestamptz NOT NULL DEFAULT now(),
  granted_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (role_id, permission_code)
);
CREATE INDEX idx_role_permissions_permission ON role_permissions(permission_code);

-- Existing grants move over as they are; an unknown code fails the migration instead of being dropped.
INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, p.code
  FROM roles r CROSS JOIN LATERAL jsonb_array_elements_text(r.permissions) AS p(code);

ALTER TABLE roles ADD COLUMN warehouse_scope warehouse_scope NOT NULL DEFAULT 'ASSIGNED';
UPDATE roles SET warehouse_scope = CASE code::text
  WHEN 'SUPER_ADMIN' THEN 'ALL'
  WHEN 'INVENTORY_ADMIN' THEN 'ALL'
  WHEN 'ASSET_OFFICER' THEN 'VIEW_ALL'
  WHEN 'TECHNICIAN' THEN 'VIEW_ALL'
  WHEN 'VIEWER' THEN 'VIEW_ALL'
  ELSE 'ASSIGNED' END::warehouse_scope;

ALTER TABLE roles ADD COLUMN created_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE roles ADD CONSTRAINT chk_roles_code CHECK (code ~ '^[A-Z][A-Z0-9_]{1,49}$');

ALTER TABLE roles DROP CONSTRAINT chk_roles_permissions_array;
ALTER TABLE roles DROP COLUMN permissions;

-- =============================================================================
-- 20. ASSET HUB: REPAIR-ENABLED PRODUCTS (migration 0023)
--   item types ELECTRONIC_EQUIPMENT / GENERAL_ASSET, products.repair_enabled, repair request trigger
-- =============================================================================
ALTER TYPE item_type ADD VALUE IF NOT EXISTS 'ELECTRONIC_EQUIPMENT';
ALTER TYPE item_type ADD VALUE IF NOT EXISTS 'GENERAL_ASSET';

ALTER TABLE products ADD COLUMN repair_enabled boolean NOT NULL DEFAULT false;
-- item_type is compared as text: a value added by ALTER TYPE cannot be used as an enum in the same transaction.
ALTER TABLE products ADD CONSTRAINT chk_products_repair_enabled CHECK (
  NOT repair_enabled
  OR (tracking_type = 'SERIALIZED' AND item_type::text IN ('IT_EQUIPMENT', 'ELECTRONIC_EQUIPMENT')));
UPDATE products SET repair_enabled = true WHERE tracking_type = 'SERIALIZED' AND item_type = 'IT_EQUIPMENT';
CREATE INDEX idx_products_repair_enabled ON products(id) WHERE repair_enabled;

CREATE FUNCTION fn_repair_request_product_enabled() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM assets a JOIN products p ON p.id = a.product_id
     WHERE a.id = NEW.asset_id AND p.repair_enabled
  ) THEN
    RAISE EXCEPTION 'Asset % belongs to a product that is not enabled for repair', NEW.asset_id
      USING ERRCODE = 'check_violation', HINT = 'REPAIR_NOT_ENABLED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_repair_request_product_enabled
  BEFORE INSERT OR UPDATE OF asset_id ON repair_requests
  FOR EACH ROW EXECUTE FUNCTION fn_repair_request_product_enabled();

-- =============================================================================
-- 21. ASSET HUB: HISTORY CANNOT BE DELETED (migration 0024)
-- =============================================================================
CREATE FUNCTION fn_history_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is history and cannot be deleted; cancel, reverse or adjust instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation', HINT = 'HISTORY_IMMUTABLE';
END $$;
CREATE TRIGGER trg_repair_requests_no_delete BEFORE DELETE ON repair_requests
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_requests_no_truncate BEFORE TRUNCATE ON repair_requests
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_logs_no_delete BEFORE DELETE ON repair_logs
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_logs_no_truncate BEFORE TRUNCATE ON repair_logs
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_log_parts_no_delete BEFORE DELETE ON repair_log_parts
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_log_parts_no_truncate BEFORE TRUNCATE ON repair_log_parts
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_status_history_no_delete BEFORE DELETE ON repair_status_history
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_repair_status_history_no_truncate BEFORE TRUNCATE ON repair_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_asset_assignments_no_delete BEFORE DELETE ON asset_assignments
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_asset_assignments_no_truncate BEFORE TRUNCATE ON asset_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_adjustments_no_delete BEFORE DELETE ON stock_adjustments
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_adjustments_no_truncate BEFORE TRUNCATE ON stock_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_counts_no_delete BEFORE DELETE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION fn_history_no_delete();
CREATE TRIGGER trg_stock_counts_no_truncate BEFORE TRUNCATE ON stock_counts
  FOR EACH STATEMENT EXECUTE FUNCTION fn_history_no_delete();

-- =============================================================================
-- 22. ASSET HUB: LOTS (migration 0025)
-- =============================================================================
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


-- =====================================================================
-- 23. ASSET HUB: ASSET STATUS DAMAGED (migration 0026)
-- =====================================================================
DROP TRIGGER trg_asset_status_transition ON assets;
DROP FUNCTION fn_asset_status_transition();
DROP FUNCTION fn_asset_transition_allowed(asset_status, asset_status);
ALTER TABLE assets DROP CONSTRAINT chk_asset_in_stock, DROP CONSTRAINT chk_asset_assigned, DROP CONSTRAINT chk_asset_holder_status,
  DROP CONSTRAINT chk_asset_repair_custody, DROP CONSTRAINT chk_asset_disposed, DROP CONSTRAINT chk_asset_off_books,
  DROP CONSTRAINT chk_asset_retired, DROP CONSTRAINT chk_asset_voided;
ALTER TABLE repair_requests DROP CONSTRAINT chk_repair_status_before;
DROP INDEX idx_assets_warranty;
ALTER TABLE assets ALTER COLUMN status DROP DEFAULT;

INSERT INTO audit_logs(actor_id, actor_email, action, entity_type, entity_id, warehouse_id, old_values, new_values, request_id)
SELECT NULL, NULL, 'ASSET.STATUS_MIGRATED', 'assets', a.id, a.warehouse_id,
       jsonb_build_object('status', 'IN_STOCK', 'condition', a.condition),
       jsonb_build_object('status', 'DAMAGED', 'assetCode', a.asset_code::text, 'reason', 'migration 0026: damaged assets cannot be issued'),
       'migration-0026'
  FROM assets a WHERE a.status = 'IN_STOCK' AND a.condition IN ('DAMAGED', 'BROKEN');

CREATE TYPE asset_status_v4 AS ENUM (
  'IN_STOCK', 'ASSIGNED', 'DAMAGED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'RETIRED', 'DISPOSED'
);
ALTER TABLE assets ALTER COLUMN status TYPE asset_status_v4
  USING (CASE WHEN status = 'IN_STOCK' AND condition IN ('DAMAGED', 'BROKEN') THEN 'DAMAGED' ELSE status::text END)::asset_status_v4;
ALTER TABLE asset_history ALTER COLUMN from_status TYPE asset_status_v4 USING from_status::text::asset_status_v4;
ALTER TABLE asset_history ALTER COLUMN to_status TYPE asset_status_v4 USING to_status::text::asset_status_v4;
ALTER TABLE repair_requests ALTER COLUMN asset_status_before TYPE asset_status_v4 USING asset_status_before::text::asset_status_v4;
DROP TYPE asset_status;
ALTER TYPE asset_status_v4 RENAME TO asset_status;
ALTER TABLE assets ALTER COLUMN status SET DEFAULT 'IN_STOCK';

ALTER TABLE assets ADD CONSTRAINT chk_asset_in_stock CHECK (
  status <> 'IN_STOCK' OR (location_id IS NOT NULL AND current_holder_id IS NULL AND condition NOT IN ('DAMAGED', 'BROKEN')));
ALTER TABLE assets ADD CONSTRAINT chk_asset_damaged CHECK (
  status <> 'DAMAGED' OR (location_id IS NOT NULL AND current_holder_id IS NULL AND condition IN ('DAMAGED', 'BROKEN')));
ALTER TABLE assets ADD CONSTRAINT chk_asset_assigned CHECK (
  status <> 'ASSIGNED' OR (current_holder_id IS NOT NULL AND location_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_holder_status CHECK (
  current_holder_id IS NULL OR status IN ('ASSIGNED', 'REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED'));
ALTER TABLE assets ADD CONSTRAINT chk_asset_repair_custody CHECK (
  status NOT IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED')
  OR ((location_id IS NOT NULL) <> (current_holder_id IS NOT NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_disposed CHECK ((status = 'DISPOSED') = (disposed_at IS NOT NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_off_books CHECK (
  status NOT IN ('RETIRED', 'DISPOSED') OR (location_id IS NULL AND current_holder_id IS NULL));
ALTER TABLE assets ADD CONSTRAINT chk_asset_retired CHECK (
  (status <> 'RETIRED' OR (retired_at IS NOT NULL AND retirement_code IS NOT NULL))
  AND (retired_at IS NULL OR status IN ('RETIRED', 'DISPOSED'))
  AND ((retired_at IS NULL) = (retirement_code IS NULL)));
ALTER TABLE assets ADD CONSTRAINT chk_asset_voided CHECK (voided_at IS NULL OR status = 'DISPOSED');
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_status_before CHECK (asset_status_before IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED'));
CREATE INDEX idx_assets_warranty ON assets(warranty_end) WHERE status NOT IN ('DISPOSED', 'RETIRED');

-- The asset state machine (docs/asset-hub/05 §3.4). Repair statuses still need an open repair request.
CREATE FUNCTION fn_asset_transition_allowed(p_from asset_status, p_to asset_status)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_from
    WHEN 'IN_STOCK'         THEN p_to IN ('ASSIGNED', 'DAMAGED', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED')
    WHEN 'ASSIGNED'         THEN p_to IN ('IN_STOCK', 'DAMAGED', 'REPAIR_REQUESTED')
    WHEN 'DAMAGED'          THEN p_to IN ('IN_STOCK', 'REPAIR_REQUESTED', 'RETIRED', 'DISPOSED')
    WHEN 'REPAIR_REQUESTED' THEN p_to IN ('UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'UNDER_REPAIR'     THEN p_to IN ('WAITING_PARTS', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'WAITING_PARTS'    THEN p_to IN ('UNDER_REPAIR', 'REPAIRED', 'IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'REPAIRED'         THEN p_to IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED')
    WHEN 'RETIRED'          THEN p_to IN ('IN_STOCK', 'DAMAGED', 'DISPOSED')
    ELSE false                                   -- DISPOSED is terminal
  END
$$;

CREATE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED') AND NOT EXISTS (
       SELECT 1 FROM repair_requests r WHERE r.asset_id = NEW.id AND r.status NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair request to be %', OLD.asset_code, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER trg_asset_status_transition
  BEFORE UPDATE OF status ON assets
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION fn_asset_status_transition();

-- =====================================================================
-- 24. ASSET HUB: REPAIR STATUSES PER SPEC + SPARE PARTS STOCK (migration 0027)
-- =====================================================================
ALTER TABLE repair_requests DROP CONSTRAINT chk_repair_completed, DROP CONSTRAINT chk_repair_closed, DROP CONSTRAINT chk_repair_cancelled;
DROP INDEX uq_repair_active_asset;
DROP INDEX idx_repair_requests_status;
ALTER TABLE repair_requests ALTER COLUMN status DROP DEFAULT;

INSERT INTO audit_logs(actor_id, actor_email, action, entity_type, entity_id, warehouse_id, old_values, new_values, request_id)
SELECT NULL, NULL, 'REPAIR.STATUS_MIGRATED', 'repair_requests', r.id, r.warehouse_id,
       jsonb_build_object('status', 'COMPLETED', 'outcome', r.outcome),
       jsonb_build_object('status', 'UNREPAIRABLE', 'repairNo', r.repair_no, 'reason', 'migration 0027: not repaired = Unrepairable'),
       'migration-0027'
  FROM repair_requests r WHERE r.status = 'COMPLETED' AND r.outcome = 'NOT_REPAIRED';

CREATE TYPE repair_request_status_v2 AS ENUM (
  'REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS', 'COMPLETED', 'UNREPAIRABLE', 'CLOSED', 'CANCELLED'
);
ALTER TABLE repair_requests ALTER COLUMN status TYPE repair_request_status_v2
  USING (CASE WHEN status = 'COMPLETED' AND outcome = 'NOT_REPAIRED' THEN 'UNREPAIRABLE' ELSE status::text END)::repair_request_status_v2;
ALTER TABLE repair_status_history ALTER COLUMN from_status TYPE repair_request_status_v2 USING from_status::text::repair_request_status_v2;
ALTER TABLE repair_status_history ALTER COLUMN to_status TYPE repair_request_status_v2 USING to_status::text::repair_request_status_v2;
DROP TYPE repair_request_status;
ALTER TYPE repair_request_status_v2 RENAME TO repair_request_status;
ALTER TABLE repair_requests ALTER COLUMN status SET DEFAULT 'REPAIR_REQUESTED';
ALTER TABLE repair_requests ADD COLUMN diagnosed_at timestamptz;

ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_completed CHECK (
  status NOT IN ('COMPLETED', 'UNREPAIRABLE', 'CLOSED') OR (completed_at IS NOT NULL AND outcome IS NOT NULL AND condition_after IS NOT NULL));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_outcome_status CHECK (
  (status <> 'COMPLETED' OR outcome = 'REPAIRED') AND (status <> 'UNREPAIRABLE' OR outcome = 'NOT_REPAIRED'));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL AND closed_by IS NOT NULL));
ALTER TABLE repair_requests ADD CONSTRAINT chk_repair_cancelled CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL));
CREATE UNIQUE INDEX uq_repair_active_asset ON repair_requests(asset_id)
  WHERE status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS');
CREATE INDEX idx_repair_requests_status ON repair_requests(status, due_at);

CREATE OR REPLACE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED') AND NOT EXISTS (
       SELECT 1 FROM repair_requests r WHERE r.asset_id = NEW.id AND r.status NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair request to be %', OLD.asset_code, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;

-- Spare parts: stock documents of a repair.
ALTER TABLE stock_transactions ADD COLUMN repair_id uuid REFERENCES repair_requests(id) ON DELETE RESTRICT;
ALTER TABLE stock_transactions ADD CONSTRAINT chk_tx_repair_type CHECK (repair_id IS NULL OR transaction_type IN ('STOCK_OUT', 'RETURN'));
CREATE INDEX idx_stock_transactions_repair ON stock_transactions(repair_id) WHERE repair_id IS NOT NULL;

CREATE FUNCTION fn_tx_repair_parts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s repair_request_status;
BEGIN
  SELECT status INTO s FROM repair_requests WHERE id = NEW.repair_id;
  IF NEW.transaction_type = 'STOCK_OUT' AND s NOT IN ('RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS') THEN
    RAISE EXCEPTION 'Spare parts can be issued only while the repair is being worked on (status %)', s
      USING ERRCODE = 'check_violation', HINT = 'REPAIR_INVALID_STATUS';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_tx_repair_parts_guard
  BEFORE INSERT ON stock_transactions
  FOR EACH ROW WHEN (NEW.repair_id IS NOT NULL)
  EXECUTE FUNCTION fn_tx_repair_parts_guard();


-- =====================================================================
-- 25. ASSET HUB: CSV REPORT EXPORT (migration 0028)
-- =====================================================================
ALTER TABLE report_jobs DROP CONSTRAINT chk_report_jobs_format;
ALTER TABLE report_jobs ADD CONSTRAINT chk_report_jobs_format CHECK (format IN ('xlsx', 'csv', 'pdf'));


-- =====================================================================
-- 26. ASSET HUB: SIGN-IN HISTORY (migration 0029)
-- One row per Supabase session (first GET /auth/me); the AUTH.SIGN_IN audit entry holds IP and user agent.
-- =====================================================================
CREATE TABLE auth_sessions (
  session_id    uuid PRIMARY KEY,               -- Supabase auth session id (JWT session_id)
  user_id       uuid NOT NULL REFERENCES users(id),
  auth_method   text,                           -- latest amr method: password, otp, oauth, ...
  signed_in_at  timestamptz NOT NULL,           -- amr timestamp, else first seen
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_auth_sessions_method CHECK (auth_method IS NULL OR auth_method ~ '^[a-z0-9_/-]{1,40}$'),
  CONSTRAINT chk_auth_sessions_time CHECK (signed_in_at <= first_seen_at + interval '5 minutes')
);
CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id, signed_in_at DESC);

CREATE FUNCTION fn_auth_sessions_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'auth_sessions is sign-in history and cannot be changed or deleted'
    USING ERRCODE = 'restrict_violation', HINT = 'HISTORY_IMMUTABLE';
END $$;
CREATE TRIGGER trg_auth_sessions_immutable BEFORE UPDATE OR DELETE ON auth_sessions
  FOR EACH ROW EXECUTE FUNCTION fn_auth_sessions_immutable();
CREATE TRIGGER trg_auth_sessions_no_truncate BEFORE TRUNCATE ON auth_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION fn_auth_sessions_immutable();


-- =====================================================================
-- 27. ASSET HUB: PHASE 4-5 LIMITS LIFTED (migration 0030)
-- repair.parts.issue (technician issues / returns the parts of an assigned repair), the condition seen in a
-- stock count (applied on posting), and DAMAGED -> ASSIGNED only inside the reversal of a RETURN.
-- =====================================================================
INSERT INTO permissions(code, module) VALUES ('repair.parts.issue', 'repair') ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, 'repair.parts.issue' FROM roles r WHERE r.code IN ('SUPER_ADMIN', 'INVENTORY_ADMIN', 'TECHNICIAN')
ON CONFLICT DO NOTHING;

ALTER TABLE stock_count_items ADD COLUMN counted_condition asset_condition;
ALTER TABLE stock_count_items ADD CONSTRAINT chk_count_item_condition
  CHECK (counted_condition IS NULL OR (asset_id IS NOT NULL AND counted_qty = 1));

CREATE OR REPLACE FUNCTION fn_asset_status_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- DAMAGED -> ASSIGNED is not a normal move (a damaged asset cannot be issued); only the reversal of a RETURN
  -- may do it, which sets iams.return_reversal for its own transaction (the return was recorded in error).
  IF NOT fn_asset_transition_allowed(OLD.status, NEW.status)
     AND NOT (OLD.status = 'DAMAGED' AND NEW.status = 'ASSIGNED' AND COALESCE(current_setting('iams.return_reversal', true), '') = 'on') THEN
    RAISE EXCEPTION 'Asset % cannot change from % to %', OLD.asset_code, OLD.status, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('REPAIR_REQUESTED', 'UNDER_REPAIR', 'WAITING_PARTS', 'REPAIRED') AND NOT EXISTS (
       SELECT 1 FROM repair_requests r WHERE r.asset_id = NEW.id AND r.status NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Asset % needs an open repair request to be %', OLD.asset_code, NEW.status
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  IF NEW.status IN ('IN_STOCK', 'ASSIGNED', 'DAMAGED') AND EXISTS (
       SELECT 1 FROM repair_requests r
        WHERE r.asset_id = NEW.id AND r.status IN ('REPAIR_REQUESTED', 'RECEIVED', 'DIAGNOSING', 'UNDER_REPAIR', 'WAITING_PARTS')) THEN
    RAISE EXCEPTION 'Asset % still has an active repair request', OLD.asset_code
      USING ERRCODE = 'check_violation', HINT = 'INVALID_ASSET_TRANSITION';
  END IF;
  RETURN NEW;
END $$;


-- =====================================================================
-- 28. ASSET HUB: SERIALIZED SPARE PARTS (migration 0031)
-- A serialized spare part issued for a repair is RETIRED with retirement_code USED_IN_REPAIR.
-- =====================================================================
ALTER TYPE asset_retirement_code ADD VALUE IF NOT EXISTS 'USED_IN_REPAIR';


-- =====================================================================
-- 29. SUPABASE DATA API LOCK (migration 0032)
-- On Supabase only: roles anon / authenticated get no access to schema public and every table has row level
-- security without policies. No change on databases without those roles.
-- =====================================================================

COMMIT;
