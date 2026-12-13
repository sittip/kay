# 13. Deploy บน Vercel + Supabase

ทางเลือกนอกเหนือจาก Docker (`docs/08-operations-runbook.md`): ใช้ **2 โปรเจกต์ Vercel** จาก repo เดียวกัน
ฐานข้อมูล, Auth และ Storage ใช้ **Supabase**

| โปรเจกต์ Vercel | Root Directory | ทำอะไร |
|---|---|---|
| `iams-api` | `backend` | NestJS เป็น Serverless Function (`api/index.js` → `dist/serverless.js`) ทุก path ถูก rewrite เข้า function นี้; production deploy รัน migration + bootstrap ตอน build |
| `iams-web` | `frontend` | React (Vite) แบบ static + SPA rewrite + security headers (`frontend/vercel.json`) เรียก API ข้าม origin ไปที่ `iams-api` |

Deploy อัตโนมัติทุกครั้งที่ push: branch ที่ตั้งเป็น Production Branch → production, branch อื่น → preview
(preview **ไม่**รัน migration)

## 1. เตรียม Supabase

1. **Project Settings → API**: จด Project URL, `anon` key, `service_role` key, JWT Secret
2. **Project Settings → Database → Connection string**:
   - **Transaction pooler** (port `6543`) → ใช้เป็น `DATABASE_URL` ของ API (เหมาะกับ serverless)
   - **Session pooler** (port `5432`) หรือ Direct → ใช้เป็น `DATABASE_MIGRATION_URL`
     (node-pg-migrate ถือ advisory lock ระดับ session ซึ่ง transaction pooler ทำไม่ได้)
   - ใช้ user `postgres` (ต้องมีสิทธิ์ DDL) และ**ไม่ต้อง**ใส่ `?sslmode=...` (ระบบตั้ง TLS เอง)
3. **Project Settings → Database → SSL Configuration → Download certificate** → เปิดไฟล์ `.crt`
   คัดลอกทั้งก้อน PEM มาใส่ `DATABASE_SSL_CA` (ใส่หลายบรรทัดได้ หรือบรรทัดเดียวที่คั่นด้วย `\n`)
   — ระบบยังตรวจใบรับรองของเซิร์ฟเวอร์เสมอ (`rejectUnauthorized: true`)
4. **Storage**: สร้าง bucket แบบ private ชื่อ `iams-files`
5. **Authentication → URL Configuration**: Site URL = URL ของ `iams-web`, เพิ่ม Redirect URL `https://<iams-web>/**`

## 2. สร้างโปรเจกต์ `iams-api`

Vercel → Add New → Project → Import `sittip/kay` → **Root Directory = `backend`**
(Framework Preset: Other — ค่า build อ่านจาก `backend/vercel.json`)

Environment Variables (Production; Preview ใส่ได้ถ้าต้องการ preview ที่ใช้งานได้ — แนะนำให้ชี้ฐานข้อมูลแยก):

| ตัวแปร | ค่า |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Transaction pooler URI (port 6543) |
| `DATABASE_MIGRATION_URL` | Session pooler / Direct URI (port 5432) — ใช้เฉพาะตอน build |
| `DATABASE_SSL` | `true` |
| `DATABASE_SSL_CA` | PEM จากข้อ 1.3 |
| `DATABASE_POOL_MAX` | `2` (ต่อ function instance) |
| `DATABASE_STATEMENT_TIMEOUT_MS` | `0` (pooler ไม่รับ startup parameter นี้; ใช้ค่า timeout ของ role ใน Supabase แทน) |
| `SUPABASE_URL` | Project URL |
| `SUPABASE_JWT_SECRET` | JWT Secret |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (**เฉพาะโปรเจกต์ API เท่านั้น**) |
| `SUPABASE_STORAGE_BUCKET` | `iams-files` |
| `SUPABASE_INVITE_REDIRECT_URL` | `https://<iams-web>/login` |
| `CORS_ORIGINS` | `https://<iams-web>` (คั่นหลาย origin ด้วย `,`) |
| `TRUST_PROXY` | `true` |
| `BOOTSTRAP_ADMIN_EMAIL` | อีเมลผู้ดูแลคนแรก (สร้างเมื่อยังไม่มี Super Admin) |
| `REPORT_XLSX_MAX_ROWS` | `50000` (ดูข้อจำกัดข้อ 5) |

