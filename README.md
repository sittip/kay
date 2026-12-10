# IAMS — Enterprise Inventory & Asset Management System

ระบบบริหารจัดการวัสดุ อุปกรณ์ IT อะไหล่ เครื่องมือ และทรัพย์สินของบริษัท แบบหลายคลัง หลายสาขา
รองรับสินค้า 5 ประเภท (IT Equipment, Spare Parts, Office Supplies, Consumables, Tools & Equipment)
และการติดตาม 2 แบบ (QUANTITY / SERIALIZED)

**Stack**: React + TypeScript · Tailwind + shadcn/ui · NestJS 11 · PostgreSQL 16 · Supabase Auth/Storage · Docker · Swagger

## สถานะโครงการ

| Phase | สถานะ |
|---|---|
| 1. System Analysis & Architecture | ✅ เอกสารใน `docs/` |
| 2. Database Design & Migration | ✅ `backend/` — migrations, seed, DB layer, tests |
| 3. Authentication & User Management | ⏳ ถัดไป |
| 4–10 | ดู [Roadmap](docs/07-development-roadmap.md) |

## โครงสร้าง Repository

```
kay/
├── docs/                         # Phase 1 design + canonical schema
│   └── database/schema.sql       # = ผลลัพธ์ของ migrations ทั้งหมด (CI ตรวจ drift)
├── backend/                      # NestJS API
│   ├── migrations/               # 0001–0011 SQL migrations (node-pg-migrate)
│   ├── scripts/                  # db-reset, db-verify, migration runner
│   ├── src/
│   │   ├── config/               # env validation (Joi), .env loader
│   │   ├── common/authz/         # permission catalogue + role matrix
│   │   ├── database/             # pg Pool, DatabaseService.withTransaction, integrity checks, seeds
│   │   └── modules/health/       # GET /api/v1/health
│   └── test/integration/         # migrations, drift, business rules, seed, concurrency, HTTP
├── docker-compose.yml            # postgres + migrate + api
└── .github/workflows/ci.yml
```

## เริ่มต้นใช้งาน

### ทางเลือก A — Docker Compose (แนะนำ)

```bash
docker compose up -d --build                                      # PostgreSQL 16 → migrations → API
docker compose run --rm api node dist/database/seeds/run-seed.js  # ข้อมูลตัวอย่าง (ครั้งเดียว, รันซ้ำได้)
curl http://localhost:3000/api/v1/health
open http://localhost:3000/api/docs                               # Swagger UI
```

### ทางเลือก B — รัน Node บนเครื่อง

ต้องมี Node.js 20+ และ PostgreSQL 15+ (ใช้ `docker compose up -d postgres` ได้)

```bash
cd backend
cp .env.example .env          # แก้ DATABASE_URL ถ้าจำเป็น
npm ci
npm run migrate:up            # สร้าง schema
npm run seed                  # ข้อมูลตัวอย่าง (idempotent)
npm run start:dev             # http://localhost:3000/api/docs
```

### คำสั่งที่ใช้บ่อย (`backend/`)

| คำสั่ง | ทำอะไร |
|---|---|
| `npm run migrate:up` / `npm run migrate:down -- 1` | apply / rollback migration |
| `npm run migrate:create -- add_something` | สร้าง migration ใหม่ (แล้วอัปเดต `docs/database/schema.sql` ให้ตรง) |
| `npm run seed` | upsert master data + โพสต์เอกสารสต็อกตัวอย่าง (ไม่ซ้ำ) |
| `npm run db:reset` | **DEV เท่านั้น**: drop schema → migrate → seed (ปฏิเสธ host ที่ไม่ใช่ local) |
| `npm run db:verify` | ตรวจ balance = ledger, asset = balance, ไม่มียอดติดลบ (exit 1 ถ้าผิด) |
| `npm test` | unit tests |
| `npm run test:int` | integration tests — ต้องตั้ง `TEST_DATABASE_URL` (แต่ละไฟล์สร้าง/ลบฐานข้อมูลของตัวเอง) |
| `npm run build` / `npm start` | production build / run |

### ข้อมูลตัวอย่าง (seed)

- 5 roles พร้อม permissions, 6 แผนก, 10 หน่วยนับ, 19 หมวดหมู่ (5 กลุ่มหลัก), 5 suppliers
- 3 คลัง (WH-BKK-HQ, WH-BKK-IT, WH-CNX) · 138 locations (96 slots) พร้อม QR payload `LOC:<คลัง>:<รหัส>`
- 30 สินค้า (QUANTITY + SERIALIZED ทุกกลุ่ม), 31 assets, ยอดรับเข้า 7 ใบ + เบิก 3 ใบ (มี asset ถูกจ่าย 3 ชิ้น)
- ผู้ใช้ทดสอบทุก role: `admin@example.com`, `inventory.admin@example.com`, `staff.bkk@example.com`, `staff.cnx@example.com`, `viewer@example.com`, พนักงาน 5 คน
  (ยังไม่มีรหัสผ่าน — Phase 3 จะผูกกับ Supabase Auth ด้วยอีเมล)

## Phase 1 Documents

| # | เอกสาร |
|---|---|
| 1 | [System Architecture](docs/01-system-architecture.md) |
| 2 | [Database Schema](docs/02-database-schema.md) · [schema.sql](docs/database/schema.sql) · [schema-verification.sql](docs/database/schema-verification.sql) |
| 3 | [ER Diagram](docs/03-er-diagram.md) |
| 4 | [API Design](docs/04-api-design.md) |
| 5 | [Business Workflows](docs/05-business-workflows.md) |
| 6 | [UI/UX Wireframes](docs/06-ui-ux-wireframes.md) |
| 7 | [Development Roadmap](docs/07-development-roadmap.md) |
