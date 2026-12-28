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
assert.strictEqual(qol.normalizePrefs({ accent: "neon-pink", idleUnloadMin: 999 }).accent, "tabs");
// "mint" was the untouched default before accentV 2; a deliberate mint is kept
assert.strictEqual(qol.normalizePrefs({ accent: "mint" }).accent, "tabs");
assert.strictEqual(qol.normalizePrefs({ accent: "mint", accentV: 2 }).accent, "mint");
assert.strictEqual(qol.normalizePrefs({ style: "yorha", accent: "mint", accentOverride: true }).accent, "mint");
assert.strictEqual(qol.normalizePrefs(qol.normalizePrefs({ accent: "mint", accentV: 2 })).accent, "mint");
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

// vramHandoff normalization
assert.strictEqual(qol.DEFAULT_PREFS.vramHandoff, "ask");
assert.strictEqual(qol.normalizePrefs({ vramHandoff: "auto" }).vramHandoff, "auto");
assert.strictEqual(qol.normalizePrefs({ vramHandoff: "off" }).vramHandoff, "off");
assert.strictEqual(qol.normalizePrefs({ vramHandoff: "bogus" }).vramHandoff, "ask");

// workspace snapshot allow-list & secret deny-list
const snap = qol.buildWorkspaceSnapshot({
  sl_multitasker_chats: JSON.stringify([{ id: "c1", title: "Hello" }]),
  sl_multitasker_personas: JSON.stringify([{ id: "p1", name: "Nova" }]),
  sl_multitasker_templates_v1: JSON.stringify([{ id: "t1", title: "T", target: "chat", text: "hi" }]),
  sl_multitasker_api_key: "SHOULD_NOT_EXPORT",
  other_key: "ignore-me",
});
assert.strictEqual(snap.format, "sl-multitasker-snapshot");
assert.strictEqual(Object.keys(snap.entries).length, 3);
assert.strictEqual(snap.entries.sl_multitasker_api_key, undefined);
const val = qol.validateWorkspaceSnapshot(snap);
assert.strictEqual(val.ok, true);
assert.strictEqual(val.counts.chats, 1);
assert.strictEqual(val.counts.personas, 1);
assert.strictEqual(val.counts.templates, 1);
assert.strictEqual(qol.validateWorkspaceSnapshot({ nope: true }).ok, false);
assert.strictEqual(qol.validateWorkspaceSnapshot({ format: "sl-multitasker-snapshot", entries: { unrelated: "x" } }).ok, false);

// sanitizeAuthError replaces legacy API key copy with Sign in guidance
assert.strictEqual(
  qol.sanitizeAuthError("Access denied (401). Add an API key in Models -> Sources & Folders if this model requires login.", "civitai"),
  "Access denied (401). Sign in to Civitai to download this model."
);
assert.strictEqual(
  qol.sanitizeAuthError("Access denied (403). Add an API key in Models -> Sources & Folders.", "hf"),
  "Access denied (403). Sign in to Hugging Face to download this model."
);
assert.strictEqual(qol.sanitizeAuthError("Network timeout", "civitai"), "Network timeout");

// Phase 2: filterGallery albumId support
const albMap = { "a.png": ["alb1"], "c.png": ["alb1", "alb2"] };
assert.strictEqual(qol.filterGallery(sample, { albumId: "alb1", albumMap: albMap }).length, 2);
assert.strictEqual(qol.filterGallery(sample, { albumId: "alb2", albumMap: albMap })[0].item.filename, "c.png");
assert.strictEqual(qol.filterGallery(sample, { albumId: "all", albumMap: albMap }).length, 3);

// Phase 2: togglePromptTrigger & hasPromptTrigger
assert.strictEqual(qol.togglePromptTrigger("1girl, smiling", "cinematic light"), "1girl, smiling, cinematic light");
assert.strictEqual(qol.togglePromptTrigger("1girl, Cinematic Light, smile", "cinematic light"), "1girl, smile");
assert.strictEqual(qol.hasPromptTrigger("1girl, cinematic light, smile", "Cinematic Light"), true);
assert.strictEqual(qol.hasPromptTrigger("1girl, smile", "cinematic light"), false);

// Phase 2: diffGenerationParams
const d = qol.diffGenerationParams(
  { model: "a.safetensors", width: 832, height: 1216, seed: 101, steps: 24, cfg: 6, prompt: "1girl, rain, neon" },
  { model: "a.safetensors", width: 832, height: 1216, seed: 202, steps: 24, cfg: 7.5, prompt: "1girl, neon, rim lighting" }
);
assert.strictEqual(d.hasChanges, true);
assert.strictEqual(d.params.find(p => p.key === "seed").changed, true);
assert.strictEqual(d.params.find(p => p.key === "cfg").changed, true);
assert.strictEqual(d.params.find(p => p.key === "model").changed, false);
assert.deepStrictEqual(d.tagsAdded, ["rim lighting"]);
assert.deepStrictEqual(d.tagsRemoved, ["rain"]);

