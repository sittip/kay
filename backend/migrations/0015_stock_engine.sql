-- File: backend/migrations/0015_stock_engine.sql
-- Phase 6: Stock Engine support.
--   * request_hash: SHA-256 of the canonical request a document was created from. A retried request
--     with the same Idempotency-Key replays the stored document; the same key with a different
--     payload (or user) is refused instead of silently returning an unrelated document.
--   * idx_tx_created_by / idx_tx_posted_at: "my documents" and the newest-first document list.
-- Mirrored in docs/database/schema.sql (section 13).

-- Up Migration
ALTER TABLE stock_transactions ADD COLUMN request_hash text;
ALTER TABLE stock_transactions ADD CONSTRAINT chk_tx_request_hash
  CHECK (request_hash IS NULL OR request_hash ~ '^[a-f0-9]{64}$');
CREATE INDEX idx_tx_created_by ON stock_transactions(created_by, created_at DESC);
CREATE INDEX idx_tx_posted_at  ON stock_transactions(posted_at DESC) WHERE posted_at IS NOT NULL;

-- Down Migration
DROP INDEX IF EXISTS idx_tx_posted_at;
DROP INDEX IF EXISTS idx_tx_created_by;
ALTER TABLE stock_transactions DROP CONSTRAINT IF EXISTS chk_tx_request_hash;
ALTER TABLE stock_transactions DROP COLUMN IF EXISTS request_hash;
