# 04 — API Design (REST, OpenAPI 3.0)

- Base URL: `/api/v1`  ·  Swagger UI: `/api/docs`  ·  OpenAPI JSON: `/api/docs-json`
- Auth: `Authorization: Bearer <Supabase access token>` ทุก endpoint ยกเว้น `/health` และ `/health/live`; Swagger UI (`/api/docs`) ปิดใน production ตามค่าเริ่มต้น (`SWAGGER_ENABLED`)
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
`GET /x/:id` ส่ง header `ETag: "<version>"` และ field `version` (microseconds ของ `updated_at`)
`PATCH`/`PUT` ส่ง `If-Match: "<version>"` (ไม่บังคับ) → ไม่ตรง `412 PRECONDITION_FAILED` + `details.currentVersion`
(ใช้แล้วใน Phase 3: `/users/:id`, `/users/:id/warehouse-access`, `/roles/:id`)

### 1.4.1 Authentication (Phase 3)
- Client ล็อกอินกับ Supabase Auth แล้วส่ง `Authorization: Bearer <access_token>`
- API ตรวจ JWT เอง: HS256 ด้วย `SUPABASE_JWT_SECRET` (project แบบเดิม) หรือ ES256/RS256 ผ่าน JWKS `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`;
  ต้องมี `aud=authenticated`, `iss=<SUPABASE_URL>/auth/v1`, `role=authenticated`, `sub` เป็น UUID — token `anon`/`service_role` ใช้ล็อกอินไม่ได้
- โหลด user + role + warehouse access ใหม่ทุก request → ปิดใช้งาน/เปลี่ยน role มีผลทันที
- ล็อกอินครั้งแรก: ผูก `users.auth_user_id` กับแถวที่อีเมลตรงกันและยังไม่ถูกผูก (`AUTH_LINK_BY_EMAIL`) + audit `AUTH.LINK`
- Guard ทำงานตามลำดับ: Throttler (429) → JWT (401/403) → Permission (403 `FORBIDDEN`) → Warehouse (403 `WAREHOUSE_ACCESS_DENIED`); การถูกปฏิเสธ 403 ถูกบันทึก `AUTH.ACCESS_DENIED`
- ทุก response มี `X-Request-Id` (รับค่าจาก load balancer ได้ถ้ารูปแบบถูกต้อง) และ audit log บันทึก request id เดียวกัน
- `message` ใน error เป็นภาษาตาม `Accept-Language` (th ค่าเริ่มต้น, en)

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
| 400 | `VALIDATION_ERROR` | DTO ไม่ผ่าน — `details: [{ field: "items.0.canAdjust", messages: [...] }]` |
| 400 | `MALFORMED_REQUEST`, `EMAIL_REQUIRED` | JSON เสีย / ส่งคำเชิญโดยไม่มีอีเมล |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED` | token ไม่มี/ไม่ถูกต้อง/หมดอายุ |
| 403 | `USER_NOT_PROVISIONED`, `USER_INACTIVE` | ล็อกอิน Supabase ได้แต่ไม่มี/ถูกปิดใน IAMS |
| 403 | `FORBIDDEN` / `WAREHOUSE_ACCESS_DENIED` | role / คลังไม่มีสิทธิ์; `FORBIDDEN` + `details: { reason: 'ASSET_ONLY', lines: [i…] }` = ผู้มีแค่ `asset.issue` ส่งบรรทัดที่ไม่ใช่ครุภัณฑ์รายชิ้น (V3-B) |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` | |
| 409 | `DUPLICATE_EMAIL`, `DUPLICATE_EMPLOYEE_CODE`, `CANNOT_MODIFY_SELF`, `LAST_SUPER_ADMIN`, `EMAIL_LINKED`, `ALREADY_LINKED`, `SUPER_ADMIN_PERMISSIONS_LOCKED`, `SYSTEM_ROLE_NAME_LOCKED` | กฎผู้ใช้/บทบาท (Phase 3) |
| 409 | `INSUFFICIENT_STOCK`, `ASSET_NOT_AVAILABLE`, `DUPLICATE_SERIAL`, `DUPLICATE_CODE`, `ALREADY_REVERSED`, `COUNT_IN_PROGRESS`, `LOCATION_CAPACITY_EXCEEDED`, `LOCATION_HAS_STOCK` | กฎธุรกิจ / unique |
| 412 | `PRECONDITION_FAILED` | If-Match ไม่ตรง |
| 422 | `IDEMPOTENCY_KEY_REUSED`, `INVALID_STATE` | |
| 429 | `TOO_MANY_REQUESTS` | rate limit ต่อ route ต่อ `THROTTLE_TTL_MS`: `THROTTLE_LIMIT` (300) ต่อผู้ใช้ (`sub` ใน token; ไม่มี token = ต่อ IP) และ `THROTTLE_IP_LIMIT` (3000) ต่อ IP — header `Retry-After` / `Retry-After-ip` |
| 500 | `INTERNAL_ERROR` | ไม่เปิดเผยรายละเอียดภายใน (log พร้อม requestId) |
| 502 | `INVITE_FAILED` | Supabase ปฏิเสธคำเชิญ |
| 503 | `SUPABASE_NOT_CONFIGURED`, `SERVICE_BUSY` | ไม่ได้ตั้งค่า service-role key / deadlock, lock timeout |

PostgreSQL error → API code ถูก map ใน `AllExceptionsFilter` (เช่น `23505` บน `uq_asset_product_serial` → `DUPLICATE_SERIAL`, `23514` + HINT `INSUFFICIENT_STOCK` → `INSUFFICIENT_STOCK`)

## 2. Endpoint Catalogue

สัญลักษณ์สิทธิ์: **SA** Super Admin · **IA** Inventory Admin · **WS** Warehouse Staff · **EM** Employee · **VW** Viewer · 🏭 = ตรวจสิทธิ์ระดับคลังด้วย

### 2.1 Auth & Users ✅ (Phase 3)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/auth/me` | ทุก role | profile + role + permissions + `warehouseScope` + warehouses (สิทธิ์ที่มีผลจริง) |
| GET | `/auth/me/warehouses` | ทุก role | คลังที่มองเห็น + `canOperate/canAdjust/isCustodian` |
| PATCH | `/auth/me` | ทุก role | `locale`, `phone` เท่านั้น (audit `USER.SELF_UPDATE`) |
| GET | `/users` | `user.read` (SA, IA) | page/pageSize/sort (`fullName`, `fullNameTh`, `email`, `employeeCode`, `role`, `department`, `lastLoginAt`, `createdAt`), `search` (ชื่อไทย/อังกฤษ, อีเมล, รหัส), `roleId`, `departmentId`, `isActive`, `isLinked` |
| POST | `/users` | `user.manage` (SA) | `sendInvite: true` → เชิญผ่าน Supabase หลัง commit; เชิญไม่สำเร็จยังได้ `201` พร้อม `invite.status = FAILED` |
| GET | `/users/:id` | `user.read` | + `warehouseAccess`, `ETag` |
| PATCH | `/users/:id` | `user.manage` | If-Match; ห้ามแก้ role/isActive ของตนเอง, ห้ามเปลี่ยนอีเมลที่ผูก login แล้ว, Super Admin คนสุดท้ายถูกปิด/ลดสิทธิ์ไม่ได้ (advisory lock กันสอง admin ปิดกันพร้อมกัน), เฉพาะ SA ให้/แก้ role SA ได้ |
| GET | `/users/:id/warehouse-access` | `user.read` | |
| PUT | `/users/:id/warehouse-access` | `user.manage` | แทนที่ทั้งชุด `{ items: [{ warehouseId, canOperate, canAdjust, isCustodian }] }` (`canAdjust` ต้องมี `canOperate`), audit `USER.WAREHOUSE_ACCESS` |
| POST | `/users/:id/invite` | `user.manage` | ส่ง/ส่งซ้ำคำเชิญ + ผูก `auth_user_id` |
| GET | `/roles` | `user.read` หรือ `role.manage` | + `userCount`, `warehouseScope` |
| GET | `/roles/permissions` | `user.read` หรือ `role.manage` | permission catalogue ของ API version นี้ |
| GET | `/roles/:id` | `user.read` หรือ `role.manage` | `ETag` |
| PATCH | `/roles/:id` | `role.manage` (SA) | `nameTh`, `description`, `permissions` (เฉพาะรหัสที่รู้จัก); SA permissions ล็อก; ชื่อ system role ล็อก; audit added/removed |
| GET | `/departments` | `master.read` | CRUD ใน Phase 4 (ดู 2.2) |
| GET | `/warehouses` | `warehouse.read` หรือ `user.manage` | กรองตามสิทธิ์คลังของผู้เรียก (CRUD ดู 2.4) |
| GET | `/users/:id/issue-history` | SA, IA, WS, EM(ตนเอง) | Phase 5 |
| GET | `/users/:id/assets` | SA, IA, WS, EM(ตนเอง) | Phase 7 |

