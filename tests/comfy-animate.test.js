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

console.log("comfy-animate tests ok");
