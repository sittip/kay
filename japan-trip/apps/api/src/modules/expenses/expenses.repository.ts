import type { Expense, ExpenseDetail, Page, RateSource, Role } from '@jtrip/shared-types';
import type { ExpenseQuery, FilterQuery } from '@jtrip/validation';
import type { SplitShare } from '@jtrip/financial-engine';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../common/db.js';
import { Where } from '../../common/db.js';

/** The filters shared by the expense list, the dashboard and the reports. `memberId` is who paid. */
export const applyFilter = (w: Where, q: FilterQuery, e = 'e'): Where =>
  w.and(`${e}.expense_date >= $?`, q.from).and(`${e}.expense_date <= $?`, q.to).and(`${e}.paid_by = $?`, q.memberId).and(`${e}.category_id = $?`, q.categoryId).and(`${e}.type = $?`, q.type);

/** $1 = trip, $2 = the user's member id, $3 = user id, $4 = role */
const SELECT = `
  SELECT e.id, e.trip_id AS "tripId", e.kind, e.refund_of_id AS "refundOfId", e.name, e.category_id AS "categoryId", c.name AS "categoryName", c.icon AS "categoryIcon",
         e.expense_date AS "expenseDate", e.amount, e.currency, e.exchange_rate AS "exchangeRate", e.rate_source AS "rateSource", e.base_amount AS "baseAmount", e.local_amount AS "localAmount",
         e.paid_by AS "paidBy", payer.display_name AS "paidByName", e.payment_method_id AS "paymentMethodId", pm.name AS "paymentMethodName", e.wallet_id AS "walletId",
         e.type, e.split_method AS "splitMethod", e.notes, e.status, e.void_reason AS "voidReason", e.version, e.created_by AS "createdBy", creator.display_name AS "createdByName",
         e.created_at AS "createdAt", e.updated_at AS "updatedAt",
         coalesce((SELECT s.base_amount FROM jtrip.expense_splits s WHERE s.expense_id = e.id AND s.member_id = $2), 0)::numeric(14,2) AS "myShare",
         coalesce((SELECT -sum(r.amount) FROM jtrip.active_expenses r WHERE r.refund_of_id = e.id), 0)::numeric(14,2) AS "refundedAmount",
         (SELECT count(*) FROM jtrip.expense_attachments a WHERE a.expense_id = e.id AND a.deleted_at IS NULL) AS "attachmentCount",
         (e.status = 'ACTIVE' AND ($4 IN ('OWNER', 'ADMIN') OR ($4 = 'EDITOR' AND (e.created_by = $3 OR e.paid_by = $2)))) AS "canEdit"
  FROM jtrip.expenses e
  JOIN jtrip.expense_categories c ON c.id = e.category_id
  JOIN jtrip.payment_methods pm ON pm.id = e.payment_method_id
  JOIN jtrip.trip_members pay ON pay.id = e.paid_by JOIN jtrip.profiles payer ON payer.id = pay.user_id
  JOIN jtrip.profiles creator ON creator.id = e.created_by
  WHERE e.trip_id = $1 AND e.deleted_at IS NULL`;
export interface Viewer { id: string; memberId: string; userId: string; role: Role }
const viewerParams = (v: Viewer) => [v.id, v.memberId, v.userId, v.role];

export interface ExpenseValues {
  name: string; categoryId: string; expenseDate: string; amount: string; currency: string; exchangeRate: string; rateSource: RateSource; baseAmount: string; localAmount: string;
  paidBy: string; paymentMethodId: string; walletId: string | null; type: string; splitMethod: string; notes: string | null;
}
const columns = (v: ExpenseValues) => [v.name, v.categoryId, v.expenseDate, v.amount, v.currency, v.exchangeRate, v.rateSource, v.baseAmount, v.localAmount, v.paidBy, v.paymentMethodId, v.walletId, v.type, v.splitMethod, v.notes];

