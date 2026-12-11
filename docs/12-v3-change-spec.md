# 12 — V3 Change Specification (Master Prompt V3)

V3 เปลี่ยนทิศทางของระบบจาก Phase 1–10 สองเรื่องหลัก:

1. **ไม่มีข้อมูลราคาและมูลค่าทางการเงินทุกประเภท** ระบบเก็บเฉพาะจำนวน สถานะ ประวัติ และตำแหน่งจัดเก็บ
2. **มีโมดูลแจ้งซ่อม (Repair Management) เต็มรูปแบบ** ผูกกับทะเบียนครุภัณฑ์โดยตรง

เอกสารนี้บันทึกส่วนที่เปลี่ยน, ข้อสมมติที่ใช้ตัดสินใจ และลำดับงาน ส่วน Phase 1–10 ยังเป็นประวัติการพัฒนาที่ใช้อ้างอิงได้

**จุดตั้งต้น (baseline) ก่อน V3**: commit `a15e4ec` บน branch `claude/enterprise-inventory-system-2oadpl` (เวอร์ชัน 1.0.0)

---

## 1. ความต่างระหว่างระบบเดิมกับ V3

| หัวข้อ | ระบบเดิม (1.0.0) | V3 | แนวทาง |
|---|---|---|---|
| ข้อมูลการเงิน | ต้นทุนถัวเฉลี่ยใน trigger ของ ledger, มูลค่าสต็อก, ราคาสินค้า, ราคาซื้อ/มูลค่าจำหน่ายครุภัณฑ์, ค่าซ่อม | ห้ามทั้งหมด | **V3-A**: ลบคอลัมน์ ฟังก์ชัน API หน้าจอ และรายงานที่เกี่ยวข้อง |
| แจ้งซ่อม | ตาราง `asset_repairs` 1 ตาราง, 4 สถานะ, เจ้าหน้าที่คลังเป็นผู้ส่งซ่อม | 5 ตาราง, 7 สถานะ, พนักงานแจ้งเอง, ช่าง, repair log, overdue | **V3-C** |
| สถานะครุภัณฑ์ | IN_STOCK, ASSIGNED, IN_REPAIR, DAMAGED, LOST, DISPOSED | IN_STOCK, ASSIGNED, REPAIR_REQUESTED, UNDER_REPAIR, WAITING_PARTS, REPAIRED, RETIRED, DISPOSED | **V3-C** (ย้ายข้อมูลเดิม) |
| บทบาท | 5 | 7 (เพิ่ม ASSET_OFFICER, TECHNICIAN) | **V3-B** |
| Sidebar | 17 เมนู รวม "คลังและตำแหน่งจัดเก็บ" | 6 เมนูหลัก ไม่มีเมนู Warehouse & Location | **V3-B** (ตาราง/API/logic ของคลังและตำแหน่งยังอยู่ครบ) |
| เลขเอกสาร | `GR-/GI-/TRF-…-YYYYMM-NNNNN` (รายเดือน) | `IN-YYYY-000001`, `OUT-YYYY-000001`, `REP-YYYY-000001` (รายปี) | **V3-D** (เลขเก่าไม่เปลี่ยน) |
| รายงาน | 10 รายงาน รวมมูลค่าสินค้าคงคลัง | 26 รายงาน (inventory 11, asset 7, repair 8) ไม่มีรายงานมูลค่า | V3-A ลบรายงานมูลค่า, **V3-D** เพิ่มรายงาน |
| Dashboard | KPI มูลค่า, กราฟมูลค่ารายเดือน | KPI จำนวน, asset, repair | V3-A เปลี่ยนเป็นจำนวน, **V3-D** เพิ่ม asset/repair |
| การแจ้งเตือน | ไม่มี | แจ้งผู้ดูแลและช่างเมื่อมีใบแจ้งซ่อม | **V3-C** (in-app) |

## 2. ความขัดแย้งและข้อสมมติที่ใช้

