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
//
// SCENARIO=office (ASSET HUB Phase 7) runs a different test instead: OFFICE_USERS people (default 50), each with
// their own account (load.userNN@example.com, created in setup), working like people do — 0.5–1.5 s between
// clicks, 3 in 10 posting stock-in / stock-out, the rest opening the dashboard, lists and reports. Meant to run
// against the PRODUCTION rate limits (THROTTLE_LIMIT / THROTTLE_IP_LIMIT defaults) from one source IP, as an
// office behind one NAT: no request may be throttled (429) or fail.
import { check, fail, group, sleep } from 'k6';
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
const SCENARIO = __ENV.SCENARIO || 'race';
const OFFICE_USERS = Number(__ENV.OFFICE_USERS || 50);
const OFFICE_DURATION = __ENV.OFFICE_DURATION || '1m';
const officeWrites = new Counter('office_documents_posted');
const officeThrottled = new Counter('office_throttled');

const issued = new Counter('stock_out_posted');
const refused = new Counter('stock_out_insufficient');
const unexpected = new Counter('stock_out_unexpected');
const issueTime = new Trend('stock_out_duration', true);
const repairOpened = new Counter('repair_opened');
const repairRefused = new Counter('repair_duplicate_refused');
const repairUnexpected = new Counter('repair_unexpected');

// Expected statuses: 409 is a correct answer for an over-issue, not a failure.
http.setResponseCallback(http.expectedStatuses(200, 201, 409));

