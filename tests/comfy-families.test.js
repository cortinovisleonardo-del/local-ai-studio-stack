const assert = require("node:assert/strict");
const fam = require("../webui/studio-comfy-families.js");

// 1. classifyModelByName
assert.equal(fam.classifyModelByName("anime/waiNSFWIllustrious_v140.safetensors").family, "illustrious");
assert.equal(fam.classifyModelByName("ilxl_pastel.safetensors").family, "illustrious");
assert.equal(fam.classifyModelByName("NoobAI-XL-vpred-1.0.safetensors").family, "noobai");
assert.equal(fam.classifyModelByName("NoobAI-XL-vpred-1.0.safetensors").prediction, "vpred");
assert.equal(fam.classifyModelByName("noobai_epsilon_11.safetensors").prediction, "epsilon");
assert.equal(fam.classifyModelByName("ponyDiffusionV6XL.safetensors").family, "pony");
assert.equal(fam.classifyModelByName("autismmixSDXL_autismmixPony.safetensors").family, "pony");
assert.equal(fam.classifyModelByName("flux1-dev-fp8.safetensors").family, "flux");
assert.equal(fam.classifyModelByName("flux1-schnell.safetensors").variant, "schnell");
assert.equal(fam.classifyModelByName("sd3.5_large.safetensors").family, "sd3");
assert.equal(fam.classifyModelByName("juggernautXL_v9.safetensors").family, "sdxl");
assert.equal(fam.classifyModelByName("dreamshaper_8.safetensors").family, "sd15");
assert.equal(fam.classifyModelByName("mystery_merge_42.safetensors").family, "other");

// 2. resolveModelMeta prioritizes stored backend/manual metadata
const metaMap = {
  "checkpoints:mystery_merge_42.safetensors": {
    family: "illustrious",
    prediction: "epsilon",
    source: "civitai",
    confidence: "high",
    civitaiModelId: "998877",
    civitaiVersionId: "112233",
    civitaiUrl: "https://civitai.com/models/998877",
  },
};
const resolvedMeta = fam.resolveModelMeta("checkpoints", "mystery_merge_42.safetensors", metaMap);
assert.equal(resolvedMeta.family, "illustrious");
assert.equal(resolvedMeta.source, "civitai");
assert.equal(resolvedMeta.civitaiModelId, "998877");
assert.equal(resolvedMeta.civitaiVersionId, "112233");

// 3. groupModelsByFamily builds counts and filtered buckets
const ckpts = [
  "waiIllustrious_v14.safetensors",
  "ponyDiffusionV6XL.safetensors",
  "noobai_vpred.safetensors",
  "flux1-dev.safetensors",
  "dreamshaper_8.safetensors",
];
const allGrouped = fam.groupModelsByFamily(ckpts, "checkpoints", {}, "all");
assert.equal(allGrouped.counts.all, 5);
assert.equal(allGrouped.counts.illustrious, 1);
assert.equal(allGrouped.counts.noobai, 1);
assert.equal(allGrouped.counts.pony, 1);
assert.equal(allGrouped.counts.flux, 1);
assert.equal(allGrouped.counts.sd15, 1);
assert.equal(allGrouped.groups.length, 5);

const ponyOnly = fam.groupModelsByFamily(ckpts, "checkpoints", {}, "pony");
assert.equal(ponyOnly.groups.length, 1);
assert.equal(ponyOnly.groups[0].id, "pony");
assert.equal(ponyOnly.counts.all, 5);

// 4. getRecommendedSettings handles V-Pred and Schnell
assert.equal(fam.getRecommendedSettings({ family: "noobai", prediction: "epsilon" }).cfg, 5.0);
assert.equal(fam.getRecommendedSettings({ family: "noobai", prediction: "vpred" }).cfg, 2.0);
assert.equal(fam.getRecommendedSettings({ family: "noobai", prediction: "vpred" }).scheduler, "normal");
assert.equal(fam.getRecommendedSettings({ family: "flux", variant: "dev" }).steps, 24);
assert.equal(fam.getRecommendedSettings({ family: "flux", variant: "schnell" }).steps, 4);

