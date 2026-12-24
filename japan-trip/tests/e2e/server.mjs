// Starts what the browser tests need next to the containers: a fresh schema, a stand-in for the market rate API, and the API itself.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import pg from 'pg';
import { migrate } from '../../database/lib.mjs';

const env = Object.fromEntries(readFileSync(new URL('../../docker/.env', import.meta.url), 'utf8').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const DATABASE_URL = `postgres://postgres:${env.POSTGRES_PASSWORD}@127.0.0.1:${env.DB_PORT ?? 54329}/postgres`;

await migrate(DATABASE_URL, { quiet: true });
const db = new pg.Client({ connectionString: DATABASE_URL });
await db.connect();
await db.query(`SELECT 1 FROM jtrip.currencies`);
await db.end();

const rates = { JPYTHB: 0.21, THBJPY: 4.7619, USDTHB: 33.5, EURTHB: 38.2 };
createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const to = u.searchParams.get('symbols');
  const rate = rates[`${u.searchParams.get('base') ?? u.searchParams.get('from')}${to}`];
  const day = u.pathname.split('/').pop();
  res.writeHead(rate ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ date: day === 'latest' ? new Date().toISOString().slice(0, 10) : day, rates: rate ? { [to]: rate } : {} }));
}).listen(9998, '127.0.0.1');

const storage = new URL('../../.storage/e2e', import.meta.url).pathname;
rmSync(storage, { recursive: true, force: true });
const api = spawn(process.execPath, ['apps/api/dist/main.js'], {
  stdio: 'inherit', cwd: new URL('../../', import.meta.url).pathname,
  env: {
    ...process.env, NODE_ENV: 'development', PORT: '3000', DATABASE_URL, SUPABASE_URL: 'http://localhost:9999', SUPABASE_AUTH_URL: 'http://localhost:9999', SUPABASE_JWT_SECRET: env.JWT_SECRET, SUPABASE_JWT_ISSUER: 'http://auth:9999',
    WEB_URL: 'http://localhost:4173', STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: storage, SMTP_URL: 'smtp://127.0.0.1:1025', FX_API_URL: 'http://127.0.0.1:9998/v1', RATE_LIMIT_PER_MINUTE: '100000', AUTH_RATE_LIMIT_PER_MINUTE: '1000',
  },
});
api.on('exit', (code) => process.exit(code ?? 1));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => api.kill('SIGTERM'));
