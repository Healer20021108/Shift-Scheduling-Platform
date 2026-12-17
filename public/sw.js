// 資料存在瀏覽器的版本（GitHub Pages 試用版、Cloudflare 版）的離線支援：有網路時抓最新的，沒網路時用上次存下來的。
// 打開頁面時一律向 GitHub 確認有沒有新版（不用瀏覽器暫存的舊頁面），更新後重新整理就看得到。
const CACHE = 'shift-scheduling-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // API（雲端同步）一律直接連線，不存起來
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  event.respondWith(
    fetch(req, req.mode === 'navigate' ? { cache: 'no-cache' } : undefined)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match(new URL('./', self.registration.scope).href))),
  );
});
