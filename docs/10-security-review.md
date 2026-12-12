# 10 — Security Review (OWASP Top 10 : 2021)

ทบทวน ณ Phase 10 (v1.0.0) และทบทวนซ้ำ ณ V3-E (v2.0.0: บทบาท 7 แบบ, งานแจ้งซ่อม, แจ้งเตือน, รายงาน 27 รายการ) — ทุกข้อชี้ไปที่โค้ด/การทดสอบที่พิสูจน์ได้ ไม่ใช่แค่ "ทำแล้ว"
การทดสอบหลัก: `backend/test/integration/security.int-spec.ts` (รันใน CI ทุก push)

## 1. Checklist

| # | หมวด | มาตรการ | หลักฐาน |
|---|---|---|---|
| A01 | Broken Access Control | ทุก route ต้องมี token ยกเว้น `@Public()` (health); RBAC (`PermissionsGuard`) + ขอบเขตคลัง (`WarehouseAccessGuard`, `accessibleWarehouseIds`) ในทุก query; พนักงานเห็นเฉพาะของตน; งาน export ดู/ดาวน์โหลดได้เฉพาะผู้สร้าง (อื่น = 404) | security spec: **ทุก operation ใน OpenAPI (90+) ตอบ 401 เมื่อไม่มี token**; IDOR: staff สาขาเปิดเอกสารคลังอื่น = 403/404, employee → `/users` 403, viewer export 403; ทดสอบสิทธิ์ใน spec ของแต่ละโมดูล |
| A02 | Cryptographic Failures | TLS ที่ proxy + HSTS; DB `DATABASE_SSL=true` (verify cert); ไม่มีรหัสผ่านในระบบ (Supabase Auth); service-role key อยู่ฝั่ง API เท่านั้น; signed URL ไฟล์อายุ 60 วินาที | `env.validation.ts`; header test ใน smoke gate |
| A03 | Injection | SQL แบบ parameterized ทั้งหมด; `sort` ผ่าน whitelist (`buildOrderBy`); LIKE escape (`likePattern`); ValidationPipe `whitelist + forbidNonWhitelisted`; xlsx เขียนข้อความเป็น string cell (ไม่ใช่สูตร) | security spec: `sort=sku;DROP…` → 400, ค้นหา `' OR 1=1 --` / `'); DELETE …` → 0 แถวและตารางไม่เปลี่ยน, `%`/`_` เป็นตัวอักษรธรรมดา, ฟิลด์เกิน → 400 |
| A04 | Insecure Design | Ledger append-only + trigger คำนวณยอดใน DB; ยอดติดลบไม่ได้ (constraint); idempotency key; optimistic concurrency (ETag/If-Match); state machine ทรัพย์สินบังคับใน DB | integration tests concurrency (50 เบิกพร้อมกัน, โอนไขว้, คืนเกิน) + load test (50 VU แย่ง slot เดียว → สำเร็จพอดีเท่าที่มี) |
| A05 | Security Misconfiguration | helmet (CSP/HSTS/nosniff/frameguard, ไม่มี `X-Powered-By`); Swagger ปิดใน production (`SWAGGER_ENABLED`); CORS เฉพาะ origin ที่ระบุ และ production ต้องเป็น `https://` เท่านั้น (บูตไม่ขึ้นถ้าผิด); body ≤ `BODY_LIMIT` (1 MB); error ไม่มี stack/SQL; nginx: CSP เข้ม (script `'self'` เท่านั้น), `frame-ancestors 'none'`, Permissions-Policy, `server_tokens off`; container non-root, read-only, `cap_drop: ALL` | security spec: headers, 413, Swagger 404; `config.spec.ts` (กติกา production); smoke gate ตรวจ header ของเว็บ + ตรวจว่า Swagger ซ่อน; ทดสอบใน Chromium ว่าแอปทำงานภายใต้ CSP โดยไม่มี violation |
| A06 | Vulnerable Components | `npm audit --audit-level=high` ใน CI (ปัจจุบัน 0); Trivy scan image (ล้มเมื่อมี HIGH/CRITICAL ที่แก้ได้); Dependabot (npm, Docker, Actions) รายสัปดาห์ | `.github/workflows/ci.yml`, `.github/dependabot.yml`; ผล scan Phase 10: API image 0 รายการ; web image เดิม (nginx 1.27, Alpine 3.21 EOL) 78 รายการ → เปลี่ยนเป็น `stable-alpine` (ยังไม่ได้ scan image ใหม่ในเครื่องพัฒนาเพราะ Docker Hub จำกัดอัตรา pull — Trivy gate ใน CI จะตรวจทุก build และ build ล้มถ้ายังมีรายการที่แก้ได้) |
| A07 | Identification & Auth Failures | JWT ตรวจลายเซ็น + `aud` + `iss` + `exp`; HS256 เท่านั้นสำหรับ secret, ES/RS ผ่าน JWKS; rate limit ก่อนตรวจ token; ผูกบัญชีด้วยอีเมลเฉพาะเมื่อ Supabase ยืนยันอีเมลแล้ว; ผู้ใช้ถูกปิด = 403 ทันที | security spec: token ปลอม/หมดอายุ/`alg:none`/HS512/aud ผิด/iss ผิด → 401; `throttle.int-spec.ts` (429 + ไม่ throttle health); `auth.int-spec.ts` |
| A08 | Software & Data Integrity | Docker build ใน CI จาก lockfile (`npm ci`); deploy เฉพาะ image ที่ผ่าน release gate; migration forward-only + `--check-order`; ทุก export/การเปลี่ยนแปลงสำคัญมี audit log | `release.yml` (gate → staging → อนุมัติ → production); `migrations.int-spec.ts` (schema drift) |
| A09 | Logging & Monitoring Failures | audit log (who/what/before/after/request id/IP); access log JSON ต่อคำขอ (ไม่บันทึก query string — อาจมีข้อมูลส่วนบุคคล); 5xx log พร้อม request id; integrity check รายคืน | runbook §5; `access-log.ts` |
| A10 | SSRF | API ไม่ fetch URL จากผู้ใช้; ติดต่อภายนอกเฉพาะ `SUPABASE_URL` ที่ตั้งค่าไว้ (JWKS, Storage, Admin) | code review |

