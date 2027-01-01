const assert = require("assert");
const anim = require("../webui/studio-comfy-animate.js");

// 1. Dimension alignment & engine frame clamping
assert.strictEqual(anim.alignDimension(650, 32), 640);
assert.strictEqual(anim.alignDimension(100, 32, 256), 256);
assert.strictEqual(anim.clampFramesForEngine(40, "ltxv"), 41); // 8*5 + 1
assert.strictEqual(anim.clampFramesForEngine(48, "ltxv"), 49); // 8*6 + 1
assert.strictEqual(anim.clampFramesForEngine(42, "wan"), 41); // 4*10 + 1
assert.strictEqual(anim.clampFramesForEngine(50, "svd"), 25);
assert.strictEqual(anim.clampFramesForEngine(5, "svd"), 14);
assert.strictEqual(anim.clampFramesForEngine(50, "animatediff"), 32);

// 2. Hardware recommendation presets
const recHigh = anim.recommendAnimatePreset({
  gpuName: "NVIDIA GeForce RTX 4090",
  vramGB: 24.0,
  tier: "high",
  tierLabel: "High VRAM (16+ GB)",
  safePreset: { width: 768, height: 512, frames: 49, fps: 16, steps: 24 },
  engines: [
    { id: "wan", label: "Wan 2.1", ready: true },
    { id: "ltxv", label: "LTX-Video", ready: true },
  ],
});
assert.strictEqual(recHigh.recommendedEngine, "wan");
assert.strictEqual(recHigh.safeFrames, 49);

const recLow = anim.recommendAnimatePreset({
  gpuName: "Intel UHD",
  vramGB: 2.0,
  tier: "low",
  tierLabel: "Low VRAM",
  safePreset: { width: 512, height: 512, frames: 16, fps: 12, steps: 16 },
  engines: [],
});
assert.strictEqual(recLow.recommendedEngine, "canvas");

// 3. LTX-Video I2V workflow builder (native SaveAnimatedWEBP fallback + MP4 SaveVideo)
const ltx = anim.buildAnimateWorkflow({
  engine: "ltxv",
  imageName: "frame.png",
  prompt: "gentle hair movement in wind",
  modelName: "ltx-video-2b-v0.9.5-fp8.safetensors",
  modelInCheckpoints: true,
  textEncoder: "t5xxl_fp8_e4m3fn.safetensors",
  width: 650,
  height: 390,
  frames: 40,
  fps: 16,
  seed: 42,
});
assert.strictEqual(ltx.width, 640);
assert.strictEqual(ltx.height, 384);
assert.strictEqual(ltx.frames, 41);
const ltxTypes = Object.values(ltx.workflow).map(n => n.class_type);
assert.ok(ltxTypes.includes("LTXVImgToVideo"));
assert.ok(ltxTypes.includes("SaveAnimatedWEBP"));

// 4. Wan I2V workflow builder (GGUF UNet + CLIP Vision + CreateVideo/SaveVideo MP4)
const wan = anim.buildAnimateWorkflow({
  engine: "wan",
  imageName: "hero.png",
  prompt: "camera orbit",
  modelName: "wan2.1-i2v-14b-Q4_K_M.gguf",
  textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  clipVision: "clip_vision_h.safetensors",
  outputFormat: "mp4",
  installedNodes: { CreateVideo: true, SaveVideo: true },
  width: 640,
  height: 384,
  frames: 42,
  fps: 16,
});
assert.strictEqual(wan.frames, 41);
const wanTypes = Object.values(wan.workflow).map(n => n.class_type);
assert.ok(wanTypes.includes("UnetLoaderGGUF"));
assert.ok(wanTypes.includes("WanImageToVideo"));
assert.ok(wanTypes.includes("CLIPVisionEncode"));
assert.ok(wanTypes.includes("CreateVideo"));
assert.ok(wanTypes.includes("SaveVideo"));

// 5. SVD & AnimateDiff workflows
const svd = anim.buildAnimateWorkflow({
  engine: "svd",
  imageName: "init.png",
  modelName: "svd_xt.safetensors",
  frames: 40,
  outputFormat: "webm",
  installedNodes: { VHS_VideoCombine: true },
});
assert.strictEqual(svd.frames, 25);
const svdTypes = Object.values(svd.workflow).map(n => n.class_type);
assert.ok(svdTypes.includes("ImageOnlyCheckpointLoader"));
assert.ok(svdTypes.includes("SVD_img2vid_Conditioning"));
assert.ok(svdTypes.includes("VHS_VideoCombine"));

