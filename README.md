# ASSET HUB — Enterprise Asset, Inventory & Repair Management System

ระบบบริหารจัดการวัสดุ อุปกรณ์ IT อะไหล่ เครื่องมือ ครุภัณฑ์ และงานซ่อมของบริษัท แบบหลายคลัง หลายสาขา
รองรับสินค้า 7 ประเภท (IT Equipment, Electronic Equipment, Spare Parts, Office Supplies, Consumables,
Tools & Equipment, General Asset) และการติดตาม 2 แบบ (QUANTITY / SERIALIZED)

> ต่อยอดจาก IAMS 2.0.0 — เอกสาร Phase 1–3 ของ ASSET HUB อยู่ที่ [`docs/asset-hub/`](docs/asset-hub/README.md)
> (ชื่อ package `@iams/*` และฐานข้อมูล `iams*` ยังคงเดิม)

**Stack**: React + TypeScript · Tailwind + shadcn/ui · NestJS 11 · PostgreSQL 16 · Supabase Auth/Storage · Docker · Swagger

## สถานะโครงการ

| Phase | สถานะ |
|---|---|
| 1. System Analysis & Architecture | ✅ เอกสารใน `docs/` |
| 2. Database Design & Migration | ✅ `backend/` — migrations, seed, DB layer, tests |
| 3. Authentication & User Management | ✅ Supabase Auth, RBAC + สิทธิ์ระดับคลัง, จัดการผู้ใช้/บทบาท, frontend (`frontend/`) |
| 4. Master Data & Products | ✅ หมวดหมู่/หน่วย/ผู้จำหน่าย/แผนก, สินค้า + รูป, นำเข้า/ส่งออก Excel |
| 5. Warehouse & Location | ✅ คลัง, โครงสร้างตำแหน่ง Zone › Rack › Shelf › Slot, สร้างแบบกริด, พิมพ์/สแกน QR |
| 6. Stock In / Out | ✅ StockEngine (ล็อก, idempotency), รับเข้า (+serial → asset), เบิกจ่าย (+มอบ asset), ไฟล์แนบ, ใบพิมพ์, ยอดคงเหลือ/ledger |
| 7. Asset Management | ✅ ทะเบียนทรัพย์สิน, timeline, ปลดระวาง/จำหน่าย (ADJ), แจ้งเตือนประกัน, ป้าย QR + สแกน; V3-C: งานแจ้งซ่อมเต็มรูปแบบ (REP-YYYY-######, ช่าง, SLA, แจ้งเตือนในระบบ) |
| 8. Transfer / Return / Adjustment / Count | ✅ โอนย้าย, รับคืน, ปรับปรุงยอด, ตรวจนับ (blind count), กลับรายการ |
| 9. Dashboard & Reports | ✅ KPI + กราฟจาก ledger, ส่งออก Excel/CSV/PDF (ฟอนต์ไทย), พิมพ์, งานส่งออกเบื้องหลัง; V3-D: KPI คลัง/ครุภัณฑ์/งานซ่อม, Repair Dashboard; ASSET HUB Phase 6: 32 รายงาน, analytics ตาม Lot/แผนก/อัตราเสีย/อะไหล่ |
| 10. Testing & Deployment | ✅ hardening + security review (OWASP), Docker image non-root, CI/CD + release gate, k6 load test, backup/restore drill, runbook, คู่มือผู้ใช้ — **UAT: รอผู้ใช้งานลงนาม** ([แผน UAT](docs/11-uat-plan.md)) |
| ASSET HUB Phase 1–5 | ✅ เอกสาร requirement/architecture/ERD/permission ([docs/asset-hub](docs/asset-hub/README.md)); permission catalogue + custom role, สินค้าเปิดแจ้งซ่อม (`repair_enabled`), Audit Log, ตั้งค่าระบบ, ห้ามลบประวัติงานซ่อม/การมอบหมาย/ปรับยอด; **Lot** (รับเข้าสร้าง Lot, เบิก FIFO หรือเลือก Lot, ประวัติต่อ Lot, ครุภัณฑ์อ้างอิง Lot); **สถานะครุภัณฑ์ตาม spec** (ชื่อแสดงผลตาม spec + สถานะ ชำรุด/`DAMAGED` ที่เบิกไม่ได้); **สถานะงานซ่อมตาม spec** (เพิ่ม กำลังตรวจสอบ/`DIAGNOSING`, ซ่อมไม่ได้/`UNREPAIRABLE`) และ **อะไหล่ซ่อมตัดสต็อกจริง** (เบิกตาม Lot, คืนส่วนที่ไม่ใช้) — Phase 6–8 ยังไม่ทำ ([roadmap](docs/asset-hub/06-roadmap.md)) |
| V3 (2.0.0) | ✅ ตัดข้อมูลการเงิน, 7 บทบาท + Sidebar 6 เมนู, งานแจ้งซ่อม + แจ้งเตือน, เลขเอกสารรายปี, Dashboard + 27 รายงาน, hardening (V3-E) — ดู [CHANGELOG](CHANGELOG.md) และ [change spec](docs/12-v3-change-spec.md) |

## โครงสร้าง Repository

```
kay/
├── docs/                         # Phase 1 design + canonical schema
│   └── database/schema.sql       # = ผลลัพธ์ของ migrations ทั้งหมด (CI ตรวจ drift)
├── backend/                      # NestJS API
│   ├── migrations/               # 0001–0018 SQL migrations (node-pg-migrate)
│   ├── openapi.json              # OpenAPI ที่ export จากโค้ด (frontend สร้าง type จากไฟล์นี้)
│   ├── scripts/                  # db-reset, migration runner, export-openapi (db-verify: src/database/run-verify.ts)
│   ├── src/
│   │   ├── config/               # env validation (Joi), .env loader
│   │   ├── common/               # authz (permissions), auth user, guards, decorators, errors (th/en),
│   │   │                         # audit, request context, pagination, ETag
│   │   ├── database/             # pg Pool, withTransaction, integrity checks, bootstrap, seeds
│   │   └── modules/              # health, auth, users, roles, departments (read), warehouses (read)
│   └── test/integration/         # migrations, drift, business rules, seed, concurrency, HTTP/auth/users
├── frontend/                     # React 19 + Vite + Tailwind v4 + shadcn-style components
│   ├── src/api/                  # typed client (openapi-fetch) + React Query hooks + schema.d.ts (generated)
│   ├── src/auth/                 # Supabase session + /auth/me, route guards
│   ├── src/i18n/                 # th (default) / en, permission labels, พ.ศ. dates
│   ├── src/pages/                # login, set-password, dashboard, users, roles, profile
│   └── e2e/                      # Playwright (API + DB จริง, จำลอง Supabase Auth)
├── ops/
│   ├── backup/                   # backup.sh, restore.sh, drill.sh (+ fingerprint/integrity SQL)
│   ├── loadtest/                 # k6 script + run.sh
│   ├── ci/                       # release gate: smoke.sh + compose override + ci.env
│   └── deploy/deploy.sh          # backup → pull → up → health → verify (rollback อัตโนมัติ)
├── docker-compose.yml            # dev: postgres → migrate → bootstrap → api → web
├── docker-compose.prod.yml       # production: images จาก registry, read-only, non-root, backup service
└── .github/
    ├── workflows/ci.yml          # backend, frontend, e2e, ops lint, release gate (image scan + smoke + k6 + drill)
    ├── workflows/release.yml     # tag v*.*.* → push images (GHCR) → staging → production (อนุมัติ)
    └── actions/deploy/           # deploy ผ่าน SSH
```

## เริ่มต้นใช้งาน

### ทางเลือก A — Docker Compose (แนะนำ)

```bash
cp backend/.env.example .env      # ตั้ง SUPABASE_URL, SUPABASE_JWT_SECRET, SUPABASE_SERVICE_ROLE_KEY,
                                  # SUPABASE_ANON_KEY (สำหรับ web), BOOTSTRAP_ADMIN_EMAIL
docker compose up -d --build                                      # PostgreSQL 16 → migrations → bootstrap → API → web
docker compose run --rm api node dist/database/seeds/run-seed.js  # ข้อมูลตัวอย่าง (dev เท่านั้น, รันซ้ำได้)
curl http://localhost:3000/api/v1/health
open http://localhost:3000/api/docs                               # Swagger UI (ปิดใน production: SWAGGER_ENABLED)
open http://localhost:8080                                        # Web app
```

### ทางเลือก B — รัน Node บนเครื่อง

ต้องมี Node.js 20+ และ PostgreSQL 15+ (ใช้ `docker compose up -d postgres` ได้)

```bash
cd backend
cp .env.example .env          # แก้ DATABASE_URL ถ้าจำเป็น
npm ci
npm run migrate:up            # สร้าง schema
npm run bootstrap             # system roles + settings + Super Admin คนแรก (BOOTSTRAP_ADMIN_EMAIL)
npm run seed                  # ข้อมูลตัวอย่าง (idempotent, dev เท่านั้น)
npm run start:dev             # http://localhost:3000/api/docs

cd ../frontend
cp .env.example .env.local    # VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY (public key เท่านั้น)
npm ci
npm run dev                   # http://localhost:5173 (proxy /api → :3000)
```

### ตั้งค่า Supabase Auth (Phase 3)

1. สร้าง project → **Authentication → Providers → Email**: เปิด *Confirm email*; ปิด *Allow new users to sign up* ถ้าต้องการให้เข้าได้เฉพาะผู้ที่ถูกเชิญ
2. **Authentication → URL Configuration**: Site URL = URL ของ web, เพิ่ม `<web>/auth/set-password` ใน Redirect URLs (ลิงก์เชิญ/รีเซ็ตรหัสผ่าน)
3. Backend `.env`: `SUPABASE_URL`, `SUPABASE_JWT_SECRET` (project แบบ legacy HS256; project ที่ใช้ signing keys ตรวจผ่าน JWKS อัตโนมัติ),
   `SUPABASE_SERVICE_ROLE_KEY` (ใช้ส่งคำเชิญ — อยู่ฝั่ง server เท่านั้น), `SUPABASE_INVITE_REDIRECT_URL`
4. ตั้ง `BOOTSTRAP_ADMIN_EMAIL` แล้วรัน `npm run bootstrap` (docker compose รันให้ทุกครั้งที่ deploy) → ผู้ดูแลคนแรก sign up / ถูกเชิญด้วยอีเมลนี้
   ระบบผูกบัญชีกับผู้ใช้ IAMS ด้วยอีเมลตอนล็อกอินครั้งแรก จากนั้นเพิ่มผู้ใช้อื่นได้ที่หน้า **ผู้ใช้งาน** (ส่งอีเมลเชิญได้ทันที)

### ตั้งค่า Supabase Storage (Phase 4 — รูปสินค้า)

1. **Storage → New bucket**: ชื่อ `iams-files` (หรือค่า `SUPABASE_STORAGE_BUCKET`) แบบ **Private** — ไม่ต้องตั้ง policy เพิ่ม
2. Backend ใช้ `SUPABASE_SERVICE_ROLE_KEY` สร้าง signed upload URL ให้เบราว์เซอร์อัปโหลดตรง แล้วดาวน์โหลดกลับมาตรวจ (ขนาด, magic bytes, SHA-256) ก่อนผูกกับสินค้า;
   หน้าเว็บได้แค่ signed URL อายุสั้น — key ไม่เคยถูกส่งไปที่เบราว์เซอร์
3. ไม่ตั้ง Storage ก็ใช้ระบบได้ตามปกติ เพียงอัปโหลดรูปไม่ได้ (`502 STORAGE_ERROR`)

### ป้าย QR และการสแกน (Phase 5)

- ป้าย QR สร้างในเบราว์เซอร์ (SVG) จากหน้า **คลังและตำแหน่งจัดเก็บ** (เมนู **ผู้ใช้และการตั้งค่า** หรือปุ่มบนหน้าสต็อกคงเหลือ) **→ พิมพ์ป้าย QR** — เลือกระดับ (โซน/Rack/Shelf/Slot) หรือพิมพ์เฉพาะกลุ่มย่อย แล้วสั่งพิมพ์ (A4, 3 คอลัมน์)
- ป้ายเก็บข้อความ `LOC:<รหัสคลัง>:<รหัสตำแหน่ง>` เช่น `LOC:WH-BKK-HQ:A-01-02-03`; **เปลี่ยนรหัสตำแหน่งแล้วต้องพิมพ์ป้ายของตำแหน่งนั้นและตำแหน่งย่อยใหม่**
- ปุ่ม **สแกน** ใช้กล้อง (ต้องเปิดเว็บผ่าน HTTPS หรือ `localhost` เบราว์เซอร์จึงอนุญาตกล้อง) หรือพิมพ์/ใช้เครื่องสแกนบาร์โค้ดแบบ USB/Bluetooth ในช่องข้อความ; สแกนบาร์โค้ด/SKU สินค้าจะเปิดหน้าสินค้า

ผู้ที่ล็อกอิน Supabase ได้แต่ไม่มีบัญชีใน IAMS จะเห็นข้อความ "ยังไม่มีสิทธิ์เข้าใช้งาน" (API ตอบ `403 USER_NOT_PROVISIONED`)

### รับเข้า / เบิกจ่าย (Phase 6)

- **รับเข้า** และ **เบิกจ่าย** โพสต์ทันที (ไม่มีขั้นอนุมัติ) — เลขที่ `IN-YYYY-######` / `OUT-YYYY-######` (รายปี, V3-D); ยอดคงเหลือไม่มีทางติดลบ (ตรวจทั้ง service และ trigger ในฐานข้อมูล)
- ทุกคำขอสร้างเอกสารต้องมี header `Idempotency-Key` — กดซ้ำ/เน็ตหลุดแล้วส่งใหม่ได้เอกสารเดิม ไม่บันทึกซ้ำ
- ตั้งค่าใน `system_settings`: `stock.allow_backdate_days` (ค่าเริ่มต้น 7), `stock.capacity_mode` (`BLOCK`/`WARN`/`OFF`), `stock.employee_self_service` (พนักงานเบิกให้ตนเอง), `attachment.max_size_bytes` (ค่าเริ่มต้น 20 MB) (PDF/JPEG/PNG/WebP, ใช้ Storage bucket เดียวกับรูปสินค้า)
- ใบรับ/ใบเบิกพิมพ์จากหน้ารายละเอียดเอกสาร → **พิมพ์** (A4 พร้อม QR `DOC:<เลขที่>` และช่องลงนาม)

### ทรัพย์สิน (Phase 7)

- สินค้าแบบ Serial ที่รับเข้าจะเป็นทรัพย์สินรายเครื่อง (`AST-######`, QR `AST:<รหัส>`) — ดู/ค้นหาที่เมนู **ทรัพย์สิน**; พนักงานเห็นเฉพาะที่ตนถือครอง
- 8 สถานะ (V3) เปลี่ยนตามกฎที่ฐานข้อมูลบังคับ: ในคลัง, ใช้งาน, แจ้งซ่อม, กำลังซ่อม, รออะไหล่, ซ่อมเสร็จ, ปลดระวาง, จำหน่าย — สถานะซ่อมขับโดยใบแจ้งซ่อม (เมนู **งานแจ้งซ่อม**); **ปลดระวาง/จำหน่าย** ออกเอกสารปรับปรุงยอด `ADJ-…` ตัดสต็อก 1 หน่วย (ย้อนกลับไม่ได้)
- แจ้งเตือนประกันใกล้หมดตาม `asset.warranty_alert_days` (ค่าเริ่มต้น 60 วัน)
- พิมพ์ป้าย QR ทรัพย์สินได้จากหน้ารายการ (ทั้งหน้า), หน้ารายละเอียด หรือเอกสารรับเข้า; ปุ่ม **สแกน** รับป้าย `AST:` หรือ Serial Number

### โอนย้าย / รับคืน / ปรับปรุงยอด / ตรวจนับ / กลับรายการ (Phase 8)

- **โอนย้าย** (`TRF-…`): ระหว่าง slot หรือข้ามคลัง ต้องมีสิทธิ์ operate ทั้งสองคลัง — บันทึกทั้งเอกสารหรือไม่บันทึกเลย
- **รับคืน** (`RTN-…`): เลือกจากรายการที่เบิกไปและยังไม่คืน (หนึ่งใบต่อผู้เบิกหนึ่งคน) คืนเกินไม่ได้; ทรัพย์สินสภาพชำรุด/เสียเข้าคลังเป็น "ชำรุด"
- **ปรับปรุงยอด** (`ADJ-…`): เฉพาะผู้มีสิทธิ์ `can_adjust` ของคลัง ระบุยอดที่ถูกต้อง + เหตุผล ระบบเก็บยอดก่อน/หลัง; ถ้ายอดเปลี่ยนระหว่างกรอก ระบบแจ้งให้ตรวจใหม่ (`BALANCE_CHANGED`)
- **ตรวจนับ** (`CNT-…` → `CNA-…`): สร้างใบนับ (ทั้งคลังหรือบางโซน/ชั้น, แบบไม่เห็นยอดได้) → เริ่มนับ → สแกนป้ายตำแหน่งแล้วสแกนสินค้า/ทรัพย์สิน หรือพิมพ์จำนวน → ปิดการนับ → ผู้มีสิทธิ์ปรับยอดอนุมัติ; ผลต่างคิดจากยอด ณ เวลาที่นับแต่ละบรรทัด การรับ/เบิกระหว่างนับจึงไม่ถูกปรับซ้ำ
- **กลับรายการ** (`REV-…`): Super Admin / Inventory Admin กดปุ่ม **กลับรายการ** บนเอกสาร + เหตุผล — ย้อนทุกบรรทัดด้วยจำนวนเดิม ทำได้ครั้งเดียว; ใบเบิกที่มีการคืนแล้วต้องกลับรายการใบคืนก่อน

### แดชบอร์ดและรายงาน (Phase 9)

- **แดชบอร์ด** (สิทธิ์ `dashboard.read`): KPI จำนวนคงเหลือ, สินค้า, ทรัพย์สิน, ใกล้หมด — ทุกตัวเลขคำนวณจาก Stock Ledger ตามคลังที่ผู้ใช้เห็น (เลือกคลังเดียวได้) + กราฟรับเข้า/เบิกออกรายเดือน (กดดูเป็นตาราง), สินค้าเบิกมาก, สถานะทรัพย์สิน, ประกันใกล้หมด, ความเคลื่อนไหวล่าสุด
- **รายงาน 32 รายการ** (เมนู **รายงาน**; V3-D + ASSET HUB Phase 6): คลังสินค้า 13, ครุภัณฑ์ 9, งานซ่อม 9 (ต้องมี `repair.read`), ระบบ 1 (Audit Log, ต้องมี `audit.read`) — คลิกหัวคอลัมน์เพื่อเรียง (`sort`) — กรองตาม Lot ได้ — ดูตัวอย่างพร้อมแถวรวม แล้วดาวน์โหลด **Excel / CSV / PDF** (ฟอนต์ไทย Sarabun ฝังในไฟล์) หรือ **พิมพ์** (≤ 1,000 แถว)
- ไม่เกิน 5,000 แถวดาวน์โหลดทันที; มากกว่านั้นสร้างเป็นงานเบื้องหลัง ดาวน์โหลดได้ที่ "ไฟล์ส่งออกของฉัน" ภายใน 24 ชม. (PDF สูงสุด 10,000 แถว, Excel 200,000 แถว)
- Viewer ดูรายงานได้แต่ export ไม่ได้ (`report.export`); พนักงานเห็นเฉพาะรายงานการเบิกของตนเอง
- ตั้งค่าได้ใน `.env`: `REPORT_SYNC_MAX_ROWS`, `REPORT_PDF_MAX_ROWS`, `REPORT_XLSX_MAX_ROWS`, `REPORT_JOB_TTL_HOURS`
- ฟอนต์ `backend/assets/fonts/Sarabun_*.ttf` (SIL Open Font License, ไฟล์ `OFL.txt`) ถูก copy เข้า Docker image; PDF สร้างด้วย `pdfkit` 0.17 (CommonJS — รุ่นใหม่ที่ใช้ fontkit 3 เป็น ESM-only ซึ่ง Jest โหลดไม่ได้)

### Production และการปฏิบัติการ (Phase 10)

- **Vercel + Supabase** (ไม่ต้องมีเซิร์ฟเวอร์): ดู [docs/13-deploy-vercel.md](docs/13-deploy-vercel.md)
- **ติดตั้ง/อัปเดต**: `ops/deploy/deploy.sh 2.0.0` บน server (ใช้ `docker-compose.prod.yml` + `.env.production` จาก `.env.production.example`)
  — backup ก่อนเสมอ, ถ้า health ไม่ผ่านภายใน 180 วินาที rollback เป็นเวอร์ชันเดิมอัตโนมัติ; ปกติสั่งผ่าน GitHub Actions `release.yml` (tag `v2.0.0`) — อัปเกรดจาก 1.x อ่าน runbook ข้อ 3 ก่อน (migration 0019 ลบข้อมูลการเงินถาวร)
- **web image ตั้งค่าตอนรัน**: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `API_UPSTREAM` → `/config.js` (image เดียวใช้ได้ทั้ง staging/prod)
- **backup** อัตโนมัติทุก `BACKUP_INTERVAL_SECONDS` (service `backup`), กู้คืนด้วย `ops/backup/restore.sh`, ทดสอบกู้คืนด้วย `ops/backup/drill.sh` (เปรียบเทียบทุกตาราง + invariant ของสต็อก)
- **load test**: `ops/loadtest/run.sh` (k6: ผู้ใช้ 50 คน + เบิกพร้อมกัน 400 คำขอบนสต็อก 300 + แจ้งซ่อมชิ้นเดียวพร้อมกัน 30 คำขอ)
- **release gate** ใน CI: `ops/ci/smoke.sh` — สร้าง stack จาก image จริง, ตรวจ header/CSP, k6, ledger verify, drill, graceful shutdown
- health: `GET /api/v1/health` (ตรวจ DB) และ `GET /api/v1/health/live` (process เท่านั้น); access log เป็น JSON หนึ่งบรรทัดต่อ request พร้อม `requestId`
- ตัวแปรใหม่: `SWAGGER_ENABLED` (production ค่าเริ่มต้นปิด), `ACCESS_LOG`, `BODY_LIMIT`; production บังคับ `CORS_ORIGINS` เป็น `https://` เท่านั้น
- รายละเอียด: [คู่มือปฏิบัติการ](docs/08-operations-runbook.md) · [คู่มือผู้ใช้](docs/09-user-manual.md) · [Security review](docs/10-security-review.md) · [แผน UAT](docs/11-uat-plan.md)

### คำสั่งที่ใช้บ่อย (`backend/`)

| คำสั่ง | ทำอะไร |
|---|---|
| `npm run migrate:up` / `npm run migrate:down -- 1` | apply / rollback migration |
| `npm run migrate:create -- add_something` | สร้าง migration ใหม่ (แล้วอัปเดต `docs/database/schema.sql` ให้ตรง) |
| `npm run seed` | upsert master data + โพสต์เอกสารสต็อกตัวอย่าง (ไม่ซ้ำ) |
| `npm run db:reset` | **DEV เท่านั้น**: drop schema → migrate → seed (ปฏิเสธ host ที่ไม่ใช่ local) |
| `npm run db:verify` | ตรวจ balance = ledger, asset = balance, ไม่มียอดติดลบ, ใบแจ้งซ่อม ↔ สถานะครุภัณฑ์ (exit 1 ถ้าผิด) |
| `npm test` | unit tests |
| `npm run test:int` | integration tests — ต้องตั้ง `TEST_DATABASE_URL` (แต่ละไฟล์สร้าง/ลบฐานข้อมูลของตัวเอง) |
| `npm run bootstrap` | ข้อมูลระบบ (roles/settings) + Super Admin คนแรก — ปลอดภัยใน production, รันซ้ำได้ |
| `npm run openapi:export` | เขียน `openapi.json` (หลังแก้ API แล้วรัน `npm run api:types` ใน `frontend/`) |
| `npm run build` / `npm start` | production build / run |

### คำสั่งที่ใช้บ่อย (`frontend/`)

| คำสั่ง | ทำอะไร |
|---|---|
| `npm run dev` / `npm run build` | dev server / production build |
| `npm run api:types` | สร้าง `src/api/schema.d.ts` จาก `../backend/openapi.json` |
| `npm test` | Vitest (components, i18n, API client, guards) |
| `E2E_DATABASE_URL=postgres://…/iams_e2e npm run e2e` | Playwright: build+start API จริง, **reset ฐานข้อมูล `iams_e2e*`**, เปิด web, จำลอง Supabase Auth |
| `PW_CHROMIUM_PATH=/path/to/chromium …npm run e2e` | (ทางเลือก) ใช้ Chromium ที่ติดตั้งไว้แล้ว เมื่อ revision ไม่ตรงกับ Playwright |

### ข้อมูลตัวอย่าง (seed)

- 7 roles พร้อม permissions (ตาราง `permissions` / `role_permissions`), 6 แผนก, 10 หน่วยนับ, 19 หมวดหมู่ (5 กลุ่มหลัก), 5 suppliers
- สินค้า SERIALIZED กลุ่ม IT Equipment ถูกเปิดแจ้งซ่อม (`repair_enabled`) อัตโนมัติ
- 3 คลัง (WH-BKK-HQ, WH-BKK-IT, WH-CNX) · 138 locations (96 slots) พร้อม QR payload `LOC:<คลัง>:<รหัส>`
- 30 สินค้า (QUANTITY + SERIALIZED ทุกกลุ่ม), 31 assets, ยอดรับเข้า 7 ใบ + เบิก 3 ใบ (มี asset ถูกจ่าย 3 ชิ้น)
- ผู้ใช้ทดสอบทุก role: `admin@example.com`, `inventory.admin@example.com`, `staff.bkk@example.com`, `staff.cnx@example.com`, `asset.officer@example.com`, `technician@example.com`, `viewer@example.com`, พนักงาน 5 คน
  (รหัสผ่านอยู่ที่ Supabase: สร้างผู้ใช้อีเมลเดียวกันใน Supabase แล้วล็อกอิน — ระบบผูกบัญชีให้อัตโนมัติ)

## เอกสาร

| # | เอกสาร |
|---|---|
| 1 | [System Architecture](docs/01-system-architecture.md) |
| 2 | [Database Schema](docs/02-database-schema.md) · [schema.sql](docs/database/schema.sql) · [schema-verification.sql](docs/database/schema-verification.sql) |
| 3 | [ER Diagram](docs/03-er-diagram.md) |
| 4 | [API Design](docs/04-api-design.md) |
| 5 | [Business Workflows](docs/05-business-workflows.md) |
| 6 | [UI/UX Wireframes](docs/06-ui-ux-wireframes.md) |
| 7 | [Development Roadmap](docs/07-development-roadmap.md) |
| 8 | [Operations Runbook](docs/08-operations-runbook.md) |
| 9 | [คู่มือผู้ใช้งาน](docs/09-user-manual.md) |
| 10 | [Security Review (OWASP)](docs/10-security-review.md) |
| 11 | [UAT Plan & Sign-off](docs/11-uat-plan.md) |