## 2. สิ่งที่แก้ใน Phase 10

| ปัญหาที่พบ | ผลกระทบ | การแก้ |
|---|---|---|
| nginx `add_header` ใน `location` ทำให้ header ระดับ server หาย (หน้าเว็บไม่มี nosniff/X-Frame-Options จริง) | clickjacking / MIME sniffing | header รวมไว้ใน `security-headers.inc` และ include ในทุก location + เพิ่ม CSP/HSTS/Permissions-Policy/COOP |
| Swagger UI เปิดใน production | เปิดเผยพื้นผิว API ทั้งหมด | `SWAGGER_ENABLED` (production ปิดเป็นค่าเริ่มต้น) |
| ไม่บังคับ CORS origin ใน production | ตั้งค่าผิดได้โดยไม่รู้ตัว | production ต้องเป็นรายการ `https://` (บูตไม่ขึ้นถ้าผิด) |
| web image เป็น root (`nginx:alpine`) และ base EOL | สิทธิ์เกินจำเป็น / ช่องโหว่ระบบปฏิบัติการ | `nginx-unprivileged` (uid 101), stable line, Trivy gate |
| ไม่มีขนาด body ชัดเจน, ไม่มี access log | DoS ง่ายขึ้น / ตามรอยยาก | `BODY_LIMIT`, `ACCESS_LOG` |
| `X-Report-Rows` ไม่อยู่ใน CORS expose list | frontend ต่าง origin อ่านจำนวนแถวไม่ได้ | เพิ่มใน `exposedHeaders` |
| รายการเอกสารสต็อก 500 สำหรับ admin/viewer เมื่อไม่ใส่ตัวกรอง (พบจาก load test) | ใช้งานไม่ได้ (availability) | bind parameter เฉพาะเมื่อใช้ + regression test |

