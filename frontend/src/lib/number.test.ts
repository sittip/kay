import { describe, expect, it } from 'vitest';
import { compareDecimal, DECIMAL_PATTERN, formatMoney, formatQty, isWholeDecimal } from './number';

describe('decimal helpers', () => {
  it('compares decimal strings exactly, without floating point', () => {
    expect(compareDecimal('10', '9.9999')).toBe(1);
    expect(compareDecimal('0.1', '0.10')).toBe(0);
    expect(compareDecimal('007', '7.0000')).toBe(0);
    expect(compareDecimal('99999999999999.9999', '99999999999999.9998')).toBe(1);
    expect(compareDecimal('1.0001', '1.001')).toBe(-1);
    expect(compareDecimal('0', '0.0001')).toBe(-1);
  });

  it('accepts what the API accepts', () => {
    for (const ok of ['0', '12', '12.5', '0.0001', '99999999999999.9999']) expect(DECIMAL_PATTERN.test(ok)).toBe(true);
    for (const bad of ['', '-1', '1.', '.5', '1.23456', '1e3', '1,000', '123456789012345']) expect(DECIMAL_PATTERN.test(bad)).toBe(false);
  });

  it('detects whole numbers', () => {
    expect(isWholeDecimal('5')).toBe(true);
    expect(isWholeDecimal('5.0000')).toBe(true);
    expect(isWholeDecimal('5.5')).toBe(false);
  });

  it('formats quantities and money per locale', () => {
    expect(formatQty('1234.5', 'en')).toBe('1,234.5');
    expect(formatQty(null, 'th')).toBe('—');
    expect(formatMoney('1500', 'en')).toBe('1,500.00');
    expect(formatMoney('0.1234', 'th')).toBe('0.1234');
  });
});
