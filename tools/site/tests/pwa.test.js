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
function makeWorker({ shell = ["./", "arcade-assets/a.png"], version = "v1" } = {}) {
  const stores = new Map(), listeners = {}, net = { online: true, log: [], status: 200, delay: 0, type: "basic" };
  const key = (r, ignoreSearch) => { const u = typeof r === "string" ? abs(r) : r.url; return ignoreSearch ? u.split("?")[0] : u; };
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const m = stores.get(name);
      return { async put(r, res) { m.set(key(r), res); }, async match(r, o = {}) { for (const [k, v] of m) if (key(k, o.ignoreSearch) === key(r, o.ignoreSearch)) return v.clone(); } };
    },
    async keys() { return [...stores.keys()]; },
    async delete(n) { return stores.delete(n); },
  };
  const mk = (url, body, status, type) => { const r = new Response(body, { status }); Object.defineProperty(r, "type", { value: type }); Object.defineProperty(r, "url", { value: url }); return r; };
  const sb = {
    console, URL, Response, Headers, Promise, setTimeout, clearTimeout, JSON, Map,
    Request: class extends Request { constructor(u, o) { super(abs(typeof u === "string" ? u : u.url), o); } },
    caches,
    fetch: async (r) => {
      const url = typeof r === "string" ? abs(r) : r.url; net.log.push(url);
      if (net.delay) await new Promise((d) => setTimeout(d, net.delay));
      if (!net.online) throw new TypeError("offline");
      return mk(url, "net:" + url, net.status, net.type);
    },
    registration: { scope: ORIGIN + "/" }, skipWaiting: async () => { sb.skipped = true; }, clients: { claim: async () => { sb.claimed = true; } },
    addEventListener(t, f) { listeners[t] = f; },
  };
  sb.self = sb; sb.location = new URL(ORIGIN + "/sw.js");
  let code = fs.readFileSync(path.join(site, "sw.js"), "utf8").replace("__VERSION__", version).replace("__SHELL__", JSON.stringify(shell)).replace("NAV_TIMEOUT_MS = 5000", "NAV_TIMEOUT_MS = 40");
  vm.createContext(sb); vm.runInContext(code, sb);
  const lifecycle = async (t) => { const waits = []; await listeners[t]({ waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
  const fetchEvent = async (req) => {
    const ev = { request: { method: "GET", headers: new Headers(), mode: "cors", cache: "default", ...req }, waits: [], responded: null,
      respondWith(p) { this.responded = p; }, waitUntil(p) { this.waits.push(p); } };
    listeners.fetch(ev);
    const res = ev.responded ? await ev.responded : null;
    await Promise.all(ev.waits);
    return { res, text: res ? await res.clone().text() : null, ev };
  };
  return { sb, net, stores, lifecycle, fetchEvent, caches };
}

(async () => {
  // install: the shell is kept; one file that fails does not stop the install
  let w = makeWorker({ shell: ["./", "arcade-assets/a.png", "missing.js"] });
  w.net.log.length = 0;
  const realFetch = w.sb.fetch;
  w.sb.fetch = async (r) => { if (r.url.endsWith("missing.js")) throw new TypeError("404"); return realFetch(r); };
  await w.lifecycle("install");
  assert.deepStrictEqual([...w.stores.get("lorpcade-v1").keys()].sort(), [abs("./"), abs("arcade-assets/a.png")].sort(), "shell files are cached, the missing one is skipped");
  assert.ok(w.sb.skipped, "installs without waiting");

  // activate: older lorpcade caches are deleted, other names are left alone
  w = makeWorker({ version: "v2" });
  await w.caches.open("lorpcade-v1"); await w.caches.open("someone-else");
  await w.lifecycle("activate");
  assert.deepStrictEqual([...w.stores.keys()].sort(), ["someone-else"], "old builds are dropped");
  assert.ok(w.sb.claimed);

  // what it must not touch
  w = makeWorker();
  for (const [what, req] of [
    ["a POST", { method: "POST", url: abs("lock_on/x") }],
    ["another origin (Firestore)", { url: "https://firestore.googleapis.com/v1/x" }],
    ["a Range request (the menu music)", { url: abs("arcade-assets/music/m.opus"), headers: new Headers({ range: "bytes=0-" }) }],
    ["the Windows download", { url: abs("lock_on/Lock-On.exe") }],
  ]) { const r = await w.fetchEvent(req); assert.strictEqual(r.ev.responded, null, what + " is left to the browser"); }

  // network first: online it answers from the network and keeps a copy; offline it uses the copy
  w = makeWorker();
  let r = await w.fetchEvent({ url: abs("lock_on/lock_on_bg.wasm") });
  assert.strictEqual(r.text, "net:" + abs("lock_on/lock_on_bg.wasm"));
  w.net.online = false;
  r = await w.fetchEvent({ url: abs("lock_on/lock_on_bg.wasm") });
  assert.strictEqual(r.text, "net:" + abs("lock_on/lock_on_bg.wasm"), "offline: the copy from the last online visit");
  await assert.rejects(w.fetchEvent({ url: abs("lock_on/never_seen.js") }), "offline and never seen: a plain network error, not a made-up answer");

  // the .js / .wasm pair always comes from one build: online, the network's version replaces the copy even when a copy exists
  w = makeWorker();
  await (await w.caches.open("lorpcade-v1")).put(abs("g/g.js"), new Response("OLD"));
  r = await w.fetchEvent({ url: abs("g/g.js") });
  assert.strictEqual(r.text, "net:" + abs("g/g.js"), "never the cached copy while online (no stale js with a new wasm)");
  assert.strictEqual(await (await (await w.caches.open("lorpcade-v1")).match(abs("g/g.js"))).text(), "net:" + abs("g/g.js"), "...and the copy is refreshed");

  // only whole, successful, same-origin answers are kept
  w = makeWorker();
  w.net.status = 404; await w.fetchEvent({ url: abs("g/missing.js") });
  w.net.status = 200; w.net.type = "opaque"; await w.fetchEvent({ url: abs("g/opaque.js") });
  assert.strictEqual(w.stores.get("lorpcade-v1").size, 0, "a 404 and a non-basic response are not cached");

  // pages: a copy is used when the network fails or is slow; with no copy, a small offline page rather than the browser's error
  w = makeWorker();
  w.net.online = false;
  await (await w.caches.open("lorpcade-v1")).put(abs("lock_on/"), new Response("CACHED GAME PAGE"));
  r = await w.fetchEvent({ url: abs("lock_on/?phone=1"), mode: "navigate" });
  assert.strictEqual(r.text, "CACHED GAME PAGE", "offline page load uses the copy (the query string is ignored)");
  r = await w.fetchEvent({ url: abs("neon_wake/"), mode: "navigate" });
  assert.strictEqual(r.res.status, 503); assert.ok(/not saved on this device yet/.test(r.text) && /href='\/'/.test(r.text), "offline page, linking back to the arcade");
  w.net.online = true; w.net.delay = 300;
  r = await w.fetchEvent({ url: abs("lock_on/"), mode: "navigate" });
  assert.strictEqual(r.text, "CACHED GAME PAGE", "a very slow network: the copy answers after the timeout");
  assert.strictEqual(await (await (await w.caches.open("lorpcade-v1")).match(abs("lock_on/"))).text(), "net:" + abs("lock_on/"), "...and the slow answer still refreshes the copy afterwards");
  w.net.delay = 0;
  r = await w.fetchEvent({ url: abs("lock_on/"), mode: "navigate" });
  assert.strictEqual(r.text, "net:" + abs("lock_on/"), "a fast network wins");

  // 4. the built site ----------------------------------------------------------------------------------------------------------------
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "lorpsite-"));
  cp.execFileSync("python3", [path.join(root, "tools", "build_site.py"), "--out", out], { stdio: "pipe" });
  const sw = fs.readFileSync(path.join(out, "sw.js"), "utf8");
  assert.ok(!sw.includes("__VERSION__") && !sw.includes("__SHELL__"), "placeholders are stamped");
  const shell = JSON.parse(/const SHELL = (\[[\s\S]*?\]);/.exec(sw)[1]);
  assert.ok(shell.includes("./") && shell.includes("manifest.webmanifest"));
  for (const f of shell.filter((x) => x !== "./")) assert.ok(fs.existsSync(path.join(out, f)), "precached file exists in the site: " + f);
  assert.ok(!shell.some((f) => /music|\.exe$/i.test(f)), "no music and no downloads in the offline set");
  for (const i of JSON.parse(fs.readFileSync(path.join(out, "manifest.webmanifest"), "utf8")).icons) assert.ok(fs.existsSync(path.join(out, i.src)), i.src);
  const version = (dir) => /VERSION = "([0-9a-f]{12})"/.exec(fs.readFileSync(path.join(dir, "sw.js"), "utf8"))[1];
  const v1 = version(out);
  cp.execFileSync("python3", [path.join(root, "tools", "build_site.py"), "--out", out + "-2"], { stdio: "pipe" });
  assert.strictEqual(version(out + "-2"), v1, "the same sources give the same version (deterministic)");

  // a game added to the site: its cover and settings are kept for offline start, its big files are not, and the cache gets a new name
  const game = path.join(root, "games", "pwa_test_game");
  try {
    fs.mkdirSync(game, { recursive: true });
    fs.writeFileSync(path.join(game, "index.html"), "<!doctype html><title>t</title>");
    fs.writeFileSync(path.join(game, "game.json"), '{"title":"PWA TEST"}');
    fs.writeFileSync(path.join(game, "cover.webp"), "RIFF....WEBP");
    fs.writeFileSync(path.join(game, "big_bg.wasm"), "\0asm");
    cp.execFileSync("python3", [path.join(root, "tools", "build_site.py"), "--out", out + "-3"], { stdio: "pipe" });
    const shell3 = JSON.parse(/const SHELL = (\[[\s\S]*?\]);/.exec(fs.readFileSync(path.join(out + "-3", "sw.js"), "utf8"))[1]);
    assert.ok(shell3.includes("pwa_test_game/cover.webp") && shell3.includes("pwa_test_game/game.json"), "cover and game.json are kept");
    assert.ok(!shell3.some((f) => f.endsWith(".wasm") || f === "pwa_test_game/index.html"), "game code is cached when it is played, not at install");
    assert.notStrictEqual(version(out + "-3"), v1, "different content, different cache name");
  } finally { fs.rmSync(game, { recursive: true, force: true }); for (const d of [out, out + "-2", out + "-3"]) fs.rmSync(d, { recursive: true, force: true }); }
  console.log("pwa.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
