import { CURRENCIES, type Currency } from '@jtrip/shared-types';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...c: ClassValue[]) => twMerge(clsx(c));

/** Formats the decimal string itself, so nothing is lost in a float. */
export function money(value: string | number | null | undefined, currency: Currency, o: { sign?: boolean } = {}): string {
  if (value === null || value === undefined || value === '') return '–';
  const { symbol, minorUnits } = CURRENCIES[currency];
  const s = String(value);
  const negative = s.startsWith('-') && Number(s) !== 0;
  const [int = '0', dec = ''] = s.replace('-', '').split('.');
  const digits = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (minorUnits ? `.${dec.padEnd(minorUnits, '0').slice(0, minorUnits)}` : '');
  return `${negative ? '−' : o.sign && Number(s) > 0 ? '+' : ''}${symbol}${digits}`;
}
export const compact = (v: number) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
export const plainRate = (r: string | null | undefined) => (r ? String(Number(r)) : '');
/** 1000.00 → 1000 in a form field */
export const plainAmount = (v: string | null | undefined) => (v ? v.replace(/\.0+$/, '').replace('-', '') : '');

const utc = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`);
export const shortDate = (d: string) => utc(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const fullDate = (d: string) => utc(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const dateRange = (a: string, b: string) => `${shortDate(a)}${a.slice(0, 4) === b.slice(0, 4) ? '' : ` ${a.slice(0, 4)}`} to ${shortDate(b)} ${b.slice(0, 4)}`;
export const dateTime = (d: string) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Today on the traveler's own device. */
export const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());
export const label = (code: string) => (code.charAt(0) + code.slice(1).toLowerCase()).replaceAll('_', ' ');
