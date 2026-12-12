# 01 — System Architecture

> Enterprise Inventory & Asset Management System (IAMS)
> Phase 1: System Analysis & Architecture

## 1. Requirement Analysis Summary

| กลุ่ม | ประเด็นสำคัญ | ผลต่อการออกแบบ |
|---|---|---|
| สินค้า 5 ประเภท | IT Equipment, Spare Parts, Office Supplies, Consumables, Tools & Equipment | `item_type` enum บน `categories` และ `products` (denormalised เพื่อ filter เร็ว) |
| Tracking 2 แบบ | QUANTITY / SERIALIZED | `products.tracking_type`; SERIALIZED ทุกชิ้นมีแถวใน `assets`, ทุกบรรทัดเอกสารมี `quantity = 1` |
| Multi-warehouse / Multi-branch | ยอดแยกคลัง, ผู้ดูแลคลัง, สิทธิ์ระดับคลัง | `warehouses.branch_code`, `warehouses.manager_id`, ตาราง `user_warehouse_access` |
| Location 5 ระดับ | Warehouse > Zone > Rack > Shelf > Slot | `warehouse_locations` (adjacency list + materialised path), เก็บ stock ได้เฉพาะ `SLOT` |
| ไม่มี Approval | เบิกได้ทันที แต่ต้องควบคุมสิทธิ์และ audit | เอกสาร `DRAFT → POSTED` ในคำสั่งเดียว (ไม่มีขั้นอนุมัติ), RBAC + warehouse permission + `audit_logs` |
| ความถูกต้องของสต็อก | ห้ามติดลบ, ledger immutable, reversal, atomic, row lock | **Ledger-first design**: ทุกการเปลี่ยนยอดต้องผ่าน `stock_ledger` ซึ่ง trigger ล็อกและอัปเดต `stock_balances` ในธุรกรรมเดียวกัน |
| ทรัพย์สิน | Asset code, holder, ประวัติ, ประกัน, ปลดระวาง, จำหน่าย; 8 สถานะ (V3) | `assets`, `asset_assignments` (partial unique: 1 ผู้ถือต่อครั้ง), `asset_history` |
| งานแจ้งซ่อม (V3) | พนักงานแจ้งเอง, ช่าง, 7 สถานะ, SLA/overdue, บันทึกซ่อม + อะไหล่, ไฟล์ก่อน/หลังซ่อม, แจ้งเตือนในระบบ | `repair_requests` (partial unique: ใบ active 1 ใบต่อ asset), `repair_status_history`, `repair_logs`, `repair_log_parts`, `notifications` |

### สมมติฐาน (Assumptions) — ยืนยันได้ก่อนเริ่ม Phase 2

1. **พนักงาน = users**: พนักงานที่เบิกของเก็บในตาราง `users` (role `EMPLOYEE`); พนักงานที่ไม่มีบัญชี login ได้ (`auth_user_id = NULL`) เพื่อให้ Warehouse Staff เบิกแทนได้
2. **Quantity only (V3)**: ระบบเก็บเฉพาะจำนวน — ไม่มีราคา ต้นทุน หรือมูลค่าในฐานข้อมูล API หน้าจอ และรายงาน (ดู `docs/12-v3-change-spec.md`)
3. **ไม่มี Lot/Expiry** ใน MVP (เพิ่มได้ภายหลังโดยเพิ่ม `lot_no` ใน balance key)
4. **ไม่มีสถานะ In-Transit** ในการโอน: การโอนตัดต้นทาง/เพิ่มปลายทางทันทีแบบ atomic ตาม requirement
5. **การยกเลิกเอกสาร** ที่ POSTED แล้วทำได้ด้วย REVERSAL เท่านั้น (สิทธิ์ Inventory Admin ขึ้นไป)
6. **ภาษา**: UI ภาษาไทยเป็นค่าเริ่มต้น สลับเป็นอังกฤษได้; ข้อมูล master มี `name` / `name_th`
7. **Timezone**: เก็บเป็น `timestamptz` (UTC) แสดงผล `Asia/Bangkok`

## 2. High-Level Architecture

