// File: frontend/src/lib/download.test.ts
import { describe, expect, it } from 'vitest';
import { fileNameFrom } from './download';

describe('download helpers', () => {
  it('reads the file name from Content-Disposition', () => {
    expect(fileNameFrom('attachment; filename="stock-by-lot-2026-12-13.csv"', 'x.csv')).toBe('stock-by-lot-2026-12-13.csv');
    expect(fileNameFrom(null, 'x.csv')).toBe('x.csv');
  });

});
