// File: backend/src/common/xlsx/xlsx.spec.ts
import { strToU8, zipSync } from 'fflate';
import { columnIndex, columnName, decodeXml, escapeXml, readXlsx, writeXlsx, XlsxError } from './xlsx';

/** Builds a workbook the way Excel does (shared strings, styles we ignore, rich text, gaps). */
function excelStyleWorkbook(sheetXml: string, sharedStrings?: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8(
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId7"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId7" Type="worksheet" Target="/xl/worksheets/data.xml"/></Relationships>',
    ),
    'xl/worksheets/data.xml': strToU8(`<worksheet><sheetData>${sheetXml}</sheetData></worksheet>`),
  };
  if (sharedStrings) files['xl/sharedStrings.xml'] = strToU8(`<sst>${sharedStrings}</sst>`);
  return zipSync(files);
}

describe('xlsx', () => {
  it('converts column letters both ways', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
    expect(['A', 'Z', 'AA', 'ZZ', 'AAA'].map(columnIndex)).toEqual([0, 25, 26, 701, 702]);
  });

  it('escapes and decodes XML text without expanding unknown entities', () => {
    expect(escapeXml('a<b>&"c"\u0001')).toBe('a&lt;b&gt;&amp;&quot;c&quot;');
    expect(decodeXml('&lt;&amp;&#x0E01;&#3585;&unknown;')).toBe('<&กก&unknown;');
  });

  it('round-trips strings (Thai, markup, formula-like text), numbers, booleans and empty rows', () => {
    const buffer = writeXlsx([
      {
        name: 'Products/2026?',
        rows: [
          ['sku', 'name', 'qty', 'ok'],
          ['00123', 'ไทย & <b>', 12.5, true],
          [null, '', null, null],
          ['=HYPERLINK("x")', 'B', 0, false],
        ],
        widths: [10],
        textColumns: [0],
      },
    ]);
    expect(readXlsx(buffer)).toEqual([
      { rowNumber: 1, cells: ['sku', 'name', 'qty', 'ok'] },
      { rowNumber: 2, cells: ['00123', 'ไทย & <b>', 12.5, true] },
      { rowNumber: 4, cells: ['=HYPERLINK("x")', 'B', 0, false] },
    ]);
  });

  it('reads Excel-style shared strings, rich text, phonetic runs, gaps and relative row refs', () => {
    const data = excelStyleWorkbook(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
        '<row r="3"><c r="B3" t="str"><v>formula result</v></c><c r="D3"><v>1.5E3</v></c><c r="E3" t="e"><v>#N/A</v></c></row>',
      '<si><t>plain</t></si><si><r><t>ri</t></r><r><t xml:space="preserve">ch </t></r><rPh><t>phonetic</t></rPh></si>',
    );
    expect(readXlsx(data)).toEqual([
      { rowNumber: 1, cells: ['plain', null, 'rich '] },
      { rowNumber: 3, cells: [null, 'formula result', null, 1500, '#N/A'] },
    ]);
  });

  it('rejects non-zip data, missing sheets, oversized content and too many rows', () => {
    const expectReason = (fn: () => unknown, reason: string) => {
      try {
        fn();
        throw new Error('expected an XlsxError');
      } catch (err) {
        expect(err).toBeInstanceOf(XlsxError);
        expect((err as XlsxError).reason).toBe(reason);
      }
    };
    expectReason(() => readXlsx(Buffer.from('sku,name')), 'NOT_XLSX');
    expectReason(() => readXlsx(zipSync({ 'a.txt': strToU8('x') })), 'NOT_XLSX');
    const book = writeXlsx([{ name: 'A', rows: [['x'], ['y'], ['z']] }]);
    expectReason(() => readXlsx(book, { sheetName: 'Nope' }), 'NO_SHEET');
    expectReason(() => readXlsx(book, { maxRows: 1 }), 'TOO_MANY_ROWS');
    // A highly compressible sheet (zip bomb style) is refused before it is inflated.
    const bomb = excelStyleWorkbook(`<row r="1"><c r="A1" t="inlineStr"><is><t>${'A'.repeat(2_000_000)}</t></is></c></row>`);
    expect(bomb.length).toBeLessThan(50_000);
    expectReason(() => readXlsx(bomb, { maxUncompressedBytes: 1_000_000 }), 'TOO_LARGE');
  });

  it('writes a valid package with the expected parts', () => {
    const buffer = writeXlsx([{ name: 'One', rows: [['a']] }, { name: 'Two', rows: [['b']] }]);
    expect(buffer.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(readXlsx(buffer, { sheetName: 'Two' })).toEqual([{ rowNumber: 1, cells: ['b'] }]);
  });
});