```mermaid
flowchart LR
  subgraph Client["Client (Browser / Mobile Web)"]
    SPA["React + TypeScript SPA<br/>Tailwind + shadcn/ui<br/>TanStack Query · React Hook Form · Zod<br/>i18next (th/en) · QR Scanner"]
  end

  subgraph Supabase["Supabase (Managed)"]
    AUTH["Supabase Auth<br/>(JWT, email/password, SSO-ready)"]
    STORAGE["Supabase Storage<br/>buckets: product-images, documents, asset-files"]
  end

  subgraph API["Backend — Docker container"]
    NEST["NestJS REST API /api/v1<br/>Swagger /api/docs"]
    GUARDS["Guards: JwtAuth → Roles/Permissions → WarehouseAccess"]
    SVC["Domain Services<br/>Stock Engine · Asset · Count · Report"]
    JOBS["Scheduled jobs<br/>(reconciliation, low-stock, warranty alerts)"]
  end

  DB[("PostgreSQL 15+<br/>constraints · triggers · views")]
  LOG["Logging / Monitoring<br/>pino JSON → stdout → Cloud logs<br/>Sentry (errors)"]
  BK["Backups<br/>PITR + daily pg_dump → object storage"]

  SPA -- "1. sign in" --> AUTH
  SPA -- "2. Bearer JWT (REST)" --> NEST
  SPA -- "signed URL upload/download" --> STORAGE
  NEST --> GUARDS --> SVC --> DB
  NEST -- "verify JWT (JWKS / secret)" --> AUTH
  SVC -- "service role: create signed URLs, validate files" --> STORAGE
  JOBS --> DB
  NEST --> LOG
  DB --> BK
```

### หลักการสำคัญ

| หลักการ | รายละเอียด |
|---|---|
| **Database is the last line of defence** | กฎสำคัญ (ห้ามติดลบ, ledger immutable, 1 asset 1 holder, ห้ามโพสต์ซ้ำ) ถูก enforce ทั้งใน Service และใน DB (CHECK / UNIQUE / trigger) ทดสอบแล้วใน `docs/database/schema-verification.sql` |
| **Single write path for stock** | Service ไม่เขียน `stock_balances` ตรง; insert `stock_ledger` → trigger `fn_ledger_apply()` ล็อกแถว balance (`FOR UPDATE`), ตรวจยอด, อัปเดต balance |
| **One DB transaction per business document** | สร้างหัวเอกสาร + รายการ + ledger + asset updates + audit log ใน `BEGIN … COMMIT` เดียว (isolation READ COMMITTED + row locks) |
| **Deterministic lock ordering** | Service ล็อก balance/asset rows เรียงตาม `(product_id, location_id)` / `asset_id` ก่อนเขียน เพื่อป้องกัน deadlock |
| **Idempotency** | Client ส่ง `Idempotency-Key` header (UUID) ทุก POST ที่สร้างเอกสาร; เก็บใน `stock_transactions.idempotency_key UNIQUE` — ส่งซ้ำได้ผลเดิม |
| **Stateless API** | JWT ทุก request, scale แนวนอนได้ |
| **Modular monolith** | NestJS แยก module ตาม bounded context, ไม่ต้องจัดการ distributed transaction |

## 3. Backend Module Structure (NestJS)

```
backend/
├── migrations/                      # SQL migrations (node-pg-migrate) — equal to docs/database/schema.sql
├── scripts/                         # db-reset, migration runner (db-verify: src/database/run-verify.ts)
├── src/
│   ├── main.ts                      # bootstrap, helmet, CORS, ValidationPipe, Swagger
│   ├── app.module.ts
│   ├── config/                      # @nestjs/config + Joi schema validation of env
│   ├── database/
│   │   ├── seeds/
│   │   └── database.module.ts       # pg Pool + TransactionManager (withTransaction)
│   ├── common/
│   │   ├── guards/                  # JwtAuthGuard, PermissionsGuard, WarehouseAccessGuard
│   │   ├── decorators/              # @CurrentUser, @Permissions, @WarehouseParam, @Public
│   │   ├── interceptors/            # AuditInterceptor, RequestIdInterceptor, Transform
│   │   ├── filters/                 # AllExceptionsFilter: maps PG errors → API error codes
│   │   ├── pipes/                   # ParseUUID, Zod/class-validator
│   │   └── dto/                     # PaginationQueryDto, PageResponse<T>
│   └── modules/
│       ├── auth/                    # /auth/me, token verification, Supabase admin
│       ├── users/                   # users, roles, warehouse access
│       ├── departments/
│       ├── master-data/             # categories, units, suppliers
│       ├── products/                # CRUD, import/export Excel, images
│       ├── warehouses/              # warehouses + locations tree + QR
│       ├── inventory/               # balances, ledger queries, search by location
│       ├── stock-engine/            # ★ core: post(), reverse(), locking, numbering
│       ├── stock-in/
│       ├── stock-out/
│       ├── transfers/
│       ├── returns/
│       ├── adjustments/
│       ├── stock-counts/
│       ├── assets/                  # assets, assignments, retire, disposal, history
│       ├── repairs/                 # V3: repair requests, state machine, technicians, logs, files
│       ├── notifications/           # V3: in-app notifications (bell)
│       ├── attachments/             # signed upload URL, verify, link
│       ├── dashboard/
│       ├── reports/                 # dashboard + 27 reports (inventory/asset/repair), xlsx/pdf (Thai font), jobs
│       ├── audit/
│       └── settings/
└── test/                            # Jest unit + Supertest integration (Testcontainers PG)
```

