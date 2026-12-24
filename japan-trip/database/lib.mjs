import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import pg from 'pg';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/** TLS verifies the server; DATABASE_SSL_CA adds Supabase's CA (PEM, \n may be escaped). */
export function connection(url, env = process.env) {
  if (env.DATABASE_SSL !== 'true') return { connectionString: url };
  const u = new URL(url);
  for (const p of ['sslmode', 'ssl', 'sslrootcert', 'uselibpqcompat']) u.searchParams.delete(p);
  const ca = env.DATABASE_SSL_CA?.replace(/\\n/g, '\n');
  return { connectionString: u.toString(), ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } };
}

export async function migrate(url, { direction = 'up', count = direction === 'up' ? Infinity : 1, quiet = false } = {}) {
  const done = await runner({
    databaseUrl: connection(url),
    dir: here('./migrations'),
    direction,
    count,
    checkOrder: true,
    migrationsTable: 'migrations',
    migrationsSchema: 'jtrip_meta',
    createMigrationsSchema: true,
    logger: { debug() {}, info: quiet ? () => {} : (m) => console.log(m), warn: console.warn, error: console.error },
  });
  if (direction === 'up') {
    const client = new pg.Client(connection(url));
    await client.connect();
    try {
      await client.query(readFileSync(here('./seeds/reference-data.sql'), 'utf8'));
    } finally {
      await client.end();
    }
  }
  return done.map((m) => m.name);
}
