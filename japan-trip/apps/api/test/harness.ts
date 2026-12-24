import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Member, Trip } from '@jtrip/shared-types';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import pg from 'pg';
import request from 'supertest';
// @ts-expect-error plain JS module shared with the CLI
import { migrate } from '../../../database/lib.mjs';
import { createApp } from '../src/app.setup.js';
import { loadConfig } from '../src/config.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://jowner:jt@localhost:5432/postgres';
export interface Person { id: string; email: string; name: string; token: string }
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

/** A throw-away database with all migrations, the real app, and a stand-in for Supabase's JWKS and the rate API. */
export class Harness {
  app!: NestExpressApplication;
  /** Connects as the owner, past row level security, to check what is really stored. */
  sql!: pg.Pool;
  /** What the rate API answers; null = it is down. */
  market: { rate: number; date?: string } | null = { rate: 0.21 };
  marketCalls = 0;
  private key!: CryptoKey;
  private stub!: Server;
  private readonly name = `jtrip_test_${randomUUID().slice(0, 8)}`;
  private readonly dir = mkdtempSync(join(tmpdir(), 'jtrip-'));
  issuer = '';

  static async start(env: Record<string, string> = {}): Promise<Harness> {
    const h = new Harness();
    const url = new URL(ADMIN_URL);
    await h.admin(`CREATE DATABASE ${h.name}`);
    url.pathname = `/${h.name}`;
    await migrate(url.toString(), { quiet: true });

    const { publicKey, privateKey } = await generateKeyPair('ES256');
    h.key = privateKey;
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'ES256', use: 'sig' };
    h.stub = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url!.includes('jwks')) return void res.end(JSON.stringify({ keys: [jwk] }));
      h.marketCalls++;
      const u = new URL(req.url!, 'http://x');
      if (!h.market) return void res.writeHead(503).end('{}');
      const day = u.pathname.split('/').pop()!;
      res.end(JSON.stringify({ date: h.market.date ?? (day === 'latest' ? new Date().toISOString().slice(0, 10) : day), rates: { [u.searchParams.get('symbols')!]: h.market.rate } }));
    });
    await new Promise<void>((r) => h.stub.listen(0, '127.0.0.1', r));
    h.issuer = `http://127.0.0.1:${(h.stub.address() as AddressInfo).port}`;
    h.app = await createApp(loadConfig({
      NODE_ENV: 'test', DATABASE_URL: url.toString(), SUPABASE_URL: h.issuer, SUPABASE_AUTH_URL: h.issuer, WEB_URL: 'http://localhost:5173', STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: h.dir, FX_API_URL: `${h.issuer}/fx`,
      RATE_LIMIT_PER_MINUTE: '100000', ...env,
    }));
    await h.app.init();
    h.sql = new pg.Pool({ connectionString: url.toString(), max: 4 });
    return h;
  }

  async stop(): Promise<void> {
    await this.app?.close();
    await this.sql?.end();
    this.stub?.close();
    rmSync(this.dir, { recursive: true, force: true });
    await this.admin(`DROP DATABASE IF EXISTS ${this.name} WITH (FORCE)`);
  }

  sign(claims: Record<string, unknown>, o: { key?: CryptoKey; issuer?: string; audience?: string; expires?: string } = {}): Promise<string> {
    return new SignJWT({ role: 'authenticated', ...claims }).setProtectedHeader({ alg: 'ES256', kid: 'test' }).setIssuedAt().setIssuer(o.issuer ?? this.issuer).setAudience(o.audience ?? 'authenticated').setExpirationTime(o.expires ?? '1h').sign(o.key ?? this.key);
  }

  async person(name: string): Promise<Person> {
    const id = randomUUID();
    const email = `${name.toLowerCase()}-${id.slice(0, 6)}@example.com`;
    const token = await this.sign({ sub: id, email, user_metadata: { display_name: name } });
    await this.call(token, 'get', '/users/me');
    return { id, email, name, token };
  }

  /** Calls the API and checks the status; the error body is in the message when it differs. */
  async call<T = any>(as: Person | string | null, method: Method, path: string, body?: unknown, status?: number): Promise<T> {
    let r = request(this.app.getHttpServer())[method](`/api${path}`);
    if (as) r = r.set('Authorization', `Bearer ${typeof as === 'string' ? as : as.token}`);
    const res = await (body === undefined ? r : r.send(body as object));
    const ok = status === undefined ? res.status < 300 : res.status === status;
    if (!ok) throw new Error(`${method.toUpperCase()} ${path}: expected ${status ?? '2xx'}, got ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as T;
  }
  http() {
    return request(this.app.getHttpServer());
  }

  /** A trip at 0.25 THB per JPY, with the first person as owner and the others invited and accepted. */
  async trip(owner: Person, others: [Person, 'ADMIN' | 'EDITOR' | 'VIEWER'][] = [], o: Record<string, unknown> = {}): Promise<TripFixture> {
    const trip = await this.call<Trip>(owner, 'post', '/trips', { name: 'Tokyo', destination: 'Tokyo', startDate: '2026-04-01', endDate: '2026-04-07', totalBudget: '50000', ...o });
    await this.call(owner, 'put', `/trips/${trip.id}/exchange-rate`, { rate: '0.25', locked: false });
    for (const [p, role] of others) {
      const inv = await this.call(owner, 'post', `/trips/${trip.id}/invitations`, { email: p.email, role });
      await this.call(p, 'post', `/invitations/${inv.token}/accept`);
    }
    const members = await this.call<Member[]>(owner, 'get', `/trips/${trip.id}/members`);
    const categories = await this.call<{ id: string; code: string }[]>(owner, 'get', `/trips/${trip.id}/categories`);
    const methods = await this.call<{ id: string; type: string }[]>(owner, 'get', `/trips/${trip.id}/payment-methods`);
    const m = (p: Person) => members.find((x) => x.userId === p.id)!.id;
    const cat = (code: string) => categories.find((c) => c.code === code)!.id;
    const pay = (type: string) => methods.find((x) => x.type === type)!.id;
    return {
      id: trip.id, m, cat, pay,
      expense: (payer, people, over = {}) => ({
        name: 'Ramen', categoryId: cat('FOOD'), expenseDate: '2026-04-02', amount: '1000', currency: 'JPY', paidBy: m(payer), paymentMethodId: pay('CREDIT_CARD'), type: 'SHARED', splitMethod: 'EQUAL', participants: people.map((p) => ({ memberId: m(p) })), ...over,
      }),
    };
  }

  private async admin(sql: string): Promise<void> {
    const c = new pg.Client(ADMIN_URL);
    await c.connect();
    await c.query(sql).finally(() => c.end());
  }
}

export interface TripFixture {
  id: string;
  m: (p: Person) => string;
  cat: (code: string) => string;
  pay: (type: string) => string;
  expense: (payer: Person, people: Person[], over?: Record<string, unknown>) => Record<string, any>;
}
export const code = (body: { code?: string }) => body.code;
