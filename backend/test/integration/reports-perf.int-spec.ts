// File: backend/test/integration/reports-perf.int-spec.ts
// Performance target of Phase 9: reports over 100,000 ledger rows answer in under 2 seconds.
// 100k ledger rows are generated in a dedicated warehouse (20 slots × the seeded quantity products),
// spread over the last 360 days, through the real ledger trigger, so balances stay consistent.
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity } from '../../src/database/integrity';
import { SEED_ADMIN_EMAIL } from '../../src/database/seeds/data/users';
import { runSeed } from '../../src/database/seeds/seed';
import { createTestApp, createTokenFactory } from '../helpers/test-app';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const ADMIN = SEED_ADMIN_EMAIL;
const ROWS = 100_000;
const LIMIT_MS = 2000;
const SLOTS = 20;

describe('Reports performance (100k ledger rows)', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let app: INestApplication;
  const tokenFor = createTokenFactory();
  let auth: { Authorization: string };
  let perf: string;
  const timings: string[] = [];

  /** GET and assert it answered 200 within the limit. */
  const timed = async (label: string, path: string) => {
    const started = performance.now();
    const res = await request(app.getHttpServer()).get(`/api/v1/${path}`).set(auth);
    const ms = Math.round(performance.now() - started);
    if (res.status !== 200) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
    timings.push(`${label.padEnd(46)} ${String(ms).padStart(5)} ms`);
    expect(ms).toBeLessThan(LIMIT_MS);
    return res.body;
  };

  beforeAll(async () => {
    db = await createTestDatabase('reports_perf');
    service = createDatabaseService(db.url, 4);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    app = await createTestApp(db.url, { REPORT_SYNC_MAX_ROWS: '5000' });
    auth = { Authorization: `Bearer ${await tokenFor(ADMIN)}` };
    const http = () => request(app.getHttpServer());
    const admin = { Authorization: `Bearer ${await tokenFor('inventory.admin@example.com')}` };

    perf = (await http().post('/api/v1/warehouses').set(admin).send({ code: 'WH-PERF', name: 'Performance', branchCode: 'PRF' }).expect(201)).body.id;
    const loc = async (body: Record<string, unknown>) => (await http().post(`/api/v1/warehouses/${perf}/locations`).set(admin).send(body).expect(201)).body.id as string;
    const zone = await loc({ code: 'P' });
    const rack = await loc({ parentId: zone, code: '01' });
    const shelf = await loc({ parentId: rack, code: '01' });
    for (let i = 1; i <= SLOTS; i++) await loc({ parentId: shelf, code: String(i).padStart(2, '0') });

    // Two documents carry the rows: a receipt (IN lines) and an issue to somchai (OUT lines). Lines are
    // inserted while the documents are DRAFT, the ledger rows are written in line order, then both are posted.
    const started = Date.now();
    await service.withTransaction(
      async (c) => {
        await c.query(`SET LOCAL statement_timeout = 0`);
        const ids = (
          await c.query<{ id: string; transaction_type: string }>(
            `INSERT INTO stock_transactions (transaction_no, transaction_type, warehouse_id, requester_id, purpose, created_by)
             SELECT v.no, v.type::transaction_type, $1, CASE WHEN v.type = 'STOCK_OUT' THEN r.id END, CASE WHEN v.type = 'STOCK_OUT' THEN 'perf' END, a.id
               FROM (VALUES ('PERF-IN', 'STOCK_IN'), ('PERF-OUT', 'STOCK_OUT')) v(no, type),
                    (SELECT id FROM users WHERE email = 'somchai@example.com') r, (SELECT id FROM users WHERE email = $2) a
             RETURNING id, transaction_type::text`,
            [perf, ADMIN],
          )
        ).rows;
        const docIn = ids.find((r) => r.transaction_type === 'STOCK_IN')!.id;
        const docOut = ids.find((r) => r.transaction_type === 'STOCK_OUT')!.id;
        // key = (product, slot); every key gets IN, IN, OUT, IN, IN, OUT, ... so balances never go negative.
        await c.query(
          `WITH prods AS (SELECT array_agg(id ORDER BY sku) AS ids FROM products WHERE is_active AND tracking_type = 'QUANTITY'),
                slots AS (SELECT array_agg(id ORDER BY full_code) AS ids FROM warehouse_locations WHERE warehouse_id = $1 AND level = 'SLOT'),
                gen AS (SELECT g, (g / (cardinality(prods.ids) * cardinality(slots.ids))) % 3 = 2 AS is_out,
                               prods.ids[1 + g % cardinality(prods.ids)] AS product_id,
                               slots.ids[1 + (g / cardinality(prods.ids)) % cardinality(slots.ids)] AS location_id
                          FROM prods, slots, generate_series(0, $4::int - 1) g)
           INSERT INTO stock_transaction_items (transaction_id, line_no, product_id, from_location_id, to_location_id, quantity, unit_cost)
           SELECT CASE WHEN is_out THEN $3::uuid ELSE $2::uuid END, g + 1, product_id,
                  CASE WHEN is_out THEN location_id END, CASE WHEN is_out THEN NULL ELSE location_id END, 1, 100 + (g % 7) * 5
             FROM gen ORDER BY g`,
          [perf, docIn, docOut, ROWS],
        );
        await c.query(
          `INSERT INTO stock_ledger (transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id, location_id,
                                     quantity, unit_cost, value_change, balance_qty_after, balance_value_after, avg_cost_after, posted_at, created_by)
           SELECT i.transaction_id, i.id, t.transaction_type, CASE WHEN i.from_location_id IS NULL THEN 'IN' ELSE 'OUT' END::ledger_direction,
                  i.product_id, $1, COALESCE(i.to_location_id, i.from_location_id), i.quantity, i.unit_cost, 0, 0, 0, 0,
                  now() - interval '360 days' + (i.line_no - 1) * interval '311 seconds', t.created_by
             FROM stock_transaction_items i JOIN stock_transactions t ON t.id = i.transaction_id
            WHERE t.id IN ($2, $3)
            ORDER BY i.line_no`,
          [perf, docIn, docOut],
        );
        await c.query(
          `UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = created_by,
                  transaction_date = (now() AT TIME ZONE 'Asia/Bangkok')::date - 360
            WHERE id IN ($1, $2)`,
          [docIn, docOut],
        );
      },
      { maxRetries: 0 },
    );
    await service.query('ANALYZE');
    timings.push(`generate ${ROWS} ledger rows: ${Date.now() - started} ms`);
  }, 600_000);

  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log(`Report timings over ${ROWS} ledger rows:\n${timings.join('\n')}`);
    await app?.close();
    await service?.onModuleDestroy();
    await db?.drop();
  });

  it('keeps the ledger and balances consistent', async () => {
    const { n } = (await service.query<{ n: number }>('SELECT count(*)::int AS n FROM stock_ledger WHERE warehouse_id = $1', [perf])).rows[0];
    expect(n).toBe(ROWS);
    const integrity = await service.withTransaction((c) => checkIntegrity(c));
    expect(integrity.reconciliationMismatches).toBe(0);
    expect(integrity.negativeBalances).toBe(0);
  });

  it('answers every report and dashboard query in under 2 s', async () => {
    await timed('warm-up', 'reports/stock-movement?pageSize=50');
    const from = (await service.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date - 90, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const asOf = (await service.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date - 180, 'YYYY-MM-DD') AS d`)).rows[0].d;

    const all = await timed('stock-movement: all, page 1', 'reports/stock-movement?pageSize=200');
    expect(all.meta.total).toBeGreaterThanOrEqual(ROWS);
    await timed('stock-movement: last page', `reports/stock-movement?pageSize=200&page=${Math.ceil(all.meta.total / 200)}`);
    await timed('stock-movement: one warehouse, 90 days', `reports/stock-movement?warehouseId=${perf}&dateFrom=${from}&pageSize=200`);
    await timed('stock-movement: search by SKU', 'reports/stock-movement?search=OS-PAPER&pageSize=200');
    await timed('stock-balance: current', 'reports/stock-balance?pageSize=200');
    const past = await timed('stock-balance: as of 180 days ago', `reports/stock-balance?asOfDate=${asOf}&pageSize=200`);
    expect(past.meta.total).toBeGreaterThan(0);
    await timed('stock-valuation: as of 180 days ago, category', `reports/stock-valuation?asOfDate=${asOf}&groupBy=CATEGORY`);
    await timed('stock-valuation: as of 180 days ago, product', `reports/stock-valuation?asOfDate=${asOf}&groupBy=PRODUCT&pageSize=200`);
    await timed('stock-in report', 'reports/stock-in?pageSize=200');
    await timed('employee-issues report', 'reports/employee-issues?pageSize=200');
    await timed('warehouses report', 'reports/warehouses');
    await timed('slots report', 'reports/slots?pageSize=200');
    await timed('low-stock report', 'reports/low-stock?pageSize=200');
    await timed('dashboard summary', 'dashboard/summary');
    await timed('dashboard monthly movement (12 months)', 'dashboard/monthly-movement?months=12');
    await timed('dashboard top issued (365 days)', 'dashboard/top-issued?days=365');
    await timed('dashboard low stock', 'dashboard/low-stock');
  });

  it('exports 5,000 rows directly in under 2 s', async () => {
    const started = performance.now();
    const from = (await service.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date - 14, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const res = await request(app.getHttpServer()).get(`/api/v1/reports/stock-movement/export?format=xlsx&warehouseId=${perf}&dateFrom=${from}`).set(auth);
    const ms = Math.round(performance.now() - started);
    expect(res.status).toBe(200);
    const rows = Number(res.headers['x-report-rows']);
    expect(rows).toBeGreaterThan(3000);
    expect(rows).toBeLessThanOrEqual(5000);
    timings.push(`${`xlsx export, ${rows} rows`.padEnd(46)} ${String(ms).padStart(5)} ms`);
    expect(ms).toBeLessThan(LIMIT_MS);
  });

  it('exports the whole 100k-row movement report as a background xlsx job', async () => {
    const started = Date.now();
    const created = await request(app.getHttpServer()).post('/api/v1/reports/jobs').set(auth).send({ reportKey: 'stock-movement', format: 'xlsx' }).expect(202);
    let job = created.body;
    while (job.status === 'QUEUED' || job.status === 'RUNNING') {
      await new Promise((r) => setTimeout(r, 250));
      job = (await request(app.getHttpServer()).get(`/api/v1/reports/jobs/${job.id}`).set(auth).expect(200)).body;
    }
    timings.push(`${`background xlsx job, ${job.rowCount} rows`.padEnd(46)} ${String(Date.now() - started).padStart(5)} ms (${Math.round(job.fileSize / 1024)} KiB)`);
    expect(job).toMatchObject({ status: 'DONE' });
    expect(job.rowCount).toBeGreaterThanOrEqual(ROWS);
  }, 300_000);
});
