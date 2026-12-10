// File: backend/src/database/database.service.ts
// Thin wrapper around a pg Pool with a transaction helper used by every write path.
import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { PG_POOL } from './database.constants';
import { isRetryableTransactionError } from './pg-error';

export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface TransactionOptions {
  /** Default READ COMMITTED: stock correctness relies on row locks (SELECT … FOR UPDATE). */
  isolationLevel?: IsolationLevel;
  /** Retries on deadlock (40P01) / serialization failure (40001). Default 3. */
  maxRetries?: number;
  /** Base delay for exponential backoff with jitter. Default 25 ms. */
  retryBaseDelayMs?: number;
  /** SET LOCAL lock_timeout, e.g. '5s'. Default '10s'. */
  lockTimeout?: string;
}

/** Client handed to transaction callbacks. */
export type TxClient = Pick<PoolClient, 'query'>;

const ISOLATION_LEVELS: readonly IsolationLevel[] = ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];
const LOCK_TIMEOUT_PATTERN = /^\d+(ms|s|min)?$/;

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
    return this.pool.query<R>(text, params);
  }

  /**
   * Runs `fn` inside BEGIN … COMMIT on a single connection. Rolls back on any error.
   * The callback may be executed more than once (retry), so it must not have side effects
   * outside the database.
   */
  async withTransaction<T>(fn: (client: TxClient) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    const isolationLevel = options.isolationLevel ?? 'READ COMMITTED';
    const maxRetries = options.maxRetries ?? 3;
    const baseDelay = options.retryBaseDelayMs ?? 25;
    const lockTimeout = options.lockTimeout ?? '10s';

    if (!ISOLATION_LEVELS.includes(isolationLevel)) {
      throw new Error(`Invalid isolation level: ${isolationLevel}`);
    }
    if (!LOCK_TIMEOUT_PATTERN.test(lockTimeout)) {
      throw new Error(`Invalid lock timeout: ${lockTimeout}`);
    }

    for (let attempt = 0; ; attempt++) {
      const client = await this.pool.connect();
      let released = false;
      try {
        await client.query(`BEGIN ISOLATION LEVEL ${isolationLevel}`);
        await client.query(`SET LOCAL lock_timeout = '${lockTimeout}'`);
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          // Connection is broken: destroy it instead of returning it to the pool.
          client.release(rollbackErr as Error);
          released = true;
        }
        if (attempt < maxRetries && isRetryableTransactionError(err)) {
          const delay = baseDelay * 2 ** attempt + Math.floor(Math.random() * baseDelay);
          this.logger.warn(`Retrying transaction (attempt ${attempt + 2}/${maxRetries + 1}) after ${(err as { code: string }).code}`);
          await sleep(delay);
          continue;
        }
        throw err;
      } finally {
        if (!released) client.release();
      }
    }
  }

  async ping(): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: number }>('SELECT 1 AS ok');
    return rows[0]?.ok === 1;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
