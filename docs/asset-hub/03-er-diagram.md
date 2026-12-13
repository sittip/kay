# 03 — ER Diagram

ตารางและ Foreign Key ทั้งหมดในแผนภาพนี้มาจากฐานข้อมูลจริงหลัง migration 0024 (ดึงจาก `pg_constraint`)
ยกเว้นส่วนที่ระบุว่า **(Phase 3, ออกแบบ)** ซึ่งยังไม่ได้สร้าง ผ่านเฉพาะ dry run
แสดงเฉพาะคอลัมน์สำคัญ; คอลัมน์ `created_by` / `updated_by` → `users` มีในเกือบทุกตารางแต่ไม่ได้วาดเส้นเพื่อให้อ่านง่าย

## 1. ผู้ใช้ สิทธิ์ และระบบ

```mermaid
erDiagram
  roles ||--o{ users : "role_id"
  roles ||--o{ role_permissions : "role_id (CASCADE)"
  permissions ||--o{ role_permissions : "permission_code (RESTRICT)"
  departments ||--o{ users : "department_id"
  departments ||--o{ departments : "parent_id"
  users ||--o{ user_warehouse_access : "user_id"
  warehouses ||--o{ user_warehouse_access : "warehouse_id"
  users ||--o{ audit_logs : "actor_id"
  users ||--o{ notifications : "user_id"
  users ||--o{ system_settings : "updated_by"

  roles { uuid id PK
    citext code UK "chk_roles_code"
    warehouse_scope warehouse_scope "ALL | VIEW_ALL | ASSIGNED"
    boolean is_system }
  permissions { text code PK
    text module }
  role_permissions { uuid role_id PK,FK
    text permission_code PK,FK }
  users { uuid id PK
    citext email UK
    uuid role_id FK
    boolean is_active
    timestamptz last_login_at }
  user_warehouse_access { uuid user_id FK
    uuid warehouse_id FK
    boolean can_view
    boolean can_operate
    boolean can_adjust }
  audit_logs { uuid id PK
    text action
    text entity_type
    jsonb old_values
    jsonb new_values
    timestamptz occurred_at "immutable" }
  system_settings { text key PK
    jsonb value
    text value_type }
```

## 2. Master data และคลัง

```mermaid
erDiagram
  categories ||--o{ categories : "parent_id"
  categories ||--o{ products : "category_id"
  units ||--o{ products : "unit_id"
  suppliers ||--o{ products : "default_supplier_id"
  warehouses ||--o{ warehouse_locations : "warehouse_id"
  warehouse_locations ||--o{ warehouse_locations : "parent_id"
  users ||--o{ warehouses : "manager_id"

  categories { uuid id PK
    citext code UK
    item_type item_type "7 ค่า รวม ELECTRONIC_EQUIPMENT, GENERAL_ASSET" }
  products { uuid id PK
    citext sku UK
    tracking_type tracking_type "QUANTITY | SERIALIZED"
    item_type item_type
    boolean is_asset
    boolean repair_enabled "CHECK: SERIALIZED + IT/ELECTRONIC" }
  warehouses { uuid id PK
    citext code UK
    text branch_code }
  warehouse_locations { uuid id PK
    location_level level "ZONE RACK SHELF SLOT"
    text full_code "UK ต่อคลัง" }
```

## 3. สต็อก (Phase 3 เพิ่ม Lot)

