// File: backend/test/integration/assets.int-spec.ts
// Asset management through the real HTTP pipeline: list / stats / lookup / detail scoping
// (asset.read vs asset.read.own), editing with If-Match, repairs (send / complete / cancel),
// manual status changes, disposal (ADJUSTMENT OUT, idempotent), every state-machine transition
// against the database trigger, and races: concurrent issue of one asset, issue vs repair vs
// dispose, concurrent completion of one repair. Stock invariants are checked after every test.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ASSET_STATUSES, canTransition, type AssetStatus } from '../../src/modules/assets/asset-rules';
import { DatabaseService, TxClient } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF_BKK = 'staff.bkk@example.com';
const STAFF_CNX = 'staff.cnx@example.com';
const VIEWER = 'viewer@example.com';
const EMPLOYEE = 'somchai@example.com';

type Body = Record<string, unknown>;

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('HTTP: asset management', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;

  let hq: string;
  let slot: string;
  let notebook: string;
  let employees: string[];
  let somchai: string;
  let supplier: string;

  const assetRow = (id: string) =>
    one<{ status: AssetStatus; condition: string; location_id: string | null; current_holder_id: string | null; version: string }>(
      'SELECT status, condition, location_id, current_holder_id, version::text AS version FROM assets WHERE id = $1',
      [id],
    );
  const balanceQty = async () =>
    (await one<{ q: string } | undefined>(`SELECT trim_scale(quantity)::text AS q FROM stock_balances WHERE product_id = $1 AND location_id = $2`, [notebook, slot]))?.q ?? '0';

  /** Receives `n` new notebooks into the test slot and returns their asset ids. */
  const receive = async (n: number): Promise<string[]> => {
    const serials = Array.from({ length: n }, () => `SN-${randomUUID().slice(0, 12)}`);
    const res = await http()
      .post('/api/v1/stock-in')
      .set(await as(ADMIN))
      .set('Idempotency-Key', randomUUID())
      .send({ warehouseId: hq, lines: [{ productId: notebook, toLocationId: slot, quantity: String(n), unitCost: '30000', serialNumbers: serials }] })
      .then(status(201));
    return (res.body.items as { assetId: string }[]).map((i) => i.assetId);
  };
  const issue = async (assetId: string, requesterId: string, email = ADMIN, key = randomUUID()) =>
    http()
      .post('/api/v1/stock-out')
      .set(await as(email))
      .set('Idempotency-Key', key)
      .send({ warehouseId: hq, requesterId, purpose: 'ใช้งาน', lines: [{ productId: notebook, assetId }] });
  const sendRepair = async (assetId: string, email = ADMIN, body: Body = { problem: 'เปิดไม่ติด' }) =>
    http().post(`/api/v1/assets/${assetId}/repairs`).set(await as(email)).send(body);
  const completeRepair = async (repairId: string, body: Body, email = ADMIN) =>
    http().patch(`/api/v1/repairs/${repairId}/complete`).set(await as(email)).send(body);
  const changeStatus = async (assetId: string, body: Body, email = ADMIN) =>
    http().post(`/api/v1/assets/${assetId}/status`).set(await as(email)).send(body);
  const dispose = async (assetId: string, body: Body, email = ADMIN, key = randomUUID()) =>
    http().post(`/api/v1/assets/${assetId}/dispose`).set(await as(email)).set('Idempotency-Key', key).send(body);

  beforeAll(async () => {
    db = await createTestDatabase('assets');
    service = createDatabaseService(db.url, 10);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { DATABASE_POOL_MAX: '30' });

    hq = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-HQ'`)).id;
    slot = (
      await one<{ id: string }>(
        `SELECT l.id FROM warehouse_locations l
          WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL
            AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
          ORDER BY l.full_code LIMIT 1`,
        [hq],
      )
    ).id;
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    const { rows } = await service.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'EMPLOYEE' AND u.is_active ORDER BY u.employee_code`,
    );
    employees = rows.map((r) => r.id);
    somchai = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [EMPLOYEE])).id;
    supplier = (await one<{ id: string }>(`SELECT id FROM suppliers WHERE is_active ORDER BY code LIMIT 1`)).id;
  });

  afterEach(async () => {
    expect(await service.withTransaction((c) => checkIntegrity(c))).toEqual({
      reconciliationMismatches: 0,
      assetBalanceMismatches: 0,
      negativeBalances: 0,
      openAssignmentsWithoutHolder: 0,
    });
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  // --- read side ------------------------------------------------------------------------------------

  describe('list, lookup, detail and scope', () => {
    it('lists, filters and finds assets by QR / code / serial with warranty state', async () => {
      const [a] = await receive(1);
      const detail = await http().get(`/api/v1/assets/${a}`).set(await as(ADMIN)).then(status(200));
      expect(detail.headers.etag).toBeDefined();
      expect(detail.body).toMatchObject({
        id: a,
        status: 'IN_STOCK',
        condition: 'NEW',
        sku: 'NB-DELL-5440',
        warehouseId: hq,
        locationId: slot,
        holderId: null,
        purchaseCost: '30000',
        warrantyState: 'ACTIVE',
        currentAssignment: null,
        openRepair: null,
        actions: { edit: true, repair: true, completeRepair: false, markDamaged: true, markInStock: false, dispose: true },
      });
      expect(detail.body.assetCode).toMatch(/^AST-\d{6}$/);
      expect(detail.body.qrCode).toBe(`AST:${detail.body.assetCode}`);
      expect(detail.body.receiptTransactionNo).toMatch(/^RCV-/);
      expect(detail.body.warrantyDaysLeft).toBeGreaterThan(1000);

      for (const code of [detail.body.qrCode, detail.body.assetCode, detail.body.serialNumber, detail.body.serialNumber.toLowerCase()]) {
        const found = await http().get('/api/v1/assets/lookup').query({ code }).set(await as(STAFF_BKK)).then(status(200));
        expect(found.body.map((x: Body) => x.id)).toEqual([a]);
      }
      const none = await http().get('/api/v1/assets/lookup').query({ code: 'AST:NOPE' }).set(await as(ADMIN)).then(status(200));
      expect(none.body).toEqual([]);

      const list = await http().get('/api/v1/assets').query({ search: detail.body.serialNumber }).set(await as(VIEWER)).then(status(200));
      expect(list.body.meta.total).toBe(1);
      expect(list.body.data[0]).toMatchObject({ id: a, warrantyState: 'ACTIVE' });

      // Warranty windows follow the setting asset.warranty_alert_days.
      await service.query(`UPDATE assets SET warranty_end = (now() AT TIME ZONE 'Asia/Bangkok')::date + 10 WHERE id = $1`, [a]);
      const expiring = await http().get('/api/v1/assets').query({ warranty: 'EXPIRING', pageSize: 100 }).set(await as(ADMIN)).then(status(200));
      expect(expiring.body.data.find((x: Body) => x.id === a)).toMatchObject({ warrantyState: 'EXPIRING', warrantyDaysLeft: 10 });
      await service.query(`UPDATE system_settings SET value = '5'::jsonb WHERE key = 'asset.warranty_alert_days'`);
      const notYet = await http().get('/api/v1/assets').query({ warranty: 'EXPIRING', pageSize: 100 }).set(await as(ADMIN)).then(status(200));
      expect(notYet.body.data.find((x: Body) => x.id === a)).toBeUndefined();
      await service.query(`UPDATE system_settings SET value = '60'::jsonb WHERE key = 'asset.warranty_alert_days'`);

      const stats = await http().get('/api/v1/assets/stats').set(await as(ADMIN)).then(status(200));
      expect(stats.body.warrantyAlertDays).toBe(60);
      expect(stats.body.byStatus.IN_STOCK).toBeGreaterThan(0);
      expect(stats.body.total).toBe(Object.values(stats.body.byStatus as Record<string, number>).reduce((s, n) => s + n, 0));
      expect(stats.body.warrantyExpiring).toBeGreaterThanOrEqual(1);
    });

    it('limits employees to the assets they hold and keeps other warehouses out of reach', async () => {
      const [held, other] = await receive(2);
      await issue(held, somchai).then(status(201));

      const mine = await http().get('/api/v1/assets').query({ pageSize: 100 }).set(await as(EMPLOYEE)).then(status(200));
      expect(mine.body.data.length).toBeGreaterThan(0);
      expect(mine.body.data.every((x: Body) => x.holderId === somchai)).toBe(true);
      expect(mine.body.data.map((x: Body) => x.id)).toContain(held);

      const detail = await http().get(`/api/v1/assets/${held}`).set(await as(EMPLOYEE)).then(status(200));
      expect(detail.body).toMatchObject({ status: 'ASSIGNED', holderId: somchai, locationId: null });
      expect(detail.body.currentAssignment).toMatchObject({ assigneeId: somchai, returnedAt: null, overdue: false });
      expect(detail.body.actions).toEqual({ edit: false, repair: false, completeRepair: false, markDamaged: false, markInStock: false, dispose: false });

      await http().get(`/api/v1/assets/${other}`).set(await as(EMPLOYEE)).then(status(404));
      await http().get(`/api/v1/assets/${other}/history`).set(await as(EMPLOYEE)).then(status(404));
      const lookup = await http().get('/api/v1/assets/lookup').query({ code: other }).set(await as(EMPLOYEE)).then(status(200));
      expect(lookup.body).toEqual([]);
      await http().get('/api/v1/repairs').set(await as(EMPLOYEE)).then(status(403));

      // staff of Chiang Mai cannot see Bangkok assets at all.
      await http().get(`/api/v1/assets/${other}`).set(await as(STAFF_CNX)).then(status(404));
      await sendRepair(other, STAFF_CNX).then(status(404));
      // viewer reads everything but changes nothing.
      await http().get(`/api/v1/assets/${other}`).set(await as(VIEWER)).then(status(200));
      await sendRepair(other, VIEWER).then(status(403));
      await http().patch(`/api/v1/assets/${other}`).set(await as(VIEWER)).send({ notes: 'x' }).then(status(403));

      const assignments = await http().get(`/api/v1/assets/${held}/assignments`).set(await as(ADMIN)).then(status(200));
      expect(assignments.body).toHaveLength(1);
      expect(assignments.body[0]).toMatchObject({ assigneeId: somchai, conditionOnIssue: 'NEW' });
      expect(assignments.body[0].issueTransactionNo).toMatch(/^ISS-/);
    });
  });

  // --- edit -----------------------------------------------------------------------------------------

  describe('edit', () => {
    it('updates warranty / barcode / notes with If-Match and records history + audit', async () => {
      const [a, b] = await receive(2);
      const before = await http().get(`/api/v1/assets/${a}`).set(await as(ADMIN)).then(status(200));
      const etag = before.headers.etag as string;

      const res = await http()
        .patch(`/api/v1/assets/${a}`)
        .set(await as(INV_ADMIN))
        .set('If-Match', etag)
        .send({ barcode: `BC-${a.slice(0, 8)}`, warrantyEnd: '2031-01-31', notes: 'ติดสติกเกอร์แล้ว' })
        .then(status(200));
      expect(res.body).toMatchObject({ barcode: `BC-${a.slice(0, 8)}`, warrantyEnd: '2031-01-31', notes: 'ติดสติกเกอร์แล้ว' });
      expect(res.headers.etag).not.toBe(etag);

      await http().patch(`/api/v1/assets/${a}`).set(await as(INV_ADMIN)).set('If-Match', etag).send({ notes: 'stale' }).then(status(412));
      const bad = await http().patch(`/api/v1/assets/${a}`).set(await as(INV_ADMIN)).send({ warrantyStart: '2031-02-01' }).then(status(400));
      expect(bad.body.code).toBe('VALIDATION_ERROR');
      const dup = await http().patch(`/api/v1/assets/${b}`).set(await as(INV_ADMIN)).send({ barcode: `bc-${a.slice(0, 8)}` }).then(status(409));
      expect(dup.body.code).toBe('DUPLICATE_BARCODE');
      await http().patch(`/api/v1/assets/${a}`).set(await as(STAFF_BKK)).send({ notes: 'x' }).then(status(403));

      const history = await http().get(`/api/v1/assets/${a}/history`).set(await as(ADMIN)).then(status(200));
      expect(history.body.map((h: Body) => h.eventType)).toEqual(['UPDATED', 'RECEIVED']);
      expect(history.body[0].details.changes).toMatchObject({ warrantyEnd: '2031-01-31' });
      const audit = await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'ASSET.UPDATE' AND entity_id = $1`, [a]);
      expect(audit.n).toBe(1);
    });
  });

  // --- repairs --------------------------------------------------------------------------------------

  describe('repairs', () => {
    it('sends to repair, blocks issuing, completes as damaged, repairs again and returns to stock', async () => {
      const [a] = await receive(1);
      const qtyBefore = await balanceQty();

      const sent = await sendRepair(a, STAFF_BKK, { problem: 'จอไม่ติด', supplierId: supplier, isWarrantyClaim: true }).then(status(201));
      expect(sent.body).toMatchObject({ status: 'OPEN', assetId: a, statusBefore: 'IN_STOCK', isWarrantyClaim: true, supplierId: supplier, cost: '0' });
      expect(sent.body.repairNo).toMatch(/^RPR-\d{6}-\d{5}$/);
      expect(await assetRow(a)).toMatchObject({ status: 'IN_REPAIR', location_id: slot });
      expect(await balanceQty()).toBe(qtyBefore); // still on the books of its slot

      const avail = await http().get('/api/v1/inventory/availability').query({ productId: notebook, warehouseId: hq }).set(await as(ADMIN)).then(status(200));
      expect(avail.body.assets.map((x: Body) => x.id)).not.toContain(a);
      const blocked = await issue(a, somchai).then(status(409));
      expect(blocked.body.code).toBe('ASSET_NOT_AVAILABLE');
      const again = await sendRepair(a).then(status(409));
      expect(again.body.code).toBe('INVALID_ASSET_TRANSITION');
      const dispose1 = await dispose(a, { method: 'SCRAPPED', reason: 'ซ่อมไม่ได้' }).then(status(409));
      expect(dispose1.body.code).toBe('INVALID_ASSET_TRANSITION');

      const detail = await http().get(`/api/v1/assets/${a}`).set(await as(STAFF_BKK)).then(status(200));
      expect(detail.body.openRepair).toMatchObject({ id: sent.body.id });
      expect(detail.body.actions).toMatchObject({ repair: false, completeRepair: true, dispose: false });

      const broken = await completeRepair(sent.body.id, { conditionAfter: 'BROKEN', cost: '1500.50', result: 'เมนบอร์ดเสีย' }, STAFF_BKK).then(status(200));
      expect(broken.body).toMatchObject({ status: 'COMPLETED', conditionAfter: 'BROKEN', cost: '1500.5', result: 'เมนบอร์ดเสีย' });
      expect(await assetRow(a)).toMatchObject({ status: 'DAMAGED', condition: 'BROKEN' });
      const closed = await completeRepair(sent.body.id, { conditionAfter: 'GOOD' }).then(status(409));
      expect(closed.body.code).toBe('REPAIR_NOT_OPEN');

      const second = await sendRepair(a).then(status(201));
      expect(second.body.statusBefore).toBe('DAMAGED');
      await completeRepair(second.body.id, { conditionAfter: 'GOOD' }).then(status(200));
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK', condition: 'GOOD' });

      const repairs = await http().get(`/api/v1/assets/${a}/repairs`).set(await as(ADMIN)).then(status(200));
      expect(repairs.body.map((r: Body) => r.id)).toEqual([second.body.id, sent.body.id]);
      const listed = await http().get('/api/v1/repairs').query({ assetId: a }).set(await as(VIEWER)).then(status(200));
      expect(listed.body.meta.total).toBe(2);

      const history = await http().get(`/api/v1/assets/${a}/history`).set(await as(ADMIN)).then(status(200));
      expect(history.body.map((h: Body) => `${h.eventType}:${h.fromStatus ?? ''}>${h.toStatus ?? ''}`)).toEqual([
        'REPAIR_COMPLETED:IN_REPAIR>IN_STOCK',
        'REPAIR_SENT:DAMAGED>IN_REPAIR',
        'REPAIR_COMPLETED:IN_REPAIR>DAMAGED',
        'REPAIR_SENT:IN_STOCK>IN_REPAIR',
        'RECEIVED:>IN_STOCK',
      ]);
      expect(history.body[1].repairNo).toBe(second.body.repairNo);

      await issue(a, somchai).then(status(201)); // usable again
    });

    it('cancels a repair back to the previous status', async () => {
      const [a] = await receive(1);
      await changeStatus(a, { status: 'DAMAGED', reason: 'ตกพื้น' }).then(status(200));
      const sent = await sendRepair(a).then(status(201));
      const cancelled = await http().patch(`/api/v1/repairs/${sent.body.id}/cancel`).set(await as(ADMIN)).send({ reason: 'ส่งผิดเครื่อง' }).then(status(200));
      expect(cancelled.body).toMatchObject({ status: 'CANCELLED', result: 'ส่งผิดเครื่อง' });
      expect(await assetRow(a)).toMatchObject({ status: 'DAMAGED' });
      await http().patch(`/api/v1/repairs/${sent.body.id}/cancel`).set(await as(ADMIN)).send({ reason: 'อีกครั้ง' }).then(status(409));
      await http().patch(`/api/v1/repairs/${randomUUID()}/cancel`).set(await as(ADMIN)).send({ reason: 'ไม่มี' }).then(status(404));
    });

    it('validates repair requests', async () => {
      const [a] = await receive(1);
      const bad = await sendRepair(a, ADMIN, { problem: 'x' }).then(status(400));
      expect(bad.body.code).toBe('VALIDATION_ERROR');
      await sendRepair(randomUUID()).then(status(404));
      const missingSupplier = await sendRepair(a, ADMIN, { problem: 'พัง', supplierId: randomUUID() }).then(status(400));
      expect(missingSupplier.body.details[0].field).toBe('supplierId');
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK' });
    });
  });

  // --- manual status --------------------------------------------------------------------------------

  describe('manual status', () => {
    it('moves IN_STOCK <-> DAMAGED only, with matching conditions', async () => {
      const [a] = await receive(1);
      const damaged = await changeStatus(a, { status: 'DAMAGED', reason: 'จอแตก' }).then(status(200));
      expect(damaged.body).toMatchObject({ status: 'DAMAGED', condition: 'DAMAGED', actions: { markInStock: true, markDamaged: false, repair: true } });
      const twice = await changeStatus(a, { status: 'DAMAGED', reason: 'จอแตก' }).then(status(409));
      expect(twice.body.code).toBe('INVALID_ASSET_TRANSITION');
      const mismatch = await changeStatus(a, { status: 'IN_STOCK', condition: 'BROKEN', reason: 'ซ่อมเอง' }).then(status(400));
      expect(mismatch.body.details[0].field).toBe('condition');
      await changeStatus(a, { status: 'IN_STOCK', condition: 'FAIR', reason: 'ตรวจแล้วใช้ได้' }).then(status(200));
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK', condition: 'FAIR' });
      await changeStatus(a, { status: 'LOST', reason: 'หาไม่เจอ' }).then(status(400));
      await changeStatus(a, { status: 'DAMAGED', reason: 'x' }).then(status(400)); // reason too short
      await changeStatus(a, { status: 'DAMAGED', reason: 'ตกพื้น' }, STAFF_BKK).then(status(403)); // no asset.manage

      const [held] = await receive(1);
      await issue(held, somchai).then(status(201));
      const assigned = await changeStatus(held, { status: 'DAMAGED', reason: 'แจ้งเสีย' }).then(status(409));
      expect(assigned.body.code).toBe('INVALID_ASSET_TRANSITION');
    });
  });

  // --- dispose --------------------------------------------------------------------------------------

  describe('dispose', () => {
    it('posts an ADJUSTMENT OUT, removes the asset from its slot and replays idempotently', async () => {
      const [a] = await receive(1);
      await changeStatus(a, { status: 'DAMAGED', condition: 'BROKEN', reason: 'น้ำหก' }).then(status(200));
      const qtyBefore = await balanceQty();
      const key = randomUUID();

      const res = await dispose(a, { method: 'SOLD', value: '2500', reason: 'ขายซาก' }, INV_ADMIN, key).then(status(201));
      expect(res.body.transactionNo).toMatch(/^ADJ-\d{6}-\d{5}$/);
      expect(res.body.asset).toMatchObject({
        id: a,
        status: 'DISPOSED',
        locationId: null,
        disposalMethod: 'SOLD',
        disposalValue: '2500',
        disposalReason: 'ขายซาก',
        disposalTransactionId: res.body.transactionId,
        actions: { edit: false, repair: false, dispose: false },
      });
      expect(Number(await balanceQty())).toBe(Number(qtyBefore) - 1);

      const doc = await http().get(`/api/v1/stock-transactions/${res.body.transactionId}`).set(await as(ADMIN)).then(status(200));
      expect(doc.body).toMatchObject({ type: 'ADJUSTMENT', status: 'POSTED', totalQuantity: '1', totalValue: '30000', referenceDocNo: res.body.asset.assetCode });
      expect(doc.body.items[0]).toMatchObject({ assetId: a, fromLocationId: slot, quantity: '1' });
      const adj = await one<{ before: string; after: string; reason_code: string }>(
        `SELECT trim_scale(qty_before)::text AS before, trim_scale(qty_after)::text AS after, reason_code FROM stock_adjustments WHERE asset_id = $1`,
        [a],
      );
      expect(adj).toEqual({ before: qtyBefore, after: String(Number(qtyBefore) - 1), reason_code: 'DAMAGED' });

      const replay = await dispose(a, { method: 'SOLD', value: '2500', reason: 'ขายซาก' }, INV_ADMIN, key).then(status(200));
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(replay.body.transactionId).toBe(res.body.transactionId);
      const reused = await dispose(a, { method: 'SCRAPPED', reason: 'ทิ้ง' }, INV_ADMIN, key).then(status(409));
      expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      const again = await dispose(a, { method: 'SCRAPPED', reason: 'ทิ้ง' }).then(status(409));
      expect(again.body.code).toBe('INVALID_ASSET_TRANSITION');
      await changeStatus(a, { status: 'IN_STOCK', reason: 'กู้คืน' }).then(status(409));
      await http().patch(`/api/v1/assets/${a}`).set(await as(ADMIN)).send({ notes: 'x' }).then(status(409));

      const docs = await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions WHERE idempotency_key = $1`, [key]);
      expect(docs.n).toBe(1);
      const inactive = await http().get('/api/v1/assets').query({ status: 'DISPOSED', pageSize: 100 }).set(await as(ADMIN)).then(status(200));
      expect(inactive.body.data.map((x: Body) => x.id)).toContain(a);
      const active = await http().get('/api/v1/assets').query({ pageSize: 100, search: res.body.asset.serialNumber }).set(await as(ADMIN)).then(status(200));
      expect(active.body.meta.total).toBe(0);
    });

    it('refuses assigned assets, missing keys and users without asset.dispose', async () => {
      const [a, held] = await receive(2);
      await issue(held, somchai).then(status(201));
      const assigned = await dispose(held, { method: 'SCRAPPED', reason: 'พัง' }).then(status(409));
      expect(assigned.body.code).toBe('INVALID_ASSET_TRANSITION');
      await http().post(`/api/v1/assets/${a}/dispose`).set(await as(ADMIN)).send({ method: 'SCRAPPED', reason: 'พัง' }).then(status(400));
      await dispose(a, { method: 'BURNED', reason: 'พัง' }).then(status(400));
      await dispose(a, { method: 'SCRAPPED', reason: 'พัง' }, STAFF_BKK).then(status(403));
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK' });
    });
  });

  // --- state machine in the database ----------------------------------------------------------------

  describe('state machine (database trigger)', () => {
    it('accepts exactly the transitions of the state machine, whoever writes', async () => {
      const [a] = await receive(1);
      const admin = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [ADMIN])).id;

      const place = (c: TxClient, s: AssetStatus) => {
        switch (s) {
          case 'ASSIGNED':
            return c.query(`UPDATE assets SET status = 'ASSIGNED', location_id = NULL, current_holder_id = $2, disposed_at = NULL WHERE id = $1`, [a, somchai]);
          case 'LOST':
            return c.query(`UPDATE assets SET status = 'LOST', location_id = NULL, current_holder_id = NULL, disposed_at = NULL WHERE id = $1`, [a]);
          case 'DISPOSED':
            return c.query(`UPDATE assets SET status = 'DISPOSED', location_id = NULL, current_holder_id = NULL, disposed_at = now() WHERE id = $1`, [a]);
          default:
            return c.query(`UPDATE assets SET status = $2, location_id = $3, current_holder_id = NULL, disposed_at = NULL WHERE id = $1`, [a, s, slot]);
        }
      };

      const results: string[] = [];
      await service.withTransaction(async (c) => {
        for (const from of ASSET_STATUSES) {
          for (const to of ASSET_STATUSES) {
            if (from === to) continue;
            await c.query('SAVEPOINT t');
            try {
              await c.query(`SET LOCAL session_replication_role = replica`); // set up the start state without triggers
              await place(c, from);
              await c.query(`SET LOCAL session_replication_role = origin`);
              if (to === 'IN_REPAIR') {
                await c.query(`INSERT INTO asset_repairs(repair_no, asset_id, problem, created_by) VALUES ($1, $2, 'test', $3)`, [`T-${from}`, a, admin]);
              }
              await place(c, to);
              results.push(`${from}->${to}:ok`);
            } catch (err) {
              if ((err as { hint?: string }).hint !== 'INVALID_ASSET_TRANSITION') throw err;
              results.push(`${from}->${to}:denied`);
            } finally {
              await c.query('ROLLBACK TO SAVEPOINT t');
            }
          }
        }
      });
      const expected = ASSET_STATUSES.flatMap((from) =>
        ASSET_STATUSES.filter((to) => to !== from).map((to) => `${from}->${to}:${canTransition(from, to) ? 'ok' : 'denied'}`),
      );
      expect(results).toEqual(expected);
      expect(results.filter((r) => r.endsWith(':ok'))).toHaveLength(15);
      expect(await assetRow(a)).toMatchObject({ status: 'IN_STOCK', location_id: slot });
    });

    it('keeps IN_REPAIR and the open repair in step', async () => {
      const [a] = await receive(1);
      const enter = await service
        .query(`UPDATE assets SET status = 'IN_REPAIR' WHERE id = $1`, [a])
        .then(() => 'ok')
        .catch((e: { hint?: string }) => e.hint);
      expect(enter).toBe('INVALID_ASSET_TRANSITION');

      const sent = await sendRepair(a).then(status(201));
      const leave = await service
        .query(`UPDATE assets SET status = 'IN_STOCK' WHERE id = $1`, [a])
        .then(() => 'ok')
        .catch((e: { hint?: string }) => e.hint);
      expect(leave).toBe('INVALID_ASSET_TRANSITION');
      const second = await service
        .query(`INSERT INTO asset_repairs(repair_no, asset_id, problem, created_by) SELECT 'T-DUP', $1, 'dup', created_by FROM asset_repairs WHERE id = $2`, [a, sent.body.id])
        .then(() => 'ok')
        .catch((e: { constraint?: string }) => e.constraint);
      expect(second).toBe('uq_asset_open_repair');
      await completeRepair(sent.body.id, { conditionAfter: 'GOOD' }).then(status(200));
    });
  });

  // --- concurrency ----------------------------------------------------------------------------------

  describe('concurrency', () => {
    it('issues one asset to exactly one of 10 concurrent requesters', async () => {
      const [a] = await receive(1);
      const results = await Promise.all(employees.flatMap((e) => [issue(a, e), issue(a, e)]));
      const codes = results.map((r) => r.status).sort();
      expect(codes.filter((c) => c === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'ASSET_NOT_AVAILABLE')).toBe(true);
      expect(codes.filter((c) => c !== 201 && c !== 409)).toEqual([]);
      const open = await one<{ n: number }>(`SELECT count(*)::int AS n FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL`, [a]);
      expect(open.n).toBe(1);
      expect((await assetRow(a)).status).toBe('ASSIGNED');
    });

    it('lets exactly one of issue / repair / dispose win on the same asset', async () => {
      for (let round = 0; round < 3; round++) {
        const [a] = await receive(1);
        const results = await Promise.all([
          issue(a, somchai),
          issue(a, employees[1]),
          sendRepair(a),
          sendRepair(a, STAFF_BKK),
          dispose(a, { method: 'SCRAPPED', reason: 'แข่งกัน' }),
          dispose(a, { method: 'SCRAPPED', reason: 'แข่งกัน' }, INV_ADMIN),
        ]);
        const winners = results.filter((r) => r.status === 201);
        expect(winners).toHaveLength(1);
        for (const r of results.filter((x) => x.status !== 201)) {
          expect(r.status).toBe(409);
          expect(['ASSET_NOT_AVAILABLE', 'INVALID_ASSET_TRANSITION']).toContain(r.body.code);
        }
        const state = await assetRow(a);
        expect(['ASSIGNED', 'IN_REPAIR', 'DISPOSED']).toContain(state.status);
        const repairs = await one<{ n: number }>(`SELECT count(*)::int AS n FROM asset_repairs WHERE asset_id = $1`, [a]);
        expect(repairs.n).toBe(state.status === 'IN_REPAIR' ? 1 : 0);
        if (state.status === 'IN_REPAIR') {
          const repair = await one<{ id: string }>(`SELECT id FROM asset_repairs WHERE asset_id = $1`, [a]);
          await completeRepair(repair.id, { conditionAfter: 'GOOD' }).then(status(200));
        }
      }
    });

    it('completes a repair exactly once under concurrent requests', async () => {
      const [a] = await receive(1);
      const sent = await sendRepair(a).then(status(201));
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => completeRepair(sent.body.id, { conditionAfter: i % 2 ? 'GOOD' : 'BROKEN' }, i % 2 ? ADMIN : STAFF_BKK)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'REPAIR_NOT_OPEN')).toBe(true);
      const completed = await one<{ n: number }>(`SELECT count(*)::int AS n FROM asset_history WHERE repair_id = $1 AND event_type = 'REPAIR_COMPLETED'`, [sent.body.id]);
      expect(completed.n).toBe(1);
      expect(['IN_STOCK', 'DAMAGED']).toContain((await assetRow(a)).status);
    });
  });
});
