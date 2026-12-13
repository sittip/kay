# 08 — Operations Runbook (การติดตั้ง ดูแล และกู้คืนระบบ)

เอกสารนี้สำหรับผู้ดูแลระบบ (DevOps / IT) — ครอบคลุมการติดตั้ง staging/production, deploy/rollback,
backup/restore, การเฝ้าระวัง, และขั้นตอนรับมือเหตุขัดข้อง

## 1. ภาพรวมการติดตั้ง

```
 ผู้ใช้ (browser) ──HTTPS──► Load balancer / reverse proxy (TLS)
                                  │ :8080
                          ┌───────▼────────┐    /api/*     ┌──────────────┐
                          │ web (nginx)    │──────────────►│ api (NestJS) │──► PostgreSQL 16
                          │ SPA + CSP      │               │ :3000         │    (Supabase / managed)
                          └────────────────┘               └──────┬───────┘
                                                                  ├──► Supabase Auth (JWT/JWKS)
          backup (pg_dump รายวัน) ──► /var/backups/iams            └──► Supabase Storage (ไฟล์แนบ)
```

| Service | Image | หน้าที่ |
|---|---|---|
| `migrate` | `iams-api` | รัน migration (forward-only) ทุกครั้งที่ start แล้วจบ |
| `bootstrap` | `iams-api` | สร้าง roles / settings / Super Admin คนแรก (idempotent) แล้วจบ |
| `api` | `iams-api` | REST API, worker สร้างไฟล์รายงานเบื้องหลัง |
| `web` | `iams-web` | nginx (uid 101) เสิร์ฟ SPA, `/config.js`, proxy `/api` |
| `backup` | `postgres:16-alpine` | `ops/backup/backup.sh` ทุก `BACKUP_INTERVAL_SECONDS` |

คุณสมบัติความปลอดภัยของ container: non-root, `read_only` root filesystem, `cap_drop: ALL`,
`no-new-privileges`, healthcheck, log rotation (20 MB × 5), `init: true` (SIGTERM → graceful shutdown)

Environment: **staging** และ **production** ใช้ image ชุดเดียวกัน (build once, promote) — ค่าที่ต่างกัน
(Supabase project, URL, DB) อยู่ใน `.env.production` ของแต่ละเครื่อง; หน้าเว็บอ่านค่า public ผ่าน `/config.js`

## 2. เตรียมเครื่องครั้งแรก

1. Linux + Docker Engine ≥ 25 + Compose v2; ผู้ใช้ `deploy` อยู่ในกลุ่ม `docker`
2. ล็อกอิน registry (ถ้า package บน GHCR เป็น private): `docker login ghcr.io -u <user>` ด้วย token สิทธิ์ `read:packages`
3. สร้าง `/opt/iams` แล้วคัดลอก `.env.production.example` → `/opt/iams/.env.production` (`chmod 600`) กรอกค่า:
   - `IAMS_IMAGE_PREFIX=ghcr.io/<owner>/<repo>` (ตัวพิมพ์เล็ก), `PUBLIC_URL=https://…`
   - `DATABASE_URL` (+ `DATABASE_SSL=true` สำหรับฐานข้อมูลภายนอก), login ต้องมีสิทธิ์ DDL สำหรับ migration
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET` (ถ้าโปรเจกต์ยังใช้ HS256), `SUPABASE_SERVICE_ROLE_KEY`
   - `BOOTSTRAP_ADMIN_EMAIL` = อีเมล Super Admin คนแรก
   - `BACKUP_HOST_DIR` (แนะนำดิสก์แยก + sync ออกนอกเครื่อง เช่น object storage)
4. Supabase: เปิด "Confirm email", ตั้ง Redirect URL `https://<PUBLIC_URL>/auth/set-password`, สร้าง bucket private `iams-files`
5. TLS: ตั้ง reverse proxy / load balancer ส่งต่อไปที่ `:8080` และส่ง `X-Forwarded-For`, `X-Forwarded-Proto`
   (API เชื่อ proxy 1 ชั้น — `TRUST_PROXY=true` ใน compose)
6. GitHub (Settings → Environments): สร้าง `staging` และ `production`
   - secrets: `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan <host>`)
   - variables: `DEPLOY_PATH=/opt/iams`, `PUBLIC_URL`
   - `production`: เปิด **Required reviewers** (การ deploy production ต้องมีผู้อนุมัติ)