// 5. checkLoraCompatibility flags cross-architecture mismatches
assert.equal(fam.checkLoraCompatibility({ family: "illustrious" }, { family: "sd15" }).level, "warn");
assert.equal(fam.checkLoraCompatibility({ family: "pony" }, { family: "flux" }).level, "warn");
assert.equal(fam.checkLoraCompatibility({ family: "illustrious" }, { family: "pony" }).level, "info");
assert.equal(fam.checkLoraCompatibility({ family: "illustrious" }, { family: "illustrious" }), null);
assert.equal(fam.checkLoraCompatibility({ family: "illustrious" }, { family: "other" }), null);

// 6. insertPresetTags & stripPonyScoreTags
assert.equal(fam.insertPresetTags("", "score_9, score_8_up"), "score_9, score_8_up");
assert.equal(
  fam.insertPresetTags("best quality, 1girl, solo", "masterpiece, best quality, highres"),
  "masterpiece, highres, best quality, 1girl, solo"
);
assert.equal(
  fam.insertPresetTags("masterpiece, best quality, 1girl", "masterpiece, best_quality"),
  "masterpiece, best quality, 1girl"
);
assert.equal(fam.stripPonyScoreTags("score_9, score_8_up, source_anime, 1girl, blue hair"), "1girl, blue hair");

// 7. lintPromptForModel catches real prompting mistakes
assert.ok(fam.lintPromptForModel("1girl, blue hair", "", { family: "pony" }).some(w => w.id === "pony-missing-score"));
assert.ok(fam.lintPromptForModel("score_9, 1girl", "", { family: "flux" }).some(w => w.id === "unexpected-score-tags"));
assert.ok(fam.lintPromptForModel("a portrait of a cat", "blurry", { family: "flux" }).some(w => w.id === "neg-on-flux"));
assert.ok(fam.lintPromptForModel("1girl, solo, blue hair, smile, outdoors, sunlight", "", { family: "flux" }).some(w => w.id === "tags-on-flux"));
assert.ok(
  fam.lintPromptForModel("A cinematic photograph of a quiet cafe at sunset. The warm light hits the wooden counter.", "", { family: "illustrious" })
    .some(w => w.id === "prose-on-booru")
);
const vpredWarns = fam.lintPromptForModel("masterpiece, 1girl", "", { family: "noobai", prediction: "vpred" }, { cfg: 7, scheduler: "karras" });
assert.ok(vpredWarns.some(w => w.id === "vpred-cfg"));
assert.ok(vpredWarns.some(w => w.id === "vpred-sched"));
assert.ok(fam.lintPromptForModel("1girl", "", { family: "illustrious" }, { width: 512, height: 512 }).some(w => w.id === "res-low-xl"));
assert.ok(fam.lintPromptForModel("1girl", "", { family: "sd15" }, { width: 1024, height: 1024 }).some(w => w.id === "res-high-15"));

// 8. MOSS Image & Anima classification (and animagine stays sdxl)
assert.equal(fam.classifyModelByName("MiaoMiao RealSkin MOSS SFT 1.0 INT8.safetensors").family, "moss");
assert.equal(fam.classifyModelByName("anima-base-v1.0.safetensors").family, "anima");
assert.equal(fam.classifyModelByName("animagineXL_v31.safetensors").family, "sdxl");
assert.equal(fam.classifyModelByName("krea2_turbo_nvfp4.safetensors").family, "krea2");
assert.equal(fam.classifyModelByName("Krea-2-Raw.safetensors").variant, "raw");
assert.equal(fam.classifyModelByName("flux1-krea-dev.safetensors").family, "flux");
assert.equal(fam.getRecommendedSettings(fam.classifyModelByName("krea2_turbo_fp8_scaled.safetensors")).steps, 8);
assert.equal(fam.bestVaeSpecForFamily("krea2").filename, "qwen_image_vae.safetensors");
assert.equal(fam.pickMatchingTextEncoder("krea2", ["qwen_3_4b.safetensors", "qwen_3_06b_base.safetensors", "qwen3VL4BAbliteratedComfyui_v10_full_fp8.safetensors", "qwen3vl_4b_fp8_scaled.safetensors"]).primary, "qwen3vl_4b_fp8_scaled.safetensors");
assert.equal(fam.pickMatchingTextEncoder("krea2", ["qwen_3_4b.safetensors", "t5xxl_fp8.safetensors"]).primary, "");
const staleMeta = {
  "checkpoints:MiaoMiao RealSkin MOSS SFT 1.0 INT8.safetensors": { family: "other", source: "civitai", label: "MOSS" },
  "checkpoints:manual_moss.safetensors": { family: "other", source: "manual" },
};
assert.equal(fam.resolveModelMeta("checkpoints", "MiaoMiao RealSkin MOSS SFT 1.0 INT8.safetensors", staleMeta).family, "moss");
assert.equal(fam.resolveModelMeta("checkpoints", "manual_moss.safetensors", staleMeta).family, "other");

