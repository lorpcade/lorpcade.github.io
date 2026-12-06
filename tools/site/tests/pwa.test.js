// node tools/site/tests/pwa.test.js : the installable app. The manifest and icons, the iPhone / Android head tags, the service worker's behaviour
// (run for real against a fake cache and a fake network) and the site that tools/build_site.py writes.
const fs = require("fs"), vm = require("vm"), assert = require("assert"), path = require("path"), cp = require("child_process"), os = require("os");
const site = path.join(__dirname, ".."), root = path.join(site, "..", "..");
const read = (f) => fs.readFileSync(path.join(site, f), "utf8");
const png = (f) => { const b = fs.readFileSync(path.join(site, "icons", f)); assert.strictEqual(b.slice(1, 4).toString(), "PNG", f + " is a PNG"); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colour: b[25] }; };

// 1. manifest + icons ----------------------------------------------------------------------------------------------------------------
const man = JSON.parse(read("manifest.webmanifest"));
assert.strictEqual(man.display, "standalone", "iPhone / iPad only honour standalone; fullscreen goes in display_override, where Android uses it and iOS ignores it");
assert.deepStrictEqual(man.display_override, ["fullscreen", "standalone"]);
assert.ok(man.start_url.startsWith("./") && man.scope === "./", "relative start_url / scope, so the app works wherever the site is hosted");
assert.ok(man.name && man.short_name && /^#[0-9a-f]{6}$/i.test(man.background_color) && /^#[0-9a-f]{6}$/i.test(man.theme_color));
for (const purpose of ["any", "maskable"]) {
  const sizes = man.icons.filter((i) => i.purpose === purpose).map((i) => i.sizes);
  assert.ok(sizes.includes("192x192") && sizes.includes("512x512"), `a 192 and a 512 "${purpose}" icon (Chrome's install rules)`);
}
for (const i of man.icons) {
  const f = path.basename(i.src), got = png(f), [w, h] = i.sizes.split("x").map(Number);
  assert.deepStrictEqual([got.w, got.h], [w, h], f + " is really " + i.sizes);
  assert.ok(i.src.startsWith("arcade-assets/icons/"), f + " lives where build_site.py copies icons");
}
const apple = png("apple-touch-icon.png");
assert.deepStrictEqual([apple.w, apple.h], [180, 180]);
assert.strictEqual(apple.colour, 2, "the iOS icon is RGB with no alpha (iOS paints transparent areas black)");

// 2. head tags: home page and every game page ------------------------------------------------------------------------------------------
const home = read("index.template.html");
assert.ok(/<link rel="manifest" href="manifest\.webmanifest">/.test(home));
assert.ok(/<link rel="apple-touch-icon" href="arcade-assets\/icons\/apple-touch-icon\.png">/.test(home));
assert.ok(/name="mobile-web-app-capable"/.test(home) && /name="apple-mobile-web-app-capable"/.test(home), "both the standard and the older Apple tag");
assert.ok(/viewport-fit=cover/.test(home));
assert.ok(!/<meta[^>]*status-bar-style/.test(home), "no apple-mobile-web-app-status-bar-style: iOS 26 blurs black-translucent");
assert.ok(/safe-area-inset-left/.test(home) && /safe-area-inset-right/.test(home) && /safe-area-inset-bottom/.test(home), "the home page keeps clear of notch and home bar in landscape");
assert.ok(/register\("sw\.js"\)/.test(home), "the home page registers the worker");

// 3. the service worker, for real --------------------------------------------------------------------------------------------------------
const ORIGIN = "https://x.test", abs = (p) => new URL(p, ORIGIN + "/").href;
const swSource = fs.readFileSync(path.join(site, "sw.js"), "utf8");
/** A worker running against a fake cache store and a fake network. `stores` can be shared between workers: that is how a second build finds the first one's caches. */
function makeWorker({ shell = ["./", "arcade-assets/a.png"], files = { "./": "h0", "arcade-assets/a.png": "ha", "lock_on/": "hl", "lock_on/g.js": "hj", "lock_on/g_bg.wasm": "hw1" }, version = "aaaaaaaaaaaa", stores = new Map() } = {}) {
  const listeners = {}, said = [], net = { online: true, log: [], status: 200, delay: 0, type: "basic", body: {}, fail: new Set() };
  const key = (r, ignoreSearch) => { const u = typeof r === "string" ? abs(r) : r.url; return ignoreSearch ? u.split("?")[0] : u; };
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name);
      return { async put(r, res) { m.set(key(r), res); },
        async match(r, o = {}) { for (const [k, v] of m) if (key(k, o.ignoreSearch) === key(r, o.ignoreSearch)) return v.clone(); },
        async keys() { return [...m.keys()]; } };
    },
    async keys() { return [...stores.keys()]; },
    async delete(n) { return stores.delete(n); },
  };
  const mk = (url, body, status, type) => { const r = new Response(body, { status }); Object.defineProperty(r, "type", { value: type }); return r; };
  const sb = {
    console, URL, Response, Headers, Promise, setTimeout, clearTimeout, JSON, Map, Set, Array, Object, RegExp, Number, Math, Error, TypeError,
    Request: class extends Request { constructor(u, o) { super(abs(typeof u === "string" ? u : u.url), o); } },
    caches,
    fetch: async (r) => {
      const url = typeof r === "string" ? abs(r) : r.url; net.log.push(url);
      if (net.delay) await new Promise((d) => setTimeout(d, net.delay));
      if (!net.online) throw new TypeError("offline");
      for (const f of net.fail) if (url.includes(f)) throw new TypeError("network error for " + url);
      return mk(url, url in net.body ? net.body[url] : "net:" + url, net.status, net.type);
    },
    registration: { scope: ORIGIN + "/" }, skipWaiting: async () => { sb.skipped = true; },
    clients: { claim: async () => { sb.claimed = true; }, matchAll: async () => [{ postMessage: (m) => said.push(m) }] },
    addEventListener(t, f) { listeners[t] = f; },
  };
  sb.self = sb; sb.location = new URL(ORIGIN + "/sw.js");
  const code = swSource.replace("__VERSION__", version).replace("__SHELL__", JSON.stringify(shell)).replace("__FILES__", JSON.stringify(files)).replace("NAV_TIMEOUT_MS = 5000", "NAV_TIMEOUT_MS = 40");
  vm.createContext(sb); vm.runInContext(code, sb);
  const lifecycle = async (t) => { const waits = []; await listeners[t]({ waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
  const message = async (data) => { const waits = []; listeners.message({ data, waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
  const fetchEvent = async (req) => {
    const ev = { request: { method: "GET", headers: new Headers(), mode: "cors", cache: "default", ...req }, waits: [], responded: null,
      respondWith(p) { this.responded = p; }, waitUntil(p) { this.waits.push(p); } };
    listeners.fetch(ev);
    const res = ev.responded ? await ev.responded : null;
    await Promise.all(ev.waits);
    return { res, text: res ? await res.clone().text() : null, ev };
  };
  const cacheOf = (name) => stores.get(name) || new Map();
  return { sb, net, stores, said, lifecycle, message, fetchEvent, caches, cacheOf, files, shell, name: "lorpcade-" + version };
}
const paths = (m) => [...m.keys()].map((k) => new URL(k).pathname.replace(/^\//, "") || "./").sort();
const fetched = (w, p) => w.net.log.some((u) => u === abs(p));

(async () => {
  // a visitor who has not installed the app: only the shell is kept, the worker takes over at once
  let w = makeWorker();
  await w.lifecycle("install");
  assert.deepStrictEqual(paths(w.cacheOf(w.name)), ["./", "arcade-assets/a.png"], "a browser tab keeps just the shell");
  assert.ok(w.sb.skipped && !w.cacheOf(w.name).has(abs("__complete__")), "...and the cache is not marked complete");
  assert.ok(!(await (await w.caches.open("lorpcade-meta")).match("installed")), "nothing says this is the installed app");

  // the installed app tells the worker; the whole site (FILES) is kept, with progress, and then marked complete
  await w.message({ type: "installed" });
  assert.ok((await (await w.caches.open("lorpcade-meta")).match("installed")), "the worker remembers it is the installed app");
  assert.deepStrictEqual(paths(w.cacheOf(w.name)).filter((x) => !x.startsWith("__")), ["./", "arcade-assets/a.png", "lock_on/", "lock_on/g.js", "lock_on/g_bg.wasm"], "every file of the build");
  assert.ok(w.cacheOf(w.name).has(abs("__complete__")) && w.cacheOf(w.name).has(abs("__files__")), "marked complete, with its file list");
  const saving = w.said.filter((m) => m.state === "saving");
  assert.ok(saving.length >= 5 && saving[saving.length - 1].done === saving[saving.length - 1].total, "progress is reported up to the total");
  assert.strictEqual(w.said[w.said.length - 1].state, "ready");

  // complete: cache first. The player is never made to wait for, or depend on, the network
  w.net.log.length = 0; w.net.body[abs("lock_on/g.js")] = "NEWER ON THE SERVER";
  let r = await w.fetchEvent({ url: abs("lock_on/g.js") });
  assert.strictEqual(r.text, "net:" + abs("lock_on/g.js"), "(what the build stored)");
  assert.deepStrictEqual(w.net.log, [], "answered from the cache: no network at all, even online and even though the server has something newer");
  w.net.online = false;
  r = await w.fetchEvent({ url: abs("lock_on/g_bg.wasm") });
  assert.strictEqual(r.text, "net:" + abs("lock_on/g_bg.wasm"), "offline: the whole game is there, nothing was ever opened");
  r = await w.fetchEvent({ url: abs("lock_on"), mode: "navigate" });
  assert.strictEqual(r.text, "net:" + abs("lock_on/"), "a folder URL without its slash is served from the stored page");
  r = await w.fetchEvent({ url: abs("lock_on/?phone=1"), mode: "navigate" });
  assert.strictEqual(r.text, "net:" + abs("lock_on/"), "the query string is ignored for pages");
  r = await w.fetchEvent({ url: abs("neon_wake/"), mode: "navigate" });
  assert.strictEqual(r.res.status, 503); assert.ok(/not saved on this device yet/.test(r.text), "a page that is not in the build gets the small offline page");
  w.net.online = true;

  // what the worker never touches
  for (const [what, req] of [["a POST", { method: "POST", url: abs("lock_on/x") }], ["another origin (Firestore)", { url: "https://firestore.googleapis.com/v1/x" }],
    ["the Windows download", { url: abs("lock_on/Lock-On.exe") }]]) assert.strictEqual((await w.fetchEvent(req)).ev.responded, null, what + " is left to the browser");

  // Range (the menu music): answered from the stored whole file
  w = makeWorker({ files: { "./": "h0", "arcade-assets/music/m.opus": "hm" } });
  w.net.body[abs("arcade-assets/music/m.opus")] = "0123456789";
  await w.lifecycle("install"); await w.message({ type: "installed" });
  const rng = async (v) => w.fetchEvent({ url: abs("arcade-assets/music/m.opus"), headers: new Headers({ range: v }) });
  r = await rng("bytes=2-5"); assert.strictEqual(r.res.status, 206); assert.strictEqual(r.text, "2345"); assert.strictEqual(r.res.headers.get("content-range"), "bytes 2-5/10");
  r = await rng("bytes=-3"); assert.strictEqual(r.text, "789", "the last 3 bytes");
  r = await rng("bytes=7-"); assert.strictEqual(r.text, "789"); assert.strictEqual(r.res.headers.get("content-range"), "bytes 7-9/10");
  r = await rng("bytes=0-"); assert.strictEqual(r.text, "0123456789");
  r = await rng("bytes=20-30"); assert.strictEqual(r.res.status, 416, "outside the file");

  // an update while the old build is complete: built in the background, unchanged files copied (not downloaded), old build untouched until the new one is whole
  const stores = new Map();
  const v1 = makeWorker({ stores, version: "111111111111", files: { "./": "h0", "arcade-assets/a.png": "ha", "lock_on/": "hl", "lock_on/g.js": "hj", "lock_on/g_bg.wasm": "hw1" } });
  await v1.lifecycle("install"); await v1.message({ type: "installed" });
  assert.ok(v1.cacheOf(v1.name).has(abs("__complete__")));
  const v2 = makeWorker({ stores, version: "222222222222", files: { "./": "h0", "arcade-assets/a.png": "ha", "lock_on/": "hl", "lock_on/g.js": "hj2", "lock_on/g_bg.wasm": "hw2", "lock_on/new.bin": "hn" } });
  v2.net.body[abs("lock_on/g_bg.wasm")] = "NEW WASM";
  await v2.lifecycle("install");
  assert.deepStrictEqual(v2.net.log.map((u) => new URL(u).pathname.replace(/^\//, "")).sort(), ["lock_on/g.js", "lock_on/g_bg.wasm", "lock_on/new.bin"].sort(),
    "only what changed or is new is downloaded; './', the icon and the game page were copied from the old cache");
  assert.ok(stores.has(v1.name) && v1.cacheOf(v1.name).has(abs("__complete__")), "the old build is still complete and still there, so it keeps playing while the update downloads");
  assert.ok(v2.cacheOf(v2.name).has(abs("__complete__")) && v2.sb.skipped, "the new build is complete before the new worker takes over");
  await v2.lifecycle("activate");
  assert.ok(!stores.has(v1.name) && stores.has("lorpcade-meta"), "the old build is deleted only now; the installed-app flag stays");
  assert.ok(v2.said.some((m) => m.state === "updated"), "the pages are told a new version is ready");
  assert.strictEqual((await v2.fetchEvent({ url: abs("lock_on/g_bg.wasm") })).text, "NEW WASM");
  assert.strictEqual((await v2.fetchEvent({ url: abs("arcade-assets/a.png") })).text, "net:" + abs("arcade-assets/a.png"), "an unchanged file keeps the content it had");

  // an update that cannot finish: it fails, the old build is left alone (offline play keeps working), and the retry resumes
  const stores2 = new Map();
  const o1 = makeWorker({ stores: stores2, version: "111111111111" });
  await o1.lifecycle("install"); await o1.message({ type: "installed" });
  const o2 = makeWorker({ stores: stores2, version: "333333333333", files: { ...o1.files, "lock_on/g.js": "hj3", "lock_on/g_bg.wasm": "hw3", "lock_on/extra.bin": "he" } });
  o2.net.fail.add("g_bg.wasm");
  await assert.rejects(o2.lifecycle("install"), "an update that cannot finish fails its install");
  assert.ok(!o2.sb.skipped, "so the new worker never takes over");
  assert.ok(stores2.has(o1.name) && o1.cacheOf(o1.name).has(abs("__complete__")), "the old complete build is still there");
  assert.ok(!o2.cacheOf(o2.name).has(abs("__complete__")), "a half-made build is never marked complete");
  const again = makeWorker({ stores: stores2, version: "111111111111" });   // the old worker, still the one in charge
  again.net.online = false;
  assert.strictEqual((await again.fetchEvent({ url: abs("lock_on/g_bg.wasm") })).text, "net:" + abs("lock_on/g_bg.wasm"), "offline play of the old build still works");
  const o2b = makeWorker({ stores: stores2, version: "333333333333", files: o2.files });   // the browser retries later, with a connection
  await o2b.lifecycle("install");
  assert.ok(!fetched(o2b, "lock_on/g.js"), "what the first try had already stored is not downloaded again");
  assert.ok(fetched(o2b, "lock_on/g_bg.wasm") && o2b.cacheOf(o2b.name).has(abs("__complete__")), "the retry downloads the rest and completes");

  // nothing complete to protect (a first install that is flaky): carry on with what there is rather than leave the visitor without a worker
  const f1 = makeWorker({ version: "444444444444" });
  await (await f1.caches.open("lorpcade-meta")).put("installed", new Response("1"));   // the flag is set, but no build was ever completed
  const f2 = makeWorker({ stores: f1.stores, version: "555555555555", files: { "./": "h0", "x.js": "hx" } });
  f2.net.fail.add("x.js");
  await f2.lifecycle("install");
  assert.ok(f2.sb.skipped, "installs anyway");

  // an incomplete build (a browser tab): network first, the cache is only the fallback, as before
  w = makeWorker();
  w.net.log.length = 0;
  r = await w.fetchEvent({ url: abs("lock_on/lock_on_bg.wasm") });
  assert.strictEqual(r.text, "net:" + abs("lock_on/lock_on_bg.wasm"));
  w.net.online = false;
  r = await w.fetchEvent({ url: abs("lock_on/lock_on_bg.wasm") });
  assert.strictEqual(r.text, "net:" + abs("lock_on/lock_on_bg.wasm"), "offline: the copy from the last online visit");
  await assert.rejects(w.fetchEvent({ url: abs("lock_on/never_seen.js") }), "offline and never seen: a network error, not a made-up answer");
  w = makeWorker();
  await (await w.caches.open(w.name)).put(abs("g/g.js"), new Response("OLD"));
  r = await w.fetchEvent({ url: abs("g/g.js") });
  assert.strictEqual(r.text, "net:" + abs("g/g.js"), "online and not complete: the network's version, never a stale copy next to a new wasm");
  w.net.status = 404; await w.fetchEvent({ url: abs("g/missing.js") });
  w.net.status = 200; w.net.type = "opaque"; await w.fetchEvent({ url: abs("g/opaque.js") });
  assert.ok(![...w.cacheOf(w.name).keys()].some((k) => /missing|opaque/.test(k)), "a 404 and a non-basic response are not cached");
  w.net.type = "basic"; w.net.online = false;
  await (await w.caches.open(w.name)).put(abs("lock_on/"), new Response("CACHED GAME PAGE"));
  r = await w.fetchEvent({ url: abs("lock_on/?phone=1"), mode: "navigate" });
  assert.strictEqual(r.text, "CACHED GAME PAGE", "offline page load uses the copy");
  r = await w.fetchEvent({ url: abs("neon_wake/"), mode: "navigate" });
  assert.strictEqual(r.res.status, 503, "a page never opened gets the offline page");
  w.net.online = true; w.net.delay = 300;
  r = await w.fetchEvent({ url: abs("lock_on/"), mode: "navigate" });
  assert.strictEqual(r.text, "CACHED GAME PAGE", "a very slow network: the copy answers after the timeout");
  assert.strictEqual(await (await (await w.caches.open(w.name)).match(abs("lock_on/"))).text(), "net:" + abs("lock_on/"), "...and the slow answer still refreshes the copy");

  // 4. the built site ----------------------------------------------------------------------------------------------------------------
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "lorpsite-"));
  cp.execFileSync("python3", [path.join(root, "tools", "build_site.py"), "--out", out], { stdio: "pipe" });
  const sw = fs.readFileSync(path.join(out, "sw.js"), "utf8");
  assert.ok(!sw.includes("__VERSION__") && !sw.includes("__SHELL__"), "placeholders are stamped");
  const shell = JSON.parse(/const SHELL = (\[[\s\S]*?\]);/.exec(sw)[1]);
  assert.ok(shell.includes("./") && shell.includes("manifest.webmanifest"));
  for (const f of shell.filter((x) => x !== "./")) assert.ok(fs.existsSync(path.join(out, f)), "precached file exists in the site: " + f);
  assert.ok(!shell.some((f) => /music|\.exe$/i.test(f)), "no music and no downloads in what every visitor keeps");
  const filesOf = (dir) => JSON.parse(/const FILES = (\{[\s\S]*?\});/.exec(fs.readFileSync(path.join(dir, "sw.js"), "utf8"))[1]);
  const files1 = filesOf(out);
  assert.ok(files1["./"] && files1["manifest.webmanifest"] && Object.keys(files1).some((k) => k.startsWith("arcade-assets/music/")), "the installed app keeps the home page, the manifest and the music");
  assert.ok(!Object.keys(files1).some((k) => /\.exe$/i.test(k) || k === "sw.js" || k.endsWith("index.html")), "no .exe, no worker, and folder pages are listed as the folder");
  for (const k of Object.keys(files1).filter((k) => k !== "./" && !k.endsWith("/"))) assert.ok(fs.existsSync(path.join(out, k)), "listed file exists: " + k);
  for (const h of Object.values(files1)) assert.ok(/^[0-9a-f]{12}$/.test(h));
  for (const i of JSON.parse(fs.readFileSync(path.join(out, "manifest.webmanifest"), "utf8")).icons) assert.ok(fs.existsSync(path.join(out, i.src)), i.src);
  const version = (dir) => /VERSION = "([0-9a-f]{12})"/.exec(fs.readFileSync(path.join(dir, "sw.js"), "utf8"))[1];
  const built1 = version(out);
  cp.execFileSync("python3", [path.join(root, "tools", "build_site.py"), "--out", out + "-2"], { stdio: "pipe" });
  assert.strictEqual(version(out + "-2"), built1, "the same sources give the same version (deterministic)");

  // a game added to the site: its cover and settings are kept for offline start, its big files are not, and the cache gets a new name
  const game = path.join(root, "games", "pwa_test_game");
  try {
    fs.mkdirSync(game, { recursive: true });
    fs.writeFileSync(path.join(game, "index.html"), "<!doctype html><title>t</title>");
    fs.writeFileSync(path.join(game, "game.json"), '{"title":"PWA TEST"}');
    fs.writeFileSync(path.join(game, "cover.webp"), "RIFF....WEBP");
    fs.writeFileSync(path.join(game, "big_bg.wasm"), "\0asm");
    fs.writeFileSync(path.join(game, "pwa_test_game.exe"), "MZ");
    cp.execFileSync("python3", [path.join(root, "tools", "build_site.py"), "--out", out + "-3"], { stdio: "pipe" });
    const shell3 = JSON.parse(/const SHELL = (\[[\s\S]*?\]);/.exec(fs.readFileSync(path.join(out + "-3", "sw.js"), "utf8"))[1]);
    assert.ok(shell3.includes("pwa_test_game/cover.webp") && shell3.includes("pwa_test_game/game.json"), "cover and game.json are kept");
    assert.ok(!shell3.some((f) => f.endsWith(".wasm") || f === "pwa_test_game/index.html"), "game code is cached when it is played, not at install");
    assert.notStrictEqual(version(out + "-3"), built1, "different content, different cache name");
    const files3 = filesOf(out + "-3");
    assert.ok(files3["pwa_test_game/"] && files3["pwa_test_game/big_bg.wasm"] && files3["pwa_test_game/cover.webp"], "the installed app keeps a whole game: its page (as the folder), its wasm, its cover");
    assert.ok(!Object.keys(files3).some((k) => /\.exe$/i.test(k)), "...but not its .exe");
    assert.ok(fs.existsSync(path.join(out + "-3", "pwa_test_game", "pwa_test_game.exe")), "(the .exe is still published)");
    assert.notStrictEqual(files3["./"], files1["./"], "the home page changed (it lists the new game), so it is downloaded again");
    for (const k of Object.keys(files1).filter((k) => k !== "./")) assert.strictEqual(files3[k], files1[k], "an unchanged file keeps its hash, so an update copies it: " + k);
  } finally { fs.rmSync(game, { recursive: true, force: true }); for (const d of [out, out + "-2", out + "-3"]) fs.rmSync(d, { recursive: true, force: true }); }
  console.log("pwa.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
