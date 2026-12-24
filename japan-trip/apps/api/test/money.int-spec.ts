import { CURRENCIES } from '@jtrip/shared-types';
import { randomUUID } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Harness, type Person, type TripFixture } from './harness.js';

let h: Harness;
let ann: Person, bob: Person, cat: Person;
let t: TripFixture;

beforeAll(async () => {
  h = await Harness.start();
  [ann, bob, cat] = (await Promise.all(['Ann', 'Bob', 'Cat'].map((n) => h.person(n)))) as [Person, Person, Person];
});
beforeEach(async () => {
  h.market = { rate: 0.21 };
  t = await h.trip(ann, [[bob, 'EDITOR'], [cat, 'EDITOR']]);
});
afterAll(() => h.stop());

const add = (p: Person, over: Record<string, unknown> = {}, people = [ann, bob, cat], payer = p) => h.call(p, 'post', `/trips/${t.id}/expenses`, t.expense(payer, people, over));
const nets = async () => {
  const s = await h.call(ann, 'get', `/trips/${t.id}/settlements`);
  return { s, net: Object.fromEntries(s.balances.map((b: { displayName: string; net: string }) => [b.displayName, b.net])) as Record<string, string> };
};
const amounts = (e: { splits: { amount: string }[] }) => e.splits.map((s) => Number(s.amount)).sort((a, b) => a - b);

