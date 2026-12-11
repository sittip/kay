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

  it('restricts reversal and reading the user directory to administrators', () => {
    for (const p of ['stock.reverse', 'user.read']) {
      expect(ROLE_CODES.filter((r) => has(r, p))).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN']);
    }
  });

  it('defines the 7 V3 roles', () => {
    expect([...ROLE_CODES]).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'WAREHOUSE_STAFF', 'ASSET_OFFICER', 'TECHNICIAN', 'EMPLOYEE', 'VIEWER']);
  });

  it('lets asset officers run the asset register, move assets only and dispose them', () => {
    expect(ROLE_CODES.filter((r) => has(r, 'asset.dispose'))).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'ASSET_OFFICER']);
    expect(ROLE_CODES.filter((r) => has(r, 'asset.issue'))).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'ASSET_OFFICER']);
    for (const p of ['asset.read', 'asset.manage', 'repair.assign', 'repair.close', 'report.export']) expect(has('ASSET_OFFICER', p)).toBe(true);
    for (const p of ['stock.in.create', 'stock.out.create', 'stock.return.create', 'stock.transfer.create', 'stock.adjust.create', 'stock.count.manage']) {
      expect(has('ASSET_OFFICER', p)).toBe(false);
    }
  });

  it('gives technicians repairs and read access only', () => {
    for (const p of ['repair.read', 'repair.manage', 'repair.close', 'asset.read']) expect(has('TECHNICIAN', p)).toBe(true);
    expect(has('TECHNICIAN', 'repair.assign')).toBe(false);
    const writes = ROLE_PERMISSIONS.TECHNICIAN.filter((p) => !p.startsWith('repair.') && /\.(create|manage|post|self|reverse|dispose|import|export|issue)$/.test(p));
    expect(writes).toEqual([]);
  });

  it('lets employees only self-issue and read their own assets', () => {
    expect(has('EMPLOYEE', 'stock.out.self')).toBe(true);
    expect(has('EMPLOYEE', 'stock.out.create')).toBe(false);
    expect(has('EMPLOYEE', 'stock.in.create')).toBe(false);
    expect(has('EMPLOYEE', 'asset.read')).toBe(false);
    expect(has('EMPLOYEE', 'asset.read.own')).toBe(true);
    expect(has('EMPLOYEE', 'repair.request')).toBe(true);
    expect(has('EMPLOYEE', 'repair.read')).toBe(false);
  });

  it('keeps the repair override with the administrators', () => {
    expect(ROLE_CODES.filter((r) => has(r, 'asset.override'))).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN']);
    expect(ROLE_CODES.filter((r) => has(r, 'repair.assign'))).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'ASSET_OFFICER']);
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
      ASSET_OFFICER: 'VIEW_ALL',
      TECHNICIAN: 'VIEW_ALL',
      EMPLOYEE: 'ASSIGNED',
      VIEWER: 'VIEW_ALL',
    });
    expect(isRoleCode('VIEWER')).toBe(true);
    expect(isRoleCode('ROOT')).toBe(false);
  });
});
