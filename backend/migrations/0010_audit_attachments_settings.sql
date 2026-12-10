-- File: backend/migrations/0010_audit_attachments_settings.sql
-- Audit logs, attachments, system settings
-- Generated from docs/database/schema.sql (Phase 1). Never edit an applied
-- migration: add a new one instead. CI checks migrations == schema.sql.

-- Up Migration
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

CREATE TRIGGER trg_settings_updated_at    BEFORE UPDATE ON system_settings     FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Down Migration
DROP TABLE IF EXISTS system_settings, attachments, audit_logs;
