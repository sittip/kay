-- File: backend/migrations/0031_serialized_spare_parts.sql
-- ASSET HUB: serialized spare parts (decision A). A serialized item issued as a spare part of a repair leaves
-- the books like a write-off: RETIRED with retirement_code USED_IN_REPAIR (no assignment, no holder). An unused
-- part returned, or the issue reversed, brings it back to the shelf. The code is set by the repair parts flow
-- only; the retire API does not accept it.

-- Up Migration
ALTER TYPE asset_retirement_code ADD VALUE IF NOT EXISTS 'USED_IN_REPAIR';

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM assets WHERE retirement_code::text = 'USED_IN_REPAIR') THEN
    RAISE EXCEPTION 'assets are retired as USED_IN_REPAIR: return or reverse those spare parts before rolling back';
  END IF;
END $$;
ALTER TABLE assets ALTER COLUMN retirement_code TYPE text;
DROP TYPE asset_retirement_code;
CREATE TYPE asset_retirement_code AS ENUM ('LOST', 'UNREPAIRABLE', 'OBSOLETE', 'OTHER');
ALTER TABLE assets ALTER COLUMN retirement_code TYPE asset_retirement_code USING retirement_code::asset_retirement_code;
