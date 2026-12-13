# 05 — API Structure และ Workflow

## 1. หลักการของ API

- Base path `/api/v1`, JSON, OpenAPI ที่ `/api/docs` (ไฟล์ `backend/openapi.json` สร้างจาก code: `npm run openapi:export`)
- Frontend ใช้ type ที่ generate จาก OpenAPI (`frontend/src/api/schema.d.ts`) จึงไม่หลุดจาก API จริง
- Auth: `Authorization: Bearer <Supabase JWT>`; สิทธิ์ตรวจด้วย `@RequirePermissions` + warehouse scope
- เอกสารสต็อกทุกประเภทต้องส่ง `Idempotency-Key` (กันกดซ้ำ, กฎข้อ 20); การแก้ไข master data ใช้ `If-Match` (ETag) กันเขียนทับกัน
- Error รูปแบบเดียว: `{ code, message (TH/EN), details[], requestId }`; error จาก constraint / trigger ของ DB ถูกแปลงเป็น code เดียวกับที่ API ใช้ (`pg-error.mapper.ts`)
- รายการทั้งหมดมี pagination (`page`, `pageSize`), sort และ search

## 2. Endpoint ตาม module (121 paths, จาก openapi.json ปัจจุบัน)

| Module | Endpoint หลัก |
|---|---|
| auth | `GET/PATCH /auth/me`, `GET /auth/me/warehouses` — `GET /auth/me` บันทึกการเข้าสู่ระบบครั้งแรกของแต่ละ session (`auth_sessions` + audit `AUTH.SIGN_IN`) |
| users | `GET/POST /users`, `GET/PATCH /users/{id}`, `GET/PUT /users/{id}/warehouse-access`, `POST /users/{id}/invite` |
| roles **(Phase 2)** | `GET/POST /roles`, `GET /roles/permissions`, `GET/PATCH/DELETE /roles/{id}` |
| system **(Phase 2)** | `GET /audit-logs` (มี `userAgent`; ประวัติเข้าสู่ระบบ = `action=AUTH.SIGN_IN`), `GET /audit-logs/facets`, `GET /settings`, `PATCH /settings/{key}` |
| master data | `/departments`, `/units`, `/categories` (+ `/tree`), `/suppliers`: list / create / get / update / `PATCH …/status` |
| products | CRUD + `/lookup`, `/export`, `/import` (+ template), `/{id}/stock`, `/{id}/movements`, รูปภาพ (signed upload) |
| warehouses / locations | CRUD คลัง, `/warehouses/{id}/locations` (+ `/tree`, `/bulk`), `/locations/{id}` (+ `/contents`, `/status`, `/lookup`) |
| stock | `POST /stock-in` (บรรทัดละ: `lotNo`, `brand`, `model`, `specification`, `warrantyStart/End`), เบิก/โอน/ปรับยอดรับ `lotId` (ไม่ใส่ = FIFO), รายการในเอกสารมี `lotId`/`lotNo`, `POST /stock-out`, `POST /transfers`, `POST /returns` (+ `/returnable`), `POST /adjustments`, `/stock-counts` (สร้าง → เริ่ม → scan/นับ → complete → post; ครุภัณฑ์ที่นับว่าพบบันทึก `condition` ได้ ใช้ตอน post, ผล post มี `conditionChanges`), reversal ของ RETURN ครุภัณฑ์ที่ชำรุดได้ (คืนสภาพก่อนรับคืน), `GET /stock-transactions` (+ `/{id}/reverse`, ไฟล์แนบ) |
| inventory | `GET /inventory/balances`, `/availability`, `/ledger` (+ `lotId`), `/lot-balances` (Lot ที่มีของใน slot เรียงตาม FIFO); `/availability` และ `/lot-balances` เปิดให้ `repair.parts.issue` ด้วย (เลือกตำแหน่ง/Lot ของอะไหล่) |
| lots **(Phase 3)** | `GET /lots` (ค้นหา, คลัง, สินค้า, มีของ), `GET /lots/{id}` (ที่อยู่ปัจจุบัน, จำนวนครุภัณฑ์/การเคลื่อนไหว), `PATCH /lots/{id}` (ยี่ห้อ รุ่น สเปก ประกัน หมายเหตุ; If-Match; ต้องมี `stock.in.create` + สิทธิ์ operate คลังที่รับ Lot) |
| assets | `GET /assets` (+ `lotId`, `/stats`, `/lookup` QR/serial), `GET/PATCH /assets/{id}`, `/history`, `/assignments`, `/repairs`, `POST /{id}/retire`, `POST /{id}/dispose` |
| repairs | `GET/POST /repairs`, `/stats`, `/technicians`, `POST /{id}/receive · assign · start · wait-parts · complete · close · cancel · logs`, ไฟล์แนบ |
| dashboard / reports | `/dashboard/*` (12 ชุดข้อมูล รวม `lot-balances`, `asset-breakdown` ของ Phase 6), `/reports` (32 รายงาน: preview, export Excel/CSV/PDF, background jobs), `GET /reports/employees` (ตัวเลือกพนักงานของตัวกรอง, `report.read`) |
| notifications / health | `/notifications` (+ read), `/health`, `/health/live` |

