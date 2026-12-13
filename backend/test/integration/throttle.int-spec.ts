// File: backend/test/integration/throttle.int-spec.ts
// Rate limiting runs before authentication, so token guessing is throttled too. Two limits (Phase 7):
// per user (token `sub`, or IP without a token) and per IP, so one office NAT does not share one budget
// while made-up tokens cannot multiply it.
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, signTestToken } from '../helpers/test-app';
import { createTestDatabase, TestDatabase } from '../helpers/test-db';

describe('HTTP: rate limiting', () => {
  let db: TestDatabase;
  let app: INestApplication;
  const me = (token?: string) => {
    const req = request(app.getHttpServer()).get('/api/v1/auth/me').set('Accept-Language', 'en');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  beforeAll(async () => {
    db = await createTestDatabase('throttle', { migrate: false });
    app = await createTestApp(db.url, { THROTTLE_LIMIT: '3', THROTTLE_IP_LIMIT: '8', THROTTLE_TTL_MS: '60000' });
  });
  afterAll(async () => {
    await app.close();
    await db.drop();
  });

  it('returns 429 TOO_MANY_REQUESTS after the limit, but never throttles the health check', async () => {
    for (let i = 0; i < 3; i++) await me().expect(401);
    const res = await me().expect(429);
    expect(res.body).toMatchObject({ statusCode: 429, code: 'TOO_MANY_REQUESTS' });
    expect(res.headers['retry-after']).toBeDefined();
    for (let i = 0; i < 12; i++) await request(app.getHttpServer()).get('/api/v1/health').expect((r) => expect(r.status).not.toBe(429));
  });

  it('gives each user behind the same IP its own budget, and caps the IP as a whole', async () => {
    // Anonymous calls above used 4 of the IP's 8. Two users (same IP) get 3 each before their own limit...
    const alice = await signTestToken({ sub: 'throttle-alice' });
    const bob = await signTestToken({ sub: 'throttle-bob' });
    for (let i = 0; i < 2; i++) await me(alice).expect((r) => expect(r.status).not.toBe(429));
    for (let i = 0; i < 2; i++) await me(bob).expect((r) => expect(r.status).not.toBe(429));
    // ...but the IP as a whole is capped at 8: fresh made-up subjects do not open new budgets.
    let allowed = 0;
    for (let i = 0; i < 10; i++) {
      const res = await me(await signTestToken({ sub: `throttle-forged-${i}` }));
      if (res.status === 429) break;
      allowed++;
    }
    expect(allowed).toBeLessThan(3); // 4 anonymous + 4 signed-in calls already spent most of the 8
    const res = await me(await signTestToken({ sub: 'throttle-forged-last' })).expect(429);
    expect(res.headers['retry-after-ip']).toBeDefined();
  });
});
