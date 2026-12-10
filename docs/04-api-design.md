# 04 — API Design (REST, OpenAPI 3.0)

- Base URL: `/api/v1`  ·  Swagger UI: `/api/docs`  ·  OpenAPI JSON: `/api/docs-json`
- Auth: `Authorization: Bearer <Supabase access token>` ทุก endpoint ยกเว้น `/health`
- Content type: `application/json; charset=utf-8` (multipart เฉพาะ import Excel)
- ภาษา error message: ตาม `Accept-Language: th|en`

## 1. Conventions

### 1.1 Decimal
จำนวนและเงินรับ/ส่งเป็น **string** ทศนิยม เช่น `"quantity": "12.5000"` เพื่อไม่ให้ผ่าน IEEE float

### 1.2 Pagination / Sort / Filter (ทุก list endpoint)

```
GET /api/v1/products?page=1&pageSize=20&sort=name:asc,createdAt:desc
    &search=notebook&itemType=IT_EQUIPMENT&categoryId=...&isActive=true
```

```json
{
  "data": [ { "...": "..." } ],
  "meta": { "page": 1, "pageSize": 20, "total": 134, "totalPages": 7 }
}
```
`pageSize` สูงสุด 100; export ใช้ endpoint แยก

### 1.3 Idempotency
ทุก `POST` ที่สร้างเอกสารสต็อกต้องมี header `Idempotency-Key: <uuid v4>`
- ส่งซ้ำด้วย key เดิม + body เดิม → `200` คืนเอกสารเดิม (ไม่โพสต์ซ้ำ)
- key เดิม body ต่าง → `422 IDEMPOTENCY_KEY_REUSED`

### 1.4 Optimistic concurrency (master data)
`PATCH` ส่ง `If-Match: <updatedAt หรือ version>` → ไม่ตรง `412 PRECONDITION_FAILED`

### 1.5 Error format

```json
{
  "statusCode": 409,
  "code": "INSUFFICIENT_STOCK",
  "message": "ยอดคงเหลือไม่พอ: NB-001 ที่ A-01-01-02 คงเหลือ 1 ต้องการ 2",
  "details": [{ "line": 1, "productId": "...", "locationId": "...", "available": "1.0000", "requested": "2.0000" }],
  "requestId": "f2b6..."
}
```

| HTTP | code | เมื่อไร |
|---|---|---|
| 400 | `VALIDATION_ERROR` | DTO ไม่ผ่าน |
| 401 | `UNAUTHENTICATED` | token ไม่มี/หมดอายุ |
| 403 | `FORBIDDEN` / `WAREHOUSE_ACCESS_DENIED` | role / คลังไม่มีสิทธิ์ |
| 404 | `NOT_FOUND` | |
| 409 | `INSUFFICIENT_STOCK`, `ASSET_NOT_AVAILABLE`, `DUPLICATE_SERIAL`, `DUPLICATE_CODE`, `ALREADY_REVERSED`, `COUNT_IN_PROGRESS`, `LOCATION_CAPACITY_EXCEEDED`, `LOCATION_HAS_STOCK` | กฎธุรกิจ / unique |
| 412 | `PRECONDITION_FAILED` | If-Match ไม่ตรง |
| 422 | `IDEMPOTENCY_KEY_REUSED`, `INVALID_STATE` | |
| 500 | `INTERNAL_ERROR` | ไม่เปิดเผยรายละเอียดภายใน |

PostgreSQL error → API code ถูก map ใน `AllExceptionsFilter` (เช่น `23505` บน `uq_asset_product_serial` → `DUPLICATE_SERIAL`, `23514` + HINT `INSUFFICIENT_STOCK` → `INSUFFICIENT_STOCK`)

## 2. Endpoint Catalogue

สัญลักษณ์สิทธิ์: **SA** Super Admin · **IA** Inventory Admin · **WS** Warehouse Staff · **EM** Employee · **VW** Viewer · 🏭 = ตรวจสิทธิ์ระดับคลังด้วย

