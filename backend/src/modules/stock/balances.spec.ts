// File: backend/src/modules/stock/balances.spec.ts
import Decimal from 'decimal.js';
import { InsufficientStockError, issue, receive, toBalance, ZERO_BALANCE } from './balances';

describe('stock balances (quantities only)', () => {
  it('receives into an empty slot', () => {
    expect(receive(ZERO_BALANCE, '10').quantity.toFixed()).toBe('10');
  });

  it('keeps 4-decimal quantities exact', () => {
    expect(receive(toBalance({ quantity: '0.1' }), '0.2').quantity.toFixed()).toBe('0.3');
  });

  it('issues down to exactly zero', () => {
    expect(issue(toBalance({ quantity: '3' }), '3').quantity.toFixed()).toBe('0');
  });

  it('refuses to issue more than is on hand', () => {
    try {
      issue(toBalance({ quantity: '2' }), '2.0001');
      fail('expected InsufficientStockError');
    } catch (err) {
      expect(err).toBeInstanceOf(InsufficientStockError);
      expect((err as InsufficientStockError).available.equals(new Decimal(2))).toBe(true);
      expect((err as InsufficientStockError).requested.toFixed()).toBe('2.0001');
    }
  });

  it('rejects zero or negative quantities', () => {
    expect(() => receive(ZERO_BALANCE, '0')).toThrow(RangeError);
    expect(() => issue(toBalance({ quantity: '5' }), '-1')).toThrow(RangeError);
  });

  it('treats a missing balance row as zero', () => {
    expect(toBalance(undefined)).toBe(ZERO_BALANCE);
  });
});
