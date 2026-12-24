import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dateRange, money, plainAmount, plainRate } from './utils';

describe('money', () => {
  it('formats the decimal string by currency', () => {
    expect(money('1234567.5', 'THB')).toBe('฿1,234,567.50');
    expect(money('1200.00', 'JPY')).toBe('¥1,200');
    expect(money('-3150', 'JPY')).toBe('−¥3,150');
    expect(money('50000', 'JPY', { sign: true })).toBe('+¥50,000');
    expect(money('-0.00', 'THB')).toBe('฿0.00');
    expect(money(null, 'THB')).toBe('–');
  });
  it('loses nothing a float would lose', () => expect(money('9999999999.99', 'THB')).toBe('฿9,999,999,999.99'));
  it('prepares form values', () => {
    expect(plainAmount('1200.00')).toBe('1200');
    expect(plainAmount('99.50')).toBe('99.50');
    expect(plainAmount('100')).toBe('100');
    expect(plainRate('0.21500000')).toBe('0.215');
  });
  it('names the year once within a year', () => {
    expect(dateRange('2026-04-01', '2026-04-08')).toBe('1 Apr to 8 Apr 2026');
    expect(dateRange('2026-12-30', '2027-01-03')).toBe('30 Dec 2026 to 3 Jan 2027');
  });
});

it('nginx sends the same security headers as Vercel', () => {
  const root = new URL('../../../../', import.meta.url);
  const vercel = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8')).headers[0].headers as { key: string; value: string }[];
  const nginx = [...readFileSync(new URL('docker/security-headers.conf', root), 'utf8').matchAll(/^add_header (\S+) "(.+)" always;$/gm)].map(([, key, value]) => ({ key, value }));
  expect(nginx).toEqual(vercel);
});
