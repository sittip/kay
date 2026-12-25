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
  '0032_lock_supabase_data_api',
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

  it('gives the Supabase public API roles no access to any table (migration 0032)', async () => {
    const supabase = await createTestDatabase('supabase_like', { migrate: false });
    const admin = new Client({ connectionString: supabase.url });
    await admin.connect();
    try {
      // What a new Supabase project looks like: every new table is granted to the anon key's roles.
      await admin.query(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
        GRANT USAGE ON SCHEMA public TO anon, authenticated;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;`);
      runMigrations(supabase.url, 'up');
      const open = await admin.query<{ v: string }>(
        `SELECT r.rolname || ':' || c.relname AS v FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          CROSS JOIN pg_roles r
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'p') AND r.rolname IN ('anon', 'authenticated')
           AND (has_schema_privilege(r.rolname, 'public', 'USAGE')
             OR has_table_privilege(r.rolname, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
             OR (c.relkind = 'r' AND NOT c.relrowsecurity))`,
      );
      expect(open.rows).toEqual([]);
      await admin.query('CREATE TABLE later (id int)');
      const later = await admin.query<{ v: boolean }>(`SELECT has_table_privilege('anon', 'later', 'SELECT') AS v`);
      expect(later.rows[0].v).toBe(false);
      await expect(admin.query('SET ROLE anon; SELECT * FROM public.users')).rejects.toThrow(/permission denied/);
      await admin.query('RESET ROLE');
      expect((await admin.query('SELECT count(*) FROM users')).rowCount).toBe(1); // the owner still reads
    } finally {
      await admin.query('RESET ROLE; DROP OWNED BY anon, authenticated; DROP ROLE anon; DROP ROLE authenticated').finally(() => admin.end());
      await supabase.drop();
    }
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
