/* LORPcade service worker. tools/build_site.py stamps VERSION, SHELL and FILES and writes this to the site root as /sw.js.

   Two modes, decided by whether this device runs the INSTALLED app (the page tells the worker so: message {type:"installed"}):

   * Installed app: the whole site except the Windows .exe files (FILES) is downloaded into this build's cache, and once every file is
     there the cache is marked complete. From then on a complete cache is answered FIRST (cache first), so the arcade and every game
     start at once and work offline. A build's .js and _bg.wasm always come from the same cache, so they always belong together.
   * A browser tab: only the small SHELL is kept, and the rest is network first (copied to the cache as it is played), as a game's
     .js and _bg.wasm must never come from two different builds.

   Updating while still playable: a new deploy is a new worker with a new cache name. It builds the new cache in the background while this
   worker, and the old complete cache, keep serving. Files whose content did not change (same hash in FILES) are copied from the old cache,
   so a changed wasm is the only big download. The new worker takes over only when its cache is complete; the old caches are deleted then.
   If the update cannot finish (offline, a flaky connection) it fails and the old build stays in use; the browser tries again later and
   the download resumes where it stopped (the files already in the new cache are kept).

   Not handled (the browser deals with them itself): other origins (Firestore, the host list) and the Windows .exe downloads. */
"use strict";
const VERSION = "__VERSION__";
const SHELL = __SHELL__;                  // always kept: the home page, manifest, icons, fonts, sync script, covers (relative to this file)
const FILES = __FILES__;                  // path -> content hash: everything except the .exe files; kept too once the app is installed
const CACHE = "lorpcade-" + VERSION;
const META = "lorpcade-meta";             // not a build: survives updates, remembers that this device runs the installed app
const FLAG = "installed", MARK = "__complete__", INDEX = "__files__";
const BUILD_CACHE = /^lorpcade-[0-9a-f]{12}$/;
const NAV_TIMEOUT_MS = 5000;              // a page with a copy, from an incomplete build, waits this long for the network (a tuning value)
const PARALLEL = 4;                       // downloads at a time

const say = async (msg) => { for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage(msg); };

// ---- what this device is and what is kept -----------------------------------------------------------------------------------------------
const isInstalled = async () => !!(await (await caches.open(META)).match(FLAG));
let completeP = null;                     // is THIS build's cache complete? (asked once per worker start)
const isComplete = () => (completeP = completeP || caches.open(CACHE).then((c) => c.match(MARK)).then(Boolean));

/** Older builds whose cache is complete, each with the path -> hash list it was made from. */
async function completeBuilds() {
  const out = [];
  for (const name of await caches.keys()) {
    if (!BUILD_CACHE.test(name) || name === CACHE) continue;
    const cache = await caches.open(name);
    if (!(await cache.match(MARK))) continue;
    try { out.push({ cache, index: await (await cache.match(INDEX)).json() }); } catch (_) { /* no usable list: nothing to reuse from it */ }
  }
  return out;
}

const allPaths = () => Array.from(new Set(["./", ...Object.keys(FILES), ...SHELL]));

/** Puts every path in `cache`: already there (an earlier try of this build) = kept; unchanged since an older complete build = copied from it;
 *  else downloaded. Throws if a download fails, so a half-made build is never marked complete. */
async function fillCache(cache, paths, progress) {
  const older = await completeBuilds();
  let done = 0;
  const queue = paths.slice();
  const one = async (path) => {
    if (!(await cache.match(path))) {
      let copied = false;
      for (const o of older) {
        if (FILES[path] && o.index[path] === FILES[path]) {
          const hit = await o.cache.match(path);
          if (hit) { await cache.put(path, hit); copied = true; break; }
        }
      }
      if (!copied) {
        const res = await fetch(new Request(path, { cache: "reload" }));
        if (!res.ok) throw new Error("HTTP " + res.status + " for " + path);
        await cache.put(path, res);
      }
    }
    done++;
    if (progress) progress(done, paths.length);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => { while (queue.length) await one(queue.shift()); }));
}

async function finishBuild(cache) {
  await cache.put(INDEX, new Response(JSON.stringify(FILES), { headers: { "content-type": "application/json" } }));
  await cache.put(MARK, new Response("1"));
  completeP = Promise.resolve(true);
}

