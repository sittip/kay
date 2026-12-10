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

  it('inserts the 5 system roles and default settings once (idempotent)', async () => {
    const first = await bootstrap();
    expect(first.rolesInserted).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'WAREHOUSE_STAFF', 'EMPLOYEE', 'VIEWER']);
    expect(first.settingsInserted.length).toBeGreaterThan(0);
    expect(first.admin).toBe('skipped');
    const second = await bootstrap();
    expect(second).toEqual({ rolesInserted: [], settingsInserted: [], admin: 'skipped' });
  });

  it('keeps customised role permissions but always restores the full Super Admin set', async () => {
    await service.query(`UPDATE roles SET permissions = '["inventory.read"]' WHERE code IN ('VIEWER', 'SUPER_ADMIN')`);
    await bootstrap();
    const { rows } = await service.query<{ code: string; permissions: string[] }>(
      `SELECT code, permissions FROM roles WHERE code IN ('VIEWER', 'SUPER_ADMIN') ORDER BY code`,
    );
    expect(rows[0].permissions).toEqual([...PERMISSIONS]);
    expect(rows[1].permissions).toEqual(['inventory.read']);
    await service.query(`UPDATE roles SET permissions = $1::jsonb WHERE code = 'VIEWER'`, [JSON.stringify(ROLE_PERMISSIONS.VIEWER)]);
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
    runMigrations(db.url, 'up');
    expect(await perms('INVENTORY_ADMIN')).toEqual(['inventory.read', 'user.read']);
    expect(await perms('SUPER_ADMIN')).toEqual(['user.manage', 'user.read']);
    expect(await perms('VIEWER')).toEqual(['inventory.read']);
    runMigrations(db.url, 'up'); // re-running is a no-op
    runMigrations(db.url, 'down', 1);
    expect(await perms('INVENTORY_ADMIN')).toEqual(['inventory.read']);
  });
});
