// File: backend/test/integration/database-service.int-spec.ts
// Transaction helper against a real PostgreSQL: commit/rollback, deadlock retry,
// and concurrent stock issue relying on row-level locks in the ledger trigger.
import { DatabaseService, TxClient } from '../../src/database/database.service';
import { checkIntegrity, isIntegrityOk } from '../../src/database/integrity';
import { isInsufficientStockError, isPgError, PgErrorCode } from '../../src/database/pg-error';
import { runSeed } from '../../src/database/seeds/seed';
import { createDatabaseService, createTestDatabase, TestDatabase } from '../helpers/test-db';

interface IssueContext {
  warehouseId: string;
  locationId: string;
  productId: string;
  requesterId: string;
}

/** Minimal STOCK_OUT posting (header -> line -> POSTED -> ledger), as the Stock Engine will do. */
async function issue(client: TxClient, ctx: IssueContext, quantity: string): Promise<string> {
  const { rows: tx } = await client.query<{ id: string; transaction_no: string }>(
    `INSERT INTO stock_transactions(transaction_no, transaction_type, warehouse_id, requester_id, purpose, created_by)
     VALUES (fn_next_document_no('ISS'), 'STOCK_OUT', $1, $2, 'concurrency test', $2) RETURNING id, transaction_no`,
    [ctx.warehouseId, ctx.requesterId],
  );
  const { rows: item } = await client.query<{ id: string }>(
    `INSERT INTO stock_transaction_items(transaction_id, line_no, product_id, from_location_id, quantity)
     VALUES ($1, 1, $2, $3, $4) RETURNING id`,
    [tx[0].id, ctx.productId, ctx.locationId, quantity],
  );
  await client.query(`UPDATE stock_transactions SET status = 'POSTED', posted_at = now(), posted_by = $2 WHERE id = $1`, [
    tx[0].id,
    ctx.requesterId,
  ]);
  await client.query(
    `INSERT INTO stock_ledger(transaction_id, transaction_item_id, transaction_type, direction, product_id, warehouse_id,
                              location_id, quantity, unit_cost, value_change, balance_qty_after, balance_value_after,
                              avg_cost_after, created_by)
     VALUES ($1, $2, 'STOCK_OUT', 'OUT', $3, $4, $5, $6, 0, 0, 0, 0, 0, $7)`,
    [tx[0].id, item[0].id, ctx.productId, ctx.warehouseId, ctx.locationId, quantity, ctx.requesterId],
  );
  return tx[0].transaction_no;
}

