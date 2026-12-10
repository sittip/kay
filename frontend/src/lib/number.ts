// File: frontend/src/lib/number.ts
// Quantities and prices arrive from the API as exact decimal strings (NUMERIC(18,4)).
// They are only converted to numbers for display formatting, never for arithmetic that is saved.
import type { Locale } from '@/i18n/messages';

const INTL: Record<Locale, string> = { th: 'th-TH', en: 'en-US' };

export function formatQty(value: string | number | null | undefined, locale: Locale): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return new Intl.NumberFormat(INTL[locale], { maximumFractionDigits: 4 }).format(n);
}

export function formatMoney(value: string | number | null | undefined, locale: Locale): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return new Intl.NumberFormat(INTL[locale], { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);
}

/** Same rule as the API: non-negative, at most 14 integer digits and 4 decimals. */
export const DECIMAL_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;

/** Exact comparison of two non-negative decimal strings (no floating point). Returns -1, 0 or 1. */
export function compareDecimal(a: string, b: string): number {
  const [ai, af = ''] = a.split('.');
  const [bi, bf = ''] = b.split('.');
  const intA = ai.replace(/^0+(?=\d)/, '');
  const intB = bi.replace(/^0+(?=\d)/, '');
  if (intA.length !== intB.length) return intA.length < intB.length ? -1 : 1;
  if (intA !== intB) return intA < intB ? -1 : 1;
  const len = Math.max(af.length, bf.length);
  const fa = af.padEnd(len, '0');
  const fb = bf.padEnd(len, '0');
  return fa === fb ? 0 : fa < fb ? -1 : 1;
}

export function isWholeDecimal(value: string): boolean {
  const [, frac = ''] = value.split('.');
  return /^0*$/.test(frac);
}
