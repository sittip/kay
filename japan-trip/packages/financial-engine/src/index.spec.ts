import { describe, expect, it } from 'vitest';
import { allocate, budgetLine, convert, convertBack, invertRate, netBalance, refundExpense, settlementValue, shoppingItem, splitExpense, suggestTransfers, sum, type SplitInput } from './index.js';

const split = (method: 'EQUAL' | 'CUSTOM' | 'PERCENTAGE' | 'INDIVIDUAL', amount: string, participants: SplitInput[], baseAmount = convert(amount, '0.2178', 'THB')) =>
  splitExpense({ method, amount, currency: 'JPY', baseAmount, baseCurrency: 'THB', participants });
const m = (...ids: string[]) => ids.map((memberId) => ({ memberId }));

describe('currency conversion', () => {
  it('converts JPY to THB and back with decimal arithmetic', () => {
    expect(convert('12345', '0.2178', 'THB')).toBe('2688.74');
    expect(convertBack('2688.74', '0.2178', 'JPY')).toBe('12345');
    expect(convert('1.005', '1', 'THB')).toBe('1.01'); // 1.00 with binary floats
    expect(invertRate('0.25')).toBe('4');
  });
});

describe('allocation', () => {
  it('hands left-over units to the largest remainder, ties to the first', () => {
    expect(allocate('1000', [1, 1, 1], 'JPY')).toEqual(['334', '333', '333']);
    expect(allocate('100', [1, 1, 1], 'THB')).toEqual(['33.34', '33.33', '33.33']);
    expect(allocate('-1000', [1, 1, 1], 'JPY')).toEqual(['-334', '-333', '-333']);
  });
  it('always adds up', () => {
    for (let n = 1; n <= 9; n++)
      for (let total = 1; total < 400; total += 7) {
        const parts = allocate(total, Array.from({ length: n }, (_, i) => (i * 37) % 11 + 1), 'JPY');
        expect(sum(parts)).toBe(String(total));
        expect(parts.every((p) => Number.isInteger(Number(p)) && Number(p) >= 0)).toBe(true);
      }
  });
});

describe('splits', () => {
  it('equal: shares add up in both currencies and ignore input order', () => {
    const a = split('EQUAL', '1000', m('c', 'a', 'b'));
    expect(a).toEqual(split('EQUAL', '1000', m('a', 'b', 'c')));
    expect(a.map((s) => s.amount)).toEqual(['334', '333', '333']);
    expect(sum(a.map((s) => s.baseAmount))).toBe('217.8');
  });
  it('custom: must equal the expense', () => {
    expect(split('CUSTOM', '1000', [{ memberId: 'a', amount: '700' }, { memberId: 'b', amount: '300' }]).map((s) => s.amount)).toEqual(['700', '300']);
    expect(() => split('CUSTOM', '1000', [{ memberId: 'a', amount: '700' }, { memberId: 'b', amount: '299' }])).toThrow(/999/);
    expect(() => split('CUSTOM', '1000', [{ memberId: 'a', amount: '999.5' }, { memberId: 'b', amount: '0.5' }])).toThrow(/decimals/);
  });
  it('percentage: must be exactly 100', () => {
    const p = (...v: string[]) => v.map((percentage, i) => ({ memberId: String(i), percentage }));
    expect(split('PERCENTAGE', '1001', p('33.33', '33.33', '33.34')).map((s) => s.amount)).toEqual(['334', '333', '334']);
    expect(() => split('PERCENTAGE', '1000', p('50', '49.99'))).toThrow(/99.99/);
    expect(() => split('PERCENTAGE', '1000', p('100', '0'))).toThrow();
  });
  it('individual: exactly one person; nobody twice', () => {
    expect(split('INDIVIDUAL', '500', m('a'))).toHaveLength(1);
    expect(() => split('INDIVIDUAL', '500', m('a', 'b'))).toThrow();
    expect(() => split('EQUAL', '500', m('a', 'a'))).toThrow(/twice/);
  });
});

describe('refunds', () => {
  it('partial refunds followed by the rest net to exactly zero for everyone', () => {
    const original = split('EQUAL', '1000', m('a', 'b', 'c'));
    let remaining = original.map((s) => ({ ...s }));
    for (const amount of ['100', '333', '567']) {
      const r = refundExpense({ amount, currency: 'JPY', rate: '0.2178', baseCurrency: 'THB', remaining });
      expect(sum(r.splits.map((s) => s.amount))).toBe(`-${amount}`);
      expect(sum(r.splits.map((s) => s.baseAmount))).toBe(sum([r.baseAmount]));
      remaining = remaining.map((s, i) => ({ ...s, amount: sum([s.amount, r.splits[i]!.amount]), baseAmount: sum([s.baseAmount, r.splits[i]!.baseAmount]) }));
      expect(remaining.every((s) => Number(s.amount) >= 0)).toBe(true);
    }
    expect(remaining.every((s) => Number(s.amount) === 0 && Number(s.baseAmount) === 0)).toBe(true);
  });
  it('cannot exceed what is left', () => {
    expect(() => refundExpense({ amount: '501', currency: 'JPY', rate: '1', baseCurrency: 'JPY', remaining: [{ memberId: 'a', amount: '500', baseAmount: '500' }] })).toThrow(/500/);
  });
});

