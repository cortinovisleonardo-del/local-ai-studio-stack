const assert = require("assert"), fs = require("fs"), path = require("path");
const buddy = require("../webui/studio-buddy.js"), guide = require("../webui/studio-guide.js"), { fitTag, fitLimit } = require("../webui/studio-models.js");
const html = fs.readFileSync(path.join(__dirname, "../webui/index.html"), "utf8");
const GB = 2 ** 30;

const facts = (hw, more = {}) => ({ view: "chat", hw, limit: fitLimit(hw), known: Boolean(hw), models: 0, active: "", loading: false, router: true, generating: false,
  speed: 0, context: 0, comfy: null, engine: "fast", unsaved: 0, project: "", paletteKey: "Ctrl+K", buddy: true, imagePrompt: "", ...more });
const PCS = {
  nvidia: { vram: 8 * GB, ram: 15.6 * GB, gpuEngine: true },
  big: { vram: 24 * GB, ram: 64 * GB, gpuEngine: true },
  cpuBuild: { vram: 8 * GB, ram: 16 * GB, gpuEngine: false },
  noCard: { vram: 0, ram: 16 * GB, gpuEngine: false },
  small: { vram: 0, ram: 4 * GB, gpuEngine: false },
  offline: null,
};

// The size named in the text agrees with the fit tags, on both sides of the limit.
assert.strictEqual(fitLimit(PCS.nvidia).on, "gpu");
assert.strictEqual(fitTag((fitLimit(PCS.nvidia).gb - 0.01) * GB, PCS.nvidia), "FULL_GPU");
assert.notStrictEqual(fitTag((fitLimit(PCS.nvidia).gb + 0.01) * GB, PCS.nvidia), "FULL_GPU");
assert.strictEqual(fitTag((fitLimit(PCS.noCard).gb - 0.01) * GB, PCS.noCard), "CPU");
assert.strictEqual(fitTag((fitLimit(PCS.noCard).gb + 0.01) * GB, PCS.noCard), "TIGHT");
assert.strictEqual(fitLimit(null), null);

// The words fit the PC.
assert.strictEqual(buddy.pcLine(facts(PCS.nvidia)), "Your 8 GB graphics card runs model files up to about 6.6 GB at full speed. Larger ones are slower.");
assert.match(buddy.pcLine(facts(PCS.big)), /24 GB graphics card.* about 22 GB/);
assert.match(buddy.pcLine(facts(PCS.cpuBuild)), /isn't using your graphics card/);
assert.match(buddy.pcLine(facts(PCS.noCard)), /processor/);
assert.doesNotMatch(buddy.pcLine(facts(PCS.noCard)), /graphics|full speed/);
assert.match(buddy.pcLine(facts(PCS.small)), /smallest/);
assert.strictEqual(buddy.pcLine(facts(null)), "");

// Every tour text works on every PC, with and without models.
const val = (x, f) => typeof x === "function" ? x(f) : x;
for (const [name, hw] of Object.entries(PCS)) for (const more of [{}, { models: 5 }, { models: 5, active: "Qwen", comfy: true, project: "app" }, { loading: true, models: 1, comfy: false }]) {
  const f = facts(hw, more);
  for (const s of guide.TOUR) for (const t of [val(s.title, f), val(s.text, f), s.task && val(s.task, f)?.text]) {
    assert.ok(t == null || (typeof t === "string" && t.length > 5 && !/undefined|NaN|null|Infinity/.test(t)), `${name}: ${t}`);
  }
}
const models = guide.TOUR.find(s => s.view === "models");
assert.strictEqual(models.title(facts(PCS.nvidia)), "First, get a model");
assert.match(models.text(facts(PCS.nvidia, { models: 5 })), /^You already have 5 models\. Your 8 GB/);

// Tips: well formed, and the fields they wait for exist.
assert.strictEqual(new Set(buddy.TIPS.map(t => t.id)).size, buddy.TIPS.length);
for (const t of buddy.TIPS) {
  assert.ok(t.id && t.text && t.when, t.id);
  if (t.view) assert.ok(guide.VIEWS.includes(t.view), t.id);
  for (const m of t.on || []) {
    const [kind, arg] = m.split(":");
    if (kind === "focus") assert.ok(html.includes(`id="${arg}"`), `${t.id}: #${arg} is not in index.html`);
    else if (kind === "view") assert.ok(guide.VIEWS.includes(arg), t.id);
    else assert.ok(["start", "reply", "image", "download", "context"].includes(kind), `${t.id}: ${m}`);
  }
}

const tip = (m, f, seen) => buddy.tipFor(m, f, seen)?.id;
assert.strictEqual(tip("focus:prompt", facts(PCS.nvidia)), "no-model");
assert.strictEqual(tip("focus:prompt", facts(null)), undefined, "no claim before the app has looked");
assert.strictEqual(tip("focus:prompt", facts(PCS.nvidia, { models: 2 })), "load-model");
assert.strictEqual(tip("focus:prompt", facts(PCS.nvidia, { models: 2, active: "Qwen" })), undefined);
assert.strictEqual(tip("focus:prompt", facts(PCS.nvidia), ["no-model"]), "no-model", "important ones come back");
assert.strictEqual(tip("reply", facts(PCS.nvidia, { speed: 3 })), "slow-reply");
assert.strictEqual(tip("reply", facts(PCS.nvidia, { speed: 30 })), "try-again");
assert.strictEqual(tip("reply", facts(PCS.nvidia, { speed: 30 }), ["try-again"]), undefined, "others show once");
assert.strictEqual(tip("focus:cm-negative", facts(PCS.nvidia, { view: "images", engine: "turbo" })), "negative-turbo");
assert.strictEqual(tip("view:usage", facts(PCS.noCard, { view: "usage" })), "usage-ram");

// Clicking goes through this tab's tips and the general ones, then starts again.
for (const view of guide.VIEWS) {
  const f = facts(PCS.nvidia, { view, models: 1 }), ids = [];
  for (let id = ""; !ids.includes(id = buddy.nextTip(f, id).id);) ids.push(id);
  assert.ok(ids.length >= 4 && ids.every(id => [undefined, view].includes(buddy.TIPS.find(t => t.id === id).view)), view);
}
console.log("buddy ok");
