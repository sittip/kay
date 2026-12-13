# 02 — Complete Database Schema

ไฟล์ DDL ฉบับสมบูรณ์: [`docs/database/schema.sql`](database/schema.sql)
ไฟล์ทดสอบกฎธุรกิจระดับ DB: [`docs/database/schema-verification.sql`](database/schema-verification.sql)

> ตรวจสอบแล้วบน PostgreSQL 16: schema โหลดผ่าน, verification ผ่านทั้ง 20 กรณี,
> และทดสอบ concurrent (เบิก 15 ชิ้นพร้อมกัน 10 session จากยอด 100 → สำเร็จ 6, ถูกปฏิเสธ 4, ยอดคงเหลือ 10, reconciliation = 0 แถว)

## 1. Conventions

| เรื่อง | มาตรฐาน |
|---|---|
| Primary key | `uuid DEFAULT gen_random_uuid()` |
| จำนวน | `NUMERIC(18,4)` |
| รหัส (code, sku, email) | `citext` — unique แบบไม่สนตัวพิมพ์ |
| เวลา | `timestamptz`; เอกสารใช้ `transaction_date date` แยกจาก `posted_at` |
| Soft delete | `is_active` สำหรับ master data; เอกสารที่ POSTED ห้ามลบ |
| Audit columns | `created_at/by`, `updated_at/by` (`updated_at` ใช้ trigger) |
| Naming | `snake_case`, FK = `<entity>_id`, constraint = `chk_/uq_/fk_/idx_` |

## 2. Table Catalogue (29 tables + 3 views, V3-C)

### 2.1 Identity & Organisation

| Table | หน้าที่ | Key constraints |
|---|---|---|
| `roles` | 5 system roles + permissions (jsonb array) | `code` unique, `permissions` ต้องเป็น array |
| `departments` | แผนก (tree ได้), cost center | `code` unique, ห้าม parent ตัวเอง |
| `users` | ผู้ใช้/พนักงาน ผูกกับ Supabase `auth.users` | `auth_user_id`, `email`, `employee_code` unique; login ต้องมี email |
| `user_warehouse_access` *(เพิ่ม)* | สิทธิ์ระดับคลัง view/operate/adjust/custodian | unique `(user_id, warehouse_id)` |

### 2.2 Master Data

| Table | หน้าที่ | Key constraints |
|---|---|---|
| `categories` | หมวดหมู่ (tree) ผูก `item_type` 1 ใน 5 ประเภท | `code` unique |
| `units` | หน่วยนับ, `allow_decimal` (เช่น เมตร) | `code` unique |
| `suppliers` | ผู้ขาย | `code` unique, trigram index ชื่อ |
| `products` | สินค้า: SKU, barcode, หน่วย, tracking type, min/max stock, รูป | `sku` unique, `barcode` unique, `min_stock ≥ 0`, `max ≥ min`, `is_asset ⇒ SERIALIZED` |

### 2.3 Warehouse & Location

| Table | หน้าที่ | Key constraints |
|---|---|---|
| `warehouses` | คลัง + สาขา + ผู้ดูแล (`manager_id`) | `code` unique |
| `warehouse_locations` | Zone/Rack/Shelf/Slot แบบ self-reference + `path` + `qr_code` + capacity | unique `(warehouse_id, full_code)` → **รหัส Slot ไม่ซ้ำภายในคลัง**; unique `(warehouse_id, parent_id, code)`; ZONE เท่านั้นที่ไม่มี parent; trigger ตรวจลำดับชั้นและคลังเดียวกัน; `qr_code` unique |

### 2.4 Stock Core