// 9. classifyVaeByName & groupVaesByFamily sort VAEs by base model with active family first
assert.equal(fam.classifyVaeByName("flux2-vae_small.safetensors"), "moss");
assert.equal(fam.classifyVaeByName("qwen_image_vae.safetensors"), "anima");
assert.equal(fam.classifyVaeByName("ae.safetensors"), "flux");
assert.equal(fam.classifyVaeByName("sdxl_vae.safetensors"), "sdxl");
assert.equal(fam.classifyVaeByName("vae-ft-mse-840000-ema-pruned.safetensors"), "sd15");
assert.equal(fam.classifyVaeByName("wan_2.1_vae.safetensors"), "video");

const groupedVaes = fam.groupVaesByFamily([
  "vae-ft-mse-840000-ema-pruned.safetensors",
  "sdxl_vae.safetensors",
  "qwen_image_vae.safetensors",
  "flux2-vae_small.safetensors",
], {}, "anima");
assert.equal(groupedVaes.hasRecommended, true);
assert.equal(groupedVaes.groups[0].id, "anima");
assert.equal(groupedVaes.groups[0].recommended, true);
assert.deepEqual(groupedVaes.groups[0].items, ["qwen_image_vae.safetensors"]);
assert.equal(fam.bestVaeSpecForFamily("moss").filename, "flux2-vae_small.safetensors");
assert.equal(fam.bestVaeSpecForFamily("anima").filename, "qwen_image_vae.safetensors");

// 10. Civitai sampler normalization, gallery consensus patch, and author prompt picker
assert.deepEqual(fam.normalizeCivitaiSampler("DPM++ 2M Karras", ""), { sampler: "dpmpp_2m", scheduler: "karras" });
assert.deepEqual(fam.normalizeCivitaiSampler("Euler a", "Karras"), { sampler: "euler_ancestral", scheduler: "karras" });
assert.deepEqual(fam.normalizeCivitaiSampler("Euler", "Simple"), { sampler: "euler", scheduler: "simple" });

const mockTips = {
  consensus: {
    sampler: { value: "Euler a", count: 8, total: 10 },
    scheduler: { value: "Karras", count: 7, total: 10 },
    steps: { median: 28, min: 20, max: 35, count: 10 },
    cfg: { median: 5.5, min: 4, max: 7, count: 10 },
    clipSkip: { value: 2, count: 9, total: 10 },
    sizes: [{ width: 832, height: 1216, count: 6 }],
  },
  examples: [
    { isAuthor: true, username: "wai_dev", prompt: "", steps: 28, reactions: 120 },
    { isAuthor: false, username: "topfan", prompt: "masterpiece, 1girl, solo", reactions: 540 },
    { isAuthor: true, username: "wai_dev", prompt: "masterpiece, best quality, 1girl, sunset", reactions: 90 },
  ],
};
assert.deepEqual(fam.buildGallerySettingsPatch(mockTips), {
  cfg: 5.5,
  steps: 28,
  sampler: "euler_ancestral",
  scheduler: "karras",
  clipSkip: 2,
  width: 832,
  height: 1216,
});
assert.equal(fam.formatGalleryConsensusLine(mockTips), "CFG 5.5 · 28 steps · Euler a / Karras · CLIP skip 2 · 832x1216");
const pickedAuthor = fam.pickFeaturedAuthorExample(mockTips);
assert.equal(pickedAuthor.isAuthorPrompt, true);
assert.equal(pickedAuthor.label, "Author prompt · @wai_dev");
assert.equal(pickedAuthor.example.prompt, "masterpiece, best quality, 1girl, sunset");

