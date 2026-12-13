# 02 — System Architecture และ Project Structure

## 1. ภาพรวม

```mermaid
flowchart LR
  subgraph Client["Browser / Mobile (responsive)"]
    UI["React 19 SPA<br/>Vite · Tailwind v4 · TanStack Query<br/>RHF + Zod · i18n TH/EN"]
  end
  subgraph Auth["Supabase Auth"]
    SA["Email/password · JWT (HS256 / JWKS)"]
  end
  subgraph API["NestJS 11 API (/api/v1)"]
    G["Guards: JWT → user provisioned/active<br/>→ PermissionsGuard (role_permissions)<br/>→ warehouse scope (user_warehouse_access)"]
    M["Modules: master data · products · warehouses/locations<br/>stock engine · assets · repairs · reports · system"]
    SE["Stock engine<br/>(only writer of stock_ledger)"]
  end
  subgraph DB["PostgreSQL 16"]
    T["Tables + CHECK / UNIQUE / FK"]
    TR["Triggers: ledger apply / immutable,<br/>posted guards, asset state machine,<br/>repair-enabled guard"]
  end
  ST["Supabase Storage<br/>(attachments, product images)"]

  UI -- "login" --> SA
  UI -- "Bearer JWT · Idempotency-Key · If-Match" --> G --> M --> SE --> T
  M --> T
  T --- TR
  M -- "signed upload URL" --> ST
  UI -- "upload via signed URL" --> ST
```

หลักการ:

1. **ฐานข้อมูลเป็นด่านสุดท้ายของกฎธุรกิจ**: กฎเรื่องสต็อก ประวัติ และสถานะถูกบังคับด้วย constraint และ trigger ด้วย จึงไม่มีทางเลี่ยงได้แม้ข้าม API
2. **Ledger-first**: ทุกการเปลี่ยนยอดเป็นแถวใน `stock_ledger` (append-only); `stock_balances` ถูกอัปเดตโดย trigger ใน transaction เดียวกัน และห้ามแก้ตรง
3. **ไม่มี secret ฝั่ง frontend**: frontend ใช้แค่ Supabase URL + anon key; service-role key อยู่ที่ API เท่านั้น
4. **ไม่มีข้อมูล mock**: ทุกหน้าจอเรียก API จริง; E2E รันกับ API + PostgreSQL จริง (จำลองเฉพาะ Supabase Auth ใน browser ด้วย JWT ที่ API ตรวจจริง)

## 2. Project Structure

```
kay/
├── backend/                     NestJS API
│   ├── migrations/              0001 … 0024 (SQL, node-pg-migrate; มี Up และ Down)
│   ├── src/
│   │   ├── common/              auth (JWT), authz (permissions), errors (AppException + pg mapper),
│   │   │                        audit, pagination, i18n, xlsx, guards, pipes
│   │   ├── database/            DatabaseService (transaction + deadlock retry), bootstrap, seeds
│   │   └── modules/             auth, users, roles, departments, units, categories, suppliers,
│   │                            products, warehouses, locations, stock (engine, in/out/transfer/return/
│   │                            adjust/count/reverse), assets, repairs, reports, notifications,
│   │                            storage, health, system (audit-logs, settings)
│   ├── test/integration/        236 tests บน PostgreSQL จริง
│   └── openapi.json             สร้างจาก Swagger decorators (npm run openapi:export)
├── frontend/                    React SPA
│   ├── src/api/                 openapi-fetch client + schema.d.ts (generate จาก openapi.json) + hooks
│   ├── src/pages/               dashboard, products, stock, warehouses, assets, repairs, reports,
│   │                            users, roles, master-data, system (audit log, settings)
│   ├── src/components/          ui (shadcn-style), layout (sidebar/nav), shared
│   └── e2e/                     Playwright: 32 tests กับ API + DB จริง
└── docs/
    ├── asset-hub/               เอกสาร Phase 1 ของ ASSET HUB (ชุดนี้)
    ├── database/schema.sql      ผลรวมของ migration ทั้งหมด (มี test ตรวจว่าตรงกัน)
    └── 01 … 13                  เอกสาร IAMS เดิม
```

