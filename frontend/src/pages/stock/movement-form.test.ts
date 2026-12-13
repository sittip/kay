// File: frontend/src/pages/stock/movement-form.test.ts
import { describe, expect, it } from 'vitest';
import type { ReturnableItem } from '@/api/movements';
import {
  adjustmentDelta,
  buildAdjustmentBody,
  buildReturnBody,
  buildTransferBody,
  canRecordCondition,
  changedCounts,
  countDraftErrors,
  countScanAction,
  emptyAdjustmentLine,
  emptyTransferLine,
  inCountScope,
  newReturnPick,
  validateAdjustmentLines,
  validateReturnPicks,
  validateTransferLines,
  varianceTone,
} from './movement-form';
import type { ProductLite } from './stock-form';

const mouse: ProductLite = { id: 'p-mouse', sku: 'ACC-MOUSE', name: 'Mouse', nameTh: null, trackingType: 'QUANTITY', unitName: 'pcs', unitNameTh: null, allowDecimal: false };
const cable: ProductLite = { ...mouse, id: 'p-cable', sku: 'SP-LAN', allowDecimal: true };
const notebook: ProductLite = { ...mouse, id: 'p-nb', sku: 'NB', trackingType: 'SERIALIZED' };

const tline = (patch: Partial<ReturnType<typeof emptyTransferLine>>) => ({ ...emptyTransferLine(), ...patch });

describe('transfer form', () => {
  it('requires a destination and refuses more than is on hand per source slot', () => {
    const lines = [
      tline({ product: mouse, fromLocationId: 's1', toLocationId: 'd1', quantity: '3' }),
      tline({ product: mouse, fromLocationId: 's1', toLocationId: 'd2', quantity: '3' }),
      tline({ product: cable, fromLocationId: 's1', toLocationId: '', quantity: '1.5' }),
    ];
    const errors = validateTransferLines(lines, new Map([['p-mouse:s1', '5'], ['p-cable:s1', '9']]));
    expect(errors).toEqual({
      'lines.0.quantity': 'stock.overIssue',
      'lines.1.quantity': 'stock.overIssue',
      'lines.2.toLocationId': 'validation.required',
    });
  });

  it('refuses the same slot as source and destination, also across lines', () => {
    expect(validateTransferLines([tline({ product: mouse, fromLocationId: 's1', toLocationId: 's1', quantity: '1' })], new Map([['p-mouse:s1', '5']]))).toEqual({
      'lines.0.toLocationId': 'transfer.sameSlot',
    });
    const chained = [
      tline({ product: mouse, fromLocationId: 's1', toLocationId: 's2', quantity: '1' }),
      tline({ product: mouse, fromLocationId: 's2', toLocationId: 's3', quantity: '1' }),
    ];
    expect(validateTransferLines(chained, new Map([['p-mouse:s1', '5'], ['p-mouse:s2', '5']]))).toEqual({ 'lines.0.toLocationId': 'transfer.sourceIsDestination' });
    // Different products may share the slots.
    const swap = [
      tline({ product: mouse, fromLocationId: 's1', toLocationId: 's2', quantity: '1' }),
      tline({ product: cable, fromLocationId: 's2', toLocationId: 's1', quantity: '1' }),
    ];
    expect(validateTransferLines(swap, new Map([['p-mouse:s1', '5'], ['p-cable:s2', '5']]))).toEqual({});
  });

  it('handles assets: required, once, not to the slot they are on', () => {
    const lines = [
      tline({ product: notebook, assetId: '', toLocationId: 'd1' }),
      tline({ product: notebook, assetId: 'a1', toLocationId: 's9' }),
      tline({ product: notebook, assetId: 'a1', toLocationId: 'd1' }),
    ];
    expect(validateTransferLines(lines, new Map(), new Map([['a1', 's9']]))).toEqual({
      'lines.0.assetId': 'validation.required',
      'lines.1.toLocationId': 'transfer.sameSlot',
      'lines.2.assetId': 'stock.assetRepeated',
    });
  });

  it('builds the request body', () => {
    const body = buildTransferBody({ fromWarehouseId: 'w1', toWarehouseId: 'w2', transactionDate: '', referenceDocNo: ' ', remarks: 'x ' }, [
      tline({ product: mouse, fromLocationId: 's1', toLocationId: 'd1', quantity: ' 2 ' }),
      tline({ product: notebook, assetId: 'a1', toLocationId: 'd2', quantity: '1' }),
    ]);
    expect(body).toEqual({
      fromWarehouseId: 'w1',
      toWarehouseId: 'w2',
      transactionDate: undefined,
      referenceDocNo: null,
      remarks: 'x',
      lines: [
        { productId: 'p-mouse', fromLocationId: 's1', toLocationId: 'd1', quantity: '2' },
        { productId: 'p-nb', assetId: 'a1', toLocationId: 'd2' },
      ],
    });
  });
});

