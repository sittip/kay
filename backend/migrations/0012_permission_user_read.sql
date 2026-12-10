-- File: backend/migrations/0012_permission_user_read.sql
-- Data migration (Phase 3): new permission 'user.read' for SUPER_ADMIN and INVENTORY_ADMIN.
-- On a fresh database the roles do not exist yet (the bootstrap inserts them with the full
-- catalogue), so these statements are no-ops there. No schema change: schema.sql is unchanged.

-- Up Migration
UPDATE roles
   SET permissions = permissions || '["user.read"]'::jsonb
 WHERE code IN ('SUPER_ADMIN', 'INVENTORY_ADMIN')
   AND NOT permissions ? 'user.read';

-- Down Migration
UPDATE roles
   SET permissions = permissions - 'user.read'
 WHERE code IN ('SUPER_ADMIN', 'INVENTORY_ADMIN');
