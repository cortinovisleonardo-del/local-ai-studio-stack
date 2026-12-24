const assert = require("assert");
const qol = require("../webui/studio-qol.js");

// normalizePrefs & STYLES registry (12 shells: 9 dark + 3 light)
assert.deepStrictEqual(qol.normalizePrefs({}), qol.DEFAULT_PREFS);
assert.strictEqual(qol.STYLES.length, 12);
assert.strictEqual(new Set(qol.STYLES.map(s => s.id)).size, 12);
assert.strictEqual(qol.STYLES.filter(s => s.tone === "dark").length, 9);
assert.strictEqual(qol.STYLES.filter(s => s.tone === "light").length, 3);
for (const s of qol.STYLES) {
  assert.ok(s.id && s.name && s.inspo && s.swatches?.bg && s.swatches?.accent, `missing metadata on style ${s.id}`);
}
assert.strictEqual(qol.normalizePrefs({ style: "phantom" }).style, "phantom");
assert.strictEqual(qol.normalizePrefs({ style: "yorha", accent: "violet", accentOverride: true }).accentOverride, true);
assert.strictEqual(qol.normalizePrefs({ style: "yorha", accent: "violet", accentOverride: true }).style, "yorha");
assert.strictEqual(qol.normalizePrefs({ style: "yorha" }).accentOverride, false);
assert.strictEqual(qol.normalizePrefs({ style: "nonexistent-shell" }).style, "studio");
assert.strictEqual(qol.normalizePrefs({ accent: "violet", density: "compact", idleUnloadMin: 15, notifySound: true }).accent, "violet");
assert.strictEqual(qol.normalizePrefs({ accent: "neon-pink", idleUnloadMin: 999 }).accent, "mint");
assert.strictEqual(qol.normalizePrefs({ idleUnloadMin: 999 }).idleUnloadMin, 0);

// rankCommands matches style inspiration keywords
const styleCmds = qol.STYLES.map(st => ({ title: `Style: ${st.name}`, subtitle: st.inspo, category: "Style", keywords: st.keywords }));
assert.strictEqual(qol.rankCommands(styleCmds, "nier")[0].title, "Style: YoRHa Archive");
assert.strictEqual(qol.rankCommands(styleCmds, "bioshock")[0].title, "Style: Rapture Deco");
assert.strictEqual(qol.rankCommands(styleCmds, "persona")[0].title, "Style: Phantom Zine");
assert.strictEqual(qol.rankCommands(styleCmds, "spider-verse")[0].title, "Style: Shōnen Panel");

// rankCommands
const ranked = qol.rankCommands([
  { title: "Go to Images", category: "Navigate", subtitle: "ComfyUI studio" },
  { title: "Free VRAM now", category: "Action", subtitle: "Unload LLM" },
  { title: "Compare images (A/B)", category: "Images", subtitle: "Wipe slider" },
], "vram");
assert.strictEqual(ranked.length, 1);
assert.strictEqual(ranked[0].title, "Free VRAM now");
assert.strictEqual(qol.rankCommands([{ title: "Compare images" }, { title: "Images" }], "images")[0].title, "Images");

// templates
const t1 = qol.upsertTemplate([], { title: "Test", target: "images", text: "1girl, smile", negative: "blurry" });
assert.strictEqual(t1.length, 1);
assert.strictEqual(t1[0].target, "images");
const t2 = qol.upsertTemplate(t1, { id: t1[0].id, title: "Updated", target: "coding", text: "fix bugs" });
assert.strictEqual(t2.length, 1);
assert.strictEqual(t2[0].title, "Updated");
assert.strictEqual(qol.validateTemplate({ title: "", text: "abc" }), null);

// workflow bundle validation
const bundle = qol.buildWorkflowBundle({ settings: { steps: 28 }, presets: [{ name: "A", json: "{}" }], workflow: { "1": { class_type: "KSampler", inputs: {} } } });
assert.strictEqual(qol.validateWorkflowBundle(bundle).ok, true);
assert.strictEqual(qol.validateWorkflowBundle(bundle).kind, "bundle");
assert.strictEqual(qol.validateWorkflowBundle({ "3": { class_type: "KSampler", inputs: {} } }).kind, "api-workflow");
assert.strictEqual(qol.validateWorkflowBundle({ hello: "world" }).ok, false);

// character pack validation
const pack = qol.buildCharacterPack([{ id: "default", name: "Default" }, { id: "c1", name: "Alice" }], []);
assert.strictEqual(pack.personas.length, 1);
assert.strictEqual(qol.validateCharacterPack(pack).ok, true);
assert.strictEqual(qol.validateCharacterPack({ nope: true }).ok, false);

// filterGallery
const sample = [
  { filename: "a.png", prompt: "castle sunset", width: 1216, height: 832, family: "illustrious", favorite: true, at: 10 },
  { filename: "b.png", prompt: "forest cabin", width: 832, height: 1216, family: "flux", favorite: false, at: 20 },
  { filename: "c.png", prompt: "square icon", width: 1024, height: 1024, family: "sdxl", favorite: false, at: 30 },
];
assert.strictEqual(qol.filterGallery(sample, { favoritesOnly: true }).length, 1);
assert.strictEqual(qol.filterGallery(sample, { orientation: "landscape" })[0].item.filename, "a.png");
assert.strictEqual(qol.filterGallery(sample, { orientation: "portrait" })[0].item.filename, "b.png");
assert.strictEqual(qol.filterGallery(sample, { orientation: "square" })[0].item.filename, "c.png");
assert.strictEqual(qol.filterGallery(sample, { query: "cabin", family: "flux" }).length, 1);
assert.strictEqual(qol.filterGallery(sample, { sort: "favorites" })[0].item.filename, "a.png");

// buildPromptEnhanceMessages
const msgs = qol.buildPromptEnhanceMessages("cat on roof", { label: "Illustrious XL", promptStyle: "tags", qualityTags: ["masterpiece", "best quality"] });
assert.strictEqual(msgs.length, 2);
assert.ok(msgs[0].content.includes("Illustrious XL"));
assert.ok(msgs[0].content.includes("masterpiece"));
assert.strictEqual(msgs[1].content, "cat on roof");

// SVG helpers
assert.ok(qol.logoSvg().includes("<svg"));
assert.ok(qol.emptyStateSvg("images").includes("<svg"));

console.log("qol.test.js: all checks passed");
