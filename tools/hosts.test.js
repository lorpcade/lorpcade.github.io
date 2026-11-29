// node tools/site/tests/hosts.test.js : runs lorpcade-sync.js against a fake Firestore and a fake WebTransport.
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(__dirname + "/../lorpcade-sync.js", "utf8");

const b64 = (n) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const id = (i) => String(i).repeat(32).slice(0, 32);
const ts = (ms) => ({ timestampValue: new Date(ms).toISOString() });
function row(i, o = {}) {
  const now = Date.now();
  const f = {
    name: { stringValue: o.name || "ANNA" }, proto: { integerValue: String(o.proto ?? 3) }, port: { integerValue: String(o.port ?? 7777) },
    hash: { stringValue: o.hash || b64(1) }, ips: { arrayValue: { values: (o.ips || ["192.168.1.5"]).map((s) => ({ stringValue: s })) } },
    expireAt: ts(o.exp ?? now + 1800000),
  };
  return { document: { name: "projects/p/databases/(default)/documents/hosts/lock_on/live/" + (o.id || id(i)), fields: f } };
}

async function run(rows, wtBehaviour) {
  const opened = [], closed = [];
  const store = {};
  class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
  const ls = new Storage();
  const sandbox = {
    Storage,
    console, setTimeout, clearTimeout, URL, atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
    document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {} },
    location: { href: "https://x.test/lock_on/" },
    localStorage: ls,
    addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {},
    AbortController, Date, JSON, Promise, Uint8Array, Set, Math, Number, String, Array, Object, RegExp, isNaN,
    fetch: async (url, init) => {
      if (String(url).endsWith("sync-config.json")) return { ok: true, json: async () => ({ projectId: "p", apiKey: "K" }) };
      assert.ok(String(url).includes("/documents/hosts/lock_on:runQuery"), url);
      const body = JSON.parse(init.body);
      assert.strictEqual(body.structuredQuery.from[0].collectionId, "live");
      assert.strictEqual(body.structuredQuery.limit, 25);
      return { status: 200, text: async () => JSON.stringify(rows) };
    },
    WebTransport: function (url, opts) {
      opened.push(url);
      assert.strictEqual(opts.serverCertificateHashes[0].algorithm, "sha-256");
      assert.strictEqual(opts.serverCertificateHashes[0].value.length, 32);
      const ip = url.match(/\/\/([\d.]+):/)[1], b = wtBehaviour[ip];
      this.closed = new Promise(() => {});
      this.ready = new Promise((res, rej) => { if (b == null) return; setTimeout(() => (b >= 0 ? res() : rej(new Error("no"))), Math.abs(b)); });
      this.close = () => closed.push(ip);
    },
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { out: await sandbox.LorpSync.hosts.find("lock_on", 3), opened, closed };
}

(async () => {
  // the fastest address of a host wins, hosts come back fastest first, dead hosts are left out
  const r = await run(
    [row(1, { name: "slow host", ips: ["192.168.1.5", "100.101.1.2"] }), row(2, { name: "near", ips: ["10.0.0.9"] }), row(3, { name: "dead", ips: ["10.0.0.77"] })],
    { "192.168.1.5": 60, "100.101.1.2": 15, "10.0.0.9": 5, "10.0.0.77": -10 },
  );
  assert.deepStrictEqual(r.out.map((h) => [h.name, h.ip]), [["NEAR", "10.0.0.9"], ["SLOW HOST", "100.101.1.2"]]);
  assert.ok(r.out[0].rtt < r.out[1].rtt && r.out[0].rtt >= 0);
  assert.strictEqual(r.out[1].port, 7777);
  assert.strictEqual(r.out[1].hash, b64(1));
  assert.strictEqual(r.opened.length, 4, "every address of every host was tried");
  assert.ok(r.closed.length >= 3, "probe connections are closed again");

  // everything the rules would have refused is ignored here too, and nothing is even probed for it
  const bad = await run(
    [row(1, { ips: ["8.8.8.8"] }), row(2, { proto: 2 }), row(3, { exp: Date.now() - 1000 }), row(4, { exp: Date.now() + 10 * 3600000 }), row(5, { hash: "short" }),
     row(6, { port: 80 }), row(7, { name: "<script>" }), row(8, { id: "nope" }), row(9, { ips: ["127.0.0.1", "169.254.1.1", "172.32.0.1", "100.128.0.1"] }), { readTime: "x" }, row(1, { ips: ["8.8.8.8"] })],
    {},
  );
  assert.deepStrictEqual(bad.out, []);
  assert.strictEqual(bad.opened.length, 0);

  // a public address next to a private one: only the private one is tried
  const mix = await run([row(1, { ips: ["8.8.8.8", "192.168.0.2"] })], { "192.168.0.2": 3 });
  assert.deepStrictEqual(mix.opened, ["https://192.168.0.2:7777"]);
  assert.strictEqual(mix.out[0].ip, "192.168.0.2");

  // duplicates collapse; a host that never answers is dropped after the probe timeout, not waited on forever
  const dup = await run([row(1, { ips: ["10.0.0.2"] }), row(1, { ips: ["10.0.0.2"] })], { "10.0.0.2": 1 });
  assert.strictEqual(dup.out.length, 1);
  const t0 = Date.now();
  const silent = await run([row(1, { ips: ["10.0.0.3"] })], {});
  assert.deepStrictEqual(silent.out, []);
  assert.ok(Date.now() - t0 < 4000, "gave up in time");
  console.log("hosts.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