**Stock Engine** เป็นหัวใจของระบบ — ทุกโมดูลเอกสาร (stock-in/out/transfer/return/adjustment/count) แปลงคำขอเป็น `PostingCommand` แล้วเรียก `StockEngine.post()`:

```
PostingCommand {
  type, warehouseId, toWarehouseId?, header fields...,
  lines: [{ productId, assetId?, serialNumber?, fromLocationId?, toLocationId?, quantity }]
}
StockEngine.post(cmd, actor, idempotencyKey):
  BEGIN
   1. idempotency check (SELECT by key → return existing)
   2. validate master data (active product/location, tracking rules, warehouse access)
   3. lock balances   SELECT … FOR UPDATE ORDER BY product_id, location_id
      lock assets     SELECT … FOR UPDATE ORDER BY id
   4. business validation (qty available, asset status, capacity)
   5. insert header (DRAFT) + items, number = fn_next_document_no(prefix)
   6. update header → POSTED
   7. insert ledger rows (OUT first, then IN)  → trigger updates balances
   8. asset side-effects (status, location, holder, assignments, history)
   9. audit log
  COMMIT
```

## 4. Frontend Structure (React + TypeScript)

```
frontend/
├── src/
│   ├── main.tsx / App.tsx
│   ├── lib/                 # supabase client, api client (axios + interceptors), queryClient
│   ├── i18n/                # th.json, en.json
│   ├── components/
│   │   ├── ui/              # shadcn/ui generated
│   │   ├── layout/          # AppShell, Sidebar, Topbar, Breadcrumb
│   │   ├── data-table/      # TanStack Table: server pagination, sort, filters, column toggle
│   │   ├── forms/           # ProductPicker, LocationPicker (tree), AssetPicker, UserPicker
│   │   ├── qr/              # QrScanner (html5-qrcode), QrLabel (print)
│   │   └── charts/          # Recharts wrappers
│   ├── features/            # mirrors backend modules (api hooks + pages + schemas)
│   │   ├── auth/ dashboard/ products/ warehouses/ inventory/
│   │   ├── stock-in/ stock-out/ transfers/ returns/ adjustments/ stock-counts/
│   │   ├── assets/ reports/ users/ master-data/ settings/ audit/
│   ├── routes/              # React Router with permission-guarded routes
│   └── types/api.ts         # generated from OpenAPI (openapi-typescript) — single source of truth
```

**Schema/API/Frontend consistency**: Backend DTO → Swagger (OpenAPI 3.0) → `openapi-typescript` สร้าง `types/api.ts` ใน CI; ถ้า type ไม่ตรง build ล้ม

## 5. Security Architecture

| ชั้น | กลไก |
|---|---|
| Authentication | Supabase Auth (email/password + optional Google/Azure AD SSO); Backend ตรวจ JWT signature/exp/aud; map `sub` → `users.auth_user_id`; user `is_active=false` ถูกปฏิเสธ |
| Authorization (RBAC) | `roles.permissions` (jsonb array) + `@Permissions('stock.out.create')` guard |
| Warehouse-level | `WarehouseAccessGuard` ตรวจ `user_warehouse_access` (`can_view`/`can_operate`/`can_adjust`); Super Admin / Inventory Admin = ทุกคลัง; query list ถูก filter ด้วย warehouse ids ที่มีสิทธิ์ |
| Input validation | `class-validator` DTO + whitelist/forbidNonWhitelisted; numeric เป็น string decimal (ไม่ใช่ float) → `Decimal.js` |
| SQL injection | parameterised queries เท่านั้น |
| File upload | ผ่าน signed upload URL, bucket private, จำกัด MIME + ขนาด 20 MB (DB CHECK ด้วย), ตรวจ magic bytes + SHA-256 หลังอัปโหลด, ชื่อไฟล์ใหม่เป็น UUID |
| Transport / headers | HTTPS, Helmet, CORS allowlist, rate limit (`@nestjs/throttler`) |
| Secrets | `.env` (ไม่ commit), `SUPABASE_SERVICE_ROLE_KEY` อยู่ฝั่ง backend เท่านั้น |
| Audit trail | `AuditInterceptor` + explicit audit ใน Stock Engine; `audit_logs` append-only |
| Error logging | pino JSON log + `request_id`; Sentry; error response ไม่เปิดเผย stack/SQL |
| Backup | Supabase PITR หรือ cron `pg_dump` รายวัน เก็บ 30 วัน + ทดสอบ restore รายเดือน |

