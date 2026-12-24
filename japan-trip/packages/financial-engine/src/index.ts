import { CURRENCIES, type Currency, type DiscountType, type SplitMethod, type Transfer } from '@jtrip/shared-types';
import { Decimal } from 'decimal.js';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type Num = string | number | Decimal;

export class FinancialError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export const minorUnits = (currency: Currency): number => CURRENCIES[currency].minorUnits;
export const roundMoney = (value: Num, currency: Currency): string => new D(value).toFixed(minorUnits(currency));
export const hasValidScale = (value: Num, currency: Currency): boolean => new D(value).decimalPlaces() <= minorUnits(currency);
export const sum = (values: Num[]): string => values.reduce<Decimal>((a, v) => a.plus(v), new D(0)).toFixed();
export const subtract = (a: Num, b: Num): string => new D(a).minus(b).toFixed();
export const divide = (a: Num, b: Num): string => new D(a).div(b).toFixed();
export const compare = (a: Num, b: Num): number => new D(a).cmp(b);

/** target = amount × rate, rounded half-up to the target currency's smallest unit. */
export const convert = (amount: Num, rate: Num, to: Currency): string => roundMoney(new D(amount).times(rate), to);
/** original = amount / rate, for example JPY = THB / rate. */
export const convertBack = (amount: Num, rate: Num, to: Currency): string => roundMoney(new D(amount).div(rate), to);
export const invertRate = (rate: Num): string => new D(1).div(rate).toDecimalPlaces(8).toFixed();
export const impliedRate = (toAmount: Num, fromAmount: Num): string => new D(toAmount).div(fromAmount).toDecimalPlaces(8).toFixed();

/**
 * Largest-remainder allocation: the parts are whole minor units and always add up to `total`.
 * Left-over units go to the largest remainders; equal remainders go to the earlier entry.
 */
export function allocate(total: Num, weights: Num[], currency: Currency): string[] {
  const unit = new D(10).pow(-minorUnits(currency));
  const units = new D(total).div(unit);
  if (!units.isInteger()) throw new FinancialError('INVALID_SCALE', `${currency} amounts have at most ${minorUnits(currency)} decimals`);
  const w = weights.map((x) => new D(x).abs());
  const all = w.reduce((a, b) => a.plus(b), new D(0));
  if (all.isZero()) {
    if (units.isZero()) return w.map(() => roundMoney(0, currency));
    throw new FinancialError('INVALID_SPLIT', 'At least one participant needs a share');
  }
  const sign = units.isNegative() ? -1 : 1;
  const exact = w.map((x) => units.abs().times(x).div(all));
  const parts = exact.map((x) => x.floor());
  const left = units.abs().minus(parts.reduce((a, b) => a.plus(b), new D(0))).toNumber();
  exact
    .map((x, i) => ({ i, r: x.minus(parts[i]!) }))
    .sort((a, b) => b.r.cmp(a.r) || a.i - b.i)
    .slice(0, left)
    .forEach(({ i }) => (parts[i] = parts[i]!.plus(1)));
  // "+ 0" turns -0 into 0
  return parts.map((p) => p.times(sign).times(unit).plus(0).toFixed(minorUnits(currency)));
}

export interface SplitInput { memberId: string; amount?: string | undefined; percentage?: string | undefined }
export interface SplitShare { memberId: string; percentage: string | null; amount: string; baseAmount: string }

/** Members are ordered by id first, so the same participants always get the same rounding. */
export function splitExpense(e: { method: SplitMethod; amount: Num; currency: Currency; baseAmount: Num; baseCurrency: Currency; participants: SplitInput[] }): SplitShare[] {
  const people = [...e.participants].sort((a, b) => (a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0));
  if (!people.length) throw new FinancialError('INVALID_SPLIT', 'Choose at least one participant');
  if (new Set(people.map((p) => p.memberId)).size !== people.length) throw new FinancialError('INVALID_SPLIT', 'A participant is listed twice');

  let amounts: string[];
  if (e.method === 'INDIVIDUAL') {
    if (people.length !== 1) throw new FinancialError('INVALID_SPLIT', 'An individual expense has exactly one participant');
    amounts = [roundMoney(e.amount, e.currency)];
  } else if (e.method === 'EQUAL') {
    amounts = allocate(e.amount, people.map(() => 1), e.currency);
  } else if (e.method === 'PERCENTAGE') {
    const total = sum(people.map((p) => p.percentage ?? 0));
    if (!new D(total).eq(100)) throw new FinancialError('PERCENTAGE_TOTAL', `Percentages must total exactly 100%, not ${total}%`);
    if (people.some((p) => new D(p.percentage ?? 0).lte(0))) throw new FinancialError('INVALID_SPLIT', 'Every participant needs a percentage above 0');
    amounts = allocate(e.amount, people.map((p) => p.percentage!), e.currency);
  } else {
    if (people.some((p) => p.amount === undefined || new D(p.amount).lte(0))) throw new FinancialError('INVALID_SPLIT', 'Every participant needs an amount above 0');
    if (people.some((p) => !hasValidScale(p.amount!, e.currency))) throw new FinancialError('INVALID_SCALE', `${e.currency} amounts have at most ${minorUnits(e.currency)} decimals`);
    const total = sum(people.map((p) => p.amount!));
    if (!new D(total).eq(e.amount)) throw new FinancialError('CUSTOM_TOTAL', `Shares add up to ${total}, but the expense is ${new D(e.amount).toFixed()}`);
    amounts = people.map((p) => roundMoney(p.amount!, e.currency));
  }
  const base = allocate(e.baseAmount, amounts, e.baseCurrency);
  return people.map((p, i) => ({ memberId: p.memberId, percentage: e.method === 'PERCENTAGE' ? new D(p.percentage!).toFixed() : null, amount: amounts[i]!, baseAmount: base[i]! }));
}

