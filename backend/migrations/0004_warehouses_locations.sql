-- File: backend/migrations/0004_warehouses_locations.sql
-- Warehouses, warehouse-level permissions, hierarchical locations
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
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

CREATE TRIGGER trg_warehouses_updated_at  BEFORE UPDATE ON warehouses          FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_locations_updated_at   BEFORE UPDATE ON warehouse_locations FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Down Migration
DROP TABLE IF EXISTS warehouse_locations, user_warehouse_access, warehouses;
DROP FUNCTION IF EXISTS fn_location_validate_parent();
