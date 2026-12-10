// File: backend/src/common/xlsx/xlsx.ts
// Minimal, dependency-light Office Open XML spreadsheet (.xlsx) reader and writer built on fflate.
// Scope: plain tabular data (strings, numbers, booleans) — exactly what product import/export needs.
// The popular xlsx libraries either ship known vulnerabilities in their dependency trees or are
// unmaintained; this keeps the attack surface small and every byte reviewable.
//
// Reader hardening: only the needed parts are inflated, total uncompressed size and row count
// are capped (zip-bomb / memory guards), and no XML entities beyond the five predefined ones and
// numeric character references are expanded (no DTDs, no external entities).
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';

export type CellValue = string | number | boolean | null;

export interface SheetData {
  name: string;
  /** Header row first. */
  rows: CellValue[][];
  /** Column widths in characters (optional). */
  widths?: number[];
  /** 0-based columns formatted as Text in Excel, so typed codes like "00123" keep their zeros. */
  textColumns?: number[];
}

export interface ReadRow {
  /** 1-based row number as shown in Excel. */
  rowNumber: number;
  cells: CellValue[];
}

export interface ReadOptions {
  /** Maximum total uncompressed size of the parts we inflate (default 50 MB). */
  maxUncompressedBytes?: number;
  /** Maximum number of data rows to return; more rows throws XlsxError('TOO_MANY_ROWS'). */
  maxRows?: number;
  /** Sheet to read (default: first sheet). */
  sheetName?: string;
}

export type XlsxErrorReason = 'NOT_XLSX' | 'TOO_LARGE' | 'TOO_MANY_ROWS' | 'NO_SHEET' | 'CORRUPT';

export class XlsxError extends Error {
  constructor(
    readonly reason: XlsxErrorReason,
    message: string,
  ) {
    super(message);
    this.name = 'XlsxError';
  }
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

/** 0 -> "A", 25 -> "Z", 26 -> "AA". */
export function columnName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/** "A" -> 0, "AA" -> 26. */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Characters not allowed in XML 1.0 documents.
// eslint-disable-next-line no-control-regex
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

export function escapeXml(text: string): string {
  return text
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, ent: string) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[ent];
  });
}

// ---------------------------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------------------------

function sheetXml(sheet: SheetData): string {
  const text = new Set(sheet.textColumns ?? []);
  const colCount = Math.max(sheet.widths?.length ?? 0, ...[...text].map((c) => c + 1), 0);
  const colDefs: string[] = [];
  for (let i = 0; i < colCount; i++) {
    const width = sheet.widths?.[i];
    const widthAttr = width ? ` width="${Math.max(4, Math.min(width, 100))}" customWidth="1"` : ' width="12"';
    colDefs.push(`<col min="${i + 1}" max="${i + 1}"${widthAttr}${text.has(i) ? ' style="2"' : ''}/>`);
  }
  const cols = colDefs.length ? `<cols>${colDefs.join('')}</cols>` : '';
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((value, c) => {
          if (value === null || value === undefined || value === '') return '';
          const ref = `${columnName(c)}${r + 1}`;
          const style = r === 0 ? ' s="1"' : text.has(c) ? ' s="2"' : '';
          if (typeof value === 'number') {
            if (!Number.isFinite(value)) return '';
            return `<c r="${ref}"${style}><v>${value}</v></c>`;
          }
          if (typeof value === 'boolean') return `<c r="${ref}"${style} t="b"><v>${value ? 1 : 0}</v></c>`;
          // Inline strings are never evaluated as formulas, so "=cmd|..." payloads stay inert text.
          return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    cols +
    `<sheetData>${rows}</sheetData>` +
    '</worksheet>'
  );
}

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

/** Sheet names: max 31 chars, none of : \ / ? * [ ] */
function safeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, ' ').trim().slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

export function writeXlsx(sheets: SheetData[]): Buffer {
  if (sheets.length === 0) throw new Error('writeXlsx needs at least one sheet');
  const names = sheets.map((s, i) => safeSheetName(s.name, i));
  const files: Zippable = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets
          .map(
            (_, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join('') +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
        '</workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets
          .map(
            (_, i) =>
              `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
          )
          .join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        '</Relationships>',
    ),
    'xl/styles.xml': strToU8(STYLES_XML),
  };
  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet));
  });
  return Buffer.from(zipSync(files, { level: 6 }));
}

// ---------------------------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------------------------

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

export function looksLikeZip(data: Uint8Array): boolean {
  return data.length >= 4 && ZIP_MAGIC.every((b, i) => data[i] === b);
}

function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`).exec(attrs) ?? new RegExp(`(?:^|\\s)${name}\\s*=\\s*'([^']*)'`).exec(attrs);
  return m ? decodeXml(m[1]) : undefined;
}

/** Concatenated text of all <t> runs, ignoring phonetic hints (<rPh>). */
function textRuns(xml: string): string {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withoutPhonetic))) out += decodeXml(m[1] ?? '');
  return out;
}

function resolveTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `xl/${target}`.split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.') out.push(p);
  }
  return out.join('/');
}

/**
 * Reads one worksheet into rows of cell values. Empty rows are omitted; each row keeps its
 * Excel row number so errors can point at the exact line.
 */
export function readXlsx(data: Uint8Array, options: ReadOptions = {}): ReadRow[] {
  const maxBytes = options.maxUncompressedBytes ?? 50 * 1024 * 1024;
  const maxRows = options.maxRows ?? 10_000;
  if (!looksLikeZip(data)) throw new XlsxError('NOT_XLSX', 'The file is not an .xlsx workbook');

  let files: Record<string, Uint8Array>;
  try {
    // First pass: only the workbook structure.
    const meta = unzipSync(data, {
      filter: (f) => f.name === 'xl/workbook.xml' || f.name === 'xl/_rels/workbook.xml.rels',
    });
    const workbook = meta['xl/workbook.xml'] ? strFromU8(meta['xl/workbook.xml']) : '';
    const rels = meta['xl/_rels/workbook.xml.rels'] ? strFromU8(meta['xl/_rels/workbook.xml.rels']) : '';
    if (!workbook) throw new XlsxError('NOT_XLSX', 'xl/workbook.xml is missing');

    const sheets = [...workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)].map((m) => ({
      name: attr(m[1], 'name') ?? '',
      rid: attr(m[1], 'r:id') ?? '',
    }));
    const sheet = options.sheetName ? sheets.find((s) => s.name === options.sheetName) : sheets[0];
    if (!sheet) throw new XlsxError('NO_SHEET', options.sheetName ? `Sheet "${options.sheetName}" not found` : 'The workbook has no sheets');
    const relMatch = [...rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)].map((m) => m[1]).find((a) => attr(a, 'Id') === sheet.rid);
    const target = relMatch ? attr(relMatch, 'Target') : undefined;
    const sheetPath = target ? resolveTarget(target) : 'xl/worksheets/sheet1.xml';

    // Second pass: the sheet and shared strings, with a size cap on what gets inflated.
    let total = 0;
    files = unzipSync(data, {
      filter: (f) => {
        if (f.name !== sheetPath && f.name !== 'xl/sharedStrings.xml') return false;
        total += f.originalSize;
        if (total > maxBytes) throw new XlsxError('TOO_LARGE', 'The workbook is too large when uncompressed');
        return true;
      },
    });
    if (!files[sheetPath]) throw new XlsxError('NO_SHEET', `Worksheet part ${sheetPath} is missing`);
    files = { sheet: files[sheetPath], shared: files['xl/sharedStrings.xml'] };
  } catch (err) {
    if (err instanceof XlsxError) throw err;
    throw new XlsxError('CORRUPT', 'The workbook could not be read');
  }

  const shared: string[] = [];
  if (files.shared) {
    const xml = strFromU8(files.shared);
    for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(m[1] ? textRuns(m[1]) : '');
  }

  const sheetXmlText = strFromU8(files.sheet);
  const sheetData = /<sheetData\b[^>]*>([\s\S]*)<\/sheetData>/.exec(sheetXmlText)?.[1] ?? '';
  const result: ReadRow[] = [];
  let implicitRow = 0;
  for (const rowMatch of sheetData.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number(attr(rowMatch[1], 'r')) || implicitRow + 1;
    implicitRow = rowNumber;
    const body = rowMatch[2] ?? '';
    const cells: CellValue[] = [];
    let implicitCol = -1;
    for (const c of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(c[1], 'r');
      const col = ref ? columnIndex(/^[A-Z]+/i.exec(ref)?.[0] ?? 'A') : implicitCol + 1;
      implicitCol = col;
      if (col > 16_383) continue;
      const type = attr(c[1], 't') ?? 'n';
      const inner = c[2] ?? '';
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let value: CellValue = null;
      switch (type) {
        case 's':
          value = v !== undefined ? (shared[Number(v)] ?? null) : null;
          break;
        case 'inlineStr':
          value = textRuns(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? '');
          break;
        case 'str':
          value = v !== undefined ? decodeXml(v) : null;
          break;
        case 'b':
          value = v === '1' || v === 'true';
          break;
        case 'e':
          value = v !== undefined ? decodeXml(v) : null;
          break;
        default: {
          if (v === undefined || v.trim() === '') value = null;
          else {
            const n = Number(v);
            value = Number.isFinite(n) ? n : decodeXml(v);
          }
        }
      }
      while (cells.length < col) cells.push(null);
      cells[col] = value;
    }
    if (cells.every((v) => v === null || (typeof v === 'string' && v.trim() === ''))) continue;
    result.push({ rowNumber, cells });
    if (result.length > maxRows + 1) throw new XlsxError('TOO_MANY_ROWS', `More than ${maxRows} data rows`);
  }
  return result;
}
