// File: backend/src/common/errors/pg-error.mapper.ts
// Translates PostgreSQL errors (constraints, triggers, locks) into API error codes.
import { isPgError, PgErrorCode } from '../../database/pg-error';
import type { ErrorCode } from './error-codes';

export interface MappedError {
  code: ErrorCode;
  details?: Record<string, unknown>;
}

/** Unique constraints with a dedicated, user-friendly error code. */
const UNIQUE_CONSTRAINT_CODES: Record<string, ErrorCode> = {
  users_email_key: 'DUPLICATE_EMAIL',
  users_employee_code_key: 'DUPLICATE_EMPLOYEE_CODE',
  departments_code_key: 'DUPLICATE_CODE',
  categories_code_key: 'DUPLICATE_CODE',
  units_code_key: 'DUPLICATE_CODE',
  suppliers_code_key: 'DUPLICATE_CODE',
  products_sku_key: 'DUPLICATE_SKU',
  products_barcode_key: 'DUPLICATE_BARCODE',
  warehouses_code_key: 'DUPLICATE_CODE',
  uq_location_full_code: 'DUPLICATE_CODE',
  uq_location_sibling_code: 'DUPLICATE_CODE',
  warehouse_locations_qr_code_key: 'DUPLICATE_CODE',
  uq_asset_product_serial: 'DUPLICATE_SERIAL',
  stock_transactions_idempotency_key_key: 'IDEMPOTENCY_KEY_REUSED',
  assets_barcode_key: 'DUPLICATE_BARCODE',
  uq_repair_active_asset: 'REPAIR_ALREADY_OPEN',
  stock_transactions_reversal_of_id_key: 'ALREADY_REVERSED',
  uq_counts_open_scope: 'COUNT_SCOPE_BUSY',
  uq_asset_open_assignment: 'ASSET_NOT_AVAILABLE',
  uq_lots_product_lot_no: 'LOT_NO_TAKEN',
};

/** CHECK constraints whose violation has a dedicated error code. */
const CHECK_CONSTRAINT_CODES: Record<string, ErrorCode> = {
  chk_tx_item_returned: 'RETURN_EXCEEDS_ISSUED',
  chk_balance_non_negative: 'INSUFFICIENT_STOCK',
  chk_products_repair_enabled: 'REPAIR_ENABLED_NOT_ALLOWED',
  chk_lot_balance_non_negative: 'INSUFFICIENT_LOT_STOCK',
};

/** HINTs raised by our triggers (check_violation) that carry their own error code. */
const TRIGGER_HINT_CODES: readonly ErrorCode[] = [
  'INSUFFICIENT_STOCK',
  'CATEGORY_CYCLE',
  'CATEGORY_ITEM_TYPE_MISMATCH',
  'DEPARTMENT_CYCLE',
  'LOCATION_STRUCTURE_LOCKED',
  'LOCATION_HAS_STOCK',
  'LOCATION_PARENT_INACTIVE',
  'LOCATION_INACTIVE',
  'WAREHOUSE_HAS_STOCK',
  'WAREHOUSE_INACTIVE',
  'WAREHOUSE_CODE_LOCKED',
  'INVALID_ASSET_TRANSITION',
  'COUNT_INVALID_STATUS',
  'REPAIR_NOT_ENABLED',
  'INSUFFICIENT_LOT_STOCK',
  'LOT_REQUIRED',
  'LOT_PRODUCT_MISMATCH',
  'LOT_ASSET_MISMATCH',
  'LOT_IMMUTABLE',
  'LOT_BALANCE_MISMATCH',
  'REPAIR_INVALID_STATUS',
];

const TRANSIENT_CODES: string[] = [
  PgErrorCode.DEADLOCK_DETECTED,
  PgErrorCode.SERIALIZATION_FAILURE,
  PgErrorCode.LOCK_NOT_AVAILABLE,
  PgErrorCode.QUERY_CANCELED,
];

export function mapPgError(err: unknown): MappedError | null {
  if (!isPgError(err)) return null;
  const constraint = err.constraint;
  switch (err.code) {
    case PgErrorCode.UNIQUE_VIOLATION:
      return { code: (constraint && UNIQUE_CONSTRAINT_CODES[constraint]) || 'DUPLICATE_VALUE', details: { constraint } };
    case PgErrorCode.FOREIGN_KEY_VIOLATION:
      return { code: 'REFERENCE_CONSTRAINT', details: { constraint } };
    case PgErrorCode.CHECK_VIOLATION:
      if (err.hint && (TRIGGER_HINT_CODES as readonly string[]).includes(err.hint)) return { code: err.hint as ErrorCode };
      if (constraint && CHECK_CONSTRAINT_CODES[constraint]) return { code: CHECK_CONSTRAINT_CODES[constraint], details: { constraint } };
      return { code: 'BUSINESS_RULE_VIOLATION', details: { constraint: constraint ?? null } };
    case PgErrorCode.NOT_NULL_VIOLATION:
      return { code: 'VALIDATION_ERROR', details: { column: (err as { column?: string }).column ?? null } };
    case PgErrorCode.RESTRICT_VIOLATION:
      return { code: 'INVALID_STATE' };
    case '22P02': // invalid_text_representation (e.g. malformed uuid)
    case '22003': // numeric_value_out_of_range
    case '22007': // invalid_datetime_format
    case '22008': // datetime_field_overflow
      return { code: 'VALIDATION_ERROR' };
    default:
      if (TRANSIENT_CODES.includes(err.code)) return { code: 'SERVICE_BUSY' };
      return null;
  }
}
