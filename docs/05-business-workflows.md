# 05 — Business Workflows

ทุก workflow ที่เปลี่ยนยอดสต็อกผ่าน **StockEngine.post()** ใน DB transaction เดียว (ดู [01-system-architecture.md §3](01-system-architecture.md))
ไม่มี Approval workflow — เอกสารถูกโพสต์ทันทีที่บันทึก แต่ควบคุมด้วยสิทธิ์และ audit log

## 5.0 Document & Asset State Machines

```mermaid
stateDiagram-v2
  direction LR
  [*] --> DRAFT : create (internal, same DB tx)
  DRAFT --> POSTED : post (ledger written)
  DRAFT --> CANCELLED : validation failed / discarded draft
  POSTED --> REVERSED : reversal document posted
  REVERSED --> [*]
```

```mermaid
stateDiagram-v2
  [*] --> IN_STOCK : Stock In (serial received)
  IN_STOCK --> ASSIGNED : Stock Out to employee
  ASSIGNED --> IN_STOCK : Return (usable condition)
  ASSIGNED --> DAMAGED : Return DAMAGED / BROKEN
  IN_STOCK --> DAMAGED : Condition edited to DAMAGED / BROKEN
  DAMAGED --> IN_STOCK : Inspected, condition edited to NEW / GOOD / FAIR
  DAMAGED --> REPAIR_REQUESTED : Repair request
  DAMAGED --> RETIRED : Retire (ADJ OUT)
  DAMAGED --> DISPOSED : Dispose (ADJ OUT)
  REPAIRED --> DAMAGED : Close, condition still bad (no holder)
  IN_STOCK --> REPAIR_REQUESTED : Repair request (REP-YYYY-######)
  ASSIGNED --> REPAIR_REQUESTED : Repair request by holder / staff
  REPAIR_REQUESTED --> UNDER_REPAIR : Start repair
  REPAIR_REQUESTED --> WAITING_PARTS
  REPAIR_REQUESTED --> REPAIRED
  UNDER_REPAIR --> WAITING_PARTS : Waiting for parts
  WAITING_PARTS --> UNDER_REPAIR : Parts arrived
  UNDER_REPAIR --> REPAIRED : Completed (REPAIRED)
  WAITING_PARTS --> REPAIRED : Completed (REPAIRED)
  REPAIRED --> IN_STOCK : Close (no holder)
  REPAIRED --> ASSIGNED : Close (back to holder)
  REPAIR_REQUESTED --> IN_STOCK : Cancel / not repaired
  UNDER_REPAIR --> ASSIGNED : Cancel / not repaired (holder)
  IN_STOCK --> IN_STOCK : Transfer (slot / warehouse)
  IN_STOCK --> RETIRED : Retire / Adjustment LOST (ADJ OUT)
  RETIRED --> IN_STOCK : Adjustment FOUND (LOST only) / reversal
  RETIRED --> DISPOSED : Dispose (no stock movement)
  IN_STOCK --> DISPOSED : Dispose (ADJ OUT)
  DISPOSED --> [*]
```

> บังคับโดยฐานข้อมูล (migration 0021 ปรับใน 0026, `fn_asset_transition_allowed` + `trg_asset_status_transition`): อนุญาต 34 การเปลี่ยนสถานะ (แผนภาพย่อบางเส้น: ทุกสถานะซ่อม `REPAIR_REQUESTED / UNDER_REPAIR / WAITING_PARTS / REPAIRED` ออกไป `IN_STOCK`, `DAMAGED` หรือ `ASSIGNED` ได้เมื่อยกเลิกหรือซ่อมไม่ได้; `RETIRED → DAMAGED` เมื่อพบของที่หายแต่ชำรุด) นอกนั้นถูกปฏิเสธด้วย `INVALID_ASSET_TRANSITION` แม้เขียน SQL ตรง; เข้า 4 สถานะซ่อมได้เฉพาะเมื่อมีใบแจ้งซ่อมที่ยังไม่ปิด/ยกเลิก และกลับ `IN_STOCK / ASSIGNED` ได้เมื่อไม่มีใบแจ้งซ่อมที่ยัง active; `DISPOSED` เป็นสถานะสุดท้าย; ASSET HUB Phase 4 (migration 0026) เพิ่มสถานะ `DAMAGED` = อยู่บนชั้นวางและสภาพ `DAMAGED / BROKEN` (CHECK `chk_asset_damaged`; `IN_STOCK` ต้องสภาพใช้งานได้ `chk_asset_in_stock`) — เบิกจ่ายไม่ได้ ไปต่อได้เฉพาะ แจ้งซ่อม / ปลดระวาง / จำหน่าย / กลับ `IN_STOCK` หลังตรวจสอบ; ของหายยังเป็น `RETIRED` + `retirement_code = LOST`