### Role Matrix

7 บทบาท (V3-B) — สิทธิ์จริงอยู่ใน `roles.permissions` + ขอบเขตคลัง (`user_warehouse_access`: view / operate / adjust); ตารางเต็มตามเมนูอยู่ใน `docs/09-user-manual.md` ข้อ 2

| Permission | Super Admin | Inventory Admin | Warehouse Staff | Asset Officer | Technician | Employee | Viewer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| จัดการผู้ใช้ / roles / settings | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Master data (product, category, unit, supplier) | ✅ | ✅ | อ่าน | อ่าน | อ่าน | อ่าน | อ่าน |
| Warehouse / Location (ไม่มีเมนูหลัก, เข้าจากหน้าสต็อก/ตั้งค่า) | ✅ | ✅ | อ่าน (คลังตน) | อ่าน | อ่าน | ❌ | อ่าน |
| Stock In / Transfer / Return | ✅ | ✅ | ✅ คลังที่ `can_operate` | ครุภัณฑ์รายชิ้นเท่านั้น (`asset.issue`) | ❌ | ❌ | ❌ |
| Stock Out (จ่ายให้ผู้อื่น) | ✅ | ✅ | ✅ คลังที่ `can_operate` | ครุภัณฑ์รายชิ้นเท่านั้น | ❌ | ❌ | ❌ |
| Stock Out (เบิกให้ตัวเอง) | ✅ | ✅ | ✅ | ❌ | ❌ | ✅ (คลังที่ได้รับสิทธิ์) | ❌ |
| Adjustment / Post Stock Count | ✅ | ✅ | เฉพาะ `can_adjust` | ❌ | ❌ | ❌ | ❌ |
| Reversal | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| ทะเบียนครุภัณฑ์ / ปลดระวาง / จำหน่าย | ✅ | ✅ | อ่าน | ✅ (จำหน่ายตามสิทธิ์ปรับยอด) | อ่าน | ของตัวเอง | อ่าน |
| แจ้งซ่อม | ✅ | ✅ | ✅ | ✅ | ✅ | ของที่ถือครอง | ❌ |
| รับงาน / ซ่อม / บันทึก (`repair.manage`) | ✅ | ✅ | ❌ | ❌ | ✅ ทุกคลัง | ❌ | ❌ |
| มอบหมายช่าง / ปิดงาน | ✅ | ✅ | ❌ | ✅ | ปิดงานได้ | ❌ | ❌ |
| Dashboard / Reports | ✅ | ✅ | ✅ (คลังตน) | ✅ | Dashboard | ประวัติตัวเอง | ✅ อ่าน |
| Audit log | ✅ | ✅ อ่าน | ❌ | ❌ | ❌ | ❌ | ❌ |

## 6. Deployment Architecture

```mermaid
flowchart TB
  U[Users] --> CDN["CDN / Static hosting<br/>(frontend build, nginx container)"]
  U --> LB["HTTPS Load Balancer"]
  LB --> A1["api container #1"]
  LB --> A2["api container #2"]
  A1 & A2 --> PG[("Supabase Postgres<br/>or Cloud SQL / RDS")]
  A1 & A2 --> SB["Supabase Auth + Storage"]
  CI["GitHub Actions<br/>lint · test · build · migrate · deploy"] --> REG["Container Registry"]
  REG --> A1 & A2
```

- `docker-compose.yml` สำหรับ local: `postgres:16`, `api`, `web`, (optional) `supabase` local stack
- Environments: `local` → `staging` → `production`; migration รันเป็น release step ก่อนสลับ traffic
- Health: `GET /api/v1/health` (DB ping) และ `GET /api/v1/health/stock-integrity` (นับแถวใน `v_stock_reconciliation` ต้องเป็น 0)