const returnable = (patch: Partial<ReturnableItem>): ReturnableItem => ({
  itemId: 'i1',
  transactionId: 't1',
  transactionNo: 'OUT-1',
  transactionDate: '2026-12-01',
  warehouseId: 'w1',
  warehouseCode: 'WH',
  requesterId: 'u1',
  requesterName: 'Somchai',
  purpose: null,
  productId: 'p-mouse',
  sku: 'ACC-MOUSE',
  productName: 'Mouse',
  productNameTh: null,
  trackingType: 'QUANTITY',
  unitCode: 'PCS',
  assetId: null,
  assetCode: null,
  serialNumber: null,
  fromLocationId: 's1',
  fromLocationCode: 'A-01',
  quantity: '5',
  returnedQuantity: '2',
  remainingQuantity: '3',
  expectedReturnAt: null,
  ...patch,
});

describe('return form', () => {
  it('defaults to what is still out and refuses more', () => {
    const pick = newReturnPick(returnable({}));
    expect(pick.quantity).toBe('3');
    expect(validateReturnPicks([{ ...pick, toLocationId: 'd1' }])).toEqual({});
    expect(validateReturnPicks([{ ...pick, toLocationId: 'd1', quantity: '3.5' }])).toEqual({ 'lines.0.quantity': 'return.overReturn' });
    expect(validateReturnPicks([{ ...pick, quantity: '4' }])).toEqual({ 'lines.0.toLocationId': 'validation.required', 'lines.0.quantity': 'return.overReturn' });
  });

  it('keeps one requester per document', () => {
    const a = { ...newReturnPick(returnable({})), toLocationId: 'd1' };
    const b = { ...newReturnPick(returnable({ itemId: 'i2', requesterId: 'u2' })), toLocationId: 'd1' };
    expect(validateReturnPicks([a, b])).toEqual({ 'lines.1.referenceItemId': 'return.oneRequester' });
  });

  it('builds the body: quantity only for quantity lines', () => {
    const qty = { ...newReturnPick(returnable({})), toLocationId: 'd1', quantity: '2' };
    const asset = { ...newReturnPick(returnable({ itemId: 'i2', trackingType: 'SERIALIZED', assetId: 'a1', remainingQuantity: '1' })), toLocationId: 'd2', condition: 'BROKEN' as const };
    expect(buildReturnBody({ warehouseId: 'w1', transactionDate: '2026-12-10', referenceDocNo: '', remarks: '' }, [qty, asset])).toEqual({
      warehouseId: 'w1',
      requesterId: 'u1',
      transactionDate: '2026-12-10',
      referenceDocNo: null,
      remarks: null,
      lines: [
        { referenceItemId: 'i1', toLocationId: 'd1', condition: 'GOOD', quantity: '2' },
        { referenceItemId: 'i2', toLocationId: 'd2', condition: 'BROKEN' },
      ],
    });
  });
});

describe('adjustment form', () => {
  const aline = (patch: Partial<ReturnType<typeof emptyAdjustmentLine>>) => ({ ...emptyAdjustmentLine(), reasonCode: 'DATA_CORRECTION' as const, reason: 'recount', ...patch });

  it('shows the signed difference', () => {
    expect(adjustmentDelta({ currentQuantity: '10', newQuantity: '7' })).toBe('-3');
    expect(adjustmentDelta({ currentQuantity: '1.5', newQuantity: '2' })).toBe('+0.5');
    expect(adjustmentDelta({ currentQuantity: null, newQuantity: '2' })).toBe('');
  });

  it('validates quantity lines: zero allowed, no-op refused, slot once, reason required', () => {
    const errors = validateAdjustmentLines([
      aline({ product: mouse, locationId: 's1', currentQuantity: '4', newQuantity: '0' }),
      aline({ product: mouse, locationId: 's1', currentQuantity: '4', newQuantity: '4' }),
      aline({ product: mouse, locationId: 's2', currentQuantity: '0', newQuantity: '1.5', reason: 'x' }),
    ]);
    expect(errors).toEqual({
      'lines.1.newQuantity': 'adjust.noChange',
      'lines.1.locationId': 'adjust.slotRepeated',
      'lines.2.reason': 'adjust.reasonRequired',
      'lines.2.newQuantity': 'validation.wholeForUnit',
    });
  });

  it('validates asset lines: found needs a slot', () => {
    expect(validateAdjustmentLines([aline({ product: notebook, assetId: 'a1', newQuantity: '1', reasonCode: 'FOUND' })])).toEqual({ 'lines.0.locationId': 'validation.required' });
    expect(validateAdjustmentLines([aline({ product: notebook, assetId: 'a1', newQuantity: '0', reasonCode: 'LOST' })])).toEqual({});
  });

  it('sends the quantity it saw as expectedQuantity', () => {
    const body = buildAdjustmentBody({ warehouseId: 'w1', transactionDate: '', referenceDocNo: '', remarks: '' }, [
      aline({ product: mouse, locationId: 's1', currentQuantity: '4', newQuantity: '6' }),
      aline({ product: notebook, assetId: 'a1', newQuantity: '0', reasonCode: 'LOST', reason: 'gone' }),
    ]);
    expect(body.lines).toEqual([
      { productId: 'p-mouse', newQuantity: '6', reasonCode: 'DATA_CORRECTION', reason: 'recount', locationId: 's1', expectedQuantity: '4' },
      { productId: 'p-nb', newQuantity: '0', reasonCode: 'LOST', reason: 'gone', assetId: 'a1' },
    ]);
  });
});

