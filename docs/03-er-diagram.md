# 03 — ER Diagram

แผนภาพแบ่งเป็น 4 ส่วนเพื่อให้อ่านง่าย (Mermaid `erDiagram` — แสดงผลบน GitHub ได้โดยตรง)
คอลัมน์ทั้งหมดดูที่ [`database/schema.sql`](database/schema.sql)

## 3.1 Overview (ความสัมพันธ์หลัก)

```mermaid
erDiagram
  roles ||--o{ users : "has"
  departments ||--o{ users : "belongs"
  users ||--o{ user_warehouse_access : "granted"
  warehouses ||--o{ user_warehouse_access : "grants"
  users |o--o{ warehouses : "manages"

  categories ||--o{ products : "classifies"
  units ||--o{ products : "measures"
  suppliers |o--o{ products : "default supplier"

  warehouses ||--o{ warehouse_locations : "contains"
  warehouse_locations |o--o{ warehouse_locations : "parent of"

  products ||--o{ stock_balances : "stocked as"
  warehouse_locations ||--o{ stock_balances : "holds"

  stock_transactions ||--|{ stock_transaction_items : "lines"
  stock_transaction_items ||--|{ stock_ledger : "posts 1..2"
  stock_ledger }o--|| stock_balances : "updates (trigger)"

  products ||--o{ assets : "serialized as"
  assets ||--o{ asset_assignments : "assigned"
  assets ||--o{ repair_requests : "repaired"
  repair_requests ||--o{ repair_status_history : "status"
  repair_requests ||--o{ repair_logs : "logs"
  repair_logs ||--o{ repair_log_parts : "parts"
  users ||--o{ notifications : "notified"
  assets ||--o{ asset_history : "timeline"
  users ||--o{ asset_assignments : "holds"

  stock_counts ||--|{ stock_count_items : "lines"
  stock_counts |o--o| stock_transactions : "posts COUNT_ADJUSTMENT"
  stock_transactions ||--o{ stock_adjustments : "details"
```

## 3.2 Identity, Master Data, Warehouse & Location

```mermaid
erDiagram
  roles {
    uuid id PK
    citext code UK
    text name
    jsonb permissions
    boolean is_system
  }
  departments {
    uuid id PK
    citext code UK
    text name
    uuid parent_id FK
    boolean is_active
  }
  users {
    uuid id PK
    uuid auth_user_id UK "Supabase auth"
    citext employee_code UK
    citext email UK
    text full_name
    uuid role_id FK
    uuid department_id FK
    boolean is_active
  }
  user_warehouse_access {
    uuid id PK
    uuid user_id FK
    uuid warehouse_id FK
    boolean can_view
    boolean can_operate
    boolean can_adjust
    boolean is_custodian
  }
  categories {
    uuid id PK
    citext code UK
    text name
    item_type item_type
    uuid parent_id FK
  }
  units {
    uuid id PK
    citext code UK
    text name
    boolean allow_decimal
  }
  suppliers {
    uuid id PK
    citext code UK
    text name
    text tax_id
  }
  products {
    uuid id PK
    citext sku UK
    citext barcode UK
    text name
    uuid category_id FK
    item_type item_type
    uuid unit_id FK
    tracking_type tracking_type
    numeric min_stock
    text image_path
    boolean is_asset
  }
  warehouses {
    uuid id PK
    citext code UK
    text name
    citext branch_code
    uuid manager_id FK
  }
  warehouse_locations {
    uuid id PK
    uuid warehouse_id FK
    uuid parent_id FK
    location_level level "ZONE|RACK|SHELF|SLOT"
    citext code
    citext full_code "UK per warehouse"
    text path
    text qr_code UK
    numeric capacity
    boolean is_active
  }

  roles ||--o{ users : ""
  departments ||--o{ users : ""
  departments |o--o{ departments : "parent"
  users ||--o{ user_warehouse_access : ""
  warehouses ||--o{ user_warehouse_access : ""
  users |o--o{ warehouses : "manager"
  categories |o--o{ categories : "parent"
  categories ||--o{ products : ""
  units ||--o{ products : ""
  suppliers |o--o{ products : ""
  warehouses ||--o{ warehouse_locations : ""
  warehouse_locations |o--o{ warehouse_locations : "parent"
```

## 3.3 Stock Core (Transactions, Ledger, Balances, Count, Adjustment)

