// File: backend/src/database/pg-error.ts
// PostgreSQL error helpers. Codes: https://www.postgresql.org/docs/current/errcodes-appendix.html

export const PgErrorCode = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  NOT_NULL_VIOLATION: '23502',
  RESTRICT_VIOLATION: '23001',
  SERIALIZATION_FAILURE: '40001',
  DEADLOCK_DETECTED: '40P01',
  LOCK_NOT_AVAILABLE: '55P03',
  QUERY_CANCELED: '57014',
} as const;

/** Shape of errors thrown by node-postgres (subset we rely on). */
export interface PgError extends Error {
  code: string;
  constraint?: string;
  detail?: string;
  hint?: string;
  table?: string;
}

export function isPgError(err: unknown): err is PgError {
  return (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { code?: unknown }).code === 'string' &&
    /^[0-9A-Z]{5}$/.test((err as { code: string }).code)
  );
}

/** Errors that are safe to retry by re-running the whole DB transaction. */
export function isRetryableTransactionError(err: unknown): boolean {
  return (
    isPgError(err) &&
    (err.code === PgErrorCode.DEADLOCK_DETECTED || err.code === PgErrorCode.SERIALIZATION_FAILURE)
  );
}

/** True when the error was raised by fn_ledger_apply() because on-hand quantity is too low. */
export function isInsufficientStockError(err: unknown): boolean {
  return isPgError(err) && err.code === PgErrorCode.CHECK_VIOLATION && err.hint === 'INSUFFICIENT_STOCK';
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  return (
    isPgError(err) &&
    err.code === PgErrorCode.UNIQUE_VIOLATION &&
    (constraint === undefined || err.constraint === constraint)
  );
}
