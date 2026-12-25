#!/usr/bin/env node
// File: ops/deploy/smoke.mjs — post-deploy smoke test of a running API (Vercel or Docker). Node 18+, no dependencies.
//
//   API_URL=https://<api-host> WEB_ORIGIN=https://<web-host> node ops/deploy/smoke.mjs
//   ACCESS_TOKEN=<token of a signed-in user> ... node ops/deploy/smoke.mjs   (adds the signed-in checks)
//
// Without ACCESS_TOKEN only public behaviour is checked (health, 401, CORS, headers, Swagger off).
// ACCESS_TOKEN is a normal user session token (browser dev tools → Local Storage → sb-…-auth-token →
// access_token); it is read-only here: every request is a GET. Never mint tokens with the JWT secret.
// Exit code 1 when any check fails.
const api = `${(process.env.API_URL ?? '').replace(/\/+$/, '')}/api/v1`;
const origin = process.env.WEB_ORIGIN ?? '';
const token = process.env.ACCESS_TOKEN ?? '';
if (!process.env.API_URL || !origin) {
  console.error('usage: API_URL=https://<api> WEB_ORIGIN=https://<web> [ACCESS_TOKEN=...] node ops/deploy/smoke.mjs');
  process.exit(2);
}

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
};
const get = (path, headers = {}) => fetch(`${api}${path}`, { headers, redirect: 'manual' });

let r = await get('/health');
const health = await r.json().catch(() => ({}));
check('health: status ok, database up', r.status === 200 && health.status === 'ok' && health.database === 'up', `${r.status} ${JSON.stringify(health)}`);
check('security headers, no framework fingerprint', r.headers.get('x-content-type-options') === 'nosniff' && !r.headers.get('x-powered-by'));
r = await get('/products');
check('anonymous request refused (401)', r.status === 401, String(r.status));
r = await fetch(`${api.replace(/\/v1$/, '')}/docs`, { redirect: 'manual' });
check('Swagger UI not served', r.status === 404, String(r.status));
r = await get('/health', { origin });
check('CORS allows the web origin', r.headers.get('access-control-allow-origin') === origin);
r = await get('/health', { origin: 'https://not-allowed.invalid' });
check('CORS refuses other origins', !r.headers.get('access-control-allow-origin'));
r = await get('/auth/me', { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.invalid' });
check('invalid token refused (401)', r.status === 401, String(r.status));

if (token) {
  const auth = { authorization: `Bearer ${token}` };
  r = await get('/auth/me', auth);
  const me = await r.json().catch(() => ({}));
  check('signed-in user', r.status === 200, `${r.status} ${me.email ?? me.code ?? ''} ${me.role?.code ?? ''}`);
  for (const path of ['/dashboard/summary', '/products?pageSize=5', '/lots?pageSize=5', '/assets?pageSize=5', '/repairs?pageSize=5', '/reports']) {
    r = await get(path, auth);
    check(`GET ${path}`, r.status === 200, String(r.status));
  }
} else {
  console.log('SKIP signed-in checks (no ACCESS_TOKEN)');
}

if (origin) {
  // /assets/<id> is a page (QR labels link to it): it must load the app and never be cached for long.
  r = await fetch(`${origin}/assets/00000000-0000-4000-8000-000000000000`);
  const cache = r.headers.get('cache-control') ?? '';
  check('web: asset page deep link loads the app', r.status === 200 && (r.headers.get('content-type') ?? '').includes('text/html') && !cache.includes('immutable'), `${r.status} ${cache}`);
}

console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
