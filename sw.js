// 先向伺服器確認有沒有新版（更新後立刻生效），沒網路才用快取；只處理本站檔案，Firebase 等外部請求不經手。
const CACHE = "dailyaid-offline-v2";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  // 圖示很少變動：先用快取立即顯示，背景再更新（下次開啟生效）
  if (/\.(png|webp|svg|jpe?g)$/i.test(new URL(req.url).pathname)) {
    e.respondWith((async () => {
      const c = await caches.open(CACHE), hit = await c.match(req);
      const net = fetch(req, { cache: "no-cache" }).then((res) => { if (res.ok) c.put(req, res.clone()); return res; });
      if (!hit) return net;
      e.waitUntil(net.catch(() => {}));
      return hit;
    })());
    return;
  }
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

/* ---------- 網頁推播（FCM Web Push / iOS 16.4+ 加入主畫面後可用） ---------- */
// iOS 規定：每一則推播都必須顯示通知（userVisibleOnly），否則系統會撤銷推播權限，所以這裡一律 showNotification。
self.addEventListener("push", (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch (err) { try { p = { data: { content: e.data.text() } }; } catch (e2) { p = {}; } }
  const d = p.data || {}, n = p.notification || {};
  const title = d.title || n.title || "生活小幫手";
  const body = d.content || d.body || n.body || "你有一則新通知";
  e.waitUntil(self.registration.showNotification(title, {
    body,
    icon: new URL("assets/icon-192.png", self.registration.scope).href,
    badge: new URL("assets/icon-192.png", self.registration.scope).href,
    tag: d.tag || undefined,
    data: { url: d.url || self.registration.scope },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of list) {
      if (c.url.indexOf(self.registration.scope) === 0 && "focus" in c) return c.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  })());
});
