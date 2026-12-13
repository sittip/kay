// File: frontend/src/pages/stock/movement-form.ts
// Pure logic of the transfer / return / adjustment forms and the stock count screen: line state,
// client-side checks (the API re-checks everything under locks) and request bodies.
import type { AdjustmentReasonCode, ReturnableItem, StockCountItem } from '@/api/movements';
import type { AssetCondition } from '@/api/assets';
import type { MessageKey } from '@/i18n/messages';
import { compareDecimal, DECIMAL_PATTERN, isWholeDecimal } from '@/lib/number';
import type { LineErrors, ProductLite } from './stock-form';

let counter = 0;
const uid = () => `m${++counter}`;

function quantityError(value: string, product: Pick<ProductLite, 'allowDecimal' | 'trackingType'>, allowZero = false): MessageKey | null {
  const v = value.trim();
  if (!v) return 'validation.required';
  if (!DECIMAL_PATTERN.test(v)) return 'validation.decimal';
  if (!allowZero && compareDecimal(v, '0') === 0) return 'validation.positiveNumber';
  if ((!product.allowDecimal || product.trackingType === 'SERIALIZED') && !isWholeDecimal(v)) return 'validation.wholeForUnit';
  return null;
}

/** Scaled integer (4 decimals) for display-side sums without float drift. */
const scaled = (v: string) => Math.round(Number(v) * 10_000);

// ---------------------------------------------------------------------------------------------- transfer

export interface TransferLine {
  uid: string;
  product: ProductLite | null;
  fromLocationId: string;
  assetId: string;
  toLocationId: string;
  quantity: string;
  /** QUANTITY lines: a chosen lot; empty = FIFO. */
  lotId: string;
}

export const emptyTransferLine = (): TransferLine => ({ uid: uid(), product: null, fromLocationId: '', assetId: '', toLocationId: '', quantity: '', lotId: '' });

/**
 * Same rules as the API: a destination is required, quantities fit what is on hand per source slot,
 * a slot is not both a source and a destination of the same product, an asset appears once.
 * `assetSlots` maps an asset id to its current slot (to catch "move to where it already is").
 */
export function validateTransferLines(
  lines: readonly TransferLine[],
  available: ReadonlyMap<string, string>,
  assetSlots: ReadonlyMap<string, string> = new Map(),
): LineErrors {
  const errors: LineErrors = {};
  const totals = new Map<string, { qty: number; lines: number[] }>();
  const sources = new Map<string, number[]>();
  const destinations = new Map<string, number[]>();
  const assets = new Set<string>();
  lines.forEach((line, i) => {
    if (!line.product) {
      errors[`lines.${i}.productId`] = 'validation.required';
      return;
    }
    if (!line.toLocationId) errors[`lines.${i}.toLocationId`] = 'validation.required';
    const p = line.product.id;
    if (line.product.trackingType === 'SERIALIZED') {
      if (!line.assetId) errors[`lines.${i}.assetId`] = 'validation.required';
      else if (assets.has(line.assetId)) errors[`lines.${i}.assetId`] = 'stock.assetRepeated';
      else {
        assets.add(line.assetId);
        const from = assetSlots.get(line.assetId);
        if (from && from === line.toLocationId) errors[`lines.${i}.toLocationId`] = 'transfer.sameSlot';
        if (from) sources.set(`${p}:${from}`, [...(sources.get(`${p}:${from}`) ?? []), i]);
      }
    } else {
      if (!line.fromLocationId) errors[`lines.${i}.fromLocationId`] = 'validation.required';
      const q = quantityError(line.quantity, line.product);
      if (q) errors[`lines.${i}.quantity`] = q;
      if (line.fromLocationId && line.fromLocationId === line.toLocationId) errors[`lines.${i}.toLocationId`] = 'transfer.sameSlot';
      if (line.fromLocationId) {
        const key = `${p}:${line.fromLocationId}`;
        sources.set(key, [...(sources.get(key) ?? []), i]);
        if (!q) {
          const entry = totals.get(key) ?? { qty: 0, lines: [] };
          entry.qty += scaled(line.quantity);
          entry.lines.push(i);
          totals.set(key, entry);
        }
      }
    }
    if (line.toLocationId) {
      const key = `${p}:${line.toLocationId}`;
      destinations.set(key, [...(destinations.get(key) ?? []), i]);
    }
  });
  for (const [key, entry] of totals) {
    if (entry.qty > scaled(available.get(key) ?? '0')) for (const i of entry.lines) errors[`lines.${i}.quantity`] ??= 'stock.overIssue';
  }
  for (const [key, dest] of destinations) {
    if (!sources.has(key)) continue;
    for (const i of dest) errors[`lines.${i}.toLocationId`] ??= 'transfer.sourceIsDestination';
  }
  return errors;
}

