# 06 — Roadmap (Phase 3–8) และงานที่ออกแบบไว้แล้ว

## 1. สถานะแต่ละ Phase

| Phase | ขอบเขตตาม spec | สถานะ |
|---|---|---|
| 1 Requirement & Architecture | Requirements, Architecture, ERD, Workflow, Permission Matrix, API Structure | ✅ เอกสารชุดนี้ (ตรวจกับ code/DB จริง) |
| 2 Foundation | Project structure, DB, Auth, RBAC, Master Data, Layout & Navigation | ✅ รอบนี้: RBAC catalogue + custom role, repair_enabled + item type ใหม่, Audit Log, Settings, ห้ามลบประวัติ (0024), branding |
| 3 Inventory | Warehouse, Location, Product, **Lot**, Receiving, Issue, Return, Transfer, Adjustment, Count, Balance | ✅ Lot ทำแล้ว (migration 0025, API, หน้าจอ, test) ดูข้อ 2 |
| 4 Asset | Registry, Serial, Assignment, Movement, QR, Warranty | 🟡 มีครบ (รวม `assets.lot_id`); เหลือ **ปรับสถานะให้ตรง spec** (ข้อ 3) |
| 5 Repair | Request, Technician, Workflow, History, **Spare Parts** | 🟡 เหลือ **ตัดสต็อกอะไหล่จริงตาม Lot** (กฎข้อ 12) และสถานะตาม spec |
| 6 Dashboard & Reports | KPI, Analytics, Reports, Excel/CSV/PDF | 🟡 มี Excel/PDF; **ยังไม่มี CSV**; ยังไม่มี filter ตาม Lot ในรายงาน |
| 7 QA & Security | Unit, Integration, API, E2E, Permission, Stock, Security, Performance | 🟡 มี test ทุกชั้นแล้ว; ยังไม่มี load test 20–50 ผู้ใช้ และ security scan รอบ ASSET HUB |
| 8 Production Deployment | Cloud, Env, Deploy DB/Backend/Frontend | ❌ ยังไม่ deploy (มีคู่มือเดิม `docs/13-deploy-vercel.md` แต่ยังไม่ได้ทำ/ทดสอบในรอบนี้) |

## 2. Lot (Phase 3): ทำแล้ว

### สิ่งที่สร้างจริง (migration `0025_lots`)
- `lots`: `kind = RECEIPT` 1 Lot ต่อบรรทัดรับเข้า (เลข Lot กำหนดเองได้ ไม่ซ้ำต่อสินค้า, ค่าเริ่มต้น `<เลขที่ใบรับ>-<บรรทัด 3 หลัก>`), เก็บ supplier, วันที่/จำนวนรับเข้า, ยี่ห้อ, รุ่น, สเปก, ประกัน, หมายเหตุ;
  `kind = OPENING` (`OPENING-<คลัง>`) ต่อ (สินค้า, คลัง) สำหรับสต็อกที่ย้อนไปหาใบรับไม่ได้ และของที่เพิ่มจากการปรับยอด
- `lot_balances (lot_id, location_id)`: `quantity >= 0`; เขียนได้เฉพาะจาก trigger ของ ledger (`fn_lot_balance_guard`), TRUNCATE ไม่ได้
- `stock_ledger.lot_id`: ทุกแถวใหม่ต้องมี (`chk_ledger_lot_required NOT VALID`); **ประวัติเดิมไม่ถูกแก้**
- `assets.lot_id`: ครุภัณฑ์อ้างอิง Lot ที่รับเข้า (กฎข้อ 9)
- ห้ามลบ Lot (`HISTORY_IMMUTABLE`), ห้ามแก้ สินค้า/คลัง/เลข Lot/ประเภท/ใบรับ/วันที่และจำนวนรับ (`LOT_IMMUTABLE`); แก้ได้เฉพาะยี่ห้อ รุ่น สเปก ประกัน หมายเหตุ ผ่าน `PATCH /lots/{id}` (audit `LOT.UPDATE`)

### กฎการเลือก Lot ของ stock engine
| เอกสาร | Lot |
|---|---|
| รับเข้า | สร้าง Lot ใหม่ต่อบรรทัด |
| เบิก / โอน / ปรับลด | Lot ของครุภัณฑ์ (Serialized) หรือ Lot ที่ผู้ใช้เลือก ไม่เลือก = FIFO (OPENING ก่อน แล้วตามวันที่รับ) แยกบรรทัดเมื่อใช้หลาย Lot |
| โอน (ปลายทาง) | Lot เดิม |
| รับคืน / ยกเลิกเอกสาร | Lot ของบรรทัดต้นทางที่อ้างอิง |
| ปรับเพิ่ม / ตรวจนับเกิน | Lot OPENING ของคลัง |

### Backfill ข้อมูลเดิม (ผลจริงบนฐาน E2E ก่อนแก้ seed)
- 1 Lot RECEIPT ต่อ (ใบรับ, สินค้า) = 39 Lot; ยอด Lot 2038 = ยอดคงเหลือ 2038; ครุภัณฑ์ไม่มี Lot 0/32
- ยอดคงเหลือเดิมแบ่งเข้า Lot ด้วยสมมติฐาน FIFO (ที่เหลือในช่องคือใบรับล่าสุดที่เข้าช่องนั้น) ส่วนที่เกินเข้า OPENING —
  เป็นการประมาณ ไม่ใช่ข้อมูลจริงในอดีต ซึ่งระบบเดิมไม่เคยเก็บ
