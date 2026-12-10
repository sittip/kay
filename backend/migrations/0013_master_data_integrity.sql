-- File: backend/migrations/0013_master_data_integrity.sql
-- Phase 4: database-level guards for master data hierarchies and product denormalisation.
--   * categories / departments: no cycles, parent must exist; categories inherit item_type rules
--   * products.item_type always equals its category's item_type (set by trigger, never trusted from clients)
-- Errors use check_violation with a HINT the API maps to a dedicated error code.
-- Mirrored in docs/database/schema.sql (section 11).

-- Up Migration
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

-- Down Migration
DROP INDEX IF EXISTS idx_products_barcode_trgm;
DROP INDEX IF EXISTS idx_departments_parent;
DROP TRIGGER IF EXISTS trg_departments_validate ON departments;
DROP FUNCTION IF EXISTS fn_departments_validate();
DROP TRIGGER IF EXISTS trg_products_set_item_type ON products;
DROP FUNCTION IF EXISTS fn_products_set_item_type();
DROP TRIGGER IF EXISTS trg_categories_sync_products ON categories;
DROP FUNCTION IF EXISTS fn_categories_sync_products();
DROP TRIGGER IF EXISTS trg_categories_validate ON categories;
DROP FUNCTION IF EXISTS fn_categories_validate();