| Table | หน้าที่ | Key constraints |
|---|---|---|
| `document_sequences` *(เพิ่ม)* | ตัวนับเลขเอกสารต่อ prefix ต่อเดือน | unique `(prefix, period)`; `fn_next_document_no()` atomic ด้วย `INSERT … ON CONFLICT DO UPDATE` |
| `stock_transactions` | หัวเอกสารทุกประเภท (STOCK_IN, STOCK_OUT, TRANSFER, RETURN, ADJUSTMENT, COUNT_ADJUSTMENT, REVERSAL) | `transaction_no` unique, `idempotency_key` unique, `reversal_of_id` unique (ย้อนได้ครั้งเดียว), CHECK ตามประเภท (STOCK_OUT ต้องมีผู้เบิก+วัตถุประสงค์, TRANSFER ต้องมีคลังปลายทาง), trigger ห้ามแก้หลัง POSTED ยกเว้น `POSTED→REVERSED` |
| `stock_transaction_items` | รายการในเอกสาร: product, asset/serial, from/to location, qty, cost, condition, อ้างอิงรายการเบิกเดิม | `quantity > 0`; serial ⇒ qty = 1; `returned_quantity ≤ quantity`; from ≠ to; serial/asset ไม่ซ้ำในเอกสาร; trigger ห้ามแก้หลัง POSTED (ยกเว้น `returned_quantity`) |
| `stock_balances` | ยอดคงเหลือต่อ (product, slot) + avg cost + value | unique `(product_id, location_id)`; **`quantity ≥ 0`**; composite FK `(location_id, warehouse_id)` ป้องกัน slot ผิดคลัง; **เขียนได้จาก ledger trigger เท่านั้น** |
| `stock_ledger` | สมุดรายวันการเคลื่อนไหว (append-only) 1 แถวต่อด้านของรายการ | unique `(transaction_item_id, direction)` → **โพสต์ซ้ำไม่ได้**; `entry_no` identity เรียงลำดับ; trigger ห้าม UPDATE/DELETE/TRUNCATE; trigger `fn_ledger_apply` ล็อก+อัปเดต balance |
| `stock_adjustments` | รายละเอียดการปรับยอด: ก่อน/หลัง/ผลต่าง/เหตุผล | `qty_after ≠ qty_before`; reason_code ใน list; reason ≥ 3 ตัวอักษร |
| `stock_counts` | หัวการตรวจนับ ต่อคลังหรือ subtree ของ location | `count_no` unique; **เปิดนับซ้อนใน scope เดียวกันไม่ได้** (partial unique); POSTED ต้องมีผู้โพสต์ |
| `stock_count_items` | ยอดระบบ (snapshot) vs ยอดนับ + ผลต่าง (generated) | unique ต่อ (count, product, location) หรือ (count, asset) |

### 2.5 Asset

| Table | หน้าที่ | Key constraints |
|---|---|---|
| `assets` | ทรัพย์สินรายชิ้น: asset code, serial, QR, สถานะ (9 สถานะ: V3 + `DAMAGED` จาก 0026), สภาพ, ตำแหน่ง/ผู้ถือ, ประกัน, ปลดระวาง (`retired_at/retirement_code/retirement_note`), จำหน่าย | `asset_code`, `qr_code`, `barcode` unique; unique `(product_id, serial_number)`; CHECK ความสอดคล้องสถานะ (IN_STOCK ⇒ มี location ไม่มี holder สภาพใช้งานได้, DAMAGED ⇒ มี location ไม่มี holder สภาพ DAMAGED/BROKEN, ASSIGNED ⇒ มี holder ไม่มี location, สถานะซ่อม ⇒ location หรือ holder อย่างใดอย่างหนึ่ง, RETIRED/DISPOSED ⇒ ไม่มีทั้งคู่, RETIRED ⇒ มี retirement_code, DISPOSED ⇔ `disposed_at`); trigger: product ต้อง SERIALIZED และสถานะซ่อมต้องตรงกับใบแจ้งซ่อมที่ active |
| `asset_assignments` | การจ่าย/คืนต่อครั้ง ผูกเอกสาร STOCK_OUT/RETURN | **partial unique `(asset_id) WHERE returned_at IS NULL` → 1 asset มีผู้ถือได้คนเดียว** |
| `repair_requests` *(V3-C, แทน `asset_repairs`)* | ใบแจ้งซ่อม `REP-YYYY-######`: ผู้แจ้ง ประเภทปัญหา ความเร่งด่วน กำหนดเสร็จ (SLA) ช่าง ผู้ซ่อมภายนอก/เคลมประกัน ผลซ่อม; ใบเดิมเก็บเลข RPR ใน `legacy_no` | partial unique: ใบที่ active ได้ 1 ใบต่อ asset; CHECK ความสอดคล้องของเวลา/ผู้ทำตามสถานะ |
| `repair_status_history` | ทุกการเปลี่ยนสถานะใบแจ้งซ่อม (append-only) | trigger immutable |
| `repair_logs` / `repair_log_parts` | บันทึกการตรวจ/ซ่อม; `repair_log_parts` เป็นประวัติอะไหล่แบบพิมพ์เอง (ก่อน Phase 5, อ่านอย่างเดียวทาง API) | `quantity > 0` |
| `stock_transactions.repair_id` *(0027)* | เอกสารเบิก/คืนอะไหล่ของงานซ่อม (กฎข้อ 12) | FK `repair_requests`; `chk_tx_repair_type` (STOCK_OUT / RETURN เท่านั้น); trigger `trg_tx_repair_parts_guard`: STOCK_OUT ต้องอ้างงานที่ RECEIVED / DIAGNOSING / UNDER_REPAIR / WAITING_PARTS |
| `notifications` | แจ้งเตือนในระบบต่อผู้ใช้ (ใบแจ้งซ่อมใหม่, มอบหมาย, ซ่อมเสร็จ) | index `(user_id) WHERE read_at IS NULL` |
| `asset_history` | timeline ทุกเหตุการณ์ (append-only) | trigger immutable |