## 2.1 ทบทวน V3 (V3-E, v2.0.0)

| พื้นที่ | สิ่งที่ตรวจ | ผล / หลักฐาน |
|---|---|---|
| งานแจ้งซ่อม — ขอบเขตคลัง | ทุก action (รับงาน มอบหมาย เริ่ม/รออะไหล่/เสร็จ บันทึก ปิดงาน) ต้องเห็นคลังของใบนั้น | **พบและแก้**: ผู้มี `repair.manage`/`repair.assign` ที่เป็น "ผู้แจ้ง" ทำงานกับใบนอกคลังของตนได้ (API ตรวจแค่ permission ขณะที่หน้าจอซ่อนปุ่มถูกต้อง) → `requireWarehouseView()` ใน `repairs.service.ts` ตอบ 403 `WAREHOUSE_ACCESS_DENIED`; ผู้แจ้งยังยกเลิกใบใหม่ของตนได้ · `repairs.int-spec.ts` "hardening (V3-E)" (ยืนยันว่าเทสต์ล้มกับโค้ดเดิม) |
| งานแจ้งซ่อม — ข้อมูลของผู้อื่น | พนักงานเห็น/แนบไฟล์/ยกเลิกเฉพาะใบที่ตนแจ้งหรือได้รับมอบหมาย; ใบนอกขอบเขต = 404 (ไม่บอกว่ามีอยู่) | `repairs.int-spec.ts` (ไฟล์แนบ, ยกเลิก, รายละเอียด) |
| แจ้งเตือน | ทุก query กรอง `user_id = ผู้ใช้`; อ่าน/ทำเครื่องหมายของคนอื่น = 404; id ผิดรูปแบบ = 400 | `notifications.module.ts`, `repairs.int-spec.ts` |
| รายงาน / dashboard งานซ่อม | ต้องมี `repair.read` เพิ่มจาก `report.read`/`dashboard.read`; `sort` ผ่าน regex + ต้องเป็นคีย์คอลัมน์ของรายงาน (ไม่ใช่ = ลำดับเริ่มต้น); enum filter ผ่าน class-validator | `reports-v3.int-spec.ts`, `security.int-spec.ts` "keeps report sort and filter input out of SQL" |
| `asset.issue` (Asset Officer) | เบิก/คืน/โอนได้เฉพาะบรรทัดครุภัณฑ์รายชิ้น | `assets.int-spec.ts` (`ASSET_ONLY`) |
| ไม่มีข้อมูลการเงิน | DB / OpenAPI / ข้อความหน้าจอ | guard tests 3 ชุด (`docs/12` ข้อ 5) |
| ความถูกต้องพร้อมกัน | แจ้งซ่อมชิ้นเดียวพร้อมกัน, ขั้นตอนเดียวกันพร้อมกัน, เลข REP พร้อมกัน 12 ใบต่อเนื่องไม่ซ้ำไม่ข้าม | `repairs.int-spec.ts`; k6 scenario `repair` (30 พร้อมกัน → 1 ใบ) |
| Invariant ใหม่ | ใบแจ้งซ่อมที่เปิดอยู่ ↔ สถานะครุภัณฑ์ (`repairStatusMismatches`) ใน `checkIntegrity`, `run-verify.js` และ `ops/backup/integrity.sql` | **พบและแก้**: `integrity.sql` ของ drill ยังใช้กติกาเดิม (นับครุภัณฑ์ที่ถือครองอยู่แล้วส่งซ่อมเป็นความผิดพลาด) → ปรับให้ตรงกับ `integrity.ts` |
| Dependencies | `npm audit --audit-level=high` | backend 0, frontend 0 (12 ธ.ค. 2026) |
| Image scan | Trivy HIGH/CRITICAL ที่แก้ได้ (CI release gate) | **พบและแก้**: API image มี 35 รายการ (CRITICAL 1: `cross-spawn`, HIGH 34: `tar`, `brace-expansion` …) ทั้งหมดอยู่ใน npm CLI ที่ติดมากับ `node:22-alpine` (ระบบปฏิบัติการ 0, dependency ของแอป 0) → runtime image ลบ npm/npx/corepack/yarn หลังติดตั้ง และ service `migrate` เรียก `node-pg-migrate` ด้วย `node` โดยตรง; release gate ในเครื่องผ่านซ้ำ (migrate, k6, drill). รอบถัดมา API image เหลือ 0 แต่ web image มี 33 รายการ (CRITICAL 5) เพราะ `nginx-unprivileged:stable-alpine` ทุก tag ยัง build ค้างที่ Alpine 3.24.2 / nginx 1.30.6 (busybox, openssl, curl, libxml2, musl, zlib, brotli, nginx) → runtime stage ลบ dynamic module ที่ไม่ได้ใช้ (geoip, image-filter, njs, xslt), `apk upgrade` และอัปเกรด nginx จาก repo ของ nginx.org เท่านั้น (tag `@nginx`) ตอน build; ตรวจในเครื่องไม่ได้เพราะ proxy ของ session ปิด mirror ของ Alpine — ผลอยู่ที่ Trivy gate ใน CI |

