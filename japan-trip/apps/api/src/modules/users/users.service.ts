import type { Currency, Profile } from '@jtrip/shared-types';
import type { UpdateProfileInput } from '@jtrip/validation';
import { Injectable } from '@nestjs/common';
import { Db, setClause } from '../../common/db.js';

const COLUMNS = `id, email, display_name AS "displayName", preferred_currency AS "preferredCurrency"`;

@Injectable()
export class UsersService {
  private readonly seen = new Map<string, string>();
  constructor(private readonly db: Db) {}

  /** Creates the profile on the first request with a verified token, and follows email changes. */
  async ensure(c: { sub: string; email: string; displayName: string }): Promise<void> {
    if (this.seen.get(c.sub) === c.email) return;
    await this.db.asUser(c.sub, (tx) =>
      tx.run(
        `INSERT INTO jtrip.profiles (id, email, display_name) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET email = excluded.email WHERE jtrip.profiles.email <> excluded.email`,
        [c.sub, c.email, c.displayName],
      ),
    );
    if (this.seen.size > 10_000) this.seen.clear();
    this.seen.set(c.sub, c.email);
  }

  profile(userId: string): Promise<Profile> {
    return this.db.asUser(userId, (tx) => tx.one<Profile>(`SELECT ${COLUMNS} FROM jtrip.profiles WHERE id = $1`, [userId]));
  }

  update(userId: string, input: UpdateProfileInput): Promise<Profile> {
    return this.db.asUser(userId, async (tx) => {
      const set = setClause({ display_name: input.displayName, preferred_currency: input.preferredCurrency as Currency | undefined }, 1);
      if (set) await tx.run(`UPDATE jtrip.profiles SET ${set.sql} WHERE id = $1`, [userId, ...set.params]);
      return tx.one<Profile>(`SELECT ${COLUMNS} FROM jtrip.profiles WHERE id = $1`, [userId]);
    });
  }
}
