// File: frontend/src/components/layout/nav.test.ts
import { describe, expect, it } from 'vitest';
import { activeNav, COMING_SOON, NAV, visibleNav } from './nav';

const canWith = (permissions: string[]) => (...required: string[]) => required.length === 0 || required.some((p) => permissions.includes(p));
const paths = (permissions: string[]) => visibleNav(canWith(permissions)).flatMap((s) => s.items.map((i) => i.to));

describe('sidebar navigation', () => {
  it('shows employees only what they may use', () => {
    expect(paths(['master.read', 'product.read', 'inventory.read', 'stock.out.self', 'asset.read.own'])).toEqual([
      '/',
      '/products',
      '/inventory',
      '/lots',
      '/stock-out',
      '/stock-transactions',
      '/assets',
      '/reports',
    ]);
  });

  it('has exactly the 6 V3 main menus and no Warehouse & Location main menu', () => {
    expect(NAV.map((s) => s.key)).toEqual(['dashboard', 'inventory', 'assets', 'repairs', 'reports', 'settings']);
    expect(NAV.map((s) => s.label)).not.toContain('nav.warehouses');
    // The warehouse pages still exist, under Users & settings.
    expect(NAV.find((s) => s.key === 'settings')?.items.map((i) => i.to)).toContain('/warehouses');
    for (const s of NAV.filter((x) => x.single)) expect(s.items).toHaveLength(1);
  });

  it('shows asset officers the asset pages and the asset issue / return / transfer documents', () => {
    const officer = paths(['product.read', 'inventory.read', 'warehouse.read', 'asset.read', 'asset.issue', 'repair.read', 'repair.assign']);
    expect(officer).toEqual(expect.arrayContaining(['/assets', '/repairs', '/stock-out', '/transfers', '/returns', '/stock-transactions', '/warehouses']));
    expect(officer).not.toContain('/stock-in');
    expect(officer).not.toContain('/adjustments');
  });

  it('shows Audit logs to audit.read holders and System settings to settings.manage holders only', () => {
    expect(paths(['audit.read'])).toEqual(['/', '/audit-logs']);
    expect(paths(['settings.manage'])).toEqual(['/', '/settings']);
    expect(paths(['user.read', 'warehouse.read'])).not.toEqual(expect.arrayContaining(['/audit-logs']));
  });

  it('shows reports to report readers and to employees (their own issue history)', () => {
    expect(paths(['report.read'])).toEqual(['/', '/reports']);
    expect(paths(['stock.out.self'])).toContain('/reports');
    expect(paths(['dashboard.read'])).toEqual(['/']);
  });

  it('shows the administration section only with user/role permissions', () => {
    expect(paths(['user.read'])).toEqual(['/', '/users', '/roles']);
    expect(paths(['role.manage'])).toEqual(['/', '/roles']);
    expect(paths(['report.read'])).not.toContain('/users');
  });

  it('shows master data to back-office roles but not to employees', () => {
    expect(paths(['master.read', 'master.manage'])).toContain('/master-data');
    expect(paths(['master.read', 'warehouse.read'])).toContain('/master-data');
    expect(paths(['master.read', 'product.read'])).not.toContain('/master-data');
  });

  it('shows repair management to everyone with a repair permission (employees report their own)', () => {
    expect(paths(['asset.read'])).toEqual(['/', '/assets']);
    expect(paths(['asset.read.own', 'repair.request'])).toEqual(['/', '/assets', '/repairs']);
    expect(paths(['repair.read'])).toEqual(['/', '/repairs']);
    expect(paths(['repair.manage'])).toEqual(['/', '/repairs']);
  });

  it('shows warehouses to roles with warehouse.read only', () => {
    expect(paths(['warehouse.read'])).toContain('/warehouses');
    expect(paths(['master.read', 'product.read', 'inventory.read'])).not.toContain('/warehouses');
  });

  it('shows stock movements to warehouse staff by permission', () => {
    const staff = paths(['inventory.read', 'stock.transfer.create', 'stock.return.create', 'stock.count.manage']);
    expect(staff).toEqual(expect.arrayContaining(['/transfers', '/returns', '/stock-counts', '/stock-transactions']));
    expect(staff).not.toContain('/adjustments');
    expect(paths(['stock.adjust.create'])).toEqual(['/', '/adjustments', '/stock-transactions']);
    expect(paths(['stock.reverse'])).toEqual(['/', '/stock-transactions']);
  });

  it('marks unbuilt features with their delivery phase', () => {
    expect(COMING_SOON.every((i) => typeof i.phase === 'number' && i.phase > 9)).toBe(true);
    expect(COMING_SOON.map((i) => i.to)).not.toContain('/reports');
    expect(COMING_SOON.map((i) => i.to)).not.toEqual(expect.arrayContaining(['/transfers', '/stock-counts']));
    expect(COMING_SOON.map((i) => i.to)).not.toContain('/warehouses');
    expect(COMING_SOON.map((i) => i.to)).not.toEqual(expect.arrayContaining(['/inventory', '/stock-in', '/stock-out', '/stock-transactions', '/assets', '/repairs']));
  });
});

describe('activeNav (header breadcrumb)', () => {
  it('matches nested routes to their sidebar entry and section', () => {
    const hit = activeNav('/products/123/edit');
    expect(hit?.item.to).toBe('/products');
    expect(hit?.section?.key).toBe('inventory');
  });
  it('matches the dashboard only at the root', () => {
    expect(activeNav('/')?.item.to).toBe('/');
    expect(activeNav('/profile')).toBeUndefined();
  });
  it('does not confuse routes that share a prefix', () => {
    expect(activeNav('/stock-transactions/9')?.item.to).toBe('/stock-transactions');
    expect(activeNav('/stock-in')?.item.to).toBe('/stock-in');
  });
});
