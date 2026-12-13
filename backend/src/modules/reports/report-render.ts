// File: backend/src/modules/reports/report-render.ts
// Turns report rows into files.
//   * csv: header row + data rows only (UTF-8 BOM, RFC 4180, formula-injection guard) for import elsewhere.
//   * xlsx: header block (company, title, filters, generated at/by), then the table and a totals row.
//     Numbers stay numbers so the sheet can be summed; codes are Text cells (keep leading zeros).
//   * pdf: A4 (landscape for wide reports) with the Sarabun font (SIL OFL, assets/fonts) so Thai renders
//     correctly, a repeated table header on every page, a totals row and "หน้า x / y" in the footer.
//     Cells never wrap: long text is cut at a grapheme boundary (Thai marks stay with their letter) and
//     ends with an ellipsis.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { Locale } from '../../common/i18n/locale';
import { writeXlsx, type CellValue } from '../../common/xlsx/xlsx';
import type { ColumnType, ReportColumn } from './report-definitions';

export type ReportRow = Record<string, unknown>;

export interface RenderInput {
  title: string;
  company: string;
  /** "label: value" lines describing the filters in effect. */
  filterLines: string[];
  generatedAt: Date;
  generatedBy: string;
  locale: Locale;
  landscape: boolean;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
}

const INTL_NUMBER: Record<Locale, string> = { th: 'th-TH', en: 'en-US' };
const INTL_DATE: Record<Locale, string> = { th: 'th-TH-u-ca-buddhist', en: 'en-GB' };
const NUMERIC_TYPES: ReadonlySet<ColumnType> = new Set(['int', 'qty', 'percent']);

const LABELS = {
  th: { generated: 'ออกรายงานเมื่อ', by: 'โดย', total: 'รวม', page: 'หน้า', rows: 'จำนวน', rowsUnit: 'รายการ', empty: 'ไม่มีข้อมูลตามเงื่อนไขที่เลือก' },
  en: { generated: 'Generated', by: 'by', total: 'Total', page: 'Page', rows: 'Rows', rowsUnit: '', empty: 'No data for the selected filters' },
} as const;

export function reportLabels(locale: Locale) {
  return LABELS[locale];
}

const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: Locale, type: ColumnType): Intl.NumberFormat {
  const key = `${locale}:${type}`;
  let format = numberFormats.get(key);
  if (!format) {
    const options: Intl.NumberFormatOptions =
      type === 'percent'
        ? { minimumFractionDigits: 1, maximumFractionDigits: 2 }
        : type === 'int'
          ? { maximumFractionDigits: 0 }
          : { maximumFractionDigits: 4 };
    format = new Intl.NumberFormat(INTL_NUMBER[locale], options);
    numberFormats.set(key, format);
  }
  return format;
}

function toDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTimeBkk(value: unknown, locale: Locale, withTime = true): string {
  const date = toDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(INTL_DATE[locale], {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
    timeZone: 'Asia/Bangkok',
  }).format(date);
}

/** Display text of a cell (PDF and the on-screen preview use the same rules). */
export function formatCell(type: ColumnType, value: unknown, locale: Locale): string {
  if (value === null || value === undefined || value === '') return '';
  if (NUMERIC_TYPES.has(type)) {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    const text = numberFormat(locale, type).format(n);
    return type === 'percent' ? `${text}%` : text;
  }
  if (type === 'date') return formatDateTimeBkk(value, locale, false);
  if (type === 'datetime') return formatDateTimeBkk(value, locale, true);
  return String(value);
}

/** Excel cell: numbers as numbers, dates as ISO-like text (sortable), everything else as text. */
function xlsxCell(type: ColumnType, value: unknown): CellValue {
  if (value === null || value === undefined || value === '') return null;
  if (NUMERIC_TYPES.has(type)) {
    const n = Number(value);
    return Number.isFinite(n) ? n : String(value);
  }
  if (type === 'datetime') {
    const date = toDate(value);
    if (!date) return String(value);
    // sv-SE gives "YYYY-MM-DD HH:mm" — sortable and unambiguous.
    return new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Bangkok',
    }).format(date);
  }
  if (type === 'date') return String(value).slice(0, 10);
  return String(value);
}

const header = (c: ReportColumn, locale: Locale) => (locale === 'th' ? c.th : c.en);

