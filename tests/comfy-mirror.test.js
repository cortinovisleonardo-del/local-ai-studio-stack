// Unit tests for SL Multitasker ComfyUI Mirror (LiteGraph reconciliation, bypass/mute filter, two-way sync, node lookup)
const assert = require("node:assert/strict");
const {
  NODE_DEFS,
  reconcileGraphPreservingPositions,
  filterActiveWorkflow,
  graphToStudioPatch,
  findCompatibleAddNodes,
} = require("../webui/studio-comfy-graph.js");
const { compileStudioWorkflow, compileMusicWorkflow } = require("../webui/studio-comfy-tools.js");
const { buildAnimateWorkflow } = require("../webui/studio-comfy-animate.js");

// 1. reconcileGraphPreservingPositions keeps user block coordinates, collapse, and bypass/mute flags
{
  const initialWf = compileStudioWorkflow({
    checkpoint: "sdxl.safetensors",
    family: "sdxl",
    prompt: "first prompt",
    negative: "blurry",
    width: 1024,
    height: 1024,
    steps: 20,
    cfg: 6.5,
    seed: 100,
  }).graph;
  const seeded = reconcileGraphPreservingPositions(null, initialWf);
  const ksEntry = Object.values(seeded.nodes).find(n => n.class_type === "KSampler");
  assert.ok(ksEntry, "KSampler present");
  ksEntry.x = 777;
  ksEntry.y = 333;
  ksEntry.collapsed = true;
  ksEntry.mode = 4; // bypassed

  const nextWf = compileStudioWorkflow({
    checkpoint: "sdxl.safetensors",
    family: "sdxl",
    prompt: "updated prompt",
    negative: "ugly",
    width: 832,
    height: 1216,
    steps: 30,
    cfg: 5.0,
    seed: 200,
  }).graph;
  const merged = reconcileGraphPreservingPositions(seeded, nextWf);
  const mergedKs = Object.values(merged.nodes).find(n => n.class_type === "KSampler");
  assert.equal(mergedKs.x, 777);
  assert.equal(mergedKs.y, 333);
  assert.equal(mergedKs.collapsed, true);
  assert.equal(mergedKs.mode, 4);
  assert.equal(mergedKs.inputs.steps, 30);
}

// 2. filterActiveWorkflow omits muted blocks and routes links around bypassed pass-through blocks
{
  const graphState = {
    nodes: {
      "1": { id: "1", class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sdxl.safetensors" }, mode: 0 },
      "2": { id: "2", class_type: "TeaCache", inputs: { model: ["1", 0], model_type: "sdxl" }, mode: 4 }, // bypassed!
      "3": { id: "3", class_type: "KSampler", inputs: { model: ["2", 0], seed: 1, steps: 20 }, mode: 0 },
      "4": { id: "4", class_type: "SaveImage", inputs: { filename_prefix: "muted", images: ["3", 0] }, mode: 2 }, // muted!
    },
  };
  const filtered = filterActiveWorkflow(graphState);
  assert.ok(!filtered["2"], "bypassed node excluded");
  assert.ok(!filtered["4"], "muted node excluded");
  assert.deepEqual(filtered["3"].inputs.model, ["1", 0], "Bypassed TeaCache passes MODEL link from node 1 directly to KSampler");
}

// 3. graphToStudioPatch reverse sync across Studio (Classic + FLUX.2 Klein + Qwen-Image Edit + TeaCache + SeedVR2)
{
  const built = compileStudioWorkflow({
    checkpoint: "flux-2-klein-9b.safetensors",
    family: "flux2klein",
    textEncoder: "qwen_3_8b.safetensors",
    vae: "flux2-vae.safetensors",
    prompt: "cyberpunk rooftop cafe",
    width: 1152,
    height: 896,
    steps: 8,
    cfg: 1.5,
    seed: 777,
    sampler: "euler",
    scheduler: "simple",
    loras: [{ name: "detail.safetensors", strengthModel: 0.75, strengthClip: 0.65, enabled: true }],
    cacheMode: "teacache",
    upscale: { enabled: true, mode: "seedvr2", blockSwap: true },
    installedNodes: { TeaCache: true, SeedVR2VideoUpscaler: true },
  }).graph;
  const patch = graphToStudioPatch(built, "simple");
  assert.equal(patch.prompt, "cyberpunk rooftop cafe");
  assert.equal(patch.steps, 8);
  assert.equal(patch.cfg, 1.5);
  assert.equal(patch.width, 1152);
  assert.equal(patch.height, 896);
  assert.equal(patch.seed, "777");
  assert.equal(patch.cacheMode, "teacache");
  assert.equal(patch.upscaleBlockSwap, true);
  assert.equal(patch.loras.length, 1);
  assert.equal(patch.loras[0].strengthModel, 0.75);
}

// 4. graphToStudioPatch reverse sync handles Qwen-Image Edit & CLIPSetLastLayer clipSkip
{
  const qwenWf = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "qwen_image_edit.safetensors" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: "qwen_2.5_vl_7b.safetensors", type: "qwen_image" } },
    "3": { class_type: "CLIPSetLastLayer", inputs: { clip: ["2", 0], stop_at_clip_layer: -3 } },
    "4": { class_type: "TextEncodeQwenImageEdit", inputs: { clip: ["3", 0], prompt: "make jacket crimson" } },
    "5": { class_type: "KSampler", inputs: { model: ["1", 0], positive: ["4", 0], steps: 20, cfg: 4, seed: 9 } },
  };
  const patch = graphToStudioPatch(qwenWf, "simple");
  assert.equal(patch.checkpoint, "qwen_image_edit.safetensors");
  assert.equal(patch.textEncoder, "qwen_2.5_vl_7b.safetensors");
  assert.equal(patch.clipSkip, 3);
  assert.equal(patch.prompt, "make jacket crimson");
}