const communityFallback = fam.pickFeaturedAuthorExample({
  examples: [
    { isAuthor: true, username: "wai_dev", prompt: "", reactions: 120 },
    { isAuthor: false, username: "topfan", prompt: "masterpiece, 1girl", reactions: 540 },
  ],
});
assert.equal(communityFallback.isAuthorPrompt, false);
assert.equal(communityFallback.label, "Top gallery prompt · @topfan");

// Pipeline profiles & checkpoint-switch reconciliation (Anima / MOSS / Illustrious)
assert.equal(fam.allowsClipSkip("illustrious"), true);
assert.equal(fam.allowsClipSkip("anima"), false);
assert.equal(fam.allowsClipSkip("moss"), false);
assert.equal(fam.allowsClipSkip("flux"), false);

const animaProf = fam.getPipelineProfile("anima");
assert.equal(animaProf.requiresExternalClip, true);
assert.equal(animaProf.requiresExternalVae, true);
assert.equal(animaProf.allowsClipSkip, false);
assert.equal(animaProf.clipType, "stable_diffusion");

const mossProf = fam.getPipelineProfile("moss", ["stable_diffusion", "flux", "moss_image"]);
assert.equal(mossProf.requiresExternalClip, true);
assert.equal(mossProf.clipType, "moss_image");
assert.equal(mossProf.allowsClipSkip, false);

const teAnima = fam.pickMatchingTextEncoder("anima", ["t5xxl_fp8.safetensors", "qwen_3_06b_base.safetensors", "qwen_3.5_9b_moss.safetensors"]);
assert.equal(teAnima.primary, "qwen_3_06b_base.safetensors");

// Anima only works with the Qwen3 0.6B encoder: a 4B one fails with a 2560 vs 1024 shape mismatch.
const te4b = ["qwen3vl_4b_fp8_scaled.safetensors", "qwen3VL4BAbliteratedComfyui_v10_full_fp8.safetensors"];
const te06b = "qwen_3_06b_base.safetensors";
assert.equal(fam.pickMatchingTextEncoder("anima", [...te4b, te06b], te4b[0]).primary, te06b);
assert.equal(fam.pickMatchingTextEncoder("anima", ["anima\\qwen_3_06b_base.safetensors", ...te4b]).primary, "anima\\qwen_3_06b_base.safetensors");
const teOnlyWrong = fam.pickMatchingTextEncoder("anima", ["illustriousxlFP32CLIP_clipG.safetensors", ...te4b], te4b[0]);
assert.equal(teOnlyWrong.primary, "");
assert.equal(teOnlyWrong.matched, false);
for (const bad of [...te4b, "anima/qwen_3_4b.safetensors", "qwen_2.5_vl_7b.safetensors", "qwen_3.5_9b_moss.safetensors", "t5xxl_fp8.safetensors", "clip_l.safetensors", "illustriousxlFP32CLIP_clipG.safetensors"]) {
  assert.equal(fam.isTextEncoderIncompatible("anima", bad), true, bad);
}
for (const good of [te06b, "Qwen3-0.6B.safetensors", "qwen3_0.6b_fp8.safetensors", "my_encoder.safetensors"]) {
  assert.equal(fam.isTextEncoderIncompatible("anima", good), false, good);
}
// An unrecognised name is never picked automatically, but the user's own choice is kept.
assert.equal(fam.pickMatchingTextEncoder("anima", ["my_encoder.safetensors"]).primary, "");
assert.equal(fam.pickMatchingTextEncoder("anima", ["my_encoder.safetensors", te06b], "my_encoder.safetensors").primary, "my_encoder.safetensors");
assert.equal(fam.isTextEncoderIncompatible("flux", "qwen_3_4b.safetensors"), false);
assert.equal(fam.bestTextEncoderSpecForFamily("anima").filename, te06b);
assert.equal(fam.bestTextEncoderSpecForFamily("illustrious"), null);
assert.equal(fam.reconcileCheckpointChange({ nextFamily: "anima", currentTextEncoder: te4b[0], textEncoders: te4b }).textEncoder, "");

const teMoss = fam.pickMatchingTextEncoder("moss", ["qwen_3_06b_base.safetensors", "qwen_3.5_9b_moss.safetensors"]);
assert.equal(teMoss.primary, "qwen_3.5_9b_moss.safetensors");

