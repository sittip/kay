import type { Trip } from '@jtrip/shared-types';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../common/db.js';

const SELECT = `
  SELECT t.id, t.name, t.destination, t.country, t.start_date AS "startDate", t.end_date AS "endDate", t.days, t.nights,
         t.base_currency AS "baseCurrency", t.local_currency AS "localCurrency", t.total_budget AS "totalBudget",
         t.exchange_rate AS "exchangeRate", t.rate_locked AS "rateLocked", t.rate_locked_at AS "rateLockedAt", t.description,
         t.cover_path IS NOT NULL AS "hasCover", t.status, me.role AS "myRole", me.id AS "myMemberId", t.updated_at AS "updatedAt",
         (SELECT count(*) FROM jtrip.trip_members m WHERE m.trip_id = t.id AND m.status = 'ACTIVE') AS "memberCount",
         (SELECT coalesce(sum(e.base_amount), 0)::numeric(14,2) FROM jtrip.active_expenses e WHERE e.trip_id = t.id) AS spent
  FROM jtrip.trips t JOIN jtrip.trip_members me ON me.trip_id = t.id AND me.user_id = $1 AND me.status = 'ACTIVE'
  WHERE t.deleted_at IS NULL`;

@Injectable()
export class TripsRepository {
  list(tx: Tx, userId: string): Promise<Trip[]> {
    return tx.many<Trip>(`${SELECT} ORDER BY (t.status = 'ARCHIVED'), t.start_date DESC, t.created_at DESC`, [userId]);
  }
  find(tx: Tx, userId: string, id: string): Promise<Trip | undefined> {
    return tx.maybe<Trip>(`${SELECT} AND t.id = $2`, [userId, id]);
  }
  /** No RETURNING: the row only becomes visible once the trigger has added the owner. */
  async insert(tx: Tx, userId: string, id: string, v: { name: string; destination: string; country: string; startDate: string; endDate: string; baseCurrency: string; localCurrency: string; totalBudget: string; description: string | null; status: string; exchangeRate: string | null }): Promise<void> {
    await tx.run(
      `INSERT INTO jtrip.trips (id, name, destination, country, start_date, end_date, base_currency, local_currency, total_budget, description, status, exchange_rate, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [id, v.name, v.destination, v.country, v.startDate, v.endDate, v.baseCurrency, v.localCurrency, v.totalBudget, v.description, v.status, v.exchangeRate, userId],
    );
  }
  async copyPlan(tx: Tx, userId: string, from: string, to: string): Promise<void> {
    await tx.run(`INSERT INTO jtrip.expense_categories (trip_id, name, icon, sort_order) SELECT $2, name, icon, sort_order FROM jtrip.expense_categories WHERE trip_id = $1 AND deleted_at IS NULL`, [from, to]);
    await tx.run(`INSERT INTO jtrip.payment_methods (trip_id, type, name, sort_order) SELECT $2, type, name, sort_order FROM jtrip.payment_methods WHERE trip_id = $1 AND deleted_at IS NULL`, [from, to]);
    await tx.run(
      `INSERT INTO jtrip.trip_budgets (trip_id, scope, category_id, amount, notes, created_by)
       SELECT $2, b.scope, coalesce(copy.id, c.id), b.amount, b.notes, $3
       FROM jtrip.trip_budgets b LEFT JOIN jtrip.expense_categories c ON c.id = b.category_id
       LEFT JOIN jtrip.expense_categories copy ON copy.trip_id = $2 AND c.trip_id IS NOT NULL AND copy.name = c.name
       WHERE b.trip_id = $1 AND b.deleted_at IS NULL AND b.scope <> 'INDIVIDUAL'`,
      [from, to, userId],
    );
  }
}