ขอบเขตคลังตาม role: SA/IA = `ALL` (ทุกคลังทุกสิทธิ์) · VW = `VIEW_ALL` (ดูทุกคลัง) · WS/EM = `ASSIGNED` (เฉพาะที่ได้รับใน `user_warehouse_access`)

### 2.2 Master Data ✅ (Phase 4)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/departments`, `/units`, `/categories` | `master.read` (ทุก role) | `?includeInactive=true`; คืนทั้งรายการ (ข้อมูลน้อย) + `version` ต่อแถว + `userCount` / `productCount` / `childCount` |
| GET | `/categories/tree` | `master.read` | ต้นไม้หมวดหมู่ (`children` ซ้อน) |
| GET | `/suppliers` | `master.read` | แบ่งหน้า: `search` (รหัส/ชื่อ/เลขภาษี/ผู้ติดต่อ/อีเมล), `isActive`, sort `code,name,createdAt,updatedAt` |
| GET | `/{resource}/:id` | `master.read` | `ETag` |
| POST | `/{resource}` | `master.manage` (SA, IA) | `code` ตัดช่องว่าง + ตัวพิมพ์ใหญ่, `^[A-Z0-9][A-Z0-9._-]*$` ≤ 30 |
| PATCH | `/{resource}/:id` | `master.manage` | If-Match (412 เมื่อ version ไม่ตรง); ส่งเฉพาะ field ที่เปลี่ยน; audit `<ENTITY>.UPDATE` (old/new) |
| PATCH | `/{resource}/:id/status` `{isActive}` | `master.manage` | audit `<ENTITY>.ACTIVATE / DEACTIVATE` |

`{resource}` = `departments`, `categories`, `units`, `suppliers`

กฎธุรกิจ (บังคับด้วย trigger ใน migration 0013 ด้วย — กันการแข่งกันของสอง request):

- **หมวดหมู่**: ลูกต้องมี `itemType` เดียวกับแม่ (หมวดย่อยสืบทอดจากแม่; root ต้องระบุ) → `409 CATEGORY_ITEM_TYPE_MISMATCH`; ย้ายไปอยู่ใต้ลูกหลานตัวเอง → `409 CATEGORY_CYCLE`;
  เปลี่ยน `itemType` ไม่ได้เมื่อมีสินค้าหรือหมวดย่อย → `409 IN_USE`; เปลี่ยน `itemType` ของหมวดแล้วสินค้าในหมวดเปลี่ยนตาม (`products.item_type` sync)
- **แผนก**: วนลูป → `409 DEPARTMENT_CYCLE`
- **ปิดใช้งาน** ไม่ได้ (`409 IN_USE`, `details.reason`): แผนก = `ACTIVE_CHILDREN` / `ACTIVE_USERS`; หมวดหมู่ = `ACTIVE_CHILDREN` / `ACTIVE_PRODUCTS`; หน่วย = `ACTIVE_PRODUCTS`; ผู้จำหน่ายปิดได้เสมอ
- **หน่วยนับ**: เปลี่ยน `allowDecimal` เป็น `false` ไม่ได้ถ้ามีจำนวนทศนิยมใน balance/ledger → `409 IN_USE (FRACTIONAL_QUANTITIES)`
- เปิดใช้งานหมวดหมู่/แผนกได้เมื่อแม่ยังใช้งานอยู่; อ้างอิงข้อมูลที่ปิดใช้งาน → `422 INACTIVE_REFERENCE`
- รหัสซ้ำ → `409 DUPLICATE_CODE` (`details.field = code`)

### 2.3 Products ✅ (Phase 4)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/products` | `product.read` (ทุก role) | page/pageSize, `search` (SKU/barcode/ชื่อไทย-อังกฤษ/ยี่ห้อ/รุ่น — trigram), `itemType`, `categoryId` (รวมหมวดย่อย), `trackingType`, `stockStatus` (`OUT_OF_STOCK`/`LOW_STOCK`/`NORMAL`), `warehouseId` 🏭, `supplierId`, `isActive`, `isAsset`; sort `sku,name,nameTh,category,itemType,totalQuantity,createdAt,updatedAt`. `totalQuantity` / `stockStatus` คิดเฉพาะคลังที่ผู้เรียกเห็น |
| GET | `/products/lookup?code=` | `product.read` | SKU หรือ barcode ตรงตัว (ไม่สนตัวพิมพ์) สำหรับเครื่องสแกน; ไม่พบ → 404 |
| GET | `/products/:id` | `product.read` | + `description`, `specifications`, `stockByWarehouse`, `hasMovements`, `imageUrl` (signed 1 ชม.), `ETag` |
| POST | `/products` | `product.manage` (SA, IA) | ตัวอย่างด้านล่าง; `itemType` มาจากหมวดหมู่เสมอ |
| PATCH | `/products/:id` | `product.manage` | If-Match; `trackingType`, `unitId`, `isAsset` เปลี่ยนไม่ได้เมื่อมีความเคลื่อนไหวแล้ว → `409 PRODUCT_FIELD_LOCKED {field}` |
| PATCH | `/products/:id/status` | `product.manage` | ปิดได้เมื่อยอดรวมทุกคลัง = 0 → ไม่งั้น `409 PRODUCT_HAS_STOCK` (ล็อก balance `FOR SHARE` กันรับเข้าพร้อมกัน) |
| POST | `/products/:id/image/upload-url` | `product.manage` | `{fileName, mimeType: image/jpeg\|png\|webp, sizeBytes ≤ 5 MB}` → `{uploadUrl, storagePath, expiresIn}` (Supabase Storage signed upload URL) |
| PUT | `/products/:id/image` | `product.manage` | If-Match; `{storagePath, fileName}` — API ดาวน์โหลดไฟล์มาตรวจขนาด + magic bytes + SHA-256 แล้วบันทึก `attachments` (รูปเดิม soft delete); ไม่ใช่รูป → `400 INVALID_FILE (NOT_AN_IMAGE)` และลบไฟล์ทิ้ง |
| DELETE | `/products/:id/image` | `product.manage` | If-Match |
| GET | `/products/:id/stock` | `product.read` + `inventory.read` 🏭 | ยอดต่อคลัง/ตำแหน่ง (จำนวน) |
| GET | `/products/:id/movements` | `product.read` + `inventory.read` 🏭 | stock card จาก ledger แบ่งหน้า (`warehouseId` optional) |
| GET | `/products/import/template` | `product.import` (SA, IA) | .xlsx: ชีต Products (หัวคอลัมน์), Instructions (th/en), Codes (หมวด/หน่วย/ผู้จำหน่ายที่ใช้งาน) |
| POST | `/products/import?dryRun=true&mode=create` | `product.import` | multipart `file` .xlsx ≤ 5 MB, ≤ 5,000 แถว; **`dryRun` ค่าเริ่มต้น `true`**; `mode=create` (SKU ซ้ำ = ผิด) หรือ `upsert` (แก้ตาม SKU). ตรวจ+เขียนใน transaction เดียว: ผิดแถวเดียว = ไม่บันทึกเลย (`422 IMPORT_INVALID`, `details.errors[]`) |
| GET | `/products/export` | `product.read` + `report.export` | .xlsx ตาม filter เดียวกับ list (≤ 50,000 แถว; header `X-Export-Rows`, `X-Export-Truncated`) — คอลัมน์เดียวกับ template จึงแก้แล้วนำเข้า (`upsert`) ได้ |

กฎสินค้า (เหมือนกันทั้ง API, import และฟอร์มหน้าเว็บ): ทรัพย์สิน (`isAsset`) ต้อง `SERIALIZED`; `SERIALIZED` ต้องใช้หน่วยที่ไม่มีทศนิยม;
หน่วยไม่มีทศนิยม → `minStock/maxStock/reorderPoint` เป็นจำนวนเต็ม; `maxStock ≥ minStock`; ตัวเลขเป็น decimal string ≤ 4 ตำแหน่ง;
`specifications` ≤ 50 คีย์ ค่าเป็นข้อความ/ตัวเลข/true-false. SKU/barcode ซ้ำ → `409 DUPLICATE_SKU` / `DUPLICATE_BARCODE`

ผลลัพธ์ import:

```json
{ "dryRun": true, "mode": "create", "totalRows": 1000, "valid": false, "toCreate": 999, "toUpdate": 0, "unchanged": 0,
  "committed": false, "errorCount": 1,
  "errors": [{ "row": 418, "column": "unitCode", "code": "UNKNOWN_CODE", "message": "ไม่พบรหัส \"BOXX\" ใน unitCode" }] }
```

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
  "minStock": "2",
  "warrantyMonths": 36,
  "defaultSupplierId": "uuid"
}
```

### 2.4 Warehouses & Locations ✅ (Phase 5)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/warehouses` | `warehouse.read` หรือ `user.manage` | กรองตามสิทธิ์คลัง (ผู้มี `warehouse.manage`/`user.manage` เห็นทุกคลัง) + `locationCount`, `slotCount`, `productCount`, `canOperate/canAdjust`; `?includeInactive=true` |
| GET | `/warehouses/:id` | `warehouse.read` หรือ `warehouse.manage` 🏭 view | `ETag` |
| POST | `/warehouses` | `warehouse.manage` (SA, IA) | `{code, name, nameTh, branchCode, branchName, address, phone, managerId}`; `DUPLICATE_CODE` 409 |
| PATCH | `/warehouses/:id` | `warehouse.manage` | `If-Match`; **ห้ามส่ง `code`** (400) — รหัสคลังอยู่ใน QR ของทุกตำแหน่ง (DB trigger `WAREHOUSE_CODE_LOCKED`) |
| PATCH | `/warehouses/:id/status` | `warehouse.manage` | ปิดไม่ได้ถ้ามีสต็อก/asset (`WAREHOUSE_HAS_STOCK` 409, details `{stockLines, assets}`) |
| GET | `/warehouses/:warehouseId/locations/tree` | `warehouse.read` 🏭 view | nested tree; `quantity/productCount/assetCount` รวมตำแหน่งย่อย; `?includeInactive` |
| GET | `/warehouses/:warehouseId/locations` | `warehouse.read` 🏭 view | flat + paged; `level`, `search` (full code/ชื่อ), `withinId` (subtree), `sort=fullCode|level|sortOrder|updatedAt` |
| POST | `/warehouses/:warehouseId/locations` | `location.manage` 🏭 operate | `{parentId?, code, name?, capacity?, capacityUnitId?, maxWeightKg?, sortOrder?}` — level ได้จาก parent (ไม่มี → ZONE … SHELF → SLOT); ใต้ SLOT = `LOCATION_LEVEL_FULL` 422; code `A-Z0-9` 1–10 ตัว (ห้าม `-`); capacity เฉพาะ SLOT และ > 0; ระบบสร้าง `fullCode` (`A-01-02-03`) + `qrCode` (`LOC:<คลัง>:<fullCode>`) |
| POST | `/warehouses/:warehouseId/locations/bulk` | `location.manage` 🏭 operate | `{parentId?, levels: [{codes[]} | {from, to, pad?, prefix?}], slotCapacity?, slotCapacityUnitId?}` เช่น Rack 01–10 × Shelf 01–05 × Slot 01–04; ตำแหน่งที่มีอยู่แล้วถูกข้าม (ขยายกริดได้); สูงสุด 2,000 ต่อครั้ง (`LOCATION_BULK_TOO_LARGE` 422); ทำใน transaction เดียว → `{created, existing, createdIds}` |
| GET | `/locations/lookup?code=&warehouseId=` | `warehouse.read` 🏭 view | `code` = QR payload `LOC:…` (ไม่สนตัวพิมพ์) หรือ full code + `warehouseId` |
| GET | `/locations/:id` | `warehouse.read` 🏭 view | + `ancestors`, `warehouseName`, สถิติ subtree, `ETag` |
| GET | `/locations/:id/contents` | `warehouse.read` + `inventory.read` 🏭 view | `{stock[], assets[], truncated}` ของ slot / subtree (`includeChildren=false` = เฉพาะตัวเอง), สูงสุด 500 บรรทัด |
| PATCH | `/locations/:id` | `location.manage` 🏭 operate | `If-Match`; เปลี่ยน `code` ⇒ เขียน `fullCode`/`qrCode` ใหม่ทั้ง subtree ใน statement เดียว (audit `relabelledLocations`) — **ต้องพิมพ์ป้ายใหม่**; parent/level เปลี่ยนไม่ได้ (`LOCATION_STRUCTURE_LOCKED`) |
| PATCH | `/locations/:id/status` | `location.manage` 🏭 operate | ปิด = ปิดทั้ง subtree, ไม่ได้ถ้ามีสต็อก/asset (`LOCATION_HAS_STOCK` 409); เปิด = เฉพาะตัวเอง ต้องมี parent/คลังที่เปิดอยู่ (`LOCATION_PARENT_INACTIVE`, `WAREHOUSE_INACTIVE`) |

**QR label:** สร้างและพิมพ์ที่ frontend (`/warehouses/:id/labels?root=&level=`, A4 3 คอลัมน์, SVG) — ไม่มี endpoint PNG/PDF ฝั่ง server. **Scanner:** กล้อง (BarcodeDetector / jsQR) หรือพิมพ์ / เครื่องสแกนแบบ keyboard → `LOC:` ไป `/locations/lookup`, อย่างอื่นไป `/products/lookup`.

**กติกาที่ DB บังคับ (migration 0014):** รับเข้า slot ที่ปิด/คลังที่ปิดไม่ได้ (`fn_ledger_apply` lock slot + คลัง `FOR SHARE` → `LOCATION_INACTIVE`/`WAREHOUSE_INACTIVE`); ปิดตำแหน่ง/คลังที่มีของไม่ได้แม้เขียน SQL ตรง; การปิด slot กับการรับเข้า slot เดียวกันพร้อมกันถูก serialize — ฝ่ายที่มาทีหลังได้ 409

### 2.5 Inventory (query) ✅ (Phase 6)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/inventory/balances` | `inventory.read` 🏭 | page/pageSize, filter: warehouseId, locationId (รวม subtree), productId, categoryId (รวมหมวดย่อย), itemType, search, includeZero |
| GET | `/inventory/availability?productId=&warehouseId=` | `inventory.read` 🏭 | ยอดคงเหลือต่อ slot (เฉพาะ slot ที่เปิด) + assets (`status`) + `totalQuantity`; `purpose=issue` (ค่าเริ่มต้น, IN_STOCK) หรือ `transfer` (+ REPAIRED และทรัพย์สินระหว่างซ่อมที่อยู่บน slot) |
| GET | `/inventory/ledger` | `inventory.read` 🏭 | movement เรียง `entry_no DESC`, filter: warehouseId, productId, locationId, transactionType, dateFrom/To (เวลาไทย) |

> ค้นหา "สินค้านี้อยู่ที่ไหน" ใช้ `/inventory/balances?search=` (ไม่มี endpoint `/inventory/search` แยก)

### 2.6 Stock Documents ✅ (Phase 6 รับเข้า/เบิกจ่าย · Phase 8 โอน/คืน/ปรับยอด/กลับรายการ)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| POST | `/stock-in` | `stock.in.create` 🏭 operate | header `Idempotency-Key` (บังคับ, `[A-Za-z0-9._:-]{8,100}`) |
| POST | `/stock-out` | `stock.out.create` 🏭 operate หรือ `stock.out.self` (เบิกให้ตนเองเท่านั้น) | header `Idempotency-Key` (บังคับ) |
| GET | `/stock-out/requesters?search=` | `stock.out.create` | รายชื่อผู้เบิก (พนักงานที่ active) สำหรับฟอร์มเบิก |
| GET | `/stock-transactions` | `inventory.read` / `stock.*` | filter: type, status, warehouseId, requesterId, productId, dateFrom/To, mine, search (เลขที่/เลขอ้างอิง) — ผู้ไม่มีสิทธิ์อ่านคลังเห็นเฉพาะเอกสารของตนเอง |
| GET | `/stock-transactions/:id` | ↑ | header + items + attachments (signed URL) + `canManageAttachments` + `canReverse`; items มี from/to location, `condition`, `referenceItemId`, `returnedQuantity`, `reasonCode`, `qtyBefore/qtyAfter` |
| POST | `/stock-transactions/:id/attachments/upload-url` | ผู้สร้าง / operate คลัง | `{fileName, mimeType, sizeBytes}` → signed upload URL |
| POST | `/stock-transactions/:id/attachments/confirm` | ↑ | ตรวจ path, magic bytes (PDF/JPEG/PNG/WebP), SHA-256; ≤ 20 ไฟล์ต่อเอกสาร; audit `ATTACH` |
| DELETE | `/stock-transactions/:id/attachments/:attachmentId` | ↑ | soft delete; audit `DETACH` |
| POST | `/transfers` | `stock.transfer.create` 🏭 operate ทั้งต้นทางและปลายทาง | header `Idempotency-Key` (บังคับ) ✅ Phase 8 |
| GET | `/returns/returnable?requesterId=&productId=&assetId=&search=` | `stock.return.create` | รายการเบิก (POSTED) ที่ยังคืนไม่ครบ ของคลังที่มองเห็น ✅ Phase 8 |
| POST | `/returns` | `stock.return.create` 🏭 operate (คลังที่รับคืน) | header `Idempotency-Key` ✅ Phase 8 |
| POST | `/adjustments` | `stock.adjust.create` 🏭 adjust | header `Idempotency-Key` ✅ Phase 8 |
| POST | `/stock-transactions/:id/reverse` | `stock.reverse` (SA, IA) 🏭 adjust ทุกคลังของเอกสาร | header `Idempotency-Key`; `{reason, transactionDate?}` ✅ Phase 8 |