### 2.1 Auth & Users

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/auth/me` | ทุก role | profile + role + permissions + warehouses ที่เข้าถึง |
| PATCH | `/auth/me` | ทุก role | locale, phone, avatar |
| GET | `/users` | SA, IA | filter: roleId, departmentId, isActive, search |
| POST | `/users` | SA | สร้าง + เชิญผ่าน Supabase (option `sendInvite`) |
| GET | `/users/:id` | SA, IA | |
| PATCH | `/users/:id` | SA | role, department, isActive |
| PUT | `/users/:id/warehouse-access` | SA | แทนที่ทั้งชุด `[{warehouseId, canView, canOperate, canAdjust, isCustodian}]` |
| GET | `/users/:id/issue-history` | SA, IA, WS, EM(ตนเอง) | ประวัติเบิก/คืน |
| GET | `/users/:id/assets` | SA, IA, WS, EM(ตนเอง) | asset ที่ถืออยู่ |
| GET | `/roles` | SA | |
| PATCH | `/roles/:id` | SA | permissions (system role แก้ชื่อไม่ได้) |

### 2.2 Master Data

| Method | Path | Permission |
|---|---|---|
| GET | `/departments`, `/categories`, `/units`, `/suppliers` | ทุก role |
| POST / PATCH | `/departments[/:id]` | SA, IA |
| POST / PATCH | `/categories[/:id]` | SA, IA |
| GET | `/categories/tree` | ทุก role |
| POST / PATCH | `/units[/:id]`, `/suppliers[/:id]` | SA, IA |
| PATCH | `/{resource}/:id/status` `{isActive}` | SA, IA |

### 2.3 Products

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/products` | ทุก role | search (SKU/barcode/ชื่อ), itemType, categoryId, trackingType, stockStatus(LOW/OUT/NORMAL), warehouseId |
| GET | `/products/lookup?code=` | ทุก role | สแกน barcode/SKU → product |
| GET | `/products/:id` | ทุก role | + stock summary ต่อคลัง |
| POST | `/products` | SA, IA | |
| PATCH | `/products/:id` | SA, IA | เปลี่ยน `trackingType` ไม่ได้เมื่อมี ledger แล้ว |
| PATCH | `/products/:id/status` | SA, IA | ปิดได้เมื่อยอดรวม = 0 |
| POST | `/products/:id/image` | SA, IA | ขอ signed upload URL → `PUT` ไฟล์ → `POST /attachments/:id/confirm` |
| GET | `/products/:id/stock` | ทุก role 🏭 | ยอดแยกคลัง/slot |
| GET | `/products/:id/movements` | SA, IA, WS, VW 🏭 | stock card จาก ledger |
| GET | `/products/import/template` | SA, IA | ไฟล์ .xlsx template |
| POST | `/products/import?dryRun=true` | SA, IA | multipart .xlsx ≤ 5 MB; dryRun คืนผล validate รายแถว; จริงทำใน transaction เดียว |
| GET | `/products/export` | ทุก role | .xlsx ตาม filter เดียวกับ list |

```json
// POST /products
{
  "sku": "NB-DELL-5440",
  "barcode": "8851234567890",
  "name": "Dell Latitude 5440",
  "nameTh": "โน้ตบุ๊ก Dell Latitude 5440",
  "categoryId": "uuid",
  "unitId": "uuid",
  "trackingType": "SERIALIZED",
  "isAsset": true,
  "brand": "Dell", "model": "5440",
  "specifications": { "cpu": "i5-1345U", "ram": "16GB" },
  "unitPrice": "32500.00",
  "minStock": "2",
  "warrantyMonths": 36,
  "defaultSupplierId": "uuid"
}
```

