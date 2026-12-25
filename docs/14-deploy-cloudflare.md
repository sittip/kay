# 14. Deploy เว็บบน Cloudflare

สถานะ: ทดสอบกับ runtime ของ Cloudflare ในเครื่อง (`wrangler dev`) แล้ว — **ยังไม่ได้ deploy ขึ้นบัญชี Cloudflare จริง**

| ส่วน | อยู่ที่ | หมายเหตุ |
|---|---|---|
| เว็บ (React) | **Cloudflare** Workers static assets — `frontend/wrangler.jsonc` | ไฟล์ static ล้วน, header ความปลอดภัยใน `frontend/public/_headers` |
| API (NestJS) | Vercel `iams-api` ([13-deploy-vercel.md](13-deploy-vercel.md)) หรือ Docker | เป็นแอป Node.js เต็มตัว (Express, `pg`, สร้าง PDF จากฟอนต์ในไฟล์) ยังไม่ได้ดัดแปลงหรือทดสอบบน Workers |
| ฐานข้อมูล, Auth, Storage | Supabase | เหมือนเดิม |

## ขั้นตอน (Workers Builds: deploy อัตโนมัติจาก GitHub)

1. Cloudflare Dashboard → Workers & Pages → Create → Import a repository → `sittip/kay`
2. ตั้งค่า: Project name `iams-web`, Root directory `frontend`, Build command `npm run build`, Deploy command `npx wrangler deploy`,
   Production branch = branch หลักของ repo
3. **Build variables** (ฝังตอน build; เปลี่ยนค่าแล้วต้อง build ใหม่):

   | ตัวแปร | ค่า |
   |---|---|
   | `VITE_API_URL` | URL ของ API (ไม่มี `/` ท้าย) |
   | `VITE_SUPABASE_URL` | Project URL |
   | `VITE_SUPABASE_ANON_KEY` | anon key (ค่าสาธารณะ) — ห้ามใส่ service_role |

4. ได้ URL `https://iams-web.<subdomain>.workers.dev` แล้วแก้ให้ตรงกัน:
   - API: `CORS_ORIGINS` = URL ของเว็บ, `SUPABASE_INVITE_REDIRECT_URL` = `<URL ของเว็บ>/login` → redeploy API
   - Supabase Auth: Site URL และ Redirect URL `<URL ของเว็บ>/**`
5. ตรวจ: `API_URL=https://<api> WEB_ORIGIN=https://<web> node ops/deploy/smoke.mjs`

CSP อนุญาต API ที่ `*.vercel.app` และ `*.supabase.co`; ถ้า API ใช้โดเมนอื่นให้เพิ่มใน `connect-src` ทั้ง `public/_headers` และ `vercel.json`
(มี unit test ตรวจว่าสองไฟล์ตรงกัน)
