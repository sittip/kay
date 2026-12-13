# 07 — QA & Security (Phase 7)

ผลทดสอบทั้งหมดในเอกสารนี้รันจริงบนเครื่องพัฒนา (container 1 เครื่อง, PostgreSQL 16 ในเครื่องเดียวกัน) — **ไม่ใช่ hardware/เครือข่ายของ production** ตัวเลขด้าน performance จึงใช้เปรียบเทียบก่อน/หลังและหาคอขวด ไม่ใช่การรับประกันความเร็วจริง

## 1. ชั้นการทดสอบ

| ชั้น | อยู่ที่ | ผลล่าสุด |
|---|---|---|
| Unit (backend) | `backend/src/**/*.spec.ts` | 25 suites, 205 tests ผ่าน |
| Integration / API (DB จริง) | `backend/test/integration/*.int-spec.ts` | 26 suites, 266 tests ผ่าน |
| Unit (frontend) | `frontend/src/**/*.test.ts(x)` (vitest) | 23 files, 116 tests ผ่าน |
| E2E (Chromium + API + DB จริง) | `frontend/e2e/*.spec.ts` | 35 tests ผ่าน |
| Permission | `permission-matrix.int-spec.ts`, `permission-matrix-doc.spec.ts` | ดูข้อ 2 |
| Stock / concurrency | `stock*.int-spec.ts`, `lots.int-spec.ts`, k6 `race` | ดูข้อ 3; ทุกชุดตรวจ `checkIntegrity` = 0 |
| Security | `security.int-spec.ts`, `throttle.int-spec.ts`, npm audit, gitleaks | ดูข้อ 4 |
| Performance | k6 `ops/loadtest/iams.js` (`office`, `race`) | ดูข้อ 3 |

## 2. Permission matrix (ทุก route × ทุก role)

- `permission-matrix.int-spec.ts` ค้นหา route ทั้งหมดจาก Nest (`ModulesContainer`) = **154 route** ที่ไม่ใช่ public แล้วยิงจริงด้วย token ของ 7 role (SA, INV, WH, ASSET, TECH, EMP, VIEW)
  - สิทธิ์ที่ role มีอ่านจากตาราง `role_permissions` ใน DB (ไม่ใช่ค่าคงที่ใน test)
  - assert: role มีสิทธิ์ ⇔ ไม่ถูก `PermissionsGuard` ปฏิเสธ (403 `FORBIDDEN` + `details.required`); และ **ไม่มี 5xx เลย** แม้ส่ง id สุ่ม/ไม่มี body
  - จำนวนครั้งที่ถูกปฏิเสธ: SA 0, INV 9, WH 57, ASSET 63, TECH 93, EMP 100, VIEW 82
  - route ใหม่ที่ลืมใส่ `@RequirePermissions` จะถูกจับได้ (role ต่ำได้สิทธิ์ทุก route = test fail ที่ sanity check)
- `permission-matrix-doc.spec.ts` อ่านตาราง §2 ของ [04-permission-matrix.md](04-permission-matrix.md) แล้วเทียบกับ `ROLE_PERMISSIONS` ใน code — เอกสารกับ code ต่างกันเมื่อไรจะ fail
- พบและแก้ในเอกสาร: ช่างเบิกอะไหล่ต้องมี `stock.out.create` / `stock.return.create` และสิทธิ์ operate คลังนั้น (ไม่มี permission `repair.parts.issue` แยก)

## 3. Performance / load test (k6)

### ปัญหาที่พบ: ผู้ใช้ทั้งออฟฟิศถูก 429
เดิม rate limit นับ **ต่อ IP** (300 request / route / นาที) ผู้ใช้ 20–50 คนที่ออกเน็ตผ่าน NAT เดียวกันใช้โควตาเดียวกัน:

| รัน | ผู้ใช้ | 429 |
|---|---|---|
| ก่อนแก้ (script Node) | 50 | 17% |
| ก่อนแก้ (k6 `office`, จำลอง `THROTTLE_IP_LIMIT=300`) | 50 | 13.8% |
| หลังแก้ (k6 `office`, ค่า default) | 20 / 50 | 0 / 0 |

### การแก้: 2 ชั้น (`backend/src/common/throttle/throttle-trackers.ts`)
| throttler | key | ค่า default | header เมื่อเกิน |
|---|---|---|---|
| `default` | ผู้ใช้ (`sub` ใน JWT) ; ไม่มี token = IP | `THROTTLE_LIMIT` = 300 / route / `THROTTLE_TTL_MS` | `Retry-After` |
| `ip` | IP | `THROTTLE_IP_LIMIT` = 3000 / route / `THROTTLE_TTL_MS` (ใหม่) | `Retry-After-ip` |

