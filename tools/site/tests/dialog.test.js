// node tools/site/tests/dialog.test.js : the sync dialog (and the home page's dialogs) stay inside what is visible and scroll.
// Phones: vh is the tall viewport (browser bars hidden), so a dialog sized in vh was taller than the screen, and since a modal dialog is
// fixed it could not be scrolled into view: the top and bottom were cut off.
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const dir = __dirname + "/..";
const src = fs.readFileSync(dir + "/lorpcade-sync.js", "utf8");
const page = fs.readFileSync(dir + "/index.template.html", "utf8");

// 1. nothing is sized with plain vh any more, and the dialogs scroll without dragging the page along
for (const [name, text] of [["lorpcade-sync.js", src], ["index.template.html", page]]) {
  assert.ok(!/max-height:\s*92vh/.test(text), name + ": a dialog is still sized in 92vh");
  assert.ok(/max-height:\s*calc\(100dvh - 16px\)/.test(text), name + ": dialogs must use dvh (with the vh line before it as the fallback)");
  assert.ok(/overscroll-behavior:\s*contain/.test(text), name + ": a dialog must not chain its scrolling to the page");
}

// 2. the real dialog code, on a fake page: it is fitted to the visible area now and whenever that changes (keyboard, rotation)
function fakeEl(tag) {
  const el = { tag, style: {}, children: [], attrs: {}, listeners: {}, innerHTML: "", className: "", open: false,
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; }, remove() { this.removed = true; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, querySelector() { return null; },
    showModal() { this.open = true; }, close() { this.open = false; (this.listeners.close || []).forEach((f) => f()); } };
  return el;
}
const vvL = []; const winL = {};
const visual = { height: 360, addEventListener(t, f) { vvL.push([t, f]); }, removeEventListener(t, f) { const i = vvL.findIndex((x) => x[0] === t && x[1] === f); if (i >= 0) vvL.splice(i, 1); } };
let dlg = null; const store = {};
class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
const sandbox = {
  console, setTimeout, clearTimeout, URL, Date, JSON, Promise, Math, Number, String, Array, Object, RegExp, isNaN, Set, Uint8Array, AbortController,
  atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
  document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {}, getElementById: () => null,
    createElement: (t) => { const e = fakeEl(t); if (t === "dialog") dlg = e; return e; }, head: fakeEl("head"), body: fakeEl("body") },
  location: { href: "https://x.test/lock_on/" },
  Storage, localStorage: new Storage(),
  addEventListener(t, f) { (winL[t] = winL[t] || []).push(f); }, removeEventListener(t, f) { winL[t] = (winL[t] || []).filter((x) => x !== f); },
  dispatchEvent() {}, CustomEvent: function () {}, innerHeight: 800, visualViewport: visual,
  fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
};
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox); vm.runInContext(src, sandbox);

sandbox.LorpSync.openDialog({});
assert.ok(dlg && dlg.open, "the dialog opened");
assert.strictEqual(dlg.style.maxHeight, "344px", "a phone held sideways (360 px visible): never taller than what can be seen");
assert.strictEqual(dlg.style.margin, "8px auto auto", "...and pinned to the top, so the title and the first buttons are never cut off");
vvL.filter((x) => x[0] === "resize").forEach((x) => { visual.height = 150; x[1](); });
assert.strictEqual(dlg.style.maxHeight, "134px", "the on-screen keyboard shrinks the visible area: the dialog follows");
visual.height = 900; vvL.filter((x) => x[0] === "resize").forEach((x) => x[1]());
assert.strictEqual(dlg.style.margin, "", "a tall screen: centred again");
assert.strictEqual(dlg.style.maxHeight, "884px");
dlg.close();
assert.strictEqual(vvL.length, 0, "no visualViewport listener is left behind");
assert.strictEqual((winL.resize || []).length, 0, "no window resize listener is left behind");
assert.ok(dlg.removed, "the dialog is removed");
console.log("dialog tests passed");
