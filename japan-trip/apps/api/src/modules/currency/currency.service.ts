import { compare, invertRate } from '@jtrip/financial-engine';
import type { Currency, RateQuote, RateRow, RateSource } from '@jtrip/shared-types';
import type { CreateRateInput, RateQuery, TripRateInput } from '@jtrip/validation';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CONFIG, type Config } from '../../config.js';
import { tripAccess, type TripContext } from '../../common/access.js';
import { addDays, today } from '../../common/dates.js';
import { Db, type Tx } from '../../common/db.js';
import { AppError, forbidden, invalid } from '../../common/errors.js';
import type { AuthUser } from '../../common/http.js';

export interface ResolvedRate { rate: string; source: RateSource }
interface StoredRate { rate: string; date: string; source: 'MANUAL' | 'API' }
/** Markets close on weekends and holidays, so a rate up to this old still counts as the rate of a day. */
const MAX_AGE_DAYS = 7;

@Injectable()
export class CurrencyService {
  private readonly log = new Logger('Currency');
  constructor(private readonly db: Db, @Inject(CONFIG) private readonly config: Config) {}

  // ── Rate of one transaction ──────────────────────────────────────────────────────────────────
  /**
   * Order: base currency → rate already stored on the record → locked trip rate → rate typed by the
   * user → trip rate → rate entered for that date → market rate.
   * `stored` keeps history: editing an expense never re-prices it unless the user changes the rate.
   */
  async resolve(tx: Tx, trip: TripContext, currency: Currency, date: string, supplied?: string | null, stored?: ResolvedRate): Promise<ResolvedRate> {
    if (currency === trip.baseCurrency) return { rate: '1', source: 'BASE' };
    if (stored && (!supplied || compare(supplied, stored.rate) === 0)) return stored;
    const tripRate = currency === trip.localCurrency ? trip.exchangeRate : null;
    if (tripRate && trip.rateLocked) {
      if (supplied && compare(supplied, tripRate) !== 0) throw invalid('RATE_LOCKED', `The trip rate is locked at ${Number(tripRate)}. Unlock it to use another rate`);
      return { rate: tripRate, source: 'TRIP' };
    }
    if (supplied) return { rate: supplied, source: tripRate && compare(supplied, tripRate) === 0 ? 'TRIP' : 'MANUAL' };
    if (tripRate) return { rate: tripRate, source: 'TRIP' };
    const found = await this.lookup(tx, currency, trip.baseCurrency, date, trip.id);
    if (!found) throw invalid('RATE_UNAVAILABLE', `No ${currency} to ${trip.baseCurrency} rate is available for ${date}. Enter the rate yourself`);
    return { rate: found.rate, source: found.source };
  }

  /** Fetches the market rates `resolve` and the local-currency total will need. Runs before the write transaction opens, so no network call holds it. */
  async prepare(user: AuthUser, tripId: string, currency: Currency, date: string, supplied?: string | null): Promise<void> {
    const trip = await this.db.asUser(user.id, (tx) => tripAccess(tx, user.id, tripId));
    if (!trip.exchangeRate && (currency !== trip.localCurrency || !supplied)) await this.market(trip.localCurrency, trip.baseCurrency, date);
    if (!supplied && currency !== trip.baseCurrency && currency !== trip.localCurrency) await this.market(currency, trip.baseCurrency, date);
  }

  /** Today's value of one unit in the base currency, for valuing cash. Null when unknown. */
  async current(tx: Tx, trip: TripContext, currency: Currency): Promise<string | null> {
    if (currency === trip.baseCurrency) return '1';
    if (currency === trip.localCurrency && trip.exchangeRate) return trip.exchangeRate;
    return (await this.lookup(tx, currency, trip.baseCurrency, today(), trip.id, 3650))?.rate ?? null;
  }

