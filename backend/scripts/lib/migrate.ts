// File: backend/scripts/lib/migrate.ts
// Runs node-pg-migrate (ESM CLI) as a child process so CommonJS scripts and Jest can use it.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

export const BACKEND_ROOT = resolve(__dirname, '..', '..');
const CLI = resolve(BACKEND_ROOT, 'node_modules', 'node-pg-migrate', 'bin', 'node-pg-migrate.js');

// count 'all' -> a large integer: the CLI only accepts integer counts.
export type MigrationDirection = 'up' | 'down';

export function runMigrations(databaseUrl: string, direction: MigrationDirection, count?: number | 'all'): string {
  const args = [
    CLI,
    direction,
    ...(count === undefined ? [] : [String(count === 'all' ? 1_000_000 : count)]),
    '-m', resolve(BACKEND_ROOT, 'migrations'),
    '--migration-file-language', 'sql',
    '--check-order',
    '-d', 'DATABASE_URL',
  ];
  return execFileSync(process.execPath, args, {
    cwd: BACKEND_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
