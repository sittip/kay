// File: backend/test/integration/locations.int-spec.ts
// Warehouses and the location tree through the real HTTP pipeline: CRUD, hierarchy rules, unique codes,
// rename cascade, bulk grid, QR lookup, slot contents, deactivation while holding stock, access scoping,
// and a deactivation racing a receipt into the same slot.
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService, TxClient } from '../../src/database/database.service';
import { isPgError } from '../../src/database/pg-error';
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

interface Node {
  id: string;
  fullCode: string;
  level: string;
  quantity: string;
  children: Node[];
}

const flatten = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flatten(n.children)]);

describe('HTTP: warehouses & locations', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const warehouseId = async (code: string) => (await one<{ id: string }>(`SELECT id FROM warehouses WHERE code = $1`, [code])).id;
  const userId = async (email: string) => (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email])).id;
  const quantityProduct = async () =>
    (await one<{ id: string }>(`SELECT id FROM products WHERE tracking_type = 'QUANTITY' AND is_active ORDER BY sku LIMIT 1`)).id;

  /** Minimal posted STOCK_IN (header -> line -> POSTED -> ledger), as the Stock Engine (Phase 6) will do. */
  async function receive(client: TxClient, whId: string, locationId: string, productId: string, quantity: string): Promise<void> {
    const actor = await userId(ADMIN);
    const { rows: tx } = await client.query<{ id: string }>(
      `INSERT INTO stock_transactions(transaction_no, transaction_type, warehouse_id, created_by)
       VALUES (fn_next_document_no('RCV'), 'STOCK_IN', $1, $2) RETURNING id`,
      [whId, actor],
    );
    const { rows: item } = await client.query<{ id: string }>(
      `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, to_location_id, quantity, unit_cost)
       VALUES ($1, 1, $2, $3, $4, 10) RETURNING id`,
      [tx[0].id, productId, locationId, quantity],
    );
    await client.query(`UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = $2 WHERE id = $1`, [tx[0].id, actor]);
    await client.query(
      `INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
                                location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after,
                                avg_cost_after, created_by)
       VALUES ($1, $2, 'STOCK_IN', 'IN', $3, $4, $5, $6, 10, $6::numeric * 10, 0, 0, 0, $7)`,
      [tx[0].id, item[0].id, productId, whId, locationId, quantity, actor],
    );
  }

  beforeAll(async () => {
    db = await createTestDatabase('locations');
    service = createDatabaseService(db.url, 10);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  // --- warehouses --------------------------------------------------------------------------------

  describe('warehouses', () => {
    it('lists warehouses with stock statistics, scoped by access', async () => {
      const all = await http().get('/api/v1/warehouses').set(await as(INV_ADMIN)).expect(200);
      const hq = all.body.find((w: { code: string }) => w.code === 'WH-BKK-HQ');
      expect(hq).toMatchObject({ isActive: true, canOperate: true, canAdjust: true });
      expect(hq.slotCount).toBeGreaterThan(0);
      expect(hq.locationCount).toBeGreaterThan(hq.slotCount);
      expect(Number(hq.totalValue)).toBeGreaterThan(0);

      const cnx = await http().get('/api/v1/warehouses').set(await as(STAFF_CNX)).expect(200);
      expect(cnx.body.map((w: { code: string }) => w.code)).toEqual(['WH-CNX']);
      await http().get('/api/v1/warehouses').set(await as(EMPLOYEE)).expect(403);

      const denied = await http().get(`/api/v1/warehouses/${hq.id}`).set(await as(STAFF_CNX)).expect(403);
      expect(denied.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      const viewer = await http().get(`/api/v1/warehouses/${hq.id}`).set(await as(VIEWER)).expect(200);
      expect(viewer.body).toMatchObject({ code: 'WH-BKK-HQ', canOperate: false });
    });

    it('creates, updates with If-Match and keeps the code immutable', async () => {
      const manager = await userId(STAFF_BKK);
      await http().post('/api/v1/warehouses').set(await as(STAFF_BKK)).send({ code: 'WH-X', name: 'X', branchCode: 'BKK' }).expect(403);
      const created = await http()
        .post('/api/v1/warehouses')
        .set(await as(INV_ADMIN))
        .send({ code: ' wh-test ', name: 'Test warehouse', nameTh: 'คลังทดสอบ', branchCode: 'bkk', managerId: manager })
        .expect(201);
      expect(created.body).toMatchObject({ code: 'WH-TEST', branchCode: 'BKK', manager: { id: manager }, locationCount: 0, totalValue: '0' });
      expect(created.headers.etag).toBe(`"${created.body.version}"`);

      const dup = await http().post('/api/v1/warehouses').set(await as(INV_ADMIN)).send({ code: 'wh-test', name: 'Again', branchCode: 'BKK' }).expect(409);
      expect(dup.body.code).toBe('DUPLICATE_CODE');

      // The code is not part of the update body at all.
      const code = await http().patch(`/api/v1/warehouses/${created.body.id}`).set(await as(INV_ADMIN)).send({ code: 'WH-NEW' }).expect(400);
      expect(code.body.code).toBe('VALIDATION_ERROR');

      const updated = await http()
        .patch(`/api/v1/warehouses/${created.body.id}`)
        .set(await as(INV_ADMIN))
        .set('If-Match', created.headers.etag)
        .send({ name: 'Renamed', phone: '02-123-4567' })
        .expect(200);
      expect(updated.body).toMatchObject({ name: 'Renamed', phone: '02-123-4567' });
      const stale = await http().patch(`/api/v1/warehouses/${created.body.id}`).set(await as(INV_ADMIN)).set('If-Match', created.headers.etag).send({ name: 'Late' }).expect(412);
      expect(stale.body.code).toBe('PRECONDITION_FAILED');

      // Even straight SQL cannot change the code (labels and documents carry it).
      await expect(service.query(`UPDATE warehouses SET code = 'WH-SQL' WHERE id = $1`, [created.body.id])).rejects.toMatchObject({
        hint: 'WAREHOUSE_CODE_LOCKED',
      });
    });

    it('refuses to deactivate a warehouse that holds stock, and allows an empty one', async () => {
      const hq = await warehouseId('WH-BKK-HQ');
      const res = await http().patch(`/api/v1/warehouses/${hq}/status`).set(await as(INV_ADMIN)).send({ isActive: false }).expect(409);
      expect(res.body.code).toBe('WAREHOUSE_HAS_STOCK');
      expect(res.body.details.stockLines).toBeGreaterThan(0);

      const empty = await warehouseId('WH-TEST');
      const off = await http().patch(`/api/v1/warehouses/${empty}/status`).set(await as(INV_ADMIN)).send({ isActive: false }).expect(200);
      expect(off.body.isActive).toBe(false);
      const loc = await http().post(`/api/v1/warehouses/${empty}/locations`).set(await as(INV_ADMIN)).send({ code: 'A' }).expect(409);
      expect(loc.body.code).toBe('WAREHOUSE_INACTIVE');
      await http().patch(`/api/v1/warehouses/${empty}/status`).set(await as(INV_ADMIN)).send({ isActive: true }).expect(200);
    });
  });

  // --- location tree -----------------------------------------------------------------------------

  describe('hierarchy', () => {
    let wh: string;
    const ids: Record<string, string> = {};

    beforeAll(async () => {
      wh = await warehouseId('WH-TEST');
    });

    it('derives levels from the parent and builds full codes / QR payloads', async () => {
      const zone = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ code: 'z', name: 'Zone Z' }).expect(201);
      expect(zone.body).toMatchObject({ level: 'ZONE', code: 'Z', fullCode: 'Z', qrCode: 'LOC:WH-TEST:Z', ancestors: [], warehouseName: 'Renamed' });
      ids.zone = zone.body.id;
      const rack = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ parentId: ids.zone, code: '01' }).expect(201);
      expect(rack.body).toMatchObject({ level: 'RACK', fullCode: 'Z-01' });
      ids.rack = rack.body.id;
      const shelf = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ parentId: ids.rack, code: '01' }).expect(201);
      ids.shelf = shelf.body.id;
      const unit = (await one<{ id: string }>(`SELECT id FROM units WHERE is_active ORDER BY code LIMIT 1`)).id;
      const slot = await http()
        .post(`/api/v1/warehouses/${wh}/locations`)
        .set(await as(INV_ADMIN))
        .send({ parentId: ids.shelf, code: '01', capacity: '50.50', capacityUnitId: unit })
        .expect(201);
      expect(slot.body).toMatchObject({ level: 'SLOT', fullCode: 'Z-01-01-01', qrCode: 'LOC:WH-TEST:Z-01-01-01', capacity: '50.5', capacityUnit: { id: unit } });
      expect(slot.body.ancestors.map((a: { fullCode: string }) => a.fullCode)).toEqual(['Z', 'Z-01', 'Z-01-01']);
      ids.slot = slot.body.id;

      const full = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ parentId: ids.slot, code: '01' }).expect(422);
      expect(full.body.code).toBe('LOCATION_LEVEL_FULL');
      const cap = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ parentId: ids.rack, code: '02', capacity: '5' }).expect(400);
      expect(cap.body.details[0].field).toBe('capacity');
      const dash = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ code: 'A-1' }).expect(400);
      expect(dash.body.details[0].field).toBe('code');

      const other = await warehouseId('WH-CNX');
      const foreign = await http().post(`/api/v1/warehouses/${other}/locations`).set(await as(INV_ADMIN)).send({ parentId: ids.zone, code: '09' }).expect(400);
      expect(foreign.body.details[0].field).toBe('parentId');
    });

    it('enforces unique codes among siblings (case-insensitive)', async () => {
      const dup = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ parentId: ids.zone, code: '01' }).expect(409);
      expect(dup.body.code).toBe('DUPLICATE_CODE');
      const zone = await http().post(`/api/v1/warehouses/${wh}/locations`).set(await as(INV_ADMIN)).send({ code: 'Z' }).expect(409);
      expect(zone.body.code).toBe('DUPLICATE_CODE');
      // The same code is fine in another warehouse.
      await http().post(`/api/v1/warehouses/${await warehouseId('WH-CNX')}/locations`).set(await as(INV_ADMIN)).send({ code: 'Z' }).expect(201);
    });

    it('keeps the structure immutable at the database level', async () => {
      await expect(service.query(`UPDATE warehouse_locations SET parent_id = NULL WHERE id = $1`, [ids.rack])).rejects.toMatchObject({
        hint: 'LOCATION_STRUCTURE_LOCKED',
      });
    });

    it('returns the tree with subtree totals, the flat list and QR lookup', async () => {
      const tree = await http().get(`/api/v1/warehouses/${wh}/locations/tree`).set(await as(INV_ADMIN)).expect(200);
      expect(flatten(tree.body).map((n: Node) => n.fullCode)).toEqual(['Z', 'Z-01', 'Z-01-01', 'Z-01-01-01']);

      const hq = await warehouseId('WH-BKK-HQ');
      const hqTree = await http().get(`/api/v1/warehouses/${hq}/locations/tree`).set(await as(VIEWER)).expect(200);
      const total = await one<{ q: string }>(`SELECT trim_scale(sum(quantity))::text AS q FROM stock_balances WHERE warehouse_id = $1`, [hq]);
      const rootSum = hqTree.body.reduce((s: number, n: Node) => s + Number(n.quantity), 0);
      expect(rootSum).toBe(Number(total.q));

      const slots = await http().get(`/api/v1/warehouses/${hq}/locations?level=SLOT&pageSize=5`).set(await as(VIEWER)).expect(200);
      expect(slots.body.data.every((l: { level: string }) => l.level === 'SLOT')).toBe(true);
      expect(slots.body.meta.total).toBeGreaterThan(5);
      const within = await http().get(`/api/v1/warehouses/${wh}/locations?withinId=${ids.rack}`).set(await as(INV_ADMIN)).expect(200);
      expect(within.body.data.map((l: { fullCode: string }) => l.fullCode)).toEqual(['Z-01', 'Z-01-01', 'Z-01-01-01']);

      const byQr = await http().get(`/api/v1/locations/lookup?code=${encodeURIComponent('loc:wh-test:z-01-01-01')}`).set(await as(INV_ADMIN)).expect(200);
      expect(byQr.body.id).toBe(ids.slot);
      const byCode = await http().get(`/api/v1/locations/lookup?code=z-01&warehouseId=${wh}`).set(await as(INV_ADMIN)).expect(200);
      expect(byCode.body.id).toBe(ids.rack);
      await http().get('/api/v1/locations/lookup?code=Z-01').set(await as(INV_ADMIN)).expect(400);
      await http().get('/api/v1/locations/lookup?code=LOC:WH-TEST:NOPE').set(await as(INV_ADMIN)).expect(404);
    });

    it('scopes reads and changes to warehouse access', async () => {
      const hq = await warehouseId('WH-BKK-HQ');
      const hqSlot = (await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND level = 'SLOT' LIMIT 1`, [hq])).id;
      expect((await http().get(`/api/v1/warehouses/${hq}/locations/tree`).set(await as(STAFF_CNX)).expect(403)).body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      expect((await http().get(`/api/v1/locations/${hqSlot}`).set(await as(STAFF_CNX)).expect(403)).body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      // Staff can read their warehouse but lack location.manage; viewers may not change anything.
      await http().get(`/api/v1/locations/${hqSlot}`).set(await as(STAFF_BKK)).expect(200);
      await http().post(`/api/v1/warehouses/${hq}/locations`).set(await as(STAFF_BKK)).send({ code: 'Q' }).expect(403);
      await http().patch(`/api/v1/locations/${hqSlot}`).set(await as(VIEWER)).send({ name: 'x' }).expect(403);
      await http().get(`/api/v1/locations/${hqSlot}`).set(await as(EMPLOYEE)).expect(403);
    });

    it('renames a node and relabels its whole subtree', async () => {
      const current = await http().get(`/api/v1/locations/${ids.rack}`).set(await as(INV_ADMIN)).expect(200);
      const res = await http()
        .patch(`/api/v1/locations/${ids.rack}`)
        .set(await as(INV_ADMIN))
        .set('If-Match', current.headers.etag)
        .send({ code: '07', name: 'Rack seven' })
        .expect(200);
      expect(res.body).toMatchObject({ code: '07', fullCode: 'Z-07', name: 'Rack seven', qrCode: 'LOC:WH-TEST:Z-07' });
      const slot = await http().get(`/api/v1/locations/${ids.slot}`).set(await as(INV_ADMIN)).expect(200);
      expect(slot.body).toMatchObject({ fullCode: 'Z-07-01-01', qrCode: 'LOC:WH-TEST:Z-07-01-01' });
      await http().patch(`/api/v1/locations/${ids.rack}`).set(await as(INV_ADMIN)).set('If-Match', current.headers.etag).send({ name: 'Late' }).expect(412);

      const audit = await one<{ old_values: Record<string, unknown>; new_values: Record<string, unknown> }>(
        `SELECT old_values, new_values FROM audit_logs WHERE action = 'LOCATION.UPDATE' AND entity_id = $1 ORDER BY occurred_at DESC LIMIT 1`,
        [ids.rack],
      );
      expect(audit.old_values).toMatchObject({ code: '01', fullCode: 'Z-01' });
      expect(audit.new_values).toMatchObject({ code: '07', fullCode: 'Z-07', relabelledLocations: 3 });
    });

    it('creates a grid in bulk, skips existing locations and limits the size', async () => {
      const res = await http()
        .post(`/api/v1/warehouses/${wh}/locations/bulk`)
        .set(await as(INV_ADMIN))
        .send({ parentId: ids.zone, levels: [{ codes: ['A', 'B'] }, { from: '1', to: '3', pad: 2 }, { codes: ['01', '02'] }] })
        .expect(201);
      // 2 racks + 6 shelves + 12 slots.
      expect(res.body).toMatchObject({ created: 20, existing: 0 });
      const again = await http()
        .post(`/api/v1/warehouses/${wh}/locations/bulk`)
        .set(await as(INV_ADMIN))
        .send({ parentId: ids.zone, levels: [{ codes: ['a', 'B', 'C'] }, { from: '1', to: '3', pad: 2 }, { codes: ['01', '02'] }] })
        .expect(201);
      expect(again.body).toMatchObject({ created: 10, existing: 20 });
      const slot = await one<{ level: string; qr_code: string; name: string | null }>(
        `SELECT level, qr_code, name FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = 'Z-C-03-02'`,
        [wh],
      );
      expect(slot).toEqual({ level: 'SLOT', qr_code: 'LOC:WH-TEST:Z-C-03-02', name: null });

      const big = await http()
        .post(`/api/v1/warehouses/${wh}/locations/bulk`)
        .set(await as(INV_ADMIN))
        .send({ levels: [{ from: '1', to: '20' }, { from: '1', to: '20' }, { from: '1', to: '20' }] })
        .expect(422);
      expect(big.body.code).toBe('LOCATION_BULK_TOO_LARGE');
      const deep = await http()
        .post(`/api/v1/warehouses/${wh}/locations/bulk`)
        .set(await as(INV_ADMIN))
        .send({ parentId: ids.shelf, levels: [{ codes: ['01'] }, { codes: ['01'] }] })
        .expect(422);
      expect(deep.body.code).toBe('LOCATION_LEVEL_FULL');
    });

    it('refuses to deactivate a location that holds stock; cascades otherwise; reactivation needs an active parent', async () => {
      const product = await quantityProduct();
      await service.withTransaction((c) => receive(c, wh, ids.slot, product, '5'));

      const contents = await http().get(`/api/v1/locations/${ids.zone}/contents`).set(await as(INV_ADMIN)).expect(200);
      expect(contents.body.stock).toEqual([expect.objectContaining({ locationCode: 'Z-07-01-01', productId: product, quantity: '5', avgCost: '10' })]);
      const own = await http().get(`/api/v1/locations/${ids.zone}/contents?includeChildren=false`).set(await as(INV_ADMIN)).expect(200);
      expect(own.body.stock).toEqual([]);
      await http().get(`/api/v1/locations/${ids.zone}/contents`).set(await as(EMPLOYEE)).expect(403);

      const blocked = await http().patch(`/api/v1/locations/${ids.rack}/status`).set(await as(INV_ADMIN)).send({ isActive: false }).expect(409);
      expect(blocked.body).toMatchObject({ code: 'LOCATION_HAS_STOCK', details: { stockLines: 1, assets: 0 } });
      // Direct SQL is refused too.
      await expect(service.query(`UPDATE warehouse_locations SET is_active = false WHERE id = $1`, [ids.slot])).rejects.toMatchObject({
        hint: 'LOCATION_HAS_STOCK',
      });

      // The empty racks A–C are deactivated with everything below them.
      const rackA = await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = 'Z-A'`, [wh]);
      const off = await http().patch(`/api/v1/locations/${rackA.id}/status`).set(await as(INV_ADMIN)).send({ isActive: false }).expect(200);
      expect(off.body.isActive).toBe(false);
      const inactive = await one<{ n: number }>(`SELECT count(*)::int AS n FROM warehouse_locations WHERE warehouse_id = $1 AND full_code LIKE 'Z-A%' AND NOT is_active`, [wh]);
      expect(inactive.n).toBe(10);
      const tree = await http().get(`/api/v1/warehouses/${wh}/locations/tree`).set(await as(INV_ADMIN)).expect(200);
      expect(flatten(tree.body).some((n: Node) => n.fullCode.startsWith('Z-A'))).toBe(false);

      const shelfA1 = await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = 'Z-A-01'`, [wh]);
      const parentOff = await http().patch(`/api/v1/locations/${shelfA1.id}/status`).set(await as(INV_ADMIN)).send({ isActive: true }).expect(409);
      expect(parentOff.body.code).toBe('LOCATION_PARENT_INACTIVE');
      await http().patch(`/api/v1/locations/${rackA.id}/status`).set(await as(INV_ADMIN)).send({ isActive: true }).expect(200);
      await http().patch(`/api/v1/locations/${shelfA1.id}/status`).set(await as(INV_ADMIN)).send({ isActive: true }).expect(200);

      // Receipts into an inactive slot are refused by the ledger trigger.
      const slotA = await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = 'Z-A-02-01'`, [wh]);
      await expect(service.withTransaction((c) => receive(c, wh, slotA.id, product, '1'), { maxRetries: 0 })).rejects.toMatchObject({
        hint: 'LOCATION_INACTIVE',
      });
    });

    it('serialises a deactivation racing a receipt into the same slot', async () => {
      const product = await quantityProduct();
      const slot = await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = 'Z-B-01-01'`, [wh]);

      // The receipt holds its locks until released; the deactivation must wait and then see the stock.
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let received!: () => void;
      const posted = new Promise<void>((r) => (received = r));
      const receipt = service.withTransaction(
        async (c) => {
          await receive(c, wh, slot.id, product, '2');
          received();
          await gate;
        },
        { maxRetries: 0 },
      );
      await posted;
      const deactivate = http().patch(`/api/v1/locations/${slot.id}/status`).set(await as(INV_ADMIN)).send({ isActive: false }).then((r) => r);
      await new Promise((r) => setTimeout(r, 300));
      release();
      await receipt;
      const res = await deactivate;
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('LOCATION_HAS_STOCK');
      expect((await one<{ is_active: boolean }>(`SELECT is_active FROM warehouse_locations WHERE id = $1`, [slot.id])).is_active).toBe(true);

      // The other order: once the slot is inactive, the receipt fails instead of landing in it.
      const empty = await one<{ id: string }>(`SELECT id FROM warehouse_locations WHERE warehouse_id = $1 AND full_code = 'Z-B-01-02'`, [wh]);
      await http().patch(`/api/v1/locations/${empty.id}/status`).set(await as(INV_ADMIN)).send({ isActive: false }).expect(200);
      const err = await service.withTransaction((c) => receive(c, wh, empty.id, product, '1'), { maxRetries: 0 }).catch((e: unknown) => e);
      expect(isPgError(err) && err.hint).toBe('LOCATION_INACTIVE');
    });
  });
});
