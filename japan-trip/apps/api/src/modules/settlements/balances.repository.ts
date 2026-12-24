import { netBalance } from '@jtrip/financial-engine';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../common/db.js';

export interface BalanceRow { memberId: string; userId: string; displayName: string; active: boolean; paid: string; share: string; settledOut: string; settledIn: string; net: string; pendingOut: string; pendingIn: string }

/**
 * Balances in the trip's base currency. Shared expenses only: a personal expense is paid and consumed
 * by the same traveler, so it nets to zero and stays invisible to the others.
 */
@Injectable()
export class BalancesRepository {
  async list(tx: Tx, tripId: string): Promise<BalanceRow[]> {
    const rows = await tx.many<Omit<BalanceRow, 'net'>>(
      `WITH shared AS (SELECT id, paid_by, base_amount FROM jtrip.active_expenses WHERE trip_id = $1 AND type = 'SHARED'),
            paid   AS (SELECT paid_by AS m, sum(base_amount) AS v FROM shared GROUP BY 1),
            share  AS (SELECT s.member_id AS m, sum(s.base_amount) AS v FROM jtrip.expense_splits s JOIN shared e ON e.id = s.expense_id GROUP BY 1),
            sent   AS (SELECT from_member_id AS m, sum(base_amount) FILTER (WHERE status = 'COMPLETED') AS v, sum(base_amount) FILTER (WHERE status = 'PENDING') AS p FROM jtrip.settlements WHERE trip_id = $1 GROUP BY 1),
            got    AS (SELECT to_member_id AS m, sum(base_amount) FILTER (WHERE status = 'COMPLETED') AS v, sum(base_amount) FILTER (WHERE status = 'PENDING') AS p FROM jtrip.settlements WHERE trip_id = $1 GROUP BY 1)
       SELECT m.id AS "memberId", m.user_id AS "userId", p.display_name AS "displayName", m.status = 'ACTIVE' AS active,
              coalesce(paid.v, 0)::numeric(14,2) AS paid, coalesce(share.v, 0)::numeric(14,2) AS share,
              coalesce(sent.v, 0)::numeric(14,2) AS "settledOut", coalesce(got.v, 0)::numeric(14,2) AS "settledIn",
              coalesce(sent.p, 0)::numeric(14,2) AS "pendingOut", coalesce(got.p, 0)::numeric(14,2) AS "pendingIn"
       FROM jtrip.trip_members m JOIN jtrip.profiles p ON p.id = m.user_id
       LEFT JOIN paid ON paid.m = m.id LEFT JOIN share ON share.m = m.id LEFT JOIN sent ON sent.m = m.id LEFT JOIN got ON got.m = m.id
       WHERE m.trip_id = $1 ORDER BY m.joined_at, m.id`,
      [tripId],
    );
    return rows.map((r) => ({ ...r, net: netBalance(r) }));
  }
}