## 5.1 Stock In (รับสินค้าจาก Supplier)

```mermaid
sequenceDiagram
  autonumber
  actor WS as Warehouse Staff
  participant UI as Web UI
  participant API as StockInController
  participant ENG as StockEngine
  participant DB as PostgreSQL
  participant ST as Supabase Storage

  WS->>UI: เลือกคลัง, Supplier, เลขที่ PO/Invoice
  WS->>UI: เพิ่มรายการ (สแกน barcode / ค้นหา) + เลือก Slot (สแกน QR)
  Note over UI: SERIALIZED → กรอก/สแกน serial ทีละชิ้น (จำนวน = จำนวน serial)
  WS->>UI: แนบใบส่งของ
  UI->>API: POST /attachments/upload-url
  UI->>ST: PUT file (signed URL)
  UI->>API: POST /stock-in (Idempotency-Key)
  API->>API: Guard: stock.in.create + can_operate(warehouse)
  API->>ENG: post(STOCK_IN)
  ENG->>DB: BEGIN
  ENG->>DB: idempotency lookup
  ENG->>DB: validate product active, slot = SLOT ของคลังนี้ active, capacity
  ENG->>DB: check serial ไม่ซ้ำ (product, serial)
  ENG->>DB: INSERT header (DRAFT, IN-YYYY-######) + items
  ENG->>DB: INSERT assets (AST-######, status IN_STOCK, warranty)
  ENG->>DB: UPDATE header → POSTED
  ENG->>DB: INSERT ledger IN (trigger: upsert+lock balance, avg cost)
  ENG->>DB: INSERT asset_history (RECEIVED), audit_logs, link attachments
  ENG->>DB: COMMIT
  API-->>UI: 201 IN-2026-000012 + asset codes
  UI-->>WS: แสดงผล + ปุ่มพิมพ์ QR label ของ asset
```

**Validation**: qty > 0, `unit.allow_decimal` = false ⇒ จำนวนเต็ม, SERIALIZED ⇒ จำนวน serial = qty และ qty เป็นจำนวนเต็ม, ความจุ slot (ถ้ากำหนด) ≥ ยอดปัจจุบัน + รับเข้า

## 5.2 Stock Out (เบิกโดยตรง ไม่ต้องอนุมัติ)

```mermaid
flowchart TD
  A[เริ่ม: Staff หรือ Employee เปิดฟอร์มเบิก] --> B[เลือกคลัง]
  B --> C[ระบุผู้เบิก + แผนก<br/>Employee = ตัวเองอัตโนมัติ]
  C --> D[ระบุวัตถุประสงค์ *บังคับ]
  D --> E{ประเภทสินค้า}
  E -- QUANTITY --> F[เลือกสินค้า → ระบบแสดงยอดพร้อมจ่ายต่อ Slot<br/>เลือก Slot + จำนวน]
  E -- SERIALIZED --> G[สแกน Asset QR / เลือก serial<br/>เฉพาะ status = IN_STOCK]
  F --> H[ตรวจยอดฝั่ง UI: qty ≤ available]
  G --> H
  H --> I[Submit + Idempotency-Key]
  I --> J[API: permission + warehouse access]
  J --> K[BEGIN · lock balances ORDER BY product, location FOR UPDATE<br/>lock assets FOR UPDATE]
  K --> L{ยอดพอทุกบรรทัด?<br/>asset ยัง IN_STOCK?}
  L -- ไม่ --> M[ROLLBACK · 409 INSUFFICIENT_STOCK / ASSET_NOT_AVAILABLE<br/>แสดงบรรทัดที่ผิด]
  L -- ใช่ --> N[INSERT header ISS-… + items · POSTED]
  N --> O[INSERT ledger OUT → trigger ตัด balance]
  O --> P[Asset: status ASSIGNED, location NULL, holder = ผู้เบิก<br/>INSERT asset_assignments + asset_history]
  P --> Q[audit_logs · COMMIT]
  Q --> R[201 + พิมพ์ใบเบิก PDF]
```

