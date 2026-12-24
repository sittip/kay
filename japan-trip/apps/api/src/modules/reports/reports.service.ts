import { budgetLine, divide, roundMoney, subtract, sum } from '@jtrip/financial-engine';
import type { Report, ReportColumn, ReportType } from '@jtrip/shared-types';
import type { ExportQuery, FilterQuery } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, Where, type Tx } from '../../common/db.js';
import type { AuthUser } from '../../common/http.js';
import { BudgetsRepository } from '../budgets/budgets.repository.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { applyFilter } from '../expenses/expenses.repository.js';
import { SettlementsService } from '../settlements/settlements.service.js';
import { WalletsService } from '../wallets/wallets.service.js';
import { toCsv, toPdf, toXlsx } from './export.js';

type Row = Report['rows'][number];
type Body = Pick<Report, 'title' | 'columns' | 'rows'> & { totals?: Row; note?: string };
interface Ctx { tx: Tx; trip: TripContext; user: AuthUser; q: FilterQuery; w: Where; from: string }
const col = (key: string, label: string, type: ReportColumn['type'] = 'text'): ReportColumn => ({ key, label, type });
const PRIVACY = "Personal expenses of other travelers are private and not included.";

const MIME = { csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };

@Injectable()
export class ReportsService {
  constructor(private readonly db: Db, private readonly budgets: BudgetsRepository, private readonly settlements: SettlementsService, private readonly wallets: WalletsService, private readonly dashboard: DashboardService) {}

