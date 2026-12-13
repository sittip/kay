// File: frontend/src/pages/stock/stock-form.ts
// Pure logic of the stock-in / stock-out forms: line state, client-side checks (the API re-checks
// everything), request bodies and mapping of API errors back onto lines.
import type { MessageKey } from '@/i18n/messages';
import { compareDecimal, DECIMAL_PATTERN, isWholeDecimal } from '@/lib/number';

export interface ProductLite {
  id: string;
  sku: string;
  name: string;
  nameTh: string | null;
  trackingType: 'QUANTITY' | 'SERIALIZED';
  unitName: string;
  unitNameTh: string | null;
  allowDecimal: boolean;
}

export interface InLine {
  uid: string;
  product: ProductLite | null;
  toLocationId: string;
  quantity: string;
  /** Serial numbers, one per line (or separated by commas). */
  serials: string;
  /** Lot details (optional; the API fills defaults): number, brand, model, specification, warranty. */
  lotNo: string;
  brand: string;
  model: string;
  specification: string;
  warrantyStart: string;
  warrantyEnd: string;
}

export interface OutLine {
  uid: string;
  product: ProductLite | null;
  fromLocationId: string;
  quantity: string;
  assetId: string;
  expectedReturnAt: string;
  /** QUANTITY lines: a chosen lot; empty = FIFO. */
  lotId: string;
}

/** Field errors keyed like the API: "lines.0.quantity". */
export type LineErrors = Record<string, MessageKey>;

let counter = 0;
const uid = () => `l${++counter}`;

export const emptyInLine = (): InLine => ({
  uid: uid(),
  product: null,
  toLocationId: '',
  quantity: '',
  serials: '',
  lotNo: '',
  brand: '',
  model: '',
  specification: '',
  warrantyStart: '',
  warrantyEnd: '',
});
export const emptyOutLine = (): OutLine => ({ uid: uid(), product: null, fromLocationId: '', quantity: '', assetId: '', expectedReturnAt: '', lotId: '' });

