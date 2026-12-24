import type { ExpenseDetail, TransportMode, TransportOverview } from '@jtrip/shared-types';
import type { CreateTransportInput, FilterQuery, UpdateTransportInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, Where } from '../../common/db.js';
import { invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { CurrencyService } from '../currency/currency.service.js';
import { applyFilter, ExpensesRepository } from '../expenses/expenses.repository.js';
import { ExpensesService, viewer } from '../expenses/expenses.service.js';

const LABEL: Record<TransportMode, string> = {
  JR_TRAIN: 'JR train', SHINKANSEN: 'Shinkansen', METRO: 'Tokyo Metro', AIRPORT_TRANSFER: 'Airport transfer', BUS: 'Bus', TAXI: 'Taxi', CAR_RENTAL: 'Car rental', FUEL: 'Fuel', TOLL: 'Expressway toll', PARKING: 'Parking',
};
const categoryOf = (mode: TransportMode) => (mode === 'CAR_RENTAL' ? 'CAR_RENTAL' : mode === 'FUEL' || mode === 'TOLL' ? 'FUEL_TOLL' : 'TRANSPORTATION');

/** A transport record is an expense plus its route, so it takes part in budgets, splits and reports. */
@Injectable()
export class TransportService {
  constructor(private readonly db: Db, private readonly expenses: ExpensesService, private readonly repository: ExpensesRepository, private readonly currency: CurrencyService) {}

  overview(user: AuthUser, tripId: string, q: FilterQuery): Promise<TransportOverview> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId);
      const page = await this.repository.list(tx, viewer(trip, user), { ...q, page: 1, pageSize: 500, sort: 'date', order: 'desc' }, true);
      const details = await tx.many<NonNullable<ExpenseDetail['transport']> & { expenseId: string }>('SELECT id, expense_id AS "expenseId", mode, provider, origin, destination FROM jtrip.transport_expenses WHERE trip_id = $1', [tripId]);
      const byExpense = new Map(details.map(({ expenseId, ...t }) => [expenseId, t]));
      const w = applyFilter(new Where(tripId), q);
      const from = `FROM jtrip.active_expenses e JOIN jtrip.transport_expenses t ON t.expense_id = coalesce(e.refund_of_id, e.id) WHERE e.trip_id = $1 AND ${w.sql}`;
      const totals = await tx.one<{ totalBase: string; totalLocal: string }>(`SELECT coalesce(sum(e.base_amount), 0)::numeric(14,2) AS "totalBase", coalesce(sum(e.local_amount), 0)::numeric(14,2) AS "totalLocal" ${from}`, w.params);
      const byMode = await tx.many<TransportOverview['byMode'][number]>(`SELECT t.mode, count(*) FILTER (WHERE e.kind = 'EXPENSE') AS count, sum(e.base_amount)::numeric(14,2) AS "baseAmount" ${from} GROUP BY t.mode ORDER BY sum(e.base_amount) DESC`, w.params);
      return { ...totals, byMode, items: page.items.map((e) => ({ ...e, transport: byExpense.get(e.refundOfId ?? e.id)! })) };
    });
  }

  async create(user: AuthUser, tripId: string, input: CreateTransportInput): Promise<ExpenseDetail> {
    const { mode, provider, origin, destination, name, ...expense } = input;
    await this.currency.prepare(user, tripId, input.currency, input.expenseDate, input.exchangeRate);
    return this.db.asUser(user.id, async (tx) => {
      const { id: categoryId } = await tx.one<{ id: string }>('SELECT id FROM jtrip.expense_categories WHERE code = $1', [categoryOf(mode)]);
      const route = [origin, destination].filter(Boolean).join(' → ');
      return this.expenses.createIn(tx, user, tripId, { ...expense, categoryId, name: name || (route ? `${LABEL[mode]}: ${route}` : LABEL[mode]).slice(0, 160) }, async (id: string, trip: TripContext) => {
        await tx.run('INSERT INTO jtrip.transport_expenses (trip_id, expense_id, mode, provider, origin, destination) VALUES ($1, $2, $3, $4, $5, $6)', [trip.id, id, mode, provider, origin, destination]);
      });
    });
  }

  /** Route details only; the money is edited through the expense. */
  async update(user: AuthUser, id: string, input: UpdateTransportInput): Promise<ExpenseDetail> {
    const expenseId = await this.db.asUser(user.id, async (tx) => {
      const t = await tx.maybe<{ tripId: string; expenseId: string }>('SELECT trip_id AS "tripId", expense_id AS "expenseId" FROM jtrip.transport_expenses WHERE id = $1', [id]);
      if (!t) throw notFound('Transport record');
      const trip = await tripAccess(tx, user.id, t.tripId, 'EDITOR');
      const e = await this.repository.find(tx, viewer(trip, user), t.expenseId);
      if (!e) throw notFound('Transport record');
      if (!e.canEdit) throw invalid('NOT_EDITABLE', 'You can only change active expenses you added or paid for');
      await tx.run('UPDATE jtrip.transport_expenses SET mode = $2, provider = $3, origin = $4, destination = $5 WHERE id = $1', [id, input.mode, input.provider, input.origin, input.destination]);
      await tx.run('UPDATE jtrip.expenses SET category_id = (SELECT id FROM jtrip.expense_categories WHERE code = $2), version = version + 1 WHERE id = $1', [t.expenseId, categoryOf(input.mode)]);
      return t.expenseId;
    });
    return this.expenses.get(user, expenseId);
  }
}
