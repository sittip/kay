import { randomUUID } from 'node:crypto';
import type { Trip } from '@jtrip/shared-types';
import type { CreateTripInput, DuplicateTripInput, TransferOwnershipInput, UpdateTripInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { tripAccess } from '../../common/access.js';
import { addDays, daysBetween } from '../../common/dates.js';
import { Db, setClause, type Tx } from '../../common/db.js';
import { AppError, invalid, notFound } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';
import { Storage, typeOfPath, type FileType } from '../../common/storage.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { TripsRepository } from './trips.repository.js';

@Injectable()
export class TripsService {
  constructor(private readonly db: Db, private readonly trips: TripsRepository, private readonly storage: Storage, private readonly notifications: NotificationsService) {}

  list(user: AuthUser): Promise<Trip[]> {
    return this.db.asUser(user.id, (tx) => this.trips.list(tx, user.id));
  }

  get(user: AuthUser, id: string): Promise<Trip> {
    return this.db.asUser(user.id, (tx) => this.load(tx, user, id));
  }

  create(user: AuthUser, input: CreateTripInput): Promise<Trip> {
    const id = randomUUID();
    return this.db.asUser(user.id, async (tx) => {
      await this.trips.insert(tx, user.id, id, { ...input, exchangeRate: input.baseCurrency === input.localCurrency ? '1' : null });
      return this.load(tx, user, id);
    });
  }

  async update(user: AuthUser, id: string, input: UpdateTripInput): Promise<Trip> {
    const hasMoney = (input.baseCurrency || input.localCurrency) && (await this.hasMoney(user.id, id));
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, id, 'ADMIN', { allowArchived: true });
      if (trip.status === 'ARCHIVED' && input.status === undefined) throw invalid('TRIP_ARCHIVED', 'This trip is archived. Change its status to edit it');
      await tx.lockTrip(id);
      const start = input.startDate ?? trip.startDate;
      const end = input.endDate ?? trip.endDate;
      if (end < start) throw invalid('INVALID_DATES', 'The trip ends before it starts');
      if (daysBetween(start, end) > 366) throw invalid('INVALID_DATES', 'A trip can last up to 366 days');
      const base = input.baseCurrency ?? trip.baseCurrency;
      const local = input.localCurrency ?? trip.localCurrency;
      const currencyChanged = base !== trip.baseCurrency || local !== trip.localCurrency;
      if (currencyChanged && hasMoney) {
        throw invalid('CURRENCY_IN_USE', 'Currencies cannot change once the trip has expenses, budgets, shopping items or repayments');
      }
      const set = setClause(
        {
          name: input.name, destination: input.destination, country: input.country, start_date: input.startDate, end_date: input.endDate, total_budget: input.totalBudget,
          description: input.description, status: input.status,
          ...(currencyChanged ? { base_currency: base, local_currency: local, exchange_rate: base === local ? '1' : null, rate_locked: false, rate_locked_at: null } : {}),
        },
        1,
      );
      if (set) await tx.run(`UPDATE jtrip.trips SET ${set.sql} WHERE id = $1`, [id, ...set.params]);
      return this.load(tx, user, id);
    });
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    await this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, id, 'OWNER', { allowArchived: true });
      await tx.run('UPDATE jtrip.trips SET deleted_at = now() WHERE id = $1', [id]);
    });
  }

  /** Copies settings, custom categories, payment methods and shared budgets. Not members, not expenses. */
  duplicate(user: AuthUser, id: string, input: DuplicateTripInput): Promise<Trip> {
    const copy = randomUUID();
    return this.db.asUser(user.id, async (tx) => {
      const t = await this.load(tx, user, id);
      await this.trips.insert(tx, user.id, copy, {
        ...t, name: input.name, startDate: input.startDate, endDate: addDays(input.startDate, t.nights), status: 'PLANNING', exchangeRate: t.baseCurrency === t.localCurrency ? '1' : null,
      });
      await this.trips.copyPlan(tx, user.id, id, copy);
      return this.load(tx, user, copy);
    });
  }

  async transfer(user: AuthUser, id: string, { memberId }: TransferOwnershipInput): Promise<Trip> {
    const trip = await this.db.asUser(user.id, (tx) => tripAccess(tx, user.id, id, 'OWNER', { allowArchived: true }));
    if (memberId === trip.memberId) throw invalid('ALREADY_OWNER', 'You already own this trip');
    // Two rows change hands at once, which the policies forbid to any single user.
    await this.db.asSystem(user.id, async (tx) => {
      await tx.lockTrip(id);
      const demoted = await tx.run(`UPDATE jtrip.trip_members SET role = 'ADMIN' WHERE trip_id = $1 AND user_id = $2 AND role = 'OWNER' AND status = 'ACTIVE'`, [id, user.id]);
      if (!demoted) throw new AppError(409, 'NOT_OWNER', 'You no longer own this trip');
      const next = await tx.maybe<{ userId: string }>(`UPDATE jtrip.trip_members SET role = 'OWNER' WHERE trip_id = $1 AND id = $2 AND status = 'ACTIVE' RETURNING user_id AS "userId"`, [id, memberId]);
      if (!next) throw notFound('Member');
      await this.notifications.send(tx, [next.userId], { tripId: id, type: 'OWNERSHIP', title: 'You are now the owner', body: `${user.displayName} made you the owner of ${trip.name}`, link: `/trips/${id}/members` });
    });
    return this.get(user, id);
  }

  async setCover(user: AuthUser, id: string, file: Express.Multer.File | undefined): Promise<Trip> {
    await this.db.asUser(user.id, (tx) => tripAccess(tx, user.id, id, 'ADMIN'));
    const { data, type } = this.storage.check(file, false);
    const path = await this.storage.save(id, data, type);
    return this.replaceCover(user, id, path);
  }

  removeCover(user: AuthUser, id: string): Promise<Trip> {
    return this.replaceCover(user, id, null);
  }

  async cover(user: AuthUser, id: string): Promise<{ data: Buffer; type: FileType }> {
    const row = await this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, id);
      return tx.one<{ path: string | null }>('SELECT cover_path AS path FROM jtrip.trips WHERE id = $1', [id]);
    });
    if (!row.path) throw notFound('Cover image');
    return { data: await this.storage.read(row.path), type: typeOfPath(row.path) };
  }

  private async replaceCover(user: AuthUser, id: string, path: string | null): Promise<Trip> {
    let old: string | null = null;
    const trip = await this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, id, 'ADMIN');
      old = (await tx.one<{ path: string | null }>('SELECT cover_path AS path FROM jtrip.trips WHERE id = $1', [id])).path;
      await tx.run('UPDATE jtrip.trips SET cover_path = $2 WHERE id = $1', [id, path]);
      return this.load(tx, user, id);
    }).catch(async (e) => {
      if (path) await this.storage.remove(path).catch(() => undefined);
      throw e;
    });
    if (old) await this.storage.remove(old).catch(() => undefined);
    return trip;
  }

  private async load(tx: Tx, user: AuthUser, id: string): Promise<Trip> {
    const t = await this.trips.find(tx, user.id, id);
    if (!t) throw notFound('Trip');
    return t;
  }

  /** As the system: other travelers' personal expenses count too, and only yes or no is returned. */
  private hasMoney(userId: string, id: string): Promise<boolean> {
    return this.db.asSystem(userId, async (tx) =>
      (await tx.one<{ used: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM jtrip.expenses WHERE trip_id = $1 AND deleted_at IS NULL) OR EXISTS (SELECT 1 FROM jtrip.settlements WHERE trip_id = $1)
             OR EXISTS (SELECT 1 FROM jtrip.trip_budgets WHERE trip_id = $1 AND deleted_at IS NULL) OR EXISTS (SELECT 1 FROM jtrip.shopping_items WHERE trip_id = $1 AND deleted_at IS NULL) AS used`,
        [id],
      )).used,
    );
  }
}
