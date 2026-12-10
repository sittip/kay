-- File: backend/migrations/0001_extensions_and_enums.sql
-- Extensions, enum types and the shared updated_at trigger function
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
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

-- Down Migration
DROP FUNCTION IF EXISTS fn_set_updated_at();
DROP TYPE IF EXISTS repair_status, stock_count_status, asset_event_type, asset_condition, asset_status,
  ledger_direction, transaction_status, transaction_type, location_level, tracking_type, item_type;
-- extensions are kept (shared with other schemas, e.g. Supabase)
