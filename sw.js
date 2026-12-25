// เก็บไฟล์แอพไว้เปิดแบบออฟไลน์ (ข้อมูลค่าใช้จ่ายอยู่ใน localStorage ไม่เกี่ยวกับแคชนี้)
// สำคัญ: แก้ไฟล์ใดในแอพ ต้องเพิ่มเลขเวอร์ชันนี้ ไม่เช่นนั้นเครื่องที่เคยเปิดจะเห็นของเก่า
const PREFIX = "japan-trip-expense-";
const CACHE = `${PREFIX}v5`;

const ASSETS = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "backup.js",
  "calc.js",
  "format.js",
  "storage.js",
  "validate.js",
  "manifest.json",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // reload = ข้ามแคชของเบราว์เซอร์ เพื่อให้ได้ไฟล์ล่าสุดครบชุด
    await cache.addAll(ASSETS.map((url) => new Request(url, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const old = names.filter((name) => name.startsWith(PREFIX) && name !== CACHE);
    await Promise.all(old.map((name) => caches.delete(name)));
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(event.request, { ignoreSearch: true });
    return cached ?? fetch(event.request);
  })());
});
