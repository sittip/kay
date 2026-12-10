-- File: backend/migrations/0003_master_data.sql
-- Categories, units, suppliers, products
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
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

CREATE TRIGGER trg_categories_updated_at  BEFORE UPDATE ON categories          FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_units_updated_at       BEFORE UPDATE ON units               FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_suppliers_updated_at   BEFORE UPDATE ON suppliers           FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_products_updated_at    BEFORE UPDATE ON products            FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Down Migration
DROP TABLE IF EXISTS products, suppliers, units, categories;
