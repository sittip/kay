import Decimal from 'decimal.js';
import { AppException } from '../../common/errors/app-exception';
import { Balance, toBalance } from './costing';
import { balanceKey, EngineLine, planDocument, touchedKeys } from './stock-engine.service';

const WH_A = 'wh-a';
const WH_B = 'wh-b';
const P = 'product-1';
const Q = 'product-2';

const bal = (quantity: string, totalValue: string): Balance =>
  toBalance({ quantity, total_value: totalValue, avg_cost: new Decimal(totalValue).div(quantity).toFixed() });

const balances = (entries: [string, string, Balance][]) => new Map(entries.map(([p, l, b]) => [balanceKey(p, l), b]));

let seq = 0;
const line = (l: Omit<EngineLine, 'requestIndex'> & { lineNo?: number }): EngineLine & { lineNo: number } => {
  seq += 1;
  return { requestIndex: (l.lineNo ?? seq) - 1, lineNo: l.lineNo ?? seq, ...l };
};

const insufficient = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppException);
    const e = err as AppException;
    expect(e.code).toBe('INSUFFICIENT_STOCK');
    return e.details as { shortages: { lines: number[]; productId: string; locationId: string; available: string; requested: string }[] };
  }
  throw new Error('expected INSUFFICIENT_STOCK');
};

