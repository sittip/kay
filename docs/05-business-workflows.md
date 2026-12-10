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
  ASSIGNED --> IN_STOCK : Return (GOOD / FAIR / NEW)
  ASSIGNED --> DAMAGED : Return (DAMAGED / BROKEN)
  IN_STOCK --> IN_REPAIR : Send to repair
  DAMAGED --> IN_REPAIR : Send to repair
  IN_REPAIR --> IN_STOCK : Repair completed OK
  IN_REPAIR --> DAMAGED : Cannot repair
  IN_STOCK --> IN_STOCK : Transfer (slot / warehouse)
  IN_STOCK --> LOST : Adjustment (LOST)
  IN_STOCK --> DAMAGED : Mark damaged (no stock movement)
  DAMAGED --> IN_STOCK : Mark usable (no stock movement)
  ASSIGNED --> LOST : Reported lost by holder
  DAMAGED --> LOST : Adjustment (LOST)
  DAMAGED --> DISPOSED : Dispose
  IN_STOCK --> DISPOSED : Dispose
  LOST --> IN_STOCK : Adjustment (FOUND)
  DISPOSED --> [*]
```

> บังคับโดยฐานข้อมูล (migration 0016, `fn_asset_transition_allowed` + `trg_asset_status_transition`): การเปลี่ยนสถานะนอกแผนภาพถูกปฏิเสธด้วย `INVALID_ASSET_TRANSITION` แม้เขียน SQL ตรง; `DISPOSED` เป็นสถานะสุดท้าย; เข้า `IN_REPAIR` ได้เฉพาะเมื่อมีใบส่งซ่อมที่เปิดอยู่ และออกได้เมื่อปิดใบซ่อมแล้วเท่านั้น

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
  ENG->>DB: INSERT header (DRAFT, RCV-YYYYMM-#####) + items
  ENG->>DB: INSERT assets (AST-######, status IN_STOCK, warranty)
  ENG->>DB: UPDATE header → POSTED
  ENG->>DB: INSERT ledger IN (trigger: upsert+lock balance, avg cost)
  ENG->>DB: INSERT asset_history (RECEIVED), audit_logs, link attachments
  ENG->>DB: COMMIT
  API-->>UI: 201 RCV-202612-00012 + asset codes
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

## 5.4 Stock Transfer (ระหว่างคลัง / ระหว่าง Slot)

```mermaid
sequenceDiagram
  autonumber
  actor WS as Warehouse Staff
  participant API
  participant DB
  WS->>API: POST /transfers {fromWH, toWH, items[from slot, to slot, qty | assetId]}
  API->>API: can_operate ทั้ง fromWH และ toWH
  API->>DB: BEGIN
  API->>DB: ตรวจ: from slot ∈ fromWH, to slot ∈ toWH, active, from ≠ to
  API->>DB: lock balances ต้นทาง+ปลายทาง (ORDER BY product, location)
  API->>DB: ตรวจยอดต้นทาง, capacity ปลายทาง
  API->>DB: INSERT TRF-… header + items → POSTED
  loop ต่อบรรทัด
    API->>DB: ledger OUT (ต้นทาง, avg cost ต้นทาง)
    API->>DB: ledger IN (ปลายทาง, unit_cost = cost ที่ออกจากต้นทาง)
  end
  API->>DB: asset: warehouse_id/location_id ใหม่ + asset_history TRANSFERRED
  API->>DB: audit · COMMIT
```
ถ้าบรรทัดใดล้มเหลว ทั้งเอกสาร ROLLBACK — ไม่มีสถานะต้นทางถูกตัดแต่ปลายทางไม่ได้รับ

## 5.5 Stock Return (รับคืน เชื่อมรายการเบิกเดิม)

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

## 5.6 Stock Adjustment (จำกัดสิทธิ์)

1. ผู้มีสิทธิ์ `stock.adjust.create` + `can_adjust` ของคลังเลือกสินค้า/slot (หรือ asset)
2. กรอก **ยอดใหม่** + reason code + เหตุผล (บังคับ)
3. Server: BEGIN → lock balance → อ่าน `qty_before` → `diff = new − before`
   - diff > 0 → ledger IN @ avg cost ปัจจุบัน (หรือ unit price ถ้าไม่มีต้นทุน)
   - diff < 0 → ledger OUT
   - diff = 0 → ปฏิเสธ (ไม่มีอะไรเปลี่ยน)
4. INSERT `stock_adjustments` (before/after/difference/reason), asset → LOST/IN_STOCK ตามกรณี
5. audit log `STOCK_ADJUSTMENT.POST` พร้อม old/new values → COMMIT

## 5.7 Stock Count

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
  F -- ยืนยัน --> H[POST: สร้าง COUNT_ADJUSTMENT CNA-…<br/>adjust = counted − snapshot − movement ระหว่างนับ<br/>stock_adjustments ผูก count_item]
  H --> I[POSTED · ประวัติเก็บถาวร]
```

