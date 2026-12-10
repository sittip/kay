// File: backend/src/modules/stock/idempotency.ts
// Idempotency-Key header handling shared by every endpoint that posts a stock document.
import { AppException } from '../../common/errors/app-exception';
import { IDEMPOTENCY_KEY_PATTERN } from './dto/stock-document.dto';

export const IDEMPOTENCY_HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description:
    'Client-generated key (UUID recommended, 8-100 chars of A-Z a-z 0-9 . _ : -), new for every document. ' +
    'Re-sending the same request with the same key returns the original document (200, Idempotent-Replay: true) instead of posting twice.',
};

export function requireIdempotencyKey(value: string | undefined): string {
  const key = value?.trim();
  if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppException('VALIDATION_ERROR', {
      details: [{ field: 'Idempotency-Key', messages: ['Idempotency-Key header is required (8-100 characters: A-Z a-z 0-9 . _ : -)'] }],
    });
  }
  return key;
}
