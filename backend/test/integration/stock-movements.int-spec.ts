// File: backend/test/integration/stock-movements.int-spec.ts
// Phase 8 through the real HTTP pipeline: transfers (atomic, assets, A->B / B->A at the
// same time without deadlocks), returns (link to the issue, over-return refused also under concurrency),
// adjustments (before/after, BALANCE_CHANGED, lost / found assets), reversals (every document type,
// second reversal refused also under concurrency) and stock counts (snapshot, blind, scan, movements
// while counting, posting, life cycle). After every test the stock invariants must hold.
import { randomUUID } from 'node:crypto';
import { INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const STAFF_BKK = 'staff.bkk@example.com'; // operate HQ + IT, no adjust, no stock.reverse
const STAFF_CNX = 'staff.cnx@example.com'; // operate + adjust CNX
const EMPLOYEE = 'somchai@example.com';
const ASSET_OFFICER = 'asset.officer@example.com'; // V3: operate + adjust HQ, operate IT; assets only
const TECHNICIAN = 'technician@example.com'; // V3: views every warehouse, repairs only

type Body = Record<string, unknown>;

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('HTTP: transfers, returns, adjustments, reversals, stock counts', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;

  let hq: string;
  let itWh: string;
  let cnx: string;
  let slots: string[]; // empty, uncapped, active slots of WH-BKK-HQ
  let itSlots: string[];
  let cnxSlot: string;
  let mouse: string;
  let cable: string;
  let notebook: string;
  let employeeId: string;

  const postDoc = async (path: string, email: string, body: Body, key = randomUUID()) =>
    http().post(`/api/v1/${path}`).set(await as(email)).set('Idempotency-Key', key).send(body);
  const balance = async (productId: string, locationId: string) =>
    (await one<{ q: string } | undefined>(
      `SELECT trim_scale(quantity)::text AS q FROM stock_balances WHERE product_id = $1 AND location_id = $2`,
      [productId, locationId],
    )) ?? { q: '0' };
  const receive = async (productId: string, slot: string, quantity: string, warehouseId = hq) =>
    (await postDoc('stock-in', ADMIN, { warehouseId, lines: [{ productId, toLocationId: slot, quantity }] }).then(status(201))).body;
  const receiveAsset = async (slot: string, serial: string, warehouseId = hq) => {
    const doc = (await postDoc('stock-in', ADMIN, { warehouseId, lines: [{ productId: notebook, toLocationId: slot, quantity: '1', serialNumbers: [serial] }] }).then(status(201))).body;
    return { doc, assetId: doc.items[0].assetId as string };
  };
  const issue = async (lines: Body[], warehouseId = hq) =>
    (await postDoc('stock-out', ADMIN, { warehouseId, requesterId: employeeId, purpose: 'test', lines }).then(status(201))).body;
  const asset = (id: string) =>
    one<{ status: string; warehouse_id: string | null; location_id: string | null; current_holder_id: string | null; condition: string; voided_at: Date | null; retirement_code: string | null }>(
      'SELECT status, warehouse_id, location_id, current_holder_id, condition, voided_at, retirement_code FROM assets WHERE id = $1',
      [id],
    );
  const freshSlot = async (warehouseId: string, exclude: string[]) =>
    (
      await one<{ id: string }>(
        `SELECT l.id FROM warehouse_locations l
          WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL AND NOT (l.id = ANY($2::uuid[]))
            AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
            AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.location_id = l.id)
          ORDER BY l.full_code LIMIT 1`,
        [warehouseId, exclude],
      )
    ).id;

  beforeAll(async () => {
    db = await createTestDatabase('movements');
    service = createDatabaseService(db.url, 10);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { DATABASE_POOL_MAX: '30' });

    hq = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-HQ'`)).id;
    itWh = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-IT'`)).id;
    cnx = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-CNX'`)).id;
    // WH-BKK-IT seeds only capped slots: lift the cap on three of them so the
    // cross-warehouse tests are not limited by slot capacity.
    await service.query(
      `UPDATE warehouse_locations SET capacity = NULL, capacity_unit_id = NULL
        WHERE id IN (SELECT id FROM warehouse_locations
                      WHERE warehouse_id = $1 AND level = 'SLOT' AND is_active
                      ORDER BY full_code DESC LIMIT 3)`,
      [itWh],
    );
    const emptySlots = async (warehouseId: string, n: number) =>
      (
        await service.query<{ id: string }>(
          `SELECT l.id FROM warehouse_locations l
            WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active AND l.capacity IS NULL
              AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
              AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.location_id = l.id)
            ORDER BY l.full_code LIMIT ${n}`,
          [warehouseId],
        )
      ).rows.map((r) => r.id);
    slots = await emptySlots(hq, 12);
    expect(slots.length).toBe(12);
    itSlots = await emptySlots(itWh, 3);
    expect(itSlots.length).toBe(3);
    cnxSlot = (await emptySlots(cnx, 1))[0];
    mouse = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'ACC-MOUSE-USB'`)).id;
    cable = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'SP-LAN-C6'`)).id;
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    employeeId = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [EMPLOYEE])).id;
  });

  afterEach(async () => {
    expect(await service.withTransaction((c) => checkIntegrity(c))).toEqual({ reconciliationMismatches: 0, assetBalanceMismatches: 0, negativeBalances: 0, openAssignmentsWithoutHolder: 0, repairStatusMismatches: 0, lotMismatches: 0 });
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  // --- transfers -----------------------------------------------------------------------------------

  describe('transfers', () => {
    it('moves stock slot to slot, with one OUT and one IN per line', async () => {
      await receive(mouse, slots[0], '10');
      await receive(mouse, slots[0], '10');
      const doc = (
        await postDoc('transfers', STAFF_BKK, { fromWarehouseId: hq, toWarehouseId: hq, remarks: 'จัดชั้นใหม่', lines: [{ productId: mouse, fromLocationId: slots[0], toLocationId: slots[1], quantity: '4' }] }).then(status(201))
      ).body;
      expect(doc).toMatchObject({ type: 'TRANSFER', status: 'POSTED', warehouseId: hq, toWarehouseId: hq, totalQuantity: '4' });
      expect(doc.transactionNo).toMatch(/^TRF-\d{4}-\d{6}$/);
      expect(doc.items[0]).toMatchObject({ fromLocationId: slots[0], toLocationId: slots[1], quantity: '4' });
      expect(await balance(mouse, slots[0])).toEqual({ q: '16' });
      expect(await balance(mouse, slots[1])).toEqual({ q: '4' });
      const { rows } = await service.query(
        `SELECT direction, trim_scale(quantity)::text AS q, trim_scale(balance_qty_after)::text AS b FROM stock_ledger WHERE transaction_id = $1 ORDER BY direction`,
        [doc.id],
      );
      expect(rows).toEqual([
        { direction: 'IN', q: '4', b: '4' },
        { direction: 'OUT', q: '4', b: '16' },
      ]);
      const audit = await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'TRANSFER.POST' AND entity_id = $1`, [doc.id]);
      expect(audit.n).toBe(1);
    });

    it('moves an asset to another warehouse and validates the request', async () => {
      const { assetId } = await receiveAsset(slots[2], 'TRF-NB-1');
      const doc = (
        await postDoc('transfers', STAFF_BKK, { fromWarehouseId: hq, toWarehouseId: itWh, lines: [{ productId: notebook, assetId, toLocationId: itSlots[0] }] }).then(status(201))
      ).body;
      expect(doc.items[0]).toMatchObject({ assetId, fromLocationId: slots[2], toLocationId: itSlots[0], quantity: '1' });
      expect(await asset(assetId)).toMatchObject({ status: 'IN_STOCK', warehouse_id: itWh, location_id: itSlots[0] });
      expect(await balance(notebook, itSlots[0])).toEqual({ q: '1' });
      const history = await one<{ event_type: string; from_location_id: string }>(`SELECT event_type, from_location_id FROM asset_history WHERE asset_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [assetId]);
      expect(history).toEqual({ event_type: 'TRANSFERRED', from_location_id: slots[2] });

      // No operate access to CNX
      const denied = await postDoc('transfers', STAFF_BKK, { fromWarehouseId: hq, toWarehouseId: cnx, lines: [{ productId: mouse, fromLocationId: slots[0], toLocationId: cnxSlot, quantity: '1' }] });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      // Same slot both ends
      const same = await postDoc('transfers', ADMIN, { fromWarehouseId: hq, toWarehouseId: hq, lines: [{ productId: mouse, fromLocationId: slots[0], toLocationId: slots[0], quantity: '1' }] });
      expect(same.status).toBe(400);
      // A slot that gives and receives the same product in one document
      const clash = await postDoc('transfers', ADMIN, {
        fromWarehouseId: hq,
        toWarehouseId: hq,
        lines: [
          { productId: mouse, fromLocationId: slots[0], toLocationId: slots[1], quantity: '1' },
          { productId: mouse, fromLocationId: slots[1], toLocationId: slots[0], quantity: '1' },
        ],
      });
      expect(clash.status).toBe(400);
      // Asset no longer in the source warehouse
      const gone = await postDoc('transfers', ADMIN, { fromWarehouseId: hq, toWarehouseId: hq, lines: [{ productId: notebook, assetId, toLocationId: slots[3] }] });
      expect(gone.status).toBe(409);
      expect(gone.body.code).toBe('ASSET_NOT_AVAILABLE');
      // More than on hand
      const short = await postDoc('transfers', ADMIN, { fromWarehouseId: hq, toWarehouseId: hq, lines: [{ productId: mouse, fromLocationId: slots[1], toLocationId: slots[3], quantity: '5' }] });
      expect(short.status).toBe(409);
      expect(short.body.code).toBe('INSUFFICIENT_STOCK');
    });

    it('is atomic: a failure while posting the last ledger row leaves nothing changed', async () => {
      const from = slots[4];
      const target = slots[5];
      await receive(mouse, from, '5');
      await receive(cable, from, '20');
      const before = { mouse: await balance(mouse, from), cable: await balance(cable, from) };
      const docsBefore = await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions WHERE transaction_type = 'TRANSFER'`);
      // Simulate a crash in the middle of posting: the IN row of the cable line fails after the other rows went in.
      await service.query(`
        CREATE FUNCTION test_fail_in() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'simulated failure' USING ERRCODE = 'check_violation'; END $$;
        CREATE TRIGGER test_fail_in BEFORE INSERT ON stock_ledger FOR EACH ROW
          WHEN (NEW.direction = 'IN' AND NEW.location_id = '${target}' AND NEW.product_id = '${cable}') EXECUTE FUNCTION test_fail_in();`);
      try {
        const res = await postDoc('transfers', ADMIN, {
          fromWarehouseId: hq,
          toWarehouseId: hq,
          lines: [
            { productId: mouse, fromLocationId: from, toLocationId: target, quantity: '5' },
            { productId: cable, fromLocationId: from, toLocationId: target, quantity: '7.5' },
          ],
        });
        expect(res.status).toBe(422);
      } finally {
        await service.query('DROP TRIGGER test_fail_in ON stock_ledger; DROP FUNCTION test_fail_in();');
      }
      expect({ mouse: await balance(mouse, from), cable: await balance(cable, from) }).toEqual(before);
      expect(await balance(mouse, target)).toEqual({ q: '0' });
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions WHERE transaction_type = 'TRANSFER'`)).n).toBe(docsBefore.n);
      // The same document goes through once nothing fails.
      await postDoc('transfers', ADMIN, {
        fromWarehouseId: hq,
        toWarehouseId: hq,
        lines: [
          { productId: mouse, fromLocationId: from, toLocationId: target, quantity: '5' },
          { productId: cable, fromLocationId: from, toLocationId: target, quantity: '7.5' },
        ],
      }).then(status(201));
      expect(await balance(cable, target)).toEqual({ q: '7.5' });
    });

    it('runs transfers A->B and B->A at the same time without deadlocks', async () => {
      const a = slots[6];
      const b = itSlots[1];
      await receive(mouse, a, '50');
      await receive(mouse, b, '50', itWh);
      const warn = jest.spyOn(Logger.prototype, 'warn');
      try {
        const results = await Promise.all(
          Array.from({ length: 30 }, (_, i) =>
            i % 2
              ? postDoc('transfers', STAFF_BKK, { fromWarehouseId: hq, toWarehouseId: itWh, lines: [{ productId: mouse, fromLocationId: a, toLocationId: b, quantity: '1' }] })
              : postDoc('transfers', STAFF_BKK, { fromWarehouseId: itWh, toWarehouseId: hq, lines: [{ productId: mouse, fromLocationId: b, toLocationId: a, quantity: '1' }] }),
          ),
        );
        expect(results.map((r) => r.status)).toEqual(Array(30).fill(201));
        const retries = warn.mock.calls.filter((c) => String(c[0]).includes('40P01'));
        expect(retries).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
      expect(await balance(mouse, a)).toEqual({ q: '50' });
      expect(await balance(mouse, b)).toEqual({ q: '50' });
    });
  });

  // --- returns -------------------------------------------------------------------------------------

  describe('returns', () => {
    it('returns issued goods and refuses returning more than is out', async () => {
      const slot = slots[7];
      await receive(mouse, slot, '10');
      const out = await issue([{ productId: mouse, fromLocationId: slot, quantity: '5' }]);
      const line = out.items[0].id;
      const returnable = await http().get(`/api/v1/returns/returnable?requesterId=${employeeId}`).set(await as(STAFF_BKK)).expect(200);
      expect(returnable.body.find((r: { itemId: string }) => r.itemId === line)).toMatchObject({ remainingQuantity: '5', transactionNo: out.transactionNo });

      const first = (
        await postDoc('returns', STAFF_BKK, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: line, toLocationId: slot, quantity: '3', condition: 'GOOD' }] }).then(status(201))
      ).body;
      expect(first).toMatchObject({ type: 'RETURN', requesterId: employeeId, referenceTransactionId: out.id, totalQuantity: '3' });
      expect(first.transactionNo).toMatch(/^RTN-/);
      expect(first.items[0]).toMatchObject({ referenceItemId: line, condition: 'GOOD' });
      expect((await one<{ r: string }>(`SELECT trim_scale(returned_quantity)::text AS r FROM stock_transaction_items WHERE id = $1`, [line])).r).toBe('3');

      const over = await postDoc('returns', STAFF_BKK, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: line, toLocationId: slot, quantity: '3', condition: 'GOOD' }] });
      expect(over.status).toBe(409);
      expect(over.body.code).toBe('RETURN_EXCEEDS_ISSUED');
      expect(over.body.details).toMatchObject({ remaining: '2', requested: '3' });
      // Split over two lines of one document is checked as a whole too
      const split = await postDoc('returns', STAFF_BKK, {
        warehouseId: hq,
        requesterId: employeeId,
        lines: [
          { referenceItemId: line, toLocationId: slot, quantity: '2', condition: 'GOOD' },
          { referenceItemId: line, toLocationId: slots[8], quantity: '1', condition: 'GOOD' },
        ],
      });
      expect(split.status).toBe(409);
      // Someone else's issue
      const wrongPerson = await postDoc('returns', STAFF_BKK, {
        warehouseId: hq,
        requesterId: (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [STAFF_CNX])).id,
        lines: [{ referenceItemId: line, toLocationId: slot, quantity: '1', condition: 'GOOD' }],
      });
      expect(wrongPerson.status).toBe(400);

      await postDoc('returns', STAFF_BKK, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: line, toLocationId: slot, quantity: '2', condition: 'FAIR' }] }).then(status(201));
      expect(await balance(mouse, slot)).toEqual({ q: '10' });
      const after = await http().get(`/api/v1/returns/returnable?requesterId=${employeeId}`).set(await as(ADMIN)).expect(200);
      expect(after.body.some((r: { itemId: string }) => r.itemId === line)).toBe(false);
    });

    it('accepts exactly what is out when returns race each other', async () => {
      const slot = slots[8];
      await receive(mouse, slot, '4');
      const out = await issue([{ productId: mouse, fromLocationId: slot, quantity: '4' }]);
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          postDoc('returns', ADMIN, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: out.items[0].id, toLocationId: slot, quantity: '1', condition: 'GOOD' }] }),
        ),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(4);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'RETURN_EXCEEDS_ISSUED')).toBe(true);
      expect(await balance(mouse, slot)).toEqual({ q: '4' });
    });

    it('returns an asset: closes the assignment; a broken one comes back DAMAGED and cannot be issued until inspected', async () => {
      const { assetId } = await receiveAsset(slots[9], 'RTN-NB-1');
      const out = await issue([{ productId: notebook, assetId }]);
      const doc = (
        await postDoc('returns', STAFF_BKK, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: out.items[0].id, toLocationId: slots[9], condition: 'BROKEN', remarks: 'จอแตก' }] }).then(status(201))
      ).body;
      expect(await asset(assetId)).toMatchObject({ status: 'DAMAGED', condition: 'BROKEN', location_id: slots[9], current_holder_id: null });
      const history = await one<{ from_status: string; to_status: string }>(
        `SELECT from_status, to_status FROM asset_history WHERE asset_id = $1 AND event_type = 'RETURNED'`,
        [assetId],
      );
      expect(history).toEqual({ from_status: 'ASSIGNED', to_status: 'DAMAGED' });
      // DAMAGED cannot be issued (API refuses; the database state machine refuses any writer).
      const blocked = await postDoc('stock-out', ADMIN, { warehouseId: hq, requesterId: employeeId, purpose: 'test', lines: [{ productId: notebook, assetId }] });
      expect(blocked.status).toBe(409);
      expect(blocked.body).toMatchObject({ code: 'ASSET_NOT_AVAILABLE', details: { status: 'DAMAGED' } });
      const avail = await http().get('/api/v1/inventory/availability').query({ productId: notebook, warehouseId: hq }).set(await as(ADMIN)).expect(200);
      expect(avail.body.assets.map((a: { id: string }) => a.id)).not.toContain(assetId);
      const assignment = await one<{ return_transaction_id: string; condition_on_return: string }>(
        'SELECT return_transaction_id, condition_on_return FROM asset_assignments WHERE asset_id = $1',
        [assetId],
      );
      expect(assignment).toEqual({ return_transaction_id: doc.id, condition_on_return: 'BROKEN' });
      const again = await postDoc('returns', STAFF_BKK, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: out.items[0].id, toLocationId: slots[9], condition: 'GOOD' }] });
      expect(again.status).toBe(409);
      // Inspected and usable: the condition edit puts it back IN_STOCK (STATUS_CHANGED history), ready for the tests below
      const fixed = await http().patch(`/api/v1/assets/${assetId}`).set(await as(ADMIN)).send({ condition: 'FAIR' }).expect(200);
      expect(fixed.body).toMatchObject({ status: 'IN_STOCK', condition: 'FAIR' });
    });
  });

  // --- adjustments ---------------------------------------------------------------------------------

  describe('adjustments', () => {
    it('sets a new quantity, keeps before / after and refuses stale or empty changes', async () => {
      const slot = slots[10];
      await receive(mouse, slot, '10');
      const down = (
        await postDoc('adjustments', ADMIN, {
          warehouseId: hq,
          lines: [{ productId: mouse, locationId: slot, newQuantity: '7', expectedQuantity: '10', reasonCode: 'DAMAGED', reason: 'กล่องเปียกน้ำ' }],
        }).then(status(201))
      ).body;
      expect(down).toMatchObject({ type: 'ADJUSTMENT', totalQuantity: '3' });
      expect(down.items[0]).toMatchObject({ fromLocationId: slot, toLocationId: null, quantity: '3', reasonCode: 'DAMAGED', qtyBefore: '10', qtyAfter: '7' });

      const stale = await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, locationId: slot, newQuantity: '5', expectedQuantity: '10', reasonCode: 'LOST', reason: 'หาไม่เจอ' }] });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('BALANCE_CHANGED');
      const same = await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, locationId: slot, newQuantity: '7', reasonCode: 'OTHER', reason: 'ไม่มีอะไร' }] });
      expect(same.status).toBe(400);

      const up = (await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, locationId: slot, newQuantity: '9', reasonCode: 'FOUND', reason: 'พบเพิ่ม' }] }).then(status(201))).body;
      expect(up.items[0]).toMatchObject({ toLocationId: slot, quantity: '2', qtyBefore: '7', qtyAfter: '9' });
      expect(await balance(mouse, slot)).toEqual({ q: '9' });

      // No adjust access / no permission
      const staff = await postDoc('adjustments', STAFF_BKK, { warehouseId: hq, lines: [{ productId: mouse, locationId: slot, newQuantity: '1', reasonCode: 'LOST', reason: 'หาย' }] });
      expect(staff.status).toBe(403);
    });

    it('writes off a lost asset and brings it back when found', async () => {
      const { assetId } = await receiveAsset(slots[11], 'ADJ-NB-1');
      const lost = await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: notebook, assetId, newQuantity: '0', reasonCode: 'LOST', reason: 'หายจากชั้นวาง' }] }).then(status(201));
      expect(lost.body.items[0]).toMatchObject({ assetId, fromLocationId: slots[11], qtyBefore: '1', qtyAfter: '0', reasonCode: 'LOST' });
      expect(await asset(assetId)).toMatchObject({ status: 'RETIRED', retirement_code: 'LOST', location_id: null, warehouse_id: hq });
      const wrongReason = await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: notebook, assetId, newQuantity: '1', locationId: slots[11], reasonCode: 'OTHER', reason: 'เจอ' }] });
      expect(wrongReason.status).toBe(400);
      const found = await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: notebook, assetId, newQuantity: '1', locationId: slots[11], reasonCode: 'FOUND', reason: 'เจอในห้องประชุม' }] }).then(status(201));
      expect(found.body.items[0]).toMatchObject({ toLocationId: slots[11] });
      expect(await asset(assetId)).toMatchObject({ status: 'IN_STOCK', location_id: slots[11] });
      expect(await balance(notebook, slots[11])).toEqual({ q: '1' });
    });
  });

  // --- reversals -----------------------------------------------------------------------------------

  describe('reversals', () => {
    const reverse = async (id: string, email = ADMIN, key = randomUUID(), reason = 'บันทึกผิด') =>
      http().post(`/api/v1/stock-transactions/${id}/reverse`).set(await as(email)).set('Idempotency-Key', key).send({ reason });

    it('reverses a receipt once; a second reversal (also concurrent) is refused', async () => {
      const slot = await freshSlot(hq, slots);
      const doc = await receive(mouse, slot, '6');
      const detail = await http().get(`/api/v1/stock-transactions/${doc.id}`).set(await as(ADMIN)).expect(200);
      expect(detail.body.canReverse).toBe(true);
      const staffView = await http().get(`/api/v1/stock-transactions/${doc.id}`).set(await as(STAFF_BKK)).expect(200);
      expect(staffView.body.canReverse).toBe(false);
      expect((await reverse(doc.id, STAFF_BKK)).status).toBe(403);

      const results = await Promise.all(Array.from({ length: 6 }, () => reverse(doc.id)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'ALREADY_REVERSED')).toBe(true);
      const rev = results.find((r) => r.status === 201)!.body;
      expect(rev).toMatchObject({ type: 'REVERSAL', reversalOfId: doc.id, reversalOfNo: doc.transactionNo, reversalReason: 'บันทึกผิด', totalQuantity: '6' });
      expect(rev.transactionNo).toMatch(/^REV-/);
      expect(await balance(mouse, slot)).toEqual({ q: '0' });
      const original = await http().get(`/api/v1/stock-transactions/${doc.id}`).set(await as(ADMIN)).expect(200);
      expect(original.body).toMatchObject({ status: 'REVERSED', reversedById: rev.id, canReverse: false });

      const again = await reverse(doc.id);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('ALREADY_REVERSED');
      const ofReversal = await reverse(rev.id);
      expect(ofReversal.status).toBe(409);
      expect(ofReversal.body).toMatchObject({ code: 'REVERSAL_NOT_ALLOWED', details: { reason: 'IS_REVERSAL' } });
    });

    it('refuses to reverse a receipt whose stock was issued, and an issue that was partly returned', async () => {
      const slot = await freshSlot(hq, slots);
      const receipt = await receive(mouse, slot, '3');
      const out = await issue([{ productId: mouse, fromLocationId: slot, quantity: '2' }]);
      const r1 = await reverse(receipt.id);
      expect(r1.status).toBe(409);
      expect(r1.body.code).toBe('INSUFFICIENT_STOCK');

      const ret = (await postDoc('returns', ADMIN, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: out.items[0].id, toLocationId: slot, quantity: '1', condition: 'GOOD' }] }).then(status(201))).body;
      const r2 = await reverse(out.id);
      expect(r2.status).toBe(409);
      expect(r2.body).toMatchObject({ code: 'REVERSAL_NOT_ALLOWED', details: { reason: 'HAS_RETURNS' } });
      // Reverse the return first, then the issue.
      await reverse(ret.id).then(status(201));
      expect((await one<{ r: string }>(`SELECT trim_scale(returned_quantity)::text AS r FROM stock_transaction_items WHERE id = $1`, [out.items[0].id])).r).toBe('0');
      await reverse(out.id).then(status(201));
      expect(await balance(mouse, slot)).toEqual({ q: '3' });
      // Now the receipt can go
      await reverse(receipt.id).then(status(201));
      expect(await balance(mouse, slot)).toEqual({ q: '0' });
    });

    it('reverses the return of an asset returned DAMAGED: back to its holder in its earlier condition', async () => {
      const slot = await freshSlot(hq, slots);
      const { assetId } = await receiveAsset(slot, 'REV-DMG-1');
      const before = (await asset(assetId)).condition;
      const out = await issue([{ productId: notebook, assetId }]);
      const ret = (
        await postDoc('returns', ADMIN, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: out.items[0].id, toLocationId: slot, condition: 'BROKEN' }] }).then(status(201))
      ).body;
      expect(await asset(assetId)).toMatchObject({ status: 'DAMAGED', condition: 'BROKEN' });

      // Without the reversal the database still refuses DAMAGED -> ASSIGNED.
      await expect(
        service.query(`UPDATE assets SET status = 'ASSIGNED', location_id = NULL, current_holder_id = $2 WHERE id = $1`, [assetId, employeeId]),
      ).rejects.toMatchObject({ message: expect.stringMatching(/DAMAGED/) });

      const rev = await reverse(ret.id).then(status(201));
      expect(rev.body).toMatchObject({ type: 'REVERSAL', reversalOfId: ret.id });
      expect(await asset(assetId)).toMatchObject({ status: 'ASSIGNED', condition: before, location_id: null, current_holder_id: employeeId });
      const assignment = await one<{ returned_at: Date | null; condition_on_return: string | null }>(
        'SELECT returned_at, condition_on_return FROM asset_assignments WHERE asset_id = $1',
        [assetId],
      );
      expect(assignment).toEqual({ returned_at: null, condition_on_return: null });
      const history = await one<{ to_status: string; condition: string }>(
        `SELECT to_status, condition FROM asset_history WHERE asset_id = $1 AND transaction_id = $2`,
        [assetId, rev.body.id],
      );
      expect(history).toEqual({ to_status: 'ASSIGNED', condition: before });
      // The setting does not leak: the same transition outside a reversal is still refused.
      await expect(
        service.withTransaction(async (c) => {
          await c.query(`UPDATE assets SET status = 'IN_STOCK', location_id = $2, current_holder_id = NULL, current_department_id = NULL, condition = 'BROKEN' WHERE id = $1`, [assetId, slot]);
        }),
      ).rejects.toBeDefined();
      // Then the issue itself can be reversed as usual.
      await reverse(out.id).then(status(201));
      expect(await asset(assetId)).toMatchObject({ status: 'IN_STOCK', location_id: slot, current_holder_id: null });
    });

    it('reverses asset documents: issue, transfer, receipt (serial reusable) and refuses a disposal', async () => {
      const slot = await freshSlot(hq, slots);
      const { doc: receipt, assetId } = await receiveAsset(slot, 'REV-NB-1');
      const out = await issue([{ productId: notebook, assetId }]);
      await reverse(out.id).then(status(201));
      expect(await asset(assetId)).toMatchObject({ status: 'IN_STOCK', location_id: slot, current_holder_id: null });
      expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM asset_assignments WHERE asset_id = $1 AND returned_at IS NULL`, [assetId])).n).toBe(0);

      const transfer = (await postDoc('transfers', ADMIN, { fromWarehouseId: hq, toWarehouseId: itWh, lines: [{ productId: notebook, assetId, toLocationId: itSlots[2] }] }).then(status(201))).body;
      await reverse(transfer.id).then(status(201));
      expect(await asset(assetId)).toMatchObject({ status: 'IN_STOCK', warehouse_id: hq, location_id: slot });

      await reverse(receipt.id).then(status(201));
      const voided = await asset(assetId);
      expect(voided.status).toBe('DISPOSED');
      expect(voided.voided_at).not.toBeNull();
      // The corrected receipt may use the same serial number
      await receiveAsset(slot, 'REV-NB-1');

      const { assetId: other } = await receiveAsset(await freshSlot(hq, [...slots, slot]), 'REV-NB-2');
      const disposal = await http()
        .post(`/api/v1/assets/${other}/dispose`)
        .set(await as(ADMIN))
        .set('Idempotency-Key', randomUUID())
        .send({ method: 'SCRAPPED', reason: 'เสียซ่อมไม่ได้' })
        .then(status(201));
      const r = await reverse(disposal.body.transactionId);
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'REVERSAL_NOT_ALLOWED', details: { reason: 'ASSET_DISPOSED' } });
    });
  });

  // --- stock counts --------------------------------------------------------------------------------

  describe('stock counts', () => {
    const counts = (path = '') => `/api/v1/stock-counts${path}`;

    it('counts with movements during the count and posts only the real variance', async () => {
      const slot = await freshSlot(hq, slots);
      await receive(mouse, slot, '10');
      const { assetId } = await receiveAsset(slot, 'CNT-NB-1');
      const created = await http().post(counts()).set(await as(STAFF_BKK)).send({ warehouseId: hq, scopeLocationId: slot, isBlind: true }).expect(201);
      expect(created.body).toMatchObject({ status: 'DRAFT', isBlind: true, actions: { start: true, post: false } });
      expect(created.body.countNo).toMatch(/^CNT-/);
      const busy = await http().post(counts()).set(await as(ADMIN)).send({ warehouseId: hq }).expect(409);
      expect(busy.body.code).toBe('COUNT_SCOPE_BUSY');

      const id = created.body.id;
      const started = await http().post(counts(`/${id}/start`)).set(await as(STAFF_BKK)).expect(200);
      expect(started.body).toMatchObject({ status: 'IN_PROGRESS', summary: { totalLines: 2, countedLines: 0, varianceLines: null } });
      const items = (await http().get(counts(`/${id}/items`)).set(await as(STAFF_BKK)).expect(200)).body.data as { id: string; assetId: string | null; systemQty: string | null }[];
      expect(items.every((i) => i.systemQty === null)).toBe(true); // blind
      const mouseLine = items.find((i) => !i.assetId)!.id;
      const assetLine = items.find((i) => i.assetId === assetId)!.id;

      // Issued before the line is counted: part of what the counter sees.
      await issue([{ productId: mouse, fromLocationId: slot, quantity: '3' }]);
      await http().patch(counts(`/${id}/items`)).set(await as(STAFF_BKK)).send({ items: [{ itemId: mouseLine, countedQty: '7' }] }).expect(200);
      // Issued after counting: stays on top of the adjustment.
      await issue([{ productId: mouse, fromLocationId: slot, quantity: '2' }]);

      const incomplete = await http().post(counts(`/${id}/complete`)).set(await as(STAFF_BKK)).expect(409);
      expect(incomplete.body.code).toBe('COUNT_INCOMPLETE');
      await http().patch(counts(`/${id}/items`)).set(await as(STAFF_BKK)).send({ items: [{ itemId: assetLine, countedQty: '0' }] }).expect(200);
      const completed = await http().post(counts(`/${id}/complete`)).set(await as(STAFF_BKK)).expect(200);
      expect(completed.body).toMatchObject({ status: 'COMPLETED', summary: { countedLines: 2, varianceLines: 1 }, actions: { post: false } });

      const visible = (await http().get(counts(`/${id}/items?hasVariance=true`)).set(await as(ADMIN)).expect(200)).body.data;
      expect(visible).toHaveLength(1);
      expect(visible[0]).toMatchObject({ assetId, bookQty: '1', countedQty: '0', varianceQty: '-1' });

      // WS without adjust access cannot post
      await http().post(counts(`/${id}/post`)).set(await as(STAFF_BKK)).expect(403);
      const posted = await http().post(counts(`/${id}/post`)).set(await as(ADMIN)).expect(200);
      expect(posted.body).toMatchObject({ adjustedLines: 1, notes: [], count: { status: 'POSTED' } });
      expect(posted.body.transactionNo).toMatch(/^CNA-/);
      expect(await balance(mouse, slot)).toEqual({ q: '5' });
      expect(await asset(assetId)).toMatchObject({ status: 'RETIRED', retirement_code: 'LOST', location_id: null });
      const adj = await one<{ reason_code: string; stock_count_id: string }>(`SELECT reason_code, stock_count_id FROM stock_adjustments WHERE transaction_id = $1`, [posted.body.transactionId]);
      expect(adj).toEqual({ reason_code: 'COUNT_VARIANCE', stock_count_id: id });

      const twice = await http().post(counts(`/${id}/post`)).set(await as(ADMIN)).expect(409);
      expect(twice.body.code).toBe('COUNT_INVALID_STATUS');
      // Lines of a posted count are frozen in the database too
      await expect(service.query(`UPDATE stock_count_items SET remarks = 'x' WHERE stock_count_id = $1`, [id])).rejects.toMatchObject({ hint: 'COUNT_INVALID_STATUS' });
    });

    it('scans products and a found asset, never adjusts below zero, and posts once under concurrency', async () => {
      const slot = await freshSlot(hq, slots);
      await receive(mouse, slot, '10');
      const { assetId } = await receiveAsset(await freshSlot(hq, [...slots, slot]), 'CNT-NB-2');
      await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: notebook, assetId, newQuantity: '0', reasonCode: 'LOST', reason: 'หาไม่พบ' }] }).then(status(201));

      const id = (await http().post(counts()).set(await as(ADMIN)).send({ warehouseId: hq, scopeLocationId: slot }).expect(201)).body.id;
      await http().post(counts(`/${id}/start`)).set(await as(ADMIN)).expect(200);
      const scan1 = await http().post(counts(`/${id}/items/scan`)).set(await as(STAFF_BKK)).send({ locationId: slot, code: 'ACC-MOUSE-USB', quantity: '4' }).expect(200);
      expect(scan1.body).toMatchObject({ countedQty: '4', bookQty: '10', varianceQty: '-6' });
      const scan2 = await http().post(counts(`/${id}/items/scan`)).set(await as(STAFF_BKK)).send({ locationId: slot, code: 'ACC-MOUSE-USB', quantity: '2' }).expect(200);
      expect(scan2.body.countedQty).toBe('6');
      const found = await http().post(counts(`/${id}/items/scan`)).set(await as(STAFF_BKK)).send({ locationId: slot, code: 'CNT-NB-2' }).expect(200);
      expect(found.body).toMatchObject({ assetId, isUnexpected: true, countedQty: '1', bookQty: '0' });
      const outside = await http().post(counts(`/${id}/items/scan`)).set(await as(STAFF_BKK)).send({ locationId: slots[0], code: 'ACC-MOUSE-USB' }).expect(422);
      expect(outside.body.code).toBe('COUNT_ITEM_NOT_IN_SCOPE');

      // 8 more issued after counting: only 2 can still be taken off -> clamped at zero
      await issue([{ productId: mouse, fromLocationId: slot, quantity: '8' }]);
      await http().post(counts(`/${id}/complete`)).set(await as(ADMIN)).expect(200);
      const results = await Promise.all(Array.from({ length: 5 }, async () => http().post(counts(`/${id}/post`)).set(await as(ADMIN))));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'COUNT_INVALID_STATUS')).toBe(true);
      const ok = results.find((r) => r.status === 200)!.body;
      expect(ok.adjustedLines).toBe(2);
      expect(ok.notes).toEqual([{ itemId: scan1.body.id, reason: 'CLAMPED_TO_ZERO' }]);
      expect(await balance(mouse, slot)).toEqual({ q: '0' });
      expect(await asset(assetId)).toMatchObject({ status: 'IN_STOCK', location_id: slot });

      // The count adjustment can be reversed like any document
      await http().post(`/api/v1/stock-transactions/${ok.transactionId}/reverse`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send({ reason: 'นับผิดรอบ' }).then(status(201));
      expect(await asset(assetId)).toMatchObject({ status: 'RETIRED', retirement_code: 'LOST' });
    });

    it('records the condition of counted assets and applies it when posting (IN_STOCK <-> DAMAGED, found assets)', async () => {
      const slot = await freshSlot(hq, slots);
      await receive(cable, slot, '2');
      const { assetId: onShelf } = await receiveAsset(slot, 'CND-NB-1');
      const { assetId: lost } = await receiveAsset(slot, 'CND-NB-2'); // written off below, then found in the same slot
      await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: notebook, assetId: lost, newQuantity: '0', reasonCode: 'LOST', reason: 'หาไม่พบ' }] }).then(status(201));
      const before = (await asset(onShelf)).condition;

      const id = (await http().post(counts()).set(await as(ADMIN)).send({ warehouseId: hq, scopeLocationId: slot }).expect(201)).body.id;
      await http().post(counts(`/${id}/start`)).set(await as(ADMIN)).expect(200);
      const items = (await http().get(counts(`/${id}/items`)).set(await as(STAFF_BKK)).expect(200)).body.data as Body[];
      const cableLine = items.find((i) => !i.assetId)!;
      const assetLine = items.find((i) => i.assetId === onShelf)!;
      expect(assetLine).toMatchObject({ countedCondition: null, assetCondition: before });
      expect(cableLine).toMatchObject({ countedCondition: null, assetCondition: null });

      // Condition only on an asset counted as found (1).
      const onQty = await http().patch(counts(`/${id}/items`)).set(await as(STAFF_BKK)).send({ items: [{ itemId: cableLine.id, countedQty: '2', condition: 'GOOD' }] }).expect(400);
      expect(onQty.body.details).toEqual([expect.objectContaining({ field: 'items.0.condition' })]);
      await http().patch(counts(`/${id}/items`)).set(await as(STAFF_BKK)).send({ items: [{ itemId: assetLine.id, countedQty: '0', condition: 'BROKEN' }] }).expect(400);
      await http().patch(counts(`/${id}/items`)).set(await as(STAFF_BKK)).send({ items: [{ itemId: assetLine.id, countedQty: '1', condition: 'WORN' }] }).expect(400);
      await http().post(counts(`/${id}/items/scan`)).set(await as(STAFF_BKK)).send({ locationId: slot, code: 'SP-LAN-C6', condition: 'GOOD' }).expect(400);

      const recorded = await http()
        .patch(counts(`/${id}/items`))
        .set(await as(STAFF_BKK))
        .send({ items: [{ itemId: cableLine.id, countedQty: '2' }, { itemId: assetLine.id, countedQty: '1', condition: 'BROKEN' }] })
        .expect(200);
      expect(recorded.body.find((i: Body) => i.id === assetLine.id)).toMatchObject({ countedQty: '1', countedCondition: 'BROKEN', assetCondition: before });
      const found = await http().post(counts(`/${id}/items/scan`)).set(await as(STAFF_BKK)).send({ locationId: slot, code: 'CND-NB-2', condition: 'DAMAGED' }).expect(200);
      expect(found.body).toMatchObject({ assetId: lost, isUnexpected: true, countedCondition: 'DAMAGED' });
      // Nothing changes before posting.
      expect(await asset(onShelf)).toMatchObject({ status: 'IN_STOCK', condition: before });

      await http().post(counts(`/${id}/complete`)).set(await as(ADMIN)).expect(200);
      const posted = await http().post(counts(`/${id}/post`)).set(await as(ADMIN)).expect(200);
      expect(posted.body).toMatchObject({ adjustedLines: 1, conditionChanges: 1, notes: [] });
      expect(await asset(onShelf)).toMatchObject({ status: 'DAMAGED', condition: 'BROKEN', location_id: slot });
      expect(await asset(lost)).toMatchObject({ status: 'DAMAGED', condition: 'DAMAGED', location_id: slot, retirement_code: null });
      expect(await balance(notebook, slot)).toEqual({ q: '2' });
      const history = await one<{ event_type: string; from_status: string; to_status: string; condition: string; details: Body }>(
        `SELECT event_type, from_status, to_status, condition, details FROM asset_history WHERE asset_id = $1 AND details->>'reasonCode' = 'COUNT_CONDITION'`,
        [onShelf],
      );
      expect(history).toMatchObject({ event_type: 'STATUS_CHANGED', from_status: 'IN_STOCK', to_status: 'DAMAGED', condition: 'BROKEN', details: { reasonCode: 'COUNT_CONDITION', changes: { condition: { from: before, to: 'BROKEN' } } } });
      const audit = await one<{ new_values: Body }>(`SELECT new_values FROM audit_logs WHERE action = 'STOCK_COUNT.POST' AND entity_id = $1`, [id]);
      expect(audit.new_values).toMatchObject({ conditionChanges: 1, adjustedLines: 1 });

      // Next count: inspected as usable -> back IN_STOCK; an asset moved before posting keeps its condition (note).
      const id2 = (await http().post(counts()).set(await as(ADMIN)).send({ warehouseId: hq, scopeLocationId: slot }).expect(201)).body.id;
      await http().post(counts(`/${id2}/start`)).set(await as(ADMIN)).expect(200);
      const items2 = (await http().get(counts(`/${id2}/items`)).set(await as(ADMIN)).expect(200)).body.data as Body[];
      const line = (assetId: string) => items2.find((i) => i.assetId === assetId)!.id;
      await http()
        .patch(counts(`/${id2}/items`))
        .set(await as(ADMIN))
        .send({
          items: [
            { itemId: items2.find((i) => !i.assetId)!.id, countedQty: '2' },
            { itemId: line(onShelf), countedQty: '1', condition: 'GOOD' },
            { itemId: line(lost), countedQty: '1', condition: 'FAIR' },
          ],
        })
        .expect(200);
      const elsewhere = itSlots[1];
      await postDoc('transfers', ADMIN, { fromWarehouseId: hq, toWarehouseId: itWh, lines: [{ productId: notebook, assetId: lost, toLocationId: elsewhere }] }).then(status(201));
      await http().post(counts(`/${id2}/complete`)).set(await as(ADMIN)).expect(200);
      const posted2 = await http().post(counts(`/${id2}/post`)).set(await as(ADMIN)).expect(200);
      expect(posted2.body).toMatchObject({ adjustedLines: 0, conditionChanges: 1, transactionId: null, notes: [{ itemId: line(lost), reason: 'ASSET_MOVED' }] });
      expect(await asset(onShelf)).toMatchObject({ status: 'IN_STOCK', condition: 'GOOD', location_id: slot });
      expect(await asset(lost)).toMatchObject({ status: 'DAMAGED', condition: 'DAMAGED', location_id: elsewhere });
    });

    it('enforces the life cycle: reopen, cancel, no changes after cancel', async () => {
      const slot = await freshSlot(hq, slots);
      await receive(cable, slot, '3');
      const id = (await http().post(counts()).set(await as(ADMIN)).send({ warehouseId: hq, scopeLocationId: slot }).expect(201)).body.id;
      const notStarted = await http().post(counts(`/${id}/complete`)).set(await as(ADMIN)).expect(409);
      expect(notStarted.body.code).toBe('COUNT_INVALID_STATUS');
      await http().post(counts(`/${id}/start`)).set(await as(ADMIN)).expect(200);
      const line = (await http().get(counts(`/${id}/items`)).set(await as(ADMIN)).expect(200)).body.data[0];
      await http().patch(counts(`/${id}/items`)).set(await as(ADMIN)).send({ items: [{ itemId: line.id, countedQty: '3.5' }] }).expect(200);
      await http().post(counts(`/${id}/complete`)).set(await as(ADMIN)).expect(200);
      await http().post(counts(`/${id}/reopen`)).set(await as(ADMIN)).expect(200);
      const fixed = await http().patch(counts(`/${id}/items`)).set(await as(ADMIN)).send({ items: [{ itemId: line.id, countedQty: '3' }] }).expect(200);
      expect(fixed.body[0]).toMatchObject({ countedQty: '3', varianceQty: '0' });
      const cancelled = await http().post(counts(`/${id}/cancel`)).set(await as(ADMIN)).send({ reason: 'ย้ายไปนับพร้อมทั้งคลัง' }).expect(200);
      expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'ย้ายไปนับพร้อมทั้งคลัง' });
      const late = await http().patch(counts(`/${id}/items`)).set(await as(ADMIN)).send({ items: [{ itemId: line.id, countedQty: '1' }] }).expect(409);
      expect(late.body.code).toBe('COUNT_INVALID_STATUS');
      // A new count of the same scope is possible again
      await http().post(counts()).set(await as(ADMIN)).send({ warehouseId: hq, scopeLocationId: slot }).expect(201);
      expect(await balance(cable, slot)).toEqual({ q: '3' });
    });
  });

  // --- V3 roles ------------------------------------------------------------------------------------

  describe('V3 roles: asset officer and technician', () => {
    it('lets an asset officer issue, move and take back an asset, but no quantity lines', async () => {
      const from = await freshSlot(hq, []);
      const { assetId } = await receiveAsset(from, `AO-SN-${randomUUID().slice(0, 8)}`);
      const moveTo = await freshSlot(hq, [from]);
      await postDoc('transfers', ASSET_OFFICER, { fromWarehouseId: hq, toWarehouseId: hq, lines: [{ productId: notebook, assetId, toLocationId: moveTo }] }).then(status(201));
      expect((await asset(assetId)).location_id).toBe(moveTo);

      const issued = (await postDoc('stock-out', ASSET_OFFICER, { warehouseId: hq, requesterId: employeeId, purpose: 'โน้ตบุ๊กพนักงานใหม่', lines: [{ productId: notebook, assetId }] }).then(status(201))).body;
      expect(await asset(assetId)).toMatchObject({ status: 'ASSIGNED', current_holder_id: employeeId });

      const returnable = (await http().get(`/api/v1/returns/returnable?requesterId=${employeeId}`).set(await as(ASSET_OFFICER)).expect(200)).body as { assetId: string | null }[];
      expect(returnable.length).toBeGreaterThan(0);
      expect(returnable.every((r) => r.assetId !== null)).toBe(true);
      await postDoc('returns', ASSET_OFFICER, { warehouseId: hq, requesterId: employeeId, lines: [{ referenceItemId: issued.items[0].id, toLocationId: moveTo, condition: 'GOOD' }] }).then(status(201));
      expect((await asset(assetId)).status).toBe('IN_STOCK');

      // Quantity lines need the general stock permissions.
      const slot = await freshSlot(hq, [from, moveTo]);
      await receive(mouse, slot, '5');
      const out = await postDoc('stock-out', ASSET_OFFICER, { warehouseId: hq, requesterId: employeeId, purpose: 'test', lines: [{ productId: mouse, fromLocationId: slot, quantity: '1' }] }).then(status(403));
      expect(out.body.details).toEqual({ reason: 'ASSET_ONLY', lines: [0] });
      const move = await postDoc('transfers', ASSET_OFFICER, { fromWarehouseId: hq, toWarehouseId: hq, lines: [{ productId: mouse, fromLocationId: slot, toLocationId: moveTo, quantity: '1' }] }).then(status(403));
      expect(move.body.details.reason).toBe('ASSET_ONLY');
      await postDoc('stock-in', ASSET_OFFICER, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slot, quantity: '1' }] }).then(status(403));
      expect(await balance(mouse, slot)).toEqual({ q: '5' });

      // Operate access is still per warehouse: CNX is view-only for the asset officer.
      await postDoc('stock-out', ASSET_OFFICER, { warehouseId: cnx, requesterId: employeeId, purpose: 'test', lines: [{ productId: notebook, assetId }] }).then(status(403));
    });

    it('lets a technician repair assets in any warehouse but not move stock or change the register', async () => {
      const { assetId } = await receiveAsset(cnxSlot, `TC-SN-${randomUUID().slice(0, 8)}`, cnx);
      const repair = (
        await http().post('/api/v1/repairs').set(await as(TECHNICIAN)).send({ assetId, problemType: 'HARDWARE_FAILURE', problemDetail: 'เปิดไม่ติด' }).expect(201)
      ).body;
      expect((await asset(assetId)).status).toBe('REPAIR_REQUESTED');
      for (const step of ['receive', 'start']) {
        await http().post(`/api/v1/repairs/${repair.id}/${step}`).set(await as(TECHNICIAN)).send({}).expect(200);
      }
      expect((await asset(assetId)).status).toBe('UNDER_REPAIR');
      await http().post(`/api/v1/repairs/${repair.id}/complete`).set(await as(TECHNICIAN)).send({ outcome: 'REPAIRED', result: 'เปลี่ยนอะแดปเตอร์', conditionAfter: 'GOOD' }).expect(200);
      expect((await asset(assetId)).status).toBe('REPAIRED');
      await http().post(`/api/v1/repairs/${repair.id}/close`).set(await as(TECHNICIAN)).send({}).expect(200);
      expect((await asset(assetId)).status).toBe('IN_STOCK');

      await postDoc('stock-out', TECHNICIAN, { warehouseId: cnx, requesterId: employeeId, purpose: 'test', lines: [{ productId: notebook, assetId }] }).then(status(403));
      await postDoc('transfers', TECHNICIAN, { fromWarehouseId: cnx, toWarehouseId: cnx, lines: [{ productId: notebook, assetId, toLocationId: cnxSlot }] }).then(status(403));
      await http().patch(`/api/v1/assets/${assetId}`).set(await as(TECHNICIAN)).send({ notes: 'x' }).expect(403);
      await http().get('/api/v1/repairs').set(await as(TECHNICIAN)).expect(200);
    });
  });
});
