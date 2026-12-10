// File: backend/src/modules/stock/costing.ts
// Moving weighted-average cost per product per slot — the same arithmetic as the ledger trigger
// fn_ledger_apply() (NUMERIC(18,4), round half away from zero). The database is the authority;
// this module lets the API pre-check a whole document (several lines may hit the same balance)
// and report precise errors / previews before anything is written.
import Decimal from 'decimal.js';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const round4 = (d: Decimal) => d.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);

export interface Balance {
  quantity: Decimal;
  totalValue: Decimal;
  avgCost: Decimal;
}

export interface Movement {
  /** Signed value posted to the ledger (value_change). */
  valueChange: Decimal;
  /** Unit cost the ledger records (receipt: given cost; issue: average cost before the issue). */
  unitCost: Decimal;
  after: Balance;
}

export const ZERO_BALANCE: Balance = { quantity: new D(0), totalValue: new D(0), avgCost: new D(0) };

export function toBalance(row: { quantity: string; total_value: string; avg_cost: string } | undefined): Balance {
  if (!row) return ZERO_BALANCE;
  return { quantity: new D(row.quantity), totalValue: new D(row.total_value), avgCost: new D(row.avg_cost) };
}

function settle(quantity: Decimal, totalValue: Decimal): Balance {
  return { quantity, totalValue, avgCost: quantity.greaterThan(0) ? round4(totalValue.dividedBy(quantity)) : new D(0) };
}

export function receive(balance: Balance, quantity: Decimal.Value, unitCost: Decimal.Value): Movement {
  const qty = new D(quantity);
  if (!qty.greaterThan(0)) throw new RangeError('quantity must be > 0');
  const cost = new D(unitCost);
  if (cost.isNegative()) throw new RangeError('unit cost must be >= 0');
  const valueChange = round4(qty.times(cost));
  return { valueChange, unitCost: cost, after: settle(balance.quantity.plus(qty), balance.totalValue.plus(valueChange)) };
}

export class InsufficientStockError extends Error {
  constructor(
    readonly available: Decimal,
    readonly requested: Decimal,
  ) {
    super(`Insufficient stock: ${available.toFixed()} < ${requested.toFixed()}`);
  }
}

/** Issues at the current average cost; issuing everything takes the whole remaining value (no rounding residue). */
export function issue(balance: Balance, quantity: Decimal.Value): Movement {
  const qty = new D(quantity);
  if (!qty.greaterThan(0)) throw new RangeError('quantity must be > 0');
  if (balance.quantity.lessThan(qty)) throw new InsufficientStockError(balance.quantity, qty);
  const remaining = balance.quantity.minus(qty);
  const valueChange = remaining.isZero() ? balance.totalValue.negated() : round4(qty.times(balance.avgCost)).negated();
  return { valueChange, unitCost: balance.avgCost, after: settle(remaining, balance.totalValue.plus(valueChange)) };
}

export interface SimulatedLine {
  key: string;
  direction: 'IN' | 'OUT';
  quantity: string;
  unitCost?: string;
}

export interface SimulationResult {
  movements: Movement[];
  totalQuantity: Decimal;
  /** Sum of |value_change|: the document value shown on receipts / issue notes. */
  totalValue: Decimal;
  /** First line (index) that would make a balance negative, if any. */
  shortfall?: { index: number; available: Decimal; requested: Decimal };
}

/** Applies lines in order against running balances (key = product:location). */
export function simulate(start: ReadonlyMap<string, Balance>, lines: readonly SimulatedLine[]): SimulationResult {
  const balances = new Map(start);
  const movements: Movement[] = [];
  let totalQuantity = new D(0);
  let totalValue = new D(0);
  for (const [index, line] of lines.entries()) {
    const current = balances.get(line.key) ?? ZERO_BALANCE;
    let movement: Movement;
    try {
      movement = line.direction === 'IN' ? receive(current, line.quantity, line.unitCost ?? 0) : issue(current, line.quantity);
    } catch (err) {
      if (err instanceof InsufficientStockError) {
        return { movements, totalQuantity, totalValue, shortfall: { index, available: err.available, requested: err.requested } };
      }
      throw err;
    }
    balances.set(line.key, movement.after);
    movements.push(movement);
    totalQuantity = totalQuantity.plus(line.quantity);
    totalValue = totalValue.plus(movement.valueChange.abs());
  }
  return { movements, totalQuantity, totalValue };
}