describe('settlement', () => {
  const settle = (nets: Record<string, string>) => suggestTransfers(Object.entries(nets).map(([memberId, net]) => ({ memberId, net })), 'THB');
  const cleared = (nets: Record<string, string>) => {
    const left = new Map(Object.entries(nets).map(([k, v]) => [k, Number(v)]));
    for (const t of settle(nets)) {
      left.set(t.fromMemberId, left.get(t.fromMemberId)! + Number(t.amount));
      left.set(t.toMemberId, left.get(t.toMemberId)! - Number(t.amount));
    }
    return [...left.values()].every((v) => Math.abs(v) < 1e-6);
  };
  it('net balance', () => expect(netBalance({ paid: 300, share: 100, settledOut: 0, settledIn: 50 })).toBe('150'));
  it('two debtors, one creditor', () => {
    expect(settle({ a: '200', b: '-100', c: '-100' })).toEqual([
      { fromMemberId: 'b', toMemberId: 'a', amount: '100.00' },
      { fromMemberId: 'c', toMemberId: 'a', amount: '100.00' },
    ]);
    expect(settle({ a: '0' })).toEqual([]);
  });
  it('finds the minimum where matching largest with largest does not', () => {
    // {a:6,d:-6} is hidden from greedy because e owes more: greedy needs 4 payments, the optimum is 3.
    const nets = { a: '6', b: '4', c: '3', d: '-6', e: '-7' };
    expect(settle(nets)).toHaveLength(3);
    expect(cleared(nets)).toBe(true);
  });
  it('still settles everybody above the exact limit', () => {
    const nets: Record<string, string> = {};
    for (let i = 0; i < 14; i++) nets[`m${i}`] = String((i % 2 ? -1 : 1) * (10 + Math.floor(i / 2) * 3));
    expect(settle(nets).length).toBeLessThanOrEqual(13);
    expect(cleared(nets)).toBe(true);
  });
  it('rejects overpayment but absorbs sub-yen differences', () => {
    const v = (amount: string, currency: 'JPY' | 'THB') => settlementValue({ amount, currency, rate: currency === 'THB' ? '1' : '0.22', baseCurrency: 'THB', owed: '333.33' });
    expect(v('100', 'THB')).toBe('100.00');
    expect(() => v('333.34', 'THB')).toThrow(/333.33/);
    expect(v('1515', 'JPY')).toBe('333.33');
    expect(v('1516', 'JPY')).toBe('333.33');
    expect(() => v('1517', 'JPY')).toThrow();
  });
});

describe('budget', () => {
  it('remaining and utilization', () => {
    expect(budgetLine('2000', '500', 'THB')).toEqual({ planned: '2000.00', actual: '500.00', remaining: '1500.00', utilization: '25.0' });
    expect(budgetLine('100', '150', 'THB')).toMatchObject({ remaining: '-50.00', utilization: '150.0' });
    expect(budgetLine('0', '10', 'THB').utilization).toBeNull();
  });
});

describe('shopping', () => {
  const item = { quantity: 2, unitPrice: '1100', discountType: 'NONE', discountValue: '0', taxRate: '10', priceIncludesTax: true, taxFree: false, currency: 'JPY' } as const;
  it('tax included', () => expect(shoppingItem(item)).toEqual({ productTotal: '2200', discountTotal: '0', taxAmount: '200', finalPrice: '2200' }));
  it('tax-free removes the tax', () => expect(shoppingItem({ ...item, taxFree: true })).toMatchObject({ taxAmount: '0', finalPrice: '2000' }));
  it('tax excluded, discount and rounding down', () =>
    expect(shoppingItem({ ...item, quantity: 1, unitPrice: '999', priceIncludesTax: false, discountType: 'PERCENT', discountValue: '10' })).toEqual({ productTotal: '999', discountTotal: '100', taxAmount: '89', finalPrice: '988' }));
  it('discount cannot exceed the price', () => expect(() => shoppingItem({ ...item, discountType: 'AMOUNT', discountValue: '2201' })).toThrow());
});
