import { convert, roundMoney, shoppingItem, subtract, sum } from '@jtrip/financial-engine';
import type { Currency, ShoppingItem, ShoppingOverview } from '@jtrip/shared-types';
import type { PurchaseItemInput, ShoppingItemInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, type Tx } from '../../common/db.js';
import { invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { BudgetsRepository } from '../budgets/budgets.repository.js';
import { CurrencyService, type ResolvedRate } from '../currency/currency.service.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { today } from '../../common/dates.js';

const COLUMNS = `id, product_name AS "productName", store, quantity, unit_price AS "unitPrice", discount_type AS "discountType", discount_value AS "discountValue", tax_rate AS "taxRate",
  price_includes_tax AS "priceIncludesTax", tax_free AS "taxFree", product_total AS "productTotal", discount_total AS "discountTotal", tax_amount AS "taxAmount", final_price AS "finalPrice",
  currency, exchange_rate AS "exchangeRate", base_amount AS "baseAmount", status, expense_id AS "expenseId"`;

/** A private shopping list. Buying an item turns it into a personal expense. */
@Injectable()
export class ShoppingService {
  constructor(private readonly db: Db, private readonly currency: CurrencyService, private readonly budgets: BudgetsRepository, private readonly expenses: ExpensesService) {}

  overview(user: AuthUser, tripId: string): Promise<ShoppingOverview> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId);
      const items = await tx.many<ShoppingItem>(`SELECT ${COLUMNS} FROM jtrip.shopping_items WHERE trip_id = $1 AND member_id = $2 AND deleted_at IS NULL ORDER BY status, created_at DESC`, [tripId, trip.memberId]);
      const totals = [...new Set(items.map((i) => i.currency))].map((currency) => {
        const of = (k: 'productTotal' | 'discountTotal' | 'taxAmount' | 'finalPrice') => roundMoney(sum(items.filter((i) => i.currency === currency).map((i) => i[k])), currency);
        return { currency, productTotal: of('productTotal'), discountTotal: of('discountTotal'), taxAmount: of('taxAmount'), finalPrice: of('finalPrice') };
      });
      const money = (v: string) => roundMoney(v, trip.baseCurrency);
      const listed = sum(items.filter((i) => i.status === 'PLANNED').map((i) => i.baseAmount));
      const { id } = await tx.one<{ id: string }>(`SELECT id FROM jtrip.expense_categories WHERE code = 'SHOPPING'`);
      const b = await this.budgets.category(tx, tripId, id);
      const remaining = b && subtract(b.amount, b.actual);
      return {
        items, totals, listedBase: money(sum(items.map((i) => i.baseAmount))),
        budget: b ? { planned: money(b.amount), spent: money(b.actual), remaining: money(remaining!), listed: money(listed), remainingAfterList: money(subtract(remaining!, listed)) } : null,
      };
    });
  }

  async create(user: AuthUser, tripId: string, input: ShoppingItemInput): Promise<ShoppingItem> {
    await this.currency.prepare(user, tripId, input.currency, today(), input.exchangeRate);
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'EDITOR');
      const v = await this.values(tx, trip, input);
      return tx.one<ShoppingItem>(
        `INSERT INTO jtrip.shopping_items (product_name, store, quantity, unit_price, discount_type, discount_value, tax_rate, price_includes_tax, tax_free, product_total, discount_total, tax_amount, final_price, currency, exchange_rate, base_amount, trip_id, member_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING ${COLUMNS}`,
        [...v, tripId, trip.memberId],
      );
    });
  }

  async update(user: AuthUser, id: string, input: ShoppingItemInput): Promise<ShoppingItem> {
    const before = await this.db.asUser(user.id, async (tx) => (await this.open(tx, user, id)).item);
    if (before.currency !== input.currency) await this.currency.prepare(user, before.tripId, input.currency, today(), input.exchangeRate);
    return this.db.asUser(user.id, async (tx) => {
      const { trip, item } = await this.open(tx, user, id);
      if (item.status === 'PURCHASED') throw invalid('ITEM_PURCHASED', 'This item is already an expense. Change the expense instead');
      const v = await this.values(tx, trip, input, item.currency === input.currency ? { rate: item.exchangeRate, source: 'MANUAL' } : undefined);
      return tx.one<ShoppingItem>(
        `UPDATE jtrip.shopping_items SET product_name = $1, store = $2, quantity = $3, unit_price = $4, discount_type = $5, discount_value = $6, tax_rate = $7, price_includes_tax = $8, tax_free = $9,
                product_total = $10, discount_total = $11, tax_amount = $12, final_price = $13, currency = $14, exchange_rate = $15, base_amount = $16 WHERE id = $17 RETURNING ${COLUMNS}`,
        [...v, id],
      );
    });
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      const { item } = await this.open(tx, user, id);
      if (item.status === 'PURCHASED') throw invalid('ITEM_PURCHASED', 'This item is already an expense. Delete the expense first');
      await tx.run('UPDATE jtrip.shopping_items SET deleted_at = now() WHERE id = $1', [id]);
    });
  }

  /** Item and expense change together. The expense uses the rate shown on the item. */
  purchase(user: AuthUser, id: string, input: PurchaseItemInput): Promise<ShoppingItem> {
    return this.db.asUser(user.id, async (tx) => {
      const { trip, item } = await this.open(tx, user, id, true);
      if (item.status === 'PURCHASED') throw invalid('ITEM_PURCHASED', 'This item is already an expense');
      const { id: categoryId } = await tx.one<{ id: string }>(`SELECT id FROM jtrip.expense_categories WHERE code = 'SHOPPING'`);
      const locked = trip.rateLocked && item.currency === trip.localCurrency;
      const expense = await this.expenses.createIn(tx, user, trip.id, {
        name: item.quantity > 1 ? `${item.productName} × ${item.quantity}`.slice(0, 160) : item.productName, categoryId, expenseDate: input.expenseDate, amount: item.finalPrice, currency: item.currency,
        exchangeRate: locked || item.currency === trip.baseCurrency ? null : item.exchangeRate, paidBy: trip.memberId, paymentMethodId: input.paymentMethodId, walletId: input.walletId ?? null,
        type: 'PERSONAL', splitMethod: 'INDIVIDUAL', participants: [], notes: item.store,
      });
      return tx.one<ShoppingItem>(`UPDATE jtrip.shopping_items SET status = 'PURCHASED', expense_id = $2, exchange_rate = $3, base_amount = $4 WHERE id = $1 RETURNING ${COLUMNS}`, [id, expense.id, expense.exchangeRate, expense.baseAmount]);
    });
  }

  private async values(tx: Tx, trip: TripContext, i: ShoppingItemInput, stored?: ResolvedRate): Promise<unknown[]> {
    const { rate } = await this.currency.resolve(tx, trip, i.currency, today(), i.exchangeRate, stored);
    const t = shoppingItem(i);
    return [i.productName, i.store, i.quantity, i.unitPrice, i.discountType, i.discountType === 'NONE' ? '0' : i.discountValue, i.taxRate, i.priceIncludesTax, i.taxFree, t.productTotal, t.discountTotal, t.taxAmount, t.finalPrice, i.currency, rate, convert(t.finalPrice, rate, trip.baseCurrency)];
  }

  private async open(tx: Tx, user: AuthUser, id: string, lock = false): Promise<{ trip: TripContext; item: ShoppingItem & { tripId: string; currency: Currency } }> {
    const item = await tx.maybe<ShoppingItem & { tripId: string }>(`SELECT ${COLUMNS}, trip_id AS "tripId" FROM jtrip.shopping_items WHERE id = $1 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [id]);
    if (!item) throw notFound('Item');
    return { trip: await tripAccess(tx, user.id, item.tripId, 'EDITOR'), item };
  }
}
