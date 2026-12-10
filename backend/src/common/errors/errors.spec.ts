// File: backend/src/common/errors/errors.spec.ts
import { BadRequestException, Logger, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { ValidationError } from 'class-validator';
import { DatabaseError } from 'pg';
import { sanitizeForAudit } from '../audit/audit.service';
import { resolveLocale } from '../i18n/locale';
import { AllExceptionsFilter, resolveError } from './all-exceptions.filter';
import { AppException } from './app-exception';
import { ERROR_DEFINITIONS, errorMessage } from './error-codes';
import { mapPgError } from './pg-error.mapper';
import { flattenValidationErrors, validationExceptionFactory } from './validation-exception.factory';

function pgError(code: string, extra: Partial<DatabaseError> = {}): DatabaseError {
  return Object.assign(new DatabaseError('boom', 0, 'error'), { code, ...extra });
}

describe('error catalogue', () => {
  it('has a Thai and an English message for every code', () => {
    for (const [code, def] of Object.entries(ERROR_DEFINITIONS)) {
      expect(def.th.length).toBeGreaterThan(0);
      expect(def.en.length).toBeGreaterThan(0);
      expect(def.status).toBeGreaterThanOrEqual(400);
      expect(code).toMatch(/^[A-Z_]+$/);
    }
  });

  it('returns the message for the requested locale', () => {
    expect(errorMessage('FORBIDDEN', 'en')).toBe(ERROR_DEFINITIONS.FORBIDDEN.en);
  });
});

describe('resolveLocale', () => {
  it.each([
    [undefined, 'th'],
    ['en', 'en'],
    ['en-US,en;q=0.9,th;q=0.8', 'en'],
    ['th-TH,en;q=0.5', 'th'],
    ['fr-FR,en;q=0.3', 'en'],
    ['en;q=0, th', 'th'],
    ['de', 'th'],
  ])('%s -> %s', (header, expected) => {
    expect(resolveLocale(header)).toBe(expected);
  });
});

describe('mapPgError', () => {
  it('maps constraint violations to stable codes', () => {
    expect(mapPgError(pgError('23505', { constraint: 'users_email_key' }))?.code).toBe('DUPLICATE_EMAIL');
    expect(mapPgError(pgError('23505', { constraint: 'products_sku_key' }))?.code).toBe('DUPLICATE_SKU');
    expect(mapPgError(pgError('23505', { constraint: 'products_barcode_key' }))?.code).toBe('DUPLICATE_BARCODE');
    expect(mapPgError(pgError('23505', { constraint: 'categories_code_key' }))?.code).toBe('DUPLICATE_CODE');
    expect(mapPgError(pgError('23505', { constraint: 'some_other_key' }))?.code).toBe('DUPLICATE_VALUE');
    expect(mapPgError(pgError('23514', { hint: 'CATEGORY_CYCLE' }))?.code).toBe('CATEGORY_CYCLE');
    expect(mapPgError(pgError('23514', { hint: 'LOCATION_HAS_STOCK' }))?.code).toBe('LOCATION_HAS_STOCK');
    expect(mapPgError(pgError('23514', { hint: 'WAREHOUSE_INACTIVE' }))?.code).toBe('WAREHOUSE_INACTIVE');
    expect(mapPgError(pgError('23505', { constraint: 'uq_location_full_code' }))?.code).toBe('DUPLICATE_CODE');
    expect(mapPgError(pgError('23505', { constraint: 'warehouses_code_key' }))?.code).toBe('DUPLICATE_CODE');
    expect(mapPgError(pgError('23505', { constraint: 'uq_asset_product_serial' }))?.code).toBe('DUPLICATE_SERIAL');
    expect(mapPgError(pgError('23505', { constraint: 'stock_transactions_idempotency_key_key' }))?.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(mapPgError(pgError('23505', { constraint: 'assets_barcode_key' }))?.code).toBe('DUPLICATE_BARCODE');
    expect(mapPgError(pgError('23505', { constraint: 'uq_asset_open_repair' }))?.code).toBe('INVALID_ASSET_TRANSITION');
    expect(mapPgError(pgError('23514', { hint: 'INVALID_ASSET_TRANSITION' }))?.code).toBe('INVALID_ASSET_TRANSITION');
    expect(mapPgError(pgError('23505', { constraint: 'stock_transactions_reversal_of_id_key' }))?.code).toBe('ALREADY_REVERSED');
    expect(mapPgError(pgError('23505', { constraint: 'uq_counts_open_scope' }))?.code).toBe('COUNT_SCOPE_BUSY');
    expect(mapPgError(pgError('23514', { constraint: 'chk_tx_item_returned' }))?.code).toBe('RETURN_EXCEEDS_ISSUED');
    expect(mapPgError(pgError('23514', { hint: 'COUNT_INVALID_STATUS' }))?.code).toBe('COUNT_INVALID_STATUS');
    expect(mapPgError(pgError('23514', { hint: 'LOCATION_INACTIVE' }))?.code).toBe('LOCATION_INACTIVE');
    expect(mapPgError(pgError('23514', { hint: 'NOT_A_CODE' }))?.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(mapPgError(pgError('23503'))?.code).toBe('REFERENCE_CONSTRAINT');
    expect(mapPgError(pgError('23514', { hint: 'INSUFFICIENT_STOCK' }))?.code).toBe('INSUFFICIENT_STOCK');
    expect(mapPgError(pgError('23514', { constraint: 'chk_x' }))?.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(mapPgError(pgError('22P02'))?.code).toBe('VALIDATION_ERROR');
    expect(mapPgError(pgError('40P01'))?.code).toBe('SERVICE_BUSY');
    expect(mapPgError(pgError('55P03'))?.code).toBe('SERVICE_BUSY');
    expect(mapPgError(pgError('XX000'))).toBeNull();
    expect(mapPgError(new Error('x'))).toBeNull();
  });
});

describe('resolveError', () => {
  it('handles app, framework, body-parser, database and unknown errors', () => {
    expect(resolveError(new AppException('LAST_SUPER_ADMIN'))).toMatchObject({ status: 409, code: 'LAST_SUPER_ADMIN' });
    expect(resolveError(new ThrottlerException())).toEqual({ status: 429, code: 'TOO_MANY_REQUESTS' });
    expect(resolveError(new NotFoundException('Cannot GET /x'))).toEqual({ status: 404, code: 'ROUTE_NOT_FOUND' });
    expect(resolveError(new NotFoundException())).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(resolveError(new BadRequestException())).toEqual({ status: 400, code: 'MALFORMED_REQUEST' });
    expect(resolveError(new PayloadTooLargeException())).toEqual({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(resolveError(Object.assign(new SyntaxError('Unexpected end'), { status: 400, type: 'entity.parse.failed' }))).toEqual({
      status: 400,
      code: 'MALFORMED_REQUEST',
    });
    expect(resolveError(pgError('23505', { constraint: 'users_employee_code_key' }))).toMatchObject({ status: 409, code: 'DUPLICATE_EMPLOYEE_CODE' });
    expect(resolveError(new Error('secret SQL detail'))).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
  });

  it('renders a localized body without internal details (logged server-side only)', () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const json = jest.fn();
    const res = { headersSent: false, status: jest.fn(() => ({ json })) };
    const req = { method: 'GET', originalUrl: '/x', headers: { 'accept-language': 'en' }, requestId: 'req-12345678' };
    const host = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) };
    new AllExceptionsFilter().catch(new Error('password=hunter2'), host as never);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ statusCode: 500, code: 'INTERNAL_ERROR', message: ERROR_DEFINITIONS.INTERNAL_ERROR.en, requestId: 'req-12345678' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('req-12345678'), expect.any(String));
    log.mockRestore();
  });
});

describe('validation errors', () => {
  it('flattens nested errors into dotted field paths', () => {
    const child = Object.assign(new ValidationError(), { property: 'canAdjust', constraints: { isBoolean: 'canAdjust must be a boolean' } });
    const item = Object.assign(new ValidationError(), { property: '0', children: [child] });
    const items = Object.assign(new ValidationError(), { property: 'items', children: [item] });
    const top = Object.assign(new ValidationError(), { property: 'email', constraints: { isEmail: 'bad' } });
    expect(flattenValidationErrors([items, top])).toEqual([
      { field: 'items.0.canAdjust', messages: ['canAdjust must be a boolean'] },
      { field: 'email', messages: ['bad'] },
    ]);
    expect(validationExceptionFactory([top]).code).toBe('VALIDATION_ERROR');
  });
});

describe('sanitizeForAudit', () => {
  it('redacts secrets at any depth and serialises dates, sets and maps', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    expect(
      sanitizeForAudit({ email: 'a@b.c', password: 'x', nested: { apiKey: 'k', service_role: 's', list: [{ token: 't' }] }, at, s: new Set([1]), m: new Map([['a', 1]]) }),
    ).toEqual({
      email: 'a@b.c',
      password: '[REDACTED]',
      nested: { apiKey: '[REDACTED]', service_role: '[REDACTED]', list: [{ token: '[REDACTED]' }] },
      at: '2026-01-01T00:00:00.000Z',
      s: [1],
      m: { a: 1 },
    });
  });
});
