// File: backend/test/integration/product-import.int-spec.ts
// Excel template / export / import. Key guarantee: an import is all-or-nothing —
// 1,000 rows with one bad row save nothing, and a failure while writing rolls back every row.
import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { CellValue, readXlsx, writeXlsx } from '../../src/common/xlsx/xlsx';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory, eventually } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const INV_ADMIN = 'inventory.admin@example.com';
const STAFF = 'staff.bkk@example.com';
const VIEWER = 'viewer@example.com';

const HEADER = ['sku*', 'barcode', 'name*', 'nameTh', 'categoryCode*', 'unitCode*', 'trackingType', 'isAsset', 'unitPrice', 'minStock', 'maxStock', 'supplierCode'];

function productRow(prefix: string, i: number): CellValue[] {
  const n = String(i).padStart(4, '0');
  return [`${prefix}-${n}`, `99${prefix.length}${n}`.padEnd(13, '7'), `Item ${prefix} ${n}`, `สินค้า ${n}`, 'OS-STA', 'PCS', '', '', 12.5, 10, 100, 'SUP-OFF'];
}

function workbook(rows: CellValue[][], header: CellValue[] = HEADER): Buffer {
  return writeXlsx([{ name: 'Products', rows: [header, ...rows] }]);
}

/** Response body of a binary download, collected as a Buffer. */
function binaryParser(res: request.Response, cb: (err: Error | null, body: Buffer) => void) {
  const stream = res as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('end', () => cb(null, Buffer.concat(chunks)));
}

