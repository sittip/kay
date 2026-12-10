// File: backend/src/database/pool.factory.ts
// Creates the pg Pool. Shared by the Nest app, CLI scripts (seed/verify) and tests.
import { Logger } from '@nestjs/common';
import { Pool, PoolConfig, types } from 'pg';
import { PG_TYPE_OID } from './database.constants';

export interface PoolOptions {
  connectionString: string;
  max?: number;
  ssl?: boolean;
  statementTimeoutMs?: number;
  applicationName?: string;
}

let typeParsersInstalled = false;

/**
 * Keep exact values: NUMERIC and BIGINT stay strings (no IEEE float), DATE stays 'YYYY-MM-DD'
 * (no timezone shift). Business code converts NUMERIC with decimal.js.
 */
export function installTypeParsers(): void {
  if (typeParsersInstalled) return;
  types.setTypeParser(PG_TYPE_OID.NUMERIC, (v: string) => v);
  types.setTypeParser(PG_TYPE_OID.INT8, (v: string) => v);
  types.setTypeParser(PG_TYPE_OID.DATE, (v: string) => v);
  typeParsersInstalled = true;
}

const poolLogger = new Logger('DatabasePool');

export function createPool(options: PoolOptions): Pool {
  installTypeParsers();
  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: options.applicationName ?? 'iams-api',
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    ssl: options.ssl ? { rejectUnauthorized: true } : undefined,
  };
  const pool = new Pool(config);
  // An idle client can be terminated by the server (restart, failover, admin command). Without a
  // listener, pg emits an unhandled 'error' and the whole process exits; the pool replaces the client.
  pool.on('error', (err: Error & { code?: string }) => {
    poolLogger.error(`Idle PostgreSQL client error (${err.code ?? 'unknown'}): ${err.message}`);
  });
  return pool;
}