export function renderXlsx(input: RenderInput): Buffer {
  const labels = LABELS[input.locale];
  const width = input.columns.length;
  const pad = (first: CellValue): CellValue[] => [first, ...Array<CellValue>(Math.max(width - 1, 0)).fill(null)];
  const rows: CellValue[][] = [
    pad(input.company),
    pad(input.title),
    ...input.filterLines.map((line) => pad(line)),
    pad(`${labels.generated} ${formatDateTimeBkk(input.generatedAt, input.locale)} ${labels.by} ${input.generatedBy}`),
    pad(null),
    input.columns.map((c) => header(c, input.locale)),
  ];
  for (const row of input.rows) rows.push(input.columns.map((c) => xlsxCell(c.type, row[c.key])));
  if (input.totals) {
    rows.push(input.columns.map((c, i) => (i === 0 ? labels.total : c.total ? xlsxCell(c.type, input.totals![c.key]) : null)));
  }
  return writeXlsx([
    {
      name: input.title.slice(0, 31),
      rows,
      widths: input.columns.map((c) => Math.max(8, Math.round(c.width * 1.2))),
      textColumns: input.columns.flatMap((c, i) => (c.type === 'code' ? [i] : [])),
    },
  ]);
}

// ---------------------------------------------------------------------------------------------- CSV

/** Cells starting with these are run as formulas by spreadsheet apps (CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;

/** One CSV field (RFC 4180): quoted when it holds a comma, quote or line break; text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvField(type: ColumnType, value: unknown): string {
  const cell = xlsxCell(type, value);
  if (cell === null) return '';
  let text = String(cell);
  // Numbers stay numbers (a negative quantity is a number, not a formula).
  if (typeof cell !== 'number' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * CSV for data exchange: one header row (localised column names) then one row per record, no title block or
 * totals row, so the file can be imported as is. UTF-8 with a BOM (Excel opens Thai correctly), CRLF lines.
 */
export function renderCsv(input: RenderInput): Buffer {
  const lines = [input.columns.map((c) => csvField('text', header(c, input.locale))).join(',')];
  for (const row of input.rows) lines.push(input.columns.map((c) => csvField(c.type, row[c.key])).join(','));
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines.join('\r\n') + '\r\n', 'utf8')]);
}

// ---------------------------------------------------------------------------------------------- PDF

let fontDir: string | null = null;
/** assets/fonts, found from both src (ts-node / jest) and dist. */
export function resolveFontDir(): string {
  if (fontDir) return fontDir;
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'assets', 'fonts');
    if (existsSync(join(candidate, 'Sarabun_400Regular.ttf'))) return (fontDir = candidate);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Report fonts not found (expected backend/assets/fonts/Sarabun_400Regular.ttf)');
}

const NAVY = '#1e3a5f';
const GRAY_LINE = '#d1d5db';
const ZEBRA = '#f3f4f6';
const TEXT = '#111827';
const MUTED = '#4b5563';
const MARGIN = 28;
const BODY_SIZE = 7.5;
const ROW_HEIGHT = 13;
const HEADER_ROW_HEIGHT = 16;
const CELL_PAD = 3;

/**
 * SARA AM (U+0E33) is drawn by the font as NIKHAHIT + SARA AA. pdfkit then records the glyph of SARA AA
 * under U+0E33 in the text layer, so every later SARA AA copies / searches as nothing. Writing the two
 * characters explicitly renders identically and keeps the PDF text searchable.
 */
export function pdfSafe(text: string): string {
  return text.includes('\u0E33') ? text.replace(/\u0E33/g, '\u0E4D\u0E32') : text;
}

const segmenter = new Intl.Segmenter('th', { granularity: 'grapheme' });