```mermaid
erDiagram
  stock_transactions ||--|{ stock_transaction_items : "transaction_id"
  stock_transactions ||--o{ stock_ledger : "transaction_id"
  stock_transaction_items ||--o{ stock_ledger : "transaction_item_id"
  stock_transactions ||--o| stock_transactions : "reversal_of_id"
  products ||--o{ stock_transaction_items : "product_id"
  products ||--o{ stock_balances : "product_id"
  warehouse_locations ||--o{ stock_balances : "location_id"
  warehouse_locations ||--o{ stock_ledger : "location_id"
  stock_transactions ||--o{ stock_adjustments : "transaction_id"
  stock_counts ||--|{ stock_count_items : "stock_count_id"
  stock_counts ||--o| stock_transactions : "adjustment_transaction_id"
  lots ||--o{ lot_balances : "lot_id"
  stock_transactions ||--o{ lots : "receipt_transaction_id"
  products ||--o{ lots : "product_id"
  lots ||--o{ stock_ledger : "lot_id (แถวใหม่ตั้งแต่ 0025)"
  warehouse_locations ||--o{ lot_balances : "location_id"

  stock_transactions { uuid id PK
    text transaction_no UK
    transaction_type transaction_type
    transaction_status status "DRAFT POSTED REVERSED CANCELLED"
    text idempotency_key UK }
  stock_transaction_items { uuid id PK
    uuid product_id FK
    uuid asset_id FK
    uuid from_location_id FK
    uuid to_location_id FK
    numeric quantity "> 0" }
  stock_ledger { bigint entry_no
    ledger_direction direction "IN | OUT"
    numeric quantity
    numeric balance_qty_after "append-only" }
  stock_balances { uuid product_id FK
    uuid location_id FK
    numeric quantity ">= 0" }
  lots { uuid id PK
    citext lot_no "UK ต่อสินค้า"
    text kind "RECEIPT | OPENING"
    uuid receipt_transaction_id FK
    numeric received_quantity
    text brand
    text model
    date warranty_end }
  lot_balances { uuid lot_id PK,FK
    uuid location_id PK,FK
    numeric quantity ">= 0" }
```

## 4. ครุภัณฑ์และงานซ่อม

```mermaid
erDiagram
  products ||--o{ assets : "product_id"
  lots ||--o{ assets : "lot_id"
  warehouse_locations ||--o{ assets : "location_id"
  users ||--o{ assets : "current_holder_id (คนเดียว)"
  assets ||--o{ asset_assignments : "asset_id (เปิดอยู่ได้ 1)"
  assets ||--o{ asset_history : "asset_id"
  assets ||--o{ repair_requests : "asset_id"
  repair_requests ||--o{ repair_logs : "repair_id"
  repair_logs ||--o{ repair_log_parts : "log_id"
  products ||--o{ repair_log_parts : "product_id"
  repair_requests ||--o{ repair_status_history : "repair_id"
  users ||--o{ repair_requests : "assigned_technician_id"

  assets { uuid id PK
    citext asset_code UK
    text serial_number "UK ต่อสินค้า"
    text qr_code UK
    asset_status status "9 statuses incl. DAMAGED (0026), state machine trigger"
    uuid current_holder_id FK }
  asset_assignments { uuid id PK
    uuid asset_id FK
    uuid assignee_id FK
    timestamptz returned_at "NULL = ยังถืออยู่" }
  repair_requests { uuid id PK
    text repair_no UK
    repair_request_status status
    repair_priority priority
    repair_outcome outcome }
  repair_log_parts { uuid id PK
    uuid product_id FK
    numeric quantity "ยังไม่ตัดสต็อก (Phase 5)" }
```

## 5. ความสัมพันธ์ที่ตรวจแล้ว

- FK ทั้งหมด 126 เส้นจาก `pg_constraint`; มี `ON DELETE CASCADE` 8 เส้น ตรวจแล้วว่าไม่ทำให้ประวัติหายทางอ้อม:
  - `stock_transaction_items` ← `stock_transactions`: ลบเอกสาร POSTED ไม่ได้ (`fn_tx_guard_posted`; ทดลองจริงแล้วถูกปฏิเสธ)
  - `repair_log_parts` ← `repair_logs`: `repair_logs` ลบไม่ได้ตั้งแต่ migration 0024
  - `stock_count_items` ← `stock_counts`: `stock_counts` ลบไม่ได้ตั้งแต่ migration 0024 (ก่อนหน้านี้ป้องกันได้เฉพาะเมื่อมีแถว `stock_adjustments` อ้างอิงอยู่ — ทดลองแล้วถูก FK ปฏิเสธ; การนับที่ไม่มีผลต่างไม่มีแถวนี้จึงไม่มีอะไรคุ้มครอง)
  - `role_permissions`, `user_warehouse_access`, `notifications`, `report_jobs`: ไม่ใช่ประวัติธุรกรรม
- `role_permissions.permission_code` เป็น `ON DELETE RESTRICT`: ลบรหัสสิทธิ์ที่ยังมี role ใช้ไม่ได้; `role_id` เป็น `CASCADE`: ลบ role (ที่ไม่มีผู้ใช้) แล้ว grant หายตาม
- `repair_requests` → asset → product ต้อง `repair_enabled` (trigger), ไม่ใช่ FK แต่ถูกบังคับที่ DB
