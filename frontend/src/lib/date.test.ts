// File: frontend/src/lib/date.test.ts
import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime } from './date';

describe('date formatting', () => {
  it('shows the Buddhist Era year in Thai and the Gregorian year in English', () => {
    expect(formatDate('2026-12-10T03:00:00Z', 'th')).toContain('2569');
    expect(formatDate('2026-12-10T03:00:00Z', 'en')).toBe('10 Dec 2026');
  });

  it('uses Bangkok time', () => {
    // 20:30 UTC is already the next day in Bangkok (UTC+7)
    expect(formatDate('2026-12-31T20:30:00Z', 'en')).toBe('1 Jan 2027');
    expect(formatDateTime('2026-12-10T03:05:00Z', 'en')).toContain('10:05');
  });

  it('renders a dash for missing or invalid values', () => {
    expect(formatDate(null, 'th')).toBe('—');
    expect(formatDate('not a date', 'en')).toBe('—');
  });
});
