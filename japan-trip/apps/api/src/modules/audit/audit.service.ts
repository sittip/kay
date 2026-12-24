import type { AuditEntry, Page } from '@jtrip/shared-types';
import type { PageQuery } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess } from '../../common/access.js';
import { Db } from '../../common/db.js';
import type { AuthUser } from '../../common/http.js';

type Data = Record<string, unknown> | null;
const ENTITY: Record<string, string> = {
  trips: 'trip', trip_members: 'member', trip_invitations: 'invitation', trip_budgets: 'budget', expenses: 'expense', expense_attachments: 'receipt', transport_expenses: 'transport details', settlements: 'repayment',
  cash_wallets: 'cash wallet', cash_transactions: 'cash transaction', shopping_items: 'shopping item', expense_categories: 'category', payment_methods: 'payment method', exchange_rates: 'exchange rate',
};
const HIDDEN = /(^id|_id|_by|_at|_path|^version)$/;
const show = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function describe(action: string, table: string, before: Data, after: Data): Pick<AuditEntry, 'summary' | 'changes'> {
  const row = after ?? before ?? {};
  const label = row.name ?? row.product_name ?? row.file_name ?? row.email ?? (row.amount ? `${show(row.amount)}${row.currency ? ` ${show(row.currency)}` : ''}` : null);
  const closed = action === 'UPDATE' && ((!before?.deleted_at && after?.deleted_at) || (before?.status !== 'REMOVED' && after?.status === 'REMOVED'));
  const voided = action === 'UPDATE' && before?.status !== 'VOIDED' && after?.status === 'VOIDED';
  const verb = action === 'INSERT' ? 'Added' : action === 'DELETE' || closed ? 'Removed' : voided ? 'Voided' : 'Changed';
  const changes = action !== 'UPDATE' || closed ? [] : Object.keys(after ?? {}).filter((k) => !HIDDEN.test(k) && show(before?.[k]) !== show(after?.[k])).map((k) => ({ field: k.replaceAll('_', ' '), from: show(before?.[k]), to: show(after?.[k]) }));
  return { summary: `${verb} ${ENTITY[table] ?? table}${label ? `: ${String(label)}` : ''}`, changes };
}

@Injectable()
export class AuditService {
  constructor(private readonly db: Db) {}

  /** The policy on audit_logs decides what is returned: admins see the trip, others see themselves, private rows only their owner. */
  list(user: AuthUser, tripId: string, q: PageQuery, memberId?: string): Promise<Page<AuditEntry>> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId);
      const where = `a.trip_id = $1 AND a.entity_type <> 'expense_splits' AND ($2::uuid IS NULL OR a.actor_id = (SELECT user_id FROM jtrip.trip_members WHERE id = $2 AND trip_id = $1))`;
      const params = [tripId, memberId ?? null];
      const rows = await tx.many<{ id: string; actorName: string | null; action: AuditEntry['action']; entityType: string; entityId: string; before: Data; after: Data; createdAt: string }>(
        `SELECT a.id, p.display_name AS "actorName", a.action, a.entity_type AS "entityType", a.entity_id AS "entityId", a.old_data AS before, a.new_data AS after, a.created_at AS "createdAt"
         FROM jtrip.audit_logs a LEFT JOIN jtrip.profiles p ON p.id = a.actor_id WHERE ${where} ORDER BY a.created_at DESC, a.id LIMIT $3 OFFSET $4`,
        [...params, q.pageSize, (q.page - 1) * q.pageSize],
      );
      const { total } = await tx.one<{ total: number }>(`SELECT count(*) AS total FROM jtrip.audit_logs a WHERE ${where}`, params);
      return { items: rows.map(({ before, after, ...r }) => ({ ...r, ...describe(r.action, r.entityType, before, after) })), total, page: q.page, pageSize: q.pageSize };
    });
  }
}
