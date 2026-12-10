// File: backend/src/modules/stock/stock-rules.spec.ts
import { addDays, canonicalJson, DEFAULT_STOCK_SETTINGS, isDocumentDateAllowed, parseStockSettings, requestHash } from './stock-rules';

describe('stock rules', () => {
  it('parses settings with safe fallbacks', () => {
    expect(parseStockSettings(new Map())).toEqual(DEFAULT_STOCK_SETTINGS);
    expect(
      parseStockSettings(
        new Map<string, unknown>([
          ['stock.allow_backdate_days', 3],
          ['stock.capacity_mode', 'WARN'],
          ['stock.employee_self_service', false],
          ['attachment.max_size_bytes', 999_999_999],
        ]),
      ),
    ).toEqual({ allowBackdateDays: 3, capacityMode: 'WARN', employeeSelfService: false, attachmentMaxBytes: 20 * 1024 * 1024 });
    expect(parseStockSettings(new Map<string, unknown>([['stock.allow_backdate_days', -1], ['stock.capacity_mode', 'x'], ['stock.employee_self_service', 'yes']]))).toEqual(
      DEFAULT_STOCK_SETTINGS,
    );
  });

  it('builds a canonical JSON independent of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: undefined } })).toBe('{"a":{"d":[1,{"x":1,"y":2}]},"b":1}');
    expect(requestHash('STOCK_IN', { a: 1, b: 2 })).toBe(requestHash('STOCK_IN', { b: 2, a: 1 }));
    expect(requestHash('STOCK_IN', { a: 1 })).not.toBe(requestHash('STOCK_OUT', { a: 1 }));
    expect(requestHash('STOCK_IN', { a: 1 })).toMatch(/^[a-f0-9]{64}$/);
  });

  it('checks the document date window', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(isDocumentDateAllowed('2026-12-10', '2026-12-10', 7)).toBe(true);
    expect(isDocumentDateAllowed('2026-12-03', '2026-12-10', 7)).toBe(true);
    expect(isDocumentDateAllowed('2026-12-02', '2026-12-10', 7)).toBe(false);
    expect(isDocumentDateAllowed('2026-12-11', '2026-12-10', 7)).toBe(false);
    expect(isDocumentDateAllowed('2026-12-09', '2026-12-10', 0)).toBe(false);
  });
});
