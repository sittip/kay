// File: frontend/src/lib/qr.ts
// QR codes for location labels (generated in the browser, printed from the labels page) and
// interpretation of scanned codes.
import qrcode from 'qrcode-generator';

export interface QrMatrix {
  /** Modules per side (without the quiet zone). */
  size: number;
  /** SVG path drawing every dark module as a 1×1 square, in module units. */
  path: string;
}

/** Medium error correction: labels survive scuffs and still fit small slot stickers. */
export function qrMatrix(text: string): QrMatrix {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  const parts: string[] = [];
  for (let row = 0; row < size; row++) {
    // Merge horizontal runs of dark modules into one rectangle: far smaller SVGs for a sheet of labels.
    let col = 0;
    while (col < size) {
      if (!qr.isDark(row, col)) {
        col++;
        continue;
      }
      const start = col;
      while (col < size && qr.isDark(row, col)) col++;
      parts.push(`M${start} ${row}h${col - start}v1h-${col - start}z`);
    }
  }
  return { size, path: parts.join('') };
}

export type ScanResult =
  | { kind: 'location'; payload: string; warehouseCode: string; fullCode: string }
  | { kind: 'asset'; code: string }
  | { kind: 'code'; code: string };

/**
 * Location labels carry "LOC:<warehouse>:<full code>", asset labels "AST:<asset code>"; anything else is a
 * product SKU / barcode or an asset serial number.
 */
export function parseScan(raw: string): ScanResult | null {
  const text = raw.trim();
  if (!text) return null;
  const match = /^LOC:([^:\s]+):([A-Za-z0-9-]+)$/i.exec(text);
  if (match) {
    const warehouseCode = match[1].toUpperCase();
    const fullCode = match[2].toUpperCase();
    return { kind: 'location', payload: `LOC:${warehouseCode}:${fullCode}`, warehouseCode, fullCode };
  }
  const asset = /^AST:(\S+)$/i.exec(text);
  if (asset) return { kind: 'asset', code: `AST:${asset[1].toUpperCase()}` };
  return { kind: 'code', code: text };
}
