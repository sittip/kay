// File: backend/src/common/authz/permissions.ts
// Single source of truth for permission codes and the default permissions of the 7 system roles (V3).
// Inserted into permissions / role_permissions by the bootstrap (system data; migration 0022);
// enforced by PermissionsGuard.
// Adding a permission to an existing role later requires a data migration (see 0012_*),
// because administrators may have customised role permissions via PATCH /roles/:id.
// Warehouse-scoped actions additionally require user_warehouse_access flags:
//   can_view    -> read data of that warehouse
//   can_operate -> stock in / out / transfer / return / count
//   can_adjust  -> stock.adjust.create, stock.count.post, asset.dispose
// asset.issue: issue / return / transfer of serialized assets only (Asset Officer); the general
// stock.out.create / stock.return.create / stock.transfer.create also cover quantity lines.
// asset.override: transfer an asset that is in repair (a reason is required and audited).
// Repairs (V3-C): repair.request (report a broken asset; own assets for employees), repair.read (all
// repair requests of viewable warehouses), repair.manage (receive / start / wait for parts / complete /
// log), repair.assign (assign a technician), repair.close (close a completed job).

export const PERMISSIONS = [
  'user.read',
  'user.manage',
  'role.manage',
  'settings.manage',
  'audit.read',
  'master.read',
  'master.manage',
  'product.read',
  'product.manage',
  'product.import',
  'warehouse.read',
  'warehouse.manage',
  'location.manage',
  'inventory.read',
  'stock.in.create',
  'stock.out.create',
  'stock.out.self',
  'stock.transfer.create',
  'stock.return.create',
  'stock.adjust.create',
  'stock.reverse',
  'stock.count.manage',
  'stock.count.post',
  'asset.read',
  'asset.read.own',
  'asset.manage',
  'asset.issue',
  'asset.dispose',
  'asset.override',
  'repair.request',
  'repair.read',
  'repair.manage',
  'repair.assign',
  'repair.close',
  /** Issue / return spare parts for repairs assigned to me (warehouse operate access still required). */
  'repair.parts.issue',
  'dashboard.read',
  'report.read',
  'report.export',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_CODES = ['SUPER_ADMIN', 'INVENTORY_ADMIN', 'WAREHOUSE_STAFF', 'ASSET_OFFICER', 'TECHNICIAN', 'EMPLOYEE', 'VIEWER'] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

const ADMIN_ONLY: readonly Permission[] = ['user.manage', 'role.manage', 'settings.manage'];

export const ROLE_PERMISSIONS: Readonly<Record<RoleCode, readonly Permission[]>> = {
  SUPER_ADMIN: PERMISSIONS,
  INVENTORY_ADMIN: PERMISSIONS.filter((p) => !ADMIN_ONLY.includes(p)),
  WAREHOUSE_STAFF: [
    'master.read',
    'product.read',
    'warehouse.read',
    'inventory.read',
    'stock.in.create',
    'stock.out.create',
    'stock.out.self',
    'stock.transfer.create',
    'stock.return.create',
    'stock.adjust.create', // effective only where user_warehouse_access.can_adjust = true
    'stock.count.manage',
    'stock.count.post', // effective only where user_warehouse_access.can_adjust = true
    'asset.read',
    'repair.request',
    'repair.read',
    'dashboard.read',
    'report.read',
    'report.export',
  ],
  ASSET_OFFICER: [
    'master.read',
    'product.read',
    'warehouse.read',
    'inventory.read',
    'asset.read',
    'asset.manage',
    'asset.issue', // issue / return / move assets; operate access to the warehouse still required
    'asset.dispose', // effective only where user_warehouse_access.can_adjust = true
    'repair.request',
    'repair.read',
    'repair.assign',
    'repair.close',
    'dashboard.read',
    'report.read',
    'report.export',
  ],
  TECHNICIAN: [
    'master.read',
    'product.read',
    'warehouse.read',
    'asset.read',
    'repair.request',
    'repair.read',
    'repair.manage',
    'repair.close',
    'repair.parts.issue',
    'dashboard.read',
  ],
  EMPLOYEE: ['master.read', 'product.read', 'inventory.read', 'stock.out.self', 'asset.read.own', 'repair.request'],
  VIEWER: [
    'master.read',
    'product.read',
    'warehouse.read',
    'inventory.read',
    'asset.read',
    'repair.read',
    'dashboard.read',
    'report.read',
  ],
};

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * Warehouse scope of each role:
 *   ALL      -> every warehouse with every flag (view/operate/adjust)
 *   VIEW_ALL -> view every warehouse; operate/adjust only where user_warehouse_access allows
 *   ASSIGNED -> only warehouses listed in user_warehouse_access
 */
export type WarehouseScope = 'ALL' | 'VIEW_ALL' | 'ASSIGNED';

export const ROLE_WAREHOUSE_SCOPE: Readonly<Record<RoleCode, WarehouseScope>> = {
  SUPER_ADMIN: 'ALL',
  INVENTORY_ADMIN: 'ALL',
  WAREHOUSE_STAFF: 'ASSIGNED',
  ASSET_OFFICER: 'VIEW_ALL',
  TECHNICIAN: 'VIEW_ALL',
  EMPLOYEE: 'ASSIGNED',
  VIEWER: 'VIEW_ALL',
};

export function isRoleCode(value: string): value is RoleCode {
  return (ROLE_CODES as readonly string[]).includes(value);
}
