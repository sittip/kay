import { createHash, randomBytes } from 'node:crypto';
import type { CreatedInvitation, Invitation, InvitationPreview } from '@jtrip/shared-types';
import type { CreateInvitationInput } from '@jtrip/validation';
import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../../config.js';
import { tripAccess } from '../../common/access.js';
import { Db, type Tx } from '../../common/db.js';
import { AppError, conflict, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { Mailer } from '../../common/mailer.js';
import { NotificationsService } from '../notifications/notifications.service.js';

const COLUMNS = `i.id, i.email, i.role, i.status, i.expires_at < now() AS expired, i.max_uses AS "maxUses", i.use_count AS "useCount", i.expires_at AS "expiresAt", i.created_at AS "createdAt"`;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
type Ref = { token: string } | { id: string };
interface Row extends InvitationPreview { tripId: string; email: string | null; status: string; expired: boolean; useCount: number; maxUses: number; invitedById: string }

@Injectable()
export class InvitationsService {
  constructor(private readonly db: Db, private readonly mailer: Mailer, private readonly notifications: NotificationsService, @Inject(CONFIG) private readonly config: Config) {}

  list(user: AuthUser, tripId: string): Promise<Invitation[]> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN', { allowArchived: true });
      return tx.many<Invitation>(`SELECT ${COLUMNS} FROM jtrip.trip_invitations i WHERE i.trip_id = $1 ORDER BY i.created_at DESC LIMIT 100`, [tripId]);
    });
  }

  async create(user: AuthUser, tripId: string, input: CreateInvitationInput): Promise<CreatedInvitation> {
    const token = randomBytes(32).toString('base64url');
    const { invitation, tripName } = await this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'ADMIN');
      if (input.email) {
        const member = await tx.maybe(`SELECT 1 FROM jtrip.trip_members m JOIN jtrip.profiles p ON p.id = m.user_id WHERE m.trip_id = $1 AND m.status = 'ACTIVE' AND lower(p.email) = $2`, [tripId, input.email]);
        if (member) throw conflict('ALREADY_MEMBER', 'This person is already in the trip');
        // Inviting the same address again replaces the earlier link.
        await tx.run(`UPDATE jtrip.trip_invitations SET status = 'REVOKED' WHERE trip_id = $1 AND email = $2 AND status = 'PENDING'`, [tripId, input.email]);
      }
      const invitation = await tx.one<Invitation>(
        `INSERT INTO jtrip.trip_invitations AS i (trip_id, email, role, token_hash, max_uses, expires_at, invited_by)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7) RETURNING ${COLUMNS}`,
        [tripId, input.email ?? null, input.role, hash(token), input.email ? 1 : input.maxUses, input.expiresInDays, user.id],
      );
      return { invitation, tripName: trip.name };
    });
    const url = `${this.config.WEB_URL}/invitations/${token}`;
    let emailSent = false;
    if (input.email) {
      emailSent = await this.mailer.send(input.email, `${user.displayName} invited you to ${tripName}`, `${user.displayName} invited you to plan and split the costs of "${tripName}".\n\nOpen the invitation: ${url}\n\nSign in or register with this email address (${input.email}). The link works for ${input.expiresInDays} days.`);
      await this.notifyExisting(user, tripId, tripName, input.email);
    }
    return { ...invitation, token, url, emailSent };
  }

  async revoke(user: AuthUser, tripId: string, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, tripId, 'ADMIN', { allowArchived: true });
      if (!(await tx.run(`UPDATE jtrip.trip_invitations SET status = 'REVOKED' WHERE id = $1 AND trip_id = $2 AND status = 'PENDING'`, [id, tripId]))) throw notFound('Invitation');
    });
  }

  /** Invitations addressed to the verified email of the signed-in user. */
  mine(user: AuthUser): Promise<InvitationPreview[]> {
    return this.db.asSystem(user.id, async (tx) => (await this.query(tx, `i.email = $1 AND i.status = 'PENDING' AND i.expires_at > now()`, [user.email])).map(preview));
  }

  preview(user: AuthUser, token: string): Promise<InvitationPreview> {
    return this.db.asSystem(user.id, async (tx) => preview(await this.usable(tx, user, { token })));
  }

  /** As the system, because the user is not a member yet. `usable` is the authorization. */
  accept(user: AuthUser, ref: Ref): Promise<{ tripId: string }> {
    return this.db.asSystem(user.id, async (tx) => {
      const inv = await this.usable(tx, user, ref, true);
      const joined = await tx.run(
        `INSERT INTO jtrip.trip_members (trip_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (trip_id, user_id) DO UPDATE SET status = 'ACTIVE', role = excluded.role, joined_at = now(), removed_at = NULL WHERE jtrip.trip_members.status = 'REMOVED'`,
        [inv.tripId, user.id, inv.role],
      );
      if (!joined) throw conflict('ALREADY_MEMBER', 'You are already in this trip');
      await tx.run(`UPDATE jtrip.trip_invitations SET use_count = use_count + 1, status = CASE WHEN use_count + 1 >= max_uses THEN 'ACCEPTED' ELSE status END, responded_at = now() WHERE id = $1`, [inv.id]);
      await this.notifications.send(tx, [inv.invitedById], { tripId: inv.tripId, type: 'MEMBER_JOINED', title: 'New traveler', body: `${user.displayName} joined ${inv.tripName}`, link: `/trips/${inv.tripId}/members` });
      return { tripId: inv.tripId };
    });
  }

  async reject(user: AuthUser, ref: Ref): Promise<void> {
    await this.db.asSystem(user.id, async (tx) => {
      const inv = await this.usable(tx, user, ref, true);
      if (!inv.email) return; // an open link belongs to nobody, so one person cannot decline it for the rest
      await tx.run(`UPDATE jtrip.trip_invitations SET status = 'REJECTED', responded_at = now() WHERE id = $1`, [inv.id]);
      await this.notifications.send(tx, [inv.invitedById], { tripId: inv.tripId, type: 'INVITATION_REJECTED', title: 'Invitation declined', body: `${user.displayName} declined to join ${inv.tripName}`, link: `/trips/${inv.tripId}/members` });
    });
  }

  private async usable(tx: Tx, user: AuthUser, ref: Ref, lock = false): Promise<Row> {
    const [inv] = 'token' in ref ? await this.query(tx, 'i.token_hash = $1', [hash(ref.token)], lock) : await this.query(tx, 'i.id = $1 AND i.email = $2', [ref.id, user.email], lock);
    if (!inv) throw notFound('Invitation');
    if (inv.email && inv.email !== user.email) throw new AppError(403, 'WRONG_ACCOUNT', 'This invitation was sent to another email address. Sign in with that address');
    if (inv.status !== 'PENDING') throw new AppError(410, 'INVITATION_USED', 'This invitation has already been used or withdrawn');
    if (inv.expired) throw new AppError(410, 'INVITATION_EXPIRED', 'This invitation has expired. Ask for a new one');
    return inv;
  }

  private query(tx: Tx, where: string, params: unknown[], lock = false): Promise<Row[]> {
    return tx.many<Row>(
      `SELECT ${COLUMNS}, i.trip_id AS "tripId", i.invited_by AS "invitedById", t.name AS "tripName", t.destination, t.start_date AS "startDate", t.end_date AS "endDate", p.display_name AS "invitedBy"
       FROM jtrip.trip_invitations i JOIN jtrip.trips t ON t.id = i.trip_id AND t.deleted_at IS NULL JOIN jtrip.profiles p ON p.id = i.invited_by
       WHERE ${where} ORDER BY i.created_at DESC ${lock ? 'FOR UPDATE OF i' : ''}`,
      params,
    );
  }

  private async notifyExisting(user: AuthUser, tripId: string, tripName: string, email: string): Promise<void> {
    await this.db.asSystem(user.id, async (tx) => {
      const ids = await tx.many<{ id: string }>('SELECT id FROM jtrip.profiles WHERE lower(email) = $1', [email]);
      await this.notifications.send(tx, ids.map((r) => r.id), { tripId, type: 'INVITATION', title: 'Trip invitation', body: `${user.displayName} invited you to ${tripName}`, link: '/trips' });
    });
  }
}

const preview = ({ id, tripName, destination, startDate, endDate, role, invitedBy, expiresAt }: Row): InvitationPreview => ({ id, tripName, destination, startDate, endDate, role, invitedBy, expiresAt });