## 3. ความเสี่ยงที่ยอมรับ / ข้อแนะนำ

| เรื่อง | สถานะ | ข้อแนะนำ |
|---|---|---|
| CSP `style-src 'unsafe-inline'` | ยอมรับ — component (toast) ฉีด style ตอน runtime; script ไม่อนุญาต inline | ทบทวนเมื่อเปลี่ยน UI library |
| Rate limit เก็บในหน่วยความจำต่อ instance | ยอมรับสำหรับ 1–2 instance | ถ้าขยายมาก ใช้ storage กลาง (Redis) หรือ limit ที่ load balancer |
| Token อายุตามที่ Supabase ตั้ง (ค่าเริ่มต้น 1 ชม.) — ปิดผู้ใช้มีผลทันทีที่ API แต่ token ยังถูกต้องที่ Supabase | ยอมรับ — API ตรวจ `users.is_active` ทุกคำขอ | — |
| Backup ไม่เข้ารหัสในตัว | ขึ้นกับที่เก็บ | เก็บบน storage ที่เข้ารหัส + จำกัดสิทธิ์; ข้อมูลมีชื่อพนักงาน (PDPA) |
| Penetration test โดยบุคคลที่สาม | ยังไม่ได้ทำ | ทำก่อนเปิดให้เข้าถึงจากอินเทอร์เน็ตสาธารณะ |
| ไฟล์แนบงานซ่อม (รูปก่อน/หลังซ่อม) อาจมีข้อมูลบนหน้าจอเครื่อง | ยอมรับ — เข้าถึงผ่าน signed URL อายุ 60 วินาที เฉพาะผู้ที่อ่านใบนั้นได้ | แนะนำผู้ใช้ไม่ถ่ายหน้าจอที่มีรหัสผ่าน/ข้อมูลลับ |
| แจ้งเตือนในระบบใช้ polling 60 วินาที | ยอมรับ — โหลดต่ำ (query ด้วย index `user_id, read_at`) | ถ้าผู้ใช้มากขึ้นมาก ใช้ SSE/WebSocket |
| PDPA | ข้อมูลส่วนบุคคล: ชื่อ อีเมล แผนก ประวัติการเบิก | กำหนดระยะเก็บ audit log / นโยบายความเป็นส่วนตัวกับฝ่ายกฎหมาย |