### 2.4 Warehouses & Locations

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/warehouses` | ทุก role (filter ตามสิทธิ์) | |
| POST / PATCH | `/warehouses[/:id]` | SA, IA | manager, branch |
| PATCH | `/warehouses/:id/status` | SA, IA | ปิดได้เมื่อไม่มียอด |
| GET | `/warehouses/:id/locations/tree` | 🏭 view | nested tree + จำนวนสินค้า/ความจุที่ใช้ |
| GET | `/warehouses/:id/locations` | 🏭 view | flat list, filter level, search full_code |
| POST | `/warehouses/:id/locations` | SA, IA | `{parentId, level, code, name, capacity, capacityUnitId}` → สร้าง full_code + qr_code |
| POST | `/warehouses/:id/locations/bulk` | SA, IA | สร้าง grid เช่น Rack 01–10 × Shelf 1–5 × Slot 1–4 |
| PATCH | `/locations/:id` | SA, IA | เปลี่ยน code ⇒ อัปเดต full_code ของลูกทั้งหมด |
| PATCH | `/locations/:id/status` | SA, IA | ปิดได้เมื่อ subtree ไม่มีสต็อก (`LOCATION_HAS_STOCK`) |
| GET | `/locations/:id/contents` | 🏭 view | สินค้า+asset ใน slot / subtree |
| GET | `/locations/lookup?qr=` | 🏭 view | สแกน QR → location |
| GET | `/locations/:id/qr.png` / `POST /locations/qr-labels` | 🏭 view | PNG เดี่ยว / PDF label หลายอัน |

### 2.5 Inventory (query)

| Method | Path | หมายเหตุ |
|---|---|---|
| GET | `/inventory/balances` | filter: warehouseId, locationId (รวม subtree), productId, itemType, onlyPositive |
| GET | `/inventory/availability?productId=&warehouseId=` | ยอดพร้อมจ่ายต่อ slot (ใช้ในฟอร์มเบิก) |
| GET | `/inventory/ledger` | movement ทั้งหมด, filter ช่วงวัน/ประเภท/คลัง/สินค้า |
| GET | `/inventory/search?q=` | ค้นหาสินค้า → อยู่คลังไหน slot ไหน เท่าไร |

### 2.6 Stock Documents (common shape)

| Method | Path | Permission |
|---|---|---|
| GET | `/stock-transactions` | filter: type, status, warehouseId, dateFrom/To, requesterId, search(no) 🏭 |
| GET | `/stock-transactions/:id` | header + items + ledger + attachments 🏭 |
| POST | `/stock-transactions/:id/reverse` | SA, IA `{reason}` + `Idempotency-Key` |
| GET | `/stock-transactions/:id/print` | PDF ใบรับ/ใบเบิก/ใบโอน |

#### Stock In — `POST /stock-in` (SA, IA, WS 🏭 operate)

```json
{
  "warehouseId": "uuid",
  "supplierId": "uuid",
  "transactionDate": "2026-12-10",
  "referenceDocNo": "PO-2026-0456 / INV-7781",
  "remarks": "รับเข้ารอบเดือนธันวาคม",
  "attachmentIds": ["uuid"],
  "items": [
    { "productId": "uuid-lan", "toLocationId": "uuid-slot", "quantity": "305.0000", "unitCost": "12.5000" },
    { "productId": "uuid-notebook", "toLocationId": "uuid-slot", "unitCost": "32500.0000",
      "serials": [
        { "serialNumber": "5CD1234ABC", "warrantyEnd": "2029-12-10" },
        { "serialNumber": "5CD1234ABD", "warrantyEnd": "2029-12-10" }
      ] }
  ]
}
```
SERIALIZED line ถูกแตกเป็น 1 รายการต่อ serial และสร้าง `assets` (asset_code อัตโนมัติ) — response `201`:
```json
{ "id": "uuid", "transactionNo": "RCV-202612-00012", "status": "POSTED",
  "totalQuantity": "307.0000", "totalValue": "68812.5000",
  "assets": [{ "assetCode": "AST-000101", "serialNumber": "5CD1234ABC" }] }