**ผู้จ่าย** = `issued_by` (ผู้ login) · **ผู้เบิก** = `requester_id` · **ผู้ทำรายการ** = `created_by`
Employee self-service: `requester_id` ถูกบังคับเป็นตนเอง และต้องมีสิทธิ์ `stock.out.self` + คลังที่ได้รับอนุญาต

## 5.3 Concurrent Stock Out (Row-Level Locking)

```mermaid
sequenceDiagram
  participant T1 as Request A (เบิก 15)
  participant DB as stock_balances row (qty 20)
  participant T2 as Request B (เบิก 15)
  T1->>DB: SELECT … FOR UPDATE (ได้ lock)
  T2->>DB: SELECT … FOR UPDATE (รอ)
  T1->>DB: ledger OUT 15 → qty 5
  T1->>DB: COMMIT (ปล่อย lock)
  DB-->>T2: ได้ lock, อ่าน qty = 5
  T2->>T2: 5 < 15 → ROLLBACK, 409 INSUFFICIENT_STOCK
```

ทดสอบแล้วใน Phase 1: 10 sessions พร้อมกัน เบิกครั้งละ 15 จาก 100 → สำเร็จ 6 / ปฏิเสธ 4 / คงเหลือ 10 / ledger ตรง balance

## 5.4 Stock Transfer (ระหว่างคลัง / ระหว่าง Slot) ✅ (Phase 8)

```mermaid
sequenceDiagram
  autonumber
  actor WS as Warehouse Staff
  participant API
  participant DB
  WS->>API: POST /transfers {fromWH, toWH, lines[from slot, to slot, qty | assetId]}
  API->>API: can_operate ทั้ง fromWH และ toWH
  API->>DB: BEGIN
  API->>DB: ตรวจ: from slot ∈ fromWH, to slot ∈ toWH, active, from ≠ to
  API->>DB: lock assets (ORDER BY id) → balances ต้นทาง+ปลายทาง (ORDER BY product, location)
  API->>DB: ตรวจยอดต้นทาง, capacity ปลายทาง
  API->>DB: INSERT TRF-… header + items → POSTED
  loop ต่อบรรทัด
    API->>DB: ledger OUT (ต้นทาง, avg cost ต้นทาง)
    API->>DB: ledger IN (ปลายทาง, จำนวนเดียวกัน)
  end
  API->>DB: asset: warehouse_id/location_id ใหม่ + asset_history TRANSFERRED
  API->>DB: audit · COMMIT
```
ถ้าบรรทัดใดล้มเหลว ทั้งเอกสาร ROLLBACK — ไม่มีสถานะต้นทางถูกตัดแต่ปลายทางไม่ได้รับ (integration test บังคับให้ ledger แถวสุดท้ายล้ม แล้วตรวจว่ายอด/เอกสาร/asset ไม่เปลี่ยน)

- โอน A→B และ B→A พร้อมกัน: ทุกคำขอล็อกในลำดับ (product, location) เดียวกัน จึงไม่เกิด deadlock (ทดสอบ 30 คำขอพร้อมกัน ไม่มี retry 40P01)
- ในเอกสารที่มีบรรทัดโอน (product, slot) เป็นทั้งต้นทางและปลายทางไม่ได้ — ผลลัพธ์จึงไม่ขึ้นกับลำดับการโพสต์
- UI `/transfers`: เลือกคลังต้นทาง/ปลายทาง, slot ต้นทาง (แสดงยอดคงเหลือ) หรือ asset, slot ปลายทาง

## 5.5 Stock Return (รับคืน เชื่อมรายการเบิกเดิม) ✅ (Phase 8)

