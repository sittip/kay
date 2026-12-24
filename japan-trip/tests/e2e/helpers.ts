import { randomUUID } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';

export const API = 'http://localhost:4173/api';
const MAIL = 'http://localhost:8025/api/v1';
export const PASSWORD = 'correct horse 42';
export interface User { email: string; name: string; token: string; cookie: string }

export async function call<T = any>(user: User | null, method: string, path: string, body?: unknown, status?: number): Promise<T> {
  const r = await fetch(API + path, { method, headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (status ? r.status !== status : !r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
/** The first link in the newest email to this address. */
export async function mailLink(to: string, subject: RegExp): Promise<string> {
  let link = '';
  await expect(async () => {
    const { messages } = (await (await fetch(`${MAIL}/search?query=${encodeURIComponent(`to:${to}`)}`)).json()) as { messages: { ID: string; Subject: string }[] };
    const m = messages.find((x) => subject.test(x.Subject));
    expect(m, `email to ${to}`).toBeTruthy();
    const { HTML, Text } = (await (await fetch(`${MAIL}/message/${m!.ID}`)).json()) as { HTML: string; Text: string };
    link = (/href="([^"]+)"/.exec(HTML)?.[1] ?? /https?:\/\/\S+/.exec(Text)?.[0] ?? '').replaceAll('&amp;', '&');
    expect(link).toMatch(/^http/);
  }).toPass({ timeout: 15_000 });
  return link;
}
export const address = (name: string) => `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`;

export async function user(name: string): Promise<User> {
  const email = address(name);
  await call(null, 'POST', '/auth/register', { email, password: PASSWORD, displayName: name });
  await fetch(await mailLink(email, /confirm/i), { redirect: 'manual' });
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  const session = (await r.json()) as { accessToken: string };
  expect(r.status).toBe(200);
  return { email, name, token: session.accessToken, cookie: /jtrip_refresh=([^;]+)/.exec(r.headers.get('set-cookie')!)![1]! };
}
/** Puts the refresh cookie into the page's browser: the same state as after signing in. */
export async function signIn(page: Page, u: User): Promise<void> {
  await page.context().addCookies([{ name: 'jtrip_refresh', value: u.cookie, domain: 'localhost', path: '/api/auth', httpOnly: true, sameSite: 'Strict' }]);
}
export async function pageOf(browser: Browser, u: User): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, u);
  return page;
}

export interface Group { id: string; owner: User; me: string; members: Record<string, string>; categories: Record<string, string>; methods: Record<string, string> }
/** A trip in the middle of its dates with a locked rate of 0.2, prepared through the public API. */
export async function trip(owner: User, others: [User, string][] = [], o: Record<string, unknown> = {}): Promise<Group> {
  const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const t = await call(owner, 'POST', '/trips', { name: 'Tokyo in spring', destination: 'Tokyo', startDate: day(-3), endDate: day(4), totalBudget: '60000', status: 'ACTIVE', ...o });
  await call(owner, 'PUT', `/trips/${t.id}/exchange-rate`, { rate: '0.2', locked: true });
  for (const [u, role] of others) {
    const i = await call(owner, 'POST', `/trips/${t.id}/invitations`, { email: u.email, role });
    await call(u, 'POST', `/invitations/${i.token}/accept`);
  }
  const by = (list: any[], k: string) => Object.fromEntries(list.map((x) => [x[k], x.id]));
  return {
    id: t.id, owner, me: t.myMemberId, members: by(await call(owner, 'GET', `/trips/${t.id}/members`), 'displayName'),
    categories: by(await call(owner, 'GET', `/trips/${t.id}/categories`), 'code'), methods: by(await call(owner, 'GET', `/trips/${t.id}/payment-methods`), 'type'),
  };
}
export const expense = (g: Group, over: Record<string, unknown> = {}) => ({
  name: 'Ramen', categoryId: g.categories.FOOD, expenseDate: new Date().toISOString().slice(0, 10), amount: '3000', currency: 'JPY', paidBy: g.me, paymentMethodId: g.methods.CREDIT_CARD,
  type: 'SHARED', splitMethod: 'EQUAL', participants: Object.values(g.members).map((memberId) => ({ memberId })), ...over,
});
export const PAGES = ['dashboard', 'budget', 'expenses', 'converter', 'split', 'settlements', 'wallet', 'shopping', 'transport', 'reports', 'members', 'settings'];
/** A trip with something on every page. */
export async function full(owner: User, others: [User, string][]): Promise<Group> {
  const g = await trip(owner, others);
  const p = `/trips/${g.id}`;
  const today = new Date().toISOString().slice(0, 10);
  const ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  for (const [code, amount] of [['FOOD', '12000'], ['ACCOMMODATION', '20000'], ['TRANSPORTATION', '6000'], ['SHOPPING', '8000'], ['ATTRACTIONS', '4000']]) await call(owner, 'POST', `${p}/budgets`, { scope: 'CATEGORY', categoryId: g.categories[code!], amount });
  await call(owner, 'POST', `${p}/budgets`, { scope: 'INDIVIDUAL', amount: '25000' });
  const w = await call(owner, 'POST', `${p}/wallets`, { name: 'Yen in my pocket', currency: 'JPY', initialBalance: '20000', date: ago(3) });
  await call(owner, 'POST', `${p}/wallets/exchange`, { toWalletId: w.id, toAmount: '50000', fromCurrency: 'THB', fromAmount: '10450', date: ago(2) });
  const last = Object.values(g.members).at(-1)!;
  for (const e of [
    { name: 'Hotel in Asakusa', categoryId: g.categories.ACCOMMODATION, amount: '98000', expenseDate: ago(3) }, { name: 'Sushi in Tsukiji', amount: '14800', expenseDate: ago(2), paidBy: last },
    { name: 'teamLab tickets', categoryId: g.categories.ATTRACTIONS, amount: '11400', expenseDate: ago(1) }, { name: 'Ramen in Shinjuku', amount: '3150', expenseDate: today, paymentMethodId: g.methods.CASH, walletId: w.id },
    { name: 'Travel insurance', categoryId: g.categories.INSURANCE, amount: '1290.50', currency: 'THB', type: 'PERSONAL', splitMethod: 'INDIVIDUAL', participants: [], expenseDate: ago(3) },
  ]) await call(owner, 'POST', `${p}/expenses`, expense(g, e));
  const { categoryId: _c, ...ride } = expense(g, { name: undefined, amount: '3070', expenseDate: ago(3) });
  await call(owner, 'POST', `${p}/transport`, { ...ride, mode: 'AIRPORT_TRANSFER', provider: 'JR East', origin: 'Narita Airport', destination: 'Tokyo Station' });
  await call(owner, 'POST', `${p}/transport`, { ...ride, amount: '14720', mode: 'SHINKANSEN', provider: 'JR Central', origin: 'Tokyo', destination: 'Kyoto', expenseDate: today });
  await call(owner, 'POST', `${p}/shopping`, { productName: 'Sunscreen', store: 'Matsumoto Kiyoshi', quantity: 3, unitPrice: '880', currency: 'JPY', taxFree: true });
  await call(owner, 'POST', `${p}/shopping`, { productName: 'Running shoes', store: 'ABC-Mart', unitPrice: '15400', currency: 'JPY', discountType: 'PERCENT', discountValue: '10' });
  return g;
}