export function buildTransferBody(
  header: { fromWarehouseId: string; toWarehouseId: string; transactionDate: string; referenceDocNo: string; remarks: string },
  lines: readonly TransferLine[],
) {
  return {
    fromWarehouseId: header.fromWarehouseId,
    toWarehouseId: header.toWarehouseId,
    transactionDate: header.transactionDate || undefined,
    referenceDocNo: header.referenceDocNo.trim() || null,
    remarks: header.remarks.trim() || null,
    lines: lines.map((l) =>
      l.product!.trackingType === 'SERIALIZED'
        ? { productId: l.product!.id, assetId: l.assetId, toLocationId: l.toLocationId }
        : { productId: l.product!.id, fromLocationId: l.fromLocationId, toLocationId: l.toLocationId, quantity: l.quantity.trim(), ...(l.lotId ? { lotId: l.lotId } : {}) },
    ),
  };
}

// ------------------------------------------------------------------------------------------------ return

export interface ReturnPick {
  item: ReturnableItem;
  quantity: string;
  condition: AssetCondition;
  toLocationId: string;
}

export const newReturnPick = (item: ReturnableItem): ReturnPick => ({
  item,
  quantity: item.trackingType === 'SERIALIZED' ? '1' : item.remainingQuantity,
  condition: 'GOOD',
  toLocationId: '',
});

/** One requester per return document; quantities within what is still out. */
export function validateReturnPicks(picks: readonly ReturnPick[], allowDecimal: (unitCode: string) => boolean = () => true): LineErrors {
  const errors: LineErrors = {};
  const requester = picks[0]?.item.requesterId;
  picks.forEach((pick, i) => {
    if (pick.item.requesterId !== requester) errors[`lines.${i}.referenceItemId`] = 'return.oneRequester';
    if (!pick.toLocationId) errors[`lines.${i}.toLocationId`] = 'validation.required';
    if (pick.item.trackingType === 'QUANTITY') {
      const q = quantityError(pick.quantity, { allowDecimal: allowDecimal(pick.item.unitCode), trackingType: 'QUANTITY' });
      if (q) errors[`lines.${i}.quantity`] = q;
      else if (compareDecimal(pick.quantity.trim(), pick.item.remainingQuantity) > 0) errors[`lines.${i}.quantity`] = 'return.overReturn';
    }
  });
  return errors;
}

export function buildReturnBody(
  header: { warehouseId: string; transactionDate: string; referenceDocNo: string; remarks: string },
  picks: readonly ReturnPick[],
) {
  return {
    warehouseId: header.warehouseId,
    requesterId: picks[0]?.item.requesterId ?? '',
    transactionDate: header.transactionDate || undefined,
    referenceDocNo: header.referenceDocNo.trim() || null,
    remarks: header.remarks.trim() || null,
    lines: picks.map((p) => ({
      referenceItemId: p.item.itemId,
      toLocationId: p.toLocationId,
      condition: p.condition,
      ...(p.item.trackingType === 'QUANTITY' ? { quantity: p.quantity.trim() } : {}),
    })),
  };
}

// -------------------------------------------------------------------------------------------- adjustment

export interface AdjustmentLine {
  uid: string;
  product: ProductLite | null;
  locationId: string;
  assetId: string;
  /** Quantity on hand when the line was filled in (sent as expectedQuantity: stale data -> 409). */
  currentQuantity: string | null;
  newQuantity: string;
  reasonCode: AdjustmentReasonCode | '';
  reason: string;
}

