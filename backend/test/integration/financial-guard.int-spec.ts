// File: backend/test/integration/financial-guard.int-spec.ts
// V3 rule: the system holds no prices or monetary values. After all migrations, no column, function or
// view may deal in prices, costs or values (seed data is checked too: a seeded database stays clean).
import { Client } from 'pg';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';
import { runSeed } from '../../src/database/seeds/seed';

/** Generic names that are not money: sequence counters, audit snapshots and settings. */
const ALLOWED_COLUMNS = [
  'document_sequences.last_value',
  'audit_logs.old_values',
  'audit_logs.new_values',
  'system_settings.value',
  'system_settings.value_type',
];
const MONEY_NAME = /(price|cost|valu|amount|money|baht|currency)/i;
const MONEY_CODE = /(price|cost|valuation|total_value|value_change|currency)/i;

describe('V3: no financial data in the database', () => {
  let db: TestDatabase;
  let client: Client;

  beforeAll(async () => {
    db = await createTestDatabase('financial_guard');
    const service = createDatabaseService(db.url, 4);
    try {
      await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    } finally {
      await service.onModuleDestroy();
    }
    client = new Client({ connectionString: db.url });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
    await db.drop();
  });

  const list = async (sql: string) => (await client.query<{ v: string }>(sql)).rows.map((r) => r.v);

  it('has no price / cost / value columns', async () => {
    const columns = await list(
      `SELECT table_name || '.' || column_name AS v FROM information_schema.columns WHERE table_schema = 'public'`,
    );
    expect(columns.filter((c) => MONEY_NAME.test(c.split('.')[1]) && !ALLOWED_COLUMNS.includes(c))).toEqual([]);
  });

  it('has no function or view that computes money', async () => {
    const functions = await list(
      `SELECT p.proname AS v FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
        WHERE n.nspname = 'public' AND d.objid IS NULL AND p.prokind = 'f'
          AND pg_get_functiondef(p.oid) ~* '${MONEY_CODE.source}'`,
    );
    const views = await list(`SELECT viewname AS v FROM pg_views WHERE schemaname = 'public' AND definition ~* '${MONEY_CODE.source}'`);
    expect([...functions, ...views]).toEqual([]);
  });

  it('keeps no monetary settings or audit snapshots in seed data', async () => {
    const settings = await list(`SELECT key AS v FROM system_settings WHERE key ~* '${MONEY_NAME.source}'`);
    const audit = await list(
      `SELECT DISTINCT k AS v FROM audit_logs, jsonb_object_keys(coalesce(new_values, '{}'::jsonb)) k WHERE k ~* '${MONEY_CODE.source}'`,
    );
    expect([...settings, ...audit]).toEqual([]);
  });
});
