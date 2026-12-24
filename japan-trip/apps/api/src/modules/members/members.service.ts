import { compare, roundMoney } from '@jtrip/financial-engine';
import type { Member } from '@jtrip/shared-types';
import type { UpdateMemberInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess, type TripContext } from '../../common/access.js';
import { Db, type Tx } from '../../common/db.js';
import { forbidden, invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { BalancesRepository } from '../settlements/balances.repository.js';

const SELECT = `SELECT m.id, m.user_id AS "userId", p.display_name AS "displayName", p.email, m.role, m.status, m.joined_at AS "joinedAt"
  FROM jtrip.trip_members m JOIN jtrip.profiles p ON p.id = m.user_id`;

@Injectable()
export class MembersService {
  constructor(private readonly db: Db, private readonly balances: BalancesRepository, private readonly notifications: NotificationsService) {}

  /** Includes people who left: past expenses still name them. */
  list(user: AuthUser, tripId: string): Promise<Member[]> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId);
      return tx.many<Member>(`${SELECT} WHERE m.trip_id = $1 ORDER BY m.status, m.role, m.joined_at`, [tripId]);
    });
  }

  changeRole(user: AuthUser, tripId: string, memberId: string, { role }: UpdateMemberInput): Promise<Member> {
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'ADMIN');
      const target = await this.find(tx, tripId, memberId);
      if (target.role === 'OWNER') throw forbidden('The owner keeps full control. Transfer ownership instead', 'OWNER_PROTECTED');
      if (target.role !== role) {
        await tx.run('UPDATE jtrip.trip_members SET role = $2 WHERE id = $1', [memberId, role]);
        if (target.userId !== user.id) {
          await this.notifications.send(tx, [target.userId], { tripId, type: 'ROLE_CHANGED', title: 'Your role changed', body: `You are now ${role.toLowerCase()} of ${trip.name}`, link: `/trips/${tripId}/members` });
        }
      }
      return { ...target, role };
    });
  }

  async remove(user: AuthUser, tripId: string, memberId: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'VIEWER');
      const leaving = memberId === trip.memberId;
      if (!leaving && !['OWNER', 'ADMIN'].includes(trip.role)) throw forbidden();
      await tx.lockTrip(tripId);
      const target = await this.find(tx, tripId, memberId);
      if (target.role === 'OWNER') throw forbidden(leaving ? 'Transfer ownership before you leave' : 'The owner cannot be removed', 'OWNER_PROTECTED');
      await this.assertSettled(tx, trip, memberId);
      if (!leaving) {
        await this.notifications.send(tx, [target.userId], { tripId, type: 'REMOVED', title: 'You were removed from a trip', body: `${user.displayName} removed you from ${trip.name}` });
      }
      // No RETURNING and no filter on trip data: when leaving, the row stops being visible to the caller.
      await tx.run(`UPDATE jtrip.trip_members SET status = 'REMOVED', removed_at = now() WHERE id = $1`, [memberId]);
    });
  }

  private async assertSettled(tx: Tx, trip: TripContext, memberId: string): Promise<void> {
    const b = (await this.balances.list(tx, trip.id)).find((r) => r.memberId === memberId)!;
    if (compare(b.pendingIn, 0) !== 0 || compare(b.pendingOut, 0) !== 0) throw invalid('PENDING_SETTLEMENT', `${b.displayName} has a repayment waiting for confirmation`);
    const c = compare(b.net, 0);
    if (c !== 0) throw invalid('MEMBER_HAS_BALANCE', `${b.displayName} still ${c > 0 ? 'has to receive' : 'owes'} ${roundMoney(b.net.replace('-', ''), trip.baseCurrency)} ${trip.baseCurrency}. Settle up first`);
  }

  private async find(tx: Tx, tripId: string, memberId: string): Promise<Member> {
    const m = await tx.maybe<Member>(`${SELECT} WHERE m.trip_id = $1 AND m.id = $2 AND m.status = 'ACTIVE'`, [tripId, memberId]);
    if (!m) throw notFound('Member');
    return m;
  }
}
