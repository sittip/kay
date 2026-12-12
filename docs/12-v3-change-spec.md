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
| **V3-B** | 7 บทบาท + permission ใหม่ + Sidebar 6 เมนู (ซ่อน Warehouse & Location ไว้ในหน้าที่เกี่ยวข้อง) | ✅ |
| **V3-C** | Repair Management (schema 5 ตาราง, state machine, API, หน้าจอ, แจ้งเตือน, ย้ายข้อมูลซ่อมเดิม, สถานะครุภัณฑ์ใหม่) | ✅ |
| **V3-D** | เลขเอกสารรายปี, Dashboard และรายงาน 26 รายการ (+ stock-summary = 27) | ✅ |
| **V3-E** | security/concurrency/load test, ops, เอกสาร 01–11, UAT ใหม่, เวอร์ชัน 2.0.0 | ✅ |

## 4. บทบาทและเมนู (V3-B)

| บทบาท | สิทธิ์หลัก | ขอบเขตคลัง |
|---|---|---|
| SUPER_ADMIN | ทุกสิทธิ์ (ล็อกไว้ ป้องกันล็อกตัวเองออก) | ALL |
| INVENTORY_ADMIN | ทุกอย่างยกเว้นจัดการผู้ใช้/บทบาท/ตั้งค่า | ALL |
| WAREHOUSE_STAFF | รับ เบิก คืน โอน ตรวจนับ ปรับยอด (ตามสิทธิ์คลัง) | ASSIGNED |
| ASSET_OFFICER | ทะเบียนครุภัณฑ์ (`asset.manage`), เบิก/คืน/ย้ายครุภัณฑ์ (`asset.issue`), แจ้งซ่อม/ดู/มอบหมาย/ปิดงาน (`repair.request/read/assign/close`), ปลดระวาง/จำหน่าย, รายงาน | VIEW_ALL (ปฏิบัติงาน/ปรับยอดตามที่กำหนด) |
| TECHNICIAN | ดูครุภัณฑ์, รับงาน/ซ่อม/บันทึก/ปิดงาน (`repair.request/read/manage/close`) | VIEW_ALL |
| EMPLOYEE | เบิกให้ตนเอง, ดูครุภัณฑ์ของตน | ASSIGNED |
| VIEWER | ดูอย่างเดียว | VIEW_ALL |

การตัดสินใจ:

| # | ประเด็น | สิ่งที่ทำ |
|---|---|---|
| B1 | เจ้าหน้าที่ครุภัณฑ์ "เบิกและคืนครุภัณฑ์" แต่ไม่ควรเบิกวัสดุทั่วไป | permission ใหม่ `asset.issue`: ใช้เส้น API เบิก/คืน/โอนเดิม แต่ทุกบรรทัดต้องเป็นครุภัณฑ์รายชิ้น ไม่งั้นตอบ `403 FORBIDDEN` (`reason: ASSET_ONLY`); รายการค้างคืนแสดงเฉพาะครุภัณฑ์ |
| B2 | ช่างต้องรับงานซ่อมได้ทุกคลัง | การซ่อมไม่ขยับสต็อก จึงใช้สิทธิ์คลังระดับ "ดู" แทน "ปฏิบัติงาน" (V3-C: ทุก permission `repair.*`) |
| B3 | บทบาทใหม่ในฐานข้อมูลเดิม | bootstrap เพิ่ม system role ที่ยังไม่มี; migration `0020_v3_roles` เพิ่ม `asset.issue` ให้ INVENTORY_ADMIN ที่มีอยู่ |
| B4 | ห้ามเมนูหลัก Warehouse & Location | Sidebar 6 เมนู: กลุ่ม "จัดการคลังสินค้า" และ "ผู้ใช้และการตั้งค่า" กางเมนูย่อยได้; หน้าคลังและตำแหน่งยังอยู่ครบ เข้าได้จากปุ่มบนหน้าสต็อกคงเหลือและจากกลุ่มตั้งค่า |
| B5 | permission ของโมดูลแจ้งซ่อม (`repair.*`) | เพิ่มใน V3-C (ดูข้อ 4.1) แทน `asset.repair` เดิม |

## 4.1 Repair Management (V3-C)

| # | ประเด็น | สิ่งที่ทำ |
|---|---|---|
| C1 | ย้ายสถานะครุภัณฑ์เดิม (migration 0021) | `IN_REPAIR` → `UNDER_REPAIR`; `DAMAGED` → `IN_STOCK` + condition `DAMAGED`; `LOST` → `RETIRED` + `retirement_code = LOST` |
| C2 | งานซ่อมเดิม (`asset_repairs`) | ย้ายเป็น `repair_requests` เลขใหม่ `REP-YYYY-######` เก็บเลข RPR ใน `legacy_no` พร้อมประวัติสถานะ 1 แถว; ค่าซ่อมไม่มีแล้ว (V3-A) |
| C3 | สถานะใบแจ้งซ่อม ↔ สถานะครุภัณฑ์ | REPAIR_REQUESTED/RECEIVED → REPAIR_REQUESTED; UNDER_REPAIR → UNDER_REPAIR; WAITING_PARTS → WAITING_PARTS; COMPLETED+REPAIRED → REPAIRED; CLOSED / CANCELLED → กลับผู้ถือครองหรือชั้นวาง (ASSIGNED / IN_STOCK); trigger ตรวจให้ตรงกันเสมอ |
| C4 | การแจ้งซ่อมไม่ขยับสต็อก | ไม่มี ledger; ครุภัณฑ์คงอยู่กับผู้ถือหรือ slot เดิม (balance ไม่เปลี่ยน) |
| C5 | SLA | setting `repair.sla_hours` (URGENT 24, HIGH 72, NORMAL 168, LOW 336 ชั่วโมง) → `due_at`; ใบที่ active เลย `due_at` = overdue |
| C6 | แจ้งเตือน | in-app: ใบใหม่ → ผู้มี `repair.assign`/`repair.manage` ที่เห็นคลังนั้น; มอบหมาย → ช่าง; ทุกการเปลี่ยนสถานะ → ผู้แจ้ง (+ ช่างที่รับงาน); ซ่อมเสร็จ → ผู้มี `repair.close` ด้วย; กระดิ่งบนหน้าเว็บ poll ทุก 60 วินาที |
| C7 | โอนย้ายครุภัณฑ์ระหว่างซ่อม | ห้าม (`409 ASSET_IN_REPAIR`) ยกเว้นผู้มี `asset.override` พร้อม `overrideReason`; ฟอร์มโอนใช้ `availability?purpose=transfer` |
| C8 | ปลดระวาง | `POST /assets/:id/retire` (IN_STOCK → RETIRED + ADJUSTMENT OUT); จำหน่ายจาก RETIRED ไม่สร้างเอกสารซ้ำ; ปรับยอดเหตุผล LOST → RETIRED/LOST |
| C9 | แก้สถานะด้วยมือ | ตัด `POST /assets/:id/status`; สภาพแก้ผ่าน `PATCH /assets/:id` |

