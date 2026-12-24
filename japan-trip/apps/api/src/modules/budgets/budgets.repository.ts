import { Injectable } from '@nestjs/common';
import type { Tx } from '../../common/db.js';

export interface BudgetRow { id: string; scope: 'CATEGORY' | 'SHARED' | 'INDIVIDUAL'; categoryId: string | null; categoryName: string | null; memberId: string | null; amount: string; actual: string; notes: string | null }

/**
 * What counts as spent, always from saved expenses the viewer may see:
 * CATEGORY = the category; SHARED = shared expenses; INDIVIDUAL = the member's own share of everything.
 */
@Injectable()
export class BudgetsRepository {
  list(tx: Tx, tripId: string): Promise<BudgetRow[]> {
    return tx.many<BudgetRow>(
      `SELECT b.id, b.scope, b.category_id AS "categoryId", c.name AS "categoryName", b.member_id AS "memberId", b.amount, b.notes,
              (CASE WHEN b.scope = 'INDIVIDUAL'
                 THEN (SELECT coalesce(sum(s.base_amount), 0) FROM jtrip.expense_splits s JOIN jtrip.active_expenses e ON e.id = s.expense_id
                       WHERE e.trip_id = b.trip_id AND s.member_id = b.member_id AND (b.category_id IS NULL OR e.category_id = b.category_id))
                 ELSE (SELECT coalesce(sum(e.base_amount), 0) FROM jtrip.active_expenses e
                       WHERE e.trip_id = b.trip_id AND (b.scope = 'CATEGORY' OR e.type = 'SHARED') AND (b.category_id IS NULL OR e.category_id = b.category_id))
               END)::numeric(14,2) AS actual
       FROM jtrip.trip_budgets b LEFT JOIN jtrip.expense_categories c ON c.id = b.category_id
       WHERE b.trip_id = $1 AND b.deleted_at IS NULL ORDER BY b.scope, c.sort_order NULLS FIRST, b.created_at`,
      [tripId],
    );
  }

  category(tx: Tx, tripId: string, categoryId: string): Promise<{ name: string; amount: string; actual: string } | undefined> {
    return tx.maybe(
      `SELECT c.name, b.amount, (SELECT coalesce(sum(e.base_amount), 0) FROM jtrip.active_expenses e WHERE e.trip_id = $1 AND e.category_id = $2)::numeric(14,2) AS actual
       FROM jtrip.trip_budgets b JOIN jtrip.expense_categories c ON c.id = b.category_id WHERE b.trip_id = $1 AND b.category_id = $2 AND b.scope = 'CATEGORY' AND b.deleted_at IS NULL`,
      [tripId, categoryId],
    );
  }

  /** Every category with its plan and spending. */
  byCategory(tx: Tx, tripId: string): Promise<{ categoryId: string; name: string; icon: string; budgetId: string | null; planned: string; actual: string }[]> {
    return tx.many(
      `SELECT c.id AS "categoryId", c.name, c.icon, b.id AS "budgetId", coalesce(b.amount, 0)::numeric(14,2) AS planned, coalesce(e.actual, 0)::numeric(14,2) AS actual
       FROM jtrip.expense_categories c
       LEFT JOIN jtrip.trip_budgets b ON b.category_id = c.id AND b.trip_id = $1 AND b.scope = 'CATEGORY' AND b.deleted_at IS NULL
       LEFT JOIN (SELECT category_id, sum(base_amount) AS actual FROM jtrip.active_expenses WHERE trip_id = $1 GROUP BY 1) e ON e.category_id = c.id
       WHERE (c.trip_id IS NULL OR c.trip_id = $1) AND (c.deleted_at IS NULL OR e.actual IS NOT NULL) ORDER BY c.sort_order, c.created_at`,
      [tripId],
    );
  }
}