- seed ข้อมูลตัวอย่างสร้าง Lot RECEIPT ต่อบรรทัดเหมือน engine: 37 Lot, 0 OPENING, ยอด 2036 = 2036

### ยังไม่ทำ
- Filter / คอลัมน์ Lot ในหน้ารายงานและ export (Phase 6)
- วันหมดอายุ (expiry) — spec ไม่ได้กำหนด จึงไม่ได้เพิ่ม

## 3. ปรับสถานะให้ตรง spec (Phase 4 ✅ ครุภัณฑ์ / Phase 5 ✅ งานซ่อม)

ครุภัณฑ์ — ทำแล้วใน Phase 4 ตามทางเลือก A (คงรหัส enum เดิม ไม่ breaking API, เปลี่ยนชื่อที่แสดง, เพิ่ม `DAMAGED`):

| ครุภัณฑ์ (spec) | enum | ชื่อที่แสดง |
|---|---|---|
| Available | `IN_STOCK` | พร้อมใช้งาน |
| In Use | `ASSIGNED` | ใช้งานอยู่ |
| Waiting for Repair | `REPAIR_REQUESTED` | รอซ่อม |
| Under Repair | `UNDER_REPAIR`, `WAITING_PARTS` | กำลังซ่อม / กำลังซ่อม · รออะไหล่ |
| Damaged | `DAMAGED` (migration 0026) | ชำรุด — รับคืน/แก้สภาพเป็นชำรุด/เสีย บนชั้นวาง, เบิกไม่ได้ |
| Retired / Disposed | `RETIRED` / `DISPOSED` | ปลดระวาง / จำหน่าย |
| (นอก spec) | `REPAIRED` | ซ่อมเสร็จ รอส่งคืน |

งานซ่อม — ทำแล้วใน Phase 5 ด้วยทางเลือก A เดียวกัน (migration 0027):

| งานซ่อม (spec) | enum | ชื่อที่แสดง |
|---|---|---|
| New | `REPAIR_REQUESTED` | ใหม่ |
| Received | `RECEIVED` | รับเรื่องแล้ว |
| Diagnosing | `DIAGNOSING` (ใหม่) | กำลังตรวจสอบ — ขั้นที่เลือกได้ |
| In Progress | `UNDER_REPAIR` | กำลังดำเนินการ |
| Waiting Parts | `WAITING_PARTS` | รออะไหล่ |
| Completed | `COMPLETED` (outcome REPAIRED) | ซ่อมเสร็จ |
| Unrepairable | `UNREPAIRABLE` (ใหม่; ข้อมูลเดิม COMPLETED + NOT_REPAIRED ถูกย้าย พร้อม audit `REPAIR.STATUS_MIGRATED`) | ซ่อมไม่ได้ |
| Closed | `CLOSED` (+ `CANCELLED` นอก spec) | ปิดงาน |

อะไหล่ซ่อม (กฎข้อ 12) — ทำแล้วใน Phase 5: เบิกผ่าน stock engine (STOCK_OUT ผูก `repair_id`, Lot FIFO/เลือก), คืนส่วนที่ไม่ใช้ (RETURN), แสดงจำนวนใช้จริง

ข้อจำกัดของ Phase 5:
- ช่าง (TECHNICIAN) ไม่มีสิทธิ์ `stock.out.create` / `stock.return.create` ตาม permission matrix เดิม จึงเบิก/คืนอะไหล่เองไม่ได้ — เจ้าหน้าที่คลังเบิกให้ (เอกสารออกในนามช่าง) หรือ Super Admin สร้าง custom role ที่รวมสิทธิ์ทั้งสองชุด
- เบิกอะไหล่ได้เฉพาะสินค้าแบบนับจำนวน (QUANTITY); อะไหล่ที่เป็นครุภัณฑ์รายชิ้น (SERIALIZED) ยังไม่รองรับ
- ยกเลิกเอกสารเบิกอะไหล่ใช้ reversal ปกติ (`/stock-transactions/{id}/reverse`); จำนวน "ใช้จริง" ของเอกสารที่ยกเลิก = 0
- รายงานยังไม่มีรายงานสรุปการใช้อะไหล่ต่องานซ่อม (ดูได้จากหน้างานซ่อมและเอกสารคลัง)

ข้อจำกัดที่ยังเหลือจาก Phase 4:
- การนับสต็อก (stock count) ยังไม่บันทึกสภาพของครุภัณฑ์ที่นับ: ของที่ "พบ" กลับเข้าชั้นวางด้วยสภาพเดิม (ชำรุดถ้าสภาพเดิมชำรุด/เสีย) ต้องแก้สภาพภายหลังที่หน้าครุภัณฑ์
- ยกเลิกเอกสารรับคืน (reversal) ของครุภัณฑ์ที่คืนมาเป็น "ชำรุด" ไม่ได้ (`ASSET_MOVED`) เพราะ `DAMAGED → ASSIGNED` ไม่อยู่ใน state machine — ต้องตรวจสอบและแก้สภาพเป็นใช้งานได้ก่อน

## 4. งานค้างจาก Phase 2

- ประวัติการเข้าสู่ระบบทุกครั้ง: ตอนนี้มีแค่ `last_login_at`; ต้องเลือกว่าจะดึงจาก Supabase Auth audit หรือบันทึกเองตอน `GET /auth/me`
- Package name `@iams/*` และ `__IAMS_CONFIG__` ใน frontend ยังเป็นชื่อเดิม (ภายใน ไม่แสดงต่อผู้ใช้) และเอกสารเดิม `docs/01–13` ยังใช้ชื่อ IAMS