  // ── Endpoints ────────────────────────────────────────────────────────────────────────────────
  async quote(user: AuthUser, q: RateQuery): Promise<RateQuote> {
    const date = q.date ?? today();
    await this.market(q.from, q.to, date);
    return this.db.asUser(user.id, async (tx) => {
      if (q.tripId) {
        const trip = await tripAccess(tx, user.id, q.tripId);
        if (trip.exchangeRate && q.from === trip.localCurrency && q.to === trip.baseCurrency) return { from: q.from, to: q.to, rate: trip.exchangeRate, date, source: 'TRIP' as const };
        if (trip.exchangeRate && q.to === trip.localCurrency && q.from === trip.baseCurrency) return { from: q.from, to: q.to, rate: invertRate(trip.exchangeRate), date, source: 'TRIP' as const };
      }
      const r = await this.lookup(tx, q.from, q.to, date, q.tripId ?? null);
      if (!r) throw invalid('RATE_UNAVAILABLE', `No ${q.from} to ${q.to} rate is available for ${date}. Enter the rate yourself`);
      return { from: q.from, to: q.to, ...r };
    });
  }

  history(user: AuthUser, q: RateQuery): Promise<RateRow[]> {
    return this.db.asUser(user.id, async (tx) => {
      if (q.tripId) await tripAccess(tx, user.id, q.tripId);
      return tx.many<RateRow>(
        `SELECT r.id, r.from_currency AS "from", r.to_currency AS "to", r.rate, r.rate_date AS date, r.source, r.created_at AS "createdAt", p.display_name AS "createdByName"
         FROM jtrip.exchange_rates r LEFT JOIN jtrip.profiles p ON p.id = r.created_by
         WHERE r.from_currency = $1 AND r.to_currency = $2 AND (r.trip_id IS NULL OR r.trip_id = $3) AND r.rate_date <= $4 ORDER BY r.rate_date DESC, r.created_at DESC LIMIT 100`,
        [q.from, q.to, q.tripId ?? null, q.date ?? '2100-12-31'],
      );
    });
  }

  add(user: AuthUser, input: CreateRateInput): Promise<RateRow> {
    return this.db.asUser(user.id, async (tx) => {
      await tripAccess(tx, user.id, input.tripId, 'ADMIN');
      return this.insertManual(tx, user, input);
    });
  }

  /** Sets, clears, locks or unlocks the trip rate. Existing expenses keep the rate they were saved with. */
  async setTripRate(user: AuthUser, tripId: string, input: TripRateInput): Promise<{ exchangeRate: string | null; rateLocked: boolean }> {
    const before = await this.db.asUser(user.id, (tx) => tripAccess(tx, user.id, tripId, 'ADMIN'));
    if (before.baseCurrency === before.localCurrency) throw invalid('SAME_CURRENCY', 'This trip uses one currency only');
    if (input.useMarketRate) await this.market(before.localCurrency, before.baseCurrency, today());
    return this.db.asUser(user.id, async (tx) => {
      const trip = await tripAccess(tx, user.id, tripId, 'ADMIN');
      let rate = input.rate ?? trip.exchangeRate;
      if (input.useMarketRate) {
        const m = await this.lookup(tx, trip.localCurrency, trip.baseCurrency, today(), null);
        if (!m) throw invalid('RATE_UNAVAILABLE', 'The market rate cannot be loaded right now. Enter the rate yourself');
        rate = m.rate;
      }
      if (!rate) throw invalid('RATE_REQUIRED', 'Enter a rate first');
      const changed = !trip.exchangeRate || compare(rate, trip.exchangeRate) !== 0;
      if (trip.rateLocked && changed) throw forbidden('The trip rate is locked. Unlock it first', 'RATE_LOCKED');
      await tx.run(
        `UPDATE jtrip.trips SET exchange_rate = $2, rate_locked = $3, rate_locked_at = CASE WHEN $3 THEN coalesce(rate_locked_at, now()) END WHERE id = $1`,
        [tripId, rate, input.locked],
      );
      if (changed) await this.insertManual(tx, user, { tripId, from: trip.localCurrency, to: trip.baseCurrency, rate, date: today() });
      return { exchangeRate: rate, rateLocked: input.locked };
    });
  }