// MOSS Image needs Qwen3.5 9B (4096-wide); 4B and Anima encoders must not be picked for it.
assert.equal(fam.pickMatchingTextEncoder("moss", [...te4b, te06b, "anima_baseV10_txt.safetensors"], te4b[0]).primary, "");
assert.equal(fam.pickMatchingTextEncoder("moss", [...te4b, "qwen3.5_9b_w4a8_gptq.safetensors"], te4b[0]).primary, "qwen3.5_9b_w4a8_gptq.safetensors");
assert.equal(fam.pickMatchingTextEncoder("moss", [...te4b, "mossImage_sft_txt_int8.safetensors"]).primary, "mossImage_sft_txt_int8.safetensors");
assert.equal(fam.pickMatchingTextEncoder("anima", [...te4b, "anima_baseV10_txt.safetensors", "mossImage_sft_txt_int8.safetensors"], te4b[0]).primary, "anima_baseV10_txt.safetensors");
assert.equal(fam.bestTextEncoderSpecForFamily("moss").filename, "qwen3.5_9b_w4a8_gptq.safetensors");

const switchToAnima = fam.reconcileCheckpointChange({
  prevFamily: "illustrious",
  nextFamily: "anima",
  currentClipSkip: 2,
  currentVae: "sdxl_vae.safetensors",
  currentTextEncoder: "",
  vaes: ["sdxl_vae.safetensors", "qwen_image_vae.safetensors", "flux2-vae_small.safetensors"],
  textEncoders: ["qwen_3_06b_base.safetensors", "qwen_3.5_9b_moss.safetensors"],
});
assert.equal(switchToAnima.clipSkip, 1);
assert.equal(switchToAnima.vae, "qwen_image_vae.safetensors");
assert.equal(switchToAnima.textEncoder, "qwen_3_06b_base.safetensors");

const switchBackToIlxl = fam.reconcileCheckpointChange({
  prevFamily: "anima",
  nextFamily: "illustrious",
  currentClipSkip: 1,
  currentVae: "qwen_image_vae.safetensors",
  currentTextEncoder: "qwen_3_06b_base.safetensors",
  vaes: ["sdxl_vae.safetensors", "qwen_image_vae.safetensors"],
  textEncoders: ["qwen_3_06b_base.safetensors"],
});
assert.equal(switchBackToIlxl.clipSkip, 2);
assert.equal(switchBackToIlxl.vae, "default");
assert.equal(switchBackToIlxl.textEncoder, "");

// 11. FLUX.2 Klein, Z-Image-Turbo, and Qwen-Image classification, settings, encoders, and VAEs
assert.equal(fam.classifyModelByName("flux-2-klein-9b.safetensors").family, "flux2klein");
assert.equal(fam.classifyModelByName("flux-2-klein-base-4b.safetensors").variant, "base");
assert.equal(fam.classifyModelByName("z-image-turbo_fp8.safetensors").family, "zimage");
assert.equal(fam.classifyModelByName("qwen-image-edit-2509.safetensors").family, "qwenimage");
assert.equal(fam.classifyModelByName("qwen-image-edit-2509.safetensors").variant, "edit");
assert.equal(fam.getRecommendedSettings({ family: "flux2klein", variant: "distilled" }).steps, 4);
assert.equal(fam.getRecommendedSettings({ family: "zimage", variant: "turbo" }).steps, 8);
assert.equal(fam.getRecommendedSettings({ family: "qwenimage", variant: "edit" }).steps, 28);
assert.equal(fam.bestVaeSpecForFamily("zimage").filename, "ae.safetensors");
assert.equal(fam.bestVaeSpecForFamily("qwenimage").filename, "qwen_image_vae.safetensors");
assert.equal(fam.pickMatchingTextEncoder("zimage", ["t5xxl_fp8.safetensors", "qwen_3_4b.safetensors"]).primary, "qwen_3_4b.safetensors");
assert.equal(fam.pickMatchingTextEncoder("qwenimage", ["qwen_3_4b.safetensors", "qwen_2.5_vl_7b_fp8_scaled.safetensors"]).primary, "qwen_2.5_vl_7b_fp8_scaled.safetensors");

console.log("comfy-families tests ok");