## 3. Deploy / Rollback

| ทำอะไร | ขั้นตอน |
|---|---|
| ออก release | bump `version` ใน `backend/package.json`, `frontend/package.json` (+ lock) → merge → `git tag v1.2.3 && git push --tags` |
| อัตโนมัติ | workflow **Release**: build + push image → release gate (`ops/ci/smoke.sh`) → staging → รออนุมัติ → production |
| Deploy ซ้ำ / rollback | Actions → Release → *Run workflow* → ใส่ version เดิม + environment |
| ทำมือบนเครื่อง | `cd /opt/iams && ./ops/deploy/deploy.sh 1.2.3` |

`ops/deploy/deploy.sh` ทำตามลำดับ: **backup → pull (เฉพาะที่ยังไม่มี) → migrate → bootstrap → restart api/web →
รอ healthy → ตรวจ integrity** — ถ้าขั้นใดล้ม จะเอา version ก่อนหน้ากลับมาให้อัตโนมัติ (เฉพาะแอป) แล้ว exit 1

กติกา migration (เพื่อให้ rollback แอปปลอดภัย): เพิ่ม (expand) ก่อน ลบ (contract) ทีหลังในอีก release —
ห้าม rename/drop column ที่ version ก่อนหน้ายังใช้ใน release เดียวกัน; migration ห้ามแก้หลังปล่อยแล้ว

> **ข้อยกเว้น V3 — migration `0019_remove_financial_data` ทำลายข้อมูล**: ลบคอลัมน์ราคา/ต้นทุน/มูลค่าทั้งหมด
> (และ `departments.cost_center`) แบบถาวร — down migration สร้างคอลัมน์คืนแต่ **ข้อมูลไม่กลับมา**
> และ rollback แอปไป version ก่อน V3 ไม่ได้หลัง migrate แล้ว ก่อน deploy:
> 1. สำรองฐานข้อมูลด้วยมือ (`ops/backup/backup.sh`) และทดสอบ restore drill ให้ผ่าน
> 2. ถ้าต้องเก็บตัวเลขการเงินเดิมไว้อ้างอิง ให้ export ออกก่อน (เช่น `COPY (SELECT … FROM stock_balances) TO …`)
> 3. deploy แบบ maintenance window — หยุดการบันทึกเอกสารระหว่าง migrate

> **อัปเกรด 1.x → 2.0.0 (V3)**: migration `0019`–`0021` รันต่อกันใน deploy เดียว — `0020` เพิ่มบทบาท/สิทธิ์,
> `0021` ย้ายงานซ่อมเดิม (`asset_repairs` → `repair_requests` เลข `REP-YYYY-######`, เลข RPR เดิมเก็บใน `legacy_no`)
> และสถานะครุภัณฑ์ (`IN_REPAIR` → `UNDER_REPAIR`, `DAMAGED` → `IN_STOCK` + สภาพ DAMAGED, `LOST` → `RETIRED`)
> เลขเอกสารใหม่เป็นรายปี (`IN-/OUT-YYYY-######`) เลขเดิมไม่เปลี่ยน — หลัง deploy ให้รัน `run-verify.js`
> (ตรวจ invariant รวมความสอดคล้องสถานะงานซ่อม ↔ ครุภัณฑ์) และ restore drill อีกครั้ง

## 4. Backup และ Restore

- **อัตโนมัติ**: service `backup` → `iams-<UTC>.dump` (pg_dump custom format) + `.sha256`, ตรวจว่าอ่านได้ (`pg_restore --list`),
  เก็บ `BACKUP_RETENTION_DAYS` วัน; deploy ทุกครั้ง backup ก่อน migration
- **นอกเครื่อง**: sync `BACKUP_HOST_DIR` ไป storage อื่นทุกวัน (เช่น `rclone sync`) — backup ที่อยู่เครื่องเดียวกับ DB ไม่นับ
- Supabase Postgres มี backup ของผู้ให้บริการด้วย (PITR ตามแพ็กเกจ) — ใช้คู่กัน
- pg_dump ต้องเป็น major เดียวกับ server (`postgres:16-alpine` สำหรับ PG 16)
- **เป้าหมาย (ค่าเริ่มต้น — ปรับตามที่ธุรกิจตกลง)**: RPO ≤ 24 ชม. (`BACKUP_INTERVAL_SECONDS=86400`; ลดได้ หรือใช้ PITR ของ Supabase), RTO ≤ 1 ชม. สำหรับฐานข้อมูลขนาดปัจจุบัน (restore ใน drill ใช้เวลาไม่กี่วินาที — วัดซ้ำเมื่อข้อมูลโตขึ้น)

