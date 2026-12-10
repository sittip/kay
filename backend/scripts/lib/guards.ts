// File: backend/scripts/lib/guards.ts
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db']);

/** Destructive dev scripts only run against a local database unless explicitly allowed. */
export function assertSafeToReset(databaseUrl: string): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to reset a database when NODE_ENV=production');
  }
  const host = new URL(databaseUrl).hostname;
  if (!LOCAL_HOSTS.has(host) && process.env.ALLOW_DB_RESET !== 'true') {
    throw new Error(`Refusing to reset non-local database host "${host}" (set ALLOW_DB_RESET=true to override)`);
  }
}
