// File: backend/test/integration/seed.int-spec.ts
import { DatabaseService } from '../../src/database/database.service';
import { checkIntegrity, isIntegrityOk } from '../../src/database/integrity';
import { runSeed } from '../../src/database/seeds/seed';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

const COUNT_SQL = `
  SELECT (SELECT count(*) FROM roles)                AS roles,
         (SELECT count(*) FROM departments)          AS departments,
         (SELECT count(*) FROM units)                AS units,
         (SELECT count(*) FROM categories)           AS categories,
         (SELECT count(*) FROM suppliers)            AS suppliers,
         (SELECT count(*) FROM users)                AS users,
         (SELECT count(*) FROM products)             AS products,
         (SELECT count(*) FROM warehouses)           AS warehouses,
         (SELECT count(*) FROM warehouse_locations)  AS locations,
         (SELECT count(*) FROM warehouse_locations WHERE level = 'SLOT') AS slots,
         (SELECT count(*) FROM user_warehouse_access) AS access,
         (SELECT count(*) FROM system_settings)      AS settings,
         (SELECT count(*) FROM stock_transactions)   AS transactions,
         (SELECT count(*) FROM stock_ledger)         AS ledger,
         (SELECT count(*) FROM assets)               AS assets,
         (SELECT count(*) FROM asset_assignments)    AS assignments,
         (SELECT count(*) FROM asset_history)        AS asset_history,
         (SELECT count(*) FROM audit_logs)           AS audit_logs`;

describe('Seed data', () => {
  let db: TestDatabase;
  let service: DatabaseService;

  const counts = async () => (await service.query<Record<string, string>>(COUNT_SQL)).rows[0];
  const seed = () => service.withTransaction((c) => runSeed(c), { maxRetries: 0 });

  beforeAll(async () => {
    db = await createTestDatabase('seed');
    service = createDatabaseService(db.url);
  });
  afterAll(async () => {
    await service.onModuleDestroy();
    await db.drop();
  });

  it('seeds master data, opening stock and issues on an empty database', async () => {
    const result = await seed();
    expect(result.postedDocuments).toEqual([
      'IN-2026-000001',
      'IN-2026-000002',
      'IN-2026-000003',
      'IN-2026-000004',
      'IN-2026-000005',
      'IN-2026-000006',
      'IN-2026-000007',
      'OUT-2026-000001',
      'OUT-2026-000002',
      'OUT-2026-000003',
    ]);
    expect(await counts()).toEqual({
      roles: '7',
      departments: '6',
      units: '10',
      categories: '19',
      suppliers: '5',
      users: '12',
      products: '30',
      warehouses: '3',
      locations: '138',
      slots: '96',
      access: '12',
      settings: '11',
      transactions: '10',
      ledger: '64',
      assets: '31',
      assignments: '3',
      asset_history: '34',
      audit_logs: '10',
    });
  });

  it('is idempotent: a second run posts nothing and changes no counts', async () => {
    const before = await counts();
    const result = await seed();
    expect(result.postedDocuments).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it('keeps balances consistent with the ledger and assets', async () => {
    const report = await service.withTransaction((c) => checkIntegrity(c));
    expect(isIntegrityOk(report)).toBe(true);
  });

  it('computes balances per slot', async () => {
    const { rows } = await service.query<{ wh: string; slot: string; quantity: string }>(
      `SELECT w.code AS wh, l.full_code AS slot, b.quantity
         FROM stock_balances b
         JOIN products p ON p.id = b.product_id
         JOIN warehouses w ON w.id = b.warehouse_id
         JOIN warehouse_locations l ON l.id = b.location_id
        WHERE p.sku = 'SP-LAN-C6' ORDER BY w.code, l.full_code`,
    );
    expect(rows).toEqual([
      { wh: 'WH-BKK-HQ', slot: 'B-01-01-01', quantity: '585.0000' },
      { wh: 'WH-CNX', slot: 'A-01-02-01', quantity: '85.0000' },
    ]);
  });

  it('assigns issued serialized items to their requesters', async () => {
    const { rows } = await service.query<{ serial_number: string; status: string; holder: string; location_id: string | null }>(
      `SELECT a.serial_number, a.status, u.email AS holder, a.location_id
         FROM assets a JOIN users u ON u.id = a.current_holder_id ORDER BY a.serial_number`,
    );
    expect(rows).toEqual([
      { serial_number: 'DL5440-0001', status: 'ASSIGNED', holder: 'somchai@example.com', location_id: null },
      { serial_number: 'DRL18-0003', status: 'ASSIGNED', holder: 'anon@example.com', location_id: null },
      { serial_number: 'P2425H-0001', status: 'ASSIGNED', holder: 'somchai@example.com', location_id: null },
    ]);
  });

  it('produces the intended low-stock and out-of-stock demo states', async () => {
    const { rows } = await service.query<{ sku: string; stock_status: string }>(
      `SELECT sku, stock_status FROM v_product_stock_summary WHERE stock_status <> 'NORMAL' ORDER BY sku`,
    );
    expect(rows).toEqual([
      { sku: 'ACC-KB-USB', stock_status: 'LOW_STOCK' },
      { sku: 'CS-ALCOHOL', stock_status: 'OUT_OF_STOCK' },
      { sku: 'CS-INK-003', stock_status: 'LOW_STOCK' },
      { sku: 'NET-SW-24P', stock_status: 'LOW_STOCK' },
      { sku: 'OS-STAPLER', stock_status: 'LOW_STOCK' },
      { sku: 'TL-LADDER-6', stock_status: 'LOW_STOCK' },
    ]);
  });

  it('totals the stock-out quantity on the header', async () => {
    const { rows } = await service.query<{ transaction_no: string; total_quantity: string; ledger_quantity: string }>(
      `SELECT t.transaction_no, t.total_quantity, sum(l.quantity) AS ledger_quantity
         FROM stock_transactions t JOIN stock_ledger l ON l.transaction_id = t.id
        WHERE t.transaction_type = 'STOCK_OUT'
        GROUP BY t.id ORDER BY t.transaction_no`,
    );
    for (const r of rows) {
      expect(r.total_quantity).toBe(r.ledger_quantity);
    }
    expect(rows[0]).toMatchObject({ transaction_no: 'OUT-2026-000001', total_quantity: '31.5000' });
  });

  it('does not overwrite system settings changed by an administrator', async () => {
    await service.query(`UPDATE system_settings SET value = '"CE"' WHERE key = 'locale.calendar'`);
    await seed();
    const { rows } = await service.query<{ value: string }>(`SELECT value FROM system_settings WHERE key = 'locale.calendar'`);
    expect(rows[0].value).toBe('CE');
  });

  it('seeds role permissions from the shared permission catalogue', async () => {
    const { rows } = await service.query<{ code: string; n: number; has_user_manage: boolean }>(
      `SELECT r.code, (SELECT count(*)::int FROM role_permissions rp WHERE rp.role_id = r.id) AS n,
              EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.permission_code = 'user.manage') AS has_user_manage
         FROM roles r ORDER BY r.code`,
    );
    const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(byCode.SUPER_ADMIN.has_user_manage).toBe(true);
    expect(byCode.INVENTORY_ADMIN.has_user_manage).toBe(false);
    expect(byCode.EMPLOYEE.n).toBe(6);
    const { rows: readers } = await service.query<{ code: string }>(
      `SELECT r.code FROM roles r JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission_code = 'user.read' ORDER BY r.code`,
    );
    expect(readers.map((r) => r.code)).toEqual(['INVENTORY_ADMIN', 'SUPER_ADMIN']);
  });
});