  async get(user: AuthUser, tripId: string, type: ReportType, q: FilterQuery): Promise<Report> {
    if (type === 'summary') return this.summary(user, tripId, q);
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId);
      const w = applyFilter(new Where(tripId), q);
      const ctx: Ctx = { tx, trip, user, q, w, from: `FROM jtrip.active_expenses e WHERE e.trip_id = $1 AND ${w.sql}` };
      const build = { daily: this.daily, categories: this.categories, members: this.members, shared: this.shared, budget: this.budget, settlements: this.repayments, 'cash-flow': this.cashFlow, currency: this.currencies }[type];
      return this.finish(trip, type, await build.call(this, ctx));
    });
  }

  async export(user: AuthUser, tripId: string, type: ReportType, { format, ...q }: ExportQuery): Promise<{ data: Buffer; mime: string; name: string }> {
    const r = await this.get(user, tripId, type, q);
    const data = format === 'csv' ? toCsv(r) : format === 'xlsx' ? toXlsx(r) : await toPdf(r);
    return { data, mime: MIME[format], name: `${r.tripName} - ${r.title}.${format}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ') };
  }

  private finish(trip: TripContext, type: ReportType, b: Body): Report {
    return { type, tripName: trip.name, currency: trip.baseCurrency, title: b.title, columns: b.columns, rows: b.rows, totals: b.totals ?? null, note: b.note ?? null };
  }

  private async summary(user: AuthUser, tripId: string, q: FilterQuery): Promise<Report> {
    const d = await this.dashboard.get(user, tripId, q);
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId);
      const w = applyFilter(new Where(tripId), q);
      const t = await tx.one<{ shared: string; personal: string; refunds: string }>(
        `SELECT coalesce(sum(base_amount) FILTER (WHERE type = 'SHARED'), 0)::numeric(14,2) AS shared, coalesce(sum(base_amount) FILTER (WHERE type = 'PERSONAL'), 0)::numeric(14,2) AS personal,
                coalesce(-sum(base_amount) FILTER (WHERE kind = 'REFUND'), 0)::numeric(14,2) AS refunds FROM jtrip.active_expenses e WHERE e.trip_id = $1 AND ${w.sql}`, w.params);
      const base = trip.baseCurrency;
      const c = d.cards;
      const rows: Row[] = [
        ['Total budget', c.totalBudget, base], ['Total expenses', c.totalExpenses, base], [`Total expenses in ${trip.localCurrency}`, c.totalLocal, trip.localCurrency], ['Shared expenses', t.shared, base], ['Your personal expenses', t.personal, base],
        ['Refunds already deducted', t.refunds, base], ['Remaining budget', c.remainingBudget, base], ['Budget used', c.utilization, '%'], [`Daily average over ${c.averageDays} days`, c.dailyAverage, base], ['Cash remaining', c.cashRemaining, base],
        ['Outstanding repayments', c.outstandingSettlement, base], ['Transactions', String(c.transactionCount), ''],
      ].map(([item, value, unit]) => ({ item: item!, value: value ?? null, unit: unit! }));
      return this.finish(trip, 'summary', { title: 'Trip expense summary', columns: [col('item', 'Item'), col('value', 'Value', 'money'), col('unit', 'Unit')], rows, note: `${trip.startDate} to ${trip.endDate}. ${PRIVACY}` });
    });
  }

  private async daily({ tx, trip, w, from }: Ctx): Promise<Body> {
    const rows = await tx.many<{ date: string; count: number; amount: string; local: string; total: string }>(
      `SELECT e.expense_date AS date, count(*) AS count, sum(e.base_amount)::numeric(14,2) AS amount, sum(e.local_amount)::numeric(14,2) AS local,
              (sum(sum(e.base_amount)) OVER (ORDER BY e.expense_date))::numeric(14,2) AS total ${from} GROUP BY 1 ORDER BY 1`, w.params);
    return {
      title: 'Daily expense report',
      columns: [col('date', 'Date', 'date'), col('count', 'Transactions', 'number'), col('local', trip.localCurrency, 'money'), col('amount', trip.baseCurrency, 'money'), col('total', 'Running total', 'money')],
      rows: rows.map((r) => ({ ...r, local: roundMoney(r.local, trip.localCurrency) })),
      totals: { date: 'Total', count: rows.reduce((a, r) => a + r.count, 0), local: roundMoney(sum(rows.map((r) => r.local)), trip.localCurrency), amount: this.total(trip, rows, 'amount'), total: null },
      note: PRIVACY,
    };
  }

  private async categories({ tx, trip, w, from }: Ctx): Promise<Body> {
    const rows = await tx.many<{ category: string; count: number; shared: string; personal: string; total: string }>(
      `SELECT c.name AS category, x.count, x.shared, x.personal, x.total FROM (
         SELECT e.category_id, count(*) AS count, coalesce(sum(e.base_amount) FILTER (WHERE e.type = 'SHARED'), 0)::numeric(14,2) AS shared,
                coalesce(sum(e.base_amount) FILTER (WHERE e.type = 'PERSONAL'), 0)::numeric(14,2) AS personal, sum(e.base_amount)::numeric(14,2) AS total ${from} GROUP BY 1) x
       JOIN jtrip.expense_categories c ON c.id = x.category_id ORDER BY x.total DESC, c.name`, w.params);
    const all = sum(rows.map((r) => r.total));
    return {
      title: 'Category expense report',
      columns: [col('category', 'Category'), col('count', 'Transactions', 'number'), col('shared', 'Shared', 'money'), col('personal', 'Personal', 'money'), col('total', 'Total', 'money'), col('percent', 'Share of total', 'percent')],
      rows: rows.map((r) => ({ ...r, percent: Number(all) ? Number(divide(`${Number(r.total) * 100}`, all)).toFixed(1) : null })),
      totals: { category: 'Total', count: rows.reduce((a, r) => a + r.count, 0), shared: this.total(trip, rows, 'shared'), personal: this.total(trip, rows, 'personal'), total: this.total(trip, rows, 'total'), percent: null },
      note: PRIVACY,
    };
  }

  private async members({ tx, trip, w, from }: Ctx): Promise<Body> {
    const rows = await tx.many<{ member: string; count: number; paid: string; share: string; shared: string; personal: string }>(
      `WITH e AS (SELECT e.id, e.paid_by, e.base_amount, e.type ${from})
       SELECT p.display_name AS member, (SELECT count(*) FROM e WHERE e.paid_by = m.id) AS count,
              (SELECT coalesce(sum(base_amount), 0) FROM e WHERE e.paid_by = m.id AND e.type = 'SHARED')::numeric(14,2) AS paid,
              (SELECT coalesce(sum(s.base_amount), 0) FROM jtrip.expense_splits s JOIN e ON e.id = s.expense_id WHERE s.member_id = m.id AND e.type = 'SHARED')::numeric(14,2) AS share,
              (SELECT coalesce(sum(base_amount), 0) FROM e WHERE e.paid_by = m.id AND e.type = 'PERSONAL')::numeric(14,2) AS personal
       FROM jtrip.trip_members m JOIN jtrip.profiles p ON p.id = m.user_id WHERE m.trip_id = $1 ORDER BY m.joined_at, m.id`, w.params);
    const out = rows.map((r) => ({ member: r.member, count: r.count, paid: r.paid, share: r.share, difference: roundMoney(subtract(r.paid, r.share), trip.baseCurrency), personal: r.personal }));
    return {
      title: 'Individual member report',
      columns: [col('member', 'Traveler'), col('count', 'Transactions', 'number'), col('paid', 'Paid for shared', 'money'), col('share', 'Share of shared', 'money'), col('difference', 'Paid minus share', 'money'), col('personal', 'Personal', 'money')],
      rows: out,
      totals: { member: 'Total', count: out.reduce((a, r) => a + r.count, 0), paid: this.total(trip, out, 'paid'), share: this.total(trip, out, 'share'), difference: null, personal: this.total(trip, out, 'personal') },
      note: `Repayments are in the settlement report. ${PRIVACY}`,
    };
  }

  private async shared({ tx, trip, w, from }: Ctx): Promise<Body> {
    const rows = await tx.many<{ id: string; date: string; name: string; category: string; payer: string; amount: string; currency: string; total: string; shares: Record<string, string> }>(
      `SELECT e.id, e.expense_date AS date, e.name, c.name AS category, p.display_name AS payer, e.amount, e.currency, e.base_amount AS total,
              (SELECT jsonb_object_agg(s.member_id, s.base_amount::text) FROM jtrip.expense_splits s WHERE s.expense_id = e.id) AS shares
       FROM (SELECT e.* ${from} AND e.type = 'SHARED') e JOIN jtrip.expense_categories c ON c.id = e.category_id JOIN jtrip.trip_members m ON m.id = e.paid_by JOIN jtrip.profiles p ON p.id = m.user_id
       ORDER BY e.expense_date, e.created_at`, w.params);
    const members = (await tx.many<{ id: string; name: string }>('SELECT m.id, p.display_name AS name FROM jtrip.trip_members m JOIN jtrip.profiles p ON p.id = m.user_id WHERE m.trip_id = $1 ORDER BY m.joined_at, m.id', [trip.id])).filter((m) => rows.some((r) => r.shares[m.id]));
    const out: Row[] = rows.map(({ id: _, shares, ...r }) => ({ ...r, ...shares }));
    return {
      title: 'Shared expense report',
      columns: [col('date', 'Date', 'date'), col('name', 'Expense'), col('category', 'Category'), col('payer', 'Paid by'), col('amount', 'Amount', 'money'), col('currency', 'Currency'), col('total', trip.baseCurrency, 'money'), ...members.map((m) => col(m.id, m.name, 'money'))],
      rows: out,
      totals: { date: 'Total', total: this.total(trip, out, 'total'), ...Object.fromEntries(members.map((m) => [m.id, this.total(trip, out, m.id)])) },
      note: `The columns named after travelers show each share in ${trip.baseCurrency}.`,
    };
  }

  private async budget({ tx, trip, w, from }: Ctx): Promise<Body> {
    const actual = new Map((await tx.many<{ id: string; v: string }>(`SELECT e.category_id AS id, sum(e.base_amount) AS v ${from} GROUP BY 1`, w.params)).map((r) => [r.id, r.v]));
    const rows = (await this.budgets.byCategory(tx, trip.id)).map((c) => ({ category: c.name, ...budgetLine(c.planned, actual.get(c.categoryId) ?? 0, trip.baseCurrency) })).filter((r) => Number(r.planned) || Number(r.actual));
    const spent = sum(rows.map((r) => r.actual));
    const overall = budgetLine(trip.totalBudget, spent, trip.baseCurrency);
    return {
      title: 'Budget comparison',
      columns: [col('category', 'Category'), col('planned', 'Planned', 'money'), col('actual', 'Actual', 'money'), col('remaining', 'Remaining', 'money'), col('utilization', 'Used', 'percent')],
      rows,
      totals: { category: 'Trip budget', ...overall },
      note: PRIVACY,
    };
  }

  private async repayments({ tx, trip, user, q }: Ctx): Promise<Body> {
    const s = await this.settlements.build(tx, user, trip);
    const names = new Map(s.balances.map((b) => [b.memberId, b.displayName]));
    const rows = s.history.filter((h) => (!q.from || h.settledOn >= q.from) && (!q.to || h.settledOn <= q.to) && (!q.memberId || [h.fromMemberId, h.toMemberId].includes(q.memberId)))
      .map((h) => ({ date: h.settledOn, from: h.fromName, to: h.toName, amount: h.amount, currency: h.currency, total: h.baseAmount, status: h.status.toLowerCase(), notes: h.notes }));
    return {
      title: 'Settlement report',
      columns: [col('date', 'Date', 'date'), col('from', 'From'), col('to', 'To'), col('amount', 'Amount', 'money'), col('currency', 'Currency'), col('total', trip.baseCurrency, 'money'), col('status', 'Status'), col('notes', 'Notes')],
      rows,
      totals: { date: 'Completed', total: this.total(trip, rows.filter((r) => r.status === 'completed'), 'total') },
      note: s.suggestions.length ? `Still to pay: ${s.suggestions.map((t) => `${names.get(t.fromMemberId)} pays ${names.get(t.toMemberId)} ${t.amount} ${trip.baseCurrency}`).join('; ')}.` : 'Everybody is settled up.',
    };
  }

  private async cashFlow({ tx, trip, user, q }: Ctx): Promise<Body> {
    const rows: (Row & { date: string })[] = [];
    for (const wallet of await this.wallets.wallets(tx, trip)) {
      for (const t of await this.wallets.ledger(tx, trip, user.id, wallet.id)) {
        if ((q.from && t.transactionDate < q.from) || (q.to && t.transactionDate > q.to)) continue;
        const out = t.amount.startsWith('-');
        const money = (v: string) => roundMoney(v, wallet.currency);
        rows.push({ date: t.transactionDate, wallet: wallet.name, description: t.description, in: out ? null : money(t.amount), out: out ? money(t.amount.slice(1)) : null, currency: wallet.currency, balance: money(t.balanceAfter) });
      }
    }
    return {
      title: 'Cash flow report',
      columns: [col('date', 'Date', 'date'), col('wallet', 'Wallet'), col('description', 'Description'), col('in', 'In', 'money'), col('out', 'Out', 'money'), col('currency', 'Currency'), col('balance', 'Balance', 'money')],
      rows: rows.reverse().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
      note: 'Your wallets and the wallets shared with the trip.',
    };
  }

  private async currencies({ tx, trip, w, from, q }: Ctx): Promise<Body> {
    const spent = await tx.many<Row>(
      `SELECT 'Expenses' AS kind, e.currency || ' to ${trip.baseCurrency}' AS pair, count(*) AS count, sum(e.amount)::numeric(14,2) AS amount, min(e.exchange_rate)::text AS low, max(e.exchange_rate)::text AS high,
              round(sum(e.base_amount) / nullif(sum(e.amount), 0), 6)::text AS average, sum(e.base_amount)::numeric(14,2) AS total ${from} GROUP BY e.currency ORDER BY e.currency`, w.params);
    const cash = await tx.many<Row>(
      `SELECT 'Cash exchange' AS kind, w.currency || ' to ' || t.counter_currency AS pair, count(*) AS count, sum(t.amount)::numeric(14,2) AS amount, min(t.exchange_rate)::text AS low, max(t.exchange_rate)::text AS high,
              round(sum(t.counter_amount) / sum(t.amount), 6)::text AS average, sum(t.counter_amount)::numeric(14,2) AS total
       FROM jtrip.cash_transactions t JOIN jtrip.cash_wallets w ON w.id = t.wallet_id
       WHERE t.trip_id = $1 AND t.type = 'EXCHANGE_IN' AND t.deleted_at IS NULL AND ($2::date IS NULL OR t.transaction_date >= $2) AND ($3::date IS NULL OR t.transaction_date <= $3) GROUP BY w.currency, t.counter_currency ORDER BY 2`,
      [trip.id, q.from ?? null, q.to ?? null]);
    const trim = (v: unknown) => (typeof v === 'string' ? String(Number(v)) : null);
    return {
      title: 'Currency exchange report',
      columns: [col('kind', 'Source'), col('pair', 'Currencies'), col('count', 'Transactions', 'number'), col('amount', 'Amount', 'money'), col('average', 'Average rate', 'number'), col('low', 'Lowest rate', 'number'), col('high', 'Highest rate', 'number'), col('total', 'Converted', 'money')],
      rows: [...spent, ...cash].map((r) => ({ ...r, average: trim(r.average), low: trim(r.low), high: trim(r.high) })),
      note: `Each expense keeps the rate it was saved with.${trip.exchangeRate ? ` The trip rate is now ${Number(trip.exchangeRate)}${trip.rateLocked ? ' and locked' : ''}.` : ''}`,
    };
  }

  private total(trip: TripContext, rows: Row[], key: string): string {
    return roundMoney(sum(rows.map((r) => r[key] ?? 0)), trip.baseCurrency);
  }
}