describe('DatabaseService (PostgreSQL)', () => {
  let db: TestDatabase;
  let service: DatabaseService;
  let ctx: IssueContext;

  beforeAll(async () => {
    db = await createTestDatabase('dbservice');
    service = createDatabaseService(db.url, 30);
    await service.withTransaction((c) => runSeed(c), { maxRetries: 0 });
    const { rows } = await service.query<IssueContext>(
      `SELECT b.warehouse_id AS "warehouseId", b.location_id AS "locationId", b.product_id AS "productId",
              (SELECT id FROM users WHERE email = 'staff.bkk@example.com') AS "requesterId"
         FROM stock_balances b JOIN products p ON p.id = b.product_id
         JOIN warehouses w ON w.id = b.warehouse_id
        WHERE p.sku = 'SP-RJ45-C6' AND w.code = 'WH-BKK-HQ'`,
    );
    ctx = rows[0];
    await service.query('CREATE TABLE test_counter (id int PRIMARY KEY, n int NOT NULL)');
    await service.query('INSERT INTO test_counter VALUES (1, 0), (2, 0)');
  });

  afterAll(async () => {
    await service.onModuleDestroy();
    await db.drop();
  });

  const onHand = async (): Promise<string> =>
    (
      await service.query<{ quantity: string }>('SELECT quantity FROM stock_balances WHERE product_id = $1 AND location_id = $2', [
        ctx.productId,
        ctx.locationId,
      ])
    ).rows[0].quantity;

  it('commits the callback result', async () => {
    const no = await service.withTransaction((c) => issue(c, ctx, '1'));
    expect(no).toMatch(/^ISS-\d{6}-\d{5}$/);
    expect(await onHand()).toBe('495.0000');
  });

  it('rolls back everything when the callback throws', async () => {
    const before = await onHand();
    await expect(
      service.withTransaction(async (c) => {
        await issue(c, ctx, '5');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await onHand()).toBe(before);
  });

  it('applies SET LOCAL lock_timeout inside the transaction only', async () => {
    const inside = await service.withTransaction(async (c) => (await c.query<{ lock_timeout: string }>('SHOW lock_timeout')).rows[0].lock_timeout, {
      lockTimeout: '3s',
    });
    expect(inside).toBe('3s');
    const outside = (await service.query<{ lock_timeout: string }>('SHOW lock_timeout')).rows[0].lock_timeout;
    expect(outside).toBe('0');
  });

  it('rejects an over-issue with INSUFFICIENT_STOCK and leaves stock unchanged', async () => {
    const before = await onHand();
    const err = await service.withTransaction((c) => issue(c, ctx, '100000')).catch((e: unknown) => e);
    expect(isInsufficientStockError(err)).toBe(true);
    expect(await onHand()).toBe(before);
  });

  it('serialises concurrent issues on the same balance row: never over-issues', async () => {
    const before = Number(await onHand()); // 495
    const perRequest = 100;
    const attempts = 10;
    const results = await Promise.allSettled(
      Array.from({ length: attempts }, () => service.withTransaction((c) => issue(c, ctx, String(perRequest)))),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    expect(ok).toBe(Math.floor(before / perRequest)); // 4
    expect(failed).toHaveLength(attempts - ok);
    expect(failed.every((r) => isInsufficientStockError(r.reason))).toBe(true);
    expect(Number(await onHand())).toBe(before - ok * perRequest);

    const report = await service.withTransaction((c) => checkIntegrity(c));
    expect(isIntegrityOk(report)).toBe(true);
  });

  it('retries a transaction that loses a deadlock, so both writers succeed', async () => {
    let attemptsA = 0;
    let attemptsB = 0;
    let releaseA!: () => void;
    let releaseB!: () => void;
    const aLocked = new Promise<void>((r) => (releaseA = r));
    const bLocked = new Promise<void>((r) => (releaseB = r));

    // A locks row 1 then row 2; B locks row 2 then row 1 -> PostgreSQL aborts one with 40P01.
    const txA = service.withTransaction(
      async (c) => {
        attemptsA++;
        await c.query('UPDATE test_counter SET n = n + 1 WHERE id = 1');
        if (attemptsA === 1) {
          releaseA();
          await bLocked;
        }
        await c.query('UPDATE test_counter SET n = n + 1 WHERE id = 2');
      },
      { retryBaseDelayMs: 10 },
    );
    const txB = service.withTransaction(
      async (c) => {
        attemptsB++;
        await c.query('UPDATE test_counter SET n = n + 10 WHERE id = 2');
        if (attemptsB === 1) {
          releaseB();
          await aLocked;
        }
        await c.query('UPDATE test_counter SET n = n + 10 WHERE id = 1');
      },
      { retryBaseDelayMs: 10 },
    );

    await Promise.all([txA, txB]);
    expect(attemptsA + attemptsB).toBe(3); // exactly one deadlock victim retried once
    const { rows } = await service.query<{ id: number; n: number }>('SELECT id, n FROM test_counter ORDER BY id');
    expect(rows).toEqual([
      { id: 1, n: 11 },
      { id: 2, n: 11 },
    ]);
  });

  it('does not retry non-transient errors (unique violation)', async () => {
    let calls = 0;
    const err = await service
      .withTransaction(async (c) => {
        calls++;
        await c.query('INSERT INTO test_counter VALUES (1, 0)');
      })
      .catch((e: unknown) => e);
    expect(calls).toBe(1);
    expect(isPgError(err) && err.code).toBe(PgErrorCode.UNIQUE_VIOLATION);
  });
});