// 5. graphToStudioPatch reverse sync covers Animate (LTXV) & Music (ACE-Step 1.5)
{
  const animWf = buildAnimateWorkflow({
    task: "i2v",
    engine: "ltxv",
    imageName: "start.png",
    modelName: "ltx-video.safetensors",
    textEncoder: "t5xxl.safetensors",
    vaeName: "ltx_vae.safetensors",
    prompt: "slow orbit pan",
    width: 640,
    height: 384,
    frames: 41,
    steps: 22,
    cfg: 3.5,
    motionStrength: 0.75,
    seed: 5150,
    cacheMode: "teacache",
    installedNodes: { TeaCache: true },
  }).workflow;
  const animPatch = graphToStudioPatch(animWf, "animate");
  assert.equal(animPatch.prompt, "slow orbit pan");
  assert.equal(animPatch.animSteps, 22);
  assert.equal(animPatch.animCfg, 3.5);
  assert.equal(animPatch.animStrength, 0.75);
  assert.equal(animPatch.animWidth, 640);
  assert.equal(animPatch.animHeight, 384);
  assert.equal(animPatch.animCacheMode, "teacache");

  const musicWf = compileMusicWorkflow({
    model: "ace_step_1.5.safetensors",
    tags: "chill lo-fi beats",
    lyrics: "[instrumental]",
    duration: 45,
    bpm: 92,
    steps: 10,
    cfg: 1.5,
    seed: 4242,
  }).graph;
  const musicPatch = graphToStudioPatch(musicWf, "music");
  assert.equal(musicPatch.musicModel, "ace_step_1.5.safetensors");
  assert.equal(musicPatch.prompt, "chill lo-fi beats");
  assert.equal(musicPatch.musicBpm, 92);
  assert.equal(musicPatch.musicDuration, 45);
  assert.equal(musicPatch.musicSteps, 10);
  assert.equal(musicPatch.musicCfg, 1.5);
}

// 6. findCompatibleAddNodes filters nodes accepting dragged socket types and NODE_DEFS includes modern nodes
{
  const forModel = findCompatibleAddNodes("MODEL").map(d => d.class_type);
  assert.ok(forModel.includes("KSampler"));
  assert.ok(forModel.includes("TeaCache"));
  assert.ok(forModel.includes("LoraLoader"));
  assert.ok(!forModel.includes("SaveImage"));

  for (const req of ["UNETLoader", "CLIPLoader", "TextEncodeQwenImageEdit", "TextEncodeAceStepAudio1.5", "SeedVR2VideoUpscaler", "FaceDetailer", "LTXVImgToVideo", "WanImageToVideo"]) {
    assert.ok(NODE_DEFS[req], `NODE_DEFS contains ${req}`);
  }
}

// 7. Muted TeaCache + active MagCache priority, CLIPLoaderGGUF sync, and animate negative prompt sync
{
  const cacheMix = {
    "1": { class_type: "TeaCache", mode: 2, inputs: {} },
    "2": { class_type: "MagCache", mode: 0, inputs: {} },
    "3": { class_type: "CLIPLoaderGGUF", inputs: { clip_name: "umt5_Q4_K_M.gguf" } },
  };
  const imgPatch = graphToStudioPatch(cacheMix, "simple");
  assert.equal(imgPatch.cacheMode, "magcache");
  assert.equal(imgPatch.textEncoder, "umt5_Q4_K_M.gguf");

  const animWfNeg = buildAnimateWorkflow({
    task: "i2v",
    engine: "wan",
    imageName: "start.png",
    modelName: "wan2.1_i2v_14b_fp8.safetensors",
    textEncoder: "umt5.safetensors",
    vaeName: "wan_2.1_vae.safetensors",
    prompt: "gentle rain",
    negative: "blurry, watermark",
    cacheMode: "magcache",
    installedNodes: { MagCache: true },
  }).workflow;
  const animPatchNeg = graphToStudioPatch(animWfNeg, "animate");
  assert.equal(animPatchNeg.prompt, "gentle rain");
  assert.equal(animPatchNeg.negative, "blurry, watermark");
  assert.equal(animPatchNeg.animCacheMode, "magcache");
}

console.log("comfy mirror tests ok");
