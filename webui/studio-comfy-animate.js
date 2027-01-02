// SL Multitasker: Hardware-aware T2V + I2V workflow builder, multi-segment planner, browser motion & stitcher.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerComfyAnimate = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CAMERA_PRESETS = Object.freeze([
    { id: "zoom-in", label: "Slow Zoom In", desc: "Smooth dolly push toward the subject" },
    { id: "zoom-out", label: "Reveal Zoom Out", desc: "Pulls back slowly to reveal the scene" },
    { id: "pan-right", label: "Cinematic Pan Right", desc: "Gentle lateral camera glide left-to-right" },
    { id: "pan-left", label: "Cinematic Pan Left", desc: "Gentle lateral camera glide right-to-left" },
    { id: "breathe", label: "Subtle Breathe & Drift", desc: "Living portrait float with gentle micro-motion" },
    { id: "orbit", label: "Parallax Orbit", desc: "Circular handheld sway with subtle depth feel" },
  ]);

  const DURATION_TIERS = Object.freeze({
    short: { id: "short", label: "2–5s Quick", minSec: 2, maxSec: 5, presets: [2, 3, 4, 5], defaultSec: 3 },
    medium: { id: "medium", label: "5–12s Extended", minSec: 5, maxSec: 12, presets: [6, 8, 10, 12], defaultSec: 8 },
    long: { id: "long", label: "15+s Long", minSec: 15, maxSec: 30, presets: [15, 20, 25, 30], defaultSec: 15 },
  });

  function clampInt(val, min, max, fallback) {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function alignDimension(val, multiple = 32, min = 256, max = 1280) {
    const step = Math.max(8, Number(multiple) || 32);
    const n = clampInt(val, min, max, min);
    const snapped = Math.round(n / step) * step;
    return Math.max(min, Math.min(max, snapped));
  }

  // ---------- Ready-made models: the app knows their files and settings ----------
  const LTX = "unsloth/LTX-2.5-GGUF", LTX_SMALL = "Winnougan/ltx-2.5-w4a8-convrot-int4-convrot-Winnougan-Blessing", WAN = "Comfy-Org/Wan-2.2";
  // The keys are also the names in the helper's _VIDEO_FILES.
  const VIDEO_DOWNLOADS = {
    ltxModel: { repo: LTX_SMALL, subfolder: "diffusion_models", filename: "ltx-2.5-22b-distilled-transformer-w4a8_convrot.safetensors", bytes: 12520292200 },
    ltxText: { repo: LTX_SMALL, subfolder: "text_encoders", filename: "gemma4-12b-with-proj-ltx-2.5-w4a8_convrot.safetensors", bytes: 10604323186 },
    ltxVae: { repo: LTX, subfolder: "vae", filename: "ltx-2.5-video-vae-conv-bf16.safetensors", bytes: 1452269922 },
    ltxSound: { repo: LTX, subfolder: "vae", filename: "ltx-2.5-audio-vae-bf16.safetensors", bytes: 364866540 },
    ltxUpscale: { repo: LTX, subfolder: "latent_upscale_models", filename: "ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", bytes: 995778752 },
    wanModel: { repo: WAN, folder: "split_files/diffusion_models", subfolder: "diffusion_models", filename: "wan2.2_ti2v_5B_fp16.safetensors", bytes: 9999658848 },
    wanTurbo: { repo: "Kijai/WanVideo_comfy", folder: "LoRAs/Wan22-Turbo", subfolder: "loras", filename: "Wan22_TI2V_5B_Turbo_lora_rank_64_fp16.safetensors", bytes: 332348584 },
    wanText: { repo: WAN, folder: "split_files/text_encoders", subfolder: "text_encoders", filename: "umt5_xxl_int8_convrot.safetensors", bytes: 5690749617 },
    wanVae: { repo: WAN, folder: "split_files/vae", subfolder: "vae", filename: "wan2.2_vae.safetensors", bytes: 1409400960 },
  };
  const SAVES = ["CreateVideo", "SaveVideo"];
  const READY_MODELS = {
    ltx25: {
      name: "LTX-2.5", civitai: "LTXV 2.5", sound: true, multiple: 64, files: ["ltxModel", "ltxText", "ltxVae", "ltxSound", "ltxUpscale"],
      nodes: ["LTXVDualCFGGuider", "LTXVImgToVideoInplace", "LTXVLatentUpsampler", "LTXVAudioVAEDecode", ...SAVES],
      note: "Makes the picture and the sound together. Say in the prompt what should be heard. If your PC has 16 GB of memory or less, close other apps first.",
      tip: "Write one flowing paragraph in the present tense: what moves and how, how the camera moves, and which sounds or spoken words are heard.",
    },
    wan5bturbo: {
      name: "Wan 2.2 5B Turbo", civitai: "Wan Video 2.2 TI2V-5B", multiple: 32, files: ["wanModel", "wanTurbo", "wanText", "wanVae"], nodes: ["Wan22ImageToVideoLatent", ...SAVES],
      note: "Needs only 4 steps. No sound.",
      tip: "Write two or three plain sentences: what moves and how, and how the camera moves.",
    },
    wan5b: {
      name: "Wan 2.2 5B", civitai: "Wan Video 2.2 TI2V-5B", multiple: 32, files: ["wanModel", "wanText", "wanVae"], nodes: ["Wan22ImageToVideoLatent", ...SAVES],
      note: "The original that Turbo speeds up. It takes 20 steps, so it's much slower. No sound.",
      tip: "Write two or three plain sentences: what moves and how, and how the camera moves.",
    },
  };
  const READY_FPS = 24, READY_FRAMES = 121;   // what these models were made for: 5 seconds at 24 pictures a second
  const CLIP_SIZES = { small: 0.15, medium: 0.4, large: 0.9 };   // megapixels
  const missingVideoFiles = (files = {}, id = "ltx25") => (READY_MODELS[id]?.files || []).filter(k => !files?.[k]).map(k => VIDEO_DOWNLOADS[k]);

  // The downloaded style add-ons (LoRAs) that can work with a ready-made model. One that doesn't say what it's for is offered too.
  // baseOf gives Civitai's name for the model it was made for, or "" when that isn't known.
  function videoStyles(loras, engine, baseOf = () => "") {
    const other = "hunyuan|minimax|(^|[^a-z])h3([^a-z]|$)|";
    const wrong = new RegExp(other + (engine === "ltx25" ? "wan[-_ ]?(video|[23])|ltx[a-z]*[-_ ]?(0|2[._]?[0-4])" : "ltx|14b|1[._]3b|wan[-_ ]?(video[-_ ]?)?2?[._]?1"), "i");
    return loras.filter(x => !/wan22_ti2v_5b_turbo_lora|ic-lora/i.test(x) && !wrong.test(x) && ["", READY_MODELS[engine].civitai].includes(baseOf(x)));
  }

  // The ready-made models in the form that the helper reports the other engines in.
  function readyEngines(caps) {
    return Object.entries(READY_MODELS).map(([id, m]) => {
      const supported = !caps?.comfyReachable || m.nodes.every(n => caps.installedNodes?.[n]);
      const ready = supported && !missingVideoFiles(caps?.videoFiles, id).length;
      return { id, label: m.name, supported, ready, i2vReady: ready, t2vReady: ready };
    });
  }

  // About this many megapixels in the shape of the picture.
  function clipSize(size, ratio, multiple) {
    const area = (CLIP_SIZES[size] || CLIP_SIZES.small) * 1e6, r = clampNum(ratio, 0.4, 2.5, 16 / 9);
    const snap = v => Math.max(4, Math.round(v / multiple)) * multiple;
    return { width: snap(Math.sqrt(area * r)), height: snap(Math.sqrt(area / r)) };
  }

  // ComfyUI's own templates for LTX-2.5 and Wan 2.2 5B, with the prompt enhancer left out.
  function buildReadyWorkflow(params) {
    const { engine, task, files = {}, style, width, height, frames, seed, prompt, negative, imageName } = params;
    const n = (class_type, inputs) => ({ class_type, inputs });
    const g = {
      ...(task === "i2v" && {
        image: n("LoadImage", { image: imageName }),
        start: n("ImageScale", { image: ["image", 0], upscale_method: "lanczos", width, height, crop: "center" }),
      }),
    };
    if (engine === "ltx25") {
      const guide = () => n("LTXVDualCFGGuider", { model: [style ? "style" : "model", 0], positive: ["timed", 0], negative: ["timed", 1], video_cfg: 1, audio_cfg: 1 });
      const sample = (guider, noise, sigmas, latent) => n("SamplerCustomAdvanced", { noise: [noise, 0], guider: [guider, 0], sampler: ["sampler", 0], sigmas: [sigmas, 0], latent_image: [latent, 0] });
      // Puts the picture in the first frame. A video from text goes on without it.
      const begin = (latent, strength) => n("LTXVImgToVideoInplace", { vae: ["vae", 0], image: ["soft", 0], latent, strength, bypass: false });
      const first = task === "i2v" ? ["begin", 0] : ["empty", 0], second = task === "i2v" ? ["beginLarge", 0] : ["larger", 0];
      Object.assign(g, {
        model: n("UNETLoader", { unet_name: files.ltxModel, weight_dtype: "default" }),
        clip: n("CLIPLoader", { clip_name: files.ltxText, type: "ltxv", device: "default" }),
        vae: n("VAELoader", { vae_name: files.ltxVae }),
        soundVae: n("VAELoader", { vae_name: files.ltxSound }),
        upscaler: n("LatentUpscaleModelLoader", { model_name: files.ltxUpscale }),
        positive: n("CLIPTextEncode", { text: prompt, clip: ["clip", 0] }),
        negative: n("CLIPTextEncode", { text: negative, clip: ["clip", 0] }),
        timed: n("LTXVConditioning", { positive: ["positive", 0], negative: ["negative", 0], frame_rate: READY_FPS }),
        sampler: n("KSamplerSelect", { sampler_name: "euler_ancestral" }),
        // 1. Half the size
        empty: n("EmptyLTXVLatentVideo", { width: width / 2, height: height / 2, length: frames, batch_size: 1 }),
        emptySound: n("LTXVEmptyLatentAudio", { audio_vae: ["soundVae", 0], frames_number: frames, frame_rate: READY_FPS, batch_size: 1 }),
        ...(task === "i2v" && { soft: n("LTXVPreprocess", { image: ["start", 0], img_compression: 18 }), begin: begin(["empty", 0], 0.7) }),
        both: n("LTXVConcatAVLatent", { video_latent: first, audio_latent: ["emptySound", 0] }),
        noise: n("RandomNoise", { noise_seed: seed }),
        steps: n("ManualSigmas", { sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0" }),
        guide: guide(),
        draft: sample("guide", "noise", "steps", "both"),
        draftParts: n("LTXVSeparateAVLatent", { av_latent: ["draft", 0] }),
        // 2. The full size
        larger: n("LTXVLatentUpsampler", { samples: ["draftParts", 0], upscale_model: ["upscaler", 0], vae: ["vae", 0] }),
        ...(task === "i2v" && { beginLarge: begin(["larger", 0], 1) }),
        bothLarge: n("LTXVConcatAVLatent", { video_latent: second, audio_latent: ["draftParts", 1] }),
        noiseLarge: n("RandomNoise", { noise_seed: seed + 1 }),
        stepsLarge: n("ManualSigmas", { sigmas: "0.85, 0.7250, 0.4219, 0.0" }),
        guideLarge: guide(),
        final: sample("guideLarge", "noiseLarge", "stepsLarge", "bothLarge"),
        parts: n("LTXVSeparateAVLatent", { av_latent: ["final", 0] }),
        frames: n("VAEDecodeTiled", { samples: ["parts", 0], vae: ["vae", 0], tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 16 }),
        sound: n("LTXVAudioVAEDecode", { samples: ["parts", 1], audio_vae: ["soundVae", 0] }),
        video: n("CreateVideo", { images: ["frames", 0], audio: ["sound", 0], fps: READY_FPS }),
      });
    } else {
      const turbo = engine === "wan5bturbo";
      Object.assign(g, {
        base: n("UNETLoader", { unet_name: files.wanModel, weight_dtype: "default" }),
        ...(turbo && { fast: n("LoraLoaderModelOnly", { model: ["base", 0], lora_name: files.wanTurbo, strength_model: 1 }) }),
        model: n("ModelSamplingSD3", { model: [style ? "style" : turbo ? "fast" : "base", 0], shift: turbo ? 5 : 8 }),
        clip: n("CLIPLoader", { clip_name: files.wanText, type: "wan", device: "default" }),
        vae: n("VAELoader", { vae_name: files.wanVae }),
        positive: n("CLIPTextEncode", { text: prompt, clip: ["clip", 0] }),
        negative: n("CLIPTextEncode", { text: negative, clip: ["clip", 0] }),
        latent: n("Wan22ImageToVideoLatent", { vae: ["vae", 0], width, height, length: frames, batch_size: 1, ...(task === "i2v" && { start_image: ["start", 0] }) }),
        final: n("KSampler", { model: ["model", 0], positive: ["positive", 0], negative: ["negative", 0], latent_image: ["latent", 0], seed, steps: turbo ? 4 : 20, cfg: turbo ? 1 : 5, sampler_name: turbo ? "euler" : "uni_pc", scheduler: "simple", denoise: 1 }),
        frames: n("VAEDecode", { samples: ["final", 0], vae: ["vae", 0] }),
        video: n("CreateVideo", { images: ["frames", 0], fps: READY_FPS }),
      });
    }
    if (style) g.style = n("LoraLoaderModelOnly", { model: [g.fast ? "fast" : g.base ? "base" : "model", 0], lora_name: style, strength_model: 1 });
    g.save = n("SaveVideo", { video: ["video", 0], filename_prefix: "SLM_Video", format: "mp4", codec: "auto" });
    return g;
  }

  function clampFramesForEngine(frames, engineId) {
    const f = clampInt(frames, 8, 161, 41);
    if (READY_MODELS[engineId]) {
      // 8*n + 1 frames suits LTX-2.5 as well as Wan's 4*n + 1
      return Math.min(READY_FRAMES, Math.max(1, Math.round((f - 1) / 8)) * 8 + 1);
    }
    if (engineId === "ltxv") {
      // LTX-Video uses 8*n + 1 frames
      const n = Math.max(1, Math.round((f - 1) / 8));
      return Math.min(161, n * 8 + 1);
    }
    if (engineId === "wan") {
      // Wan 2.1 / 2.2 uses 4*n + 1 frames
      const n = Math.max(4, Math.round((f - 1) / 4));
      return Math.min(129, n * 4 + 1);
    }
    if (engineId === "svd") {
      return Math.max(14, Math.min(25, f));
    }
    if (engineId === "animatediff") {
      return Math.max(8, Math.min(32, f));
    }
    return f;
  }

  function splitPromptBeats(prompt, count = 1) {
    const n = Math.max(1, Math.min(12, Math.round(Number(count) || 1)));
    const raw = String(prompt || "").trim();
    if (!raw) return Array.from({ length: n }, () => "");
    const parts = raw
      .split(/\r?\n|\s*\|\s*/g)
      .map(s => s.trim())
      .filter(Boolean);
    if (!parts.length) return Array.from({ length: n }, () => raw);
    if (parts.length >= n) return parts.slice(0, n);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(parts[Math.min(parts.length - 1, Math.floor((i * parts.length) / n))]);
    }
    return out;
  }

  function recommendAnimatePreset(caps, opts = {}) {
    const c = caps && typeof caps === "object" ? caps : {};
    const task = opts.task === "t2v" ? "t2v" : "i2v";
    const tier = c.tier || "entry";
    const safe = c.safePreset || { width: 512, height: 320, frames: 25, fps: 12, steps: 18 };
    const engines = Array.isArray(c.engines) ? c.engines : [];
    const readyList = engines.filter(e => (task === "t2v" ? Boolean(e.t2vReady) : Boolean(e.i2vReady ?? e.ready)));

    const preferredOrder = Object.keys(READY_MODELS).concat(task === "t2v"
      ? (tier === "high" ? ["wan", "ltxv", "animatediff"] : ["ltxv", "wan", "animatediff"])
      : (tier === "high" ? ["wan", "ltxv", "svd", "animatediff"] : ["ltxv", "wan", "svd", "animatediff"]));

    let readyEngine = null;
    for (const id of preferredOrder) {
      const hit = readyList.find(e => e.id === id);
      if (hit) { readyEngine = hit; break; }
    }

    let recommendedEngine = readyEngine?.id || (tier === "low" ? "canvas" : "ltx25");
    if (task === "t2v" && recommendedEngine === "svd") recommendedEngine = "ltxv";
    const safeFrames = clampFramesForEngine(safe.frames || 41, recommendedEngine === "canvas" ? "ltxv" : recommendedEngine);
    const gpuName = String(c.gpuName || "Detected GPU");
    const vramGB = Number(c.vramGB) || 0;
    const steps = clampInt(safe.steps, 8, 40, tier === "high" ? 24 : 20);
    const cfg = recommendedEngine === "ltxv" ? 3.0 : recommendedEngine === "wan" ? 6.0 : recommendedEngine === "svd" ? 2.5 : 7.0;

    return {
      task,
      tier,
      tierLabel: c.tierLabel || "Hardware detected",
      gpuName,
      vramGB,
      readyEngine,
      recommendedEngine,
      safeWidth: alignDimension(safe.width || 512, 32, 256, 1024),
      safeHeight: alignDimension(safe.height || 320, 32, 256, 1024),
      safeFrames,
      safeFps: clampInt(safe.fps, 6, 30, 16),
      steps,
      cfg,
    };
  }

  function evaluateComfyModeUnload(prev = {}, next = {}) {
    const prevMode = String(prev.mode || "simple");
    const nextMode = String(next.mode || prevMode);
    const prevEngine = String(prev.animEngine || "canvas");
    const nextEngine = String(next.animEngine || prevEngine);
    const loaded = String(prev.loadedPipeline || "");
    const hadStillConfig = Boolean(prev.checkpoint || prev.hasTools || loaded.startsWith("simple:"));
    const prevVideoActive = prevEngine !== "canvas" && Boolean(
      prev.animModel || prev.animCkpt || loaded.startsWith("anim:")
    );

    if (prevMode !== "animate" && nextMode === "animate") {
      if (hadStillConfig) {
        return { unload: true, label: "image model", reason: "mode-to-animate" };
      }
      return { unload: false, label: "", reason: "" };
    }

    if (prevMode === "animate" && nextMode !== "animate") {
      if (prevVideoActive) {
        return { unload: true, label: "video model", reason: "mode-from-animate" };
      }
      return { unload: false, label: "", reason: "" };
    }

    if (nextMode === "animate" && prevEngine !== nextEngine && prevVideoActive) {
      return { unload: true, label: "video model", reason: "engine-switch" };
    }

    return { unload: false, label: "", reason: "" };
  }

  function maxSafeFramesPerSegment(engineId, tier) {
    if (engineId === "svd") return 25;
    if (engineId === "animatediff") return tier === "high" ? 32 : tier === "mid" ? 24 : 16;
    if (engineId === "wan") {
      if (tier === "high") return 81;
      if (tier === "mid") return 57;
      return 37;
    }
    // ltxv default
    if (tier === "high") return 97;
    if (tier === "mid") return 65;
    return 49;
  }

  function planVideoGeneration(params = {}, caps = {}) {
    const task = params.task === "t2v" ? "t2v" : "i2v";
    const rawEng = String(params.engine || "canvas").toLowerCase();
    const engine = (task === "t2v" && rawEng === "svd") ? "ltxv" : rawEng;
    const tier = caps?.tier || "entry";
    const durationSec = clampNum(params.durationSec, 1.5, 35, 3.0);
    const ready = READY_MODELS[engine];
    if (ready) {
      const total = Math.round(durationSec * READY_FPS);
      const segmentCount = Math.max(1, Math.ceil((total - 1) / (READY_FRAMES - 1)));
      const framesPerSegment = clampFramesForEngine(total / segmentCount + 1, engine);
      return {
        task, engine, durationSec, fps: READY_FPS, segmentCount, framesPerSegment, useTiledVae: false,
        ...clipSize(params.size, params.ratio, ready.multiple),
        totalFrames: framesPerSegment * segmentCount,
        actualSec: Number((framesPerSegment * segmentCount / READY_FPS).toFixed(1)),
        beats: splitPromptBeats(params.prompt, segmentCount),
        strategy: segmentCount > 1 ? `${segmentCount} scenes, joined` : "One scene",
      };
    }
    const fps = clampInt(params.fps, 6, 60, engine === "canvas" ? 24 : 16);
    const rawW = Number(params.width) || (caps?.safePreset?.width) || 640;
    const rawH = Number(params.height) || (caps?.safePreset?.height) || 384;
    const mult = engine === "svd" || engine === "animatediff" ? 64 : engine === "wan" ? 16 : 32;

    // For extended/long clips on entry/mid GPUs, tighten spatial cap to prevent OOM
    let maxEdge = 1024;
    if (engine !== "canvas") {
      if (tier === "low" || tier === "entry") maxEdge = durationSec > 5 ? 512 : 640;
      else if (tier === "mid") maxEdge = durationSec > 12 ? 640 : 768;
    }
    const scaleDown = Math.max(rawW, rawH) > maxEdge ? maxEdge / Math.max(rawW, rawH) : 1;
    const width = alignDimension(rawW * scaleDown, mult, 256, 1280);
    const height = alignDimension(rawH * scaleDown, mult, 256, 1280);

    if (engine === "canvas") {
      return {
        task,
        engine,
        durationSec,
        actualSec: Number(durationSec.toFixed(1)),
        fps,
        width,
        height,
        totalFrames: Math.round(durationSec * fps),
        segmentCount: 1,
        framesPerSegment: Math.round(durationSec * fps),
        useTiledVae: false,
        beats: splitPromptBeats(params.prompt, Math.max(1, Math.min(6, Math.round(durationSec / 4)))),
        strategy: durationSec > 12 ? "Single-pass multi-beat browser render (0 VRAM)" : "Instant browser render (0 VRAM)",
      };
    }

    const perSegCap = maxSafeFramesPerSegment(engine, tier);
    const rawTotal = Math.max(8, Math.round(durationSec * fps));
    const segmentCount = Math.max(1, Math.min(10, Math.ceil(rawTotal / perSegCap)));
    const targetPerSeg = Math.ceil(rawTotal / segmentCount);
    const framesPerSegment = clampFramesForEngine(Math.min(perSegCap, targetPerSeg), engine);
    const totalFrames = framesPerSegment * segmentCount;
    const actualSec = Number((totalFrames / Math.max(6, fps)).toFixed(1));

    const hasTiled = caps?.hasTiledVae !== false && caps?.installedNodes?.VAEDecodeTiled !== false;
    const highMemLoad = durationSec > 5 || segmentCount > 1 || tier === "low" || (width * height * framesPerSegment > 640 * 384 * 49);
    const useTiledVae = Boolean(hasTiled && highMemLoad && engine !== "svd");

    const beats = splitPromptBeats(params.prompt, segmentCount);
    const strategy = segmentCount > 1
      ? `${segmentCount}×${(framesPerSegment / fps).toFixed(1)}s chained segments (${framesPerSegment}f/pass)`
      : `Single pass · ${framesPerSegment}f`;

    return {
      task,
      engine,
      durationSec,
      actualSec,
      fps,
      width,
      height,
      totalFrames,
      segmentCount,
      framesPerSegment,
      useTiledVae,
      beats,
      strategy,
    };
  }

  function appendVideoDecoder(graph, nextIdFn, samplesRef, vaeRef, useTiled) {
    const decId = nextIdFn();
    if (useTiled) {
      graph[decId] = {
        class_type: "VAEDecodeTiled",
        inputs: {
          samples: samplesRef,
          vae: vaeRef,
          tile_size: 512,
          overlap: 64,
          temporal_size: 32,
          temporal_overlap: 8,
        },
      };
    } else {
      graph[decId] = {
        class_type: "VAEDecode",
        inputs: { samples: samplesRef, vae: vaeRef },
      };
    }
    return [decId, 0];
  }

  function injectVideoSpeedCache(graph, nextIdFn, modelRef, params = {}) {
    const mode = String(params.cacheMode || "none").toLowerCase().trim();
    if (!mode || mode === "none") return modelRef;
    const nodes = params.installedNodes || {};
    if (mode === "forecast" && nodes.ForecastCache) {
      const id = nextIdFn();
      graph[id] = {
        class_type: "ForecastCache",
        inputs: {
          model: modelRef,
          reuse_threshold: clampNum(params.cacheThresh, 0.05, 0.6, 0.20),
          start_percent: 0.15,
          end_percent: 0.95,
          max_skip: 2,
        },
      };
      return [id, 0];
    }
    if (mode === "wavespeed" && nodes.ApplyFBCacheOnModel) {
      const id = nextIdFn();
      graph[id] = {
        class_type: "ApplyFBCacheOnModel",
        inputs: {
          model: modelRef,
          object_to_patch: "diffusion_model",
          residual_diff_threshold: clampNum(params.cacheThresh, 0.01, 0.4, 0.12),
          start: 0.0,
          end: 1.0,
          max_consecutive_cache_hits: -1,
        },
      };
      return [id, 0];
    }
    if (mode === "teacache" && nodes.TeaCache) {
      const id = nextIdFn();
      graph[id] = {
        class_type: "TeaCache",
        inputs: {
          model: modelRef,
          model_type: String(params.engine || "wan"),
          rel_l1_thresh: clampNum(params.cacheThresh, 0.05, 0.8, 0.25),
          start_percent: 0.1,
          end_percent: 1.0,
          cache_device: "cuda",
        },
      };
      return [id, 0];
    }
    if (mode === "magcache" && nodes.MagCache) {
      const id = nextIdFn();
      graph[id] = {
        class_type: "MagCache",
        inputs: {
          model: modelRef,
          magcache_thresh: clampNum(params.cacheThresh, 0.02, 0.6, 0.12),
          start_step: 2,
          retention_ratio: 0.2,
        },
      };
      return [id, 0];
    }
    if (mode === "easycache" && nodes.EasyCache) {
      const id = nextIdFn();
      graph[id] = {
        class_type: "EasyCache",
        inputs: {
          model: modelRef,
          reuse_threshold: clampNum(params.cacheThresh, 0.05, 0.6, 0.20),
          start_percent: 0.15,
          end_percent: 0.95,
        },
      };
      return [id, 0];
    }
    return modelRef;
  }

  function appendSeedVR2VideoUpscale(graph, nextIdFn, imagesRef, params = {}) {
    const sv = params.seedvr2;
    if (!sv?.enabled || !params.installedNodes?.SeedVR2VideoUpscaler) return imagesRef;
    const ditId = nextIdFn();
    graph[ditId] = {
      class_type: "SeedVR2LoadDiTModel",
      inputs: {
        model: String(sv.model || "seedvr2_ema_3b_fp8_e4m3fn.safetensors").trim(),
        device: "cuda:0",
        blocks_to_swap: sv.blockSwap ? clampInt(sv.blockSwap, 1, 36, 16) : 0,
        offload_device: "cpu",
      },
    };
    const vaeId = nextIdFn();
    graph[vaeId] = {
      class_type: "SeedVR2LoadVAEModel",
      inputs: {
        model: String(sv.vae || "ema_vae_fp16.safetensors").trim(),
        device: "cuda:0",
        encode_tiled: Boolean(sv.blockSwap),
        decode_tiled: Boolean(sv.blockSwap),
      },
    };
    const upId = nextIdFn();
    graph[upId] = {
      class_type: "SeedVR2VideoUpscaler",
      inputs: {
        image: imagesRef,
        dit: [ditId, 0],
        vae: [vaeId, 0],
        seed: clampInt(params.seed, 0, 2147483647, 42),
        resolution: clampInt(sv.targetResolution || (Math.max(params.width || 640, params.height || 384) * 2), 480, 2160, 1080),
        batch_size: clampInt(sv.batchSize, 1, 17, 5),
        color_correction: "lab",
      },
    };
    return [upId, 0];
  }

  function isListedInLoader(name, list) {
    if (!Array.isArray(list)) return true;
    const norm = String(name || "").replace(/\\/g, "/").toLowerCase();
    return list.some(x => String(x || "").replace(/\\/g, "/").toLowerCase() === norm);
  }

  function appendVideoSaver(graph, nextIdFn, imagesRef, opts = {}) {
    const fps = clampInt(opts.fps, 6, 60, 16);
    const fmt = String(opts.outputFormat || "webp").toLowerCase();
    const prefix = String(opts.prefix || "SLM_Anim").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "SLM_Anim";
    const nodes = opts.installedNodes || {};

    const svFormats = Array.isArray(opts.saveVideoFormats) ? opts.saveVideoFormats.map(x => String(x).toLowerCase()) : [];
    const saveVideoSupportsFmt = fmt === "mp4" || svFormats.includes(fmt);
    if ((fmt === "mp4" || fmt === "webm") && nodes.CreateVideo && nodes.SaveVideo && saveVideoSupportsFmt) {
      const cvId = nextIdFn();
      graph[cvId] = {
        class_type: "CreateVideo",
        inputs: { images: imagesRef, fps },
      };
      const svId = nextIdFn();
      graph[svId] = {
        class_type: "SaveVideo",
        inputs: {
          video: [cvId, 0],
          filename_prefix: prefix,
          format: fmt,
          codec: "auto",
        },
      };
      return graph;
    }

    if ((fmt === "mp4" || fmt === "webm") && nodes.VHS_VideoCombine) {
      const vhsId = nextIdFn();
      graph[vhsId] = {
        class_type: "VHS_VideoCombine",
        inputs: {
          images: imagesRef,
          frame_rate: fps,
          loop_count: 0,
          filename_prefix: prefix,
          format: fmt === "webm" ? "video/webm" : "video/h264-mp4",
          pingpong: false,
          save_output: true,
        },
      };
      return graph;
    }

    const webpId = nextIdFn();
    graph[webpId] = {
      class_type: "SaveAnimatedWEBP",
      inputs: {
        images: imagesRef,
        filename_prefix: prefix,
        fps,
        lossless: false,
        quality: 88,
        method: "default",
      },
    };
    return graph;
  }

  function buildAnimateWorkflow(params = {}) {
    const engine = String(params.engine || "ltxv").toLowerCase();
    const task = params.task === "t2v" ? "t2v" : "i2v";
    const imageName = String(params.imageName || "").trim();
    if (task === "i2v" && !imageName) throw new Error("Choose a start image to animate first.");
    if (task === "t2v" && engine === "svd") {
      throw new Error("SVD XT requires a start image. Switch to From Image (I2V), or pick LTX-Video / Wan / AnimateDiff for Text-to-Video.");
    }

    const seed = Number.isFinite(Number(params.seed)) && Number(params.seed) >= 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 2147483647);
    const positive = String(params.prompt || "").trim() || (task === "t2v"
      ? "cinematic scene with smooth natural motion, soft lighting, high detail"
      : "smooth natural motion, gentle camera movement, high quality");
    const negative = String(params.negative || "").trim() || "low quality, blurry, jitter, static freeze, distorted";
    if (READY_MODELS[engine]) {
      const missing = missingVideoFiles(params.files, engine);
      if (missing.length) throw new Error(`${READY_MODELS[engine].name} still needs ${missing[0].filename}.`);
      const { width, height } = params, frames = clampFramesForEngine(params.frames || READY_FRAMES, engine);
      const workflow = buildReadyWorkflow({ engine, task, files: params.files, style: params.style, width, height, frames, seed, prompt: positive, negative, imageName });
      return { workflow, width, height, frames, seed, engine, task, useTiledVae: false };
    }
    const fps = clampInt(params.fps, 6, 30, 16);
    const frames = clampFramesForEngine(params.frames || 41, engine);
    const steps = clampInt(params.steps, 4, 60, 20);
    const cfg = clampNum(params.cfg, 0.5, 20, engine === "ltxv" ? 3.0 : engine === "wan" ? 6.0 : 2.5);
    const strength = clampNum(params.motionStrength ?? params.strength ?? 0.85, 0.1, 1.0, 0.85);
    const sampler = String(params.sampler || "euler").trim() || "euler";
    const scheduler = String(params.scheduler || "normal").trim() || "normal";
    const useTiledVae = Boolean(params.useTiledVae && params.installedNodes?.VAEDecodeTiled !== false);

    let nid = 1;
    const nextId = () => String(nid++);
    const graph = {};

    let loadImgId = null;
    if (task === "i2v") {
      loadImgId = nextId();
      graph[loadImgId] = { class_type: "LoadImage", inputs: { image: imageName } };
    }

    if (engine === "ltxv") {
      const width = alignDimension(params.width || 640, 32, 256, 1280);
      const height = alignDimension(params.height || 384, 32, 256, 1280);
      const modelName = String(params.modelName || "").trim();
      const textEncoder = String(params.textEncoder || "").trim();
      const vaeName = String(params.vaeName || "").trim();
      if (!modelName) throw new Error("Select an LTX-Video model first.");
      if (!textEncoder) throw new Error("Select a T5-XXL text encoder for LTX-Video.");

      let modelRef;
      let vaeRef;
      if (/\.gguf$/i.test(modelName)) {
        if (params.installedNodes?.UnetLoaderGGUF === false) {
          throw new Error("GGUF video models require the ComfyUI-GGUF custom node (UnetLoaderGGUF). Install ComfyUI-GGUF or choose a .safetensors model.");
        }
        if (Array.isArray(params.loaderLists?.UnetLoaderGGUF) && !isListedInLoader(modelName, params.loaderLists.UnetLoaderGGUF)) {
          throw new Error(`ComfyUI's UnetLoaderGGUF does not list "${modelName}" yet (${params.loaderLists.UnetLoaderGGUF.length} file(s) visible). Move it into ComfyUI's models/unet/ folder (not checkpoints/ or diffusion_models/) and restart ComfyUI.`);
        }
        const uId = nextId();
        graph[uId] = { class_type: "UnetLoaderGGUF", inputs: { unet_name: modelName } };
        modelRef = [uId, 0];
      } else if (params.modelInCheckpoints) {
        const cId = nextId();
        graph[cId] = { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: modelName } };
        modelRef = [cId, 0];
        vaeRef = [cId, 2];
      } else {
        const uId = nextId();
        graph[uId] = { class_type: "UNETLoader", inputs: { unet_name: modelName, weight_dtype: "default" } };
        modelRef = [uId, 0];
      }

      if (vaeName) {
        const vId = nextId();
        graph[vId] = { class_type: "VAELoader", inputs: { vae_name: vaeName } };
        vaeRef = [vId, 0];
      }
      if (!vaeRef) throw new Error("Select an LTX-Video VAE (or LTX checkpoint with built-in VAE).");

      if (/\.gguf$/i.test(textEncoder)) {
        if (params.installedNodes?.CLIPLoaderGGUF === false) {
          throw new Error("GGUF text encoders require the ComfyUI-GGUF custom node (CLIPLoaderGGUF). Install ComfyUI-GGUF or pick a .safetensors encoder.");
        }
        if (Array.isArray(params.loaderLists?.CLIPLoaderGGUF) && !isListedInLoader(textEncoder, params.loaderLists.CLIPLoaderGGUF)) {
          throw new Error(`ComfyUI's CLIPLoaderGGUF does not list "${textEncoder}" yet (${params.loaderLists.CLIPLoaderGGUF.length} file(s) visible). Move it into ComfyUI's models/clip/ folder and restart ComfyUI.`);
        }
      }
      const clipId = nextId();
      graph[clipId] = {
        class_type: /\.gguf$/i.test(textEncoder) ? "CLIPLoaderGGUF" : "CLIPLoader",
        inputs: { clip_name: textEncoder, type: "ltxv" },
      };

      const posId = nextId();
      graph[posId] = { class_type: "CLIPTextEncode", inputs: { text: positive, clip: [clipId, 0] }, _meta: { title: "Positive Prompt" } };
      const negId = nextId();
      graph[negId] = { class_type: "CLIPTextEncode", inputs: { text: negative, clip: [clipId, 0] }, _meta: { title: "Negative Prompt" } };

      let condPosRef = [posId, 0];
      let condNegRef = [negId, 0];
      let latentRef;

      if (task === "t2v") {
        const latId = nextId();
        graph[latId] = {
          class_type: "EmptyLTXVLatentVideo",
          inputs: { width, height, length: frames, batch_size: 1 },
        };
        latentRef = [latId, 0];
      } else {
        const i2vId = nextId();
        graph[i2vId] = {
          class_type: "LTXVImgToVideo",
          inputs: {
            positive: condPosRef,
            negative: condNegRef,
            vae: vaeRef,
            image: [loadImgId, 0],
            width,
            height,
            length: frames,
            batch_size: 1,
            strength,
          },
        };
        condPosRef = [i2vId, 0];
        condNegRef = [i2vId, 1];
        latentRef = [i2vId, 2];
      }

      if (params.installedNodes?.LTXVConditioning) {
        const condId = nextId();
        graph[condId] = {
          class_type: "LTXVConditioning",
          inputs: { positive: condPosRef, negative: condNegRef, frame_rate: fps },
        };
        condPosRef = [condId, 0];
        condNegRef = [condId, 1];
      }

      modelRef = injectVideoSpeedCache(graph, nextId, modelRef, params);

      const ksId = nextId();
      graph[ksId] = {
        class_type: "KSampler",
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: sampler,
          scheduler,
          denoise: 1.0,
          model: modelRef,
          positive: condPosRef,
          negative: condNegRef,
          latent_image: latentRef,
        },
      };

      let decodedRef = appendVideoDecoder(graph, nextId, [ksId, 0], vaeRef, useTiledVae);
      decodedRef = appendSeedVR2VideoUpscale(graph, nextId, decodedRef, { ...params, width, height, seed });
      appendVideoSaver(graph, nextId, decodedRef, {
        fps,
        outputFormat: params.outputFormat,
        saveVideoFormats: params.saveVideoFormats,
        installedNodes: params.installedNodes,
        prefix: task === "t2v" ? "SLM_LTXV_T2V" : "SLM_LTXV",
      });
      return { workflow: graph, width, height, frames, seed, engine, task, useTiledVae };
    }

    if (engine === "wan") {
      const width = alignDimension(params.width || 640, 16, 256, 1280);
      const height = alignDimension(params.height || 384, 16, 256, 1280);
      const modelName = String(params.modelName || "").trim();
      const textEncoder = String(params.textEncoder || "").trim();
      const vaeName = String(params.vaeName || "").trim();
      const clipVision = String(params.clipVision || "").trim();
      if (!modelName) throw new Error(task === "t2v" ? "Select a Wan Text-to-Video model first." : "Select a Wan Image-to-Video model first.");
      if (task === "t2v") {
        const vInfo = classifyVideoModel(modelName, params.modelMeta);
        if (vInfo && Array.isArray(vInfo.tasks) && !vInfo.tasks.includes("t2v")) {
          throw new Error("This is a Wan Image-to-Video (I2V) model. Switch to 'From Image (I2V)' above to animate an image, or choose a Wan T2V model.");
        }
      }
      if (!textEncoder) throw new Error("Select a UMT5 text encoder for Wan.");

      let modelRef;
      let vaeRef;
      if (/\.gguf$/i.test(modelName)) {
        if (params.installedNodes?.UnetLoaderGGUF === false) {
          throw new Error("GGUF video models require the ComfyUI-GGUF custom node (UnetLoaderGGUF). Install ComfyUI-GGUF or choose a .safetensors model.");
        }
        if (Array.isArray(params.loaderLists?.UnetLoaderGGUF) && !isListedInLoader(modelName, params.loaderLists.UnetLoaderGGUF)) {
          throw new Error(`ComfyUI's UnetLoaderGGUF does not list "${modelName}" yet (${params.loaderLists.UnetLoaderGGUF.length} file(s) visible). Move it into ComfyUI's models/unet/ folder (not checkpoints/ or diffusion_models/) and restart ComfyUI.`);
        }
        const uId = nextId();
        graph[uId] = { class_type: "UnetLoaderGGUF", inputs: { unet_name: modelName } };
        modelRef = [uId, 0];
      } else if (params.modelInCheckpoints) {
        const cId = nextId();
        graph[cId] = { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: modelName } };
        modelRef = [cId, 0];
        vaeRef = [cId, 2];
      } else {
        const uId = nextId();
        graph[uId] = { class_type: "UNETLoader", inputs: { unet_name: modelName, weight_dtype: "default" } };
        modelRef = [uId, 0];
      }

      if (/\.gguf$/i.test(textEncoder)) {
        if (params.installedNodes?.CLIPLoaderGGUF === false) {
          throw new Error("GGUF text encoders require the ComfyUI-GGUF custom node (CLIPLoaderGGUF). Install ComfyUI-GGUF or pick a .safetensors encoder.");
        }
        if (Array.isArray(params.loaderLists?.CLIPLoaderGGUF) && !isListedInLoader(textEncoder, params.loaderLists.CLIPLoaderGGUF)) {
          throw new Error(`ComfyUI's CLIPLoaderGGUF does not list "${textEncoder}" yet (${params.loaderLists.CLIPLoaderGGUF.length} file(s) visible). Move it into ComfyUI's models/clip/ folder and restart ComfyUI.`);
        }
      }
      const clipId = nextId();
      graph[clipId] = {
        class_type: /\.gguf$/i.test(textEncoder) ? "CLIPLoaderGGUF" : "CLIPLoader",
        inputs: { clip_name: textEncoder, type: "wan" },
      };

      if (vaeName) {
        const vId = nextId();
        graph[vId] = { class_type: "VAELoader", inputs: { vae_name: vaeName } };
        vaeRef = [vId, 0];
      }
      if (!vaeRef) throw new Error("Select a Wan VAE file.");

      const posId = nextId();
      graph[posId] = { class_type: "CLIPTextEncode", inputs: { text: positive, clip: [clipId, 0] }, _meta: { title: "Positive Prompt" } };
      const negId = nextId();
      graph[negId] = { class_type: "CLIPTextEncode", inputs: { text: negative, clip: [clipId, 0] }, _meta: { title: "Negative Prompt" } };

      let condPosRef = [posId, 0];
      let condNegRef = [negId, 0];
      let latentRef;

      if (task === "t2v") {
        const latId = nextId();
        graph[latId] = {
          class_type: "EmptyHunyuanLatentVideo",
          inputs: { width, height, length: frames, batch_size: 1 },
        };
        latentRef = [latId, 0];
      } else {
        const wanInputs = {
          positive: condPosRef,
          negative: condNegRef,
          vae: vaeRef,
          start_image: [loadImgId, 0],
          width,
          height,
          length: frames,
          batch_size: 1,
        };
        if (clipVision) {
          const cvLoaderId = nextId();
          graph[cvLoaderId] = { class_type: "CLIPVisionLoader", inputs: { clip_name: clipVision } };
          const cvEncId = nextId();
          graph[cvEncId] = { class_type: "CLIPVisionEncode", inputs: { clip_vision: [cvLoaderId, 0], image: [loadImgId, 0], crop: "none" } };
          wanInputs.clip_vision_output = [cvEncId, 0];
        }
        const wanId = nextId();
        graph[wanId] = { class_type: "WanImageToVideo", inputs: wanInputs };
        condPosRef = [wanId, 0];
        condNegRef = [wanId, 1];
        latentRef = [wanId, 2];
      }

      const cachedWanRef = injectVideoSpeedCache(graph, nextId, modelRef, params);

      const ksId = nextId();
      graph[ksId] = {
        class_type: "KSampler",
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: sampler,
          scheduler: scheduler === "normal" ? "simple" : scheduler,
          denoise: 1.0,
          model: cachedWanRef,
          positive: condPosRef,
          negative: condNegRef,
          latent_image: latentRef,
        },
      };

      let decodedRef = appendVideoDecoder(graph, nextId, [ksId, 0], vaeRef, useTiledVae);
      decodedRef = appendSeedVR2VideoUpscale(graph, nextId, decodedRef, { ...params, width, height, seed });
      appendVideoSaver(graph, nextId, decodedRef, {
        fps,
        outputFormat: params.outputFormat,
        saveVideoFormats: params.saveVideoFormats,
        installedNodes: params.installedNodes,
        prefix: task === "t2v" ? "SLM_Wan_T2V" : "SLM_Wan",
      });
      return { workflow: graph, width, height, frames, seed, engine, task, useTiledVae };
    }

    if (engine === "svd") {
      const width = alignDimension(params.width || 576, 64, 256, 1024);
      const height = alignDimension(params.height || 576, 64, 256, 1024);
      const modelName = String(params.modelName || "").trim();
      if (!modelName) throw new Error("Select an SVD checkpoint first.");

      const ckId = nextId();
      graph[ckId] = { class_type: "ImageOnlyCheckpointLoader", inputs: { ckpt_name: modelName } };

      const motionBucket = clampInt(strength * 180, 20, 220, 127);
      const svdId = nextId();
      graph[svdId] = {
        class_type: "SVD_img2vid_Conditioning",
        inputs: {
          clip_vision: [ckId, 1],
          init_image: [loadImgId, 0],
          vae: [ckId, 2],
          width,
          height,
          video_frames: frames,
          motion_bucket_id: motionBucket,
          fps,
          augmentation_level: 0.02,
        },
      };

      let modelRef = [ckId, 0];
      if (params.installedNodes?.VideoLinearCFGGuidance) {
        const cfgId = nextId();
        graph[cfgId] = { class_type: "VideoLinearCFGGuidance", inputs: { model: modelRef, min_cfg: 1.0 } };
        modelRef = [cfgId, 0];
      }

      const ksId = nextId();
      graph[ksId] = {
        class_type: "KSampler",
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: sampler,
          scheduler: scheduler === "normal" ? "karras" : scheduler,
          denoise: 1.0,
          model: modelRef,
          positive: [svdId, 0],
          negative: [svdId, 1],
          latent_image: [svdId, 2],
        },
      };

      const decId = nextId();
      graph[decId] = { class_type: "VAEDecode", inputs: { samples: [ksId, 0], vae: [ckId, 2] } };
      appendVideoSaver(graph, nextId, [decId, 0], { fps, outputFormat: params.outputFormat, saveVideoFormats: params.saveVideoFormats, installedNodes: params.installedNodes, prefix: "SLM_SVD" });
      return { workflow: graph, width, height, frames, seed, engine, task: "i2v", useTiledVae: false };
    }

    if (engine === "animatediff") {
      const width = alignDimension(params.width || 512, 64, 256, 768);
      const height = alignDimension(params.height || 512, 64, 256, 768);
      const ckptName = String(params.checkpoint || "").trim();
      const motionModel = String(params.modelName || "").trim();
      if (!ckptName) throw new Error("Select an SD 1.5 checkpoint for AnimateDiff.");
      if (!motionModel) throw new Error("Select an AnimateDiff motion module.");

      const ckId = nextId();
      graph[ckId] = { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ckptName } };

      const adId = nextId();
      graph[adId] = {
        class_type: "ADE_AnimateDiffLoaderGen1",
        inputs: { model: [ckId, 0], model_name: motionModel, beta_schedule: "sqrt_linear (AnimateDiff)" },
      };

      let latentRef;
      let denoiseVal = 1.0;
      if (task === "t2v") {
        const latId = nextId();
        graph[latId] = { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: frames } };
        latentRef = [latId, 0];
      } else {
        const scaleId = nextId();
        graph[scaleId] = {
          class_type: "ImageScale",
          inputs: { image: [loadImgId, 0], upscale_method: "lanczos", width, height, crop: "center" },
        };
        const encId = nextId();
        graph[encId] = { class_type: "VAEEncode", inputs: { pixels: [scaleId, 0], vae: [ckId, 2] } };
        const repId = nextId();
        graph[repId] = { class_type: "RepeatLatentBatch", inputs: { samples: [encId, 0], amount: frames } };
        latentRef = [repId, 0];
        denoiseVal = clampNum(strength, 0.2, 0.95, 0.65);
      }

      const posId = nextId();
      graph[posId] = { class_type: "CLIPTextEncode", inputs: { text: positive, clip: [ckId, 1] }, _meta: { title: "Positive Prompt" } };
      const negId = nextId();
      graph[negId] = { class_type: "CLIPTextEncode", inputs: { text: negative, clip: [ckId, 1] }, _meta: { title: "Negative Prompt" } };

      const ksId = nextId();
      graph[ksId] = {
        class_type: "KSampler",
        inputs: {
          seed,
          steps,
          cfg,
          sampler_name: sampler,
          scheduler,
          denoise: denoiseVal,
          model: [adId, 0],
          positive: [posId, 0],
          negative: [negId, 0],
          latent_image: latentRef,
        },
      };

      const decodedRef = appendVideoDecoder(graph, nextId, [ksId, 0], [ckId, 2], useTiledVae);
      appendVideoSaver(graph, nextId, decodedRef, {
        fps,
        outputFormat: params.outputFormat,
        saveVideoFormats: params.saveVideoFormats,
        installedNodes: params.installedNodes,
        prefix: task === "t2v" ? "SLM_AD_T2V" : "SLM_AD",
      });
      return { workflow: graph, width, height, frames, seed, engine, task, useTiledVae };
    }

    throw new Error(`Unsupported animation engine: ${engine}`);
  }

  function computeCameraFrameTransform(preset = "zoom-in", tRaw = 0, intensityRaw = 0.5) {
    const t = Math.max(0, Math.min(1, Number(tRaw) || 0));
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const strength = Math.max(0.05, Math.min(1.0, Number(intensityRaw) || 0.5));
    let scale = 1.0;
    let tx = 0;
    let ty = 0;
    let rot = 0;

    if (preset === "zoom-in") {
      scale = 1 + 0.24 * strength * ease;
    } else if (preset === "zoom-out") {
      scale = 1 + 0.24 * strength * (1 - ease);
    } else if (preset === "pan-right") {
      scale = 1 + 0.16 * strength;
      tx = (-0.06 + 0.12 * ease) * strength;
    } else if (preset === "pan-left") {
      scale = 1 + 0.16 * strength;
      tx = (0.06 - 0.12 * ease) * strength;
    } else if (preset === "breathe") {
      const wave = Math.sin(t * Math.PI * 2);
      scale = 1 + 0.08 * strength * (0.5 - 0.5 * Math.cos(t * Math.PI * 2));
      ty = 0.025 * strength * wave;
      rot = 0.012 * strength * Math.sin(t * Math.PI * 2 + 0.5);
    } else if (preset === "orbit") {
      scale = 1 + 0.18 * strength;
      tx = 0.045 * strength * Math.cos(t * Math.PI * 2);
      ty = 0.035 * strength * Math.sin(t * Math.PI * 2);
      rot = 0.014 * strength * Math.sin(t * Math.PI * 2);
    }

    return { scale, tx, ty, rot };
  }

  // ---------- IndexedDB persistence for local WebM clips ----------
  const IDB_NAME = "sl_multitasker_anim_db";
  const IDB_STORE = "clips";

  function openClipDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    });
  }

  async function saveLocalClipBlob(id, blob) {
    try {
      const db = await openClipDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(blob, id);
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      });
    } catch {
      return false;
    }
  }

  async function loadLocalClipBlob(id) {
    try {
      const db = await openClipDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(id);
        req.onsuccess = () => { db.close(); resolve(req.result || null); };
        req.onerror = () => { db.close(); resolve(null); };
      });
    } catch {
      return null;
    }
  }

  function createWebmRecorder(canvas, fps, soundTrack = null) {
    const mimes = ["vp9", "vp8"].map(c => `video/webm;codecs=${c}${soundTrack ? ",opus" : ""}`).concat("video/webm");
    const mimeType = mimes.find(m => MediaRecorder.isTypeSupported(m)) || "";
    const stream = canvas.captureStream(fps);
    if (soundTrack) stream.addTrack(soundTrack);
    const rec = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 4500000 } : undefined);
    const chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    const donePromise = new Promise((resolve, reject) => {
      rec.onstop = () => {
        stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
        resolve(new Blob(chunks, { type: mimeType || "video/webm" }));
      };
      rec.onerror = e => reject(e.error || new Error("WebM encoding failed"));
    });
    return { rec, donePromise };
  }

  async function renderCanvasMotionWebM(opts = {}) {
    if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
      throw new Error("Browser WebM recording is not supported in this window.");
    }
    const imageUrl = String(opts.imageUrl || "");
    if (!imageUrl) throw new Error("Choose an image to animate first.");

    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = "anonymous";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load start image."));
      el.src = imageUrl;
    });

    const natW = img.naturalWidth || 768;
    const natH = img.naturalHeight || 768;
    const maxSide = 960;
    const ratio = Math.min(1, maxSide / Math.max(natW, natH));
    const width = Math.max(256, Math.round((natW * ratio) / 2) * 2);
    const height = Math.max(256, Math.round((natH * ratio) / 2) * 2);
    const fps = clampInt(opts.fps, 12, 60, 24);
    const durationSec = clampNum(opts.durationSec, 1.5, 35, 3.0);
    const preset = String(opts.preset || "zoom-in");
    const intensity = clampNum(opts.intensity, 0.1, 1.0, 0.55);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not create canvas rendering context.");

    const { rec, donePromise } = createWebmRecorder(canvas, fps);
    const totalMs = Math.round(durationSec * 1000);

    // For longer (>8s) clips, cycle gently between primary motion and subtle orbit drift
    const drawAt = t => {
      const effectiveT = durationSec > 8 ? (t * Math.max(1, Math.round(durationSec / 6))) % 1 : t;
      const tf = computeCameraFrameTransform(preset, effectiveT, intensity);
      ctx.save();
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, height);
      ctx.translate(width / 2 + tf.tx * width, height / 2 + tf.ty * height);
      if (tf.rot) ctx.rotate(tf.rot);
      ctx.scale(tf.scale, tf.scale);
      ctx.drawImage(img, -width / 2, -height / 2, width, height);
      ctx.restore();
    };

    drawAt(0);
    rec.start(120);
    const startMs = performance.now();

    await new Promise(resolve => {
      const tick = now => {
        if (opts.signal?.aborted) { resolve(); return; }
        const elapsed = now - startMs;
        const t = Math.min(1, elapsed / totalMs);
        drawAt(t);
        opts.onProgress?.(Math.round(t * 95), elapsed / 1000);
        if (t >= 1) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    if (opts.signal?.aborted) {
      donePromise.catch(() => {});
      try { rec.stop(); } catch {}
      throw new Error("Cancelled.");
    }

    drawAt(1);
    rec.stop();
    const blob = await donePromise;
    return { blob, width, height, fps, durationSec };
  }

  async function renderCanvasTextMotionWebM(opts = {}) {
    if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
      throw new Error("Browser WebM recording is not supported in this window.");
    }
    const prompt = String(opts.prompt || "").trim();
    if (!prompt) throw new Error("Enter a prompt describing your small video first.");

    const width = alignDimension(opts.width || 640, 16, 320, 960);
    const height = alignDimension(opts.height || 384, 16, 256, 960);
    const fps = clampInt(opts.fps, 12, 60, 24);
    const durationSec = clampNum(opts.durationSec, 1.5, 35, 3.0);
    const beatCount = Math.max(1, Math.min(6, Math.round(durationSec / 4)));
    const beats = splitPromptBeats(prompt, beatCount);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not create canvas rendering context.");

    const particles = Array.from({ length: 24 }, (_, i) => ({
      x: ((i * 73) % 100) / 100,
      y: ((i * 41) % 100) / 100,
      r: 18 + (i % 5) * 14,
      sx: (i % 2 === 0 ? 1 : -1) * (0.04 + (i % 4) * 0.02),
      sy: (i % 3 === 0 ? 1 : -1) * (0.03 + (i % 3) * 0.015),
    }));

    const wrapLines = (text, maxW) => {
      const words = text.split(/\s+/);
      const lines = [];
      let cur = "";
      for (const w of words) {
        const next = cur ? cur + " " + w : w;
        if (ctx.measureText(next).width <= maxW) cur = next;
        else { if (cur) lines.push(cur); cur = w; }
      }
      if (cur) lines.push(cur);
      return lines.slice(0, 4);
    };

    const { rec, donePromise } = createWebmRecorder(canvas, fps);
    const totalMs = Math.round(durationSec * 1000);

    const drawAt = t => {
      const wave = Math.sin(t * Math.PI * 2);
      const g = ctx.createLinearGradient(0, 0, width, height);
      g.addColorStop(0, "#0b111e");
      g.addColorStop(0.5 + 0.12 * wave, "#132238");
      g.addColorStop(1, "#0b1820");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);

      for (const p of particles) {
        const px = (((p.x + p.sx * t * 3) % 1 + 1) % 1) * width;
        const py = (((p.y + p.sy * t * 3) % 1 + 1) % 1) * height;
        const rg = ctx.createRadialGradient(px, py, 2, px, py, p.r * 2.2);
        rg.addColorStop(0, "rgba(46, 229, 157, 0.14)");
        rg.addColorStop(1, "rgba(46, 229, 157, 0)");
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(px, py, p.r * 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      const bIdx = Math.min(beats.length - 1, Math.floor(t * beats.length));
      const beatT = (t * beats.length) - bIdx;
      const alpha = beats.length === 1 ? 1 : Math.min(1, beatT * 5) * Math.min(1, (1 - beatT) * 5 + 0.25);
      const zoom = 1 + 0.04 * (0.5 - 0.5 * Math.cos(t * Math.PI * 2));

      ctx.save();
      ctx.globalAlpha = Math.max(0.15, Math.min(1, alpha));
      ctx.translate(width / 2, height / 2);
      ctx.scale(zoom, zoom);
      ctx.fillStyle = "#e8edf5";
      const fontSize = Math.max(18, Math.round(height * 0.068));
      ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const lines = wrapLines(beats[bIdx], width * 0.78);
      const lh = fontSize * 1.32;
      const topY = -((lines.length - 1) * lh) / 2;
      lines.forEach((ln, i) => ctx.fillText(ln, 0, topY + i * lh));
      ctx.restore();
    };

    drawAt(0);
    rec.start(120);
    const startMs = performance.now();

    await new Promise(resolve => {
      const tick = now => {
        if (opts.signal?.aborted) { resolve(); return; }
        const elapsed = now - startMs;
        const t = Math.min(1, elapsed / totalMs);
        drawAt(t);
        opts.onProgress?.(Math.round(t * 95), elapsed / 1000);
        if (t >= 1) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    if (opts.signal?.aborted) {
      donePromise.catch(() => {});
      try { rec.stop(); } catch {}
      throw new Error("Cancelled.");
    }

    drawAt(1);
    rec.stop();
    const blob = await donePromise;
    return { blob, width, height, fps, durationSec };
  }

  async function captureLastFrameDataUrl(mediaUrl, isVideo = true) {
    if (typeof document === "undefined") throw new Error("Canvas capture requires a browser.");
    if (!isVideo) {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = "anonymous";
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Could not read segment image."));
        el.src = mediaUrl;
      });
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || 640;
      c.height = img.naturalHeight || 384;
      c.getContext("2d").drawImage(img, 0, 0);
      return c.toDataURL("image/png");
    }

    const vid = document.createElement("video");
    vid.crossOrigin = "anonymous";
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    vid.src = mediaUrl;

    await new Promise((resolve, reject) => {
      vid.onloadedmetadata = () => resolve();
      vid.onerror = () => reject(new Error("Could not decode segment video frame."));
    });
    const targetTime = Math.max(0, (Number(vid.duration) || 0.2) - 0.04);
    await new Promise(resolve => {
      const done = () => resolve();
      vid.onseeked = done;
      try { vid.currentTime = targetTime; } catch { done(); }
      setTimeout(done, 1500);
    });

    const c = document.createElement("canvas");
    c.width = vid.videoWidth || 640;
    c.height = vid.videoHeight || 384;
    c.getContext("2d").drawImage(vid, 0, 0, c.width, c.height);
    vid.removeAttribute("src");
    vid.load();
    return c.toDataURL("image/png");
  }

  async function stitchVideoSegmentsWebM(opts = {}) {
    if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
      throw new Error("Browser WebM stitching is not supported in this window.");
    }
    const sources = Array.isArray(opts.sources) ? opts.sources.filter(Boolean) : [];
    if (sources.length < 2) throw new Error("At least 2 segments are required to stitch.");
    const fps = clampInt(opts.fps, 12, 60, 16);

    // Measure first video/image dimensions
    const loadSeg = item => new Promise((resolve, reject) => {
      if (item.isVideo) {
        const v = document.createElement("video");
        v.crossOrigin = "anonymous";
        v.muted = true;
        v.playsInline = true;
        v.preload = "auto";
        v.src = item.url;
        v.onloadeddata = () => resolve({ kind: "video", el: v, w: v.videoWidth || 640, h: v.videoHeight || 384 });
        v.onerror = () => reject(new Error("Failed to load segment video."));
      } else {
        const im = new Image();
        im.crossOrigin = "anonymous";
        im.onload = () => resolve({ kind: "image", el: im, w: im.naturalWidth || 640, h: im.naturalHeight || 384 });
        im.onerror = () => reject(new Error("Failed to load segment image."));
        im.src = item.url;
      }
    });

    const first = await loadSeg(sources[0]);
    const width = Math.max(256, Math.round(first.w / 2) * 2);
    const height = Math.max(256, Math.round(first.h / 2) * 2);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable for stitching.");

    ctx.drawImage(first.el, 0, 0, width, height);
    // The clips' own sound goes into the recording, not to the speakers.
    const audio = opts.sound ? new AudioContext() : null;
    const mixed = audio?.createMediaStreamDestination();
    const { rec, donePromise } = createWebmRecorder(canvas, fps, mixed?.stream.getAudioTracks()[0]);
    rec.start(120);

    let totalDuration = 0;
    for (let i = 0; i < sources.length; i++) {
      if (opts.signal?.aborted) break;
      const seg = i === 0 ? first : await loadSeg(sources[i]);
      opts.onProgress?.(Math.round(((i + 0.2) / sources.length) * 95), i + 1, sources.length);
      if (seg.kind === "image") {
        const ms = 2500;
        const t0 = performance.now();
        await new Promise(resolve => {
          const step = now => {
            ctx.drawImage(seg.el, 0, 0, width, height);
            if (now - t0 >= ms || opts.signal?.aborted) resolve();
            else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
        totalDuration += ms / 1000;
      } else {
        const v = seg.el;
        v.currentTime = 0;
        if (audio) {
          v.muted = false;
          audio.createMediaElementSource(v).connect(mixed);
        }
        totalDuration += Number(v.duration) || 3;
        await new Promise(resolve => {
          let stopped = false;
          const finish = () => { if (!stopped) { stopped = true; resolve(); } };
          v.onended = finish;
          v.onerror = finish;
          const pump = () => {
            if (stopped || opts.signal?.aborted || v.ended) { finish(); return; }
            ctx.drawImage(v, 0, 0, width, height);
            requestAnimationFrame(pump);
          };
          v.play().then(() => requestAnimationFrame(pump)).catch(finish);
          setTimeout(finish, 60000);
        });
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
    }

    if (opts.signal?.aborted) {
      donePromise.catch(() => {});
      try { rec.stop(); } catch {}
      audio?.close();
      throw new Error("Cancelled.");
    }

    rec.stop();
    const blob = await donePromise;
    audio?.close();
    return { blob, width, height, fps, durationSec: Number(totalDuration.toFixed(1)) };
  }

  function classifyVideoModel(relPath, meta = null) {
    const m = meta && typeof meta === "object" ? meta : {};
    const hint = [relPath, m.civitaiBase, m.modelName, m.versionName, m.label]
      .filter(Boolean)
      .join(" ")
      .replace(/\\/g, "/");
    if (!hint.trim()) return null;
    if (/(?:^|[\\/_\s-])(trellis_?2|pixal3d)(?:$|[\\/_\s.-])/i.test(hint)) return null;
    if (/wan2\.2[-_ ]?ti2v[-_ ]?5b|ti2v[-_ ]?5b/i.test(hint)) return { engine: "wan5b", tasks: ["t2v", "i2v"] };
    if (/ltx[-_. ]?(?:2\.[5-9]|v|video|2)|\bltxv\b|\bltx\b|redgraft/i.test(hint)) return { engine: "ltxv", tasks: ["t2v", "i2v"] };
    if (/\bsvd\b|stable[-_ ]?video/i.test(hint)) return { engine: "svd", tasks: ["i2v"] };
    if (/(?:^|[\\/_\s.-])wan(?:2[._-]?\d)?(?:$|[\\/_\s.-])|wan[-_ ]?video|i2v[-_ ]?(?:a?14b|1\.3b|480|720)|t2v[-_ ]?(?:a?14b|1\.3b|480|720)/i.test(hint)) {
      const isI2v = /i2v|img2vid|image[-_ ]?to[-_ ]?video/i.test(hint);
      const isT2v = /t2v|txt2vid|text[-_ ]?to[-_ ]?video/i.test(hint);
      const tasks = isI2v && !isT2v ? ["i2v"] : (isT2v && !isI2v ? ["t2v"] : ["t2v", "i2v"]);
      return { engine: "wan", tasks };
    }
    if (/hunyuan[-_ ]?video|cogvideo/i.test(hint)) return { engine: "other_video", tasks: ["t2v", "i2v"] };
    return null;
  }

  return {
    CAMERA_PRESETS,
    DURATION_TIERS,
    READY_MODELS,
    videoStyles,
    CLIP_SIZES,
    VIDEO_DOWNLOADS,
    missingVideoFiles,
    readyEngines,
    classifyVideoModel,
    alignDimension,
    clampFramesForEngine,
    splitPromptBeats,
    recommendAnimatePreset,
    evaluateComfyModeUnload,
    planVideoGeneration,
    buildAnimateWorkflow,
    computeCameraFrameTransform,
    renderCanvasMotionWebM,
    renderCanvasTextMotionWebM,
    captureLastFrameDataUrl,
    stitchVideoSegmentsWebM,
    saveLocalClipBlob,
    loadLocalClipBlob,
  };
});