// Phase 2: findChatSearchMatch returns exact message index and snippet
const chatObj = { title: "Weekend plans", messages: [{ role: "user", content: "Let's visit Tokyo next autumn." }, { role: "assistant", content: "Great idea! Shibuya and Kyoto are wonderful." }] };
assert.strictEqual(qol.findChatSearchMatch(chatObj, "weekend").msgIdx, -1);
const hitMsg = qol.findChatSearchMatch(chatObj, "kyoto");
assert.strictEqual(hitMsg.hit, true);
assert.strictEqual(hitMsg.msgIdx, 1);
assert.ok(hitMsg.snippet.includes("Kyoto"));
assert.strictEqual(qol.findChatSearchMatch(chatObj, "antarctica").hit, false);

// Phase 3: normalizeChord, normalizeKeymap, detectKeymapConflict
assert.strictEqual(qol.normalizeChord("ctrl+shift+f"), "Ctrl+Shift+F");
assert.strictEqual(qol.normalizeChord({ key: "k", ctrlKey: true }), "Ctrl+K");
assert.strictEqual(qol.normalizeChord({ key: "?", shiftKey: true }), "?");
assert.strictEqual(qol.normalizeChord("Control"), "");
assert.strictEqual(qol.normalizeChord({ key: "Control", ctrlKey: true }), "");
const km = qol.normalizeKeymap({ palette: "ctrl+alt+k", bogus: "Ctrl+9" });
assert.strictEqual(km.palette, "Ctrl+Alt+K");
assert.strictEqual(km.undo, "Ctrl+Z");
assert.strictEqual(qol.detectKeymapConflict(km, "arena", "Ctrl+Shift+F"), "codeSearch");
assert.strictEqual(qol.detectKeymapConflict(km, "codeSearch", "Ctrl+Shift+F"), "");
assert.strictEqual(qol.detectKeymapConflict(km, "arena", "Ctrl+Alt+P"), "");

// Phase 3: parseXYAxisValues & expandXYGrid
assert.deepStrictEqual(qol.parseXYAxisValues("cfg", "4, 6.5, 4, bad, 8"), [4, 6.5, 8]);
assert.deepStrictEqual(qol.parseXYAxisValues("steps", "16.4, 24.9"), [16, 25]);
assert.deepStrictEqual(qol.parseXYAxisValues("sampler", "euler, dpmpp_2m, euler"), ["euler", "dpmpp_2m"]);
const grid = qol.expandXYGrid("cfg", "5, 7", "steps", "18, 24, 30");
assert.strictEqual(grid.total, 6);
assert.deepStrictEqual(grid.xValues, [5, 7]);
assert.deepStrictEqual(grid.yValues, [18, 24, 30]);
assert.deepStrictEqual(grid.cells[0].overrides, { cfg: 5, steps: 18 });
assert.deepStrictEqual(grid.cells[5].overrides, { cfg: 7, steps: 30 });

// Shutdown summary & outcome formatting
const GB = 2 ** 30;
const sumActive = qol.buildShutdownSummary({
  activeModel: "models/Qwen2.5-14B-Instruct.gguf",
  gpuUsedBytes: 12 * GB,
  gpuTotalBytes: 16 * GB,
  comfyRunning: true,
  comfyStartedBySL: true,
  comfyPort: 8188,
  comfyQueue: 2,
  activeDownloads: 1,
  codingRunningJobs: 2,
  activeSlotActive: true,
  activeSlotModel: "Qwen2.5-14B-Instruct.gguf",
  helperPort: 8081,
  helperSupported: true,
});
assert.ok(sumActive.vramLine.includes("12.0 / 16.0 GB"));
assert.strictEqual(sumActive.rows.length, 5);
assert.ok(sumActive.rows.find(r => r.id === "llm").stateText.includes("Active (Qwen2.5-14B-Instruct)"));
assert.ok(sumActive.rows.find(r => r.id === "comfy").stateText.includes("2 queued"));
assert.ok(sumActive.rows.find(r => r.id === "downloads").stateText.includes("1 active"));
assert.ok(sumActive.rows.find(r => r.id === "coding").stateText.includes("2 running"));
assert.strictEqual(sumActive.rows.find(r => r.id === "helper").tone, "active");
assert.ok(sumActive.cacheNote.includes("Ready for Qwen2.5-14B-Instruct"));

const sumExt = qol.buildShutdownSummary({
  comfyRunning: true,
  comfyStartedBySL: false,
  helperSupported: false,
});
assert.ok(sumExt.rows.find(r => r.id === "comfy").stateText.includes("External instance"));
assert.strictEqual(sumExt.rows.find(r => r.id === "helper").tone, "warn");
assert.strictEqual(sumExt.vramLine, "");

const outTxt = qol.formatShutdownOutcome({
  stoppedComfy: true,
  savedSlot: { ok: true },
  cancelledDownloads: 2,
  stoppedCodeJobs: 1,
});
assert.ok(outTxt.includes("ComfyUI stopped and VRAM released."));
assert.ok(outTxt.includes("Active KV cache was saved."));
assert.ok(outTxt.includes("2 downloads paused cleanly for resume."));
assert.ok(outTxt.includes("1 coding command terminated."));

console.log("qol.test.js: all checks passed");