const ad = anim.buildAnimateWorkflow({
  engine: "animatediff",
  imageName: "anime.png",
  checkpoint: "sd15_anime.safetensors",
  modelName: "mm_sd_v15_v2.ckpt",
  frames: 16,
});
const adTypes = Object.values(ad.workflow).map(n => n.class_type);
assert.ok(adTypes.includes("ADE_AnimateDiffLoaderGen1"));
assert.ok(adTypes.includes("RepeatLatentBatch"));

// 6. Camera motion frame math
const startZ = anim.computeCameraFrameTransform("zoom-in", 0, 0.5);
const endZ = anim.computeCameraFrameTransform("zoom-in", 1, 0.5);
assert.strictEqual(startZ.scale, 1);
assert.ok(endZ.scale > 1.1 && endZ.scale < 1.2);

const panMid = anim.computeCameraFrameTransform("pan-right", 0.5, 0.5);
assert.ok(Math.abs(panMid.tx) < 1e-6 && panMid.scale > 1.0);

// 7. Prompt beat splitting & multi-duration planner (2-5s, 5-12s, 15+s)
const beats = anim.splitPromptBeats("opening shot | camera rises | golden sunset", 3);
assert.deepStrictEqual(beats, ["opening shot", "camera rises", "golden sunset"]);

const planShort = anim.planVideoGeneration({
  task: "t2v", engine: "wan", durationSec: 3, fps: 16, width: 640, height: 384, prompt: "waves crashing",
}, { tier: "mid", hasTiledVae: true, installedNodes: { VAEDecodeTiled: true } });
assert.strictEqual(planShort.segmentCount, 1);
assert.strictEqual(planShort.framesPerSegment, 49);

const planLong = anim.planVideoGeneration({
  task: "t2v", engine: "ltxv", durationSec: 15, fps: 16, width: 832, height: 480, prompt: "dawn | noon | dusk",
}, { tier: "entry", hasTiledVae: true, installedNodes: { VAEDecodeTiled: true } });
assert.ok(planLong.segmentCount >= 4);
assert.strictEqual(planLong.useTiledVae, true);
assert.ok(planLong.width <= 512);
assert.strictEqual(planLong.beats.length, planLong.segmentCount);

// 8. Text-to-Video (T2V) workflow builders + VAEDecodeTiled + SVD guard
const wanT2v = anim.buildAnimateWorkflow({
  task: "t2v",
  engine: "wan",
  prompt: "neon rain in Tokyo",
  modelName: "wan2.1_t2v_1.3B_bf16.safetensors",
  textEncoder: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  width: 640,
  height: 384,
  frames: 49,
  fps: 16,
  useTiledVae: true,
  installedNodes: { VAEDecodeTiled: true, CreateVideo: true, SaveVideo: true },
});
const wanT2vTypes = Object.values(wanT2v.workflow).map(n => n.class_type);
assert.ok(!wanT2vTypes.includes("LoadImage"));
assert.ok(wanT2vTypes.includes("EmptyHunyuanLatentVideo"));
assert.ok(wanT2vTypes.includes("VAEDecodeTiled"));

const ltxT2v = anim.buildAnimateWorkflow({
  task: "t2v",
  engine: "ltxv",
  prompt: "forest waterfall",
  modelName: "ltx-video-2b-v0.9.5-fp8.safetensors",
  modelInCheckpoints: true,
  textEncoder: "t5xxl_fp8_e4m3fn.safetensors",
  width: 640,
  height: 384,
  frames: 49,
  useTiledVae: true,
  installedNodes: { VAEDecodeTiled: true, LTXVConditioning: true },
});
const ltxT2vTypes = Object.values(ltxT2v.workflow).map(n => n.class_type);
assert.ok(!ltxT2vTypes.includes("LoadImage"));
assert.ok(ltxT2vTypes.includes("EmptyLTXVLatentVideo"));
assert.ok(ltxT2vTypes.includes("VAEDecodeTiled"));

const adT2v = anim.buildAnimateWorkflow({
  task: "t2v",
  engine: "animatediff",
  checkpoint: "sd15_anime.safetensors",
  modelName: "mm_sd_v15_v2.ckpt",
  frames: 16,
});
assert.ok(Object.values(adT2v.workflow).some(n => n.class_type === "EmptyLatentImage"));
assert.throws(() => anim.buildAnimateWorkflow({ task: "t2v", engine: "svd", modelName: "svd_xt.safetensors" }), /SVD XT requires a start image/);

