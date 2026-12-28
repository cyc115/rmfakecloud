/* The app's shell, kept in the browser: index.html for every page address, and the /assets/ files it
   names. An open shows the kept copy at once; the server's index.html is fetched behind it, and when it
   changed (a deploy) its files are fetched first and it is used from the next open on.
   Everything else (/ui/api/*, sync, downloads) never comes through here; the pages kept for offline
   reading are the app's own (src/common/pageCache.js). */
const CACHE = "rmfc-shell-v1", INDEX = "/";
const PAGE = /^\/(documents|login|about|connect|pair|integrations|profile|screenshare|automation|admin)?(\/|$)/;
const files = (html) => [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);

async function refresh() {
  const cache = await caches.open(CACHE);
  const res = await fetch(INDEX, { cache: "no-cache" });
  if (!res.ok || res.redirected) return;
  const html = await res.clone().text(), names = files(html);
  if (!names.length) return;  // not the app
  const old = await cache.match(INDEX), before = old ? files(await old.text()) : [];
  for (const f of names) if (!(await cache.match(f))) await cache.add(f);
  await cache.put(INDEX, res);
  // files of builds before the last one go; pdf.js' worker is named in a script, not in the page
  for (const k of await caches.open(CACHE).then((c) => c.keys())) {
    const p = new URL(k.url).pathname;
    if (p !== INDEX && !names.includes(p) && !before.includes(p) && !p.includes("pdf.worker")) await cache.delete(k);
  }
}

self.addEventListener("install", (e) => e.waitUntil(refresh().then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (req.mode === "navigate" && PAGE.test(url.pathname)) {
    e.respondWith(caches.match(INDEX, { cacheName: CACHE }).then((hit) => {
      if (!hit) return fetch(req);
      e.waitUntil(refresh().catch(() => {}));
      return hit;
    }));
  } else if (url.pathname.startsWith("/assets/")) {
    e.respondWith(caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) e.waitUntil(cache.put(req, res.clone()));
      return res;
    }));
  }
});
