// File: backend/src/database/pg-error.spec.ts
import { isInsufficientStockError, isPgError, isRetryableTransactionError, isUniqueViolation, PgErrorCode } from './pg-error';

const err = (props: Record<string, unknown>) => Object.assign(new Error('x'), props);

describe('pg-error helpers', () => {
  it('recognises node-postgres errors by their SQLSTATE code', () => {
    expect(isPgError(err({ code: '23505' }))).toBe(true);
    expect(isPgError(err({ code: '40P01' }))).toBe(true);
    expect(isPgError(err({ code: 'ECONNREFUSED' }))).toBe(false);
    expect(isPgError(new Error('plain'))).toBe(false);
    expect(isPgError(null)).toBe(false);
  });

  it('marks only deadlock and serialization failures as retryable', () => {
    expect(isRetryableTransactionError(err({ code: PgErrorCode.DEADLOCK_DETECTED }))).toBe(true);
    expect(isRetryableTransactionError(err({ code: PgErrorCode.SERIALIZATION_FAILURE }))).toBe(true);
    expect(isRetryableTransactionError(err({ code: PgErrorCode.UNIQUE_VIOLATION }))).toBe(false);
    expect(isRetryableTransactionError(err({ code: PgErrorCode.CHECK_VIOLATION }))).toBe(false);
  });

  it('detects INSUFFICIENT_STOCK raised by fn_ledger_apply()', () => {
    expect(isInsufficientStockError(err({ code: '23514', hint: 'INSUFFICIENT_STOCK' }))).toBe(true);
    expect(isInsufficientStockError(err({ code: '23514', hint: undefined }))).toBe(false);
    expect(isInsufficientStockError(err({ code: '23505', hint: 'INSUFFICIENT_STOCK' }))).toBe(false);
  });

  it('matches unique violations, optionally by constraint name', () => {
    const e = err({ code: '23505', constraint: 'uq_asset_product_serial' });
    expect(isUniqueViolation(e)).toBe(true);
    expect(isUniqueViolation(e, 'uq_asset_product_serial')).toBe(true);
    expect(isUniqueViolation(e, 'products_sku_key')).toBe(false);
  });
});