/** Cuts `text` so it fits `width` at the current font, ending with "…" when cut. */
function fit(doc: PDFKit.PDFDocument, text: string, width: number, fontSize: number): string {
  // Fast path: Sarabun glyphs are narrower than 0.62em, so short strings need no measuring.
  if (text.length * fontSize * 0.62 <= width) return text;
  if (doc.widthOfString(text) <= width) return text;
  const graphemes = Array.from(segmenter.segment(text), (s) => s.segment);
  let lo = 0;
  let hi = graphemes.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(`${graphemes.slice(0, mid).join('')}…`) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${graphemes.slice(0, lo).join('')}…`;
}

export function renderPdf(input: RenderInput): Promise<Buffer> {
  const fonts = resolveFontDir();
  const labels = LABELS[input.locale];
  const doc = new PDFDocument({
    size: 'A4',
    layout: input.landscape ? 'landscape' : 'portrait',
    margins: { top: MARGIN, bottom: MARGIN + 14, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: input.title, Author: input.company, Creator: 'ASSET HUB' },
  });
  doc.registerFont('body', join(fonts, 'Sarabun_400Regular.ttf'));
  doc.registerFont('bold', join(fonts, 'Sarabun_700Bold.ttf'));

  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const pageWidth = doc.page.width;
  const usable = pageWidth - MARGIN * 2;
  const totalWeight = input.columns.reduce((sum, c) => sum + c.width, 0);
  const widths = input.columns.map((c) => (c.width / totalWeight) * usable);
  const xs = widths.reduce<number[]>((acc, w, i) => [...acc, i === 0 ? MARGIN : acc[i - 1] + widths[i - 1]], []);
  const bottomLimit = () => doc.page.height - doc.page.margins.bottom;
  const align = (c: ReportColumn) => (NUMERIC_TYPES.has(c.type) ? 'right' : 'left');

  const cell = (text: string, i: number, y: number, rowHeight: number, size: number) => {
    const width = widths[i] - CELL_PAD * 2;
    doc.text(fit(doc, pdfSafe(text), width, size), xs[i] + CELL_PAD, y + (rowHeight - size * 1.3) / 2, {
      width,
      align: align(input.columns[i]),
      lineBreak: false,
    });
  };

  const drawTitle = (first: boolean): number => {
    let y = MARGIN;
    if (first) {
      doc.font('bold').fontSize(11).fillColor(MUTED).text(pdfSafe(input.company), MARGIN, y, { width: usable, lineBreak: false });
      y += 16;
      doc.font('bold').fontSize(15).fillColor(NAVY).text(pdfSafe(input.title), MARGIN, y, { width: usable, lineBreak: false });
      y += 22;
      doc.font('body').fontSize(8.5).fillColor(MUTED);
      for (const line of input.filterLines) {
        doc.text(fit(doc, pdfSafe(line), usable, 8.5), MARGIN, y, { width: usable, lineBreak: false });
        y += 12;
      }
      doc.text(
        pdfSafe(`${labels.generated} ${formatDateTimeBkk(input.generatedAt, input.locale)} ${labels.by} ${input.generatedBy} · ${labels.rows} ${numberFormat(input.locale, 'int').format(input.rows.length)} ${labels.rowsUnit}`.trim()),
        MARGIN,
        y,
        { width: usable, lineBreak: false },
      );
      y += 16;
    } else {
      doc.font('bold').fontSize(9).fillColor(NAVY).text(pdfSafe(`${input.title} — ${input.company}`), MARGIN, y, { width: usable, lineBreak: false });
      y += 16;
    }
    return y;
  };

  const drawHeader = (y: number): number => {
    doc.rect(MARGIN, y, usable, HEADER_ROW_HEIGHT).fill(NAVY);
    doc.font('bold').fontSize(BODY_SIZE).fillColor('#ffffff');
    input.columns.forEach((c, i) => cell(header(c, input.locale), i, y, HEADER_ROW_HEIGHT, BODY_SIZE));
    return y + HEADER_ROW_HEIGHT;
  };

  let y = drawHeader(drawTitle(true));
  doc.font('body').fontSize(BODY_SIZE);
  if (input.rows.length === 0) {
    doc.fillColor(MUTED).text(pdfSafe(labels.empty), MARGIN, y + 6, { width: usable, align: 'center', lineBreak: false });
    y += ROW_HEIGHT + 6;
  }
  input.rows.forEach((row, index) => {
    if (y + ROW_HEIGHT > bottomLimit()) {
      doc.addPage();
      y = drawHeader(drawTitle(false));
      doc.font('body').fontSize(BODY_SIZE);
    }
    if (index % 2 === 1) doc.rect(MARGIN, y, usable, ROW_HEIGHT).fill(ZEBRA);
    doc.fillColor(TEXT);
    input.columns.forEach((c, i) => cell(formatCell(c.type, row[c.key], input.locale), i, y, ROW_HEIGHT, BODY_SIZE));
    y += ROW_HEIGHT;
  });
  if (input.totals) {
    if (y + ROW_HEIGHT + 2 > bottomLimit()) {
      doc.addPage();
      y = drawHeader(drawTitle(false));
    }
    doc.moveTo(MARGIN, y).lineTo(MARGIN + usable, y).lineWidth(0.8).strokeColor(NAVY).stroke();
    doc.font('bold').fontSize(BODY_SIZE).fillColor(TEXT);
    input.columns.forEach((c, i) => {
      const text = i === 0 ? labels.total : c.total ? formatCell(c.type, input.totals![c.key], input.locale) : '';
      if (text) cell(text, i, y + 1, ROW_HEIGHT, BODY_SIZE);
    });
    y += ROW_HEIGHT + 2;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + usable, y).lineWidth(0.4).strokeColor(GRAY_LINE).stroke();
  }

  // Footer on every page: "หน้า x / y". The bottom margin is lifted so the footer never opens a new page.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font('body')
      .fontSize(8)
      .fillColor(MUTED)
      .text(`${labels.page} ${i + 1} / ${range.count}`, MARGIN, doc.page.height - MARGIN - 4, { width: usable, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}
