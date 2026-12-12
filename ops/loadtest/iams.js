// File: ops/loadtest/iams.js — k6 load test for IAMS (staging only: it posts real stock documents).
//
//   k6 run -e BASE_URL=https://staging.example.com -e JWT_SECRET=<staging SUPABASE_JWT_SECRET> ops/loadtest/iams.js
//   (or ops/loadtest/run.sh, which runs k6 in Docker next to a compose stack)
//
// Needs the demo seed (users admin@/staff.bkk@/viewer@/somchai@example.com, product ACC-MOUSE-USB in
// WH-BKK-HQ slot B-02-01-01, an in-stock notebook asset in WH-BKK-HQ), an HS256 JWT secret to mint tokens like Supabase does, and a rate limit high
// enough for one source IP (THROTTLE_LIMIT).
//
// Scenarios (run at the same time):
//   browse — ramps to 50 users reading dashboard, inventory, documents, assets and reports
//   issue  — 50 users race to issue ISSUE_ATTEMPTS single units from a slot holding exactly STOCK units:
//            exactly STOCK documents must succeed, the rest get 409 INSUFFICIENT_STOCK, the slot ends at 0
//   repair — REPAIR_ATTEMPTS users report the same asset at once (V3): exactly one request is opened,
//            the rest get 409 REPAIR_ALREADY_OPEN / INVALID_ASSET_TRANSITION; teardown cancels it
import { check, fail, group } from 'k6';
import k6crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const BASE = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const SECRET = __ENV.JWT_SECRET || fail('JWT_SECRET is required');
const ISSUER = __ENV.JWT_ISSUER || `${__ENV.SUPABASE_URL || 'https://smoke.supabase.co'}/auth/v1`;
const STOCK = Number(__ENV.STOCK || 300);
const ISSUE_ATTEMPTS = Number(__ENV.ISSUE_ATTEMPTS || 400);
const BROWSE_VUS = Number(__ENV.BROWSE_VUS || 50);
const HOLD = __ENV.HOLD || '1m';
const REPAIR_ATTEMPTS = Number(__ENV.REPAIR_ATTEMPTS || 30);

const issued = new Counter('stock_out_posted');
const refused = new Counter('stock_out_insufficient');
const unexpected = new Counter('stock_out_unexpected');
const issueTime = new Trend('stock_out_duration', true);
const repairOpened = new Counter('repair_opened');
const repairRefused = new Counter('repair_duplicate_refused');
const repairUnexpected = new Counter('repair_unexpected');

// Expected statuses: 409 is a correct answer for an over-issue, not a failure.
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

export const options = {
  scenarios: {
    browse: {
      executor: 'ramping-vus',
      exec: 'browse',
      startVUs: 0,
      stages: [
        { duration: '20s', target: BROWSE_VUS },
        { duration: HOLD, target: BROWSE_VUS },
        { duration: '10s', target: 0 },
      ],
    },
    issue: {
      executor: 'shared-iterations',
      exec: 'issue',
      vus: 50,
      iterations: ISSUE_ATTEMPTS,
      startTime: '20s',
      maxDuration: '3m',
    },
    repair: {
      executor: 'shared-iterations',
      exec: 'repair',
      vus: Math.min(REPAIR_ATTEMPTS, 30),
      iterations: REPAIR_ATTEMPTS,
      startTime: '25s',
      maxDuration: '1m',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:browse}': ['p(95)<500', 'p(99)<1500'],
    'http_req_duration{name:report-preview}': ['p(95)<2000'],
    stock_out_duration: ['p(95)<1500'],
    stock_out_posted: [`count==${STOCK}`],
    stock_out_insufficient: [`count==${Math.max(ISSUE_ATTEMPTS - STOCK, 0)}`],
    stock_out_unexpected: ['count==0'],
    repair_opened: ['count==1'],
    repair_duplicate_refused: [`count==${REPAIR_ATTEMPTS - 1}`],
    repair_unexpected: ['count==0'],
    'http_req_duration{name:repair-request}': ['p(95)<1500'],
    checks: ['rate>0.99'],
  },
};

