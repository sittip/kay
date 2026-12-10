# IAMS — Enterprise Inventory & Asset Management System

ระบบบริหารจัดการวัสดุ อุปกรณ์ IT อะไหล่ เครื่องมือ และทรัพย์สินของบริษัท แบบหลายคลัง หลายสาขา
รองรับสินค้า 5 ประเภท (IT Equipment, Spare Parts, Office Supplies, Consumables, Tools & Equipment)
และการติดตาม 2 แบบ (QUANTITY / SERIALIZED)

**Stack**: React + TypeScript · Tailwind + shadcn/ui · NestJS · PostgreSQL · Supabase Auth/Storage · Docker · Swagger

## สถานะโครงการ

| Phase | สถานะ |
|---|---|
| 1. System Analysis & Architecture | ✅ เสร็จสิ้น (เอกสารด้านล่าง) |
| 2. Database Design & Migration | ⏳ ถัดไป |
| 3–10 | ดู [Roadmap](docs/07-development-roadmap.md) |

## Phase 1 Documents

| # | เอกสาร | เนื้อหา |
|---|---|---|
| 1 | [System Architecture](docs/01-system-architecture.md) | Requirement analysis, assumptions, architecture, modules, security, role matrix, deployment |
| 2 | [Database Schema](docs/02-database-schema.md) | Table catalogue, constraints, integrity design, costing, indexes, migration plan |
| — | [schema.sql](docs/database/schema.sql) | DDL ฉบับสมบูรณ์ (25 tables, 3 views, triggers) |
| — | [schema-verification.sql](docs/database/schema-verification.sql) | ทดสอบกฎธุรกิจระดับฐานข้อมูล |
| 3 | [ER Diagram](docs/03-er-diagram.md) | Mermaid ERD 4 ส่วน |
| 4 | [API Design](docs/04-api-design.md) | REST endpoints, payloads, errors, permissions |
| 5 | [Business Workflows](docs/05-business-workflows.md) | State machines, sequence/flow ของทุกเอกสาร |
| 6 | [UI/UX Wireframes](docs/06-ui-ux-wireframes.md) | Design tokens, layout, หน้าจอหลัก |
| 7 | [Development Roadmap](docs/07-development-roadmap.md) | 10 phases, DoD, testing strategy, risks |

## ตรวจสอบ Schema ในเครื่อง

```bash
docker run -d --name iams-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
psql "postgresql://postgres:postgres@localhost:5432/postgres" -c "CREATE DATABASE iams"
psql "postgresql://postgres:postgres@localhost:5432/iams" -v ON_ERROR_STOP=1 \
  -f docs/database/schema.sql \
  -f docs/database/schema-verification.sql
# ทุกบรรทัดต้องขึ้นต้นด้วย NOTICE: PASS ...; ไฟล์ verification ROLLBACK เองทั้งหมด
```
