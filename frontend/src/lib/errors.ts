// File: frontend/src/lib/errors.ts
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import type { MessageKey } from '@/i18n/messages';

/** Shows an API error as a toast (localized message from the API + request id for support). */
export function toastError(err: unknown, referenceLabel?: (id: string) => string): void {
  if (err instanceof ApiError) {
    toast.error(err.message, { description: err.requestId && referenceLabel ? referenceLabel(err.requestId) : undefined });
  } else {
    toast.error(err instanceof Error ? err.message : String(err));
  }
}

/** 409 duplicates that belong to one form field. */
const CONFLICT_FIELDS: Record<string, string> = {
  DUPLICATE_EMAIL: 'email',
  DUPLICATE_EMPLOYEE_CODE: 'employeeCode',
  EMAIL_LINKED: 'email',
  DUPLICATE_CODE: 'code',
  DUPLICATE_SKU: 'sku',
  DUPLICATE_BARCODE: 'barcode',
  CATEGORY_CYCLE: 'parentId',
  DEPARTMENT_CYCLE: 'parentId',
  CATEGORY_ITEM_TYPE_MISMATCH: 'itemType',
};

/** 409 PRODUCT_FIELD_LOCKED names its field in details.field. */
function conflictField(err: ApiError): string | undefined {
  if (err.code === 'PRODUCT_FIELD_LOCKED') return (err.details as { field?: string } | undefined)?.field;
  return CONFLICT_FIELDS[err.code];
}

/** Copies VALIDATION_ERROR field messages onto react-hook-form fields; returns true if any matched. */
export function applyFieldErrors<T extends FieldValues>(err: unknown, setError: UseFormSetError<T>, fields: readonly string[]): boolean {
  if (!(err instanceof ApiError)) return false;
  let matched = false;
  const field = conflictField(err);
  if (field && fields.includes(field)) {
    setError(field as Path<T>, { type: 'server', message: err.message });
    return true;
  }
  for (const [field, message] of Object.entries(err.fieldErrors())) {
    if (fields.includes(field)) {
      setError(field as Path<T>, { type: 'server', message });
      matched = true;
    }
  }
  return matched;
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE_PATTERN = /^[0-9+\-() ]*$/;
export const CODE_PATTERN = /^[A-Za-z0-9._-]*$/;

/** One-line text for an inline alert: the API's localized message, or a generic fallback. */
export function describeError(err: unknown, t: (key: MessageKey) => string): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return t('common.error');
}
