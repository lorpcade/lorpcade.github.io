// node tools/site/tests/profile.test.js : the player profile (name, colour, picture) in lorpcade-sync.js, against real WebP
// files (tests/fixtures, made with Pillow) and a fake Firestore REST server.
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(__dirname + "/../lorpcade-sync.js", "utf8");
const fx = (n) => fs.readFileSync(__dirname + "/fixtures/" + n).toString("base64");
const CODE = "ABCDEFGHJKMN";

function load(initial = {}) {
  const store = Object.assign({}, initial), events = [], reqs = [];
  class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
  const doc = { current: null, n: 0 }; // the one cloud document: { fields, updateTime }
  const reply = (status, json) => ({ status, text: async () => (json == null ? "" : JSON.stringify(json)) });
  const sandbox = {
    Storage, console, setTimeout, clearTimeout, URL, atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
    crypto: require("crypto").webcrypto, navigator: { onLine: true },
    document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {} },
    location: { href: "https://x.test/" }, localStorage: new Storage(),
    addEventListener() {}, dispatchEvent(e) { events.push(e.type); }, CustomEvent: function (type) { this.type = type; },
    AbortController, Date, JSON, Promise, Uint8Array, Set, Map, Math, Number, String, Array, Object, RegExp, isNaN, encodeURIComponent, decodeURIComponent,
    fetch: async (url, init) => {
      if (String(url).endsWith("sync-config.json")) return { ok: true, json: async () => ({ projectId: "p", apiKey: "K" }) };
      const u = new URL(url), method = init.method || "GET";
      assert.ok(u.pathname.endsWith("/documents/saves/" + CODE + "/games/profile"), url);
      reqs.push({ method, mask: u.searchParams.getAll("mask.fieldPaths"), body: init.body ? JSON.parse(init.body) : null });
      if (method === "GET") {
        if (!doc.current) return reply(404, { error: { status: "NOT_FOUND", message: "Document not found" } });
        const masks = u.searchParams.getAll("mask.fieldPaths");
        const fields = masks.length ? Object.fromEntries(Object.entries(doc.current.fields).filter(([k]) => masks.includes(k))) : doc.current.fields;
        return reply(200, { fields, updateTime: doc.current.updateTime });
      }
      assert.strictEqual(method, "PATCH");
      const pre = u.searchParams.get("currentDocument.updateTime"), ex = u.searchParams.get("currentDocument.exists");
      if ((ex === "false" && doc.current) || (pre && (!doc.current || doc.current.updateTime !== pre))) return reply(409, { error: { status: "ABORTED", message: "stale" } });
      doc.current = { fields: JSON.parse(init.body).fields, updateTime: "T" + ++doc.n };
      return reply(200, {});
    },
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  store["lorpcade:sync:code"] = CODE;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { L: sandbox.LorpSync, store, doc, events, reqs, sandbox };
}
const cloudDoc = (at, data) => ({ updateTime: "T0", fields: { v: { integerValue: "1" }, at: { integerValue: String(at) }, dev: { stringValue: "d" }, data: { mapValue: { fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { stringValue: v }])) } } } });
const cloudData = (d) => Object.fromEntries(Object.entries(d.current.fields.data.mapValue.fields).map(([k, v]) => [k, v.stringValue]));

