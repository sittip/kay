# Changelog

รูปแบบตาม [Keep a Changelog](https://keepachangelog.com/) และ [Semantic Versioning](https://semver.org/)

## [Unreleased]

### Added
- **ASSET HUB Phase 1** เอกสาร `docs/asset-hub/`: traceability ของ Business Rules 20 ข้อ (จุดบังคับใช้ + test), architecture/ADR, ERD, permission matrix (ตรวจกับ code แล้ว), API/workflow, roadmap + Lot design dry run
- **ASSET HUB Phase 2**
  - migration `0022`: ตาราง `permissions` + `role_permissions` แทน `roles.permissions` (jsonb), `roles.warehouse_scope`; `POST /roles`, `DELETE /roles/:id` (custom role; system role ล็อก), audit `ROLE.*`
  - migration `0023`: `products.repair_enabled` (เฉพาะ SERIALIZED + IT/Electronic) + trigger ห้ามแจ้งซ่อมสินค้าที่ไม่เปิด (`REPAIR_NOT_ENABLED`); item type `ELECTRONIC_EQUIPMENT`, `GENERAL_ASSET`
  - migration `0024`: ห้าม DELETE / TRUNCATE `repair_requests`, `repair_logs`, `repair_log_parts`, `repair_status_history`, `asset_assignments`, `stock_adjustments`, `stock_counts` (`HISTORY_IMMUTABLE`)
  - `GET /audit-logs` (+ `/facets`), `GET /settings`, `PATCH /settings/:key` (ตรวจค่าราย key, If-Match, audit `SETTING.UPDATE`)
  - หน้าจอ: จัดการบทบาท (สร้าง/ลบ), บันทึกการใช้งาน (Audit Log), ตั้งค่าระบบ, ช่อง "เปิดใช้งานแจ้งซ่อม" ในสินค้า; เปลี่ยนชื่อแสดงผลเป็น ASSET HUB
  - E2E `asset-hub.spec.ts`; `PW_CHROMIUM_PATH` สำหรับ Chromium ที่ติดตั้งไว้แล้ว
- **ASSET HUB Phase 3: Lot**
  - migration `0025`: `lots`, `lot_balances`, `stock_ledger.lot_id`, `assets.lot_id`; backfill สต็อกเดิมเข้า Lot ของใบรับ (FIFO) และ Lot `OPENING-<คลัง>`; ห้ามลบ Lot, ห้ามแก้เลข Lot/จำนวน, `lot_balances` เปลี่ยนได้จาก ledger เท่านั้น, ตรวจยอด Lot = ยอดคงเหลือก่อน commit
  - stock engine: รับเข้า 1 บรรทัด = 1 Lot (เลข Lot, ยี่ห้อ, รุ่น, สเปก, ประกัน); เบิก/โอน/ปรับลด ตัด FIFO (แยกบรรทัดเมื่อใช้หลาย Lot) หรือ Lot ที่เลือก; โอนคง Lot เดิม; รับคืนและยกเลิกเอกสารกลับเข้า Lot เดิม; ปรับเพิ่มเข้า Lot OPENING
  - API: `GET /lots`, `GET/PATCH /lots/{id}` (audit `LOT.UPDATE`), `GET /inventory/lot-balances`; `lotId`/`lotNo` ใน ledger, ครุภัณฑ์ และรายการในเอกสาร; error `LOT_NOT_FOUND`, `LOT_NO_TAKEN`, `INSUFFICIENT_LOT_STOCK`, `LOT_PRODUCT_MISMATCH`, `LOT_ASSET_MISMATCH`, `LOT_REQUIRED`, `LOT_IMMUTABLE`
  - หน้าจอ: เมนู "Lot สินค้า" (รายการ + รายละเอียด: ที่อยู่ปัจจุบัน, ครุภัณฑ์ใน Lot, ประวัติรับ/จ่าย, แก้ไข), ข้อมูล Lot ในใบรับเข้า, เลือก Lot ในการเบิกและโอน, คอลัมน์ Lot ในเอกสาร, Lot ในหน้าครุภัณฑ์, ปุ่ม Lot ในหน้าสินค้า
  - `checkIntegrity` มี `lotMismatches`; seed สร้าง Lot ต่อบรรทัดรับเข้า; `lots.int-spec.ts` (8 tests), E2E `lots.spec.ts`
- **ASSET HUB Phase 4: สถานะครุภัณฑ์ตาม spec (ทางเลือก A)**
  - migration `0026`: สถานะ `DAMAGED` (rebuild enum `asset_status`), CHECK `chk_asset_damaged` และ `chk_asset_in_stock` (IN_STOCK ต้องสภาพใช้งานได้), state machine ใหม่ 34 เส้นทาง; ครุภัณฑ์ IN_STOCK ที่สภาพชำรุด/เสีย ถูกแปลงเป็น DAMAGED พร้อม audit `ASSET.STATUS_MIGRATED`
  - DAMAGED: รับคืน/ยกเลิกเบิก/พบจากการปรับยอดหรือนับ ด้วยสภาพชำรุด/เสีย, แก้สภาพที่หน้าครุภัณฑ์; เบิกไม่ได้ (`ASSET_NOT_AVAILABLE`); แจ้งซ่อม ปลดระวาง จำหน่าย โอน ได้; แก้สภาพเป็นใหม่/ดี/พอใช้ → พร้อมใช้งาน (history `STATUS_CHANGED`); ปิด/ยกเลิกงานซ่อมที่ไม่มีผู้ถือ → IN_STOCK หรือ DAMAGED ตามสภาพ
  - API: `assetsDamaged` ใน dashboard, คอลัมน์ "ชำรุด" ในรายงานสถานะครุภัณฑ์และรายงานคลัง, `assetCondition` ในใบแจ้งซ่อม
  - หน้าจอ: ชื่อสถานะตาม spec (พร้อมใช้งาน, ใช้งานอยู่, รอซ่อม, กำลังซ่อม, กำลังซ่อม · รออะไหล่, ชำรุด, ปลดระวาง, จำหน่าย), ช่อง "ชำรุด" ในหน้าครุภัณฑ์และ dashboard, แถบแจ้งเตือนในหน้าครุภัณฑ์ที่ชำรุด

- **ASSET HUB Phase 5: งานซ่อมตาม spec + อะไหล่ตัดสต็อกจริง (กฎข้อ 12)**
  - migration `0027`: สถานะงานซ่อม `DIAGNOSING` และ `UNREPAIRABLE` (rebuild enum `repair_request_status`; ใบเดิม COMPLETED + NOT_REPAIRED → UNREPAIRABLE พร้อม audit `REPAIR.STATUS_MIGRATED`), `repair_requests.diagnosed_at`, CHECK `chk_repair_outcome_status`; `stock_transactions.repair_id` + `chk_tx_repair_type` + trigger `trg_tx_repair_parts_guard`
  - API: `POST /repairs/{id}/diagnose`, `POST /repairs/{id}/parts` (STOCK_OUT ผ่าน stock engine, Lot FIFO/เลือก, Idempotency-Key), `POST /repairs/{id}/parts/return` (RETURN กลับ Lot เดิม); `parts[]`, `partDocuments[]`, `diagnosedAt`, `actions.diagnose / issueParts / returnParts` ในรายละเอียดงานซ่อม; KPI `diagnosing`, `unrepairable` ใน dashboard และรายงานงานซ่อม
  - หน้าจอ: ชื่อสถานะงานซ่อมตาม spec (ใหม่, รับเรื่องแล้ว, กำลังตรวจสอบ, กำลังดำเนินการ, รออะไหล่, ซ่อมเสร็จ, ซ่อมไม่ได้, ปิดงาน), ปุ่ม "ตรวจสอบอาการ", การ์ด "อะไหล่ที่เบิกใช้" พร้อม dialog เบิก (คลัง, สินค้า, ตำแหน่ง, Lot, จำนวน) และคืน
- **ASSET HUB Phase 6: Dashboard & Reports (spec §9–10)**
  - Export **CSV** (`format=csv` ทั้งดาวน์โหลดตรงและงานเบื้องหลัง; migration `0028` ขยาย CHECK ของ `report_jobs.format`): ตารางข้อมูลอย่างเดียว (หัวคอลัมน์ตามภาษา ไม่มีหัวรายงาน/แถวรวม), UTF-8 BOM, CRLF, quote ตาม RFC 4180, กัน CSV/formula injection (ข้อความที่ขึ้นต้นด้วย `= + - @` ได้ `'` นำหน้า); จำกัดแถวเท่า Excel
  - รายงานใหม่ 5 รายการ (รวม 32 ใน 4 กลุ่ม): `stock-by-lot` (คงเหลือตาม Lot), `assets-by-department` (ตามแผนกของผู้ถือครองปัจจุบัน), `warranty-expiring` (ใช้ `asset.warranty_alert_days`), `repair-parts` (เบิก/คืน/ใช้จริงต่อบรรทัดและ Lot), `audit-logs` (กลุ่ม SYSTEM ต้องมี `audit.read`; ไม่รวมค่าเก่า/ใหม่)
  - Filter `lotId` + คอลัมน์ Lot ใน `stock-movement`, `stock-in`, `stock-out`, `assets`
  - Dashboard: `lotsInStock` ใน summary, `GET /dashboard/lot-balances`, `GET /dashboard/asset-breakdown?by=CATEGORY|DEPARTMENT`, `byCategory` (อัตราเสีย = ครุภัณฑ์ที่แจ้งซ่อม ÷ ครุภัณฑ์ในหมวด) และ `topParts` (อะไหล่ที่ใช้มากที่สุด) ใน `/dashboard/repairs`
  - หน้าจอ: ปุ่ม CSV และ "พิมพ์" (มุมมองสำหรับพิมพ์ทุกแถวสูงสุด 1,000 แถว พร้อมชื่อรายงาน ตัวกรอง แถวรวม) ในหน้ารายงาน, ตัวกรอง Lot (ค้นหา + เลือก), กลุ่ม "ระบบ"; การ์ด dashboard: ยอดคงเหลือตาม Lot, ทรัพย์สินตามหมวดหมู่/แผนก, งานซ่อมตามประเภทอุปกรณ์ + อัตราเสีย, อะไหล่ที่ใช้มากที่สุด; KPI "Lot ที่มีของ" และ "ประกันใกล้หมด"
  - Test: `reports-asset-hub.int-spec.ts` (9 tests), unit test CSV, E2E Phase 6 ใน `reports.spec.ts`
- **ASSET HUB Phase 7: QA & Security** ([docs/asset-hub/07-qa-security.md](docs/asset-hub/07-qa-security.md))
  - `permission-matrix.int-spec.ts`: ทุก route (154) × 7 role ยิงจริง เทียบกับ `role_permissions` ใน DB, ไม่มี 5xx; `permission-matrix-doc.spec.ts`: ตารางในเอกสาร = `ROLE_PERMISSIONS` ใน code
  - k6 scenario `office` (`SCENARIO=office`, `OFFICE_USERS`, `OFFICE_DURATION`): ผู้ใช้จริง 20–50 คนบน IP เดียว ทั้งบันทึกรับ/เบิกและเปิด dashboard/รายงาน; browse ครอบคลุม endpoint Lot และรายงานใหม่
  - `.gitleaksignore` (false positive ที่ตรวจแล้ว) + ขั้น gitleaks ใน CI job `ops`
- **ASSET HUB งานค้าง: ประวัติการเข้าสู่ระบบ + ตัวเลือกในรายงาน**
  - migration `0029`: `auth_sessions` (1 แถวต่อ Supabase session, แก้/ลบไม่ได้); `GET /auth/me` ครั้งแรกของ session เขียน audit `AUTH.SIGN_IN` (วิธี, เวลา, IP, user agent) ใน transaction เดียวกัน; `userAgent` ใน `GET /audit-logs`
  - หน้าจอ: Audit Log แท็บ "ประวัติการเข้าสู่ระบบ" (เวลา, ผู้ใช้, วิธี, IP, อุปกรณ์), ลิงก์ "ประวัติการเข้าสู่ระบบ" ในหน้าผู้ใช้
  - `GET /reports/employees` (`report.read`): ตัวเลือกพนักงานของรายงาน รวมพนักงานที่พ้นสภาพ; หน้ารายงานมีตัวเลือก "สินค้า" (ค้นหา/สแกน) และ "พนักงาน"
  - test: `sign-in-history.int-spec.ts` (5), รายงาน +1, unit `latestAmr`, `describeUserAgent`, E2E 2 รายการ
- **ASSET HUB: แก้ข้อจำกัด Phase 4–5** (migration `0030`)
  - สิทธิ์ `repair.parts.issue` (TECHNICIAN, SUPER_ADMIN, INVENTORY_ADMIN): ช่างที่ได้รับมอบหมายเบิกอะไหล่ของงานในชื่อตนเอง (ไม่ขึ้นกับสวิตช์ self-service) และคืนเฉพาะอะไหล่ที่เบิกในชื่อตน; ตรวจการมอบหมายซ้ำใน transaction; `GET /inventory/availability` และ `/inventory/lot-balances` รับสิทธิ์นี้ด้วย; `issuedToId` ในรายการอะไหล่; seed: ช่างมีสิทธิ์ operate คลัง WH-BKK-IT
  - การนับสต็อกบันทึกสภาพครุภัณฑ์ที่พบ (`stock_count_items.counted_condition`, `condition` ใน `PATCH /stock-counts/{id}/items` และ scan, `countedCondition` / `assetCondition` ในรายการนับ, `conditionChanges` ในผล post); post: ครุภัณฑ์ที่พบกลับด้วยสภาพนั้น, ที่อยู่ที่เดิมเปลี่ยนสภาพ พร้อมใช้งาน ↔ ชำรุด; หน้าจอตรวจนับมีคอลัมน์ "สภาพที่พบ"
  - ยกเลิกเอกสารรับคืนของครุภัณฑ์ที่คืนมาเป็นชำรุดได้: `DAMAGED → ASSIGNED` เฉพาะใน transaction ของ reversal (`iams.return_reversal`), คืนสภาพก่อนรับคืน (`previousCondition` ใน history ของการรับคืน)
  - test: repairs +1 (ช่างเบิก/คืน), stock-movements +2 (สภาพจากการนับ, ยกเลิกรับคืนที่ชำรุด), unit การนับ +1, E2E +2
- **ASSET HUB: อะไหล่ที่เป็นครุภัณฑ์รายชิ้น (ทางเลือก A)** (migration `0031`: ค่า `USED_IN_REPAIR` ใน `asset_retirement_code`)
  - `POST /repairs/{id}/parts` รับ `assetId` สำหรับสินค้า SERIALIZED: ครุภัณฑ์ออกจากทะเบียนเป็น `RETIRED` / `USED_IN_REPAIR` (`retirement_note` = เลขใบซ่อม, history `RETIRED`) ไม่มี assignment และไม่ผูกกับครุภัณฑ์ที่ซ่อม
  - คืนที่ไม่ได้ใช้ (`quantity` ไม่ต้องส่ง) หรือยกเลิกเอกสารเบิก → กลับชั้นวางด้วยสภาพเดิม (IN_STOCK/DAMAGED); ยกเลิกเอกสารคืน → กลับเป็น USED_IN_REPAIR
  - จำหน่ายครุภัณฑ์ที่ใช้เป็นอะไหล่ไม่ได้ (`ASSET_USED_IN_REPAIR`, `actions.dispose` = false); `POST /assets/{id}/retire` ไม่รับรหัส `USED_IN_REPAIR`
  - รายการอะไหล่มี `assetId`, `assetCode`, `serialNumber`; หน้าจอ: เลือกครุภัณฑ์ในการเบิก, ติ๊ก "คืนทรัพย์สินนี้" ในการคืน, ลิงก์ครุภัณฑ์ในตารางอะไหล่, ชื่อสาเหตุ "ใช้เป็นอะไหล่ในงานซ่อม"
  - test: repairs +1, E2E ขยาย `asset-hub.spec.ts` (ช่างเบิก/คืนโน้ตบุ๊กเป็นอะไหล่)
- **ASSET HUB Phase 8: ซ้อม deploy** ([docs/asset-hub/08-deployment.md](docs/asset-hub/08-deployment.md)) — ยังไม่ได้ deploy ขึ้น cloud
  - `ops/deploy/smoke.mjs`: smoke test หลัง deploy (public + ผู้ใช้ที่ login ด้วย `ACCESS_TOKEN` ของ session จริง ไม่ต้องใช้ JWT secret)
  - ซ้อม `vercel-build` แบบ production: ติดตั้งใหม่ (28 migration + bootstrap) และอัปเกรดฐาน 2.0.0 ที่มีข้อมูล (`0022`–`0028`) ผ่าน, integrity 0

### Changed
- **Rate limit 2 ชั้น**: `THROTTLE_LIMIT` นับต่อผู้ใช้ (`sub` ใน token; ไม่มี token = IP) แทนต่อ IP และเพิ่ม `THROTTLE_IP_LIMIT` (ค่าเริ่มต้น 3000) เป็นเพดานต่อ IP — เดิมผู้ใช้ 50 คนหลัง NAT เดียวกันได้ 429 ~17%; เกินเพดาน IP ได้ header `Retry-After-ip`
- **Breaking (API)**: complete ด้วย outcome `NOT_REPAIRED` ได้สถานะ `UNREPAIRABLE` (เดิม `COMPLETED`); `POST /repairs/{id}/logs` ไม่รับ `parts` (400) — เบิกอะไหล่ผ่าน `/repairs/{id}/parts`
- รับคืนครุภัณฑ์สภาพชำรุด/เสีย ได้สถานะ `DAMAGED` (เดิม `IN_STOCK`); แก้สภาพของครุภัณฑ์บนชั้นวางเปลี่ยนสถานะ IN_STOCK ⇄ DAMAGED; ชื่อสถานะที่แสดงเปลี่ยนตาม spec (รหัส enum เดิม)
- ใบรับเข้า: `warrantyEnd` ใช้กับทุกบรรทัด (เป็นประกันของ Lot) ไม่ใช่เฉพาะ Serialized; ไม่ส่งช่องว่างไปให้ API
- การเบิกแบบไม่เลือก Lot ที่ต้องใช้หลาย Lot จะถูกแยกเป็นหลายบรรทัดในเอกสาร (จำนวนรวมเท่าเดิม)
- **Breaking (DB)**: คอลัมน์ `roles.permissions` ถูกลบ (ย้ายข้อมูลอัตโนมัติใน `0022`; Down migration คืนค่าได้)
- Deploy เว็บบน Cloudflare (Workers static assets): `frontend/wrangler.jsonc`, `public/_headers`, คู่มือ [docs/14-deploy-cloudflare.md](docs/14-deploy-cloudflare.md) — ยังไม่ได้ deploy จริง

### Fixed
- **ความปลอดภัย**: migration `0032` ปิด Data API ของ Supabase ไม่ให้ผู้ถือ anon key (ค่าสาธารณะ) เข้าถึงตารางใด ๆ (ถอนสิทธิ์ `anon`/`authenticated` + เปิด RLS); พบก่อน deploy จริง ไม่มีข้อมูลรั่ว
- หน้าจอ: แดชบอร์ด, รายละเอียดคลัง (มือถือ) และ Audit Log ไม่ล้นจอแนวนอน; ชื่อหน้าบนมือถือและชื่อตัวชี้วัดในแดชบอร์ดไม่ถูกตัด — E2E `layout.spec.ts` ตรวจ 16 หน้าทั้งจอคอมและมือถือ
- เปิดหน้าครุภัณฑ์ `/assets/<id>` จากลิงก์ตรง/รีเฟรช ไม่ได้ 404 (Vercel, nginx) หรือถูก cache 1 ปี (Cloudflare) อีก: ไฟล์ที่ build ย้ายจาก `/assets/` ไป `/static/`
- หน้ารายการ (ข้อมูลหลัก, ผู้ใช้, Lot และหน้าที่ใช้ `useListParams`): สลับแท็บ/ตัวกรองแล้วค้นหาทันทีไม่เด้งกลับค่าเดิมอีก
- Image `iams-api` อัปเดตแพ็กเกจ Alpine ตอน build (CVE-2026-124747 ใน busybox)
- CI: gitleaks สแกนด้วย path สัมพัทธ์ รายการยกเว้นที่ตรวจแล้วจึงมีผล
- Deploy บน Vercel: `installCommand` เป็น `npm ci --include=dev` (เดิมเมื่อตั้ง `NODE_ENV=production` จะไม่ติดตั้ง devDependencies ทำให้ `nest build` ล้ม)
- หน้า Audit Log: เปลี่ยนตัวกรอง 2 ช่องติดกัน (เช่น ตั้งแต่/ถึงวันที่) ไม่ทับค่ากันอีก (E2E custom role ล้มเป็นครั้งคราว)
- หน้าตั้งค่าระบบ: ข้อความ error ค้างอยู่หลังผู้ใช้แก้ค่าแล้ว (พบจาก E2E)
- Deploy บน Vercel + Supabase ได้ (`docs/13-deploy-vercel.md`): `backend/vercel.json` + `api/index.js` (NestJS เป็น Serverless Function ผ่าน `src/serverless.ts`), `scripts/vercel-build.mjs` รัน migration + bootstrap เฉพาะ production deploy, `frontend/vercel.json` (SPA + security headers)
- `DATABASE_SSL_CA` (เชื่อถือ CA ของ Supabase โดยยังตรวจใบรับรอง), `DATABASE_STATEMENT_TIMEOUT_MS=0` สำหรับ transaction pooler; ตัด `sslmode` ออกจาก URL เมื่อเปิด `DATABASE_SSL`
- Export แบบ async บน serverless ใช้ `waitUntil` และเริ่มงานที่ค้าง QUEUED ใหม่เมื่อผู้ใช้เปิดดูสถานะ

 — 2026-12-12 (V3)

**Breaking change** ของ API และ schema — อ่าน `docs/08-operations-runbook.md` ข้อ 3 ก่อนอัปเกรด
(migration `0019` ลบข้อมูลการเงินถาวร ต้อง backup ก่อน)

### Removed
- ราคา ต้นทุน มูลค่า ทั้งระบบ (DB, API, หน้าจอ, รายงาน, dashboard, นำเข้า/ส่งออก Excel) — guard test ป้องกันไม่ให้กลับมา
- รายงาน `stock-valuation` (แทนด้วย `stock-summary`), `departments.cost_center`, `POST /assets/:id/status`, ตาราง `asset_repairs` (ย้ายไป `repair_requests`)
- สถานะครุภัณฑ์ `IN_REPAIR`, `DAMAGED`, `LOST` (ย้ายข้อมูลอัตโนมัติใน migration `0021`)

### Added
- 7 บทบาท: เพิ่ม `ASSET_OFFICER` (`asset.issue` — เบิก/คืน/โอนเฉพาะครุภัณฑ์รายชิ้น) และ `TECHNICIAN`; Sidebar 6 เมนู
- งานแจ้งซ่อม: ใบ `REP-YYYY-######`, 7 สถานะ, ช่าง, บันทึกซ่อม + อะไหล่, ไฟล์ก่อน/หลังซ่อม, SLA/overdue, พนักงานแจ้งเองได้
- แจ้งเตือนในระบบ (กระดิ่ง), สถานะครุภัณฑ์ 8 สถานะ, ปลดระวาง (`POST /assets/:id/retire`)
- Dashboard: KPI คลัง/ครุภัณฑ์/งานซ่อม, คงเหลือตามหมวดหมู่/คลัง, Repair Dashboard, รายการล่าสุดของครุภัณฑ์และงานซ่อม
- รายงาน 27 รายการ (คลัง 12, ครุภัณฑ์ 7, งานซ่อม 8) เรียงคอลัมน์ได้ (`sort`)
- ฟิลด์สินค้า Brand, Model, Max Stock
- Invariant ใหม่: ใบแจ้งซ่อมที่เปิดอยู่ ↔ สถานะครุภัณฑ์ (`run-verify.js`, restore drill)
- k6 scenario แจ้งซ่อมพร้อมกัน และ endpoint ใหม่ใน browse

### Changed
- เลขเอกสารสต็อกและใบตรวจนับเป็นรายปี: `IN-/OUT-/TRF-/RTN-/ADJ-/CNA-/REV-/CNT-YYYY-######` (เลขเดิมไม่เปลี่ยน)
- ledger และ balance เก็บเฉพาะจำนวน

### Security
- งานซ่อม: การทำงานกับใบ (รับงาน มอบหมาย ซ่อม บันทึก ปิดงาน) ต้องเห็นคลังของใบนั้นเสมอ — แม้เป็นผู้แจ้งเอง (`WAREHOUSE_ACCESS_DENIED`)
- `ops/backup/integrity.sql` ตรวจตามกติกาสถานะครุภัณฑ์ของ V3
- API image ไม่มี npm/npx/corepack/yarn แล้ว (Trivy พบช่องโหว่ใน npm ที่ติดมากับ base image); `migrate` เรียก `node-pg-migrate` ด้วย `node` โดยตรง
- web image ตัด nginx dynamic module ที่ไม่ได้ใช้ และอัปเกรดแพ็กเกจ Alpine กับ nginx (จาก nginx.org) ตอน build เพราะ base image ของ upstream ค้างแพ็กเกจที่มีช่องโหว่
- อัปเดต dependency จาก Dependabot: joi 18, @types/pg 8.23, ts-jest 29.4.15, @playwright/test 1.65.2 และ GitHub Actions (checkout v7, setup-node v7, setup-buildx v4, build-push v7, login v4); ยังคง pdfkit 0.17 และ jose 5 เพราะรุ่นใหม่เป็น ESM ล้วน (fontkit, jose) ซึ่ง Jest แบบ CJS ของโปรเจกต์โหลดไม่ได้ — ส่วน major ที่ใหญ่ (TypeScript 7, NestJS 12, React Router 8, Vite 8, Node 25) รอทำเป็นงานแยก

## [1.0.0] — 2026-12-11

ส่งมอบ Phase 1–10: คลังหลายสาขา, ตำแหน่ง 5 ระดับ + QR, รับ/เบิก/โอน/คืน/ปรับยอด/ตรวจนับ/กลับรายการ, ทรัพย์สิน,
dashboard + 10 รายงาน (Excel/PDF ภาษาไทย), Docker production, CI/CD + release gate, backup/restore drill, runbook และคู่มือผู้ใช้