// 9. Mode / Animate / Engine switch VRAM unload decisions
assert.deepStrictEqual(
  anim.evaluateComfyModeUnload({ mode: "simple", checkpoint: "juggernautXL.safetensors" }, { mode: "animate", animEngine: "canvas" }),
  { unload: true, label: "image model", reason: "mode-to-animate" }
);
assert.deepStrictEqual(
  anim.evaluateComfyModeUnload({ mode: "simple", checkpoint: "", hasTools: false, loadedPipeline: "" }, { mode: "animate" }),
  { unload: false, label: "", reason: "" }
);
assert.deepStrictEqual(
  anim.evaluateComfyModeUnload({ mode: "animate", animEngine: "ltxv", animModel: "ltx.safetensors" }, { mode: "simple" }),
  { unload: true, label: "video model", reason: "mode-from-animate" }
);
assert.deepStrictEqual(
  anim.evaluateComfyModeUnload({ mode: "animate", animEngine: "canvas" }, { mode: "simple" }),
  { unload: false, label: "", reason: "" }
);
assert.deepStrictEqual(
  anim.evaluateComfyModeUnload({ mode: "animate", animEngine: "ltxv", animModel: "ltx.safetensors" }, { mode: "animate", animEngine: "wan" }),
  { unload: true, label: "video model", reason: "engine-switch" }
);

// Ready-made models: complete graphs, sound, sizes and lengths
const videoFiles = Object.fromEntries(Object.entries(anim.VIDEO_DOWNLOADS).map(([k, f]) => [k, f.filename]));
for (const engine of Object.keys(anim.READY_MODELS)) {
  for (const task of ["i2v", "t2v"]) {
    const { workflow: g, frames } = anim.buildAnimateWorkflow({ engine, task, files: videoFiles, imageName: "a.png", prompt: "x", width: 512, height: 256, frames: 121 });
    assert.strictEqual(frames, 121);
    for (const [id, node] of Object.entries(g)) {
      for (const [key, v] of Object.entries(node.inputs)) {
        assert.ok(v !== undefined, `${engine} ${task} ${id}.${key} is empty`);
        if (Array.isArray(v)) assert.ok(g[v[0]], `${engine} ${task} ${id}.${key} points at a missing node`);
      }
    }
    assert.strictEqual("image" in g, task === "i2v");
    assert.strictEqual(Boolean(g.video.inputs.audio), Boolean(anim.READY_MODELS[engine].sound));
  }
}
for (const [engine, from] of [["ltx25", "model"], ["wan5b", "base"], ["wan5bturbo", "fast"]]) {
  const { workflow: g } = anim.buildAnimateWorkflow({ engine, task: "t2v", files: videoFiles, style: "s.safetensors", prompt: "x", width: 512, height: 256 });
  assert.deepStrictEqual(g.style.inputs.model, [from, 0]);
  const users = Object.entries(g).filter(([, x]) => x.inputs.model?.[0] === from).map(([id]) => id);
  assert.deepStrictEqual(users, ["style"], `${engine}: everything after the model goes through the style`);
}
const loras = ["ltx-2.5-clay.safetensors", "LTX23_anime.safetensors", "wan22_5b_flat.safetensors", "Wan2.2-I2V-A14B-x.safetensors", "wan2.1_old.safetensors", "h3-anime.safetensors", "mystery.safetensors", "sub/Wan22_TI2V_5B_Turbo_lora_rank_64_fp16.safetensors"];
assert.deepStrictEqual(anim.videoStyles(loras, "ltx25"), [loras[0], loras[6]]);
assert.deepStrictEqual(anim.videoStyles(loras, "wan5b"), [loras[2], loras[6]]);
assert.deepStrictEqual(anim.videoStyles(["mystery.safetensors"], "wan5b", () => "LTXV 2.5"), []);
assert.deepStrictEqual(anim.videoStyles(["wan_x.safetensors"], "wan5b", () => "Wan Video 14B t2v"), []);
const onlyVae = { ...videoFiles, ltxVae: null };
assert.deepStrictEqual(anim.missingVideoFiles(onlyVae, "ltx25").map(f => f.subfolder), ["vae"]);
assert.throws(() => anim.buildAnimateWorkflow({ engine: "ltx25", files: onlyVae, imageName: "a.png" }), /still needs ltx-2\.5-video-vae/);
const readyCaps = { comfyReachable: true, videoFiles, installedNodes: Object.fromEntries(anim.READY_MODELS.ltx25.nodes.map(n => [n, true])) };
assert.deepStrictEqual(anim.readyEngines(readyCaps).map(e => e.ready), [true, false, false], "an old ComfyUI without a model's nodes can't run it");
const tall = anim.planVideoGeneration({ task: "i2v", engine: "ltx25", durationSec: 4, size: "medium", ratio: 9 / 16 });
assert.ok(tall.height > tall.width && tall.width % 64 === 0 && tall.height % 64 === 0);
assert.deepStrictEqual([tall.segmentCount, tall.framesPerSegment, tall.fps], [1, 97, 24]);
const long = anim.planVideoGeneration({ task: "i2v", engine: "wan5bturbo", durationSec: 15, size: "small", ratio: 1 });
assert.ok(long.segmentCount === 3 && long.framesPerSegment === 121 && Math.abs(long.actualSec - 15) < 0.5);