```mermaid
flowchart TD
  A[เลือกผู้คืน หรือสแกน Asset QR] --> B[GET /returns/returnable<br/>รายการเบิกที่คืนยังไม่ครบ]
  B --> C[เลือกบรรทัดเบิกเดิม reference_item_id]
  C --> D[ระบุจำนวนคืน ≤ quantity − returned_quantity]
  D --> E[ตรวจสภาพ: NEW / GOOD / FAIR / DAMAGED / BROKEN]
  E --> F[เลือก Slot รับคืน]
  F --> G[POST /returns]
  G --> H[BEGIN · lock บรรทัดเบิกเดิม FOR UPDATE + asset + balance]
  H --> I{คืนเกิน? asset ยังถืออยู่โดยผู้คืน?}
  I -- ผิด --> X[409]
  I -- ถูก --> J[INSERT RTN-… · ledger IN @ cost ของบรรทัดเบิกเดิม]
  J --> K[UPDATE issue line returned_quantity += qty]
  K --> L{SERIALIZED?}
  L -- ใช่ --> M[ปิด asset_assignments: returned_at, condition_on_return<br/>asset: location = slot, holder = NULL<br/>status = IN_STOCK หรือ DAMAGED ตามสภาพ]
  L -- ไม่ --> N[ข้าม]
  M --> O[asset_history RETURNED · audit · COMMIT]
  N --> O
```

- เอกสารรับคืนหนึ่งใบต่อผู้เบิกหนึ่งคน; คืนเข้าคลังใดก็ได้ที่ผู้บันทึก operate ได้
- คืนพร้อมกันหลายคำขอบนบรรทัดเบิกเดียว: ล็อกบรรทัดเบิก `FOR UPDATE` ทำให้ผ่านได้เท่าที่ค้างพอดี ส่วนเกิน ⇒ `409 RETURN_EXCEEDS_ISSUED`
- UI `/returns`: ค้นหารายการค้างคืน → เลือก → จำนวน (ค่าเริ่มต้น = ที่ค้าง), สภาพ, slot รับคืน

## 5.6 Stock Adjustment (จำกัดสิทธิ์) ✅ (Phase 8)

1. ผู้มีสิทธิ์ `stock.adjust.create` + `can_adjust` ของคลังเลือกสินค้า/slot (หรือ asset)
2. กรอก **ยอดใหม่** + reason code + เหตุผล (บังคับ); UI ส่งยอดที่ผู้ใช้เห็นเป็น `expectedQuantity`
3. Server: BEGIN → lock balance → อ่าน `qty_before` (ไม่ตรง `expectedQuantity` ⇒ `409 BALANCE_CHANGED` ให้ผู้ใช้ตัดสินใหม่) → `diff = new − before`
   - diff > 0 → ledger IN ตามผลต่าง
   - diff < 0 → ledger OUT
   - diff = 0 → ปฏิเสธ (ไม่มีอะไรเปลี่ยน)
4. INSERT `stock_adjustments` (before/after/difference/reason), asset → LOST/IN_STOCK ตามกรณี
5. audit log `STOCK_ADJUSTMENT.POST` พร้อม old/new values → COMMIT

## 5.7 Stock Count ✅ (Phase 8)

```mermaid
flowchart LR
  A[สร้างรอบนับ<br/>คลัง + scope location<br/>blind / non-blind] --> B[Start: snapshot ยอดระบบ<br/>→ stock_count_items]
  B --> C[นับ: สแกน Slot QR →<br/>สแกนสินค้า/asset → ใส่จำนวน]
  C --> D{นับครบทุกบรรทัด?}
  D -- ไม่ --> C
  D -- ใช่ --> E[Complete: แสดง Variance report]
  E --> F{ยืนยันปรับปรุง?<br/>สิทธิ์ stock.count.post}
  F -- นับใหม่ --> C
  F -- ยกเลิก --> G[CANCELLED<br/>ไม่กระทบยอด]
  F -- ยืนยัน --> H[POST: สร้าง COUNT_ADJUSTMENT CNA-…<br/>adjust = counted − book_qty ณ เวลาที่นับบรรทัดนั้น<br/>stock_adjustments ผูก count_item]
  H --> I[POSTED · ประวัติเก็บถาวร]
```

