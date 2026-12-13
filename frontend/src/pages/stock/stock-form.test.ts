// File: frontend/src/pages/stock/stock-form.test.ts
import { describe, expect, it } from 'vitest';
import {
  buildStockInBody,
  buildStockOutBody,
  emptyInLine,
  emptyOutLine,
  linesFromError,
  parseSerials,
  todayBangkok,
  validateInLines,
  validateOutLines,
  type ProductLite,
} from './stock-form';

const pcs: ProductLite = { id: 'p1', sku: 'MOUSE', name: 'Mouse', nameTh: null, trackingType: 'QUANTITY', unitName: 'Piece', unitNameTh: null, allowDecimal: false };
const meter: ProductLite = { ...pcs, id: 'p2', sku: 'CABLE', allowDecimal: true };
const laptop: ProductLite = { ...pcs, id: 'p3', sku: 'NB', trackingType: 'SERIALIZED' };

describe('stock form', () => {
  it('parses serial numbers from lines or commas', () => {
    expect(parseSerials(' A1\nA2 , A3\n\n')).toEqual(['A1', 'A2', 'A3']);
  });

  it('computes today in Bangkok', () => {
    expect(todayBangkok(new Date('2026-12-09T18:30:00Z'))).toBe('2026-12-10');
    expect(todayBangkok(new Date('2026-12-09T16:30:00Z'))).toBe('2026-12-09');
  });

  it('validates stock-in lines', () => {
    const lines = [
      { ...emptyInLine(), product: pcs, toLocationId: 's1', quantity: '1.5' },
      { ...emptyInLine(), product: meter, toLocationId: 's1', quantity: '1.5' },
      { ...emptyInLine(), product: laptop, toLocationId: '', quantity: '2', serials: 'X1' },
      { ...emptyInLine(), product: laptop, toLocationId: 's1', quantity: '2', serials: 'Y1\ny1' },
      emptyInLine(),
    ];
    expect(validateInLines(lines)).toEqual({
      'lines.0.quantity': 'validation.wholeForUnit',
      'lines.2.toLocationId': 'validation.required',
      'lines.2.serialNumbers': 'stock.serialCount',
      'lines.3.serialNumbers': 'stock.serialRepeated',
      'lines.4.productId': 'validation.required',
    });
  });

  it('flags over-issue across lines drawing from the same slot', () => {
    const lines = [
      { ...emptyOutLine(), product: meter, fromLocationId: 's1', quantity: '1.25' },
      { ...emptyOutLine(), product: meter, fromLocationId: 's1', quantity: '1' },
      { ...emptyOutLine(), product: pcs, fromLocationId: 's1', quantity: '0' },
      { ...emptyOutLine(), product: laptop, assetId: 'a1' },
      { ...emptyOutLine(), product: laptop, assetId: 'a1' },
    ];
    const errors = validateOutLines(lines, { slots: new Map([['p2:s1', '2.25']]) });
    expect(errors).toEqual({ 'lines.2.quantity': 'validation.positiveNumber', 'lines.4.assetId': 'stock.assetRepeated' });
    const short = validateOutLines(lines.slice(0, 2), { slots: new Map([['p2:s1', '2.2']]) });
    expect(short).toEqual({ 'lines.0.quantity': 'stock.overIssue', 'lines.1.quantity': 'stock.overIssue' });
  });

  it('builds request bodies', () => {
    const header = { warehouseId: 'w', transactionDate: '', supplierId: '', referenceDocNo: ' PO-1 ', remarks: '' };
    expect(
      buildStockInBody(header, [
        { ...emptyInLine(), product: pcs, toLocationId: 's', quantity: '2' },
        { ...emptyInLine(), product: laptop, toLocationId: 's', quantity: '1', serials: 'SN1' },
      ]),
    ).toEqual({
      warehouseId: 'w',
      transactionDate: undefined,
      supplierId: null,
      referenceDocNo: 'PO-1',
      remarks: null,
      lines: [
        { productId: 'p1', toLocationId: 's', quantity: '2' },
        { productId: 'p3', toLocationId: 's', quantity: '1', serialNumbers: ['SN1'] },
      ],
    });
    // lot details: only what was entered is sent (the API fills the defaults)
    expect(
      buildStockInBody(header, [{ ...emptyInLine(), product: pcs, toLocationId: 's', quantity: '2', lotNo: ' L-1 ', brand: 'Acme', warrantyEnd: '2027-01-01' }]).lines,
    ).toEqual([{ productId: 'p1', toLocationId: 's', quantity: '2', lotNo: 'L-1', brand: 'Acme', warrantyEnd: '2027-01-01' }]);
    const out = buildStockOutBody({ warehouseId: 'w', transactionDate: '2026-12-10', requesterId: '', purpose: ' x ', referenceDocNo: '', remarks: '' }, [
      { ...emptyOutLine(), product: pcs, fromLocationId: 's', quantity: '1' },
      { ...emptyOutLine(), product: laptop, assetId: 'a', expectedReturnAt: '2027-01-01' },
    ]);
    expect(out).toMatchObject({ requesterId: undefined, purpose: 'x', lines: [{ fromLocationId: 's', quantity: '1' }, { assetId: 'a', expectedReturnAt: '2027-01-01' }] });
    expect(out.lines[0]).not.toHaveProperty('lotId');
    const chosen = buildStockOutBody({ warehouseId: 'w', transactionDate: '', requesterId: '', purpose: 'x', referenceDocNo: '', remarks: '' }, [
      { ...emptyOutLine(), product: pcs, fromLocationId: 's', quantity: '1', lotId: 'lot-1' },
    ]);
    expect(chosen.lines[0]).toEqual({ productId: 'p1', fromLocationId: 's', quantity: '1', lotId: 'lot-1' });
  });

  it('checks lot details on receipt lines', () => {
    const errors = validateInLines([
      { ...emptyInLine(), product: pcs, toLocationId: 's', quantity: '1', lotNo: 'A', warrantyStart: '2026-05-01', warrantyEnd: '2026-01-01' },
      { ...emptyInLine(), product: pcs, toLocationId: 's', quantity: '1', lotNo: 'a' },
      { ...emptyInLine(), product: laptop, toLocationId: 's', quantity: '1', serials: 'X', lotNo: 'A' },
    ]);
    expect(errors).toEqual({ 'lines.0.warrantyEnd': 'lot.warrantyOrder', 'lines.1.lotNo': 'lot.noRepeated' });
  });

  it('maps API errors to request lines', () => {
    expect(linesFromError('INSUFFICIENT_STOCK', { shortages: [{ lines: [2, 0] }, { lines: [3] }] })).toEqual([0, 2, 3]);
    expect(linesFromError('ASSET_NOT_AVAILABLE', { lines: [1], assetId: 'a' })).toEqual([1]);
    expect(linesFromError('DUPLICATE_SERIAL', { serials: [{ line: 4, serialNumber: 'x' }] })).toEqual([4]);
    expect(linesFromError('VALIDATION_ERROR', [{ field: 'lines.5.quantity' }, { field: 'purpose' }])).toEqual([5]);
    expect(linesFromError('INSUFFICIENT_LOT_STOCK', { shortages: [{ lines: [1], lotId: 'l' }] })).toEqual([1]);
    expect(linesFromError('FORBIDDEN', undefined)).toEqual([]);
  });
});
