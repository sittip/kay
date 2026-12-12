# 07 — Development Roadmap

หลักการ: ส่งมอบทีละ Phase — แต่ละ Phase ต้องผ่าน **Definition of Done** ก่อนเริ่ม Phase ถัดไป
Schema (`docs/database/schema.sql`) → OpenAPI → `frontend/src/types/api.ts` เป็นสายเดียวกันตลอดโครงการ
การเปลี่ยน schema หลัง Phase 2 ทำผ่าน migration ใหม่เท่านั้น (ไม่แก้ migration เดิม)

| Phase | ขอบเขต | Deliverables | Tests / Definition of Done | ประมาณการ |
|---|---|---|---|---|
| **1. Analysis & Architecture** ✅ | Requirement, architecture, schema, ERD, API, workflow, wireframe | `docs/01–07`, `schema.sql`, `schema-verification.sql` | schema โหลดบน PG16, verification 20 กรณีผ่าน, concurrency 10 sessions ผ่าน | — |
| **2. Database & Migration** ✅ | monorepo skeleton, docker-compose, migrations 0001–0011, seed | `backend/` NestJS skeleton + `database.module` (pg Pool + `withTransaction`), seed: 5 roles, แผนก, หน่วย, 5 หมวดหลัก, 2 คลัง + locations, สินค้าตัวอย่าง 30 รายการ, ผู้ใช้ทดสอบทุก role | `migrate up/down/up` สะอาด, verification SQL ผ่านใน CI, seed idempotent | 1 สัปดาห์ |
| **3. Auth & Users** ✅ | Supabase JWT (HS256 + JWKS), guards, RBAC, warehouse access, audit, error filter (th/en), rate limit, bootstrap admin | `/auth/me`, `/users`, `/roles`, warehouse-access, invite; migration 0012; frontend: Vite+Tailwind v4+shadcn-style UI, AppShell, login/set-password, users/roles/profile, i18n th/en + พ.ศ., route guards | backend unit 75 + integration 68 (401/403/link-by-email/warehouse/LAST_SUPER_ADMIN race/412/429); frontend vitest 25; Playwright e2e 5 (API+DB จริง) | 1.5 สัปดาห์ |
| **4. Master Data & Products** ✅ | departments, categories (tree), units, suppliers, products, image upload (Supabase Storage), Excel import/export | CRUD API + migration 0013 (trigger กันวงจร/itemType ไม่ตรง แม้ request พร้อมกัน); xlsx reader/writer ของเราเอง (fflate); frontend: DataTable กลาง, หน้า ข้อมูลหลัก (4 แท็บ), รายการ/ฟอร์ม/รายละเอียดสินค้า, import wizard (dry-run → ยืนยัน) | backend unit 91 + integration 105 (CRUD, 409/412/422, cycle race, image magic bytes, import 1,000 แถว ผิด 1 แถว = ไม่บันทึกเลย, import ชนกับ insert พร้อมกัน → rollback); frontend vitest 50; Playwright e2e 10 | 2 สัปดาห์ |
| **5. Warehouse & Location** ✅ | warehouses, location tree, bulk grid, QR generate/print/scan, slot contents | CRUD คลัง + location API (tree/list/lookup/contents/bulk/rename/status) + migration 0014 (โครงสร้างล็อก, ปิดเมื่อมีของ = 409, ledger ไม่รับเข้า slot/คลังที่ปิด); frontend: หน้าคลัง, location tree + แผงรายละเอียด, dialog สร้างแบบกริด (preview), หน้าพิมพ์ป้าย QR (SVG), QR scanner (กล้อง + พิมพ์/เครื่องสแกน) | backend unit 98 + integration 117 (hierarchy, รหัสซ้ำ 409, rename relabel subtree, bulk ซ้ำ/เกิน, สิทธิ์ข้ามคลัง 403, **ปิด slot ชนกับรับเข้าพร้อมกัน**); frontend vitest 57; Playwright e2e 14 | 1.5 สัปดาห์ |
| **6. Stock In / Out** ✅ | **StockEngine** (lock, costing, idempotency, numbering), Stock In (+serial → assets), Stock Out (+asset assign), attachments, inventory queries | `/stock-in`, `/stock-out`, `/stock-out/requesters`, `/stock-transactions` (+ไฟล์แนบ), `/inventory/{balances,availability,ledger}` + migration 0015 (`request_hash`); frontend: หน้ารับเข้า (serial), เบิกจ่าย (เลือก slot/asset ตามยอดคงเหลือ, เบิกให้ตนเอง), รายการ/รายละเอียดเอกสาร + ไฟล์แนบ, ใบพิมพ์ A4 (QR), สินค้าคงคลัง (ยอดคงเหลือ + ledger) | backend unit 109 (costing Decimal) + integration 130 (เบิกเกิน 409, idempotent replay / คีย์เดิม body ต่าง 409, **concurrent 50 requests** ไม่ติดลบ, serial ซ้ำ, ความจุ slot, ย้อนวันที่, สิทธิ์ข้ามคลัง, `v_stock_reconciliation` = 0 หลังทุก test); frontend vitest 63; Playwright e2e 17 | 2.5 สัปดาห์ |
| **7. Asset Management** ✅ | asset list/detail/history, repair, status, dispose, warranty alerts, QR labels | `/assets` (list/stats/lookup/detail/PATCH/history/assignments/repairs/status/dispose), `/repairs` (list/complete/cancel) + migration 0016 (state machine บังคับใน DB, `status_before`), Stock Engine รองรับ ADJUSTMENT; frontend: ทะเบียนทรัพย์สิน (ตัวกรอง + การ์ดสรุป + แจ้งเตือนประกัน), รายละเอียด + timeline/ผู้ถือครอง/การซ่อม, dialog ส่งซ่อม/ซ่อมเสร็จ/ยกเลิก/แจ้งชำรุด/จำหน่าย, หน้างานซ่อม, ป้าย QR ทรัพย์สิน, สแกน `AST:`/serial | backend unit 117 + integration 144 (ทุกคู่ from→to 42 คู่ทดสอบกับ trigger, **เบิก asset เดียวกันพร้อมกัน 10 คำขอ → 1 สำเร็จ**, เบิก/ส่งซ่อม/จำหน่ายแข่งกัน → 1 สำเร็จ, ปิดใบซ่อมพร้อมกัน → 1 สำเร็จ, จำหน่าย idempotent, integrity = 0); frontend vitest 69; Playwright e2e 20 | 1.5 สัปดาห์ |
| **8. Transfer / Return / Adjustment / Count / Reversal** ✅ | ใช้ StockEngine เดิม (บรรทัดมี from/to — โอนคิดต้นทุนฝั่งเข้าเท่าที่ออกจากต้นทาง) | `/transfers`, `/returns` (+`/returnable`), `/adjustments`, `/stock-counts/*` (start/items/scan/complete/reopen/post/cancel), `/stock-transactions/:id/reverse` + migration 0017 (count `book_qty`, trigger สถานะใบนับ, asset `voided_at`); frontend: หน้าโอนย้าย, รับคืน (จากรายการค้างคืน), ปรับปรุงยอด (ยอดก่อน→หลัง, LOST/FOUND), ตรวจนับ (รายการ/สร้าง/สแกน/บันทึก/ปิด/อนุมัติ/ยกเลิก, blind count), ปุ่มกลับรายการบนเอกสาร, ใบพิมพ์ทุกประเภท | backend unit 128 (planDocument) + integration 159: **transfer atomic** (ledger แถวสุดท้ายล้ม = ไม่มีอะไรเปลี่ยน), **โอน A→B / B→A พร้อมกัน 30 คำขอ ไม่มี deadlock**, **คืนเกิน 409** (คืนพร้อมกัน 8 คำขอ ค้าง 4 → ผ่าน 4), **reverse ซ้ำ 409** (พร้อมกัน 6 → 1), **นับระหว่างมีการเคลื่อนไหว** ปรับเฉพาะผลต่างจริง, post ใบนับพร้อมกัน 5 → 1; frontend vitest 85; Playwright e2e 23 | 2 สัปดาห์ |
| **9. Dashboard & Reports** ✅ | KPI, charts, 10 รายงาน, export xlsx/pdf (ฟอนต์ไทย), async export job | `/dashboard/*` (summary, monthly-movement, top-issued, asset-status, low-stock, recent-activities, warranty-expiring), `/reports` (catalogue, preview + totals, export, jobs) + migration 0018 (`report_jobs`, index `stock_ledger(posted_at)`); PDF ด้วย pdfkit + ฟอนต์ Sarabun (ฝัง, แยกสระอำให้คัดลอกข้อความได้), XLSX พร้อมหัวรายงาน/แถวรวม; งาน export เบื้องหลัง (claim ด้วย `SKIP LOCKED`, หมดอายุ 24 ชม.); frontend: แดชบอร์ด (KPI ลิงก์ไปรายงาน, กราฟแท่งรายเดือน + มุมมองตาราง + tooltip, สินค้าเบิกมาก, ใกล้หมด, สถานะทรัพย์สิน, ประกัน, ความเคลื่อนไหวล่าสุด), หน้ารายงาน (ตัวกรองตามรายงาน, preview + แถวรวม, ดาวน์โหลดตรง/งานเบื้องหลัง, ไฟล์ส่งออกของฉัน) | backend unit 148 + integration 181: **golden dataset** (dashboard = ผลรวม ledger สำหรับ admin/viewer/staff, ยอด asOf = ledger), ไฟล์ xlsx/pdf ตรวจเนื้อหา (pdftotext ภาษาไทย), งานเบื้องหลัง/แช่แข็งสิทธิ์/งานค้าง, **100,000 แถว ledger: ทุกรายงาน + dashboard < 2 วินาที**; frontend vitest 96; Playwright e2e 26 | 2 สัปดาห์ |
| **10. Testing & Deployment** ✅ (UAT รอลงนาม) | hardening, security review, load test, backup/restore drill, CI/CD, docs | Dockerfiles (multi-stage, non-root, HEALTHCHECK, OCI labels), `docker-compose.prod.yml` (read-only, `cap_drop: ALL`, service backup), web ตั้งค่าตอนรัน (`/config.js`) + nginx CSP; `ops/` (backup/restore/drill, k6, smoke gate, deploy + rollback อัตโนมัติ); GitHub Actions: CI + release gate (Trivy, smoke, k6, drill) + `release.yml` (GHCR → staging → production อนุมัติ) + Dependabot; hardening: Swagger ปิดใน prod, CORS https บังคับ, body limit, access log JSON, `/health/live`, graceful shutdown; `docs/08` runbook, `docs/09` คู่มือผู้ใช้ (TH), `docs/10` security review, `docs/11` UAT | security integration 10 (401 ทุก endpoint, JWT ปลอม 7 แบบ, SQLi, mass assignment, IDOR, 413, headers); **k6 พบ bug** รายการเอกสารสต็อก 500 สำหรับ admin/viewer → แก้ + regression test; k6 50 VUs ≈ 29k requests error 0%, browse p95 338 ms, เบิกพร้อมกัน 400 บนสต็อก 300 → 300/100/0; drill: ทุกตาราง count+md5 ตรง + invariant 0; deploy image เสีย → rollback อัตโนมัติ; backend unit 152 + integration 191; frontend vitest 98; Playwright e2e 26; **UAT sign-off: รอผู้ใช้งานจริง** ([docs/11](11-uat-plan.md)) | 2 สัปดาห์ |
| **V3-0. Change spec** ✅ | วิเคราะห์ MASTER PROMPT V3, ข้อสมมติ, ลำดับ phase | `docs/12-v3-change-spec.md`, guard test ห้ามข้อมูลการเงิน (DB catalog, OpenAPI, ข้อความหน้าจอ) | guard test ผ่านทั้ง backend unit/integration และ frontend vitest | — |
| **V3-A. ตัดข้อมูลการเงิน** ✅ | ลบราคา/ต้นทุน/มูลค่าทั้งระบบ | migration 0019 (ทำลายข้อมูล — ต้อง backup), ledger trigger แบบจำนวน, API/DTO, หน้าจอ, dashboard แบบจำนวน (+โอนย้ายรายเดือน), รายงาน `stock-summary` แทน `stock-valuation`, seed, import/export Excel, k6 | backend unit 152 + integration 194; frontend vitest 102; Playwright e2e 26 | — |
| **V3-B. บทบาทและเมนู** ✅ | 7 บทบาท (+ASSET_OFFICER, TECHNICIAN), `asset.issue`, Sidebar 6 เมนู | permission matrix, migration 0020, seed ผู้ใช้ 2 คน, เส้น API เบิก/คืน/โอนรองรับ asset-only, ซ่อมใช้สิทธิ์คลังระดับดู, sidebar แบบกลุ่มกางได้, ปุ่มเข้าหน้าคลังจากสต็อกคงเหลือ | backend unit 155 + integration 196; frontend vitest 104; Playwright e2e 28 | — |
| **V3-C. Repair Management** ✅ | ใบแจ้งซ่อม REP-YYYY-######, 7 สถานะ, ช่าง, บันทึกซ่อม/อะไหล่, ไฟล์ก่อน/หลังซ่อม, SLA/overdue, แจ้งเตือนในระบบ, สถานะครุภัณฑ์ 8 สถานะ, ปลดระวาง | migration 0021 (ย้ายข้อมูลเดิม), `repair.*` + `asset.override`, หน้าแจ้งซ่อม/รายละเอียด/กระดิ่งแจ้งเตือน, โอนย้ายระหว่างซ่อมต้อง override | backend unit 161 + integration 206; frontend vitest 107; Playwright e2e 28 | — |
| **V3-D. Numbering, Dashboard & Reports** ✅ | เลขเอกสารรายปี IN-/OUT-/…-YYYY-000001, Dashboard KPI คลัง/ครุภัณฑ์/งานซ่อม + กราฟ + รายการล่าสุด, Repair Dashboard, 27 รายงาน (inventory 12, asset 7, repair 8) เรียงคอลัมน์ได้ | `report-kit` + `asset-reports` + `repair-reports`, endpoint dashboard ใหม่ 3 ตัว, หน้า Reports จัดกลุ่ม + ตัวกรองงานซ่อม | backend unit 178 + integration 217 (รวม perf 100k); frontend vitest 109; Playwright e2e 28 | — |
| **V3-E. Hardening & 2.0.0** ✅ | security/concurrency/load test ของส่วน V3, ops, เอกสาร 01–11, UAT ใหม่, เวอร์ชัน 2.0.0 | แก้ช่องโหว่ขอบเขตคลังของงานซ่อม (`requireWarehouseView`), invariant ใบแจ้งซ่อม ↔ ครุภัณฑ์ (`checkIntegrity`, `integrity.sql`), k6 scenario แจ้งซ่อม + endpoint V3, `CHANGELOG.md`, version 2.0.0 (package, OpenAPI, image) | backend unit 178 + integration 221 (+ hardening 3, security 1); frontend vitest 109; Playwright e2e 28; **release gate (image 2.0.0)**: k6 29,628 requests error 0%, browse p95 245 ms, เบิก 300/100/0, แจ้งซ่อม 30 พร้อมกัน → 1 ใบ, integrity 0, drill ผ่าน (31 ตาราง); npm audit 0/0 | — |