## 3. Architecture Decisions (ADR)

### ADR-1: ใช้ raw `pg` + SQL migration แทน Prisma / TypeORM
- **เหตุผล**: กฎสำคัญ (ห้ามติดลบ, ledger immutable, state machine) อยู่ใน trigger/constraint ซึ่ง ORM จัดการไม่ดี; ต้องการคุม lock (`FOR UPDATE`, advisory lock) ได้ละเอียด
- **ผลที่ตามมา**: ต้องเขียน SQL เอง; ลดความเสี่ยงด้วย integration test บน PostgreSQL จริงและ test ตรวจ `schema.sql` ไม่ให้ต่างจาก migration

### ADR-2: Supabase Auth เป็นผู้ยืนยันตัวตน, สิทธิ์อยู่ในฐานข้อมูลของระบบ
- JWT จาก Supabase ระบุตัวตน; role, permission, warehouse scope อ่านจากตาราง `users` / `roles` / `role_permissions` ทุก request
- ผู้ใช้ที่ไม่มีแถวใน `users` หรือถูกปิดใช้งาน เข้าไม่ได้แม้ JWT ถูกต้อง

### ADR-3: Permission catalogue ในตาราง (migration 0022)
- `permissions` (รหัสสิทธิ์) + `role_permissions` (FK ทั้งสองฝั่ง) แทน jsonb เดิม: สิทธิ์ที่ไม่มีอยู่จริงใส่ไม่ได้ (FK), ค้นหา role ที่มีสิทธิ์ได้ด้วย index
- Role ใหม่สร้างได้จาก UI/API โดยไม่ต้องแก้ code (spec: "ออกแบบ Permission ให้สามารถเพิ่ม Role ในอนาคตได้")
- System role 7 ตัวลบไม่ได้, Super Admin มีทุกสิทธิ์เสมอ (bootstrap เติมให้ทุกครั้งที่ start)

### ADR-4: 1 role ต่อผู้ใช้ (ไม่ทำ `user_roles`)
- ทุก query สิทธิ์และ warehouse scope อิง role เดียว; การรวมหลาย role ต้องกำหนดกติกาเมื่อ scope ขัดกัน (ALL vs ASSIGNED)
- ใช้ custom role ที่รวมสิทธิ์ตามต้องการแทน; ถ้าภายหลังต้องการหลาย role ทำได้โดยเพิ่มตารางและเปลี่ยน `PRINCIPAL_SQL` จุดเดียว

### ADR-5: ขนาดระบบ
- เป้าหมาย 20–50 ผู้ใช้พร้อมกัน, หลายคลัง; transaction สต็อกต่อคลังถูก serialize ด้วย row lock ของ balance
- ทดสอบแล้ว: เบิกพร้อมกัน 50 request ต่อ balance เดียวไม่ติดลบ, โอน A→B และ B→A พร้อมกันไม่ deadlock (`stock*.int-spec`)

### ADR-6: Lot เป็นข้อมูลเสริม ไม่แก้ประวัติ (Phase 3, ทำแล้ว)
- Ledger เดิมเป็น immutable จึงไม่ backfill `lot_id` ลงในประวัติ (`chk_ledger_lot_required` เป็น `NOT VALID`: บังคับเฉพาะแถวใหม่); ยอดคงเหลือต่อ lot อยู่ใน `lot_balances` ซึ่ง trigger แบบ deferred ตรวจว่าเท่ากับ `stock_balances` ทุก (สินค้า, ช่องเก็บ) ก่อน commit
- Stock engine เป็นผู้เลือก Lot (ครุภัณฑ์ → Lot ที่ผู้ใช้เลือก → Lot ของบรรทัดที่อ้างอิง → FIFO แยกบรรทัด); trigger ใน DB เป็นด่านสุดท้ายสำหรับการเขียนที่ไม่ผ่าน engine (เช่น seed) — ไม่มีคอลัมน์ `stock_transaction_items.lot_id` เพราะบรรทัดหนึ่งอาจถูกแยกหลาย Lot; Lot ของบรรทัดอ่านจาก ledger
