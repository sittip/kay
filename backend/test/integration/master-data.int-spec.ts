// File: backend/test/integration/master-data.int-spec.ts
// Departments, categories, units and suppliers through the real HTTP pipeline (Phase 4).
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF = 'staff.bkk@example.com';
const EMPLOYEE = 'somchai@example.com';

describe('HTTP: master data', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const idOf = async (table: 'categories' | 'units' | 'suppliers' | 'departments', code: string) =>
    (await one<{ id: string }>(`SELECT id FROM ${table} WHERE code = $1`, [code])).id;
  const auditCount = async (action: string, entityId: string) =>
    (await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = $1 AND entity_id = $2`, [action, entityId])).n;

  beforeAll(async () => {
    db = await createTestDatabase('master');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  describe('RBAC', () => {
    it('lets every role read master data but only admins change it', async () => {
      for (const email of [EMPLOYEE, STAFF]) {
        await http().get('/api/v1/units').set(await as(email)).expect(200);
        await http().get('/api/v1/categories/tree').set(await as(email)).expect(200);
        await http().get('/api/v1/suppliers').set(await as(email)).expect(200);
        const res = await http().post('/api/v1/units').set(await as(email)).send({ code: 'NOPE', name: 'Nope' }).expect(403);
        expect(res.body).toMatchObject({ code: 'FORBIDDEN', details: { required: ['master.manage'] } });
      }
      await http().post('/api/v1/units').set(await as(INV_ADMIN)).send({ code: 'KG', name: 'Kilogram', nameTh: 'กิโลกรัม', allowDecimal: true }).expect(201);
    });
  });

  describe('units', () => {
    it('creates with normalised code, rejects duplicates (case-insensitive) and bad codes', async () => {
      const created = await http().post('/api/v1/units').set(await as(ADMIN)).send({ code: ' dz ', name: 'Dozen', nameTh: '' }).expect(201);
      expect(created.body).toMatchObject({ code: 'DZ', name: 'Dozen', nameTh: null, allowDecimal: false, isActive: true, productCount: 0 });
      expect(created.headers.etag).toBe(`"${created.body.version}"`);
      expect(await auditCount('UNIT.CREATE', created.body.id)).toBe(1);

      const dup = await http().post('/api/v1/units').set(await as(ADMIN)).send({ code: 'Dz', name: 'Again' }).expect(409);
      expect(dup.body.code).toBe('DUPLICATE_CODE');
      const bad = await http().post('/api/v1/units').set(await as(ADMIN)).send({ code: 'A B', name: 'x' }).expect(400);
      expect(bad.body.details[0].field).toBe('code');
    });

    it('updates with If-Match (412 when stale) and lists inactive only on request', async () => {
      const id = await idOf('units', 'DZ');
      const current = await http().get(`/api/v1/units/${id}`).set(await as(ADMIN)).expect(200);
      const updated = await http()
        .patch(`/api/v1/units/${id}`)
        .set(await as(ADMIN))
        .set('If-Match', current.headers.etag)
        .send({ nameTh: 'โหล' })
        .expect(200);
      expect(updated.body.nameTh).toBe('โหล');
      const stale = await http().patch(`/api/v1/units/${id}`).set(await as(ADMIN)).set('If-Match', current.headers.etag).send({ name: 'X' }).expect(412);
      expect(stale.body.code).toBe('PRECONDITION_FAILED');

      await http().patch(`/api/v1/units/${id}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      const active = await http().get('/api/v1/units').set(await as(ADMIN)).expect(200);
      expect(active.body.map((u: { code: string }) => u.code)).not.toContain('DZ');
      const all = await http().get('/api/v1/units?includeInactive=true').set(await as(ADMIN)).expect(200);
      expect(all.body.map((u: { code: string }) => u.code)).toContain('DZ');
      expect(await auditCount('UNIT.DEACTIVATE', id)).toBe(1);
    });

    it('refuses to deactivate a unit used by active products, and to drop decimals while fractions exist', async () => {
      const pcs = await idOf('units', 'PCS');
      const res = await http().patch(`/api/v1/units/${pcs}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(409);
      expect(res.body).toMatchObject({ code: 'IN_USE', details: { reason: 'ACTIVE_PRODUCTS' } });

      const metre = await idOf('units', 'M');
      await service.query(`UPDATE products SET min_stock = 12.5 WHERE sku = 'SP-LAN-C6'`);
      const frac = await http().patch(`/api/v1/units/${metre}`).set(await as(ADMIN)).send({ allowDecimal: false }).expect(409);
      expect(frac.body.details.reason).toBe('FRACTIONAL_QUANTITIES');
    });
  });

  describe('categories', () => {
    it('returns a tree whose sub-categories share the root item type', async () => {
      const res = await http().get('/api/v1/categories/tree').set(await as(EMPLOYEE)).expect(200);
      const it = res.body.find((c: { code: string }) => c.code === 'IT');
      expect(it.children.map((c: { code: string }) => c.code)).toEqual(['IT-ACC', 'IT-MON', 'IT-NB', 'IT-NET', 'IT-PRN']);
      expect(it.children.every((c: { itemType: string }) => c.itemType === 'IT_EQUIPMENT')).toBe(true);
      const filtered = await http().get('/api/v1/categories?itemType=CONSUMABLE').set(await as(EMPLOYEE)).expect(200);
      expect(filtered.body.map((c: { code: string }) => c.code)).toEqual(['CS', 'CS-GEN', 'CS-INK']);
    });

    it('inherits the item type from the parent and rejects a mismatch', async () => {
      const parentId = await idOf('categories', 'IT');
      const child = await http().post('/api/v1/categories').set(await as(ADMIN)).send({ code: 'IT-TAB', name: 'Tablets', parentId }).expect(201);
      expect(child.body).toMatchObject({ itemType: 'IT_EQUIPMENT', parentCode: 'IT' });
      const mismatch = await http()
        .post('/api/v1/categories')
        .set(await as(ADMIN))
        .send({ code: 'IT-X', name: 'Wrong', parentId, itemType: 'CONSUMABLE' })
        .expect(409);
      expect(mismatch.body.code).toBe('CATEGORY_ITEM_TYPE_MISMATCH');
      const root = await http().post('/api/v1/categories').set(await as(ADMIN)).send({ code: 'MISC', name: 'Misc' }).expect(400);
      expect(root.body.details[0].field).toBe('itemType');
    });

    it('rejects cycles, also when two moves race (database trigger)', async () => {
      const tab = await idOf('categories', 'IT-TAB');
      const sub = await http().post('/api/v1/categories').set(await as(ADMIN)).send({ code: 'IT-TAB-AND', name: 'Android', parentId: tab }).expect(201);
      const it = await idOf('categories', 'IT');
      const self = await http().patch(`/api/v1/categories/${tab}`).set(await as(ADMIN)).send({ parentId: tab }).expect(409);
      expect(self.body.code).toBe('CATEGORY_CYCLE');
      const cycle = await http().patch(`/api/v1/categories/${it}`).set(await as(ADMIN)).send({ parentId: sub.body.id }).expect(409);
      expect(cycle.body.code).toBe('CATEGORY_CYCLE');

      // A and B under the same root; concurrently move A under B and B under A: one must fail.
      const a = await http().post('/api/v1/categories').set(await as(ADMIN)).send({ code: 'RACE-A', name: 'A', itemType: 'TOOL_EQUIPMENT' }).expect(201);
      const b = await http().post('/api/v1/categories').set(await as(ADMIN)).send({ code: 'RACE-B', name: 'B', itemType: 'TOOL_EQUIPMENT' }).expect(201);
      const results = await Promise.all([
        http().patch(`/api/v1/categories/${a.body.id}`).set(await as(ADMIN)).send({ parentId: b.body.id }),
        http().patch(`/api/v1/categories/${b.body.id}`).set(await as(ADMIN)).send({ parentId: a.body.id }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toBe('CATEGORY_CYCLE');
    });

    it('locks the item type once products exist and syncs product item types through the trigger', async () => {
      const nb = await idOf('categories', 'IT-NB');
      const locked = await http().patch(`/api/v1/categories/${nb}`).set(await as(ADMIN)).send({ itemType: 'TOOL_EQUIPMENT' }).expect(409);
      expect(locked.body).toMatchObject({ code: 'IN_USE', details: { reason: 'HAS_PRODUCTS' } });
      // Even a direct write cannot make products.item_type disagree with the category.
      await service.query(`UPDATE products SET item_type = 'CONSUMABLE' WHERE sku = 'NB-DELL-5440'`);
      expect((await one<{ item_type: string }>(`SELECT item_type FROM products WHERE sku = 'NB-DELL-5440'`)).item_type).toBe('IT_EQUIPMENT');
    });

    it('blocks deactivation while active children or products exist, and activation under an inactive parent', async () => {
      const it = await idOf('categories', 'IT');
      expect((await http().patch(`/api/v1/categories/${it}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(409)).body.details.reason).toBe(
        'ACTIVE_CHILDREN',
      );
      const nb = await idOf('categories', 'IT-NB');
      expect((await http().patch(`/api/v1/categories/${nb}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(409)).body.details.reason).toBe(
        'ACTIVE_PRODUCTS',
      );
      const andr = await idOf('categories', 'IT-TAB-AND');
      const tab = await idOf('categories', 'IT-TAB');
      await http().patch(`/api/v1/categories/${andr}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      await http().patch(`/api/v1/categories/${tab}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      const res = await http().patch(`/api/v1/categories/${andr}/status`).set(await as(ADMIN)).send({ isActive: true }).expect(422);
      expect(res.body).toMatchObject({ code: 'INACTIVE_REFERENCE', details: [{ field: 'parentId' }] });
    });
  });

  describe('suppliers', () => {
    it('paginates, searches and sorts', async () => {
      const page = await http().get('/api/v1/suppliers?pageSize=2&sort=code:desc').set(await as(STAFF)).expect(200);
      expect(page.body.meta).toMatchObject({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
      expect(page.body.data.map((s: { code: string }) => s.code)).toEqual(['SUP-TLS', 'SUP-PRT']);
      const found = await http().get('/api/v1/suppliers?search=netlink').set(await as(STAFF)).expect(200);
      expect(found.body.data.map((s: { code: string }) => s.code)).toEqual(['SUP-NET']);
      expect(found.body.data[0].productCount).toBeGreaterThan(0);
    });

    it('creates, validates, updates and deactivates', async () => {
      const bad = await http().post('/api/v1/suppliers').set(await as(ADMIN)).send({ code: 'SUP-NEW', name: 'New', email: 'not-mail', phone: 'abc' }).expect(400);
      expect(bad.body.details.map((d: { field: string }) => d.field).sort()).toEqual(['email', 'phone']);
      const created = await http()
        .post('/api/v1/suppliers')
        .set(await as(ADMIN))
        .send({ code: 'sup-new', name: 'New Supplier', email: ' Sales@New.Example.com ', taxId: '0105500000099' })
        .expect(201);
      expect(created.body).toMatchObject({ code: 'SUP-NEW', email: 'sales@new.example.com', isActive: true });
      const updated = await http()
        .patch(`/api/v1/suppliers/${created.body.id}`)
        .set(await as(ADMIN))
        .set('If-Match', created.headers.etag)
        .send({ contactName: 'Khun A', email: '' })
        .expect(200);
      expect(updated.body).toMatchObject({ contactName: 'Khun A', email: null });
      const row = await one<{ updated_by: string }>(`SELECT updated_by FROM suppliers WHERE id = $1`, [created.body.id]);
      expect(row.updated_by).toBeTruthy();
      await http().patch(`/api/v1/suppliers/${created.body.id}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      const inactive = await http().get('/api/v1/suppliers?isActive=false').set(await as(ADMIN)).expect(200);
      expect(inactive.body.data.map((s: { code: string }) => s.code)).toEqual(['SUP-NEW']);
    });
  });

  describe('departments', () => {
    it('keeps GET /departments compatible (array, active only) and supports CRUD with cycle checks', async () => {
      const list = await http().get('/api/v1/departments').set(await as(EMPLOYEE)).expect(200);
      expect(Array.isArray(list.body)).toBe(true);
      expect(list.body.find((d: { code: string }) => d.code === 'IT').userCount).toBeGreaterThan(0);

      const parentId = await idOf('departments', 'IT');
      const child = await http().post('/api/v1/departments').set(await as(ADMIN)).send({ code: 'IT-SEC', name: 'IT Security', parentId }).expect(201);
      expect(child.body).toMatchObject({ parentCode: 'IT', userCount: 0 });
      const cycle = await http().patch(`/api/v1/departments/${parentId}`).set(await as(ADMIN)).send({ parentId: child.body.id }).expect(409);
      expect(cycle.body.code).toBe('DEPARTMENT_CYCLE');

      const busy = await http().patch(`/api/v1/departments/${parentId}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(409);
      expect(busy.body.details.reason).toBe('ACTIVE_CHILDREN');
      await http().patch(`/api/v1/departments/${child.body.id}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      const users = await http().patch(`/api/v1/departments/${parentId}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(409);
      expect(users.body.details.reason).toBe('ACTIVE_USERS');
    });

    it('returns messages in English on request', async () => {
      const res = await http().post('/api/v1/departments').set(await as(ADMIN)).set('Accept-Language', 'en').send({ code: 'IT', name: 'Dup' }).expect(409);
      expect(res.body).toMatchObject({ code: 'DUPLICATE_CODE', message: 'This code is already in use' });
    });
  });
});
