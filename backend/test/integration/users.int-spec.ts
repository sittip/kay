// File: backend/test/integration/users.int-spec.ts
// User management, roles, departments and warehouses through the real HTTP pipeline.
// A local HTTP server stands in for the Supabase Auth admin API (invitations).
import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory, eventually } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

interface InviteCall {
  email: string;
  apikey: string | undefined;
  redirectTo: string | null;
}

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF = 'staff.bkk@example.com';
const EMPLOYEE = 'somchai@example.com';
const VIEWER = 'viewer@example.com';

describe('HTTP: users, roles, departments, warehouses', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  let supabase: Server;
  const inviteCalls: InviteCall[] = [];
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const roleId = async (code: string) => (await one<{ id: string }>(`SELECT id FROM roles WHERE code = $1`, [code])).id;
  const userId = async (email: string) => (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email])).id;
  const auditCount = async (action: string, entityId?: string) =>
    (await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = $1 AND ($2::uuid IS NULL OR entity_id = $2)`, [action, entityId ?? null])).n;

  beforeAll(async () => {
    supabase = createServer((req: IncomingMessage, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const { email } = JSON.parse(body || '{}') as { email: string };
        inviteCalls.push({ email, apikey: req.headers.apikey as string | undefined, redirectTo: url.searchParams.get('redirect_to') });
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname !== '/auth/v1/invite') {
          res.statusCode = 404;
          return res.end('{}');
        }
        if (email.startsWith('exists')) {
          res.statusCode = 422;
          return res.end(JSON.stringify({ code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' }));
        }
        res.end(JSON.stringify({ id: randomUUID(), email }));
      });
    });
    await new Promise<void>((resolve) => supabase.listen(0, '127.0.0.1', resolve));
    const { port } = supabase.address() as AddressInfo;

    db = await createTestDatabase('users');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, {
      SUPABASE_URL: `http://127.0.0.1:${port}`,
      SUPABASE_JWT_ISSUER: 'http://supabase.test/auth/v1',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
      SUPABASE_INVITE_REDIRECT_URL: 'http://localhost:5173/auth/set-password',
    });
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
    await new Promise((r) => supabase.close(r));
  });

  describe('RBAC', () => {
    it('denies employees the user directory (403 FORBIDDEN) and audits the denial', async () => {
      const res = await http().get('/api/v1/users').set(await as(EMPLOYEE)).expect(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN', details: { required: ['user.read'] } });
      const row = await eventually(() =>
        one<{ actor_email: string; new_values: { path: string } }>(`SELECT actor_email, new_values FROM audit_logs WHERE action = 'AUTH.ACCESS_DENIED'`),
      );
      expect(row.actor_email).toBe(EMPLOYEE);
      expect(row.new_values.path).toBe('/api/v1/users');
    });

    it('lets an Inventory Admin read users but not manage them', async () => {
      const list = await http().get('/api/v1/users').set(await as(INV_ADMIN)).expect(200);
      expect(list.body.meta.total).toBeGreaterThan(5);
      const res = await http()
        .post('/api/v1/users')
        .set(await as(INV_ADMIN))
        .send({ fullName: 'Nope', roleId: await roleId('EMPLOYEE') })
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });
  });

  describe('GET /users', () => {
    it('paginates, searches (Thai too), filters and sorts', async () => {
      const page = await http().get('/api/v1/users?page=1&pageSize=3&sort=fullName:desc').set(await as(ADMIN)).expect(200);
      expect(page.body.data).toHaveLength(3);
      expect(page.body.meta).toMatchObject({ page: 1, pageSize: 3 });
      const names = page.body.data.map((u: { fullName: string }) => u.fullName);
      expect([...names].sort().reverse()).toEqual(names);

      const thai = await http().get(`/api/v1/users?search=${encodeURIComponent('สมชาย')}`).set(await as(ADMIN)).expect(200);
      expect(thai.body.data.map((u: { email: string }) => u.email)).toEqual([EMPLOYEE]);

      const wildcard = await http().get('/api/v1/users?search=%25').set(await as(ADMIN)).expect(200);
      expect(wildcard.body.meta.total).toBe(0); // "%" is matched literally

      const staff = await http().get(`/api/v1/users?roleId=${await roleId('WAREHOUSE_STAFF')}`).set(await as(ADMIN)).expect(200);
      expect(staff.body.data.every((u: { role: { code: string } }) => u.role.code === 'WAREHOUSE_STAFF')).toBe(true);
    });

    it('rejects unknown sort fields and oversized pages with VALIDATION_ERROR', async () => {
      expect((await http().get('/api/v1/users?sort=password:asc').set(await as(ADMIN)).expect(400)).body.code).toBe('VALIDATION_ERROR');
      expect((await http().get('/api/v1/users?pageSize=1000').set(await as(ADMIN)).expect(400)).body.details[0].field).toBe('pageSize');
      expect((await http().get('/api/v1/users/not-a-uuid').set(await as(ADMIN)).expect(400)).body.details[0].field).toBe('id');
      expect((await http().get(`/api/v1/users/${randomUUID()}`).set(await as(ADMIN)).expect(404)).body.code).toBe('NOT_FOUND');
    });
  });

  describe('create / update', () => {
    let createdId: string;

    it('creates a user (audited) and rejects duplicates with a specific code', async () => {
      const res = await http()
        .post('/api/v1/users')
        .set(await as(ADMIN))
        .send({ employeeCode: 'EMP-0201', email: '  New.User@Example.com ', fullName: 'Wanna Suksai', fullNameTh: 'วรรณา สุขใส', roleId: await roleId('EMPLOYEE') })
        .expect(201);
      createdId = res.body.user.id;
      expect(res.body.user).toMatchObject({ email: 'new.user@example.com', isLinked: false, isActive: true, locale: 'th' });
      expect(res.body.invite).toEqual({ status: 'NOT_REQUESTED' });
      expect(res.headers.etag).toBe(`"${res.body.user.version}"`);
      expect(await auditCount('USER.CREATE', createdId)).toBe(1);

      const dupEmail = await http().post('/api/v1/users').set(await as(ADMIN)).send({ email: 'NEW.USER@example.com', fullName: 'Dup', roleId: await roleId('EMPLOYEE') }).expect(409);
      expect(dupEmail.body.code).toBe('DUPLICATE_EMAIL');
      const dupCode = await http().post('/api/v1/users').set(await as(ADMIN)).send({ employeeCode: 'emp-0201', fullName: 'Dup', roleId: await roleId('EMPLOYEE') }).expect(409);
      expect(dupCode.body.code).toBe('DUPLICATE_EMPLOYEE_CODE');
    });

    it('validates role, department and invitation e-mail', async () => {
      const badRole = await http().post('/api/v1/users').set(await as(ADMIN)).send({ fullName: 'X Y', roleId: randomUUID() }).expect(400);
      expect(badRole.body.details[0].field).toBe('roleId');
      const noEmail = await http().post('/api/v1/users').set(await as(ADMIN)).send({ fullName: 'X Y', roleId: await roleId('EMPLOYEE'), sendInvite: true }).expect(400);
      expect(noEmail.body.code).toBe('EMAIL_REQUIRED');
      const extra = await http().post('/api/v1/users').set(await as(ADMIN)).send({ fullName: 'X Y', roleId: await roleId('EMPLOYEE'), isAdmin: true }).expect(400);
      expect(extra.body.details[0].field).toBe('isAdmin');
    });

    it('uses ETag / If-Match for optimistic concurrency (412 on a stale version)', async () => {
      const got = await http().get(`/api/v1/users/${createdId}`).set(await as(ADMIN)).expect(200);
      const etag = got.headers.etag;
      const first = await http().patch(`/api/v1/users/${createdId}`).set(await as(ADMIN)).set('If-Match', etag).send({ position: 'Clerk' }).expect(200);
      expect(first.headers.etag).not.toBe(etag);
      const stale = await http().patch(`/api/v1/users/${createdId}`).set(await as(ADMIN)).set('If-Match', etag).send({ position: 'Lead' }).expect(412);
      expect(stale.body.code).toBe('PRECONDITION_FAILED');
      expect(await auditCount('USER.UPDATE', createdId)).toBe(1);
    });

    it('protects the caller and linked logins', async () => {
      const adminId = await userId(ADMIN);
      const self = await http().patch(`/api/v1/users/${adminId}`).set(await as(ADMIN)).send({ isActive: false }).expect(409);
      expect(self.body.code).toBe('CANNOT_MODIFY_SELF');
      await http().get('/api/v1/auth/me').set(await as(STAFF)).expect(200); // links the staff login
      const linked = await http().patch(`/api/v1/users/${await userId(STAFF)}`).set(await as(ADMIN)).send({ email: 'changed@example.com' }).expect(409);
      expect(linked.body.code).toBe('EMAIL_LINKED');
    });

    it('applies deactivation and role changes on the very next request', async () => {
      const viewerId = await userId(VIEWER);
      await http().get('/api/v1/users').set(await as(VIEWER)).expect(403);
      await http().patch(`/api/v1/users/${viewerId}`).set(await as(ADMIN)).send({ roleId: await roleId('INVENTORY_ADMIN') }).expect(200);
      await http().get('/api/v1/users').set(await as(VIEWER)).expect(200);
      await http().patch(`/api/v1/users/${viewerId}`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      expect((await http().get('/api/v1/auth/me').set(await as(VIEWER)).expect(403)).body.code).toBe('USER_INACTIVE');
      expect(await auditCount('USER.DEACTIVATE', viewerId)).toBe(1);
    });
  });

  describe('Super Admin safeguards', () => {
    const SECOND = 'second.admin@example.com';

    it('only a Super Admin may grant the Super Admin role or edit a Super Admin', async () => {
      // Give Inventory Admins user.manage for this scenario.
      const ia = await http().get(`/api/v1/roles/${await roleId('INVENTORY_ADMIN')}`).set(await as(ADMIN)).expect(200);
      await http()
        .patch(`/api/v1/roles/${ia.body.id}`)
        .set(await as(ADMIN))
        .send({ permissions: [...ia.body.permissions, 'user.manage'] })
        .expect(200);

      const grant = await http().post('/api/v1/users').set(await as(INV_ADMIN)).send({ fullName: 'Sneaky', roleId: await roleId('SUPER_ADMIN') }).expect(403);
      expect(grant.body.details).toEqual({ reason: 'SUPER_ADMIN_REQUIRED' });
      const edit = await http().patch(`/api/v1/users/${await userId(ADMIN)}`).set(await as(INV_ADMIN)).send({ position: 'x' }).expect(403);
      expect(edit.body.details).toEqual({ reason: 'SUPER_ADMIN_REQUIRED' });
      // But ordinary users can now be created by them.
      await http().post('/api/v1/users').set(await as(INV_ADMIN)).send({ fullName: 'Allowed User', roleId: await roleId('EMPLOYEE') }).expect(201);
    });

    it('never lets two Super Admins deactivate each other at the same time (LAST_SUPER_ADMIN)', async () => {
      await http().post('/api/v1/users').set(await as(ADMIN)).send({ email: SECOND, fullName: 'Second Admin', roleId: await roleId('SUPER_ADMIN') }).expect(201);
      await http().get('/api/v1/auth/me').set(await as(SECOND)).expect(200);
      const [adminId, secondId] = [await userId(ADMIN), await userId(SECOND)];

      // Hold the Super Admin lock so both requests pass authentication and queue behind it.
      const blocker = new Client({ connectionString: db.url });
      await blocker.connect();
      await blocker.query('BEGIN');
      await blocker.query(`SELECT pg_advisory_xact_lock(hashtext('iams.super-admin-set'))`);
      const a = http().patch(`/api/v1/users/${secondId}`).set(await as(ADMIN)).send({ isActive: false }).then((r) => r);
      const b = http().patch(`/api/v1/users/${adminId}`).set(await as(SECOND)).send({ isActive: false }).then((r) => r);
      await eventually(async () => {
        const { rows } = await blocker.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
        return rows[0].n === 2;
      }, 5000);
      await blocker.query('COMMIT');
      await blocker.end();

      const results = await Promise.all([a, b]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toBe('LAST_SUPER_ADMIN');
      const { n } = await one<{ n: number }>(`SELECT count(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN' AND u.is_active`);
      expect(n).toBe(1);
      // Restore both admins for the following tests.
      await service.query(`UPDATE users SET is_active = true WHERE id = ANY($1::uuid[])`, [[adminId, secondId]]);
    });
  });

  describe('warehouse access', () => {
    it('validates and replaces the grants atomically (audited) and they take effect immediately', async () => {
      const id = await userId('suda@example.com');
      const { rows: whs } = await service.query<{ id: string; code: string }>(`SELECT id, code FROM warehouses WHERE is_active ORDER BY code LIMIT 2`);

      const bad = await http().put(`/api/v1/users/${id}/warehouse-access`).set(await as(ADMIN)).send({ items: [{ warehouseId: whs[0].id, canAdjust: true }] }).expect(400);
      expect(bad.body.details[0].field).toBe('items.0.canAdjust');
      const unknown = await http().put(`/api/v1/users/${id}/warehouse-access`).set(await as(ADMIN)).send({ items: [{ warehouseId: randomUUID() }] }).expect(400);
      expect(unknown.body.details[0].field).toBe('items');
      const dup = await http().put(`/api/v1/users/${id}/warehouse-access`).set(await as(ADMIN)).send({ items: [{ warehouseId: whs[0].id }, { warehouseId: whs[0].id }] }).expect(400);
      expect(dup.body.code).toBe('VALIDATION_ERROR');

      const ok = await http()
        .put(`/api/v1/users/${id}/warehouse-access`)
        .set(await as(ADMIN))
        .send({ items: whs.map((w, i) => ({ warehouseId: w.id, canOperate: i === 0, canAdjust: false })) })
        .expect(200);
      expect(ok.body.map((a: { warehouseCode: string }) => a.warehouseCode)).toEqual(whs.map((w) => w.code));
      expect(await auditCount('USER.WAREHOUSE_ACCESS', id)).toBe(1);

      const me = await http().get('/api/v1/auth/me/warehouses').set(await as('suda@example.com')).expect(200);
      expect(me.body.map((w: { code: string }) => w.code)).toEqual(whs.map((w) => w.code));
      expect(me.body[0].canOperate).toBe(true);

      await http().put(`/api/v1/users/${id}/warehouse-access`).set(await as(ADMIN)).send({ items: [] }).expect(200);
      expect((await http().get('/api/v1/auth/me/warehouses').set(await as('suda@example.com')).expect(200)).body).toEqual([]);
    });
  });

  describe('invitations (Supabase Auth admin API)', () => {
    it('creates + invites in one call, links the returned login and never leaks the service key', async () => {
      const res = await http()
        .post('/api/v1/users')
        .set(await as(ADMIN))
        .send({ email: 'invitee@example.com', fullName: 'Invited Person', roleId: await roleId('EMPLOYEE'), sendInvite: true })
        .expect(201);
      expect(res.body.invite).toEqual({ status: 'SENT' });
      expect(res.body.user.isLinked).toBe(true);
      expect(inviteCalls.at(-1)).toEqual({ email: 'invitee@example.com', apikey: 'service-role-test-key', redirectTo: 'http://localhost:5173/auth/set-password' });
      expect(JSON.stringify(res.body)).not.toContain('service-role-test-key');

      const again = await http().post(`/api/v1/users/${res.body.user.id}/invite`).set(await as(ADMIN)).expect(409);
      expect(again.body.code).toBe('ALREADY_LINKED');
    });

    it('keeps the user when Supabase rejects the invitation, and reports it', async () => {
      const res = await http()
        .post('/api/v1/users')
        .set(await as(ADMIN))
        .send({ email: 'exists@example.com', fullName: 'Existing Login', roleId: await roleId('EMPLOYEE'), sendInvite: true })
        .expect(201);
      expect(res.body.invite).toEqual({ status: 'FAILED', errorCode: 'INVITE_FAILED' });
      expect(res.body.user.isLinked).toBe(false);
      const retry = await http().post(`/api/v1/users/${res.body.user.id}/invite`).set(await as(ADMIN)).expect(502);
      expect(retry.body).toMatchObject({ code: 'INVITE_FAILED', details: { reason: 'email_exists' } });
    });
  });

  describe('roles', () => {
    it('lists the 7 system roles with scope and user counts; the permission catalogue matches the API', async () => {
      const res = await http().get('/api/v1/roles').set(await as(INV_ADMIN)).expect(200);
      expect(res.body.map((r: { code: string }) => r.code)).toEqual(['SUPER_ADMIN', 'INVENTORY_ADMIN', 'WAREHOUSE_STAFF', 'ASSET_OFFICER', 'TECHNICIAN', 'EMPLOYEE', 'VIEWER']);
      expect(res.body.find((r: { code: string }) => r.code === 'VIEWER').warehouseScope).toBe('VIEW_ALL');
      expect(res.body.find((r: { code: string }) => r.code === 'TECHNICIAN').warehouseScope).toBe('VIEW_ALL');
      const catalogue = await http().get('/api/v1/roles/permissions').set(await as(INV_ADMIN)).expect(200);
      expect(catalogue.body).toContainEqual({ code: 'stock.in.create', group: 'stock' });
      await http().get('/api/v1/roles').set(await as(EMPLOYEE)).expect(403);
    });

    it('locks Super Admin permissions and system role names, validates permission codes', async () => {
      const sa = await roleId('SUPER_ADMIN');
      expect((await http().patch(`/api/v1/roles/${sa}`).set(await as(ADMIN)).send({ permissions: ['user.read'] }).expect(409)).body.code).toBe('SUPER_ADMIN_PERMISSIONS_LOCKED');
      const ws = await roleId('WAREHOUSE_STAFF');
      expect((await http().patch(`/api/v1/roles/${ws}`).set(await as(ADMIN)).send({ name: 'Storekeeper' }).expect(409)).body.code).toBe('SYSTEM_ROLE_NAME_LOCKED');
      const unknown = await http().patch(`/api/v1/roles/${ws}`).set(await as(ADMIN)).send({ permissions: ['stock.teleport'] }).expect(400);
      expect(unknown.body.details[0].field).toBe('permissions');
      await http().patch(`/api/v1/roles/${ws}`).set(await as(INV_ADMIN)).send({ nameTh: 'x' }).expect(403);
    });

    it('edits Thai name and permissions with If-Match, audits added/removed permissions', async () => {
      const id = await roleId('VIEWER');
      const got = await http().get(`/api/v1/roles/${id}`).set(await as(ADMIN)).expect(200);
      const res = await http()
        .patch(`/api/v1/roles/${id}`)
        .set(await as(ADMIN))
        .set('If-Match', got.headers.etag)
        .send({ nameTh: 'ผู้ตรวจสอบ', permissions: [...got.body.permissions.filter((p: string) => p !== 'report.read'), 'report.export'] })
        .expect(200);
      expect(res.body.nameTh).toBe('ผู้ตรวจสอบ');
      const audit = await one<{ new_values: { added: string[]; removed: string[] } }>(
        `SELECT new_values FROM audit_logs WHERE action = 'ROLE.UPDATE' AND entity_id = $1`,
        [id],
      );
      expect(audit.new_values).toMatchObject({ added: ['report.export'], removed: ['report.read'] });
      await http().patch(`/api/v1/roles/${id}`).set(await as(ADMIN)).set('If-Match', got.headers.etag).send({ nameTh: 'อื่น' }).expect(412);
    });
  });

  describe('departments & warehouses (read-only)', () => {
    it('lists departments for anyone with master.read', async () => {
      const res = await http().get('/api/v1/departments').set(await as(EMPLOYEE)).expect(200);
      expect(res.body.map((d: { code: string }) => d.code)).toContain('IT');
    });

    it('filters warehouses by the caller’s access', async () => {
      const all = await http().get('/api/v1/warehouses').set(await as(ADMIN)).expect(200);
      expect(all.body).toHaveLength(3);
      const bkk = await http().get('/api/v1/warehouses').set(await as(STAFF)).expect(200);
      expect(bkk.body.map((w: { code: string; canOperate: boolean }) => [w.code, w.canOperate])).toEqual([
        ['WH-BKK-HQ', true],
        ['WH-BKK-IT', true],
        ['WH-CNX', false], // view-only grant
      ]);
      const cnx = await http().get('/api/v1/warehouses').set(await as('staff.cnx@example.com')).expect(200);
      expect(cnx.body.map((w: { code: string; canAdjust: boolean }) => [w.code, w.canAdjust])).toEqual([['WH-CNX', true]]);
      await http().get('/api/v1/warehouses').set(await as(EMPLOYEE)).expect(403);
    });
  });
});
