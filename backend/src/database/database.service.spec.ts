// File: backend/src/database/database.service.spec.ts
import { Logger } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { DatabaseService } from './database.service';

type QueryFn = jest.Mock<Promise<unknown>, [string, unknown[]?]>;

function pgError(code: string): Error & { code: string } {
  return Object.assign(new Error(`pg ${code}`), { code });
}

function makePool(queryImpl?: (sql: string) => Promise<unknown>) {
  const statements: string[] = [];
  const release = jest.fn();
  const query: QueryFn = jest.fn(async (sql: string) => {
    statements.push(sql);
    return queryImpl ? queryImpl(sql) : { rows: [] };
  });
  const client = { query, release } as unknown as PoolClient;
  const pool = {
    connect: jest.fn(async () => client),
    query: jest.fn(async () => ({ rows: [{ ok: 1 }] })),
    end: jest.fn(async () => undefined),
  } as unknown as Pool;
  return { pool, statements, release };
}

describe('DatabaseService.withTransaction', () => {
  it('wraps the callback in BEGIN / SET LOCAL lock_timeout / COMMIT', async () => {
    const { pool, statements, release } = makePool();
    const service = new DatabaseService(pool);

    const result = await service.withTransaction(async (c) => {
      await c.query('SELECT 1');
      return 42;
    });

    expect(result).toBe(42);
    expect(statements).toEqual(['BEGIN ISOLATION LEVEL READ COMMITTED', "SET LOCAL lock_timeout = '10s'", 'SELECT 1', 'COMMIT']);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  });

  it('uses the requested isolation level and lock timeout', async () => {
    const { pool, statements } = makePool();
    await new DatabaseService(pool).withTransaction(async () => undefined, { isolationLevel: 'SERIALIZABLE', lockTimeout: '500ms' });
    expect(statements.slice(0, 2)).toEqual(['BEGIN ISOLATION LEVEL SERIALIZABLE', "SET LOCAL lock_timeout = '500ms'"]);
  });

  it('rolls back and rethrows on error without retrying non-transient errors', async () => {
    const { pool, statements, release } = makePool();
    const fn = jest.fn(async () => {
      throw pgError('23505');
    });

    await expect(new DatabaseService(pool).withTransaction(fn)).rejects.toMatchObject({ code: '23505' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(statements).toContain('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it.each(['40P01', '40001'])('retries on %s and succeeds', async (code) => {
    const { pool, release } = makePool();
    let calls = 0;
    const result = await new DatabaseService(pool).withTransaction(
      async () => {
        calls++;
        if (calls < 3) throw pgError(code);
        return 'done';
      },
      { retryBaseDelayMs: 1 },
    );
    expect(result).toBe('done');
    expect(calls).toBe(3);
    expect(release).toHaveBeenCalledTimes(3);
  });

  it('gives up after maxRetries', async () => {
    const { pool } = makePool();
    const fn = jest.fn(async () => {
      throw pgError('40P01');
    });
    await expect(new DatabaseService(pool).withTransaction(fn, { maxRetries: 2, retryBaseDelayMs: 1 })).rejects.toMatchObject({
      code: '40P01',
    });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('destroys the connection when ROLLBACK itself fails', async () => {
    const broken = new Error('connection terminated');
    const { pool, release } = makePool(async (sql) => {
      if (sql === 'ROLLBACK') throw broken;
      return { rows: [] };
    });
    await expect(
      new DatabaseService(pool).withTransaction(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(broken);
  });

  it('rejects an invalid isolation level or lock timeout before connecting', async () => {
    const { pool } = makePool();
    const service = new DatabaseService(pool);
    await expect(service.withTransaction(async () => 1, { isolationLevel: 'DIRTY' as never })).rejects.toThrow('Invalid isolation level');
    await expect(service.withTransaction(async () => 1, { lockTimeout: "1s'; DROP TABLE x; --" })).rejects.toThrow('Invalid lock timeout');
    expect(pool.connect).not.toHaveBeenCalled();
  });
});

describe('DatabaseService.ping / onModuleDestroy', () => {
  it('pings with SELECT 1 and ends the pool on shutdown', async () => {
    const { pool } = makePool();
    const service = new DatabaseService(pool);
    await expect(service.ping()).resolves.toBe(true);
    await service.onModuleDestroy();
    expect(pool.end).toHaveBeenCalled();
  });
});

describe('createPool', () => {
  it('handles idle client errors instead of crashing the process', async () => {
    const { createPool } = await import('./pool.factory');
    const pool = createPool({ connectionString: 'postgres://u:p@127.0.0.1:1/db' });
    expect(pool.listenerCount('error')).toBe(1);
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(() => pool.emit('error', Object.assign(new Error('terminating connection'), { code: '57P01' }))).not.toThrow();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('57P01'));
    log.mockRestore();
    await pool.end();
  });
});
