// File: backend/test/integration/reports-v3.int-spec.ts
// V3-D: the 26 V3 reports (+ the stock summary view) and the asset / repair dashboard through the real HTTP
// pipeline, over a hand-built history in a fresh warehouse:
//   receive 10 mice + 2 notebooks -> issue 4 mice + notebook A to somchai -> somchai returns 1 mouse and
//   notebook A (DAMAGED) -> move 2 mice S1 -> S2 -> adjust S1 mice 4 -> 3 -> plan a count ->
//   notebook B: urgent repair, received, started, completed, closed, then retired -> notebook A: repair
//   request left open and pushed past its due time (overdue).
// Every report runs (preview + xlsx) and the figures equal the hand-computed ones. Also: catalogue groups,
// repair reports need repair.read, column sort, yearly document numbers.
import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { REPORT_KEYS } from '../../src/modules/reports/report-definitions';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF_CNX = 'staff.cnx@example.com';
const TECHNICIAN = 'technician@example.com';
const SOMCHAI = 'somchai@example.com';

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

describe('HTTP: V3 reports & dashboard', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Row>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const post = async (path: string, body: Body, email = ADMIN) =>
    http().post(`/api/v1/${path}`).set(await as(email)).set('Idempotency-Key', randomUUID()).send(body);
  const get = async (path: string, email = ADMIN) => http().get(`/api/v1/${path}`).set(await as(email));
  const report = async (key: string, query: Record<string, string> = {}, email = ADMIN) =>
    (await get(`reports/${key}?${new URLSearchParams({ pageSize: '200', warehouseId: wh, ...query })}`, email).then(status(200))).body as {
      data: Row[];
      totals: Row | null;
      meta: { total: number };
      columns: { key: string }[];
    };

  const year = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 4);
  let wh: string;
  let s1: string;
  let s2: string;
  let mouse: string;
  let notebook: string;
  let somchai: string;
  let assetA: string;
  let assetB: string;
  let issueNo: string;
  let repairA: string;
  let repairB: string;
  const docs: Record<string, string> = {};

  beforeAll(async () => {
    db = await createTestDatabase('reports_v3');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);

    mouse = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'ACC-MOUSE-USB'`)).id;
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    somchai = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [SOMCHAI])).id;

    const admin = await as(INV_ADMIN);
    wh = (await http().post('/api/v1/warehouses').set(admin).send({ code: 'WH-V3D', name: 'V3 reports', branchCode: 'V3D' }).then(status(201))).body.id;
    const loc = async (body: Body) => (await http().post(`/api/v1/warehouses/${wh}/locations`).set(admin).send(body).then(status(201))).body.id as string;
    const zone = await loc({ code: 'V' });
    const rack = await loc({ parentId: zone, code: '01' });
    const shelf = await loc({ parentId: rack, code: '01' });
    s1 = await loc({ parentId: shelf, code: '01' });
    s2 = await loc({ parentId: shelf, code: '02' });

    const receipt = (
      await post('stock-in', {
        warehouseId: wh,
        lines: [
          { productId: mouse, toLocationId: s1, quantity: '10' },
          { productId: notebook, toLocationId: s1, quantity: '2', serialNumbers: ['V3D-SN-A', 'V3D-SN-B'] },
        ],
      }).then(status(201))
    ).body;
    docs.in = receipt.transactionNo;
    [assetA, assetB] = (receipt.items as { assetId: string | null }[]).filter((i) => i.assetId).map((i) => i.assetId!);

    const out = (
      await post('stock-out', {
        warehouseId: wh,
        requesterId: somchai,
        purpose: 'v3d',
        lines: [
          { productId: mouse, fromLocationId: s1, quantity: '4' },
          { productId: notebook, assetId: assetA },
        ],
      }).then(status(201))
    ).body;
    issueNo = out.transactionNo;
    const [mouseLine, nbLine] = out.items as { id: string; productId: string }[];

    docs.rtn = (
      await post('returns', {
        warehouseId: wh,
        requesterId: somchai,
        lines: [
          { referenceItemId: mouseLine.id, toLocationId: s2, quantity: '1', condition: 'GOOD' },
          { referenceItemId: nbLine.id, toLocationId: s2, condition: 'DAMAGED' },
        ],
      }).then(status(201))
    ).body.transactionNo;
    docs.trf = (
      await post('transfers', { fromWarehouseId: wh, toWarehouseId: wh, lines: [{ productId: mouse, fromLocationId: s1, toLocationId: s2, quantity: '2' }] }).then(
        status(201),
      )
    ).body.transactionNo;
    docs.adj = (
      await post('adjustments', {
        warehouseId: wh,
        lines: [{ productId: mouse, locationId: s1, newQuantity: '3', expectedQuantity: '4', reasonCode: 'DAMAGED', reason: 'กล่องแตก' }],
      }).then(status(201))
    ).body.transactionNo;
    docs.cnt = (await post('stock-counts', { warehouseId: wh, scopeLocationId: s2 }).then(status(201))).body.countNo;

    // Notebook B: full repair, then retired
    repairB = (await post('repairs', { assetId: assetB, problemType: 'HARDWARE_FAILURE', priority: 'URGENT', problemDetail: 'จอไม่ติด' }).then(status(201))).body.id;
    for (const action of ['receive', 'start']) await post(`repairs/${repairB}/${action}`, {}, TECHNICIAN).then(status(200));
    await post(`repairs/${repairB}/complete`, { outcome: 'REPAIRED', conditionAfter: 'GOOD', result: 'เปลี่ยนสายจอ' }, TECHNICIAN).then(status(200));
    await post(`repairs/${repairB}/close`, {}, TECHNICIAN).then(status(200));
    await post(`assets/${assetB}/retire`, { code: 'OBSOLETE', reason: 'ตกรุ่น' }).then(status(201));
    // Notebook A: open request, overdue
    repairA = (await post('repairs', { assetId: assetA, problemType: 'PHYSICAL_DAMAGE', priority: 'HIGH', problemDetail: 'ฝาแตก' }).then(status(201))).body.id;
    await service.query(`UPDATE repair_requests SET due_at = reported_at, reported_at = reported_at - interval '1 hour' WHERE id = $1`, [repairA]);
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
    await app?.close();
    await service?.onModuleDestroy();
    await db?.drop();
  });

  it('numbers documents yearly: IN-/OUT-/RTN-/TRF-/ADJ-/CNT-YYYY-000001', () => {
    expect(docs.in).toMatch(new RegExp(`^IN-${year}-\\d{6}$`));
    expect(issueNo).toMatch(new RegExp(`^OUT-${year}-\\d{6}$`));
    for (const [k, prefix] of [
      ['rtn', 'RTN'],
      ['trf', 'TRF'],
      ['adj', 'ADJ'],
      ['cnt', 'CNT'],
    ]) {
      expect(docs[k]).toMatch(new RegExp(`^${prefix}-${year}-\\d{6}$`));
    }
  });

  it('lists 32 reports in four groups and runs every one (preview + xlsx + csv)', async () => {
    const catalogue = (await get('reports').then(status(200))).body;
    expect(catalogue.reports.map((r: Row) => r.key)).toEqual([...REPORT_KEYS]);
    const groups = catalogue.reports.reduce((acc: Record<string, number>, r: Row) => ({ ...acc, [r.group]: (acc[r.group] ?? 0) + 1 }), {});
    expect(groups).toEqual({ INVENTORY: 13, ASSET: 9, REPAIR: 9, SYSTEM: 1 });
    for (const key of REPORT_KEYS) {
      const body = await report(key);
      for (const row of body.data) expect(Object.keys(row).sort()).toEqual(body.columns.map((c) => c.key).sort());
      const file = await get(`reports/${key}/export?format=xlsx&warehouseId=${wh}`);
      expect([key, file.status]).toEqual([key, 200]);
      const csv = await get(`reports/${key}/export?format=csv&warehouseId=${wh}`);
      expect([key, csv.status, csv.headers['content-type']]).toEqual([key, 200, 'text/csv; charset=utf-8']);
    }
  });

  describe('inventory', () => {
    it('stock-returns: both returned lines with the issue document and condition', async () => {
      const r = await report('stock-returns');
      expect(r.data.map((x) => [x.transaction_no, x.issue_no, x.condition, x.quantity])).toEqual(
        expect.arrayContaining([
          [docs.rtn, issueNo, 'GOOD', '1'],
          [docs.rtn, issueNo, 'DAMAGED', '1'],
        ]),
      );
      expect(r.totals).toEqual({ quantity: '2' });
    });

    it('stock-transfers / stock-adjustments / stock-counts', async () => {
      const trf = await report('stock-transfers');
      expect(trf.data).toEqual([expect.objectContaining({ transaction_no: docs.trf, from_location: 'V-01-01-01', to_location: 'V-01-01-02', quantity: '2' })]);
      const adj = await report('stock-adjustments');
      // the mouse adjustment and the retirement of notebook B
      expect(adj.data.map((x) => [x.reason_code, x.qty_before, x.qty_after, x.qty_difference]).sort()).toEqual(
        [
          ['DAMAGED', '4', '3', '-1'],
          ['OTHER', '1', '0', '-1'], // retirement (OBSOLETE) posts an OTHER adjustment
        ].sort(),
      );
      expect(adj.totals).toEqual({ qty_difference: '-2' });
      const cnt = await report('stock-counts');
      expect(cnt.data).toEqual([expect.objectContaining({ count_no: docs.cnt, status: 'DRAFT', scope_code: 'V-01-01-02' })]);
    });

    it('sorts by a column on request and ignores unknown sort keys', async () => {
      const asc = await report('stock-balance', { sort: 'quantity' });
      const desc = await report('stock-balance', { sort: '-quantity' });
      const q = (r: { data: Row[] }) => r.data.map((x) => Number(x.quantity));
      expect(q(asc)).toEqual([...q(asc)].sort((a, b) => a - b));
      expect(q(desc)).toEqual([...q(desc)].sort((a, b) => b - a));
      expect((await report('stock-balance', { sort: 'nope' })).meta.total).toBe(asc.meta.total);
      await get(`reports/stock-balance?sort=${encodeURIComponent('quantity;drop')}`).then(status(400));
    });
  });

  describe('assets', () => {
    it('asset-status counts every status per warehouse', async () => {
      const r = await report('asset-status');
      expect(r.data).toEqual([
        expect.objectContaining({ group_code: 'WH-V3D', in_stock: 0, repair_requested: 1, retired: 1, total: 2 }),
      ]);
      const byProduct = await report('asset-status', { groupBy: 'PRODUCT' });
      expect(byProduct.data).toEqual([expect.objectContaining({ group_code: 'NB-DELL-5440', total: 2 })]);
    });

    it('assignments, returns, location history and disposals', async () => {
      const assignments = await report('asset-assignments');
      expect(assignments.data).toEqual([expect.objectContaining({ issue_no: issueNo, return_no: docs.rtn, state: 'RETURNED' })]);
      expect((await report('asset-assignments', { outstandingOnly: 'true' })).data).toEqual([]);
      const returns = await report('asset-returns');
      expect(returns.data).toEqual([expect.objectContaining({ return_no: docs.rtn, days_held: 0, condition_on_return: 'DAMAGED' })]);

      const moves = await report('asset-locations', { search: 'V3D-SN-A' });
      expect(moves.data.map((x) => x.event_type).sort()).toEqual(['ASSIGNED', 'RECEIVED', 'RETURNED']);
      const returned = moves.data.find((x) => x.event_type === 'RETURNED')!;
      expect(returned.from_place).not.toContain('V-01');
      expect(returned.to_place).toContain('V-01-01-02');

      const disposals = await report('asset-disposals');
      expect(disposals.data).toEqual([
        expect.objectContaining({ serial_number: 'V3D-SN-B', status: 'RETIRED', retirement_code: 'OBSOLETE', documents: expect.stringMatching(/^ADJ-/) }),
      ]);
    });
  });

  describe('repairs', () => {
    it('requests, status, history, technician, department, frequency, duration, overdue', async () => {
      const requests = await report('repair-requests');
      // newest report first (A was moved one hour back)
      expect(requests.data.map((x) => [x.priority, x.status, x.overdue])).toEqual([
        ['URGENT', 'CLOSED', null],
        ['HIGH', 'REPAIR_REQUESTED', 'OVERDUE'],
      ]);
      expect((await report('repair-requests', { activeOnly: 'true' })).meta.total).toBe(1);

      const st = await report('repair-status');
      expect(st.data).toEqual([expect.objectContaining({ warehouse_code: 'WH-V3D', total: 2, requested: 1, closed: 1, overdue: 1 })]);

      const history = await report('repair-history');
      expect(history.meta.total).toBe(6); // B: requested, received, under repair, completed, closed; A: requested
      expect((await report('repair-history', { repairStatus: 'CLOSED' })).data).toEqual([expect.objectContaining({ from_status: 'COMPLETED', to_status: 'CLOSED' })]);

      const tech = await report('repair-by-technician');
      expect(tech.data).toEqual([expect.objectContaining({ requests: 1, completed: 1, repaired: 1, active: 0, overdue: 0 })]);
      const dept = await report('repair-by-department');
      expect(dept.totals).toMatchObject({ requests: '2', active: '1', overdue: '1' });

      const frequent = await report('frequent-repairs');
      expect(frequent.data.map((x) => x.requests)).toEqual([1, 1]);

      const duration = await report('repair-duration');
      expect(duration.data).toEqual([expect.objectContaining({ problem_type: 'HARDWARE_FAILURE', priority: 'URGENT', completed: 1, on_time: 1, on_time_pct: '100.0' })]);

      const overdue = await report('overdue-repairs');
      expect(overdue.data).toEqual([expect.objectContaining({ repair_no: expect.stringMatching(/^REP-/), priority: 'HIGH', status: 'REPAIR_REQUESTED' })]);
      expect(Number(overdue.data[0].hours_overdue)).toBeGreaterThanOrEqual(0);
    });

    it('needs report.read and repair.read; the scope still applies', async () => {
      await get(`reports/repair-requests`, TECHNICIAN).then(status(403)); // technician: no report.read
      const revoke = `DELETE FROM role_permissions WHERE permission_code = 'repair.read' AND role_id = (SELECT id FROM roles WHERE code = 'VIEWER')`;
      await service.query(revoke);
      try {
        const viewer = 'viewer@example.com';
        const catalogue = (await get('reports', viewer).then(status(200))).body;
        expect(catalogue.reports.some((r: Row) => r.group === 'REPAIR')).toBe(false);
        expect(catalogue.reports).toHaveLength(22); // 31 without audit.read, minus 9 repair reports
        await get('reports/repair-requests', viewer).then(status(403));
        expect((await get('dashboard/summary', viewer).then(status(200))).body.repairs).toBeNull();
        await get('dashboard/repairs', viewer).then(status(403));
      } finally {
        await service.query(`INSERT INTO role_permissions(role_id, permission_code) SELECT id, 'repair.read' FROM roles WHERE code = 'VIEWER'`);
      }
      // staff.cnx cannot see the new warehouse
      await get(`reports/repair-requests?warehouseId=${wh}`, STAFF_CNX).then(status(403));
      const own = (await get('reports/repair-requests?pageSize=200', STAFF_CNX).then(status(200))).body;
      expect(own.data.some((x: Row) => x.asset_code && x.overdue === 'OVERDUE')).toBe(false);
    });
  });

  describe('dashboard', () => {
    it('summary carries asset and repair KPIs and this month in / out', async () => {
      const s = (await get(`dashboard/summary?warehouseId=${wh}`).then(status(200))).body;
      expect(s).toMatchObject({
        totalAssets: 1,
        assetsInRepair: 1,
        assetsUnderRepair: 0,
        assetsWaitingParts: 0,
        assetsRetired: 1,
        assetsDisposed: 0,
        monthStockInQty: '12',
        monthStockOutQty: '5',
        repairs: { total: 2, pending: 1, received: 0, inProgress: 0, waitingParts: 0, completed: 0, closed: 1, overdue: 1 },
      });
    });

    it('stock distribution, repair dashboard, asset activities and typed recent activities', async () => {
      const byCategory = (await get(`dashboard/stock-distribution?warehouseId=${wh}`).then(status(200))).body;
      // mice: S1 3 + S2 3; notebook A on S2 (repair request, still on the shelf); B retired
      expect(byCategory.reduce((n: number, r: Row) => n + Number(r.quantity), 0)).toBe(7);
      const byWarehouse = (await get(`dashboard/stock-distribution?by=WAREHOUSE&warehouseId=${wh}`).then(status(200))).body;
      expect(byWarehouse).toEqual([expect.objectContaining({ code: 'WH-V3D', quantity: '7', products: 2 })]);

      const rep = (await get(`dashboard/repairs?warehouseId=${wh}&months=3`).then(status(200))).body;
      expect(rep.kpis).toMatchObject({ total: 2, overdue: 1 });
      expect(rep.byMonth).toHaveLength(3);
      expect(rep.byMonth[2]).toEqual(expect.objectContaining({ requested: 2, completed: 1 }));
      expect(rep.byProblemType.map((x: Row) => x.problemType).sort()).toEqual(['HARDWARE_FAILURE', 'PHYSICAL_DAMAGE']);
      expect(rep.topAssets).toHaveLength(2);
      expect(rep.recent.map((x: Row) => [x.priority, x.overdue])).toEqual([
        ['URGENT', false],
        ['HIGH', true],
      ]);
      expect(Number(rep.avgRepairHours)).toBeGreaterThanOrEqual(0);

      const events = (await get(`dashboard/asset-activities?warehouseId=${wh}&limit=50`).then(status(200))).body;
      expect(events.map((e: Row) => e.eventType)).toEqual(expect.arrayContaining(['RECEIVED', 'ASSIGNED', 'RETURNED', 'RETIRED']));
      const returns = (await get(`dashboard/recent-activities?warehouseId=${wh}&type=RETURN`).then(status(200))).body;
      expect(returns.map((r: Row) => r.transactionNo)).toEqual([docs.rtn]);
    });
  });
});
