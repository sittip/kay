// File: backend/src/common/authz/permissions.spec.ts
import { isPermission, isRoleCode, PERMISSIONS, ROLE_CODES, ROLE_PERMISSIONS, ROLE_WAREHOUSE_SCOPE } from './permissions';

describe('role permission matrix', () => {
  const has = (role: (typeof ROLE_CODES)[number], p: string) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(p);

  it('defines permissions for every role using only known codes, without duplicates', () => {
    for (const role of ROLE_CODES) {
      const list = ROLE_PERMISSIONS[role];
      expect(list.every(isPermission)).toBe(true);
      expect(new Set(list).size).toBe(list.length);
    }
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });

  it('gives Super Admin everything and keeps user/role/settings management to Super Admin only', () => {
    expect([...ROLE_PERMISSIONS.SUPER_ADMIN].sort()).toEqual([...PERMISSIONS].sort());
    for (const role of ROLE_CODES.filter((r) => r !== 'SUPER_ADMIN')) {
      expect(has(role, 'user.manage')).toBe(false);
      expect(has(role, 'role.manage')).toBe(false);
      expect(has(role, 'settings.manage')).toBe(false);
    }
  });

  it('restricts reversal, disposal and reading the user directory to administrators', () => {
    for (const p of ['stock.reverse', 'asset.dispose', 'user.read']) {
      expect(ROLE_CODES.filter((r) => has(r, p))).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN']);
    }
  });

  it('lets employees only self-issue and read their own assets', () => {
    expect(has('EMPLOYEE', 'stock.out.self')).toBe(true);
    expect(has('EMPLOYEE', 'stock.out.create')).toBe(false);
    expect(has('EMPLOYEE', 'stock.in.create')).toBe(false);
    expect(has('EMPLOYEE', 'asset.read')).toBe(false);
    expect(has('EMPLOYEE', 'asset.read.own')).toBe(true);
  });

  it('keeps viewers read-only', () => {
    const writes = ROLE_PERMISSIONS.VIEWER.filter((p) => /\.(create|manage|post|self|reverse|dispose|repair|import|export)$/.test(p));
    expect(writes).toEqual([]);
  });

  it('rejects unknown permission codes', () => {
    expect(isPermission('stock.in.create')).toBe(true);
    expect(isPermission('stock.delete')).toBe(false);
  });

  it('scopes warehouses per role', () => {
    expect(ROLE_WAREHOUSE_SCOPE).toEqual({
      SUPER_ADMIN: 'ALL',
      INVENTORY_ADMIN: 'ALL',
      WAREHOUSE_STAFF: 'ASSIGNED',
      EMPLOYEE: 'ASSIGNED',
      VIEWER: 'VIEW_ALL',
    });
    expect(isRoleCode('VIEWER')).toBe(true);
    expect(isRoleCode('ROOT')).toBe(false);
  });
});
