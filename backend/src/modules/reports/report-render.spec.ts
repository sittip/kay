// File: backend/src/modules/reports/report-render.spec.ts
import { readXlsx } from '../../common/xlsx/xlsx';
import { REPORTS, REPORT_KEYS, type ReportFilters } from './report-definitions';
import { csvField, formatCell, pdfSafe, renderCsv, renderPdf, renderXlsx, resolveFontDir, type RenderInput } from './report-render';
import { SqlParams, warehouseCondition } from './report-scope';
import { bangkokToday, pickFilters } from './reports.service';

const input = (overrides: Partial<RenderInput> = {}): RenderInput => ({
  title: 'รายงานทดสอบ',
  company: 'บริษัท เดโม จำกัด',
  filterLines: ['คลัง: WH-BKK-HQ'],
  generatedAt: new Date('2026-01-31T17:30:00Z'),
  generatedBy: 'ผู้ดูแลระบบ',
  locale: 'th',
  landscape: true,
  columns: [
    { key: 'code', th: 'รหัส', en: 'Code', type: 'code', width: 10 },
    { key: 'name', th: 'ชื่อ', en: 'Name', type: 'text', width: 20 },
    { key: 'qty', th: 'จำนวน', en: 'Qty', type: 'qty', width: 8, total: true },
    { key: 'items', th: 'รายการ', en: 'Items', type: 'int', width: 10, total: true },
    { key: 'day', th: 'วันที่', en: 'Date', type: 'date', width: 8 },
  ],
  rows: [
    { code: '00123', name: 'กระดาษ A4', qty: '2.5', items: '1234', day: '2026-01-31' },
    { code: 'B', name: null, qty: '1', items: '0', day: null },
  ],
  totals: { qty: '3.5', items: '1234' },
  ...overrides,
});

describe('formatCell', () => {
  it('formats numbers, dates and text per locale', () => {
    expect(formatCell('qty', '1234567.5', 'th')).toBe('1,234,567.5');
    expect(formatCell('qty', '2.5000', 'en')).toBe('2.5');
    expect(formatCell('percent', '12.345', 'en')).toBe('12.35%');
    expect(formatCell('int', 7, 'th')).toBe('7');
    expect(formatCell('date', '2026-01-31', 'th')).toBe('31/01/2569'); // Buddhist Era
    expect(formatCell('date', '2026-01-31', 'en')).toBe('31/01/2026');
    expect(formatCell('datetime', '2026-01-31T17:30:00Z', 'en')).toBe('01/02/2026, 00:30'); // Bangkok time
    expect(formatCell('text', null, 'th')).toBe('');
    expect(formatCell('qty', 'n/a', 'th')).toBe('n/a');
  });

  it('writes SARA AM as NIKHAHIT + SARA AA for the PDF text layer', () => {
    expect(pdfSafe('จำนวน')).toBe('จํานวน');
    expect(pdfSafe('คลัง')).toBe('คลัง');
  });
});

describe('renderXlsx', () => {
  it('writes the header block, typed cells and the totals row', () => {
    const rows = readXlsx(renderXlsx(input())).map((r) => r.cells);
    expect(rows[0][0]).toBe('บริษัท เดโม จำกัด');
    expect(rows[1][0]).toBe('รายงานทดสอบ');
    expect(rows[2][0]).toBe('คลัง: WH-BKK-HQ');
    expect(String(rows[3][0])).toContain('ผู้ดูแลระบบ');
    const header = rows.findIndex((r) => r[0] === 'รหัส');
    expect(rows[header]).toEqual(['รหัส', 'ชื่อ', 'จำนวน', 'รายการ', 'วันที่']);
    expect(rows[header + 1]).toEqual(['00123', 'กระดาษ A4', 2.5, 1234, '2026-01-31']);
    expect(rows[header + 2].slice(0, 4)).toEqual(['B', null, 1, 0]); // trailing empty cells are not stored
    expect(rows[header + 3]).toEqual(['รวม', null, 3.5, 1234]);
  });

  it('uses English headers for en', () => {
    const rows = readXlsx(renderXlsx(input({ locale: 'en', totals: null }))).map((r) => r.cells);
    expect(rows.some((r) => r[0] === 'Code' && r[4] === 'Date')).toBe(true);
    expect(rows.at(-1)?.[0]).toBe('B');
  });
});

