// File: backend/test/integration/products.int-spec.ts
// Products: list / lookup / CRUD rules / status / stock / images (Supabase Storage stand-in).
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const STAFF_BKK = 'staff.bkk@example.com';
const STAFF_CNX = 'staff.cnx@example.com';
const EMPLOYEE = 'somchai@example.com';
const VIEWER = 'viewer@example.com';

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const BUCKET = 'iams-files';

/** In-memory stand-in for the Supabase Storage REST API (only what the API uses). */
function createStorageServer(objects: Map<string, Buffer>, calls: string[]): Server {
  return createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = decodeURIComponent(url.pathname);
      const body = Buffer.concat(chunks);
      calls.push(`${req.method} ${path}`);
      const json = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      const prefix = (p: string) => (path.startsWith(p) ? path.slice(p.length) : null);
      let key: string | null;
      // Browsers upload with the signed token only; every other call needs the service-role key.
      if (req.method === 'PUT' && (key = prefix(`/storage/v1/object/upload/sign/${BUCKET}/`)) !== null) {
        if (url.searchParams.get('token') !== 'upload-token') return json(403, { error: 'InvalidSignature' });
        objects.set(key, body);
        return json(200, { Key: `${BUCKET}/${key}` });
      }
      if (req.headers.authorization !== 'Bearer service-role-test-key' || req.headers.apikey !== 'service-role-test-key') {
        return json(403, { error: 'Unauthorized' });
      }
      if (req.method === 'POST' && (key = prefix(`/storage/v1/object/upload/sign/${BUCKET}/`)) !== null) {
        return json(200, { url: `/object/upload/sign/${BUCKET}/${key}?token=upload-token` });
      }
      if (req.method === 'GET' && (key = prefix(`/storage/v1/object/authenticated/${BUCKET}/`)) !== null) {
        const data = objects.get(key);
        if (!data) return json(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
        res.setHeader('Content-Length', String(data.length));
        return res.end(data);
      }
      if (req.method === 'POST' && (key = prefix(`/storage/v1/object/sign/${BUCKET}/`)) !== null) {
        return json(200, { signedURL: `/object/sign/${BUCKET}/${key}?token=download-token` });
      }
      if (req.method === 'DELETE' && path === `/storage/v1/object/${BUCKET}`) {
        const { prefixes } = JSON.parse(body.toString() || '{}') as { prefixes: string[] };
        prefixes.forEach((p) => objects.delete(p));
        return json(200, []);
      }
      return json(404, { error: 'not found' });
    });
  });
}

