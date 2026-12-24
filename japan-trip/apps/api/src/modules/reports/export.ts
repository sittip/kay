import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Report, ReportColumn } from '@jtrip/shared-types';
import { strToU8, zipSync } from 'fflate';
import PDFDocument from 'pdfkit';

type Cell = string | number | null | undefined;
const numeric = (c: ReportColumn) => c.type === 'money' || c.type === 'number' || c.type === 'percent';

export function display(c: ReportColumn, v: Cell): string {
  if (v === null || v === undefined || v === '') return '';
  if (c.type === 'percent') return `${v}%`;
  if (c.type !== 'money') return String(v);
  const [int = '', dec] = String(v).split('.');
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (dec ? `.${dec}` : '');
}

// ── CSV ────────────────────────────────────────────────────────────────────────────────────────
/** Text that a spreadsheet would run as a formula gets a leading apostrophe. Numbers are left alone. */
const csvCell = (c: ReportColumn, v: Cell): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (!numeric(c) && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
export function toCsv(r: Report): Buffer {
  const lines = [r.columns.map((c) => csvCell({ ...c, type: 'text' }, c.label)), ...[...r.rows, ...(r.totals ? [r.totals] : [])].map((row) => r.columns.map((c) => csvCell(c, row[c.key])))];
  return Buffer.from(`\uFEFF${lines.map((l) => l.join(',')).join('\r\n')}\r\n`, 'utf8'); // BOM: Excel reads Thai and Japanese
}

// ── XLSX ───────────────────────────────────────────────────────────────────────────────────────
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const columnName = (i: number): string => (i >= 26 ? columnName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS = 'http://schemas.openxmlformats.org';
/** Styles: 0 text, 1 header, 2 money, 3 total text, 4 total money, 5 title */
const STYLES = `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF16294D"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF16294D"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="6"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="4" applyNumberFormat="1"/><xf fontId="2" applyFont="1"/><xf fontId="2" numFmtId="4" applyFont="1" applyNumberFormat="1"/><xf fontId="3" applyFont="1"/></cellXfs></styleSheet>`;

export function toXlsx(r: Report): Buffer {
  let n = 0;
  const cell = (i: number, v: Cell, style: number, asNumber: boolean) => {
    if (v === null || v === undefined || v === '') return '';
    const ref = `${columnName(i)}${n}`;
    // Inline strings are never evaluated, so "=cmd|…" stays text.
    return asNumber && Number.isFinite(Number(v)) ? `<c r="${ref}" s="${style}"><v>${Number(v)}</v></c>` : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(String(v))}</t></is></c>`;
  };
  const row = (cells: (i: number) => string, count: number) => (n++, `<row r="${n}">${Array.from({ length: count }, (_, i) => cells(i)).join('')}</row>`);
  const data = (values: Record<string, Cell>, total: boolean) => row((i) => { const c = r.columns[i]!; return cell(i, values[c.key], (total ? 3 : 0) + (c.type === 'money' ? (total ? 1 : 2) : 0), numeric(c)); }, r.columns.length);
  const rows = [
    row(() => cell(0, `${r.tripName}: ${r.title}`, 5, false), 1),
    row((i) => cell(i, r.columns[i]!.label, 1, false), r.columns.length),
    ...r.rows.map((v) => data(v, false)),
    ...(r.totals ? [data(r.totals, true)] : []),
    ...(r.note ? [row(() => '', 1), row(() => cell(0, r.note, 0, false), 1)] : []),
  ].join('');
  const cols = r.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.type === 'text' ? 24 : 15}" customWidth="1"/>`).join('');
  const rel = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${NS}/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const type = (part: string, t: string) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`;
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8(`${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type('/xl/workbook.xml', 'sheet.main')}${type('/xl/styles.xml', 'styles')}${type('/xl/worksheets/sheet1.xml', 'worksheet')}</Types>`),
    '_rels/.rels': strToU8(`${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${rel(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`),
    'xl/workbook.xml': strToU8(`${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${xml(r.title.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${rel(1, 'worksheet', 'worksheets/sheet1.xml')}${rel(2, 'styles', 'styles.xml')}</Relationships>`),
    'xl/styles.xml': strToU8(STYLES),
    'xl/worksheets/sheet1.xml': strToU8(`${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`),
  }));
}

// ── PDF ────────────────────────────────────────────────────────────────────────────────────────
const font = (name: string) => readFileSync(fileURLToPath(new URL(`../../../assets/fonts/${name}`, import.meta.url)));
let fonts: { regular: Buffer; bold: Buffer; japanese: Buffer } | undefined;
const JAPANESE = /[\u2190-\u21ff\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u{20000}-\u{2fa1f}]+/gu;

/** Sarabun has Latin and Thai, Noto Sans JP has Japanese: each run of text gets the font that covers it. */
function runs(s: string): { text: string; japanese: boolean }[] {
  const out: { text: string; japanese: boolean }[] = [];
  let at = 0;
  for (const m of s.matchAll(JAPANESE)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index), japanese: false });
    out.push({ text: m[0], japanese: true });
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push({ text: s.slice(at), japanese: false });
  return out;
}

export function toPdf(r: Report): Promise<Buffer> {
  fonts ??= { regular: font('Sarabun_400Regular.ttf'), bold: font('Sarabun_700Bold.ttf'), japanese: font('NotoSansJP_400Regular.ttf') };
  const doc = new PDFDocument({ size: 'A4', layout: r.columns.length > 6 ? 'landscape' : 'portrait', margin: 36, bufferPages: true, info: { Title: `${r.tripName}: ${r.title}` } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => doc.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject));
  doc.registerFont('regular', fonts.regular).registerFont('bold', fonts.bold).registerFont('japanese', fonts.japanese);

  const left = 36;
  const width = doc.page.width - 72;
  const bottom = doc.page.height - 54;
  const measure = (s: string, face: string, size: number) => runs(s).reduce((w, x) => w + doc.font(x.japanese ? 'japanese' : face).fontSize(size).widthOfString(x.text), 0);
  const draw = (s: string, x: number, y: number, max: number, face: string, size: number, right = false) => {
    let t = s;
    if (measure(t, face, size) > max) {
      while (t && measure(`${t}…`, face, size) > max) t = [...t].slice(0, -1).join('');
      t += '…';
    }
    let at = right ? x + max - measure(t, face, size) : x;
    for (const part of runs(t)) {
      doc.font(part.japanese ? 'japanese' : face).fontSize(size);
      doc.text(part.text, at, y + (part.japanese ? -size * 0.07 : 0), { lineBreak: false, baseline: 'top' });
      at += doc.widthOfString(part.text);
    }
  };

  doc.fillColor('#16294d');
  draw(r.title, left, 36, width, 'bold', 18);
  doc.fillColor('#5b6472');
  draw(`${r.tripName}   Amounts in ${r.currency} unless a currency is shown`, left, 60, width, 'regular', 9);

  const size = r.columns.length > 9 ? 7 : 8.5;
  const weights = r.columns.map((c) => Math.min(220, Math.max(numeric(c) || c.type === 'date' ? 52 : 60, measure(c.label, 'bold', size) + 10, ...[...r.rows, r.totals ?? {}].slice(0, 300).map((row) => measure(display(c, row[c.key]), 'bold', size) + 10))));
  const scale = width / weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => w * scale);
  let y = 84;
  const line = (get: (c: ReportColumn) => string, face: string) => {
    let x = left;
    r.columns.forEach((c, i) => {
      draw(get(c), x + 4, y + 5, widths[i]! - 8, face, size, numeric(c));
      x += widths[i]!;
    });
    y += 20;
  };
  const header = () => {
    doc.rect(left, y, width, 20).fill('#16294d').fillColor('#ffffff');
    line((c) => c.label, 'bold');
    doc.fillColor('#1d2430');
  };
  header();
  r.rows.forEach((row, i) => {
    if (y + 20 > bottom) {
      doc.addPage();
      y = 36;
      header();
    }
    if (i % 2) doc.rect(left, y, width, 20).fill('#f4f6f9').fillColor('#1d2430');
    line((c) => display(c, row[c.key]), 'regular');
  });
  if (!r.rows.length) {
    draw('Nothing to report for these filters', left + 4, y + 6, width, 'regular', 9);
    y += 24;
  }
  if (y + 60 > bottom) {
    doc.addPage();
    y = 36;
  }
  if (r.totals) {
    doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1).stroke('#16294d');
    line((c) => display(c, r.totals![c.key]), 'bold');
  }
  if (r.note) {
    doc.fillColor('#5b6472').font('regular').fontSize(8.5).text(r.note, left, y + 8, { width });
  }
  const { count } = doc.bufferedPageRange();
  for (let p = 0; p < count; p++) {
    doc.switchToPage(p);
    doc.page.margins.bottom = 0;
    doc.fillColor('#5b6472');
    draw(`Page ${p + 1} of ${count}`, left, doc.page.height - 34, width, 'regular', 8, true);
  }
  doc.end();
  return done;
}