รวมประมาณ **~19 สัปดาห์** สำหรับทีม 2–3 คน (ปรับตามทีมจริง)

## Repository Layout (เป้าหมาย)

```
kay/
├── README.md
├── docs/                      # Phase 1 design (this folder)
├── backend/                   # NestJS (Phase 2+)
├── frontend/                  # React + Vite (Phase 3+)
├── docker-compose.yml
├── .github/workflows/ci.yml
└── .env.example
```

## Testing Strategy

| ระดับ | เครื่องมือ | ครอบคลุม |
|---|---|---|
| Unit | Jest | ยอดคงเหลือ (balances), validators, permission matrix, number formatting, DTO mapping |
| Integration | Jest + Supertest + Testcontainers (PostgreSQL 16 จริง) | ทุก endpoint + ทุก business rule; หลังทุก test assert `v_stock_reconciliation` และ `v_asset_balance_mismatch` ว่าง |
| Concurrency | Jest (Promise.all หลาย connection) | over-issue, double-assign asset, transfer ไขว้ (deadlock), idempotency race |
| DB | `schema-verification.sql` | constraint/trigger ทุกตัว |
| Frontend | Vitest + Testing Library | forms, tables, permission-based rendering |
| E2E | Playwright | login → stock in → stock out → return → report |
| Load | k6 | 50 concurrent stock-out, รายงานขนาดใหญ่ |

