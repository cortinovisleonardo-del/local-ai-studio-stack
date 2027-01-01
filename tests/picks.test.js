const assert = require("assert");
const picks = require("../webui/studio-picks.js");

// Category specs exist for both ComfyUI and LLMs
assert.strictEqual(picks.getComfyCategorySpec("ultralytics").short, "ADetailer");
assert.strictEqual(picks.getComfyCategorySpec("upscale_models").civitai.type, "Upscaler");
assert.strictEqual(picks.getComfyCategorySpec("sams").source, "hf");
assert.strictEqual(picks.getComfyCategorySpec("unknown_cat").short, "Featured");
assert.ok(picks.LLM_CATEGORY_SPECS.length >= 6);
assert.strictEqual(picks.getLlmCategorySpec("coding").q, "coder");
assert.strictEqual(picks.getLlmCategorySpec("nope").id, "trending");

// Detector target inference
assert.deepStrictEqual(picks.inferDetectorBadge("99coins_anime_girl_face_m_seg.pt"), {
  target: "Face", mode: "Segm", label: "Face · Segm",
});
assert.deepStrictEqual(picks.inferDetectorBadge("Eyeful_v2-Paired.pt"), {
  target: "Eyes", mode: "Bbox", label: "Eyes · Bbox",
});
assert.deepStrictEqual(picks.inferDetectorBadge("adetailer2dMouth_v10.pt"), {
  target: "Mouth", mode: "Bbox", label: "Mouth · Bbox",
});
assert.deepStrictEqual(picks.inferDetectorBadge("AdetailerAnimeGirlHair_v10.pt"), {
  target: "Hair", mode: "Bbox", label: "Hair · Bbox",
});

// Local card action classification
assert.strictEqual(picks.classifyLocalAction({ subfolder: "ultralytics", name: "face_yolov8m.pt" }).action, "use-ad");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "sams", name: "sam_vit_b.pth" }).action, "use-sam");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "upscale_models", name: "4x-UltraSharp.pth" }).action, "use-upscale");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "vae", name: "sdxl_vae.safetensors" }).action, "use-vae");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "controlnet", name: "union.safetensors" }).action, "use-cn");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "embeddings", name: "EasyNegative.safetensors" }).label, "Add to Negative");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "embeddings", name: "style_helper.safetensors" }).label, "Add to Prompt");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "clip_vision", name: "sigclip.safetensors" }).action, "use-clip-vision");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "text_encoders", name: "umt5_xxl.safetensors" }).action, "use-text-enc");

// Installed detection
assert.strictEqual(picks.isPickInstalled({ title: "face_yolov8m", id: "Bingsu/adetailer" }, ["face_yolov8m.pt"]), true);
assert.strictEqual(picks.isPickInstalled({ title: "4x-UltraSharp", id: "ultrasharp" }, ["4x-UltraSharp.pth"]), true);
assert.strictEqual(picks.isPickInstalled({ title: "RealESRGAN_x4plus", id: "realesrgan" }, ["face_yolov8m.pt"]), false);
assert.strictEqual(picks.isPickInstalled({ title: "tiny", id: "a/b" }, ["something_tiny_long.pt"]), false);
assert.strictEqual(picks.isPickInstalled({ title: "adetailer", id: "Bingsu/adetailer" }, ["adetailer2dMouth_v10.pt"]), false);

// LLM fit estimation
const GB = 1024 ** 3;
assert.strictEqual(picks.parseParamBillions({ id: "unsloth/Qwen2.5-Coder-7B-Instruct-GGUF" }), 7);
assert.strictEqual(picks.parseParamBillions({ id: "foo/bar", gguf: { total: 14e9 } }), 14);
assert.strictEqual(picks.estimateLlmPickFit({ id: "x/Model-7B-GGUF" }, { vram: 12 * GB, ram: 32 * GB }).tag, "GPU");
assert.strictEqual(picks.estimateLlmPickFit({ id: "x/Model-14B-GGUF" }, { vram: 8 * GB, ram: 32 * GB }).tag, "RAM");
assert.strictEqual(picks.estimateLlmPickFit({ id: "x/Model-70B-GGUF" }, { vram: 8 * GB, ram: 32 * GB }).tag, "HEAVY");