ไม่มี endpoint DELETE สำหรับเอกสารหรือประวัติใดๆ (การลบที่มี: role ที่ไม่มีผู้ใช้, ไฟล์แนบ, รูปสินค้า)

## 3. Workflow หลัก

### 3.1 เบิกจ่าย (ไม่มีขั้นอนุมัติ)

```mermaid
sequenceDiagram
  actor U as ผู้เบิก / เจ้าหน้าที่คลัง
  participant API
  participant SE as Stock engine
  participant DB as PostgreSQL
  U->>API: POST /stock-out (Idempotency-Key)
  API->>API: สิทธิ์ stock.out.* + can_operate ของคลัง
  API->>SE: post(document)
  SE->>DB: BEGIN, lock balance rows (FOR UPDATE)
  SE->>DB: INSERT transaction + items (DRAFT)
  SE->>DB: INSERT stock_ledger OUT ต่อบรรทัด
  DB-->>DB: trigger fn_ledger_apply: ลดยอด, ถ้าติดลบ → INSUFFICIENT_STOCK
  SE->>DB: Serialized: assets → ASSIGNED + asset_assignments + asset_history
  SE->>DB: status = POSTED, audit_logs, COMMIT
  API-->>U: 201 + เลขที่เอกสาร (ส่งซ้ำ key เดิม → ได้ผลเดิม)
```

ผิดพลาด → `POST /stock-transactions/{id}/reverse` (เอกสาร REVERSAL ทิศตรงข้าม ครั้งเดียว ต้องมีเหตุผล) ไม่ลบเอกสารเดิม

### 3.2 แจ้งซ่อม (เฉพาะสินค้าที่เปิด Repair)

ตรงกับ `REPAIR_ACTIONS` ใน `backend/src/modules/repairs/repair-rules.ts`

```mermaid
stateDiagram-v2
  [*] --> REPAIR_REQUESTED: POST /repairs (New · product.repair_enabled เท่านั้น)
  REPAIR_REQUESTED --> RECEIVED: receive
  RECEIVED --> DIAGNOSING: diagnose (asset → UNDER_REPAIR)
  RECEIVED --> UNDER_REPAIR: start (In Progress; ข้าม Diagnosing ได้)
  DIAGNOSING --> UNDER_REPAIR: start
  DIAGNOSING --> WAITING_PARTS: wait-parts
  UNDER_REPAIR --> WAITING_PARTS: wait-parts
  WAITING_PARTS --> UNDER_REPAIR: start
  DIAGNOSING --> COMPLETED: complete (REPAIRED)
  UNDER_REPAIR --> COMPLETED: complete (REPAIRED)
  WAITING_PARTS --> COMPLETED: complete (REPAIRED)
  DIAGNOSING --> UNREPAIRABLE: complete (NOT_REPAIRED)
  UNDER_REPAIR --> UNREPAIRABLE: complete (NOT_REPAIRED)
  WAITING_PARTS --> UNREPAIRABLE: complete (NOT_REPAIRED)
  COMPLETED --> CLOSED: close (คืนผู้ถือ หรือเข้าคลัง)
  UNREPAIRABLE --> CLOSED: close
  REPAIR_REQUESTED --> CANCELLED: cancel (ต้องมีเหตุผล; ได้จากทุกสถานะ active)
```

