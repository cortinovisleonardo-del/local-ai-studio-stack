// SL Multitasker: ComfyUI Studio tools — full workflow compiler (LoRAs, VAE, CLIP skip, batch,
// img2img/inpaint, ControlNet, upscale), binary PNG metadata parser, and Danbooru tag helpers.
(() => {
  const clampInt = (v, min, max, fb) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
  };
  const clampNum = (v, min, max, fb) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
  };

  function detectUpscaleNativeScale(modelName = "") {
    const s = String(modelName || "").toLowerCase();
    const m1 = s.match(/(?:^|[^0-9])([12348])\s*x(?=$|[^a-z0-9])/i);
    if (m1) return Number(m1[1]);
    const m2 = s.match(/(?:^|[^a-z0-9])x([12348])(?:plus|[_.\-]|$)/i);
    if (m2) return Number(m2[1]);
    const m3 = s.match(/([12348])x/i);
    if (m3) return Number(m3[1]);
    return 4;
  }

  const ADETAILER_SAM_HINTS = [
    "center-1", "horizontal-2", "vertical-2", "rect-4",
    "diamond-4", "mask-area", "mask-points", "mask-point-bbox", "none",
  ];

  const ADETAILER_SORT_ORDERS = [
    "area", "left-to-right", "right-to-left",
    "top-to-bottom", "bottom-to-top", "confidence",
  ];

  const ADETAILER_TARGETS = [
    { id: "face", label: "Face", short: "Face", denoise: 0.40, guideSize: 512, maxSize: 1024, bboxCropFactor: 3.0, bboxThreshold: 0.50, bboxDilation: 10, feather: 5, dropSize: 10, keywords: ["face", "head", "portrait", "yolov8m", "yolov9c"] },
    { id: "eyes", label: "Eyes", short: "Eyes", denoise: 0.35, guideSize: 384, maxSize: 768, bboxCropFactor: 2.5, bboxThreshold: 0.45, bboxDilation: 8, feather: 5, dropSize: 10, keywords: ["eyeful", "eye", "eyes", "iris"] },
    { id: "hands", label: "Hands", short: "Hands", denoise: 0.40, guideSize: 512, maxSize: 1024, bboxCropFactor: 3.0, bboxThreshold: 0.45, bboxDilation: 10, feather: 5, dropSize: 10, keywords: ["hand", "hands", "finger"] },
    { id: "person", label: "Person / Full Body", short: "Person", denoise: 0.38, guideSize: 768, maxSize: 1280, bboxCropFactor: 2.0, bboxThreshold: 0.50, bboxDilation: 12, feather: 8, dropSize: 20, keywords: ["person", "fullbody", "body", "human"] },
    { id: "mouth", label: "Mouth / Lips", short: "Mouth", denoise: 0.35, guideSize: 384, maxSize: 768, bboxCropFactor: 2.5, bboxThreshold: 0.40, bboxDilation: 8, feather: 5, dropSize: 10, keywords: ["mouth", "lips", "lip", "smile", "teeth"] },
    { id: "hair", label: "Hair", short: "Hair", denoise: 0.35, guideSize: 512, maxSize: 1024, bboxCropFactor: 2.2, bboxThreshold: 0.40, bboxDilation: 12, feather: 8, dropSize: 15, keywords: ["hair"] },
    { id: "feet", label: "Feet / Legs", short: "Feet", denoise: 0.40, guideSize: 512, maxSize: 1024, bboxCropFactor: 2.8, bboxThreshold: 0.45, bboxDilation: 10, feather: 5, dropSize: 10, keywords: ["feet", "foot", "legs", "leg", "shoe", "toes"] },
    { id: "fashion", label: "Clothing / Fashion", short: "Fashion", denoise: 0.35, guideSize: 640, maxSize: 1280, bboxCropFactor: 2.0, bboxThreshold: 0.40, bboxDilation: 10, feather: 6, dropSize: 15, keywords: ["deepfashion", "fashion", "cloth", "outfit", "dress", "garment", "wear", "shirt", "pants", "skirt"] },
    { id: "anatomy", label: "NSFW / Anatomy", short: "Anatomy", denoise: 0.40, guideSize: 512, maxSize: 1024, bboxCropFactor: 2.6, bboxThreshold: 0.35, bboxDilation: 10, feather: 6, dropSize: 10, keywords: ["nsfw", "pussy", "penis", "breast", "boob", "nipple", "areola", "vulva", "vagina", "cock", "dick", "groin", "crotch", "anus", "ass", "butt", "genital", "anatomy", "nude"] },
    { id: "custom", label: "Custom / SAM", short: "Custom", denoise: 0.40, guideSize: 512, maxSize: 1024, bboxCropFactor: 3.0, bboxThreshold: 0.50, bboxDilation: 10, feather: 5, dropSize: 10, keywords: [] },
  ];

  const ADETAILER_TARGET_MAP = Object.fromEntries(ADETAILER_TARGETS.map(t => [t.id, t]));

  function classifyAdetailerModel(name = "") {
    const raw = String(name || "").trim();
    const s = raw.toLowerCase();
    const base = raw.split(/[\\/]/).pop() || raw;
    let kind = "other";
    if (/(^|[\\/])sams?[\\/]|^sam[_-]|sam2|sam_vit|sam_hq|mobile_sam|fastsam|esam/i.test(s)) {
      kind = "sam";
    } else if (/segm|[-_]seg\b|yoloseg|yolov\d+[a-z]*-seg/i.test(s)) {
      kind = "segm";
    } else if (/\.onnx$/i.test(s)) {
      kind = "onnx";
    } else if (/(^|[\\/])bbox[\\/]|yolo|adetailer|eyeful|deepfashion|mediapipe|face|hand|person|foot|feet|mouth|lip|hair|nsfw/i.test(s)) {
      kind = "bbox";
    }

    let target = "custom";
    if (kind !== "sam") {
      // Check most specific targets before generic "face" / "person"
      const checkOrder = ["eyes", "mouth", "hands", "feet", "hair", "fashion", "anatomy", "person", "face"];
      for (const tid of checkOrder) {
        const spec = ADETAILER_TARGET_MAP[tid];
        if (!spec) continue;
        const kws = tid === "face" ? ["face", "head", "portrait", "mediapipe"] : spec.keywords;
        if (kws.some(kw => s.includes(kw))) {
          target = tid;
          break;
        }
      }
    }

    let qualityScore = 20;
    if (kind === "sam") {
      qualityScore = 50;
      if (/sam2/.test(s)) qualityScore += 20;
      if (/vit_h|large|hq/.test(s)) qualityScore += 15;
      else if (/vit_l/.test(s)) qualityScore += 10;
      else if (/vit_b/.test(s)) qualityScore += 5;
      if (/mobile|fast/.test(s)) qualityScore -= 5;
    } else {
      if (/v11|yolov11|yolo11/.test(s)) qualityScore += 95;
      else if (/v10|yolov10|yolo10/.test(s)) qualityScore += 92;
      else if (/v9e/.test(s)) qualityScore += 92;
      else if (/v9c/.test(s)) qualityScore += 90;
      else if (/v9/.test(s)) qualityScore += 80;
      else if (/v8x/.test(s)) qualityScore += 75;
      else if (/v8l/.test(s)) qualityScore += 70;
      else if (/v8m/.test(s)) qualityScore += 60;
      else if (/v8s/.test(s)) qualityScore += 45;
      else if (/v8n/.test(s)) qualityScore += 30;
      if (kind === "segm") qualityScore += 8;
      if (/paired|v2|2d/.test(s)) qualityScore += 12;
      if (/anime/.test(s)) qualityScore += 6;
      if (/onnx/.test(s)) qualityScore -= 5;
    }

    const label = target === "sam" || kind === "sam"
      ? "SAM"
      : (ADETAILER_TARGET_MAP[target]?.label || "Custom");
    return { name: raw, base, target, kind, qualityScore, label };
  }

  function groupAdetailerModels(models = []) {
    const groups = {
      face: [], eyes: [], hands: [], person: [], mouth: [],
      hair: [], feet: [], fashion: [], anatomy: [], custom: [], sam: [],
    };
    const seen = new Set();
    for (const m of (Array.isArray(models) ? models : [])) {
      const name = String(m || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const info = classifyAdetailerModel(name);
      const bucket = info.kind === "sam" ? "sam" : (groups[info.target] ? info.target : "custom");
      groups[bucket].push(info);
    }
    for (const k of Object.keys(groups)) {
      groups[k].sort((a, b) => (b.qualityScore - a.qualityScore) || a.name.localeCompare(b.name));
    }
    return groups;
  }

  function matchBestAdetailerModel(targetId, models = []) {
    const grouped = groupAdetailerModels(models);
    if (targetId === "sam") return grouped.sam[0]?.name || "";
    const exact = grouped[targetId];
    if (exact && exact.length) return exact[0].name;
    if (targetId === "custom") {
      for (const k of ["face", "person", "hands", "eyes", "custom"]) {
        if (grouped[k]?.length) return grouped[k][0].name;
      }
    }
    return "";
  }

  function createDefaultAdetailerPass(targetId = "face", models = [], samModels = []) {
    const spec = ADETAILER_TARGET_MAP[targetId] || ADETAILER_TARGET_MAP.custom;
    const model = matchBestAdetailerModel(spec.id, models);
    return {
      id: `ad_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      target: spec.id,
      label: spec.label,
      enabled: true,
      model,
      prompt: "",
      negative: "",
      promptMode: "append",
      negativeMode: "append",
      denoise: spec.denoise,
      bboxThreshold: spec.bboxThreshold,
      guideSize: spec.guideSize,
      guideSizeFor: true,
      maxSize: spec.maxSize,
      bboxCropFactor: spec.bboxCropFactor,
      bboxDilation: spec.bboxDilation,
      feather: spec.feather,
      noiseMask: true,
      forceInpaint: true,
      dropSize: spec.dropSize,
      cycle: 1,
      steps: 0,
      cfg: 0,
      sampler: "",
      scheduler: "",
      samModel: "",
      samHint: "center-1",
      samDilation: 0,
      samThreshold: 0.93,
      samBboxExpansion: 0,
      samMaskHintThreshold: 0.7,
      samMaskHintUseNegative: "False",
      sortOrder: "area",
      maxDetections: 0,
      wildcard: "",
      _availableSam: Array.isArray(samModels) && samModels.length > 0,
    };
  }

  function getCompilerFamiliesApi() {
    if (typeof window !== "undefined" && window.SLMultitaskerComfyFamilies) return window.SLMultitaskerComfyFamilies;
    if (typeof require === "function") {
      try { return require("./studio-comfy-families.js"); } catch {}
    }
    return null;
  }

  // Families whose model files hold neither the text encoder nor the VAE.
  const SPLIT_FAMILIES = {
    anima: { label: "Anima", encoder: "Qwen3 0.6B", clip: "qwen_3_06b_base.safetensors", vae: "qwen_image_vae.safetensors" },
    moss: { label: "MOSS Image", encoder: "Qwen3.5 9B", clip: "qwen3.5_9b_w4a8_gptq.safetensors", vae: "flux2-vae_small.safetensors" },
    krea2: { label: "Krea 2", encoder: "Qwen3-VL 4B", clip: "qwen3vl_4b_fp8_scaled.safetensors", vae: "qwen_image_vae.safetensors" },
    flux2klein: { label: "FLUX.2 Klein", encoder: "Qwen3 4B/8B", clip: "qwen_3_4b.safetensors", vae: "flux2-vae_small.safetensors" },
    zimage: { label: "Z-Image-Turbo", encoder: "Qwen3 4B", clip: "qwen_3_4b.safetensors", vae: "ae.safetensors" },
    qwenimage: { label: "Qwen-Image / Edit", encoder: "Qwen2.5-VL 7B", clip: "qwen_2.5_vl_7b_fp8_scaled.safetensors", vae: "qwen_image_vae.safetensors" },
  };

  function resolvePipelineForCompile(params = {}) {
    const fams = getCompilerFamiliesApi();
    const ckpt = String(params.checkpoint || "").trim();
    const explicitFam = String(params.family || "").trim().toLowerCase();
    const inferredFam = fams?.classifyModelByName
      ? fams.classifyModelByName(ckpt).family
      : (/\banima\b/i.test(ckpt) && !/animagine/i.test(ckpt) ? "anima" : /\bmoss\b/i.test(ckpt) ? "moss" : /krea[-_ ]?2/i.test(ckpt) ? "krea2" : /z[-_ ]?image/i.test(ckpt) ? "zimage" : /qwen[-_ ]?image/i.test(ckpt) ? "qwenimage" : /flux[-_. ]?2|klein[-_ ]?[49]b/i.test(ckpt) ? "flux2klein" : /\bflux\b/i.test(ckpt) ? "flux" : /\bsd3/i.test(ckpt) ? "sd3" : "other");
    const family = explicitFam && explicitFam !== "other" ? explicitFam : inferredFam;
    const baseProfile = fams?.getPipelineProfile
      ? fams.getPipelineProfile(family, params.availableClipTypes)
      : {
          family,
          requiresExternalClip: Boolean(SPLIT_FAMILIES[family]),
          requiresExternalVae: Boolean(SPLIT_FAMILIES[family]),
          clipType: family === "moss" ? "moss_image" : family === "krea2" ? "krea2" : family === "qwenimage" ? "qwen_image" : family === "zimage" ? "lumina2" : family === "flux2klein" ? "flux2" : family === "sd3" ? "sd3" : family === "flux" ? "flux" : "stable_diffusion",
          dualClipType: family === "flux" ? "flux" : family === "sd3" ? "sd3" : "",
          allowsClipSkip: !["flux", "flux2klein", "zimage", "qwenimage", "krea2", "moss", "anima", "sd3"].includes(family),
          recommendedClipLabel: SPLIT_FAMILIES[family]?.clip || "",
        };
    return {
      ...baseProfile,
      clipType: String(params.clipType || baseProfile.clipType || "stable_diffusion").trim(),
    };
  }

  function appendStepCacheNode(graph, addNode, modelRef, params = {}) {
    const mode = String(params.cacheMode || "none").toLowerCase().trim();
    if (!mode || mode === "none") return modelRef;
    const nodes = params.installedNodes || {};
    if (mode === "forecast" && nodes.ForecastCache) {
      const fcId = addNode("ForecastCache", {
        model: modelRef,
        reuse_threshold: clampNum(params.cacheThresh, 0.05, 0.6, 0.20),
        start_percent: 0.15,
        end_percent: 0.95,
        max_skip: clampInt(params.cacheMaxSkip, 1, 8, 2),
      }, "ForecastCache Speedup");
      return [fcId, 0];
    }
    if (mode === "wavespeed" && nodes.ApplyFBCacheOnModel) {
      const wsId = addNode("ApplyFBCacheOnModel", {
        model: modelRef,
        object_to_patch: "diffusion_model",
        residual_diff_threshold: clampNum(params.cacheThresh, 0.01, 0.4, 0.12),
        start: 0.0,
        end: 1.0,
        max_consecutive_cache_hits: -1,
      }, "WaveSpeed First-Block Cache");
      return [wsId, 0];
    }
    if (mode === "teacache" && nodes.TeaCache) {
      const tcId = addNode("TeaCache", {
        model: modelRef,
        model_type: String(params.cacheModelType || "flux"),
        rel_l1_thresh: clampNum(params.cacheThresh, 0.05, 0.8, 0.25),
        start_percent: 0.1,
        end_percent: 1.0,
        cache_device: "cuda",
      }, "TeaCache Speedup");
      return [tcId, 0];
    }
    if (mode === "magcache" && nodes.MagCache) {
      const mcId = addNode("MagCache", {
        model: modelRef,
        magcache_thresh: clampNum(params.cacheThresh, 0.02, 0.6, 0.12),
        start_step: 2,
        retention_ratio: 0.2,
      }, "MagCache Speedup");
      return [mcId, 0];
    }
    if (mode === "easycache" && nodes.EasyCache) {
      const ecId = addNode("EasyCache", {
        model: modelRef,
        reuse_threshold: clampNum(params.cacheThresh, 0.05, 0.6, 0.20),
        start_percent: 0.15,
        end_percent: 0.95,
      }, "EasyCache Speedup");
      return [ecId, 0];
    }
    return modelRef;
  }

  // Why the fast engine (comfy_nodes/sl_relay) can't run this job, or "" when it can.
  // The node makes its own checks too, and runs KSampler when a job doesn't fit.
  const FAST_ENGINE_FAMILIES = ["illustrious", "noobai", "pony", "sdxl", "anima", "moss", "krea2"];
  const FAST_AUTO_AREA = 1536 * 1536;
  const FAST_MAX_AREA = 2048 * 2048;
  const TURBO_MAX_AREA = 3840 * 2160;

  // Size the fast engine renders at. It drafts small anyway, so a small canvas
  // can come out large: "auto" lifts it to the area of 1536x1536.
  function fastFinalSize(width, height, mode = "auto", { maxArea = FAST_MAX_AREA, snap = 32 } = {}) {
    const w = clampInt(width, 64, 4096, 1024);
    const h = clampInt(height, 64, 4096, 1024);
    // "draft" is just large enough for the model to draw well: Turbo enlarges it afterwards.
    const lift = { auto: FAST_AUTO_AREA, "4k": TURBO_MAX_AREA, draft: 1024 * 1024 }[mode];
    const want = mode === "same" ? 1 : lift ? Math.max(1, Math.sqrt(lift / (w * h))) : clampNum(mode, 1, 4, 1);
    const scale = Math.max(1, Math.min(want, Math.sqrt(maxArea / (w * h)), 4096 / Math.max(w, h)));
    if (scale === 1) return { width: w, height: h };
    const fit = n => Math.round((n * scale) / snap) * snap;
    return { width: fit(w), height: fit(h) };
  }

  // Turbo (SLRelayTurbo in comfy_nodes/sl_relay): pictures up to 4K in five steps,
  // for models of the SDXL type with the DMD2 speed LoRA.
  const TURBO_FAMILIES = ["illustrious", "noobai", "pony", "sdxl"];
  const TURBO_LORA = /dmd2.*sdxl|sdxl.*dmd2/i;

  function turboFinalSize(width, height, mode = "4k") {
    return fastFinalSize(width, height, mode, { maxArea: TURBO_MAX_AREA, snap: 16 });
  }

  function findTurboLora(loras = []) {
    const found = loras.filter(name => TURBO_LORA.test(name));
    return found.find(name => /4step/i.test(name)) || found[0] || "";
  }

  // Why Turbo can't make this image directly, or "" when it can.
  function turboBlocker({ family = "", checkpoint = "", controlNet = false, mask = false } = {}) {
    if (!TURBO_FAMILIES.includes(family)) return "Turbo only draws with SDXL-type models, like Illustrious, NoobAI and Pony";
    if (/lightning|hyper|turbo|(^|[^a-z])lcm([^a-z]|$)/i.test(checkpoint)) return "This model already has another speed-up built in";
    if (mask) return "Turbo doesn't inpaint";
    if (controlNet) return "Turbo doesn't use ControlNet";
    return "";
  }

  function fastEngineBlocker({ family = "", anyModel = false, steps = 24, cfg = 0, width = 1024, height = 1024, img2img = false, controlNet = false } = {}) {
    if (!anyModel && !FAST_ENGINE_FAMILIES.includes(family)) return "Fast hasn't been tested with this model type";
    if (controlNet && !anyModel) return "Fast hasn't been tested with ControlNet";
    const minSteps = Number(cfg) === 1 ? 6 : 10;    // turbo models run at CFG 1 with few steps
    if (Number(steps) < minSteps) return `Fast needs ${minSteps} steps or more`;
    if (img2img) return "";     // often skips the draft; the node checks the rest
    const minSide = ["illustrious", "noobai", "pony", "sdxl"].includes(family) ? 864 : 640;   // below this the draft saves too little
    if (Math.min(Number(width), Number(height)) < minSide) return `Fast needs both sides to be ${minSide} px or more`;
    return "";
  }

  // Position on a w x h image that is shown centred inside `rect` (object-fit: contain).
  function pointOnImage(rect, w, h, clientX, clientY) {
    const scale = Math.min(rect.width / w, rect.height / h) || 1;
    return {
      x: (clientX - rect.left - (rect.width - w * scale) / 2) / scale,
      y: (clientY - rect.top - (rect.height - h * scale) / 2) / scale,
    };
  }

  function compileStudioWorkflow(params = {}) {
    const checkpoint = String(params.checkpoint || "").trim();
    if (!checkpoint) throw new Error("Choose a checkpoint model first.");
    let width = clampInt(params.width, 64, 4096, 1024);
    let height = clampInt(params.height, 64, 4096, 1024);
    const steps = clampInt(params.steps, 1, 150, 24);
    const cfg = clampNum(params.cfg, 0.1, 30, 7);
    const batchSize = clampInt(params.batchSize, 1, 16, 1);
    const clipSkip = clampInt(params.clipSkip, 1, 12, 1);
    const denoise = clampNum(params.denoise, 0.01, 1, 0.72);
    const seed = params.seed !== "" && params.seed != null && Number.isFinite(Number(params.seed)) && Number(params.seed) >= 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 2147483647);
    const sampler = String(params.sampler || "euler");
    const scheduler = String(params.scheduler || "normal");
    const positive = String(params.prompt || "").trim();
    const negative = String(params.negative || "").trim();
    const prefix = String(params.prefix || "SLMultitasker").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "SLMultitasker";

    const profile = resolvePipelineForCompile(params);
    const modelSource = params.modelSource === "unet" ? "unet" : "checkpoint";
    const rawTe = String(params.textEncoder || "").trim();
    const textEncoder = rawTe && rawTe !== "builtin" && rawTe !== "default" ? rawTe : "";
    const textEncoderSecondary = String(params.textEncoderSecondary || "").trim();
    const rawVae = String(params.vae || "").trim();
    const vaeName = rawVae && rawVae !== "default" ? rawVae : "";

    // An uploaded image sets the size. Inpainting keeps it, so the rest of the picture stays as it is.
    const init = params.img2img?.enabled && params.img2img.imageName ? params.img2img : null;
    const initSize = init && Number(init.width) > 0 && Number(init.height) > 0;
    if (initSize) {
      width = clampInt(init.width, 16, 8192, width);
      height = clampInt(init.height, 16, 8192, height);
    }
    const useControlNet = Boolean(params.controlNet?.enabled && params.controlNet.model && params.controlNet.imageName);
    const turboLora = String(params.turboLora || "").trim();
    const useTurbo = Boolean(turboLora) && !turboBlocker({ family: profile.family, checkpoint, controlNet: useControlNet, mask: Boolean(init?.hasMask) });
    const sizeFor = () => useTurbo
      ? turboFinalSize(width, height, params.finalSize)
      : fastFinalSize(width, height, params.finalSize === "4k" ? "auto" : params.finalSize);
    const finalSize = init && (init.hasMask || !initSize) ? { width, height } : sizeFor();
    const useFast = !useTurbo && Boolean(params.fastEngine) && !fastEngineBlocker({
      family: profile.family, anyModel: params.fastEngine === "all", steps, cfg, ...finalSize,
      img2img: Boolean(init),
      controlNet: useControlNet,
    });
    const enlargeInit = Boolean(init) && useFast && finalSize.width > width;
    if (useFast || useTurbo) ({ width, height } = finalSize);
    const split = SPLIT_FAMILIES[profile.family];

    if (textEncoder && getCompilerFamiliesApi()?.isTextEncoderIncompatible?.(profile.family, textEncoder)) {
      throw new Error(`${split.label} can't use ${textEncoder}: it only works with the ${split.encoder} text encoder (${profile.recommendedClipLabel}). Pick or download that one under Text encoder.`);
    }
    if (!textEncoder && (profile.requiresExternalClip || modelSource === "unet")) {
      const famLabel = split?.label || "This diffusion";
      const hint = profile.recommendedClipLabel || "matching text encoder";
      throw new Error(`${famLabel} requires a text encoder (${hint}) in ComfyUI/models/text_encoders/. ${split ? `Only ${split.encoder} works, not other Qwen models. Use the Download button under Text encoder.` : "Pick one in Text Encoder or download it from Models -> ComfyUI -> text_encoders."}`);
    }
    if (!vaeName && (profile.requiresExternalVae || modelSource === "unet")) {
      const famLabel = split?.label || "This diffusion";
      const vaeHint = split?.vae || "matching VAE";
      throw new Error(`${famLabel} requires an external VAE (${vaeHint}) in ComfyUI/models/vae/. Select it in the VAE dropdown or click Rescan PC.`);
    }

    const graph = {};
    let nextId = 1;
    const addNode = (class_type, inputs, metaTitle = "") => {
      const id = String(nextId++);
      graph[id] = { class_type, inputs };
      if (metaTitle) graph[id]._meta = { title: metaTitle };
      return id;
    };

    let modelRef;
    let clipRef = null;
    let vaeRef = null;
    if (modelSource === "unet") {
      const unetId = addNode("UNETLoader", {
        unet_name: checkpoint,
        weight_dtype: String(params.weightDtype || "default"),
      }, "Load Diffusion Model");
      modelRef = [unetId, 0];
    } else {
      const ckptId = addNode("CheckpointLoaderSimple", { ckpt_name: checkpoint }, "Load Checkpoint");
      modelRef = [ckptId, 0];
      clipRef = profile.requiresExternalClip ? null : [ckptId, 1];
      vaeRef = profile.requiresExternalVae ? null : [ckptId, 2];
    }

    if (textEncoder) {
      if (textEncoderSecondary) {
        const dualId = addNode("DualCLIPLoader", {
          clip_name1: textEncoder,
          clip_name2: textEncoderSecondary,
          type: profile.dualClipType || profile.clipType || "flux",
        }, "Load Dual Text Encoder");
        clipRef = [dualId, 0];
      } else {
        const clipId = addNode("CLIPLoader", {
          clip_name: textEncoder,
          type: profile.clipType || "stable_diffusion",
        }, "Load Text Encoder");
        clipRef = [clipId, 0];
      }
    }

    if (vaeName) {
      const vaeId = addNode("VAELoader", { vae_name: vaeName }, "Load VAE");
      vaeRef = [vaeId, 0];
    }

    const loras = Array.isArray(params.loras)
      ? params.loras.filter(l => l && l.enabled !== false && String(l.name || "").trim() && !(useTurbo && l.name === turboLora))
      : [];
    for (const l of loras) {
      if (clipRef) {
        const loraId = addNode("LoraLoader", {
          lora_name: String(l.name).trim(),
          strength_model: clampNum(l.strengthModel, -4, 4, 0.8),
          strength_clip: clampNum(l.strengthClip ?? l.strengthModel, -4, 4, 0.8),
          model: modelRef,
          clip: clipRef,
        }, `LoRA: ${String(l.name).split("/").pop()}`);
        modelRef = [loraId, 0];
        clipRef = [loraId, 1];
      } else {
        const loraId = addNode("LoraLoaderModelOnly", {
          lora_name: String(l.name).trim(),
          strength_model: clampNum(l.strengthModel, -4, 4, 0.8),
          model: modelRef,
        }, `LoRA (Model): ${String(l.name).split("/").pop()}`);
        modelRef = [loraId, 0];
      }
    }

    if (useTurbo && !/dmd/i.test(checkpoint)) {     // some models have it built in
      const speedId = addNode("LoraLoaderModelOnly", { lora_name: turboLora, strength_model: 1, model: modelRef }, "Turbo Speed LoRA");
      modelRef = [speedId, 0];
    }

    if (clipSkip > 1 && profile.allowsClipSkip && clipRef) {
      const csId = addNode("CLIPSetLastLayer", {
        stop_at_clip_layer: -clipSkip,
        clip: clipRef,
      }, `CLIP Skip (-${clipSkip})`);
      clipRef = [csId, 0];
    }

    modelRef = appendStepCacheNode(graph, addNode, modelRef, {
      ...params,
      cacheModelType: profile.family === "flux2klein" ? "flux2" : profile.family,
    });

    const editRefName = profile.family === "qwenimage" ? String(params.editRef?.imageName || "").trim() : "";
    let posId;
    if (editRefName && params.installedNodes?.TextEncodeQwenImageEdit) {
      const refImgId = addNode("LoadImage", { image: editRefName }, "Edit Reference Image");
      posId = addNode("TextEncodeQwenImageEdit", {
        prompt: positive,
        clip: clipRef,
        vae: vaeRef,
        image: [refImgId, 0],
      }, "Qwen-Image-Edit Prompt");
    } else {
      posId = addNode("CLIPTextEncode", { text: positive, clip: clipRef }, "Positive Prompt");
    }
    const negId = addNode("CLIPTextEncode", { text: negative, clip: clipRef }, "Negative Prompt");
    let posRef = [posId, 0];
    let negRef = [negId, 0];

    if (useControlNet && !useTurbo) {
      const cnLoadId = addNode("ControlNetLoader", {
        control_net_name: String(params.controlNet.model).trim(),
      }, "Load ControlNet");
      const cnImgId = addNode("LoadImage", {
        image: String(params.controlNet.imageName).trim(),
      }, "ControlNet Image");
      const cnAppId = addNode("ControlNetApplyAdvanced", {
        strength: clampNum(params.controlNet.strength, 0, 2, 0.8),
        start_percent: clampNum(params.controlNet.startPercent, 0, 1, 0),
        end_percent: clampNum(params.controlNet.endPercent, 0, 1, 1),
        positive: posRef,
        negative: negRef,
        control_net: [cnLoadId, 0],
        image: [cnImgId, 0],
        vae: vaeRef,
      }, "Apply ControlNet");
      posRef = [cnAppId, 0];
      negRef = [cnAppId, 1];
    }

    let latentRef;
    let turboId = "";
    let inpaintImgId = "";
    const maskGrow = clampInt(params.img2img?.maskGrow, 0, 64, 6);
    let effectiveDenoise = 1;
    if (useTurbo) {
      const inputs = { model: modelRef, positive: posRef, seed, width, height, batch_size: init ? 1 : batchSize };
      if (init) {
        inputs.image = [addNode("LoadImage", { image: String(init.imageName).trim() }, "Init Image"), 0];
        inputs.change = clampNum(denoise, 0.1, 1, 0.72);
      }
      if (params.handDetector) {
        inputs.hands = [addNode("UltralyticsDetectorProvider", { model_name: params.handDetector }, "Find Hands"), 0];
      }
      turboId = addNode("SLRelayTurbo", inputs, `Turbo (${width}×${height})`);
    } else if (params.img2img?.enabled && params.img2img.imageName) {
      const imgNodeId = addNode("LoadImage", {
        image: String(params.img2img.imageName).trim(),
      }, params.img2img.hasMask ? "Inpaint Image" : "Init Image");
      if (params.img2img.hasMask) {
        const encId = addNode("VAEEncodeForInpaint", {
          pixels: [imgNodeId, 0],
          vae: vaeRef,
          mask: [imgNodeId, 1],
          grow_mask_by: maskGrow,
        }, "Encode Inpaint");
        inpaintImgId = imgNodeId;
        latentRef = [encId, 0];
      } else {
        const pixels = enlargeInit
          ? [addNode("ImageScale", { image: [imgNodeId, 0], upscale_method: "lanczos", width, height, crop: "disabled" }, `Enlarge Image (${width}×${height})`), 0]
          : [imgNodeId, 0];
        const encId = addNode("VAEEncode", {
          pixels,
          vae: vaeRef,
        }, "Encode Image");
        latentRef = [encId, 0];
      }
      effectiveDenoise = denoise;
    } else {
      const latId = addNode("EmptyLatentImage", {
        width,
        height,
        batch_size: batchSize,
      }, "Empty Latent");
      latentRef = [latId, 0];
    }

    const addSampler = (inputs, title) => addNode(useFast ? "SLRelaySampler" : "KSampler", inputs, useFast ? `Fast ${title}` : title);
    let ksId = "";
    let imgOutRef = [turboId, 0];
    if (!useTurbo) {
      ksId = addSampler({
        seed,
        steps,
        cfg,
        sampler_name: sampler,
        scheduler,
        model: modelRef,
        positive: posRef,
        negative: negRef,
        latent_image: latentRef,
        denoise: effectiveDenoise,
      }, "KSampler");
      const decId = addNode("VAEDecode", {
        samples: [ksId, 0],
        vae: vaeRef,
      }, "VAE Decode");
      imgOutRef = [decId, 0];
    }

    if (inpaintImgId) {
      // Decoding shifts every pixel a little, so put the original back outside the mask.
      const growId = addNode("GrowMask", { mask: [inpaintImgId, 1], expand: maskGrow + 24, tapered_corners: true }, "Paste Area");
      const toImgId = addNode("MaskToImage", { mask: [growId, 0] }, "Paste Area Image");
      const blurId = addNode("ImageBlur", { image: [toImgId, 0], blur_radius: 8, sigma: 4 }, "Soften Paste Edge");
      const toMaskId = addNode("ImageToMask", { image: [blurId, 0], channel: "red" }, "Paste Mask");
      const pasteId = addNode("ImageCompositeMasked", {
        destination: [inpaintImgId, 0], source: imgOutRef, x: 0, y: 0, resize_source: false, mask: [toMaskId, 0],
      }, "Keep Original Outside Mask");
      imgOutRef = [pasteId, 0];
    }

    const runAdetailerPasses = () => {
      const adCfg = params.adetailer;
      if (!adCfg?.enabled || !Array.isArray(adCfg.passes)) return;
      const activePasses = adCfg.passes.filter(p => p && p.enabled !== false && String(p.model || "").trim());
      if (!activePasses.length) return;
      const samCache = new Map();
      const detCache = new Map();
      activePasses.forEach((p, idx) => {
        const modelName = String(p.model).trim();
        const info = classifyAdetailerModel(modelName);
        let detId = detCache.get(modelName);
        if (!detId) {
          detId = addNode("UltralyticsDetectorProvider", { model_name: modelName }, `Detector: ${info.base}`);
          detCache.set(modelName, detId);
        }
        let passPosRef = posRef;
        let passNegRef = negRef;
        const pPos = String(p.prompt || "").trim();
        const pNeg = String(p.negative || "").trim();
        if (pPos) {
          const text = p.promptMode === "replace" ? pPos : (positive ? `${positive}, ${pPos}` : pPos);
          const posEncId = addNode("CLIPTextEncode", { text, clip: clipRef }, `ADetailer #${idx + 1} Prompt`);
          passPosRef = [posEncId, 0];
        }
        if (pNeg) {
          const text = p.negativeMode === "replace" ? pNeg : (negative ? `${negative}, ${pNeg}` : pNeg);
          const negEncId = addNode("CLIPTextEncode", { text, clip: clipRef }, `ADetailer #${idx + 1} Negative`);
          passNegRef = [negEncId, 0];
        }

        const inputs = {
          image: imgOutRef,
          model: modelRef,
          clip: clipRef,
          vae: vaeRef,
          positive: passPosRef,
          negative: passNegRef,
          bbox_detector: [detId, 0],
          guide_size: clampNum(p.guideSize, 64, 4096, 512),
          guide_size_for: p.guideSizeFor !== false,
          max_size: clampNum(p.maxSize, 256, 4096, 1024),
          seed: seed + idx + 1,
          steps: Number(p.steps) > 0 ? clampInt(p.steps, 1, 150, steps) : steps,
          cfg: Number(p.cfg) > 0 ? clampNum(p.cfg, 0.1, 30, cfg) : cfg,
          sampler_name: String(p.sampler || "").trim() || sampler,
          scheduler: String(p.scheduler || "").trim() || scheduler,
          denoise: clampNum(p.denoise, 0.01, 1, 0.4),
          feather: clampInt(p.feather, 0, 100, 5),
          noise_mask: p.noiseMask !== false,
          force_inpaint: p.forceInpaint !== false,
          bbox_threshold: clampNum(p.bboxThreshold, 0.05, 1, 0.5),
          bbox_dilation: clampInt(p.bboxDilation, -512, 512, 10),
          bbox_crop_factor: clampNum(p.bboxCropFactor, 1, 10, 3),
          sam_detection_hint: ADETAILER_SAM_HINTS.includes(p.samHint) ? p.samHint : "center-1",
          sam_dilation: clampInt(p.samDilation, -512, 512, 0),
          sam_threshold: clampNum(p.samThreshold, 0, 1, 0.93),
          sam_bbox_expansion: clampInt(p.samBboxExpansion, 0, 1000, 0),
          sam_mask_hint_threshold: clampNum(p.samMaskHintThreshold, 0, 1, 0.7),
          sam_mask_hint_use_negative: p.samMaskHintUseNegative === "True" ? "True" : "False",
          drop_size: clampInt(p.dropSize, 1, 8192, 10),
          wildcard: String(p.wildcard || ""),
          cycle: clampInt(p.cycle, 1, 10, 1),
        };
        if (useTurbo) {
          // The speed LoRA only knows few steps without CFG. Faces larger than the guide size already have their detail.
          Object.assign(inputs, { steps: 4, cfg: 1, sampler_name: "lcm", scheduler: "sgm_uniform", force_inpaint: false });
        }
        if (info.kind === "segm") {
          inputs.segm_detector_opt = [detId, 1];
        }
        const samModel = String(p.samModel || "").trim();
        if (samModel && samModel !== "none") {
          let samId = samCache.get(samModel);
          if (!samId) {
            samId = addNode("SAMLoader", { model_name: samModel, device_mode: "AUTO" }, `SAM: ${samModel.split(/[\\/]/).pop()}`);
            samCache.set(samModel, samId);
          }
          inputs.sam_model_opt = [samId, 0];
        }
        const label = p.label || ADETAILER_TARGET_MAP[p.target]?.label || "Detail";
        const fdId = addNode("FaceDetailer", inputs, `ADetailer: ${label}`);
        imgOutRef = [fdId, 0];
      });
    };

    const adOrder = params.adetailer?.order === "before_upscale" ? "before_upscale" : "after_upscale";
    if (adOrder === "before_upscale") runAdetailerPasses();

    if (params.upscale?.enabled && !useTurbo) {
      const upMode = ["model", "hires", "latent", "seedvr2"].includes(params.upscale.mode) ? params.upscale.mode : "model";
      const upModel = String(params.upscale.model || "").trim();
      const upScaleReq = Number(params.upscale.scale);
      const upMethod = ["lanczos", "bicubic", "bilinear", "area", "nearest-exact"].includes(params.upscale.method)
        ? params.upscale.method
        : "lanczos";
      const upSteps = Number(params.upscale.steps) > 0
        ? clampInt(params.upscale.steps, 1, 150, steps)
        : useFast ? steps : Math.max(8, Math.round(steps * 0.65));   // Fast takes its own share of the steps
      const upDenoise = clampNum(params.upscale.denoise, 0.05, 1, 0.40);
      const canRunUp = upMode === "latent" || upMode === "seedvr2" || !!upModel;

      if (canRunUp) {
        if (params.upscale.saveBase) {
          addNode("SaveImage", {
            filename_prefix: `${prefix}_base`,
            images: imgOutRef,
          }, "Save Base Image");
        }
        if (upMode === "latent") {
          const latScale = upScaleReq > 0 ? clampNum(upScaleReq, 1.05, 4, 1.5) : 1.5;
          const latUpId = addNode("LatentUpscaleBy", {
            upscale_method: upMethod === "lanczos" ? "bislerp" : upMethod,
            scale_by: latScale,
            samples: [ksId, 0],
          }, `Latent Upscale (${latScale}x)`);
          const hiKsId = addSampler({
            seed,
            steps: upSteps,
            cfg,
            sampler_name: sampler,
            scheduler,
            denoise: upDenoise,
            model: modelRef,
            positive: posRef,
            negative: negRef,
            latent_image: [latUpId, 0],
          }, "Hires KSampler");
          const hiDecId = addNode("VAEDecode", {
            samples: [hiKsId, 0],
            vae: vaeRef,
          }, "Hires Decode");
          imgOutRef = [hiDecId, 0];
        } else if (upMode === "seedvr2") {
          const ditName = String(params.upscale.seedvr2Model || upModel || "seedvr2_ema_3b_fp8_e4m3fn.safetensors").trim();
          const svVaeName = String(params.upscale.seedvr2Vae || "ema_vae_fp16.safetensors").trim();
          const targetRes = Math.max(width, height) * (Number.isFinite(upScaleReq) && upScaleReq > 0 ? clampNum(upScaleReq, 1.05, 4, 2) : 2);
          const ditId = addNode("SeedVR2LoadDiTModel", {
            model: ditName,
            device: "cuda:0",
            blocks_to_swap: params.upscale.blockSwap ? clampInt(params.upscale.blockSwap, 1, 36, 16) : 0,
            offload_device: "cpu",
          }, "SeedVR2 DiT");
          const svVaeId = addNode("SeedVR2LoadVAEModel", {
            model: svVaeName,
            device: "cuda:0",
            encode_tiled: Boolean(params.upscale.blockSwap),
            decode_tiled: Boolean(params.upscale.blockSwap),
          }, "SeedVR2 VAE");
          const svUpId = addNode("SeedVR2VideoUpscaler", {
            image: imgOutRef,
            dit: [ditId, 0],
            vae: [svVaeId, 0],
            seed,
            resolution: clampInt(Math.round(targetRes / 16) * 16, 256, 4096, 2048),
            batch_size: 1,
            color_correction: "lab",
          }, "SeedVR2 1-Step Upscale");
          imgOutRef = [svUpId, 0];
        } else {
          const upLoadId = addNode("UpscaleModelLoader", {
            model_name: upModel,
          }, "Load Upscaler");
          const upId = addNode("ImageUpscaleWithModel", {
            upscale_model: [upLoadId, 0],
            image: imgOutRef,
          }, "Upscale Image");
          imgOutRef = [upId, 0];
          const nativeScale = detectUpscaleNativeScale(upModel);
          if (Number.isFinite(upScaleReq) && upScaleReq > 0 && Math.abs(upScaleReq - nativeScale) > 0.01) {
            const targetW = Math.max(64, Math.round((width * upScaleReq) / 8) * 8);
            const targetH = Math.max(64, Math.round((height * upScaleReq) / 8) * 8);
            const rsId = addNode("ImageScale", {
              image: imgOutRef,
              upscale_method: upMethod,
              width: targetW,
              height: targetH,
              crop: "disabled",
            }, `Resize (${targetW}×${targetH})`);
            imgOutRef = [rsId, 0];
          }
          if (upMode === "hires") {
            const hiEncId = addNode("VAEEncode", {
              pixels: imgOutRef,
              vae: vaeRef,
            }, "Hires Encode");
            const hiKsId = addSampler({
              seed,
              steps: upSteps,
              cfg,
              sampler_name: sampler,
              scheduler,
              denoise: upDenoise,
              model: modelRef,
              positive: posRef,
              negative: negRef,
              latent_image: [hiEncId, 0],
            }, "Hires KSampler");
            const hiDecId = addNode("VAEDecode", {
              samples: [hiKsId, 0],
              vae: vaeRef,
            }, "Hires Decode");
            imgOutRef = [hiDecId, 0];
          }
        }
      }
    }

    if (adOrder === "after_upscale") runAdetailerPasses();

    addNode("SaveImage", {
      filename_prefix: prefix,
      images: imgOutRef,
    }, "Save Image");

    return { graph, seed, width, height, turbo: useTurbo };
  }

  function compileMusicWorkflow(params = {}) {
    const model = String(params.model || params.checkpoint || "").trim();
    if (!model) throw new Error("Choose an ACE-Step 1.5 music checkpoint first.");
    const tags = String(params.tags || params.prompt || "").trim();
    if (!tags) throw new Error("Describe music style tags (genre, instruments, mood) first.");
    const lyrics = String(params.lyrics || "").trim() || "[instrumental]";
    const seconds = clampNum(params.duration ?? params.durationSec, 10, 240, 30);
    const bpm = clampInt(params.bpm, 40, 220, 120);
    const steps = clampInt(params.steps, 4, 60, 8);
    const cfg = clampNum(params.cfg, 0.5, 10, 1.0);
    const seed = params.seed !== "" && params.seed != null && Number.isFinite(Number(params.seed)) && Number(params.seed) >= 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 2147483647);
    const prefix = String(params.prefix || "SLM_Music").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "SLM_Music";
    const nodes = params.installedNodes || {};

    const graph = {};
    let nextId = 1;
    const addNode = (class_type, inputs, metaTitle = "") => {
      const id = String(nextId++);
      graph[id] = { class_type, inputs };
      if (metaTitle) graph[id]._meta = { title: metaTitle };
      return id;
    };

    const ckptId = addNode("CheckpointLoaderSimple", { ckpt_name: model }, "Load ACE-Step 1.5");
    const encId = addNode("TextEncodeAceStepAudio1.5", {
      clip: [ckptId, 1],
      tags,
      lyrics,
      seed,
      bpm,
      duration: seconds,
      timesignature: String(params.timesig || "4"),
      language: String(params.language || "en"),
      cfg_scale: clampNum(params.lyricCfg, 0.5, 8, 2.0),
    }, "ACE-Step Lyrics & Tags");
    const negId = addNode("ConditioningZeroOut", { conditioning: [encId, 0] }, "Zero Negative Conditioning");
    const latId = addNode("EmptyAceStepLatentAudio", {
      seconds,
      batch_size: 1,
    }, "Empty Audio Latent");
    const ksId = addNode("KSampler", {
      model: [ckptId, 0],
      positive: [encId, 0],
      negative: [negId, 0],
      latent_image: [latId, 0],
      seed,
      steps,
      cfg,
      sampler_name: String(params.sampler || "euler"),
      scheduler: String(params.scheduler || "simple"),
      denoise: 1.0,
    }, "ACE-Step Sampler");
    const decId = addNode("VAEDecodeAudio", {
      samples: [ksId, 0],
      vae: [ckptId, 2],
    }, "Decode Audio");

    const fmt = String(params.format || "mp3").toLowerCase();
    if (fmt === "mp3" && nodes.SaveAudioMP3 !== false) {
      addNode("SaveAudioMP3", {
        audio: [decId, 0],
        filename_prefix: prefix,
        quality: String(params.mp3Quality || "V0"),
      }, "Save Audio MP3");
    } else {
      addNode("SaveAudio", {
        audio: [decId, 0],
        filename_prefix: prefix,
      }, "Save Audio");
    }

    return { graph, seed, seconds, bpm, steps, cfg };
  }

  // ---------- pure binary PNG metadata parser (no eval, no HTML injection) ----------
  function parseA1111Parameters(text = "") {
    const out = { positive: "", negative: "", steps: null, cfg: null, sampler: "", scheduler: "", seed: null, width: null, height: null, checkpoint: "" };
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    const negIdx = lines.findIndex(l => l.startsWith("Negative prompt:"));
    const stepsIdx = lines.findIndex(l => /^Steps:\s*\d+/i.test(l));
    if (negIdx >= 0) {
      out.positive = lines.slice(0, negIdx).join("\n").trim();
      const negEnd = stepsIdx > negIdx ? stepsIdx : lines.length;
      out.negative = lines.slice(negIdx, negEnd).join("\n").replace(/^Negative prompt:\s*/i, "").trim();
    } else if (stepsIdx >= 0) {
      out.positive = lines.slice(0, stepsIdx).join("\n").trim();
    } else {
      out.positive = text.trim();
    }
    if (stepsIdx >= 0) {
      const kv = lines.slice(stepsIdx).join(", ");
      const num = re => { const m = kv.match(re); return m ? Number(m[1]) : null; };
      const str = re => { const m = kv.match(re); return m ? m[1].trim() : ""; };
      out.steps = num(/Steps:\s*(\d+)/i);
      out.cfg = num(/CFG scale:\s*([0-9.]+)/i);
      out.seed = num(/Seed:\s*(\d+)/i);
      out.sampler = str(/Sampler:\s*([^,]+)/i);
      out.scheduler = str(/Schedule type:\s*([^,]+)/i);
      out.checkpoint = str(/Model:\s*([^,]+)/i);
      const sz = kv.match(/Size:\s*(\d+)x(\d+)/i);
      if (sz) { out.width = Number(sz[1]); out.height = Number(sz[2]); }
    }
    return out;
  }

  function extractFromComfyPromptGraph(promptObj) {
    const out = { positive: "", negative: "", steps: null, cfg: null, sampler: "", scheduler: "", seed: null, width: null, height: null, checkpoint: "", loras: [] };
    if (!promptObj || typeof promptObj !== "object") return out;
    const nodes = Object.values(promptObj);
    const ck = nodes.find(n => n?.class_type === "CheckpointLoaderSimple");
    if (ck?.inputs?.ckpt_name) out.checkpoint = String(ck.inputs.ckpt_name);
    const ks = nodes.find(n => ["KSampler", "KSamplerAdvanced", "SLRelaySampler"].includes(n?.class_type));
    if (ks?.inputs) {
      if (Number.isFinite(Number(ks.inputs.steps))) out.steps = Number(ks.inputs.steps);
      if (Number.isFinite(Number(ks.inputs.cfg))) out.cfg = Number(ks.inputs.cfg);
      if (Number.isFinite(Number(ks.inputs.seed))) out.seed = Number(ks.inputs.seed);
      if (ks.inputs.sampler_name) out.sampler = String(ks.inputs.sampler_name);
      if (ks.inputs.scheduler) out.scheduler = String(ks.inputs.scheduler);
      const posLink = Array.isArray(ks.inputs.positive) ? promptObj[String(ks.inputs.positive[0])] : null;
      const negLink = Array.isArray(ks.inputs.negative) ? promptObj[String(ks.inputs.negative[0])] : null;
      if (typeof posLink?.inputs?.text === "string") out.positive = posLink.inputs.text;
      if (typeof negLink?.inputs?.text === "string") out.negative = negLink.inputs.text;
    }
    const lat = nodes.find(n => n?.class_type === "EmptyLatentImage");
    if (lat?.inputs) {
      if (Number.isFinite(Number(lat.inputs.width))) out.width = Number(lat.inputs.width);
      if (Number.isFinite(Number(lat.inputs.height))) out.height = Number(lat.inputs.height);
    }
    for (const n of nodes) {
      if (n?.class_type === "LoraLoader" && n.inputs?.lora_name) {
        out.loras.push({
          name: String(n.inputs.lora_name),
          strengthModel: clampNum(n.inputs.strength_model, -4, 4, 0.8),
          strengthClip: clampNum(n.inputs.strength_clip, -4, 4, 0.8),
          enabled: true,
        });
      }
    }
    const upLoader = nodes.find(n => n?.class_type === "UpscaleModelLoader" && n.inputs?.model_name);
    if (upLoader) {
      out.upscale = {
        enabled: true,
        model: String(upLoader.inputs.model_name),
      };
    }
    const adPasses = [];
    for (const n of nodes) {
      if (n?.class_type === "FaceDetailer" && n.inputs) {
        const detLink = Array.isArray(n.inputs.bbox_detector) ? promptObj[String(n.inputs.bbox_detector[0])] : null;
        const samLink = Array.isArray(n.inputs.sam_model_opt) ? promptObj[String(n.inputs.sam_model_opt[0])] : null;
        const detModel = detLink?.inputs?.model_name ? String(detLink.inputs.model_name) : "";
        if (!detModel) continue;
        const info = classifyAdetailerModel(detModel);
        adPasses.push({
          ...createDefaultAdetailerPass(info.target, [detModel]),
          model: detModel,
          denoise: clampNum(n.inputs.denoise, 0.01, 1, 0.4),
          bboxThreshold: clampNum(n.inputs.bbox_threshold, 0.05, 1, 0.5),
          guideSize: clampNum(n.inputs.guide_size, 64, 4096, 512),
          maxSize: clampNum(n.inputs.max_size, 256, 4096, 1024),
          bboxCropFactor: clampNum(n.inputs.bbox_crop_factor, 1, 10, 3),
          bboxDilation: clampInt(n.inputs.bbox_dilation, -512, 512, 10),
          feather: clampInt(n.inputs.feather, 0, 100, 5),
          samModel: samLink?.inputs?.model_name ? String(samLink.inputs.model_name) : "",
          samHint: ADETAILER_SAM_HINTS.includes(n.inputs.sam_detection_hint) ? n.inputs.sam_detection_hint : "center-1",
        });
      }
    }
    if (adPasses.length) out.adetailerPasses = adPasses;
    return out;
  }

  function parsePngMetadata(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) {
      return { ok: false, error: "Not a valid PNG file.", chunks: {}, parsed: null, promptGraph: null, workflowJson: null };
    }
    const dec = new TextDecoder("utf-8", { fatal: false });
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunks = {};
    let off = 8;
    while (off + 8 <= bytes.length) {
      const len = dv.getUint32(off, false);
      const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
      const dataStart = off + 8;
      if (dataStart + len > bytes.length) break;
      if (type === "tEXt") {
        const chunk = bytes.subarray(dataStart, dataStart + len);
        const nul = chunk.indexOf(0);
        if (nul > 0) {
          const key = dec.decode(chunk.subarray(0, nul));
          const val = dec.decode(chunk.subarray(nul + 1));
          chunks[key] = val;
        }
      } else if (type === "iTXt") {
        const chunk = bytes.subarray(dataStart, dataStart + len);
        const nul = chunk.indexOf(0);
        if (nul > 0 && nul + 2 < chunk.length) {
          const key = dec.decode(chunk.subarray(0, nul));
          const compressed = chunk[nul + 1] === 1;
          if (!compressed) {
            let p = nul + 3;
            const langEnd = chunk.indexOf(0, p);
            if (langEnd >= 0) {
              const transEnd = chunk.indexOf(0, langEnd + 1);
              if (transEnd >= 0) chunks[key] = dec.decode(chunk.subarray(transEnd + 1));
            }
          }
        }
      }
      if (type === "IEND") break;
      off = dataStart + len + 4;
    }

    let promptGraph = null;
    let workflowJson = null;
    let parsed = null;
    if (chunks.prompt) {
      try {
        promptGraph = JSON.parse(chunks.prompt);
        parsed = extractFromComfyPromptGraph(promptGraph);
      } catch {}
    }
    if (chunks.workflow) {
      try { workflowJson = JSON.parse(chunks.workflow); } catch {}
    }
    if (!parsed && chunks.parameters) {
      parsed = parseA1111Parameters(chunks.parameters);
    }
    return {
      ok: Boolean(parsed || promptGraph || workflowJson),
      chunks,
      parsed,
      promptGraph,
      workflowJson,
      error: (parsed || promptGraph || workflowJson) ? "" : "No ComfyUI or A1111 metadata found in this PNG.",
    };
  }

  // ---------- Danbooru prompt token helpers ----------
  function getPromptTokenAtCursor(text = "", cursorPos = 0) {
    const s = String(text || "");
    const pos = Math.max(0, Math.min(s.length, Number(cursorPos) || 0));
    let start = pos;
    while (start > 0 && !/[,\n(]/.test(s[start - 1])) start--;
    const raw = s.slice(start, pos);
    const trimmedStart = start + (raw.length - raw.trimStart().length);
    const token = s.slice(trimmedStart, pos).trim();
    return { start: trimmedStart, end: pos, token };
  }

  function replacePromptToken(text = "", start = 0, end = 0, tag = "") {
    const s = String(text || "");
    const clean = String(tag || "").trim().replace(/_/g, " ");
    const before = s.slice(0, start);
    const after = s.slice(end);
    const trimmedAfter = after.replace(/^\s+/, "");
    const suffix = trimmedAfter.startsWith(",") ? "" : ", ";
    const next = before + clean + suffix + trimmedAfter;
    return { text: next, cursor: (before + clean + suffix).length };
  }

  function _stripTagWrapper(rawToken) {
    let s = String(rawToken || "");
    let leftPad = s.length - s.trimStart().length;
    let rightPad = s.length - s.trimEnd().length;
    let startOff = leftPad;
    let endOff = s.length - rightPad;
    let core = s.slice(startOff, endOff);
    let weight = 1.0;

    // Repeated outer parens/brackets e.g. ((official style:1.2)) or [blurry]
    while (core.length >= 2) {
      if (core.startsWith("(") && core.endsWith(")")) {
        const inner = core.slice(1, -1);
        const wm = inner.match(/^([\s\S]+):([-+]?\d+(?:\.\d+)?)$/);
        if (wm) {
          const parsedW = Number(wm[2]);
          if (Number.isFinite(parsedW)) {
            weight = parsedW;
            const innerTrimLeft = wm[1].length - wm[1].trimStart().length;
            const innerTrimRight = wm[1].length - wm[1].trimEnd().length;
            startOff += 1 + innerTrimLeft;
            endOff = startOff + wm[1].length - innerTrimLeft - innerTrimRight;
            core = wm[1].trim();
            break;
          }
        }
        weight = Number((weight * 1.1).toFixed(2));
        startOff += 1;
        endOff -= 1;
        core = inner;
        continue;
      }
      if (core.startsWith("[") && core.endsWith("]")) {
        weight = Number((weight * 0.9).toFixed(2));
        startOff += 1;
        endOff -= 1;
        core = core.slice(1, -1);
        continue;
      }
      break;
    }
    const trimL = core.length - core.trimStart().length;
    const trimR = core.length - core.trimEnd().length;
    startOff += trimL;
    endOff -= trimR;
    core = core.trim();
    const unescaped = core.replace(/\\([()[\]])/g, "$1");
    return { core: unescaped, startOff, endOff, weight };
  }

  function parsePromptTagSegments(text = "") {
    const s = String(text ?? "");
    const segs = [];
    let start = 0;
    let depth = 0;

    const pushChunk = (cStart, cEnd) => {
      if (cEnd <= cStart) return;
      const chunk = s.slice(cStart, cEnd);
      if (!chunk.trim()) {
        segs.push({ type: "sep", start: cStart, end: cEnd, raw: chunk });
        return;
      }
      const { core, startOff, endOff, weight } = _stripTagWrapper(chunk);
      if (!core) {
        segs.push({ type: "sep", start: cStart, end: cEnd, raw: chunk });
        return;
      }
      const hlStart = cStart + startOff;
      const hlEnd = Math.max(hlStart + 1, cStart + endOff);
      let kind = "tag";
      if (/^<lora:[^:>]+(?::[^>]+)?>$/i.test(core)) kind = "lora";
      else if (/^(?:embedding|ti):/i.test(core)) kind = "embedding";
      else if (/^BREAK$/i.test(core)) kind = "break";
      const slug = kind === "tag" ? normalizeTagName(core) : core.toLowerCase();

      if (hlStart > cStart) segs.push({ type: "sep", start: cStart, end: hlStart, raw: s.slice(cStart, hlStart) });
      segs.push({
        type: "tag",
        kind,
        start: hlStart,
        end: hlEnd,
        chunkStart: cStart,
        chunkEnd: cEnd,
        raw: s.slice(hlStart, hlEnd),
        display: core,
        slug: slug || core.toLowerCase(),
        weight: Math.round(weight * 100) / 100,
      });
      if (hlEnd < cEnd) segs.push({ type: "sep", start: hlEnd, end: cEnd, raw: s.slice(hlEnd, cEnd) });
    };

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) { i++; continue; }
      if (ch === "(" || ch === "[" || ch === "<") depth++;
      else if ((ch === ")" || ch === "]" || ch === ">") && depth > 0) depth--;
      if ((ch === "," || ch === "\n") && depth === 0) {
        pushChunk(start, i);
        segs.push({ type: "sep", start: i, end: i + 1, raw: ch });
        start = i + 1;
      }
    }
    pushChunk(start, s.length);
    return segs;
  }

  function explainPromptTagLocal(rawOrSeg, extra = {}) {
    const seg = typeof rawOrSeg === "object" && rawOrSeg
      ? rawOrSeg
      : (parsePromptTagSegments(String(rawOrSeg || "")).find(x => x.type === "tag") || {
          kind: "tag",
          display: String(rawOrSeg || "").trim(),
          slug: normalizeTagName(rawOrSeg || ""),
          weight: 1.0,
        });
    const display = String(seg.display || extra.display || "").trim();
    const slug = String(seg.slug || normalizeTagName(display)).trim();
    const weight = Number(extra.weight ?? seg.weight ?? 1.0);
    const catId = extra.cat != null ? normalizeTagCategory(extra.cat) : null;
    const count = Number(extra.count || 0) || 0;
    const dataset = String(extra.dataset || "").trim();
    const source = String(extra.source || "").trim();
    const sourcesFound = Array.isArray(extra.sourcesFound) ? extra.sourcesFound.filter(Boolean) : [];
    const nice = (display || slug.replace(/_/g, " ")).trim();

    if (seg.kind === "break") {
      return {
        tag: "BREAK",
        display: "BREAK",
        badge: "SYNTAX",
        source: "Syntax",
        cat: 5,
        count: 0,
        weight: 1,
        text: "CLIP 75-token chunk separator — starts a fresh conditioning block so later tags don't compete with earlier ones.",
      };
    }
    if (seg.kind === "lora") {
      const m = display.match(/^<lora:([^:>]+)(?::([^>]+))?>$/i);
      const lname = m ? m[1].trim() : display;
      const lw = m && m[2] ? m[2].trim() : "1.0";
      return {
        tag: display,
        display: lname,
        badge: "LORA",
        source: "LoRA",
        cat: 5,
        count: 0,
        weight: Number(lw) || 1,
        text: `Injects LoRA '${lname}' at strength ${lw}×.`,
      };
    }
    if (seg.kind === "embedding") {
      const ename = display.replace(/^(?:embedding|ti):/i, "").trim();
      return {
        tag: display,
        display: ename || display,
        badge: "EMBEDDING",
        source: "Embedding",
        cat: 5,
        count: 0,
        weight,
        text: `Textual Inversion embedding token '${ename}'.`,
      };
    }

    const triggerModels = Array.isArray(extra.triggerModels) ? extra.triggerModels.filter(Boolean) : [];
    const consensus = extra.civitaiConsensus === "quality" || extra.civitaiConsensus === "negative" ? extra.civitaiConsensus : "";
    const catLabel = catId != null ? tagCategoryLabel(catId, false) : "";
    const badgeParts = [];
    if (triggerModels.length) badgeParts.push("TRIGGER");
    else if (source) badgeParts.push(source.toUpperCase());
    if (catLabel) badgeParts.push(catLabel.toUpperCase());
    else if (!badgeParts.length) badgeParts.push(consensus ? "CIVITAI" : "TAG");
    const badge = badgeParts.join(" · ");

    const consensusNote = consensus === "quality"
      ? " Common in top Civitai gallery prompts for this model."
      : consensus === "negative"
        ? " Common in Civitai negative prompts for this model."
        : "";

    if (extra.summary) {
      const trigPrefix = triggerModels.length
        ? `Trigger for ${triggerModels.slice(0, 2).join(", ")}. `
        : "";
      return {
        tag: slug,
        display: nice,
        badge,
        source,
        sourcesFound,
        cat: catId ?? 0,
        count,
        dataset,
        weight,
        text: `${trigPrefix}${extra.summary}${consensusNote}`.trim(),
      };
    }

    if (extra.loading) {
      const localHint = count > 0
        ? ` (${catLabel || "Tag"} · ${count.toLocaleString()} posts${dataset ? ` in ${dataset}` : ""})`
        : "";
      return {
        tag: slug,
        display: nice,
        badge: catLabel ? catLabel.toUpperCase() : "TAG",
        source: "",
        cat: catId ?? 0,
        count,
        dataset,
        weight,
        text: `Looking up on Danbooru, Gelbooru, e621…${localHint}`,
      };
    }

    const prefix = triggerModels.length
      ? `Trigger word for ${triggerModels.slice(0, 2).join(", ")}${triggerModels.length > 2 ? ` +${triggerModels.length - 2}` : ""}. `
      : "";

    let text = "";
    if (sourcesFound.length) {
      const srcStr = sourcesFound.join(", ");
      const details = [catLabel, count > 0 ? `${count.toLocaleString()} posts` : ""].filter(Boolean).join(" · ");
      text = `${prefix}Indexed on ${srcStr}${details ? ` (${details})` : ""} — no wiki description available.${consensusNote}`;
    } else if (count > 0 || dataset) {
      const details = [catLabel, count > 0 ? `${count.toLocaleString()} posts` : "", dataset].filter(Boolean).join(" · ");
      text = `${prefix}Indexed locally (${details || nice}) — no entry found on Danbooru, Gelbooru, or e621.${consensusNote}`;
    } else if (consensus === "quality") {
      text = `${prefix}Top Civitai gallery prompt tag for this model (no booru wiki entry found).`;
    } else if (consensus === "negative") {
      text = `${prefix}Common Civitai gallery negative tag for this model (no booru wiki entry found).`;
    } else if (prefix) {
      text = `${prefix}No wiki entry found on Danbooru, Gelbooru, or e621.`;
    } else {
      text = "No entry found on Danbooru, Gelbooru, e621, or Civitai.";
    }

    return {
      tag: slug,
      display: nice,
      badge,
      source,
      sourcesFound,
      cat: catId ?? 0,
      count,
      dataset,
      weight,
      text: text.trim(),
    };
  }

  // ---------- Tag dataset parsing, filtering, editing & export helpers ----------
  const TAG_CATEGORIES = [
    { id: 0, label: "General", short: "gen" },
    { id: 1, label: "Artist", short: "artist" },
    { id: 3, label: "Copyright", short: "copy" },
    { id: 4, label: "Character", short: "char" },
    { id: 5, label: "Meta", short: "meta" },
  ];
  const VALID_TAG_CATS = new Set([0, 1, 3, 4, 5]);
  const TAG_CAT_MAP = {
    "0": 0, general: 0, tag: 0,
    "1": 1, artist: 1, creator: 1,
    "3": 3, copyright: 3, series: 3, parody: 3,
    "4": 4, character: 4, char: 4,
    "5": 5, meta: 5, quality: 5, "7": 5, "8": 5,
  };
  const TAG_MAX_ENTRIES = 120000;

  function normalizeTagCategory(raw) {
    if (raw === null || raw === undefined || raw === "") return 0;
    const s = String(raw).trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(TAG_CAT_MAP, s)) return TAG_CAT_MAP[s];
    const n = Number.parseInt(s, 10);
    if (VALID_TAG_CATS.has(n)) return n;
    if (n === 7 || n === 8) return 5;
    return 0;
  }

  function tagCategoryLabel(cat, shortForm = false) {
    const c = normalizeTagCategory(cat);
    const found = TAG_CATEGORIES.find(x => x.id === c) || TAG_CATEGORIES[0];
    return shortForm ? found.short : found.label;
  }

  function normalizeTagName(raw) {
    const t = String(raw || "").trim().toLowerCase().replace(/\s+/g, "_").replace(/_{2,}/g, "_").replace(/^,+|,+$/g, "");
    if (!t || t.length > 100 || /[\r\n\0]/.test(t)) return "";
    return t;
  }

  function parseCsvRow(line) {
    const out = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === ",") {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function parseTagDatasetText(rawText = "") {
    const map = new Map();
    const trimmed = String(rawText || "").trimStart();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) {
          for (const row of arr) {
            if (map.size >= TAG_MAX_ENTRIES) break;
            const tag = normalizeTagName(typeof row === "string" ? row : (row?.tag || row?.name));
            if (!tag) continue;
            const count = typeof row === "string" ? 0 : Math.max(0, Number.parseInt(String(row?.count ?? row?.post_count ?? 0), 10) || 0);
            const cat = typeof row === "string" ? 0 : normalizeTagCategory(row && "cat" in row ? row.cat : row?.category);
            const prev = map.get(tag);
            if (!prev || count > prev.count || (count === prev.count && prev.cat === 0 && cat !== 0)) {
              map.set(tag, { tag, cat, count });
            }
          }
          return [...map.values()].sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
        }
      } catch {}
    }
    const lines = String(rawText || "").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (map.size >= TAG_MAX_ENTRIES) break;
      const line = lines[i].trim();
      if (!line || line.startsWith("#")) continue;
      const row = parseCsvRow(line);
      const first = String(row[0] || "").trim();
      if (!first) continue;
      if (i === 0 && /^(tag|name|tag_name)$/i.test(first) && (row.length === 1 || !/^\d+$/.test(String(row[1] || "").trim()))) {
        continue;
      }
      let cat = 0;
      let count = 0;
      let tagRaw = first;
      if (row.length >= 3) {
        const c2 = String(row[1] || "").trim();
        const c3 = String(row[2] || "").trim();
        if (/^\d+$/.test(c3)) { cat = normalizeTagCategory(c2); count = Number.parseInt(c3, 10); }
        else if (/^\d+$/.test(c2)) { count = Number.parseInt(c2, 10); cat = normalizeTagCategory(c3); }
      } else if (row.length === 2) {
        const c2 = String(row[1] || "").trim();
        if (/^\d+$/.test(c2)) count = Number.parseInt(c2, 10);
        else cat = normalizeTagCategory(c2);
      } else if (first.includes("\t")) {
        const parts = first.split("\t");
        tagRaw = parts[0].trim();
        if (parts.length >= 3 && /^\d+$/.test(parts[2].trim())) {
          cat = normalizeTagCategory(parts[1]);
          count = Number.parseInt(parts[2].trim(), 10);
        } else if (parts.length >= 2 && /^\d+$/.test(parts[1].trim())) {
          count = Number.parseInt(parts[1].trim(), 10);
        }
      } else {
        const m = first.match(/^(\S+)\s+(\d+)$/);
        if (m) { tagRaw = m[1]; count = Number.parseInt(m[2], 10); }
      }
      const tag = normalizeTagName(tagRaw);
      if (!tag) continue;
      const prev = map.get(tag);
      if (!prev || count > prev.count || (count === prev.count && prev.cat === 0 && cat !== 0)) {
        map.set(tag, { tag, cat, count: Math.max(0, count) });
      }
    }
    return [...map.values()].sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  }

  function parseBlocklistPatterns(raw = "") {
    return String(raw || "")
      .split(/[\n,]+/)
      .map(x => x.trim().toLowerCase().replace(/\s+/g, "_"))
      .filter(Boolean)
      .slice(0, 200)
      .map(pat => {
        if (pat.includes("*")) {
          const escRe = pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
          return { pat, re: new RegExp(`^${escRe}$`, "i") };
        }
        return { pat, re: null };
      });
  }

  function matchesBlocklist(tag, patterns = []) {
    if (!patterns || !patterns.length) return false;
    const t = String(tag || "").toLowerCase();
    const sp = t.replace(/_/g, " ");
    for (const p of patterns) {
      if (p.re) {
        if (p.re.test(t) || p.re.test(sp)) return true;
      } else {
        const patSp = p.pat.replace(/_/g, " ");
        if (t.includes(p.pat) || sp.includes(patSp)) return true;
      }
    }
    return false;
  }

  function filterTagEntries(entries = [], opts = {}) {
    const minCount = Math.max(0, Number(opts.minCount) || 0);
    const maxTags = Math.max(1, Math.min(TAG_MAX_ENTRIES, Number(opts.maxTags) || TAG_MAX_ENTRIES));
    const hasCats = Array.isArray(opts.categories);
    const catSet = hasCats ? new Set(opts.categories.map(normalizeTagCategory)) : null;
    const patterns = Array.isArray(opts.blocklist) ? opts.blocklist : parseBlocklistPatterns(opts.blocklist || "");
    const q = String(opts.query || "").trim().toLowerCase().replace(/\s+/g, "_");
    const qSp = q.replace(/_/g, " ");

    const items = [];
    const categoryCounts = { "0": 0, "1": 0, "3": 0, "4": 0, "5": 0 };
    let droppedByCount = 0;
    let droppedByCat = 0;
    let droppedByBlock = 0;

    for (const raw of entries) {
      const tag = normalizeTagName(raw?.tag || raw?.name);
      if (!tag) continue;
      const count = Math.max(0, Number(raw?.count) || 0);
      const cat = normalizeTagCategory(raw && "cat" in raw ? raw.cat : raw?.category);
      if (count < minCount) { droppedByCount++; continue; }
      if (catSet && !catSet.has(cat)) { droppedByCat++; continue; }
      if (matchesBlocklist(tag, patterns)) { droppedByBlock++; continue; }
      if (q) {
        const sp = tag.replace(/_/g, " ");
        if (!tag.includes(q) && !sp.includes(qSp)) continue;
      }
      categoryCounts[String(cat)] = (categoryCounts[String(cat)] || 0) + 1;
      items.push({ tag, cat, count });
    }
    items.sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
    const droppedByLimit = Math.max(0, items.length - maxTags);
    const finalItems = items.slice(0, maxTags);
    return {
      items: finalItems,
      totalIn: entries.length,
      filteredOut: entries.length - finalItems.length,
      droppedByCount,
      droppedByCat,
      droppedByBlock,
      droppedByLimit,
      categoryCounts,
    };
  }

  function mergeTagEntries(existing = [], incoming = [], preferIncomingCat = false) {
    const map = new Map();
    const ingest = (arr, isIncoming) => {
      for (const row of arr || []) {
        if (map.size >= TAG_MAX_ENTRIES && !map.has(row?.tag)) continue;
        const tag = normalizeTagName(typeof row === "string" ? row : (row?.tag || row?.name));
        if (!tag) continue;
        const count = typeof row === "string" ? 0 : Math.max(0, Number.parseInt(String(row?.count ?? 0), 10) || 0);
        const cat = typeof row === "string" ? 0 : normalizeTagCategory(row && "cat" in row ? row.cat : row?.category);
        const prev = map.get(tag);
        if (!prev) {
          map.set(tag, { tag, cat, count });
        } else {
          const bestCount = Math.max(prev.count, count);
          const bestCat = (cat !== 0 && (prev.cat === 0 || (isIncoming && preferIncomingCat))) ? cat : prev.cat;
          map.set(tag, { tag, cat: bestCat, count: bestCount });
        }
      }
    };
    ingest(existing, false);
    ingest(incoming, true);
    return [...map.values()]
      .sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
      .slice(0, TAG_MAX_ENTRIES);
  }

  function serializeTagDataset(entries = [], format = "csv") {
    const fmt = String(format || "csv").toLowerCase();
    const clean = (entries || []).map(e => ({
      tag: normalizeTagName(e?.tag || e?.name),
      cat: normalizeTagCategory(e && "cat" in e ? e.cat : e?.category),
      count: Math.max(0, Number(e?.count) || 0),
    })).filter(e => e.tag);
    if (fmt === "txt") {
      return clean.map(e => e.tag).join("\n") + (clean.length ? "\n" : "");
    }
    const csvEsc = v => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    return clean.map(e => `${csvEsc(e.tag)},${e.cat},${e.count}`).join("\n") + (clean.length ? "\n" : "");
  }

  function slugifyDatasetId(rawName = "", existingIds = []) {
    const used = new Set((existingIds || []).map(x => String(x || "").toLowerCase()));
    let base = String(rawName || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 36);
    if (!base || !/^[a-z0-9]/.test(base)) base = "dataset";
    if (!used.has(base)) return base;
    for (let n = 2; n < 1000; n++) {
      const cand = `${base.slice(0, 30)}_${n}`;
      if (!used.has(cand)) return cand;
    }
    return `dataset_${Date.now()}`;
  }

  function formatTagAutocompleteHint(datasets = [], fallbackTagFile = "", fallbackTotal = 0) {
    const list = Array.isArray(datasets) ? datasets : [];
    const enabled = list.filter(d => d && d.enabled !== false && (Number(d.count || 0) > 0 || d.file));
    if (enabled.length > 1) {
      const sum = enabled.reduce((acc, d) => acc + (Number(d.count || 0) || 0), 0);
      const countText = sum > 0 ? ` (${sum.toLocaleString()} tags)` : "";
      return `Tag autocomplete · ${enabled.length} datasets${countText}`;
    }
    if (enabled.length === 1) {
      const d = enabled[0];
      const name = String(d.name || "").trim() || (d.file ? String(d.file).split(/[\\/]/).pop() : "Dataset");
      const cnt = Number(d.count || fallbackTotal || 0);
      return `Tag autocomplete · ${name}${cnt > 0 ? ` (${cnt.toLocaleString()})` : ""}`;
    }
    if (list.length > 0 && !enabled.length) {
      return `Tag autocomplete paused (${list.length} dataset${list.length > 1 ? "s" : ""} disabled)`;
    }
    if (fallbackTagFile) {
      const fn = String(fallbackTagFile).split(/[\\/]/).pop();
      return `Tag autocomplete active · ${fn}`;
    }
    return "No local tag dataset active";
  }

  function mergeMultiDatasetTags(datasetInputs = [], maxEntries = TAG_MAX_ENTRIES) {
    const lim = Math.max(1, Math.min(TAG_MAX_ENTRIES, Number(maxEntries) || TAG_MAX_ENTRIES));
    const map = new Map();
    for (const ds of datasetInputs || []) {
      if (!ds || ds.enabled === false) continue;
      const dsId = String(ds.id || "");
      const dsName = String(ds.name || dsId || "").trim();
      for (const row of ds.tags || []) {
        const tag = normalizeTagName(typeof row === "string" ? row : (row?.tag || row?.name));
        if (!tag) continue;
        const count = typeof row === "string" ? 0 : Math.max(0, Number.parseInt(String(row?.count ?? 0), 10) || 0);
        const cat = typeof row === "string" ? 0 : normalizeTagCategory(row && "cat" in row ? row.cat : row?.category);
        const prev = map.get(tag);
        if (!prev) {
          map.set(tag, { tag, cat, count, datasetId: dsId, dataset: dsName });
        } else {
          const takeNew = count > prev.count;
          const bestCat = (cat !== 0 && (prev.cat === 0 || takeNew)) ? cat : prev.cat;
          map.set(tag, {
            tag,
            cat: bestCat,
            count: Math.max(prev.count, count),
            datasetId: takeNew ? dsId : prev.datasetId,
            dataset: takeNew ? dsName : prev.dataset,
          });
        }
      }
    }
    return [...map.values()]
      .sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
      .slice(0, lim);
  }

  function computeExpectedOutputSize(params = {}) {
    const baseWidth = clampInt(params.width, 64, 4096, 1024);
    const baseHeight = clampInt(params.height, 64, 4096, 1024);
    const up = params.upscale;
    if (!up?.enabled) {
      return {
        baseWidth,
        baseHeight,
        width: baseWidth,
        height: baseHeight,
        scale: 1,
        upscaled: false,
        mode: "",
        megapixels: Number(((baseWidth * baseHeight) / 1e6).toFixed(2)),
      };
    }
    const mode = ["model", "hires", "latent", "seedvr2"].includes(up.mode) ? up.mode : "model";
    const model = String(up.model || "").trim();
    if (mode !== "latent" && mode !== "seedvr2" && !model) {
      return {
        baseWidth,
        baseHeight,
        width: baseWidth,
        height: baseHeight,
        scale: 1,
        upscaled: false,
        mode,
        megapixels: Number(((baseWidth * baseHeight) / 1e6).toFixed(2)),
      };
    }
    const reqScale = Number(up.scale);
    const nativeScale = mode === "latent" ? 1.5 : mode === "seedvr2" ? 2 : detectUpscaleNativeScale(model);
    const effScale = Number.isFinite(reqScale) && reqScale > 0
      ? Math.max(1.05, Math.min(4, reqScale))
      : nativeScale;
    const exactMatch = mode !== "latent" && mode !== "seedvr2" && (!Number.isFinite(reqScale) || reqScale <= 0 || Math.abs(reqScale - nativeScale) <= 0.01);
    const width = exactMatch
      ? Math.round(baseWidth * nativeScale)
      : Math.max(64, Math.round((baseWidth * effScale) / 8) * 8);
    const height = exactMatch
      ? Math.round(baseHeight * nativeScale)
      : Math.max(64, Math.round((baseHeight * effScale) / 8) * 8);
    return {
      baseWidth,
      baseHeight,
      width,
      height,
      scale: Number(effScale.toFixed(2)),
      upscaled: width !== baseWidth || height !== baseHeight,
      mode,
      nativeScale,
      megapixels: Number(((width * height) / 1e6).toFixed(2)),
    };
  }

  function estimateClipTokens(text = "") {
    const raw = String(text || "").trim();
    if (!raw) return { tokens: 0, chunks: 1, chunkLimit: 75, overChunk: false };
    // Strip SD weight syntax while keeping content, split punctuation/words approximating BPE pieces
    const stripped = raw
      .replace(/\\([()])/g, "$1")
      .replace(/:[-+]?\d+(?:\.\d+)?(?=\))/g, "")
      .replace(/[()[\]{}]/g, " ")
      .replace(/\bBREAK\b/g, " ");
    const pieces = stripped.match(/[A-Za-z0-9]+|[,.;:!?/+\-*=<>@#%&~_]/g) || [];
    let tokens = 0;
    for (const p of pieces) {
      if (p.length <= 4) tokens += 1;
      else if (p.length <= 10) tokens += Math.ceil(p.length / 4.2);
      else tokens += Math.ceil(p.length / 3.6);
    }
    const breakCount = (raw.match(/\bBREAK\b/g) || []).length;
    const chunks = Math.max(1, Math.ceil(tokens / 75)) + breakCount;
    return { tokens, chunks, chunkLimit: 75, overChunk: tokens > 75 };
  }

  function cleanPromptTags(text = "") {
    const raw = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!raw) return "";
    // Split on top-level commas (ignore commas inside parens or brackets)
    const parts = [];
    let buf = "";
    let depth = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length) {
        buf += ch + raw[i + 1];
        i++;
        continue;
      }
      if (ch === "(" || ch === "[") depth++;
      else if ((ch === ")" || ch === "]") && depth > 0) depth--;
      if (ch === "," && depth === 0) {
        const cleaned = buf.replace(/\s+/g, " ").trim();
        if (cleaned) parts.push(cleaned);
        buf = "";
      } else {
        buf += ch;
      }
    }
    const tail = buf.replace(/\s+/g, " ").trim();
    if (tail) parts.push(tail);

    const out = [];
    const seen = new Set();
    for (const p of parts) {
      // Compare canonical tag text ignoring outer weight syntax
      const canon = p
        .replace(/^\((.+):[-+]?\d+(?:\.\d+)?\)$/, "$1")
        .replace(/^\[(.+)\]$/, "$1")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (!canon) continue;
      if (seen.has(canon)) continue;
      seen.add(canon);
      out.push(p);
    }
    return out.join(", ");
  }

  function _promptTokenRange(s, selStart, selEnd) {
    let a = Math.max(0, Math.min(s.length, Number(selStart) || 0));
    let b = Math.max(a, Math.min(s.length, Number(selEnd) || a));
    if (a === b) {
      // Expand to nearest comma-delimited tag around cursor
      while (a > 0 && s[a - 1] !== "," && s[a - 1] !== "\n") a--;
      while (b < s.length && s[b] !== "," && s[b] !== "\n") b++;
      while (a < b && /\s/.test(s[a])) a++;
      while (b > a && /\s/.test(s[b - 1])) b--;
    }
    return [a, b];
  }

  function _parsePromptChunkWeight(chunk) {
    const m = chunk.match(/^\((.+):([0-9]+(?:\.[0-9]+)?)\)$/);
    if (m) return { inner: m[1], weight: Number(m[2]) || 1.0 };
    if (/^\((.+)\)$/.test(chunk)) return { inner: chunk.slice(1, -1), weight: 1.1 };
    if (/^\[(.+)\]$/.test(chunk)) return { inner: chunk.slice(1, -1), weight: 0.9 };
    return { inner: chunk, weight: 1.0 };
  }

  function _formatPromptWeight(w) {
    const rounded = Math.round(w * 100) / 100;
    if (Math.abs(rounded - Math.round(rounded)) < 0.001) return String(Math.round(rounded));
    return rounded.toFixed(2).replace(/0$/, "");
  }

  function getPromptTokenWeight(text = "", selStart = 0, selEnd = 0) {
    const s = String(text ?? "");
    const [a, b] = _promptTokenRange(s, selStart, selEnd);
    if (a === b) return { label: "", weight: 1.0, hasToken: false };
    const { inner, weight } = _parsePromptChunkWeight(s.slice(a, b));
    return { label: inner.trim(), weight: Math.round(weight * 100) / 100, hasToken: Boolean(inner.trim()) };
  }

  function adjustPromptTokenWeight(text = "", selStart = 0, selEnd = 0, delta = 0.1, opts = {}) {
    const s = String(text ?? "");
    const [a, b] = _promptTokenRange(s, selStart, selEnd);
    if (a === b) return { text: s, selStart: a, selEnd: b, weight: 1.0 };
    const { inner, weight } = _parsePromptChunkWeight(s.slice(a, b));
    const rawNext = opts && Number.isFinite(Number(opts.targetWeight))
      ? Number(opts.targetWeight)
      : (weight + Number(delta || 0));
    const step = opts && Number(opts.step) === 0.05 ? 20 : 10;
    const nextW = Math.max(0.1, Math.min(3.0, Math.round(rawNext * step) / step));
    const replacement = Math.abs(nextW - 1.0) < 0.01 ? inner : `(${inner}:${_formatPromptWeight(nextW)})`;
    return {
      text: s.slice(0, a) + replacement + s.slice(b),
      selStart: a,
      selEnd: a + replacement.length,
      weight: nextW,
    };
  }

  const ADETAILER_STACK_PRESETS = [
    { id: "portrait", label: "Portrait", desc: "Face → Eyes", targets: ["face", "eyes"] },
    { id: "fullbody", label: "Full Body", desc: "Person → Face → Hands", targets: ["person", "face", "hands"] },
    { id: "anime", label: "Anime Trio", desc: "Face → Eyes → Hands", targets: ["face", "eyes", "hands"] },
    { id: "detail_all", label: "All + Fashion", desc: "Person → Face → Eyes → Hands → Fashion", targets: ["person", "face", "eyes", "hands", "fashion"] },
  ];

  function buildAdetailerStackPreset(presetId, models = [], samModels = []) {
    const preset = ADETAILER_STACK_PRESETS.find(p => p.id === presetId);
    if (!preset) return [];
    const list = Array.isArray(models) ? models : [];
    const sam = Array.isArray(samModels) && samModels.length ? samModels[0] : "";
    const passes = [];
    for (const tid of preset.targets) {
      const matched = matchBestAdetailerModel(tid, list);
      if (!matched && list.length) continue; // skip targets with no matching local model when user has models
      const pass = createDefaultAdetailerPass(tid, list, samModels);
      if (sam && (tid === "person" || tid === "fashion")) pass.samModel = sam;
      passes.push(pass);
    }
    // Fallback: if nothing matched from user's model list, create the first pass so user can pick manually
    if (!passes.length && preset.targets.length) {
      passes.push(createDefaultAdetailerPass(preset.targets[0], list, samModels));
    }
    return passes;
  }

  // ---------- ADetailer Body-Piece Tag Extraction & Bidirectional Prompt Sync ----------
  const BODY_PIECE_TAG_RULES = {
    eyes: {
      exclude: /\b(?:bird'?s|worm'?s|frog'?s|fish)[- ]?eye\b|\bfisheye\b|\beye[- ]contact\b/,
      include: /\b(?:eyes?|eyeballs?|iris(?:es)?|pupils?|sclera|eyelids?|eyelashes?|epicanthic|bags under eyes|crow'?s feet|heterochromia|mismatched eyes|multi[- ]colored eyes|two[- ]tone eyes|tareme|tsurime|sanpaku|jitome|wide[- ]eyed|[a-z]+[- ]eyed|wink(?:ing)?|ahegao|cross[- ]eyed|eyeshadow|eyeliner|mascara|eye makeup|eyepatch|blindfold)\b/,
    },
    mouth: {
      exclude: /\bmouthwash\b/,
      include: /\b(?:mouth|lips?|lipstick|lip gloss|fangs?|teeth|canines?|buck teeth|shark teeth|sharp teeth|tongue|licking lips|saliva|drool(?:ing)?|parted lips|open mouth|closed mouth|mouth hold|pursed lips|yawn(?:ing)?|biting lip|upper teeth|lower teeth|braces|toothy grin|tongue out)\b/,
    },
    face: {
      exclude: /\b(?:face[- ]to[- ]face|facing away|facing another|background)\b/,
      include: /\b(?:face|facial|cheeks?|blush(?:ing)?|full[- ]face blush|nosebleed|nose|freckles|mole|beauty mark|facial scar|scar on face|facepaint|face mark|whisker markings|whiskers|eyebrows?|brow|forehead|chin|jaw(?:line)?|dimples|ears?|elf ears?|pointy ears?|pointed ears?|animal ears?|cat ears?|fox ears?|dog ears?|wolf ears?|bunny ears?|rabbit ears?|horse ears?|earrings?|skin|pale skin|fair skin|dark skin|tanned skin|tan|skin texture|pores|wrinkles|makeup|rouge|beard|mustache|stubble|goatee|facial hair|glasses|eyeglasses|sunglasses|monocle|eyewear|smile|smiling|smirk|grin(?:ning)?|pout(?:ing)?|frown(?:ing)?|scowl|expressionless|crying|tears|tearstreak|sweatdrop)\b/,
    },
    hands: {
      exclude: /\b(?:second[- ]hand|backhand|handbag|handkerchief|handgun|handheld)\b/,
      include: /\b(?:hands?|palms?|fingers?|fingertips?|fingernails?|nails?|nail polish|manicure|knuckles?|thumbs?|thumb up|thumbs up|peace sign|v sign|double v|middle finger|pointing|clenched hand|open hand|fist|fists|cupped hands|clasped hands|interlocked fingers|hand on hip|hand on chest|hand on cheek|hands up|waving|wrists?|wristband|bracelets?|gloves?|fingerless gloves?|mittens?|gauntlets?|holding|grabbing|gripping)\b/,
    },
    hair: {
      exclude: /\b(?:pubic hair|armpit hair|facial hair|body hair|chest hair|hairband|hair ornament|hairpin|hairclip|hair ribbon|hair bow|scrunchie)\b/,
      include: /\b(?:hair|hairstyle|haircut|bangs|sidelocks|ahoge|antenna hair|ponytail|side ponytail|high ponytail|twintails|twin tails|braid|braids|braided|bun|hair bun|double bun|chignon|bob cut|pixie cut|hime cut|drill hair|ringlets|curly hair|wavy hair|straight hair|spiky hair|messy hair|disheveled hair|floating hair|flowing hair|long hair|short hair|medium hair|very long hair|absurdly long hair|multicolored hair|two[- ]tone hair|gradient hair|streaked hair|split[- ]color hair|bald|shaved head|mohawk|dreadlocks|cornrows)\b/,
    },
    feet: {
      exclude: /\b(?:footstep|footbridge|ball and chain|on foot)\b/,
      include: /\b(?:feet|foot|barefoot|toes?|toenails?|soles?|heels?|ankles?|anklet|legs?|bare legs|thighs?|calves|knees?|kneecaps?|thighhighs|thigh highs|stockings?|socks?|knee highs|ankle socks|kneehighs|pantyhose|tights|fishnets?|legwear|shoes?|boots?|sneakers?|sandals?|slippers?|high heels?|pumps|loafers?|mary janes|geta)\b/,
    },
    fashion: {
      exclude: /\b(?:undressed)\b/,
      include: /\b(?:clothes|clothing|outfit|attire|costume|uniform|school uniform|serafuku|sailor uniform|dress|sundress|wedding dress|gown|skirt|miniskirt|pleated skirt|shirt|t[- ]shirt|blouse|tank top|camisole|crop top|sweater|hoodie|cardigan|jacket|coat|trench coat|blazer|vest|suit|tuxedo|pants|trousers|jeans|shorts|denim|leggings|bikini|swimsuit|lingerie|underwear|bra|panties|corset|kimono|yukata|hanfu|qipao|cheongsam|armor|plate armor|cloak|cape|scarf|necktie|tie|bowtie|ribbon|choker|collar|belt|hat|cap|beret|beanie|witch hat|crown|tiara|apron|robe|sleeves?|long sleeves|short sleeves|detached sleeves|puffy sleeves)\b/,
    },
    anatomy: {
      exclude: /\b(?:breastplate)\b/,
      include: /\b(?:breasts?|large breasts?|medium breasts?|small breasts?|flat chest|cleavage|nipples?|areolae?|areola|navel|midriff|stomach|abs|abdomen|belly|waist|hips?|wide hips|ass|butt|buttocks|groin|crotch|genitals?|genitalia|pussy|vulva|vagina|penis|cock|dick|testicles|pubic hair|armpit|armpits|armpit hair|body hair|nude|naked|topless|bottomless|completely nude|uncensored|thigh gap)\b/,
    },
    person: {
      exclude: /\b(?:background|backlit|flashback|backpack|short hair|short sleeves)\b/,
      include: /\b(?:full body|upper body|cowboy shot|standing|sitting|kneeling|crouching|lying|leaning|walking|running|jumping|dancing|dynamic pose|contrapposto|from behind|from side|from above|from below|back view|spine|shoulders?|collarbone|clavicle|neck|muscular|slender|petite|curvy|chubby|plump|silhouette|anatomy|body)\b/,
    },
  };

  function splitPromptChunks(text = "") {
    const raw = String(text ?? "").replace(/\r\n/g, "\n").trim();
    if (!raw) return [];
    const out = [];
    let buf = "";
    let depth = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length) {
        buf += ch + raw[i + 1];
        i++;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "<") depth++;
      else if ((ch === ")" || ch === "]" || ch === ">") && depth > 0) depth--;
      if ((ch === "," || ch === "\n") && depth === 0) {
        const cleaned = buf.replace(/\s+/g, " ").trim();
        if (cleaned) out.push(cleaned);
        buf = "";
      } else {
        buf += ch;
      }
    }
    const tail = buf.replace(/\s+/g, " ").trim();
    if (tail) out.push(tail);
    return out;
  }

  function canonicalPromptChunkKey(chunk = "") {
    const { core } = _stripTagWrapper(String(chunk || ""));
    return String(core || chunk || "")
      .replace(/_/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function resolveAdetailerBodyTarget(passOrTarget, modelName = "") {
    let target = "";
    let model = String(modelName || "").trim();
    if (passOrTarget && typeof passOrTarget === "object") {
      target = String(passOrTarget.target || "").trim().toLowerCase();
      if (!model) model = String(passOrTarget.model || "").trim();
    } else {
      target = String(passOrTarget || "").trim().toLowerCase();
    }
    if (BODY_PIECE_TAG_RULES[target]) return target;
    if (model) {
      const cls = classifyAdetailerModel(model);
      if (cls?.target && BODY_PIECE_TAG_RULES[cls.target]) return cls.target;
    }
    return "";
  }

  function tagMatchesBodyTarget(chunkOrTag, target) {
    const tgt = String(target || "").trim().toLowerCase();
    const rule = BODY_PIECE_TAG_RULES[tgt];
    if (!rule) return false;
    const raw = String(chunkOrTag || "").trim();
    if (!raw) return false;
    const { core } = _stripTagWrapper(raw);
    if (!core || /^BREAK$/i.test(core) || /^<(?:lora|lyco):/i.test(core) || /^(?:embedding|ti):/i.test(core)) {
      return false;
    }
    const norm = core.replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
    if (!norm) return false;
    if (rule.exclude && rule.exclude.test(norm)) return false;
    return rule.include.test(norm);
  }

  function extractBodyPieceTags(mainPrompt = "", passOrTarget = "", modelName = "", extraKeepKeys = []) {
    const target = resolveAdetailerBodyTarget(passOrTarget, modelName);
    const chunks = splitPromptChunks(mainPrompt);
    const keepSet = new Set(
      (Array.isArray(extraKeepKeys) ? extraKeepKeys : []).map(canonicalPromptChunkKey).filter(Boolean)
    );
    const matched = [];
    const seen = new Set();
    for (const chunk of chunks) {
      const key = canonicalPromptChunkKey(chunk);
      if (!key || seen.has(key)) continue;
      if ((target && tagMatchesBodyTarget(chunk, target)) || keepSet.has(key)) {
        seen.add(key);
        matched.push(chunk);
      }
    }
    return { target, chunks: matched, text: matched.join(", ") };
  }

  function syncAdetailerPassFromMainPrompt(pass, mainPrompt = "") {
    if (!pass || typeof pass !== "object") return { changed: false, prompt: "", syncedTags: [] };
    const prevSynced = Array.isArray(pass._syncedMainTags) ? pass._syncedMainTags : [];
    const prevSyncedSet = new Set(prevSynced.map(canonicalPromptChunkKey).filter(Boolean));
    const { chunks: matchedFromMain } = extractBodyPieceTags(mainPrompt, pass, "", prevSynced);
    const curChunks = splitPromptChunks(pass.prompt || "");
    const out = [...matchedFromMain];
    const seen = new Set(out.map(canonicalPromptChunkKey).filter(Boolean));
    for (const ch of curChunks) {
      const k = canonicalPromptChunkKey(ch);
      if (!k || seen.has(k) || prevSyncedSet.has(k)) continue;
      seen.add(k);
      out.push(ch);
    }
    const nextPrompt = out.join(", ");
    const prevPromptNorm = curChunks.join(", ");
    const changed = nextPrompt !== prevPromptNorm || String(pass.prompt || "").trim() !== nextPrompt;
    pass.prompt = nextPrompt;
    pass._syncedMainTags = [...matchedFromMain];
    return { changed, prompt: nextPrompt, syncedTags: pass._syncedMainTags };
  }

  function applyAdetailerPromptEditToMain(mainPrompt = "", passPrompt = "", pass = {}) {
    const target = resolveAdetailerBodyTarget(pass);
    const newPassChunks = splitPromptChunks(passPrompt);
    const mainChunks = splitPromptChunks(mainPrompt);
    const prevSynced = Array.isArray(pass?._syncedMainTags) ? pass._syncedMainTags : [];
    const prevSyncedSet = new Set(prevSynced.map(canonicalPromptChunkKey).filter(Boolean));

    const hitIndices = [];
    for (let i = 0; i < mainChunks.length; i++) {
      const chunk = mainChunks[i];
      const key = canonicalPromptChunkKey(chunk);
      if ((key && prevSyncedSet.has(key)) || (target && tagMatchesBodyTarget(chunk, target))) {
        hitIndices.push(i);
      }
    }

    const hitSet = new Set(hitIndices);
    const keptOtherKeys = new Set();
    for (let i = 0; i < mainChunks.length; i++) {
      if (!hitSet.has(i)) keptOtherKeys.add(canonicalPromptChunkKey(mainChunks[i]));
    }

    const dedupPass = [];
    const seenPass = new Set();
    for (const ch of newPassChunks) {
      const k = canonicalPromptChunkKey(ch);
      if (!k || seenPass.has(k) || keptOtherKeys.has(k)) continue;
      seenPass.add(k);
      dedupPass.push(ch);
    }

    const nextMainChunks = [];
    if (hitIndices.length > 0) {
      const insertAt = hitIndices[0];
      for (let i = 0; i < mainChunks.length; i++) {
        if (i === insertAt) nextMainChunks.push(...dedupPass);
        if (!hitSet.has(i)) nextMainChunks.push(mainChunks[i]);
      }
    } else {
      nextMainChunks.push(...mainChunks, ...dedupPass);
    }

    const nextMain = nextMainChunks.join(", ");
    const prevMainNorm = mainChunks.join(", ");
    if (pass && typeof pass === "object") {
      pass._syncedMainTags = [...newPassChunks];
    }
    return {
      changed: nextMain !== prevMainNorm || nextMain !== String(mainPrompt ?? "").trim(),
      mainPrompt: nextMain,
      syncedTags: [...newPassChunks],
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      compileStudioWorkflow,
      compileMusicWorkflow,
      fastEngineBlocker,
      TURBO_FAMILIES,
      turboFinalSize,
      findTurboLora,
      turboBlocker,
      pointOnImage,
      fastFinalSize,
      detectUpscaleNativeScale,
      ADETAILER_TARGETS,
      ADETAILER_SAM_HINTS,
      ADETAILER_SORT_ORDERS,
      classifyAdetailerModel,
      groupAdetailerModels,
      matchBestAdetailerModel,
      createDefaultAdetailerPass,
      extractFromComfyPromptGraph,
      parsePngMetadata,
      parseA1111Parameters,
      getPromptTokenAtCursor,
      replacePromptToken,
      parsePromptTagSegments,
      explainPromptTagLocal,
      TAG_CATEGORIES,
      normalizeTagCategory,
      tagCategoryLabel,
      normalizeTagName,
      parseTagDatasetText,
      parseBlocklistPatterns,
      matchesBlocklist,
      filterTagEntries,
      mergeTagEntries,
      serializeTagDataset,
      slugifyDatasetId,
      formatTagAutocompleteHint,
      mergeMultiDatasetTags,
      computeExpectedOutputSize,
      estimateClipTokens,
      cleanPromptTags,
      getPromptTokenWeight,
      adjustPromptTokenWeight,
      ADETAILER_STACK_PRESETS,
      buildAdetailerStackPreset,
      BODY_PIECE_TAG_RULES,
      splitPromptChunks,
      canonicalPromptChunkKey,
      resolveAdetailerBodyTarget,
      tagMatchesBodyTarget,
      extractBodyPieceTags,
      syncAdetailerPassFromMainPrompt,
      applyAdetailerPromptEditToMain,
    };
  }
  if (typeof document === "undefined") return;

  // ---------- browser helpers: Inpaint canvas + Tag autocomplete ----------
  window.SLMultitaskerComfyTools = {
    compileStudioWorkflow,
    compileMusicWorkflow,
    fastEngineBlocker,
    TURBO_FAMILIES,
    turboFinalSize,
    findTurboLora,
    turboBlocker,
    pointOnImage,
    fastFinalSize,
    detectUpscaleNativeScale,
    ADETAILER_TARGETS,
    ADETAILER_SAM_HINTS,
    ADETAILER_SORT_ORDERS,
    ADETAILER_STACK_PRESETS,
    classifyAdetailerModel,
    groupAdetailerModels,
    matchBestAdetailerModel,
    createDefaultAdetailerPass,
    buildAdetailerStackPreset,
    BODY_PIECE_TAG_RULES,
    splitPromptChunks,
    canonicalPromptChunkKey,
    resolveAdetailerBodyTarget,
    tagMatchesBodyTarget,
    extractBodyPieceTags,
    syncAdetailerPassFromMainPrompt,
    applyAdetailerPromptEditToMain,
    computeExpectedOutputSize,
    estimateClipTokens,
    cleanPromptTags,
    getPromptTokenWeight,
    adjustPromptTokenWeight,
    extractFromComfyPromptGraph,
    parsePngMetadata,
    parseA1111Parameters,
    getPromptTokenAtCursor,
    replacePromptToken,
    parsePromptTagSegments,
    explainPromptTagLocal,
    TAG_CATEGORIES,
    normalizeTagCategory,
    tagCategoryLabel,
    normalizeTagName,
    parseTagDatasetText,
    parseBlocklistPatterns,
    matchesBlocklist,
    filterTagEntries,
    mergeTagEntries,
    serializeTagDataset,
    slugifyDatasetId,
    formatTagAutocompleteHint,
    mergeMultiDatasetTags,
    createInpaintPad(opts) {
      const { canvas, imgInput, brushInput, modeButtons, clearBtn, invertBtn, infoEl, onChange } = opts;
      if (!canvas) return null;
      const ctx = canvas.getContext("2d");
      const maskCanvas = document.createElement("canvas");
      const maskCtx = maskCanvas.getContext("2d");
      let baseImg = null;
      let drawing = false;
      let lastPoint = null;
      let mode = "draw"; // draw | erase
      let hasMask = false;
      let fileName = "";

      const render = () => {
        if (!baseImg) {
          canvas.width = 512;
          canvas.height = 512;
          ctx.fillStyle = "#08090c";
          ctx.fillRect(0, 0, 512, 512);
          ctx.fillStyle = "#64748b";
          ctx.font = "14px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText("Upload or send an image for img2img / inpaint", 256, 256);
          if (infoEl) infoEl.textContent = "No image loaded";
          return;
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(baseImg, 0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.drawImage(maskCanvas, 0, 0);
        ctx.restore();
        if (infoEl) infoEl.textContent = `${baseImg.naturalWidth}×${baseImg.naturalHeight}${hasMask ? " · Mask painted" : " · Img2img ready"}`;
      };

      const checkHasMask = () => {
        const d = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
        hasMask = false;
        for (let i = 3; i < d.length; i += 16) {
          if (d[i] > 20) { hasMask = true; break; }
        }
        onChange?.({ hasImage: Boolean(baseImg), hasMask, fileName });
      };

      const loadFromUrl = (url, name = "init.png") => new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          baseImg = img;
          fileName = name;
          let w = img.naturalWidth, h = img.naturalHeight;
          // Pictures made here fit as they are; larger ones are scaled down to that area.
          if (w * h > FAST_AUTO_AREA * 1.05) {
            const s = Math.sqrt(FAST_AUTO_AREA / (w * h));
            w = Math.round(w * s);
            h = Math.round(h * s);
          }
          // Whole latent cells, or the VAE would crop the edges
          w = Math.max(16, Math.round(w / 16) * 16);
          h = Math.max(16, Math.round(h / 16) * 16);
          canvas.width = maskCanvas.width = w;
          canvas.height = maskCanvas.height = h;
          maskCtx.clearRect(0, 0, w, h);
          hasMask = false;
          render();
          onChange?.({ hasImage: true, hasMask: false, fileName });
          resolve({ width: w, height: h });
        };
        img.onerror = () => reject(new Error("Could not load image"));
        img.src = url;
      });

      const paintAt = e => {
        if (!baseImg) return;
        const { x, y } = pointOnImage(canvas.getBoundingClientRect(), canvas.width, canvas.height, e.clientX, e.clientY);
        const r = Number(brushInput?.value || 28) * Math.max(canvas.width, canvas.height) / 1024;
        maskCtx.save();
        maskCtx.globalCompositeOperation = mode === "erase" ? "destination-out" : "source-over";
        // Join the points, or quick strokes leave gaps
        maskCtx.strokeStyle = "#2ee59d";
        maskCtx.lineCap = maskCtx.lineJoin = "round";
        maskCtx.lineWidth = r * 2;
        maskCtx.beginPath();
        maskCtx.moveTo(lastPoint?.x ?? x, lastPoint?.y ?? y);
        maskCtx.lineTo(x, y);
        maskCtx.stroke();
        maskCtx.restore();
        lastPoint = { x, y };
        render();
      };

      canvas.addEventListener("pointerdown", e => {
        if (!baseImg) return;
        drawing = true;
        lastPoint = null;
        canvas.setPointerCapture(e.pointerId);
        paintAt(e);
      });
      canvas.addEventListener("pointermove", e => { if (drawing) paintAt(e); });
      const stopDraw = () => {
        if (!drawing) return;
        drawing = false;
        checkHasMask();
      };
      canvas.addEventListener("pointerup", stopDraw);
      canvas.addEventListener("pointercancel", stopDraw);

      imgInput?.addEventListener("change", e => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => loadFromUrl(String(reader.result || ""), f.name).catch(() => {});
        reader.readAsDataURL(f);
      });

      modeButtons?.forEach(b => b.addEventListener("click", () => {
        mode = b.dataset.maskMode || "draw";
        modeButtons.forEach(x => x.setAttribute("aria-pressed", String(x === b)));
      }));
      clearBtn?.addEventListener("click", () => {
        if (!baseImg) return;
        maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        hasMask = false;
        render();
        onChange?.({ hasImage: true, hasMask: false, fileName });
      });
      invertBtn?.addEventListener("click", () => {
        if (!baseImg) return;
        const imgData = maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const masked = d[i + 3] > 20;
          d[i] = 46; d[i + 1] = 229; d[i + 2] = 157; d[i + 3] = masked ? 0 : 255;
        }
        maskCtx.putImageData(imgData, 0, 0);
        checkHasMask();
        render();
      });

      render();
      return {
        loadFromUrl,
        clearAll: () => {
          baseImg = null;
          hasMask = false;
          fileName = "";
          render();
          onChange?.({ hasImage: false, hasMask: false, fileName: "" });
        },
        hasImage: () => Boolean(baseImg),
        hasMask: () => hasMask,
        size: () => (baseImg ? { width: canvas.width, height: canvas.height } : null),
        exportDataUrl() {
          if (!baseImg) return "";
          const out = document.createElement("canvas");
          out.width = canvas.width;
          out.height = canvas.height;
          const octx = out.getContext("2d");
          octx.drawImage(baseImg, 0, 0, out.width, out.height);
          if (hasMask) {
            // Embed painted mask directly in PNG alpha channel (ComfyUI VAEEncodeForInpaint standard)
            const baseData = octx.getImageData(0, 0, out.width, out.height);
            const mData = maskCtx.getImageData(0, 0, out.width, out.height);
            for (let i = 3; i < baseData.data.length; i += 4) {
              baseData.data[i] = mData.data[i] > 20 ? 0 : 255;
            }
            octx.putImageData(baseData, 0, 0);
          }
          return out.toDataURL("image/png");
        },
      };
    },
  };
})();
