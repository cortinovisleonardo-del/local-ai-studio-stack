const assert = require("assert");
const S = require("../webui/studio-safety.js");

// 1. Huihui / Heretic / Abliterated
const a1 = S.classifyModel({ name: "Huihui-Qwythos-9B-abliterated", author: "huihui-ai", tags: ["gguf"] });
assert.strictEqual(a1.group, "abliterated");
assert.strictEqual(a1.emoji, "🔞");
assert.ok(a1.subs.includes("heretic"));
assert.ok(a1.reasons.includes("huihui"));
assert.ok(a1.reasons.includes("abliterated"));

// 2. Heretic + Roleplay + MoE
const a2 = S.classifyModel({ name: "Mixtral-8x7B-Heretic-Roleplay", description: "creative writing SillyTavern tune", architecture: "moe" });
assert.strictEqual(a2.group, "abliterated");
assert.ok(a2.subs.includes("heretic"));
assert.ok(a2.subs.includes("roleplay"));
assert.ok(a2.subs.includes("moe"));

// 3. Dolphin / Uncensored + Vision
const a3 = S.classifyModel({ name: "dolphin-2.9-vision-uncensored", tags: ["uncensored"], pipelineTag: "image-text-to-text" });
assert.strictEqual(a3.group, "abliterated");
assert.ok(a3.subs.includes("uncensored"));
assert.ok(a3.subs.includes("vision"));

// 4. Civitai NSFW boolean flag
const a4 = S.classifyModel({ name: "CleanPortraitXL", author: "artist", nsfw: true });
assert.strictEqual(a4.group, "abliterated");
assert.ok(a4.subs.includes("uncensored"));

// 5. Standard Censored Instruct / Coding / Reasoning / Vision / MoE
const c1 = S.classifyModel({ name: "Qwen2.5-Coder-7B-Instruct-GGUF", author: "Qwen" });
assert.strictEqual(c1.group, "censored");
assert.strictEqual(c1.emoji, "🍼");
assert.ok(c1.subs.includes("coding"));
assert.ok(c1.subs.includes("instruct"));

const c2 = S.classifyModel({ name: "DeepSeek-R1-Distill-Llama-8B", author: "deepseek-ai", tags: ["reasoning"] });
assert.strictEqual(c2.group, "censored");
assert.ok(c2.subs.includes("reasoning"));

const c3 = S.classifyModel({ name: "Llama-3.2-11B-Vision-Instruct", pipelineTag: "image-text-to-text" });
assert.strictEqual(c3.group, "censored");
assert.ok(c3.subs.includes("vision"));

// 6. Plain fallback defaults to censored + instruct
const c4 = S.classifyModel({ name: "MysteryModel-7B" });
assert.strictEqual(c4.group, "censored");
assert.deepStrictEqual(c4.subs, ["instruct"]);

// 7. Filter state transitions
const st = S.createFilterState();
assert.strictEqual(S.hasActiveSafetyFilter(st), false);
assert.strictEqual(S.matchesSafetyFilter(a1, st), true);

S.toggleSafetyGroup(st, "abliterated");
assert.strictEqual(S.matchesSafetyFilter(a1, st), true);
assert.strictEqual(S.matchesSafetyFilter(c1, st), false);

S.toggleSafetySub(st, "roleplay");
assert.strictEqual(S.matchesSafetyFilter(a1, st), false);
assert.strictEqual(S.matchesSafetyFilter(a2, st), true);

S.toggleSafetyGroup(st, "censored");
assert.strictEqual(st.subs.size, 0);
assert.strictEqual(S.matchesSafetyFilter(c1, st), true);

S.clearSafetyFilter(st);
assert.strictEqual(S.hasActiveSafetyFilter(st), false);