export const emptyAdjustmentLine = (): AdjustmentLine => ({
  uid: uid(),
  product: null,
  locationId: '',
  assetId: '',
  currentQuantity: null,
  newQuantity: '',
  reasonCode: '',
  reason: '',
});

/** Signed difference new - current, as a display string ('' when unknown). */
export function adjustmentDelta(line: Pick<AdjustmentLine, 'currentQuantity' | 'newQuantity'>): string {
  if (line.currentQuantity === null || !DECIMAL_PATTERN.test(line.newQuantity.trim())) return '';
  const diff = (scaled(line.newQuantity) - scaled(line.currentQuantity)) / 10_000;
  return diff > 0 ? `+${diff}` : String(diff);
}

export function validateAdjustmentLines(lines: readonly AdjustmentLine[]): LineErrors {
  const errors: LineErrors = {};
  const keys = new Set<string>();
  lines.forEach((line, i) => {
    if (!line.product) {
      errors[`lines.${i}.productId`] = 'validation.required';
      return;
    }
    if (!line.reasonCode) errors[`lines.${i}.reasonCode`] = 'validation.required';
    if (line.reason.trim().length < 3) errors[`lines.${i}.reason`] = 'adjust.reasonRequired';
    if (line.product.trackingType === 'SERIALIZED') {
      if (!line.assetId) errors[`lines.${i}.assetId`] = 'validation.required';
      else if (keys.has(line.assetId)) errors[`lines.${i}.assetId`] = 'stock.assetRepeated';
      keys.add(line.assetId);
      if (line.newQuantity !== '0' && line.newQuantity !== '1') errors[`lines.${i}.newQuantity`] = 'validation.required';
      else if (line.newQuantity === '1' && !line.locationId) errors[`lines.${i}.locationId`] = 'validation.required';
      return;
    }
    if (!line.locationId) errors[`lines.${i}.locationId`] = 'validation.required';
    const q = quantityError(line.newQuantity, line.product, true);
    if (q) errors[`lines.${i}.newQuantity`] = q;
    else if (line.currentQuantity !== null && compareDecimal(line.newQuantity.trim(), line.currentQuantity) === 0) errors[`lines.${i}.newQuantity`] = 'adjust.noChange';
    const key = `${line.product.id}:${line.locationId}`;
    if (line.locationId && keys.has(key)) errors[`lines.${i}.locationId`] = 'adjust.slotRepeated';
    keys.add(key);
  });
  return errors;
}

export function buildAdjustmentBody(
  header: { warehouseId: string; transactionDate: string; referenceDocNo: string; remarks: string },
  lines: readonly AdjustmentLine[],
) {
  return {
    warehouseId: header.warehouseId,
    transactionDate: header.transactionDate || undefined,
    referenceDocNo: header.referenceDocNo.trim() || null,
    remarks: header.remarks.trim() || null,
    lines: lines.map((l) => {
      const common = { productId: l.product!.id, newQuantity: l.newQuantity.trim(), reasonCode: l.reasonCode as AdjustmentReasonCode, reason: l.reason.trim() };
      if (l.product!.trackingType === 'SERIALIZED') return { ...common, assetId: l.assetId, ...(l.locationId ? { locationId: l.locationId } : {}) };
      return {
        ...common,
        locationId: l.locationId,
        ...(l.currentQuantity !== null ? { expectedQuantity: l.currentQuantity } : {}),
      };
    }),
  };
}

// ----------------------------------------------------------------------------------------------- counting

/** Count edits keyed by item id. '' clears a count (back to "not counted"). */
export type CountDrafts = Record<string, string>;

export function countDraftErrors(drafts: CountDrafts, items: readonly Pick<StockCountItem, 'id' | 'assetId'>[]): Record<string, MessageKey> {
  const errors: Record<string, MessageKey> = {};
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const [id, value] of Object.entries(drafts)) {
    const v = value.trim();
    if (v === '') continue;
    if (!DECIMAL_PATTERN.test(v)) errors[id] = 'validation.decimal';
    else if (byId.get(id)?.assetId && v !== '0' && v !== '1') errors[id] = 'count.assetZeroOrOne';
  }
  return errors;
}