describe('HTTP: products', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  let storage: Server;
  let storageUrl: string;
  const objects = new Map<string, Buffer>();
  const storageCalls: string[] = [];
  const tokenFor = createTokenFactory();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await service.query(sql, params)).rows[0] as T;
  const idOf = async (table: 'categories' | 'units' | 'suppliers' | 'warehouses' | 'products', column: string, value: string) =>
    (await one<{ id: string }>(`SELECT id FROM ${table} WHERE ${column} = $1`, [value])).id;
  const productId = (sku: string) => idOf('products', 'sku', sku);

  /** A seeded product that has stock in WH-BKK-HQ only. */
  let stocked: { sku: string; id: string; qty: string };

  beforeAll(async () => {
    storage = createStorageServer(objects, storageCalls);
    await new Promise<void>((resolve) => storage.listen(0, '127.0.0.1', resolve));
    storageUrl = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`;

    db = await createTestDatabase('products');
    service = createDatabaseService(db.url, 5);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, {
      SUPABASE_URL: storageUrl,
      SUPABASE_JWT_ISSUER: 'http://supabase.test/auth/v1',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
      SUPABASE_STORAGE_BUCKET: BUCKET,
    });
    stocked = await one(
      `SELECT p.sku::text AS sku, p.id, trim_scale(SUM(b.quantity))::text AS qty
         FROM products p JOIN stock_balances b ON b.product_id = p.id JOIN warehouses w ON w.id = b.warehouse_id
        WHERE p.tracking_type = 'QUANTITY'
        GROUP BY p.id
       HAVING SUM(b.quantity) > 0 AND bool_and(w.code = 'WH-BKK-HQ')
        ORDER BY p.sku LIMIT 1`,
    );
    expect(stocked).toBeDefined();
  });

  afterAll(async () => {
    await app.close();
    await service.onModuleDestroy();
    await db.drop();
    await new Promise((r) => storage.close(r));
  });

  describe('list and lookup', () => {
    it('lets every role list products; filters by search (Thai), item type, category tree, tracking type and status', async () => {
      const all = await http().get('/api/v1/products?pageSize=100').set(await as(EMPLOYEE)).expect(200);
      expect(all.body.meta.total).toBe((await one<{ n: number }>(`SELECT count(*)::int AS n FROM products`)).n);

      const thai = await http().get(`/api/v1/products?search=${encodeURIComponent('โน้ตบุ๊ก')}`).set(await as(EMPLOYEE)).expect(200);
      // Thai names match too ("แรม DDR4 16GB โน้ตบุ๊ก" is a notebook RAM module).
      expect(thai.body.data.map((p: { sku: string }) => p.sku).sort()).toEqual(['NB-DELL-5440', 'NB-LEN-T14', 'SP-RAM-16G']);

      const it = await idOf('categories', 'code', 'IT');
      const tree = await http().get(`/api/v1/products?categoryId=${it}&pageSize=100`).set(await as(EMPLOYEE)).expect(200);
      // All products of IT's sub-categories.
      expect(tree.body.meta.total).toBe((await one<{ n: number }>(`SELECT count(*)::int AS n FROM products WHERE item_type = 'IT_EQUIPMENT'`)).n);
      expect(tree.body.data.every((p: { itemType: string }) => p.itemType === 'IT_EQUIPMENT')).toBe(true);

      const serial = await http().get('/api/v1/products?trackingType=SERIALIZED&itemType=TOOL_EQUIPMENT').set(await as(EMPLOYEE)).expect(200);
      const expected = await service.query<{ sku: string }>(
        `SELECT sku::text AS sku FROM products WHERE tracking_type = 'SERIALIZED' AND item_type = 'TOOL_EQUIPMENT' ORDER BY sku`,
      );
      expect(serial.body.data.map((p: { sku: string }) => p.sku)).toEqual(expected.rows.map((r) => r.sku));
      expect(expected.rows.length).toBeGreaterThanOrEqual(3);

      const out = await http().get('/api/v1/products?stockStatus=OUT_OF_STOCK&pageSize=100').set(await as(ADMIN)).expect(200);
      expect(out.body.data.every((p: { totalQuantity: string; stockStatus: string }) => p.totalQuantity === '0' && p.stockStatus === 'OUT_OF_STOCK')).toBe(true);
      const low = await http().get('/api/v1/products?stockStatus=LOW_STOCK&pageSize=100').set(await as(ADMIN)).expect(200);
      for (const p of low.body.data) expect(Number(p.totalQuantity)).toBeLessThanOrEqual(Number(p.minStock));
    });

    it('sorts by quantity and rejects unknown sort fields', async () => {
      const res = await http().get('/api/v1/products?sort=totalQuantity:desc&pageSize=5').set(await as(ADMIN)).expect(200);
      const qty = res.body.data.map((p: { totalQuantity: string }) => Number(p.totalQuantity));
      expect([...qty].sort((a, b) => b - a)).toEqual(qty);
      expect((await http().get('/api/v1/products?sort=cost:asc').set(await as(ADMIN)).expect(400)).body.code).toBe('VALIDATION_ERROR');
    });

    it('shows stock only for warehouses the caller may view', async () => {
      const admin = await http().get(`/api/v1/products/${stocked.id}`).set(await as(ADMIN)).expect(200);
      expect(admin.body.totalQuantity).toBe(stocked.qty);
      expect(admin.body.stockByWarehouse.map((w: { warehouseCode: string }) => w.warehouseCode)).toEqual(['WH-BKK-HQ']);

      const cnx = await http().get(`/api/v1/products/${stocked.id}`).set(await as(STAFF_CNX)).expect(200);
      expect(cnx.body).toMatchObject({ totalQuantity: '0', stockStatus: 'OUT_OF_STOCK', stockByWarehouse: [] });

      const bkk = await idOf('warehouses', 'code', 'WH-BKK-HQ');
      const denied = await http().get(`/api/v1/products?warehouseId=${bkk}`).set(await as(STAFF_CNX)).expect(403);
      expect(denied.body.code).toBe('WAREHOUSE_ACCESS_DENIED');
      const viewer = await http().get(`/api/v1/products?warehouseId=${bkk}&search=${stocked.sku}`).set(await as(VIEWER)).expect(200);
      expect(viewer.body.data[0].totalQuantity).toBe(stocked.qty);
    });

    it('looks up a product by barcode or SKU, case-insensitively', async () => {
      const byBarcode = await http().get('/api/v1/products/lookup?code=8850000000011').set(await as(EMPLOYEE)).expect(200);
      expect(byBarcode.body.sku).toBe('NB-DELL-5440');
      const bySku = await http().get('/api/v1/products/lookup?code=nb-dell-5440').set(await as(EMPLOYEE)).expect(200);
      expect(bySku.body.id).toBe(byBarcode.body.id);
      expect((await http().get('/api/v1/products/lookup?code=NOPE').set(await as(EMPLOYEE)).expect(404)).body.code).toBe('NOT_FOUND');
    });
  });

  describe('create / update rules', () => {
    let created: { id: string; version: string };

    it('creates a product: item type from the category, decimals as strings, audited', async () => {
      const res = await http()
        .post('/api/v1/products')
        .set(await as(ADMIN))
        .send({
          sku: 'TAB-SAM-A9',
          barcode: '8859999000001',
          name: 'Samsung Galaxy Tab A9',
          nameTh: 'แท็บเล็ต Samsung Galaxy Tab A9',
          categoryId: await idOf('categories', 'code', 'IT-ACC'),
          unitId: await idOf('units', 'code', 'UNIT'),
          trackingType: 'SERIALIZED',
          isAsset: true,
          minStock: '2.0000',
          maxStock: '10',
          specifications: { ram: '4GB', storageGb: 64, cellular: false },
          defaultSupplierId: await idOf('suppliers', 'code', 'SUP-ITS'),
          warrantyMonths: 12,
        })
        .expect(201);
      expect(res.body).toMatchObject({
        sku: 'TAB-SAM-A9',
        itemType: 'IT_EQUIPMENT',
        minStock: '2',
        maxStock: '10',
        reorderPoint: null,
        totalQuantity: '0',
        stockStatus: 'OUT_OF_STOCK',
        hasMovements: false,
        hasImage: false,
        imageUrl: null,
        specifications: { ram: '4GB', storageGb: 64, cellular: false },
        defaultSupplier: { code: 'SUP-ITS', isActive: true },
      });
      expect(res.headers.etag).toBe(`"${res.body.version}"`);
      created = res.body;
      const audit = await one<{ n: number }>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'PRODUCT.CREATE' AND entity_id = $1`, [created.id]);
      expect(audit.n).toBe(1);
    });

    it('rejects duplicate SKU / barcode with specific codes', async () => {
      const base = { name: 'X', categoryId: await idOf('categories', 'code', 'IT-ACC'), unitId: await idOf('units', 'code', 'PCS') };
      const sku = await http().post('/api/v1/products').set(await as(ADMIN)).send({ ...base, sku: 'tab-sam-a9' }).expect(409);
      expect(sku.body.code).toBe('DUPLICATE_SKU');
      const barcode = await http().post('/api/v1/products').set(await as(ADMIN)).send({ ...base, sku: 'NEW-1', barcode: '8859999000001' }).expect(409);
      expect(barcode.body.code).toBe('DUPLICATE_BARCODE');
    });

    it('enforces the business rules with field-level errors', async () => {
      const acc = await idOf('categories', 'code', 'IT-ACC');
      const pcs = await idOf('units', 'code', 'PCS');
      const metre = await idOf('units', 'code', 'M');
      const post = async (body: Record<string, unknown>, status: number) =>
        http()
          .post('/api/v1/products')
          .set(await as(ADMIN))
          .send({ sku: 'RULE-1', name: 'Rule', categoryId: acc, unitId: pcs, ...body })
          .expect(status);
      const fields = (res: request.Response) => res.body.details.map((d: { field: string }) => d.field).sort();

      expect(fields(await post({ isAsset: true }, 400))).toEqual(['isAsset']);
      expect(fields(await post({ unitId: metre, trackingType: 'SERIALIZED' }, 400))).toEqual(['unitId']);
      expect(fields(await post({ minStock: '1.5', maxStock: '0.5' }, 400))).toEqual(['maxStock', 'minStock']);
      expect(fields(await post({ reorderPoint: '1.23456', minStock: '-1' }, 400))).toEqual(['minStock', 'reorderPoint']);
      // V3: products carry no price.
      expect((await post({ unitPrice: '10' }, 400)).body.code).toBe('VALIDATION_ERROR');
      expect(fields(await post({ specifications: { a: { nested: true } } }, 400))).toEqual(['specifications']);
      expect(fields(await post({ sku: 'has space', barcode: 'ไทย' }, 400))).toEqual(['barcode', 'sku']);
      // Decimal unit: fractional settings are fine.
      await post({ sku: 'RULE-M', unitId: metre, minStock: '12.5' }, 201);

      await service.query(`UPDATE suppliers SET is_active = false WHERE code = 'SUP-TLS'`);
      const inactive = await post({ sku: 'RULE-2', defaultSupplierId: await idOf('suppliers', 'code', 'SUP-TLS') }, 422);
      expect(inactive.body).toMatchObject({ code: 'INACTIVE_REFERENCE', details: [{ field: 'defaultSupplierId' }] });
      await service.query(`UPDATE suppliers SET is_active = true WHERE code = 'SUP-TLS'`);
    });

    it('updates with If-Match, re-derives the item type, and is a no-op for identical values', async () => {
      const current = await http().get(`/api/v1/products/${created.id}`).set(await as(ADMIN)).expect(200);
      const same = await http()
        .patch(`/api/v1/products/${created.id}`)
        .set(await as(ADMIN))
        .set('If-Match', current.headers.etag)
        .send({ minStock: '2.0', specifications: { cellular: false, ram: '4GB', storageGb: 64 } })
        .expect(200);
      expect(same.body.version).toBe(current.body.version);

      const moved = await http()
        .patch(`/api/v1/products/${created.id}`)
        .set(await as(ADMIN))
        .set('If-Match', current.headers.etag)
        .send({ categoryId: await idOf('categories', 'code', 'TL-MEA'), barcode: '' })
        .expect(200);
      expect(moved.body).toMatchObject({ itemType: 'TOOL_EQUIPMENT', barcode: null, category: { code: 'TL-MEA' } });
      const stale = await http().patch(`/api/v1/products/${created.id}`).set(await as(ADMIN)).set('If-Match', current.headers.etag).send({ name: 'x' }).expect(412);
      expect(stale.body.code).toBe('PRECONDITION_FAILED');
      const empty = await http().patch(`/api/v1/products/${created.id}`).set(await as(ADMIN)).send({ name: null }).expect(400);
      expect(empty.body.details[0].field).toBe('name');
    });

    it('locks tracking type, unit and asset flag once the product has stock movements', async () => {
      const res = await http().patch(`/api/v1/products/${stocked.id}`).set(await as(ADMIN)).send({ trackingType: 'SERIALIZED' }).expect(409);
      expect(res.body).toMatchObject({ code: 'PRODUCT_FIELD_LOCKED', details: { field: 'trackingType' } });
      const unit = await http()
        .patch(`/api/v1/products/${stocked.id}`)
        .set(await as(ADMIN))
        .send({ unitId: await idOf('units', 'code', 'BOX') })
        .expect(409);
      expect(unit.body.details.field).toBe('unitId');
      const detail = await http().get(`/api/v1/products/${stocked.id}`).set(await as(ADMIN)).expect(200);
      expect(detail.body.hasMovements).toBe(true);
      await http().patch(`/api/v1/products/${stocked.id}`).set(await as(ADMIN)).send({ minStock: '3', nameTh: 'แก้ไขชื่อได้' }).expect(200);
    });

    it('forbids product changes to staff and employees', async () => {
      for (const email of [STAFF_BKK, EMPLOYEE, VIEWER]) {
        const res = await http().patch(`/api/v1/products/${created.id}`).set(await as(email)).send({ name: 'x' }).expect(403);
        expect(res.body.details.required).toEqual(['product.manage']);
      }
    });
  });

  describe('status, stock and movements', () => {
    it('deactivates only products without stock', async () => {
      const busy = await http().patch(`/api/v1/products/${stocked.id}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(409);
      expect(busy.body).toMatchObject({ code: 'PRODUCT_HAS_STOCK', details: { quantity: stocked.qty } });

      const id = await productId('TAB-SAM-A9');
      const off = await http().patch(`/api/v1/products/${id}/status`).set(await as(ADMIN)).send({ isActive: false }).expect(200);
      expect(off.body.isActive).toBe(false);
      const list = await http().get('/api/v1/products?isActive=false').set(await as(ADMIN)).expect(200);
      expect(list.body.data.map((p: { sku: string }) => p.sku)).toEqual(['TAB-SAM-A9']);
      await http().patch(`/api/v1/products/${id}/status`).set(await as(ADMIN)).send({ isActive: true }).expect(200);
    });

    it('returns stock per location and ledger movements, filtered by warehouse access', async () => {
      const stock = await http().get(`/api/v1/products/${stocked.id}/stock`).set(await as(STAFF_BKK)).expect(200);
      expect(stock.body.length).toBeGreaterThan(0);
      const sum = stock.body.reduce((s: number, r: { quantity: string }) => s + Number(r.quantity), 0);
      expect(String(sum)).toBe(stocked.qty);
      expect((await http().get(`/api/v1/products/${stocked.id}/stock`).set(await as(STAFF_CNX)).expect(200)).body).toEqual([]);

      const moves = await http().get(`/api/v1/products/${stocked.id}/movements?pageSize=50`).set(await as(STAFF_BKK)).expect(200);
      expect(moves.body.meta.total).toBeGreaterThan(0);
      const entries = moves.body.data.map((m: { entryNo: string }) => Number(m.entryNo));
      expect([...entries].sort((a, b) => b - a)).toEqual(entries);
      expect(moves.body.data[0]).toMatchObject({ transactionNo: expect.any(String), direction: expect.stringMatching(/^(IN|OUT)$/) });
      expect((await http().get(`/api/v1/products/${stocked.id}/movements`).set(await as(STAFF_CNX)).expect(200)).body.meta.total).toBe(0);
    });
  });

  describe('image upload (signed URL -> PUT -> confirm)', () => {
    let id: string;
    beforeAll(async () => {
      id = await productId('TAB-SAM-A9');
    });

    const ticket = async (mimeType = 'image/png') =>
      (
        await http()
          .post(`/api/v1/products/${id}/image/upload-url`)
          .set(await as(ADMIN))
          .send({ fileName: 'tab.png', mimeType, sizeBytes: PNG.length })
          .expect(200)
      ).body as { uploadUrl: string; storagePath: string; bucket: string };

    it('uploads, verifies and serves a signed URL; replacing keeps history', async () => {
      const t = await ticket();
      expect(t.storagePath).toMatch(new RegExp(`^PRODUCT/${id}/[0-9a-f-]{36}\\.png$`));
      expect(t.uploadUrl.startsWith(`${storageUrl}/storage/v1/object/upload/sign/${BUCKET}/`)).toBe(true);
      const put = await fetch(t.uploadUrl, { method: 'PUT', body: PNG, headers: { 'Content-Type': 'image/png' } });
      expect(put.ok).toBe(true);

      const before = await http().get(`/api/v1/products/${id}`).set(await as(ADMIN)).expect(200);
      const confirmed = await http()
        .put(`/api/v1/products/${id}/image`)
        .set(await as(ADMIN))
        .set('If-Match', before.headers.etag)
        .send({ storagePath: t.storagePath, fileName: '../../evil\u0000name.png' })
        .expect(200);
      expect(confirmed.body.hasImage).toBe(true);
      expect(confirmed.body.imageUrl).toBe(`${storageUrl}/storage/v1/object/sign/${BUCKET}/${t.storagePath}?token=download-token`);
      const attachment = await one<{ file_name: string; mime_type: string; size_bytes: string; checksum_sha256: string }>(
        `SELECT file_name, mime_type, size_bytes::text, checksum_sha256 FROM attachments WHERE storage_path = $1`,
        [t.storagePath],
      );
      expect(attachment).toMatchObject({ file_name: 'evil_name.png', mime_type: 'image/png', size_bytes: String(PNG.length) });
      expect(attachment.checksum_sha256).toMatch(/^[a-f0-9]{64}$/);

      const second = await ticket();
      await fetch(second.uploadUrl, { method: 'PUT', body: PNG });
      await http().put(`/api/v1/products/${id}/image`).set(await as(ADMIN)).send({ storagePath: second.storagePath, fileName: 'b.png' }).expect(200);
      const rows = await service.query<{ deleted: boolean }>(
        `SELECT deleted_at IS NOT NULL AS deleted FROM attachments WHERE entity_type = 'PRODUCT' AND entity_id = $1 ORDER BY uploaded_at`,
        [id],
      );
      expect(rows.rows.map((r) => r.deleted)).toEqual([true, false]);
    });

    it('rejects a file that is not really an image (and deletes it), unknown paths and missing uploads', async () => {
      const t = await ticket();
      await fetch(t.uploadUrl, { method: 'PUT', body: Buffer.from('<script>alert(1)</script>') });
      const fake = await http().put(`/api/v1/products/${id}/image`).set(await as(ADMIN)).send({ storagePath: t.storagePath, fileName: 'x.png' }).expect(400);
      expect(fake.body).toMatchObject({ code: 'INVALID_FILE', details: { reason: 'NOT_AN_IMAGE' } });
      expect(objects.has(t.storagePath)).toBe(false);

      const other = await productId('NB-DELL-5440');
      const foreign = await http()
        .put(`/api/v1/products/${id}/image`)
        .set(await as(ADMIN))
        .send({ storagePath: t.storagePath.replace(id, other), fileName: 'x.png' })
        .expect(400);
      expect(foreign.body.details.reason).toBe('INVALID_PATH');

      const missing = await ticket();
      const notUploaded = await http().put(`/api/v1/products/${id}/image`).set(await as(ADMIN)).send({ storagePath: missing.storagePath, fileName: 'x.png' }).expect(400);
      expect(notUploaded.body.details.reason).toBe('NOT_UPLOADED');

      const tooBig = await http()
        .post(`/api/v1/products/${id}/image/upload-url`)
        .set(await as(ADMIN))
        .send({ fileName: 'big.png', mimeType: 'image/png', sizeBytes: 6 * 1024 * 1024 })
        .expect(400);
      expect(tooBig.body.details[0].field).toBe('sizeBytes');
      const gif = await http()
        .post(`/api/v1/products/${id}/image/upload-url`)
        .set(await as(ADMIN))
        .send({ fileName: 'a.gif', mimeType: 'image/gif', sizeBytes: 10 })
        .expect(400);
      expect(gif.body.details[0].field).toBe('mimeType');
    });

    it('removes the image', async () => {
      const res = await http().delete(`/api/v1/products/${id}/image`).set(await as(ADMIN)).expect(200);
      expect(res.body).toMatchObject({ hasImage: false, imageUrl: null });
      const live = await one<{ n: number }>(`SELECT count(*)::int AS n FROM attachments WHERE entity_id = $1 AND deleted_at IS NULL`, [id]);
      expect(live.n).toBe(0);
      expect(storageCalls.every((c) => !c.includes('service-role'))).toBe(true);
    });
  });
});
