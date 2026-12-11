// File: backend/src/modules/stock/balances.ts
// On-hand quantity per product per slot — the same arithmetic as the ledger trigger fn_ledger_apply()
// (NUMERIC(18,4)). The database is the authority; this module lets the API pre-check a whole document
// (several lines may hit the same balance) and report precise errors before anything is written.
// V3: quantities only — the system keeps no prices, costs or values.
import Decimal from 'decimal.js';

export interface Balance {
  quantity: Decimal;
}

export const ZERO_BALANCE: Balance = { quantity: new Decimal(0) };

export function toBalance(row: { quantity: string } | undefined): Balance {
  return row ? { quantity: new Decimal(row.quantity) } : ZERO_BALANCE;
}

export class InsufficientStockError extends Error {
  constructor(
    readonly available: Decimal,
    readonly requested: Decimal,
  ) {
    super(`Insufficient stock: ${available.toFixed()} < ${requested.toFixed()}`);
  }
}

function positive(quantity: Decimal.Value): Decimal {
  const qty = new Decimal(quantity);
  if (!qty.greaterThan(0)) throw new RangeError('quantity must be > 0');
  return qty;
}

export function receive(balance: Balance, quantity: Decimal.Value): Balance {
  return { quantity: balance.quantity.plus(positive(quantity)) };
}

/** Refuses to take more than is on hand (stock never goes negative). */
export function issue(balance: Balance, quantity: Decimal.Value): Balance {
  const qty = positive(quantity);
  if (balance.quantity.lessThan(qty)) throw new InsufficientStockError(balance.quantity, qty);
  return { quantity: balance.quantity.minus(qty) };
}
