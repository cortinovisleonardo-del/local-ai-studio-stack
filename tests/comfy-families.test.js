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
  "checkpoints:mystery_merge_42.safetensors": { family: "illustrious", prediction: "epsilon", source: "civitai", confidence: "high" },
};
assert.equal(fam.resolveModelMeta("checkpoints", "mystery_merge_42.safetensors", metaMap).family, "illustrious");
assert.equal(fam.resolveModelMeta("checkpoints", "mystery_merge_42.safetensors", metaMap).source, "civitai");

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

console.log("comfy-families tests ok");
