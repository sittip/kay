# 01 — Requirements Traceability (ASSET HUB ↔ ระบบปัจจุบัน)

สถานะ: ✅ มีและมี test, 🟡 มีบางส่วน, ❌ ยังไม่มี (ระบุ Phase ที่จะทำ)
ตรวจกับ code และฐานข้อมูลจริงหลัง migration 0025 (ไม่ได้อ้างจากเอกสารเดิม)

## 1. Business Rules 20 ข้อ (spec หัวข้อ 13)

| # | กฎ | สถานะ | จุดบังคับใช้ (DB / API) | หลักฐานการทดสอบ |
|---|---|---|---|---|
| 1 | ห้ามเบิกเกินคงเหลือ | ✅ | trigger `fn_ledger_apply` (HINT `INSUFFICIENT_STOCK`) + ตรวจล่วงหน้าใน `stock-engine.service.ts` คืนรายการที่ขาด | `stock.int-spec` "refuses over-issue with the shortages and writes nothing"; E2E `stock.spec` over-issue |
| 2 | ห้าม Stock ติดลบ | ✅ | `stock_balances.chk_balance_non_negative` + row lock `FOR UPDATE` ใน trigger | `stock.int-spec` "50 concurrent issues … without ever going negative"; `database-service.int-spec` |
| 3 | Asset Code ห้ามซ้ำ | ✅ | `assets.asset_code citext UNIQUE` (ออกเลขจาก `document_sequences`) | `asset-hub-foundation.int-spec` "refuses a duplicate asset code, whatever its letter case" |
| 4 | Serial ห้ามซ้ำ | ✅ | `uq_asset_product_serial` (partial: ไม่นับที่ void แล้ว) + `uq_tx_items_serial_in_tx` | `stock.int-spec` "refuses duplicate serials" |
| 5 | สินค้าต้องระบุ Tracking Mode | ✅ | `products.tracking_type NOT NULL` | `products.int-spec` |
| 6 | Serialized ติดตามรายชิ้น | ✅ | `chk_tx_item_serial_qty` (qty = 1 ต่อบรรทัด), 1 แถวใน `assets` ต่อชิ้น, `chk_products_asset_serialized` | `stock.int-spec` serialized receipt |
| 7 | Quantity ติดตามตามจำนวน | ✅ | `stock_balances` ต่อ (product, location), `units.allow_decimal` | `stock.int-spec` |
| 8 | สินค้าหนึ่งรายการมีหลาย Lot | ✅ Phase 3 | migration `0025`: `lots` (`uq_lots_product_lot_no`), `lot_balances`; รับเข้า 1 บรรทัด = 1 Lot; เบิก/โอน/ปรับลด ตัด FIFO หรือ Lot ที่เลือก; trigger `fn_ledger_lot_apply` + `fn_ledger_lot_reconcile` (ยอด Lot = ยอดคงเหลือเสมอ); ห้ามลบ Lot / แก้เลข Lot และจำนวน | `lots.int-spec` (8 tests), `checkIntegrity.lotMismatches` หลังทุก test ของ stock/assets/repairs/reports; E2E `lots.spec` |
| 9 | Asset อ้างอิง Product และ Lot | ✅ | `assets.product_id`, `assets.lot_id` (ใส่ตอนรับเข้า; trigger ห้าม ledger ของครุภัณฑ์ใช้ Lot อื่น `LOT_ASSET_MISMATCH`) | `lots.int-spec` "a serialized receipt puts its items in the lot"; ข้อมูล seed: 0 ครุภัณฑ์ที่ไม่มี Lot |
| 10 | โอนคลังบันทึกต้นทางและปลายทาง | ✅ | `chk_tx_transfer_target`, ledger OUT + IN คู่กันใน transaction เดียว | `schema-verification.sql` "transfer moved the quantity atomically"; `stock-movements.int-spec` |
| 11 | ปรับยอดต้องระบุเหตุผล | ✅ | `stock_adjustments.chk_adj_reason_code`, `chk_adj_reason_text` (≥ 3 ตัวอักษร) | `assets.int-spec` adjustment; E2E `movements.spec` |
| 12 | เบิกอะไหล่ซ่อมต้องตัดสต็อกจริง | ✅ Phase 5 | `POST /repairs/{id}/parts` สร้างเอกสาร STOCK_OUT ผ่าน stock engine (`stock_transactions.repair_id`, Lot FIFO หรือเลือก Lot, ไม่ติดลบ) ใน transaction เดียว; `POST /repairs/{id}/parts/return` คืนส่วนที่ไม่ใช้ (RETURN กลับ Lot เดิม); DB: `chk_tx_repair_type`, trigger `trg_tx_repair_parts_guard` (เบิกได้เฉพาะงานที่ RECEIVED/DIAGNOSING/UNDER_REPAIR/WAITING_PARTS); `repair_log_parts` เดิมเป็นประวัติอ่านอย่างเดียว; ช่างที่ได้รับมอบหมายเบิก/คืนเองด้วย `repair.parts.issue` (migration 0030); อะไหล่ SERIALIZED เบิกเป็นรายชิ้น → `RETIRED` / `USED_IN_REPAIR` (migration 0031, ทางเลือก A) | `repairs.int-spec.ts` (diagnosis and spare parts, serialized spare parts), E2E `assets.spec.ts`, `asset-hub.spec.ts` |
| 13 | งานซ่อมอ้างอิงอุปกรณ์ที่เปิด Repair | ✅ | `products.repair_enabled` + `chk_products_repair_enabled` (Serialized + IT/Electronic เท่านั้น) | `asset-hub-foundation.int-spec` |
| 14 | ห้ามแจ้งซ่อมสินค้าที่ไม่รองรับ | ✅ | API: `REPAIR_NOT_ENABLED` (422); DB: trigger `trg_repair_request_product_enabled` | `asset-hub-foundation.int-spec` (API 422 และ insert ตรงที่ DB ถูกปฏิเสธ) |
| 15 | Asset มีผู้ครอบครองปัจจุบันคนเดียว | ✅ | `assets.current_holder_id` (คอลัมน์เดียว) + `uq_asset_open_assignment` (assignment ที่ยังไม่คืนได้ 1 แถว) + `chk_asset_holder_status` | `stock-movements.int-spec` return asset; `repairs.int-spec` |
| 16 | เปลี่ยนข้อมูลสำคัญต้องมี Audit Log | ✅ | `audit_logs` (immutable: `trg_audit_immutable`), เขียนใน transaction เดียวกับการเปลี่ยนแปลง | `asset-hub-foundation.int-spec` ROLE.* / SETTING.UPDATE; E2E `asset-hub.spec` |
| 17 | หลายตารางต้องใช้ DB Transaction | ✅ | `DatabaseService.transaction()` (retry deadlock), stock engine ทำทุกอย่างใน transaction เดียว | `stock-movements.int-spec` "is atomic: a failure … leaves nothing changed"; `database-service.int-spec` rollback |
| 18 | ห้ามลบประวัติ รับ/เบิก/คืน/โอน/ซ่อม | ✅ | `trg_ledger_immutable`, `trg_ledger_no_truncate`, `trg_tx_guard_posted`, `trg_tx_item_guard_posted`, `trg_asset_history_immutable`, `trg_audit_immutable`; **migration 0024** (รอบนี้): ห้าม DELETE / TRUNCATE `repair_requests`, `repair_logs`, `repair_log_parts`, `repair_status_history`, `asset_assignments`, `stock_adjustments`, `stock_counts` ซึ่งก่อนหน้านี้ยังลบได้ด้วย SQL ตรง | `schema-verification.sql` "update/delete ledger", "edit posted head/line"; `asset-hub-foundation.int-spec` "history cannot be deleted" ×2 |
| 19 | ผิดพลาดใช้ Reverse / Adjustment | ✅ | `POST /stock-transactions/{id}/reverse` (ครั้งเดียว, ต้องมีเหตุผล: `chk_tx_reversal_reason`), `POST /adjustments` | `stock-movements.int-spec` reversal ×3 |
| 20 | กันกดซ้ำ / ส่ง request ซ้ำ | ✅ | header `Idempotency-Key` (`stock_transactions.idempotency_key UNIQUE` + `request_hash`), ETag/If-Match สำหรับการแก้ไข | `stock.int-spec` "replays a repeated request and refuses a reused key …" |

