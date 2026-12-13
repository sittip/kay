# 08 — Production Deployment (Phase 8)

**สถานะ: ซ้อม deploy ครบแล้ว — ยังไม่ได้ deploy ขึ้น cloud จริง** (ต้องใช้บัญชีและ secret ของเจ้าของระบบ ดูข้อ 4)

วิธี deploy ที่ใช้: **Vercel (2 โปรเจกต์) + Supabase (Postgres, Auth, Storage)** ตามคู่มือ [13-deploy-vercel.md](../13-deploy-vercel.md)
(ทางเลือก Docker: `ops/deploy/deploy.sh` + [08-operations-runbook.md](../08-operations-runbook.md))

## 1. การซ้อม deploy (รันจริง 13 ธ.ค. 2026, เครื่องพัฒนา, PostgreSQL 16)

ใช้ขั้นตอนเดียวกับที่ Vercel รัน: `npm run build && npm run vercel-build` ด้วย `VERCEL_ENV=production NODE_ENV=production`
แล้วเรียก API ผ่าน serverless `handler` จริง (`backend/api/index.js`) — ต่างจาก Vercel จริงตรงที่ไม่มี TLS/pooler ของ Supabase

| การซ้อม | ผล |
|---|---|
| **A. ติดตั้งใหม่** (ฐานว่าง = Supabase project ใหม่) | migration 28 ไฟล์, bootstrap สร้าง 7 role, 11 settings, ผู้ดูแลคนแรกจาก `BOOTSTRAP_ADMIN_EMAIL`; **ไม่มีข้อมูลตัวอย่าง**; ผู้ดูแลเข้าระบบครั้งแรกแล้วผูกบัญชี Supabase ได้ (SUPER_ADMIN); smoke 14/14 ผ่าน |
| **B. อัปเกรดจาก 2.0.0** (`5b44b0d`, ก่อน ASSET HUB) | ฐาน 2.0.0 + seed + k6 race (311 เอกสาร, 365 แถว ledger) → migration `0022`–`0028` ผ่าน; ข้อมูลธุรกิจไม่เปลี่ยน (จำนวน ledger/เอกสาร/ยอดคงเหลือ/ครุภัณฑ์/งานซ่อม/ผู้ใช้/audit เท่าเดิม), ยอด Lot 1996 = ยอดคงเหลือ 1996, ครุภัณฑ์ไม่มี Lot 0, integrity 0 ทุกตัว |
| build ซ้ำ (deploy ครั้งถัดไป) | `migrations applied: 0`, bootstrap ไม่สร้างซ้ำ |
| เขียนข้อมูลบนฐานที่อัปเกรด (k6 `office` 20 คน, ผ่าน handler production) | 1,418 request, error 0%, 429 = 0, เอกสาร 176 ใบ — ledger ใหม่มี Lot ครบ, integrity 0 |
| Frontend build ด้วย `VITE_*` + header/rewrite จาก `frontend/vercel.json` (Chromium) | deep link → SPA, ยังไม่ login → หน้า login, console error 0, **CSP violation 0**; bundle มี URL API ที่ตั้ง, ไม่มี secret |
| สิ่งที่ smoke ตรวจ | health + DB, security header, 401 เมื่อไม่มี/ปลอม token, Swagger ปิด, CORS อนุญาตเฉพาะ origin ของเว็บ, ผู้ใช้ที่ login แล้วอ่าน dashboard/สินค้า/Lot/ครุภัณฑ์/งานซ่อม/รายงานได้ |

ข้อสังเกต: frontend สร้าง source map (`sourcemap: true`) และ deploy ไปด้วย — เปิดเผยเฉพาะ source ของ frontend (ไม่มี secret) ถ้าไม่ต้องการให้เปลี่ยนเป็น `'hidden'`

## 2. ลำดับ go-live