/**
 * Negative shares for a refund, taken from what is left of each original share. The refund that
 * returns the last unit returns exactly what remains, so a fully refunded expense nets to zero.
 */
export function refundExpense(r: {
  amount: Num; currency: Currency; rate: Num; baseCurrency: Currency;
  remaining: { memberId: string; amount: Num; baseAmount: Num }[];
}): { amount: string; baseAmount: string; splits: SplitShare[] } {
  const left = new D(sum(r.remaining.map((s) => s.amount)));
  const leftBase = new D(sum(r.remaining.map((s) => s.baseAmount)));
  const amount = new D(r.amount);
  if (amount.lte(0)) throw new FinancialError('INVALID_AMOUNT', 'The refund must be above 0');
  if (!hasValidScale(amount, r.currency)) throw new FinancialError('INVALID_SCALE', `${r.currency} amounts have at most ${minorUnits(r.currency)} decimals`);
  if (amount.gt(left)) throw new FinancialError('REFUND_EXCEEDS_EXPENSE', `Only ${left.toFixed()} ${r.currency} is left to refund`);
  const people = [...r.remaining].sort((a, b) => (a.memberId < b.memberId ? -1 : 1));
  const full = amount.eq(left);
  const amounts = full ? people.map((p) => roundMoney(p.amount, r.currency)) : allocate(amount, people.map((p) => p.amount), r.currency);
  const baseTotal = full ? leftBase : D.min(convert(amount, r.rate, r.baseCurrency), leftBase);
  const base = full ? people.map((p) => roundMoney(p.baseAmount, r.baseCurrency)) : allocate(baseTotal, amounts, r.baseCurrency);
  const neg = (v: Num, c: Currency) => roundMoney(new D(v).negated().plus(0), c);
  return {
    amount: neg(amount, r.currency),
    baseAmount: neg(baseTotal, r.baseCurrency),
    splits: people.map((p, i) => ({ memberId: p.memberId, percentage: null, amount: neg(amounts[i]!, r.currency), baseAmount: neg(base[i]!, r.baseCurrency) })),
  };
}

/** Net = paid − share + repaid − received. Positive: should receive. Negative: owes. */
export const netBalance = (b: { paid: Num; share: Num; settledOut: Num; settledIn: Num }): string => new D(b.paid).minus(b.share).plus(b.settledOut).minus(b.settledIn).toFixed();

const EXACT_LIMIT = 12;

/** Largest number of disjoint groups that each net to zero; every such group saves one transfer. */
function zeroSumGroups<T extends { net: Decimal }>(people: T[]): T[][] {
  const n = people.length;
  if (n > EXACT_LIMIT) return [people];
  const size = 1 << n;
  const total = new Array<Decimal>(size);
  const best = new Int8Array(size);
  const from = new Int32Array(size);
  total[0] = new D(0);
  for (let mask = 1; mask < size; mask++) {
    const low = mask & -mask;
    total[mask] = total[mask ^ low]!.plus(people[31 - Math.clz32(low)]!.net);
    let top = -1;
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue;
      const prev = mask ^ (1 << i);
      if (best[prev]! > top) {
        top = best[prev]!;
        from[mask] = prev;
      }
    }
    best[mask] = top + (total[mask]!.isZero() ? 1 : 0);
  }
  const groups: T[][] = [];
  let group: T[] = [];
  for (let mask = size - 1; mask; mask = from[mask]!) {
    if (total[mask]!.isZero() && group.length) {
      groups.push(group);
      group = [];
    }
    group.push(people[31 - Math.clz32(mask ^ from[mask]!)]!);
  }
  groups.push(group);
  return groups;
}

