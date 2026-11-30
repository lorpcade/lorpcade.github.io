// node tools/site/tests/sweep.test.js : the browser's clean-up of expired host records (lorpcade-sync.js, hosts.sweep and
// the sweep that hosts.find starts) against a fake Firestore that applies the rules' delete test.
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(__dirname + "/../lorpcade-sync.js", "utf8");
const id = (i) => String(i).repeat(32).slice(0, 32);
const ts = (ms) => ({ timestampValue: new Date(ms).toISOString() });
const MIN = 60000;

function load(records, { config = true, refuse = new Set(), offline = false } = {}) {
  const store = {}, calls = [];
  class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
  const reply = (status, json) => ({ status, text: async () => JSON.stringify(json) });
  const sandbox = {
    Storage, console, setTimeout, clearTimeout, URL, atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
    crypto: require("crypto").webcrypto, navigator: { onLine: true },
    document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {} },
    location: { href: "https://x.test/lock_on/" }, localStorage: new Storage(), addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {},
    AbortController, Date, JSON, Promise, Uint8Array, Set, Map, Math, Number, String, Array, Object, RegExp, isNaN, encodeURIComponent, decodeURIComponent,
    WebTransport: function () { this.closed = new Promise(() => {}); this.ready = new Promise(() => {}); this.close = () => {}; },
    fetch: async (url, init = {}) => {
      if (String(url).endsWith("sync-config.json")) return config ? { ok: true, json: async () => ({ projectId: "p", apiKey: "K" }) } : { ok: false, json: async () => ({}) };
      if (offline) throw new TypeError("offline");
      const u = new URL(url), method = init.method || "GET", now = Date.now();
      if (method === "POST") {
        const q = JSON.parse(init.body).structuredQuery, f = q.where.fieldFilter;
        calls.push({ method, op: f.op, limit: q.limit, path: u.pathname });
        assert.ok(u.pathname.endsWith("/documents/hosts/lock_on:runQuery"), u.pathname);
        const cut = Date.parse(f.value.timestampValue);
        const rows = [...records.entries()].filter(([, r]) => (f.op === "LESS_THAN_OR_EQUAL" ? r.exp <= cut : r.exp > cut)).slice(0, q.limit)
          .map(([k, r]) => ({ document: { name: "projects/p/databases/(default)/documents/hosts/lock_on/live/" + k, fields: { expireAt: ts(r.shown ?? r.exp) } } }));
        return reply(200, rows.length ? rows : [{ readTime: "x" }]);
      }
      assert.strictEqual(method, "DELETE");
      const key = u.pathname.split("/").pop();
      calls.push({ method, key });
      const r = records.get(key);
      // the rules: delete only an existing, expired record
      if (!r || r.exp > now || refuse.has(key)) return reply(403, { error: { status: "PERMISSION_DENIED" } });
      records.delete(key);
      return reply(200, {});
    },
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { L: sandbox.LorpSync, calls };
}
const deleted = (t) => t.calls.filter((c) => c.method === "DELETE").map((c) => c.key);

(async () => {
  const now = Date.now();
  const mk = () => new Map([
    [id(1), { exp: now - 3 * 3600000 }], [id(2), { exp: now - 2 * MIN }], [id(3), { exp: now - 30000 }], // long gone, just gone, expired 30 s ago (inside the grace)
    [id(4), { exp: now + 20 * MIN }], [id(5), { exp: now - 90 * MIN }],
  ]);

  // sweeps exactly the records that expired more than a minute ago
  let recs = mk(), t = load(recs);
  assert.strictEqual(await t.L.hosts.sweep("lock_on"), 3);
  assert.deepStrictEqual([...recs.keys()].sort(), [id(3), id(4)].sort(), "the live one and the one that expired 30 s ago stay");
  assert.strictEqual(t.calls[0].op, "LESS_THAN_OR_EQUAL");
  assert.ok(t.calls[0].limit <= 10, "a small batch (the rules cap list queries at 50)");

  // a server that returns more than was asked for cannot make us delete a record that has not expired
  recs = new Map([[id(1), { exp: now + 20 * MIN, shown: now - 3 * 3600000 }], [id(2), { exp: now - 2 * MIN, shown: now + 20 * MIN }]]);
  t = load(recs);
  assert.strictEqual(await t.L.hosts.sweep("lock_on"), 0);
  assert.deepStrictEqual(deleted(t), [], "only what the answer itself shows as expired is deleted");

  // an id that is not one of ours is left alone
  recs = new Map([["not-an-id", { exp: now - 3 * 3600000 }], [id(2), { exp: now - 3 * 3600000 }]]);
  t = load(recs);
  assert.strictEqual(await t.L.hosts.sweep("lock_on"), 1);
  assert.deepStrictEqual(deleted(t), [id(2)]);

  // the loser of a race (refused by the rules) does not stop the rest, and is not counted
  recs = mk(); t = load(recs, { refuse: new Set([id(1)]) });
  assert.strictEqual(await t.L.hosts.sweep("lock_on"), 2);
  assert.deepStrictEqual(deleted(t).sort(), [id(1), id(2), id(5)].sort(), "all three were tried");

  // offline, no config, a bad game name: nothing happens and nothing throws
  assert.strictEqual(await load(mk(), { offline: true }).L.hosts.sweep("lock_on"), 0);
  assert.strictEqual(await load(mk(), { config: false }).L.hosts.sweep("lock_on"), 0);
  assert.strictEqual(await load(mk()).L.hosts.sweep("../x"), 0);

  // listing sweeps in the background, at most once per interval
  recs = mk(); t = load(recs);
  await t.L.hosts.find("lock_on", 3);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(deleted(t).sort(), [id(1), id(2), id(5)].sort(), "find started a sweep");
  const sweeps = () => t.calls.filter((c) => c.method === "POST" && c.op === "LESS_THAN_OR_EQUAL").length;
  assert.strictEqual(sweeps(), 1);
  await t.L.hosts.find("lock_on", 3);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(sweeps(), 1, "not again within the interval");
  await t.L.hosts.sweep("lock_on");
  assert.strictEqual(sweeps(), 2, "an explicit sweep always runs");

  console.log("sweep.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