เอกสาร `ADJUSTMENT` (`ADJ-…`) จากการจำหน่าย asset (2.8) แสดงใน `/stock-transactions` เช่นกัน

**ใบพิมพ์:** หน้า `/stock-transactions/:id/print` ฝั่ง frontend (A4, QR `DOC:<เลขที่>`, ช่องลงนาม) — ไม่มี PDF ฝั่ง server ในเฟสนี้

**StockEngine (ทุกเอกสารสต็อก):**
1. `pg_advisory_xact_lock(Idempotency-Key)` → ถ้ามีเอกสารคีย์เดิม: `request_hash` (SHA-256 ของ JSON แบบ canonical) ตรง ⇒ `200` + header `Idempotent-Replay: true` คืนเอกสารเดิม; ไม่ตรง ⇒ `409 IDEMPOTENCY_KEY_REUSED`
2. ลำดับล็อกเดียวกันทุกเอกสาร: header → assets (`ORDER BY id`) → รายการอ้างอิง → `stock_balances` `FOR UPDATE` เรียงตาม (product, location) — ป้องกัน deadlock (ทดสอบโอน A→B และ B→A พร้อมกัน 30 คำขอ ไม่มี 40P01)
   - แต่ละบรรทัดมี `from` (ledger OUT) และ/หรือ `to` (ledger IN); บรรทัดโอนมีทั้งสองฝั่ง
   - เอกสารที่มีบรรทัดโอน: (product, slot) เป็นได้ทั้งต้นทางและปลายทางไม่ได้ (`400`)
3. ตรวจยอดด้วย Decimal (ไม่ใช้ float) → ไม่พอ ⇒ `409 INSUFFICIENT_STOCK` `details.shortages[{line, productId, locationId, available, requested}]`
4. header DRAFT + เลขที่รายปี `IN-/OUT-/TRF-/RTN-/ADJ-/CNA-/REV-YYYY-######` (V3-D; เลขเดิมแบบรายเดือนไม่เปลี่ยน) → items → ledger (trigger คำนวณ moving average) → เทียบผลกับการจำลองฝั่ง service → `POSTED`
5. ความจุ slot: `stock.capacity_mode` = `BLOCK` (`409 SLOT_CAPACITY_EXCEEDED`) / `WARN` (คืน `warnings`) / `OFF`
6. วันที่เอกสาร: ย้อนหลังได้ไม่เกิน `stock.allow_backdate_days` (ค่าเริ่มต้น 7) และห้ามอนาคต ⇒ `422 DOCUMENT_DATE_OUT_OF_RANGE`

#### Stock In — `POST /stock-in` (SA, IA, WS 🏭 operate) ✅

```http
POST /api/v1/stock-in
Idempotency-Key: 5f0c2c1e-8a4b-4b7e-9d1e-2f6a7c3b9e10
```
```json
{
  "warehouseId": "uuid",
  "transactionDate": "2026-12-10",
  "supplierId": "uuid",
  "referenceDocNo": "PO-2026-0456 / INV-7781",
  "remarks": "รับเข้ารอบเดือนธันวาคม",
  "lines": [
    { "productId": "uuid-lan", "toLocationId": "uuid-slot", "quantity": "305" },
    { "productId": "uuid-notebook", "toLocationId": "uuid-slot", "quantity": "2",
      "serialNumbers": ["5CD1234ABC", "5CD1234ABD"], "warrantyEnd": "2029-12-10" }
  ]
}
```
- SERIALIZED: `serialNumbers` ต้องมีจำนวนเท่ากับ `quantity` และไม่ซ้ำ (ซ้ำกับของเดิม ⇒ `409 DUPLICATE_SERIAL`); แตกเป็น 1 รายการต่อ serial และสร้าง `assets` (`AST-######`, สถานะ `IN_STOCK`); `warrantyEnd` ว่าง = วันที่รับ + `warranty_months` ของสินค้า
- `toLocationId` ต้องเป็น SLOT ที่เปิดอยู่ในคลังของเอกสาร; แนบไฟล์หลังสร้างผ่าน `/stock-transactions/:id/attachments/*`
- Response `201` (replay = `200` + `Idempotent-Replay: true`): รายละเอียดเอกสารเต็ม (`transactionNo` `IN-2026-000012`, `status: POSTED`, `totalQuantity`, `items[]` พร้อม `assetCode`) + `warnings[]`

#### Stock Out — `POST /stock-out` (SA, IA, WS 🏭 operate; EM เฉพาะเบิกให้ตนเอง) ✅

```json
{
  "warehouseId": "uuid",
  "requesterId": "uuid-employee",
  "departmentId": "uuid",
  "purpose": "ติดตั้งจุดแลนห้องประชุม 3",
  "lines": [
    { "productId": "uuid-lan", "fromLocationId": "uuid-slot", "quantity": "25" },
    { "productId": "uuid-notebook", "assetId": "uuid-asset", "expectedReturnAt": "2027-12-31" }
  ]
}
```
- QUANTITY: ต้องมี `fromLocationId` + `quantity`; SERIALIZED: ต้องมี `assetId` (จำนวน = 1) — asset ต้อง `IN_STOCK` ในคลังนี้ (ไม่ใช่ ⇒ `409 ASSET_NOT_AVAILABLE`) แล้วเปลี่ยนเป็น `IN_USE` + บันทึก `asset_assignments`
- ผู้มีเพียง `stock.out.self`: ไม่ส่ง `requesterId` หรือส่งเป็นตนเองเท่านั้น (`403 SELF_SERVICE_ONLY`; ปิดด้วย setting ⇒ `403 SELF_SERVICE_DISABLED`)
- `issuedBy` = ผู้ login; ไม่มีขั้นอนุมัติ — โพสต์ทันที

#### Transfer — `POST /transfers` ✅ (Phase 8)

```json
{
  "fromWarehouseId": "uuid-bkk", "toWarehouseId": "uuid-cnx",
  "transactionDate": "2026-12-10", "referenceDocNo": "REQ-77", "remarks": "เติมสต็อกสาขาเชียงใหม่",
  "lines": [
    { "productId": "uuid", "fromLocationId": "uuid", "toLocationId": "uuid", "quantity": "10" },
    { "productId": "uuid-notebook", "assetId": "uuid", "toLocationId": "uuid" }
  ]
}
```
- โอนระหว่าง slot ในคลังเดียวกัน: `fromWarehouseId = toWarehouseId`; ต้นทาง = ปลายทาง ⇒ `400`
- ทั้งเอกสารอยู่ใน transaction เดียว — ล้มกลางทาง ไม่มีอะไรเปลี่ยน
- asset ต้อง `IN_STOCK` หรือ `REPAIRED` ในคลังต้นทาง (ไม่ใช่ ⇒ `409 ASSET_NOT_AVAILABLE`); ประวัติ `TRANSFERRED`; audit `TRANSFER.POST`
- V3-C: asset ระหว่างซ่อม (REPAIR_REQUESTED / UNDER_REPAIR / WAITING_PARTS) โอนได้เฉพาะผู้มี `asset.override` พร้อม `overrideReason` (≥ 3 ตัวอักษร, ระดับเอกสาร) ⇒ ไม่เช่นนั้น `409 ASSET_IN_REPAIR`; สถานะซ่อมไม่เปลี่ยน

#### Return — `POST /returns` ✅ (Phase 8)

```json
{
  "warehouseId": "uuid",
  "requesterId": "uuid-employee",
  "lines": [
    { "referenceItemId": "uuid-issue-line", "toLocationId": "uuid-slot", "quantity": "5", "condition": "GOOD" },
    { "referenceItemId": "uuid-issue-line-notebook", "toLocationId": "uuid", "condition": "BROKEN", "remarks": "จอแตก" }
  ]
}
```
- `referenceItemId` ต้องเป็นบรรทัดของใบเบิก (`STOCK_OUT`, POSTED) ของ `requesterId` — ไม่ใช่ ⇒ `400` ที่ `lines.N.referenceItemId`
- ล็อกบรรทัดเบิก `FOR UPDATE` ก่อนตรวจ: คืนเกิน `quantity − returned_quantity` ⇒ `409 RETURN_EXCEEDS_ISSUED` `details {lines, referenceItemId, transactionNo, remaining, requested}` (คืนพร้อมกันหลายคำขอ ผ่านได้แค่เท่าที่ค้าง; DB `chk_tx_item_returned` กันซ้ำอีกชั้น)
- `returned_quantity +=` จำนวนที่คืน
- asset: ต้อง `ASSIGNED` กับผู้เบิกจากใบเบิกนั้น (ไม่ใช่ ⇒ `409 ASSET_NOT_RETURNABLE`) → ปิด assignment, สถานะ `IN_STOCK` (หรือ `DAMAGED` เมื่อสภาพ `DAMAGED/BROKEN`); ประวัติ `RETURNED`; audit `RETURN.POST`