/** Condition drafts of asset lines: '' = as in the register (nothing recorded). */
export type ConditionDrafts = Record<string, AssetCondition | ''>;

type CountLine = Pick<StockCountItem, 'id' | 'countedQty'> & Partial<Pick<StockCountItem, 'assetId' | 'countedCondition'>>;

/** The counted quantity a line will have after saving (draft, else stored; '' clears it). */
export function effectiveCount(drafts: CountDrafts, item: Pick<StockCountItem, 'id' | 'countedQty'>): string | null {
  const draft = drafts[item.id];
  if (draft === undefined) return item.countedQty;
  return draft.trim() === '' ? null : draft.trim();
}

/** An asset line can carry a condition only when it is counted as found (1). */
export function canRecordCondition(drafts: CountDrafts, item: Pick<StockCountItem, 'id' | 'countedQty' | 'assetId'>): boolean {
  const qty = effectiveCount(drafts, item);
  return item.assetId !== null && qty !== null && DECIMAL_PATTERN.test(qty) && compareDecimal(qty, '1') === 0;
}

/**
 * Only the lines whose quantity or recorded condition differ from what is stored. An asset line always sends
 * the condition it should keep (the API stores what is sent), and none unless it is counted as found.
 */
export function changedCounts(drafts: CountDrafts, items: readonly CountLine[], conditions: ConditionDrafts = {}) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const ids = [...new Set([...Object.keys(drafts), ...Object.keys(conditions)])];
  return ids.flatMap((itemId) => {
    const item = byId.get(itemId);
    if (!item) return [];
    const before = item.countedQty ?? null;
    const qty = effectiveCount(drafts, item);
    const qtyChanged = drafts[itemId] !== undefined && (qty === null ? before !== null : before === null || compareDecimal(qty, before) !== 0);
    const found = canRecordCondition(drafts, { ...item, assetId: item.assetId ?? null });
    const stored = item.countedCondition ?? null;
    const draft = conditions[itemId];
    const condition = found ? (draft === undefined ? stored : draft || null) : null;
    if (!qtyChanged && condition === stored) return [];
    return [{ itemId, countedQty: qty, ...(condition ? { condition } : {}) }];
  });
}

export type VarianceTone = 'none' | 'over' | 'short' | 'unknown';

export function varianceTone(variance: string | null): VarianceTone {
  if (variance === null) return 'unknown';
  if (variance.startsWith('-')) return 'short';
  return compareDecimal(variance, '0') === 0 ? 'none' : 'over';
}

/** Same rule as the API: a location is in scope when it is the scope or below it (full codes are paths). */
export function inCountScope(fullCode: string, scopeCode: string | null): boolean {
  if (!scopeCode) return true;
  return fullCode === scopeCode || fullCode.startsWith(`${scopeCode}-`);
}

export type CountScanAction =
  | { kind: 'location'; locationId: string }
  | { kind: 'item'; code: string }
  | { kind: 'error'; reason: 'otherWarehouse' | 'unknownSlot' | 'outOfScope' | 'empty' };

/**
 * What a scanned / typed code means on the counting screen: a slot label selects the slot being
 * counted (when it is a slot of this count), anything else is a product / asset code for the API.
 */
export function countScanAction(
  scan: { kind: 'location'; warehouseCode: string; fullCode: string } | { kind: 'asset' | 'code'; code: string } | null,
  count: { warehouseCode: string; scopeLocationCode: string | null },
  slots: readonly { id: string; fullCode: string }[],
): CountScanAction {
  if (!scan) return { kind: 'error', reason: 'empty' };
  if (scan.kind !== 'location') return { kind: 'item', code: scan.code };
  if (scan.warehouseCode !== count.warehouseCode.toUpperCase()) return { kind: 'error', reason: 'otherWarehouse' };
  const slot = slots.find((s) => s.fullCode.toUpperCase() === scan.fullCode);
  if (!slot) return { kind: 'error', reason: 'unknownSlot' };
  if (!inCountScope(slot.fullCode, count.scopeLocationCode)) return { kind: 'error', reason: 'outOfScope' };
  return { kind: 'location', locationId: slot.id };
}
