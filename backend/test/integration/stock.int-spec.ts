// File: backend/test/integration/stock.int-spec.ts
// Stock Engine through the real HTTP pipeline: receipts (quantity + serialized -> assets), issues
// (quantity + asset assignment), validation, slot capacity, employee self-service, idempotency
// (replay, conflicting reuse, concurrent duplicates), 50 concurrent issues against one balance,
// opposite line order without deadlocks, inventory queries and access scoping.
// After every test the stock invariants (v_stock_reconciliation, asset/balance match, no negatives) must hold.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const STAFF_BKK = 'staff.bkk@example.com';
const STAFF_CNX = 'staff.cnx@example.com';
const VIEWER = 'viewer@example.com';
const EMPLOYEE = 'somchai@example.com';

type Body = Record<string, unknown>;

/** Asserts the HTTP status (showing the error body on mismatch) and passes the response on. */
const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('HTTP: stock engine (stock-in / stock-out)', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;

  let hq: string;
  let cnx: string;
  let slots: string[]; // empty, uncapped active slots of WH-BKK-HQ
  let cnxSlot: string;
  let mouse: string; // PCS, QUANTITY
  let cable: string; // M (decimal), QUANTITY
  let notebook: string; // SERIALIZED, 36 months warranty
  let today: string;

  const stockIn = async (email: string, body: Body, key = randomUUID()) =>
    http().post('/api/v1/stock-in').set(await as(email)).set('Idempotency-Key', key).send(body);
  const stockOut = async (email: string, body: Body, key = randomUUID()) =>
    http().post('/api/v1/stock-out').set(await as(email)).set('Idempotency-Key', key).send(body);
  const balance = async (productId: string, locationId: string) =>
    (await one<{ q: string; v: string; a: string } | undefined>(
      `SELECT trim_scale(quantity)::text AS q, trim_scale(total_value)::text AS v, trim_scale(avg_cost)::text AS a
         FROM stock_balances WHERE product_id = $1 AND location_id = $2`,
      [productId, locationId],
    )) ?? { q: '0', v: '0', a: '0' };
  const setSetting = (key: string, value: unknown) =>
    service.query(`UPDATE system_settings SET value = $2::jsonb WHERE key = $1`, [key, JSON.stringify(value)]);
  const receiveMice = (slot: string, quantity: string, unitCost = '100') =>
    stockIn(ADMIN, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slot, quantity, unitCost }] }).then((r) => {
      status(201)(r);
      return r;
    });

  beforeAll(async () => {
    db = await createTestDatabase('stock');
    service = createDatabaseService(db.url, 10);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { DATABASE_POOL_MAX: '30' });

    hq = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-HQ'`)).id;
    cnx = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-CNX'`)).id;
    const { rows } = await service.query<{ id: string }>(
      `SELECT l.id FROM warehouse_locations l
        WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL
          AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
          AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.location_id = l.id)
        ORDER BY l.full_code LIMIT 8`,
      [hq],
    );
    slots = rows.map((r) => r.id);
    expect(slots.length).toBe(8);
    cnxSlot = (await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND level = 'SLOT' AND is_active ORDER BY full_code LIMIT 1`, [cnx])).id;
    mouse = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'ACC-MOUSE-USB'`)).id;
    cable = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'SP-LAN-C6'`)).id;
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    today = (await one<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date, 'YYYY-MM-DD') AS d`)).d;
  });

  afterEach(async () => {
    expect(await service.withTransaction((c) => checkIntegrity(c))).toEqual({ reconciliationMismatches: 0, assetBalanceMismatches: 0, negativeBalances: 0, openAssignmentsWithoutHolder: 0 });
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  // --- stock in ------------------------------------------------------------------------------------

  describe('stock in', () => {
    it('receives quantity products at moving-average cost and records document, ledger and audit', async () => {
      const first = await stockIn(ADMIN, {
        warehouseId: hq,
        referenceDocNo: 'PO-001',
        lines: [
          { productId: mouse, toLocationId: slots[0], quantity: '10', unitCost: '290' },
          { productId: cable, toLocationId: slots[0], quantity: 12.5, unitCost: '12.5' },
        ],
      }).then(status(201));
      expect(first.body).toMatchObject({
        type: 'STOCK_IN',
        status: 'POSTED',
        transactionDate: today,
        warehouseId: hq,
        referenceDocNo: 'PO-001',
        totalQuantity: '22.5',
        totalValue: '3056.25',
        lineCount: 2,
        warnings: [],
      });
      expect(first.body.transactionNo).toMatch(new RegExp(`^RCV-${today.slice(0, 4)}${today.slice(5, 7)}-\\d{5}$`));
      expect(first.body.items.map((i: Body) => [i.lineNo, i.sku, i.quantity, i.unitCost, i.toLocationId])).toEqual([
        [1, 'ACC-MOUSE-USB', '10', '290', slots[0]],
        [2, 'SP-LAN-C6', '12.5', '12.5', slots[0]],
      ]);

      await stockIn(ADMIN, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[0], quantity: '5', unitCost: '300' }] }).then(status(201));
      // (2900 + 1500) / 15 = 293.3333
      expect(await balance(mouse, slots[0])).toEqual({ q: '15', v: '4400', a: '293.3333' });

      const audit = await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'STOCK_IN.POST' AND entity_id = $1`, [first.body.id]);
      expect(audit.n).toBe(1);

      const ledger = await http().get('/api/v1/inventory/ledger').query({ productId: mouse, locationId: slots[0] }).set(await as(ADMIN)).expect(200);
      expect(ledger.body.data.map((e: Body) => [e.direction, e.quantityChange, e.balanceQtyAfter, e.avgCostAfter])).toEqual([
        ['IN', '5', '15', '293.3333'],
        ['IN', '10', '10', '290'],
      ]);
      const balances = await http().get('/api/v1/inventory/balances').query({ warehouseId: hq, productId: mouse, search: 'mouse' }).set(await as(STAFF_BKK)).expect(200);
      expect(balances.body.data.find((b: Body) => b.locationId === slots[0])).toMatchObject({ quantity: '15', avgCost: '293.3333', totalValue: '4400', unitCode: 'PCS' });
    });

    it('creates IN_STOCK assets for serialized receipts and refuses duplicate serials', async () => {
      const res = await stockIn(STAFF_BKK, {
        warehouseId: hq,
        lines: [{ productId: notebook, toLocationId: slots[1], quantity: '2', unitCost: '32000', serialNumbers: ['SN-T-0001', 'SN-T-0002'] }],
      }).then(status(201));
      expect(res.body.items).toHaveLength(2);
      expect(res.body.items.every((i: Body) => typeof i.assetCode === 'string' && (i.assetCode as string).startsWith('AST-'))).toBe(true);
      const asset = await one<{ status: string; location_id: string; purchase_cost: string; warranty_end: string; receipt_transaction_id: string }>(
        `SELECT status, location_id, trim_scale(purchase_cost)::text AS purchase_cost, to_char(warranty_end, 'YYYY-MM-DD') AS warranty_end, receipt_transaction_id
           FROM assets WHERE product_id = $1 AND serial_number = 'sn-t-0001'`,
        [notebook],
      );
      const expectedWarranty = (await one<{ d: string }>(`SELECT to_char($1::date + interval '36 months', 'YYYY-MM-DD') AS d`, [today])).d;
      expect(asset).toEqual({ status: 'IN_STOCK', location_id: slots[1], purchase_cost: '32000', warranty_end: expectedWarranty, receipt_transaction_id: res.body.id });
      const history = await one<{ n: number }>(`SELECT count(*)::int AS n FROM asset_history WHERE transaction_id = $1 AND event_type = 'RECEIVED'`, [res.body.id]);
      expect(history.n).toBe(2);

      const existing = await stockIn(STAFF_BKK, {
        warehouseId: hq,
        lines: [{ productId: notebook, toLocationId: slots[1], quantity: '1', unitCost: '1', serialNumbers: ['sn-t-0002'] }],
      }).then(status(409));
      expect(existing.body.code).toBe('DUPLICATE_SERIAL');

      const repeated = await stockIn(STAFF_BKK, {
        warehouseId: hq,
        lines: [{ productId: notebook, toLocationId: slots[1], quantity: '2', unitCost: '1', serialNumbers: ['SN-X', 'sn-x'] }],
      }).then(status(400));
      expect(repeated.body.details[0].field).toBe('lines.0.serialNumbers.1');

      const count = await stockIn(STAFF_BKK, {
        warehouseId: hq,
        lines: [{ productId: notebook, toLocationId: slots[1], quantity: '2', unitCost: '1', serialNumbers: ['SN-Y'] }],
      }).then(status(400));
      expect(count.body.details[0].field).toBe('lines.0.serialNumbers');
    });

    it('validates slots, quantities, dates and the Idempotency-Key header', async () => {
      const zone = (await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND level = 'ZONE' LIMIT 1`, [hq])).id;
      const line = (over: Body) => ({ warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[2], quantity: '1', unitCost: '1', ...over }] });

      expect((await stockIn(ADMIN, line({ toLocationId: zone }))).body.details[0].field).toBe('lines.0.toLocationId');
      expect((await stockIn(ADMIN, line({ toLocationId: cnxSlot }))).status).toBe(400);
      expect((await stockIn(ADMIN, line({ quantity: '1.5' }))).body.details[0].field).toBe('lines.0.quantity');
      expect((await stockIn(ADMIN, line({ quantity: '0' }))).status).toBe(400);
      expect((await stockIn(ADMIN, { ...line({}), transactionDate: '2099-01-01' })).body.code).toBe('DOCUMENT_DATE_OUT_OF_RANGE');
      const old = (await one<{ d: string }>(`SELECT to_char($1::date - 8, 'YYYY-MM-DD') AS d`, [today])).d;
      expect((await stockIn(ADMIN, { ...line({}), transactionDate: old })).status).toBe(422);
      const okOld = (await one<{ d: string }>(`SELECT to_char($1::date - 7, 'YYYY-MM-DD') AS d`, [today])).d;
      const backdated = await stockIn(ADMIN, { ...line({}), transactionDate: okOld }).then(status(201));
      expect(backdated.body.transactionDate).toBe(okOld);

      const noKey = await http().post('/api/v1/stock-in').set(await as(ADMIN)).send(line({})).expect(400);
      expect(noKey.body.details[0].field).toBe('Idempotency-Key');
      await http().post('/api/v1/stock-in').set(await as(ADMIN)).set('Idempotency-Key', 'short').send(line({})).expect(400);

      await service.query(`UPDATE warehouse_locations SET is_active = false WHERE id = $1`, [slots[7]]);
      const inactive = await stockIn(ADMIN, line({ toLocationId: slots[7] }));
      expect([inactive.status, inactive.body.code]).toEqual([409, 'LOCATION_INACTIVE']);
      await service.query(`UPDATE warehouse_locations SET is_active = true WHERE id = $1`, [slots[7]]);

      // Nothing from the refused requests was written.
      expect(await balance(mouse, slots[2])).toMatchObject({ q: '1' });
    });

    it('enforces slot capacity (BLOCK) and only warns in WARN mode', async () => {
      await service.query(`UPDATE warehouse_locations SET capacity = 5, capacity_unit_id = NULL WHERE id = $1`, [slots[3]]);
      await receiveMice(slots[3], '4');
      const blocked = await stockIn(ADMIN, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[3], quantity: '2', unitCost: '1' }] });
      expect([blocked.status, blocked.body.code, blocked.body.details]).toEqual([409, 'SLOT_CAPACITY_EXCEEDED', expect.objectContaining({ capacity: '5', onHand: '4', incoming: '2', lines: [0] })]);

      await setSetting('stock.capacity_mode', 'WARN');
      const warned = await stockIn(ADMIN, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[3], quantity: '2', unitCost: '1' }] }).then(status(201));
      expect(warned.body.warnings).toEqual([expect.objectContaining({ code: 'SLOT_CAPACITY_EXCEEDED', lines: [0] })]);
      await setSetting('stock.capacity_mode', 'BLOCK');
      await service.query(`UPDATE warehouse_locations SET capacity = NULL WHERE id = $1`, [slots[3]]);
    });
  });

  // --- stock out -----------------------------------------------------------------------------------

  describe('stock out', () => {
    it('refuses over-issue with the shortages and writes nothing', async () => {
      await receiveMice(slots[4], '3', '50');
      const docsBefore = await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions WHERE transaction_type = 'STOCK_OUT'`);
      const res = await stockOut(STAFF_BKK, {
        warehouseId: hq,
        requesterId: (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [EMPLOYEE])).id,
        purpose: 'test',
        lines: [
          { productId: mouse, fromLocationId: slots[4], quantity: '2' },
          { productId: mouse, fromLocationId: slots[4], quantity: '2' },
        ],
      }).then(status(409));
      expect(res.body.code).toBe('INSUFFICIENT_STOCK');
      expect(res.body.details.shortages).toEqual([{ lines: [0, 1], productId: mouse, locationId: slots[4], available: '3', requested: '4' }]);
      expect(await balance(mouse, slots[4])).toEqual({ q: '3', v: '150', a: '50' });
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions WHERE transaction_type = 'STOCK_OUT'`)).n).toBe(docsBefore.n);
    });

    it('issues at average cost and assigns serialized assets to the requester', async () => {
      await receiveMice(slots[5], '3', '10');
      await receiveMice(slots[5], '1', '11'); // avg 10.25
      const asset = await one<{ id: string; asset_code: string }>(
        `SELECT id, asset_code::text FROM assets WHERE product_id = $1 AND status = 'IN_STOCK' AND warehouse_id = $2 ORDER BY asset_code LIMIT 1`,
        [notebook, hq],
      );
      const employee = await one<{ id: string; department_id: string }>(`SELECT id, department_id FROM users WHERE email = $1`, [EMPLOYEE]);
      const res = await stockOut(STAFF_BKK, {
        warehouseId: hq,
        requesterId: employee.id,
        purpose: 'New hire kit',
        lines: [
          { productId: mouse, fromLocationId: slots[5], quantity: '2' },
          { productId: notebook, assetId: asset.id, expectedReturnAt: '2030-01-31' },
        ],
      }).then(status(201));
      expect(res.body).toMatchObject({ type: 'STOCK_OUT', requesterId: employee.id, departmentId: employee.department_id, purpose: 'New hire kit' });
      expect(res.body.transactionNo).toMatch(/^ISS-\d{6}-\d{5}$/);
      expect(res.body.items[0]).toMatchObject({ quantity: '2', unitCost: '10.25', totalCost: '20.5', fromLocationId: slots[5] });
      expect(res.body.items[1]).toMatchObject({ assetId: asset.id, assetCode: asset.asset_code, quantity: '1', expectedReturnAt: '2030-01-31' });
      expect(await balance(mouse, slots[5])).toEqual({ q: '2', v: '20.5', a: '10.25' });

      const after = await one<{ status: string; current_holder_id: string; location_id: string | null }>(`SELECT status, current_holder_id, location_id FROM assets WHERE id = $1`, [asset.id]);
      expect(after).toEqual({ status: 'ASSIGNED', current_holder_id: employee.id, location_id: null });
      const assignment = await one<{ n: number }>(`SELECT count(*)::int AS n FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL AND issue_transaction_id = $2`, [asset.id, res.body.id]);
      expect(assignment.n).toBe(1);

      const again = await stockOut(STAFF_BKK, { warehouseId: hq, requesterId: employee.id, purpose: 'x', lines: [{ productId: notebook, assetId: asset.id }] }).then(status(409));
      expect(again.body.code).toBe('ASSET_NOT_AVAILABLE');

      // Issuing everything takes the whole remaining value.
      await stockOut(STAFF_BKK, { warehouseId: hq, requesterId: employee.id, purpose: 'rest', lines: [{ productId: mouse, fromLocationId: slots[5], quantity: '2' }] }).then(status(201));
      expect(await balance(mouse, slots[5])).toEqual({ q: '0', v: '0', a: '0' });
    });

    it('lets employees issue only to themselves and only see their own documents', async () => {
      await receiveMice(slots[6], '5', '20');
      const employee = await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [EMPLOYEE]);
      const other = await one<{ id: string }>(`SELECT id FROM users WHERE email = 'nida@example.com'`);
      const line = { productId: mouse, fromLocationId: slots[6], quantity: '1' };

      const mine = await stockOut(EMPLOYEE, { warehouseId: hq, purpose: 'self service', lines: [line] }).then(status(201));
      expect(mine.body).toMatchObject({ requesterId: employee.id, issuedById: employee.id, createdById: employee.id });

      expect((await stockOut(EMPLOYEE, { warehouseId: hq, requesterId: other.id, purpose: 'x', lines: [line] })).body.code).toBe('SELF_SERVICE_ONLY');
      await stockIn(EMPLOYEE, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[6], quantity: '1', unitCost: '1' }] }).then(status(403));

      await setSetting('stock.employee_self_service', false);
      expect((await stockOut(EMPLOYEE, { warehouseId: hq, purpose: 'x', lines: [line] })).body.code).toBe('SELF_SERVICE_DISABLED');
      await setSetting('stock.employee_self_service', true);

      const picker = await http().get('/api/v1/stock-out/requesters').query({ search: 'somchai' }).set(await as(STAFF_BKK)).expect(200);
      expect(picker.body.map((u: Body) => u.id)).toContain(employee.id);
      await http().get('/api/v1/stock-out/requesters').set(await as(EMPLOYEE)).expect(403);

      const list = await http().get('/api/v1/stock-transactions').query({ pageSize: 100 }).set(await as(EMPLOYEE)).expect(200);
      expect(list.body.data.length).toBeGreaterThan(0);
      expect(list.body.data.every((d: Body) => d.requesterId === employee.id || d.createdById === employee.id)).toBe(true);
      const someoneElses = await one<{ id: string }>(
        `SELECT id FROM stock_transactions WHERE requester_id IS DISTINCT FROM $1 AND created_by <> $1 LIMIT 1`,
        [employee.id],
      );
      await http().get(`/api/v1/stock-transactions/${someoneElses.id}`).set(await as(EMPLOYEE)).expect(404);
      const detail = await http().get(`/api/v1/stock-transactions/${mine.body.id}`).set(await as(EMPLOYEE)).expect(200);
      expect(detail.body).toMatchObject({ canManageAttachments: true, attachments: [] });
      const viewer = await http().get(`/api/v1/stock-transactions/${mine.body.id}`).set(await as(VIEWER)).expect(200);
      expect(viewer.body.canManageAttachments).toBe(false);
    });

    it('scopes stock documents and inventory by warehouse access', async () => {
      const cnxProduct = { productId: mouse, toLocationId: cnxSlot, quantity: '1', unitCost: '1' };
      expect((await stockIn(STAFF_BKK, { warehouseId: cnx, lines: [cnxProduct] })).body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      await stockIn(VIEWER, { warehouseId: hq, lines: [{ ...cnxProduct, toLocationId: slots[0] }] }).then(status(403));
      await stockIn(STAFF_CNX, { warehouseId: cnx, lines: [cnxProduct] }).then(status(201));

      const cnxBalances = await http().get('/api/v1/inventory/balances').query({ pageSize: 100 }).set(await as(STAFF_CNX)).expect(200);
      expect(cnxBalances.body.data.every((b: Body) => b.warehouseId === cnx)).toBe(true);
      await http().get('/api/v1/inventory/balances').query({ warehouseId: hq }).set(await as(STAFF_CNX)).expect(403);
      const docs = await http().get('/api/v1/stock-transactions').query({ pageSize: 100 }).set(await as(STAFF_CNX)).expect(200);
      expect(docs.body.data.every((d: Body) => d.warehouseId === cnx)).toBe(true);
      // Roles that see every warehouse, with and without filters (regression: an unused bound parameter
      // made the unfiltered list fail with 500 for them — found by the Phase 10 load test).
      for (const who of [ADMIN, VIEWER]) {
        const all = await http().get('/api/v1/stock-transactions').query({ pageSize: 100 }).set(await as(who)).expect(200);
        expect(all.body.meta.total).toBeGreaterThan(docs.body.meta.total);
        await http().get('/api/v1/stock-transactions').query({ type: 'STOCK_IN', search: 'x' }).set(await as(who)).expect(200);
        await http().get('/api/v1/stock-transactions').query({ mine: true }).set(await as(who)).expect(200);
      }

      const availability = await http().get('/api/v1/inventory/availability').query({ productId: notebook, warehouseId: hq }).set(await as(EMPLOYEE)).expect(200);
      expect(availability.body.trackingType).toBe('SERIALIZED');
      expect(availability.body.assets.length).toBeGreaterThan(0);
      expect(Number(availability.body.totalQuantity)).toBe(availability.body.assets.length);
    });
  });

  // --- idempotency & concurrency ---------------------------------------------------------------------

  describe('idempotency and concurrency', () => {
    it('replays a repeated request and refuses a reused key with another body or user', async () => {
      const key = randomUUID();
      const body = { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[7], quantity: '2', unitCost: '5' }] };
      const first = await stockIn(ADMIN, body, key).then(status(201));
      const replay = await stockIn(ADMIN, body, key).then(status(200));
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(replay.body.id).toBe(first.body.id);
      expect(await balance(mouse, slots[7])).toMatchObject({ q: '2' });

      const changed = await stockIn(ADMIN, { ...body, remarks: 'different' }, key).then(status(409));
      expect(changed.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect((await stockIn(STAFF_BKK, body, key)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect((await stockOut(ADMIN, { warehouseId: hq, purpose: 'x', lines: [{ productId: mouse, fromLocationId: slots[7], quantity: '1' }] }, key)).body.code).toBe(
        'IDEMPOTENCY_KEY_REUSED',
      );
    });

    it('creates exactly one document for concurrent requests with the same key', async () => {
      const key = randomUUID();
      const body = { warehouseId: hq, lines: [{ productId: cable, toLocationId: slots[7], quantity: '1.25', unitCost: '4' }] };
      const results = await Promise.all(Array.from({ length: 10 }, () => stockIn(ADMIN, body, key)));
      expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
      expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions WHERE idempotency_key = $1`, [key])).n).toBe(1);
      expect(await balance(cable, slots[7])).toMatchObject({ q: '1.25', v: '5' });
    });

    it('serves 50 concurrent issues against one balance without ever going negative', async () => {
      const slot = slots[2];
      await receiveMice(slot, String(30 - Number((await balance(mouse, slot)).q)), '7');
      expect(await balance(mouse, slot)).toMatchObject({ q: '30' });

      const results = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          stockOut(STAFF_BKK, { warehouseId: hq, purpose: `race ${i}`, lines: [{ productId: mouse, fromLocationId: slot, quantity: '1' }] }),
        ),
      );
      const statuses = results.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(30);
      expect(statuses.filter((s) => s === 409)).toHaveLength(20);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'INSUFFICIENT_STOCK')).toBe(true);
      expect(await balance(mouse, slot)).toEqual({ q: '0', v: '0', a: '0' });
      const numbers = results.filter((r) => r.status === 201).map((r) => r.body.transactionNo);
      expect(new Set(numbers).size).toBe(30);
    });

    it('posts documents touching the same balances in opposite order without deadlocks', async () => {
      await receiveMice(slots[0], '40', '10');
      await receiveMice(slots[1], '40', '10');
      const lines = [
        { productId: mouse, fromLocationId: slots[0], quantity: '1' },
        { productId: mouse, fromLocationId: slots[1], quantity: '1' },
      ];
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => stockOut(STAFF_BKK, { warehouseId: hq, purpose: `pair ${i}`, lines: i % 2 ? lines : [...lines].reverse() })),
      );
      expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
    });
  });

  describe('attachments', () => {
    it('lists attachments and reports unconfigured storage', async () => {
      const doc = await one<{ id: string }>(`SELECT id FROM stock_transactions WHERE transaction_type = 'STOCK_IN' ORDER BY created_at DESC LIMIT 1`);
      const list = await http().get(`/api/v1/stock-transactions/${doc.id}/attachments`).set(await as(ADMIN)).expect(200);
      expect(list.body).toEqual([]);
      const ticket = await http()
        .post(`/api/v1/stock-transactions/${doc.id}/attachments/upload-url`)
        .set(await as(ADMIN))
        .send({ fileName: 'invoice.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })
        .expect(503);
      expect(ticket.body.code).toBe('SUPABASE_NOT_CONFIGURED');
      await http()
        .post(`/api/v1/stock-transactions/${doc.id}/attachments/upload-url`)
        .set(await as(VIEWER))
        .send({ fileName: 'invoice.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })
        .expect(403);
    });
  });
});