// --- Tokens shaped like Supabase access tokens (one stable subject per e-mail) -------------------
function b64(obj) {
  return encoding.b64encode(JSON.stringify(obj), 'rawurl');
}
function subjectFor(email) {
  const h = k6crypto.sha256(email, 'hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function token(email) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: subjectFor(email),
    email,
    role: 'authenticated',
    aud: 'authenticated',
    iss: ISSUER,
    iat: now - 10,
    exp: now + 3600,
  })}`;
  return `${body}.${k6crypto.hmac('sha256', SECRET, body, 'base64rawurl')}`;
}
function uuid() {
  const b = new Uint8Array(k6crypto.randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function headers(email, extra = {}) {
  return { headers: { Authorization: `Bearer ${token(email)}`, 'Accept-Language': 'th', ...extra } };
}
function json(res) {
  try {
    return res.json();
  } catch (_) {
    return null;
  }
}

// --- Setup: put exactly STOCK units of the mouse in its slot -------------------------------------
export function setup() {
  const admin = headers('admin@example.com');
  const me = http.get(`${API}/auth/me`, admin);
  if (me.status !== 200) fail(`admin cannot sign in (${me.status}): check JWT_SECRET / JWT_ISSUER and the seed`);

  const rows = json(http.get(`${API}/inventory/balances?search=ACC-MOUSE-USB&includeZero=true&pageSize=50`, admin)).data;
  const slot = rows.find((r) => r.warehouseCode === 'WH-BKK-HQ' && r.locationCode === 'B-02-01-01');
  if (!slot) fail('seeded mouse balance not found in WH-BKK-HQ B-02-01-01');
  const current = Number(slot.quantity);
  const requester = json(http.get(`${API}/stock-out/requesters?search=somchai`, headers('staff.bkk@example.com')))[0];
  if (!requester) fail('requester somchai not found');

  const base = { warehouseId: slot.warehouseId, productId: slot.productId, locationId: slot.locationId };
  const post = (path, body) =>
    http.post(`${API}${path}`, JSON.stringify(body), headers('admin@example.com', { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() }));
  if (current < STOCK) {
    const res = post('/stock-in', {
      warehouseId: base.warehouseId,
      lines: [{ productId: base.productId, toLocationId: base.locationId, quantity: String(STOCK - current) }],
    });
    if (res.status !== 201) fail(`stock-in failed: ${res.status} ${res.body}`);
  } else if (current > STOCK) {
    const res = post('/stock-out', {
      warehouseId: base.warehouseId,
      requesterId: requester.id,
      purpose: 'k6 setup',
      lines: [{ productId: base.productId, fromLocationId: base.locationId, quantity: String(current - STOCK) }],
    });
    if (res.status !== 201) fail(`stock-out (setup) failed: ${res.status} ${res.body}`);
  }
  // An in-stock notebook for the repair race (cancel a request left over from an earlier run first).
  const assets = json(http.get(`${API}/assets?status=IN_STOCK&warehouseId=${base.warehouseId}&pageSize=1&sort=assetCode:asc`, admin)).data;
  if (!assets || !assets.length) fail('no in-stock asset in WH-BKK-HQ for the repair scenario');
  return { ...base, requesterId: requester.id, assetId: assets[0].id };
}

// --- browse: what people do all day ---------------------------------------------------------------
const READERS = ['admin@example.com', 'inventory.admin@example.com', 'staff.bkk@example.com', 'viewer@example.com'];
export function browse() {
  const who = READERS[__VU % READERS.length];
  const h = headers(who);
  group('dashboard', () => {
    const responses = http.batch([
      ['GET', `${API}/dashboard/summary`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/monthly-movement?months=12`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/low-stock?limit=8`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/recent-activities?limit=8`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/stock-distribution?by=CATEGORY`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/asset-status`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/asset-activities?limit=8`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/repairs?months=12&limit=5`, null, { ...h, tags: { name: 'dashboard' } }],
    ]);
    check(responses, { 'dashboard 200': (rs) => rs.every((r) => r.status === 200) });
  });
  group('lists', () => {
    const r1 = http.get(`${API}/inventory/balances?pageSize=50&sort=sku:asc`, { ...h, tags: { name: 'inventory' } });
    const r2 = http.get(`${API}/products?pageSize=25&search=USB`, { ...h, tags: { name: 'products' } });
    const r3 = http.get(`${API}/stock-transactions?pageSize=25`, { ...h, tags: { name: 'documents' } });
    const r4 = http.get(`${API}/assets?pageSize=25`, { ...h, tags: { name: 'assets' } });
    const r5 = http.get(`${API}/repairs?pageSize=25`, { ...h, tags: { name: 'repairs' } });
    const r6 = http.get(`${API}/notifications/unread-count`, { ...h, tags: { name: 'notifications' } });
    check(null, { 'lists 200': () => [r1, r2, r3, r4, r5, r6].every((r) => r.status === 200) });
  });
  group('reports', () => {
    const keys = ['stock-balance', 'stock-movement', 'low-stock', 'stock-summary', 'stock-transfers', 'asset-status', 'repair-requests', 'repair-duration'];
    const key = keys[__ITER % keys.length];
    const r = http.get(`${API}/reports/${key}?pageSize=50`, { ...h, tags: { name: 'report-preview' } });
    check(r, { 'report 200': (x) => x.status === 200 });
  });
}

