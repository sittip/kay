# 04 — Permission Matrix

ที่มา: `backend/src/common/authz/permissions.ts` (ค่าเริ่มต้นของ system role) → ถูกเขียนลงตาราง `permissions` / `role_permissions`
โดย bootstrap. หลังติดตั้ง ผู้ดูแลแก้สิทธิ์ของ role ได้จากหน้า "บทบาทและสิทธิ์" (ยกเว้น Super Admin ที่มีทุกสิทธิ์เสมอ)

## 1. Role ของ ASSET HUB ↔ role ในระบบ

| Role ใน spec | Role ในระบบ (code) | Warehouse scope | หมายเหตุ |
|---|---|---|---|
| Super Admin | `SUPER_ADMIN` | ALL | ทุกสิทธิ์ ล็อกไว้ |
| Inventory Admin | `INVENTORY_ADMIN` | ALL | ทุกอย่างยกเว้นผู้ใช้ / role / ตั้งค่าระบบ |
| (เจ้าหน้าที่คลังสาขา) | `WAREHOUSE_STAFF` | ASSIGNED | ทำรายการสต็อกเฉพาะคลังที่ได้รับมอบหมาย |
| Asset Admin | `ASSET_OFFICER` | VIEW_ALL | ทะเบียนครุภัณฑ์, มอบหมาย / เปลี่ยนผู้ครอบครอง, จัดการงานซ่อม (มอบหมายช่าง, ปิดงาน) |
| Technician | `TECHNICIAN` | VIEW_ALL | รับงาน, อัปเดตสถานะ, บันทึกผล, ปิดงาน |
| Employee | `EMPLOYEE` | ASSIGNED | เบิกให้ตนเอง, ดูครุภัณฑ์ที่ตนถือ, แจ้งซ่อม |
| (ผู้ตรวจสอบ) | `VIEWER` | VIEW_ALL | อ่านอย่างเดียว |
| Role ใหม่ในอนาคต | custom role (สร้างจาก UI / `POST /roles`) | เลือกได้ | ✅ Phase 2 รอบนี้ |

Warehouse scope: `ALL` = ทุกคลังทุกการกระทำ; `VIEW_ALL` = ดูทุกคลัง ทำรายการเฉพาะที่ `user_warehouse_access` อนุญาต;
`ASSIGNED` = เฉพาะคลังใน `user_warehouse_access` (แยก `can_view`, `can_operate`, `can_adjust`)

## 2. Matrix (✓ = ค่าเริ่มต้น)

| Permission | SA | INV | WH | ASSET | TECH | EMP | VIEW |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| user.read | ✓ | ✓ | | | | | |
| user.manage | ✓ | | | | | | |
| role.manage | ✓ | | | | | | |
| settings.manage | ✓ | | | | | | |
| audit.read | ✓ | ✓ | | | | | |
| master.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| master.manage | ✓ | ✓ | | | | | |
| product.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| product.manage / product.import | ✓ | ✓ | | | | | |
| warehouse.read | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| warehouse.manage / location.manage | ✓ | ✓ | | | | | |
| inventory.read | ✓ | ✓ | ✓ | ✓ | | ✓ | ✓ |
| stock.in.create / stock.out.create / stock.transfer.create / stock.return.create | ✓ | ✓ | ✓ | | | | |
| stock.out.self | ✓ | ✓ | ✓ | | | ✓ | |
| stock.adjust.create ¹ | ✓ | ✓ | ✓ | | | | |
| stock.reverse | ✓ | ✓ | | | | | |
| stock.count.manage | ✓ | ✓ | ✓ | | | | |
| stock.count.post ¹ | ✓ | ✓ | ✓ | | | | |
| asset.read | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| asset.read.own | ✓ | ✓ | | | | ✓ | |
| asset.manage / asset.issue | ✓ | ✓ | | ✓ | | | |
| asset.dispose ¹ | ✓ | ✓ | | ✓ | | | |
| asset.override | ✓ | ✓ | | | | | |
| repair.request | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | |
| repair.read | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| repair.manage | ✓ | ✓ | | | ✓ | | |
| repair.assign | ✓ | ✓ | | ✓ | | | |
| repair.close | ✓ | ✓ | | ✓ | ✓ | | |
| repair.parts.issue ² | ✓ | ✓ | | | ✓ | | |
| dashboard.read | ✓ | ✓ | ✓ | ✓ | ✓ | | ✓ |
| report.read | ✓ | ✓ | ✓ | ✓ | | | ✓ |
| report.export | ✓ | ✓ | ✓ | ✓ | | | |