- เปิดรอบนับซ้อนใน scope เดียวกัน/ซ้อนทับกันไม่ได้ (advisory lock ต่อคลัง + partial unique index ⇒ `409 COUNT_SCOPE_BUSY`)
- **Movement ระหว่างนับ:** ตอนบันทึกการนับบรรทัดใด อ่านยอด ณ ขณะนั้น (`FOR SHARE`) เป็น `book_qty`; ผลต่าง = นับได้ − `book_qty` แล้วตอน post ปรับจากยอดปัจจุบันด้วยผลต่างนั้น (ไม่ต่ำกว่า 0)
  - ตัวอย่าง: snapshot 50 → เบิก 5 ก่อนนับ (book 45) → นับได้ 44 → รับเข้า 10 หลังนับ (ยอด 55) → post ปรับ −1 ⇒ 54
- Blind count: ซ่อนยอดระบบ/ผลต่างจนปิดการนับ; หน้า `/stock-counts/:id` สแกนป้าย QR slot แล้วสแกนสินค้า/asset (ADD/SET) หรือพิมพ์จำนวนในตาราง
- ลำดับสถานะบังคับด้วย trigger: DRAFT→IN_PROGRESS→COMPLETED→POSTED, COMPLETED→IN_PROGRESS (นับใหม่), ยกเลิกได้ก่อน POSTED; บรรทัดแก้ได้เฉพาะ DRAFT/IN_PROGRESS
- post ซ้ำ/พร้อมกัน: ผ่านครั้งเดียว ที่เหลือ ⇒ `409 COUNT_INVALID_STATUS`
- Asset ที่พบแต่ไม่อยู่ใน snapshot → บรรทัด `is_unexpected = true` (เช่น วางผิด slot → แนะนำ transfer แทน adjust)

## 5.8 Reversal (ยกเลิกเอกสารที่ POSTED) ✅ (Phase 8)

1. SA/IA เปิดเอกสาร → "ยกเลิกด้วย Reversal" + เหตุผล
2. BEGIN → lock header เดิม `FOR UPDATE` → ต้องเป็น POSTED และยังไม่มี reversal (`reversal_of_id UNIQUE`)
3. สร้างเอกสาร REVERSAL (REV-…) ที่ ledger กลับทิศทุกแถวด้วยจำนวนเดิม
   - ย้อน STOCK_IN: ตัดออก → ถ้าของถูกเบิกไปแล้ว ยอดไม่พอ ⇒ 409 (ต้องคืนก่อน)
   - ย้อน STOCK_OUT ที่มี asset: asset ต้องยังถือโดยผู้เบิก → ปิด assignment, กลับ IN_STOCK
   - ย้อน STOCK_OUT ที่มีการคืนแล้ว ⇒ `409 REVERSAL_NOT_ALLOWED (HAS_RETURNS)` ต้องย้อน RETURN ก่อน
   - ย้อน STOCK_IN ที่มี asset: asset → `DISPOSED` + `voided_at` (serial นำกลับมารับใหม่ได้)
   - ย้อน TRANSFER/RETURN/ADJUSTMENT/COUNT_ADJUSTMENT: asset กลับสู่ตำแหน่ง/สถานะเดิม; asset ที่ถูกเปลี่ยนไปแล้ว ⇒ `409 REVERSAL_NOT_ALLOWED (ASSET_MOVED/ASSET_STATE/ASSET_DISPOSED)`
   - ย้อนเอกสาร REVERSAL ไม่ได้ (`IS_REVERSAL`)
4. UPDATE เอกสารเดิม `POSTED → REVERSED` (trigger อนุญาตเฉพาะการเปลี่ยนนี้); กลับรายการครั้งที่สอง (รวมพร้อมกัน 6 คำขอ) ⇒ `409 ALREADY_REVERSED`
5. audit log → COMMIT

## 5.9 Asset Lifecycle: Retire & Disposal ✅ (Phase 7, V3-C)