describe('counting', () => {
  const items = [
    { id: 'c1', assetId: null, countedQty: null },
    { id: 'c2', assetId: 'a1', countedQty: '1' },
    { id: 'c3', assetId: null, countedQty: '5' },
  ];

  it('checks drafts: decimals, assets 0 or 1', () => {
    expect(countDraftErrors({ c1: 'x', c2: '2', c3: '' }, items)).toEqual({ c1: 'validation.decimal', c2: 'count.assetZeroOrOne' });
  });

  it('sends only real changes, empty clears a count', () => {
    expect(changedCounts({ c1: '3', c2: '1', c3: '' }, items)).toEqual([
      { itemId: 'c1', countedQty: '3' },
      { itemId: 'c3', countedQty: null },
    ]);
    expect(changedCounts({ c3: '5.0' }, items)).toEqual([]);
  });

  it('records a condition only for an asset counted as found, and keeps a stored one', () => {
    const lines = [
      { id: 'a', assetId: 'x1', countedQty: '1', countedCondition: null },
      { id: 'b', assetId: 'x2', countedQty: '1', countedCondition: 'BROKEN' as const },
      { id: 'c', assetId: null, countedQty: '2', countedCondition: null },
    ];
    expect(changedCounts({}, lines, { a: 'DAMAGED' })).toEqual([{ itemId: 'a', countedQty: '1', condition: 'DAMAGED' }]);
    expect(changedCounts({}, lines, { a: '' })).toEqual([]);
    // Back to "as in the register" clears it; counting it missing drops the condition.
    expect(changedCounts({}, lines, { b: '' })).toEqual([{ itemId: 'b', countedQty: '1' }]);
    expect(changedCounts({ b: '0' }, lines)).toEqual([{ itemId: 'b', countedQty: '0' }]);
    // Re-typing the same quantity keeps the stored condition.
    expect(changedCounts({ b: '1.0' }, lines)).toEqual([]);
    expect(changedCounts({ c: '3' }, lines, { c: 'GOOD' })).toEqual([{ itemId: 'c', countedQty: '3' }]);
    expect(canRecordCondition({ a: '0' }, lines[0])).toBe(false);
    expect(canRecordCondition({}, lines[0])).toBe(true);
    expect(canRecordCondition({}, lines[2])).toBe(false);
  });

  it('colours variances', () => {
    expect(varianceTone(null)).toBe('unknown');
    expect(varianceTone('0')).toBe('none');
    expect(varianceTone('-2')).toBe('short');
    expect(varianceTone('1.5')).toBe('over');
  });

  it('keeps scans in scope', () => {
    expect(inCountScope('A-01-02-03', 'A-01')).toBe(true);
    expect(inCountScope('A-01', 'A-01')).toBe(true);
    expect(inCountScope('A-010-01', 'A-01')).toBe(false);
    expect(inCountScope('B-01', null)).toBe(true);

    const count = { warehouseCode: 'WH-1', scopeLocationCode: 'A-01' };
    const slots = [
      { id: 'l1', fullCode: 'A-01-01-01' },
      { id: 'l2', fullCode: 'B-01-01-01' },
    ];
    expect(countScanAction({ kind: 'location', warehouseCode: 'WH-1', fullCode: 'A-01-01-01' }, count, slots)).toEqual({ kind: 'location', locationId: 'l1' });
    expect(countScanAction({ kind: 'location', warehouseCode: 'WH-1', fullCode: 'B-01-01-01' }, count, slots)).toEqual({ kind: 'error', reason: 'outOfScope' });
    expect(countScanAction({ kind: 'location', warehouseCode: 'WH-2', fullCode: 'A-01-01-01' }, count, slots)).toEqual({ kind: 'error', reason: 'otherWarehouse' });
    expect(countScanAction({ kind: 'location', warehouseCode: 'WH-1', fullCode: 'Z-9' }, count, slots)).toEqual({ kind: 'error', reason: 'unknownSlot' });
    expect(countScanAction({ kind: 'code', code: 'ACC-MOUSE' }, count, slots)).toEqual({ kind: 'item', code: 'ACC-MOUSE' });
    expect(countScanAction(null, count, slots)).toEqual({ kind: 'error', reason: 'empty' });
  });
});