```

#### Stock Out — `POST /stock-out` (SA, IA, WS 🏭 operate; EM เฉพาะ `requesterId = ตนเอง`)

```json
{
  "warehouseId": "uuid",
  "requesterId": "uuid-employee",
  "departmentId": "uuid",
  "purpose": "ติดตั้งจุดแลนห้องประชุม 3",
  "items": [
    { "productId": "uuid-lan", "fromLocationId": "uuid-slot", "quantity": "25.0000" },
    { "productId": "uuid-notebook", "assetId": "uuid-asset", "expectedReturnAt": "2027-12-31" }
  ]
}
```
`issuedBy` = ผู้ login; ไม่มีขั้นอนุมัติ — โพสต์ทันที

#### Transfer — `POST /transfers` (operate ทั้งคลังต้นทางและปลายทาง)

```json
{
  "fromWarehouseId": "uuid-bkk", "toWarehouseId": "uuid-cnx",
  "remarks": "เติมสต็อกสาขาเชียงใหม่",
  "items": [
    { "productId": "uuid", "fromLocationId": "uuid", "toLocationId": "uuid", "quantity": "10" },
    { "productId": "uuid", "assetId": "uuid", "toLocationId": "uuid" }
  ]
}
```
โอนระหว่าง slot ในคลังเดียวกัน: `fromWarehouseId = toWarehouseId`

#### Return — `POST /returns`

| Method | Path | หมายเหตุ |
|---|---|---|
| GET | `/returns/returnable?requesterId=&productId=&assetId=` | รายการเบิกที่ยังคืนไม่ครบ (`quantity - returned_quantity`) |
| POST | `/returns` | ดังด้านล่าง |

```json
{
  "warehouseId": "uuid",
  "requesterId": "uuid-employee",
  "referenceTransactionId": "uuid-ISS-doc",
  "items": [
    { "referenceItemId": "uuid-line", "toLocationId": "uuid-slot", "quantity": "5", "condition": "GOOD" },
    { "referenceItemId": "uuid-line-notebook", "assetId": "uuid", "toLocationId": "uuid", "condition": "DAMAGED", "remarks": "จอแตก" }
  ]
}
```
สภาพ `DAMAGED/BROKEN` ⇒ asset status = `DAMAGED` (หรือ `createRepair: true` ⇒ `IN_REPAIR`)

#### Adjustment — `POST /adjustments` (SA, IA, WS with `can_adjust` 🏭)

```json
{
  "warehouseId": "uuid",
  "items": [
    { "productId": "uuid", "locationId": "uuid", "newQuantity": "48",
      "reasonCode": "DAMAGED", "reason": "กล่องเปียกน้ำ 2 กล่อง" },
    { "productId": "uuid", "assetId": "uuid", "locationId": "uuid", "newQuantity": "0",
      "reasonCode": "LOST", "reason": "หาไม่พบหลังย้ายชั้นวาง" }
  ]
}
```
Server อ่าน `qty_before` หลังล็อก → บันทึก before/after/difference ใน `stock_adjustments`

### 2.7 Stock Count

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/stock-counts` | 🏭 view | |
| POST | `/stock-counts` | SA, IA, WS 🏭 | `{warehouseId, scopeLocationId?, isBlind, remarks}` → DRAFT |
| POST | `/stock-counts/:id/start` | SA, IA, WS | snapshot ยอดระบบ → IN_PROGRESS |
| GET | `/stock-counts/:id/items` | 🏭 | filter: location, uncounted, hasVariance (blind ซ่อน systemQty) |
| PATCH | `/stock-counts/:id/items` | SA, IA, WS | bulk `[{itemId, countedQty}]` |
| POST | `/stock-counts/:id/items/scan` | SA, IA, WS | สแกน asset QR / product barcode + location QR |
| POST | `/stock-counts/:id/complete` | SA, IA, WS | ต้องนับครบ → COMPLETED |
| POST | `/stock-counts/:id/post` | SA, IA, WS(can_adjust) | สร้าง COUNT_ADJUSTMENT จาก variance → POSTED |
| POST | `/stock-counts/:id/cancel` | SA, IA | |
| GET | `/stock-counts/:id/variance-report` | 🏭 | xlsx/pdf |

> การเคลื่อนไหวระหว่างนับ: ตอน post ระบบคำนวณ `adjust = counted − (system_snapshot + net movement since snapshot)` เพื่อไม่ทับรายการที่เกิดระหว่างนับ