| # | ประเด็น | ข้อสมมติที่ใช้ |
|---|---|---|
| A1 | V3 ระบุ Prisma หรือ TypeORM แต่ระบบใช้ `pg` + SQL migration (node-pg-migrate) และกฎสำคัญอยู่ใน trigger/constraint | **คง `pg` + SQL migration** ไม่ย้ายไป ORM (V3 เขียนว่า "หรือ" และการย้ายเพิ่มความเสี่ยงโดยไม่ได้ความสามารถเพิ่ม) |
| A2 | ข้อมูลต้นทุนและมูลค่าที่มีอยู่ | **ทิ้งถาวร** (ระบบยังไม่ขึ้น production และ UAT ยังไม่ลงนาม) migration 0019 ทำลายข้อมูลนี้ ต้อง backup ก่อน (`ops/deploy/deploy.sh` ทำให้อัตโนมัติก่อน migrate) |
| A3 | V3 ไม่มีสถานะ LOST ของครุภัณฑ์ | ของหายใช้การปรับยอดเหตุผล LOST แล้วให้ครุภัณฑ์เป็น `RETIRED` พร้อมเหตุผลและประวัติ (ทำใน V3-C) |
| A4 | "แจ้งเตือนผู้ดูแลและ Technician" | แจ้งเตือนในระบบ (ตาราง notifications + กระดิ่ง) ยังไม่ส่งอีเมล |
| A5 | `departments.cost_center` เป็นรหัสศูนย์ต้นทุนทางบัญชี ไม่ใช่ตัวเงิน | **ลบออก** เพื่อให้ไม่มีข้อมูลด้านบัญชี/การเงินเหลืออยู่ และตรวจได้ด้วย guard แบบไม่มีข้อยกเว้น |
| A6 | ตรวจนับมีขั้น "อนุมัติ" ปัจจุบัน | ถือเป็น "ยืนยันผลตรวจนับ" ตาม V3 ข้อ 12 (ไม่ใช่ approval ของการเบิก) |
| A7 | ชื่อตารางใน V3 (`permissions`, `user_roles`) ต่างจากระบบ (`roles.permissions[]`, `user_warehouse_access`) | คงโครงเดิมถ้าครอบคลุมความสามารถ; เพิ่มตารางเฉพาะที่ขาด (repair_*, notifications) |
| A8 | เวอร์ชัน | V3 เป็น breaking change ของ API และ schema → ออกเป็น **2.0.0** เมื่อครบ V3-E |

## 3. ลำดับงาน

| Phase | ขอบเขต | สถานะ |
|---|---|---|
| **V3-0** | เอกสารนี้ + guard test ห้ามข้อมูลการเงิน (DB, OpenAPI, ข้อความหน้าจอ) | ✅ |
| **V3-A** | ลบราคา/ต้นทุน/มูลค่าทั้งระบบ (migration 0019, ledger แบบจำนวนอย่างเดียว, API, หน้าจอ, รายงาน, dashboard, seed, import/export) | ✅ |
| V3-B | 7 บทบาท + permission ใหม่ + Sidebar 6 เมนู (ซ่อน Warehouse & Location ไว้ในหน้าที่เกี่ยวข้อง) | ⏳ |
| V3-C | Repair Management (schema 5 ตาราง, state machine, API, หน้าจอ, แจ้งเตือน, ย้ายข้อมูลซ่อมเดิม, สถานะครุภัณฑ์ใหม่) | ⏳ |
| V3-D | เลขเอกสารรายปี, Dashboard และรายงาน 26 รายการ | ⏳ |
| V3-E | security/concurrency/load test, ops, เอกสาร 01–11, UAT ใหม่, เวอร์ชัน 2.0.0 | ⏳ |

## 4. Guard tests (บังคับใช้ถาวรใน CI)

| Test | ตรวจอะไร |
|---|---|
| `backend/test/integration/financial-guard.int-spec.ts` | หลัง migrate + seed: ไม่มีคอลัมน์/ฟังก์ชัน/view ที่เกี่ยวกับราคา ต้นทุน มูลค่า (allowlist เฉพาะชื่อทั่วไป: `last_value`, `old_values`, `new_values`, `system_settings.value/value_type`) |
| `backend/src/common/financial-guard.spec.ts` | `openapi.json` ไม่มี field, enum หรือคำอธิบายเรื่องราคา/ต้นทุน/มูลค่า |
| `frontend/src/i18n/financial-guard.test.ts` | ข้อความหน้าจอ th/en ไม่มีคำว่า ราคา ต้นทุน มูลค่า บาท price cost value |

ถ้า test เหล่านี้ล้ม แปลว่ามีการเพิ่มข้อมูลการเงินกลับเข้ามา ซึ่งขัดกับ V3 ข้อ 14 (Financial Data Restriction)
