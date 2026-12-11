-- File: backend/migrations/0020_v3_roles.sql
-- Data migration (V3-B): the new permission 'asset.issue' (issue / return / transfer of serialized
-- assets only) for INVENTORY_ADMIN. SUPER_ADMIN always receives the full catalogue from the bootstrap,
-- and the new system roles ASSET_OFFICER and TECHNICIAN are inserted by the bootstrap (system data).
-- On a fresh database no role exists yet, so this is a no-op there. No schema change.

-- Up Migration
UPDATE roles
   SET permissions = permissions || '["asset.issue"]'::jsonb
 WHERE code = 'INVENTORY_ADMIN'
   AND NOT permissions ? 'asset.issue';

-- Down Migration
-- The V3 roles go away only while no user holds them (users.role_id is ON DELETE RESTRICT).
DELETE FROM roles r
 WHERE r.code IN ('ASSET_OFFICER', 'TECHNICIAN')
   AND NOT EXISTS (SELECT 1 FROM users u WHERE u.role_id = r.id);
UPDATE roles
   SET permissions = permissions - 'asset.issue'
 WHERE permissions ? 'asset.issue';