#### Adjustment — `POST /adjustments` ✅ (Phase 8, 🏭 adjust)

```json
{
  "warehouseId": "uuid",
  "lines": [
    { "productId": "uuid", "locationId": "uuid", "newQuantity": "48", "expectedQuantity": "50",
      "reasonCode": "DAMAGED", "reason": "กล่องเปียกน้ำ 2 กล่อง" },
    { "productId": "uuid-notebook", "assetId": "uuid", "newQuantity": "0",
      "reasonCode": "LOST", "reason": "หาไม่พบหลังย้ายชั้นวาง" },
    { "productId": "uuid-notebook", "assetId": "uuid-lost", "locationId": "uuid", "newQuantity": "1",
      "reasonCode": "FOUND", "reason": "พบในห้องประชุม" }
  ]
}
```
- `reasonCode`: `DAMAGED, LOST, FOUND, DATA_CORRECTION, EXPIRED, OTHER` (`COUNT_VARIANCE` ใช้กับการตรวจนับเท่านั้น); `reason` ≥ 3 ตัวอักษร
- `expectedQuantity` (ยอดที่ผู้ใช้เห็น) ไม่ตรงกับยอดหลังล็อก ⇒ `409 BALANCE_CHANGED`; ยอดใหม่ = ยอดเดิม ⇒ `400`
- เพิ่มยอด: ledger IN ตามจำนวน (ไม่มีต้นทุน — V3)
- asset: `newQuantity 0` + `LOST` (asset → `LOST`) หรือ `1` + `FOUND` + `locationId` (LOST → `IN_STOCK`)
- Server อ่านยอดก่อน/หลังจาก ledger → `stock_adjustments` (before/after/difference); audit `STOCK_ADJUSTMENT.POST`

#### Reversal — `POST /stock-transactions/:id/reverse` ✅ (Phase 8)

```json
{ "reason": "บันทึกผิดคลัง", "transactionDate": "2026-12-10" }
```
- ออกเอกสาร `REVERSAL` (`REV-…`) ที่สลับ from/to ของทุกบรรทัดด้วยจำนวนเดิม; ต้นฉบับ → `REVERSED`; `reversal_of_id` UNIQUE — กลับรายการครั้งที่สอง (รวมพร้อมกัน) ⇒ `409 ALREADY_REVERSED`
- ปฏิเสธ `409 REVERSAL_NOT_ALLOWED` `details.reason`: `IS_REVERSAL`, `NOT_POSTED`, `HAS_RETURNS` (ใบเบิกที่มีการคืนแล้ว — กลับใบคืนก่อน), `ASSET_MOVED`, `ASSET_STATE`, `ASSET_DISPOSED`; slot ปิดใช้งาน ⇒ `409 LOCATION_INACTIVE`; ยอดไม่พอ ⇒ `409 INSUFFICIENT_STOCK`
- ผลต่อ asset: รับเข้า → `DISPOSED` + `voided_at` (serial ใช้ซ้ำได้); เบิก → ปิด assignment, `IN_STOCK`; โอน → ย้ายกลับ; คืน → เปิด assignment เดิม, `ASSIGNED`, `returned_quantity −=`; ปรับยอด/ตรวจนับ → `LOST ↔ IN_STOCK`
- audit `STOCK_TRANSACTION.REVERSE`

### 2.7 Stock Count ✅ (Phase 8)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/stock-counts` | `stock.count.manage` / `stock.count.post` / `inventory.read` 🏭 view | filter: status, warehouseId, open, search |
| GET | `/stock-counts/:id` | ↑ | header + summary + `actions` (start, count, complete, reopen, post, cancel, seeBook) |
| POST | `/stock-counts` | `stock.count.manage` 🏭 operate | `{warehouseId, scopeLocationId?, isBlind, remarks}` → DRAFT; ขอบเขตซ้อนกับใบที่เปิดอยู่ ⇒ `409 COUNT_SCOPE_BUSY` |
| POST | `/stock-counts/:id/start` | `stock.count.manage` | snapshot ยอด QUANTITY > 0 และ asset บนชั้น (IN_STOCK/DAMAGED) → IN_PROGRESS |
| GET | `/stock-counts/:id/items` | ↑ (อ่าน) | filter: search, locationId, uncounted, hasVariance; blind + ยังไม่ปิด ⇒ `systemQty/bookQty/variance*` = null |
| PATCH | `/stock-counts/:id/items` | `stock.count.manage` | bulk `{items:[{itemId, countedQty \| null, remarks?}]}` |
| POST | `/stock-counts/:id/items/scan` | `stock.count.manage` | `{locationId, code, quantity?, mode: ADD\|SET}` — code = SKU/barcode/`AST:`/serial; ของไม่อยู่ในรายการ ⇒ บรรทัด `isUnexpected`; นอกขอบเขต ⇒ `422 COUNT_ITEM_NOT_IN_SCOPE` |
| POST | `/stock-counts/:id/complete` | `stock.count.manage` | ยังมีบรรทัดไม่นับ ⇒ `409 COUNT_INCOMPLETE` → COMPLETED |
| POST | `/stock-counts/:id/reopen` | `stock.count.manage` | COMPLETED → IN_PROGRESS (นับใหม่) |
| POST | `/stock-counts/:id/post` | `stock.count.post` 🏭 adjust | สร้าง `COUNT_ADJUSTMENT` (`CNA-…`, reason `COUNT_VARIANCE`) → POSTED; ผล `{count, transactionId, transactionNo, adjustedLines, notes[]}` |
| POST | `/stock-counts/:id/cancel` | `stock.count.manage` | `{reason}` → CANCELLED |
| GET | `/stock-counts/:id/variance-report` | 🏭 | xlsx/pdf — Phase 9 (Reports) |

> **การเคลื่อนไหวระหว่างนับ:** เมื่อบันทึกการนับบรรทัดใด ระบบอ่านยอด ณ ขณะนั้น (`FOR SHARE`) เก็บเป็น `book_qty`; ผลต่าง = `counted_qty − book_qty` และตอน post ปรับจากยอดปัจจุบันด้วยผลต่างนั้น (ไม่ต่ำกว่า 0 — note `CLAMPED_TO_ZERO`) — การเคลื่อนไหวก่อนหรือหลังการนับบรรทัดนั้นจึงไม่หายและไม่ถูกนับซ้ำ; asset ที่ย้ายระหว่างนับ ⇒ note `ASSET_MOVED`; สถานะเปลี่ยนตาม trigger ในฐานข้อมูล (`COUNT_INVALID_STATUS`)

