const assert = require("assert"), fs = require("fs"), path = require("path");
const app = require("../webui/studio-app.js");
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const html = read("webui/index.html"), js = read("webui/studio-app.js"), rust = read("desktop/src/main.rs");

assert.strictEqual(app.inApp, false, "a browser gets no app features");
for (const [, id] of js.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(html.includes(`id="${id}"`), `#${id} is not in index.html`);

// What would be lost
assert.deepStrictEqual(app.whatIsBusy(), { unsaved_files: 0, unsaved_images: 0, running: [] });
const isUnsaved = im => im.type === "temp";
const gallery = [{ type: "temp", at: 200 }, { type: "temp", at: 50 }, { type: "output", at: 300 }];
assert.deepStrictEqual(app.whatIsBusy({ files: 2, gallery, isUnsaved, since: 100, tasks: { images: { active: true }, models: { done: true } } }),
  { unsaved_files: 2, unsaved_images: 1, running: ["Images"] });
for (const key of Object.keys(app.whatIsBusy())) assert.ok(new RegExp(`\\b${key}:`).test(rust), `the app doesn't read ${key}`);

// The page may call exactly what it uses, and the version is the same everywhere
const allowed = JSON.parse(read("desktop/capabilities/studio.json")).permissions.map(p => p.replace(/^allow-/, "").replace(/-/g, "_"));
assert.deepStrictEqual([...new Set([...js.matchAll(/invoke\("(\w+)"\)/g)].map(m => m[1]))].sort(), allowed.sort());
const version = read("desktop/Cargo.toml").match(/^version = "([\d.]+)"/m)[1];
assert.ok(read("desktop/Cargo.lock").includes(`name = "sl-multitasker"\nversion = "${version}"`), "run cargo build in desktop/ to update Cargo.lock");

// The published program, once there is one. The app only installs what matches this file.
const release = path.join(__dirname, "../desktop/release.json");
if (fs.existsSync(release)) {
  const r = JSON.parse(fs.readFileSync(release, "utf8"));
  assert.match(r.version, /^\d+\.\d+\.\d+$/);
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
  assert.ok(r.url.startsWith(`https://github.com/cortinovisleonardo-del/local-ai-studio-stack/releases/download/app-v${r.version}/`), r.url);
}
console.log("app ok");