// AnimateDiff category & every core category has tips + curated PC picks
assert.strictEqual(picks.getComfyCategorySpec("animatediff_models").short, "AnimateDiff");
assert.strictEqual(picks.classifyLocalAction({ subfolder: "animatediff_models", name: "mm_sd_v15_v2.ckpt" }).action, "use-anim-diff");
for (const cat of picks.CORE_COMFY_CATEGORIES) {
  const spec = picks.getComfyCategorySpec(cat);
  assert.ok(spec.tip && spec.tip.length > 20, `Missing tip for ${cat}`);
  assert.ok(Array.isArray(spec.pcRecs) && spec.pcRecs.length >= 2, `Missing pcRecs for ${cat}`);
}

// Per-category PC recommendations (Low / Mid / High VRAM)
const lowHw = { gpu: "RTX 3050", vram: 4 * GB, ram: 16 * GB };
const midHw = { gpu: "RTX 4060", vram: 8 * GB, ram: 32 * GB };
const highHw = { gpu: "RTX 4090", vram: 24 * GB, ram: 64 * GB };

const lowCkptRecs = picks.recommendComfyPicksForPc("checkpoints", lowHw, []);
assert.strictEqual(lowCkptRecs.tierInfo.tier, "low");
assert.ok(lowCkptRecs.picks[0].isBestForPc);
assert.ok(lowCkptRecs.picks.some(p => p.fitTag === "HEAVY" && p.minVramGB >= 10));

const midVidRecs = picks.recommendComfyPicksForPc("diffusion_models", midHw, ["Wan2.1-T2V-1.3B.safetensors"]);
assert.strictEqual(midVidRecs.tierInfo.tier, "mid");
assert.ok(midVidRecs.picks.some(p => p.installed));
assert.strictEqual(midVidRecs.picks[0].installed, false); // uninstalled best pick prioritized first

const highSamRecs = picks.recommendComfyPicksForPc("sams", highHw, []);
assert.strictEqual(highSamRecs.tierInfo.tier, "high");
assert.ok(highSamRecs.picks[0].title.includes("sam_vit_h") || highSamRecs.picks[0].isBestForPc);

// LLM PC recommendation & best-for-PC scoring
const llmRecMid = picks.recommendLlmForPc(midHw, "coding");
assert.ok(llmRecMid.headline.includes("8 GB VRAM"));
assert.ok(llmRecMid.catTip.length > 15);
const scored7b = picks.scoreLlmPickForPc({ id: "Qwen/Qwen2.5-Coder-7B-Instruct-GGUF" }, midHw);
assert.strictEqual(scored7b.tag, "GPU");
assert.strictEqual(scored7b.isBestForPc, true);
const scored70b = picks.scoreLlmPickForPc({ id: "meta/Llama-70B-GGUF" }, midHw);
assert.strictEqual(scored70b.isBestForPc, false);

// Images tab field guides for every model field (including music, speed_cache, qwen_edit)
for (const field of ["checkpoint", "vae", "loras", "controlnet", "upscaler", "adetailer", "sams", "video_model", "video_vae", "text_encoder", "clip_vision", "animatediff", "music", "speed_cache", "qwen_edit"]) {
  const g = picks.getImageFieldGuide(field, midHw);
  assert.ok(g && g.tip.length > 15 && g.category && g.actionLabel, `Field guide missing for ${field}`);
}
assert.ok(picks.getLlmCategorySpec("coding").tip.includes("Qwen3-Coder-Next"));
assert.ok(picks.getComfyCategorySpec("upscale_models").pcRecs.some(r => /SeedVR2/i.test(r.title)));

// Video models in checkpoints/, image models in diffusion_models/, and 3D models route accurately
assert.deepStrictEqual(
  picks.classifyLocalAction({
    subfolder: "checkpoints",
    name: "SnatchKiss High v11.safetensors",
    civitaiBase: "Wan Video 2.2 I2V-A14B",
    modelName: "DaSiWa WAN 2.2 I2V 14B | Lightspeed | Safetensors",
  }),
  { action: "use-diff", label: "Use in Video", primary: true, badge: "Wan I2V" }
);
assert.deepStrictEqual(
  picks.classifyLocalAction({ subfolder: "diffusion_models", name: "krea2_turbo_fp8_scaled.safetensors" }),
  { action: "use-ckpt", label: "Use in Images", primary: true, badge: "Image Diffusion" }
);
assert.deepStrictEqual(
  picks.classifyLocalAction({ subfolder: "diffusion_models", name: "trellis_2_turbo_int8_convrot.safetensors" }),
  { action: "", label: "", primary: false, badge: "3D Model" }
);

console.log("picks.test.js: all checks passed");