### 2.8 Assets ✅ (Phase 7, V3-C)

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/assets` | `asset.read` 🏭 / `asset.read.own` (เฉพาะที่ตนถือ) | page/pageSize/sort, filter: status, condition, productId, categoryId, itemType, warehouseId, locationId (subtree), holderId, departmentId, warranty (`ACTIVE/EXPIRING/EXPIRED/NONE`), mine, includeInactive (RETIRED/DISPOSED), search (code/serial/barcode/สินค้า/ผู้ถือ) |
| GET | `/assets/stats?warehouseId=` | ↑ | จำนวนต่อสถานะ (8 สถานะ V3), ประกันใกล้หมด/หมด, ทรัพย์สินในสถานะซ่อม, เกินกำหนดคืน |
| GET | `/assets/lookup?code=` | ↑ | สแกน QR `AST:<code>` / asset code / barcode / serial → สูงสุด 10 รายการ |
| GET | `/assets/:id` | ↑ (นอก scope = 404) | รายละเอียด + current assignment + `activeRepair` + ข้อมูลปลดระวาง (`retiredAt/retirementCode/retirementNote`) + เอกสารรับเข้า/จำหน่าย + `actions {edit, repair, retire, dispose}`; `ETag` |
| PATCH | `/assets/:id` | `asset.manage` 🏭 operate | barcode, condition, purchaseDate, warrantyStart/End, notes (ไม่ใช่สถานะ/ตำแหน่ง); `If-Match` → 412; barcode ซ้ำ 409 |
| GET | `/assets/:id/history` | ↑ | timeline จาก `asset_history` (ใหม่สุดก่อน, `limit` ≤ 500) |
| GET | `/assets/:id/assignments` | ↑ | ผู้ถือครองทั้งหมด + เอกสารเบิก/คืน + overdue |
| GET | `/assets/:id/repairs` | ↑ | ใบแจ้งซ่อมของทรัพย์สิน (`RepairSummaryDto[]`, ใหม่สุดก่อน) |
| POST | `/assets/:id/retire` | `asset.dispose` 🏭 adjust | `{code: UNREPAIRABLE|OBSOLETE|LOST|OTHER, reason, note?}` + `Idempotency-Key`; IN_STOCK → RETIRED + ADJUSTMENT OUT → `201 {asset, transactionId, transactionNo}` (replay `200`) |
| POST | `/assets/:id/dispose` | `asset.dispose` 🏭 adjust | `{method: SOLD|SCRAPPED|DONATED|WRITTEN_OFF, reason}` + `Idempotency-Key`; IN_STOCK → ADJUSTMENT OUT, RETIRED → ไม่มีเอกสาร (`transactionId/No = null`) → DISPOSED (replay `200`) |

V3 ตัด `POST /assets/:id/status` และ `POST /assets/:id/repairs` ออก: สภาพแก้ผ่าน `PATCH`, การซ่อมทั้งหมดอยู่ที่ `/repairs` (2.8.1)

ข้อผิดพลาด: `409 INVALID_ASSET_TRANSITION` (`details.from/to`), `409 ASSET_NOT_AVAILABLE` (เบิก asset ที่ไม่ใช่ IN_STOCK), `409 ASSET_IN_REPAIR` (โอนย้ายทรัพย์สินระหว่างซ่อมโดยไม่มี override)

**ป้าย QR ทรัพย์สิน:** สร้างและพิมพ์ที่ frontend (`/assets/labels?ids=…`, A4 3 คอลัมน์, สูงสุด 60 ป้าย) เหมือนป้ายตำแหน่ง — ไม่มี endpoint PNG ฝั่ง server; ปุ่ม **สแกน** รับ `AST:` และ serial ด้วย

> การจ่าย/คืน asset ทำผ่าน `/stock-out` และ `/returns` เท่านั้น เพื่อให้ ledger และ assignment ตรงกันเสมอ

### 2.8.1 Repair Management ✅ (V3-C)

ผู้เห็นใบแจ้งซ่อม: `repair.read` = ทุกใบของคลังที่ดูได้; ทุกคน = ใบที่ตนแจ้งหรือได้รับมอบหมาย (นอกขอบเขต = 404). การซ่อมไม่ขยับสต็อก จึงใช้สิทธิ์คลังระดับ "ดู"

| Method | Path | Permission | หมายเหตุ |
|---|---|---|---|
| GET | `/repairs` | `repair.*` ใดก็ได้ | page/pageSize/sort (`reportedAt, repairNo, priority, dueAt, status, completedAt`), filter: status, active, overdue, mine, assignedToMe, priority, problemType, warehouseId, assetId, technicianId, search |
| GET | `/repairs/stats?warehouseId=` | `repair.read` | จำนวนต่อสถานะ, เกินกำหนด, ชั่วโมงเฉลี่ยจนซ่อมเสร็จ, ทรัพย์สินที่ซ่อมบ่อย 10 อันดับ |
| GET | `/repairs/technicians?search=&warehouseId=` | `repair.assign` / `repair.manage` | ผู้ใช้ที่มี `repair.manage` พร้อมจำนวนงานค้าง |
| POST | `/repairs` | `repair.request` | `{assetId, problemType, priority?, problemDetail}` → `201 RepairDetailDto` (`REP-YYYY-######`, `dueAt` ตาม SLA); ผู้ถือครองหรือเจ้าหน้าที่ที่ดูคลังได้ |
| GET | `/repairs/:id` | ↑ | รายละเอียด + `statusHistory` + `logs` (อะไหล่) + `actions` + ผู้ถือครองของทรัพย์สิน; `ETag` |
| POST | `/repairs/:id/receive` | `repair.manage` / `repair.assign` | `{technicianId?, remark?}` REPAIR_REQUESTED → RECEIVED (ช่างรับเองถ้าไม่ระบุ) |
| POST | `/repairs/:id/assign` | `repair.assign` | `{technicianId, remark?}` ระหว่างที่ยัง active |
| POST | `/repairs/:id/start` | `repair.manage` | `{vendorName?, supplierId?, isWarrantyClaim?, remark?}` RECEIVED / WAITING_PARTS → UNDER_REPAIR |
| POST | `/repairs/:id/wait-parts` | `repair.manage` | UNDER_REPAIR → WAITING_PARTS |
| POST | `/repairs/:id/complete` | `repair.manage` | `{outcome: REPAIRED|NOT_REPAIRED, conditionAfter, result, remark?}` → COMPLETED |
| POST | `/repairs/:id/close` | `repair.close` | COMPLETED → CLOSED (ทรัพย์สินกลับผู้ถือครอง / ชั้นวาง) |
| POST | `/repairs/:id/cancel` | `repair.manage` / `repair.assign` / ผู้แจ้ง (เฉพาะ REPAIR_REQUESTED) | `{reason}` → CANCELLED |
| POST | `/repairs/:id/logs` | `repair.manage` | `{inspectedAt?, findings?, actionTaken?, result?, remarks?, parts?: [{partName, quantity > 0, unit?, productId?}]}` (≤ 50 อะไหล่, ไม่มีราคา) → `201` |
| GET / POST / DELETE | `/repairs/:id/attachments` (+ `/upload-url`, `/:attachmentId`) | อ่าน: ผู้เห็นใบ; เขียน: ช่าง/ผู้มอบหมาย/ผู้แจ้ง ระหว่างยังไม่ปิด | signed upload แบบเดียวกับเอกสารสต็อก + `tag: BEFORE|AFTER` |

ข้อผิดพลาด: `409 REPAIR_ALREADY_OPEN` (มีใบที่ยัง active), `409 REPAIR_INVALID_STATUS` (`details.repairNo/status`), `409 INVALID_ASSET_TRANSITION`, `422` อะไหล่จำนวน ≤ 0 จากฐานข้อมูล

### 2.8.2 Notifications ✅ (V3-C, in-app)

| Method | Path | หมายเหตุ |
|---|---|---|
| GET | `/notifications?unread=&page=&pageSize=` | ของผู้ใช้ปัจจุบัน ใหม่สุดก่อน |
| GET | `/notifications/unread-count` | `{unread}` — หน้าเว็บ poll ทุก 60 วินาที |
| POST | `/notifications/:id/read` | `200 NotificationDto` (ของคนอื่น = 404) |
| POST | `/notifications/read-all` | `204` |

### 2.9 Attachments

> Phase 4 ใช้กลไกเดียวกันเฉพาะรูปสินค้า (`/products/:id/image*` ใน 2.3); Phase 6 ใช้ endpoint ผูกกับเอกสาร (`/stock-transactions/:id/attachments/*` ใน 2.6) — endpoint ทั่วไปด้านล่างจะใช้เมื่อมี entity อื่นต้องแนบไฟล์ (Phase 7+)

| Method | Path | หมายเหตุ |
|---|---|---|
| POST | `/attachments/upload-url` | `{entityType, fileName, mimeType, sizeBytes}` → `{attachmentId, uploadUrl, expiresIn}` (signed, 5 นาที) |
| POST | `/attachments/:id/confirm` | ตรวจขนาด, magic bytes, SHA-256 → active |
| POST | `/attachments/:id/link` | `{entityId}` (หรือส่ง `attachmentIds` ตอนสร้างเอกสาร) |
| GET | `/attachments/:id/download-url` | signed URL 60 วินาที ตามสิทธิ์ entity |
| DELETE | `/attachments/:id` | soft delete (เอกสาร POSTED ลบไม่ได้) |

### 2.10 Dashboard ✅ (Phase 9, V3-D)

ต้องมี `dashboard.read` · ทุก endpoint รับ `?warehouseId=` (ไม่ส่ง = ทุกคลังที่ผู้ใช้ **ดู** ได้; คลังนอกสิทธิ์ = 403 `WAREHOUSE_ACCESS_DENIED`)
ตัวเลขทุกตัวคำนวณจาก `stock_balances` / `stock_ledger` (ไม่มีตารางสรุปแยก) — ทดสอบด้วย golden dataset ว่าตรงกับผลรวม ledger ทุก role

