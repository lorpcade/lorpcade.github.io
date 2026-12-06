// node tools/site/tests/code.test.js : typing a sync code. The dashes go in by themselves (XXXX-XXXX-XXXX), a pasted code works with or
// without dashes, backspace is never trapped by a dash, and Enter links.
const fs = require("fs"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(__dirname + "/../lorpcade-sync.js", "utf8");

function fakeEl(tag) {
  return { tag, style: {}, children: [], attrs: {}, listeners: {}, innerHTML: "", className: "", open: false,
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; }, remove() {},
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    querySelector(sel) { return sel === '[data-act="link"]' ? this.linkButton || null : null; },
    showModal() { this.open = true; }, close() { this.open = false; } };
}
let dlg = null; const store = {};
class Storage { setItem(k, v) { store[k] = String(v); } removeItem(k) { delete store[k]; } getItem(k) { return k in store ? store[k] : null; } }
const sandbox = {
  console, setTimeout, clearTimeout, URL, Date, JSON, Promise, Math, Number, String, Array, Object, RegExp, isNaN, Set, Uint8Array, AbortController,
  atob: (s) => Buffer.from(s, "base64").toString("binary"), performance: { now: () => Date.now() },
  document: { currentScript: { src: "https://x.test/arcade-assets/lorpcade-sync.js" }, addEventListener() {}, getElementById: () => null,
    createElement: (t) => { const e = fakeEl(t); if (t === "dialog") dlg = e; return e; }, head: fakeEl("head"), body: fakeEl("body") },
  location: { href: "https://x.test/lock_on/" }, Storage, localStorage: new Storage(),
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, CustomEvent: function () {}, innerHeight: 800, visualViewport: null,
  fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
};
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox); vm.runInContext(src, sandbox);
const L = sandbox.LorpSync;

// 1. the formatter ---------------------------------------------------------------------------------------------------------------------
const t = (raw, del, caret) => L.formatTyping(raw, del, caret);
assert.strictEqual(t("").text, "");
assert.strictEqual(t("a").text, "A", "upper case");
assert.strictEqual(t("abc").text, "ABC");
assert.strictEqual(t("abcd").text, "ABCD-", "the dash appears as soon as the group is complete");
assert.strictEqual(t("abcd-e").text, "ABCD-E");
assert.strictEqual(t("abcdefgh").text, "ABCD-EFGH-");
assert.strictEqual(t("abcdefghjklm").text, "ABCD-EFGH-JKLM", "no dash after the last group");
assert.strictEqual(t("abcdefghjklmnpq").text, "ABCD-EFGH-JKLM", "at most 12 symbols");
assert.strictEqual(t(" abcd efgh_jklm ").text, "ABCD-EFGH-JKLM", "a pasted code with spaces or other separators");
assert.strictEqual(t("ABCDEFGHJKLM").text, "ABCD-EFGH-JKLM", "a pasted code without dashes");
assert.strictEqual(t("ab!?c").text, "ABC", "anything that is not a letter or digit is dropped");
// deleting: the dash is not put back, or backspace could never get past it
assert.strictEqual(t("ABCD", true).text, "ABCD", "backspace over the dash leaves ABCD, which stays ABCD");
assert.strictEqual(t("ABC", true).text, "ABC");
// the caret stays after the same letters
assert.strictEqual(t("abcd", false, 4).caret, 5, "typing at the end: after the new dash");
assert.strictEqual(t("abcde", false, 5).caret, 6, "after ABCD-E");
assert.strictEqual(t("ABCD-EFGH", false, 2).caret, 2, "an edit in the middle keeps the caret there");
assert.strictEqual(t("AXBCD-EFGH", false, 2).text, "AXBC-DEFG-H", "an insert shifts the groups");
assert.strictEqual(t("AXBCD-EFGH", false, 2).caret, 2, "...and the caret stays after the X");
assert.strictEqual(t("ABCD-EFGH-JKLM", false, 5).caret, 5, "caret right after the dash");
assert.strictEqual(t("ABCD-EFGH-JKLM", true, 14).caret, 14);
// it is the same as what the games show: the formatted text is a valid code once complete
assert.ok(L.validCode(t("abcdefghjklm").text));
assert.ok(!L.validCode(t("abcdefghjkl0").text), "0 is not in the alphabet; Link says so");
// typing one symbol at a time reproduces the display, and deleting back never gets stuck
let shown = "", seen = [];
for (const ch of "abcdefghjklm") { const raw = shown + ch; shown = t(raw, false, raw.length).text; seen.push(shown); }
assert.deepStrictEqual(seen, ["A", "AB", "ABC", "ABCD-", "ABCD-E", "ABCD-EF", "ABCD-EFG", "ABCD-EFGH-", "ABCD-EFGH-J", "ABCD-EFGH-JK", "ABCD-EFGH-JKL", "ABCD-EFGH-JKLM"]);
for (let i = 0; i < 20 && shown; i++) { const raw = shown.slice(0, -1); const n = t(raw, true, raw.length).text; assert.ok(n.length < shown.length, "backspace made no progress at " + JSON.stringify(shown)); shown = n; }
assert.strictEqual(shown, "", "deleting everything works");

// 2. the real dialog: input and Enter events -------------------------------------------------------------------------------------------
L.openDialog({});
assert.ok(dlg && dlg.listeners.input && dlg.listeners.keydown, "the dialog listens for input and Enter");
const field = (value, caret) => ({ id: "lsync-in", value, selectionStart: caret, setSelectionRange(a) { this.caret = a; } });
const type = (el, inputType) => dlg.listeners.input.forEach((f) => f({ target: el, inputType }));
let el = field("abcd", 4); type(el, "insertText");
assert.strictEqual(el.value, "ABCD-"); assert.strictEqual(el.caret, 5);
el = field("abcdefghjklm", 12); type(el, "insertFromPaste");
assert.strictEqual(el.value, "ABCD-EFGH-JKLM");
el = field("ABCD-", 5); el.value = "ABCD"; type(el, "deleteContentBackward");
assert.strictEqual(el.value, "ABCD", "backspace over the dash is not undone");
el = { id: "something-else", value: "abcd" }; type(el, "insertText");
assert.strictEqual(el.value, "abcd", "other fields are left alone");
let clicked = 0; dlg.linkButton = { disabled: false, click() { clicked++; } };
let prevented = 0; const key = (k, id) => dlg.listeners.keydown.forEach((f) => f({ key: k, target: { id }, preventDefault() { prevented++; } }));
key("Enter", "lsync-in"); assert.strictEqual(clicked, 1); assert.strictEqual(prevented, 1);
key("Enter", "other"); key("a", "lsync-in"); assert.strictEqual(clicked, 1, "only Enter in the code field links");
dlg.linkButton.disabled = true; key("Enter", "lsync-in"); assert.strictEqual(clicked, 1, "not while a sync is running");
// 3. the home page's arrow keys must not steal the caret from the code field (they stepped to a cabinet, so a typed code could not be edited)
const home = fs.readFileSync(__dirname + "/../index.template.html", "utf8");
const arrows = /document\.addEventListener\("keydown", e => \{\n\s*const step[\s\S]*?\n  \}\);/.exec(home);
assert.ok(arrows, "the arrow-key handler is there");
assert.ok(/dialog\[open\]/.test(arrows[0]) && /INPUT\|TEXTAREA\|SELECT/.test(arrows[0]), "it stands down while any dialog is open or focus is in a text field");
console.log("code.test.js: all passed");
