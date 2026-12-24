import { hasRole, type Currency, type Role, type TripStatus } from '@jtrip/shared-types';
import type { Tx } from './db.js';
import { forbidden, invalid, notFound } from './errors.js';

export interface TripContext {
  id: string; name: string; startDate: string; endDate: string; baseCurrency: Currency; localCurrency: Currency; totalBudget: string;
  exchangeRate: string | null; rateLocked: boolean; status: TripStatus; role: Role; memberId: string;
}

/**
 * The authorization check of every trip endpoint. A trip the user does not belong to answers 404,
 * so ids cannot be probed. An archived trip is read-only.
 */
export async function tripAccess(tx: Tx, userId: string, tripId: string, min: Role = 'VIEWER', o: { allowArchived?: boolean } = {}): Promise<TripContext> {
  const trip = await tx.maybe<TripContext>(
    `SELECT t.id, t.name, t.start_date AS "startDate", t.end_date AS "endDate", t.base_currency AS "baseCurrency", t.local_currency AS "localCurrency",
            t.total_budget AS "totalBudget", t.exchange_rate AS "exchangeRate", t.rate_locked AS "rateLocked", t.status, m.role, m.id AS "memberId"
     FROM jtrip.trips t JOIN jtrip.trip_members m ON m.trip_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
     WHERE t.id = $1 AND t.deleted_at IS NULL`,
    [tripId, userId],
  );
  if (!trip) throw notFound('Trip');
  if (!hasRole(trip.role, min)) throw forbidden();
  if (min !== 'VIEWER' && !o.allowArchived && trip.status === 'ARCHIVED') throw invalid('TRIP_ARCHIVED', 'This trip is archived. Change its status to edit it');
  return trip;
}