| GET | Response |
|---|---|
| `/dashboard/summary` | activeProducts, newProductsThisMonth, productsInStock, totalStockQty, totalWarehouses, branchCount, documentsThisMonth, lowStockCount, outOfStockCount, monthStockInQty, monthStockOutQty, lotsInStock (Phase 6); ครุภัณฑ์ totalAssets / assetsInStock / assignedAssets / assetsInRepair / assetsUnderRepair / assetsWaitingParts / assetsRetired / assetsDisposed, warrantyExpiring; `repairs {total, pending, inProgress, waitingParts, completed, overdue}` (= `null` ถ้าไม่มี `repair.read`) |
| `/dashboard/stock-distribution?by=CATEGORY\|WAREHOUSE&limit=` | จำนวนคงเหลือแยกหมวดหมู่หรือคลัง (กลุ่มที่เกิน limit รวมเป็น "อื่น ๆ") |
| `/dashboard/repairs?months=12&limit=` (ต้องมี `repair.read` ด้วย) | Repair Dashboard: KPI, แจ้งซ่อม/ซ่อมเสร็จรายเดือน, ตามประเภทปัญหา, ครุภัณฑ์ที่ซ่อมบ่อย, ใบแจ้งซ่อมล่าสุด, เวลาซ่อมเฉลี่ย; Phase 6: `byCategory [{categoryId, code, name, requests, repairedAssets, assets, failureRate}]`, `topParts [{productId, sku, name, unit, quantity, repairs}]` |
| `/dashboard/lot-balances?limit=` (Phase 6) | `[{lotId, lotNo, productId, sku, productName, unit, warehouseCode, quantity, receivedAt, warrantyEnd}]` Lot ที่มียอดมากสุดก่อน |
| `/dashboard/asset-breakdown?by=CATEGORY\|DEPARTMENT&limit=` (Phase 6) | `[{id, code, name, total, inStock, assigned, inRepair, damaged}]` ครุภัณฑ์ที่ไม่ปลดระวาง/จำหน่าย; DEPARTMENT = แผนกของผู้ถือครอง (`id = null` = ไม่มีผู้ถือ) |
| `/dashboard/asset-activities?limit=` | เหตุการณ์ครุภัณฑ์ล่าสุด (รับเข้า เบิก คืน โอน ซ่อม ปลดระวาง จำหน่าย) ในคลังที่เห็น |
| `/dashboard/monthly-movement?months=12` (1–24) | `[{month:'YYYY-MM', receivedQty, receivedValue, issuedQty, issuedValue, returnedQty, returnedValue, otherValue, netValue}]` เดือนตามเวลา Bangkok, เดือนที่ไม่มีรายการ = 0 |
| `/dashboard/top-issued?days=30&limit=10` | `[{productId, sku, name, nameTh, unit, quantity, value, documents}]` จาก ledger STOCK_OUT |
| `/dashboard/asset-status` | `[{status, count}]` ครบ 8 สถานะ |
| `/dashboard/low-stock?limit=10` | `{total, items:[{productId, sku, productName, unit, onHand, minStock, suggestedQty, stockStatus}]}` (กฎเดียวกับรายงาน low-stock) |
| `/dashboard/recent-activities?limit=10&type=` | เอกสาร POSTED ล่าสุดที่มีคลังต้นทาง/ปลายทางอยู่ในสิทธิ์; `type` = STOCK_IN / STOCK_OUT / RETURN / TRANSFER (ไม่ส่ง = ทุกประเภท) |
| `/dashboard/warranty-expiring?days=&limit=` | `{days, expiringCount, expiredCount, items}` (days ค่าเริ่มต้น `asset.warranty_alert_days`) |

### 2.11 Reports ✅ (Phase 9, V3-D: 27 รายงาน, ASSET HUB Phase 6: 32 รายงาน)

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| GET | `/reports` | `report.read` หรือ `stock.out.self` | catalogue: รายงานที่ผู้ใช้เปิดได้ + `group` (INVENTORY / ASSET / REPAIR / SYSTEM) + filters + columns + `limits {syncRows, pdfRows, xlsxRows}` + `canExport`; รายงานงานซ่อมต้องมี `repair.read` เพิ่ม (ไม่มี = ไม่แสดง, เปิดตรง = 403) |
| GET | `/reports/:key?…filters&page&pageSize` | เหมือนข้างบน (พนักงานเปิดได้เฉพาะ `employee-issues` ของตนเอง) | preview แบบแบ่งหน้า (≤ 200/หน้า) + `totals` ของทุกแถวที่ตรงเงื่อนไข; อ่านใน REPEATABLE READ เดียวกัน |
| GET | `/reports/:key/export?format=xlsx\|csv\|pdf&…filters` | `report.export` | ดาวน์โหลดทันทีถ้า ≤ `REPORT_SYNC_MAX_ROWS` (5,000) — header `X-Report-Rows`; เกิน → 422 `REPORT_TOO_LARGE` `details {count, limit, format, async, formatLimit}` |
| POST | `/reports/jobs` | `report.export` | `{reportKey, format, filters}` → 201 job `QUEUED` (ขอบเขตคลังของผู้สั่งถูก "แช่แข็ง" ไว้ในงาน) |
| GET | `/reports/jobs` · `/reports/jobs/:id` | `report.export` | งานของตนเองเท่านั้น (คนอื่น = 404) · สถานะ QUEUED → RUNNING → DONE/FAILED |
| GET | `/reports/jobs/:id/download` | `report.export` | ไฟล์ (ยังไม่เสร็จ = 409 `REPORT_JOB_NOT_READY`); เก็บ `REPORT_JOB_TTL_HOURS` (24 ชม.) แล้วลบ |

