-- File: backend/migrations/0023_repair_enabled_products.sql
-- ASSET HUB Phase 2 (Master Data):
--   * item types ELECTRONIC_EQUIPMENT and GENERAL_ASSET (spec 3.1: six product groups)
--   * products.repair_enabled - only serialized electronic products (IT_EQUIPMENT / ELECTRONIC_EQUIPMENT)
--     may be repaired (business rules 13 and 14); enforced by a CHECK on products and a trigger on
--     repair_requests, in addition to the API check.
-- Existing serialized IT equipment is switched on, so the current repair flow keeps working. Repair
-- requests that already exist are not touched (the trigger checks new requests only).

-- Up Migration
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

-- Down Migration
DROP TRIGGER trg_repair_request_product_enabled ON repair_requests;
DROP FUNCTION fn_repair_request_product_enabled();
DROP INDEX idx_products_repair_enabled;
ALTER TABLE products DROP CONSTRAINT chk_products_repair_enabled;
ALTER TABLE products DROP COLUMN repair_enabled;
-- PostgreSQL cannot drop enum values: ELECTRONIC_EQUIPMENT / GENERAL_ASSET stay in item_type.
