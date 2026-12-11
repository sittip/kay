import { AppException } from '../../common/errors/app-exception';
import { Balance, toBalance } from './balances';
import { balanceKey, EngineLine, planDocument, touchedKeys } from './stock-engine.service';

const WH_A = 'wh-a';
const WH_B = 'wh-b';
const P = 'product-1';
const Q = 'product-2';

const bal = (quantity: string): Balance => toBalance({ quantity });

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

  it('adds a receipt line to the balance', () => {
    const plan = planDocument([line({ productId: P, quantity: '4', to: { warehouseId: WH_A, locationId: 's1' } })], new Map());
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ direction: 'IN' });
    expect(plan.rows[0].balanceAfter.toFixed()).toBe('4');
    expect(plan.totalQuantity.toFixed()).toBe('4');
  });

  it('takes an issue off the balance and refuses to go below zero', () => {
    const start = balances([[P, 's1', bal('10')]]);
    const plan = planDocument([line({ productId: P, quantity: '4', from: { warehouseId: WH_A, locationId: 's1' } })], start);
    expect(plan.rows[0].balanceAfter.toFixed()).toBe('6');
    expect(plan.totalQuantity.toFixed()).toBe('4');

    const details = insufficient(() =>
      planDocument([line({ productId: P, quantity: '11', from: { warehouseId: WH_A, locationId: 's1' }, lineNo: 3 })], start),
    );
    expect(details.shortages).toEqual([{ lines: [2], productId: P, locationId: 's1', available: '10', requested: '11' }]);
  });

  it('moves a transfer line out of the source and into the destination', () => {
    const start = balances([
      [P, 's1', bal('10')],
      [P, 'd1', bal('10')],
    ]);
    const plan = planDocument(
      [line({ productId: P, quantity: '5', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_B, locationId: 'd1' } })],
      start,
    );
    // Sorted by location: d1 (IN, destination warehouse) before s1 (OUT, source warehouse).
    expect(plan.rows.map((r) => [r.direction, r.side.warehouseId, r.balanceAfter.toFixed()])).toEqual([
      ['IN', WH_B, '15'],
      ['OUT', WH_A, '5'],
    ]);
    // The document quantity counts the line once.
    expect(plan.totalQuantity.toFixed()).toBe('5');
  });

  it('tracks the running balance across lines of the same source', () => {
    // Line 1's destination sorts before its source; line 2 moves out of the same source after line 1.
    const start = balances([[P, 'z-source', bal('10')]]);
    const plan = planDocument(
      [
        line({ productId: P, quantity: '3', from: { warehouseId: WH_A, locationId: 'z-source' }, to: { warehouseId: WH_B, locationId: 'a-dest' } }),
        line({ productId: P, quantity: '2', from: { warehouseId: WH_A, locationId: 'z-source' }, to: { warehouseId: WH_B, locationId: 'b-dest' } }),
      ],
      start,
    );
    expect(plan.rows.map((r) => `${r.direction}:${r.side.locationId}:${r.balanceAfter.toFixed()}`)).toEqual([
      'IN:a-dest:3',
      'IN:b-dest:2',
      'OUT:z-source:7',
      'OUT:z-source:5',
    ]);
    expect(plan.totalQuantity.toFixed()).toBe('5');
  });

  it('refuses a transfer document whose source is also a destination', () => {
    expect(() =>
      planDocument(
        [
          line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_A, locationId: 's2' } }),
          line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's2' }, to: { warehouseId: WH_A, locationId: 's3' } }),
        ],
        balances([
          [P, 's1', bal('5')],
          [P, 's2', bal('5')],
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
        [P, 's1', bal('1')],
        [Q, 's2', bal('1')],
      ]),
    );
    expect(plan.totalQuantity.toFixed()).toBe('2');
  });

  it('reports a transfer shortage against the source before anything is posted', () => {
    const details = insufficient(() =>
      planDocument(
        [line({ productId: P, quantity: '3', from: { warehouseId: WH_A, locationId: 's1' }, to: { warehouseId: WH_B, locationId: 'd1' } })],
        balances([[P, 's1', bal('2')]]),
      ),
    );
    expect(details.shortages[0]).toMatchObject({ locationId: 's1', available: '2', requested: '3' });
  });

  it('lets an adjustment-style document take out of and put into the same balance', () => {
    // Count adjustment: one line wrote 5 off, another found 2 more.
    const start = balances([[P, 's1', bal('10')]]);
    const plan = planDocument(
      [
        line({ productId: P, quantity: '5', from: { warehouseId: WH_A, locationId: 's1' } }),
        line({ productId: P, quantity: '2', to: { warehouseId: WH_A, locationId: 's1' } }),
      ],
      start,
    );
    expect(plan.rows.map((r) => [r.lineNo, r.direction, r.balanceAfter.toFixed()])).toEqual([
      [1, 'OUT', '5'],
      [2, 'IN', '7'],
    ]);
    expect(plan.totalQuantity.toFixed()).toBe('7');
  });

  it('posts rows in (product, location, line, OUT before IN) order', () => {
    const plan = planDocument(
      [
        line({ productId: Q, quantity: '1', to: { warehouseId: WH_A, locationId: 's1' } }),
        line({ productId: P, quantity: '1', to: { warehouseId: WH_A, locationId: 's2' } }),
        line({ productId: P, quantity: '1', from: { warehouseId: WH_A, locationId: 's1' } }),
      ],
      balances([[P, 's1', bal('1')]]),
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
