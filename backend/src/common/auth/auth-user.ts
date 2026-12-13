// File: backend/src/common/auth/auth-user.ts
// The authenticated principal attached to every request by JwtAuthGuard.
import type { WarehouseScope } from '../authz/permissions';
import type { Locale } from '../i18n/locale';

export interface WarehouseAccessFlags {
  canView: boolean;
  canOperate: boolean;
  canAdjust: boolean;
  isCustodian: boolean;
}

export type WarehouseAccessLevel = 'view' | 'operate' | 'adjust';

export interface AuthUser {
  id: string; // users.id
  authUserId: string; // Supabase auth.users.id (JWT sub)
  email: string;
  fullName: string;
  fullNameTh: string | null;
  locale: Locale;
  roleId: string;
  /** System role code (SUPER_ADMIN, ...) or the code of a custom role. */
  roleCode: string;
  departmentId: string | null;
  permissions: ReadonlySet<string>;
  warehouseScope: WarehouseScope;
  /** Explicit grants from user_warehouse_access, keyed by warehouse id. */
  warehouseAccess: ReadonlyMap<string, WarehouseAccessFlags>;
  /** The Supabase sign-in session behind the token (absent for tokens without session_id). */
  session?: AuthSession | null;
}

export interface AuthSession {
  id: string;
  method: string | null;
  /** Unix seconds of the latest authentication (amr), when the token carries it. */
  authenticatedAt: number | null;
}

export function hasPermission(user: AuthUser, permission: string): boolean {
  return user.permissions.has(permission);
}

/**
 * True when the user may move only serialized assets for this kind of document: they lack the general
 * stock permission (e.g. stock.out.create) but hold asset.issue (Asset Officer).
 */
export function isAssetOnly(user: AuthUser, stockPermission: string): boolean {
  return !hasPermission(user, stockPermission) && hasPermission(user, 'asset.issue');
}

export function hasAllPermissions(user: AuthUser, permissions: readonly string[]): boolean {
  return permissions.every((p) => user.permissions.has(p));
}

export function hasAnyPermission(user: AuthUser, permissions: readonly string[]): boolean {
  return permissions.some((p) => user.permissions.has(p));
}

/** Effective flags for one warehouse after applying the role's warehouse scope. */
export function effectiveWarehouseFlags(user: AuthUser, warehouseId: string): WarehouseAccessFlags {
  const granted = user.warehouseAccess.get(warehouseId);
  switch (user.warehouseScope) {
    case 'ALL':
      return { canView: true, canOperate: true, canAdjust: true, isCustodian: granted?.isCustodian ?? false };
    case 'VIEW_ALL':
      return {
        canView: true,
        canOperate: granted?.canOperate ?? false,
        canAdjust: granted?.canAdjust ?? false,
        isCustodian: granted?.isCustodian ?? false,
      };
    case 'ASSIGNED':
    default:
      return granted ?? { canView: false, canOperate: false, canAdjust: false, isCustodian: false };
  }
}

export function canAccessWarehouse(user: AuthUser, warehouseId: string, level: WarehouseAccessLevel): boolean {
  const flags = effectiveWarehouseFlags(user, warehouseId);
  switch (level) {
    case 'view':
      return flags.canView;
    case 'operate':
      return flags.canView && flags.canOperate;
    case 'adjust':
      return flags.canView && flags.canAdjust;
  }
}

/**
 * Warehouse ids the user may access at `level`, or 'ALL' when unrestricted.
 * Used to filter list queries: WHERE warehouse_id = ANY($ids).
 */
export function accessibleWarehouseIds(user: AuthUser, level: WarehouseAccessLevel): 'ALL' | string[] {
  if (user.warehouseScope === 'ALL') return 'ALL';
  if (user.warehouseScope === 'VIEW_ALL' && level === 'view') return 'ALL';
  return [...user.warehouseAccess.keys()].filter((id) => canAccessWarehouse(user, id, level));
}