ทุกการเปลี่ยนแปลงล็อกแถว asset (`FOR UPDATE`) ก่อนเสมอ — ลำดับเดียวกับการเบิก (asset → balance) จึงไม่เกิด deadlock และคำขอที่แข่งกันบน asset เดียวกัน (เบิก / แจ้งซ่อม / จำหน่าย) สำเร็จได้เพียงรายการเดียว ที่เหลือได้ 409

- **แก้ไขสภาพ** (`asset.manage`, `PATCH /assets/:id` พร้อม `If-Match`): `condition` NEW/GOOD/FAIR/DAMAGED/BROKEN ไม่เปลี่ยนสถานะ ไม่กระทบยอด
- **ปลดระวาง** (`asset.dispose` + adjust, `Idempotency-Key`): IN_STOCK → เอกสาร ADJUSTMENT OUT (เหตุผล LOST/DAMAGED/OTHER ตามรหัส) → `RETIRED` + `retired_at`, `retirement_code` (UNREPAIRABLE / OBSOLETE / LOST / OTHER), `retirement_note`; history `RETIRED`
- **จำหน่าย** (`asset.dispose` + adjust, `Idempotency-Key`): จาก IN_STOCK → ADJUSTMENT OUT + DISPOSED; จาก RETIRED → DISPOSED โดยไม่มีการเคลื่อนไหวสต็อก (ตัดยอดไปแล้วตอนปลดระวาง; key + hash เก็บใน history เพื่อ replay); history `DISPOSED`
- **ปรับยอด LOST / FOUND**: LOST → `RETIRED/LOST`; FOUND รับได้เฉพาะ `RETIRED` ที่รหัส LOST แล้วล้างข้อมูลปลดระวาง; ตรวจนับก็ใช้กฎเดียวกัน
- **แจ้งเตือนประกัน**: `asset.warranty_alert_days` (ค่าเริ่มต้น 60) — ไม่นับ RETIRED / DISPOSED

## 5.9.1 Repair Management ✅ (V3-C)

```mermaid
stateDiagram-v2
  [*] --> REPAIR_REQUESTED : ใหม่ (repair.request)
  REPAIR_REQUESTED --> RECEIVED : รับเรื่อง (repair.manage / repair.assign)
  RECEIVED --> DIAGNOSING : ตรวจสอบอาการ (repair.manage, ไม่บังคับ)
  RECEIVED --> UNDER_REPAIR : เริ่มซ่อม (repair.manage)
  DIAGNOSING --> UNDER_REPAIR : เริ่มซ่อม
  DIAGNOSING --> WAITING_PARTS : รออะไหล่
  UNDER_REPAIR --> WAITING_PARTS : รออะไหล่
  WAITING_PARTS --> UNDER_REPAIR : อะไหล่มาแล้ว
  UNDER_REPAIR --> COMPLETED : ซ่อมเสร็จ (REPAIRED)
  UNDER_REPAIR --> UNREPAIRABLE : ซ่อมไม่ได้ (NOT_REPAIRED)
  DIAGNOSING --> COMPLETED
  DIAGNOSING --> UNREPAIRABLE
  WAITING_PARTS --> COMPLETED
  WAITING_PARTS --> UNREPAIRABLE
  COMPLETED --> CLOSED : ปิดงาน (repair.close)
  UNREPAIRABLE --> CLOSED : ปิดงาน (repair.close)
  REPAIR_REQUESTED --> CANCELLED : ยกเลิก (ผู้แจ้งได้เฉพาะสถานะนี้; เจ้าหน้าที่ได้ทุกสถานะ active)
  CLOSED --> [*]
  CANCELLED --> [*]
```

| สถานะใบแจ้งซ่อม | สถานะครุภัณฑ์ |
|---|---|
| REPAIR_REQUESTED, RECEIVED | REPAIR_REQUESTED |
| DIAGNOSING, UNDER_REPAIR | UNDER_REPAIR |
| WAITING_PARTS | WAITING_PARTS |
| COMPLETED (REPAIRED) | REPAIRED (รอปิดงาน, โอนย้ายได้) |
| UNREPAIRABLE, CLOSED, CANCELLED | กลับผู้ถือครอง (`ASSIGNED`) หรือชั้นวาง (`IN_STOCK` / `DAMAGED` ตามสภาพ) |

