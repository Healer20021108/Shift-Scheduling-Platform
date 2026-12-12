// 試用版（GitHub Pages）的離線支援：有網路時抓最新的，沒網路時用上次存下來的。
// 打開頁面時一律向 GitHub 確認有沒有新版（不用瀏覽器暫存的舊頁面），更新後重新整理就看得到。
const CACHE = 'shift-scheduling-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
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
