# 06 — Roadmap (Phase 3–8) และงานที่ออกแบบไว้แล้ว

## 1. สถานะแต่ละ Phase

| Phase | ขอบเขตตาม spec | สถานะ |
|---|---|---|
| 1 Requirement & Architecture | Requirements, Architecture, ERD, Workflow, Permission Matrix, API Structure | ✅ เอกสารชุดนี้ (ตรวจกับ code/DB จริง) |
| 2 Foundation | Project structure, DB, Auth, RBAC, Master Data, Layout & Navigation | ✅ รอบนี้: RBAC catalogue + custom role, repair_enabled + item type ใหม่, Audit Log, Settings, ห้ามลบประวัติ (0024), branding |
| 3 Inventory | Warehouse, Location, Product, **Lot**, Receiving, Issue, Return, Transfer, Adjustment, Count, Balance | ✅ Lot ทำแล้ว (migration 0025, API, หน้าจอ, test) ดูข้อ 2 |
| 4 Asset | Registry, Serial, Assignment, Movement, QR, Warranty | ✅ สถานะตาม spec (ข้อ 3) |
| 5 Repair | Request, Technician, Workflow, History, **Spare Parts** | ✅ อะไหล่ตัดสต็อกจริงตาม Lot + สถานะตาม spec (ข้อ 3) |
| 6 Dashboard & Reports | KPI, Analytics, Reports, Excel/CSV/PDF | ✅ CSV, พิมพ์, filter Lot, รายงานใหม่ 5 รายการ (รวม 32), analytics ที่ขาด ดูข้อ 5 |
| 7 QA & Security | Unit, Integration, API, E2E, Permission, Stock, Security, Performance | ✅ permission matrix ทุก route × role, k6 `office` 20/50 ผู้ใช้ (พบ+แก้ 429 หลัง NAT), npm audit + gitleaks ดู [07-qa-security.md](07-qa-security.md) (หมายเหตุ: k6 `race` มีมาตั้งแต่ก่อน ASSET HUB — ข้อความเดิมว่า "ยังไม่มี load test" ไม่ถูกต้อง) |
| 8 Production Deployment | Cloud, Env, Deploy DB/Backend/Frontend | 🟡 ซ้อม deploy ครบ (ติดตั้งใหม่ + อัปเกรดจาก 2.0.0 ผ่าน `vercel-build` และ serverless handler จริง, smoke, CSP) ดู [08-deployment.md](08-deployment.md); **ยังไม่ได้ deploy ขึ้น cloud** รอ Supabase project + อนุมัติสร้างโปรเจกต์ Vercel |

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
- ~~Filter / คอลัมน์ Lot ในหน้ารายงานและ export~~ ✅ Phase 6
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

ข้อจำกัดของ Phase 4–5 (แก้แล้ว — migration `0030`):
- ~~ช่างเบิก/คืนอะไหล่เองไม่ได้~~ ✅ สิทธิ์ `repair.parts.issue` (TECHNICIAN): ช่างที่ได้รับมอบหมายเบิกอะไหล่ของงานนั้นในชื่อตนเอง และคืนได้เฉพาะอะไหล่ที่เบิกในชื่อตน ผ่าน stock engine เดิม ภายใต้สิทธิ์ operate คลัง (seed: ช่างมีสิทธิ์ operate คลัง WH-BKK-IT); ดูตำแหน่ง/Lot ของอะไหล่ได้ (`/inventory/availability`, `/inventory/lot-balances`) แต่ไม่เปิดเอกสารสต็อกหรือยอดคงเหลืออื่น — ช่างที่ถูกเปลี่ยนออกจากงานเบิกต่อไม่ได้ (ตรวจซ้ำใน transaction)
- ~~การนับสต็อกไม่บันทึกสภาพครุภัณฑ์~~ ✅ `stock_count_items.counted_condition`: บันทึกสภาพที่พบได้เมื่อนับว่า "พบ" (1) ทั้งพิมพ์และสแกน; ตอน post ครุภัณฑ์ที่พบกลับเข้าชั้นวางด้วยสภาพนั้น และครุภัณฑ์ที่อยู่ที่เดิมเปลี่ยนสภาพ (พร้อมใช้งาน ↔ ชำรุด) โดยไม่มีเอกสารสต็อก (history `STATUS_CHANGED`/`UPDATED`, `reasonCode: COUNT_CONDITION`; ถ้าถูกย้ายก่อน post → note `ASSET_MOVED`)
- ~~ยกเลิกเอกสารรับคืนของครุภัณฑ์ที่คืนมาเป็น "ชำรุด" ไม่ได้~~ ✅ reversal ของ RETURN อนุญาต `DAMAGED → ASSIGNED` เฉพาะภายใน transaction ของการยกเลิก (setting `iams.return_reversal`; นอกนั้นฐานข้อมูลยังปฏิเสธ) และคืนสภาพก่อนรับคืน (`previousCondition` ใน history ของการรับคืน, ข้อมูลเดิมใช้สภาพตอนเบิก)
- ยกเลิกเอกสารเบิกอะไหล่ใช้ reversal ปกติ; จำนวน "ใช้จริง" ของเอกสารที่ยกเลิก = 0 (เป็นพฤติกรรมที่ถูกต้อง ไม่ใช่ข้อจำกัด)
- ~~รายงานสรุปการใช้อะไหล่~~ ✅ Phase 6 (`repair-parts`)