- `sub` อ่าน**โดยไม่ตรวจลายเซ็น** (throttle ทำงานก่อน auth guard) — ปลอม `sub` ได้แต่ยังติดเพดาน IP ชั้นที่ 2 (`throttle.int-spec.ts` ทดสอบกรณีนี้); ตัว auth guard ยังตรวจ token เต็มรูปแบบเหมือนเดิม
- รูปแบบ `sub` จำกัด `[A-Za-z0-9_-]{1,64}`, payload ≤ 4096 ตัวอักษร (กัน key ยาว/แปลกในหน่วยความจำ)
- `/health` ข้ามทั้งสองชั้น
- ข้อจำกัด: ตัวนับอยู่ในหน่วยความจำของแต่ละ instance — ถ้ารันหลาย instance เพดานจริง = ค่า × จำนวน instance

### ผล k6 (ฐาน `iams_load`, `NODE_ENV=staging`, 1 instance)
| scenario | ภาระ | ผล |
|---|---|---|
| `office` 20 ผู้ใช้, 1 นาที | 2,638 request; ผู้ใช้ 30% บันทึกรับ/เบิก ที่เหลือเปิด dashboard / รายการ / พรีวิวรายงาน, think time 0.5–1.5 วิ | error 0%, 429 = 0, p95 24 ms, เอกสาร 352 ใบ, integrity 0 |
| `office` 50 ผู้ใช้, 1 นาที | 6,633 request (~105 req/s) | error 0%, 429 = 0, p95 29 ms, เอกสาร 890 ใบ, integrity 0 |
| `race` (ตั้งค่าเหมือน CI) | 32,985 request (548 req/s) แย่งเบิกช่องเดียว + แจ้งซ่อมครุภัณฑ์เดียว + browse + report | http fail 0%; เบิกผ่าน **300 พอดี**, ถูกปฏิเสธ `INSUFFICIENT_STOCK` 100, ช่องเหลือ 0; งานซ่อมเปิดได้ 1 ถูกปฏิเสธ 29; browse p95 241 ms, report p95 186 ms, stock-out p95 926 ms; `db:verify` ผ่าน |

วิธีรัน: [08-operations-runbook.md](../08-operations-runbook.md) (`ops/loadtest/run.sh`, `SCENARIO=office OFFICE_USERS=50`)

## 4. Security scan

| รายการ | ผล |
|---|---|
| `npm audit` backend + frontend (prod และ dev) | 0 vulnerabilities |
| gitleaks 8.28.0 — ประวัติ git ทั้งหมด + working tree | 3 จุด ตรวจแล้วเป็น false positive ทั้งหมด (UUID ตัวอย่าง Idempotency-Key ในเอกสาร, JWT secret ของ test/E2E ที่ใช้กับฐานทดสอบเท่านั้น) บันทึกเหตุผลใน `.gitleaksignore`; รันซ้ำ = no leaks |
| frontend `dist` (bundle ที่ส่งให้ browser) | gitleaks ไม่พบ; ไม่มี secret/service-role key ใน source frontend (ที่ grep เจอคือโค้ดไลบรารี Supabase ที่ตรวจ prefix ของ key) |
| `db:reset` กันลบฐานจริง | มี `assertSafeToReset` อยู่แล้ว |
| CI | เพิ่มขั้น gitleaks ใน job `ops` (working tree); มี npm audit, Trivy image scan, shellcheck, actionlint, k6 release gate อยู่แล้ว |

การทดสอบ security ระดับ API ที่มีอยู่แล้ว (`security.int-spec.ts`): ไม่มี token = 401 ทุก operation ใน OpenAPI, token ปลอม/หมดอายุ/ไม่ลงนาม/ผิด audience, SQL injection ผ่าน sort/search/filter, mass assignment (field เกิน), IDOR ข้ามคลัง (`WarehouseAccessGuard`), จำกัดขนาด body (413), security header, `X-Request-Id` ผิดรูปแบบ, ปิด Swagger ใน production

## 5. ยังไม่ได้ทำ / ข้อจำกัด

- ไม่ได้ทำ penetration test โดยบุคคลภายนอก และไม่ได้ scan DAST (เช่น OWASP ZAP) กับระบบที่ deploy จริง — ยังไม่มีระบบ deploy (Phase 8)
- load test รันบนเครื่องพัฒนาเครื่องเดียว; ต้องรันซ้ำบน infrastructure จริงหลัง deploy
- gitleaks ใน CI scan เฉพาะ working tree (ประวัติ git ต้อง `fetch-depth: 0`); ประวัติ scan ด้วยมือในรอบนี้แล้ว
- rate limit ต่อ instance (ดูข้อ 3) — ถ้า scale หลาย instance ควรย้ายไป storage ร่วม (เช่น Redis)
