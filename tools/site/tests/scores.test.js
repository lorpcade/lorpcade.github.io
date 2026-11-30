// node tools/site/tests/scores.test.js : LorpSync.scores (shared leaderboards) against a fake Firestore REST server that applies
// the same constraints as the scores rules in firestore.rules (it mirrors them; the rules themselves were not run in an emulator).
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(__dirname + "/../lorpcade-sync.js", "utf8");
const hex = (c, n = 32) => c.repeat(n).slice(0, n);

function load({ profile, cap = 9007199254740991, share, onLine = true, failNetwork = false } = {}) {
  const store = {}, entries = new Map(), log = [], hooks = { beforePatch: null };
  if (profile) store["lorpcade:profile"] = JSON.stringify(profile);
  if (share != null) store["lorpcade:score-sharing"] = share;
  class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
  const reply = (status, json) => ({ status, text: async () => JSON.stringify(json) });
  let clock = 1;
  const sandbox = {
    Storage, console, setTimeout, clearTimeout, URL, atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
    crypto: require("crypto").webcrypto, navigator: { onLine }, document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {} },
    location: { href: "https://x.test/" }, localStorage: new Storage(), addEventListener() {}, dispatchEvent() {}, CustomEvent: function () {},
    AbortController, Date, JSON, Promise, Uint8Array, Set, Map, Math, Number, String, Array, Object, RegExp, isNaN, encodeURIComponent, decodeURIComponent,
    fetch: async (url, init = {}) => {
      if (String(url).endsWith("sync-config.json")) return { ok: true, json: async () => ({ projectId: "p", apiKey: "K" }) };
      if (failNetwork) throw new TypeError("Failed to fetch");
      const u = new URL(url), method = init.method || "GET";
      const m = /\/documents\/scores\/([^/]+)\/boards\/([^/:]+)(?:\/entries\/([^/?]+)|:runQuery)$/.exec(u.pathname);
      assert.ok(m, "unexpected url " + u.pathname);
      const [, game, board, pid] = m, dir = board.split(".").pop(), bucket = game + "/" + board;
      const list = () => entries.get(bucket) || (entries.set(bucket, new Map()), entries.get(bucket));
      log.push({ method, game, board, pid, query: u.searchParams, body: init.body ? JSON.parse(init.body) : null });
      if (method === "POST") {
        const q = JSON.parse(init.body).structuredQuery, o = q.orderBy[0];
        assert.strictEqual(q.from[0].collectionId, "entries"); assert.strictEqual(o.field.fieldPath, "score"); assert.ok(q.limit <= 100, "the rules cap list queries at 100");
        assert.strictEqual(o.direction, dir === "high" ? "DESCENDING" : "ASCENDING", "the order follows the board's direction");
        const rows = [...list().entries()].map(([id, e]) => ({ document: { name: "projects/p/databases/(default)/documents/scores/" + bucket + "/entries/" + id, fields: e.fields } }));
        rows.sort((a, b) => (Number(a.document.fields.score.integerValue) - Number(b.document.fields.score.integerValue)) * (dir === "high" ? -1 : 1));
        const out = rows.slice(0, q.limit);
        return reply(200, out.length ? out : [{ readTime: "t" }]);
      }
      if (method === "GET") { const e = list().get(pid); return e ? reply(200, { name: "projects/p/databases/(default)/documents/scores/" + bucket + "/entries/" + pid, fields: e.fields, updateTime: e.updateTime }) : reply(404, { error: { status: "NOT_FOUND" } }); }
      assert.strictEqual(method, "PATCH");
      if (hooks.beforePatch) { hooks.beforePatch(list(), pid); hooks.beforePatch = null; }
      const body = JSON.parse(init.body), f = body.fields, cur = list().get(pid);
      const mask = u.searchParams.getAll("updateMask.fieldPaths").sort();
      assert.deepStrictEqual([...mask], ["at", "colour", "name", "note", "score"], "all five fields are always masked");
      const pre = { t: u.searchParams.get("currentDocument.updateTime"), x: u.searchParams.get("currentDocument.exists") };
      if ((pre.x === "false" && cur) || (pre.t && (!cur || cur.updateTime !== pre.t))) return reply(409, { error: { status: "ABORTED" } });
      // the rules, mirrored
      const sc = Number(f.score && f.score.integerValue), ok =
        /^[a-f0-9]{32}$/.test(pid) && /^[A-Za-z0-9 _-]{1,12}$/.test(f.name.stringValue) && Number(f.colour.integerValue) >= 0 && Number(f.colour.integerValue) <= 63
        && Number.isInteger(sc) && sc >= 1 && sc <= cap && Number(f.at.integerValue) <= Date.now() + 600000
        && (!f.note || /^[A-Za-z0-9 _.:/+-]{0,24}$/.test(f.note.stringValue)) && Object.keys(f).every((k) => ["name", "colour", "score", "at", "note"].includes(k))
        && (!cur || (dir === "high" ? sc > Number(cur.fields.score.integerValue) : sc < Number(cur.fields.score.integerValue)));
      if (!ok) return reply(403, { error: { status: "PERMISSION_DENIED" } });
      list().set(pid, { fields: f, updateTime: "T" + clock++ });
      return reply(200, { updateTime: "T" + (clock - 1) });
    },
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { L: sandbox.LorpSync, S: sandbox.LorpSync.scores, entries, log, store, hooks };
}
const pat = (log) => log.filter((l) => l.method === "PATCH");
const entry = (name, colour, score, at, note) => ({ fields: Object.assign({ name: { stringValue: name }, colour: { integerValue: String(colour) }, score: { integerValue: String(score) }, at: { integerValue: String(at) } }, note ? { note: { stringValue: note } } : {}), updateTime: "T0" });

