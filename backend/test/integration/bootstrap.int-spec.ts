// File: backend/test/integration/bootstrap.int-spec.ts
// Production bootstrap (system roles, settings, first Super Admin) and data migration 0012.
import { runMigrations } from '../../scripts/lib/migrate';
import { PERMISSIONS, ROLE_PERMISSIONS } from '../../src/common/authz/permissions';
import { ensureBootstrapAdmin, runBootstrap } from '../../src/database/bootstrap/bootstrap';
import { DatabaseService } from '../../src/database/database.service';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

describe('Bootstrap', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  const admin = { email: ' Owner@Example.com ', fullName: 'Owner' };
  const bootstrap = (a?: typeof admin) => service.withTransaction((c) => runBootstrap(c, a), { maxRetries: 0 });

  beforeAll(async () => {
    db = await createTestDatabase('bootstrap');
    service = createDatabaseService(db.url, 10);
  });
  afterAll(async () => {
    await service.onModuleDestroy();
    await db.drop();
  });

  it('inserts the 7 system roles and default settings once (idempotent)', async () => {
    const first = await bootstrap();
    expect(first.rolesInserted).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'WAREHOUSE_STAFF', 'ASSET_OFFICER', 'TECHNICIAN', 'EMPLOYEE', 'VIEWER']);
    expect(first.settingsInserted.length).toBeGreaterThan(0);
    expect(first.admin).toBe('skipped');
    const second = await bootstrap();
    expect(second).toEqual({ rolesInserted: [], settingsInserted: [], admin: 'skipped' });
  });

  it('keeps customised role permissions but always restores the full Super Admin set', async () => {
    const grantOnly = (codes: string[]) =>
      service.query(
        `DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code = ANY($1::text[])) AND permission_code <> 'inventory.read'`,
        [codes],
      );
    await grantOnly(['VIEWER', 'SUPER_ADMIN']);
    await bootstrap();
    const { rows } = await service.query<{ code: string; permissions: string[] }>(
      `SELECT r.code, ARRAY(SELECT permission_code FROM role_permissions rp WHERE rp.role_id = r.id ORDER BY 1) AS permissions
         FROM roles r WHERE r.code IN ('VIEWER', 'SUPER_ADMIN') ORDER BY r.code`,
    );
    expect(rows[0].permissions).toEqual([...PERMISSIONS].sort());
    expect(rows[1].permissions).toEqual(['inventory.read']);
    await service.query(
      `INSERT INTO role_permissions(role_id, permission_code) SELECT (SELECT id FROM roles WHERE code = 'VIEWER'), unnest($1::text[]) ON CONFLICT DO NOTHING`,
      [[...ROLE_PERMISSIONS.VIEWER]],
    );
  });

  it('upserts the permission catalogue and gives each system role its warehouse scope', async () => {
    const { rows: catalogue } = await service.query<{ code: string }>(`SELECT code FROM permissions ORDER BY code`);
    expect(catalogue.map((r) => r.code)).toEqual([...PERMISSIONS].sort());
    const { rows: scopes } = await service.query<{ code: string; warehouse_scope: string }>(`SELECT code, warehouse_scope FROM roles ORDER BY code`);
    expect(Object.fromEntries(scopes.map((r) => [r.code, r.warehouse_scope]))).toEqual({
      ASSET_OFFICER: 'VIEW_ALL', EMPLOYEE: 'ASSIGNED', INVENTORY_ADMIN: 'ALL', SUPER_ADMIN: 'ALL',
      TECHNICIAN: 'VIEW_ALL', VIEWER: 'VIEW_ALL', WAREHOUSE_STAFF: 'ASSIGNED',
    });
    // Unknown permission codes are refused by the database (foreign key), not only by the API.
    await expect(
      service.query(`INSERT INTO role_permissions(role_id, permission_code) SELECT id, 'stock.teleport' FROM roles WHERE code = 'VIEWER'`),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('creates the first Super Admin (normalised e-mail), then does nothing while one is active', async () => {
    expect((await bootstrap(admin)).admin).toBe('created');
    expect((await bootstrap({ email: 'other@example.com', fullName: 'Other' })).admin).toBe('exists');
    const { rows } = await service.query(`SELECT email, auth_user_id FROM users`);
    expect(rows).toEqual([{ email: 'owner@example.com', auth_user_id: null }]);
    const { rows: audit } = await service.query(`SELECT new_values FROM audit_logs WHERE action = 'SYSTEM.BOOTSTRAP_ADMIN'`);
    expect(audit).toEqual([{ new_values: { email: 'owner@example.com', result: 'created' } }]);
  });

  it('promotes and reactivates an existing user when no Super Admin is active (lock-out recovery)', async () => {
    await service.query(`UPDATE users SET is_active = false`);
    await service.query(
      `INSERT INTO users(email, full_name, role_id) VALUES ('rescuer@example.com', 'Rescuer', (SELECT id FROM roles WHERE code = 'VIEWER'))`,
    );
    expect((await bootstrap({ email: 'rescuer@example.com', fullName: 'ignored' })).admin).toBe('promoted');
    const { rows } = await service.query(
      `SELECT u.full_name, r.code, u.is_active FROM users u JOIN roles r ON r.id = u.role_id WHERE email = 'rescuer@example.com'`,
    );
    expect(rows[0]).toEqual({ full_name: 'Rescuer', code: 'SUPER_ADMIN', is_active: true });
  });

  it('creates exactly one admin when several instances bootstrap concurrently', async () => {
    await service.query(`UPDATE users SET is_active = false`);
    const results = await Promise.all(
      ['a', 'b', 'c', 'd'].map((n) =>
        service.withTransaction((c) => ensureBootstrapAdmin(c, { email: `race-${n}@example.com`, fullName: n }), { maxRetries: 0 }),
      ),
    );
    expect(results.filter((r) => r === 'created')).toHaveLength(1);
    expect(results.filter((r) => r === 'exists')).toHaveLength(3);
  });

  it('rejects an invalid admin e-mail', async () => {
    await expect(bootstrap({ email: 'not-an-email', fullName: 'X' })).rejects.toThrow(/Invalid bootstrap admin e-mail/);
  });
});

describe('Migration 0012 (user.read)', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  const perms = async (code: string) =>
    (await service.query<{ permissions: string[] }>(`SELECT permissions FROM roles WHERE code = $1`, [code])).rows[0].permissions;

  beforeAll(async () => {
    db = await createTestDatabase('m0012', { migrate: false });
    service = createDatabaseService(db.url, 2);
  });
  afterAll(async () => {
    await service.onModuleDestroy();
    await db.drop();
  });

  it('adds user.read to existing admin roles on up and removes it on down', async () => {
    runMigrations(db.url, 'up', 11);
    await service.query(
      `INSERT INTO roles(code, name, permissions, is_system) VALUES
         ('SUPER_ADMIN', 'Super Admin', '["user.manage"]', true),
         ('INVENTORY_ADMIN', 'Inventory Admin', '["inventory.read"]', true),
         ('VIEWER', 'Viewer', '["inventory.read"]', true)`,
    );
    runMigrations(db.url, 'up', 1); // 0012 only
    expect(await perms('INVENTORY_ADMIN')).toEqual(['inventory.read', 'user.read']);
    expect(await perms('SUPER_ADMIN')).toEqual(['user.manage', 'user.read']);
    expect(await perms('VIEWER')).toEqual(['inventory.read']);
    runMigrations(db.url, 'down', 1);
    expect(await perms('INVENTORY_ADMIN')).toEqual(['inventory.read']);
  });
});
