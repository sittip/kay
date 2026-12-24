import { compare, roundMoney, settlementValue, subtract, suggestTransfers, sum } from '@jtrip/financial-engine';
import { hasRole, type Settlement, type SettlementOverview } from '@jtrip/shared-types';
import type { CreateSettlementInput, SettlementQuery } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, type Tx } from '../../common/db.js';
import { forbidden, invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { CurrencyService } from '../currency/currency.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { BalancesRepository, type BalanceRow } from './balances.repository.js';

const min = (a: string, b: string) => (compare(a, b) <= 0 ? a : b);
const positive = (v: string) => (compare(v, 0) > 0 ? v : '0');

@Injectable()
export class SettlementsService {
  constructor(private readonly db: Db, private readonly balances: BalancesRepository, private readonly currency: CurrencyService, private readonly notifications: NotificationsService) {}

  overview(user: AuthUser, tripId: string, q: SettlementQuery): Promise<SettlementOverview> {
    return this.db.asUser(user.id, async (tx) => this.build(tx, user, await tripAccess(tx, user.id, tripId), q));
  }

  async build(tx: Tx, user: AuthUser, trip: TripContext, q: SettlementQuery = {}): Promise<SettlementOverview> {
    const rows = await this.balances.list(tx, trip.id);
    const money = (v: string) => roundMoney(v, trip.baseCurrency);
    return {
      currency: trip.baseCurrency,
      balances: rows
        .filter((r) => r.active || compare(r.net, 0) !== 0 || compare(r.paid, 0) !== 0 || compare(r.share, 0) !== 0)
        .map((r) => ({
          memberId: r.memberId, displayName: r.displayName, active: r.active, paid: money(r.paid), share: money(r.share), settledOut: money(r.settledOut), settledIn: money(r.settledIn),
          net: money(r.net), owes: money(positive(subtract(0, r.net))), receivable: money(positive(r.net)),
        })),
      // Repayments waiting for confirmation are already on their way, so they are not suggested again.
      suggestions: suggestTransfers(rows.map((r) => ({ memberId: r.memberId, net: this.expected(r) })), trip.baseCurrency),
      history: await this.history(tx, user, trip, q.status),
      outstanding: money(sum(rows.map((r) => positive(r.net)))),
    };
  }

  async create(user: AuthUser, tripId: string, input: CreateSettlementInput): Promise<Settlement> {
    await this.currency.prepare(user, tripId, input.currency, input.settledOn, input.exchangeRate);
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'EDITOR');
      const admin = hasRole(trip.role, 'ADMIN');
      if (!admin && ![input.fromMemberId, input.toMemberId].includes(trip.memberId)) throw forbidden('You can only record repayments you made or received');
      await tx.lockTrip(tripId);
      if (input.clientRequestId) {
        const existing = await tx.maybe<{ id: string }>('SELECT id FROM jtrip.settlements WHERE created_by = $1 AND client_request_id = $2 AND trip_id = $3', [user.id, input.clientRequestId, tripId]);
        if (existing) return this.find(tx, user, trip, existing.id);
      }
      const rows = await this.balances.list(tx, tripId);
      const from = rows.find((r) => r.memberId === input.fromMemberId);
      const to = rows.find((r) => r.memberId === input.toMemberId);
      if (!from || !to) throw invalid('INVALID_MEMBER', 'Both travelers must belong to this trip');
      const owed = min(positive(subtract(0, this.expected(from))), positive(this.expected(to)));
      if (compare(owed, 0) === 0) throw invalid('NOTHING_OWED', `${from.displayName} does not owe ${to.displayName} anything right now`);
      if (input.paymentMethodId && !(await tx.maybe('SELECT 1 FROM jtrip.payment_methods WHERE id = $1 AND (trip_id IS NULL OR trip_id = $2) AND deleted_at IS NULL', [input.paymentMethodId, tripId]))) {
        throw invalid('INVALID_PAYMENT_METHOD', 'This payment method does not exist in this trip');
      }
      const { rate } = await this.currency.resolve(tx, trip, input.currency, input.settledOn, input.exchangeRate);
      const baseAmount = settlementValue({ amount: input.amount, currency: input.currency, rate, baseCurrency: trip.baseCurrency, owed });
      // Whoever received the money (or an admin) settles it at once; a payer's word needs confirmation.
      const confirmed = admin || trip.memberId === input.toMemberId;
      const { id } = await tx.one<{ id: string }>(
        `INSERT INTO jtrip.settlements (trip_id, from_member_id, to_member_id, amount, currency, exchange_rate, base_amount, payment_method_id, settled_on, notes, client_request_id, created_by, status, confirmed_by, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid, $13::jtrip.settlement_status, CASE WHEN $14 THEN $12::uuid END, CASE WHEN $14 THEN now() END) RETURNING id`,
        [tripId, input.fromMemberId, input.toMemberId, roundMoney(input.amount, input.currency), input.currency, rate, baseAmount, input.paymentMethodId ?? null, input.settledOn, input.notes, input.clientRequestId ?? null, user.id, confirmed ? 'COMPLETED' : 'PENDING', confirmed],
      );
      await this.tell(tx, user, trip, [from, to], confirmed ? 'Repayment recorded' : 'Confirm a repayment', `${from.displayName} paid ${to.displayName} ${baseAmount} ${trip.baseCurrency}`);
      return this.find(tx, user, trip, id);
    });
  }

  confirm(user: AuthUser, id: string): Promise<Settlement> {
    return this.transition(user, id, 'COMPLETED');
  }
  cancel(user: AuthUser, id: string): Promise<Settlement> {
    return this.transition(user, id, 'CANCELLED');
  }

  private transition(user: AuthUser, id: string, to: 'COMPLETED' | 'CANCELLED'): Promise<Settlement> {
    return this.db.asUser(user.id, async (tx) => {
      const ref = await tx.maybe<{ tripId: string }>('SELECT trip_id AS "tripId" FROM jtrip.settlements WHERE id = $1', [id]);
      if (!ref) throw notFound('Repayment');
      const trip = await tripAccess(tx, user.id, ref.tripId, 'EDITOR');
      await tx.lockTrip(trip.id);
      const s = await this.find(tx, user, trip, id);
      if (s.status !== 'PENDING') throw invalid('NOT_PENDING', `This repayment is already ${s.status.toLowerCase()}`);
      if (to === 'COMPLETED' ? !s.canConfirm : !s.canCancel) throw forbidden(to === 'COMPLETED' ? 'Only the person who received the money can confirm it' : undefined);
      const by = to === 'COMPLETED' ? 'confirmed' : 'cancelled';
      await tx.run(`UPDATE jtrip.settlements SET status = $2::jtrip.settlement_status, ${by}_by = $3, ${by}_at = now() WHERE id = $1`, [id, to, user.id]);
      const rows = (await this.balances.list(tx, trip.id)).filter((r) => [s.fromMemberId, s.toMemberId].includes(r.memberId));
      await this.tell(tx, user, trip, rows, to === 'COMPLETED' ? 'Repayment confirmed' : 'Repayment cancelled', `${s.fromName} to ${s.toName}, ${s.baseAmount} ${trip.baseCurrency}`);
      return this.find(tx, user, trip, id);
    });
  }

  /** Balance once the pending repayments are confirmed. */
  private expected(r: BalanceRow): string {
    return subtract(sum([r.net, r.pendingOut]), r.pendingIn);
  }

  private tell(tx: Tx, user: AuthUser, trip: TripContext, rows: BalanceRow[], title: string, body: string): Promise<void> {
    return this.notifications.send(tx, rows.map((r) => r.userId).filter((u) => u !== user.id), { tripId: trip.id, type: 'SETTLEMENT', title, body: `${body} (${trip.name})`, link: `/trips/${trip.id}/settlements` });
  }

  private async find(tx: Tx, user: AuthUser, trip: TripContext, id: string): Promise<Settlement> {
    return (await this.history(tx, user, trip, undefined, id))[0]!;
  }

  private history(tx: Tx, user: AuthUser, trip: TripContext, status?: string, id?: string): Promise<Settlement[]> {
    return tx.many<Settlement>(
      `SELECT s.id, s.from_member_id AS "fromMemberId", pf.display_name AS "fromName", s.to_member_id AS "toMemberId", pt.display_name AS "toName", s.amount, s.currency, s.exchange_rate AS "exchangeRate",
              s.base_amount AS "baseAmount", s.settled_on AS "settledOn", s.status, s.notes, pc.display_name AS "createdByName", s.created_at AS "createdAt",
              (s.status = 'PENDING' AND $5 <> 'VIEWER' AND (s.to_member_id = $2 OR $5 IN ('OWNER', 'ADMIN'))) AS "canConfirm",
              (s.status = 'PENDING' AND $5 <> 'VIEWER' AND ($2 IN (s.from_member_id, s.to_member_id) OR s.created_by = $6 OR $5 IN ('OWNER', 'ADMIN'))) AS "canCancel"
       FROM jtrip.settlements s
       JOIN jtrip.trip_members f ON f.id = s.from_member_id JOIN jtrip.profiles pf ON pf.id = f.user_id
       JOIN jtrip.trip_members t ON t.id = s.to_member_id JOIN jtrip.profiles pt ON pt.id = t.user_id
       JOIN jtrip.profiles pc ON pc.id = s.created_by
       WHERE s.trip_id = $1 AND ($3::text IS NULL OR s.status::text = $3) AND ($4::uuid IS NULL OR s.id = $4) ORDER BY s.settled_on DESC, s.created_at DESC`,
      [trip.id, trip.memberId, status ?? null, id ?? null, trip.role, user.id],
    );
  }
}
