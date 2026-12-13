# ASSET HUB: Phase 1 (Requirement & Architecture) และ Phase 2 (Foundation)

> Enterprise Asset, Inventory & Repair Management System
> ต่อยอดจากระบบ IAMS 2.0.0 ที่มีอยู่ใน repository นี้ (ไม่เขียนใหม่ทั้งหมด)

| เอกสาร | เนื้อหา |
|---|---|
| [01-requirements-traceability.md](01-requirements-traceability.md) | Requirement ของ ASSET HUB → สถานะในระบบ (มีแล้ว / บางส่วน / ยังไม่มี), การจับคู่ชื่อตาราง, **Business Rules 20 ข้อ → จุดบังคับใช้ → test** |
| [02-architecture.md](02-architecture.md) | System Architecture, Project Structure, Architecture Decisions (ADR) |
| [03-er-diagram.md](03-er-diagram.md) | ER Diagram (ตารางจริงหลัง migration 0025 รวม Lot) |
| [04-permission-matrix.md](04-permission-matrix.md) | Role ของ ASSET HUB 5 role ↔ role ในระบบ 7 role, permission 37 รายการ, warehouse scope |
| [05-api-and-workflows.md](05-api-and-workflows.md) | โครงสร้าง API (118 paths) และ Workflow หลัก |
| [06-roadmap.md](06-roadmap.md) | แผน Phase 3–8, Lot ที่ทำแล้ว (กฎการเลือก Lot, backfill), การปรับ status ให้ตรง spec |
| [07-qa-security.md](07-qa-security.md) | Phase 7: ผล test ทุกชั้น, permission matrix route × role, load test k6 (ก่อน/หลังแก้ rate limit), security scan, ข้อจำกัด |
| [08-deployment.md](08-deployment.md) | Phase 8: ผลซ้อม deploy (ติดตั้งใหม่ / อัปเกรดจาก 2.0.0), ลำดับ go-live, สิ่งที่ต้องได้จากเจ้าของระบบ |
| [lot-design-dryrun.sql](lot-design-dryrun.sql) | สคริปต์ทดลองช่วงออกแบบ (Phase 1; ของจริงคือ `backend/migrations/0025_lots.sql`) |

เอกสารเดิมของ IAMS (`docs/01` … `docs/13`) ยังเป็นรายละเอียดอ้างอิงของ module ที่มีอยู่แล้ว

## การตัดสินใจหลัก (Decisions)

ใช้ค่าที่แนะนำ เพราะไม่ได้รับคำตอบจากคำถามยืนยัน (ผู้ใช้ปิดคำถาม) ทุกข้อย้อนกลับได้

| # | ประเด็น | ตัดสินใจ | ผลกระทบ |
|---|---|---|---|
| D1 | สร้างใหม่ หรือ ต่อยอด IAMS | **ต่อยอด IAMS และเปลี่ยนชื่อเป็น ASSET HUB** | IAMS ครอบคลุม requirement ส่วนใหญ่แล้ว พร้อม test 233 integration + 28 E2E; เขียนใหม่จะเสียของที่ทดสอบแล้ว |
| D2 | Lot (spec ข้อ 8–9) | **สร้าง Lot อัตโนมัติจากบรรทัดรับเข้า** (1 บรรทัด = 1 lot) ทำใน Phase 3 | ประวัติ ledger ไม่ถูกแก้ (ledger เป็น immutable); dry run ผ่านแล้ว ดู 06-roadmap |
| D3 | Status ของ Asset / Repair ไม่ตรง spec | **ปรับให้ตรง spec**: ครุภัณฑ์ ✅ Phase 4 (ทางเลือก A: คง enum, แสดงชื่อตาม spec, เพิ่ม `DAMAGED`), งานซ่อม ✅ Phase 5 (ทางเลือก A: เพิ่ม `DIAGNOSING`, `UNREPAIRABLE`) | ต้องเปลี่ยน enum + state machine trigger + UI; ทำพร้อม module ที่เกี่ยวข้อง ไม่ทำใน Foundation |
| D4 | `user_roles` (หลาย role ต่อผู้ใช้) | **คง 1 role ต่อผู้ใช้** (`users.role_id`) | ต่างจากรายชื่อตารางใน spec; สร้าง custom role ที่รวมสิทธิ์ได้แทน; เปลี่ยนภายหลังได้โดยไม่กระทบ API ของ permission |
| D5 | ORM | **คง raw `pg` + SQL migration** | constraint/trigger ทั้งหมดอยู่ใน DB จึงบังคับกฎได้แม้เรียก SQL ตรง |
| D6 | ราคา/ต้นทุน | **ไม่เก็บ** (ตาม spec) | มี test `financial-guard` ทั้ง backend และ frontend ป้องกันไว้ |

## สิ่งที่ Phase 2 เพิ่มในรอบนี้

- **RBAC catalogue**: ตาราง `permissions` + `role_permissions` แทน jsonb, `roles.warehouse_scope`, สร้าง/ลบ custom role ได้ (migration 0022)
- **Repair-enabled products**: `products.repair_enabled` + CHECK + trigger กันแจ้งซ่อมสินค้าที่ไม่เปิดใช้งาน, item type ใหม่ `ELECTRONIC_EQUIPMENT`, `GENERAL_ASSET` (migration 0023)
- **History cannot be deleted**: trigger ห้ามลบประวัติงานซ่อม การมอบหมาย การปรับยอด และการตรวจนับ (migration 0024; พบช่องโหว่ระหว่างตรวจ Business Rule ข้อ 18)
- **System module**: Audit Log viewer (`GET /audit-logs`), System Settings (`GET/PATCH /settings`)
- **UI**: จัดการ role, Audit Log, ตั้งค่าระบบ, ช่องเปิดแจ้งซ่อมในฟอร์มสินค้า; เปลี่ยน branding เป็น ASSET HUB