¹ มีผลเฉพาะคลังที่ `user_warehouse_access.can_adjust = true` (หรือ scope ALL)

² เบิก/คืนอะไหล่ของใบซ่อมที่ตนเป็นช่างผู้รับผิดชอบเท่านั้น: เบิกในชื่อตนเอง (ใบเบิกปกติผ่าน stock engine) คืนได้เฉพาะอะไหล่ที่เบิกในชื่อตน ต้องมีสิทธิ์ operate คลังอะไหล่ และไม่เปิดเอกสารสต็อกอื่น (INV มีสิทธิ์นี้ตามกติกา "ทุกสิทธิ์ยกเว้น admin" แต่มี `stock.out.create` / `stock.return.create` อยู่แล้ว จึงไม่มีผลเพิ่ม)

## 3. ความต่างจาก spec ที่ต้องทราบ

- **Technician "เบิกใช้อะไหล่ตามสิทธิ์"**: สิทธิ์ `repair.parts.issue` (migration 0030) ให้ช่างที่ได้รับมอบหมายเบิก/คืนอะไหล่ของใบซ่อมนั้นผ่าน stock engine (`POST /repairs/{id}/parts`, `/parts/return`) ภายใต้สิทธิ์ operate คลัง — ผู้มี `stock.out.create` / `stock.return.create` ยังเบิก/คืนให้ใบซ่อมใดก็ได้เช่นเดิม (`repairs.int-spec`)
- **Asset Admin "จัดการ QR Code"**: ครอบคลุมด้วย `asset.read` (พิมพ์ QR) และ `asset.manage`
- **Lot (Phase 3)**: ไม่มีสิทธิ์แยก — ดู Lot ใช้ `inventory.read` (เห็นเฉพาะ Lot ของคลังที่มีสิทธิ์ดู หรือที่มีของอยู่ในคลังนั้น); แก้ข้อมูล Lot ใช้ `stock.in.create` + สิทธิ์ operate คลังที่รับ Lot (`lots.int-spec`)
- **Inventory Admin "ดูรายงานคลัง"** และ **Asset Admin "ดูรายงานครุภัณฑ์"**: ใช้ `report.read` ร่วมกัน ยังไม่แยกตามประเภทรายงาน

## 4. การบังคับใช้และการทดสอบ

- API: `PermissionsGuard` อ่านสิทธิ์จาก `role_permissions` ทุก request (ไม่ cache ใน JWT) จึงมีผลทันทีเมื่อแก้ role
- UI: เมนูและ route ซ่อนตามสิทธิ์ (`RequirePermission`) เป็นเพียงความสะดวก การป้องกันจริงอยู่ที่ API
- ทดสอบ (Phase 7): `permission-matrix.int-spec` เรียกทุก route (154) ด้วยทุก system role (7) แล้วตรวจว่า guard ปฏิเสธ (403 FORBIDDEN) ตรงกับสิทธิ์ใน `role_permissions` พอดี; `permission-matrix-doc.spec` ตรวจว่าตารางข้อ 2 ตรงกับ `ROLE_PERMISSIONS`
- ทดสอบ: `asset-hub-foundation.int-spec` (custom role ได้สิทธิ์ตามที่ grant: รายงาน 200, ผู้ใช้ 403), `security.int-spec`, `users.int-spec`;
  E2E `auth-users.spec` (role V3), `asset-hub.spec` (พนักงานเปิด Audit Log / ตั้งค่าไม่ได้)
