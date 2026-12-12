// File: backend/scripts/vercel-build.mjs
// Vercel build step for the API project (`npm run vercel-build`, after `nest build`):
// on production deployments only, apply pending migrations and run the idempotent bootstrap (roles,
// settings, optional first admin) against DATABASE_MIGRATION_URL — a direct or session-pooler URL,
// because node-pg-migrate holds a session advisory lock that a transaction pooler cannot keep.
// Preview deployments never touch the database schema.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runner } from 'node-pg-migrate';

// Vercel expects an output directory even when everything is served by api/index.js.
mkdirSync('public', { recursive: true });
writeFileSync('public/.keep', '');

const env = process.env.VERCEL_ENV ?? 'local';
const url = process.env.DATABASE_MIGRATION_URL;
if (env !== 'production' && process.env.MIGRATE_ON_BUILD !== 'true') {
  console.log(`[vercel-build] ${env} deployment: migrations skipped`);
  process.exit(0);
}
if (!url) {
  console.error('[vercel-build] DATABASE_MIGRATION_URL is not set: refusing to deploy without migrating');
  process.exit(1);
}

const pem = process.env.DATABASE_SSL_CA ?? '';
const ca = pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem;
const ssl = process.env.DATABASE_SSL === 'true';
const connectionString = (() => {
  if (!ssl) return url;
  const u = new URL(url);
  for (const p of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) u.searchParams.delete(p);
  return u.toString();
})();

const applied = await runner({
  databaseUrl: { connectionString, ssl: ssl ? { rejectUnauthorized: true, ...(ca ? { ca } : {}) } : undefined },
  dir: 'migrations',
  migrationsTable: 'pgmigrations',
  direction: 'up',
  count: Infinity,
  checkOrder: true,
  logger: { debug: () => undefined, info: (m) => console.log(`[migrate] ${m}`), warn: console.warn, error: console.error },
});
console.log(`[vercel-build] migrations applied: ${applied.length}`);

const boot = spawnSync(process.execPath, ['dist/database/bootstrap/run-bootstrap.js'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url },
});
if (boot.status !== 0) process.exit(boot.status ?? 1);
