// File: backend/test/integration/throttle.int-spec.ts
// Rate limiting runs before authentication, so token guessing is throttled too.
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from '../helpers/test-app';
import { createTestDatabase, TestDatabase } from '../helpers/test-db';

describe('HTTP: rate limiting', () => {
  let db: TestDatabase;
  let app: INestApplication;

  beforeAll(async () => {
    db = await createTestDatabase('throttle', { migrate: false });
    app = await createTestApp(db.url, { THROTTLE_LIMIT: '3', THROTTLE_TTL_MS: '60000' });
  });
  afterAll(async () => {
    await app.close();
    await db.drop();
  });

  it('returns 429 TOO_MANY_REQUESTS after the limit, but never throttles the health check', async () => {
    for (let i = 0; i < 3; i++) await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
    const res = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Accept-Language', 'en').expect(429);
    expect(res.body).toMatchObject({ statusCode: 429, code: 'TOO_MANY_REQUESTS' });
    expect(res.headers['retry-after']).toBeDefined();
    for (let i = 0; i < 5; i++) await request(app.getHttpServer()).get('/api/v1/health').expect((r) => expect(r.status).not.toBe(429));
  });
});
