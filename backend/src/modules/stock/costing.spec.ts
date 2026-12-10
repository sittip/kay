// File: backend/src/modules/stock/costing.spec.ts
import Decimal from 'decimal.js';
import { InsufficientStockError, issue, receive, simulate, ZERO_BALANCE, type Balance } from './costing';

const bal = (quantity: string, totalValue: string, avgCost: string): Balance => ({
  quantity: new Decimal(quantity),
  totalValue: new Decimal(totalValue),
  avgCost: new Decimal(avgCost),
});
const text = (b: Balance) => [b.quantity.toFixed(), b.totalValue.toFixed(), b.avgCost.toFixed()];

describe('moving average costing', () => {
  it('receives into an empty slot at the given cost', () => {
    const m = receive(ZERO_BALANCE, '10', '12.5');
    expect(m.valueChange.toFixed()).toBe('125');
    expect(text(m.after)).toEqual(['10', '125', '12.5']);
  });

  it('blends the average on a second receipt and rounds to 4 decimals', () => {
    const first = receive(ZERO_BALANCE, '3', '10').after;
    const m = receive(first, '7', '11.3333');
    // 30 + 79.3331 = 109.3331 / 10 = 10.93331 -> 10.9333
    expect(text(m.after)).toEqual(['10', '109.3331', '10.9333']);
  });

  it('issues at the average cost and keeps value and quantity consistent', () => {
    const m = issue(bal('3', '100', '33.3333'), '1');
    expect(m.unitCost.toFixed()).toBe('33.3333');
    expect(m.valueChange.toFixed()).toBe('-33.3333');
    expect(text(m.after)).toEqual(['2', '66.6667', '33.3334']);
  });

  it('issuing everything removes the whole remaining value (no rounding residue)', () => {
    const m = issue(bal('3', '100', '33.3333'), '3');
    expect(m.valueChange.toFixed()).toBe('-100');
    expect(text(m.after)).toEqual(['0', '0', '0']);
  });

  it('refuses to go negative', () => {
    expect(() => issue(bal('2', '20', '10'), '2.0001')).toThrow(InsufficientStockError);
    expect(() => issue(ZERO_BALANCE, '1')).toThrow(InsufficientStockError);
    expect(() => receive(ZERO_BALANCE, '0', '1')).toThrow(RangeError);
    expect(() => receive(ZERO_BALANCE, '1', '-1')).toThrow(RangeError);
  });

  it('rounds half away from zero like PostgreSQL', () => {
    // 3 x 0.00005 = 0.00015 -> 0.0002
    expect(receive(ZERO_BALANCE, '3', '0.00005').valueChange.toFixed()).toBe('0.0002');
  });

  it('simulates a document whose lines hit the same balance and reports the first shortfall', () => {
    const start = new Map([['p:l', bal('10', '100', '10')]]);
    const ok = simulate(start, [
      { key: 'p:l', direction: 'OUT', quantity: '4' },
      { key: 'p:l', direction: 'OUT', quantity: '6' },
    ]);
    expect(ok.shortfall).toBeUndefined();
    expect(ok.totalQuantity.toFixed()).toBe('10');
    expect(ok.totalValue.toFixed()).toBe('100');

    const short = simulate(start, [
      { key: 'p:l', direction: 'OUT', quantity: '6' },
      { key: 'p:l', direction: 'OUT', quantity: '6' },
    ]);
    expect(short.shortfall).toMatchObject({ index: 1 });
    expect(short.shortfall!.available.toFixed()).toBe('4');

    const mixed = simulate(new Map(), [
      { key: 'a', direction: 'IN', quantity: '2', unitCost: '5' },
      { key: 'b', direction: 'IN', quantity: '1.5', unitCost: '2' },
    ]);
    expect([mixed.totalQuantity.toFixed(), mixed.totalValue.toFixed()]).toEqual(['3.5', '13']);
  });
});
