// File: backend/test/helpers/test-db.ts
// Each integration test file gets its own throw-away database on the TEST_DATABASE_URL server.
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { runMigrations } from '../../scripts/lib/migrate';
import { DatabaseService } from '../../src/database/database.service';
import { createPool } from '../../src/database/pool.factory';

export interface TestDatabase {
  name: string;
  url: string;
  drop(): Promise<void>;
}

export function serverUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Point it at a PostgreSQL 15+ server, e.g. ' +
        'postgres://iams:iams_dev_password@localhost:5432/postgres (docker compose up -d postgres)',
    );
  }
  return url;
}

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function adminQuery(sql: string): Promise<void> {
  const client = new Client({ connectionString: serverUrl() });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export async function createTestDatabase(label: string, options: { migrate?: boolean } = {}): Promise<TestDatabase> {
  const name = `iams_test_${label.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}_${randomBytes(4).toString('hex')}`;
  await adminQuery(`CREATE DATABASE "${name}"`);
  const url = withDatabase(serverUrl(), name);
  if (options.migrate ?? true) {
    runMigrations(url, 'up');
  }
  return {
    name,
    url,
    drop: () => adminQuery(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  };
}

export function createDatabaseService(url: string, max = 20): DatabaseService {
  return new DatabaseService(createPool({ connectionString: url, max, applicationName: 'iams-test' }));
}