## 4.2 Numbering, Dashboard & Reports (V3-D)

| # | ประเด็น | สิ่งที่ทำ |
|---|---|---|
| D1 | เลขเอกสาร | ทุกเอกสารสต็อกและใบตรวจนับใช้เลขรายปี `<PREFIX>-YYYY-######` (STOCK_IN = `IN`, STOCK_OUT = `OUT`); ปีตามวันที่เอกสาร; เลขเดิมไม่แก้ |
| D2 | รายงาน inventory 11 รายการตาม spec | ทำครบ + คง `stock-summary` (มุมมองสรุปตามกลุ่ม แทนรายงานมูลค่าเดิม) ⇒ รวม 27 รายงาน |
| D3 | ปลดระวางในรายงานปรับยอด | ปลดระวางสร้าง ADJUSTMENT เหตุผล `OTHER` จึงแสดงในรายงานปรับยอดและรายงานปลดระวาง/จำหน่าย |
| D4 | ประวัติตำแหน่งครุภัณฑ์ | ใช้เฉพาะเหตุการณ์ที่เคลื่อนย้ายจริง (รับเข้า เบิก คืน โอน ปรับยอด ปลดระวาง จำหน่าย); เหตุการณ์ซ่อมไม่ย้ายตำแหน่งจึงไม่แสดง |
| D5 | สิทธิ์รายงานงานซ่อม | ต้องมี `report.read` + `repair.read`; summary ของ dashboard คืน `repairs: null` และหน้า dashboard ซ่อนส่วนงานซ่อมเมื่อไม่มีสิทธิ์ |
| D6 | การเรียงลำดับ | พารามิเตอร์ `sort` (คีย์คอลัมน์, `-` = มากไปน้อย) ใช้กับ preview/export/งาน export |

## 4.3 Hardening & release (V3-E)

| # | ประเด็น | สิ่งที่ทำ |
|---|---|---|
| E1 | ขอบเขตคลังของงานซ่อม | API ตรวจแค่ permission ขณะที่ `actions` (ปุ่มบนหน้าจอ) ตรวจคลังด้วย → ผู้มี `repair.manage`/`repair.assign` ที่เป็นผู้แจ้งทำงานกับใบนอกคลังได้: แก้ให้ทุก action ยกเว้นยกเลิกต้องเห็นคลังของใบ |
| E2 | Invariant ใหม่ | `repairStatusMismatches`: ใบที่เปิดอยู่กับสถานะครุภัณฑ์ต้องตรงกัน และครุภัณฑ์สถานะซ่อมต้องมีใบเปิด (ใบ COMPLETED แบบซ่อมไม่ได้ไม่ตรวจ เพราะครุภัณฑ์กลับสถานะเดิมแล้วอาจถูกปลดระวางต่อ) |
| E3 | ไฟล์ตรวจของ restore drill | `integrity.sql` ยังใช้กติกาก่อน V3 → ปรับให้เหมือน `integrity.ts` |
| E4 | เวอร์ชัน | 2.0.0 ทั้ง backend/frontend package, `API_VERSION` (OpenAPI), image; `CHANGELOG.md` |

## 5. Guard tests (บังคับใช้ถาวรใน CI)

| Test | ตรวจอะไร |
|---|---|
| `backend/test/integration/financial-guard.int-spec.ts` | หลัง migrate + seed: ไม่มีคอลัมน์/ฟังก์ชัน/view ที่เกี่ยวกับราคา ต้นทุน มูลค่า (allowlist เฉพาะชื่อทั่วไป: `last_value`, `old_values`, `new_values`, `system_settings.value/value_type`) |
| `backend/src/common/financial-guard.spec.ts` | `openapi.json` ไม่มี field, enum หรือคำอธิบายเรื่องราคา/ต้นทุน/มูลค่า |
| `frontend/src/i18n/financial-guard.test.ts` | ข้อความหน้าจอ th/en ไม่มีคำว่า ราคา ต้นทุน มูลค่า บาท price cost value |

ถ้า test เหล่านี้ล้ม แปลว่ามีการเพิ่มข้อมูลการเงินกลับเข้ามา ซึ่งขัดกับ V3 ข้อ 14 (Financial Data Restriction)
