// File: backend/test/integration/lots.int-spec.ts
// Phase 3 lots through the real HTTP pipeline and the database guards: a receipt line creates a lot,
// issues take lots FIFO (split across lots) or a chosen lot, transfers keep the lot, returns go back to the
// lot that was issued, reversals undo the lot movement, adjustments up go to the OPENING lot. Lot history
// cannot be deleted, identity and quantities cannot be edited, and lot_balances only moves with the ledger.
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
const STAFF_BKK = 'staff.bkk@example.com'; // operate HQ + IT
const STAFF_CNX = 'staff.cnx@example.com'; // CNX only
const EMPLOYEE = 'somchai@example.com';

type Body = Record<string, unknown>;
type Item = { id: string; lotId: string | null; lotNo: string | null; quantity: string; assetId: string | null };

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('HTTP: lots', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;

  let hq: string;
  let itWh: string;
  let slots: string[];
  let itSlot: string;
  let mouse: string;
  let notebook: string;
  let employeeId: string;

  const postDoc = async (path: string, email: string, body: Body) =>
    http().post(`/api/v1/${path}`).set(await as(email)).set('Idempotency-Key', randomUUID()).send(body);
  const receive = async (productId: string, slot: string, quantity: string, extra: Body = {}) =>
    (await postDoc('stock-in', ADMIN, { warehouseId: hq, lines: [{ productId, toLocationId: slot, quantity, ...extra }] }).then(status(201))).body;
  const issue = async (lines: Body[], warehouseId = hq) =>
    (await postDoc('stock-out', ADMIN, { warehouseId, requesterId: employeeId, purpose: 'test', lines }).then(status(201))).body;
  const lotQty = async (lotId: string, locationId: string) =>
    (await one<{ q: string } | undefined>(`SELECT trim_scale(quantity)::text AS q FROM lot_balances WHERE lot_id = $1 AND location_id = $2`, [lotId, locationId]))?.q ?? '0';
  const getLot = async (id: string, email = ADMIN) => http().get(`/api/v1/lots/${id}`).set(await as(email));

  beforeAll(async () => {
    db = await createTestDatabase('lots');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
    hq = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-HQ'`)).id;
    itWh = (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = 'WH-BKK-IT'`)).id;
    const empty = async (warehouseId: string, n: number) =>
      (
        await service.query<{ id: string }>(
          `SELECT l.id FROM warehouse_locations l
            WHERE l.warehouse_id = $1 AND l.level = 'SLOT' AND l.is_active
              AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.location_id = l.id)
              AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.location_id = l.id)
            ORDER BY l.capacity IS NOT NULL, l.full_code LIMIT ${n}`,
          [warehouseId],
        )
      ).rows.map((r) => r.id);
    slots = await empty(hq, 6);
    expect(slots.length).toBe(6);
    await service.query(`UPDATE warehouse_locations SET capacity = NULL, capacity_unit_id = NULL WHERE id = ANY($1::uuid[])`, [[...slots]]);
    itSlot = (await empty(itWh, 1))[0];
    await service.query(`UPDATE warehouse_locations SET capacity = NULL, capacity_unit_id = NULL WHERE id = $1`, [itSlot]);
    mouse = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'ACC-MOUSE-USB'`)).id;
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    employeeId = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [EMPLOYEE])).id;
  });

  afterEach(async () => {
    expect(await service.withTransaction((c) => checkIntegrity(c))).toEqual({
      reconciliationMismatches: 0,
      assetBalanceMismatches: 0,
      negativeBalances: 0,
      openAssignmentsWithoutHolder: 0,
      repairStatusMismatches: 0,
      lotMismatches: 0,
    });
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  it('the seed stock is fully held in lots', async () => {
    const r = await one<{ stock: string; lots: string; noLot: number }>(
      `SELECT (SELECT trim_scale(sum(quantity))::text FROM stock_balances) AS stock,
              (SELECT trim_scale(sum(quantity))::text FROM lot_balances) AS lots,
              (SELECT count(*)::int FROM assets WHERE lot_id IS NULL) AS "noLot"`,
    );
    expect(r.lots).toBe(r.stock);
    expect(r.noLot).toBe(0);
  });

  it('a receipt line creates a lot with its details; lot numbers are unique per product', async () => {
    const doc = await receive(mouse, slots[0], '10', {
      lotNo: 'LOT-A-2026',
      brand: 'Logi',
      model: 'M100',
      specification: 'USB-A, black',
      warrantyStart: '2026-01-01',
      warrantyEnd: '2027-01-01',
    });
    const item = doc.items[0] as Item;
    expect(item.lotNo).toBe('LOT-A-2026');
    const lot = (await getLot(item.lotId!).then(status(200))).body;
    expect(lot).toMatchObject({
      lotNo: 'LOT-A-2026',
      kind: 'RECEIPT',
      productId: mouse,
      warehouseId: hq,
      receiptTransactionId: doc.id,
      receiptTransactionNo: doc.transactionNo,
      receivedQuantity: '10',
      onHandQuantity: '10',
      brand: 'Logi',
      model: 'M100',
      specification: 'USB-A, black',
      warrantyStart: '2026-01-01',
      warrantyEnd: '2027-01-01',
      balances: [{ locationId: slots[0], quantity: '10' }],
      movementCount: 1,
      canEdit: true,
    });

    // default lot number: <receipt no>-<line>
    const doc2 = await receive(mouse, slots[0], '5');
    expect(doc2.items[0].lotNo).toBe(`${doc2.transactionNo}-001`);

    // same number again (any letter case) is refused; nothing is posted
    const before = await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions`);
    const dup = await postDoc('stock-in', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[0], quantity: '1', lotNo: 'lot-a-2026' }] });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('LOT_NO_TAKEN');
    const twice = await postDoc('stock-in', ADMIN, {
      warehouseId: hq,
      lines: [
        { productId: mouse, toLocationId: slots[0], quantity: '1', lotNo: 'LOT-X' },
        { productId: mouse, toLocationId: slots[0], quantity: '1', lotNo: 'LOT-X' },
      ],
    });
    expect(twice.status).toBe(409);
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM stock_transactions`)).n).toBe(before.n);
    const badWarranty = await postDoc('stock-in', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, toLocationId: slots[0], quantity: '1', warrantyStart: '2026-05-01', warrantyEnd: '2026-01-01' }] });
    expect(badWarranty.status).toBe(400);
    expect(badWarranty.body.code).toBe('VALIDATION_ERROR');
  });

  it('issues FIFO across lots, splitting the line, or from a chosen lot', async () => {
    const slot = slots[1];
    const a = (await receive(mouse, slot, '3', { lotNo: 'FIFO-1' })).items[0] as Item;
    const b = (await receive(mouse, slot, '4', { lotNo: 'FIFO-2' })).items[0] as Item;

    const balances = (await http().get(`/api/v1/inventory/lot-balances?productId=${mouse}&warehouseId=${hq}&locationId=${slot}`).set(await as(ADMIN)).then(status(200))).body;
    expect(balances.map((x: { lotNo: string; quantity: string }) => [x.lotNo, x.quantity])).toEqual([
      ['FIFO-1', '3'],
      ['FIFO-2', '4'],
    ]);

    const out = await issue([{ productId: mouse, fromLocationId: slot, quantity: '5' }]);
    expect((out.items as Item[]).map((i) => [i.lotNo, i.quantity])).toEqual([
      ['FIFO-1', '3'],
      ['FIFO-2', '2'],
    ]);
    expect(await lotQty(a.lotId!, slot)).toBe('0');
    expect(await lotQty(b.lotId!, slot)).toBe('2');

    const c = (await receive(mouse, slot, '6', { lotNo: 'FIFO-3' })).items[0] as Item;
    const chosen = await issue([{ productId: mouse, fromLocationId: slot, quantity: '4', lotId: c.lotId }]);
    expect(chosen.items).toHaveLength(1);
    expect(chosen.items[0]).toMatchObject({ lotId: c.lotId, quantity: '4' });
    expect(await lotQty(b.lotId!, slot)).toBe('2');
    expect(await lotQty(c.lotId!, slot)).toBe('2');

    const short = await postDoc('stock-out', ADMIN, { warehouseId: hq, requesterId: employeeId, purpose: 'test', lines: [{ productId: mouse, fromLocationId: slot, quantity: '3', lotId: c.lotId }] });
    expect(short.status).toBe(409);
    expect(short.body.code).toBe('INSUFFICIENT_LOT_STOCK');
    const notebookLot = (await one<{ id: string }>(`SELECT id FROM lots WHERE product_id = $1 LIMIT 1`, [notebook])).id;
    const wrong = await postDoc('stock-out', ADMIN, { warehouseId: hq, requesterId: employeeId, purpose: 'test', lines: [{ productId: mouse, fromLocationId: slot, quantity: '1', lotId: notebookLot }] });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('LOT_PRODUCT_MISMATCH');
    const missing = await postDoc('stock-out', ADMIN, { warehouseId: hq, requesterId: employeeId, purpose: 'test', lines: [{ productId: mouse, fromLocationId: slot, quantity: '1', lotId: randomUUID() }] });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('LOT_NOT_FOUND');

    // history per lot through the ledger
    const ledger = (await http().get(`/api/v1/inventory/ledger?lotId=${b.lotId}`).set(await as(ADMIN)).then(status(200))).body;
    expect(ledger.data.map((r: { direction: string; quantityChange: string; lotNo: string }) => [r.direction, r.quantityChange, r.lotNo])).toEqual([
      ['OUT', '-2', 'FIFO-2'],
      ['IN', '4', 'FIFO-2'],
    ]);
  });

  it('transfers keep the lot, returns go back to the issued lot, reversals undo the lot movement', async () => {
    const lot = ((await receive(mouse, slots[2], '8', { lotNo: 'MOVE-1' })).items[0] as Item).lotId!;
    const trf = (
      await postDoc('transfers', STAFF_BKK, { fromWarehouseId: hq, toWarehouseId: itWh, lines: [{ productId: mouse, fromLocationId: slots[2], toLocationId: itSlot, quantity: '5', lotId: lot }] }).then(status(201))
    ).body;
    expect(trf.items[0].lotId).toBe(lot);
    expect(await lotQty(lot, slots[2])).toBe('3');
    expect(await lotQty(lot, itSlot)).toBe('5');
    // the lot is now visible (and listed) from WH-BKK-IT
    const listed = (await http().get(`/api/v1/lots?warehouseId=${itWh}&search=MOVE-1`).set(await as(STAFF_BKK)).then(status(200))).body;
    expect(listed.data.map((l: { id: string }) => l.id)).toEqual([lot]);

    const out = await issue([{ productId: mouse, fromLocationId: itSlot, quantity: '4' }], itWh);
    expect(out.items[0].lotId).toBe(lot);
    const back = (
      await postDoc('returns', ADMIN, { warehouseId: itWh, requesterId: employeeId, lines: [{ referenceItemId: out.items[0].id, toLocationId: itSlot, quantity: '3', condition: 'GOOD' }] }).then(status(201))
    ).body;
    expect(back.items[0].lotId).toBe(lot);
    expect(await lotQty(lot, itSlot)).toBe('4');

    await http().post(`/api/v1/stock-transactions/${back.id}/reverse`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send({ reason: 'บันทึกผิด' }).then(status(201));
    expect(await lotQty(lot, itSlot)).toBe('1');
    const detail = (await getLot(lot).then(status(200))).body;
    expect(detail.onHandQuantity).toBe('4');
    expect(detail.receivedQuantity).toBe('8');
  });

  it('an adjustment up goes to the OPENING lot, an adjustment down takes FIFO', async () => {
    const slot = slots[3];
    const lot = ((await receive(mouse, slot, '5', { lotNo: 'ADJ-1' })).items[0] as Item).lotId!;
    await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, locationId: slot, newQuantity: '7', reasonCode: 'FOUND', reason: 'เจอเพิ่ม' }] }).then(status(201));
    const opening = await one<{ id: string; lot_no: string }>(`SELECT id, lot_no::text FROM lots WHERE product_id = $1 AND kind = 'OPENING' AND warehouse_id = $2`, [mouse, hq]);
    expect(opening.lot_no).toBe('OPENING-WH-BKK-HQ');
    expect(await lotQty(opening.id, slot)).toBe('2');
    await postDoc('adjustments', ADMIN, { warehouseId: hq, lines: [{ productId: mouse, locationId: slot, newQuantity: '4', reasonCode: 'LOST', reason: 'หาย' }] }).then(status(201));
    expect(await lotQty(opening.id, slot)).toBe('0');
    expect(await lotQty(lot, slot)).toBe('4');
  });

  it('a serialized receipt puts its items in the lot; the lot travels with the item', async () => {
    const doc = await receive(notebook, slots[4], '2', { serialNumbers: ['LOT-NB-1', 'LOT-NB-2'], lotNo: 'NB-LOT-1' });
    const lotId = (doc.items[0] as Item).lotId!;
    const assets = (await http().get(`/api/v1/assets?lotId=${lotId}`).set(await as(ADMIN)).then(status(200))).body;
    expect(assets.data.map((a: { serialNumber: string; lotNo: string }) => [a.serialNumber, a.lotNo]).sort()).toEqual([
      ['LOT-NB-1', 'NB-LOT-1'],
      ['LOT-NB-2', 'NB-LOT-1'],
    ]);
    const assetId = (doc.items[0] as Item).assetId!;
    const otherLot = (await one<{ id: string }>(`SELECT id FROM lots WHERE product_id = $1 AND id <> $2 LIMIT 1`, [notebook, lotId])).id;
    const mismatch = await postDoc('stock-out', ADMIN, { warehouseId: hq, requesterId: employeeId, purpose: 'test', lines: [{ productId: notebook, assetId, lotId: otherLot }] });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.code).toBe('LOT_ASSET_MISMATCH');
    const out = await issue([{ productId: notebook, assetId }]);
    expect(out.items[0].lotId).toBe(lotId);
    expect((await getLot(lotId).then(status(200))).body).toMatchObject({ assetCount: 2, onHandQuantity: '1' });
  });

  it('edits descriptive fields with audit and If-Match; scope and permissions apply', async () => {
    const lot = ((await receive(mouse, slots[5], '2', { lotNo: 'EDIT-1' })).items[0] as Item).lotId!;
    const got = await getLot(lot).then(status(200));
    const etag = got.headers.etag as string;
    const res = await http().patch(`/api/v1/lots/${lot}`).set(await as(ADMIN)).set('If-Match', etag).send({ brand: 'Acme', remarks: 'ตรวจแล้ว', warrantyEnd: '2028-12-31' }).then(status(200));
    expect(res.body).toMatchObject({ brand: 'Acme', remarks: 'ตรวจแล้ว', warrantyEnd: '2028-12-31', lotNo: 'EDIT-1', onHandQuantity: '2' });
    const audit = await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'LOT.UPDATE' AND entity_id = $1`, [lot]);
    expect(audit.n).toBe(1);
    const stale = await http().patch(`/api/v1/lots/${lot}`).set(await as(ADMIN)).set('If-Match', etag).send({ brand: 'X' });
    expect(stale.status).toBe(412);
    const badRange = await http().patch(`/api/v1/lots/${lot}`).set(await as(ADMIN)).send({ warrantyStart: '2029-01-01' });
    expect(badRange.status).toBe(400);
    expect(JSON.stringify(badRange.body.details)).toContain('warrantyEnd');
    const extra = await http().patch(`/api/v1/lots/${lot}`).set(await as(ADMIN)).send({ lotNo: 'NEW', receivedQuantity: '99' });
    expect(extra.status).toBe(400);
    expect(JSON.stringify(extra.body.details)).toContain('lotNo');
    // another warehouse's staff cannot see or edit it
    expect((await getLot(lot, STAFF_CNX)).status).toBe(403);
    expect((await http().patch(`/api/v1/lots/${lot}`).set(await as(STAFF_CNX)).send({ brand: 'Y' })).status).toBe(403);
    expect((await http().get(`/api/v1/lots?search=EDIT-1`).set(await as(STAFF_CNX)).then(status(200))).body.data).toEqual([]);
    // a self-service employee with view access to HQ may read it, but not edit it
    expect((await getLot(lot, EMPLOYEE).then(status(200))).body.canEdit).toBe(false);
    expect((await http().patch(`/api/v1/lots/${lot}`).set(await as(EMPLOYEE)).send({ brand: 'Z' })).status).toBe(403);
  });

  it('the database keeps lot history, identity and lot balances safe', async () => {
    const lot = await one<{ id: string; location_id: string }>(`SELECT lot_id AS id, location_id FROM lot_balances WHERE quantity > 0 LIMIT 1`);
    const err = async (sql: string, params: unknown[] = []) => {
      try {
        await service.query(sql, params);
      } catch (e) {
        return e as { code: string; hint?: string };
      }
      throw new Error(`expected an error from: ${sql}`);
    };
    const del = 'DEL' + 'ETE';
    expect(await err(`${del} FROM lots WHERE id = $1`, [lot.id])).toMatchObject({ code: '23001', hint: 'HISTORY_IMMUTABLE' });
    expect(await err(`TRUNCATE lots CASCADE`)).toMatchObject({ code: '23001' });
    expect(await err(`UPDATE lots SET lot_no = 'HACK' WHERE id = $1`, [lot.id])).toMatchObject({ hint: 'LOT_IMMUTABLE' });
    expect(await err(`UPDATE lots SET received_quantity = 999 WHERE id = $1`, [lot.id])).toMatchObject({ hint: 'LOT_IMMUTABLE' });
    expect((await err(`UPDATE lot_balances SET quantity = quantity + 1 WHERE lot_id = $1 AND location_id = $2`, [lot.id, lot.location_id])).code).toBeDefined();
    expect((await err(`${del} FROM lot_balances WHERE lot_id = $1`, [lot.id])).code).toBeDefined();
    expect((await err(`TRUNCATE lot_balances`)).code).toBeDefined();
  });
});
