// 先向伺服器確認有沒有新版（更新後立刻生效），沒網路才用快取；只處理本站檔案，Firebase 等外部請求不經手。
const CACHE = "dailyaid-offline-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: "no-cache" }); // 沒變動時只回 304，很快
      if (res.ok) { const c = await caches.open(CACHE); c.put(req, res.clone()); }
      return res;
    } catch (err) {
      return (await caches.match(req)) || Response.error();
    }
  })());
});
