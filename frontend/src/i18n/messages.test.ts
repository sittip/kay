// File: frontend/src/i18n/messages.test.ts
import { describe, expect, it } from 'vitest';
import { en, format, th } from './messages';
import { permissionLabel } from './permissions';

describe('messages', () => {
  it('English defines exactly the Thai keys, none empty', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(th).sort());
    for (const value of [...Object.values(th), ...Object.values(en)]) expect(value.trim()).not.toBe('');
  });

  it('keeps the same placeholders in both languages', () => {
    const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const key of Object.keys(th) as Array<keyof typeof th>) {
      expect([key, placeholders(en[key])]).toEqual([key, placeholders(th[key])]);
    }
  });

  it('fills placeholders and leaves unknown ones', () => {
    expect(format('หน้า {page} จาก {total}', { page: 2, total: 5 })).toBe('หน้า 2 จาก 5');
    expect(format('{a} {b}', { a: 1 })).toBe('1 {b}');
  });

  it('labels permissions, falling back to the code', () => {
    expect(permissionLabel('stock.in.create', 'th')).toBe('รับสินค้าเข้า');
    expect(permissionLabel('future.permission', 'en')).toBe('future.permission');
  });
});