### Restore (กู้ข้อมูล)

> การ restore แทนที่ข้อมูลปัจจุบันทั้งหมด — ตัดสินใจโดยเจ้าของระบบ และแจ้งผู้ใช้ก่อน

```sh
cd /opt/iams
C="docker compose -f docker-compose.prod.yml --env-file .env.production"
$C stop api web                                   # หยุดการเขียน
# 1) restore ลงฐานข้อมูลใหม่ก่อนเสมอ แล้วตรวจ
psql "$ADMIN_URL" -c "CREATE DATABASE iams_restore"
docker run --rm -v "$PWD/ops/backup:/ops:ro" -v /var/backups/iams:/backups:ro \
  -e TARGET_DATABASE_URL="postgres://…/iams_restore" postgres:16-alpine /ops/restore.sh /backups/iams-<UTC>.dump
docker run --rm -e DATABASE_URL="postgres://…/iams_restore" <prefix>/iams-api:<version> node dist/database/run-verify.js
# 2) สลับ DATABASE_URL ใน .env.production ไปที่ iams_restore (หรือ RESTORE_FORCE=1 ทับฐานเดิม) แล้ว
$C up -d
```

### Restore drill (ทดสอบการกู้คืน) — ทำทุกเดือน และทุกครั้งที่เปลี่ยนวิธี backup

```sh
docker run --rm -v "$PWD/ops/backup:/ops:ro" -e DATABASE_URL="postgres://user:pass@host:5432/iams" \
  postgres:16-alpine /ops/drill.sh
```

drill จะ backup → restore ลงฐานชั่วคราว → เทียบ **จำนวนแถว + checksum ทุกตาราง** → ตรวจ invariant สต็อก/ทรัพย์สิน
→ ตรวจประวัติ migration → ลบฐานชั่วคราว; ผ่าน = `DRILL PASSED …` (login ต้องมีสิทธิ์ `CREATEDB`)
ถ้ามีคนเขียนข้อมูลระหว่าง drill จะหยุดด้วย exit 5 (ข้อมูลเปลี่ยน) — รันใหม่ช่วงเงียบ
ผล drill ใน Phase 10: ผ่าน (27 ตาราง, ข้อมูล seed + load test 1,732–2,936 แถว, ~1 วินาที) ทั้งบนเครื่องและใน container
ผล drill 2.0.0 (V3-E, ใน release gate หลัง load test): ผ่าน — 31 ตาราง, 1,750 แถว, dump 316 KB, ~1 วินาที, migration ล่าสุด `0021_repair_management`

invariant ที่ drill / `run-verify.js` ตรวจ (ต้องเป็น 0 ทั้งหมด): ยอด balance ตรงกับ ledger, ครุภัณฑ์ตรงกับยอดใน slot,
ไม่มียอดติดลบ, การถือครองที่เปิดอยู่มีผู้ถือจริง และ (2.0.0) ใบแจ้งซ่อมที่ยังเปิดอยู่กับสถานะครุภัณฑ์สอดคล้องกัน

## 5. การเฝ้าระวัง

| สิ่งที่ดู | วิธี | เกณฑ์แจ้งเตือน |
|---|---|---|
| Readiness | `GET /api/v1/health` (ping DB) | ≠ 200 ติดกัน 2 นาที |
| Liveness | `GET /api/v1/health/live` (ไม่แตะ DB) | ≠ 200 |
| Web | `GET /healthz` | ≠ 200 |
| Error 5xx | access log (`[HTTP]` JSON: requestId, method, path, status, ms, user, ip) | > 1% ใน 5 นาที |
| ความช้า | `ms` ใน access log | p95 > 1 วินาที |
| Integrity | `node dist/database/run-verify.js` (cron รายคืน, exit 1 = พบความผิดปกติ) | ≠ 0 → incident ทันที |
| Backup | log service `backup` (`backup ok` / `BACKUP FAILED`) + อายุไฟล์ล่าสุด | ไม่มีไฟล์ใหม่ > 26 ชม. |
| ดิสก์ | `BACKUP_HOST_DIR`, docker volumes | > 80% |

Cron รายคืนตัวอย่าง (เครื่อง deploy):

