// File: backend/test/integration/auth.int-spec.ts
// Authentication against the real app + database: token checks, linking by e-mail, /auth/me, error format.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, signTestToken } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

describe('HTTP: authentication', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    db = await createTestDatabase('auth');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  describe('token verification', () => {
    it('401 UNAUTHENTICATED without a token, localized (th default, en on request) with a request id', async () => {
      const th = await http().get('/api/v1/auth/me').expect(401);
      expect(th.body).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
      expect(th.body.message).toMatch(/[฀-๿]/); // Thai script
      expect(th.body.requestId).toBe(th.headers['x-request-id']);

      const en = await http().get('/api/v1/auth/me').set('Accept-Language', 'en-US,en;q=0.9').expect(401);
      expect(en.body.message).toMatch(/^[\x20-\x7E]+$/);
    });

    it('echoes a well-formed X-Request-Id and replaces a malformed one', async () => {
      const ok = await http().get('/api/v1/auth/me').set('X-Request-Id', 'lb-trace-12345678').expect(401);
      expect(ok.body.requestId).toBe('lb-trace-12345678');
      const bad = await http().get('/api/v1/auth/me').set('X-Request-Id', 'bad id with spaces').expect(401);
      expect(bad.body.requestId).not.toBe('bad id with spaces');
    });

    it.each([
      ['a wrong signature', { secret: 'another-secret-that-is-long-enough-to-sign-0000' }, 'UNAUTHENTICATED'],
      ['a wrong audience', { audience: 'anon' }, 'UNAUTHENTICATED'],
      ['a wrong issuer', { issuer: 'https://evil.example.com/auth/v1' }, 'UNAUTHENTICATED'],
      ['the anon role', { role: 'anon' }, 'UNAUTHENTICATED'],
      ['an expired token', { expiresIn: -60 }, 'TOKEN_EXPIRED'],
    ])('401 for %s', async (_label, options, code) => {
      const token = await signTestToken({ email: SEED_ADMIN_EMAIL, ...options });
      const res = await http().get('/api/v1/auth/me').set(bearer(token)).expect(401);
      expect(res.body.code).toBe(code);
    });

    it('401 for garbage and for "alg: none" tokens', async () => {
      await http().get('/api/v1/auth/me').set(bearer('not.a.jwt')).expect(401);
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const body = Buffer.from(JSON.stringify({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated', exp: 9999999999 })).toString('base64url');
      await http().get('/api/v1/auth/me').set(bearer(`${header}.${body}.`)).expect(401);
    });
  });

  describe('provisioning and linking', () => {
    it('403 USER_NOT_PROVISIONED for a valid login without an IAMS user', async () => {
      const token = await signTestToken({ email: 'stranger@example.com' });
      const res = await http().get('/api/v1/auth/me').set(bearer(token)).expect(403);
      expect(res.body.code).toBe('USER_NOT_PROVISIONED');
    });

    it('links the first login to the pre-provisioned user by e-mail and audits it, exactly once', async () => {
      const sub = randomUUID();
      const token = await signTestToken({ sub, email: SEED_ADMIN_EMAIL });
      const res = await http().get('/api/v1/auth/me').set(bearer(token)).expect(200);
      expect(res.body).toMatchObject({ email: SEED_ADMIN_EMAIL, role: { code: 'SUPER_ADMIN' }, warehouseScope: 'ALL' });

      const { rows } = await service.query(`SELECT auth_user_id, last_login_at FROM users WHERE email = $1`, [SEED_ADMIN_EMAIL]);
      expect(rows[0].auth_user_id).toBe(sub);
      expect(rows[0].last_login_at).not.toBeNull();
      const { rows: audit } = await service.query(`SELECT actor_email, request_id FROM audit_logs WHERE action = 'AUTH.LINK'`);
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_email).toBe(SEED_ADMIN_EMAIL);
      expect(audit[0].request_id).toBe(res.headers['x-request-id']);

      // A second Supabase account with the same e-mail cannot take over the link.
      const intruder = await signTestToken({ email: SEED_ADMIN_EMAIL });
      expect((await http().get('/api/v1/auth/me').set(bearer(intruder)).expect(403)).body.code).toBe('USER_NOT_PROVISIONED');
    });

    it('403 USER_INACTIVE for a deactivated user', async () => {
      await service.query(`UPDATE users SET is_active = false WHERE email = 'preecha@example.com'`);
      const token = await signTestToken({ email: 'preecha@example.com' });
      expect((await http().get('/api/v1/auth/me').set(bearer(token)).expect(403)).body.code).toBe('USER_INACTIVE');
    });
  });

  describe('GET/PATCH /auth/me', () => {
    it('returns assigned warehouses with their flags for warehouse staff', async () => {
      const token = await signTestToken({ email: 'staff.bkk@example.com' });
      const res = await http().get('/api/v1/auth/me').set(bearer(token)).expect(200);
      expect(res.body.warehouseScope).toBe('ASSIGNED');
      expect(res.body.permissions).toContain('stock.in.create');
      expect(res.body.permissions).not.toContain('user.read');
      const { rows } = await service.query(
        `SELECT w.code, a.can_operate, a.can_adjust FROM user_warehouse_access a
           JOIN warehouses w ON w.id = a.warehouse_id JOIN users u ON u.id = a.user_id
          WHERE u.email = 'staff.bkk@example.com' AND w.is_active ORDER BY w.code`,
      );
      expect(res.body.warehouses.map((w: { code: string }) => w.code)).toEqual(rows.map((r) => r.code));
      for (const w of res.body.warehouses) {
        const grant = rows.find((r) => r.code === w.code);
        expect(w).toMatchObject({ canView: true, canOperate: grant!.can_operate, canAdjust: grant!.can_adjust });
      }
    });

    it('shows every active warehouse read-only to a viewer', async () => {
      const token = await signTestToken({ email: 'viewer@example.com' });
      const res = await http().get('/api/v1/auth/me/warehouses').set(bearer(token)).expect(200);
      const { rows } = await service.query(`SELECT count(*)::int AS n FROM warehouses WHERE is_active`);
      expect(res.body).toHaveLength(rows[0].n);
      expect(res.body.every((w: { canView: boolean; canOperate: boolean }) => w.canView && !w.canOperate)).toBe(true);
    });

    it('lets users change only their own locale and phone, audited', async () => {
      const token = await signTestToken({ email: 'suda@example.com' });
      const res = await http().patch('/api/v1/auth/me').set(bearer(token)).send({ locale: 'en', phone: '081-234-5678' }).expect(200);
      expect(res.body).toMatchObject({ locale: 'en', phone: '081-234-5678' });
      const { rows } = await service.query(`SELECT old_values, new_values FROM audit_logs WHERE action = 'USER.SELF_UPDATE'`);
      expect(rows).toHaveLength(1);
      expect(rows[0].old_values).toEqual({ locale: 'th', phone: null });

      const forbidden = await http().patch('/api/v1/auth/me').set(bearer(token)).send({ roleId: randomUUID() }).expect(400);
      expect(forbidden.body.code).toBe('VALIDATION_ERROR');
      expect(forbidden.body.details[0].field).toBe('roleId');
      const badLocale = await http().patch('/api/v1/auth/me').set(bearer(token)).send({ locale: 'fr' }).expect(400);
      expect(badLocale.body.details[0].field).toBe('locale');
    });
  });

  describe('error format', () => {
    it('ROUTE_NOT_FOUND for unknown routes (after authentication) and MALFORMED_REQUEST for broken JSON', async () => {
      // The admin was linked to a Supabase account earlier: sign in as that account.
      const { rows } = await service.query(`SELECT auth_user_id FROM users WHERE email = $1`, [SEED_ADMIN_EMAIL]);
      const admin = await signTestToken({ sub: rows[0].auth_user_id, email: SEED_ADMIN_EMAIL });

      const missing = await http().get('/api/v1/nope').set(bearer(admin)).expect(404);
      expect(missing.body.code).toBe('ROUTE_NOT_FOUND');
      const broken = await http()
        .patch('/api/v1/auth/me')
        .set(bearer(admin))
        .set('Content-Type', 'application/json')
        .send('{"locale": ')
        .expect(400);
      expect(broken.body.code).toBe('MALFORMED_REQUEST');
    });
  });
});
