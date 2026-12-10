// File: backend/test/integration/schema-verification.int-spec.ts
// Runs docs/database/schema-verification.sql (business-rule checks) against the migrated schema.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { createTestDatabase, TestDatabase } from '../helpers/test-db';

const VERIFICATION_SQL = resolve(__dirname, '..', '..', '..', 'docs', 'database', 'schema-verification.sql');

/** Removes psql meta-commands (lines starting with a backslash); the rest is plain SQL. */
function toPlainSql(content: string): string {
  return content
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('\\'))
    .join('\n');
}

describe('Schema business-rule verification', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase('verification');
  });
  afterAll(async () => {
    await db.drop();
  });

  it('passes every check in schema-verification.sql on the migrated database', async () => {
    const client = new Client({ connectionString: db.url });
    const notices: string[] = [];
    client.on('notice', (n) => notices.push(n.message ?? ''));
    await client.connect();
    try {
      await client.query(toPlainSql(readFileSync(VERIFICATION_SQL, 'utf8')));
    } finally {
      await client.end();
    }

    const passed = notices.filter((n) => n.startsWith('PASS'));
    expect(notices.filter((n) => n.startsWith('FAIL'))).toEqual([]);
    expect(passed).toHaveLength(20);
    expect(passed).toEqual(
      expect.arrayContaining([
        expect.stringContaining('issue 101 from 100'),
        expect.stringContaining('update ledger'),
        expect.stringContaining('direct balance update'),
        expect.stringContaining('assign same asset to second employee'),
        expect.stringContaining('balances reconcile with ledger'),
      ]),
    );
  });
});
