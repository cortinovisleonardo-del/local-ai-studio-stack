const assert = require("assert"), fs = require("fs"), path = require("path");
const guide = require("../webui/studio-guide.js"), changelog = require("../webui/studio-changelog.js");
const html = fs.readFileSync(path.join(__dirname, "../webui/index.html"), "utf8");

// Every release: the changelog is valid and its top entry is the version the app reports.
assert.deepStrictEqual(guide.validateChangelog(changelog), []);
const uiVersion = html.match(/name="sl-ui-version" content="([^"]+)"/)[1];
assert.strictEqual(changelog[0].version, uiVersion, "add an entry for this version at the top of webui/studio-changelog.js");
assert.ok(html.includes(`studio-styles.css?v=${uiVersion}"`), "give studio-styles.css the same ?v= as sl-ui-version");

// Everything the guide points at exists in the page.
const targets = [...changelog.flatMap(r => r.items.map(i => i.at).filter(Boolean)), ...guide.TOUR.flatMap(s => s.at || [])];
for (const at of targets) {
  assert.ok(at[0] === "#" ? html.includes(`id="${at.slice(1)}"`) : html.includes(`class="${at.slice(1)}"`), `${at} is not in index.html`);
}
for (const v of guide.VIEWS) assert.ok(guide.TOUR.some(s => s.view === v), `the tour skips ${v}`);

// Versions
assert.ok(guide.compareVersions("2026-12-29.10", "2026-12-29.9") > 0);
assert.ok(guide.compareVersions("2027-01-01.1", "2026-12-31.12") > 0);
assert.strictEqual(guide.compareVersions("2026-12-29.1", "2026-12-29.1"), 0);

// What opens at the start
const item = { title: "t", text: "t", view: "chat" };
const v = n => ({ version: `2027-01-0${n}.1`, title: "r", items: [item] });
const one = [v(1)], two = [v(2), v(1)], three = [v(3), v(2), v(1)];
const st = guide.normalizeState;
assert.strictEqual(guide.decide(st({ tour: "pending", seen: v(1).version }), one), "tour", "new user");
assert.strictEqual(guide.decide(st({ tour: "done", seen: "" }), one), "news", "user from before the guide existed");
assert.strictEqual(guide.unseen(st({ seen: "" }), three).length, 1);
assert.strictEqual(guide.decide(st({ seen: v(1).version }), one), "", "nothing new");
assert.strictEqual(guide.decide(st({ seen: v(1).version }), two), "news", "after an update");
assert.strictEqual(guide.unseen(st({ seen: v(1).version }), three).length, 2, "skipped updates are all listed");

// Off until the next update, for the guide and for the tour
for (const tour of ["done", "pending"]) {
  const off = guide.setMode(st({ tour, seen: "" }), "next", v(1).version);
  assert.strictEqual(guide.decide(off, one), "");
  assert.strictEqual(guide.decide(off, two), tour === "pending" ? "tour" : "news");
  assert.strictEqual(guide.wake(off, v(2).version).mode, "on");
}
// Off stays off, and turning it on again brings back what was missed
const never = guide.setMode(st({ seen: v(1).version }), "off", v(1).version);
assert.strictEqual(guide.decide(never, three), "");
assert.strictEqual(guide.unseen(guide.setMode(never, "on", v(3).version), three).length, 2);

// Damaged storage falls back to safe values
assert.deepStrictEqual(st(null), { mode: "on", until: "", seen: "", tour: "done" });
assert.strictEqual(st({ mode: "x", tour: 3 }).mode, "on");
assert.ok(guide.validateChangelog([v(1), v(2)]).length, "wrong order is reported");
assert.ok(guide.validateChangelog([{ ...v(1), items: [{ ...item, view: "nope" }] }]).length);
console.log("guide ok");
