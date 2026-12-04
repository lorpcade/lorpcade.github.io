/* LORPcade service worker. tools/build_site.py stamps VERSION and SHELL and writes this to the site root as /sw.js.

   What it does: lets the arcade start with no connection, and lets a game that has been played once start offline too.
   Network first, always: online, every file comes from the network (and is copied to the cache); the cache is only used when the
   network fails. That is deliberate. A game's .js glue and its _bg.wasm must come from the same build, which a cache-first or
   stale-while-revalidate strategy cannot promise. The cache is named after the build and every older one is deleted when this
   worker activates, so a half-updated mix of two builds is never served. Offline play therefore needs the game to have been
   opened once since the last site update.

   Not handled (the browser deals with them itself): other origins (Firestore, the host list), Range requests (the menu music) and
   the Windows .exe downloads. */
"use strict";
const VERSION = "__VERSION__";
const SHELL = __SHELL__;                  // relative to this file: the home page, the manifest, the icons, fonts, the sync script, covers
const CACHE = "lorpcade-" + VERSION;
const NAV_TIMEOUT_MS = 5000;              // a page with a cached copy waits this long for the network (a tuning value, not a requirement)

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // one by one and best effort: a file that cannot be fetched must not stop the worker from installing
    await Promise.all(SHELL.map(async (path) => {
      try {
        const res = await fetch(new Request(path, { cache: "reload" }));
        if (res.ok) await cache.put(path, res);
      } catch (_) { /* offline copy of this one file is just missing */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("lorpcade-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

const OFFLINE_PAGE = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
  + "<title>LORPcade</title><body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0221;color:#f3e9ff;"
  + "font:20px/1.4 ui-monospace,monospace;text-align:center;padding:24px;box-sizing:border-box'><div>"
  + "<p>This page is not saved on this device yet.</p><p>Connect once and open it, then it also works offline.</p>"
  + "<p><a style='color:#2de2ff' href='" + new URL("./", self.registration.scope).pathname + "'>Back to LORPcade</a></p></div>";

self.addEventListener("fetch", (event) => {
  const req = event.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (req.headers.has("range") || /\.exe$/i.test(url.pathname)) return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  event.respondWith(networkFirst(event, req));
});

async function networkFirst(event, req) {
  const cache = await caches.open(CACHE);
  const nav = req.mode === "navigate";
  const lookup = () => cache.match(req, { ignoreSearch: nav });
  let kept = Promise.resolve();
  const net = fetch(req).then((res) => {
    // cloned right here, before anyone reads the body; 206, redirects and errors are never kept
    if (res.status === 200 && res.type === "basic") kept = cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  // keep the worker alive until the copy is saved, even when the page already has its answer (the offline copy still updates)
  event.waitUntil(net.then(() => kept, () => {}));
  if (!nav) return net.catch(async (err) => (await lookup()) || Promise.reject(err));
  const cached = await lookup();
  if (!cached) return net.catch(() => new Response(OFFLINE_PAGE, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } }));
  // a copy exists: take the network's answer if it comes soon (and it updates the copy either way), else the copy
  return Promise.race([net.catch(() => cached), new Promise((done) => setTimeout(() => done(cached), NAV_TIMEOUT_MS))]);
}