describe('expenses and splits', () => {
  it('computes conversion and shares on the server and ignores client results', async () => {
    const e = await add(ann, { baseAmount: '1', splits: [], thbEquivalent: '1' });
    expect(e).toMatchObject({ amount: '1000.00', exchangeRate: '0.25000000', rateSource: 'TRIP', baseAmount: '250.00', localAmount: '1000.00', version: 1 });
    expect(amounts(e)).toEqual([333, 333, 334]);
    expect(e.splits.reduce((a: number, s: { baseAmount: string }) => a + Math.round(Number(s.baseAmount) * 100), 0)).toBe(25000);
  });
  it('custom, percentage and individual splits', async () => {
    const part = (p: Person, x: object) => ({ memberId: t.m(p), ...x });
    expect(amounts(await add(ann, { splitMethod: 'CUSTOM', participants: [part(ann, { amount: '700' }), part(bob, { amount: '300' })] }))).toEqual([300, 700]);
    expect((await h.call(ann, 'post', `/trips/${t.id}/expenses`, t.expense(ann, [], { splitMethod: 'CUSTOM', participants: [part(ann, { amount: '700' }), part(bob, { amount: '299' })] }), 422)).code).toBe('CUSTOM_TOTAL');
    expect(amounts(await add(ann, { splitMethod: 'PERCENTAGE', participants: [part(ann, { percentage: '33.33' }), part(bob, { percentage: '66.67' })] }))).toEqual([333, 667]);
    expect((await h.call(ann, 'post', `/trips/${t.id}/expenses`, t.expense(ann, [], { splitMethod: 'PERCENTAGE', participants: [part(ann, { percentage: '50' }), part(bob, { percentage: '49' })] }), 422)).code).toBe('PERCENTAGE_TOTAL');
    // Ann pays for something that is entirely Bob's; Cat is excluded.
    const e = await add(ann, { splitMethod: 'INDIVIDUAL' }, [bob]);
    expect(e.splits).toMatchObject([{ memberId: t.m(bob), amount: '1000.00' }]);
  });
  it('the database itself refuses shares that do not add up', async () => {
    const e = await add(ann);
    await expect(h.sql.query('UPDATE jtrip.expense_splits SET amount = amount + 1 WHERE expense_id = $1', [e.id])).rejects.toThrow(/do not add up/);
  });
  it('rolls the whole expense back when a part fails', async () => {
    const w = await h.call(ann, 'post', `/trips/${t.id}/wallets`, { name: 'Yen', currency: 'JPY', initialBalance: '500', date: '2026-04-01' });
    expect((await h.call(ann, 'post', `/trips/${t.id}/expenses`, t.expense(ann, [ann, bob], { paymentMethodId: t.pay('CASH'), walletId: w.id }), 422)).code).toBe('INSUFFICIENT_CASH');
    expect((await h.call(ann, 'get', `/trips/${t.id}/expenses`)).total).toBe(0);
  });
  it('a retry with the same request id creates one expense', async () => {
    const clientRequestId = randomUUID();
    const all = await Promise.all([1, 2, 3].map(() => add(ann, { clientRequestId })));
    expect(new Set(all.map((e) => e.id)).size).toBe(1);
    expect((await h.call(ann, 'get', `/trips/${t.id}/expenses`)).total).toBe(1);
  });
  it('concurrent edits: one wins, the other gets 409 and nothing is mixed', async () => {
    const e = await add(ann);
    const edit = (name: string, amount: string) => h.http().patch(`/api/expenses/${e.id}`).set('Authorization', `Bearer ${ann.token}`).send({ ...t.expense(ann, [ann, bob], { name, amount }), version: 1 });
    const r = await Promise.all([edit('A', '2000'), edit('B', '3000')]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    const now = await h.call(ann, 'get', `/expenses/${e.id}`);
    expect(now.version).toBe(2);
    expect(Number(now.amount)).toBe(now.name === 'A' ? 2000 : 3000);
    expect(amounts(now).reduce((a, b) => a + b)).toBe(Number(now.amount));
  });
  it('void and delete stop counting; void stays in the history', async () => {
    const a = await add(ann);
    const b = await add(ann);
    await h.call(ann, 'post', `/expenses/${a.id}/void`, { reason: 'Wrong amount' });
    await h.call(ann, 'delete', `/expenses/${b.id}`);
    const list = await h.call(ann, 'get', `/trips/${t.id}/expenses`);
    expect(list.items).toMatchObject([{ id: a.id, status: 'VOIDED', voidReason: 'Wrong amount' }]);
    expect((await nets()).net).toEqual({ Ann: '0.00', Bob: '0.00', Cat: '0.00' });
    await h.call(ann, 'patch', `/expenses/${a.id}`, { ...t.expense(ann, [ann]), version: 2 }, 422);
  });
  it('search, filter, sort and paging', async () => {
    await add(ann, { name: '100% Matcha', amount: '500' });
    await add(bob, { name: 'Hotel ホテル', amount: '9000', categoryId: t.cat('ACCOMMODATION'), expenseDate: '2026-04-05' });
    const names = async (q: string) => (await h.call(ann, 'get', `/trips/${t.id}/expenses?${q}`)).items.map((i: { name: string }) => i.name);
    expect(await names('search=100%25')).toEqual(['100% Matcha']);
    expect(await names('search=%25')).toEqual(['100% Matcha']);
    expect(await names(`search=${encodeURIComponent('ホテル')}`)).toEqual(['Hotel ホテル']);
    expect(await names('sort=amount&order=asc')).toEqual(['100% Matcha', 'Hotel ホテル']);
    expect(await names(`memberId=${t.m(bob)}&from=2026-04-05&to=2026-04-05&categoryId=${t.cat('ACCOMMODATION')}`)).toEqual(['Hotel ホテル']);
    expect(await names('pageSize=1&page=2')).toEqual(['100% Matcha']);
    await h.call(ann, 'get', `/trips/${t.id}/expenses?sort=evil`, undefined, 400);
  });
});

describe('refunds', () => {
  it('partial then full refund brings every balance back to zero', async () => {
    const e = await add(ann);
    const r = await h.call(ann, 'post', `/expenses/${e.id}/refund`, { amount: '400', expenseDate: '2026-04-03' });
    expect(r).toMatchObject({ kind: 'REFUND', amount: '-400.00', baseAmount: '-100.00', refundOfId: e.id });
    expect((await h.call(ann, 'post', `/expenses/${e.id}/refund`, { amount: '601', expenseDate: '2026-04-03' }, 422)).code).toBe('REFUND_EXCEEDS_EXPENSE');
    await h.call(ann, 'patch', `/expenses/${e.id}`, { ...t.expense(ann, [ann]), version: 1 }, 422);
    await h.call(ann, 'delete', `/expenses/${e.id}`, undefined, 422);
    await h.call(ann, 'post', `/expenses/${e.id}/refund`, { amount: '600', expenseDate: '2026-04-03' });
    expect((await nets()).net).toEqual({ Ann: '0.00', Bob: '0.00', Cat: '0.00' });
    expect((await h.call(ann, 'get', `/trips/${t.id}/dashboard`)).cards.totalExpenses).toBe('0.00');
  });
  it('concurrent refunds cannot exceed the expense', async () => {
    const e = await add(ann);
    const r = await Promise.all([1, 2, 3].map(() => h.http().post(`/api/expenses/${e.id}/refund`).set('Authorization', `Bearer ${ann.token}`).send({ amount: '600', expenseDate: '2026-04-03' })));
    expect(r.map((x) => x.status).sort()).toEqual([201, 422, 422]);
  });
});

describe('exchange rates', () => {
  it('saved expenses never change when the trip rate changes, not even when they are edited', async () => {
    const e = await add(ann);
    await h.call(ann, 'put', `/trips/${t.id}/exchange-rate`, { rate: '0.3', locked: false });
    expect((await h.call(ann, 'get', `/expenses/${e.id}`)).baseAmount).toBe('250.00');
    const edited = await h.call(ann, 'patch', `/expenses/${e.id}`, { ...t.expense(ann, [ann], { name: 'Soba' }), version: 1 });
    expect(edited).toMatchObject({ exchangeRate: '0.25000000', baseAmount: '250.00' });
    expect((await add(ann)).baseAmount).toBe('300.00');
    const repriced = await h.call(ann, 'patch', `/expenses/${e.id}`, { ...t.expense(ann, [ann], { exchangeRate: '0.4' }), version: 2 });
    expect(repriced).toMatchObject({ baseAmount: '400.00', rateSource: 'MANUAL' });
  });
  it('a locked rate cannot be changed or overridden until it is unlocked', async () => {
    await h.call(ann, 'put', `/trips/${t.id}/exchange-rate`, { locked: true });
    await h.call(ann, 'put', `/trips/${t.id}/exchange-rate`, { rate: '0.3', locked: true }, 403);
    expect((await h.call(ann, 'post', `/trips/${t.id}/expenses`, t.expense(ann, [ann], { exchangeRate: '0.3' }), 422)).code).toBe('RATE_LOCKED');
    expect((await add(ann)).rateSource).toBe('TRIP');
    await h.call(ann, 'put', `/trips/${t.id}/exchange-rate`, { locked: false });
    await h.call(ann, 'put', `/trips/${t.id}/exchange-rate`, { rate: '0.3', locked: false });
  });
  it('uses the market rate of the day, stores it, and asks for a manual rate when there is none', async () => {
    const trip = await h.call(ann, 'post', '/trips', { name: 'Osaka', destination: 'Osaka', startDate: '2026-04-01', endDate: '2026-04-03' });
    const me = (await h.call(ann, 'get', `/trips/${trip.id}/members`))[0].id;
    const body = { ...t.expense(ann, []), paidBy: me, participants: [{ memberId: me }], currency: 'JPY' };
    h.market = { rate: 0.2222, date: '2026-04-02' };
    const calls = h.marketCalls;
    expect(await h.call(ann, 'post', `/trips/${trip.id}/expenses`, body)).toMatchObject({ rateSource: 'API', baseAmount: '222.20' });
    h.market = null;
    expect((await h.call(ann, 'post', `/trips/${trip.id}/expenses`, body)).baseAmount).toBe('222.20');
    expect(h.marketCalls).toBe(calls + 1);
    expect((await h.call(ann, 'post', `/trips/${trip.id}/expenses`, { ...body, currency: 'EUR', expenseDate: '2026-03-01' }, 422)).code).toBe('RATE_UNAVAILABLE');
    expect((await h.call(ann, 'post', `/trips/${trip.id}/expenses`, { ...body, currency: 'EUR', expenseDate: '2026-03-01', exchangeRate: '38.5' })).baseAmount).toBe('38500.00');
    // THB expense: JPY = THB / rate
    expect((await h.call(ann, 'post', `/trips/${trip.id}/expenses`, { ...body, currency: 'THB', amount: '222.20' })).localAmount).toBe('1000.00');
  });
  it('currencies are fixed once the trip holds money', async () => {
    await add(bob, { type: 'PERSONAL' });
    expect((await h.call(ann, 'patch', `/trips/${t.id}`, { baseCurrency: 'USD' }, 422)).code).toBe('CURRENCY_IN_USE');
  });
  it('the currency table matches the shared constants', async () => {
    const { rows } = await h.sql.query('SELECT code, name, symbol, minor_units AS "minorUnits" FROM jtrip.currencies');
    expect(Object.fromEntries(rows.map(({ code, ...r }) => [code, r]))).toEqual(CURRENCIES);
  });
});

describe('settlement', () => {
  const pay = (p: Person, from: Person, to: Person, amount: string, status = 201, over = {}) => h.call(p, 'post', `/trips/${t.id}/settlements`, { fromMemberId: t.m(from), toMemberId: t.m(to), amount, currency: 'THB', settledOn: '2026-04-08', ...over }, status);

  it('net balances, minimal suggestions, partial and full repayment', async () => {
    await add(ann, { amount: '3000' }); // 750 THB, 250 each
    await add(bob, { amount: '1200' }); // 300 THB, 100 each
    const { s, net } = await nets();
    expect(net).toEqual({ Ann: '400.00', Bob: '-50.00', Cat: '-350.00' });
    expect(s.outstanding).toBe('400.00');
    expect(s.suggestions).toEqual([{ fromMemberId: t.m(cat), toMemberId: t.m(ann), amount: '350.00' }, { fromMemberId: t.m(bob), toMemberId: t.m(ann), amount: '50.00' }]);
    const before = (await h.call(ann, 'get', `/trips/${t.id}/dashboard`)).cards;
    expect((await pay(cat, cat, ann, '350.01', 422)).code).toBe('EXCEEDS_BALANCE');
    expect((await pay(cat, ann, cat, '10', 422)).code).toBe('NOTHING_OWED');
    // The payer's record waits; the receiver confirms.
    const partial = await pay(cat, cat, ann, '100');
    expect(partial).toMatchObject({ status: 'PENDING', canConfirm: false, canCancel: true });
    expect((await nets()).net.Cat).toBe('-350.00');
    await h.call(cat, 'post', `/settlements/${partial.id}/confirm`, undefined, 403);
    await h.call(ann, 'post', `/settlements/${partial.id}/confirm`);
    expect((await nets()).net).toMatchObject({ Ann: '300.00', Cat: '-250.00' });
    await h.call(ann, 'post', `/settlements/${partial.id}/cancel`, undefined, 422);
    // 250 THB = 1000 JPY; recorded by the receiver it counts at once.
    expect(await pay(ann, cat, ann, '1000', 201, { currency: 'JPY' })).toMatchObject({ status: 'COMPLETED', baseAmount: '250.00' });
    await pay(ann, bob, ann, '50');
    const done = await nets();
    expect(done.net).toEqual({ Ann: '0.00', Bob: '0.00', Cat: '0.00' });
    expect(done.s.suggestions).toEqual([]);
    const after = (await h.call(ann, 'get', `/trips/${t.id}/dashboard`)).cards;
    expect(after).toMatchObject({ totalExpenses: before.totalExpenses, transactionCount: before.transactionCount, outstandingSettlement: '0.00' });
  });
  it('pending repayments are not suggested or payable twice, and can be cancelled', async () => {
    await add(ann, { amount: '3000' });
    const p = await pay(bob, bob, ann, '250');
    expect((await nets()).s.suggestions).toHaveLength(1);
    expect((await pay(bob, bob, ann, '1', 422)).code).toBe('NOTHING_OWED');
    await h.call(bob, 'post', `/settlements/${p.id}/cancel`);
    expect((await nets()).s.suggestions).toHaveLength(2);
  });
  it('concurrent repayments cannot overpay; outsiders to the debt cannot record it', async () => {
    await add(ann, { amount: '3000' });
    const r = await Promise.all([1, 2, 3].map(() => h.http().post(`/api/trips/${t.id}/settlements`).set('Authorization', `Bearer ${ann.token}`).send({ fromMemberId: t.m(bob), toMemberId: t.m(ann), amount: '250', currency: 'THB', settledOn: '2026-04-08' })));
    expect(r.map((x) => x.status).sort()).toEqual([201, 422, 422]);
    await pay(bob, cat, ann, '10', 403);
  });
  it('balances always add up to zero', async () => {
    for (let i = 1; i <= 12; i++) await add([ann, bob, cat][i % 3]!, { amount: String(i * 137 + 1) }, [ann, bob, cat].slice(0, (i % 3) + 1));
    const { s } = await nets();
    expect(s.balances.reduce((a: number, b: { net: string }) => a + Math.round(Number(b.net) * 100), 0)).toBe(0);
  });
});

describe('budget', () => {
  it('category, shared and individual budgets use saved expenses only', async () => {
    const make = (p: Person, b: object, status = 201) => h.call(p, 'post', `/trips/${t.id}/budgets`, b, status);
    await make(ann, { scope: 'CATEGORY', categoryId: t.cat('FOOD'), amount: '1000' });
    await make(ann, { scope: 'CATEGORY', categoryId: t.cat('FOOD'), amount: '1' }, 409);
    await make(ann, { scope: 'SHARED', amount: '2000' });
    const own = await make(bob, { scope: 'INDIVIDUAL', amount: '500' });
    await add(ann, { amount: '3000' }); // 750
    await add(bob, { type: 'PERSONAL', amount: '400' }); // 100
    const b = await h.call(bob, 'get', `/trips/${t.id}/budgets`);
    expect(b.overall).toEqual({ planned: '50000.00', actual: '850.00', remaining: '49150.00', utilization: '1.7' });
    expect(b.categories.find((c: { name: string }) => c.name === 'Food & Beverage')).toMatchObject({ planned: '1000.00', actual: '850.00', remaining: '150.00', utilization: '85.0' });
    expect(b.budgets.map((x: { scope: string; actual: string }) => [x.scope, x.actual])).toEqual([['CATEGORY', '850.00'], ['SHARED', '750.00'], ['INDIVIDUAL', '350.00']]);
    expect((await h.call(bob, 'get', '/notifications')).items[0]).toMatchObject({ type: 'BUDGET', title: 'Budget almost used' });
    expect(await h.call(bob, 'patch', `/budgets/${own.id}`, { amount: '700' })).toMatchObject({ amount: '700.00', remaining: '350.00', utilization: '50.0' });
    await h.call(ann, 'patch', `/budgets/${own.id}`, { amount: '1' }, 404);
  });
});

describe('cash wallet', () => {
  const wallet = (p: Person, currency: string, initialBalance: string, isShared = false) => h.call(p, 'post', `/trips/${t.id}/wallets`, { name: `${currency} cash`, currency, initialBalance, isShared, date: '2026-04-01' });
  const balance = async (p: Person, id: string) => (await h.call(p, 'get', `/trips/${t.id}/wallets`)).find((w: { id: string }) => w.id === id).balance;

  it('exchange, deposit, withdrawal, expense, edit, refund and void keep the balance right', async () => {
    const thb = await wallet(ann, 'THB', '10000');
    const jpy = await wallet(ann, 'JPY', '0');
    await h.call(ann, 'post', `/trips/${t.id}/wallets/exchange`, { fromWalletId: thb.id, fromAmount: '5000', toWalletId: jpy.id, toAmount: '20000', date: '2026-04-01' });
    expect([await balance(ann, thb.id), await balance(ann, jpy.id)]).toEqual(['5000.00', '20000.00']);
    await h.call(ann, 'post', `/wallets/${jpy.id}/transactions`, { type: 'DEPOSIT', amount: '1000', date: '2026-04-01' });
    await h.call(ann, 'post', `/wallets/${jpy.id}/transactions`, { type: 'WITHDRAWAL', amount: '500', date: '2026-04-01' });
    expect((await h.call(ann, 'post', `/wallets/${jpy.id}/transactions`, { type: 'WITHDRAWAL', amount: '20501', date: '2026-04-01' }, 422)).code).toBe('INSUFFICIENT_CASH');
    const cash = { paymentMethodId: t.pay('CASH'), walletId: jpy.id };
    const e = await add(ann, { ...cash, amount: '3000' });
    expect(await balance(ann, jpy.id)).toBe('17500.00');
    await h.call(ann, 'patch', `/expenses/${e.id}`, { ...t.expense(ann, [ann], { ...cash, amount: '4000' }), version: 1 });
    expect(await balance(ann, jpy.id)).toBe('16500.00');
    const r = await h.call(ann, 'post', `/expenses/${e.id}/refund`, { amount: '1000', expenseDate: '2026-04-03' });
    expect(await balance(ann, jpy.id)).toBe('17500.00');
    await h.call(ann, 'post', `/expenses/${r.id}/void`, { reason: 'x' });
    await h.call(ann, 'delete', `/expenses/${e.id}`);
    expect(await balance(ann, jpy.id)).toBe('20500.00');
    const tx = await h.call(ann, 'get', `/wallets/${jpy.id}/transactions`);
    expect(tx[0].balanceAfter).toBe('20500.00');
    expect((await h.call(ann, 'get', `/trips/${t.id}/dashboard`)).cards.cashRemaining).toBe('10125.00');
    await h.call(ann, 'delete', `/wallets/${jpy.id}`, undefined, 422);
    await h.call(ann, 'delete', `/cash-transactions/${tx.find((x: { type: string }) => x.type === 'EXCHANGE_IN').id}`);
    expect([await balance(ann, thb.id), await balance(ann, jpy.id)]).toEqual(['10000.00', '500.00']);
  });
  it('checks currency, payment method and ownership', async () => {
    const jpy = await wallet(ann, 'JPY', '5000');
    const bad = async (p: Person, over: object, payer = p) => (await h.call(p, 'post', `/trips/${t.id}/expenses`, t.expense(payer, [ann], { paymentMethodId: t.pay('CASH'), walletId: jpy.id, ...over }), 422)).code;
    expect(await bad(ann, { currency: 'THB' })).toBe('WALLET_CURRENCY');
    expect(await bad(ann, { paymentMethodId: t.pay('CREDIT_CARD') })).toBe('WALLET_NEEDS_CASH');
    expect(await bad(bob, {})).toBe('INVALID_WALLET');
    expect(await bad(ann, {}, bob)).toBe('WALLET_OWNER');
  });
  it('two people cannot spend the same yen from a shared wallet', async () => {
    const w = await wallet(ann, 'JPY', '1000', true);
    const spend = (p: Person) => h.http().post(`/api/trips/${t.id}/expenses`).set('Authorization', `Bearer ${p.token}`).send(t.expense(p, [p], { amount: '800', paymentMethodId: t.pay('CASH'), walletId: w.id }));
    expect((await Promise.all([spend(ann), spend(bob), spend(cat)])).map((r) => r.status).sort()).toEqual([201, 422, 422]);
    expect(await balance(bob, w.id)).toBe('200.00');
  });
  it('an admin cannot reverse an expense paid from someone’s private wallet', async () => {
    const w = await wallet(bob, 'JPY', '5000');
    const e = await add(bob, { paymentMethodId: t.pay('CASH'), walletId: w.id });
    expect((await h.call(ann, 'delete', `/expenses/${e.id}`, undefined, 403)).code).toBe('WALLET_PRIVATE');
    expect((await h.call(ann, 'post', `/expenses/${e.id}/refund`, { amount: '1', expenseDate: '2026-04-03' }, 403)).code).toBe('WALLET_PRIVATE');
    await h.call(bob, 'delete', `/expenses/${e.id}`);
  });
});

describe('shopping and transport', () => {
  it('prices items, tracks the shopping budget and turns an item into an expense', async () => {
    await h.call(ann, 'post', `/trips/${t.id}/budgets`, { scope: 'CATEGORY', categoryId: t.cat('SHOPPING'), amount: '5000' });
    const item = { productName: 'Camera', store: 'ビックカメラ', unitPrice: '11000', quantity: 1, discountType: 'PERCENT', discountValue: '10', taxFree: true, currency: 'JPY' };
    const a = await h.call(ann, 'post', `/trips/${t.id}/shopping`, item);
    expect(a).toMatchObject({ productTotal: '11000.00', discountTotal: '1100.00', taxAmount: '0.00', finalPrice: '9000.00', baseAmount: '2250.00' });
    await h.call(ann, 'post', `/trips/${t.id}/shopping`, { productName: 'KitKat', unitPrice: '400', quantity: 2, currency: 'JPY', taxRate: '8' });
    expect((await h.call(ann, 'get', `/trips/${t.id}/shopping`)).budget).toEqual({ planned: '5000.00', spent: '0.00', remaining: '5000.00', listed: '2450.00', remainingAfterList: '2550.00' });
    const bought = await h.call(ann, 'post', `/shopping/${a.id}/purchase`, { expenseDate: '2026-04-03', paymentMethodId: t.pay('CREDIT_CARD') });
    await h.call(ann, 'post', `/shopping/${a.id}/purchase`, { expenseDate: '2026-04-03', paymentMethodId: t.pay('CREDIT_CARD') }, 422);
    expect(await h.call(ann, 'get', `/expenses/${bought.expenseId}`)).toMatchObject({ type: 'PERSONAL', categoryName: 'Shopping', baseAmount: '2250.00' });
    expect((await h.call(ann, 'get', `/trips/${t.id}/shopping`)).budget).toMatchObject({ spent: '2250.00', remainingAfterList: '2550.00' });
    await h.call(ann, 'delete', `/expenses/${bought.expenseId}`);
    expect((await h.call(ann, 'get', `/trips/${t.id}/shopping`)).items.every((i: { status: string }) => i.status === 'PLANNED')).toBe(true);
  });
  it('records transport as an expense with a route and totals it, net of refunds', async () => {
    const { categoryId: _, name: __, ...base } = t.expense(ann, [ann, bob]);
    const s = await h.call(ann, 'post', `/trips/${t.id}/transport`, { ...base, mode: 'SHINKANSEN', origin: 'Tokyo', destination: 'Kyoto', amount: '14000' });
    expect(s).toMatchObject({ name: 'Shinkansen: Tokyo → Kyoto', categoryName: 'Transportation', transport: { mode: 'SHINKANSEN' } });
    expect(await h.call(ann, 'post', `/trips/${t.id}/transport`, { ...base, mode: 'TOLL', amount: '2000' })).toMatchObject({ categoryName: 'Fuel & Toll' });
    await h.call(ann, 'post', `/expenses/${s.id}/refund`, { amount: '4000', expenseDate: '2026-04-03' });
    const o = await h.call(ann, 'get', `/trips/${t.id}/transport`);
    expect(o).toMatchObject({ totalBase: '3000.00', totalLocal: '12000.00', byMode: [{ mode: 'SHINKANSEN', count: 1, baseAmount: '2500.00' }, { mode: 'TOLL', count: 1, baseAmount: '500.00' }] });
    expect(o.items).toHaveLength(3);
    const moved = await h.call(ann, 'patch', `/transport/${s.transport.id}`, { mode: 'JR_TRAIN', origin: 'Tokyo', destination: 'Nara' });
    expect(moved.transport).toMatchObject({ mode: 'JR_TRAIN', destination: 'Nara' });
  });
});

describe('dashboard and reports', () => {
  beforeEach(async () => {
    await h.call(ann, 'post', `/trips/${t.id}/budgets`, { scope: 'CATEGORY', categoryId: t.cat('FOOD'), amount: '1000' });
    await add(ann, { amount: '3000', name: '=HYPERLINK("http://evil")' });
    await add(bob, { amount: '1200', categoryId: t.cat('TRANSPORTATION'), expenseDate: '2026-04-05', paymentMethodId: t.pay('IC_CARD'), name: 'รถไฟ 山手線' });
    await add(ann, { amount: '400', type: 'PERSONAL', expenseDate: '2026-03-01' });
  });
  it('cards and charts agree with each other and with the filters', async () => {
    const d = await h.call(ann, 'get', `/trips/${t.id}/dashboard`);
    expect(d.cards).toMatchObject({ totalBudget: '50000.00', totalExpenses: '1150.00', remainingBudget: '48850.00', utilization: '2.3', totalLocal: '4600', transactionCount: 3, averageDays: 7, dailyAverage: '150.00', outstandingSettlement: '400.00' });
    const total = (rows: { amount: string }[]) => rows.reduce((a, r) => a + Number(r.amount), 0);
    expect([total(d.byCategory), total(d.byPaymentMethod), total(d.daily) + Number(d.outsideDaily)]).toEqual([1150, 1150, 1150]);
    expect(d.daily).toHaveLength(7);
    expect(d.byMember.find((m: { name: string }) => m.name === 'Ann')).toMatchObject({ paid: '850.00', share: '450.00' });
    expect(d.plannedVsActual).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Food & Beverage', planned: '1000.00', actual: '850.00' })]));
    const f = await h.call(ann, 'get', `/trips/${t.id}/dashboard?type=SHARED&memberId=${t.m(bob)}&from=2026-04-04&to=2026-04-06`);
    expect(f.cards).toMatchObject({ totalExpenses: '300.00', transactionCount: 1, dailyAverage: '100.00' });
    expect(f.daily).toHaveLength(3);
  });
  it('every report builds and exports in every format', async () => {
    for (const type of ['summary', 'daily', 'categories', 'members', 'shared', 'budget', 'settlements', 'cash-flow', 'currency']) {
      const r = await h.call(ann, 'get', `/trips/${t.id}/reports/${type}`);
      expect(r.columns.length).toBeGreaterThan(2);
      for (const format of ['csv', 'xlsx', 'pdf']) {
        const res = await h.http().get(`/api/trips/${t.id}/reports/${type}/export?format=${format}`).set('Authorization', `Bearer ${ann.token}`).buffer(true).parse((x, cb) => {
          const b: Buffer[] = [];
          x.on('data', (c: Buffer) => b.push(c)).on('end', () => cb(null, Buffer.concat(b)));
        });
        expect(res.status).toBe(200);
        const data = res.body as Buffer;
        if (format === 'pdf') expect(data.subarray(0, 5).toString()).toBe('%PDF-');
        if (format === 'xlsx') expect(strFromU8(unzipSync(data)['xl/worksheets/sheet1.xml']!)).toContain('<sheetData>');
        if (format === 'csv' && type === 'shared') {
          expect(data.toString()).toContain(`"'=HYPERLINK(""http://evil"")"`);
          expect(data.toString()).toContain('รถไฟ 山手線');
          expect(data.toString()).toContain('1050.00');
        }
      }
    }
    await h.call(ann, 'get', `/trips/${t.id}/reports/nope`, undefined, 400);
  });
  it('report totals match the dashboard', async () => {
    const get = (r: string) => h.call(ann, 'get', `/trips/${t.id}/reports/${r}`);
    expect((await get('categories')).totals.total).toBe('1150.00');
    expect((await get('daily')).totals.amount).toBe('1150.00');
    expect((await get('budget')).totals).toMatchObject({ planned: '50000.00', actual: '1150.00' });
    expect((await get('members')).totals).toMatchObject({ paid: '1050.00', share: '1050.00', personal: '100.00' });
    expect((await get('settlements')).note).toContain('Cat pays Ann 350.00 THB');
  });
});

describe('trips, files and audit', () => {
  it('derives days and nights, validates dates, archives, duplicates', async () => {
    const trip = await h.call(ann, 'get', `/trips/${t.id}`);
    expect(trip).toMatchObject({ days: 7, nights: 6, memberCount: 3 });
    await h.call(ann, 'patch', `/trips/${t.id}`, { endDate: '2026-03-01' }, 422);
    const custom = await h.call(ann, 'post', `/trips/${t.id}/categories`, { name: 'Onsen' });
    await h.call(ann, 'post', `/trips/${t.id}/categories`, { name: 'onsen' }, 409);
    await h.call(ann, 'post', `/trips/${t.id}/budgets`, { scope: 'CATEGORY', categoryId: custom.id, amount: '900' });
    await add(ann);
    const copy = await h.call(ann, 'post', `/trips/${t.id}/duplicate`, { name: 'Again', startDate: '2027-01-01' });
    expect(copy).toMatchObject({ endDate: '2027-01-07', status: 'PLANNING', memberCount: 1, spent: '0.00' });
    const line = (await h.call(ann, 'get', `/trips/${copy.id}/budgets`)).categories.find((c: { name: string }) => c.name === 'Onsen');
    expect(line).toMatchObject({ planned: '900.00' });
    expect(line.categoryId).not.toBe(custom.id);
    await h.call(ann, 'patch', `/trips/${t.id}`, { status: 'ARCHIVED' });
    expect((await h.call(ann, 'post', `/trips/${t.id}/expenses`, t.expense(ann, [ann]), 422)).code).toBe('TRIP_ARCHIVED');
    await h.call(ann, 'patch', `/trips/${t.id}`, { name: 'x' }, 422);
    await h.call(ann, 'patch', `/trips/${t.id}`, { status: 'ACTIVE' });
  });
  it('checks what a file really is, and serves it without letting it run', async () => {
    const e = await add(ann);
    const send = (data: Buffer, name: string) => h.http().post(`/api/expenses/${e.id}/attachments`).set('Authorization', `Bearer ${ann.token}`).attach('file', data, { filename: name, contentType: 'image/png' });
    expect((await send(Buffer.from('<html><script>alert(1)</script>'), 'x.png')).status).toBe(422);
    expect((await send(Buffer.alloc(4 * 1024 * 1024 + 1, 1), 'big.png')).status).toBe(413);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
    const a = await send(png, 'ใบเสร็จ.png');
    expect(a.body).toMatchObject({ mimeType: 'image/png', fileName: 'ใบเสร็จ.png' });
    const got = await h.http().get(`/api/attachments/${a.body.id}`).set('Authorization', `Bearer ${bob.token}`);
    expect(got.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    expect(got.headers['content-security-policy']).toContain('sandbox');
    await h.call(bob, 'delete', `/attachments/${a.body.id}`, undefined, 403);
    await h.call(ann, 'delete', `/attachments/${a.body.id}`);
    await h.call(ann, 'get', `/attachments/${a.body.id}`, undefined, 404);
  });
  it('records who changed what', async () => {
    const e = await add(bob);
    await h.call(ann, 'patch', `/expenses/${e.id}`, { ...t.expense(bob, [ann, bob], { amount: '2000' }), version: 1 });
    const log = await h.call(ann, 'get', `/trips/${t.id}/audit-logs`);
    expect(log.items[0]).toMatchObject({ actorName: 'Ann', summary: 'Changed expense: Ramen' });
    expect(log.items[0].changes).toEqual(expect.arrayContaining([{ field: 'amount', from: '1000', to: '2000' }]));
  });
  it('notifies people about their share', async () => {
    await add(ann);
    const n = await h.call(cat, 'get', '/notifications');
    expect(n.items[0]).toMatchObject({ type: 'EXPENSE_SHARED', body: expect.stringContaining('Ann added Ramen') });
    await h.call(cat, 'post', '/notifications/read');
    expect((await h.call(cat, 'get', '/notifications')).unread).toBe(0);
  });
});