describe('HTTP: product Excel import / export', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const count = async (pattern: string) =>
    (await service.query<{ n: number }>(`SELECT count(*)::int AS n FROM products WHERE sku LIKE $1`, [pattern])).rows[0].n;
  const upload = async (file: Buffer, query: string, email = ADMIN, name = 'products.xlsx') =>
    http().post(`/api/v1/products/import?${query}`).set(await as(email)).attach('file', file, name);

  beforeAll(async () => {
    db = await createTestDatabase('import');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url);
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
  });

  it('serves the template with every import column, instructions and the valid codes', async () => {
    const res = await http().get('/api/v1/products/import/template').set(await as(INV_ADMIN)).buffer(true).parse(binaryParser).expect(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toBe('attachment; filename="product-import-template.xlsx"');
    const header = readXlsx(res.body as Buffer)[0].cells;
    expect(header.slice(0, 6)).toEqual(['sku*', 'barcode', 'name*', 'nameTh', 'categoryCode*', 'unitCode*']);
    const codes = readXlsx(res.body as Buffer, { sheetName: 'Codes' }).map((r) => r.cells[1]);
    expect(codes).toEqual(expect.arrayContaining(['IT-NB', 'PCS', 'SUP-OFF']));
    await http().get('/api/v1/products/import/template').set(await as(STAFF)).expect(403);
  });

  it('validates 1,000 rows in a dry run without writing', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => productRow('DRY', i + 1));
    const res = await upload(workbook(rows), 'dryRun=true');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dryRun: true, valid: true, totalRows: 1000, toCreate: 1000, toUpdate: 0, committed: false, errorCount: 0 });
    expect(await count('DRY-%')).toBe(0);
  });

  it('imports nothing when one of 1,000 rows is invalid, and reports the exact row and column', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => productRow('BAD', i + 1));
    rows[736][5] = 'NOPE'; // unknown unit code on Excel row 738 (header is row 1)
    const res = await upload(workbook(rows), 'dryRun=false');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'IMPORT_INVALID', details: { totalRows: 1000, errorCount: 1 } });
    expect(res.body.details.errors).toEqual([expect.objectContaining({ row: 738, column: 'unitCode', code: 'UNKNOWN_CODE' })]);
    expect(res.body.message).toContain('1');
    expect(await count('BAD-%')).toBe(0);
  });

  it('imports 1,000 valid rows in one transaction and audits it once', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => productRow('IMP', i + 1));
    const res = await upload(workbook(rows), 'dryRun=false');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dryRun: false, committed: true, toCreate: 1000, valid: true });
    expect(await count('IMP-%')).toBe(1000);
    const p = await service.query<{ item_type: string; unit_price: string; min_stock: string; created_by: string | null }>(
      `SELECT item_type, trim_scale(unit_price)::text AS unit_price, trim_scale(min_stock)::text AS min_stock, created_by FROM products WHERE sku = 'IMP-0500'`,
    );
    expect(p.rows[0]).toMatchObject({ item_type: 'OFFICE_SUPPLY', unit_price: '12.5', min_stock: '10' });
    expect(p.rows[0].created_by).toBeTruthy();
    const audit = await service.query<{ new_values: { created: string[] } }>(`SELECT new_values FROM audit_logs WHERE action = 'PRODUCT.IMPORT'`);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].new_values.created).toHaveLength(1000);
  });

  it('rolls back every row when the write fails part-way (concurrent insert of the same SKU)', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => productRow('RACE', i + 1));
    const blocker = new Client({ connectionString: db.url });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        `INSERT INTO products (sku, name, category_id, item_type, unit_id)
         SELECT 'RACE-0900', 'Concurrent', c.id, c.item_type, u.id FROM categories c, units u WHERE c.code = 'OS-STA' AND u.code = 'PCS'`,
      );
      // The import validates (the uncommitted row is invisible), then blocks on the unique index.
      const pending = upload(workbook(rows), 'dryRun=false').then((r) => r);
      await eventually(async () => {
        const { rows: waiting } = await service.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return waiting[0].n > 0;
      }, 10_000);
      await blocker.query('COMMIT');
      const res = await pending;
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('DUPLICATE_SKU');
    } finally {
      await blocker.end();
    }
    expect(await count('RACE-%')).toBe(1); // only the concurrent row; none of the 1,000
  });

  it('reports every kind of row error in one pass', async () => {
    const rows: CellValue[][] = [
      ['E-1', '', '', '', 'OS-STA', 'PCS'], // name missing
      ['E-2', '', 'Two', '', 'XX', 'PCS'], // unknown category
      ['E-3', 'DUPBAR', 'Three', '', 'OS-STA', 'PCS'],
      ['E-3', 'DUPBAR', 'Three again', '', 'OS-STA', 'PCS'], // duplicate SKU + barcode in file
      ['NB-DELL-5440', '', 'Exists', '', 'IT-NB', 'UNIT'], // exists (create mode)
      ['E-6', '8850000000011', 'Barcode taken', '', 'OS-STA', 'PCS'], // barcode of NB-DELL-5440
      ['E-7', '', 'Asset', '', 'OS-STA', 'PCS', 'QUANTITY', 'Y'], // isAsset needs SERIALIZED
      ['E-8', '', 'Bad numbers', '', 'OS-STA', 'PCS', '', '', 'abc', 1.5], // price + fractional min for PCS
      ['E-9', '', 'Bad tracking', '', 'OS-STA', 'PCS', 'LOTS', 'maybe'],
    ];
    const res = await upload(workbook(rows), '');
    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(false);
    const found = res.body.errors.map((e: { row: number; column: string; code: string }) => `${e.row}:${e.column}:${e.code}`);
    expect(found).toEqual(
      expect.arrayContaining([
        '2:name:REQUIRED',
        '3:categoryCode:UNKNOWN_CODE',
        '5:sku:DUPLICATE_IN_FILE',
        '5:barcode:DUPLICATE_IN_FILE',
        '6:sku:DUPLICATE_SKU',
        '7:barcode:DUPLICATE_BARCODE',
        '8:isAsset:BUSINESS_RULE',
        '9:unitPrice:INVALID_VALUE',
        '10:trackingType:INVALID_VALUE',
        '10:isAsset:INVALID_VALUE',
      ]),
    );
    expect(res.body.errors.find((e: { row: number }) => e.row === 2).message).toBe('ต้องระบุ name');
    const en = await http().post('/api/v1/products/import').set(await as(ADMIN)).set('Accept-Language', 'en').attach('file', workbook(rows), 'p.xlsx');
    expect(en.body.errors.find((e: { row: number }) => e.row === 2).message).toBe('name is required');
  });

  it('upserts by SKU, reports unchanged rows, and refuses to change locked fields of moved products', async () => {
    const exported = await http().get('/api/v1/products/export?search=IMP-00').set(await as(ADMIN)).buffer(true).parse(binaryParser).expect(200);
    expect(exported.headers['x-export-rows']).toBe('99');
    const sheet = readXlsx(exported.body as Buffer);
    const header = sheet[0].cells;
    const data = sheet.slice(1).map((r) => r.cells);
    // Re-importing an export changes nothing.
    const same = await upload(writeXlsx([{ name: 'Products', rows: [header, ...data] }]), 'mode=upsert');
    expect(same.body).toMatchObject({ valid: true, toCreate: 0, toUpdate: 0, unchanged: 99 });

    const nameCol = header.indexOf('name');
    data[0][nameCol] = 'Renamed by import';
    const changed = await upload(writeXlsx([{ name: 'Products', rows: [header, ...data] }]), 'mode=upsert&dryRun=false');
    expect(changed.body).toMatchObject({ committed: true, toUpdate: 1, unchanged: 98 });
    expect((await service.query(`SELECT name FROM products WHERE sku = $1`, [data[0][0]])).rows[0].name).toBe('Renamed by import');

    // A product with stock movements cannot switch tracking type via import either.
    const { rows } = await service.query<{ sku: string }>(
      `SELECT p.sku::text AS sku FROM products p WHERE p.tracking_type = 'QUANTITY' AND EXISTS (SELECT 1 FROM stock_ledger l WHERE l.product_id = p.id) LIMIT 1`,
    );
    const locked = await upload(workbook([[rows[0].sku, '', 'Locked', '', 'OS-STA', 'UNIT', 'SERIALIZED']]), 'mode=upsert');
    expect(locked.body.errors.map((e: { code: string }) => e.code)).toContain('PRODUCT_FIELD_LOCKED');
  });

  it('exports with the list filters and only for roles allowed to export', async () => {
    const res = await http().get('/api/v1/products/export?itemType=IT_EQUIPMENT&sort=sku:desc').set(await as(STAFF)).buffer(true).parse(binaryParser).expect(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="products-\d{8}\.xlsx"$/);
    const rows = readXlsx(res.body as Buffer);
    const header = rows[0].cells;
    expect(header).toEqual(expect.arrayContaining(['sku', 'itemType', 'totalQuantity', 'stockStatus']));
    const skus = rows.slice(1).map((r) => r.cells[0] as string);
    expect([...skus].sort().reverse()).toEqual(skus);
    expect(rows.slice(1).every((r) => r.cells[header.indexOf('itemType')] === 'IT_EQUIPMENT')).toBe(true);
    const viewer = await http().get('/api/v1/products/export').set(await as(VIEWER)).expect(403);
    expect(viewer.body.details.required).toEqual(['product.read', 'report.export']);
  });

  it('rejects files that are not .xlsx, too large, empty or missing required columns', async () => {
    const notXlsx = await upload(Buffer.from('sku,name\nA,B'), '', ADMIN, 'products.xlsx');
    expect(notXlsx.body).toMatchObject({ code: 'INVALID_FILE', details: { reason: 'NOT_XLSX' } });
    const csv = await upload(workbook([productRow('CSV', 1)]), '', ADMIN, 'products.csv');
    expect(csv.body.details.reason).toBe('NOT_XLSX');
    const big = await upload(Buffer.alloc(5 * 1024 * 1024 + 1, 1), '');
    expect(big.status).toBe(413);
    expect(big.body.code).toBe('PAYLOAD_TOO_LARGE');
    const missing = await upload(workbook([['A', 'Name']], ['sku', 'name']), '');
    expect(missing.body).toMatchObject({ code: 'INVALID_FILE', details: { reason: 'MISSING_COLUMNS', columns: ['categoryCode', 'unitCode'] } });
    const empty = await upload(workbook([]), '');
    expect(empty.body.details.reason).toBe('NO_DATA');
    const none = await http().post('/api/v1/products/import').set(await as(ADMIN)).expect(400);
    expect(none.body.details.reason).toBe('NO_FILE');
    const tooMany = await upload(workbook(Array.from({ length: 5001 }, (_, i) => productRow('MANY', i))), '');
    expect(tooMany.body.details.reason).toBe('TOO_MANY_ROWS');
    await upload(workbook([productRow('STAFF', 1)]), '', STAFF).then((r) => expect(r.status).toBe(403));
  });
});