~~อะไหล่ที่เป็นครุภัณฑ์รายชิ้น (SERIALIZED)~~ ✅ ทางเลือก A (migration `0031`): เบิกโดยเลือกครุภัณฑ์ที่พร้อมใช้งาน (`assetId`) → ครุภัณฑ์ออกจากทะเบียนเป็น `RETIRED` / `retirement_code = USED_IN_REPAIR` (`retirement_note` = เลขใบซ่อม) ไม่มีผู้ถือและ**ไม่ผูกกับครุภัณฑ์ที่ซ่อม**; คืนที่ไม่ได้ใช้ หรือยกเลิกเอกสารเบิก → กลับชั้นวางด้วยสภาพเดิม; ยกเลิกเอกสารคืน → กลับเป็น USED_IN_REPAIR; จำหน่ายครุภัณฑ์ที่ใช้เป็นอะไหล่ไม่ได้ (`ASSET_USED_IN_REPAIR`) และปลดระวางเองด้วยรหัสนี้ไม่ได้ — ไม่มีการติดตามว่าชิ้นส่วนไปอยู่ในเครื่องใด (ทางเลือก B ไม่ได้ทำ)

## 4. งานค้างจาก Phase 2

- ~~ประวัติการเข้าสู่ระบบทุกครั้ง~~ ✅ บันทึกเองตอน `GET /auth/me` (ไม่ผูกกับ schema `auth` ของ Supabase จึงใช้ได้ทั้ง Vercel และ Docker): 1 แถวต่อ `session_id` ของ token, refresh token ไม่นับซ้ำ, token ที่ไม่มี `session_id` ไม่ถูกนับ; การ login ที่ล้มเหลวอยู่ใน Supabase Auth logs
- Package name `@iams/*` และ `__IAMS_CONFIG__` ใน frontend ยังเป็นชื่อเดิม (ภายใน ไม่แสดงต่อผู้ใช้) และเอกสารเดิม `docs/01–13` ยังใช้ชื่อ IAMS

## 5. Dashboard & Reports (Phase 6): ทำแล้ว

| spec §9 / §10 | สิ่งที่ทำ |
|---|---|
| KPI: จำนวน Lot | `lotsInStock` ใน `/dashboard/summary` (Lot ที่มียอด > 0 ในคลังที่เห็น) |
| ยอดคงเหลือตาม Lot | `/dashboard/lot-balances` + รายงาน `stock-by-lot` |
| ทรัพย์สินตามประเภท/หมวดหมู่, ตามแผนก | `/dashboard/asset-breakdown?by=CATEGORY\|DEPARTMENT` + รายงาน `assets-by-department` |
| งานซ่อมตามประเภทอุปกรณ์, อัตราการเสีย | `byCategory` ใน `/dashboard/repairs`: อัตราเสีย = ครุภัณฑ์ที่มีใบแจ้งซ่อม (ไม่นับยกเลิก) ในช่วงเดือนที่เลือก ÷ ครุภัณฑ์ในหมวด (ไม่นับที่ void) × 100 |
| อะไหล่ที่ใช้มากที่สุด | `topParts` ใน `/dashboard/repairs` (ใช้จริง = เบิก − คืน ของเอกสาร POSTED) + รายงาน `repair-parts` |
| รายงานประกันใกล้หมด | `warranty-expiring` (ช่วง = `asset.warranty_alert_days`; `warrantyState=EXPIRED` ดูที่หมดแล้ว) |
| รายงาน Audit Log | `audit-logs` (กลุ่ม SYSTEM, ต้องมี `audit.read`; ไม่จำกัดคลังถ้าไม่เลือกคลัง เหมือนหน้า Audit Log; ไม่ส่งออกค่าเก่า/ใหม่) |
| Export CSV | `format=csv` (ข้อมูลล้วน, UTF-8 BOM, กัน formula injection) |
| Print | หน้ารายงาน: มุมมองพิมพ์ทุกแถว ≤ 1,000 แถว; มากกว่านั้นให้ส่งออก PDF แล้วพิมพ์จากไฟล์ |
| Filter Lot | `lotId` ใน stock-movement, stock-in, stock-out, assets, stock-by-lot, repair-parts |

ข้อจำกัด:
- ~~หน้าจอรายงานยังไม่มีตัวเลือก "สินค้า" และ "พนักงาน"~~ ✅ ตัวเลือกสินค้า (ค้นหา/สแกน, ตัวเดียวกับหน้าเบิก) และพนักงาน (ค้นหาชื่อ/รหัส รวมพนักงานที่พ้นสภาพ, `GET /reports/employees` สิทธิ์ `report.read`) ในทุกรายงานที่รองรับ; ผู้ใช้ที่ดูได้เฉพาะของตัวเอง (`stock.out.self`) ไม่เห็นตัวเลือกพนักงาน
- "แผนก" ของทรัพย์สินคือแผนกของผู้ถือครองปัจจุบัน (ไม่มีแผนกเจ้าของทรัพย์สินแยกต่างหากใน schema)
- อัตราเสียเป็นตัวเลขเชิงสถิติจากข้อมูลในระบบเท่านั้น ไม่ได้ถ่วงตามอายุการใช้งาน

