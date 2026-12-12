// File: backend/test/integration/security.int-spec.ts
// Phase 10 security checks against the real HTTP pipeline (OWASP Top 10 items that can be asserted):
// every operation in the OpenAPI document refuses anonymous and forged tokens, sort/search input cannot
// reach SQL, unknown body fields are refused, the body size is capped, responses carry security headers,
// and Swagger can be switched off.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { SignJWT } from 'jose';
import request from 'supertest';
import { buildOpenApiDocument } from '../../src/app.setup';
import { DatabaseService } from '../../src/database/database.service';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory, signTestToken, TEST_SUPABASE_URL } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const PUBLIC = new Set(['GET /api/v1/health', 'GET /api/v1/health/live']);
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

describe('HTTP: security', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const token = createTokenFactory();
  let operations: { method: (typeof METHODS)[number]; path: string }[];

  beforeAll(async () => {
    db = await createTestDatabase('security');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { SWAGGER_ENABLED: 'false', BODY_LIMIT: '64kb' });
    const document = buildOpenApiDocument(app);
    operations = Object.entries(document.paths).flatMap(([path, item]) =>
      METHODS.filter((m) => (item as Record<string, unknown>)[m]).map((method) => ({
        method,
        // Path parameters get well-formed values so the request reaches authentication, not routing.
        path: path.replace(/\{key\}/g, 'stock-balance').replace(/\{[^}]+\}/g, randomUUID()),
      })),
    );
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  const http = () => request(app.getHttpServer());
  const call = (method: (typeof METHODS)[number], path: string) => http()[method](path);

  it('every non-public operation in the OpenAPI document refuses an anonymous request (401)', async () => {
    expect(operations.length).toBeGreaterThan(80);
    const failures: string[] = [];
    for (const { method, path } of operations) {
      const key = `${method.toUpperCase()} ${path}`;
      if (PUBLIC.has(key)) continue;
      const res = await call(method, path);
      if (res.status !== 401) failures.push(`${key} -> ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses forged, expired, unsigned and wrong-audience tokens', async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url');
    const unsigned = `${header({ alg: 'none', typ: 'JWT' })}.${header({ sub: randomUUID(), email: 'admin@example.com', aud: 'authenticated', iss: `${TEST_SUPABASE_URL}/auth/v1`, exp: now + 300 })}.`;
    const forged = [
      await signTestToken({ email: 'admin@example.com', secret: 'another-secret-that-is-long-enough-0123456789' }),
      await signTestToken({ email: 'admin@example.com', expiresIn: -60 }),
      await signTestToken({ email: 'admin@example.com', audience: 'anon' }),
      await signTestToken({ email: 'admin@example.com', issuer: 'https://evil.example.com/auth/v1' }),
      // HS512 with the right secret: only HS256 is accepted for symmetric keys.
      await new SignJWT({ email: 'admin@example.com', role: 'authenticated' })
        .setProtectedHeader({ alg: 'HS512' })
        .setSubject(randomUUID())
        .setAudience('authenticated')
        .setIssuer(`${TEST_SUPABASE_URL}/auth/v1`)
        .setExpirationTime(now + 300)
        .sign(new TextEncoder().encode('iams-integration-test-secret-0123456789abcdef')),
      unsigned,
      'not-a-jwt',
    ];
    for (const t of forged) {
      const res = await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`);
      expect(res.status).toBe(401);
    }
  });

  it('keeps sort and search input out of SQL', async () => {
    const admin = await token('admin@example.com');
    const bad = await http().get('/api/v1/products').query({ sort: 'sku;DROP TABLE products--' }).set('Authorization', `Bearer ${admin}`);
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('VALIDATION_ERROR');

    for (const search of ["' OR 1=1 --", '_', '\\', "'); DELETE FROM products; --"]) {
      const res = await http().get('/api/v1/products').query({ search }).set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.meta.total).toBe(0);
    }
    // LIKE wildcards are matched literally: only the product named "… 70% …" contains a percent sign.
    const percent = await http().get('/api/v1/products').query({ search: '%' }).set('Authorization', `Bearer ${admin}`);
    expect(percent.body.data.map((p: { sku: string }) => p.sku)).toEqual(['CS-ALCOHOL']);
    const { rows } = await service.query<{ n: number }>('SELECT count(*)::int AS n FROM products');
    expect(rows[0].n).toBe(30);
  });

  it('keeps report sort and filter input out of SQL (V3 reports)', async () => {
    const admin = await token('admin@example.com');
    for (const sort of ['sku;DROP TABLE products--', 'sku desc', '-', "sku' OR '1'='1", 'r.sku']) {
      const bad = await http().get('/api/v1/reports/stock-balance').query({ sort }).set('Authorization', `Bearer ${admin}`);
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    }
    // A well-formed name that is not a column of the report falls back to the default order.
    const unknown = await http().get('/api/v1/reports/stock-balance').query({ sort: 'password_hash' }).set('Authorization', `Bearer ${admin}`);
    expect(unknown.status).toBe(200);
    const bad = await http().get('/api/v1/reports/repair-requests').query({ repairStatus: "OPEN' OR 1=1--" }).set('Authorization', `Bearer ${admin}`);
    expect(bad.status).toBe(400);
    const { rows } = await service.query<{ n: number }>('SELECT count(*)::int AS n FROM products');
    expect(rows[0].n).toBe(30);
  });

  it('refuses unknown body fields (no mass assignment)', async () => {
    const admin = await token('admin@example.com');
    const res = await http()
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${admin}`)
      .send({ code: 'SEC', name: 'Security', nameTh: 'ทดสอบ', id: randomUUID(), createdBy: randomUUID() });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('enforces role and warehouse boundaries (no IDOR)', async () => {
    const employee = await token('somchai@example.com');
    await http().get('/api/v1/users').set('Authorization', `Bearer ${employee}`).expect(403);
    await http().get('/api/v1/reports/stock-summary').set('Authorization', `Bearer ${employee}`).expect(403);

    const viewer = await token('viewer@example.com');
    await http().get('/api/v1/reports/stock-balance/export').query({ format: 'xlsx' }).set('Authorization', `Bearer ${viewer}`).expect(403);

    // Branch staff (Chiang Mai only) cannot open a Bangkok document by id.
    const { rows } = await service.query<{ id: string }>(
      `SELECT t.id FROM stock_transactions t JOIN warehouses w ON w.id = t.warehouse_id WHERE w.code = 'WH-BKK-HQ' LIMIT 1`,
    );
    const cnx = await token('staff.cnx@example.com');
    const res = await http().get(`/api/v1/stock-transactions/${rows[0].id}`).set('Authorization', `Bearer ${cnx}`);
    expect([403, 404]).toContain(res.status);
  });

  it('caps the request body size (413)', async () => {
    const admin = await token('admin@example.com');
    const res = await http()
      .post('/api/v1/units')
      .set('Authorization', `Bearer ${admin}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ code: 'BIG', name: 'x'.repeat(100 * 1024), nameTh: 'x' }));
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ statusCode: 413 });
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.js|node_modules/);
  });

  it('sends security headers and no framework fingerprint', async () => {
    const res = await http().get('/api/v1/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
  });

  it('replaces a malformed X-Request-Id instead of echoing it', async () => {
    const res = await http().get('/api/v1/health').set('X-Request-Id', '<script>alert(1)</script>');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('can switch Swagger off (the default in production)', async () => {
    await http().get('/api/docs-json').expect(404);
    await http().get('/api/docs').expect(404);
  });

  it('answers liveness without the database', async () => {
    await http().get('/api/v1/health/live').expect(200, { status: 'ok' });
  });
});