อะไหล่ (กฎข้อ 12, Phase 5):

| Endpoint | สิทธิ์ | ผล |
|---|---|---|
| `POST /repairs/{id}/parts` + `Idempotency-Key` | `stock.out.create` หรือ `repair.parts.issue` (ช่างที่ได้รับมอบหมาย, เบิกในชื่อตนเอง; ไม่ใช่ช่างของงาน → 403 `NOT_ASSIGNED_TECHNICIAN`) + operate คลังที่เบิก + มองเห็นคลังของงานซ่อม | STOCK_OUT (`repair_id`, ผู้เบิก = ช่างที่รับผิดชอบหรือผู้บันทึก, `purpose` = "อะไหล่ซ่อม REP-…") สินค้าแบบนับจำนวน: `fromLocationId` + `quantity`, Lot FIFO หรือเลือก; สินค้า SERIALIZED: `assetId` ของครุภัณฑ์ IN_STOCK (else 409 `ASSET_NOT_AVAILABLE`) → `RETIRED` / `USED_IN_REPAIR` ไม่มี assignment; งานต้อง RECEIVED / DIAGNOSING / UNDER_REPAIR / WAITING_PARTS (`REPAIR_INVALID_STATUS`) |
| `POST /repairs/{id}/parts/return` + `Idempotency-Key` | `stock.return.create` หรือ `repair.parts.issue` (เฉพาะอะไหล่ที่เบิกในชื่อตน, else 403 `NOT_PARTS_HOLDER`) + operate | RETURN อ้างรายการเบิกของงานนี้ (`referenceItemId`), สภาพ GOOD, กลับ Lot เดิม; ครุภัณฑ์รายชิ้นไม่ต้องส่ง `quantity` และกลับด้วยสภาพเดิม; รายการอะไหล่มี `assetId`, `assetCode`, `serialNumber`; ครุภัณฑ์ที่ใช้เป็นอะไหล่จำหน่ายไม่ได้ (409 `ASSET_USED_IN_REPAIR`); ได้ทุกสถานะ (คืนหลังปิดงานได้) |
| `GET /repairs/{id}` | อ่านงานซ่อม | `parts[]` (เบิก / คืน / ใช้จริง ต่อบรรทัดและ Lot; เอกสารที่ยกเลิก = ใช้ 0), `partDocuments[]`, `actions.issueParts / returnParts` |

บันทึกการซ่อม (`POST /repairs/{id}/logs`) ไม่รับ `parts` อีกต่อไป (400 `VALIDATION_ERROR` field `parts`); อะไหล่ในบันทึกเดิมยังแสดงเป็น "บันทึกเดิม ไม่ตัดสต็อก"

### 3.3 จัดการ Role (Phase 2)

1. Super Admin สร้าง role (`POST /roles`): รหัส `A-Z0-9_`, ชื่อ, warehouse scope; เริ่มต้นไม่มีสิทธิ์
2. ติ๊กสิทธิ์ (`PATCH /roles/{id}` + `If-Match`): diff เฉพาะที่เปลี่ยน, บันทึก audit `ROLE.UPDATE` ก่อน/หลัง
3. กำหนดผู้ใช้เข้า role (`PATCH /users/{id}`), มีผลทันทีใน request ถัดไป
4. ลบได้เมื่อไม่มีผู้ใช้ (`ROLE_IN_USE` ถ้ายังมี); system role ลบไม่ได้ (`SYSTEM_ROLE_LOCKED`)
