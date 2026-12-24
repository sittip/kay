import { compare, convert, convertBack, impliedRate, refundExpense, roundMoney, splitExpense, subtract, type SplitShare } from '@jtrip/financial-engine';
import type { Attachment, Currency, Expense, ExpenseDetail, Page, Role } from '@jtrip/shared-types';
import type { CreateExpenseInput, ExpenseQuery, RefundExpenseInput, UpdateExpenseInput, VoidExpenseInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, type Tx } from '../../common/db.js';
import { conflict, forbidden, invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { Storage, type FileType } from '../../common/storage.js';
import { BudgetsRepository } from '../budgets/budgets.repository.js';
import { CurrencyService, type ResolvedRate } from '../currency/currency.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { CashRepository } from '../wallets/cash.repository.js';
import { ExpensesRepository, type ExpenseValues, type Viewer } from './expenses.repository.js';

type SaveInput = Omit<CreateExpenseInput, 'clientRequestId'>;
export const viewer = (trip: TripContext, user: AuthUser): Viewer => ({ id: trip.id, memberId: trip.memberId, userId: user.id, role: trip.role });
const MAX_ATTACHMENTS = 10;

@Injectable()
export class ExpensesService {
  constructor(
    private readonly db: Db, private readonly expenses: ExpensesRepository, private readonly cash: CashRepository, private readonly currency: CurrencyService,
    private readonly notifications: NotificationsService, private readonly budgets: BudgetsRepository, private readonly storage: Storage,
  ) {}

  list(user: AuthUser, tripId: string, q: ExpenseQuery): Promise<Page<Expense>> {
    return this.db.asUser(user.id, async (tx) => this.expenses.list(tx, viewer(await tripAccess(tx, user.id, tripId), user), q));
  }

  get(user: AuthUser, id: string): Promise<ExpenseDetail> {
    return this.db.asUser(user.id, async (tx) => {
      const { trip, expense } = await this.open(tx, user, id, 'VIEWER');
      return this.expenses.detail(tx, (await this.expenses.find(tx, viewer(trip, user), expense.id))!);
    });
  }

  async create(user: AuthUser, tripId: string, input: CreateExpenseInput): Promise<ExpenseDetail> {
    await this.currency.prepare(user, tripId, input.currency, input.expenseDate, input.exchangeRate);
    return this.db.asUser(user.id, (tx) => this.createIn(tx, user, tripId, input));
  }

  /** Used by transport and shopping too: they add their own row in the same transaction. */
  async createIn(tx: Tx, user: AuthUser, tripId: string, input: CreateExpenseInput, after?: (id: string, trip: TripContext) => Promise<void>): Promise<ExpenseDetail> {
    const trip = await tripAccess(tx, user.id, tripId, 'EDITOR');
    await tx.lockTrip(tripId);
    if (input.clientRequestId) {
      const existing = await this.expenses.byRequest(tx, user.id, input.clientRequestId);
      if (existing) {
        if (existing.tripId !== tripId) throw conflict('REQUEST_ID_USED', 'This request id was used in another trip');
        return this.load(tx, user, trip, existing.id);
      }
    }
    const { values, splits } = await this.evaluate(tx, trip, input);
    const id = await this.expenses.insert(tx, tripId, user.id, values, { clientRequestId: input.clientRequestId });
    await this.expenses.replaceSplits(tx, tripId, id, splits);
    await this.syncCash(tx, user, tripId, id, null, values);
    await after?.(id, trip);
    await this.notifyShared(tx, user, trip, id, values, splits);
    await this.warnBudget(tx, user, trip, values);
    return this.load(tx, user, trip, id);
  }

  async update(user: AuthUser, id: string, input: UpdateExpenseInput): Promise<ExpenseDetail> {
    const before = await this.db.asUser(user.id, async (tx) => (await this.open(tx, user, id, 'EDITOR')).expense);
    if (before.currency !== input.currency) await this.currency.prepare(user, before.tripId, input.currency, input.expenseDate, input.exchangeRate);
    return this.db.asUser(user.id, async (tx) => {
      const { trip } = await this.open(tx, user, id, 'EDITOR');
      await tx.lockTrip(trip.id);
      const { expense } = await this.open(tx, user, id, 'EDITOR'); // again, now that nobody else can write
      this.assertEditable(expense);
      if (expense.kind === 'REFUND') throw invalid('REFUND_FIXED', 'A refund cannot be edited. Void it and record a new one');
      if (expense.version !== input.version) throw conflict('VERSION_CONFLICT', 'Someone changed this expense while you were editing. Reload it and try again');
      if (compare(expense.refundedAmount, 0) > 0) throw invalid('HAS_REFUNDS', 'This expense has a refund. Void the refund before you edit it');
      const { values, splits } = await this.evaluate(tx, trip, input, expense);
      if (!(await this.expenses.update(tx, id, input.version, values))) throw conflict('VERSION_CONFLICT', 'Someone changed this expense while you were editing. Reload it and try again');
      await this.expenses.replaceSplits(tx, trip.id, id, splits);
      await this.syncCash(tx, user, trip.id, id, expense.walletId, values);
      return this.load(tx, user, trip, id);
    });
  }

  void(user: AuthUser, id: string, { reason }: VoidExpenseInput): Promise<void> {
    return this.close(user, id, reason);
  }
  remove(user: AuthUser, id: string): Promise<void> {
    return this.close(user, id, null);
  }

  /** A negative expense linked to the original: same payer, rate and proportions. */
  async refund(user: AuthUser, id: string, input: RefundExpenseInput): Promise<ExpenseDetail> {
    return this.db.asUser(user.id, async (tx) => {
      const { trip } = await this.open(tx, user, id, 'EDITOR');
      await tx.lockTrip(trip.id);
      const { expense } = await this.open(tx, user, id, 'EDITOR');
      if (input.clientRequestId) {
        const existing = await this.expenses.byRequest(tx, user.id, input.clientRequestId);
        if (existing) return this.load(tx, user, trip, existing.id);
      }
      this.assertEditable(expense);
      if (expense.kind === 'REFUND') throw invalid('REFUND_FIXED', 'A refund cannot be refunded');
      const r = refundExpense({ amount: input.amount, currency: expense.currency, rate: expense.exchangeRate, baseCurrency: trip.baseCurrency, remaining: await this.expenses.remainingShares(tx, id) });
      const values: ExpenseValues = {
        ...expense, name: `Refund: ${expense.name}`.slice(0, 160), expenseDate: input.expenseDate, amount: r.amount, baseAmount: r.baseAmount, localAmount: convert(expense.localAmount, impliedRate(r.amount, expense.amount), trip.localCurrency), notes: input.notes,
      };
      const refundId = await this.expenses.insert(tx, trip.id, user.id, values, { refundOfId: id, clientRequestId: input.clientRequestId });
      await this.expenses.replaceSplits(tx, trip.id, refundId, r.splits);
      await this.syncCash(tx, user, trip.id, refundId, null, values, 'REFUND');
      return this.load(tx, user, trip, refundId);
    });
  }

  // ── Receipts ─────────────────────────────────────────────────────────────────────────────────
  async addAttachment(user: AuthUser, id: string, file: Express.Multer.File | undefined): Promise<Attachment> {
    const tripId = await this.db.asUser(user.id, async (tx) => {
      const { expense } = await this.open(tx, user, id, 'EDITOR');
      this.assertEditable(expense);
      if (expense.attachmentCount >= MAX_ATTACHMENTS) throw invalid('TOO_MANY_FILES', `An expense can hold ${MAX_ATTACHMENTS} files`);
      return expense.tripId;
    });
    const { data, type } = this.storage.check(file, true);
    const path = await this.storage.save(tripId, data, type);
    try {
      return await this.db.asUser(user.id, (tx) =>
        tx.one<Attachment>(
          `INSERT INTO jtrip.expense_attachments (trip_id, expense_id, storage_path, file_name, mime_type, size_bytes, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, file_name AS "fileName", mime_type AS "mimeType", size_bytes AS "sizeBytes", created_at AS "createdAt"`,
          // multer decodes names as latin1; browsers send UTF-8
          [tripId, id, path, Buffer.from(file!.originalname, 'latin1').toString('utf8').slice(0, 200) || 'receipt', type, data.length, user.id],
        ),
      );
    } catch (e) {
      await this.storage.remove(path).catch(() => undefined);
      throw e;
    }
  }

  async attachment(user: AuthUser, id: string): Promise<{ data: Buffer; type: FileType; name: string }> {
    const a = await this.db.asUser(user.id, async (tx) => {
      const row = await tx.maybe<{ path: string; type: FileType; name: string; expenseId: string }>(`SELECT storage_path AS path, mime_type AS type, file_name AS name, expense_id AS "expenseId" FROM jtrip.expense_attachments WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!row) throw notFound('File');
      await this.open(tx, user, row.expenseId, 'VIEWER');
      return row;
    });
    return { data: await this.storage.read(a.path), type: a.type, name: a.name };
  }

  async removeAttachment(user: AuthUser, id: string): Promise<void> {
    const path = await this.db.asUser(user.id, async (tx) => {
      const row = await tx.maybe<{ path: string; expenseId: string }>(`SELECT storage_path AS path, expense_id AS "expenseId" FROM jtrip.expense_attachments WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!row) throw notFound('File');
      this.assertEditable((await this.open(tx, user, row.expenseId, 'EDITOR')).expense);
      await tx.run('UPDATE jtrip.expense_attachments SET deleted_at = now() WHERE id = $1', [id]);
      return row.path;
    });
    await this.storage.remove(path).catch(() => undefined);
  }

  // ── Rules ────────────────────────────────────────────────────────────────────────────────────
  /** Everything financial is computed here from checked input; no client-side result is accepted. */
  private async evaluate(tx: Tx, trip: TripContext, i: SaveInput, previous?: Expense): Promise<{ values: ExpenseValues; splits: SplitShare[] }> {
    const personal = i.type === 'PERSONAL';
    if (personal && i.paidBy !== trip.memberId) throw invalid('PERSONAL_PAYER', 'A personal expense is always paid by yourself');
    const participants = personal ? [{ memberId: trip.memberId }] : i.participants;
    const splitMethod = personal ? 'INDIVIDUAL' : i.splitMethod;

    const active = new Set((await tx.many<{ id: string }>(`SELECT id FROM jtrip.trip_members WHERE trip_id = $1 AND status = 'ACTIVE'`, [trip.id])).map((m) => m.id));
    if (!active.has(i.paidBy)) throw invalid('INVALID_PAYER', 'The payer is not an active member of this trip');
    if (participants.some((p) => !active.has(p.memberId))) throw invalid('INVALID_PARTICIPANT', 'Everyone who shares an expense must be an active member of this trip');

    const category = await tx.maybe('SELECT 1 FROM jtrip.expense_categories WHERE id = $1 AND (trip_id IS NULL OR trip_id = $2) AND deleted_at IS NULL', [i.categoryId, trip.id]);
    if (!category) throw invalid('INVALID_CATEGORY', 'This category does not exist in this trip');
    const method = await tx.maybe<{ type: string }>('SELECT type FROM jtrip.payment_methods WHERE id = $1 AND (trip_id IS NULL OR trip_id = $2) AND deleted_at IS NULL', [i.paymentMethodId, trip.id]);
    if (!method) throw invalid('INVALID_PAYMENT_METHOD', 'This payment method does not exist in this trip');
    if (i.walletId) {
      if (method.type !== 'CASH') throw invalid('WALLET_NEEDS_CASH', 'Only cash payments come out of a cash wallet');
      const wallet = await this.cash.wallet(tx, trip.id, i.walletId);
      if (!wallet) throw invalid('INVALID_WALLET', 'This wallet does not exist, or is private to someone else');
      if (wallet.currency !== i.currency) throw invalid('WALLET_CURRENCY', `${wallet.name} holds ${wallet.currency}, but the expense is in ${i.currency}`);
      if (!wallet.isShared && wallet.ownerMemberId !== i.paidBy) throw invalid('WALLET_OWNER', 'A private wallet can only pay for its owner');
    }

    const stored: ResolvedRate | undefined = previous?.currency === i.currency ? { rate: previous.exchangeRate, source: previous.rateSource } : undefined;
    const { rate, source } = await this.currency.resolve(tx, trip, i.currency, i.expenseDate, i.exchangeRate, stored);
    const baseAmount = convert(i.amount, rate, trip.baseCurrency);
    if (compare(baseAmount, 0) <= 0) throw invalid('AMOUNT_TOO_SMALL', `This is less than the smallest unit of ${trip.baseCurrency}`);
    const unchanged = stored && compare(previous!.amount, i.amount) === 0 && compare(previous!.exchangeRate, rate) === 0;
    const localAmount = unchanged ? previous!.localAmount : await this.local(tx, trip, i, baseAmount);
    return {
      values: {
        name: i.name, categoryId: i.categoryId, expenseDate: i.expenseDate, amount: roundMoney(i.amount, i.currency), currency: i.currency, exchangeRate: rate, rateSource: source, baseAmount,
        localAmount, paidBy: i.paidBy, paymentMethodId: i.paymentMethodId, walletId: i.walletId ?? null, type: i.type, splitMethod, notes: i.notes,
      },
      splits: splitExpense({ method: splitMethod, amount: i.amount, currency: i.currency, baseAmount, baseCurrency: trip.baseCurrency, participants }),
    };
  }

  /** Value in the local currency (JPY = THB / rate). 0 when no rate is known at all. */
  private async local(tx: Tx, trip: TripContext, e: { currency: Currency; amount: string }, baseAmount: string): Promise<string> {
    if (e.currency === trip.localCurrency) return roundMoney(e.amount, trip.localCurrency);
    const rate = await this.currency.current(tx, trip, trip.localCurrency);
    return rate ? convertBack(baseAmount, rate, trip.localCurrency) : '0';
  }

  private async syncCash(tx: Tx, user: AuthUser, tripId: string, expenseId: string, previous: string | null, v: ExpenseValues, type: 'EXPENSE' | 'REFUND' = 'EXPENSE'): Promise<void> {
    if (type === 'REFUND' && v.walletId && !(await this.cash.wallet(tx, tripId, v.walletId))) throw forbidden('This was paid from a private cash wallet. Only its owner can refund it', 'WALLET_PRIVATE');
    await this.cash.syncExpense(tx, expenseId, previous, v.walletId ? { tripId, walletId: v.walletId, type, amount: subtract(0, v.amount), date: v.expenseDate, userId: user.id, expenseId } : null);
  }

  private async close(user: AuthUser, id: string, reason: string | null): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      const { trip } = await this.open(tx, user, id, 'EDITOR');
      await tx.lockTrip(trip.id);
      const { expense } = await this.open(tx, user, id, 'EDITOR');
      if (reason !== null || expense.status === 'ACTIVE') this.assertEditable(expense);
      else if (trip.role === 'EDITOR' && expense.createdBy !== user.id && expense.paidBy !== trip.memberId) throw forbidden();
      if (compare(expense.refundedAmount, 0) > 0) throw invalid('HAS_REFUNDS', 'This expense has a refund. Void or delete the refund first');
      if (expense.status === 'ACTIVE') await this.cash.syncExpense(tx, id, expense.walletId, null);
      await this.expenses.close(tx, id, user.id, reason);
    });
  }

  private assertEditable(e: Expense): void {
    if (e.status === 'VOIDED') throw invalid('EXPENSE_VOIDED', 'This expense is void');
    if (!e.canEdit) throw forbidden('You can only change expenses you added or paid for');
  }

  private async open(tx: Tx, user: AuthUser, id: string, min: Role): Promise<{ trip: TripContext; expense: Expense }> {
    const ref = await this.expenses.tripOf(tx, id);
    if (!ref) throw notFound('Expense');
    const trip = await tripAccess(tx, user.id, ref.tripId, min);
    const expense = await this.expenses.find(tx, viewer(trip, user), id);
    if (!expense) throw notFound('Expense');
    return { trip, expense };
  }

  private async load(tx: Tx, user: AuthUser, trip: TripContext, id: string): Promise<ExpenseDetail> {
    const e = await this.expenses.find(tx, viewer(trip, user), id);
    if (!e) throw notFound('Expense');
    return this.expenses.detail(tx, e);
  }

  private async notifyShared(tx: Tx, user: AuthUser, trip: TripContext, id: string, v: ExpenseValues, splits: SplitShare[]): Promise<void> {
    if (v.type !== 'SHARED') return;
    const users = await tx.many<{ id: string; userId: string }>('SELECT id, user_id AS "userId" FROM jtrip.trip_members WHERE trip_id = $1', [trip.id]);
    for (const s of splits) {
      const userId = users.find((u) => u.id === s.memberId)!.userId;
      if (userId === user.id) continue;
      await this.notifications.send(tx, [userId], { tripId: trip.id, type: 'EXPENSE_SHARED', title: 'New shared expense', body: `${user.displayName} added ${v.name}. Your share is ${s.baseAmount} ${trip.baseCurrency}`, link: `/trips/${trip.id}/expenses/${id}` });
    }
  }

  /** Tells the person who added the expense when it pushes a category past 80% or 100% of its budget. */
  private async warnBudget(tx: Tx, user: AuthUser, trip: TripContext, v: ExpenseValues): Promise<void> {
    const b = await this.budgets.category(tx, trip.id, v.categoryId);
    if (!b || compare(b.amount, 0) === 0) return;
    const percent = (n: string) => (Number(n) / Number(b.amount)) * 100;
    const [before, after] = [percent(subtract(b.actual, v.baseAmount)), percent(b.actual)];
    const crossed = [100, 80].find((t) => before < t && after >= t);
    if (!crossed) return;
    await this.notifications.send(tx, [user.id], {
      tripId: trip.id, type: 'BUDGET', title: crossed === 100 ? 'Budget used up' : 'Budget almost used', body: `${b.name} is at ${Math.round(after)}% of its budget in ${trip.name}`, link: `/trips/${trip.id}/budget`,
    });
  }
}
