// node tools/site/tests/lna.test.js : what hosts.find does about Chrome's "local network" permission (Local Network Access):
// wait for the visitor's answer on a public page, say what is going on, say how to allow it when it was refused, and
// never wait or nag on a page served from the visitor's own machine.
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(__dirname + "/../lorpcade-sync.js", "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load({ href, permission, wt, queryStatus = 200 }) {
  const notes = [], store = {};
  class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
  const el = () => ({ style: {}, children: [], setAttribute() {}, appendChild(c) { this.children.push(c); }, remove() { this.gone = true; } });
  const body = { appendChild(e) { notes.push(e); } };
  const row = { document: { name: "projects/p/databases/(default)/documents/hosts/lock_on/live/" + "ab".repeat(16), fields: {
    name: { stringValue: "ANNA" }, proto: { integerValue: "3" }, port: { integerValue: "7777" }, hash: { stringValue: "A".repeat(43) },
    ips: { arrayValue: { values: [{ stringValue: "192.168.1.5" }] } }, expireAt: { timestampValue: new Date(Date.now() + 1800000).toISOString() } } } };
  const sandbox = {
    Storage, console: { info() {}, log: console.log, error: console.error }, setTimeout, clearTimeout, URL, atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
    crypto: require("crypto").webcrypto, navigator: permission ? { permissions: { query: async ({ name }) => { if (name !== "local-network") throw new TypeError("unknown"); return { state: permission.state }; } } } : {},
    document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {}, body, createElement: el },
    location: { href }, localStorage: new Storage(), addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {},
    AbortController, Date, JSON, Promise, Uint8Array, Set, Map, Math, Number, String, Array, Object, RegExp, isNaN, encodeURIComponent, decodeURIComponent,
    WebTransport: function () { const self = this; self.closed = new Promise(() => {}); self.close = () => {}; self.ready = new Promise((ok, no) => wt(ok, no, self)); },
    fetch: async (url, init = {}) => {
      if (String(url).endsWith("sync-config.json")) return { ok: true, json: async () => ({ projectId: "p", apiKey: "K" }) };
      const text = String(url).includes(":runQuery") ? JSON.stringify(init.body.includes("LESS_THAN_OR_EQUAL") ? [{ readTime: "x" }] : [row]) : "{}";
      return { status: String(url).includes(":runQuery") ? queryStatus : 200, text: async () => text };
    },
  };
  if (!wt) delete sandbox.WebTransport;
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { L: sandbox.LorpSync, notes };
}
const text = (n) => n.textContent;

(async () => {
  // a public page, the question is open and the visitor answers after 3.5 s (the normal 2.5 s limit would have given up)
  let t = load({ href: "https://lorpcade.github.io/lock_on/", permission: { state: "prompt" }, wt: (ok) => setTimeout(ok, 3500) });
  const t0 = Date.now(), p = t.L.hosts.find("lock_on", 3);
  await sleep(100);
  assert.ok(t.notes.length === 1 && /may ask/.test(text(t.notes[0])) && !t.notes[0].gone, "a note explains the browser's question while it is open");
  const rows = await p;
  assert.strictEqual(rows.length, 1, "it waited for the answer");
  assert.ok(Date.now() - t0 >= 3400);
  assert.ok(t.notes[0].gone, "and the note is gone again");
  assert.strictEqual(t.L.hosts.last().found, 1);

  // refused: nothing found, the page says how to allow it, once
  t = load({ href: "https://lorpcade.github.io/lock_on/", permission: { state: "denied" }, wt: (ok, no) => no(new Error("blocked by local network access")) });
  assert.deepStrictEqual(await t.L.hosts.find("lock_on", 3), []);
  assert.strictEqual(t.notes.length, 1);
  assert.ok(/Local network access/.test(text(t.notes[0])) && /blocking/.test(text(t.notes[0])));
  await t.L.hosts.find("lock_on", 3);
  assert.strictEqual(t.notes.length, 1, "not shown again on the same page");
  const last = t.L.hosts.last();
  assert.deepStrictEqual([last.listed, last.valid, last.found, last.access], [1, 1, 0, "denied"]);
  assert.ok(/refused: blocked by local network access/.test(last.failures[0]), last.failures[0]);

  // granted: found at once, no note at all
  t = load({ href: "https://lorpcade.github.io/lock_on/", permission: { state: "granted" }, wt: (ok) => ok() });
  assert.strictEqual((await t.L.hosts.find("lock_on", 3)).length, 1);
  assert.strictEqual(t.notes.length, 0);

  // a page served from this machine or its own network is never asked, so it never waits for an answer or shows a note
  for (const href of ["http://localhost:8080/lock_on/", "http://192.168.1.9:8080/lock_on/", "http://127.0.0.1:8080/", "http://my-pc.local:8080/"]) {
    t = load({ href, permission: { state: "prompt" }, wt: () => {} }); // a handshake that never completes
    const s = Date.now();
    assert.deepStrictEqual(await t.L.hosts.find("lock_on", 3), [], href);
    assert.ok(Date.now() - s < 4000, href + " gave up at the normal limit");
    assert.strictEqual(t.notes.length, 0, href);
  }

  // a browser without the permission behaves as before; so does one that throws on the query
  t = load({ href: "https://lorpcade.github.io/lock_on/", permission: null, wt: (ok) => ok() });
  assert.strictEqual((await t.L.hosts.find("lock_on", 3)).length, 1);
  assert.strictEqual(t.notes.length, 0);

  // when nothing can even be tried, the page says why (console, and LorpSync.hosts.last()) instead of just returning nothing
  t = load({ href: "https://lorpcade.github.io/lock_on/", permission: null, wt: null });
  assert.strictEqual((await t.L.hosts.find("lock_on", 3)).length, 0);
  assert.ok(/no WebTransport/.test(t.L.hosts.last().unavailable));
  t = load({ href: "https://lorpcade.github.io/lock_on/", permission: null, wt: (ok) => ok(), queryStatus: 403 });
  assert.strictEqual((await t.L.hosts.find("lock_on", 3)).length, 0);
  assert.ok(/HTTP 403.*firestore\.rules/.test(t.L.hosts.last().unavailable), t.L.hosts.last().unavailable);

  console.log("lna.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