สรุป: ✅ 17 ข้อ, 🟡 1 ข้อ (9), ❌ 2 ข้อ (8, 12) ซึ่งอยู่ใน Phase 3 และ 5 ตามลำดับ

## 2. Requirement อื่นที่ต่างจากระบบปัจจุบัน

| Requirement | สถานะ | หมายเหตุ / แผน |
|---|---|---|
| Role 5 แบบ + เพิ่ม Role ในอนาคตได้ | ✅ | 7 system role + custom role (Phase 2 รอบนี้) ดู 04 |
| ตรวจสิทธิ์ทั้ง Frontend และ Backend | ✅ | `PermissionsGuard` + warehouse scope ฝั่ง API; `RequirePermission` route + เมนูฝั่ง UI; E2E ทดสอบ role |
| ปิดใช้งานบัญชี | ✅ | `users.is_active` |
| บันทึกประวัติการเข้าสู่ระบบ | ✅ | ทุกการเข้าสู่ระบบ (1 Supabase session) → `auth_sessions` (migration `0029`, แก้/ลบไม่ได้) + audit `AUTH.SIGN_IN` (วิธีเข้าสู่ระบบ, เวลา, IP, อุปกรณ์) เมื่อแอปโหลดโปรไฟล์ครั้งแรก; หน้าจอ: Audit Log → แท็บ "ประวัติการเข้าสู่ระบบ", ลิงก์จากหน้าผู้ใช้; test `sign-in-history.int-spec` (5), E2E `asset-hub.spec`. การเข้าสู่ระบบที่**ไม่สำเร็จ**เกิดที่ Supabase Auth จึงดูได้ที่ Supabase Auth logs เท่านั้น |
| `user_roles` (หลาย role) | ❌ ตัดสินใจไม่ทำ (D4) | 1 role ต่อผู้ใช้ |
| สถานะครุภัณฑ์ Available / In Use / Under Repair / Waiting for Repair / Damaged / Retired / Disposed | ✅ Phase 4 | ทางเลือก A: คงรหัส enum เดิม แสดงชื่อตาม spec — `IN_STOCK`=พร้อมใช้งาน, `ASSIGNED`=ใช้งานอยู่, `REPAIR_REQUESTED`=รอซ่อม, `UNDER_REPAIR`=กำลังซ่อม (`WAITING_PARTS`=กำลังซ่อม · รออะไหล่), `DAMAGED`=ชำรุด (ใหม่, migration 0026), `RETIRED`=ปลดระวาง, `DISPOSED`=จำหน่าย, `REPAIRED`=ซ่อมเสร็จ รอส่งคืน; test: `assets.int-spec.ts`, `repairs.int-spec.ts`, `stock-movements.int-spec.ts`, E2E `assets.spec.ts` |
| สถานะงานซ่อม New → Received → Diagnosing → In Progress → Waiting Parts → Completed / Unrepairable → Closed | ✅ Phase 5 | ทางเลือก A (เหมือน Phase 4): คงรหัสเดิม เพิ่มสถานะจริง `DIAGNOSING`, `UNREPAIRABLE` (migration 0027) — `REPAIR_REQUESTED`=ใหม่ (New), `RECEIVED`=รับเรื่องแล้ว, `DIAGNOSING`=กำลังตรวจสอบ, `UNDER_REPAIR`=กำลังดำเนินการ (In Progress), `WAITING_PARTS`=รออะไหล่, `COMPLETED`=ซ่อมเสร็จ, `UNREPAIRABLE`=ซ่อมไม่ได้, `CLOSED`=ปิดงาน (+ `CANCELLED` นอก spec); complete ด้วย outcome NOT_REPAIRED → `UNREPAIRABLE`; ขั้น Diagnosing เป็นทางเลือก (RECEIVED → start ยังได้); test: `repair-rules.spec.ts`, `repairs.int-spec.ts`, `migrations.int-spec.ts` |
| อะไหล่ซ่อม: เลือกจาก Inventory + Lot, ตัดสต็อก, คืนส่วนที่ไม่ใช้ | ✅ Phase 5 | ดูกฎข้อ 12; หน้ารายละเอียดงานซ่อมมีการ์ด "อะไหล่ที่เบิกใช้" (เบิก / คืน / ใช้จริง, ลิงก์เอกสารและ Lot); Technician "เบิกใช้อะไหล่ตามสิทธิ์": `repair.parts.issue` |
| Filter รายงานตาม Lot | ✅ Phase 6 | `lotId` ใน stock-movement, stock-in, stock-out, assets, stock-by-lot, repair-parts (+ คอลัมน์ Lot); ตัวกรอง Lot ในหน้ารายงาน | `reports-asset-hub.int-spec`; E2E `reports.spec` |
| ไม่เก็บราคา/ต้นทุน | ✅ | `financial-guard` test ทั้ง API และ UI; คอลัมน์ราคาเดิมถูกลบแล้ว |
| เบิกจ่ายไม่มีขั้นอนุมัติ | ✅ | เอกสาร POSTED ในคำสั่งเดียว |
| QR Code ต้องผ่านการตรวจสิทธิ์ก่อนดูข้อมูล | ✅ | QR = `AST:<code>` เปิดหน้า `/assets/...` ซึ่งต้อง login |

