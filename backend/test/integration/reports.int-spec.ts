// File: backend/test/integration/reports.int-spec.ts
// Dashboard & reports through the real HTTP pipeline.
//   * Golden dataset: a new warehouse with a hand-computed history (two receipts, an issue,
//     a partial return, an internal transfer). Every dashboard figure and report total must equal the
//     hand-computed quantity, and — for every scope — the sums of the ledger itself. No report carries a value.
//   * Scope: warehouse staff only see their warehouses; employees only their own issues; viewers cannot export.
//   * Exports: xlsx content, PDF with the embedded Thai font (and its text when pdftotext is installed),
//     the direct-download limit, background jobs (DONE / too large / not ready / stale / other users).
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { readXlsx } from '../../src/common/xlsx/xlsx';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF_BKK = 'staff.bkk@example.com';
const VIEWER = 'viewer@example.com';
const SOMCHAI = 'somchai@example.com';
const SUDA = 'suda@example.com';

const SYNC_ROWS = 20;
const PDF_ROWS = 60;

type Body = Record<string, unknown>;
type Row = Record<string, unknown>;

const status =
  (expected: number) =>
  <R extends { status: number; body: unknown }>(res: R): R => {
    if (res.status !== expected) throw new Error(`expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res;
  };

/** supertest parser that keeps binary bodies as a Buffer. */
function binary(res: request.Response, cb: (err: Error | null, body: Buffer) => void) {
  const stream = res as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('end', () => cb(null, Buffer.concat(chunks)));
}

const hasPdftotext = spawnSync('pdftotext', ['-v']).status === 0;
function pdfText(buffer: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'iams-pdf-'));
  try {
    const file = join(dir, 'r.pdf');
    writeFileSync(file, buffer);
    const out = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    return out.stdout.normalize('NFC').replace(/\u0E4D\u0E32/g, '\u0E33');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('HTTP: dashboard & reports', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Row>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const postDoc = async (path: string, body: Body) =>
    http().post(`/api/v1/${path}`).set(await as(ADMIN)).set('Idempotency-Key', randomUUID()).send(body).then(status(201));
  const get = async (path: string, email = ADMIN) => http().get(`/api/v1/${path}`).set(await as(email));
  const report = async (key: string, query: Record<string, string> = {}, email = ADMIN) =>
    (await get(`reports/${key}?${new URLSearchParams({ pageSize: '200', ...query })}`, email).then(status(200))).body as {
      data: Row[];
      totals: Row | null;
      meta: { total: number };
      columns: { key: string; label: string }[];
      filterLines: string[];
    };
  const waitForJob = async (id: string, email = ADMIN) => {
    for (let i = 0; i < 200; i++) {
      const job = (await get(`reports/jobs/${id}`, email).then(status(200))).body;
      if (job.status === 'DONE' || job.status === 'FAILED') return job;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('job did not finish');
  };

  let gold: string;
  let s1: string;
  let s2: string;
  let paper: string;
  let mouse: string;
  let somchaiId: string;
  let sudaId: string;
  let bkkWarehouses: string[];
  let staffWarehouses: string[];
  let issueNo: string;

  beforeAll(async () => {
    db = await createTestDatabase('reports');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { REPORT_SYNC_MAX_ROWS: String(SYNC_ROWS), REPORT_PDF_MAX_ROWS: String(PDF_ROWS) });

    paper = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'OS-PAPER-A4'`)).id;
    mouse = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'ACC-MOUSE-USB'`)).id;
    somchaiId = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [SOMCHAI])).id;
    sudaId = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [SUDA])).id;
    bkkWarehouses = (await service.query<{ id: string }>(`SELECT id FROM warehouses WHERE code IN ('WH-BKK-HQ', 'WH-BKK-IT') ORDER BY code`)).rows.map((r) => r.id);
    // staff.bkk operates HQ and IT and may view CNX.
    staffWarehouses = (await service.query<{ id: string }>(`SELECT id FROM warehouses WHERE code IN ('WH-BKK-HQ', 'WH-BKK-IT', 'WH-CNX') ORDER BY code`)).rows.map((r) => r.id);

    // ---- golden warehouse: G-01-01-01 (S1) and G-01-01-02 (S2), uncapped
    const admin = await as(INV_ADMIN);
    gold = (await http().post('/api/v1/warehouses').set(admin).send({ code: 'WH-GOLD', name: 'Golden', nameTh: 'คลังทดสอบรายงาน', branchCode: 'GLD' }).then(status(201))).body.id;
    const loc = async (body: Body) => (await http().post(`/api/v1/warehouses/${gold}/locations`).set(admin).send(body).then(status(201))).body.id as string;
    const zone = await loc({ code: 'G' });
    const rack = await loc({ parentId: zone, code: '01' });
    const shelf = await loc({ parentId: rack, code: '01' });
    s1 = await loc({ parentId: shelf, code: '01' });
    s2 = await loc({ parentId: shelf, code: '02' });

    // 1. receive paper 10 -> S1, mouse 4 -> S2
    await postDoc('stock-in', { warehouseId: gold, lines: [{ productId: paper, toLocationId: s1, quantity: '10' }, { productId: mouse, toLocationId: s2, quantity: '4' }] });
    // 2. receive paper 5 -> S1                                   paper 15
    await postDoc('stock-in', { warehouseId: gold, lines: [{ productId: paper, toLocationId: s1, quantity: '5' }] });
    // 3. issue 6 paper to somchai                                paper 9
    const out = (await postDoc('stock-out', { warehouseId: gold, requesterId: somchaiId, purpose: 'golden', lines: [{ productId: paper, fromLocationId: s1, quantity: '6' }] })).body;
    issueNo = out.transactionNo;
    // 4. somchai returns 2                                       paper 11
    await postDoc('returns', { warehouseId: gold, requesterId: somchaiId, lines: [{ referenceItemId: out.items[0].id, toLocationId: s1, quantity: '2', condition: 'GOOD' }] });
    // 5. move 1 mouse S2 -> S1                                   mouse S1 1, S2 3
    await postDoc('transfers', { fromWarehouseId: gold, toWarehouseId: gold, lines: [{ productId: mouse, fromLocationId: s2, toLocationId: s1, quantity: '1' }] });
    // 6. suda gets 1 mouse elsewhere (HQ) so employee scoping has two people to separate
    const hq = bkkWarehouses[0];
    const hqMouseSlot = (await one<{ location_id: string }>(`SELECT location_id FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2 AND quantity > 0 LIMIT 1`, [mouse, hq])).location_id;
    await postDoc('stock-out', { warehouseId: hq, requesterId: sudaId, purpose: 'other', lines: [{ productId: mouse, fromLocationId: hqMouseSlot, quantity: '1' }] });
  });

  afterAll(async () => {
    await app?.close();
    await service?.onModuleDestroy();
    await db?.drop();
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

  describe('golden dataset', () => {
    it('dashboard summary of the golden warehouse equals the hand-computed values', async () => {
      const s = (await get(`dashboard/summary?warehouseId=${gold}`).then(status(200))).body;
      expect(s).toMatchObject({
        warehouseId: gold,
        productsInStock: 2,
        totalStockQty: '15',
        totalWarehouses: 1,
        branchCount: 1,
        lowStockCount: 2, // paper 11 <= 50, mouse 4 <= 20
        outOfStockCount: 0,
        documentsThisMonth: 5,
        totalAssets: 0,
      });
    });

    it('monthly movement, top issued and recent activity of the golden warehouse', async () => {
      const months = (await get(`dashboard/monthly-movement?warehouseId=${gold}&months=3`).then(status(200))).body as Row[];
      expect(months).toHaveLength(3);
      expect(months[0]).toMatchObject({ receivedQty: '0', issuedQty: '0', returnedQty: '0', transferredQty: '0' });
      expect(months[2]).toMatchObject({
        receivedQty: '19',
        issuedQty: '6',
        returnedQty: '2',
        transferredQty: '1',
      });
      const top = (await get(`dashboard/top-issued?warehouseId=${gold}`).then(status(200))).body;
      expect(top).toEqual([expect.objectContaining({ sku: 'OS-PAPER-A4', quantity: '6', documents: 1 })]);
      const recent = (await get(`dashboard/recent-activities?warehouseId=${gold}&limit=10`).then(status(200))).body as Row[];
      expect(recent.map((r) => r.transactionType)).toEqual(['TRANSFER', 'RETURN', 'STOCK_OUT', 'STOCK_IN', 'STOCK_IN']);
      const low = (await get(`dashboard/low-stock?warehouseId=${gold}`).then(status(200))).body;
      expect(low.total).toBe(2);
      expect(low.items.map((i: Row) => [i.sku, i.onHand, i.suggestedQty, i.stockStatus])).toEqual([
        ['ACC-MOUSE-USB', '4', '16', 'LOW_STOCK'], // 4 / 20 covers less than 11 / 50
        ['OS-PAPER-A4', '11', '489', 'LOW_STOCK'], // up to max_stock 500
      ]);
    });

    it('stock balance, movement, receipts, issues and employee report totals', async () => {
      const balance = await report('stock-balance', { warehouseId: gold });
      expect(balance.data.map((r) => [r.location_code, r.sku, r.quantity])).toEqual([
        ['G-01-01-01', 'ACC-MOUSE-USB', '1'],
        ['G-01-01-01', 'OS-PAPER-A4', '11'],
        ['G-01-01-02', 'ACC-MOUSE-USB', '3'],
      ]);
      expect(balance.totals).toEqual({ quantity: '15' });
      expect(balance.filterLines).toEqual(['คลัง: WH-GOLD คลังทดสอบรายงาน']);

      const movement = await report('stock-movement', { warehouseId: gold });
      expect(movement.meta.total).toBe(7);
      expect(movement.totals).toEqual({ qty_in: '22', qty_out: '7' });
      // The last ledger row of every (location, product) carries the current balance.
      const transfer = movement.data.filter((r) => r.transaction_type === 'TRANSFER').map((r) => [r.location_code, r.qty_in, r.qty_out, r.balance_after]);
      expect(transfer).toEqual(
        expect.arrayContaining([
          ['G-01-01-02', null, '1', '3'],
          ['G-01-01-01', '1', null, '1'],
        ]),
      );

      const receipts = await report('stock-in', { warehouseId: gold });
      expect(receipts.meta.total).toBe(3);
      expect(receipts.totals).toEqual({ quantity: '19' });

      const issues = await report('stock-out', { warehouseId: gold });
      expect(issues.data).toEqual([expect.objectContaining({ transaction_no: issueNo, quantity: '6', returned_quantity: '2', employee_name: 'สมชาย ใจดี' })]);

      const byEmployee = await report('employee-issues', { warehouseId: gold });
      expect(byEmployee.data).toEqual([
        expect.objectContaining({ employee_code: 'EMP-0101', sku: 'OS-PAPER-A4', documents: 1, issued: '6', returned: '2', outstanding: '4' }),
      ]);
      const outstanding = await report('employee-issues', { outstandingOnly: 'true', search: 'EMP-0101' });
      expect(outstanding.data.every((r) => Number(r.outstanding) > 0 && r.employee_code === 'EMP-0101')).toBe(true);
    });

    it('warehouse, slot, low-stock and stock summary reports', async () => {
      const wh = await report('warehouses', { warehouseId: gold });
      expect(wh.data).toEqual([
        expect.objectContaining({ warehouse_code: 'WH-GOLD', slots: 2, used_slots: 2, empty_slots: 0, utilisation: '100.0', products: 2, quantity: '15' }),
      ]);
      const slots = await report('slots', { warehouseId: gold });
      expect(slots.data.map((r) => [r.location_code, r.used, r.products, r.state])).toEqual([
        ['G-01-01-01', '12', 2, 'IN_USE'],
        ['G-01-01-02', '3', 1, 'IN_USE'],
      ]);
      expect((await report('slots', { warehouseId: gold, slotState: 'EMPTY' })).meta.total).toBe(0);

      const low = await report('low-stock', { warehouseId: gold });
      expect(low.data.map((r) => r.sku)).toEqual(['ACC-MOUSE-USB', 'OS-PAPER-A4']);

      const byWarehouse = await report('stock-summary', { warehouseId: gold, groupBy: 'WAREHOUSE' });
      expect(byWarehouse.data).toEqual([expect.objectContaining({ group_code: 'WH-GOLD', products: 2, locations: 2, quantity: '15' })]);
      const byProduct = await report('stock-summary', { warehouseId: gold });
      expect(byProduct.data.map((r) => [r.group_code, r.locations, r.quantity])).toEqual([
        ['ACC-MOUSE-USB', 2, '4'],
        ['OS-PAPER-A4', 1, '11'],
      ]);
      expect(byProduct.totals).toEqual({ quantity: '15' });
    });

    it('balances as of a date come from the ledger: today equals the current balances, yesterday is empty', async () => {
      const today = (await one<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date, 'YYYY-MM-DD') AS d`)).d;
      const yesterday = (await one<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date - 1, 'YYYY-MM-DD') AS d`)).d;
      for (const groupBy of ['PRODUCT', 'WAREHOUSE', 'CATEGORY']) {
        const now = await report('stock-summary', { groupBy });
        const asOf = await report('stock-summary', { groupBy, asOfDate: today });
        expect(asOf.data).toEqual(now.data);
        expect(asOf.totals).toEqual(now.totals);
      }
      const current = await report('stock-balance', { pageSize: '200' });
      const asOfToday = await report('stock-balance', { asOfDate: today });
      expect(asOfToday.totals).toEqual(current.totals);
      expect(asOfToday.meta.total).toBe(current.meta.total);
      // Yesterday: the seed documents are back-dated, so compare with the ledger directly.
      const before = await one<{ qty: string; first: string }>(
        `SELECT trim_scale(COALESCE(sum(quantity_change) FILTER (WHERE posted_at < (now() AT TIME ZONE 'Asia/Bangkok')::date::timestamp AT TIME ZONE 'Asia/Bangkok'), 0))::text AS qty,
                to_char((min(posted_at) AT TIME ZONE 'Asia/Bangkok')::date - 1, 'YYYY-MM-DD') AS first
           FROM stock_ledger`,
      );
      const asOfYesterday = await report('stock-summary', { asOfDate: yesterday, groupBy: 'WAREHOUSE' });
      expect(asOfYesterday.totals?.quantity).toBe(before.qty);
      expect(asOfYesterday.data.map((r) => r.group_code)).not.toContain('WH-GOLD');
      expect((await report('stock-balance', { asOfDate: before.first })).meta.total).toBe(0);
    });
  });

  describe('dashboard = ledger for every scope', () => {
    const ledgerTotals = async (warehouses: string[] | null) =>
      one<{ qty: string; received: string; assets: number }>(
        `SELECT trim_scale(COALESCE(sum(l.quantity_change), 0))::text AS qty,
                trim_scale(COALESCE(sum(l.quantity) FILTER (WHERE l.transaction_type = 'STOCK_IN' AND l.direction = 'IN'
                                    AND l.posted_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Bangkok') - interval '23 months') AT TIME ZONE 'Asia/Bangkok'), 0))::text AS received,
                (SELECT count(*)::int FROM assets a WHERE a.voided_at IS NULL AND a.status NOT IN ('DISPOSED', 'RETIRED') AND ($1::uuid[] IS NULL OR a.warehouse_id = ANY($1))) AS assets
           FROM stock_ledger l WHERE $1::uuid[] IS NULL OR l.warehouse_id = ANY($1)`,
        [warehouses],
      );

    it.each([
      ['super admin, every warehouse', ADMIN, null],
      ['viewer, every warehouse (VIEW_ALL)', VIEWER, null],
      ['warehouse staff, assigned warehouses', STAFF_BKK, 'STAFF'],
    ])('%s', async (_label, email, which) => {
      const scope = which === 'STAFF' ? staffWarehouses : null;
      const s = (await get('dashboard/summary', email).then(status(200))).body;
      const ledger = await ledgerTotals(scope);
      expect({ qty: s.totalStockQty, assets: s.totalAssets }).toEqual({ qty: ledger.qty, assets: ledger.assets });
      // Σ of the monthly receipts over the window = the ledger receipts of the window.
      const months = (await get('dashboard/monthly-movement?months=24', email).then(status(200))).body as { receivedQty: string }[];
      const received = months.reduce((sum, m) => sum + Number(m.receivedQty), 0);
      expect(received).toBeCloseTo(Number(ledger.received), 4);
      // The stock summary report agrees with the dashboard.
      const summary = await report('stock-summary', { groupBy: 'WAREHOUSE' }, email);
      expect(summary.totals?.quantity).toBe(s.totalStockQty);
      const statusCounts = (await get('dashboard/asset-status', email).then(status(200))).body as { status: string; count: number }[];
      expect(statusCounts).toHaveLength(9);
      expect(statusCounts.filter((c) => !['DISPOSED', 'RETIRED'].includes(c.status)).reduce((n, c) => n + c.count, 0)).toBe(s.totalAssets);
    });

    it('per warehouse figures add up to the company total', async () => {
      const all = (await get('dashboard/summary').then(status(200))).body;
      const ids = (await service.query<{ id: string }>('SELECT id FROM warehouses')).rows.map((r) => r.id);
      let qty = 0;
      let products = 0;
      for (const id of ids) {
        const s = (await get(`dashboard/summary?warehouseId=${id}`).then(status(200))).body;
        qty += Number(s.totalStockQty);
        products += s.productsInStock;
      }
      expect(String(qty)).toBe(all.totalStockQty);
      expect(products).toBeGreaterThanOrEqual(all.productsInStock);
    });
  });

  describe('access', () => {
    it('limits warehouse staff to their warehouses', async () => {
      const denied = await get(`dashboard/summary?warehouseId=${gold}`, STAFF_BKK);
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      expect((await get(`reports/stock-balance?warehouseId=${gold}`, STAFF_BKK)).status).toBe(403);
      const rows = await report('stock-movement', {}, STAFF_BKK);
      const codes = new Set(rows.data.map((r) => r.warehouse_code));
      expect([...codes].every((c) => ['WH-BKK-HQ', 'WH-BKK-IT', 'WH-CNX'].includes(String(c)))).toBe(true);
      const wh = await report('warehouses', {}, STAFF_BKK);
      expect(wh.data.map((r) => r.warehouse_code)).toEqual(['WH-BKK-HQ', 'WH-BKK-IT', 'WH-CNX']);
      const one = await report('warehouses', { warehouseId: bkkWarehouses[1] }, STAFF_BKK);
      expect(one.data.map((r) => r.warehouse_code)).toEqual(['WH-BKK-IT']);
    });

    it('lets an employee see only their own issues and nothing else', async () => {
      const catalogue = (await get('reports', SOMCHAI).then(status(200))).body;
      expect(catalogue.reports.map((r: Row) => r.key)).toEqual(['employee-issues']);
      expect(catalogue.reports[0].canExport).toBe(false);
      const own = await report('employee-issues', {}, SOMCHAI);
      expect(own.data.length).toBeGreaterThan(0);
      expect(own.data.every((r) => r.employee_code === 'EMP-0101')).toBe(true);
      // Filtering on someone else yields nothing rather than their data.
      expect((await report('employee-issues', { employeeId: sudaId }, SOMCHAI)).meta.total).toBe(0);
      expect((await get('reports/stock-balance', SOMCHAI)).status).toBe(403);
      expect((await get('dashboard/summary', SOMCHAI)).status).toBe(403);
      expect((await get('reports/employee-issues/export?format=xlsx', SOMCHAI)).status).toBe(403);
    });

    it('lets a viewer read but not export', async () => {
      const catalogue = (await get('reports', VIEWER).then(status(200))).body;
      expect(catalogue.reports).toHaveLength(31); // every report except audit-logs (no audit.read)
      expect(catalogue.reports.some((r: { key: string }) => r.key === 'audit-logs')).toBe(false);
      expect(catalogue.limits).toEqual({ syncRows: SYNC_ROWS, pdfRows: PDF_ROWS, xlsxRows: 200000 });
      expect((await get('reports/stock-balance/export?format=xlsx', VIEWER)).status).toBe(403);
      expect((await http().post('/api/v1/reports/jobs').set(await as(VIEWER)).send({ reportKey: 'stock-balance', format: 'xlsx' })).status).toBe(403);
    });

    it('validates report keys and filters', async () => {
      expect((await get('reports/nope')).status).toBe(404);
      const range = await get('reports/stock-in?dateFrom=2026-02-01&dateTo=2026-01-01');
      expect(range.status).toBe(400);
      expect((await get('reports/stock-in?dateFrom=2026-13-01')).status).toBe(400);
      expect((await get('reports/assets?assetStatus=BROKEN')).status).toBe(400);
    });
  });

  describe('exports', () => {
    it('exports xlsx with a header block, the rows and a totals row', async () => {
      const file = await http()
        .get(`/api/v1/reports/stock-balance/export?format=xlsx&warehouseId=${gold}`)
        .set(await as(ADMIN))
        .buffer(true)
        .parse(binary)
        .then(status(200));
      expect(file.headers['content-type']).toContain('spreadsheetml');
      expect(file.headers['content-disposition']).toMatch(/stock-balance-\d{4}-\d{2}-\d{2}\.xlsx/);
      expect(file.headers['x-report-rows']).toBe('3');
      const rows = readXlsx(file.body as Buffer).map((r) => r.cells);
      expect(rows[0][0]).toBe('บริษัท เดโม จำกัด');
      expect(rows[1][0]).toBe('รายงานสินค้าคงเหลือ');
      const headerIndex = rows.findIndex((r) => r[0] === 'คลัง');
      expect(rows[headerIndex]).toEqual(['คลัง', 'ตำแหน่ง', 'รหัสสินค้า', 'ชื่อสินค้า', 'หมวดหมู่', 'หน่วย', 'คงเหลือ']);
      expect(rows[headerIndex + 2]).toEqual(['WH-GOLD', 'G-01-01-01', 'OS-PAPER-A4', 'กระดาษ A4 80 แกรม', 'OS-PAP', 'REAM', 11]);
      expect(rows.at(-1)).toEqual(['รวม', null, null, null, null, null, 15]);
    });

    it('exports a PDF with the embedded Thai font, totals and page numbers', async () => {
      const file = await http()
        .get(`/api/v1/reports/stock-balance/export?format=pdf&warehouseId=${gold}`)
        .set(await as(ADMIN))
        .buffer(true)
        .parse(binary)
        .then(status(200));
      const pdf = file.body as Buffer;
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.toString('latin1')).toMatch(/\/BaseFont \/[A-Z]{6}\+Sarabun/);
      if (hasPdftotext) {
        const text = pdfText(pdf);
        expect(text).toContain('รายงานสินค้าคงเหลือ');
        expect(text).toContain('กระดาษ A4 80 แกรม');
        expect(text).not.toMatch(/มูลค่า|ต้นทุน|ราคา/);
        expect(text).toContain('หน้า 1 / 1');
      }
      const english = await http()
        .get(`/api/v1/reports/stock-balance/export?format=pdf&warehouseId=${gold}`)
        .set(await as(ADMIN))
        .set('Accept-Language', 'en')
        .buffer(true)
        .parse(binary)
        .then(status(200));
      if (hasPdftotext) expect(pdfText(english.body as Buffer)).toContain('Page 1 / 1');
    });

    it('sends large exports to a background job', async () => {
      const total = (await report('stock-movement')).meta.total;
      expect(total).toBeGreaterThan(SYNC_ROWS);
      const tooLarge = await get('reports/stock-movement/export?format=xlsx');
      expect(tooLarge.status).toBe(422);
      expect(tooLarge.body).toMatchObject({ code: 'REPORT_TOO_LARGE', details: { count: total, limit: SYNC_ROWS, async: true } });

      const created = await http().post('/api/v1/reports/jobs').set(await as(ADMIN)).send({ reportKey: 'stock-movement', format: 'xlsx', filters: { search: '' } }).then(status(202));
      expect(created.body).toMatchObject({ reportKey: 'stock-movement', format: 'xlsx', title: 'รายงานความเคลื่อนไหวสินค้า', filters: {} });
      const job = await waitForJob(created.body.id);
      expect(job).toMatchObject({ status: 'DONE', rowCount: total, errorCode: null });
      expect(job.fileName).toMatch(/^stock-movement-.*\.xlsx$/);

      const file = await http().get(`/api/v1/reports/jobs/${job.id}/download`).set(await as(ADMIN)).buffer(true).parse(binary).then(status(200));
      const rows = readXlsx(file.body as Buffer, { maxRows: 100000 });
      const header = rows.findIndex((r) => r.cells[0] === 'วันเวลาบันทึก');
      expect(rows.length - header - 2).toBe(total); // header row + totals row
      expect(file.body.length).toBe(job.fileSize);

      // Someone else's job does not exist for them.
      expect((await get(`reports/jobs/${job.id}`, INV_ADMIN)).status).toBe(404);
      expect((await get(`reports/jobs/${job.id}/download`, INV_ADMIN)).status).toBe(404);
      const mine = (await get('reports/jobs').then(status(200))).body as Row[];
      expect(mine.map((j) => j.id)).toContain(job.id);
      expect(mine[0]).not.toHaveProperty('content');
    });

    it('rejects a background PDF over the PDF row limit and reports unfinished / interrupted jobs', async () => {
      const big = await http().post('/api/v1/reports/jobs').set(await as(ADMIN)).send({ reportKey: 'stock-movement', format: 'pdf' });
      expect(big.status).toBe(422);
      expect(big.body).toMatchObject({ code: 'REPORT_TOO_LARGE', details: { limit: PDF_ROWS } });

      const adminId = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [ADMIN])).id;
      const running = await one<{ id: string }>(
        `INSERT INTO report_jobs (report_key, format, scope, status, started_at, created_by) VALUES ('assets', 'xlsx', '{"userId":"x","warehouses":"ALL","selfOnly":false}', 'RUNNING', now(), $1) RETURNING id`,
        [adminId],
      );
      const stale = await one<{ id: string }>(
        `INSERT INTO report_jobs (report_key, format, scope, status, started_at, created_by) VALUES ('assets', 'xlsx', '{"userId":"x","warehouses":"ALL","selfOnly":false}', 'RUNNING', now() - interval '2 hours', $1) RETURNING id`,
        [adminId],
      );
      const notReady = await get(`reports/jobs/${running.id}/download`);
      expect(notReady.status).toBe(409);
      expect(notReady.body.code).toBe('REPORT_JOB_NOT_READY');

      // Any new job wakes the worker, which fails the stale one and finishes the new one.
      const small = await http().post('/api/v1/reports/jobs').set(await as(ADMIN)).send({ reportKey: 'slots', format: 'pdf', filters: { warehouseId: gold } }).then(status(202));
      expect(await waitForJob(small.body.id)).toMatchObject({ status: 'DONE', rowCount: 2 });
      expect((await get(`reports/jobs/${stale.id}`).then(status(200))).body).toMatchObject({ status: 'FAILED', errorCode: 'INTERRUPTED' });
      expect((await get(`reports/jobs/${running.id}`).then(status(200))).body.status).toBe('RUNNING');
      await service.query('DELETE FROM report_jobs WHERE id = $1', [running.id]);
    });

    it('freezes the requester scope into a job', async () => {
      const created = await http().post('/api/v1/reports/jobs').set(await as(STAFF_BKK)).send({ reportKey: 'warehouses', format: 'xlsx' }).then(status(202));
      const job = await waitForJob(created.body.id, STAFF_BKK);
      expect(job.status).toBe('DONE');
      const file = await http().get(`/api/v1/reports/jobs/${job.id}/download`).set(await as(STAFF_BKK)).buffer(true).parse(binary).then(status(200));
      const cells = readXlsx(file.body as Buffer).map((r) => r.cells[0]);
      expect(cells).toContain('WH-BKK-HQ');
      expect(cells).not.toContain('WH-GOLD');
      expect(cells).toContain('WH-CNX');
      const denied = await http().post('/api/v1/reports/jobs').set(await as(STAFF_BKK)).send({ reportKey: 'warehouses', format: 'xlsx', filters: { warehouseId: gold } });
      expect(denied.status).toBe(403);
    });
  });
});