// 10. Video step cache & SeedVR2 post-upscale
const wanCached = anim.buildAnimateWorkflow({
  engine: "wan",
  task: "i2v",
  imageName: "hero.png",
  prompt: "calm ocean waves",
  modelName: "wan2.1-i2v-14b-Q4_K_M.gguf",
  textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  cacheMode: "teacache",
  seedvr2: { enabled: true, blockSwap: 16, targetResolution: 1080 },
  installedNodes: { TeaCache: true, SeedVR2VideoUpscaler: true, CreateVideo: true, SaveVideo: true },
  width: 640,
  height: 384,
  frames: 41,
  fps: 16,
});
const cachedTypes = Object.values(wanCached.workflow).map(n => n.class_type);
assert.ok(cachedTypes.includes("TeaCache"));
assert.ok(cachedTypes.includes("SeedVR2VideoUpscaler"));
assert.strictEqual(Object.values(wanCached.workflow).find(n => n.class_type === "SeedVR2LoadDiTModel").inputs.blocks_to_swap, 16);

// 11. Video model classification & Wan checkpoint loading
assert.strictEqual(anim.classifyVideoModel("krea2_turbo_fp8_scaled.safetensors"), null);
assert.strictEqual(anim.classifyVideoModel("trellis_2_turbo_int8_convrot.safetensors"), null);
assert.strictEqual(anim.classifyVideoModel("ltx-2.5-22b-distilled-transformer-w4a8_convrot.safetensors").engine, "ltx25");
assert.strictEqual(anim.classifyVideoModel("wan2.2_ti2v_5B_fp16.safetensors").engine, "wan5b");
assert.deepStrictEqual(
  anim.classifyVideoModel("SnatchKiss High v11.safetensors", {
    civitaiBase: "Wan Video 2.2 I2V-A14B",
    modelName: "DaSiWa WAN 2.2 I2V 14B | Lightspeed | Safetensors",
  }),
  { engine: "wan", tasks: ["i2v"] }
);

const wanCkptWf = anim.buildAnimateWorkflow({
  engine: "wan",
  task: "i2v",
  imageName: "hero.png",
  prompt: "smooth motion",
  modelName: "SnatchKiss High v11.safetensors",
  modelInCheckpoints: true,
  textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  width: 640,
  height: 384,
  frames: 41,
  fps: 16,
});
const wanCkptTypes = Object.values(wanCkptWf.workflow).map(n => n.class_type);
assert.ok(wanCkptTypes.includes("CheckpointLoaderSimple"));
assert.ok(!wanCkptTypes.includes("UNETLoader"));
assert.ok(wanCkptTypes.includes("WanImageToVideo"));

// 12. GGUF custom node guards, Wan I2V-in-T2V guard, and SaveVideo webm format guard
assert.throws(
  () => anim.buildAnimateWorkflow({
    engine: "wan",
    task: "i2v",
    imageName: "hero.png",
    modelName: "Wan2_2-I2V-A14B-NSFW_fast_move-HIGH_Q8.gguf",
    textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
    vaeName: "wan_2.1_vae.safetensors",
    installedNodes: { UnetLoaderGGUF: false },
  }),
  /ComfyUI-GGUF/
);
assert.throws(
  () => anim.buildAnimateWorkflow({
    engine: "wan",
    task: "i2v",
    imageName: "hero.png",
    modelName: "wan2.1_i2v_14b_fp8.safetensors",
    textEncoder: "umt5_xxl_Q4_K_M.gguf",
    vaeName: "wan_2.1_vae.safetensors",
    installedNodes: { CLIPLoaderGGUF: false },
  }),
  /CLIPLoaderGGUF/
);
assert.deepStrictEqual(
  anim.classifyVideoModel("Wan2_2-I2V-A14B-NSFW_fast_move-HIGH_Q8.safetensors"),
  { engine: "wan", tasks: ["i2v"] }
);
assert.throws(
  () => anim.buildAnimateWorkflow({
    engine: "wan",
    task: "t2v",
    prompt: "ocean waves",
    modelName: "Wan2_2-I2V-A14B-NSFW_fast_move-HIGH_Q8.safetensors",
    textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
    vaeName: "wan_2.1_vae.safetensors",
  }),
  /From Image \(I2V\)/
);
const webmFallback = anim.buildAnimateWorkflow({
  engine: "wan",
  task: "t2v",
  prompt: "ocean waves",
  modelName: "wan2.1_t2v_1.3B_bf16.safetensors",
  textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  outputFormat: "webm",
  saveVideoFormats: ["auto", "mp4"],
  installedNodes: { CreateVideo: true, SaveVideo: true },
});
const webmFallbackTypes = Object.values(webmFallback.workflow).map(n => n.class_type);
assert.ok(!webmFallbackTypes.includes("SaveVideo"));
assert.ok(webmFallbackTypes.includes("SaveAnimatedWEBP"));