```cron
30 1 * * * cd /opt/iams && docker compose -f docker-compose.prod.yml --env-file .env.production run --rm --no-deps api node dist/database/run-verify.js || /usr/local/bin/notify "IAMS integrity FAILED"
```

**ตามรอยปัญหา**: ผู้ใช้เห็น "รหัสอ้างอิง" (request id) ในข้อความ error → ค้น `requestId` ใน log ของ `api`
และใน `audit_logs.request_id` (nginx ส่ง `X-Request-Id` ต่อให้ API)

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production logs api --since 1h | grep <requestId>
```

## 6. รับมือเหตุขัดข้อง (playbooks)

| อาการ | ตรวจ | แก้ |
|---|---|---|
| เว็บเปิดไม่ได้ | `docker compose ps`, `curl :8080/healthz` | `up -d web`; ตรวจ TLS proxy |
| API 503 / health = down | DB เข้าถึงได้ไหม (`psql "$DATABASE_URL" -c 'select 1'`), connection limit | รอ DB / เพิ่ม `max_connections` หรือใช้ pooler; ลด `DATABASE_POOL_MAX` |
| ล็อกอินไม่ได้ทุกคน (401) | Supabase status, `SUPABASE_URL`, JWT secret/JWKS เปลี่ยนไหม | อัปเดต `.env.production` → `up -d api` |
| 429 หลายคน | header `Retry-After-ip` = เกิน `THROTTLE_IP_LIMIT` (ทั้งออฟฟิศออก IP เดียว / proxy ไม่ส่ง X-Forwarded-For); `Retry-After` = ผู้ใช้คนนั้นเกิน `THROTTLE_LIMIT` | ตั้ง proxy ให้ส่ง XFF (`TRUST_PROXY`); ปรับ `THROTTLE_IP_LIMIT` (ต่อ IP) หรือ `THROTTLE_LIMIT` (ต่อผู้ใช้) |
| Integrity ≠ 0 | `run-verify.js` แสดงประเภท; `SELECT * FROM v_stock_reconciliation` | **หยุดรับ/เบิกชั่วคราว**, เก็บหลักฐาน, เปิด incident กับทีมพัฒนา — ห้ามแก้ตาราง balance ด้วยมือ (ใช้เอกสารปรับปรุงยอดเท่านั้น) |
| งานรายงานค้าง QUEUED | log `ReportJobs` | restart api (งานที่ RUNNING > 30 นาทีถูก mark FAILED อัตโนมัติ) |
| Deploy ล้ม | output ของ `deploy.sh` (rollback อัตโนมัติแล้ว) | แก้แล้วออก version ใหม่; ถ้า migration ใหม่ทำงานไปครึ่งเดียว — migration ทำใน transaction จึงไม่ค้างครึ่ง |
| ดิสก์เต็ม | `df -h`, `du -sh /var/backups/iams` | ลด retention / ย้าย backup; `docker system prune` (ไม่ใช้ `-a --volumes` บน production) |

## 7. หมุนเวียน secret

| Secret | ขั้นตอน |
|---|---|
| DB password | สร้าง password ใหม่ → แก้ `DATABASE_URL` → `deploy.sh <version ปัจจุบัน>` |
| Supabase JWT secret / signing key | Supabase dashboard → แก้ `SUPABASE_JWT_SECRET` (หรือใช้ JWKS) → `up -d api` (ผู้ใช้ต้องล็อกอินใหม่) |
| Service role key | สร้างใหม่ใน Supabase → แก้ `.env.production` → `up -d api` |
| SSH deploy key | สร้าง key ใหม่ → `authorized_keys` → GitHub environment secret → ลบ key เก่า |

## 8. ขยายระบบ

- เพิ่ม instance ของ `api` ได้ (stateless): worker รายงานใช้ `FOR UPDATE SKIP LOCKED` จึงไม่ทำงานซ้ำ
- rate limit เก็บในหน่วยความจำของแต่ละ instance → limit จริง = `THROTTLE_LIMIT` / `THROTTLE_IP_LIMIT` × จำนวน instance
- Pool ต่อ instance = `DATABASE_POOL_MAX` (ค่าเริ่มต้น 10) — รวมทุก instance ต้องไม่เกิน connection limit ของ DB/pooler

## 9. Load test

```sh
# staging เท่านั้น (สร้างเอกสารเบิกจริง) ต้องมี seed demo และ THROTTLE_LIMIT / THROTTLE_IP_LIMIT สูงพอสำหรับ IP เดียว
BASE_URL=https://staging.example.com JWT_SECRET=<staging SUPABASE_JWT_SECRET> ops/loadtest/run.sh