const RACE_OPTIONS = {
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

const OFFICE_OPTIONS = {
  scenarios: {
    office: { executor: 'per-vu-iterations', exec: 'office', vus: OFFICE_USERS, iterations: 1, maxDuration: '10m' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    office_throttled: ['count==0'],
    'http_req_duration{scenario:office}': ['p(95)<1000'],
    office_documents_posted: ['count>0'],
    checks: ['rate>0.99'],
  },
};

export const options = SCENARIO === 'office' ? OFFICE_OPTIONS : RACE_OPTIONS;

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
  if (SCENARIO === 'office') return officeSetup(admin);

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
      ['GET', `${API}/dashboard/top-issued?days=30&limit=8`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/lot-balances?limit=8`, null, { ...h, tags: { name: 'dashboard' } }],
      ['GET', `${API}/dashboard/asset-breakdown?by=CATEGORY&limit=8`, null, { ...h, tags: { name: 'dashboard' } }],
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
    const r7 = http.get(`${API}/lots?pageSize=25`, { ...h, tags: { name: 'lots' } });
    check(null, { 'lists 200': () => [r1, r2, r3, r4, r5, r6, r7].every((r) => r.status === 200) });
  });
  group('reports', () => {
    const keys = [
      'stock-balance', 'stock-movement', 'low-stock', 'stock-summary', 'stock-transfers', 'asset-status', 'repair-requests', 'repair-duration',
      'stock-by-lot', 'assets-by-department', 'warranty-expiring', 'repair-parts',
    ];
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
  if (SCENARIO === 'office') return; // office posts in and out at random slots: integrity is checked with db:verify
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

// --- office (SCENARIO=office): many people, their own accounts, human pace --------------------------
function officeSetup(admin) {
  const warehouse = (json(http.get(`${API}/warehouses`, admin)) || []).find((w) => w.code === 'WH-BKK-HQ');
  if (!warehouse) fail('WH-BKK-HQ not found');
  const quantity = new Set(((json(http.get(`${API}/products?trackingType=QUANTITY&pageSize=100`, admin)) || {}).data || []).map((p) => p.id));
  const pairs = ((json(http.get(`${API}/inventory/balances?warehouseId=${warehouse.id}&pageSize=100`, admin)) || {}).data || [])
    .filter((b) => quantity.has(b.productId) && Number(b.quantity) > 0)
    .map((b) => ({ productId: b.productId, locationId: b.locationId }));
  if (!pairs.length) fail('no quantity-tracked stock in WH-BKK-HQ');
  const roles = json(http.get(`${API}/roles`, admin)) || [];
  const roleId = (code) => (roles.find((r) => r.code === code) || fail(`role ${code} missing`)).id;
  const existing = ((json(http.get(`${API}/users?search=load.user&pageSize=100`, admin)) || {}).data || []).map((u) => u.email);
  for (let i = 1; i <= OFFICE_USERS; i++) {
    const email = officeEmail(i);
    if (existing.includes(email)) continue;
    const res = http.post(
      `${API}/users`,
      JSON.stringify({ email, fullName: `Load User ${i}`, roleId: roleId(officeRole(i)), sendInvite: false }),
      headers('admin@example.com', { 'Content-Type': 'application/json' }),
    );
    if (res.status !== 201) fail(`creating ${email}: ${res.status} ${res.body}`);
  }
  return { warehouseId: warehouse.id, pairs };
}
function officeEmail(i) {
  return `load.user${String(i).padStart(2, '0')}@example.com`;
}
/** 3 in 10 accounts post stock documents; stable per account so reruns with another OFFICE_USERS reuse them. */
function officeWriter(i) {
  return i % 10 >= 1 && i % 10 <= 3;
}
function officeRole(i) {
  return officeWriter(i) ? 'INVENTORY_ADMIN' : i % 2 ? 'VIEWER' : 'ASSET_OFFICER';
}
function pause() {
  sleep(0.5 + Math.random());
}
function counted(res) {
  if (res.status === 429) officeThrottled.add(1);
  return res;
}

export function office(data) {
  const i = __VU;
  const email = officeEmail(i);
  const h = headers(email);
  const until = Date.now() + parseDuration(OFFICE_DURATION);
  const signIn = http.get(`${API}/auth/me`, h);
  if (signIn.status !== 200) fail(`${email} cannot sign in (${signIn.status}): reset the database if its role changed`);
  sleep((i % 20) * 0.05);
  while (Date.now() < until) {
    if (officeWriter(i)) {
      const pair = data.pairs[Math.floor(Math.random() * data.pairs.length)];
      const json_ = { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() };
      const sIn = counted(
        http.post(
          `${API}/stock-in`,
          JSON.stringify({ warehouseId: data.warehouseId, lines: [{ productId: pair.productId, toLocationId: pair.locationId, quantity: '5' }] }),
          { ...headers(email, json_), tags: { name: 'stock-in' } },
        ),
      );
      check(sIn, { 'stock-in 201': (r) => r.status === 201 }) && officeWrites.add(1);
      pause();
      const sOut = counted(
        http.post(
          `${API}/stock-out`,
          JSON.stringify({ warehouseId: data.warehouseId, purpose: 'k6 office', lines: [{ productId: pair.productId, fromLocationId: pair.locationId, quantity: '1' }] }),
          { ...headers(email, { ...json_, 'Idempotency-Key': uuid() }), tags: { name: 'stock-out' } },
        ),
      );
      check(sOut, { 'stock-out 201': (r) => r.status === 201 }) && officeWrites.add(1);
    } else {
      const step = Math.floor(Math.random() * 6);
      if (step === 0) {
        const paths = [
          'summary', 'monthly-movement?months=12', 'top-issued?days=30&limit=8', 'stock-distribution?by=CATEGORY&limit=8', 'asset-status',
          'low-stock?limit=8', 'recent-activities?limit=8', 'asset-activities?limit=8', 'repairs?months=6&limit=5', 'lot-balances?limit=8',
          'asset-breakdown?by=CATEGORY&limit=8',
        ];
        const rs = http.batch(paths.map((p) => ['GET', `${API}/dashboard/${p}`, null, { ...h, tags: { name: 'dashboard' } }]));
        rs.forEach(counted);
        check(rs, { 'dashboard 200': (all) => all.every((r) => r.status === 200) });
      } else {
        const path = [
          'products?search=USB&pageSize=20',
          'inventory/balances?pageSize=50',
          'assets?pageSize=20',
          'stock-transactions?pageSize=20',
          `reports/${['stock-balance', 'stock-by-lot', 'assets', 'stock-movement'][Math.floor(Math.random() * 4)]}?pageSize=50`,
        ][step - 1];
        const r = counted(http.get(`${API}/${path}`, { ...h, tags: { name: step === 5 ? 'report-preview' : 'list' } }));
        check(r, { 'read 200': (x) => x.status === 200 });
      }
    }
    pause();
  }
}

function parseDuration(text) {
  const m = /^(\d+)(ms|s|m)$/.exec(text);
  if (!m) fail(`bad OFFICE_DURATION ${text}`);
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000 }[m[2]];
}