- เปิดรอบนับซ้อนใน scope เดียวกันไม่ได้ (partial unique index)
- Asset ที่พบแต่ไม่อยู่ใน snapshot → บรรทัด `is_unexpected = true` (เช่น วางผิด slot → แนะนำ transfer แทน adjust)

## 5.8 Reversal (ยกเลิกเอกสารที่ POSTED)

1. SA/IA เปิดเอกสาร → "ยกเลิกด้วย Reversal" + เหตุผล
2. BEGIN → lock header เดิม `FOR UPDATE` → ต้องเป็น POSTED และยังไม่มี reversal (`reversal_of_id UNIQUE`)
3. สร้างเอกสาร REVERSAL (REV-…) ที่ ledger กลับทิศทุกแถวด้วย unit_cost เดิม
   - ย้อน STOCK_IN: ตัดออก → ถ้าของถูกเบิกไปแล้ว ยอดไม่พอ ⇒ 409 (ต้องคืนก่อน)
   - ย้อน STOCK_OUT ที่มี asset: asset ต้องยังถือโดยผู้เบิก → ปิด assignment, กลับ IN_STOCK
   - ย้อน STOCK_OUT ที่มีการคืนบางส่วนแล้ว ⇒ ย้อนได้เฉพาะส่วนที่ยังไม่คืน หรือต้องย้อน RETURN ก่อน
4. UPDATE เอกสารเดิม `POSTED → REVERSED` (trigger อนุญาตเฉพาะการเปลี่ยนนี้)
5. audit log → COMMIT

## 5.9 Asset Lifecycle: Repair & Disposal ✅ (Phase 7)

ทุกการเปลี่ยนแปลงล็อกแถว asset (`FOR UPDATE`) ก่อนเสมอ — ลำดับเดียวกับการเบิก (asset → balance) จึงไม่เกิด deadlock และคำขอที่แข่งกันบน asset เดียวกัน (เบิก / ส่งซ่อม / จำหน่าย) สำเร็จได้เพียงรายการเดียว ที่เหลือได้ 409

- **ส่งซ่อม** (`asset.repair` + operate): asset ต้องอยู่ในคลัง (IN_STOCK/DAMAGED) → `asset_repairs` OPEN (`RPR-YYYYMM-#####`, `status_before`) → status IN_REPAIR (ยอดยังอยู่ที่ slot เดิม แต่ไม่ถูกนับเป็นพร้อมจ่าย); history `REPAIR_SENT`
- **ซ่อมเสร็จ**: ค่าซ่อม, ผล, สภาพหลังซ่อม → GOOD/FAIR/NEW = IN_STOCK, DAMAGED/BROKEN = DAMAGED; history `REPAIR_COMPLETED`
- **ยกเลิกการซ่อม**: กลับเป็นสถานะก่อนส่งซ่อม (`status_before`); history `STATUS_CHANGED`
- **แจ้งชำรุด / กลับมาใช้งานได้** (`asset.manage`): IN_STOCK ↔ DAMAGED พร้อมสภาพที่สอดคล้อง ไม่กระทบยอด
- **จำหน่าย** (`asset.dispose` + adjust): IN_STOCK/DAMAGED → เอกสาร ADJUSTMENT OUT (`ADJ-YYYYMM-#####`, ผ่าน Stock Engine, ต้องมี `Idempotency-Key`) + `stock_adjustments` (before/after, reason DAMAGED หรือ OTHER) + asset DISPOSED, `disposal_method/value/reason`, location = NULL; history `DISPOSED`
- **แจ้งเตือนประกัน**: `asset.warranty_alert_days` (ค่าเริ่มต้น 60) — สถานะ EXPIRING / EXPIRED ในรายการ, ตัวกรอง และ `/assets/stats`

## 5.10 Location Management

- สร้างทีละระดับหรือ bulk grid; `full_code` = รหัสพ่อ + `-` + รหัสตนเอง; QR = `LOC:<warehouse_code>:<full_code>`
- ปิดใช้งาน: ต้องไม่มี balance > 0 และไม่มี asset ใน subtree → ปิดทั้ง subtree
- ความจุ: ตรวจตอน Stock In/Transfer/Return; ถ้าเกิน ⇒ `409 LOCATION_CAPACITY_EXCEEDED` (ตั้งค่า `stock.capacity_mode = BLOCK|WARN`)