@Injectable()
export class ExpensesRepository {
  async list(tx: Tx, v: Viewer, q: ExpenseQuery, onlyTransport = false): Promise<Page<Expense>> {
    const w = applyFilter(new Where(...viewerParams(v)), q).and('e.payment_method_id = $?', q.paymentMethodId).and('e.status = $?', q.status);
    if (q.search) w.and(`(e.name ILIKE $? OR e.notes ILIKE $?)`, `%${q.search.replace(/[\\%_]/g, '\\$&')}%`);
    if (onlyTransport) w.and('EXISTS (SELECT 1 FROM jtrip.transport_expenses t WHERE t.expense_id = coalesce(e.refund_of_id, e.id))');
    const sort = { date: 'e.expense_date', amount: 'e.base_amount', name: 'lower(e.name)', created: 'e.created_at' }[q.sort];
    const dir = q.order === 'asc' ? 'ASC' : 'DESC';
    const items = await tx.many<Expense>(`${SELECT} AND ${w.sql} ORDER BY ${sort} ${dir}, e.created_at ${dir}, e.id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`, w.params);
    const { total } = await tx.one<{ total: number }>(`SELECT count(*) AS total FROM (${SELECT} AND ${w.sql}) x`, w.params);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  find(tx: Tx, v: Viewer, id: string): Promise<Expense | undefined> {
    return tx.maybe<Expense>(`${SELECT} AND e.id = $5`, [...viewerParams(v), id]);
  }

  async detail(tx: Tx, e: Expense): Promise<ExpenseDetail> {
    const splits = await tx.many<ExpenseDetail['splits'][number]>(
      `SELECT s.member_id AS "memberId", p.display_name AS "displayName", s.percentage, s.amount, s.base_amount AS "baseAmount"
       FROM jtrip.expense_splits s JOIN jtrip.trip_members m ON m.id = s.member_id JOIN jtrip.profiles p ON p.id = m.user_id WHERE s.expense_id = $1 ORDER BY m.joined_at, m.id`, [e.id]);
    const attachments = await tx.many<ExpenseDetail['attachments'][number]>(
      `SELECT id, file_name AS "fileName", mime_type AS "mimeType", size_bytes AS "sizeBytes", created_at AS "createdAt" FROM jtrip.expense_attachments WHERE expense_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [e.id]);
    const refunds = await tx.many<ExpenseDetail['refunds'][number]>(`SELECT id, name, amount, expense_date AS "expenseDate", status FROM jtrip.expenses WHERE refund_of_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [e.id]);
    const transport = (await tx.maybe<NonNullable<ExpenseDetail['transport']>>('SELECT id, mode, provider, origin, destination FROM jtrip.transport_expenses WHERE expense_id = $1', [e.id])) ?? null;
    return { ...e, splits, attachments, refunds, transport };
  }

  /** Trip of an expense the caller may see. */
  tripOf(tx: Tx, id: string): Promise<{ tripId: string } | undefined> {
    return tx.maybe(`SELECT trip_id AS "tripId" FROM jtrip.expenses WHERE id = $1 AND deleted_at IS NULL`, [id]);
  }

  byRequest(tx: Tx, userId: string, requestId: string): Promise<{ id: string; tripId: string } | undefined> {
    return tx.maybe(`SELECT id, trip_id AS "tripId" FROM jtrip.expenses WHERE created_by = $1 AND client_request_id = $2`, [userId, requestId]);
  }

  async insert(tx: Tx, tripId: string, userId: string, v: ExpenseValues, o: { refundOfId?: string; clientRequestId?: string | undefined } = {}): Promise<string> {
    const { id } = await tx.one<{ id: string }>(
      `INSERT INTO jtrip.expenses (name, category_id, expense_date, amount, currency, exchange_rate, rate_source, base_amount, local_amount, paid_by, payment_method_id, wallet_id, type, split_method, notes,
                                   trip_id, created_by, kind, refund_of_id, client_request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING id`,
      [...columns(v), tripId, userId, o.refundOfId ? 'REFUND' : 'EXPENSE', o.refundOfId ?? null, o.clientRequestId ?? null],
    );
    return id;
  }

  /** False when somebody saved a newer version first. */
  async update(tx: Tx, id: string, version: number, v: ExpenseValues): Promise<boolean> {
    return (await tx.run(
      `UPDATE jtrip.expenses SET name = $1, category_id = $2, expense_date = $3, amount = $4, currency = $5, exchange_rate = $6, rate_source = $7, base_amount = $8, local_amount = $9,
              paid_by = $10, payment_method_id = $11, wallet_id = $12, type = $13, split_method = $14, notes = $15, version = version + 1
       WHERE id = $16 AND version = $17 AND status = 'ACTIVE' AND deleted_at IS NULL`,
      [...columns(v), id, version],
    )) === 1;
  }

  async replaceSplits(tx: Tx, tripId: string, expenseId: string, splits: SplitShare[]): Promise<void> {
    await tx.run('DELETE FROM jtrip.expense_splits WHERE expense_id = $1', [expenseId]);
    await tx.run(
      `INSERT INTO jtrip.expense_splits (trip_id, expense_id, member_id, percentage, amount, base_amount)
       SELECT $1, $2, x.m, x.p, x.a, x.b FROM unnest($3::uuid[], $4::numeric[], $5::numeric[], $6::numeric[]) AS x(m, p, a, b)`,
      [tripId, expenseId, splits.map((s) => s.memberId), splits.map((s) => s.percentage), splits.map((s) => s.amount), splits.map((s) => s.baseAmount)],
    );
  }

  /** What is left of each share after the refunds that still count. */
  remainingShares(tx: Tx, expenseId: string): Promise<{ memberId: string; amount: string; baseAmount: string }[]> {
    return tx.many(
      `SELECT s.member_id AS "memberId", sum(s.amount) AS amount, sum(s.base_amount) AS "baseAmount" FROM jtrip.expense_splits s
       JOIN jtrip.active_expenses e ON e.id = s.expense_id WHERE e.id = $1 OR e.refund_of_id = $1 GROUP BY s.member_id`,
      [expenseId],
    );
  }

  async close(tx: Tx, id: string, userId: string, reason: string | null): Promise<void> {
    if (reason === null) await tx.run('UPDATE jtrip.expenses SET deleted_at = now(), version = version + 1 WHERE id = $1', [id]);
    else await tx.run(`UPDATE jtrip.expenses SET status = 'VOIDED', void_reason = $2, voided_at = now(), voided_by = $3, version = version + 1 WHERE id = $1`, [id, reason, userId]);
  }
}
