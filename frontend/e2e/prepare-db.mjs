// File: frontend/e2e/prepare-db.mjs
// Runs before the API starts (Playwright starts web servers before globalSetup):
// creates the E2E database if needed, then drops its schema, migrates and seeds demo data.
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set');
const database = new URL(databaseUrl).pathname.slice(1);
if (!/^iams_e2e[a-z0-9_]*$/.test(database)) {
  throw new Error(`Refusing to reset "${database}": the E2E database name must start with iams_e2e`);
}

const server = new URL(databaseUrl);
server.pathname = '/postgres';
const admin = new pg.Client({ connectionString: server.toString() });
await admin.connect();
try {
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
  if (!rowCount) await admin.query(`CREATE DATABASE "${database}"`);
} finally {
  await admin.end();
}

execFileSync('npm', ['run', 'db:reset'], {
  cwd: resolve(dirname(fileURLToPath(import.meta.url)), '../../backend'),
  env: { ...process.env, NODE_ENV: 'test' },
  stdio: 'inherit',
});