// 8. Filter bar & badge HTML
S.toggleSafetyGroup(st, "abliterated");
const html = S.buildFilterBarHTML([a1, a2, c1], st);
assert.ok(html.includes("🍼 CENSORED"));
assert.ok(html.includes("🔞 ABLITERATED"));
assert.ok(html.includes("Heretic / Huihui"));
assert.ok(S.safetyBadgeHTML(a1).includes("🔞 ABLITERATED"));
assert.ok(S.safetySubsText(c1).includes("Coding"));

// 9. Video/media models should NOT leak LLM Instruct/Reasoning labels
const wanTi2v = S.classifyModel({ name: "Wan Video 2.2", type: "Checkpoint", baseModel: "Wan Video 2.2 TI2V-5B", description: "Wan 2.2 5B for on-site Generation" });
assert.strictEqual(wanTi2v.group, "censored");
assert.deepStrictEqual(wanTi2v.subs, []);
assert.strictEqual(S.safetySubsText(wanTi2v), "");

const minimax = S.classifyModel({ name: "DaSiWa MiniMax H3", type: "Checkpoint", baseModel: "MiniMax H3", description: "Enabling intuitive reasoning over motion" });
assert.deepStrictEqual(minimax.subs, []);

// 10. Capability & spec tags for video models (TI2V shows BOTH tags so filtering works cleanly)
const ti2vTags = S.classifyModelTags({ name: "Wan Video 2.2", versionName: "5B Text-Image-to-Video", baseModel: "Wan Video 2.2 TI2V-5B" });
assert.ok(ti2vTags.some(t => t.id === "t2v" && t.label === "Text to Video"));
assert.ok(ti2vTags.some(t => t.id === "i2v" && t.label === "Image to Video"));
assert.ok(ti2vTags.some(t => t.id === "params" && t.label === "5B"));
assert.ok(S.renderModelTagsHTML(ti2vTags).includes("Text to Video"));
assert.ok(S.renderModelTagsHTML(ti2vTags).includes("Image to Video"));

// Title declaring both modes with separators like + / & / /
const bothTags = S.classifyModelTags({ name: "MyVideoModel I2V+T2V" });
assert.ok(bothTags.some(t => t.id === "t2v"));
assert.ok(bothTags.some(t => t.id === "i2v"));

// Description mentioning a sibling I2V model must NOT mislabel a T2V-only title
const t2vOnly = S.classifyModelTags({ name: "Wan2.1_14B_FusionX", versionName: "FusionX_Text2Video", baseModel: "Wan Video 14B t2v", description: "Also check out my I2V version!" });
assert.ok(t2vOnly.some(t => t.id === "t2v"));
assert.ok(!t2vOnly.some(t => t.id === "i2v"));

const fl2vaTags = S.classifyModelTags({ name: "Minimax H3 INT8/INT6/INT4 ConvRot", versionName: "FL2VA INT8 Pruned", baseModel: "MiniMax H3" });
assert.ok(fl2vaTags.some(t => t.id === "fl2v"));
assert.ok(fl2vaTags.some(t => t.id === "av"));
assert.ok(fl2vaTags.some(t => t.id === "quantized"));
assert.ok(fl2vaTags.some(t => t.id === "pruned"));

const fusionTags = S.classifyModelTags({ name: "Wan2.1_14B_FusionX", versionName: "FusionX_Text2Video", baseModel: "Wan Video 14B t2v" });
assert.ok(fusionTags.some(t => t.id === "t2v" && t.label === "Text to Video"));
assert.ok(fusionTags.some(t => t.id === "distilled"));
assert.ok(fusionTags.some(t => t.id === "params" && t.label === "14B"));

const i2vTags = S.classifyModelTags({ name: "Wan2_2-I2V-A14B-Lightning_Q8.gguf", baseModel: "Wan Video 2.2 I2V-A14B" });
assert.ok(i2vTags.some(t => t.id === "i2v" && t.label === "Image to Video"));
assert.ok(i2vTags.some(t => t.id === "dual-moe"));
assert.ok(i2vTags.some(t => t.id === "distilled"));
assert.ok(i2vTags.some(t => t.id === "quantized"));

console.log("safety.test.js: all checks passed");
