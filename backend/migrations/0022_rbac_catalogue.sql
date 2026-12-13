-- File: backend/migrations/0022_rbac_catalogue.sql
-- ASSET HUB Phase 2 (RBAC): normalised permission model so roles can be added in the future.
--   * permissions       - catalogue of permission codes (the API's PERMISSIONS list; the bootstrap
--                         upserts new codes on every deploy)
--   * role_permissions  - role <-> permission junction with foreign keys (replaces roles.permissions jsonb,
--                         so an unknown permission code can no longer be stored)
--   * roles.warehouse_scope - was hard-coded per role code in the API; now data, so custom roles work
-- users.role_id stays the single role of a user (one role decides the warehouse scope unambiguously;
-- see docs/asset-hub/06-permission-matrix.md).

-- Up Migration
CREATE TYPE warehouse_scope AS ENUM ('ALL', 'VIEW_ALL', 'ASSIGNED');

CREATE TABLE permissions (
  code         text PRIMARY KEY,
  module       text NOT NULL,
  description  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_permissions_code CHECK (code ~ '^[a-z]+(\.[a-z]+)+$'),
  CONSTRAINT chk_permissions_module CHECK (module = split_part(code, '.', 1))
);

INSERT INTO permissions(code, module)
SELECT c, split_part(c, '.', 1)
  FROM unnest(ARRAY[
    'user.read', 'user.manage', 'role.manage', 'settings.manage', 'audit.read',
    'master.read', 'master.manage', 'product.read', 'product.manage', 'product.import',
    'warehouse.read', 'warehouse.manage', 'location.manage', 'inventory.read',
    'stock.in.create', 'stock.out.create', 'stock.out.self', 'stock.transfer.create', 'stock.return.create',
    'stock.adjust.create', 'stock.reverse', 'stock.count.manage', 'stock.count.post',
    'asset.read', 'asset.read.own', 'asset.manage', 'asset.issue', 'asset.dispose', 'asset.override',
    'repair.request', 'repair.read', 'repair.manage', 'repair.assign', 'repair.close',
    'dashboard.read', 'report.read', 'report.export'
  ]) AS c;

CREATE TABLE role_permissions (
  role_id          uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code  text NOT NULL REFERENCES permissions(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  granted_at       timestamptz NOT NULL DEFAULT now(),
  granted_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (role_id, permission_code)
);
CREATE INDEX idx_role_permissions_permission ON role_permissions(permission_code);

-- Existing grants move over as they are; an unknown code fails the migration instead of being dropped.
INSERT INTO role_permissions(role_id, permission_code)
SELECT r.id, p.code
  FROM roles r CROSS JOIN LATERAL jsonb_array_elements_text(r.permissions) AS p(code);

ALTER TABLE roles ADD COLUMN warehouse_scope warehouse_scope NOT NULL DEFAULT 'ASSIGNED';
UPDATE roles SET warehouse_scope = CASE code::text
  WHEN 'SUPER_ADMIN' THEN 'ALL'
  WHEN 'INVENTORY_ADMIN' THEN 'ALL'
  WHEN 'ASSET_OFFICER' THEN 'VIEW_ALL'
  WHEN 'TECHNICIAN' THEN 'VIEW_ALL'
  WHEN 'VIEWER' THEN 'VIEW_ALL'
  ELSE 'ASSIGNED' END::warehouse_scope;

ALTER TABLE roles ADD COLUMN created_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE roles ADD CONSTRAINT chk_roles_code CHECK (code ~ '^[A-Z][A-Z0-9_]{1,49}$');

ALTER TABLE roles DROP CONSTRAINT chk_roles_permissions_array;
ALTER TABLE roles DROP COLUMN permissions;

-- Down Migration
ALTER TABLE roles ADD COLUMN permissions jsonb NOT NULL DEFAULT '[]'::jsonb;
UPDATE roles r
   SET permissions = COALESCE((SELECT jsonb_agg(rp.permission_code ORDER BY rp.permission_code)
                                 FROM role_permissions rp WHERE rp.role_id = r.id), '[]'::jsonb);
ALTER TABLE roles ADD CONSTRAINT chk_roles_permissions_array CHECK (jsonb_typeof(permissions) = 'array');
ALTER TABLE roles DROP CONSTRAINT chk_roles_code;
ALTER TABLE roles DROP COLUMN created_by;
ALTER TABLE roles DROP COLUMN warehouse_scope;
DROP TABLE role_permissions;
DROP TABLE permissions;
DROP TYPE warehouse_scope;