/** Fewest payments that settle everybody. Exact up to 12 people with a balance; greedy (at most n − 1) above that. */
export function suggestTransfers(balances: { memberId: string; net: Num }[], currency: Currency): Transfer[] {
  const people = balances
    .map((b) => ({ memberId: b.memberId, net: new D(b.net) }))
    .filter((b) => !b.net.isZero())
    .sort((a, b) => (a.memberId < b.memberId ? -1 : 1));
  if (!people.length) return [];
  if (!people.reduce((a, b) => a.plus(b.net), new D(0)).isZero()) throw new FinancialError('UNBALANCED', 'Balances do not net to zero');
  const out: Transfer[] = [];
  for (const group of zeroSumGroups(people)) {
    const byAmount = (a: { memberId: string; left: Decimal }, b: { memberId: string; left: Decimal }) => b.left.cmp(a.left) || (a.memberId < b.memberId ? -1 : 1);
    let debtors = group.filter((p) => p.net.isNegative()).map((p) => ({ memberId: p.memberId, left: p.net.abs() }));
    let creditors = group.filter((p) => p.net.isPositive()).map((p) => ({ memberId: p.memberId, left: p.net }));
    while (debtors.length && creditors.length) {
      debtors.sort(byAmount);
      creditors.sort(byAmount);
      const d = debtors[0]!;
      const c = creditors[0]!;
      const pay = D.min(d.left, c.left);
      out.push({ fromMemberId: d.memberId, toMemberId: c.memberId, amount: roundMoney(pay, currency) });
      d.left = d.left.minus(pay);
      c.left = c.left.minus(pay);
      debtors = debtors.filter((x) => !x.left.isZero());
      creditors = creditors.filter((x) => !x.left.isZero());
    }
  }
  return out.sort((a, b) => compare(b.amount, a.amount) || (a.fromMemberId + a.toMemberId < b.fromMemberId + b.toMemberId ? -1 : 1));
}

/**
 * Value of a repayment in the base currency, capped at what is owed. A foreign amount within one of
 * its own smallest units of the debt settles the debt exactly (nobody can pay a fraction of a yen).
 */
export function settlementValue(s: { amount: Num; currency: Currency; rate: Num; baseCurrency: Currency; owed: Num }): string {
  const base = new D(convert(s.amount, s.rate, s.baseCurrency));
  const owed = new D(s.owed);
  if (s.currency !== s.baseCurrency) {
    const step = new D(10).pow(-minorUnits(s.currency)).times(s.rate);
    if (base.minus(owed).abs().lt(step) && owed.gt(0)) return roundMoney(owed, s.baseCurrency);
  }
  if (base.lte(0)) throw new FinancialError('INVALID_AMOUNT', 'The repayment is too small');
  if (base.gt(owed)) throw new FinancialError('EXCEEDS_BALANCE', `At most ${owed.toFixed()} ${s.baseCurrency} is outstanding between these two travelers`);
  return base.toFixed(minorUnits(s.baseCurrency));
}

/** Remaining = planned − actual. Utilization = actual / planned × 100, null without a plan. */
export function budgetLine(planned: Num, actual: Num, currency: Currency) {
  const p = new D(planned);
  return {
    planned: roundMoney(p, currency),
    actual: roundMoney(actual, currency),
    remaining: roundMoney(p.minus(actual), currency),
    utilization: p.isZero() ? null : new D(actual).div(p).times(100).toFixed(1),
  };
}

export interface ShoppingInput {
  quantity: number; unitPrice: Num; discountType: DiscountType; discountValue: Num; taxRate: Num; priceIncludesTax: boolean; taxFree: boolean; currency: Currency;
}
/** Tax is rounded down to the smallest unit, as Japanese shops do. Tax-free removes it from the price. */
export function shoppingItem(i: ShoppingInput) {
  const product = new D(i.unitPrice).times(i.quantity);
  const discount = i.discountType === 'NONE' ? new D(0) : i.discountType === 'AMOUNT' ? new D(i.discountValue) : new D(roundMoney(product.times(i.discountValue).div(100), i.currency));
  if (discount.gt(product)) throw new FinancialError('DISCOUNT_TOO_HIGH', 'The discount is higher than the price');
  const net = product.minus(discount);
  const rate = new D(i.taxRate).div(100);
  const tax = (i.priceIncludesTax ? net.times(rate).div(rate.plus(1)) : net.times(rate)).toDecimalPlaces(minorUnits(i.currency), D.ROUND_DOWN);
  const beforeTax = i.priceIncludesTax ? net.minus(tax) : net;
  return {
    productTotal: roundMoney(product, i.currency),
    discountTotal: roundMoney(discount, i.currency),
    taxAmount: roundMoney(i.taxFree ? 0 : tax, i.currency),
    finalPrice: roundMoney(i.taxFree ? beforeTax : beforeTax.plus(tax), i.currency),
  };
}
