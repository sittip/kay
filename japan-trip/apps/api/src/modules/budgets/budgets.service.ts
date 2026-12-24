import { budgetLine, hasValidScale, sum } from '@jtrip/financial-engine';
import type { Budget, BudgetOverview } from '@jtrip/shared-types';
import type { CreateBudgetInput, UpdateBudgetInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, setClause, type Tx } from '../../common/db.js';
import { conflict, invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { BudgetsRepository } from './budgets.repository.js';

@Injectable()
export class BudgetsService {
  constructor(private readonly db: Db, private readonly budgets: BudgetsRepository) {}

  overview(user: AuthUser, tripId: string): Promise<BudgetOverview> {
    return this.db.asUser(user.id, async (tx) => this.build(tx, await tripAccess(tx, user.id, tripId)));
  }

  async build(tx: Tx, trip: TripContext): Promise<BudgetOverview> {
    const cur = trip.baseCurrency;
    const categories = (await this.budgets.byCategory(tx, trip.id)).map((c) => ({ ...c, ...budgetLine(c.planned, c.actual, cur) }));
    return {
      overall: budgetLine(trip.totalBudget, sum(categories.map((c) => c.actual)), cur),
      allocated: sum(categories.map((c) => c.planned)),
      budgets: (await this.budgets.list(tx, trip.id)).map((b) => this.present(b, trip)),
      categories,
    };
  }

  create(user: AuthUser, tripId: string, input: CreateBudgetInput): Promise<Budget> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, input.scope === 'INDIVIDUAL' ? 'EDITOR' : 'ADMIN');
      this.checkScale(input.amount, trip);
      if (input.categoryId && !(await tx.maybe('SELECT 1 FROM jtrip.expense_categories WHERE id = $1 AND (trip_id IS NULL OR trip_id = $2) AND deleted_at IS NULL', [input.categoryId, tripId]))) {
        throw invalid('INVALID_CATEGORY', 'This category does not exist in this trip');
      }
      const row = await tx.maybe<{ id: string }>(
        `INSERT INTO jtrip.trip_budgets (trip_id, scope, category_id, member_id, amount, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
        [tripId, input.scope, input.categoryId ?? null, input.scope === 'INDIVIDUAL' ? trip.memberId : null, input.amount, input.notes, user.id],
      );
      if (!row) throw conflict('BUDGET_EXISTS', 'This budget already exists. Edit it instead');
      return this.load(tx, trip, row.id);
    });
  }

  update(user: AuthUser, id: string, input: UpdateBudgetInput): Promise<Budget> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await this.open(tx, user, id);
      if (input.amount) this.checkScale(input.amount, trip);
      const set = setClause({ amount: input.amount, notes: input.notes }, 1);
      if (set) await tx.run(`UPDATE jtrip.trip_budgets SET ${set.sql} WHERE id = $1`, [id, ...set.params]);
      return this.load(tx, trip, id);
    });
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      await this.open(tx, user, id);
      await tx.run('UPDATE jtrip.trip_budgets SET deleted_at = now() WHERE id = $1', [id]);
    });
  }

  private async open(tx: Tx, user: AuthUser, id: string): Promise<TripContext> {
    const b = await tx.maybe<{ tripId: string; scope: string }>('SELECT trip_id AS "tripId", scope FROM jtrip.trip_budgets WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!b) throw notFound('Budget');
    return tripAccess(tx, user.id, b.tripId, b.scope === 'INDIVIDUAL' ? 'EDITOR' : 'ADMIN');
  }
  private async load(tx: Tx, trip: TripContext, id: string): Promise<Budget> {
    return this.present((await this.budgets.list(tx, trip.id)).find((b) => b.id === id)!, trip);
  }
  private present(b: Awaited<ReturnType<BudgetsRepository['list']>>[number], trip: TripContext): Budget {
    const { actual, remaining, utilization } = budgetLine(b.amount, b.actual, trip.baseCurrency);
    return { id: b.id, scope: b.scope, categoryId: b.categoryId, categoryName: b.categoryName, amount: b.amount, actual, remaining, utilization, notes: b.notes };
  }
  private checkScale(amount: string, trip: TripContext): void {
    if (!hasValidScale(amount, trip.baseCurrency)) throw invalid('INVALID_SCALE', `${trip.baseCurrency} amounts have fewer decimals`);
  }
}