### 2.8 Assets

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/assets` | ทุก role (EM ของตนเอง) | filter: status, condition, productId, warehouseId, holderId, warrantyExpiringInDays, search(code/serial) |
| GET | `/assets/lookup?code=` | | สแกน QR/barcode/serial |
| GET | `/assets/:id` | | รายละเอียด + current assignment |
| PATCH | `/assets/:id` | SA, IA | notes, warranty, barcode (ไม่ใช่สถานะ/ตำแหน่ง) |
| GET | `/assets/:id/history` | | timeline จาก `asset_history` |
| GET | `/assets/:id/assignments` | | |
| POST | `/assets/:id/repairs` | SA, IA, WS | ส่งซ่อม: IN_STOCK/DAMAGED → IN_REPAIR (asset ต้องอยู่ในคลัง; ไม่เกิด ledger — ยังเป็นยอดของ slot เดิมแต่เบิกไม่ได้) |
| PATCH | `/repairs/:id/complete` | SA, IA, WS | `{cost, result, conditionAfter}` → IN_STOCK (หรือ DAMAGED ถ้าซ่อมไม่ได้ → dispose ต่อ) |
| POST | `/assets/:id/status` | SA, IA | `{status: DAMAGED|IN_STOCK, reason}` ไม่กระทบยอด; LOST ทำผ่าน `/adjustments` (ledger OUT) |
| POST | `/assets/:id/dispose` | SA, IA | `{method, value, reason}` → DISPOSED + ADJUSTMENT OUT |
| GET | `/assets/:id/qr.png`, `POST /assets/qr-labels` | | |

> การจ่าย/คืน asset ทำผ่าน `/stock-out` และ `/returns` เท่านั้น เพื่อให้ ledger และ assignment ตรงกันเสมอ

### 2.9 Attachments

| Method | Path | หมายเหตุ |
|---|---|---|
| POST | `/attachments/upload-url` | `{entityType, fileName, mimeType, sizeBytes}` → `{attachmentId, uploadUrl, expiresIn}` (signed, 5 นาที) |
| POST | `/attachments/:id/confirm` | ตรวจขนาด, magic bytes, SHA-256 → active |
| POST | `/attachments/:id/link` | `{entityId}` (หรือส่ง `attachmentIds` ตอนสร้างเอกสาร) |
| GET | `/attachments/:id/download-url` | signed URL 60 วินาที ตามสิทธิ์ entity |
| DELETE | `/attachments/:id` | soft delete (เอกสาร POSTED ลบไม่ได้) |

### 2.10 Dashboard

| GET | Response |
|---|---|
| `/dashboard/summary?warehouseId=` | totalProducts, totalStockQty, totalAssets, totalWarehouses, lowStockCount, outOfStockCount, stockValue |
| `/dashboard/monthly-movement?months=12` | `[{month, stockIn, stockOut, stockInValue, stockOutValue}]` |
| `/dashboard/top-issued?limit=10&days=90` | `[{productId, sku, name, quantity, value}]` |
| `/dashboard/asset-status` | `[{status, count}]` (assignment + repair) |
| `/dashboard/low-stock?limit=10` | |
| `/dashboard/recent-activities?limit=20` | จาก audit_logs + transactions |
| `/dashboard/warranty-expiring?days=60` | |

### 2.11 Reports (ทุกตัวมี `?format=json|xlsx|pdf`)

| GET | Filters |
|---|---|
| `/reports/stock-balance` | warehouseId, locationId, categoryId, itemType, asOfDate |
| `/reports/stock-movement` | dateFrom, dateTo, productId, warehouseId, type |
| `/reports/stock-in` | dateFrom, dateTo, supplierId, warehouseId |
| `/reports/stock-out` | dateFrom, dateTo, requesterId, departmentId, warehouseId |
| `/reports/assets` | status, productId, holderId, departmentId, warrantyStatus |
| `/reports/employee-issues` | employeeId, departmentId, dateFrom, dateTo |
| `/reports/warehouses` | สรุปมูลค่า/จำนวน/สินค้าต่อคลัง |
| `/reports/slots` | warehouseId, utilisation (ใช้ capacity กี่ %) , empty slots |
| `/reports/low-stock` | warehouseId, itemType |
| `/reports/stock-valuation` | asOfDate (คำนวณจาก ledger `balance_value_after` ณ วันที่) |

Export ขนาดใหญ่ (> 10,000 แถว) → `202 Accepted` + `GET /reports/jobs/:id` (ดาวน์โหลด signed URL)

### 2.12 Audit, Settings, Health

| Method | Path | Permission |
|---|---|---|
| GET | `/audit-logs` | SA, IA — filter actor, action, entityType, entityId, date |
| GET | `/settings` / PATCH `/settings/:key` | SA (public keys อ่านได้ทุก role) |
| GET | `/health` | public |
| GET | `/health/stock-integrity` | SA — นับ `v_stock_reconciliation` + `v_asset_balance_mismatch` |

## 3. Permission Codes (roles.permissions)

```
user.manage  role.manage  settings.manage  audit.read
master.read  master.manage
product.read product.manage product.import
warehouse.read warehouse.manage location.manage
inventory.read
stock.in.create  stock.out.create  stock.out.self
stock.transfer.create  stock.return.create
stock.adjust.create  stock.reverse
stock.count.manage  stock.count.post
asset.read  asset.read.own  asset.manage  asset.repair  asset.dispose
dashboard.read  report.read  report.export
```

## 4. Swagger Implementation Notes

- `@nestjs/swagger` + `@ApiTags` ต่อโมดูล, `@ApiBearerAuth()`, `@ApiHeader({ name: 'Idempotency-Key' })`
- DTO ทุกตัวมี `@ApiProperty({ example })` เพื่อให้ Swagger พร้อมทดสอบ
- Error schema `ApiErrorDto` แนบทุก endpoint (`@ApiConflictResponse` ฯลฯ)
- CI สร้าง `openapi.json` → `frontend/src/types/api.ts` (openapi-typescript) และ fail ถ้า diff ไม่ถูก commit
