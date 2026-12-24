import { budgetLine, divide, roundMoney, subtract, sum } from '@jtrip/financial-engine';
import type { Dashboard } from '@jtrip/shared-types';
import type { FilterQuery } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess } from '../../common/access.js';
import { daysBetween, today } from '../../common/dates.js';
import { Db, Where } from '../../common/db.js';
import type { AuthUser } from '../../common/http.js';
import { BudgetsRepository } from '../budgets/budgets.repository.js';
import { applyFilter } from '../expenses/expenses.repository.js';
import { BalancesRepository } from '../settlements/balances.repository.js';
import { WalletsService } from '../wallets/wallets.service.js';

/** Every figure is aggregated from saved rows, under the viewer's row level security. */
@Injectable()
export class DashboardService {
  constructor(private readonly db: Db, private readonly budgets: BudgetsRepository, private readonly balances: BalancesRepository, private readonly wallets: WalletsService) {}

  get(user: AuthUser, tripId: string, q: FilterQuery): Promise<Dashboard> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId);
      const w = applyFilter(new Where(tripId), q);
      const from = `FROM jtrip.active_expenses e WHERE e.trip_id = $1 AND ${w.sql}`;
      const money = (v: string) => roundMoney(v, trip.baseCurrency);

      const t = await tx.one<{ base: string; local: string; n: number }>(`SELECT coalesce(sum(e.base_amount), 0) AS base, coalesce(sum(e.local_amount), 0) AS local, count(*) AS n ${from}`, w.params);

      const start = q.from ?? trip.startDate;
      const end = q.to ?? trip.endDate;
      const n = w.params.length;
      const daily = start <= end && daysBetween(start, end) <= 731
        ? await tx.many<{ date: string; amount: string }>(
            `SELECT d::date AS date, coalesce(x.v, 0)::numeric(14,2) AS amount FROM generate_series($${n + 1}::date, $${n + 2}::date, '1 day') d
             LEFT JOIN (SELECT e.expense_date, sum(e.base_amount) AS v ${from} GROUP BY 1) x ON x.expense_date = d::date ORDER BY 1`,
            [...w.params, start, end],
          )
        : [];
      const inRange = sum(daily.map((d) => d.amount));
      // Average over the days that have happened, so it does not read low at the start of the trip.
      const averageDays = Math.max(1, daily.filter((d) => d.date <= today()).length || daily.length);

      const categories = await this.budgets.byCategory(tx, tripId);
      const filtered = await tx.many<{ categoryId: string; name: string; amount: string }>(
        `SELECT c.id AS "categoryId", c.name, x.v::numeric(14,2) AS amount FROM (SELECT e.category_id, sum(e.base_amount) AS v ${from} GROUP BY 1) x JOIN jtrip.expense_categories c ON c.id = x.category_id WHERE x.v <> 0 ORDER BY x.v DESC, c.name`, w.params);
      const actual = new Map(filtered.map((c) => [c.categoryId, c.amount]));
      const byMember = await tx.many<Dashboard['byMember'][number]>(
        `WITH e AS (SELECT e.id, e.paid_by, e.base_amount ${from})
         SELECT m.id AS "memberId", p.display_name AS name,
                (SELECT coalesce(sum(e.base_amount), 0) FROM e WHERE e.paid_by = m.id)::numeric(14,2) AS paid,
                (SELECT coalesce(sum(s.base_amount), 0) FROM jtrip.expense_splits s JOIN e ON e.id = s.expense_id WHERE s.member_id = m.id)::numeric(14,2) AS share
         FROM jtrip.trip_members m JOIN jtrip.profiles p ON p.id = m.user_id WHERE m.trip_id = $1 ORDER BY m.joined_at, m.id`, w.params);
      const byPaymentMethod = await tx.many<Dashboard['byPaymentMethod'][number]>(
        `SELECT pm.type, pm.name, x.v::numeric(14,2) AS amount FROM (SELECT e.payment_method_id, sum(e.base_amount) AS v ${from} GROUP BY 1) x JOIN jtrip.payment_methods pm ON pm.id = x.payment_method_id WHERE x.v <> 0 ORDER BY x.v DESC, pm.name`, w.params);

      const cash = (await this.wallets.wallets(tx, trip)).map((x) => x.baseBalance ?? '0');
      const nets = (await this.balances.list(tx, tripId)).map((b) => b.net).filter((v) => !v.startsWith('-'));
      const overall = budgetLine(trip.totalBudget, t.base, trip.baseCurrency);
      return {
        baseCurrency: trip.baseCurrency, localCurrency: trip.localCurrency,
        cards: {
          totalBudget: overall.planned, totalExpenses: overall.actual, remainingBudget: overall.remaining, utilization: overall.utilization, totalLocal: roundMoney(t.local, trip.localCurrency),
          dailyAverage: money(divide(inRange, averageDays)), averageDays, cashRemaining: money(sum(cash)), transactionCount: t.n, outstandingSettlement: money(sum(nets)),
        },
        byCategory: filtered,
        daily,
        outsideDaily: money(subtract(t.base, inRange)),
        plannedVsActual: categories.map((c) => ({ categoryId: c.categoryId, name: c.name, planned: c.planned, actual: actual.get(c.categoryId) ?? '0.00' })).filter((c) => Number(c.planned) > 0 || Number(c.actual) !== 0),
        byMember: byMember.filter((m) => Number(m.paid) !== 0 || Number(m.share) !== 0),
        byPaymentMethod,
      };
    });
  }
}