// --- issue: concurrent stock-out of the same slot -------------------------------------------------
export function issue(data) {
  const body = JSON.stringify({
    warehouseId: data.warehouseId,
    requesterId: data.requesterId,
    purpose: 'k6 load test',
    lines: [{ productId: data.productId, fromLocationId: data.locationId, quantity: '1' }],
  });
  const res = http.post(
    `${API}/stock-out`,
    body,
    { ...headers('staff.bkk@example.com', { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() }), tags: { name: 'stock-out' } },
  );
  issueTime.add(res.timings.duration);
  if (res.status === 201) issued.add(1);
  else if (res.status === 409 && (json(res) || {}).code === 'INSUFFICIENT_STOCK') refused.add(1);
  else {
    unexpected.add(1);
    console.error(`stock-out ${res.status}: ${res.body}`);
  }
}

// --- repair: the same asset reported by many people at once ----------------------------------------
export function repair(data) {
  const res = http.post(
    `${API}/repairs`,
    JSON.stringify({ assetId: data.assetId, problemType: 'HARDWARE_FAILURE', problemDetail: 'k6 load test: เปิดไม่ติด', priority: 'NORMAL' }),
    { ...headers('admin@example.com', { 'Content-Type': 'application/json' }), tags: { name: 'repair-request' } },
  );
  const code = (json(res) || {}).code;
  if (res.status === 201) repairOpened.add(1);
  else if (res.status === 409 && (code === 'REPAIR_ALREADY_OPEN' || code === 'INVALID_ASSET_TRANSITION')) repairRefused.add(1);
  else {
    repairUnexpected.add(1);
    console.error(`repair ${res.status}: ${res.body}`);
  }
}

// --- After the run: the slot is empty and never went negative; the repair request is cancelled -----
export function teardown(data) {
  const open = json(http.get(`${API}/repairs?assetId=${data.assetId}&active=true&pageSize=5`, headers('admin@example.com')));
  for (const r of (open && open.data) || []) {
    http.post(`${API}/repairs/${r.id}/cancel`, JSON.stringify({ reason: 'k6 teardown' }), headers('admin@example.com', { 'Content-Type': 'application/json' }));
  }
  const rows = json(http.get(`${API}/inventory/balances?productId=${data.productId}&locationId=${data.locationId}&includeZero=true`, headers('admin@example.com'))).data;
  const qty = rows.length ? Number(rows[0].quantity) : 0;
  const expected = Math.max(STOCK - ISSUE_ATTEMPTS, 0);
  check(qty, { [`slot ends at ${expected}`]: (q) => q === expected });
  if (qty < 0) fail(`NEGATIVE BALANCE ${qty}`);
}