Deploy แล้วตรวจ `https://<iams-api>/api/v1/health` → `{"status":"ok","database":"up"}`
Build log ต้องมี `[vercel-build] migrations applied: N` และ `Bootstrap admin: ...`

ตรวจหลัง deploy: `API_URL=https://<iams-api> WEB_ORIGIN=https://<iams-web> node ops/deploy/smoke.mjs` (เพิ่ม `ACCESS_TOKEN` ของ session ผู้ใช้เพื่อตรวจส่วนที่ต้อง login) — ผลซ้อม deploy ดู `docs/asset-hub/08-deployment.md`

## 3. สร้างโปรเจกต์ `iams-web`

Import repo เดิมอีกครั้ง → **Root Directory = `frontend`** (Framework: Vite)

| ตัวแปร | ค่า |
|---|---|
| `VITE_API_URL` | `https://<iams-api>` (ไม่มี `/` ท้าย) |
| `VITE_SUPABASE_URL` | Project URL |
| `VITE_SUPABASE_ANON_KEY` | anon key (ค่าสาธารณะ) |

ค่า `VITE_*` ถูกฝังตอน build — เปลี่ยนค่าแล้วต้อง Redeploy
CSP ใน `frontend/vercel.json` อนุญาต `*.supabase.co` และ `*.vercel.app`; ถ้าใช้โดเมนของตัวเองสำหรับ API
ให้เพิ่มโดเมนนั้นใน `connect-src`

## 4. หลัง deploy ครั้งแรก

1. เปิด `https://<iams-web>` → สมัคร/รับคำเชิญด้วย `BOOTSTRAP_ADMIN_EMAIL` → ได้สิทธิ์ Super Admin
2. ตั้งคลัง ตำแหน่ง หน่วยนับ ฯลฯ ตาม `docs/09-user-manual.md`
3. Backup: ใช้ Point-in-Time Recovery / daily backup ของ Supabase (แทน service `backup` ของ Docker)
4. อัปเดตเวอร์ชัน = push เข้า Production Branch (migration รันก่อน function ใหม่ขึ้นทำงาน;
   ถ้า migration ล้ม deploy จะล้มและเวอร์ชันเดิมยังให้บริการต่อ) — rollback โค้ดด้วย Instant Rollback
   ของ Vercel ได้ แต่ migration ไม่ถอยกลับเอง

## 5. ข้อจำกัดของแบบ serverless (ต่างจาก Docker)

| เรื่อง | ผล | วิธีรับมือ |
|---|---|---|
| ขนาด request/response ของ function สูงสุด 4.5 MB | นำเข้าสินค้าไฟล์ใหญ่ใกล้ 5 MB และไฟล์รายงานที่ใหญ่เกิน 4.5 MB ล้ม | แบ่งไฟล์นำเข้า; ตั้ง `REPORT_XLSX_MAX_ROWS` ให้ไฟล์ไม่เกิน ~4 MB (≈50,000 แถว) |
| Export แบบ async ทำงานในคำขอที่สร้างงาน (`waitUntil`) จำกัดด้วย `maxDuration` 60 s | รายงานใหญ่มากอาจไม่ทัน | งานที่ค้างจะถูกเริ่มใหม่เมื่อผู้ใช้เปิดดูสถานะ; งานที่ค้าง RUNNING เกิน 30 นาทีถูกทำเป็น FAILED; เพิ่ม `maxDuration` ได้ตามแพ็กเกจ Vercel |
| Rate limit (Throttler) นับในหน่วยความจำของแต่ละ instance | จำกัดได้หลวมกว่า Docker | ใช้ Vercel Firewall / Supabase Auth rate limit เสริม |
| Cold start ครั้งแรก ~1–2 s | คำขอแรกหลังว่างนานช้ากว่า | ปกติของ serverless |