(async () => {
  // ---- webpSize: real files from a real encoder
  const { L } = load();
  const size = L.profile.avatar.size;
const dims = (s) => { const z = size(s); return z && [z.w, z.h]; }; // plain arrays: objects made inside the vm sandbox have another Object prototype
  assert.deepStrictEqual(dims(fx("lossy_512.webp")), [512, 512], "VP8");
  assert.deepStrictEqual(dims(fx("lossless_512.webp")), [512, 512], "VP8L");
  assert.deepStrictEqual(dims(fx("alpha_300x200.webp")), [300, 200], "VP8X (lossy + alpha)");
  assert.deepStrictEqual(dims(fx("lossless_alpha_37x41.webp")), [37, 41], "VP8L with alpha");
  assert.strictEqual(size(fx("lossy_513.webp")), null, "513 pixels is too big");
  assert.strictEqual(size(fx("animated_64.webp")), null, "animated is refused");
  const good = fx("lossy_512.webp");
  for (const bad of [null, undefined, 5, "", "AAAA", good.slice(0, -4), good + "AAAA", good.slice(0, 20) + "!" + good.slice(21), "UklGR" + good.slice(5, 11) + "Z" + good.slice(12),
    Buffer.from("not a webp file at all, just some text that is long enough").toString("base64"), "A".repeat(150004), good.replace(/=+$/, "") + "\n"]) {
    assert.strictEqual(size(bad), null, String(bad).slice(0, 30));
  }
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64").toString("base64");
  assert.strictEqual(size(png), null, "a PNG is not a WebP");

  // ---- local profile: set / get / remove, and nothing invalid gets in
  let t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 5, other: { keep: 1 } }) });
  assert.strictEqual(t.L.profile.get().avatar, "");
  t.L.profile.set({ avatar: fx("alpha_300x200.webp") });
  let p = JSON.parse(t.store["lorpcade:profile"]);
  assert.strictEqual(p.avatar, fx("alpha_300x200.webp"));
  assert.deepStrictEqual([p.multiplayer_name, p.mech_colour, p.other], ["ACE", 9, { keep: 1 }], "the rest of the profile is kept");
  assert.ok(p.updated_at > 5, "a picture change counts as a profile change");
  t.L.profile.set({ avatar: fx("lossy_513.webp") });
  assert.strictEqual(JSON.parse(t.store["lorpcade:profile"]).avatar, fx("alpha_300x200.webp"), "an oversize picture is refused");
  t.L.profile.set({ name: "bo" });
  assert.strictEqual(JSON.parse(t.store["lorpcade:profile"]).avatar, fx("alpha_300x200.webp"), "a name change keeps the picture");
  t.L.profile.set({ avatar: "" });
  assert.ok(!("avatar" in JSON.parse(t.store["lorpcade:profile"])), "empty string removes it");
  // a bad stored picture reads as none and is not dropped from the file
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 1, updated_at: 5, avatar: "garbage" }) });
  assert.strictEqual(t.L.profile.get().avatar, "");

  // ---- upload: first sync asks for the timestamp only, then writes name, colour and picture
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 100, avatar: good }) });
  let r = await t.L.profile.sync();
  assert.strictEqual(r.outcome, "uploaded");
  assert.deepStrictEqual(t.reqs.map((q) => q.method + ":" + q.mask.join(",")), ["GET:at", "PATCH:"]);
  assert.deepStrictEqual(cloudData(t.doc), { name: "ACE", colour: "9", avatar: good });
  // nothing changed: one small request, no download, no write
  t.reqs.length = 0;
  r = await t.L.profile.sync();
  assert.strictEqual(r.outcome, "none");
  assert.deepStrictEqual(t.reqs.map((q) => q.method + ":" + q.mask.join(",")), ["GET:at"], "an unchanged profile never downloads the picture");
  // removing the picture uploads an empty one
  t.L.profile.set({ avatar: "" });
  r = await t.L.profile.sync();
  assert.strictEqual(r.outcome, "uploaded");
  assert.deepStrictEqual(cloudData(t.doc), { name: "ACE", colour: "9", avatar: "" });

  // ---- download: a newer cloud profile brings its picture; the old one is replaced
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 100, avatar: good, other: 1 }) });
  const pic2 = fx("lossless_alpha_37x41.webp");
  t.doc.current = cloudDoc(200, { name: "BO", colour: "12", avatar: pic2 });
  r = await t.L.profile.sync();
  p = JSON.parse(t.store["lorpcade:profile"]);
  assert.strictEqual(r.outcome, "downloaded");
  assert.deepStrictEqual([p.multiplayer_name, p.mech_colour, p.updated_at, p.avatar, p.other], ["BO", 12, 200, pic2, 1]);
  assert.deepStrictEqual(t.reqs.map((q) => q.method + ":" + q.mask.join(",")), ["GET:at", "GET:"]);
  assert.deepStrictEqual(t.events, ["lorpcade:profile"]);

  // a cloud profile written by a program that does not know pictures (no avatar key) keeps this device's picture
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 100, avatar: good }) });
  t.doc.current = cloudDoc(200, { name: "BO", colour: "12" });
  await t.L.profile.sync();
  p = JSON.parse(t.store["lorpcade:profile"]);
  assert.deepStrictEqual([p.multiplayer_name, p.avatar], ["BO", good]);
  // an empty avatar is a removal
  t.doc.current = cloudDoc(300, { name: "BO", colour: "12", avatar: "" });
  await t.L.profile.sync();
  assert.ok(!("avatar" in JSON.parse(t.store["lorpcade:profile"])));
  // a damaged or oversize picture in the cloud is ignored (name and colour still arrive), a damaged name is not adopted at all
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 100, avatar: good }) });
  t.doc.current = cloudDoc(200, { name: "BO", colour: "12", avatar: fx("lossy_513.webp") });
  await t.L.profile.sync();
  p = JSON.parse(t.store["lorpcade:profile"]);
  assert.deepStrictEqual([p.multiplayer_name, p.avatar], ["BO", good]);
  t.doc.current = cloudDoc(900, { name: "!!!", colour: "99", avatar: pic2 });
  r = await t.L.profile.sync();
  assert.strictEqual(r.outcome, "none");
  assert.strictEqual(JSON.parse(t.store["lorpcade:profile"]).multiplayer_name, "BO");

  // a newer local profile overwrites the cloud one (here a document that has no picture field)
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 500, avatar: good }) });
  t.doc.current = cloudDoc(200, { name: "BO", colour: "12" });
  r = await t.L.profile.sync();
  assert.strictEqual(r.outcome, "uploaded");
  assert.strictEqual(cloudData(t.doc).avatar, good);
  // ...and a lost race is not an error
  t = load({ "lorpcade:profile": JSON.stringify({ multiplayer_name: "ACE", mech_colour: 9, updated_at: 500 }) });
  t.doc.current = cloudDoc(200, { name: "BO", colour: "12" });
  const realFetch = t.sandbox.fetch;
  t.sandbox.fetch = async (url, init) => { const res = await realFetch(url, init); if ((init.method || "GET") === "GET") t.doc.current.updateTime = "OTHER"; return res; };
  r = await t.L.profile.sync();
  assert.strictEqual(r.outcome, "none");

  console.log("profile.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