## 3. การจับคู่ชื่อตาราง (spec → ตารางจริง)

| ตารางใน spec | ตารางจริง | หมายเหตุ |
|---|---|---|
| warehouses, storage_locations | `warehouses`, `warehouse_locations` | 4 ระดับ ZONE / RACK / SHELF / SLOT |
| products, product_categories, units, suppliers | `products`, `categories`, `units`, `suppliers` | |
| lots | `lots`, `lot_balances` | Phase 3 (migration 0025); Lot ที่ตัดจ่ายอยู่ใน `stock_ledger.lot_id` |
| stock_transactions, stock_transaction_items | `stock_transactions`, `stock_transaction_items` | ประเภท STOCK_IN / OUT / TRANSFER / RETURN / ADJUSTMENT / COUNT_ADJUSTMENT / REVERSAL |
| stock_balances | `stock_balances` | อัปเดตโดย trigger จาก `stock_ledger` เท่านั้น |
| stock_movements | `stock_ledger` | append-only |
| stock_adjustments, stock_counts, stock_count_items | ชื่อเดียวกัน | |
| assets, asset_assignments | ชื่อเดียวกัน | |
| asset_movements | `asset_history` | append-only |
| repair_requests, repair_logs, repair_status_history | ชื่อเดียวกัน | |
| repair_assignments | `repair_requests.assigned_technician_id` + `repair_status_history` | การมอบหมายซ้ำเก็บในประวัติ |
| repair_parts | `repair_log_parts` | ยังไม่ตัดสต็อก (กฎข้อ 12) |
| repair_attachments | `attachments` (polymorphic `entity_type` / `entity_id`) | |
| users, roles, permissions, role_permissions | ชื่อเดียวกัน | permissions / role_permissions เพิ่มใน 0022 |
| user_roles | — | D4 |
| attachments, notifications, audit_logs, system_settings | ชื่อเดียวกัน | |
| (เพิ่มเติม) departments, user_warehouse_access, document_sequences, report_jobs | | ใช้กับสิทธิ์ระดับคลัง เลขที่เอกสาร และงานรายงาน |