let prefetching = null;
/** The installed app asks for the whole site to be kept for offline play (this build, once; shows progress to the pages). */
function prefetchCurrent() {
  if (prefetching) return prefetching;
  prefetching = (async () => {
    const cache = await caches.open(CACHE);
    try {
      await fillCache(cache, allPaths(), (done, total) => say({ type: "offline", state: "saving", done, total }));
      await finishBuild(cache);
      await say({ type: "offline", state: "ready" });
    } catch (err) {
      await say({ type: "offline", state: "error" });      // the app asks again the next time it is opened
    } finally { prefetching = null; }
  })();
  return prefetching;
}

// ---- lifecycle ----------------------------------------------------------------------------------------------------------------------------
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const installed = await isInstalled();
    const hadComplete = (await completeBuilds()).length > 0;
    try {
      await fillCache(cache, installed ? allPaths() : SHELL, installed ? (done, total) => say({ type: "offline", state: "saving", done, total }) : null);
      if (installed) await finishBuild(cache);
    } catch (err) {
      // An update that could not finish while a complete build is on the device: fail the install, so that build stays in charge
      // (offline play keeps working) and the browser tries again later. With nothing complete to protect, carry on with what there is.
      if (hadComplete) throw err;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    let hadOlder = false;
    for (const key of await caches.keys()) if (BUILD_CACHE.test(key) && key !== CACHE) { hadOlder = true; await caches.delete(key); }
    await self.clients.claim();
    if (await isComplete()) await say({ type: "offline", state: hadOlder ? "updated" : "ready" });
  })());
});

self.addEventListener("message", (event) => {
  const d = event.data || {};
  if (d.type === "installed") {
    event.waitUntil((async () => {
      await (await caches.open(META)).put(FLAG, new Response("1"));
      if (await isComplete()) { await say({ type: "offline", state: "ready" }); return; }
      await prefetchCurrent();
    })());
  }
});

// ---- answering requests -----------------------------------------------------------------------------------------------------------------
const OFFLINE_PAGE = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
  + "<title>LORPcade</title><body style='margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0221;color:#f3e9ff;"
  + "font:20px/1.4 ui-monospace,monospace;text-align:center;padding:24px;box-sizing:border-box'><div>"
  + "<p>This page is not saved on this device yet.</p><p>Connect once and open it, then it also works offline.</p>"
  + "<p><a style='color:#2de2ff' href='" + new URL("./", self.registration.scope).pathname + "'>Back to LORPcade</a></p></div>";

self.addEventListener("fetch", (event) => {
  const req = event.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (/\.exe$/i.test(url.pathname)) return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  event.respondWith(answer(event, req, url));
});

async function answer(event, req, url) {
  const cache = await caches.open(CACHE);
  const nav = req.mode === "navigate";
  const lookup = async () => (await cache.match(req, { ignoreSearch: nav }))
    || (nav && !url.pathname.endsWith("/") ? await cache.match(url.pathname + "/") : undefined);
  const range = req.headers.get("range");

  if (await isComplete()) {
    const hit = await lookup();
    if (hit) return range ? slice(hit, range) : hit;
    // not part of this build (or never fetched): the network, and keep what comes
    try { return await fromNetwork(event, req, cache); } catch (err) { return nav ? offlinePage() : Promise.reject(err); }
  }

  // an incomplete build: network first, the cache is the fallback (as a game's .js and .wasm must come from one build)
  if (range) return fetch(req);
  const net = fromNetwork(event, req, cache);
  event.waitUntil(net.then(() => {}, () => {}));
  if (!nav) return net.catch(async (err) => (await lookup()) || Promise.reject(err));
  const cached = await lookup();
  if (!cached) return net.catch(() => offlinePage());
  return Promise.race([net.catch(() => cached), new Promise((done) => setTimeout(() => done(cached), NAV_TIMEOUT_MS))]);
}

/** A network answer, with a copy kept in the cache (only whole, successful, same-origin answers). The copy is made here, before
 *  anyone reads the body, and the worker is kept alive until it is stored. */
function fromNetwork(event, req, cache) {
  return fetch(req).then((res) => {
    if (res.status === 200 && res.type === "basic") event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
    return res;
  });
}

const offlinePage = () => new Response(OFFLINE_PAGE, { status: 503, headers: { "content-type": "text/html; charset=utf-8" } });

/** A Range request answered from a stored whole file (the browser asks for the menu music this way). */
async function slice(res, header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || "");
  if (!m || (m[1] === "" && m[2] === "")) return res;
  const buf = await res.arrayBuffer(), size = buf.byteLength;
  const start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
  return new Response(buf.slice(start, end + 1), { status: 206, headers: {
    "content-type": res.headers.get("content-type") || "application/octet-stream", "accept-ranges": "bytes",
    "content-range": "bytes " + start + "-" + end + "/" + size, "content-length": String(end - start + 1) } });
}