(async () => {
  // ---- the player id: random, 32 hex, kept
  let t = load();
  const id = t.S.playerId();
  assert.ok(/^[a-f0-9]{32}$/.test(id)); assert.strictEqual(t.S.playerId(), id); assert.strictEqual(t.store["lorpcade:player"], id);
  assert.notStrictEqual(load().S.playerId(), id, "each device makes its own");

  // ---- high board: create, then only a better score replaces it
  t = load({ profile: { multiplayer_name: "ACE", mech_colour: 9, updated_at: 1 } });
  let r = await t.S.submit("my_game", "canyon-hard", "high", 500, { note: "ship: Bolt!!" });
  assert.deepStrictEqual([r.outcome, r.score], ["saved", 500]);
  const e = t.entries.get("my_game/canyon-hard.high").get(t.S.playerId());
  assert.deepStrictEqual([e.fields.name.stringValue, e.fields.colour.integerValue, e.fields.score.integerValue, e.fields.note.stringValue], ["ACE", "9", "500", "ship: Bolt"], "name and colour come from the profile, the note is cleaned");
  assert.ok(Math.abs(Number(e.fields.at.integerValue) - Date.now()) < 5000);
  assert.ok(t.log.find((l) => l.method === "PATCH").query.get("currentDocument.exists") === "false", "first write only creates");
  t.log.length = 0;
  r = await t.S.submit("my_game", "canyon-hard", "high", 400);
  assert.deepStrictEqual([r.outcome, r.best], ["not-better", 500]); assert.strictEqual(pat(t.log).length, 0, "a worse score writes nothing");
  r = await t.S.submit("my_game", "canyon-hard", "high", 500);
  assert.strictEqual(r.outcome, "not-better", "an equal score is not better");
  r = await t.S.submit("my_game", "canyon-hard", "high", 900);
  assert.strictEqual(r.outcome, "saved");
  assert.ok(/^T/.test(pat(t.log).pop().query.get("currentDocument.updateTime")), "an update carries the version it read");
  assert.strictEqual(t.entries.get("my_game/canyon-hard.high").get(t.S.playerId()).fields.note, undefined, "a submit without a note drops the old note");

  // ---- low board (times): smaller is better; the two directions are separate boards
  r = await t.S.submit("my_game", "race", "low", 61000);
  assert.strictEqual(r.outcome, "saved");
  assert.strictEqual((await t.S.submit("my_game", "race", "low", 70000)).outcome, "not-better");
  assert.strictEqual((await t.S.submit("my_game", "race", "low", 59999)).outcome, "saved");
  assert.strictEqual((await t.S.submit("my_game", "race", "high", 5)).outcome, "saved", "race.high is another board than race.low");

  // ---- a lost race (another tab wrote in between) is looked at again
  t = load();
  await t.S.submit("g", "b", "high", 10);
  t.hooks.beforePatch = (list, pid) => { list.get(pid).updateTime = "T-other"; list.get(pid).fields.score = { integerValue: "15" }; };
  r = await t.S.submit("g", "b", "high", 20);
  assert.strictEqual(r.outcome, "saved"); assert.strictEqual(t.entries.get("g/b.high").get(t.S.playerId()).fields.score.integerValue, "20");
  t.hooks.beforePatch = (list, pid) => { list.get(pid).updateTime = "T-other2"; list.get(pid).fields.score = { integerValue: "99" }; };
  assert.strictEqual((await t.S.submit("g", "b", "high", 30)).outcome, "not-better", "the other write was better: nothing to do");

  // ---- refusals and non-attempts
  t = load({ cap: 1000 });
  assert.strictEqual((await t.S.submit("g", "b", "high", 1001)).outcome, "rejected", "above the owner's cap");
  assert.strictEqual((await t.S.submit("g", "b", "high", 1000)).outcome, "saved");
  t = load();
  for (const [args, why] of [[["Bad Game", "b", "high", 5], /game/], [["g", "Bad", "high", 5], /board/], [["g", "b", "up", 5], /dir/], [["g", "b", "high", 0], /whole/], [["g", "b", "high", 1.5], /whole/], [["g", "b", "high", NaN], /whole/], [["g", "b", "high", 2 ** 53], /whole/]]) {
    const x = await t.S.submit(...args); assert.strictEqual(x.outcome, "invalid", JSON.stringify(args)); assert.ok(why.test(x.why), x.why);
  }
  assert.strictEqual(t.log.length, 0, "invalid calls never touch the network");
  t = load({ share: "0" });
  assert.strictEqual((await t.S.submit("g", "b", "high", 5)).outcome, "off"); assert.strictEqual(t.log.length, 0);
  assert.strictEqual(t.S.sharing(), false); assert.strictEqual(t.S.setSharing(true), true); assert.strictEqual((await t.S.submit("g", "b", "high", 5)).outcome, "saved");
  assert.strictEqual((await load({ failNetwork: true, onLine: false }).S.submit("g", "b", "high", 5)).outcome, "offline");
  assert.strictEqual((await load({ failNetwork: true }).S.submit("g", "b", "high", 5)).outcome, "error");

  // ---- reading a board
  t = load();
  const pid = t.S.playerId();
  t.entries.set("g/b.high", new Map([[hex("a"), entry("ANNA", 3, 300, 1000)], [hex("b"), entry("BOB", 4, 900, 2000, "HARD")], [hex("c"), entry("CY", 5, 300, 500)], [hex("d"), entry("bad name!!", 1, 50, 1)],
    [hex("e"), entry("DEE", 70, 49, 1)], [hex("f"), entry("EVE", 1, 0, 1)], ["not-hex", entry("X", 1, 47, 1)], [pid, entry("ME", 7, 100, 3000)]]));
  let rows = await t.S.top("g", "b", "high", 10);
  assert.deepStrictEqual(rows.map((x) => x.name), ["BOB", "CY", "ANNA", "ME"], "best first, equal scores earlier first, invalid entries dropped");
  assert.deepStrictEqual(rows.map((x) => x.mine), [false, false, false, true]);
  assert.deepStrictEqual([rows[0].score, rows[0].colour, rows[0].note, rows[0].at], [900, 4, "HARD", 2000]);
  assert.strictEqual((await t.S.top("g", "b", "high", 2)).length, 2);
  await t.S.top("g", "b", "high", 5000); assert.strictEqual(t.log.pop().body.structuredQuery.limit, 100, "limit is clamped to what the rules allow");
  await t.S.top("g", "b", "high"); assert.strictEqual(t.log.pop().body.structuredQuery.limit, 10, "default 10");
  t.entries.set("g/t.low", new Map([[hex("a"), entry("ANNA", 3, 61000, 1)], [hex("b"), entry("BOB", 4, 59000, 2)]]));
  assert.deepStrictEqual((await t.S.top("g", "t", "low", 10)).map((x) => x.name), ["BOB", "ANNA"], "a time board lists the smallest first");
  assert.strictEqual((await t.S.top("g", "empty", "high", 10)).length, 0);
  assert.strictEqual((await t.S.top("g", "BAD", "high", 10)).length, 0);
  assert.strictEqual((await load({ failNetwork: true }).S.top("g", "b", "high", 10)).length, 0);
  const mine = await t.S.mine("g", "b", "high");
  assert.deepStrictEqual([mine.name, mine.score, mine.mine], ["ME", 100, true]);
  assert.strictEqual(await t.S.mine("g", "nothing", "high"), null);

  // ---- the overall high score board ("hiscore"): remembers what the board holds, so repeated calls cost nothing
  t = load({ profile: { multiplayer_name: "ACE", mech_colour: 9, updated_at: 1 } });
  assert.strictEqual((await t.S.submitHiscore("g", 0)).outcome, "invalid");
  assert.strictEqual((await t.S.submitHiscore("g", -5)).outcome, "invalid");
  assert.strictEqual((await t.S.submitHiscore("g", "abc")).outcome, "invalid");
  assert.strictEqual(t.log.length, 0, "no score yet: no request");
  assert.strictEqual((await t.S.submitHiscore("g", 1234.9)).outcome, "saved");
  assert.strictEqual(t.entries.get("g/hiscore.high").get(t.S.playerId()).fields.score.integerValue, "1234", "floored to a whole number");
  t.log.length = 0;
  assert.strictEqual((await t.S.submitHiscore("g", 1234)).outcome, "not-better");
  assert.strictEqual((await t.S.submitHiscore("g", 900)).outcome, "not-better");
  assert.strictEqual(t.log.length, 0, "a score the board already holds costs no request");
  assert.strictEqual((await t.S.submitHiscore("g", 2000)).outcome, "saved"); assert.strictEqual(t.log.filter((l) => l.method === "PATCH").length, 1);
  assert.deepStrictEqual(JSON.parse(t.store["lorpcade:score-sent"]), { g: 2000 });
  // several callers at once (page load + pageshow + focus) share one request
  t = load();
  const burst = await Promise.all([t.S.submitHiscore("g", 300), t.S.submitHiscore("g", 300), t.S.submitHiscore("g", 250)]);
  assert.deepStrictEqual(burst.map((x) => x.outcome), ["saved", "saved", "saved"]);
  assert.strictEqual(t.log.filter((l) => l.method === "GET").length, 1); assert.strictEqual(t.log.filter((l) => l.method === "PATCH").length, 1);
  const higher = await Promise.all([t.S.submitHiscore("g", 400), t.S.submitHiscore("g", 500)]);
  assert.strictEqual(higher[1].outcome, "saved"); assert.strictEqual(t.entries.get("g/hiscore.high").get(t.S.playerId()).fields.score.integerValue, "500", "a higher score while one is in flight still gets its own write");
  // sharing off: nothing is sent and nothing is remembered, so turning it on later sends it
  t = load({ share: "0" });
  assert.strictEqual((await t.S.submitHiscore("g", 50)).outcome, "off"); assert.ok(!("lorpcade:score-sent" in t.store));
  t.S.setSharing(true); assert.strictEqual((await t.S.submitHiscore("g", 50)).outcome, "saved");
  // the board holds a better one from before (cleared storage, say): remember that instead
  t = load(); t.entries.set("g/hiscore.high", new Map());
  await t.S.submitHiscore("g", 70);
  t.store["lorpcade:score-sent"] = "{}";
  t.entries.get("g/hiscore.high").get(t.S.playerId()).fields.score = { integerValue: "500" };
  assert.deepStrictEqual([(await t.S.submitHiscore("g", 80)).outcome], ["not-better"]);
  assert.deepStrictEqual(JSON.parse(t.store["lorpcade:score-sent"]), { g: 500 });

  // the per-device keys (they have no "<slug>:" part, so parseKey never takes them for a game's save)
  t = load();
  t.S.playerId(); t.S.setSharing(false);
  assert.deepStrictEqual(Object.keys(t.store).sort(), ["lorpcade:player", "lorpcade:score-sharing"]);

  console.log("scores.test.js: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