describe('renderPdf', () => {
  it('finds the bundled Thai font', () => {
    expect(resolveFontDir()).toMatch(/assets[\\/]fonts$/);
  });

  it('renders multi-page PDFs with the Sarabun font embedded', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ code: `C-${i}`, name: 'ชื่อสินค้าที่ยาวมากเป็นพิเศษจนต้องตัดให้พอดีกับช่อง '.repeat(3), qty: '1', items: '10', day: '2026-01-31' }));
    const pdf = await renderPdf(input({ rows, landscape: false }));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdf.toString('latin1');
    expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+Sarabun/);
    expect((text.match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1);
  });

  it('renders an empty report', async () => {
    const pdf = await renderPdf(input({ rows: [], totals: null }));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('report definitions', () => {
  const scope = { userId: '00000000-0000-0000-0000-000000000001', warehouses: ['00000000-0000-0000-0000-000000000002'], selfOnly: false };
  const filters: ReportFilters = {
    warehouseId: scope.warehouses[0],
    productId: '00000000-0000-0000-0000-000000000003',
    categoryId: '00000000-0000-0000-0000-000000000004',
    dateFrom: '2026-01-01',
    dateTo: '2026-01-31',
    search: 'x',
  };

  it.each(REPORT_KEYS)('%s: every column is selected and every parameter is used', (key) => {
    const def = REPORTS[key];
    for (const groupBy of key === 'stock-summary' ? (['PRODUCT', 'WAREHOUSE', 'CATEGORY'] as const) : ([undefined] as const)) {
      const f = pickFilters(def, { ...filters, groupBy });
      const sql = def.build({ scope, filters: f, locale: 'th', alertDays: 30 });
      for (const c of def.columns(f)) expect(sql.sql).toMatch(new RegExp(`(AS |\\.)${c.key}\\b`));
      const used = new Set([...sql.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      expect(used).toEqual(new Set(sql.params.map((_, i) => i + 1)));
      expect(sql.orderBy).toMatch(/^r\./);
    }
  });

  it('keeps only the filters a report declares', () => {
    expect(pickFilters(REPORTS.slots, { ...filters, slotState: 'EMPTY', outstandingOnly: false })).toEqual({
      warehouseId: scope.warehouses[0],
      search: 'x',
      slotState: 'EMPTY',
    });
    expect(pickFilters(REPORTS['employee-issues'], { outstandingOnly: true, search: '  ' })).toEqual({ outstandingOnly: true });
  });

  it('adds no warehouse condition for an unrestricted scope', () => {
    const params = new SqlParams();
    expect(warehouseCondition({ ...scope, warehouses: 'ALL' }, 'w.id', params)).toBeNull();
    expect(params.values).toEqual([]);
    expect(warehouseCondition(scope, 'w.id', params)).toBe('w.id = ANY($1::uuid[])');
  });

  it('computes the Bangkok date', () => {
    expect(bangkokToday(new Date('2026-01-31T17:30:00Z'))).toBe('2026-02-01');
  });
  describe('CSV', () => {
    it('writes a BOM, a localised header and one CRLF line per row, without title or totals', () => {
      const buf = renderCsv(input());
      expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const text = buf.subarray(3).toString('utf8');
      expect(text.endsWith('\r\n')).toBe(true);
      const lines = text.split('\r\n').slice(0, -1);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe('รหัส,ชื่อ,จำนวน,รายการ,วันที่');
      expect(lines[1].startsWith('00123,กระดาษ A4,2.5,1234,')).toBe(true);
      expect(lines[2]).toBe('B,,1,0,');
      expect(text).not.toContain('รายงานทดสอบ');
      expect(renderCsv(input({ locale: 'en' })).subarray(3).toString('utf8').split('\r\n')[0]).toBe('Code,Name,Qty,Items,Date');
    });

    it('quotes per RFC 4180 and keeps code columns as text', () => {
      expect(csvField('text', 'a,b')).toBe('"a,b"');
      expect(csvField('text', 'say "hi"')).toBe('"say ""hi"""');
      expect(csvField('text', 'line1\nline2')).toBe('"line1\nline2"');
      expect(csvField('code', '00123')).toBe('00123');
      expect(csvField('text', null)).toBe('');
    });

    it('neutralises spreadsheet formulas but keeps negative numbers', () => {
      expect(csvField('text', '=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
      expect(csvField('text', '+1')).toBe("'+1");
      expect(csvField('text', '-cmd')).toBe("'-cmd");
      expect(csvField('text', '@SUM(A1)')).toBe("'@SUM(A1)");
      expect(csvField('qty', '-2.5')).toBe('-2.5');
    });
  });
});