const webmVhs = anim.buildAnimateWorkflow({
  engine: "wan",
  task: "t2v",
  prompt: "ocean waves",
  modelName: "wan2.1_t2v_1.3B_bf16.safetensors",
  textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  outputFormat: "webm",
  saveVideoFormats: ["auto", "mp4"],
  installedNodes: { CreateVideo: true, SaveVideo: true, VHS_VideoCombine: true },
});
assert.ok(Object.values(webmVhs.workflow).some(n => n.class_type === "VHS_VideoCombine"));

// 13. Underscore Wan classification, prompt node titles, and SVD/AnimateDiff saveVideoFormats
assert.deepStrictEqual(anim.classifyVideoModel("my_wan2.1_1.3b.safetensors"), { engine: "wan", tasks: ["t2v", "i2v"] });
assert.deepStrictEqual(anim.classifyVideoModel("wan2.2_t2v_low_noise.safetensors"), { engine: "wan", tasks: ["t2v"] });
const wanTitles = Object.values(webmFallback.workflow).filter(n => n.class_type === "CLIPTextEncode").map(n => n._meta?.title);
assert.deepStrictEqual(wanTitles, ["Positive Prompt", "Negative Prompt"]);
const svdNoWebm = anim.buildAnimateWorkflow({
  engine: "svd",
  imageName: "init.png",
  modelName: "svd_xt.safetensors",
  outputFormat: "webm",
  saveVideoFormats: ["auto", "mp4"],
  installedNodes: { CreateVideo: true, SaveVideo: true },
});
assert.ok(!Object.values(svdNoWebm.workflow).some(n => n.class_type === "SaveVideo"));

// 14. GGUF live loaderLists validation (prevents UnetLoaderGGUF Value not in list [])
assert.throws(
  () => anim.buildAnimateWorkflow({
    engine: "wan",
    task: "i2v",
    imageName: "hero.png",
    modelName: "Wan2_2-I2V-A14B-NSFW_fast_move-HIGH_Q8(lightning_edition)V2.gguf",
    textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
    vaeName: "wan_2.1_vae.safetensors",
    installedNodes: { UnetLoaderGGUF: true },
    loaderLists: { UnetLoaderGGUF: [] },
  }),
  /models\/unet\//
);
assert.throws(
  () => anim.buildAnimateWorkflow({
    engine: "wan",
    task: "i2v",
    imageName: "hero.png",
    modelName: "wan2.1_i2v_14b_fp8.safetensors",
    textEncoder: "umt5_xxl_Q4_K_M.gguf",
    vaeName: "wan_2.1_vae.safetensors",
    installedNodes: { CLIPLoaderGGUF: true },
    loaderLists: { CLIPLoaderGGUF: [] },
  }),
  /models\/clip\//
);
const ggufListedOk = anim.buildAnimateWorkflow({
  engine: "wan",
  task: "i2v",
  imageName: "hero.png",
  modelName: "wan/Wan2_2-I2V-A14B-HIGH_Q8.gguf",
  textEncoder: "umt5_xxl_fp8_e4m3fn.safetensors",
  vaeName: "wan_2.1_vae.safetensors",
  installedNodes: { UnetLoaderGGUF: true },
  loaderLists: { UnetLoaderGGUF: ["wan\\Wan2_2-I2V-A14B-HIGH_Q8.gguf"] },
});
assert.ok(Object.values(ggufListedOk.workflow).some(n => n.class_type === "UnetLoaderGGUF"));

console.log("comfy-animate tests ok");