export function parseSerials(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Today in Asia/Bangkok as YYYY-MM-DD (the API's document-date reference). */
export function todayBangkok(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function quantityError(value: string, product: ProductLite): MessageKey | null {
  const v = value.trim();
  if (!v) return 'validation.required';
  if (!DECIMAL_PATTERN.test(v) || compareDecimal(v, '0') <= 0) return 'validation.positiveNumber';
  if ((!product.allowDecimal || product.trackingType === 'SERIALIZED') && !isWholeDecimal(v)) return 'validation.wholeForUnit';
  return null;
}

export function validateInLines(lines: readonly InLine[]): LineErrors {
  const errors: LineErrors = {};
  const seen = new Set<string>();
  const lotNos = new Set<string>();
  lines.forEach((line, i) => {
    if (!line.product) {
      errors[`lines.${i}.productId`] = 'validation.required';
      return;
    }
    if (!line.toLocationId) errors[`lines.${i}.toLocationId`] = 'validation.required';
    if (line.warrantyStart && line.warrantyEnd && line.warrantyEnd < line.warrantyStart) errors[`lines.${i}.warrantyEnd`] = 'lot.warrantyOrder';
    const lotNo = line.lotNo.trim();
    if (lotNo) {
      const key = `${line.product.id}:${lotNo.toLowerCase()}`;
      if (lotNos.has(key)) errors[`lines.${i}.lotNo`] = 'lot.noRepeated';
      lotNos.add(key);
    }
    const q = quantityError(line.quantity, line.product);
    if (q) errors[`lines.${i}.quantity`] = q;
    if (line.product.trackingType === 'SERIALIZED' && !q) {
      const serials = parseSerials(line.serials);
      if (serials.length !== Number(line.quantity)) errors[`lines.${i}.serialNumbers`] = 'stock.serialCount';
      else {
        for (const s of serials) {
          const key = `${line.product.id}:${s.toLowerCase()}`;
          if (seen.has(key)) errors[`lines.${i}.serialNumbers`] = 'stock.serialRepeated';
          seen.add(key);
        }
      }
    }
  });
  return errors;
}

export interface Available {
  /** Slot quantities: `${productId}:${locationId}` -> on hand. */
  slots: ReadonlyMap<string, string>;
}

/** Sums requested quantities per (product, slot) and flags lines whose total exceeds what is on hand. */
export function validateOutLines(lines: readonly OutLine[], available: Available): LineErrors {
  const errors: LineErrors = {};
  const totals = new Map<string, { qty: number; lines: number[] }>();
  const assets = new Set<string>();
  lines.forEach((line, i) => {
    if (!line.product) {
      errors[`lines.${i}.productId`] = 'validation.required';
      return;
    }
    if (line.product.trackingType === 'SERIALIZED') {
      if (!line.assetId) errors[`lines.${i}.assetId`] = 'validation.required';
      else if (assets.has(line.assetId)) errors[`lines.${i}.assetId`] = 'stock.assetRepeated';
      assets.add(line.assetId);
      return;
    }
    if (!line.fromLocationId) errors[`lines.${i}.fromLocationId`] = 'validation.required';
    const q = quantityError(line.quantity, line.product);
    if (q) {
      errors[`lines.${i}.quantity`] = q;
      return;
    }
    if (!line.fromLocationId) return;
    const key = `${line.product.id}:${line.fromLocationId}`;
    const entry = totals.get(key) ?? { qty: 0, lines: [] };
    // Display-side check only (4 decimals at most): scaled integers avoid float drift.
    entry.qty += Math.round(Number(line.quantity) * 10_000);
    entry.lines.push(i);
    totals.set(key, entry);
  });
  for (const [key, entry] of totals) {
    const onHand = Math.round(Number(available.slots.get(key) ?? '0') * 10_000);
    if (entry.qty > onHand) for (const i of entry.lines) errors[`lines.${i}.quantity`] ??= 'stock.overIssue';
  }
  return errors;
}

export function buildStockInBody(
  header: { warehouseId: string; transactionDate: string; supplierId: string; referenceDocNo: string; remarks: string },
  lines: readonly InLine[],
) {
  return {
    warehouseId: header.warehouseId,
    transactionDate: header.transactionDate || undefined,
    supplierId: header.supplierId || null,
    referenceDocNo: header.referenceDocNo.trim() || null,
    remarks: header.remarks.trim() || null,
    lines: lines.map((l) => ({
      productId: l.product!.id,
      toLocationId: l.toLocationId,
      quantity: l.quantity.trim(),
      ...(l.product!.trackingType === 'SERIALIZED' ? { serialNumbers: parseSerials(l.serials) } : {}),
      ...lotFields(l),
    })),
  };
}

/** Lot details actually entered (empty fields are left to the API defaults). */
function lotFields(l: InLine) {
  const out: Partial<Record<'lotNo' | 'brand' | 'model' | 'specification' | 'warrantyStart' | 'warrantyEnd', string>> = {};
  for (const key of ['lotNo', 'brand', 'model', 'specification', 'warrantyStart', 'warrantyEnd'] as const) {
    const v = l[key].trim();
    if (v) out[key] = v;
  }
  return out;
}

export function buildStockOutBody(
  header: { warehouseId: string; transactionDate: string; requesterId: string; purpose: string; referenceDocNo: string; remarks: string },
  lines: readonly OutLine[],
) {
  return {
    warehouseId: header.warehouseId,
    transactionDate: header.transactionDate || undefined,
    requesterId: header.requesterId || undefined,
    purpose: header.purpose.trim(),
    referenceDocNo: header.referenceDocNo.trim() || null,
    remarks: header.remarks.trim() || null,
    lines: lines.map((l) =>
      l.product!.trackingType === 'SERIALIZED'
        ? { productId: l.product!.id, assetId: l.assetId, expectedReturnAt: l.expectedReturnAt || null }
        : { productId: l.product!.id, fromLocationId: l.fromLocationId, quantity: l.quantity.trim(), ...(l.lotId ? { lotId: l.lotId } : {}) },
    ),
  };
}

/** Request line indexes named by a 409 / 400 from the stock API (shortages, unavailable asset, capacity, serials, field paths). */
export function linesFromError(code: string, details: unknown): number[] {
  const out = new Set<number>();
  const d = details as Record<string, unknown> | unknown[] | undefined;
  if (Array.isArray(d)) {
    for (const item of d as Array<{ field?: string }>) {
      const m = /^lines\.(\d+)\./.exec(item.field ?? '');
      if (m) out.add(Number(m[1]));
    }
  } else if (d && typeof d === 'object') {
    if ((code === 'INSUFFICIENT_STOCK' || code === 'INSUFFICIENT_LOT_STOCK') && Array.isArray(d.shortages)) {
      for (const s of d.shortages as Array<{ lines?: number[] }>) s.lines?.forEach((i) => out.add(i));
    }
    if (Array.isArray(d.lines)) (d.lines as number[]).forEach((i) => out.add(i));
    if (Array.isArray(d.serials)) (d.serials as Array<{ line: number }>).forEach((s) => out.add(s.line));
  }
  return [...out].sort((a, b) => a - b);
}
