// File: backend/test/integration/sign-in-history.int-spec.ts
// Sign-in history (ASSET HUB Phase 2 follow-up) through the real HTTP pipeline and database:
// one AUTH.SIGN_IN audit entry (IP, user agent, method) per Supabase session, not per token refresh or
// profile load; listed in the Audit Log API; history rows cannot be changed or deleted.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, signTestToken } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const VIEWER = 'viewer@example.com';

describe('Sign-in history', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const subs = new Map<string, string>();
  const http = () => request(app.getHttpServer());
  const token = (email: string, claims: Record<string, unknown> = {}) => {
    if (!subs.has(email)) subs.set(email, randomUUID());
    return signTestToken({ sub: subs.get(email), email, claims });
  };
  const me = async (email: string, claims: Record<string, unknown>, userAgent = 'jest-agent/1.0') =>
    http().get('/api/v1/auth/me').set('Authorization', `Bearer ${await token(email, claims)}`).set('User-Agent', userAgent);
  const signIns = async (email: string) =>
    (
      await service.query<{ session_id: string; method: string | null; user_agent: string | null; signed_in_at: string }>(
        `SELECT a.new_values->>'sessionId' AS session_id, a.new_values->>'method' AS method, a.user_agent,
                a.new_values->>'signedInAt' AS signed_in_at
           FROM audit_logs a JOIN users u ON u.id = a.entity_id
          WHERE a.action = 'AUTH.SIGN_IN' AND u.email = $1 ORDER BY a.occurred_at`,
        [email],
      )
    ).rows;

  beforeAll(async () => {
    db = await createTestDatabase('signins');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  it('records one sign-in per session, with method, time, IP and user agent', async () => {
    const session = randomUUID();
    const signedAt = Math.floor(Date.now() / 1000) - 60;
    const amr = [{ method: 'password', timestamp: signedAt }];
    // first profile load, a reload, and a refreshed token of the same session
    for (let i = 0; i < 3; i++) expect((await me(VIEWER, { session_id: session, amr })).status).toBe(200);
    // another sign-in (new session) from another device
    const second = randomUUID();
    expect((await me(VIEWER, { session_id: second, amr: [{ method: 'otp', timestamp: signedAt + 30 }] }, 'phone-browser/2')).status).toBe(200);

    const rows = await signIns(VIEWER);
    expect(rows.map((r) => r.session_id)).toEqual([session, second]);
    expect(rows.map((r) => r.method)).toEqual(['password', 'otp']);
    expect(rows.map((r) => r.user_agent)).toEqual(['jest-agent/1.0', 'phone-browser/2']);
    expect(new Date(rows[0].signed_in_at).getTime()).toBe(signedAt * 1000);
    const user = (await service.query<{ last_login_at: Date | null }>(`SELECT last_login_at FROM users WHERE email = $1`, [VIEWER])).rows[0];
    expect(user.last_login_at).not.toBeNull();
  });

  it('does not count tokens without a session, and never trusts a future sign-in time', async () => {
    expect((await me(SEED_ADMIN_EMAIL, {})).status).toBe(200);
    expect((await me(SEED_ADMIN_EMAIL, { session_id: 'not-a-uuid' })).status).toBe(200);
    expect(await signIns(SEED_ADMIN_EMAIL)).toEqual([]);

    const future = Math.floor(Date.now() / 1000) + 86_400;
    expect((await me(SEED_ADMIN_EMAIL, { session_id: randomUUID(), amr: [{ method: 'password', timestamp: future }] })).status).toBe(200);
    const [row] = await signIns(SEED_ADMIN_EMAIL);
    expect(new Date(row.signed_in_at).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('records concurrent first loads of one session once', async () => {
    const session = randomUUID();
    const email = 'technician@example.com';
    const results = await Promise.all(Array.from({ length: 5 }, () => me(email, { session_id: session })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await signIns(email)).map((r) => r.session_id)).toEqual([session]);
  });

  it('lists sign-ins in the Audit Log API (with user agent) for audit readers only', async () => {
    const admin = { Authorization: `Bearer ${await token(SEED_ADMIN_EMAIL)}` };
    const viewerId = (await service.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [VIEWER])).rows[0].id;
    const res = await http().get('/api/v1/audit-logs').query({ action: 'AUTH.SIGN_IN', actorId: viewerId }).set(admin);
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBe(2);
    expect(res.body.data[0]).toMatchObject({ action: 'AUTH.SIGN_IN', actorId: viewerId, entityType: 'users', userAgent: 'phone-browser/2' });
    expect(res.body.data[0].newValues).toMatchObject({ method: 'otp' });

    const denied = await http().get('/api/v1/audit-logs').query({ action: 'AUTH.SIGN_IN' }).set('Authorization', `Bearer ${await token(VIEWER)}`);
    expect(denied.status).toBe(403);
  });

  it('keeps sign-in history immutable', async () => {
    for (const sql of ['UPDATE auth_sessions SET auth_method = NULL', 'DELETE FROM auth_sessions', 'TRUNCATE auth_sessions']) {
      await expect(service.query(sql)).rejects.toMatchObject({ code: '23001', hint: 'HISTORY_IMMUTABLE' });
    }
  });
});
