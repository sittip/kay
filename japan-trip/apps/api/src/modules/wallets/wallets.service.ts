import { randomUUID } from 'node:crypto';
import { compare, convert, hasValidScale, impliedRate, subtract } from '@jtrip/financial-engine';
import type { CashTransaction, Wallet } from '@jtrip/shared-types';
import type { CashExchangeInput, CashMovementInput, CreateWalletInput, UpdateWalletInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, setClause, type Tx } from '../../common/db.js';
import { forbidden, invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { CurrencyService } from '../currency/currency.service.js';
import { CashRepository } from './cash.repository.js';

@Injectable()
export class WalletsService {
  constructor(private readonly db: Db, private readonly cash: CashRepository, private readonly currency: CurrencyService) {}

  list(user: AuthUser, tripId: string): Promise<Wallet[]> {
    return this.db.asUser(user.id, async (tx) => this.wallets(tx, await tripAccess(tx, user.id, tripId)));
  }

  async wallets(tx: Tx, trip: TripContext): Promise<Wallet[]> {
    const rows = await tx.many<Omit<Wallet, 'baseBalance'>>(
      `SELECT w.id, w.name, w.currency, w.is_shared AS "isShared", w.owner_member_id AS "ownerMemberId", p.display_name AS "ownerName", w.owner_member_id = $2 AS "isMine",
              coalesce((SELECT sum(t.amount) FROM jtrip.cash_transactions t WHERE t.wallet_id = w.id AND t.deleted_at IS NULL), 0)::numeric(14,2) AS balance
       FROM jtrip.cash_wallets w JOIN jtrip.trip_members m ON m.id = w.owner_member_id JOIN jtrip.profiles p ON p.id = m.user_id
       WHERE w.trip_id = $1 AND w.deleted_at IS NULL ORDER BY w.created_at`,
      [trip.id, trip.memberId],
    );
    const out: Wallet[] = [];
    for (const w of rows) {
      const rate = await this.currency.current(tx, trip, w.currency);
      out.push({ ...w, baseBalance: rate && convert(w.balance, rate, trip.baseCurrency) });
    }
    return out;
  }

  create(user: AuthUser, tripId: string, input: CreateWalletInput): Promise<Wallet> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'EDITOR');
      const { id } = await tx.one<{ id: string }>('INSERT INTO jtrip.cash_wallets (trip_id, owner_member_id, name, currency, is_shared) VALUES ($1, $2, $3, $4, $5) RETURNING id', [tripId, trip.memberId, input.name, input.currency, input.isShared]);
      if (compare(input.initialBalance, 0) > 0) await this.cash.insert(tx, { tripId, walletId: id, type: 'INITIAL', amount: input.initialBalance, date: input.date, userId: user.id });
      return this.one(tx, trip, id);
    });
  }

  update(user: AuthUser, id: string, input: UpdateWalletInput): Promise<Wallet> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await this.open(tx, user, id, true);
      const set = setClause({ name: input.name, is_shared: input.isShared }, 1);
      if (set) await tx.run(`UPDATE jtrip.cash_wallets SET ${set.sql} WHERE id = $1`, [id, ...set.params]);
      return this.one(tx, trip, id);
    });
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      const trip = await this.open(tx, user, id, true);
      await tx.lockTrip(trip.id);
      if (compare((await this.one(tx, trip, id)).balance, 0) !== 0) throw invalid('WALLET_NOT_EMPTY', 'Withdraw or exchange the remaining cash before you delete the wallet');
      await tx.run('UPDATE jtrip.cash_wallets SET deleted_at = now() WHERE id = $1', [id]);
    });
  }

  transactions(user: AuthUser, id: string): Promise<CashTransaction[]> {
    return this.db.asUser(user.id, async (tx) => {
      const ref = await tx.maybe<{ tripId: string }>('SELECT trip_id AS "tripId" FROM jtrip.cash_wallets WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (!ref) throw notFound('Wallet');
      const trip = await tripAccess(tx, user.id, ref.tripId);
      return this.ledger(tx, trip, user.id, id);
    });
  }

  /** The expense join is subject to row level security: someone's personal expense shows without its name. */
  ledger(tx: Tx, trip: TripContext, userId: string, walletId: string): Promise<CashTransaction[]> {
    return tx.many<CashTransaction>(
      `SELECT t.id, t.wallet_id AS "walletId", t.type, t.amount,
              CASE t.type WHEN 'INITIAL' THEN 'Starting balance' WHEN 'DEPOSIT' THEN 'Deposit' WHEN 'WITHDRAWAL' THEN 'Withdrawal' WHEN 'EXCHANGE_IN' THEN 'Exchanged from ' || t.counter_currency
                   WHEN 'EXCHANGE_OUT' THEN 'Exchanged to ' || t.counter_currency ELSE coalesce(e.name, 'Private expense') END AS description,
              e.id AS "expenseId", t.counter_currency AS "counterCurrency", t.counter_amount AS "counterAmount", t.exchange_rate AS "exchangeRate", t.transaction_date AS "transactionDate", t.notes, t.created_at AS "createdAt",
              (sum(t.amount) OVER (ORDER BY t.transaction_date, t.created_at, t.id))::numeric(14,2) AS "balanceAfter",
              (t.type IN ('DEPOSIT', 'WITHDRAWAL', 'EXCHANGE_IN', 'EXCHANGE_OUT') AND $3 <> 'VIEWER' AND (w.owner_member_id = $2 OR t.created_by = $4)) AS "canDelete"
       FROM jtrip.cash_transactions t JOIN jtrip.cash_wallets w ON w.id = t.wallet_id LEFT JOIN jtrip.expenses e ON e.id = t.expense_id
       WHERE t.wallet_id = $1 AND t.deleted_at IS NULL ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC`,
      [walletId, trip.memberId, trip.role, userId],
    );
  }

  move(user: AuthUser, id: string, input: CashMovementInput): Promise<Wallet> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await this.open(tx, user, id);
      await tx.lockTrip(trip.id);
      if (!(await this.repeated(tx, user, input.clientRequestId))) {
        const wallet = (await this.cash.wallet(tx, trip.id, id))!;
        if (!hasValidScale(input.amount, wallet.currency)) throw invalid('INVALID_SCALE', `${wallet.currency} has no decimals`);
        await this.cash.insert(tx, { tripId: trip.id, walletId: id, type: input.type, amount: input.type === 'DEPOSIT' ? input.amount : subtract(0, input.amount), date: input.date, userId: user.id, notes: input.notes, clientRequestId: input.clientRequestId });
        await this.cash.assertNotNegative(tx, id);
      }
      return this.one(tx, trip, id);
    });
  }

  /** Moves money between two wallets, or into one from outside the app. The rate is what was really paid. */
  exchange(user: AuthUser, tripId: string, input: CashExchangeInput): Promise<Wallet[]> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'EDITOR');
      await tx.lockTrip(tripId);
      if (await this.repeated(tx, user, input.clientRequestId)) return this.wallets(tx, trip);
      const to = await this.cash.wallet(tx, tripId, input.toWalletId);
      const from = input.fromWalletId ? await this.cash.wallet(tx, tripId, input.fromWalletId) : null;
      if (!to || (input.fromWalletId && !from)) throw notFound('Wallet');
      const fromCurrency = from?.currency ?? input.fromCurrency!;
      if (!hasValidScale(input.toAmount, to.currency) || !hasValidScale(input.fromAmount, fromCurrency)) throw invalid('INVALID_SCALE', 'An amount has more decimals than its currency allows');
      if (fromCurrency === to.currency && compare(input.fromAmount, input.toAmount) !== 0) throw invalid('SAME_CURRENCY', 'Moving money in the same currency needs the same amount on both sides');
      const rate = impliedRate(input.fromAmount, input.toAmount);
      if (compare(rate, 0) === 0) throw invalid('INVALID_RATE', 'These amounts do not make a usable rate');
      const shared = { tripId, date: input.date, userId: user.id, groupId: randomUUID(), notes: input.notes, exchangeRate: rate };
      await this.cash.insert(tx, { ...shared, walletId: to.id, type: 'EXCHANGE_IN', amount: input.toAmount, counterCurrency: fromCurrency, counterAmount: input.fromAmount, clientRequestId: input.clientRequestId });
      if (from) {
        await this.cash.insert(tx, { ...shared, walletId: from.id, type: 'EXCHANGE_OUT', amount: subtract(0, input.fromAmount), counterCurrency: to.currency, counterAmount: input.toAmount });
        await this.cash.assertNotNegative(tx, from.id);
      }
      return this.wallets(tx, trip);
    });
  }

  /** Expense rows are undone by changing the expense. An exchange is undone on both sides. */
  async removeTransaction(user: AuthUser, transactionId: string): Promise<void> {
    // Counted without row level security: the user may not see the other side of an exchange.
    const { legs } = await this.db.asSystem(user.id, (tx) =>
      tx.one<{ legs: number }>('SELECT count(*) AS legs FROM jtrip.cash_transactions WHERE deleted_at IS NULL AND exchange_group_id = (SELECT exchange_group_id FROM jtrip.cash_transactions WHERE id = $1)', [transactionId]),
    );
    await this.db.asUser(user.id, async (tx) => {
      const t = await tx.maybe<{ walletId: string; groupId: string | null; type: string; createdBy: string }>('SELECT wallet_id AS "walletId", exchange_group_id AS "groupId", type, created_by AS "createdBy" FROM jtrip.cash_transactions WHERE id = $1 AND deleted_at IS NULL', [transactionId]);
      if (!t) throw notFound('Transaction');
      const trip = await this.open(tx, user, t.walletId);
      await tx.lockTrip(trip.id);
      const row = (await this.ledger(tx, trip, user.id, t.walletId)).find((x) => x.id === transactionId);
      if (!row) throw notFound('Transaction');
      if (!row.canDelete) throw ['EXPENSE', 'REFUND', 'INITIAL'].includes(t.type) ? invalid('NOT_REMOVABLE', 'Change or delete the expense instead') : forbidden();
      const wallets = await tx.many<{ id: string }>(`UPDATE jtrip.cash_transactions SET deleted_at = now() WHERE (id = $1 OR exchange_group_id = $2) AND deleted_at IS NULL RETURNING wallet_id AS id`, [transactionId, t.groupId]);
      if (t.groupId && legs !== wallets.length) throw forbidden('The other side of this exchange is in a private wallet', 'WALLET_PRIVATE');
      for (const w of wallets) await this.cash.assertNotNegative(tx, w.id);
    });
  }

  private async repeated(tx: Tx, user: AuthUser, requestId: string | undefined): Promise<boolean> {
    return !!requestId && !!(await tx.maybe('SELECT 1 FROM jtrip.cash_transactions WHERE created_by = $1 AND client_request_id = $2', [user.id, requestId]));
  }

  private async open(tx: Tx, user: AuthUser, id: string, ownerOnly = false): Promise<TripContext> {
    const w = await tx.maybe<{ tripId: string; owner: string }>('SELECT trip_id AS "tripId", owner_member_id AS owner FROM jtrip.cash_wallets WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!w) throw notFound('Wallet');
    const trip = await tripAccess(tx, user.id, w.tripId, 'EDITOR');
    if (ownerOnly && w.owner !== trip.memberId) throw forbidden('Only the owner of the wallet can do this');
    return trip;
  }

  private async one(tx: Tx, trip: TripContext, id: string): Promise<Wallet> {
    return (await this.wallets(tx, trip)).find((w) => w.id === id)!;
  }
}
