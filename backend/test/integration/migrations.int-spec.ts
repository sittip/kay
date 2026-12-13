// File: backend/test/integration/migrations.int-spec.ts
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { runMigrations } from '../../scripts/lib/migrate';
import { snapshotSchema } from '../helpers/schema-snapshot';
import { createTestDatabase, TestDatabase } from '../helpers/test-db';

const SCHEMA_SQL = resolve(__dirname, '..', '..', '..', 'docs', 'database', 'schema.sql');
const EXPECTED_MIGRATIONS = [
  '0001_extensions_and_enums',
  '0002_identity',
  '0003_master_data',
  '0004_warehouses_locations',
  '0005_document_sequences',
  '0006_stock_transactions',
  '0007_stock_balances_ledger',
  '0008_stock_counts_adjustments',
  '0009_assets',
  '0010_audit_attachments_settings',
  '0011_views',
  '0012_permission_user_read',
  '0013_master_data_integrity',
  '0014_location_integrity',
  '0015_stock_engine',
  '0016_asset_lifecycle',
  '0017_stock_movements',
  '0018_reports',
  '0019_remove_financial_data',
  '0020_v3_roles',
  '0021_repair_management',
  '0022_rbac_catalogue',
  '0023_repair_enabled_products',
  '0024_history_no_delete',
  '0025_lots',
  '0026_asset_status_damaged',
  '0027_repair_spec_and_parts',
  '0028_report_csv_export',
  '0029_auth_sessions',
  '0030_phase45_limits',
  '0031_serialized_spare_parts',
];
const EXPECTED_TABLES = [
  'asset_assignments', 'asset_history', 'assets', 'attachments', 'audit_logs', 'auth_sessions', 'categories',
  'departments', 'document_sequences', 'lot_balances', 'lots', 'notifications', 'permissions', 'pgmigrations', 'products', 'repair_log_parts', 'repair_logs',
  'repair_requests', 'repair_status_history', 'report_jobs', 'role_permissions', 'roles', 'stock_adjustments', 'stock_balances',
  'stock_count_items', 'stock_counts', 'stock_ledger', 'stock_transaction_items', 'stock_transactions', 'suppliers',
  'system_settings', 'units', 'user_warehouse_access', 'users', 'warehouse_locations', 'warehouses',
];

async function scalarList(url: string, sql: string): Promise<string[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ v: string }>(sql);
    return rows.map((r) => r.v);
  } finally {
    await client.end();
  }
}

const tablesOf = (url: string) =>
  scalarList(url, `SELECT tablename AS v FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`);

describe('Database migrations', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase('migrations', { migrate: false });
  });
  afterAll(async () => {
    await db.drop();
  });

  it('applies all migrations in order on an empty database', async () => {
    runMigrations(db.url, 'up');
    const applied = await scalarList(db.url, 'SELECT name AS v FROM pgmigrations ORDER BY run_on, id');
    expect(applied).toEqual(EXPECTED_MIGRATIONS);
    expect(await tablesOf(db.url)).toEqual(EXPECTED_TABLES);
  });

  it('is a no-op when run again', () => {
    expect(runMigrations(db.url, 'up')).toContain('No migrations to run');
  });

  it('rolls back every migration cleanly', async () => {
    runMigrations(db.url, 'down', 'all');
    expect(await tablesOf(db.url)).toEqual(['pgmigrations']);
    const leftovers = await scalarList(
      db.url,
      `SELECT t.typname AS v FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typtype = 'e'
       UNION ALL
       SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
        WHERE n.nspname = 'public' AND d.objid IS NULL
       UNION ALL
       SELECT viewname FROM pg_views WHERE schemaname = 'public'`,
    );
    expect(leftovers).toEqual([]);
  });

  it('re-applies after a full rollback (up -> down -> up)', async () => {
    runMigrations(db.url, 'up');
    expect(await tablesOf(db.url)).toEqual(EXPECTED_TABLES);
  });

  it('produces exactly the schema documented in docs/database/schema.sql', async () => {
    const reference = await createTestDatabase('schema_ref', { migrate: false });
    try {
      const client = new Client({ connectionString: reference.url });
      await client.connect();
      try {
        await client.query(readFileSync(SCHEMA_SQL, 'utf8'));
      } finally {
        await client.end();
      }
      const [expected, actual] = await Promise.all([snapshotSchema(reference.url), snapshotSchema(db.url)]);
      expect(actual).toEqual(expected);
      expect(actual.constraints.length).toBeGreaterThan(100);
      expect(actual.triggers.length).toBeGreaterThan(20);
    } finally {
      await reference.drop();
    }
  });
});