### 2.6 Cross-cutting

| Table | หน้าที่ | Key constraints |
|---|---|---|
| `audit_logs` | ใคร ทำอะไร กับอะไร เมื่อไร ค่าเดิม/ค่าใหม่ IP request_id | append-only trigger |
| `attachments` | ไฟล์แนบ polymorphic → Supabase Storage (+ `tag` BEFORE/AFTER สำหรับใบแจ้งซ่อม) | unique `(bucket, storage_path)`; MIME allowlist; ≤ 20 MB; SHA-256 format |
| `system_settings` | key/value jsonb | `key` unique |

### 2.7 Views

| View | ใช้ทำ |
|---|---|
| `v_stock_reconciliation` | ต้องว่างเสมอ — ยอด balance ≠ ผลรวม ledger (health check + integration test) |
| `v_asset_balance_mismatch` | ต้องว่างเสมอ — balance ของ SERIALIZED ≠ จำนวน asset ที่อยู่ใน slot (asset ที่มี `location_id` — IN_STOCK หรืออยู่ระหว่างซ่อมบนชั้นวาง) |
| `v_product_stock_summary` | ยอดรวมทุกคลัง + สถานะ LOW_STOCK / OUT_OF_STOCK |

## 3. Stock Integrity Design (Business Rules → Mechanism)

| Business Rule | Service layer | Database layer |
|---|---|---|
| ห้าม Stock ติดลบ | ตรวจยอดหลังล็อกแถว, ตอบ `409 INSUFFICIENT_STOCK` | `chk_balance_non_negative` + `fn_ledger_apply` raise |
| ทุกการเคลื่อนไหวสร้าง Ledger | StockEngine เป็นทางเดียวที่โพสต์ | balance เขียนได้จาก ledger trigger เท่านั้น (`fn_balance_guard`) |
| ห้ามแก้ Ledger ที่ POSTED | ไม่มี endpoint แก้ไข | `trg_ledger_immutable` (UPDATE/DELETE/TRUNCATE) |
| ยกเลิกด้วย Reversal | `POST /transactions/:id/reverse` สร้างเอกสารกลับทิศ | `reversal_of_id UNIQUE`, header guard อนุญาตเฉพาะ `POSTED→REVERSED` |
| ป้องกัน Duplicate | `Idempotency-Key` header | `idempotency_key UNIQUE`, `uq_ledger_item_side` |
| Database Transaction | `withTransaction()` ครอบทั้งเอกสาร | ledger trigger อยู่ในธุรกรรมเดียวกัน |
| Row-Level Locking | `SELECT … FOR UPDATE` เรียงลำดับคงที่ | trigger ล็อกแถว balance อีกชั้น |
| Balance = Ledger | job ตรวจทุกคืน + health endpoint | `v_stock_reconciliation` |
| 1 Asset 1 ผู้ถือ | ล็อก asset row + ตรวจสถานะ IN_STOCK | `uq_asset_open_assignment`, `chk_asset_assigned` |
| Transfer atomic | ledger OUT + IN ในธุรกรรมเดียว | composite FK slot/warehouse |
| Decimal | `Decimal.js`, API รับ/ส่ง decimal เป็น string | `NUMERIC` ทั้งหมด |
| Audit Log | `AuditInterceptor` + StockEngine | `audit_logs` append-only |

### Quantity-only ledger (V3, migration 0019)

```
IN       : balance_qty_after = qty เดิม + quantity
OUT      : balance_qty_after = qty เดิม − quantity (ติดลบไม่ได้ → INSUFFICIENT_STOCK)
TRANSFER : OUT ที่ต้นทาง + IN ที่ปลายทาง ในธุรกรรมเดียว
RETURN   : IN ตามจำนวนที่คืน (อ้างบรรทัดเบิกเดิม reference_item_id)
REVERSAL : กลับทิศทุกแถว ledger ของเอกสารเดิมด้วยจำนวนเดิม
```

Migration 0019 ลบคอลัมน์ราคา/ต้นทุน/มูลค่าทั้งหมด (`products.unit_price`, `stock_balances.avg_cost/total_value`,
`stock_ledger.unit_cost/value_change/...`, `stock_transaction_items.unit_cost/total_cost`, `stock_transactions.total_value`,
`stock_count_items.unit_cost`, `assets.purchase_cost/disposal_value`, `asset_repairs.cost`, `departments.cost_center`)
และ setting `stock.costing_method` — **ข้อมูลเดิมถูกทิ้งถาวร** ต้องสำรองฐานข้อมูลก่อน migrate