**อะไหล่ซ่อม (Phase 5, กฎข้อ 12)**: ระหว่าง RECEIVED / DIAGNOSING / UNDER_REPAIR / WAITING_PARTS ผู้มี `stock.out.create` เบิกอะไหล่ได้ที่หน้างานซ่อม → เอกสาร STOCK_OUT ผูก `repair_id` (ผู้เบิก = ช่างที่รับผิดชอบ, Lot FIFO หรือเลือก, ตัดสต็อกใน transaction เดียว, ไม่ติดลบ) → อะไหล่ที่ไม่ได้ใช้คืนด้วย RETURN ของบรรทัดเดิม (กลับ Lot เดิม, ทำได้แม้ปิดงานแล้ว) → หน้างานซ่อมแสดง เบิก / คืน / ใช้จริง ต่อบรรทัด; ไม่มีราคา

1. **แจ้งซ่อม** `POST /repairs`: ล็อก asset → ต้อง IN_STOCK / ASSIGNED (ไม่งั้น `REPAIR_ALREADY_OPEN` / `INVALID_ASSET_TRANSITION`) → ผู้แจ้งต้องเป็นผู้ถือครอง หรือเจ้าหน้าที่ที่ดูคลังนั้นได้ (นอกขอบเขต = 404) → เลข `REP-YYYY-######` (ปีไทย-กรุงเทพ, ต่อเนื่องทั้งปี) → `due_at` = เวลาแจ้ง + SLA ตามความเร่งด่วน (`repair.sla_hours`: URGENT 24 / HIGH 72 / NORMAL 168 / LOW 336 ชม.) → status history + asset history `REPAIR_REQUESTED` + audit → แจ้งเตือนผู้มี `repair.manage / repair.assign` ของคลังนั้น
2. ใบแจ้งซ่อมที่ยัง active มีได้ใบเดียวต่อ asset (`uq_repair_active_asset`) — แจ้งพร้อมกัน 10 คำขอสำเร็จ 1
3. ทุกขั้นล็อก asset → ใบแจ้งซ่อม (`FOR UPDATE`) ตรวจสิทธิ์และสถานะ (`REPAIR_INVALID_STATUS`) แล้วบันทึก status history, asset history (`REPAIR_UPDATED / REPAIR_COMPLETED / REPAIR_CLOSED`), audit `REPAIR.<ACTION>` และแจ้งเตือนผู้แจ้ง/ช่างที่ได้รับมอบหมาย/ผู้ปิดงาน (ไม่แจ้งผู้ทำรายการเอง)
4. **บันทึกการซ่อม** (`repair.manage`): สิ่งที่ตรวจพบ, วิธีแก้, ผล, หมายเหตุ, อะไหล่ (ชื่อ, จำนวน > 0, หน่วย, สินค้าอ้างอิง — **ไม่มีราคา**)
5. **รูป/ไฟล์**: signed upload เดียวกับเอกสารสต็อก, tag `BEFORE / AFTER`, ผู้แจ้งแนบได้ระหว่างที่ยังไม่ปิด
6. การซ่อมไม่ขยับสต็อก: ยอดยังอยู่ที่ slot เดิม (หรือยังอยู่กับผู้ถือครอง) แต่เบิกไม่ได้; **โอนย้าย** ได้เมื่อ REPAIRED หรือ (สถานะซ่อมอื่น) ต้องมี `asset.override` + `overrideReason` (ไม่งั้น `ASSET_IN_REPAIR`) — คลังของใบแจ้งซ่อมย้ายตามทรัพย์สิน

## 5.10 Location Management

- สร้างทีละระดับหรือ bulk grid; `full_code` = รหัสพ่อ + `-` + รหัสตนเอง; QR = `LOC:<warehouse_code>:<full_code>`
- ปิดใช้งาน: ต้องไม่มี balance > 0 และไม่มี asset ใน subtree → ปิดทั้ง subtree
- ความจุ: ตรวจตอน Stock In/Transfer/Return; ถ้าเกิน ⇒ `409 LOCATION_CAPACITY_EXCEEDED` (ตั้งค่า `stock.capacity_mode = BLOCK|WARN`)
