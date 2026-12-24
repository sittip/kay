import { generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Harness, type Person, type TripFixture } from './harness.js';

let h: Harness;
let owner: Person, admin: Person, editor: Person, viewer: Person, stranger: Person;
let t: TripFixture;

beforeAll(async () => {
  h = await Harness.start();
  [owner, admin, editor, viewer, stranger] = await Promise.all(['Olive', 'Adam', 'Edith', 'Vera', 'Sam'].map((n) => h.person(n))) as [Person, Person, Person, Person, Person];
  t = await h.trip(owner, [[admin, 'ADMIN'], [editor, 'EDITOR'], [viewer, 'VIEWER']]);
});
afterAll(() => h.stop());

describe('authentication', () => {
  it('protects every endpoint that is not explicitly public', async () => {
    const doc = (await h.http().get('/api/docs/openapi.json')).body as { paths: Record<string, Record<string, { security?: unknown[] }>> };
    const open: string[] = [];
    for (const [path, ops] of Object.entries(doc.paths))
      for (const method of Object.keys(ops)) {
        const res = await (h.http() as any)[method](path.replace(/\{\w+\}/g, '3f2b8c1e-8a55-4d0e-9d6d-2f1f0f7c9a11'));
        if (res.status !== 401 || res.body.code === 'NO_SESSION') open.push(`${method} ${path}`);
      }
    expect(open.sort()).toEqual([
      'get /api/health', 'get /api/settings', 'post /api/auth/forgot-password', 'post /api/auth/login', 'post /api/auth/logout', 'post /api/auth/refresh', 'post /api/auth/register', 'post /api/auth/reset-password',
    ]);
  });
  it('rejects forged, expired and foreign tokens', async () => {
    const claims = { sub: owner.id, email: owner.email };
    const { privateKey } = await generateKeyPair('ES256');
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ ...claims, role: 'authenticated', aud: 'authenticated', iss: h.issuer, exp: 9e9 })).toString('base64url')}.`;
    for (const token of [
      none, 'garbage', await h.sign(claims, { key: privateKey }), await h.sign(claims, { issuer: 'https://evil' }), await h.sign(claims, { audience: 'anon' }), await h.sign(claims, { expires: '-1m' }),
      await h.sign({ ...claims, role: 'anon' }), await h.sign({ ...claims, is_anonymous: true }),
    ]) await h.call(token, 'get', '/trips', undefined, 401);
  });
});

describe('trip isolation', () => {
  it('a stranger gets 404 everywhere and sees nothing', async () => {
    const e = await h.call(owner, 'post', `/trips/${t.id}/expenses`, t.expense(owner, [owner, editor]));
    expect(await h.call(stranger, 'get', '/trips')).toEqual([]);
    for (const p of ['', '/members', '/expenses', '/budgets', '/settlements', '/wallets', '/shopping', '/transport', '/dashboard', '/reports/summary', '/reports/cash-flow', '/audit-logs', '/categories', '/invitations'])
      await h.call(stranger, 'get', `/trips/${t.id}${p}`, undefined, 404);
    await h.call(stranger, 'get', `/expenses/${e.id}`, undefined, 404);
    await h.call(stranger, 'delete', `/expenses/${e.id}`, undefined, 404);
    await h.call(stranger, 'post', `/trips/${t.id}/expenses`, t.expense(owner, [owner]), 404);
    await h.call(stranger, 'get', `/currency/rates/history?from=JPY&to=THB&tripId=${t.id}`, undefined, 404);
  });
  it('members and categories of another trip are refused', async () => {
    const other = await h.trip(stranger);
    await h.call(owner, 'post', `/trips/${t.id}/expenses`, t.expense(owner, [owner], { participants: [{ memberId: other.m(stranger) }] }), 422);
    const custom = await h.call(stranger, 'post', `/trips/${other.id}/categories`, { name: 'Secret' });
    await h.call(owner, 'post', `/trips/${t.id}/expenses`, t.expense(owner, [owner], { categoryId: custom.id }), 422);
  });
  it('row level security holds even without the API checks', async () => {
    const c = await h.sql.connect();
    try {
      const as = async (p: Person, sql: string, params: unknown[] = []) => {
        await c.query('BEGIN');
        try {
          await c.query("SELECT set_config('app.user_id', $1, true)", [p.id]);
          await c.query('SET LOCAL ROLE jtrip_api');
          return (await c.query(sql, params)).rowCount;
        } finally {
          await c.query('ROLLBACK');
        }
      };
      for (const table of ['trips', 'trip_members', 'expenses', 'expense_splits', 'audit_logs', 'exchange_rates'])
        expect(await as(stranger, `SELECT 1 FROM jtrip.${table} WHERE ${table === 'trips' ? 'id' : 'trip_id'} = $1`, [t.id])).toBe(0);
      expect(await as(owner, 'SELECT 1 FROM jtrip.expenses WHERE trip_id = $1', [t.id])).toBeGreaterThan(0);
      expect(await as(viewer, `UPDATE jtrip.expenses SET amount = 1 WHERE trip_id = $1`, [t.id])).toBe(0);
      expect(await as(editor, `UPDATE jtrip.trips SET name = 'x' WHERE id = $1`, [t.id])).toBe(0);
      await expect(as(admin, `UPDATE jtrip.trip_members SET role = 'OWNER' WHERE id = $1`, [t.m(admin)])).rejects.toThrow(/row-level security/);
      expect(await as(editor, `UPDATE jtrip.trip_members SET role = 'ADMIN' WHERE id = $1`, [t.m(viewer)]).catch(() => 0)).toBe(0);
      await expect(as(editor, `UPDATE jtrip.trip_members SET role = 'ADMIN' WHERE id = $1`, [t.m(editor)])).rejects.toThrow(/row-level security/);
      await expect(as(stranger, `INSERT INTO jtrip.trip_members (trip_id, user_id, role) VALUES ($1, $2, 'ADMIN')`, [t.id, stranger.id])).rejects.toThrow(/permission denied/);
      await expect(as(owner, 'DELETE FROM jtrip.audit_logs')).rejects.toThrow(/permission denied/);
      await expect(as(owner, 'DELETE FROM jtrip.expenses')).rejects.toThrow(/permission denied/);
    } finally {
      c.release();
    }
  });
  it('every table has row level security', async () => {
    const { rows } = await h.sql.query(`SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE nspname = 'jtrip' AND relkind = 'r' AND NOT relrowsecurity`);
    expect(rows).toEqual([]);
  });
});

describe('roles', () => {
  it('viewer reads only', async () => {
    await h.call(viewer, 'get', `/trips/${t.id}/dashboard`);
    await h.call(viewer, 'post', `/trips/${t.id}/expenses`, t.expense(viewer, [viewer]), 403);
    await h.call(viewer, 'post', `/trips/${t.id}/wallets`, { name: 'x', currency: 'JPY', date: '2026-04-01' }, 403);
    await h.call(viewer, 'post', `/trips/${t.id}/shopping`, { productName: 'x', unitPrice: '1', currency: 'JPY' }, 403);
  });
  it('editor adds expenses, changes only their own or paid ones, and cannot administer', async () => {
    const mine = await h.call(editor, 'post', `/trips/${t.id}/expenses`, t.expense(owner, [owner, editor]));
    const theirs = await h.call(owner, 'post', `/trips/${t.id}/expenses`, t.expense(owner, [owner, editor]));
    const paidByMe = await h.call(owner, 'post', `/trips/${t.id}/expenses`, t.expense(editor, [owner, editor]));
    await h.call(editor, 'patch', `/expenses/${mine.id}`, { ...t.expense(owner, [owner, editor], { name: 'Udon' }), version: 1 });
    await h.call(editor, 'patch', `/expenses/${paidByMe.id}`, { ...t.expense(editor, [owner, editor], { name: 'Udon' }), version: 1 });
    await h.call(editor, 'patch', `/expenses/${theirs.id}`, { ...t.expense(owner, [owner]), version: 1 }, 403);
    await h.call(editor, 'delete', `/expenses/${theirs.id}`, undefined, 403);
    await h.call(admin, 'delete', `/expenses/${mine.id}`);
    await h.call(editor, 'patch', `/trips/${t.id}`, { name: 'x' }, 403);
    await h.call(editor, 'post', `/trips/${t.id}/invitations`, { email: 'a@b.co', role: 'VIEWER' }, 403);
    await h.call(editor, 'post', `/trips/${t.id}/budgets`, { scope: 'CATEGORY', categoryId: t.cat('FOOD'), amount: '1' }, 403);
    await h.call(editor, 'put', `/trips/${t.id}/exchange-rate`, { rate: '1', locked: false }, 403);
    await h.call(editor, 'patch', `/trips/${t.id}/members/${t.m(viewer)}`, { role: 'ADMIN' }, 403);
  });
  it('admin manages, but not the owner and not deletion', async () => {
    await h.call(admin, 'patch', `/trips/${t.id}`, { name: 'Tokyo 2026' });
    await h.call(admin, 'patch', `/trips/${t.id}/members/${t.m(owner)}`, { role: 'VIEWER' }, 403);
    await h.call(admin, 'delete', `/trips/${t.id}/members/${t.m(owner)}`, undefined, 403);
    await h.call(admin, 'patch', `/trips/${t.id}/members/${t.m(viewer)}`, { role: 'OWNER' }, 400);
    await h.call(admin, 'delete', `/trips/${t.id}`, undefined, 403);
    await h.call(admin, 'post', `/trips/${t.id}/transfer-ownership`, { memberId: t.m(admin) }, 403);
  });
  it('transfers ownership to exactly one new owner', async () => {
    const x = await h.trip(owner, [[admin, 'EDITOR']]);
    const after = await h.call(owner, 'post', `/trips/${x.id}/transfer-ownership`, { memberId: x.m(admin) });
    expect(after.myRole).toBe('ADMIN');
    expect((await h.call(admin, 'get', `/trips/${x.id}`)).myRole).toBe('OWNER');
    await h.call(owner, 'delete', `/trips/${x.id}`, undefined, 403);
    await h.call(admin, 'delete', `/trips/${x.id}`);
    await h.call(owner, 'get', `/trips/${x.id}`, undefined, 404);
  });
});

describe('personal expenses are private', () => {
  it('nobody else sees them: not in lists, detail, totals, reports, receipts or the audit log', async () => {
    const x = await h.trip(owner, [[admin, 'ADMIN'], [editor, 'EDITOR']]);
    const secret = await h.call(editor, 'post', `/trips/${x.id}/expenses`, x.expense(editor, [], { type: 'PERSONAL', splitMethod: 'INDIVIDUAL', name: 'Surprise gift' }));
    expect(secret.splits).toHaveLength(1);
    const file = (await h.http().post(`/api/expenses/${secret.id}/attachments`).set('Authorization', `Bearer ${editor.token}`).attach('file', Buffer.from('%PDF-1.4 receipt'), 'r.pdf')).body;
    for (const p of [owner, admin]) {
      await h.call(p, 'get', `/expenses/${secret.id}`, undefined, 404);
      await h.call(p, 'patch', `/expenses/${secret.id}`, { ...x.expense(p, [p]), version: 1 }, 404);
      await h.call(p, 'get', `/attachments/${file.id}`, undefined, 404);
      expect((await h.call(p, 'get', `/trips/${x.id}/expenses`)).total).toBe(0);
      expect((await h.call(p, 'get', `/trips/${x.id}/dashboard`)).cards.totalExpenses).toBe('0.00');
      expect((await h.call(p, 'get', `/trips/${x.id}`)).spent).toBe('0.00');
      expect(JSON.stringify(await h.call(p, 'get', `/trips/${x.id}/reports/members`))).not.toContain('250.00');
      expect(JSON.stringify(await h.call(p, 'get', `/trips/${x.id}/audit-logs?pageSize=100`))).not.toMatch(/Surprise|r\.pdf/);
    }
    expect((await h.call(editor, 'get', `/trips/${x.id}/dashboard`)).cards.totalExpenses).toBe('250.00');
    expect(JSON.stringify(await h.call(editor, 'get', `/trips/${x.id}/audit-logs`))).toContain('Surprise gift');
    expect((await h.call(owner, 'get', `/trips/${x.id}/settlements`)).suggestions).toEqual([]);
  });
  it('cannot be created in someone else’s name', async () => {
    const r = await h.call(admin, 'post', `/trips/${t.id}/expenses`, t.expense(editor, [], { type: 'PERSONAL' }), 422);
    expect(r.code).toBe('PERSONAL_PAYER');
  });
  it('a personal expense from a shared wallet shows without its name', async () => {
    const x = await h.trip(owner, [[editor, 'EDITOR']]);
    const w = await h.call(owner, 'post', `/trips/${x.id}/wallets`, { name: 'Kitty', currency: 'JPY', initialBalance: '5000', isShared: true, date: '2026-04-01' });
    await h.call(editor, 'post', `/trips/${x.id}/expenses`, x.expense(editor, [], { type: 'PERSONAL', name: 'Ring', paymentMethodId: x.pay('CASH'), walletId: w.id }));
    const [row] = await h.call(owner, 'get', `/wallets/${w.id}/transactions`);
    expect(row).toMatchObject({ description: 'Private expense', expenseId: null, amount: '-1000.00', balanceAfter: '4000.00' });
    expect(JSON.stringify(await h.call(owner, 'get', `/trips/${x.id}/reports/cash-flow`))).not.toContain('Ring');
  });
  it('private wallets, shopping lists and individual budgets stay with their owner', async () => {
    const x = await h.trip(owner, [[editor, 'EDITOR']]);
    const w = await h.call(editor, 'post', `/trips/${x.id}/wallets`, { name: 'Mine', currency: 'JPY', initialBalance: '5000', date: '2026-04-01' });
    await h.call(editor, 'post', `/trips/${x.id}/shopping`, { productName: 'Kimono', unitPrice: '9000', currency: 'JPY' });
    await h.call(editor, 'post', `/trips/${x.id}/budgets`, { scope: 'INDIVIDUAL', amount: '777' });
    expect(await h.call(owner, 'get', `/trips/${x.id}/wallets`)).toEqual([]);
    await h.call(owner, 'get', `/wallets/${w.id}/transactions`, undefined, 404);
    expect((await h.call(owner, 'get', `/trips/${x.id}/shopping`)).items).toEqual([]);
    expect((await h.call(owner, 'get', `/trips/${x.id}/budgets`)).budgets).toEqual([]);
    // Without ids and addresses: they are random and may contain 777.
    const audit = await h.call(owner, 'get', `/trips/${x.id}/audit-logs?pageSize=100`);
    expect(audit.items.length).toBeGreaterThan(0);
    for (const e of audit.items) {
      expect(['cash_wallets', 'cash_transactions', 'shopping_items', 'budgets']).not.toContain(e.entityType);
      expect(e.summary.replace(/\S+@\S+/g, '')).not.toMatch(/Mine|Kimono|777/);
    }
  });
});

describe('invitations and membership', () => {
  it('validates the account, works once, and never duplicates a membership', async () => {
    const x = await h.trip(owner);
    const guest = await h.person('Gus');
    const inv = await h.call(owner, 'post', `/trips/${x.id}/invitations`, { email: guest.email.toUpperCase(), role: 'EDITOR' });
    expect((await h.sql.query('SELECT token_hash FROM jtrip.trip_invitations WHERE id = $1', [inv.id])).rows[0].token_hash).not.toBe(inv.token);
    await h.call(stranger, 'post', `/invitations/${inv.token}/accept`, undefined, 403);
    expect((await h.call(guest, 'get', '/invitations')).map((i: { id: string }) => i.id)).toEqual([inv.id]);
    await h.call(guest, 'post', `/invitations/${inv.token}/accept`);
    await h.call(guest, 'post', `/invitations/${inv.token}/accept`, undefined, 410);
    await h.call(owner, 'post', `/trips/${x.id}/invitations`, { email: guest.email, role: 'EDITOR' }, 409);
  });
  it('open link: limited uses under concurrency, expiry and withdrawal', async () => {
    const x = await h.trip(owner);
    const inv = await h.call(owner, 'post', `/trips/${x.id}/invitations`, { role: 'VIEWER', maxUses: 2 });
    const guests = await Promise.all(['A', 'B', 'C', 'D'].map((n) => h.person(n)));
    const results = await Promise.all(guests.map((g) => h.http().post(`/api/invitations/${inv.token}/accept`).set('Authorization', `Bearer ${g.token}`)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 410, 410]);
    const second = await h.call(owner, 'post', `/trips/${x.id}/invitations`, { role: 'VIEWER' });
    await h.sql.query(`UPDATE jtrip.trip_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [second.id]);
    expect((await h.call(stranger, 'post', `/invitations/${second.token}/accept`, undefined, 410)).code).toBe('INVITATION_EXPIRED');
    const third = await h.call(owner, 'post', `/trips/${x.id}/invitations`, { role: 'VIEWER' });
    await h.call(owner, 'delete', `/trips/${x.id}/invitations/${third.id}`);
    await h.call(stranger, 'post', `/invitations/${third.token}/accept`, undefined, 410);
  });
  it('can be declined', async () => {
    const x = await h.trip(owner);
    const inv = await h.call(owner, 'post', `/trips/${x.id}/invitations`, { email: stranger.email, role: 'ADMIN' });
    await h.call(stranger, 'post', `/invitations/${inv.token}/reject`);
    await h.call(stranger, 'post', `/invitations/${inv.token}/accept`, undefined, 410);
  });
  it('members leave only when settled, lose access at once, and can rejoin with their history', async () => {
    const x = await h.trip(owner, [[editor, 'EDITOR']]);
    const e = await h.call(owner, 'post', `/trips/${x.id}/expenses`, x.expense(owner, [owner, editor]));
    expect((await h.call(editor, 'delete', `/trips/${x.id}/members/${x.m(editor)}`, undefined, 422)).code).toBe('MEMBER_HAS_BALANCE');
    await h.call(owner, 'delete', `/expenses/${e.id}`);
    await h.call(editor, 'delete', `/trips/${x.id}/members/${x.m(editor)}`);
    await h.call(editor, 'get', `/trips/${x.id}`, undefined, 404);
    await h.call(owner, 'post', `/trips/${x.id}/expenses`, x.expense(owner, [owner, editor]), 422);
    const inv = await h.call(owner, 'post', `/trips/${x.id}/invitations`, { email: editor.email, role: 'VIEWER' });
    await h.call(editor, 'post', `/invitations/${inv.token}/accept`);
    const again = (await h.call(owner, 'get', `/trips/${x.id}/members`)).filter((m: { userId: string }) => m.userId === editor.id);
    expect(again).toMatchObject([{ id: x.m(editor), role: 'VIEWER', status: 'ACTIVE' }]);
  });
  it('member activity: admins see it, editors only their own', async () => {
    const a = await h.call(admin, 'get', `/trips/${t.id}/members/${t.m(editor)}/activity`);
    expect(a.items.some((i: { summary: string }) => i.summary.startsWith('Changed expense: Udon'))).toBe(true);
    expect((await h.call(editor, 'get', `/trips/${t.id}/members/${t.m(owner)}/activity`)).total).toBe(0);
  });
});
