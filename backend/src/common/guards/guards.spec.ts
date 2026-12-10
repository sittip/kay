// File: backend/src/common/guards/guards.spec.ts
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthUser } from '../auth/auth-user';
import { accessibleWarehouseIds, canAccessWarehouse } from '../auth/auth-user';
import { ROLE_PERMISSIONS, ROLE_WAREHOUSE_SCOPE, RoleCode } from '../authz/permissions';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY, WAREHOUSE_ACCESS_KEY } from '../decorators/auth.decorators';
import { AppException } from '../errors/app-exception';
import { PermissionsGuard } from './permissions.guard';
import { WarehouseAccessGuard } from './warehouse-access.guard';

const WH_A = '11111111-1111-4111-8111-111111111111';
const WH_B = '22222222-2222-4222-8222-222222222222';

function user(roleCode: RoleCode, grants: Record<string, Partial<{ canOperate: boolean; canAdjust: boolean }>> = {}): AuthUser {
  return {
    id: 'u',
    authUserId: 'a',
    email: 'u@example.com',
    fullName: 'U',
    fullNameTh: null,
    locale: 'th',
    roleId: 'r',
    roleCode,
    departmentId: null,
    permissions: new Set(ROLE_PERMISSIONS[roleCode]),
    warehouseScope: ROLE_WAREHOUSE_SCOPE[roleCode],
    warehouseAccess: new Map(
      Object.entries(grants).map(([id, g]) => [id, { canView: true, canOperate: false, canAdjust: false, isCustodian: false, ...g }]),
    ),
  };
}

function context(metadata: Record<string, unknown>, req: Record<string, unknown>): { ctx: ExecutionContext; reflector: Reflector } {
  const reflector = { getAllAndOverride: (key: string) => metadata[key] } as unknown as Reflector;
  const ctx = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, reflector };
}

const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return 'OK';
  } catch (err) {
    return (err as AppException).code;
  }
};

describe('PermissionsGuard', () => {
  const run = (meta: Record<string, unknown>, u?: AuthUser) => {
    const { ctx, reflector } = context(meta, { user: u });
    return codeOf(() => new PermissionsGuard(reflector).canActivate(ctx));
  };

  it('passes public routes and routes without requirements', () => {
    expect(run({ [IS_PUBLIC_KEY]: true, [PERMISSIONS_KEY]: { mode: 'all', permissions: ['user.manage'] } })).toBe('OK');
    expect(run({}, user('EMPLOYEE'))).toBe('OK');
  });

  it('checks all / any modes', () => {
    const all = { [PERMISSIONS_KEY]: { mode: 'all', permissions: ['user.read', 'user.manage'] } };
    const any = { [PERMISSIONS_KEY]: { mode: 'any', permissions: ['user.read', 'user.manage'] } };
    expect(run(all, user('SUPER_ADMIN'))).toBe('OK');
    expect(run(all, user('INVENTORY_ADMIN'))).toBe('FORBIDDEN');
    expect(run(any, user('INVENTORY_ADMIN'))).toBe('OK');
    expect(run(any, user('VIEWER'))).toBe('FORBIDDEN');
    expect(run(any)).toBe('UNAUTHENTICATED');
  });
});

describe('WarehouseAccessGuard', () => {
  const run = (level: string, u: AuthUser, params: Record<string, unknown>) => {
    const { ctx, reflector } = context({ [WAREHOUSE_ACCESS_KEY]: { level, source: 'params', key: 'warehouseId' } }, { user: u, params });
    return codeOf(() => new WarehouseAccessGuard(reflector).canActivate(ctx));
  };

  it('requires a UUID warehouse id', () => {
    expect(run('view', user('SUPER_ADMIN'), { warehouseId: "1' OR 1=1" })).toBe('VALIDATION_ERROR');
    expect(run('view', user('SUPER_ADMIN'), {})).toBe('VALIDATION_ERROR');
  });

  it('applies role scope and explicit grants', () => {
    expect(run('adjust', user('INVENTORY_ADMIN'), { warehouseId: WH_A })).toBe('OK');
    const viewer = user('VIEWER');
    expect(run('view', viewer, { warehouseId: WH_A })).toBe('OK');
    expect(run('operate', viewer, { warehouseId: WH_A })).toBe('WAREHOUSE_ACCESS_DENIED');
    const staff = user('WAREHOUSE_STAFF', { [WH_A]: { canOperate: true } });
    expect(run('operate', staff, { warehouseId: WH_A.toUpperCase() })).toBe('OK');
    expect(run('adjust', staff, { warehouseId: WH_A })).toBe('WAREHOUSE_ACCESS_DENIED');
    expect(run('view', staff, { warehouseId: WH_B })).toBe('WAREHOUSE_ACCESS_DENIED');
  });
});

describe('warehouse helpers', () => {
  it('lists accessible warehouse ids per level', () => {
    const staff = user('WAREHOUSE_STAFF', { [WH_A]: { canOperate: true, canAdjust: true }, [WH_B]: {} });
    expect(accessibleWarehouseIds(staff, 'view')).toEqual([WH_A, WH_B]);
    expect(accessibleWarehouseIds(staff, 'adjust')).toEqual([WH_A]);
    expect(accessibleWarehouseIds(user('VIEWER'), 'view')).toBe('ALL');
    expect(accessibleWarehouseIds(user('VIEWER', { [WH_B]: { canOperate: true } }), 'operate')).toEqual([WH_B]);
    expect(accessibleWarehouseIds(user('SUPER_ADMIN'), 'adjust')).toBe('ALL');
  });

  it('never grants operate/adjust without view', () => {
    const odd = user('WAREHOUSE_STAFF');
    (odd.warehouseAccess as Map<string, unknown>).set(WH_A, { canView: false, canOperate: true, canAdjust: true, isCustodian: false });
    expect(canAccessWarehouse(odd, WH_A, 'operate')).toBe(false);
    expect(canAccessWarehouse(odd, WH_A, 'adjust')).toBe(false);
  });
});