| key | Filters | ที่มาของข้อมูล |
|---|---|---|
| `stock-balance` | warehouseId, categoryId (รวมหมวดย่อย), itemType, asOfDate, search | `stock_balances`; ถ้ามี asOfDate = แถว ledger ล่าสุดของแต่ละ (slot, สินค้า) ก่อนสิ้นวันนั้น (เวลา Bangkok) |
| `stock-movement` | warehouseId, productId, transactionType, dateFrom/dateTo (วันที่ post, Bangkok), search | `stock_ledger` (ยอดก่อน/หลัง) |
| `stock-in` | warehouseId, supplierId, dateFrom/dateTo (วันที่เอกสาร), search | เอกสาร STOCK_IN ที่ POSTED |
| `stock-out` | warehouseId, employeeId, departmentId, dateFrom/dateTo, search | เอกสาร STOCK_OUT ที่ POSTED |
| `assets` | warehouseId, assetStatus, warrantyState, departmentId, employeeId, search | `assets` + ผู้ถือครองปัจจุบัน |
| `employee-issues` | employeeId, departmentId, dateFrom/dateTo, outstandingOnly | บรรทัดเบิก − คืน (พนักงาน: ของตนเองเท่านั้น) |
| `warehouses` | warehouseId | สรุปต่อคลัง: slot ใช้/ว่าง, สินค้า, จำนวน |
| `slots` | warehouseId, slotState (EMPTY/IN_USE/FULL), search | ความจุ vs ยอดใน slot |
| `low-stock` | warehouseId, categoryId, itemType, stockStatus | ยอดรวม ≤ `min_stock` (0 = หมด) + จำนวนแนะนำสั่ง |
| `stock-summary` | warehouseId, categoryId, itemType, groupBy (PRODUCT/WAREHOUSE/CATEGORY), asOfDate | สรุปจำนวนคงเหลือตามกลุ่ม (จำนวนคลัง/ตำแหน่ง/สินค้า) — แทน `stock-valuation` เดิม (V3) |
| `stock-returns` *(V3-D)* | warehouseId, employeeId, departmentId, dateFrom/dateTo, search | บรรทัดเอกสาร RETURN + เอกสารเบิกอ้างอิง + สภาพตอนคืน |
| `stock-transfers` *(V3-D)* | warehouseId (ต้นทางหรือปลายทาง), productId, dateFrom/dateTo, search | บรรทัดเอกสาร TRANSFER จากคลัง/ตำแหน่ง → คลัง/ตำแหน่ง |
| `stock-adjustments` *(V3-D)* | warehouseId, productId, dateFrom/dateTo, search | บรรทัด ADJUSTMENT / COUNT_ADJUSTMENT + เหตุผล + ยอดก่อน/หลัง |
| `stock-counts` *(V3-D)* | warehouseId, countStatus, dateFrom/dateTo, search | ใบตรวจนับ: จำนวนรายการ, นับแล้ว, มีผลต่าง, ผลต่างรวม (+/−) |
| `asset-status` *(V3-D)* | groupBy (WAREHOUSE ค่าเริ่มต้น/CATEGORY/PRODUCT), warehouseId, categoryId, productId | จำนวนครุภัณฑ์ 8 สถานะต่อกลุ่ม |
| `asset-assignments` *(V3-D)* | warehouseId, employeeId, departmentId, dateFrom/dateTo, outstandingOnly, search | การส่งมอบครุภัณฑ์ + สถานะ OPEN / OVERDUE / RETURNED |
| `asset-returns` *(V3-D)* | warehouseId, employeeId, departmentId, dateFrom/dateTo, search | การคืนครุภัณฑ์ จำนวนวันที่ถือครอง สภาพตอนเบิก/คืน |
| `asset-locations` *(V3-D)* | warehouseId, dateFrom/dateTo, search | ประวัติการเคลื่อนย้าย (RECEIVED/ASSIGNED/RETURNED/TRANSFERRED/ADJUSTED/RETIRED/DISPOSED) จาก `asset_history` |
| `asset-disposals` *(V3-D)* | warehouseId, dateFrom/dateTo, search | ครุภัณฑ์ที่ปลดระวาง/จำหน่าย สาเหตุ วิธี และเอกสารที่เกี่ยวข้อง |
| `repair-requests` *(V3-D)* | warehouseId, repairStatus, priority, problemType, technicianId, departmentId, dateFrom/dateTo, activeOnly, search | ใบแจ้งซ่อม + overdue |
| `repair-status` *(V3-D)* | warehouseId, dateFrom/dateTo | จำนวนใบแจ้งซ่อมแต่ละสถานะต่อคลัง |
| `repair-history` *(V3-D)* | warehouseId, dateFrom/dateTo, search | ประวัติการเปลี่ยนสถานะงานซ่อม |
| `repair-by-technician` *(V3-D)* | warehouseId, dateFrom/dateTo | ภาระงานต่อช่าง: ทั้งหมด ค้าง ซ่อมเสร็จ ซ่อมได้/ไม่ได้ เกินกำหนด เวลาเฉลี่ย |
| `repair-by-department` *(V3-D)* | warehouseId, dateFrom/dateTo | เหมือนข้างบน แยกตามแผนกผู้แจ้ง |
| `frequent-repairs` *(V3-D)* | warehouseId, dateFrom/dateTo | ครุภัณฑ์ที่แจ้งซ่อมบ่อย (≥ 1 ครั้ง) เรียงจากมากไปน้อย |
| `repair-duration` *(V3-D)* | warehouseId, problemType, priority, dateFrom/dateTo | เวลารับงาน/ซ่อมเฉลี่ย ต่ำสุด สูงสุด (ชั่วโมง ทศนิยม 1 ตำแหน่ง) และ % ทันกำหนด แยกประเภทปัญหา × ความเร่งด่วน |
| `overdue-repairs` *(V3-D)* | warehouseId, priority, technicianId | ใบที่ยัง active และเลย `due_at` + ชั่วโมงที่เกิน |
| `stock-by-lot` *(Phase 6)* | warehouseId, categoryId, itemType, productId, lotId, supplierId, search | `lot_balances` > 0 ต่อ Lot × ตำแหน่ง + ใบรับ ผู้จำหน่าย วันหมดประกัน |
| `assets-by-department` *(Phase 6)* | warehouseId, categoryId, itemType, productId, departmentId | จำนวนครุภัณฑ์ต่อสถานะ แยกแผนกของผู้ถือครองปัจจุบัน (ไม่มีผู้ถือ = 1 แถว) |
| `warranty-expiring` *(Phase 6)* | warehouseId, warrantyState (EXPIRING ค่าเริ่มต้น/EXPIRED/ACTIVE), dateFrom/dateTo (วันหมดประกัน), departmentId, categoryId, productId, lotId, search | ครุภัณฑ์ (ไม่รวมปลดระวาง/จำหน่าย) + จำนวนวันที่เหลือ |
| `repair-parts` *(Phase 6)* | warehouseId, dateFrom/dateTo, categoryId, productId, lotId, technicianId, search | บรรทัดเบิกอะไหล่ (STOCK_OUT ผูกงานซ่อม): เบิก คืน ใช้จริง (เอกสารที่ยกเลิก = 0) |
| `audit-logs` *(Phase 6, ต้องมี `audit.read`)* | dateFrom/dateTo, warehouseId, employeeId (ผู้ดำเนินการ), search | `audit_logs`: เวลา ผู้ทำ การกระทำ ข้อมูล IP request id (ไม่มีค่าเก่า/ใหม่) |

- **CSV (Phase 6):** `format=csv` ได้ตารางข้อมูลล้วน (หัวคอลัมน์ตามภาษา, ไม่มีหัวรายงาน/แถวรวม), UTF-8 BOM, CRLF, RFC 4180; ข้อความที่ขึ้นต้นด้วย `= + - @` tab CR ได้ `'` นำหน้า (กัน formula injection); จำกัดแถวเท่า xlsx
- **Lot (Phase 6):** `lotId` + คอลัมน์ `lot_no` ใน `stock-movement`, `stock-in`, `stock-out`, `assets`

- **เรียงลำดับ (V3-D):** ทุกรายงานรับ `sort=<column>` หรือ `sort=-<column>` (มากไปน้อย) — ต้องเป็นคีย์คอลัมน์ของรายงานนั้น (ไม่ตรง = ใช้ลำดับเริ่มต้น); ใช้ได้ทั้ง preview, export และงาน export ในหน้าจอคลิกหัวคอลัมน์
- `assets` และ `employee-issues` อยู่กลุ่ม ASSET; รายงาน inventory 13 (นับ `stock-summary` เพิ่มจาก 11 ใน spec, + `stock-by-lot`), asset 9, repair 9, system 1

- ไฟล์: หัวรายงาน = ชื่อบริษัท (`company.name_th`/`company.name`), ชื่อรายงาน, เงื่อนไขที่เลือก (แสดงเป็นรหัส+ชื่อ), เวลาที่สร้าง + ผู้สร้าง; แถวรวมท้าย; วันที่ภาษาไทยเป็น พ.ศ. (`Accept-Language: th`)
- PDF: A4 (รายงานกว้างเป็นแนวนอน), ฟอนต์ **Sarabun** ฝังในไฟล์ (`backend/assets/fonts`, SIL OFL), หัวตารางซ้ำทุกหน้า, "หน้า x / y"; จำกัด `REPORT_PDF_MAX_ROWS` (10,000) · XLSX จำกัด `REPORT_XLSX_MAX_ROWS` (200,000)
- ทุกการ export (ตรง/งาน) บันทึก audit `REPORT.EXPORT`
- Performance (ทดสอบ 100,000 แถว ledger): ทุกรายงาน + dashboard < 2 วินาที (วัดได้ ≤ ~155 ms), export xlsx 5,000 แถว < 2 วินาที, งาน xlsx 100k แถว ~11 วินาที

### 2.12 Audit, Settings, Health

| Method | Path | Permission |
|---|---|---|
| GET | `/audit-logs` | SA, IA — filter actor, action, entityType, entityId, date |
| GET | `/settings` / PATCH `/settings/:key` | SA (public keys อ่านได้ทุก role) |
| GET | `/health` | public — ตรวจการเชื่อมต่อ DB (ใช้กับ Docker HEALTHCHECK / readiness) |
| GET | `/health/live` | public — process ยังทำงาน ไม่แตะ DB (liveness) |
| GET | `/health/stock-integrity` | SA — นับ `v_stock_reconciliation` + `v_asset_balance_mismatch` |

## 3. Permission Codes (roles.permissions)

```
user.read  user.manage  role.manage  settings.manage  audit.read
master.read  master.manage
product.read product.manage product.import
warehouse.read warehouse.manage location.manage
inventory.read
stock.in.create  stock.out.create  stock.out.self
stock.transfer.create  stock.return.create
stock.adjust.create  stock.reverse
stock.count.manage  stock.count.post
asset.read  asset.read.own  asset.manage  asset.issue  asset.dispose  asset.override
repair.request  repair.read  repair.manage  repair.assign  repair.close
dashboard.read  report.read  report.export
```

## 4. Swagger Implementation Notes

- `@nestjs/swagger` + `@ApiTags` ต่อโมดูล, `@ApiBearerAuth()`, `@ApiHeader({ name: 'Idempotency-Key' })`
- DTO ทุกตัวมี `@ApiProperty({ example })` เพื่อให้ Swagger พร้อมทดสอบ
- Error schema `ApiErrorDto` แนบทุก endpoint (`@ApiConflictResponse` ฯลฯ)
- `npm run openapi:export` (backend) → `backend/openapi.json` → `npm run api:types` (frontend) → `frontend/src/api/schema.d.ts` (openapi-typescript); CI fail ถ้าไฟล์ทั้งสองไม่ตรงกับโค้ด
- `user.read` เพิ่มใน Phase 3 ผ่าน data migration `0012` (role ที่มีอยู่แล้วอาจถูกปรับสิทธิ์โดยผู้ดูแล จึงไม่เขียนทับทั้งชุด)
