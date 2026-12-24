import { compare, roundMoney } from '@jtrip/financial-engine';
import type { CashTxType, Currency } from '@jtrip/shared-types';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../common/db.js';
import { forbidden, invalid } from '../../common/errors.js';

export interface WalletRow { id: string; name: string; currency: Currency; isShared: boolean; ownerMemberId: string }
export interface NewCashTx {
  tripId: string; walletId: string; type: CashTxType; amount: string; date: string; userId: string; expenseId?: string; groupId?: string;
  counterCurrency?: string; counterAmount?: string; exchangeRate?: string; notes?: string | null; clientRequestId?: string | undefined;
}

/** The signed cash ledger. Callers hold the trip lock, so a balance check stays true until commit. */
@Injectable()
export class CashRepository {
  /** Undefined when the wallet does not exist or is private to someone else. */
  wallet(tx: Tx, tripId: string, id: string): Promise<WalletRow | undefined> {
    return tx.maybe<WalletRow>(`SELECT id, name, currency, is_shared AS "isShared", owner_member_id AS "ownerMemberId" FROM jtrip.cash_wallets WHERE trip_id = $1 AND id = $2 AND deleted_at IS NULL`, [tripId, id]);
  }

  async insert(tx: Tx, t: NewCashTx): Promise<string> {
    const { id } = await tx.one<{ id: string }>(
      `INSERT INTO jtrip.cash_transactions (trip_id, wallet_id, type, amount, transaction_date, created_by, expense_id, exchange_group_id, counter_currency, counter_amount, exchange_rate, notes, client_request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [t.tripId, t.walletId, t.type, t.amount, t.date, t.userId, t.expenseId ?? null, t.groupId ?? null, t.counterCurrency ?? null, t.counterAmount ?? null, t.exchangeRate ?? null, t.notes ?? null, t.clientRequestId ?? null],
    );
    return id;
  }

  async assertNotNegative(tx: Tx, walletId: string): Promise<void> {
    const w = await tx.one<{ name: string; currency: Currency; balance: string }>(
      `SELECT w.name, w.currency, coalesce(sum(t.amount), 0)::numeric(14,2) AS balance
       FROM jtrip.cash_wallets w LEFT JOIN jtrip.cash_transactions t ON t.wallet_id = w.id AND t.deleted_at IS NULL WHERE w.id = $1 GROUP BY w.id`,
      [walletId],
    );
    if (compare(w.balance, 0) < 0) throw invalid('INSUFFICIENT_CASH', `${w.name} is short by ${roundMoney(w.balance.replace('-', ''), w.currency)} ${w.currency}`);
  }

  /** Replaces the cash movement of an expense. Null `next` only takes the old one back. */
  async syncExpense(tx: Tx, expenseId: string, previousWalletId: string | null, next: NewCashTx | null): Promise<void> {
    if (previousWalletId) {
      const removed = await tx.run('UPDATE jtrip.cash_transactions SET deleted_at = now() WHERE expense_id = $1 AND wallet_id = $2 AND deleted_at IS NULL', [expenseId, previousWalletId]);
      if (!removed) throw forbidden('This was paid from a private cash wallet. Only its owner can change it', 'WALLET_PRIVATE');
    }
    if (next) await this.insert(tx, next);
    for (const id of new Set([previousWalletId, next?.walletId])) if (id) await this.assertNotNegative(tx, id);
  }
}