describe('planDocument', () => {
  beforeEach(() => {
    seq = 0;
  });

  it('costs a receipt line at its unit cost', () => {
    const plan = planDocument([line({ productId: P, quantity: '4', unitCost: '12.5', to: { warehouseId: WH_A, locationId: 's1' } })], new Map());
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ direction: 'IN' });
    expect(plan.rows[0].valueChange.toFixed()).toBe('50');
    expect(plan.totalQuantity.toFixed()).toBe('4');
    expect(plan.totalValue.toFixed()).toBe('50');
  });

  it('costs an issue at the moving average and refuses to go below zero', () => {
    const start = balances([[P, 's1', bal('10', '125')]]);
    const plan = planDocument([line({ productId: P, quantity: '4', from: { warehouseId: WH_A, locationId: 's1' } })], start);
    expect(plan.rows[0].valueChange.toFixed()).toBe('-50');
    expect(plan.lineUnitCost.get(1)!.toFixed()).toBe('12.5');
    expect(plan.totalValue.toFixed()).toBe('50');

    const details = insufficient(() =>
      planDocument([line({ productId: P, quantity: '11', from: { warehouseId: WH_A, locationId: 's1' }, lineNo: 3 })], start),
    );
    expect(details.shortages).toEqual([{ lines: [2], productId: P, locationId: 's1', available: '10', requested: '11' }]);
  });

  it('carries the source cost to the destination of a transfer line, OUT before IN', () => {
    const start = balances([
      [P, 's1', bal('10', '100')],
      [P, 'd1', bal('10', '300')],
    ]);
    const plan = planDocument(
      [line({ productId: P, quantity: '5', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_B, locationId: 'd1' } })],
      start,
    );
    // Sorted by location: d1 (IN, destination warehouse) before s1 (OUT, source warehouse).
    expect(plan.rows.map((r) => [r.direction, r.side.warehouseId])).toEqual([
      ['IN', WH_B],
      ['OUT', WH_A],
    ]);
    const out = plan.rows.find((r) => r.direction === 'OUT')!;
    const inn = plan.rows.find((r) => r.direction === 'IN')!;
    expect(out.valueChange.toFixed()).toBe('-50');
    expect(inn.unitCost.toFixed()).toBe('10');
    expect(inn.valueChange.toFixed()).toBe('50');
    // Document value counts the line once, at the value that left the source.
    expect(plan.totalValue.toFixed()).toBe('50');
    expect(plan.totalQuantity.toFixed()).toBe('5');
  });

  it('gives the same transfer costs whatever the ledger posting order', () => {
    // Line 1's destination sorts before its source; line 2 moves out of the same source after line 1.
    const start = balances([[P, 'z-source', bal('10', '100')]]);
    const plan = planDocument(
      [
        line({ productId: P, quantity: '3', from: { warehouseId: WH_A, locationId: 'z-source' }, to: { warehouseId: WH_B, locationId: 'a-dest' } }),
        line({ productId: P, quantity: '2', from: { warehouseId: WH_A, locationId: 'z-source' }, to: { warehouseId: WH_B, locationId: 'b-dest' } }),
      ],
      start,
    );
    expect(plan.rows.map((r) => `${r.direction}:${r.side.locationId}`)).toEqual(['IN:a-dest', 'IN:b-dest', 'OUT:z-source', 'OUT:z-source']);
    for (const row of plan.rows) expect(row.unitCost.toFixed()).toBe('10');
    expect(plan.totalValue.toFixed()).toBe('50');
  });

  it('refuses a transfer document whose source is also a destination', () => {
    expect(() =>
      planDocument(
        [
          line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_A, locationId: 's2' } }),
          line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's2' }, to: { warehouseId: WH_A, locationId: 's3' } }),
        ],
        balances([
          [P, 's1', bal('5', '5')],
          [P, 's2', bal('5', '5')],
        ]),
      ),
    ).toThrow(/both a source and a destination/);
  });

  it('allows the same slot for different products in one transfer', () => {
    const plan = planDocument(
      [
        line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_A, locationId: 's2' } }),
        line({ productId: Q, quantity: '1', from: { warehouseId: WH_A, locationId: 's2' }, to: { warehouseId: WH_A, locationId: 's1' } }),
      ],
      balances([
        [P, 's1', bal('1', '7')],
        [Q, 's2', bal('1', '9')],
      ]),
    );
    expect(plan.totalValue.toFixed()).toBe('16');
  });

  it('reports a transfer shortage against the source before anything is posted', () => {
    const details = insufficient(() =>
      planDocument(
        [line({ productId: P, quantity: '3', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_B, locationId: 'd1' } })],
        balances([[P, 's1', bal('2', '20')]]),
      ),
    );
    expect(details.shortages[0]).toMatchObject({ locationId: 's1', available: '2', requested: '3' });
  });

  it('lets an adjustment-style document take out of and put into the same balance', () => {
    // Count adjustment: one line found 2 more at the moving average, another wrote 5 off.
    const start = balances([[P, 's1', bal('10', '100')]]);
    const plan = planDocument(
      [
        line({ productId: P, quantity: '5', from: { warehouseId: WH_A, locationId: 's1' } }),
        line({ productId: P, quantity: '2', unitCost: '10', to: { warehouseId: WH_A, locationId: 's1' } }),
      ],
      start,
    );
    expect(plan.rows.map((r) => [r.lineNo, r.direction])).toEqual([
      [1, 'OUT'],
      [2, 'IN'],
    ]);
    expect(plan.totalQuantity.toFixed()).toBe('7');
    expect(plan.totalValue.toFixed()).toBe('70');
  });

  it('posts rows in (product, location, line, OUT before IN) order', () => {
    const plan = planDocument(
      [
        line({ productId: Q, quantity: '1', unitCost: '1', to: { warehouseId: WH_A, locationId: 's1' } }),
        line({ productId: P, quantity: '1', unitCost: '1', to: { warehouseId: WH_A, locationId: 's2' } }),
        line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's1' } }),
      ],
      balances([[P, 's1', bal('1', '1')]]),
    );
    expect(plan.rows.map((r) => `${r.productId}:${r.side.locationId}:${r.lineNo}`)).toEqual([`${P}:s1:3`, `${P}:s2:2`, `${Q}:s1:1`]);
  });

  it('refuses a line that moves nothing', () => {
    expect(() => planDocument([line({ productId: P, quantity: '1' })], new Map())).toThrow(/moves nothing/);
  });
});

describe('touchedKeys', () => {
  it('lists both sides of every line', () => {
    const keys = touchedKeys([
      { requestIndex: 0, productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_B, locationId: 'd1' } },
      { requestIndex: 1, productId: Q, quantity: '1', to: { warehouseId: WH_A, locationId: 's2' } },
    ]);
    expect(keys).toEqual([
      { productId: P, locationId: 's1' },
      { productId: P, locationId: 'd1' },
      { productId: Q, locationId: 's2' },
    ]);
  });
});
