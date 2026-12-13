// File: backend/test/integration/health.int-spec.ts
// Boots the real Nest application (same pipeline as main.ts) against a test database.
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { createTestDatabase, TestDatabase } from '../helpers/test-db';

describe('HTTP: health & API docs', () => {
  let db: TestDatabase;
  let app: INestApplication;

  beforeAll(async () => {
    db = await createTestDatabase('http', { migrate: false });
    process.env.DATABASE_URL = db.url;
    process.env.CORS_ORIGINS = 'http://localhost:5173';
    // Imported after env is set: ConfigModule.forRoot() validates process.env at import time.
    const { AppModule } = await import('../../src/app.module');
    const { configureApp } = await import('../../src/app.setup');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await db.drop();
  });

  it('GET /api/v1/health reports the database as up', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'up' });
    expect(new Date(res.body.time).toString()).not.toBe('Invalid Date');
  });

  it('sets security headers (helmet) and CORS for allowed origins only', async () => {
    const allowed = await request(app.getHttpServer()).get('/api/v1/health').set('Origin', 'http://localhost:5173');
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const denied = await request(app.getHttpServer()).get('/api/v1/health').set('Origin', 'https://evil.example.com');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('serves the OpenAPI document with bearer auth and the health route', async () => {
    const res = await request(app.getHttpServer()).get('/api/docs-json').expect(200);
    expect(res.body.info.title).toBe('ASSET HUB API');
    expect(res.body.paths).toHaveProperty('/api/v1/health');
    expect(res.body.components.securitySchemes).toHaveProperty('bearer');
  });

  it('returns 404 for unknown routes', async () => {
    await request(app.getHttpServer()).get('/api/v1/does-not-exist').expect(404);
  });
});