1. **Supabase**: สร้าง project (region ใกล้ผู้ใช้, เช่น Singapore), bucket `iams-files` แบบ private, จด URL / anon key / service_role key / JWT secret / connection string (pooler 6543 + session 5432) / SSL CA — ตาม 13-deploy-vercel ข้อ 1
2. **Vercel `iams-api`** (Root `backend`): ใส่ env ตาม 13-deploy-vercel ข้อ 2 — เพิ่ม `THROTTLE_IP_LIMIT` ได้ (ค่าเริ่มต้น 3000)
   - secret (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, `DATABASE_*`) ใส่ในหน้า Vercel เท่านั้น ห้ามใส่ใน repo/โปรเจกต์ web
3. Deploy `iams-api` → build log ต้องมี `migrations applied: 30` (ณ commit นี้; ผลซ้อมข้อ 1 ทำก่อนมี `0029`–`0030`) และ `Bootstrap admin: created`
4. **Vercel `iams-web`** (Root `frontend`): `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` → deploy
5. แก้ `CORS_ORIGINS` และ `SUPABASE_INVITE_REDIRECT_URL` ของ api ให้เป็น URL จริงของ web → Redeploy api; ตั้ง Site URL / Redirect URL ใน Supabase Auth
6. ตรวจ:
   ```sh
   API_URL=https://<iams-api> WEB_ORIGIN=https://<iams-web> node ops/deploy/smoke.mjs
   ```
   แล้วเข้าเว็บด้วยอีเมลผู้ดูแล รับคำเชิญ/ตั้งรหัสผ่าน → คัด access token จาก session แล้วรันซ้ำพร้อม `ACCESS_TOKEN=...`
7. ตั้งข้อมูลหลัก (คลัง ตำแหน่ง หน่วยนับ หมวดหมู่ ผู้ใช้) ตาม [09-user-manual.md](../09-user-manual.md); เปิด backup / PITR ของ Supabase
8. UAT กับผู้ใช้จริงตาม [11-uat-plan.md](../11-uat-plan.md) ก่อนเปิดใช้งาน

Rollback: โค้ดใช้ Instant Rollback ของ Vercel ได้; migration เดินหน้าอย่างเดียว (ออกแบบให้เวอร์ชันก่อนหน้ายังรันบน schema ใหม่ได้) — ถ้าต้องคืนข้อมูลใช้ backup/PITR ของ Supabase

## 3. ข้อจำกัดของการซ้อม

- ไม่ได้ทดสอบกับ Supabase จริง (TLS + CA, transaction pooler, Supabase Auth ส่งอีเมลเชิญ, Storage) — เครื่องนี้เข้าถึง `*.supabase.co` ไม่ได้; token ในการซ้อมสร้างด้วย secret ทดสอบแบบเดียวกับที่ Supabase ออก
- ไม่ได้ทดสอบ cold start / `maxDuration` / ขีดจำกัด 4.5 MB ของ Vercel Function จริง
- performance ต้องวัดซ้ำบน Vercel + Supabase จริง (`SCENARIO=office`, ดู 07-qa-security)

## 4. สิ่งที่ต้องได้จากเจ้าของระบบก่อน deploy จริง

| เรื่อง | เหตุผล |
|---|---|
| Supabase project (สร้างเอง หรือให้สิทธิ์) | ฐานข้อมูล/Auth/Storage ของ production; secret ต้องใส่ใน Vercel โดยเจ้าของ |
| อนุมัติให้สร้างโปรเจกต์ใน Vercel team และชื่อโปรเจกต์/โดเมน | การสร้างโปรเจกต์ + auto-deploy จาก GitHub เป็นการเผยแพร่ระบบสู่ภายนอก |
| Production branch (เช่น `main`) และการ merge งาน ASSET HUB เข้า branch นั้น | Vercel deploy production จาก branch ที่ตั้ง; ตอนนี้งานอยู่ใน `claude/elegant-mccarthy-499dft` |
| อีเมลผู้ดูแลคนแรก (`BOOTSTRAP_ADMIN_EMAIL`) | สร้าง Super Admin ตอน deploy ครั้งแรก |
