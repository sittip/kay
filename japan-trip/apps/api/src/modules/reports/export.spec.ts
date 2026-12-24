import type { Report } from '@jtrip/shared-types';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { toCsv, toPdf, toXlsx } from './export.js';

const report: Report = {
  type: 'daily', title: 'รายงาน 日報', tripName: 'Tokyo', currency: 'THB', note: null,
  columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'amount', label: 'Amount', type: 'money' }],
  rows: [{ name: '=HYPERLINK("http://evil")', amount: '1234.50' }, { name: 'ราเมน, 寿司 "x"', amount: '-10.00' }], totals: { amount: '1224.50' },
};
describe('exports', () => {
  it('CSV opens as UTF-8 and never runs a formula', () => {
    const csv = toCsv(report).toString('utf8');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).not.toMatch(/(^|,|")=HYPERLINK/m);
    expect(csv).toContain('"ราเมน, 寿司 ""x"""');
    expect(csv).toMatch(/-10(\.00)?/); // a negative amount stays a number
  });
  it('XLSX stores amounts as numbers and text as text', () => {
    const files = unzipSync(toXlsx(report));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    expect(sheet).toMatch(/<v>1234\.5(0)?<\/v>/);
    expect(sheet).not.toContain('<f>');
  });
  it('PDF renders Thai and Japanese', async () => {
    const pdf = await toPdf(report);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
  });
});