  private async insertManual(tx: Tx, user: AuthUser, i: CreateRateInput): Promise<RateRow> {
    const row = await tx.one<Omit<RateRow, 'createdByName'>>(
      `INSERT INTO jtrip.exchange_rates (trip_id, from_currency, to_currency, rate, rate_date, source, created_by) VALUES ($1, $2, $3, $4, $5, 'MANUAL', $6)
       RETURNING id, from_currency AS "from", to_currency AS "to", rate, rate_date AS date, source, created_at AS "createdAt"`,
      [i.tripId, i.from, i.to, i.rate, i.date, user.id],
    );
    return { ...row, createdByName: user.displayName };
  }

  // ── Stored and market rates ──────────────────────────────────────────────────────────────────
  private async lookup(tx: Tx, from: Currency, to: Currency, date: string, tripId: string | null, maxAge = MAX_AGE_DAYS): Promise<StoredRate | null> {
    const row = await tx.maybe<StoredRate & { inverse: boolean }>(
      `SELECT rate, rate_date AS date, source, from_currency <> $1 AS inverse FROM jtrip.exchange_rates
       WHERE ((from_currency = $1 AND to_currency = $2) OR (from_currency = $2 AND to_currency = $1)) AND (trip_id IS NULL OR trip_id = $4)
         AND rate_date <= $3 AND (source = 'MANUAL' OR rate_date >= $5)
       ORDER BY (trip_id IS NULL), rate_date DESC, (from_currency <> $1), created_at DESC LIMIT 1`,
      [from, to, date, tripId, addDays(date, -maxAge)],
    );
    return row ? { rate: row.inverse ? invertRate(row.rate) : row.rate, date: row.date, source: row.source } : null;
  }

  /** Makes sure the market rate of a day is stored. Failing is fine: the caller then asks for a manual rate. */
  private async market(from: Currency, to: Currency, wanted: string): Promise<void> {
    const now = today();
    const date = wanted > now ? now : wanted;
    const cached = await this.db.asSystem(null, (tx) =>
      tx.maybe<{ date: string; fresh: boolean }>(
        `SELECT rate_date AS date, created_at > now() - interval '6 hours' AS fresh FROM jtrip.exchange_rates
         WHERE trip_id IS NULL AND from_currency = $1 AND to_currency = $2 AND rate_date BETWEEN $4 AND $3 ORDER BY rate_date DESC LIMIT 1`,
        [from, to, date, addDays(date, -MAX_AGE_DAYS)],
      ),
    );
    if (cached && (cached.date === date || cached.fresh)) return;
    if (!this.config.FX_API_URL) return;
    try {
      const res = await fetch(`${this.config.FX_API_URL}/${date === now ? 'latest' : date}?base=${from}&symbols=${to}`, { signal: AbortSignal.timeout(6_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { date?: string; rates?: Record<string, number> };
      const value = data.rates?.[to];
      if (!value || !(value > 0) || !/^\d{4}-\d\d-\d\d$/.test(data.date ?? '')) throw new Error('unexpected answer');
      await this.db.asSystem(null, (tx) =>
        // A repeated fetch only refreshes created_at ("checked at"); the rate of a past day is final.
        tx.run(
          `INSERT INTO jtrip.exchange_rates (from_currency, to_currency, rate, rate_date, source) VALUES ($1, $2, $3::numeric, $4, 'API')
           ON CONFLICT (from_currency, to_currency, rate_date) WHERE trip_id IS NULL DO UPDATE SET created_at = now()`,
          [from, to, value.toFixed(8), data.date],
        ),
      );
    } catch (e) {
      if (e instanceof AppError) throw e;
      this.log.warn(`Market rate ${from}/${to} ${date}: ${(e as Error).message}`);
    }
  }
}
