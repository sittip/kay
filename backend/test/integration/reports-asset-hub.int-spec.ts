// File: backend/test/integration/reports-asset-hub.int-spec.ts
// ASSET HUB Phase 6 reports through the real HTTP pipeline, over a hand-built history in a fresh warehouse:
//   receive RAM in two lots (P6-A 3, P6-B 5) and 3 notebooks -> issue notebook A to somchai (IT) ->
//   notebook B: repair, 2 RAM issued (FIFO: both from P6-A), 1 returned -> warranty ends set on the notebooks.
// Checked: stock by lot, the lot filter / column of stock-in / stock-out / stock-movement / assets, assets by
// department, warranty expiring, spare parts usage, the audit log report (audit.read only) and CSV export
// (BOM, header, quoting, formula-injection guard, background job).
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
const INV_ADMIN = 'inventory.admin@example.com';
const VIEWER = 'viewer@example.com';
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

/** Raw bytes of a download (supertest would otherwise decode text/csv as a string). */
function binary(res: request.Response, cb: (err: Error | null, body: Buffer) => void) {
  const stream = res as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('end', () => cb(null, Buffer.concat(chunks)));
}

describe('HTTP: ASSET HUB Phase 6 reports', () => {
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
      columns: { key: string; label: string }[];
    };
  const csv = async (key: string, query: Record<string, string> = {}, email = ADMIN) => {
    const res = await http()
      .get(`/api/v1/reports/${key}/export?${new URLSearchParams({ format: 'csv', warehouseId: wh, ...query })}`)
      .set(await as(email))
      .buffer(true)
      .parse(binary)
      .then(status(200));
    return { res, bytes: res.body as Buffer, text: (res.body as Buffer).subarray(3).toString('utf8') };
  };

  const today = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 10);
  const plusDays = (n: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  let wh: string;
  let s1: string;
  let ram: string;
  let notebook: string;
  let somchai: string;
  let lotA: string;
  let lotB: string;
  let assets: string[];
  let issueOut: string;
  let partsOut: string;
  let repairNo: string;

  beforeAll(async () => {
    db = await createTestDatabase('reports_p6');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);

    ram = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'SP-RAM-16G'`)).id;
    notebook = (await one<{ id: string }>(`SELECT id FROM products WHERE sku = 'NB-DELL-5440'`)).id;
    somchai = (await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [SOMCHAI])).id;

    const admin = await as(INV_ADMIN);
    wh = (await http().post('/api/v1/warehouses').set(admin).send({ code: 'WH-P6', name: 'Phase 6 reports', branchCode: 'P6' }).then(status(201))).body.id;
    const loc = async (body: Body) => (await http().post(`/api/v1/warehouses/${wh}/locations`).set(admin).send(body).then(status(201))).body.id as string;
    const zone = await loc({ code: 'P' });
    const rack = await loc({ parentId: zone, code: '01' });
    const shelf = await loc({ parentId: rack, code: '01' });
    s1 = await loc({ parentId: shelf, code: '01' });

    // A supplier whose name a spreadsheet would run as a formula (CSV injection).
    const supplier = (
      await one<{ id: string }>(`INSERT INTO suppliers (code, name, created_by) SELECT 'SUP-P6', '=HYPERLINK("http://x","y")', id FROM users WHERE email = $1 RETURNING id`, [
        ADMIN,
      ])
    ).id;
    const first = (await post('stock-in', { warehouseId: wh, supplierId: supplier, lines: [{ productId: ram, toLocationId: s1, quantity: '3', lotNo: 'P6-A' }] }).then(status(201))).body;
    lotA = first.items[0].lotId;
    const second = (
      await post('stock-in', {
        warehouseId: wh,
        lines: [
          { productId: ram, toLocationId: s1, quantity: '5', lotNo: 'P6-B' },
          { productId: notebook, toLocationId: s1, quantity: '3', serialNumbers: ['P6-SN-A', 'P6-SN-B', 'P6-SN-C'] },
        ],
      }).then(status(201))
    ).body;
    lotB = second.items[0].lotId;
    assets = (second.items as { assetId: string | null }[]).filter((i) => i.assetId).map((i) => i.assetId!);

    issueOut = (
      await post('stock-out', { warehouseId: wh, requesterId: somchai, purpose: 'p6', lines: [{ productId: notebook, assetId: assets[0] }] }).then(status(201))
    ).body.transactionNo;

    const repair = (await post('repairs', { assetId: assets[1], problemType: 'HARDWARE_FAILURE', problemDetail: 'แรมเสีย' }).then(status(201))).body;
    repairNo = repair.repairNo;
    await post(`repairs/${repair.id}/receive`, {}, TECHNICIAN).then(status(200));
    const issued = (await post(`repairs/${repair.id}/parts`, { warehouseId: wh, lines: [{ productId: ram, fromLocationId: s1, quantity: '2' }] }).then(status(201))).body;
    partsOut = issued.transactionNo;
    await post(`repairs/${repair.id}/parts/return`, {
      warehouseId: wh,
      lines: [{ referenceItemId: issued.repair.parts[0].itemId, toLocationId: s1, quantity: '1' }],
    }).then(status(201));

    // Warranty ends: soon, already ended, far away.
    const setWarranty = (id: string, end: string) => service.query(`UPDATE assets SET warranty_start = $2::date - 365, warranty_end = $2 WHERE id = $1`, [id, end]);
    await setWarranty(assets[0], plusDays(10));
    await setWarranty(assets[1], plusDays(-5));
    await setWarranty(assets[2], plusDays(400));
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

  it('stock by lot: on-hand per lot and slot, lot filter, totals equal the slot balance', async () => {
    const all = await report('stock-by-lot', { productId: ram });
    expect(all.data.map((r) => [r.lot_no, r.quantity])).toEqual([
      ['P6-A', '2'], // 3 - 2 issued (FIFO) + 1 returned to its lot
      ['P6-B', '5'],
    ]);
    expect(all.totals).toEqual({ quantity: '7' });
    const balance = await one<{ q: string }>(`SELECT trim_scale(quantity)::text AS q FROM stock_balances WHERE product_id = $1 AND location_id = $2`, [ram, s1]);
    expect(balance.q).toBe('7');
    expect(all.data[0]).toMatchObject({ location_code: 'P-01-01-01', unit: 'PCS', receipt_no: expect.stringMatching(/^IN-/) });

    const onlyB = await report('stock-by-lot', { lotId: lotB });
    expect(onlyB.data.map((r) => r.lot_no)).toEqual(['P6-B']);
    expect(onlyB.meta.total).toBe(1);
  });

  it('filters document and ledger reports by lot and shows the lot of every line', async () => {
    const ins = await report('stock-in', { lotId: lotA });
    expect(ins.data.map((r) => [r.lot_no, r.quantity])).toEqual([['P6-A', '3']]);
    const outs = await report('stock-out', { lotId: lotA });
    expect(outs.data.map((r) => [r.transaction_no, r.lot_no, r.quantity, r.returned_quantity])).toEqual([[partsOut, 'P6-A', '2', '1']]);
    expect((await report('stock-out', { lotId: lotB })).data).toEqual([]);
    const moves = await report('stock-movement', { lotId: lotA });
    expect(moves.data.map((r) => [r.transaction_type, r.qty_in, r.qty_out])).toEqual([
      ['STOCK_IN', '3', null],
      ['STOCK_OUT', null, '2'],
      ['RETURN', '1', null],
    ]);
    // The lot of a serialized receipt line is the asset's lot.
    const assetLot = (await one<{ lot_id: string }>('SELECT lot_id FROM assets WHERE id = $1', [assets[0]])).lot_id;
    const register = await report('assets', { lotId: assetLot });
    expect(register.data).toHaveLength(3);
    expect(register.data[0].lot_no).toBeTruthy();
    // Unknown lot: no rows, not an error; a bad id is a validation error.
    expect((await report('stock-by-lot', { lotId: randomUUID() })).data).toEqual([]);
    await get(`reports/stock-by-lot?lotId=nope`).then(status(400));
  });

  it('assets by department: the holder department, and one row for assets nobody holds', async () => {
    const r = await report('assets-by-department');
    expect(r.data).toEqual([
      expect.objectContaining({ department_code: 'IT', assigned: 1, total: 1 }),
      expect.objectContaining({ department_code: null, department_name: 'ไม่มีผู้ถือครอง', in_stock: 1, repair_requested: 1, total: 2 }),
    ]);
    expect(r.totals).toMatchObject({ total: '3', assigned: '1' });
    const it = await one<{ id: string }>(`SELECT id FROM departments WHERE code = 'IT'`);
    expect((await report('assets-by-department', { departmentId: it.id })).data).toHaveLength(1);
  });

  it('warranty expiring: within the alert window by default, ended ones on request, never retired ones', async () => {
    const soon = await report('warranty-expiring');
    expect(soon.data.map((r) => [r.asset_code, r.days_left, r.holder_name !== null])).toEqual([[expect.stringMatching(/^AST-/), 10, true]]);
    const ended = await report('warranty-expiring', { warrantyState: 'EXPIRED' });
    expect(ended.data.map((r) => r.days_left)).toEqual([-5]);
    const later = await report('warranty-expiring', { warrantyState: 'ACTIVE' });
    expect(later.data.map((r) => r.days_left)).toEqual([400]);
    // A date range narrows the window further.
    expect((await report('warranty-expiring', { dateFrom: plusDays(11) })).data).toEqual([]);
  });

  it('spare parts usage: issued, returned and used per line and lot (repair.read needed)', async () => {
    const r = await report('repair-parts');
    expect(r.data).toEqual([
      expect.objectContaining({ transaction_no: partsOut, repair_no: repairNo, sku: 'SP-RAM-16G', lot_no: 'P6-A', issued: '2', returned: '1', used: '1' }),
    ]);
    expect(r.totals).toEqual({ issued: '2', returned: '1', used: '1' });
    for (const row of r.data) expect(Object.keys(row).some((k) => /price|cost|amount/i.test(k))).toBe(false);
    const technician = await one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [TECHNICIAN]);
    expect((await report('repair-parts', { technicianId: technician.id })).data).toHaveLength(1);
    expect((await report('repair-parts', { technicianId: somchai })).data).toEqual([]);
    expect((await report('repair-parts', { search: issueOut })).data).toEqual([]); // the asset issue is not a spare part
  });

  it('audit log report: only with audit.read; lists actions with actor and request id', async () => {
    const r = await report('audit-logs', { search: 'STOCK' });
    expect(r.meta.total).toBeGreaterThan(0);
    expect(r.data[0]).toMatchObject({ actor_email: expect.any(String), occurred_at: expect.any(String) });
    for (const row of r.data) expect(`${row.action} ${row.entity_type}`).toMatch(/stock/i); // search covers action and entity
    const posts = await report('audit-logs', { search: 'STOCK_OUT.POST' });
    expect(posts.meta.total).toBeGreaterThan(0);
    for (const row of posts.data) expect(row.action).toBe('STOCK_OUT.POST');
    expect(r.columns.map((c) => c.key)).not.toContain('old_values');
    await get(`reports/audit-logs?warehouseId=${wh}`, VIEWER).then(status(403));
    await get(`reports/audit-logs/export?format=csv`, VIEWER).then(status(403));
    expect((await get(`reports/audit-logs?warehouseId=${wh}`, INV_ADMIN).then(status(200))).body.meta.total).toBeGreaterThan(0);
    const catalogue = (await get('reports', VIEWER).then(status(200))).body;
    expect(catalogue.reports.map((x: Row) => x.key)).not.toContain('audit-logs');
  });

  it('dashboard analytics: lots in stock, balance by lot, assets per category / department, repairs per category, top parts', async () => {
    const dash = async <T = Row>(path: string, query: Record<string, string> = {}, email = ADMIN) =>
      (await get(`dashboard/${path}?${new URLSearchParams({ warehouseId: wh, ...query })}`, email).then(status(200))).body as T;

    const lots = await dash<Row[]>('lot-balances', { limit: '50' });
    const summary = await dash('summary');
    expect(summary.lotsInStock).toBe(lots.length);
    const byLot = Object.fromEntries(lots.map((l) => [l.lotNo, l]));
    expect(byLot['P6-A']).toMatchObject({ lotId: lotA, productId: ram, quantity: '2', warehouseCode: 'WH-P6', sku: 'SP-RAM-16G' });
    expect(byLot['P6-B']).toMatchObject({ lotId: lotB, quantity: '5' });
    expect(lots.indexOf(byLot['P6-B'])).toBeLessThan(lots.indexOf(byLot['P6-A'])); // largest first

    const nbCategory = (await one<{ category_id: string }>(`SELECT category_id FROM products WHERE id = $1`, [notebook])).category_id;
    const byCategory = await dash<Row[]>('asset-breakdown', { by: 'CATEGORY' });
    expect(byCategory.find((c) => c.id === nbCategory)).toMatchObject({ total: 3, assigned: 1, inRepair: 1, inStock: 1, damaged: 0 });
    const dept = (await one<{ department_id: string }>(`SELECT department_id FROM users WHERE id = $1`, [somchai])).department_id;
    const byDept = await dash<Row[]>('asset-breakdown', { by: 'DEPARTMENT' });
    expect(byDept.find((d) => d.id === dept)).toMatchObject({ total: 1, assigned: 1 });
    expect(byDept.find((d) => d.id === null)).toMatchObject({ code: null, total: 2 });
    await get(`dashboard/asset-breakdown?by=LOT`).then(status(400));

    const repairs = await dash('repairs');
    expect(repairs.byCategory).toEqual([expect.objectContaining({ categoryId: nbCategory, requests: 1, repairedAssets: 1, assets: 3, failureRate: '33.3' })]);
    expect(repairs.topParts).toEqual([expect.objectContaining({ productId: ram, sku: 'SP-RAM-16G', quantity: '1', repairs: 1 })]);
  });

  it('exports CSV: UTF-8 BOM, localised header, RFC 4180 quoting and no formulas', async () => {
    const { res, bytes, text } = await csv('stock-by-lot', { productId: ram });
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="stock-by-lot-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = text.split('\r\n');
    expect(lines.at(-1)).toBe(''); // ends with CRLF
    expect(lines[0]).toBe('Lot,รหัสสินค้า,ชื่อสินค้า,คลัง,ตำแหน่ง,คงเหลือ,หน่วย,วันที่รับ,ใบรับ,ผู้จำหน่าย,หมดประกัน');
    expect(lines).toHaveLength(4); // header + 2 lots + trailing empty
    // The supplier name starts with "=": prefixed with an apostrophe, quoted because of the comma and quotes.
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(lines[1]).toMatch(/^P6-A,SP-RAM-16G,.*,WH-P6,P-01-01-01,2,PCS,/);

    const english = await http()
      .get(`/api/v1/reports/repair-parts/export?format=csv&warehouseId=${wh}`)
      .set(await as(ADMIN))
      .set('Accept-Language', 'en')
      .buffer(true)
      .parse(binary)
      .then(status(200));
    const enLines = (english.body as Buffer).subarray(3).toString('utf8').split('\r\n');
    expect(enLines[0]).toBe('Issued,Issue no.,Repair no.,Asset,Part SKU,Part,Lot,Technician,Issued,Returned,Used,Unit');
    expect(enLines[1]).toMatch(/,2,1,1,PCS$/);
    // A viewer can read reports but not export them, in any format.
    await get(`reports/stock-by-lot/export?format=csv&warehouseId=${wh}`, VIEWER).then(status(403));
    await get(`reports/stock-by-lot/export?format=ods&warehouseId=${wh}`).then(status(400));
  });

  it('runs a CSV export as a background job', async () => {
    const created = await http()
      .post('/api/v1/reports/jobs')
      .set(await as(ADMIN))
      .send({ reportKey: 'stock-by-lot', format: 'csv', filters: { warehouseId: wh } })
      .then(status(202));
    expect(created.body).toMatchObject({ reportKey: 'stock-by-lot', format: 'csv' });
    let job: Row = created.body;
    for (let i = 0; i < 200 && job.status !== 'DONE' && job.status !== 'FAILED'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      job = (await get(`reports/jobs/${created.body.id}`).then(status(200))).body;
    }
    expect(job).toMatchObject({ status: 'DONE', rowCount: 3, fileName: expect.stringMatching(/\.csv$/) });
    const file = await http().get(`/api/v1/reports/jobs/${job.id}/download`).set(await as(ADMIN)).buffer(true).parse(binary).then(status(200));
    expect(file.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect((file.body as Buffer).subarray(3).toString('utf8').split('\r\n')).toHaveLength(5); // header + 3 rows + trailing empty
  });
  it('offers employees to the report filter for report readers, former employees included', async () => {
    await service.query(`UPDATE users SET is_active = false WHERE email = 'asset.officer@example.com'`);
    try {
      const all = await get('reports/employees', VIEWER).then(status(200));
      expect(all.body.length).toBeGreaterThan(0);
      expect(all.body.length).toBeLessThanOrEqual(20);
      expect(Object.keys(all.body[0]).sort()).toEqual(['departmentName', 'departmentNameTh', 'employeeCode', 'fullName', 'fullNameTh', 'id', 'isActive']);
      const somchai = await one<{ id: string; full_name: string }>(`SELECT id, full_name FROM users WHERE email = $1`, [SOMCHAI]);
      const found = await get(`reports/employees?search=${encodeURIComponent('somchai@')}`, VIEWER).then(status(200));
      expect(found.body.map((e: { id: string }) => e.id)).toEqual([somchai.id]);
      const former = await one<{ id: string }>(`SELECT id FROM users WHERE email = 'asset.officer@example.com'`);
      const byId = await get(`reports/employees?id=${former.id}`, VIEWER).then(status(200));
      expect(byId.body).toEqual([expect.objectContaining({ id: former.id, isActive: false })]);
      // employee filter really narrows a report
      const mine = await report('employee-issues', { employeeId: somchai.id }, VIEWER);
      const nobody = await report('employee-issues', { employeeId: randomUUID() }, VIEWER);
      const everyone = await report('employee-issues', {}, VIEWER);
      expect(nobody.meta.total).toBe(0);
      expect(mine.meta.total).toBeLessThanOrEqual(everyone.meta.total);
      await get('reports/employees', SOMCHAI).then(status(403)); // self-service employee: no report.read
      await get('reports/employees', TECHNICIAN).then(status(403));
      await get('reports/employees?id=not-a-uuid', VIEWER).then(status(400));
    } finally {
      await service.query(`UPDATE users SET is_active = true WHERE email = 'asset.officer@example.com'`);
    }
  });
});
