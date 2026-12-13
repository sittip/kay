// File: backend/test/integration/asset-hub-foundation.int-spec.ts
// ASSET HUB Phase 2 foundation through the real HTTP pipeline and database:
//   * RBAC catalogue: custom roles (create / use / delete), permission catalogue from the database,
//     locked system roles, foreign-key protection of grants, audit trail.
//   * Master data: products.repair_enabled - only serialized IT / electronic equipment can be enabled,
//     and repair requests for other assets are refused by the API and by the database (business rules 13/14).
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PERMISSIONS } from '../../src/common/authz/permissions';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF_BKK = 'staff.bkk@example.com';
const AUDITOR = 'store.auditor@example.com';

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('ASSET HUB foundation (RBAC catalogue, repair-enabled master data)', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const id = async (sql: string, params: unknown[] = []) => (await one<{ id: string }>(sql, params)).id;

  beforeAll(async () => {
    db = await createTestDatabase('assethub');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  describe('RBAC catalogue', () => {
    it('serves the permission catalogue from the database', async () => {
      const res = await http().get('/api/v1/roles/permissions').set(await as(ADMIN)).then(status(200));
      expect(res.body.map((p: { code: string }) => p.code)).toEqual([...PERMISSIONS]);
      expect(res.body.find((p: { code: string }) => p.code === 'stock.in.create')).toEqual({ code: 'stock.in.create', group: 'stock' });
    });

    it('lets a Super Admin create a custom role that works end to end, then delete it once unused', async () => {
      const created = await http()
        .post('/api/v1/roles')
        .set(await as(ADMIN))
        .send({ code: 'store_auditor', name: 'Store Auditor', nameTh: 'ผู้ตรวจสอบคลัง', warehouseScope: 'VIEW_ALL', permissions: ['report.read', 'inventory.read'] })
        .then(status(201));
      expect(created.body).toMatchObject({
        code: 'STORE_AUDITOR',
        isSystem: false,
        warehouseScope: 'VIEW_ALL',
        permissions: ['inventory.read', 'report.read'], // canonical order
        userCount: 0,
      });
      expect(created.headers.etag).toBeDefined();
      const roleId = created.body.id as string;

      // A user holding the custom role gets exactly its permissions and scope.
      await service.query(`INSERT INTO users(email, full_name, role_id) VALUES ($1, 'Store Auditor', $2)`, [AUDITOR, roleId]);
      const me = await http().get('/api/v1/auth/me').set(await as(AUDITOR)).then(status(200));
      expect(me.body.role.code).toBe('STORE_AUDITOR');
      expect(me.body.permissions).toEqual(['inventory.read', 'report.read']);
      await http().get('/api/v1/reports').set(await as(AUDITOR)).then(status(200));
      const denied = await http().get('/api/v1/users').set(await as(AUDITOR)).then(status(403));
      expect(denied.body.code).toBe('FORBIDDEN');
      // VIEW_ALL: sees every warehouse.
      const warehouses = await http().get('/api/v1/auth/me/warehouses').set(await as(AUDITOR)).then(status(200));
      const total = await one<{ n: number }>(`SELECT count(*)::int AS n FROM warehouses WHERE is_active`);
      expect(warehouses.body.length).toBe(total.n);

      // Editing grants takes effect on the next request.
      const etag = (await http().get(`/api/v1/roles/${roleId}`).set(await as(ADMIN)).then(status(200))).headers.etag;
      await http()
        .patch(`/api/v1/roles/${roleId}`)
        .set(await as(ADMIN))
        .set('If-Match', etag)
        .send({ permissions: ['inventory.read', 'report.read', 'user.read'], warehouseScope: 'ASSIGNED' })
        .then(status(200));
      await http().get('/api/v1/users').set(await as(AUDITOR)).then(status(200));

      // In use: cannot be deleted.
      const inUse = await http().delete(`/api/v1/roles/${roleId}`).set(await as(ADMIN)).then(status(409));
      expect(inUse.body.code).toBe('ROLE_IN_USE');

      await service.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'VIEWER') WHERE email = $1`, [AUDITOR]);
      await http().delete(`/api/v1/roles/${roleId}`).set(await as(ADMIN)).then(status(204));
      expect(await one(`SELECT count(*)::int AS n FROM role_permissions WHERE role_id = $1`, [roleId])).toEqual({ n: 0 });

      const { rows: audit } = await service.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE entity_type = 'roles' AND entity_id = $1 ORDER BY occurred_at`,
        [roleId],
      );
      expect(audit.map((a) => a.action)).toEqual(['ROLE.CREATE', 'ROLE.UPDATE', 'ROLE.DELETE']);
    });

    it('refuses duplicate codes, unknown permissions, invalid codes and callers without role.manage', async () => {
      const dup = await http()
        .post('/api/v1/roles')
        .set(await as(ADMIN))
        .send({ code: 'VIEWER', name: 'Copy', warehouseScope: 'ASSIGNED', permissions: [] })
        .then(status(409));
      expect(dup.body.code).toBe('ROLE_CODE_TAKEN');

      const unknown = await http()
        .post('/api/v1/roles')
        .set(await as(ADMIN))
        .send({ code: 'BAD_ROLE', name: 'Bad', warehouseScope: 'ASSIGNED', permissions: ['stock.teleport'] })
        .then(status(400));
      expect(unknown.body.code).toBe('VALIDATION_ERROR');

      await http()
        .post('/api/v1/roles')
        .set(await as(ADMIN))
        .send({ code: '1-bad code', name: 'Bad', warehouseScope: 'ASSIGNED', permissions: [] })
        .then(status(400));
      await http()
        .post('/api/v1/roles')
        .set(await as(ADMIN))
        .send({ code: 'NO_SCOPE', name: 'Bad', warehouseScope: 'EVERYTHING', permissions: [] })
        .then(status(400));

      // Inventory Admin has no role.manage.
      const forbidden = await http()
        .post('/api/v1/roles')
        .set(await as(INV_ADMIN))
        .send({ code: 'SNEAKY', name: 'Sneaky', warehouseScope: 'ALL', permissions: ['user.manage'] })
        .then(status(403));
      expect(forbidden.body.code).toBe('FORBIDDEN');
      expect(await one(`SELECT count(*)::int AS n FROM roles WHERE code IN ('BAD_ROLE', 'NO_SCOPE', 'SNEAKY')`)).toEqual({ n: 0 });
    });

    it('keeps system roles: no delete, no scope change', async () => {
      const viewer = await id(`SELECT id FROM roles WHERE code = 'VIEWER'`);
      const del = await http().delete(`/api/v1/roles/${viewer}`).set(await as(ADMIN)).then(status(409));
      expect(del.body.code).toBe('SYSTEM_ROLE_LOCKED');
      const scope = await http().patch(`/api/v1/roles/${viewer}`).set(await as(ADMIN)).send({ warehouseScope: 'ALL' }).then(status(409));
      expect(scope.body.code).toBe('SYSTEM_ROLE_LOCKED');
      expect(await one(`SELECT warehouse_scope FROM roles WHERE id = $1`, [viewer])).toEqual({ warehouse_scope: 'VIEW_ALL' });
    });

    it('refuses an unknown permission code in the database itself (foreign key)', async () => {
      await expect(
        service.query(`INSERT INTO role_permissions(role_id, permission_code) SELECT id, 'stock.teleport' FROM roles WHERE code = 'EMPLOYEE'`),
      ).rejects.toMatchObject({ code: '23503' });
    });
  });

  describe('audit log viewer and system settings', () => {
    it('lists the audit trail newest first with filters, for audit.read only', async () => {
      const page = await http().get('/api/v1/audit-logs?pageSize=5').set(await as(ADMIN)).then(status(200));
      expect(page.body.meta).toMatchObject({ page: 1, pageSize: 5 });
      expect(page.body.data.length).toBeLessThanOrEqual(5);
      const times = page.body.data.map((r: { occurredAt: string }) => r.occurredAt);
      expect([...times].sort().reverse()).toEqual(times);

      // ROLE.* events from the RBAC tests above, filtered by prefix and entity.
      const roles = await http().get('/api/v1/audit-logs?action=ROLE.&entityType=roles&pageSize=100').set(await as(ADMIN)).then(status(200));
      expect(roles.body.data.length).toBeGreaterThanOrEqual(3);
      expect(roles.body.data.every((r: { action: string }) => r.action.startsWith('ROLE.'))).toBe(true);
      expect(roles.body.data[0]).toMatchObject({ actorEmail: ADMIN, actorName: expect.any(String), entityType: 'roles' });

      const today = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 10);
      const ranged = await http().get(`/api/v1/audit-logs?from=${today}&to=${today}&action=ROLE.CREATE`).set(await as(ADMIN)).then(status(200));
      expect(ranged.body.meta.total).toBeGreaterThanOrEqual(1);
      await http().get('/api/v1/audit-logs?from=2026-12-31&to=2026-01-01').set(await as(ADMIN)).then(status(400));
      await http().get("/api/v1/audit-logs?action=x';drop").set(await as(ADMIN)).then(status(400));

      const facets = await http().get('/api/v1/audit-logs/facets').set(await as(ADMIN)).then(status(200));
      expect(facets.body.actions).toContain('ROLE.CREATE');

      // INVENTORY_ADMIN holds audit.read; staff and employees do not.
      await http().get('/api/v1/audit-logs').set(await as(INV_ADMIN)).then(status(200));
      await http().get('/api/v1/audit-logs').set(await as(STAFF_BKK)).then(status(403));
      await http().get('/api/v1/audit-logs').set(await as('somchai@example.com')).then(status(403));
    });

    it('edits a setting with validation, optimistic locking and an audit entry; Super Admin only', async () => {
      const list = await http().get('/api/v1/settings').set(await as(ADMIN)).then(status(200));
      const backdate = list.body.find((s: { key: string }) => s.key === 'stock.allow_backdate_days');
      expect(backdate).toMatchObject({ value: 7, valueType: 'NUMBER', editable: true });

      const bad = await http().patch('/api/v1/settings/stock.allow_backdate_days').set(await as(ADMIN)).send({ value: 999 }).then(status(400));
      expect(bad.body.code).toBe('VALIDATION_ERROR');
      await http().patch('/api/v1/settings/stock.allow_backdate_days').set(await as(ADMIN)).send({ value: '14' }).then(status(400));
      await http().patch('/api/v1/settings/stock.allow_backdate_days').set(await as(ADMIN)).send({}).then(status(400));
      await http().patch('/api/v1/settings/no.such_key').set(await as(ADMIN)).send({ value: 1 }).then(status(404));

      const ok = await http()
        .patch('/api/v1/settings/stock.allow_backdate_days')
        .set(await as(ADMIN))
        .set('If-Match', `"${backdate.version}"`)
        .send({ value: 14 })
        .then(status(200));
      expect(ok.body).toMatchObject({ value: 14, updatedByName: expect.any(String) });
      const stale = await http()
        .patch('/api/v1/settings/stock.allow_backdate_days')
        .set(await as(ADMIN))
        .set('If-Match', `"${backdate.version}"`)
        .send({ value: 3 })
        .then(status(412));
      expect(stale.body.code).toBe('PRECONDITION_FAILED');
      expect(await one(`SELECT value FROM system_settings WHERE key = 'stock.allow_backdate_days'`)).toEqual({ value: 14 });
      const audit = await one<{ old_values: unknown; new_values: unknown }>(
        `SELECT old_values, new_values FROM audit_logs WHERE action = 'SETTING.UPDATE' ORDER BY occurred_at DESC LIMIT 1`,
      );
      expect(audit).toEqual({
        old_values: { key: 'stock.allow_backdate_days', value: 7 },
        new_values: { key: 'stock.allow_backdate_days', value: 14 },
      });

      // settings.manage is Super Admin only.
      await http().get('/api/v1/settings').set(await as(INV_ADMIN)).then(status(403));
      await http().patch('/api/v1/settings/stock.allow_backdate_days').set(await as(INV_ADMIN)).send({ value: 1 }).then(status(403));
      await http().patch('/api/v1/settings/stock.allow_backdate_days').set(await as(ADMIN)).send({ value: 7 }).then(status(200));
    });
  });

  describe('repair-enabled products (business rules 13/14)', () => {
    let hq: string;
    let slot: string;
    let toolCategory: string;
    let itCategory: string;
    let unit: string;

    const createProduct = async (body: Record<string, unknown>) =>
      http()
        .post('/api/v1/products')
        .set(await as(ADMIN))
        .send({ sku: `T-${randomUUID().slice(0, 8)}`, name: 'Test product', unitId: unit, trackingType: 'SERIALIZED', isAsset: true, ...body });

    const receiveOne = async (productId: string): Promise<string> => {
      const res = await http()
        .post('/api/v1/stock-in')
        .set(await as(ADMIN))
        .set('Idempotency-Key', randomUUID())
        .send({ warehouseId: hq, lines: [{ productId, toLocationId: slot, quantity: '1', serialNumbers: [`SN-${randomUUID().slice(0, 10)}`] }] })
        .then(status(201));
      return res.body.items[0].assetId as string;
    };

    beforeAll(async () => {
      hq = await id(`SELECT id FROM warehouses WHERE code = 'WH-BKK-HQ'`);
      slot = await id(
        `SELECT l.id FROM warehouse_locations l
          WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL
            AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
          ORDER BY l.full_code LIMIT 1`,
        [hq],
      );
      toolCategory = await id(`SELECT id FROM categories WHERE code = 'TL-PWR'`);
      itCategory = await id(`SELECT id FROM categories WHERE code = 'IT-NB'`);
      unit = await id(`SELECT id FROM units WHERE code = 'UNIT'`);
    });

    it('seeds serialized IT equipment as repair-enabled and nothing else', async () => {
      const { rows } = await service.query<{ n: number; wrong: number }>(
        `SELECT count(*) FILTER (WHERE repair_enabled)::int AS n,
                count(*) FILTER (WHERE repair_enabled <> (tracking_type = 'SERIALIZED' AND item_type = 'IT_EQUIPMENT'))::int AS wrong
           FROM products`,
      );
      expect(rows[0].n).toBeGreaterThan(0);
      expect(rows[0].wrong).toBe(0);
    });

    it('allows repairEnabled only on serialized IT / electronic equipment', async () => {
      const tool = await createProduct({ categoryId: toolCategory, repairEnabled: true }).then(status(400));
      expect(tool.body.details).toEqual([{ field: 'repairEnabled', messages: [expect.stringContaining('SERIALIZED IT or electronic')] }]);

      const quantity = await createProduct({ categoryId: itCategory, trackingType: 'QUANTITY', isAsset: false, unitId: unit, repairEnabled: true }).then(status(400));
      expect(quantity.body.details[0].field).toBe('repairEnabled');

      const it = await createProduct({ categoryId: itCategory, repairEnabled: true }).then(status(201));
      expect(it.body.repairEnabled).toBe(true);

      // The database refuses it too, whatever the API does.
      await expect(
        service.query(`UPDATE products SET repair_enabled = true WHERE category_id = $1`, [toolCategory]),
      ).rejects.toMatchObject({ code: '23514', constraint: 'chk_products_repair_enabled' });
    });

    it('refuses repair requests for assets whose product is not repair-enabled (API and trigger)', async () => {
      const tool = await createProduct({ categoryId: toolCategory }).then(status(201));
      expect(tool.body.repairEnabled).toBe(false);
      const asset = await receiveOne(tool.body.id);

      const refused = await http()
        .post('/api/v1/repairs')
        .set(await as(STAFF_BKK))
        .send({ assetId: asset, problemType: 'HARDWARE_FAILURE', problemDetail: 'มอเตอร์ไม่หมุน' })
        .then(status(422));
      expect(refused.body.code).toBe('REPAIR_NOT_ENABLED');
      expect(await one(`SELECT status FROM assets WHERE id = $1`, [asset])).toEqual({ status: 'IN_STOCK' });

      const reporter = await id(`SELECT id FROM users WHERE email = $1`, [STAFF_BKK]);
      await expect(
        service.query(
          `INSERT INTO repair_requests(repair_no, asset_id, reporter_id, problem_detail, asset_status_before, due_at)
           VALUES ('REP-TEST-1', $1, $2, 'x', 'IN_STOCK', now())`,
          [asset, reporter],
        ),
      ).rejects.toMatchObject({ code: '23514', hint: 'REPAIR_NOT_ENABLED' });

      // Switching repair on for an electronic product makes its assets reportable.
      const it = await createProduct({ categoryId: itCategory }).then(status(201));
      const itAsset = await receiveOne(it.body.id);
      await http()
        .post('/api/v1/repairs')
        .set(await as(STAFF_BKK))
        .send({ assetId: itAsset, problemType: 'HARDWARE_FAILURE', problemDetail: 'เปิดไม่ติด' })
        .then(status(422));
      await http().patch(`/api/v1/products/${it.body.id}`).set(await as(ADMIN)).send({ repairEnabled: true }).then(status(200));
      await http()
        .post('/api/v1/repairs')
        .set(await as(STAFF_BKK))
        .send({ assetId: itAsset, problemType: 'HARDWARE_FAILURE', problemDetail: 'เปิดไม่ติด' })
        .then(status(201));
    });

    it('offers the new item types for categories', async () => {
      const res = await http()
        .post('/api/v1/categories')
        .set(await as(ADMIN))
        .send({ code: 'EL-AV', name: 'Audio / Video', nameTh: 'อุปกรณ์ภาพและเสียง', itemType: 'ELECTRONIC_EQUIPMENT' })
        .then(status(201));
      expect(res.body.itemType).toBe('ELECTRONIC_EQUIPMENT');
      await http()
        .post('/api/v1/categories')
        .set(await as(ADMIN))
        .send({ code: 'GA-FUR', name: 'Furniture', nameTh: 'เฟอร์นิเจอร์', itemType: 'GENERAL_ASSET' })
        .then(status(201));
    });
  });

  describe('history cannot be deleted (business rule 18)', () => {
    const HISTORY = ['repair_requests', 'repair_logs', 'repair_log_parts', 'repair_status_history', 'asset_assignments', 'stock_adjustments', 'stock_counts'];

    it('refuses TRUNCATE of every history table', async () => {
      for (const table of HISTORY) {
        await expect(service.query(`TRUNCATE ${table} CASCADE`)).rejects.toMatchObject({ code: '23001', hint: 'HISTORY_IMMUTABLE' });
      }
    });

    it('refuses deleting existing repair, status and assignment rows, and changes nothing', async () => {
      // Rows created by the seed (issued assets) and by the repair test above.
      for (const table of ['repair_requests', 'repair_status_history', 'asset_assignments']) {
        const before = Number((await one<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).n);
        expect(before).toBeGreaterThan(0);
        await expect(service.query(`DELETE FROM ${table}`)).rejects.toMatchObject({ code: '23001', hint: 'HISTORY_IMMUTABLE' });
        expect(Number((await one<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).n)).toBe(before);
      }
    });
  });

  describe('asset identity (business rule 3)', () => {
    it('refuses a duplicate asset code, whatever its letter case', async () => {
      const existing = await one<{ asset_code: string; product_id: string; warehouse_id: string; location_id: string }>(
        `SELECT asset_code, product_id, warehouse_id, location_id FROM assets WHERE location_id IS NOT NULL LIMIT 1`,
      );
      await expect(
        service.query(
          `INSERT INTO assets(asset_code, product_id, serial_number, qr_code, warehouse_id, location_id)
           VALUES (lower($1), $2, $3, $4, $5, $6)`,
          [existing.asset_code, existing.product_id, `SN-${randomUUID()}`, `AST:${randomUUID()}`, existing.warehouse_id, existing.location_id],
        ),
      ).rejects.toMatchObject({ code: '23505', constraint: 'assets_asset_code_key' });
    });
  });
});