## Risks & Mitigations

| ความเสี่ยง | ผลกระทบ | การรับมือ |
|---|---|---|
| Deadlock เมื่อหลายเอกสารล็อกหลายแถว | request ล้ม | ล็อกเรียงลำดับคงที่ + retry อัตโนมัติ 3 ครั้งเมื่อ `40P01` |
| ยอดไม่ตรงจาก bug | ความเชื่อมั่นข้อมูล | ledger-only write path + reconciliation view + nightly job แจ้งเตือน |
| Import Excel ข้อมูลสกปรก | master data เสีย | dry-run + validate ทุกแถว + transaction เดียว |
| จำนวนทศนิยมคลาดเคลื่อน | ยอดเพี้ยน | NUMERIC 4 ตำแหน่ง + Decimal.js + reconciliation view |
| ผู้ใช้กดซ้ำ / เน็ตหลุด | เอกสารซ้ำ | Idempotency-Key + ปุ่ม disabled |
| ขอบเขตงานขยาย (approval, lot/expiry, PO) | เลื่อนส่งมอบ | บันทึกเป็น backlog หลัง Phase 10; schema เผื่อไว้แล้ว (`status`, `reference_doc_no`) |

## Open Decisions (ใช้ค่าเริ่มต้นไปก่อน — เปลี่ยนได้)

| # | เรื่อง | ค่าเริ่มต้นที่ใช้ใน Phase 2 | ผลกระทบถ้าเปลี่ยน |
|---|---|---|---|
| 1 | Costing | ~~Moving Average ต่อ Slot~~ → V3 ตัดราคา/ต้นทุน/มูลค่าทั้งหมด (migration 0019) | ไม่มีข้อมูลการเงินในระบบ |
| 2 | Employee self-service | เปิด (`stock.out.self`, `stock.employee_self_service = true`) | ปิดได้ด้วย setting/role โดยไม่แก้ schema |
| 3 | Lot / วันหมดอายุ | ไม่มี | เพิ่ม `lot_no`, `expiry_date` ใน balance key (migration ใหม่) |
| 4 | ฐานข้อมูล | PostgreSQL ใดก็ได้ (Supabase Postgres หรือแยก) — ใช้ `DATABASE_URL` + `DATABASE_SSL` | ไม่มี |
| 5 | ปีที่แสดงผล | พ.ศ. (`locale.calendar = BE`) | เปลี่ยนใน settings |
