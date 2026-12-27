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

console.log("picks.test.js: all checks passed");