### Document Numbering

| ประเภท | Prefix | ตัวอย่าง |
|---|---|---|
| STOCK_IN | IN | IN-2026-000001 |
| STOCK_OUT | OUT | OUT-2026-000001 |
| TRANSFER | TRF | TRF-2026-000001 |
| RETURN | RTN | RTN-2026-000001 |
| ADJUSTMENT | ADJ | ADJ-2026-000001 |
| COUNT_ADJUSTMENT | CNA | CNA-2026-000001 |
| REVERSAL | REV | REV-2026-000001 |
| Stock count | CNT | CNT-2026-000001 |
| Repair request (V3-C) | REP | REP-2026-000001 (รายปี; ใบเดิม RPR เก็บใน `legacy_no`) |
| Asset code | AST | AST-000001 (ไม่รีเซ็ต) |

V3-D: เลขเอกสารทุกประเภทรีเซ็ต**รายปี** (ปีของวันที่เอกสาร เวลา Bangkok) 6 หลัก ผ่าน `fn_next_document_no(prefix, 'YYYY', 6)`; เอกสารเดิม (`RCV-/ISS-…-YYYYMM-#####`) คงเลขเดิมไว้ ไม่แปลงย้อนหลัง

## 4. Index Strategy

| Query pattern | Index |
|---|---|
| ค้นหาสินค้าชื่อไทย/อังกฤษ/SKU แบบ partial | GIN trigram `products.name`, `name_th`, `sku` |
| ยอดสินค้าในคลัง | `stock_balances(warehouse_id, product_id)` |
| สินค้าใน Slot | `stock_balances(location_id) WHERE quantity > 0` |
| Stock card / movement report | `stock_ledger(product_id, posted_at DESC)`, `(location_id, …)`, `(warehouse_id, …)` |
| รายการเอกสารตามประเภท/วัน | `stock_transactions(transaction_type, transaction_date DESC)` |
| ประวัติการเบิกของพนักงาน | `stock_transactions(requester_id, transaction_date DESC)`, `asset_assignments(assignee_id, assigned_at DESC)` |
| Location subtree | `warehouse_locations(path text_pattern_ops)` → `WHERE path LIKE '/zone/rack/%'` |
| Asset ใกล้หมดประกัน | `assets(warranty_end) WHERE status NOT IN ('DISPOSED','LOST')` |
| Audit lookup | `audit_logs(entity_type, entity_id, occurred_at DESC)` |

## 5. Migrations (Phase 2 ✅)

Tool: **node-pg-migrate 9** (SQL-first, ควบคุม trigger/partial index ได้เต็มที่) — ไฟล์มี `-- Up Migration` / `-- Down Migration`

```
backend/migrations/
  0001_extensions_and_enums.sql
  0002_identity.sql                 roles, departments, users
  0003_master_data.sql              categories, units, suppliers, products
  0004_warehouses_locations.sql     warehouses, user_warehouse_access, warehouse_locations + trigger
  0005_document_sequences.sql
  0006_stock_transactions.sql       headers, items, guards
  0007_stock_balances_ledger.sql    balances, ledger, apply/guard triggers
  0008_stock_counts_adjustments.sql
  0009_assets.sql                   assets, assignments, repairs, history + deferred FKs
  0010_audit_attachments_settings.sql
  0011_views.sql
  …
  0019_v3_remove_financial.sql      ลบราคา/ต้นทุน/มูลค่า
  0020_v3_roles.sql                 asset.issue
  0021_repair_management.sql        สถานะครุภัณฑ์ V3, repair_requests/status_history/logs/log_parts, notifications,
                                    ย้าย asset_repairs เดิม, retirement, attachments.tag, permission repair.*
```

ทุก migration มี `up`/`down`; integration tests ใน CI (PostgreSQL 16) ตรวจ:

- `up` → `down all` → `up` สะอาด (ไม่มี enum/function/view ค้าง)
- **Schema drift**: catalog ของฐานที่ migrate แล้ว (columns, constraints, indexes, triggers, functions, views, enums) ต้องเท่ากับฐานที่สร้างจาก `docs/database/schema.sql` ทุกตัว
- `schema-verification.sql` ผ่าน 20 กรณี

**กฎ**: ห้ามแก้ migration ที่ apply แล้ว — การเปลี่ยน schema ใหม่ให้สร้าง `0012_*.sql` และอัปเดต `schema.sql` ให้ตรงกัน (drift test จะบังคับ)
