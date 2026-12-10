// File: backend/src/common/authz/permissions.ts
// Single source of truth for permission codes and the default permissions of the 5 system roles.
// Seeded into roles.permissions; enforced by PermissionsGuard (Phase 3).
// Warehouse-scoped actions additionally require user_warehouse_access flags:
//   can_view    -> read data of that warehouse
//   can_operate -> stock in / out / transfer / return / count
//   can_adjust  -> stock.adjust.create, stock.count.post

export const PERMISSIONS = [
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
  'asset.repair',
  'asset.dispose',
  'dashboard.read',
  'report.read',
  'report.export',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_CODES = ['SUPER_ADMIN', 'INVENTORY_ADMIN', 'WAREHOUSE_STAFF', 'EMPLOYEE', 'VIEWER'] as const;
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
    'asset.repair',
    'dashboard.read',
    'report.read',
    'report.export',
  ],
  EMPLOYEE: ['master.read', 'product.read', 'inventory.read', 'stock.out.self', 'asset.read.own'],
  VIEWER: [
    'master.read',
    'product.read',
    'warehouse.read',
    'inventory.read',
    'asset.read',
    'dashboard.read',
    'report.read',
  ],
};

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}
