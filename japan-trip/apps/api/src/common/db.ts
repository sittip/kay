import { readFileSync } from 'node:fs';
import { rootCertificates } from 'node:tls';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { CONFIG, type Config } from '../config.js';

const parsers: Record<number, (v: string) => unknown> = {
  1082: (v) => v, // date stays YYYY-MM-DD
  1184: (v) => new Date(v).toISOString(),
  20: Number, // count()
};
const types = { getTypeParser: ((oid: number, format?: 'text' | 'binary') => parsers[oid] ?? pg.types.getTypeParser(oid, format as 'text')) as typeof pg.types.getTypeParser };

/** One open transaction. Numeric columns arrive as strings and stay strings. */
export class Tx {
  constructor(private readonly client: pg.PoolClient) {}
  async many<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query(sql, params)).rows as T[];
  }
  async maybe<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.many<T>(sql, params))[0];
  }
  async one<T>(sql: string, params: unknown[] = []): Promise<T> {
    const row = await this.maybe<T>(sql, params);
    if (row === undefined) throw new Error('Expected a row');
    return row;
  }
  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.client.query(sql, params)).rowCount ?? 0;
  }
  /** Serialises financial writes of one trip, so balance checks cannot race. */
  async lockTrip(tripId: string): Promise<void> {
    await this.run('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [tripId]);
  }
}

@Injectable()
export class Db implements OnApplicationShutdown {
  readonly pool: pg.Pool;

  constructor(@Inject(CONFIG) config: Config) {
    let connectionString = config.DATABASE_URL;
    let ssl: pg.PoolConfig['ssl'];
    if (config.DATABASE_SSL) {
      const u = new URL(connectionString);
      for (const p of ['sslmode', 'ssl', 'sslrootcert', 'uselibpqcompat', 'supa', 'pgbouncer']) u.searchParams.delete(p);
      connectionString = u.toString();
      ssl = { rejectUnauthorized: true, ca: config.DATABASE_SSL_CA?.replace(/\\n/g, '\n') ?? [...rootCertificates, readFileSync(new URL('../../assets/supabase-ca.pem', import.meta.url), 'utf8')] };
    }
    this.pool = new pg.Pool({ connectionString, ...(ssl ? { ssl } : {}), max: config.DATABASE_POOL_MAX, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000, types });
    this.pool.on('error', () => undefined); // an idle connection dropped; the pool replaces it
  }

  /** Runs as the signed-in user under row level security. Every user request goes through here. */
  asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction(userId, true, fn);
  }

  /**
   * Bypasses row level security. Only for steps no single user may do alone: accepting an invitation,
   * transferring ownership, and storing market rates. The caller must check authorization itself.
   */
  asSystem<T>(actorId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction(actorId, false, fn);
  }

  private async transaction<T>(userId: string | null, restricted: boolean, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.user_id', $1, true), set_config('statement_timeout', '20000', true)", [userId ?? '']);
      if (restricted) await client.query('SET LOCAL ROLE jtrip_api');
      const result = await fn(new Tx(client));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch((r: Error) => (broken = r));
      throw e;
    } finally {
      client.release(broken);
    }
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }
}

/** Collects WHERE conditions with numbered parameters. */
export class Where {
  readonly params: unknown[];
  private readonly parts: string[] = [];
  constructor(...params: unknown[]) {
    this.params = params;
  }
  /** `$?` in the condition is replaced by the parameter's number. Skipped when the value is undefined. */
  and(condition: string, value?: unknown): this {
    if (value === undefined && condition.includes('$?')) return this;
    if (condition.includes('$?')) {
      this.params.push(value);
      condition = condition.replaceAll('$?', `$${this.params.length}`);
    }
    this.parts.push(condition);
    return this;
  }
  get sql(): string {
    return this.parts.length ? this.parts.join(' AND ') : 'true';
  }
}

/** Builds "SET a = $n" for the defined keys only. */
export function setClause(values: Record<string, unknown>, offset: number): { sql: string; params: unknown[] } | null {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  if (!entries.length) return null;
  return { sql: entries.map(([k], i) => `${k} = $${offset + i + 1}`).join(', '), params: entries.map(([, v]) => v) };
}
