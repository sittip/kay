// File: frontend/e2e/supabase-mock.ts
// Simulates the Supabase Auth REST endpoints used by supabase-js (password sign-in, user, logout).
// Tokens are real HS256 JWTs with Supabase's claim layout, so the API verifies them for real.
import { createHash, randomUUID } from 'node:crypto';
import type { Page, Route } from '@playwright/test';
import { SignJWT } from 'jose';
import { E2E } from './config';

/**
 * Stable Supabase user id per e-mail (UUID-shaped SHA-256 prefix). Each spec file loads this module
 * afresh, and the API links an account to the first id it sees, so the id must not be random.
 */
const subFor = (email: string) => {
  const h = createHash('sha256').update(`e2e:${email}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

async function sessionFor(email: string) {
  const now = Math.floor(Date.now() / 1000);
  const sub = subFor(email);
  const accessToken = await new SignJWT({ email, role: 'authenticated', aal: 'aal1', amr: [{ method: 'password', timestamp: now }], session_id: randomUUID() })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuer(`${E2E.supabaseUrl}/auth/v1`)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(new TextEncoder().encode(E2E.jwtSecret));
  const user = {
    id: sub,
    aud: 'authenticated',
    role: 'authenticated',
    email,
    email_confirmed_at: new Date().toISOString(),
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    identities: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  return { access_token: accessToken, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: randomUUID(), user };
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });

export async function mockSupabaseAuth(page: Page): Promise<void> {
  let current: Awaited<ReturnType<typeof sessionFor>> | null = null;
  await page.route(`${E2E.supabaseUrl}/auth/v1/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } });
    }
    const url = new URL(request.url());
    if (url.pathname.endsWith('/token') && url.searchParams.get('grant_type') === 'password') {
      const { email, password } = request.postDataJSON() as { email: string; password: string };
      if (password !== E2E.password) {
        return json(route, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      }
      current = await sessionFor(email.trim().toLowerCase());
      return json(route, 200, current);
    }
    if (url.pathname.endsWith('/token') && url.searchParams.get('grant_type') === 'refresh_token' && current) {
      current = await sessionFor(current.user.email);
      return json(route, 200, current);
    }
    if (url.pathname.endsWith('/user') && current) return json(route, 200, current.user);
    if (url.pathname.endsWith('/logout')) {
      current = null;
      return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    return json(route, 404, { code: 404, msg: `not mocked: ${url.pathname}` });
  });
}