# ASSET HUB Phase 7: ผู้ใช้ 50 คน (บัญชีของตัวเอง สร้างใน setup) ทำงานตามจังหวะคน ผ่าน rate limit ค่าเริ่มต้นของ production
SCENARIO=office OFFICE_USERS=50 OFFICE_DURATION=1m BASE_URL=... JWT_SECRET=... ops/loadtest/run.sh
```

สถานการณ์: ผู้ใช้ 50 คนเปิด dashboard/รายการ/รายงาน พร้อมกับผู้ใช้ 50 คนแย่งเบิกสินค้าจาก slot เดียว
(400 คำขอ, มีของ 300) — เกณฑ์: error < 1%, p95 อ่าน < 500 ms, p99 < 1.5 s, preview รายงาน p95 < 2 s,
เบิกสำเร็จ **เท่ากับ 300 พอดี**, ที่เหลือ 409 `INSUFFICIENT_STOCK`, slot จบที่ 0

2.0.0 เพิ่ม: browse ครอบคลุม dashboard ใหม่ (stock-distribution, asset-status, asset-activities, repairs), รายการงานซ่อม,
กระดิ่งแจ้งเตือน และรายงานคลัง/ครุภัณฑ์/งานซ่อม; scenario **repair** — 30 คนแจ้งซ่อมครุภัณฑ์ชิ้นเดียวกันพร้อมกัน
ต้องเปิดใบได้ **1 ใบพอดี** ที่เหลือ 409 (`REPAIR_ALREADY_OPEN`/`INVALID_ASSET_TRANSITION`), p95 < 1.5 s; teardown ยกเลิกใบนั้น

ผล Phase 10 (stack production ทั้งชุดบน Docker, ผ่าน nginx, 1 instance):

| ตัวชี้วัด | ผล |
|---|---|
| คำขอทั้งหมด / error | 28,782 / 0.00% (~320 req/s) |
| อ่าน (browse) p95 / p99 | 338 ms / 463 ms |
| preview รายงาน p95 | 227 ms |
| เบิกพร้อมกัน 50 คน | สำเร็จ 300, ปฏิเสธ 100 (409), p95 1.02 s, slot = 0, integrity = 0 |

ผล 2.0.0 (V3-E, release gate `ops/ci/smoke.sh` บน stack production ทั้งชุด, HOLD 30s, 1 instance):

| ตัวชี้วัด | ผล |
|---|---|
| คำขอทั้งหมด / error | 29,628 / 0.00% (~492 req/s) |
| อ่าน (browse) p95 / p99 | 245 ms / 346 ms |
| preview รายงาน p95 | 190 ms |
| เบิกพร้อมกัน 50 คน | สำเร็จ 300, ปฏิเสธ 100 (409), p95 808 ms, slot = 0 |
| แจ้งซ่อมพร้อมกัน 30 คน (ชิ้นเดียว) | เปิดได้ 1 ใบ, ปฏิเสธ 29 (409), p95 280 ms |
| integrity หลัง load / restore drill | 0 / ผ่าน |

load test ครั้งแรกพบ bug จริง: รายการเอกสารสต็อกตอบ 500 สำหรับผู้ที่เห็นทุกคลัง (admin/viewer) เมื่อไม่ใส่ตัวกรอง
— แก้แล้วพร้อม regression test (`stock.int-spec.ts`)

ผล ASSET HUB Phase 7 (`SCENARIO=office`, API 1 instance บนเครื่อง dev + PostgreSQL 16 ในเครื่องเดียวกัน, `NODE_ENV=staging`,
rate limit ค่าเริ่มต้น, ทุกคำขอจาก IP เดียว): ดูตัวเลขใน `docs/asset-hub/07-qa-security.md`

- ก่อนแก้ (rate limit ต่อ IP อย่างเดียว 300/นาที/route): 50 คน → **17% ถูก 429** (dashboard, รายการ, รายงาน) — ทั้งออฟฟิศใช้โควตาเดียวกัน
- หลังแก้ (`THROTTLE_LIMIT` ต่อผู้ใช้ + `THROTTLE_IP_LIMIT` ต่อ IP): 20 และ 50 คน error 0%
