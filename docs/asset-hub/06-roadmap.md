# 06 — Roadmap (Phase 3–8) และงานที่ออกแบบไว้แล้ว

## 1. สถานะแต่ละ Phase

| Phase | ขอบเขตตาม spec | สถานะ |
|---|---|---|
| 1 Requirement & Architecture | Requirements, Architecture, ERD, Workflow, Permission Matrix, API Structure | ✅ เอกสารชุดนี้ (ตรวจกับ code/DB จริง) |
| 2 Foundation | Project structure, DB, Auth, RBAC, Master Data, Layout & Navigation | ✅ รอบนี้: RBAC catalogue + custom role, repair_enabled + item type ใหม่, Audit Log, Settings, ห้ามลบประวัติ (0024), branding |
| 3 Inventory | Warehouse, Location, Product, **Lot**, Receiving, Issue, Return, Transfer, Adjustment, Count, Balance | 🟡 ทุกอย่างมีแล้ว **ยกเว้น Lot** (ออกแบบ + dry run แล้ว ดูข้อ 2) |
| 4 Asset | Registry, Serial, Assignment, Movement, QR, Warranty | 🟡 มีครบ; เหลือ **ปรับสถานะให้ตรง spec** (ข้อ 3) และ `assets.lot_id` |
| 5 Repair | Request, Technician, Workflow, History, **Spare Parts** | 🟡 เหลือ **ตัดสต็อกอะไหล่จริงตาม Lot** (กฎข้อ 12) และสถานะตาม spec |
| 6 Dashboard & Reports | KPI, Analytics, Reports, Excel/CSV/PDF | 🟡 มี Excel/PDF; **ยังไม่มี CSV**; filter ตาม Lot หลัง Phase 3 |
| 7 QA & Security | Unit, Integration, API, E2E, Permission, Stock, Security, Performance | 🟡 มี test ทุกชั้นแล้ว; ยังไม่มี load test 20–50 ผู้ใช้ และ security scan รอบ ASSET HUB |
| 8 Production Deployment | Cloud, Env, Deploy DB/Backend/Frontend | ❌ ยังไม่ deploy (มีคู่มือเดิม `docs/13-deploy-vercel.md` แต่ยังไม่ได้ทำ/ทดสอบในรอบนี้) |

## 2. Lot (Phase 3): ออกแบบและผล dry run

### การออกแบบ
- `lots`: 1 แถวต่อบรรทัดรับเข้าที่ POSTED (`kind = RECEIPT`, `receipt_item_id UNIQUE`), เลข lot = `<เลขที่ใบรับ>-<บรรทัด 3 หลัก>`;
  สต็อกที่ย้อนไปหาใบรับไม่ได้ (โอน, คืน, ปรับยอด, ข้อมูลตั้งต้น) อยู่ใน lot `OPENING-<คลัง>` ต่อ (สินค้า, คลัง)
- `lot_balances (lot_id, location_id)`: ยอดต่อ lot ต่อช่องเก็บ, `quantity >= 0`; ผลรวมต้องเท่ากับ `stock_balances` เสมอ
- `stock_ledger.lot_id`, `stock_transaction_items.lot_id`: ใส่เฉพาะรายการใหม่; **ประวัติเดิมไม่ถูกแก้** (ledger immutable, กฎข้อ 18)
- `assets.lot_id`: ครุภัณฑ์อ้างอิง lot ของบรรทัดที่รับเข้า (กฎข้อ 9)
- Phase 3 จะให้ stock engine เลือก lot (FIFO ตามวันที่รับ หรือผู้ใช้เลือก) และอัปเดต `lot_balances` ใน transaction เดียวกับ ledger โดยมี trigger ตรวจว่าผลรวมตรงกัน

### ผล dry run (รันจริง, rollback ทั้งหมด)
สคริปต์: [`lot-design-dryrun.sql`](lot-design-dryrun.sql) บนสำเนาฐานข้อมูล E2E (`createdb -T iams_e2e`)

| รอบ | ผล |
|---|---|
| ข้อมูลปกติ | lot RECEIPT 54 รายการ, `lot_balances` 51 แถว, ยอดรวม lot 2036 = ยอดคงเหลือ 2036, ครุภัณฑ์ได้ lot 31/31, ไม่มีแถวใน ledger ถูกแก้, Down ลบได้สะอาด |
| บังคับให้มีสต็อกที่ไม่มีใบรับ | lot RECEIPT 53 + OPENING 1 (40 หน่วย), ยอดรวมยังตรง 2036 = 2036 |

ข้อจำกัดที่ต้องตัดสินใจใน Phase 3: การแบ่งยอดคงเหลือเดิมเข้า lot ใช้สมมติฐาน FIFO (ที่เหลือคือใบรับล่าสุดที่เข้าช่องนั้น)
ไม่ใช่ข้อมูลจริงของ lot ในอดีต ซึ่งระบบเดิมไม่เคยเก็บ

## 3. ปรับสถานะให้ตรง spec (Phase 4 / 5)

| ครุภัณฑ์ (spec) | ปัจจุบัน | แผน |
|---|---|---|
| Available | `IN_STOCK` | เปลี่ยนชื่อที่แสดง หรือ enum |
| In Use | `ASSIGNED` | เช่นเดียวกัน |
| Waiting for Repair | `REPAIR_REQUESTED` | |
| Under Repair | `UNDER_REPAIR` (+ `WAITING_PARTS`) | |
| Damaged | ใช้ `asset_condition = DAMAGED / BROKEN` | ตัดสินใจ: เป็นสถานะ หรือคงเป็นสภาพ |
| Retired / Disposed | `RETIRED` / `DISPOSED` | ตรงแล้ว |

| งานซ่อม (spec) | ปัจจุบัน |
|---|---|
| New | `REPAIR_REQUESTED` |
| Received | `RECEIVED` |
| Diagnosing | — (ต้องเพิ่ม) |
| In Progress | `UNDER_REPAIR` |
| Waiting Parts | `WAITING_PARTS` |
| Completed / Unrepairable | `COMPLETED` + `repair_outcome` REPAIRED / NOT_REPAIRED |
| Closed | `CLOSED` (+ `CANCELLED` ที่ spec ไม่ได้ระบุ) |

ผลกระทบ: เปลี่ยน enum + trigger state machine (`fn_asset_status_transition`, repair rules) + รายงาน + UI + test;
ทำพร้อม Phase 4/5 เพื่อทดสอบ workflow เต็มในคราวเดียว

## 4. งานค้างจาก Phase 2

- ประวัติการเข้าสู่ระบบทุกครั้ง: ตอนนี้มีแค่ `last_login_at`; ต้องเลือกว่าจะดึงจาก Supabase Auth audit หรือบันทึกเองตอน `GET /auth/me`
- Package name `@iams/*` และ `__IAMS_CONFIG__` ใน frontend ยังเป็นชื่อเดิม (ภายใน ไม่แสดงต่อผู้ใช้) และเอกสารเดิม `docs/01–13` ยังใช้ชื่อ IAMS
