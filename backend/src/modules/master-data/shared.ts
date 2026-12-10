// File: backend/src/modules/master-data/shared.ts
// Validation and lookup helpers shared by the master-data modules (departments, categories, units,
// suppliers) and products.
import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { TrimUpper } from '../../common/dto/transforms';
import { AppException } from '../../common/errors/app-exception';
import type { TxClient } from '../../database/database.service';

/** Master-data codes: upper-case letters, digits, ".", "_" and "-"; starts with a letter or digit. */
export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9._-]*$/;
export const CODE_MAX = 30;

export const MasterCode = () =>
  applyDecorators(
    TrimUpper(),
    IsString(),
    MinLength(1),
    MaxLength(CODE_MAX),
    Matches(CODE_PATTERN, { message: '$property may contain only A-Z, 0-9, ".", "_" and "-"' }),
  );

export function fieldError(field: string, message: string): AppException {
  return new AppException('VALIDATION_ERROR', { details: [{ field, messages: [message] }] });
}

/** Tables a reference may point to. Names are whitelisted here and never come from input. */
export type RefTable = 'departments' | 'categories' | 'units' | 'suppliers';

/**
 * Loads a referenced row (locked FOR SHARE so it cannot be deactivated mid-transaction) and
 * requires it to exist (400 VALIDATION_ERROR) and be active (422 INACTIVE_REFERENCE).
 */
export async function assertActiveRef<T extends Record<string, unknown> = { id: string }>(
  client: TxClient,
  table: RefTable,
  id: string,
  field: string,
  columns = 'id',
): Promise<T> {
  const { rows } = await client.query<T & { is_active: boolean }>(
    `SELECT ${columns}, is_active FROM ${table} WHERE id = $1 FOR SHARE`,
    [id],
  );
  if (!rows[0]) throw fieldError(field, `${field} does not exist`);
  if (!rows[0].is_active) {
    throw new AppException('INACTIVE_REFERENCE', { params: { field }, details: [{ field, messages: [`${field} is inactive`] }] });
  }
  return rows[0];
}

export function notFound(entity: string, id: string): AppException {
  return new AppException('NOT_FOUND', { details: { entity, id } });
}

export const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