```mermaid
erDiagram
  stock_transactions {
    uuid id PK
    text transaction_no UK
    transaction_type transaction_type
    transaction_status status
    text idempotency_key UK
    date transaction_date
    uuid warehouse_id FK
    uuid to_warehouse_id FK
    uuid supplier_id FK
    uuid requester_id FK
    uuid requester_department_id FK
    uuid issued_by FK
    text purpose
    uuid reference_transaction_id FK
    uuid reversal_of_id FK "UK"
    timestamptz posted_at
    uuid posted_by FK
  }
  stock_transaction_items {
    uuid id PK
    uuid transaction_id FK
    int line_no
    uuid product_id FK
    uuid asset_id FK
    text serial_number
    uuid from_location_id FK
    uuid to_location_id FK
    numeric quantity
    asset_condition condition
    uuid reference_item_id FK
    numeric returned_quantity
  }
  stock_ledger {
    uuid id PK
    bigint entry_no UK
    uuid transaction_id FK
    uuid transaction_item_id FK
    ledger_direction direction "IN|OUT"
    uuid product_id FK
    uuid warehouse_id FK
    uuid location_id FK
    uuid asset_id FK
    numeric quantity
    numeric quantity_change "generated, signed"
    numeric balance_qty_after
    timestamptz posted_at
  }
  stock_balances {
    uuid id PK
    uuid product_id FK
    uuid warehouse_id FK
    uuid location_id FK "UK with product"
    numeric quantity "CHECK >= 0"
    bigint version
  }
  stock_adjustments {
    uuid id PK
    uuid transaction_id FK
    uuid transaction_item_id FK "UK"
    uuid stock_count_id FK
    uuid product_id FK
    uuid location_id FK
    numeric qty_before
    numeric qty_after
    numeric qty_difference "generated"
    text reason_code
    text reason
  }
  stock_counts {
    uuid id PK
    text count_no UK
    uuid warehouse_id FK
    uuid scope_location_id FK
    stock_count_status status
    boolean is_blind
    timestamptz snapshot_at
    uuid adjustment_transaction_id FK "UK"
  }
  stock_count_items {
    uuid id PK
    uuid stock_count_id FK
    uuid product_id FK
    uuid location_id FK
    uuid asset_id FK
    numeric system_qty
    numeric counted_qty
    numeric variance_qty "generated"
  }
  document_sequences {
    uuid id PK
    text prefix
    text period
    bigint last_value
  }

  stock_transactions ||--|{ stock_transaction_items : "lines"
  stock_transactions |o--o{ stock_transactions : "reference / reversal_of"
  stock_transaction_items |o--o{ stock_transaction_items : "return references issue line"
  stock_transaction_items ||--|{ stock_ledger : "OUT and/or IN"
  stock_transactions ||--o{ stock_ledger : ""
  stock_ledger }o--|| stock_balances : "trigger applies"
  stock_transactions ||--o{ stock_adjustments : ""
  stock_transaction_items ||--o| stock_adjustments : ""
  stock_counts ||--|{ stock_count_items : ""
  stock_counts |o--o| stock_transactions : "adjustment"
  stock_counts ||--o{ stock_adjustments : ""
```

## 3.4 Asset, Audit, Attachments, Settings

```mermaid
erDiagram
  assets {
    uuid id PK
    citext asset_code UK
    uuid product_id FK
    citext serial_number "UK with product"
    text qr_code UK
    asset_status status
    asset_condition condition
    uuid warehouse_id FK
    uuid location_id FK
    uuid current_holder_id FK
    uuid receipt_transaction_id FK
    date warranty_end
    timestamptz disposed_at
  }
  asset_assignments {
    uuid id PK
    uuid asset_id FK "UK when open"
    uuid assignee_id FK
    uuid issue_transaction_id FK
    uuid issue_item_id FK
    uuid return_transaction_id FK
    timestamptz assigned_at
    timestamptz returned_at
    asset_condition condition_on_issue
    asset_condition condition_on_return
  }
  repair_requests {
    uuid id PK
    text repair_no UK
    text legacy_no UK
    uuid asset_id FK
    uuid reporter_id FK
    uuid technician_id FK
    repair_problem_type problem_type
    repair_priority priority
    repair_request_status status
    repair_outcome outcome
    timestamptz due_at
    boolean is_warranty_claim
  }
  repair_status_history {
    uuid id PK
    uuid repair_id FK
    repair_request_status from_status
    repair_request_status to_status
    uuid changed_by FK
  }
  repair_logs {
    uuid id PK
    uuid repair_id FK
    text findings
    text action_taken
  }
  repair_log_parts {
    uuid id PK
    uuid log_id FK
    text part_name
    numeric quantity
  }
  notifications {
    uuid id PK
    uuid user_id FK
    text type
    uuid entity_id
    timestamptz read_at
  }
  asset_history {
    uuid id PK
    uuid asset_id FK
    asset_event_type event_type
    asset_status from_status
    asset_status to_status
    uuid from_location_id FK
    uuid to_location_id FK
    uuid from_holder_id FK
    uuid to_holder_id FK
    uuid transaction_id FK
    timestamptz occurred_at
    uuid performed_by FK
  }
  audit_logs {
    uuid id PK
    timestamptz occurred_at
    uuid actor_id FK
    text action
    text entity_type
    uuid entity_id
    jsonb old_values
    jsonb new_values
    inet ip_address
    text request_id
  }
  attachments {
    uuid id PK
    text entity_type
    uuid entity_id
    text bucket
    text storage_path
    text mime_type
    bigint size_bytes
    text checksum_sha256
  }
  system_settings {
    uuid id PK
    citext key UK
    jsonb value
    text value_type
  }

  assets ||--o{ asset_assignments : ""
  assets ||--o{ repair_requests : ""
  repair_requests ||--o{ repair_status_history : ""
  repair_requests ||--o{ repair_logs : ""
  repair_logs ||--o{ repair_log_parts : ""
  users ||--o{ notifications : ""
  assets ||--o{ asset_history : ""
  asset_assignments |o--o{ asset_history : ""
  repair_requests |o--o{ asset_history : ""
  products ||--o{ assets : ""
  users |o--o{ assets : "current holder"
  users ||--o{ asset_assignments : "assignee"
  stock_transactions ||--o{ asset_assignments : "issue / return doc"
  stock_transaction_items }o--o| assets : "serialized line"
  stock_ledger }o--o| assets : ""
  users |o--o{ audit_logs : "actor"
  users ||--o{ attachments : "uploaded_by"
```
