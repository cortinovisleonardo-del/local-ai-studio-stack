// SL Multitasker: ComfyUI Studio — offline-first discovery, launcher picker (default run_nvidia_gpu.bat),
// Studio controls (LoRAs, VAE, CLIP skip, batch, img2img/inpaint, ControlNet, upscale), interactive Node Graph,
// Danbooru tag autocomplete, PNG metadata reader, live queue/progress, startup log drawer, Gallery, and inline chat gen.
(() => {
  // ---------- pure testable helpers ----------
  const ASPECT_PRESETS = [
    { label: "512×512", width: 512, height: 512 },
    { label: "768×1024", width: 768, height: 1024 },
    { label: "1024×768", width: 1024, height: 768 },
    { label: "1024×1024", width: 1024, height: 1024 },
    { label: "832×1216", width: 832, height: 1216 },
    { label: "1216×832", width: 1216, height: 832 },
  ];

  function validateComfyViewParams({ filename, subfolder = "", type = "output" } = {}) {
    const validPart = (s, allowEmpty) => {
      if (s == null) return allowEmpty;
      const str = String(s);
      if (!str) return allowEmpty;
      return str.length <= 260 && !/[\x00/\\]|\.\./.test(str);
    };
    const tp = String(type || "output");
    if (!["output", "temp", "input"].includes(tp)) return false;
    return validPart(filename, false) && validPart(subfolder, true);
  }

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

  function buildSimpleWorkflow(params = {}) {
    const checkpoint = String(params.checkpoint || "").trim();
    if (!checkpoint) throw new Error("Choose a checkpoint model first.");
    const width = clampInt(params.width, 64, 4096, 1024);
    const height = clampInt(params.height, 64, 4096, 1024);
    const steps = clampInt(params.steps, 1, 150, 24);
    const cfg = clampNum(params.cfg, 0.1, 30, 7);
    const seed = Number.isFinite(Number(params.seed)) && Number(params.seed) >= 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 2147483647);
    const sampler = String(params.sampler || "euler");
    const scheduler = String(params.scheduler || "normal");
    const positive = String(params.prompt || "").trim();
    const negative = String(params.negative || "").trim();
    const prefix = String(params.prefix || "SLMultitasker").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "SLMultitasker";
    return {
      "3": {
        class_type: "KSampler",
        inputs: {
          seed, steps, cfg,
          sampler_name: sampler,
          scheduler,
          denoise: 1,
          model: ["4", 0],
          positive: ["6", 0],
          negative: ["7", 0],
          latent_image: ["5", 0],
        },
      },
      "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
      "5": { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } },
      "6": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["4", 1] } },
      "7": { class_type: "CLIPTextEncode", inputs: { text: negative, clip: ["4", 1] } },
      "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
      "9": { class_type: "SaveImage", inputs: { filename_prefix: prefix, images: ["8", 0] } },
    };
  }

  function applyWorkflowPlaceholders(jsonStr, params = {}) {
    let parsed;
    try { parsed = JSON.parse(String(jsonStr || "")); }
    catch (e) { throw new Error("Invalid workflow JSON: " + e.message); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Workflow JSON must be a ComfyUI API-format object.");
    }
    const seedVal = Number.isFinite(Number(params.seed)) && Number(params.seed) >= 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 2147483647);
    const numMap = {
      seed: seedVal,
      width: clampInt(params.width, 64, 4096, 1024),
      height: clampInt(params.height, 64, 4096, 1024),
      steps: clampInt(params.steps, 1, 150, 24),
      cfg: clampNum(params.cfg, 0.1, 30, 7),
    };
    const strMap = {
      prompt: String(params.prompt ?? ""),
      negative: String(params.negative ?? ""),
      checkpoint: String(params.checkpoint ?? ""),
      sampler: String(params.sampler ?? ""),
      scheduler: String(params.scheduler ?? ""),
      ...Object.fromEntries(Object.entries(numMap).map(([k, v]) => [k, String(v)])),
    };
    const walk = node => {
      if (typeof node === "string") {
        const exactNum = node.match(/^\{\{(seed|width|height|steps|cfg)\}\}$/);
        if (exactNum) return numMap[exactNum[1]];
        return node.replace(/\{\{(prompt|negative|seed|width|height|steps|cfg|checkpoint|sampler|scheduler)\}\}/g, (_, k) => strMap[k] ?? "");
      }
      if (Array.isArray(node)) return node.map(walk);
      if (node && typeof node === "object") {
        const out = {};
        for (const [k, v] of Object.entries(node)) out[k] = walk(v);
        return out;
      }
      return node;
    };
    return walk(parsed);
  }

  function parseImagineCommand(text) {
    const s = String(text || "").trim();
    const m = s.match(/^\/imagine(?:\s+([\s\S]+))?$/i);
    if (!m) return null;
    return { prompt: (m[1] || "").trim() };
  }

  function extractScenePrompt(text, maxLen = 280) {
    const clean = String(text || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .replace(/```[\s\S]*?```/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return "";
    const actions = [...clean.matchAll(/\*([^*]{6,180})\*/g)].map(m => m[1].trim());
    const joined = actions.length ? actions.slice(0, 3).join(", ") : clean;
    if (joined.length <= maxLen) return joined;
    return joined.slice(0, maxLen).replace(/\s+\S*$/, "").trim();
  }

  function stripAnsi(s) {
    return String(s || "")
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
      .replace(/\[(?:\d{1,3};)*\d{1,3}m/g, "")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
      .trim();
  }

  function formatComfyStatus(disc, st, boot = null) {
    if (st?.reachable) {
      const gb = b => b ? (b / 2 ** 30).toFixed(1) + " GB" : "";
      const vram = st.vramFree ? ` · ${gb(st.vramFree)} VRAM free` : "";
      const q = (st.queueRunning || st.queuePending) ? ` · ${st.queueRunning} running, ${st.queuePending} queued` : "";
      return { state: "online", label: `Connected · 127.0.0.1:${st.port || disc?.port || 8188}${vram}${q}` };
    }
    if (st?.starting || disc?.starting || boot?.active) {
      const port = st?.port || disc?.port || boot?.port || 8188;
      const pctTxt = Number.isFinite(Number(boot?.pct)) && boot.pct > 0 ? ` · ${Math.round(boot.pct)}%` : "";
      const cueTxt = boot?.cue ? ` — ${boot.cue}` : "";
      return { state: "starting", label: `Starting ComfyUI on 127.0.0.1:${port}${pctTxt}${cueTxt}` };
    }
    if (disc?.installed && disc.selected) {
      const v = disc.selected.variant ? ` (${disc.selected.variant})` : "";
      const cnt = disc.selected.totalModels ? ` · ${disc.selected.totalModels} models indexed` : "";
      return { state: "sleeping", label: `Found ComfyUI${v} at ${disc.selected.installDir}${cnt} · Not running` };
    }
    return { state: "missing", label: "ComfyUI not found yet on this PC" };
  }

  function formatComfyProgress(p = {}, elapsedSec = 0) {
    const s = Math.max(0, Math.round(Number(elapsedSec) || 0));
    const phase = String(p.phase || "");
    const step = Math.max(0, Number(p.step) || 0);
    const maxSteps = Math.max(0, Number(p.maxSteps) || 0);
    const completedNodes = Math.max(0, Number(p.completedNodes) || 0);
    const totalNodes = Math.max(0, Number(p.totalNodes) || 0);
    const qPos = Math.max(0, Number(p.queuePosition) || 0);
    const label = String(p.nodeLabel || "").trim();
    const detail = String(p.nodeDetail || "").trim();
    const eta = Number.isFinite(Number(p.etaSec)) && Number(p.etaSec) > 0 ? Math.round(Number(p.etaSec)) : null;

    let text = label || "Processing workflow…";
    let pct = Number.isFinite(Number(p.fallbackPct)) ? Math.round(Number(p.fallbackPct)) : 20;

    if (phase === "queued" && qPos > 0) {
      text = `Waiting in queue (#${qPos} ahead)`;
      pct = 18;
    } else if (step > 0 && maxSteps > 0) {
      const stepPct = Math.round((step / maxSteps) * 100);
      pct = 20 + Math.round((step / maxSteps) * 72);
      const rate = Number(p.secPerStep) > 0 ? ` · ${Number(p.secPerStep).toFixed(1)}s/step` : "";
      text = `${label || "Sampling"} · step ${step}/${maxSteps} (${stepPct}%)${rate}`;
    } else if (phase === "sampling") {
      text = `${label || "Sampling"}${detail ? ` (${detail})` : ""} · starting steps…`;
      pct = Math.max(pct, 22);
    } else if (label) {
      const nodePos = totalNodes > 0 ? ` (${Math.min(completedNodes + 1, totalNodes)}/${totalNodes})` : "";
      text = `${label}${detail ? `: ${detail}` : ""}${nodePos}`;
      if (totalNodes > 0) {
        const cls = String(p.currentNodeType || "");
        if (/VAEDecode|SaveImage|PreviewImage|Upscale|ImageScale/.test(cls)) {
          pct = Math.max(pct, /SaveImage|PreviewImage/.test(cls) ? 98 : /Upscale/.test(cls) ? 96 : 94);
        } else {
          pct = Math.max(18, Math.min(24, 18 + Math.round(((completedNodes + 1) / totalNodes) * 6)));
        }
      }
    }

    const etaStr = eta ? ` · ~${eta}s left` : "";
    const pctClamp = Math.max(1, Math.min(99, pct));
    return {
      pct: pctClamp,
      summary: `${text} · ${pctClamp}% · ${s}s${etaStr}`,
      shortLabel: text,
      etaSec: eta,
    };
  }

  function mergeTriggersIntoPrompt(promptStr, triggers) {
    const base = String(promptStr || "").trim();
    const list = Array.isArray(triggers)
      ? triggers
      : String(triggers || "").split(/[,\n]+/);
    const clean = list.map(t => String(t || "").trim()).filter(Boolean);
    if (!clean.length) return base;
    const existing = new Set(base.split(",").map(s => s.trim().toLowerCase()).filter(Boolean));
    const added = [];
    for (const tok of clean) {
      const low = tok.toLowerCase();
      if (existing.has(low)) continue;
      existing.add(low);
      added.push(tok);
    }
    if (!added.length) return base;
    return base ? `${base.replace(/,\s*$/, "")}, ${added.join(", ")}` : added.join(", ");
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      ASPECT_PRESETS,
      validateComfyViewParams,
      buildSimpleWorkflow,
      applyWorkflowPlaceholders,
      parseImagineCommand,
      extractScenePrompt,
      formatComfyStatus,
      formatComfyProgress,
      mergeTriggersIntoPrompt,
    };
  }
  if (typeof document === "undefined") return;

  // ---------- browser UI ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const SETTINGS_KEY = "sl_multitasker_comfy_settings";
  const PRESETS_KEY = "sl_multitasker_comfy_presets";
  const GALLERY_KEY = "sl_multitasker_comfy_gallery";
  const DEFAULT_SETTINGS = {
    mode: "simple", // simple | animate | music | graph | json
    mirrorMode: false,
    mirrorLayouts: {},
    prompt: "",
    negative: "low quality, blurry, watermark, distorted, bad anatomy",
    checkpoint: "",
    vae: "default",
    fastVae: false,
    textEncoder: "",
    clipSkip: 1,
    cacheMode: "none", // none | forecast | wavespeed | teacache | magcache | easycache
    batchSize: 1,
    loras: [], // [{ name, strengthModel, strengthClip, enabled }]
    width: 1024,
    height: 1024,
    steps: 24,
    cfg: 7,
    sampler: "euler",
    scheduler: "normal",
    engine: "fast", // turbo | fast | all (also untested models) | classic
    finalSize: "same", // same (fastest) | auto (1536x1536) | 1.5 | 2 | 4k (turbo only)
    fixHands: false, // turbo only
    finisher: "", // model that redraws images of other model types at 4K; "" picks one
    seed: "",
    denoise: 0.72,
    maskGrow: 6,
    img2imgEnabled: false,
    controlNetEnabled: false,
    controlNetModel: "",
    controlNetStrength: 0.8,
    controlNetStart: 0,
    controlNetEnd: 1,
    upscaleEnabled: false,
    upscaleModel: "",
    upscaleMode: "model", // model | hires | latent | seedvr2
    upscaleBlockSwap: true,
    upscaleScale: 0, // 0 = native
    upscaleMethod: "lanczos",
    upscaleDenoise: 0.40,
    upscaleSteps: 0,
    upscaleSaveBase: false,
    adetailerEnabled: false,
    adetailerSyncTags: true,
    adetailerOrder: "after_upscale", // after_upscale | before_upscale
    adetailerPasses: [],
    unloadLlmFirst: false,
    autoStartComfy: false,
    activePresetId: "",
    animEngine: "canvas",
    animTask: "i2v", // i2v | t2v
    animDurTier: "short", // short | medium | long
    animDurSec: 3.0,
    animTiledVae: true,
    animCacheMode: "none",
    animSeedVR2: false,
    animModel: "",
    animCkpt: "",
    animVae: "",
    animClip: "",
    animClipVision: "",
    animWidth: 640,
    animHeight: 384,
    animFrames: 41,
    animFps: 16,
    animFormat: "mp4",
    animSteps: 20,
    animCfg: 3.0,
    animStrength: 0.85,
    animSeed: "",
    animSize: "", // small | medium | large; "" picks one for this graphics card
    animShape: 16 / 9, // for videos from text
    animStyle: "", // a style add-on (LoRA) for the ready-made models
    animTook: {}, // seconds that a second of video took, per ready-made model and size
    animCamPreset: "zoom-in",
    animCamFps: 24,
    animCamInt: 0.55,
    musicModel: "",
    musicLyrics: "",
    musicDuration: 30,
    musicBpm: 120,
    musicFormat: "mp3",
    musicSteps: 8,
    musicCfg: 1.0,
    musicSeed: "",
  };

  let settings = { ...DEFAULT_SETTINGS };
  try {
    Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"));
    if (!Array.isArray(settings.loras)) settings.loras = [];
    if (!Array.isArray(settings.adetailerPasses)) settings.adetailerPasses = [];
    if (!settings.mirrorLayouts || typeof settings.mirrorLayouts !== "object") settings.mirrorLayouts = {};
    if (settings.mode === "graph") { settings.mode = "simple"; settings.mirrorMode = true; }
  } catch {}
  let presets = [];
  try { presets = JSON.parse(localStorage.getItem(PRESETS_KEY) || "[]"); if (!Array.isArray(presets)) presets = []; } catch { presets = []; }
  let gallery = [];
  try { gallery = JSON.parse(localStorage.getItem(GALLERY_KEY) || "[]"); if (!Array.isArray(gallery)) gallery = []; } catch { gallery = []; }

  let mirrorSyncLock = false;
  let mirrorCustomDirty = false;
  let mirrorSyncTimer = 0;
  let mirrorEmptyAction = null;
  const mirrorBaseMode = () => (["animate", "music"].includes(settings.mode) ? settings.mode : "simple");
  const isMirrorVisible = () => Boolean(settings.mirrorMode || settings.mode === "graph");
  const scheduleMirrorSyncFromForm = () => {
    if (mirrorSyncLock || !isMirrorVisible()) return;
    clearTimeout(mirrorSyncTimer);
    mirrorSyncTimer = setTimeout(() => { syncMirrorFromForm({ force: false }); }, 30);
  };
  const saveSettings = () => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
    scheduleMirrorSyncFromForm();
  };
  const savePresets = () => { try { localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)); } catch {} };
  const saveGallery = () => { try { localStorage.setItem(GALLERY_KEY, JSON.stringify(gallery.slice(0, 60))); } catch {} };

  const helperBase = () => window.SLMultitaskerModels?.HELPER || "http://127.0.0.1:8081";
  const helper = (p, body) => window.SLMultitaskerModels ? window.SLMultitaskerModels.helper(p, body) : Promise.reject(new Error("Models helper not ready"));
  const toast = msg => window.SLMultitasker?.toast?.(msg);
  const viewUrl = im => `${helperBase()}/comfy/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder || "")}&type=${encodeURIComponent(im.type || "output")}`;
  const localClipUrls = new Map();
  const Anim = () => window.SLMultitaskerComfyAnimate || null;
  const isAudioItem = im => Boolean(im && (im.mediaType === "audio" || /\.(mp3|wav|flac|ogg)$/i.test(im.filename || "")));
  const isVideoItem = im => Boolean(im && !isAudioItem(im) && (im.localClipId || im.mediaType === "video" || /\.(mp4|webm|mov|mkv)$/i.test(im.filename || "")));
  const isAnimatedItem = im => Boolean(im && !isAudioItem(im) && (isVideoItem(im) || im.mediaType === "animated" || /\.(gif|apng)$/i.test(im.filename || "")));
  const mediaSrc = im => {
    if (!im) return "";
    if (im.localClipId) return localClipUrls.get(im.localClipId) || "";
    return viewUrl(im);
  };
  // New results live in ComfyUI's temp folder ("temp") or the stitch cache ("slm") until the user saves them
  const isUnsaved = im => Boolean(im && !im.localClipId && (im.type === "temp" || im.type === "slm"));
  const missingMedia = new Set();
  const SAVE_TITLE = "Keep this in ComfyUI's output folder. Unsaved results are cleared when ComfyUI restarts.";
  const GONE_TEXT = "Not saved, and no longer available. ComfyUI clears unsaved results when it restarts.";
  async function ensureClipUrl(im) {
    if (!im?.localClipId) return viewUrl(im);
    if (localClipUrls.has(im.localClipId)) return localClipUrls.get(im.localClipId);
    const blob = await Anim()?.loadLocalClipBlob?.(im.localClipId);
    if (!blob) return "";
    const url = URL.createObjectURL(blob);
    localClipUrls.set(im.localClipId, url);
    return url;
  }

  let lastDisc = null, lastStatus = null, lastStatusAt = 0, bootState = null, generatingJob = false, activePromptId = "", timerTick = 0, jobStart = 0;
  let attnConfig = { backend: "default", triton: false, fastMode: false, autoFix: true, dirty: false };
  let modPollTimer = null;
  let unloadTimer = 0, unloadInFlight = false, pendingUnloadLabel = "", loadedComfyPipeline = "";
  const MODEL_UNLOAD_LABELS = {
    checkpoint: "checkpoint",
    vae: "VAE",
    textEncoder: "text encoder",
    controlNetModel: "ControlNet model",
    upscaleModel: "upscale model",
    animModel: "video model",
    animCkpt: "video checkpoint",
    animVae: "video VAE",
    animClip: "text encoder",
    animClipVision: "CLIP Vision model",
  };
  const shouldUnloadModelChange = (prevVal, nextVal) => {
    const prev = String(prevVal ?? "").trim();
    const next = String(nextVal ?? "").trim();
    if (!prev || prev.toLowerCase() === "none" || prev.toLowerCase() === "default") return false;
    return prev !== next;
  };
  const buildComfyPipelineCtx = (overrides = {}) => ({
    mode: settings.mode,
    checkpoint: settings.checkpoint,
    hasTools: Boolean(
      settings.controlNetEnabled ||
      settings.upscaleEnabled ||
      settings.adetailerEnabled ||
      (Array.isArray(settings.loras) && settings.loras.some(l => l && l.enabled !== false))
    ),
    animEngine: settings.animEngine || "canvas",
    animModel: settings.animModel || "",
    animCkpt: settings.animCkpt || "",
    loadedPipeline: loadedComfyPipeline,
    ...overrides,
  });
  const maybeUnloadPipelineTransition = (prevCtx, nextCtx) => {
    const decision = Anim()?.evaluateComfyModeUnload?.(prevCtx, nextCtx);
    if (decision?.unload) scheduleComfyUnload(decision.label || "previous model");
  };
  const scheduleComfyUnload = (label = "model") => {
    if (!lastStatus?.reachable || generatingJob) return;
    pendingUnloadLabel = pendingUnloadLabel && pendingUnloadLabel !== label ? "model" : label;
    clearTimeout(unloadTimer);
    unloadTimer = setTimeout(async () => {
      unloadTimer = 0;
      const what = pendingUnloadLabel || "model";
      pendingUnloadLabel = "";
      if (!lastStatus?.reachable || generatingJob || unloadInFlight) return;
      unloadInFlight = true;
      try {
        await helper("/comfy/free", { unload_models: true, free_memory: true });
        loadedComfyPipeline = "";
        toast(`Unloaded previous ${what} from VRAM`);
      } catch {
        // Silently ignore if ComfyUI disconnected or helper stub returned 501
      } finally {
        unloadInFlight = false;
      }
    }, 250);
  };
  let logTimer = 0, queueTimer = 0;
  let inpaintPad = null, graphEditor = null, cnImageDataUrl = "", editRefDataUrl = "", editRefFileName = "";
  let lastParsedMeta = null;
  let activeFamilyFilter = "all";
  let editingMetaOpen = false;
  let identifyingCkpt = false;
  const tipsCache = new Map();
  const tipsErrors = new Map();
  const tipsInflight = new Set();
  let tipsFilterAuthorOnly = false;
  let lastVideoCaps = null;
  let lastPreviewItem = null;
  let canvasAbort = null;
  let animSource = { url: "", dataUrl: "", name: "", width: 0, height: 0, prompt: "" };
  const Fams = () => window.SLMultitaskerComfyFamilies || null;
  const modelMetaMap = () => lastDisc?.modelMeta || {};
  const activeCkptMeta = () => {
    const f = Fams();
    if (!f || !settings.checkpoint) return null;
    return f.resolveModelMeta("checkpoints", settings.checkpoint, modelMetaMap());
  };

  function mergedLists() {
    const off = lastDisc?.offlineModels || {};
    const merge = (liveArr, offArr) => {
      const seen = new Set();
      const out = [];
      for (const arr of [liveArr || [], offArr || []]) {
        for (const x of arr) {
          const s = String(x || "").trim();
          if (!s || seen.has(s.toLowerCase())) continue;
          seen.add(s.toLowerCase());
          out.push(s);
        }
      }
      return out;
    };
    const adScan = lastDisc?.adetailerModels || {};
    const adAll = merge(lastStatus?.ultralyticsDetectors, adScan.all);
    const adBbox = merge(lastStatus?.ultralyticsBbox, adScan.bbox);
    const adSegm = merge(lastStatus?.ultralyticsSegm, adScan.segm);
    const samModels = merge(lastStatus?.samModels, adScan.sams);
    const adOther = merge(lastStatus?.adetailerOther, adScan.other);
    const lookupMeta = (cat, x) => {
      const m = modelMetaMap();
      return m[`${cat}:${x}`] || m[`checkpoints:${x}`] || m[`diffusion_models:${x}`] || m[`unet:${x}`] || null;
    };
    const isImageModel = (cat, x) => {
      if (/(^|[\\/_ \t-])(trellis_?2|pixal3d)($|[\\/_. \t-])/i.test(String(x || ""))) return false;
      if (Anim()?.classifyVideoModel?.(x, lookupMeta(cat, x))) return false;
      return true;
    };
    const rawCheckpoints = merge(lastStatus?.checkpoints, off.checkpoints);
    const imageCheckpoints = rawCheckpoints.filter(x => isImageModel("checkpoints", x));
    const rawCkptSet = new Set(imageCheckpoints.map(x => x.toLowerCase()));
    const unetModels = merge(lastStatus?.unetModels, [...(off.diffusion_models || []), ...(off.unet || [])]).filter(x => isImageModel("diffusion_models", x));
    const unetOnly = unetModels.filter(x => !rawCkptSet.has(x.toLowerCase()));
    const unetOnlySet = new Set(unetOnly.map(x => x.toLowerCase()));
    const textEncoders = merge(lastStatus?.clipModels, [...(off.text_encoders || []), ...(off.clip || [])]);
    return {
      checkpoints: [...imageCheckpoints, ...unetOnly],
      rawCheckpoints,
      rawCkptSet,
      unetModels,
      unetOnlySet,
      textEncoders,
      loras: merge(lastStatus?.loras, off.loras),
      vaes: merge(lastStatus?.vaes, off.vae),
      clipVision: merge(lastStatus?.clipVision, off.clip_vision),
      controlnets: merge(lastStatus?.controlnets, off.controlnet),
      upscaleModels: merge(lastStatus?.upscaleModels, off.upscale_models),
      embeddings: merge(lastStatus?.embeddings, off.embeddings),
      adetailerAll: adAll,
      adetailerBbox: adBbox,
      adetailerSegm: adSegm,
      samModels,
      adetailerOther: adOther,
      samplers: lastStatus?.samplers?.length ? lastStatus.samplers : ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_sde", "ddim", "uni_pc"],
      schedulers: lastStatus?.schedulers?.length ? lastStatus.schedulers : ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform"],
    };
  }

  async function refreshDiscovery(force = false) {
    try {
      if (force) {
        lastDisc = await helper("/comfy/discover?force=1&fast=1");
        try { lastStatus = await helper("/comfy/status"); lastStatusAt = Date.now(); } catch { lastStatus = null; lastStatusAt = 0; }
      } else {
        const [discRes, stRes] = await Promise.all([
          helper("/comfy/discover?fast=1").catch(() => null),
          helper("/comfy/status").catch(() => null),
        ]);
        lastDisc = discRes;
        lastStatus = stRes;
        lastStatusAt = stRes ? Date.now() : 0;
      }
      if (lastDisc && typeof lastDisc.autoStartComfy === "boolean") {
        settings.autoStartComfy = lastDisc.autoStartComfy;
        saveSettings();
        if ($("cm-autostart")) $("cm-autostart").checked = settings.autoStartComfy;
      }
      if (lastDisc && (typeof lastDisc.comfySageAttention === "boolean" || typeof lastDisc.comfyFlashAttention === "boolean" || typeof lastDisc.comfyKitchenAttention === "boolean" || typeof lastDisc.comfyAutoAttention === "boolean" || typeof lastDisc.comfyFastMode === "boolean")) {
        attnConfig.backend = lastDisc.comfyAutoAttention ? "auto"
          : lastDisc.comfySageAttention ? "sage"
          : lastDisc.comfyKitchenAttention ? "ck"
          : lastDisc.comfyFlashAttention ? "flash"
          : "default";
        attnConfig.triton = Boolean(lastDisc.comfyTritonAttention);
        attnConfig.fastMode = Boolean(lastDisc.comfyFastMode);
        attnConfig.autoFix = lastDisc.comfyAutoFixErrors !== false;
      }
    } catch { lastDisc = null; }
    renderAttentionBar();
    renderStatusBar();
    populateSelectors();
    renderEngineHint();
    renderLoraStack();
    renderAdetailerInventory();
    renderAdetailerPasses();
    renderUpSizeInfo();
    renderQueuePanel();
    graphEditor?.refreshDropdowns?.();
    if (settings.mode === "animate") refreshVideoCapabilities();
    updateComfyTagUI();
    const nextCacheKey = computeTagCacheKey(lastDisc);
    if (tagCacheFile !== nextCacheKey) {
      tagQueryCache.clear();
      tagCacheFile = nextCacheKey;
    }
    window.dispatchEvent(new CustomEvent("sl-comfy-state", { detail: { disc: lastDisc, status: lastStatus } }));
    return { disc: lastDisc, status: lastStatus };
  }

  function effectiveAnimEngine() {
    const task = settings.animTask === "t2v" ? "t2v" : "i2v";
    const sel = String(settings.animEngine || "canvas");
    if (task === "t2v" && sel === "svd") return "ltxv";
    if (sel !== "auto") return sel;
    const rec = Anim()?.recommendAnimatePreset?.(lastVideoCaps, { task });
    return rec?.readyEngine?.id || rec?.recommendedEngine || "ltxv";
  }

  const readyModel = () => Anim()?.READY_MODELS?.[effectiveAnimEngine()] || null;
  function madeFor(lora) {
    const meta = modelMetaMap()[`loras:${lora}`], guessed = meta?.matchType === "search";   // found by a similar name, so it may be another model
    if (meta?.civitaiBase && !guessed) return meta.civitaiBase;
    const family = Fams().resolveModelMeta("loras", lora, guessed ? {} : modelMetaMap()).family;
    return family === "other" ? "" : family;
  }
  const videoStyles = () => readyModel() ? Anim().videoStyles(mergedLists().loras, effectiveAnimEngine(), madeFor) : [];
  const videoStyle = () => videoStyles().find(x => x === settings.animStyle) || "";   // none when it was made for another model
  const clipSizeId = () => settings.animSize || (lastVideoCaps?.vramGB >= 10.5 ? "medium" : "small");
  // Why the chosen ready-made model can't start yet, or "".
  function videoSetup() {
    const m = readyModel();
    if (!m) return { text: "", missing: [] };
    const caps = lastVideoCaps, missing = Anim().missingVideoFiles(caps?.videoFiles, effectiveAnimEngine());
    const names = missing.map(f => f.filename);
    const loading = (window.SLMultitaskerModels?.getJobs?.() || []).some(j => j.state === "downloading" && j.names?.some(n => names.includes(n)));
    const found = caps?.comfyReachable || lastDisc?.installed;
    const old = caps?.engines?.find(e => e.id === effectiveAnimEngine())?.supported === false;
    const text = !caps ? "The app's local helper isn't answering, so videos can't be made right now."
      : !found ? "This needs ComfyUI, the program that also makes your images. The app can't find it on this PC yet. Install it, then click Rescan PC."
        : old ? "Your ComfyUI is too old for this. Update ComfyUI, restart it, then come back here."
          : loading ? "Downloading the files. You can keep using the app, and Downloads at the top shows how far it is."
            : missing.length ? `This needs ${missing.length === 1 ? "one file" : `${missing.length} files`} from Hugging Face, once.` : "";
    return { text, missing: caps && found && !old && !loading ? missing : [] };
  }

  function currentVideoPlan() {
    const aMod = Anim();
    if (!aMod?.planVideoGeneration) return null;
    const eng = effectiveAnimEngine();
    const task = settings.animTask === "t2v" ? "t2v" : "i2v";
    const dur = Number(settings.animDurSec) || 3.0;
    const fps = eng === "canvas" ? (Number(settings.animCamFps) || 24) : (Number(settings.animFps) || 16);
    return aMod.planVideoGeneration({
      task,
      engine: eng,
      durationSec: dur,
      fps,
      width: Number(settings.animWidth) || 640,
      height: Number(settings.animHeight) || 384,
      prompt: settings.prompt || animSource.prompt || "",
      size: clipSizeId(),
      ratio: task === "i2v" && animSource.height ? animSource.width / animSource.height : Number(settings.animShape),
      tiledVae: settings.animTiledVae !== false,
    }, {
      ...(lastVideoCaps || {}),
      installedNodes: {
        ...(lastVideoCaps?.installedNodes || {}),
        VAEDecodeTiled: settings.animTiledVae !== false && lastVideoCaps?.hasTiledVae !== false,
      },
    });
  }

  function renderDurationControls() {
    const aMod = Anim();
    const tiers = aMod?.DURATION_TIERS || {
      short: { id: "short", presets: [2, 3, 4, 5], defaultSec: 3 },
      medium: { id: "medium", presets: [6, 8, 10, 12], defaultSec: 8 },
      long: { id: "long", presets: [15, 20, 25, 30], defaultSec: 15 },
    };
    const tierId = tiers[settings.animDurTier] ? settings.animDurTier : "short";
    settings.animDurTier = tierId;
    document.querySelectorAll("#cm-anim-dur-tier button").forEach(b => {
      b.setAttribute("aria-pressed", String(b.dataset.durTier === tierId));
    });
    const presetsWrap = $("cm-anim-dur-presets");
    const durVal = Number(settings.animDurSec) || tiers[tierId].defaultSec;
    if (presetsWrap) {
      presetsWrap.innerHTML = tiers[tierId].presets.map(sec =>
        `<button type="button" data-dur-sec="${sec}" aria-pressed="${String(Math.abs(durVal - sec) < 0.3)}">${sec}s</button>`
      ).join("");
    }
    const secBox = $("cm-anim-dur-sec");
    if (secBox && document.activeElement !== secBox) secBox.value = String(durVal); // don't rewrite it while it's typed in

    const plan = currentVideoPlan();
    const meta = $("cm-anim-plan-meta");
    if (meta && plan) {
      meta.textContent = `${plan.actualSec}s · ${plan.width}×${plan.height} · ${plan.strategy}${plan.useTiledVae ? " · Tiled VAE" : ""}`;
    }
    if ($("cm-anim-beat-hint")) {
      $("cm-anim-beat-hint").hidden = !(durVal > 5);
    }
  }

  function renderAnimateHwBanner() {
    const box = $("cm-anim-hw");
    if (!box) return;
    if (!lastVideoCaps) {
      box.innerHTML = `<div class="cm-anim-hw-title">Detecting PC GPU &amp; VRAM…</div><div class="cm-anim-hw-sub">Instant Browser Motion works at 0 VRAM; AI Video checks your GPU and ComfyUI nodes.</div>`;
      return;
    }
    const task = settings.animTask === "t2v" ? "t2v" : "i2v";
    const rec = Anim()?.recommendAnimatePreset?.(lastVideoCaps, { task }) || {};
    const vramTxt = lastVideoCaps.vramGB ? `${lastVideoCaps.vramGB} GB VRAM` : "VRAM unknown";
    const freeTxt = lastVideoCaps.vramFree ? ` (${(lastVideoCaps.vramFree / 2 ** 30).toFixed(1)} GB free)` : "";
    const readyList = (lastVideoCaps.engines || []).filter(e => (task === "t2v" ? Boolean(e.t2vReady) : Boolean(e.i2vReady ?? e.ready)));
    const modeLabel = task === "t2v" ? "Text-to-Video" : "Image-to-Video";
    const engineMsg = readyList.length
      ? `Ready for ${modeLabel}: ${readyList.map(e => e.label).join(", ")}`
      : `No local ${modeLabel} weights found yet — use Instant Browser Motion now, or choose LTX-2.5 under Video engine to download one.`;
    const findSrc = (task === "i2v" && lastVideoCaps.recommendedI2vSource)
      ? lastVideoCaps.recommendedI2vSource
      : (lastVideoCaps.recommendedSource || { source: "hf", query: "Wan2.1 T2V 1.3B" });
    const stitchNote = lastVideoCaps.hasFfmpeg ? "FFmpeg MP4 stitcher ready" : "Browser WebM stitcher ready";
    const gpuLine = `<div class="cm-anim-hw-title">${esc(lastVideoCaps.gpuName || "PC GPU")} · ${esc(vramTxt)}${esc(freeTxt)}</div>`;
    if (readyModel()) {   // these bring their own settings
      box.innerHTML = gpuLine;
      return;
    }
    box.innerHTML = `
      ${gpuLine}
      <div class="cm-anim-hw-sub">${esc(rec.tierLabel || "")} · Safe AI chunk: ${rec.safeWidth}×${rec.safeHeight}, ${rec.safeFrames}f @ ${rec.safeFps} fps · ${esc(stitchNote)}</div>
      <div class="cm-anim-hw-sub">${esc(engineMsg)}</div>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <button type="button" id="cm-anim-apply-safe" class="quiet" style="font-size:11.5px;padding:3px 9px">Apply optimized settings</button>
        <button type="button" id="cm-anim-rescan-hw" class="quiet" style="font-size:11.5px;padding:3px 9px">Re-detect GPU</button>
        ${!readyList.length ? `<button type="button" id="cm-anim-find-model" class="main-btn" data-src="${esc(findSrc.source)}" data-q="${esc(findSrc.query)}" style="font-size:11.5px;padding:3px 9px">Find matching video model</button>` : ""}
      </div>`;
  }

  function lookupAnyModelMeta(name, preferredCat = "") {
    const map = modelMetaMap();
    return (preferredCat && map[`${preferredCat}:${name}`])
      || map[`checkpoints:${name}`]
      || map[`diffusion_models:${name}`]
      || map[`unet:${name}`]
      || null;
  }

  function getEngineVideoModels(eng, task, assets = {}) {
    if (eng === "animatediff") return [...new Set(assets.animateDiffModels || [])];
    const clsFn = Anim()?.classifyVideoModel;
    const backendPool = eng === "wan"
      ? (task === "t2v" ? (assets.wanT2vModels || assets.wanModels) : (assets.wanI2vModels || assets.wanModels))
      : eng === "ltxv"
        ? assets.ltxvModels
        : eng === "svd"
          ? assets.svdModels
          : [];
    const extras = eng === "svd"
      ? (assets.checkpoints || [])
      : [...(assets.allDiffusion || []), ...(assets.checkpoints || [])];
    const combined = [...new Set([...(backendPool || []), ...extras])];
    if (!clsFn) return [...new Set(backendPool || [])];
    return combined.filter(name => {
      const info = clsFn(name, lookupAnyModelMeta(name));
      if (!info || info.engine !== eng) return false;
      return !Array.isArray(info.tasks) || info.tasks.includes(task);
    });
  }

  function populateAnimateSelectors() {
    const task = settings.animTask === "t2v" ? "t2v" : "i2v";
    document.querySelectorAll("#cm-anim-task button").forEach(b => {
      b.setAttribute("aria-pressed", String(b.dataset.animTask === task));
    });
    if ($("cm-anim-frame-card")) $("cm-anim-frame-card").hidden = task === "t2v";

    // Disable I2V-only SVD when From Text (T2V) is chosen
    const engSel = $("cm-anim-engine");
    if (engSel) {
      const svdOpt = engSel.querySelector('option[value="svd"]');
      if (svdOpt) svdOpt.disabled = task === "t2v";
      if (task === "t2v" && engSel.value === "svd") {
        settings.animEngine = "ltxv";
        engSel.value = "ltxv";
        saveSettings();
      }
    }

    const eng = effectiveAnimEngine();
    const isCam = eng === "canvas";
    if ($("cm-anim-cam-opts")) $("cm-anim-cam-opts").hidden = !isCam;
    if ($("cm-anim-cam-preset-row")) $("cm-anim-cam-preset-row").hidden = task === "t2v";
    const ready = readyModel();
    if ($("cm-anim-ai-opts")) $("cm-anim-ai-opts").hidden = isCam || Boolean(ready);
    $("cm-anim-ready-opts").hidden = !ready;
    $("cm-anim-shape-row").hidden = task === "i2v";
    $("cm-anim-size").value = clipSizeId();
    $("cm-anim-shape").value = String(settings.animShape);
    if (!$("cm-anim-shape").value) $("cm-anim-shape").selectedIndex = 0;
    $("cm-anim-style").innerHTML = `<option value="">None</option>` + videoStyles().map(x => `<option value="${esc(x)}">${esc(x.split(/[\\/]/).pop().replace(/\.[^.]+$/, ""))}</option>`).join("");
    $("cm-anim-style").value = videoStyle();
    renderTriggerChips();
    $("cm-anim-seed-row").hidden = isCam;
    if ($("cm-gen")) {
      $("cm-gen").textContent = settings.mode === "animate"
        ? (isCam ? (task === "t2v" ? "Render Motion Clip" : "Render Camera Clip") : (task === "t2v" ? "Generate Video" : "Animate Image"))
        : "Generate";
    }
    renderDurationControls();

    const noteBox = $("cm-anim-ready-note");
    if (isCam) {
      if (noteBox) noteBox.hidden = true;
      return;
    }
    if (ready) {
      const { text, missing } = videoSetup();
      const took = settings.animTook[`${eng} ${clipSizeId()}`], guess = Math.round(took * (currentVideoPlan()?.actualSec || 0));
      noteBox.hidden = false;
      noteBox.innerHTML = `
        <div class="cm-anim-hw-title">${esc(ready.name)}</div>
        <div class="cm-anim-hw-sub">${esc(ready.note)}${took ? ` Going by your last video, this one takes about ${guess < 90 ? `${guess} seconds` : `${Math.round(guess / 60)} minutes`}.` : ""}</div>
        ${text ? `<div class="cm-anim-hw-sub">${esc(text)}</div>` : ""}
        ${missing.length ? `<button type="button" class="main-btn" data-anim-get style="align-self:flex-start">Download (${(missing.reduce((n, f) => n + f.bytes, 0) / 1e9).toFixed(1)} GB)</button>` : ""}`;
      return;
    }

    const assets = lastVideoCaps?.localAssets || {};
    const lists = mergedLists();
    const pickFill = (id, opts, current, emptyLbl, includeNone = "", labelFn = null) => {
      const el = $(id);
      if (!el) return "";
      const list = [...new Set(opts || [])];
      let val = current && list.includes(current) ? current : (includeNone ? "" : (list[0] || ""));
      const head = includeNone ? `<option value="" ${val === "" ? "selected" : ""}>${esc(includeNone)}</option>` : "";
      el.innerHTML = head + (list.length
        ? list.map(x => `<option value="${esc(x)}" ${val === x ? "selected" : ""}>${esc(labelFn ? labelFn(x) : x)}</option>`).join("")
        : (includeNone ? "" : `<option value="">${esc(emptyLbl)}</option>`));
      return val;
    };

    const ckRow = $("cm-anim-ckpt-row");
    const cvRow = $("cm-anim-cv-row");
    const strRow = $("cm-anim-str-row");
    if (ckRow) ckRow.hidden = eng !== "animatediff";
    if (cvRow) cvRow.hidden = !(eng === "wan" && task === "i2v");
    if (strRow) strRow.hidden = task === "t2v";

    const modelCandidates = getEngineVideoModels(eng, task, assets);
    const modelLabel = x => {
      const m = lookupAnyModelMeta(x);
      const friendly = String(m?.modelName || m?.label || "").trim();
      if (friendly && !x.toLowerCase().includes(friendly.slice(0, 12).toLowerCase())) {
        return `${x} — ${friendly}`;
      }
      return x;
    };

    settings.animModel = pickFill("cm-anim-model", modelCandidates, settings.animModel, `No ${eng.toUpperCase()}${eng === "wan" ? ` ${task.toUpperCase()}` : ""} model found`, "", modelLabel);
    if (eng === "animatediff") {
      settings.animCkpt = pickFill("cm-anim-ckpt", lists.checkpoints, settings.animCkpt, "No SD 1.5 checkpoint found");
    }
    const vaeCandidates = eng === "ltxv"
      ? [...(assets.vaes || []).filter(v => /ltx(?!-2\.5)/i.test(v)), ...(assets.vaes || [])]
      : eng === "wan"
        ? [...(assets.vaes || []).filter(v => /wan(?!2\.2_vae)/i.test(v)), ...(assets.vaes || [])]
        : (assets.vaes || []);
    settings.animVae = pickFill("cm-anim-vae", vaeCandidates, settings.animVae, "No VAE", eng === "ltxv" || eng === "svd" ? "Checkpoint built-in / auto" : "");

    const clipCandidates = eng === "wan"
      ? [...(assets.textEncoders || []).filter(c => /umt5|wan/i.test(c)), ...(assets.textEncoders || [])]
      : [...(assets.textEncoders || []).filter(c => /t5/i.test(c)), ...(assets.textEncoders || [])];
    settings.animClip = pickFill("cm-anim-clip", clipCandidates, settings.animClip, "No text encoder", eng === "svd" || eng === "animatediff" ? "Not needed" : "");

    if (eng === "wan" && task === "i2v") {
      settings.animClipVision = pickFill("cm-anim-clipvision", assets.clipVisions || [], settings.animClipVision, "No CLIP Vision", "Optional / None");
    }

    const engInfo = (lastVideoCaps?.engines || []).find(e => e.id === eng);
    const modeReady = engInfo ? (task === "t2v" ? Boolean(engInfo.t2vReady) : Boolean(engInfo.i2vReady ?? engInfo.ready)) : false;
    const onlyOtherTaskReady = eng === "wan" && task === "t2v" && !modelCandidates.length && getEngineVideoModels("wan", "i2v", assets).length > 0;
    const inLoaderList = (name, list) => {
      if (!Array.isArray(list)) return true;
      const norm = String(name || "").replace(/\\/g, "/").toLowerCase();
      return list.some(x => String(x || "").replace(/\\/g, "/").toLowerCase() === norm);
    };
    const ggufLocs = lastVideoCaps?.ggufLocations || {};
    const ggufModelUnlisted = Boolean(
      lastVideoCaps?.comfyReachable &&
      /\.gguf$/i.test(settings.animModel || "") &&
      lastVideoCaps?.installedNodes?.UnetLoaderGGUF !== false &&
      Array.isArray(lastVideoCaps?.loaderLists?.UnetLoaderGGUF) &&
      !inLoaderList(settings.animModel, lastVideoCaps.loaderLists.UnetLoaderGGUF)
    );
    const ggufClipUnlisted = Boolean(
      lastVideoCaps?.comfyReachable &&
      /\.gguf$/i.test(settings.animClip || "") &&
      lastVideoCaps?.installedNodes?.CLIPLoaderGGUF !== false &&
      Array.isArray(lastVideoCaps?.loaderLists?.CLIPLoaderGGUF) &&
      !inLoaderList(settings.animClip, lastVideoCaps.loaderLists.CLIPLoaderGGUF)
    );
    const selectedGgufMissing = lastVideoCaps?.comfyReachable && (
      (/\.gguf$/i.test(settings.animModel || "") && lastVideoCaps?.installedNodes?.UnetLoaderGGUF === false) ||
      (/\.gguf$/i.test(settings.animClip || "") && lastVideoCaps?.installedNodes?.CLIPLoaderGGUF === false)
    );
    if (noteBox) {
      if (selectedGgufMissing) {
        noteBox.hidden = false;
        noteBox.innerHTML = `
          <div class="cm-anim-hw-title">ComfyUI-GGUF node is required for this .gguf file</div>
          <div class="cm-anim-hw-sub">Install <b>ComfyUI-GGUF</b> in ComfyUI Manager (for <code>UnetLoaderGGUF</code> / <code>CLIPLoaderGGUF</code>), or choose a <code>.safetensors</code> file.</div>`;
      } else if (ggufModelUnlisted || ggufClipUnlisted) {
        const badName = ggufModelUnlisted ? settings.animModel : settings.animClip;
        const badKind = ggufModelUnlisted ? "unet" : "clip";
        const targetDir = badKind === "unet" ? "unet" : "clip";
        const loaderName = badKind === "unet" ? "UnetLoaderGGUF" : "CLIPLoaderGGUF";
        const normBad = String(badName || "").replace(/\\/g, "/").toLowerCase();
        const locHit = Object.entries(ggufLocs).find(([k]) => String(k || "").replace(/\\/g, "/").toLowerCase() === normBad);
        const curLoc = locHit ? locHit[1] : "";
        const canMove = curLoc ? curLoc !== targetDir : true;
        noteBox.hidden = false;
        noteBox.innerHTML = `
          <div class="cm-anim-hw-title">ComfyUI's ${loaderName} doesn't see this .gguf file yet</div>
          <div class="cm-anim-hw-sub"><code>${esc(badName)}</code> ${curLoc ? `is in <code>models/${esc(curLoc)}/</code>` : "is not listed by ComfyUI"}. ${canMove ? `Move it to <code>models/${targetDir}/</code> and restart ComfyUI so <code>${loaderName}</code> finds it.` : `Restart or refresh ComfyUI so <code>${loaderName}</code> reloads <code>models/${targetDir}/</code>.`}</div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            ${canMove ? `<button type="button" id="cm-anim-move-gguf" class="main-btn" data-name="${esc(badName)}" data-kind="${badKind}" style="font-size:11.5px;padding:3px 9px">Move to models/${targetDir}/</button>` : ""}
            <button type="button" id="cm-anim-refresh-gguf" class="quiet" style="font-size:11.5px;padding:3px 9px">Refresh list</button>
          </div>`;
      } else if (onlyOtherTaskReady) {
        noteBox.hidden = false;
        noteBox.innerHTML = `
          <div class="cm-anim-hw-title">Your local Wan model is Image-to-Video (I2V)</div>
          <div class="cm-anim-hw-sub">Switch to <b>From Image (I2V)</b> to animate a picture with it, or download a Wan T2V model for text-only video.</div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <button type="button" id="cm-anim-use-i2v" class="main-btn" style="font-size:11.5px;padding:3px 9px">Switch to From Image (I2V)</button>
            <button type="button" class="quiet" data-anim-find="hf" data-q="Wan2.1 T2V 1.3B" style="font-size:11.5px;padding:3px 9px">Find Wan T2V model</button>
          </div>`;
      } else if (engInfo && !modeReady && engInfo.missing?.length) {
        const query = task === "t2v" ? (engInfo.t2vSearchQuery || engInfo.searchQuery) : engInfo.searchQuery;
        noteBox.hidden = false;
        noteBox.innerHTML = `
          <div class="cm-anim-hw-title">${esc(engInfo.label)} needs a couple pieces on disk</div>
          <ul class="cm-anim-missing">${engInfo.missing.map(m => `<li>${esc(m)}</li>`).join("")}</ul>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <button type="button" class="main-btn" data-anim-find="${esc(engInfo.searchSource || "hf")}" data-q="${esc(query || engInfo.label)}" style="font-size:11.5px;padding:3px 9px">Find on Models tab</button>
            <button type="button" id="cm-anim-use-cam" class="quiet" style="font-size:11.5px;padding:3px 9px">Use Instant Browser Motion (0 VRAM)</button>
          </div>`;
      } else if (modeReady) {
        noteBox.hidden = false;
        noteBox.innerHTML = `<div class="cm-anim-hw-sub"><b>${esc(engInfo.label)} ready</b> · ${esc(engInfo.notes || "")}</div>`;
      } else {
        noteBox.hidden = true;
      }
    }
  }

  async function refreshVideoCapabilities() {
    try {
      const caps = await helper("/comfy/video-capabilities");
      lastVideoCaps = { ...caps, engines: [...(Anim()?.readyEngines?.(caps) || []), ...(caps.engines || [])] };
    } catch {
      lastVideoCaps = null;
    }
    renderAnimateHwBanner();
    populateAnimateSelectors();
    renderFieldGuides();
  }

  function renderFieldGuides() {
    const picksApi = window.SLMultitaskerPicks;
    if (!picksApi?.getImageFieldGuide) return;
    let hw = window.SLMultitaskerModels?.getHw?.() || null;
    if (!hw && lastVideoCaps) {
      hw = {
        gpu: lastVideoCaps.gpuName || "",
        vram: (Number(lastVideoCaps.vramGB) || 0) * (1024 ** 3),
        ram: 0,
      };
    }
    document.querySelectorAll("#view-images [data-field-guide]").forEach(el => {
      const rawKey = el.dataset.fieldGuide || "";
      const effKey = (rawKey === "video_model" && effectiveAnimEngine() === "animatediff")
        ? "animatediff"
        : rawKey === "simple_text_encoder"
          ? "text_encoder"
          : rawKey;
      const g = picksApi.getImageFieldGuide(effKey, hw);
      if (!g) { el.hidden = true; el.innerHTML = ""; return; }
      el.hidden = false;
      el.innerHTML = `<span class="cm-field-hint-txt">${esc(g.tip)}</span><button type="button" class="cm-field-link" data-field-pick-cat="${esc(g.category)}">${esc(g.actionLabel)} →</button>`;
    });
  }

  async function setAnimateStartImageFromUrl(url, label = "frame.png", promptHint = "") {
    if (!url) throw new Error("No image available to load.");
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Could not read image data.");
    const blob = await resp.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ""));
      fr.onerror = () => reject(new Error("Could not read image."));
      fr.readAsDataURL(blob);
    });
    const dims = await new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
      img.onerror = () => resolve({ w: 0, h: 0 });
      img.src = dataUrl;
    });
    animSource = { url: dataUrl, dataUrl, name: label, width: dims.w, height: dims.h, prompt: promptHint || "" };
    syncAnimateFrameUI();
    renderDurationControls();
  }

  function syncAnimateFrameUI() {
    const prev = $("cm-anim-img-preview");
    const empty = $("cm-anim-img-empty");
    const meta = $("cm-anim-img-meta");
    if (animSource.dataUrl) {
      if (prev) { prev.src = animSource.dataUrl; prev.hidden = false; }
      if (empty) empty.hidden = true;
      if (meta) meta.textContent = `${animSource.name || "frame"} · ${animSource.width || "?"}×${animSource.height || "?"}`;
    } else {
      if (prev) { prev.removeAttribute("src"); prev.hidden = true; }
      if (empty) empty.hidden = false;
      if (meta) meta.textContent = "No frame chosen";
    }
  }

  async function refreshLog() {
    const out = $("cm-log-out");
    if (!out) return;
    try {
      const r = await helper("/comfy/log?lines=160");
      out.textContent = stripAnsi(r.text || "") || "No startup log entries yet.";
      out.scrollTop = out.scrollHeight;
    } catch (err) {
      out.textContent = err.message;
    }
  }

  function toggleLogDrawer(forceOpen) {
    const dr = $("cm-log-drawer");
    if (!dr) return;
    const open = forceOpen != null ? forceOpen : dr.hidden;
    dr.hidden = !open;
    clearInterval(logTimer);
    if (open) {
      refreshLog();
      logTimer = setInterval(refreshLog, 2000);
    }
  }

  function syncTuneBadge() {
    const b = $("cm-tune-badge");
    if (b) b.textContent = `${$("cm-steps").value} steps, CFG ${$("cm-cfg").value}`;
  }

  // The sections a person opened stay open the next time.
  function keepSectionsOpen() {
    const KEY = "sl_multitasker_open_sections_v1";
    let open = {};
    try { open = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch {}
    document.querySelectorAll("details[data-keep-open]").forEach(d => {
      if (open[d.id]) d.open = true;
      d.addEventListener("toggle", () => {
        open[d.id] = d.open;
        try { localStorage.setItem(KEY, JSON.stringify(open)); } catch {}
      });
    });
    $("cm-tune")?.addEventListener("input", syncTuneBadge);
  }

  function renderStatusBar() {
    const bar = $("cm-status-bar");
    if (!bar) return;
    const info = formatComfyStatus(lastDisc, lastStatus, bootState);
    const unsupported = lastDisc?.unsupported || lastStatus?.unsupported;
    const labelText = unsupported ? "ComfyUI scanning & generation require the local SL Multitasker helper (studio.py)." : info.label;
    const bootPct = bootState?.active ? Math.max(4, Math.min(99, Math.round(Number(bootState.pct) || 8))) : 0;
    // Update in place while already starting so open launcher/install selects don't collapse
    if (info.state === "starting" && bar.dataset.state === "starting" && !unsupported) {
      const lbl = bar.querySelector("#cm-status-label");
      const prog = bar.querySelector("#cm-status-prog");
      if (lbl) lbl.textContent = labelText;
      if (prog) { prog.hidden = false; prog.value = bootPct; }
      return;
    }
    bar.dataset.state = info.state;
    const dotColor = info.state === "online" ? "var(--good)" : info.state === "starting" ? "var(--info)" : info.state === "sleeping" ? "var(--warn)" : "var(--bad)";
    const installs = lastDisc?.installs || [];
    const installPicker = installs.length > 1
      ? `<label>Installation<select id="cm-install-pick">${installs.map(x => `<option value="${esc(x.installDir)}" ${lastDisc?.selected?.installDir === x.installDir ? "selected" : ""}>${esc(x.variant)} · ${esc(x.installDir)}</option>`).join("")}</select></label>`
      : "";
    const launchers = lastDisc?.launchers || [];
    const launcherPicker = launchers.length
      ? `<label>Start with<select id="cm-launcher-pick">${launchers.map(l => `<option value="${esc(l.id)}" ${lastDisc?.launcherId === l.id ? "selected" : ""}>${esc(l.label)}</option>`).join("")}</select></label>`
      : "";
    const menuOpen = Boolean($("cm-comfy-pop")?.open);
    bar.innerHTML = `
      <div class="cm-status-line">
        <span style="color:${dotColor}">●</span>
        <span id="cm-status-label" title="${esc(labelText)}">${esc(labelText)}</span>
        ${info.state === "sleeping" ? `<button type="button" id="cm-start-srv" class="main-btn">Start ComfyUI</button>` : ""}
        ${info.state === "starting" ? `<button type="button" id="cm-start-srv" class="main-btn" disabled>Starting…</button>` : ""}
        ${info.state === "missing" ? `<button type="button" id="cm-rescan-main">Rescan PC</button>` : ""}
        <details class="pop down" id="cm-comfy-pop" ${menuOpen ? "open" : ""}><summary>ComfyUI</summary><div>
          ${installPicker}
          ${launcherPicker}
          ${info.state === "online" ? `<button type="button" id="cm-free" title="Unload ComfyUI models and free GPU memory">Free VRAM</button>` : ""}
          <button type="button" id="cm-toggle-log">Startup log</button>
          <button type="button" id="cm-rescan">Rescan PC for installs and models</button>
          <button type="button" id="cm-find-models">Find models</button>
          ${(info.state === "online" || info.state === "starting") && (lastStatus?.startedBySL || bootState?.active) ? `<button type="button" id="cm-stop-srv" class="danger">Stop ComfyUI</button>` : ""}
        </div></details>
      </div>
      ${info.state === "starting" && !unsupported ? `<progress id="cm-status-prog" class="cm-status-prog" max="100" value="${bootPct}"></progress>` : ""}
    `;
    if (info.state === "missing" && !unsupported) $("cm-status-label").textContent = "ComfyUI not found. Install it, or set its folder in Models, Sources & Folders.";
    $("cm-rescan-main")?.addEventListener("click", () => $("cm-rescan")?.click());
    $("cm-toggle-log")?.addEventListener("click", () => toggleLogDrawer());
    $("cm-rescan")?.addEventListener("click", async () => {
      toast("Scanning PC for ComfyUI and models…");
      await refreshDiscovery(true);
      const cnt = mergedLists().checkpoints.length;
      toast(lastDisc?.installed ? `Found ComfyUI · ${cnt} checkpoints indexed` : "ComfyUI not found");
    });
    $("cm-find-models")?.addEventListener("click", () => {
      window.SLMultitaskerModels?.show("models");
      setTimeout(() => window.SLMultitaskerSources?.focusComfy?.(), 80);
    });
    $("cm-free")?.addEventListener("click", async () => {
      try { await helper("/comfy/free", {}); toast("ComfyUI VRAM freed"); refreshDiscovery(false); }
      catch (err) { toast("Could not free VRAM: " + err.message); }
    });
    $("cm-start-srv")?.addEventListener("click", async e => {
      const startTs = Date.now();
      const port = lastDisc?.port || lastStatus?.port || 8188;
      e.target.disabled = true; e.target.textContent = "Starting…";
      toggleLogDrawer(true);
      const syncBootUi = (msg, pct) => {
        const p = Math.max(4, Math.min(99, Math.round(Number(pct) || 8)));
        const sec = Math.max(0, Math.floor((Date.now() - startTs) / 1000));
        const summary = `${msg} · ${p}% · ${sec}s`;
        const stEl = $("cm-job-status");
        const pb = $("cm-prog-bar");
        if (stEl && !generatingJob) stEl.textContent = summary;
        if (pb && !generatingJob) { pb.hidden = false; pb.value = p; }
        if (!generatingJob) {
          window.SLMultitaskerTasks?.set("images", { active: true, percent: p, label: `${p}%`, detail: summary });
        }
      };
      try {
        const lid = $("cm-launcher-pick")?.value || lastDisc?.launcherId || "";
        bootState = { active: true, port, pct: 8, cue: `waiting for port ${port}…`, startedAt: startTs };
        renderStatusBar();
        syncBootUi(`Starting ComfyUI on port ${port}…`, 8);
        const res = await helper("/comfy/start", { waitSecs: 2, launcherId: lid });
        if (res.started || res.alreadyRunning) {
          toast("ComfyUI is ready");
          await refreshDiscovery(false);
        } else {
          toast("Starting ComfyUI… streaming boot log");
          await waitForComfyBoot(syncBootUi, 360000);
          toast("ComfyUI is ready");
          renderAttentionBar();
          renderStatusBar();
          populateSelectors();
          renderEngineHint();
          renderStepCacheHint();
          renderQueuePanel();
        }
        refreshLog().catch(() => {});
      } catch (err) {
        toast("Start failed: " + err.message);
        const stEl = $("cm-job-status");
        if (stEl && !generatingJob) stEl.textContent = "Start failed: " + err.message;
        await refreshDiscovery(false);
        await refreshLog();
      } finally {
        bootState = null;
        if (!generatingJob) {
          const pb = $("cm-prog-bar");
          if (pb) { pb.hidden = true; pb.value = 0; }
          window.SLMultitaskerTasks?.set("images", { active: false, percent: 0, label: "", detail: "" });
        }
        renderStatusBar();
      }
    });
    $("cm-stop-srv")?.addEventListener("click", async () => {
      const unsaved = gallery.filter(im => im.type === "temp" && !missingMedia.has(itemKey(im))).length;
      if (unsaved && !confirm(`Stop ComfyUI? ${unsaved} unsaved result${unsaved === 1 ? "" : "s"} in your gallery will be cleared.`)) return;
      try { await helper("/comfy/stop", {}); toast("ComfyUI stopped"); await refreshDiscovery(false); }
      catch (err) { toast("Could not stop ComfyUI: " + err.message); }
    });
    $("cm-install-pick")?.addEventListener("change", async e => {
      try {
        await helper("/sources/config", { comfyInstallDir: e.target.value });
        await refreshDiscovery(true);
      } catch (err) { toast(err.message); }
    });
    $("cm-launcher-pick")?.addEventListener("change", async e => {
      try {
        await helper("/sources/config", { comfyLauncherId: e.target.value });
        if (lastDisc) lastDisc.launcherId = e.target.value;
        toast("Launcher saved");
      } catch (err) { toast(err.message); }
    });
  }

  function renderAttentionBar() {
    const bar = $("cm-attn-bar");
    if (!bar) return;
    const accel = lastStatus?.accel || null;
    const inst = accel?.installedBackends || {};
    const flg = accel?.supportedFlags || {};
    const cudaOk = accel ? accel.cudaOnlySupported !== false : true;
    const ckOk = cudaOk || Boolean(accel?.isRoCM);
    bar.querySelectorAll("[data-attn]").forEach(btn => {
      const k = btn.dataset.attn;
      btn.setAttribute("aria-pressed", String(k === attnConfig.backend));
      btn.disabled = Boolean(accel && ((k === "sage" || k === "flash") && !cudaOk || (k === "ck" && !ckOk)));
      if (accel) {
        if (k === "sage") {
          btn.title = !cudaOk ? "SageAttention is NVIDIA/CUDA-only" : (inst.sageattention && flg.sage) ? "SageAttention installed & ready" : "SageAttention not detected in ComfyUI Python";
        } else if (k === "ck") {
          btn.title = !ckOk ? "Comfy Kitchen requires NVIDIA CUDA or AMD ROCm" : (inst.comfy_kitchen && flg.ck) ? "Comfy Kitchen installed & ready (--use-ck-attention)" : "Comfy Kitchen (--use-ck-attention) not detected; will safely fall back";
        } else if (k === "flash") {
          btn.title = !cudaOk ? "FlashAttention is NVIDIA/CUDA-only" : (inst.flash_attn && flg.flash) ? "FlashAttention installed & ready" : "FlashAttention not detected in ComfyUI Python";
        } else if (k === "auto") {
          const rec = accel.recommendedBackend || "default";
          btn.title = `Auto-pick fastest installed backend (current pick: ${rec.toUpperCase()})`;
        }
      }
    });
    const trBtn = $("cm-attn-triton");
    if (trBtn) {
      trBtn.setAttribute("aria-pressed", String(Boolean(attnConfig.triton)));
      trBtn.disabled = Boolean(accel && !ckOk);
    }
    const fastBtn = $("cm-attn-fast");
    if (fastBtn) {
      fastBtn.setAttribute("aria-pressed", String(Boolean(attnConfig.fastMode)));
      const fastOk = accel ? (cudaOk && flg.fast !== false) : true;
      fastBtn.disabled = !fastOk;
    }
    const afBtn = $("cm-auto-fix");
    if (afBtn) afBtn.setAttribute("aria-pressed", String(Boolean(attnConfig.autoFix)));
    const rsBtn = $("cm-attn-restart");
    if (rsBtn) rsBtn.hidden = !(attnConfig.dirty && lastStatus?.reachable);
    const hint = $("cm-accel-hint");
    if (hint) {
      if (accel?.warning) {
        hint.hidden = false;
        hint.className = "cm-accel-hint warn";
        hint.textContent = accel.warning;
      } else if (accel?.nvfp4Ready) {
        hint.hidden = false;
        hint.className = "cm-accel-hint ok";
        hint.textContent = `Blackwell NVFP4 ready (${accel.cudaTag || "cu130"}) · Fastest backend: ${(accel.recommendedBackend || "default").toUpperCase()}`;
      } else if (accel?.tip) {
        hint.hidden = false;
        hint.className = "cm-accel-hint";
        hint.textContent = accel.tip;
      } else if (accel?.recommendedBackend && accel.recommendedBackend !== "default" && attnConfig.backend === "default") {
        hint.hidden = false;
        hint.className = "cm-accel-hint";
        hint.textContent = `Faster backend available: ${accel.recommendedBackend.toUpperCase()} — click Auto or select it above.`;
      } else {
        hint.hidden = true;
        hint.textContent = "";
      }
    }
  }

  async function saveAttentionConfig(patch, needsRestart = false) {
    try {
      const res = await helper("/sources/config", patch);
      if (lastDisc) Object.assign(lastDisc, res);
      if (needsRestart && lastStatus?.reachable) attnConfig.dirty = true;
      renderAttentionBar();
      toast(needsRestart && lastStatus?.reachable
        ? "Saved — click Restart to apply to running ComfyUI"
        : "Speed & attention settings saved");
    } catch (err) {
      toast("Could not save setting: " + (err?.message || err));
    }
  }

  function renderFamilyChips(counts) {
    const bar = $("cm-family-chips");
    const f = Fams();
    if (!bar || !f) return;
    if (!counts || counts.all === 0) { bar.innerHTML = ""; bar.hidden = true; return; }
    const chips = [{ id: "all", label: "All", count: counts.all }];
    for (const fid of f.FAMILY_ORDER) {
      if (counts[fid] > 0) chips.push({ id: fid, label: f.MODEL_FAMILIES[fid].label, count: counts[fid] });
    }
    if (chips.length <= 2) { bar.innerHTML = ""; bar.hidden = true; return; }
    bar.hidden = false;
    bar.innerHTML = chips.map(c =>
      `<button type="button" class="chipbtn cm-fam-chip" data-fam="${esc(c.id)}" aria-pressed="${String(activeFamilyFilter === c.id)}">${esc(c.label)} <span class="mono dim">${c.count}</span></button>`
    ).join("");
  }

  function renderGroupedOptions(selectEl, groups, current, includeEmptyLabel = "") {
    if (!selectEl) return;
    const parts = [];
    if (includeEmptyLabel) parts.push(`<option value="">${esc(includeEmptyLabel)}</option>`);
    let foundCur = false;
    for (const g of groups) {
      const opts = g.items.map(it => {
        if (current && it.name === current) foundCur = true;
        const vp = it.meta?.prediction === "vpred" ? " [V-Pred]" : it.meta?.variant === "schnell" ? " [Schnell]" : "";
        return `<option value="${esc(it.name)}" ${current === it.name ? "selected" : ""}>${esc(it.name)}${vp}</option>`;
      }).join("");
      parts.push(`<optgroup label="${esc(g.label)} (${g.items.length})">${opts}</optgroup>`);
    }
    if (current && !foundCur && !includeEmptyLabel) {
      parts.unshift(`<option value="${esc(current)}" selected>${esc(current)}</option>`);
    }
    selectEl.innerHTML = parts.join("");
  }

  function tipsKeyFor(ckpt, meta) {
    return `${ckpt || ""}::${meta?.civitaiModelId || ""}::${meta?.civitaiVersionId || ""}`;
  }

  function activeTipsData() {
    const ck = settings.checkpoint || "";
    if (!ck) return null;
    const meta = activeCkptMeta();
    return tipsCache.get(tipsKeyFor(ck, meta)) || tipsCache.get(`${ck}::latest`) || null;
  }

  async function loadGalleryTipsForActive({ identify = false, refresh = false } = {}) {
    const ck = settings.checkpoint || "";
    if (!ck) return null;
    const meta = activeCkptMeta();
    const key = tipsKeyFor(ck, meta);
    if (!refresh && !identify && (tipsCache.has(key) || tipsInflight.has(key) || tipsErrors.has(key))) {
      return tipsCache.get(key) || null;
    }
    if (tipsInflight.has(key)) return null;
    tipsInflight.add(key);
    tipsErrors.delete(key);
    renderPromptGuide();
    if ($("cm-tips-box")?.open) renderTipsModalBody();
    try {
      const qs = new URLSearchParams({
        category: "checkpoints",
        relPath: ck,
        identify: identify ? "1" : "0",
        refresh: refresh ? "1" : "0",
      });
      const res = await helper(`/comfy/model-tips?${qs.toString()}`);
      if (res?.matched && res.modelMeta && lastDisc) {
        lastDisc.modelMeta = lastDisc.modelMeta || {};
        lastDisc.modelMeta[`checkpoints:${ck}`] = res.modelMeta;
      }
      const storeVal = identify && !res?.matched ? { ...res, identifiedAttempt: true } : res;
      const newKey = tipsKeyFor(ck, res?.modelMeta || meta);
      tipsCache.set(key, storeVal);
      tipsCache.set(newKey, storeVal);
      tipsCache.set(`${ck}::latest`, storeVal);
      if (identify && res?.matched && !res.tips?.length && !res.examples?.length) {
        toast("Matched on Civitai, but no gallery metadata found");
      }
      return storeVal;
    } catch (err) {
      tipsErrors.set(key, err?.message || "Could not load Civitai gallery");
      return null;
    } finally {
      tipsInflight.delete(key);
      if (settings.checkpoint === ck) {
        if (identify) populateSelectors();
        else renderPromptGuide();
        if ($("cm-tips-box")?.open) renderTipsModalBody();
      }
    }
  }

  function applyGalleryConsensus(tipsData) {
    const f = Fams();
    if (!f || !tipsData) return;
    const meta = activeCkptMeta();
    const rec = f.getRecommendedSettings(meta);
    const patch = f.buildGallerySettingsPatch(tipsData, rec);
    if (patch.cfg != null) settings.cfg = patch.cfg;
    if (patch.steps != null) settings.steps = patch.steps;
    if (patch.sampler) settings.sampler = patch.sampler;
    if (patch.scheduler) settings.scheduler = patch.scheduler;
    if (patch.clipSkip != null) settings.clipSkip = patch.clipSkip;
    if (patch.width && patch.height) {
      settings.width = patch.width;
      settings.height = patch.height;
    }
    saveSettings();
    syncForm();
    populateSelectors();
    toast("Applied gallery consensus settings");
  }

  function applyTipsExample(ex, includeSettings = false) {
    if (!ex) return;
    const f = Fams();
    if (ex.prompt) settings.prompt = String(ex.prompt);
    if (ex.negativePrompt != null && String(ex.negativePrompt).trim()) {
      settings.negative = String(ex.negativePrompt);
    } else if (ex.prompt && ex.negativePrompt === "") {
      settings.negative = "";
    }
    if (includeSettings) {
      if (ex.steps != null && Number.isFinite(Number(ex.steps))) settings.steps = clampInt(ex.steps, 1, 150, settings.steps);
      if (ex.cfgScale != null && Number.isFinite(Number(ex.cfgScale))) settings.cfg = clampNum(ex.cfgScale, 0.1, 30, settings.cfg);
      if (ex.clipSkip != null && Number.isFinite(Number(ex.clipSkip))) settings.clipSkip = clampInt(ex.clipSkip, 1, 12, settings.clipSkip);
      if (ex.width && ex.height && Number(ex.width) >= 256 && Number(ex.height) >= 256) {
        settings.width = clampInt(ex.width, 64, 4096, settings.width);
        settings.height = clampInt(ex.height, 64, 4096, settings.height);
      }
      if (ex.seed != null && Number.isFinite(Number(ex.seed)) && Number(ex.seed) >= 0) {
        settings.seed = Math.floor(Number(ex.seed));
      }
      if (f?.normalizeCivitaiSampler && (ex.sampler || ex.scheduler)) {
        const norm = f.normalizeCivitaiSampler(ex.sampler || "", ex.scheduler || "");
        if (norm.sampler) settings.sampler = norm.sampler;
        if (norm.scheduler) settings.scheduler = norm.scheduler;
      }
    }
    saveSettings();
    syncForm();
    populateSelectors();
    if (!ex.prompt && includeSettings) toast("Applied showcase settings (no prompt text on post)");
    else toast(includeSettings ? (ex.isAuthor ? "Loaded author prompt & settings" : "Loaded gallery prompt & settings") : (ex.isAuthor ? "Loaded author prompt" : "Loaded gallery prompt"));
  }

  function formatExampleMetaLine(ex) {
    if (!ex) return "";
    const parts = [];
    if (ex.cfgScale != null) parts.push(`CFG ${ex.cfgScale}`);
    if (ex.steps) parts.push(`${ex.steps} steps`);
    if (ex.sampler) parts.push(ex.scheduler ? `${ex.sampler} / ${ex.scheduler}` : ex.sampler);
    if (ex.clipSkip) parts.push(`CLIP ${ex.clipSkip}`);
    if (ex.width && ex.height) parts.push(`${ex.width}×${ex.height}`);
    return parts.join(" · ");
  }

  function renderGallerySectionHtml(meta, f) {
    const ck = settings.checkpoint || "";
    const key = tipsKeyFor(ck, meta);
    const loading = tipsInflight.has(key);
    const errMsg = tipsErrors.get(key);
    const data = activeTipsData();

    if (loading) {
      return `
        <div class="cm-gallery-sec">
          <div class="cm-gal-head"><b>Gallery insights</b><span class="dim" style="font-size:11px">Analyzing Civitai showcase &amp; top gallery…</span></div>
        </div>`;
    }
    if (errMsg) {
      return `
        <div class="cm-gallery-sec">
          <div class="cm-gal-head">
            <b>Gallery insights</b>
            <span class="dim grow" style="font-size:11px">${esc(errMsg)}</span>
            <button type="button" id="cm-gal-retry">Retry</button>
          </div>
        </div>`;
    }
    if (!data) {
      return `
        <div class="cm-gallery-sec">
          <div class="cm-gal-head">
            <b>Gallery tips &amp; author prompt</b>
            <div class="cm-gal-head-acts"><button type="button" id="cm-gal-analyze">Analyze gallery</button></div>
          </div>
          <div class="dim" style="font-size:11px">Fetch real settings tips and the author's showcase prompt from Civitai.</div>
        </div>`;
    }
    if (!data.matched) {
      const msg = data.hfRepo
        ? "Hosted on Hugging Face — no Civitai gallery available."
        : (data.identifiedAttempt ? "Could not match this checkpoint to a Civitai gallery." : (data.note || "No Civitai ID cached yet."));
      return `
        <div class="cm-gallery-sec">
          <div class="cm-gal-head">
            <b>Gallery insights</b>
            <div class="cm-gal-head-acts"><button type="button" id="cm-gal-analyze">Analyze gallery</button></div>
          </div>
          <div class="dim" style="font-size:11px">${esc(msg)}</div>
        </div>`;
    }

    const consensusLine = f?.formatGalleryConsensusLine ? f.formatGalleryConsensusLine(data) : "";
    const tipsList = Array.isArray(data.tips) ? data.tips.slice(0, 3) : [];
    const feat = f?.pickFeaturedAuthorExample ? f.pickFeaturedAuthorExample(data) : { example: null, isAuthorPrompt: false, label: "" };
    const ex = feat.example;
    const exCount = Array.isArray(data.examples) ? data.examples.length : 0;
    const exMetaLine = formatExampleMetaLine(ex);
    const hasFeaturedPrompt = Boolean(ex?.prompt);

    const tipsHtml = tipsList.length
      ? `<ul class="cm-gal-tips-list">${tipsList.map(t => `<li>${esc(t)}</li>`).join("")}</ul>`
      : `<div class="dim" style="font-size:11px">Civitai didn't return readable generation metadata on showcase posts for this version.</div>`;

    const authorHtml = ex ? `
      <div class="cm-author-card">
        <div class="cm-author-top">
          <span class="cm-author-badge ${feat.isAuthorPrompt ? "" : "is-comm"}">${esc(feat.label)}</span>
          ${ex.reactions ? `<span class="dim mono" style="margin-left:auto">♥ ${Number(ex.reactions).toLocaleString()}</span>` : ""}
        </div>
        <div class="cm-author-body">
          ${ex.url ? `<img class="cm-author-thumb" src="${esc(ex.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.hidden=true">` : ""}
          <div class="cm-author-text">
            ${ex.prompt ? `<div class="cm-author-prompt" title="${esc(ex.prompt)}">${esc(ex.prompt)}</div>` : `<div class="dim" style="font-size:11px">Showcase post did not share prompt text.</div>`}
            ${ex.negativePrompt ? `<div class="cm-author-neg" title="${esc(ex.negativePrompt)}">Neg: ${esc(ex.negativePrompt)}</div>` : ""}
            ${exMetaLine ? `<div class="cm-author-meta">${esc(exMetaLine)}</div>` : ""}
          </div>
        </div>
        <div class="cm-author-acts">
          ${hasFeaturedPrompt ? `<button type="button" id="cm-author-use-prompt">Use prompt</button>` : ""}
          <button type="button" id="cm-author-use-all">${hasFeaturedPrompt ? "Use all" : "Use settings"}</button>
          ${hasFeaturedPrompt ? `<button type="button" id="cm-author-copy" class="quiet">Copy</button>` : ""}
        </div>
      </div>` : "";

    return `
      <div class="cm-gallery-sec">
        <div class="cm-gal-head">
          <b>Gallery insights</b>
          <span class="dim mono" style="font-size:10.5px">${data.analyzedCount || 0}/${data.totalImages || 0} imgs</span>
          <div class="cm-gal-head-acts">
            <button type="button" id="cm-gal-refresh" class="quiet" title="Re-fetch Civitai gallery stats">Refresh</button>
            ${exCount ? `<button type="button" id="cm-gal-browse-top">Examples (${exCount})</button>` : ""}
          </div>
        </div>
        ${consensusLine ? `
          <div class="cm-gal-consensus">
            <span class="grow">${esc(consensusLine)}</span>
            <button type="button" id="cm-apply-gallery">Apply gallery</button>
          </div>` : ""}
        ${tipsHtml}
        ${authorHtml}
      </div>`;
  }

  function renderTipsModalBody() {
    const dlg = $("cm-tips-box");
    const body = $("cm-tips-body");
    const sub = $("cm-tips-sub");
    const ext = $("cm-tips-ext");
    const refBtn = $("cm-tips-refresh");
    if (!dlg || !body) return;
    const f = Fams();
    const ck = settings.checkpoint || "";
    const meta = activeCkptMeta();
    const key = tipsKeyFor(ck, meta);
    const loading = tipsInflight.has(key);
    const data = activeTipsData();

    if (refBtn) refBtn.disabled = loading;
    if (ext) {
      const u = data?.civitaiUrl || meta?.civitaiUrl || "";
      if (/^https?:\/\//i.test(u)) { ext.href = u; ext.hidden = false; }
      else ext.hidden = true;
    }
    if (loading && !data?.matched) {
      if (sub) sub.textContent = ck;
      body.innerHTML = `<div class="dim" style="padding:24px;text-align:center">Analyzing Civitai showcase and top gallery images…</div>`;
      return;
    }
    if (!data?.matched) {
      if (sub) sub.textContent = ck;
      body.innerHTML = `<div class="dim" style="padding:24px;text-align:center">No Civitai gallery data loaded for this checkpoint yet.</div>`;
      return;
    }

    const titleBits = [data.modelTitle || ck];
    if (data.versionName) titleBits.push(data.versionName);
    if (data.author) titleBits.push(`by @${data.author}`);
    titleBits.push(`${data.analyzedCount || 0}/${data.totalImages || 0} gallery imgs analyzed`);
    if (sub) sub.textContent = titleBits.join(" · ");

    const c = data.consensus || {};
    const samplerText = c.sampler?.value
      ? (c.scheduler?.value ? `${c.sampler.value} / ${c.scheduler.value}` : c.sampler.value)
      : "—";
    const stepsText = c.steps?.median != null
      ? `${c.steps.median}${c.steps.min !== c.steps.max ? ` (${c.steps.min}–${c.steps.max})` : ""}`
      : "—";
    const cfgText = c.cfg?.median != null
      ? `${c.cfg.median}${c.cfg.min !== c.cfg.max ? ` (${c.cfg.min}–${c.cfg.max})` : ""}`
      : "—";
    const clipText = c.clipSkip?.value != null ? `${c.clipSkip.value}` : "—";
    const sizeText = c.sizes?.[0] ? `${c.sizes[0].width}×${c.sizes[0].height}` : "—";

    const pp = data.promptPatterns || {};
    const qTags = pp.commonQualityTags || [];
    const nTags = pp.commonNegativeTags || [];
    const trigs = pp.triggerWords || [];

    const allEx = Array.isArray(data.examples) ? data.examples : [];
    const authorExCount = allEx.filter(x => x.isAuthor).length;
    if (tipsFilterAuthorOnly && authorExCount === 0) tipsFilterAuthorOnly = false;
    const shownEx = tipsFilterAuthorOnly
      ? allEx.map((ex, idx) => ({ ex, idx })).filter(pair => pair.ex.isAuthor)
      : allEx.map((ex, idx) => ({ ex, idx }));

    body.innerHTML = `
      <div class="cm-tips-summary">
        <div class="row" style="gap:8px;align-items:center">
          <strong style="font-size:13px">Observed Gallery Consensus</strong>
          <span class="dim" style="font-size:11.5px">${loading ? "Refreshing…" : (pp.style === "tags" ? `Tag prompts (~${pp.avgTagCount || 0} tags)` : pp.style === "natural" ? "Natural-language prompts" : "")}</span>
          <span class="spacer"></span>
          <button type="button" id="cm-tips-apply-consensus" class="main-btn" style="font-size:12px;padding:4px 11px">Apply gallery settings</button>
        </div>
        <div class="cm-tips-stats">
          <div class="cm-tips-stat"><span>Sampler / Scheduler</span><b>${esc(samplerText)}</b></div>
          <div class="cm-tips-stat"><span>Steps (median)</span><b>${esc(stepsText)}</b></div>
          <div class="cm-tips-stat"><span>CFG Scale (median)</span><b>${esc(cfgText)}</b></div>
          <div class="cm-tips-stat"><span>CLIP Skip</span><b>${esc(clipText)}</b></div>
          <div class="cm-tips-stat"><span>Top Resolution</span><b>${esc(sizeText)}</b></div>
        </div>
        ${data.tips?.length ? `<ul class="cm-gal-tips-list">${data.tips.map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
        ${qTags.length ? `<div class="cm-tips-tags-row"><span class="dim">Common positive tags:</span><code class="grow" style="font-size:11px;white-space:normal">${esc(qTags.join(", "))}</code><button type="button" data-tips-add="quality">+ Add missing</button></div>` : ""}
        ${nTags.length ? `<div class="cm-tips-tags-row"><span class="dim">Common negative terms:</span><code class="grow" style="font-size:11px;white-space:normal">${esc(nTags.join(", "))}</code><button type="button" data-tips-add="negative">+ Add missing</button></div>` : ""}
        ${trigs.length ? `<div class="cm-tips-tags-row"><span class="dim">Trigger words:</span><code class="grow" style="font-size:11px;white-space:normal">${esc(trigs.join(", "))}</code><button type="button" data-tips-add="triggers">+ Add triggers</button></div>` : ""}
      </div>
      <div class="cm-tips-ex-head">
        <strong style="font-size:13px" class="grow">Author Showcase &amp; Top Gallery Prompts (${shownEx.length})</strong>
        ${authorExCount > 0 && authorExCount < allEx.length ? `
          <div class="cm-seg" role="group" aria-label="Filter showcase prompts">
            <button type="button" data-tips-filter="all" aria-pressed="${String(!tipsFilterAuthorOnly)}">All (${allEx.length})</button>
            <button type="button" data-tips-filter="author" aria-pressed="${String(tipsFilterAuthorOnly)}">Author (${authorExCount})</button>
          </div>` : ""}
      </div>
      <div class="cm-tips-ex-list">
        ${shownEx.length ? shownEx.map(({ ex, idx }) => {
          const who = ex.username ? `@${ex.username}` : (ex.isAuthor ? "Author" : "Community");
          const metaLine = formatExampleMetaLine(ex);
          return `
            <article class="cm-tips-ex">
              <div class="cm-tips-ex-media">
                ${ex.url ? `<img src="${esc(ex.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentElement.textContent='No preview'">` : "No preview"}
              </div>
              <div class="cm-tips-ex-main">
                <div class="row" style="gap:8px;font-size:11.5px">
                  <span class="cm-author-badge ${ex.isAuthor ? "" : "is-comm"}">${ex.isAuthor ? "Author showcase" : "Community"} · ${esc(who)}</span>
                  ${ex.reactions ? `<span class="dim mono">♥ ${Number(ex.reactions).toLocaleString()}</span>` : ""}
                  ${metaLine ? `<span class="dim mono grow" style="font-size:11px;text-align:right">${esc(metaLine)}</span>` : ""}
                </div>
                ${ex.prompt
                  ? `<textarea readonly rows="3" aria-label="Positive prompt">${esc(ex.prompt)}</textarea>`
                  : `<div class="dim" style="font-size:11.5px">No positive prompt metadata attached to this image.</div>`}
                ${ex.negativePrompt ? `<textarea readonly rows="2" aria-label="Negative prompt">${esc(ex.negativePrompt)}</textarea>` : ""}
                <div class="row" style="gap:6px">
                  ${ex.prompt ? `<button type="button" data-tips-use-prompt="${idx}">Use prompt</button>` : ""}
                  <button type="button" class="main-btn" data-tips-use-all="${idx}">${ex.prompt ? "Use prompt + settings" : "Use settings"}</button>
                  ${ex.prompt ? `<button type="button" class="quiet" data-tips-copy="${idx}">Copy prompt</button>` : ""}
                </div>
              </div>
            </article>`;
        }).join("") : `<div class="dim" style="padding:16px;text-align:center">No examples match this filter.</div>`}
      </div>`;
  }

  function openTipsModal() {
    const dlg = $("cm-tips-box");
    if (!dlg) return;
    renderTipsModalBody();
    if (!dlg.open) dlg.showModal();
  }

  function renderPromptGuide() {
    const box = $("cm-prompt-guide");
    const f = Fams();
    if (!box || !f) return;
    const ckpt = settings.checkpoint || "";
    if (!ckpt) { box.hidden = true; return; }
    const meta = activeCkptMeta() || { family: "other", prediction: "", variant: "", source: "unknown" };
    const fam = f.getFamily(meta.family);
    const rec = f.getRecommendedSettings(meta);
    const srcLabel = ({ manual: "Manual", civitai: "Civitai", header: "Header", filename: "Filename", unknown: "Unknown" })[meta.source] || meta.source;
    const predTag = meta.prediction === "vpred" ? " · V-Pred" : meta.variant === "schnell" ? " · Schnell" : meta.variant === "dev" && fam.id === "flux" ? " · Dev" : "";
    const cfgLabel = meta.prediction === "vpred" && fam.vpredCfgRange ? fam.vpredCfgRange : fam.cfgRange;
    const civitaiLink = meta.civitaiUrl ? ` · <a href="${esc(meta.civitaiUrl)}" target="_blank" rel="noopener noreferrer">Civitai</a>` : "";
    const vpredNote = meta.prediction === "vpred"
      ? `<div class="cm-guide-warn">V-Prediction checkpoint: keep CFG at ${esc(fam.vpredCfgRange || "1.5 - 2.5")} and avoid Karras/SDE schedulers.</div>`
      : "";
    const editForm = editingMetaOpen ? `
      <div id="cm-meta-edit" class="cm-meta-edit">
        <select id="cm-meta-fam" aria-label="Base model family">
          ${f.FAMILY_ORDER.map(fid => `<option value="${esc(fid)}" ${meta.family === fid ? "selected" : ""}>${esc(f.MODEL_FAMILIES[fid].label)}</option>`).join("")}
        </select>
        <select id="cm-meta-pred" aria-label="Prediction type">
          <option value="" ${!meta.prediction ? "selected" : ""}>Auto / Default</option>
          <option value="epsilon" ${meta.prediction === "epsilon" ? "selected" : ""}>Epsilon</option>
          <option value="vpred" ${meta.prediction === "vpred" ? "selected" : ""}>V-Prediction</option>
          <option value="flow" ${meta.prediction === "flow" ? "selected" : ""}>Flow Match</option>
        </select>
        <button type="button" id="cm-meta-save" class="main-btn">Save</button>
        <button type="button" id="cm-meta-cancel" class="quiet">Cancel</button>
      </div>` : "";
    if (meta.civitaiModelId) {
      const tk = tipsKeyFor(ckpt, meta);
      if (!tipsCache.has(tk) && !tipsInflight.has(tk) && !tipsErrors.has(tk)) {
        queueMicrotask(() => {
          if (settings.checkpoint === ckpt) loadGalleryTipsForActive();
        });
      }
    }
    const gallerySecHtml = renderGallerySectionHtml(meta, f);
    box.hidden = false;
    box.innerHTML = `
      <div class="cm-guide-head">
        <strong>${esc(fam.label)}${predTag}</strong>
        <span class="dim mono">${esc(srcLabel)}${civitaiLink}</span>
        <div class="cm-guide-head-acts">
          <button type="button" id="cm-meta-edit-btn">Edit type</button>
          <button type="button" id="cm-meta-identify-btn" ${identifyingCkpt ? "disabled" : ""}>${identifyingCkpt ? "Hashing…" : "Civitai ID"}</button>
        </div>
      </div>
      <div class="cm-guide-style"><b>Best prompting:</b> ${esc(fam.promptStyle)}</div>
      <div class="dim" style="font-size:11.5px">${esc(fam.summary)}</div>
      <div class="cm-guide-rec mono">CFG ${esc(cfgLabel)} · ${rec.steps} steps · ${esc(rec.sampler)} / ${esc(rec.scheduler)} · CLIP skip ${rec.clipSkip} · ${rec.width}x${rec.height}</div>
      ${vpredNote}
      <div class="cm-guide-acts">
        <button type="button" id="cm-apply-rec">Apply settings</button>
        <button type="button" id="cm-ins-qual" ${fam.qualityPreset ? "" : "disabled title=\"No quality tag prefix needed for this model\""}>+ Quality tags</button>
        <button type="button" id="cm-ins-neg" ${fam.supportsNegative && fam.negativePreset ? "" : "disabled title=\"This model ignores negative prompts\""}>+ Negative</button>
      </div>
      ${gallerySecHtml}
      ${editForm}
    `;
  }

  function renderPromptLint() {
    updatePromptTokenCounter();
    const box = $("cm-prompt-lint");
    const f = Fams();
    if (!box || !f) return;
    const meta = activeCkptMeta();
    const warnings = f.lintPromptForModel(settings.prompt, settings.negative, meta, {
      cfg: settings.cfg,
      steps: settings.steps,
      sampler: settings.sampler,
      scheduler: settings.scheduler,
      width: settings.width,
      height: settings.height,
    });
    if (!warnings.length) { box.hidden = true; box.innerHTML = ""; return; }
    const fixLabels = {
      "quality": "Add quality tags",
      "strip-score": "Remove score tags",
      "clear-neg": "Clear negative",
      "apply-rec": "Apply recommended",
    };
    box.hidden = false;
    box.innerHTML = warnings.map(w => `
      <div class="cm-lint-row ${w.severity === "warn" ? "is-warn" : ""}">
        <span class="grow">${esc(w.text)}</span>
        ${w.fix && fixLabels[w.fix] ? `<button type="button" class="quiet" data-lint-fix="${esc(w.fix)}">${esc(fixLabels[w.fix])}</button>` : ""}
      </div>`).join("");
  }

  function populateSelectors() {
    const lists = mergedLists();
    const f = Fams();
    const meta = modelMetaMap();
    let dirtySettings = false;
    const fill = (id, opts, current, emptyLabel, settingKey = "") => {
      const node = $(id); if (!node) return;
      const merged = current && !opts.includes(current) && current !== "default" ? [current, ...opts] : opts;
      let effective = current;
      if (merged.length && (!effective || !merged.includes(effective))) {
        effective = merged[0];
        if (settingKey && settings[settingKey] !== effective) {
          settings[settingKey] = effective;
          dirtySettings = true;
        }
      }
      node.innerHTML = merged.length
        ? merged.map(x => `<option value="${esc(x)}" ${effective === x ? "selected" : ""}>${esc(x)}</option>`).join("")
        : `<option value="">${esc(emptyLabel)}</option>`;
      if (merged.length) node.value = effective;
    };
    const offTag = lastStatus?.reachable ? "" : " (offline scan)";
    if (f) {
      const ckGrouped = f.groupModelsByFamily(lists.checkpoints, "checkpoints", meta, activeFamilyFilter);
      renderFamilyChips(ckGrouped.counts);
      const ckEl = $("cm-ckpt");
      if (lists.checkpoints.length) {
        if (!ckGrouped.groups.length && activeFamilyFilter !== "all") {
          activeFamilyFilter = "all";
          renderFamilyChips(ckGrouped.counts);
        }
        const effGroups = activeFamilyFilter === "all" ? f.groupModelsByFamily(lists.checkpoints, "checkpoints", meta, "all").groups : ckGrouped.groups;
        renderGroupedOptions(ckEl, effGroups, settings.checkpoint);
      } else {
        fill("cm-ckpt", [], "", `No checkpoints found${offTag}`);
      }
    } else {
      fill("cm-ckpt", lists.checkpoints, settings.checkpoint, `No checkpoints found${offTag}`);
    }
    if (lists.checkpoints.length && (!settings.checkpoint || !lists.checkpoints.includes(settings.checkpoint))) {
      settings.checkpoint = lists.checkpoints[0];
      const ck = $("cm-ckpt"); if (ck) ck.value = lists.checkpoints[0];
      dirtySettings = true;
    }
    if (syncCheckpointPipelineState("", settings.checkpoint, lists, meta, f)) {
      dirtySettings = true;
    }
    renderVaeOptions(lists, meta, f);
    renderTextEncoderOptions(lists, meta, f);
    renderEditRefRow(meta, f);
    renderStepCacheHint();
    syncClipSkipControlState(meta, f);
    fill("cm-sampler", lists.samplers, settings.sampler, "euler", "sampler");
    fill("cm-scheduler", lists.schedulers, settings.scheduler, "normal", "scheduler");
    fill("cm-cn-model", lists.controlnets, settings.controlNetModel, "No ControlNet models found", "controlNetModel");
    fill("cm-up-model", lists.upscaleModels, settings.upscaleModel, "No upscale models found", "upscaleModel");
    const musicCandidates = [...new Set([...(lists.checkpoints || []), ...(lists.diffusionModels || [])])].filter(x => /ace[-_ ]?step|acestep/i.test(x));
    const musicList = musicCandidates.length ? musicCandidates : (lists.checkpoints || []);
    fill("cm-music-model", musicList, settings.musicModel, "No ACE-Step 1.5 checkpoint found", "musicModel");
    if (dirtySettings) saveSettings();
    const loraAdd = $("cm-lora-add-select");
    if (loraAdd) {
      if (lists.loras.length && f) {
        const lg = f.groupModelsByFamily(lists.loras, "loras", meta, activeFamilyFilter);
        const visibleCount = lg.groups.reduce((s, g) => s + g.items.length, 0);
        const emptyLbl = activeFamilyFilter !== "all" && visibleCount === 0
          ? `No ${f.getFamily(activeFamilyFilter).short} LoRAs (switch filter to All)`
          : `Add LoRA (${visibleCount}${activeFamilyFilter !== "all" ? `/${lists.loras.length}` : ""} found)…`;
        renderGroupedOptions(loraAdd, lg.groups, "", emptyLbl);
      } else {
        loraAdd.innerHTML = lists.loras.length
          ? `<option value="">Add LoRA (${lists.loras.length} found)…</option>` + lists.loras.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join("")
          : `<option value="">No LoRAs found on disk</option>`;
      }
    }
    const ckHint = $("cm-offline-hint");
    if (ckHint) {
      const c = lists.checkpoints.length, l = lists.loras.length, v = lists.vaes.length;
      ckHint.textContent = lastStatus?.reachable
        ? `Live · ${c} ckpt · ${l} LoRA · ${v} VAE`
        : (c || l || v) ? `Indexed offline · ${c} ckpt · ${l} LoRA · ${v} VAE` : "";
    }
    renderPromptGuide();
    renderPromptLint();
    renderLoraStack();
    renderUpSizeInfo();
    renderAdetailerInventory();
    renderAdetailerPasses();
    autoEnsureVaeForCheckpoint(lists, meta, f);
  }

  function renderEditRefRow(meta, f) {
    const row = $("cm-edit-ref-row");
    if (!row) return;
    const activeMeta = f && settings.checkpoint ? f.resolveModelMeta("checkpoints", settings.checkpoint, meta) : null;
    const isQwenEdit = activeMeta?.family === "qwenimage";
    row.hidden = !isQwenEdit;
    const info = $("cm-edit-ref-info");
    if (info) info.textContent = editRefFileName || "Optional reference";
  }

  function renderStepCacheHint() {
    const hint = $("cm-cache-hint");
    const instRow = $("cm-cache-install-row");
    const instBtn = $("cm-cache-install-btn");
    if (!hint) return;
    const mode = String(settings.cacheMode || "none");
    if (mode === "none") {
      hint.hidden = true;
      hint.textContent = "";
      if (instRow) instRow.hidden = true;
      return;
    }
    const nodes = lastStatus?.installedNodes || lastVideoCaps?.installedNodes || {};
    const map = {
      forecast: "ForecastCache",
      wavespeed: "ApplyFBCacheOnModel",
      magcache: "MagCache",
      easycache: "EasyCache",
      teacache: "TeaCache",
    };
    const labels = {
      forecast: "Update ComfyUI for ForecastCache",
      wavespeed: "Install WaveSpeed Cache",
      magcache: "Install MagCache",
      easycache: "Update ComfyUI for EasyCache",
      teacache: "Install TeaCache",
    };
    const nodeCls = map[mode] || "TeaCache";
    const missing = Boolean(lastStatus?.reachable && nodes && nodes[nodeCls] === false);
    if (missing) {
      hint.hidden = false;
      hint.textContent = mode === "forecast"
        ? "ForecastCache requires ComfyUI v0.50.0+ — update ComfyUI or pick another cache (auto-bypasses until available)."
        : mode === "wavespeed"
          ? "WaveSpeed First-Block Cache node not installed (Comfy-WaveSpeed) — will automatically bypass."
          : `${nodeCls} custom node not detected in ComfyUI — install it below or run without cache.`;
      if (instRow && instBtn) {
        instRow.hidden = false;
        instBtn.dataset.modId = mode;
        instBtn.textContent = labels[mode] || "Install module";
      }
    } else {
      if (instRow) instRow.hidden = true;
      hint.hidden = false;
      hint.textContent = mode === "forecast"
        ? "ForecastCache (LiteCa-style) cuts cache VRAM by ~90%+ while skipping redundant sampling steps."
        : mode === "wavespeed"
          ? "WaveSpeed skips full transformer blocks when block-1 residuals barely change."
          : `${nodeCls} accelerates DiT/Flow sampling steps with minimal quality loss.`;
    }
  }

  function renderModulesDialog(data) {
    const list = $("cm-mod-list");
    const sub = $("cm-mod-sub");
    const rsBtn = $("cm-mod-restart");
    const jobBox = $("cm-mod-job");
    const jobSt = $("cm-mod-job-status");
    const jobLog = $("cm-mod-job-log");
    if (!list) return;
    if (rsBtn) rsBtn.hidden = !(data?.needsRestart && lastStatus?.reachable);
    if (sub) {
      sub.textContent = data?.comfyInstalled
        ? `Target GPU: ${(data.vendor || "unknown").toUpperCase()}${data.canGit ? "" : " · Git not found on PATH"}`
        : "ComfyUI folder not detected yet. Click Rescan PC first.";
    }
    const job = data?.job || null;
    if (jobBox && jobSt && jobLog) {
      if (job) {
        jobBox.hidden = false;
        jobSt.textContent = job.running
          ? `Installing ${job.name}…`
          : job.state === "done"
            ? `${job.name} ready — restart ComfyUI to load it.`
            : `${job.name} failed: ${job.error || "Unknown error"}`;
        jobLog.textContent = (job.logTail || []).join("\n");
        jobLog.scrollTop = jobLog.scrollHeight;
      } else {
        jobBox.hidden = true;
        jobSt.textContent = "";
        jobLog.textContent = "";
      }
    }
    const groups = [
      { key: "cache", title: "Step cache speedups" },
      { key: "accel", title: "Attention & kernels" },
      { key: "nodes", title: "Detailers & utilities" },
    ];
    list.textContent = "";
    const busy = Boolean(job?.running);
    for (const g of groups) {
      const items = (data?.modules || []).filter(m => m.category === g.key);
      if (!items.length) continue;
      const head = document.createElement("div");
      head.className = "cm-mod-group";
      head.textContent = g.title;
      list.appendChild(head);
      for (const m of items) {
        const row = document.createElement("div");
        row.className = "cm-mod-row";
        const info = document.createElement("div");
        info.className = "cm-mod-info";
        const titleLine = document.createElement("div");
        titleLine.className = "cm-mod-name-row";
        const nm = document.createElement("strong");
        nm.textContent = m.name;
        const badge = document.createElement("span");
        badge.className = `cm-mod-badge${m.installed ? " ok" : ""}`;
        badge.textContent = m.installed ? "Installed" : "Not installed";
        titleLine.appendChild(nm);
        titleLine.appendChild(badge);
        const desc = document.createElement("div");
        desc.className = "dim";
        desc.textContent = m.supported ? `${m.summary} ${m.speedNote || ""}`.trim() : `${m.summary} (${m.unsupportedReason})`;
        info.appendChild(titleLine);
        info.appendChild(desc);
        const act = document.createElement("button");
        act.type = "button";
        act.dataset.installMod = m.id;
        act.className = m.installed ? "quiet" : "main-btn";
        const activeThis = busy && job?.moduleId === m.id;
        act.disabled = busy || !m.supported;
        act.textContent = activeThis
          ? "Installing…"
          : m.kind === "update_comfy"
            ? (m.installed ? "Update" : "Update ComfyUI")
            : m.kind === "py_dev_headers"
              ? (m.installed ? "Re-check" : "Fix")
              : m.installed ? "Update" : "Install";
        row.appendChild(info);
        row.appendChild(act);
        list.appendChild(row);
      }
    }
  }

  async function refreshModulesDialog() {
    try {
      const data = await helper("/comfy/modules");
      renderModulesDialog(data);
      if (data?.needsRestart) {
        attnConfig.dirty = true;
        renderAttentionBar();
      }
      if (data?.job?.running) {
        clearTimeout(modPollTimer);
        modPollTimer = setTimeout(refreshModulesDialog, 1200);
      } else {
        clearTimeout(modPollTimer);
        modPollTimer = null;
      }
      return data;
    } catch (err) {
      toast("Could not load ComfyUI modules: " + (err?.message || err));
      return null;
    }
  }

  async function startModuleInstall(moduleId) {
    try {
      const res = await helper("/comfy/modules/install", { moduleId });
      if (res?.job) toast(`Installing ${res.job.name}…`);
      await refreshModulesDialog();
    } catch (err) {
      toast("Install failed: " + (err?.message || err));
    }
  }

  async function openModulesDialog(autoInstallId = "") {
    const dlg = $("cm-modules-dlg");
    if (!dlg) return;
    if (!dlg.open) dlg.showModal();
    await refreshModulesDialog();
    if (autoInstallId) await startModuleInstall(autoInstallId);
  }

  function syncClipSkipControlState(meta, f) {
    const inp = $("cm-clip-skip");
    const valEl = $("cm-clip-skip-val");
    if (!inp || !valEl) return;
    const activeMeta = f && settings.checkpoint ? f.resolveModelMeta("checkpoints", settings.checkpoint, meta) : null;
    const allowed = f?.allowsClipSkip ? f.allowsClipSkip(activeMeta?.family || "") : true;
    if (!allowed) {
      if (Number(settings.clipSkip) > 1) settings.clipSkip = 1;
      inp.value = "1";
      inp.disabled = true;
      inp.title = "Not used by Anima / MOSS Image / Flux / SD 3.5 (disabled to prevent ComfyUI CLIPSetLastLayer errors)";
      valEl.textContent = "1 (off)";
    } else {
      inp.disabled = false;
      inp.title = "";
      inp.value = String(settings.clipSkip || 1);
      valEl.textContent = String(settings.clipSkip || 1);
    }
  }

  function syncCheckpointPipelineState(prevCkpt, nextCkpt, lists, meta, f) {
    if (!f?.reconcileCheckpointChange || !nextCkpt) return false;
    const prevFamily = prevCkpt ? (f.resolveModelMeta("checkpoints", prevCkpt, meta)?.family || "") : "";
    const nextFamily = f.resolveModelMeta("checkpoints", nextCkpt, meta)?.family || "other";
    const isUnet = Boolean(lists?.unetOnlySet?.has(String(nextCkpt || "").toLowerCase()));
    const rec = f.reconcileCheckpointChange({
      prevFamily,
      nextFamily,
      currentClipSkip: settings.clipSkip,
      currentVae: settings.vae,
      currentTextEncoder: settings.textEncoder,
      vaes: lists?.vaes || [],
      textEncoders: lists?.textEncoders || [],
      metaMap: meta,
      isUnetModel: isUnet,
    });
    let changed = false;
    if (rec.clipSkip !== Number(settings.clipSkip || 1)) {
      settings.clipSkip = rec.clipSkip;
      changed = true;
    }
    if (rec.vae !== (settings.vae || "default")) {
      settings.vae = rec.vae;
      changed = true;
    }
    if (rec.textEncoder !== (settings.textEncoder || "")) {
      settings.textEncoder = rec.textEncoder;
      changed = true;
    }
    return changed;
  }

  function renderTextEncoderOptions(lists, meta, f) {
    const row = $("cm-te-row");
    const sel = $("cm-text-encoder");
    const hint = $("cm-te-hint");
    if (!row || !sel) return;
    const encs = Array.isArray(lists?.textEncoders) ? lists.textEncoders : [];
    const activeMeta = f && settings.checkpoint ? f.resolveModelMeta("checkpoints", settings.checkpoint, meta) : null;
    const fam = activeMeta?.family || "other";
    const profile = f?.getPipelineProfile ? f.getPipelineProfile(activeMeta, lastStatus?.clipTypes) : { requiresExternalClip: false };
    const isUnet = Boolean(lists?.unetOnlySet?.has(String(settings.checkpoint || "").toLowerCase()));
    const mustExternal = Boolean(profile.requiresExternalClip || isUnet);
    const curTe = String(settings.textEncoder || "").trim();
    const show = Boolean(mustExternal || (curTe && curTe !== "builtin") || (fam === "flux" && encs.length > 0));
    row.hidden = !show;
    const getBtn = $("cm-te-get");
    if (getBtn) getBtn.hidden = true;
    if (!show) return;

    const picked = f?.pickMatchingTextEncoder ? f.pickMatchingTextEncoder(fam, encs, curTe) : { primary: encs[0] || "" };
    const recName = picked.primary || "";
    const opts = [];
    if (!mustExternal) {
      opts.push(`<option value="" ${!curTe ? "selected" : ""}>Checkpoint built-in CLIP</option>`);
    }
    const missing = Boolean(mustExternal && encs.length && !recName);
    if (missing) opts.push(`<option value="" selected>Missing: ${esc(profile.recommendedClipLabel || "text encoder")}</option>`);
    if (encs.length) {
      for (const x of encs) {
        const bad = Boolean(f?.isTextEncoderIncompatible?.(fam, x));
        const lbl = bad ? `${x} (wrong type for ${f.getFamily(fam).short})` : x === recName ? `★ ${x} (recommended)` : x;
        opts.push(`<option value="${esc(x)}" ${bad ? "disabled" : curTe === x ? "selected" : ""}>${esc(lbl)}</option>`);
      }
    } else if (mustExternal) {
      opts.push(`<option value="">No text encoders found in text_encoders/</option>`);
    }
    sel.innerHTML = opts.join("");
    if (curTe && encs.includes(curTe) && !missing) sel.value = curTe;
    const spec = f?.bestTextEncoderSpecForFamily?.(fam);
    if (getBtn && spec && mustExternal && !recName) {
      getBtn.hidden = false;
      getBtn.disabled = teDownloadStarted.has(spec.filename);
      getBtn.textContent = getBtn.disabled ? `Downloading ${spec.filename}…` : `Download ${spec.filename}`;
    }

    if (hint) {
      if (mustExternal && (!encs.length || missing)) {
        hint.hidden = false;
        hint.textContent = `Missing required encoder (${profile.recommendedClipLabel || "text encoder"}) in ComfyUI/models/text_encoders/. Download one below before generating.`;
      } else if (mustExternal && curTe) {
        hint.hidden = false;
        hint.textContent = `CLIPLoader (${profile.clipType || "stable_diffusion"}) active — external text encoder wired automatically.`;
      } else if (profile.recommendedClipHint) {
        hint.hidden = false;
        hint.textContent = profile.recommendedClipHint;
      } else {
        hint.hidden = true;
        hint.textContent = "";
      }
    }
  }

  const teDownloadStarted = new Set();

  async function downloadTextEncoderForCheckpoint() {
    const f = Fams();
    const spec = f?.bestTextEncoderSpecForFamily?.(activeCkptMeta()?.family);
    if (!spec || teDownloadStarted.has(spec.filename)) return;
    const rerender = () => renderTextEncoderOptions(mergedLists(), modelMetaMap(), f);
    teDownloadStarted.add(spec.filename);
    rerender();
    const payload = { source: "hf", url: spec.url, filename: spec.filename, subfolder: "text_encoders", repo: spec.repo };
    try {
      const job = await helper("/download/ext", payload);
      window.SLMultitaskerModels?.recordDownloadIntent?.(job, "ext", payload);
      toast(`Downloading ${spec.filename} into models/text_encoders/`);
      window.SLMultitaskerModels?.pollDownloads?.();
    } catch (err) {
      teDownloadStarted.delete(spec.filename);
      rerender();
      toast(err.message || "Could not start the text encoder download.");
    }
  }

  // Bring the button back if the download fails, is cancelled, or finishes.
  window.addEventListener("sl-downloads-update", e => {
    let changed = false;
    for (const name of [...teDownloadStarted]) {
      const mine = (Array.isArray(e.detail) ? e.detail : []).filter(j => j.names?.includes(name));
      if (mine.length && !mine.some(j => j.state === "downloading")) {
        teDownloadStarted.delete(name);
        changed = true;
      }
    }
    if (changed) renderTextEncoderOptions(mergedLists(), modelMetaMap(), Fams());
  });

  const autoVaeAttempted = new Set();

  function renderVaeOptions(lists, meta, f) {
    const vaeNode = $("cm-vae");
    if (!vaeNode) return;
    const vaes = Array.isArray(lists?.vaes) ? lists.vaes : [];
    const activeMeta = f && settings.checkpoint ? f.resolveModelMeta("checkpoints", settings.checkpoint, meta) : null;
    const activeFamily = activeMeta?.family || "";
    const baseOpt = `<option value="default" ${settings.vae === "default" ? "selected" : ""}>Checkpoint built-in VAE</option>`;
    if (vaes.length && f?.groupVaesByFamily) {
      const grouped = f.groupVaesByFamily(vaes, meta, activeFamily);
      const body = grouped.groups.map(g => {
        const lbl = g.recommended ? `★ ${g.label} (${g.items.length})` : `${g.label} (${g.items.length})`;
        const opts = g.items.map(x => `<option value="${esc(x)}" ${settings.vae === x ? "selected" : ""}>${esc(x)}</option>`).join("");
        return `<optgroup label="${esc(lbl)}">${opts}</optgroup>`;
      }).join("");
      vaeNode.innerHTML = baseOpt + body;
    } else {
      vaeNode.innerHTML = baseOpt + vaes.map(x => `<option value="${esc(x)}" ${settings.vae === x ? "selected" : ""}>${esc(x)}</option>`).join("");
    }
    const hint = $("cm-vae-hint");
    if (hint && activeFamily && activeFamily !== "other" && f?.groupVaesByFamily) {
      const grouped = f.groupVaesByFamily(vaes, meta, activeFamily);
      const spec = f.bestVaeSpecForFamily?.(activeFamily);
      if (grouped.hasRecommended) {
        hint.hidden = true;
        hint.textContent = "";
      } else if (spec && autoVaeAttempted.has(spec.group)) {
        hint.hidden = false;
        hint.textContent = `Fetching ${spec.filename} from Hugging Face (${spec.repo}) → models/vae/…`;
      } else {
        hint.hidden = true;
        hint.textContent = "";
      }
    } else if (hint) {
      hint.hidden = true;
      hint.textContent = "";
    }
  }

  async function autoEnsureVaeForCheckpoint(lists, meta, f) {
    if (!f || !settings.checkpoint) return;
    const activeMeta = f.resolveModelMeta("checkpoints", settings.checkpoint, meta);
    const fam = activeMeta?.family || "";
    const spec = f.bestVaeSpecForFamily?.(fam);
    if (!spec) return;
    const vaes = Array.isArray(lists?.vaes) ? lists.vaes : [];
    const grouped = f.groupVaesByFamily?.(vaes, meta, fam);
    const mustFetch = !vaes.length || (["moss", "anima", "flux"].includes(spec.group) && !grouped?.hasRecommended);
    if (!mustFetch || autoVaeAttempted.has(spec.group)) return;
    autoVaeAttempted.add(spec.group);
    const hint = $("cm-vae-hint");
    if (hint) {
      hint.hidden = false;
      hint.textContent = `No ${f.getFamily(fam).short} VAE found — auto-fetching ${spec.filename} from Hugging Face (${spec.repo}) → models/vae/…`;
    }
    try {
      const res = await helper("/comfy/ensure-vae", { family: fam, checkpoint: settings.checkpoint });
      if (res?.status === "present" && res.vae) {
        if (hint) { hint.hidden = true; hint.textContent = ""; }
        refreshDiscovery(false);
      } else if (res?.status === "downloading") {
        toast(`Auto-fetching ${spec.filename} from ${spec.repo} into models/vae/`);
        window.SLMultitaskerModels?.pollDownloads?.();
      } else if (hint) {
        hint.hidden = true;
      }
    } catch {
      autoVaeAttempted.delete(spec.group);
      if (hint) { hint.hidden = true; }
    }
  }

  // ---------- Tiny VAEs for fast latent decoding ----------
  function tinyVaeGroupForFamily(fam) {
    const f = String(fam || "").toLowerCase();
    if (f === "flux" || f === "zimage" || f === "hidream" || f === "chroma") return "taef1";
    if (f === "flux2klein" || f === "flux2" || f === "moss" || f === "krea2") return "taef2";
    if (f === "qwenimage" || f === "anima") return "taeqi2_1";
    if (["sdxl", "illustrious", "noobai", "pony"].includes(f)) return "taesdxl";
    return "";
  }

  function resolveTinyVae(fam, vaes = []) {
    const group = tinyVaeGroupForFamily(fam);
    if (!group || !Array.isArray(vaes)) return "";
    const exact = vaes.find(v => {
      const low = String(v || "").toLowerCase();
      return low === group || low === `${group}.safetensors` || low.includes(`${group}_decoder`) || low.includes(`/${group}.safetensors`);
    });
    return exact || "";
  }

  async function ensureTinyVaeForFamily(fam) {
    const group = tinyVaeGroupForFamily(fam);
    if (!group || group === "taesdxl") return;
    const hint = $("cm-vae-hint");
    try {
      const res = await helper("/comfy/ensure-vae", { family: group });
      if (res?.status === "downloading") {
        if (hint) { hint.hidden = false; hint.textContent = `Downloading fast Tiny VAE (${res.filename || group})…`; }
        toast(`Downloading fast Tiny VAE (${res.filename || group})`);
      } else if (res?.status === "present") {
        if (hint) { hint.hidden = false; hint.textContent = `Fast Tiny VAE ready: ${res.vae || group}`; }
      }
    } catch {}
  }

  // ---------- Turbo: its files, and the 4K pass for images of other model types ----------
  const TURBO_FILES = [
    { filename: "dmd2_sdxl_4step_lora_fp16.safetensors", subfolder: "loras", repo: "tianweiy/DMD2" },
    { filename: "taesdxl_encoder.safetensors", subfolder: "vae_approx", repo: "madebyollin/taesdxl" },
    { filename: "taesdxl_decoder.safetensors", subfolder: "vae_approx", repo: "madebyollin/taesdxl" },
  ];
  const TURBO_KEEP = 0.25;    // share of an image that the 4K pass may change: fine detail only
  let turboDownloading = false;

  function turboState() {
    const lists = mergedLists();
    const lora = window.SLMultitaskerComfyTools.findTurboLora(lists.loras);
    const known = Boolean(lastStatus?.reachable || lastDisc?.installed);
    const tiny = !lastStatus?.reachable || lists.vaes.includes("taesdxl");    // ComfyUI lists it when both halves are there
    return {
      lora,
      missing: known ? TURBO_FILES.filter(f => (f.subfolder === "loras" ? !lora : !tiny)) : [],
      needsRestart: Boolean(lastStatus?.reachable && !lastStatus.turbo),
      ready: Boolean(lora && tiny && lastStatus?.turbo),
    };
  }

  // The detector for Fix hands, or "" when ComfyUI can't find hands. Box detectors only.
  const handDetector = () => (lastStatus?.detailerNodes?.UltralyticsDetectorProvider && mergedLists().adetailerBbox.find(name => /hand/i.test(name))) || "";

  const ckptFamily = name => Fams()?.resolveModelMeta("checkpoints", name, modelMetaMap())?.family || "other";

  function finisherModels() {
    const order = ["illustrious", "noobai", "sdxl", "pony"];
    return mergedLists().rawCheckpoints
      .filter(name => !window.SLMultitaskerComfyTools.turboBlocker({ family: ckptFamily(name), checkpoint: name }))
      .sort((a, b) => order.indexOf(ckptFamily(a)) - order.indexOf(ckptFamily(b)));
  }

  // The image's own model, else the chosen one, else the one used last.
  function pickFinisher(own = "") {
    const all = finisherModels();
    return [own, settings.finisher, ...gallery.map(im => im.model)].find(name => name && all.includes(name)) || all[0] || "";
  }

  // Why Turbo can't make the next image itself, or "" when it can.
  function turboDirectBlocker() {
    return window.SLMultitaskerComfyTools.turboBlocker({
      family: activeCkptMeta()?.family || "other",
      checkpoint: settings.checkpoint || "",
      controlNet: settings.controlNetEnabled,
      mask: settings.img2imgEnabled && inpaintPad?.hasMask(),
    });
  }

  // Then another engine makes the image, and Turbo redraws it at 4K.
  const wantsTurboPass = () => settings.mode === "simple" && settings.engine === "turbo" && settings.finalSize === "4k"
    && !(settings.img2imgEnabled && inpaintPad?.hasMask()) && Boolean(turboDirectBlocker())
    && turboState().ready && Boolean(pickFinisher(settings.checkpoint));

  async function downloadTurboFiles() {
    if (turboDownloading) return;
    turboDownloading = true;
    renderEngineHint();
    try {
      for (const f of turboState().missing) {
        const payload = { source: "hf", url: `https://huggingface.co/${f.repo}/resolve/main/${f.filename}`, ...f };
        try {
          const job = await helper("/download/ext", payload);
          window.SLMultitaskerModels?.recordDownloadIntent?.(job, "ext", payload);
        } catch (err) {
          if (!/already (installed|downloading)/i.test(err.message || "")) throw err;
        }
      }
      toast("Downloading the files for Turbo. Watch it under Models.");
      window.SLMultitaskerModels?.pollDownloads?.();
    } catch (err) {
      turboDownloading = false;
      renderEngineHint();
      toast(err.message || "Could not start the download.");
    }
  }

  // Bring the button back if a download fails, is cancelled, or finishes.
  window.addEventListener("sl-downloads-update", e => {
    if (!turboDownloading) return;
    const names = TURBO_FILES.map(f => f.filename);
    const mine = (Array.isArray(e.detail) ? e.detail : []).filter(j => j.names?.some(n => names.includes(n)));
    if (mine.length && !mine.some(j => j.state === "downloading")) {
      turboDownloading = false;
      renderEngineHint();
    }
  });

  function renderTurboHint() {
    const st = turboState();
    const why = turboDirectBlocker();
    const other = why && !(settings.img2imgEnabled && inpaintPad?.hasMask()) && settings.finalSize === "4k";
    const finisher = other ? pickFinisher(settings.checkpoint) : "";
    const row = $("cm-finisher-row");
    row.hidden = !(other && finisher && finisher !== settings.checkpoint);
    if (!row.hidden) {
      $("cm-finisher").innerHTML = finisherModels().map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join("");
      $("cm-finisher").value = finisher;
    }
    const get = $("cm-turbo-get");
    get.hidden = !st.missing.length;
    get.disabled = turboDownloading;
    get.textContent = turboDownloading ? "Downloading…" : st.missing.length === TURBO_FILES.length || !st.lora ? "Download for Turbo (about 400 MB)" : "Download for Turbo (10 MB)";
    if (st.missing.length) return "Turbo needs a one-time download. Its speed LoRA (DMD2) is free for non-commercial use. Until then, images use Fast.";
    if (st.needsRestart) return "Restart ComfyUI once to turn on Turbo. Until then, images use Fast.";
    const canvas = (settings.img2imgEnabled && inpaintPad?.size()) || { width: settings.width || 1024, height: settings.height || 1024 };
    const size = window.SLMultitaskerComfyTools.turboFinalSize(canvas.width, canvas.height, settings.finalSize || "auto");
    if (!why) return `Draws at ${size.width}×${size.height} in a few steps. Steps, CFG, sampler and the negative prompt aren't used${settings.upscaleEnabled ? ", and Upscale is skipped" : ""}.`;
    if (!other) return `${why}, so this image uses Fast.`;
    if (!finisher) return `${why}, so this image uses Fast. For 4K, add a model of that type.`;
    return `${why}. Fast makes this image, then ${finisher} adds detail at ${size.width}×${size.height}.`;
  }

  function renderEngineHint() {
    const el = $("cm-engine-hint");
    if (!el) return;
    const family = activeCkptMeta()?.family || "other";
    const fast = settings.engine !== "classic";
    const turbo = settings.engine === "turbo";
    $("cm-final-row").hidden = !fast;
    $("cm-final-size").querySelector('[value="4k"]').hidden = !turbo;
    $("cm-hands-row").hidden = !(turbo && turboState().ready && handDetector());
    $("cm-finisher-row").hidden = $("cm-turbo-get").hidden = true;
    $("cm-negative-note").hidden = !(turbo && turboState().ready && !turboDirectBlocker());
    let text = "";
    if (turbo) {
      text = renderTurboHint();
    } else if (fast) {
      const init = settings.img2imgEnabled ? inpaintPad?.size() : null;
      const canvas = init || { width: settings.width || 1024, height: settings.height || 1024 };
      const size = init && inpaintPad.hasMask() ? canvas : window.SLMultitaskerComfyTools.fastFinalSize(canvas.width, canvas.height, settings.finalSize || "same");
      const why = window.SLMultitaskerComfyTools.fastEngineBlocker({
        family,
        anyModel: settings.engine === "all",
        steps: settings.steps || 24,
        cfg: settings.cfg || 7,
        ...size,
        img2img: Boolean(init),
        controlNet: settings.controlNetEnabled,
      });
      if (why) text = `${why}, so this image uses Classic.`;
      else if (lastStatus?.reachable && !lastStatus.fastEngine) text = "Restart ComfyUI once to turn on Fast. Until then, images use Classic.";
      else if (init) text = `Redraws ${inpaintPad.hasMask() ? "the masked part" : "your image"} at ${size.width}×${size.height}. It picks its own sampler, and a seed gives a different picture than in Classic.`;
      else text = `Drafts the image small, then finishes it at ${size.width}×${size.height}. It picks its own sampler, and a seed gives a different picture than in Classic.`;
    }
    el.textContent = text;
    el.hidden = !text;
  }

  function syncToolBadges() {
    renderEngineHint();
    const loraCnt = $("cm-lora-count");
    if (loraCnt) {
      const enabled = (settings.loras || []).filter(l => l.enabled !== false).length;
      loraCnt.textContent = enabled ? `${enabled} active` : (settings.loras?.length ? `${settings.loras.length} paused` : "0 active");
      loraCnt.classList.toggle("on", enabled > 0);
    }
    const i2iB = $("cm-i2i-badge");
    if (i2iB) {
      i2iB.textContent = settings.img2imgEnabled ? "Active" : "";
      i2iB.classList.toggle("on", Boolean(settings.img2imgEnabled));
    }
    const cnB = $("cm-cn-badge");
    if (cnB) {
      cnB.textContent = settings.controlNetEnabled ? "Active" : "";
      cnB.classList.toggle("on", Boolean(settings.controlNetEnabled));
    }
    const upB = $("cm-up-badge");
    if (upB) {
      const upMode = settings.upscaleMode || "model";
      const upLabel = settings.upscaleEnabled
        ? (upMode === "latent" ? "Latent" : upMode === "hires" ? "Hires" : upMode === "seedvr2" ? "SeedVR2" : "Active")
        : "";
      upB.textContent = upLabel;
      upB.classList.toggle("on", Boolean(settings.upscaleEnabled));
    }
    const adB = $("cm-ad-badge");
    if (adB) {
      const activePasses = (settings.adetailerPasses || []).filter(p => p && p.enabled !== false && p.model).length;
      const totalPasses = (settings.adetailerPasses || []).length;
      adB.textContent = settings.adetailerEnabled
        ? `${activePasses} active`
        : (totalPasses ? `${totalPasses} paused` : "");
      adB.classList.toggle("on", Boolean(settings.adetailerEnabled && activePasses > 0));
    }
  }

  function renderUpSizeInfo() {
    const info = $("cm-up-size-info");
    syncAspects();
    const hiresRow = $("cm-up-hires-row");
    const blockSwapRow = $("cm-up-blockswap-row");
    const modelWrap = $("cm-up-model-wrap");
    const mode = settings.upscaleMode || "model";
    if (hiresRow) hiresRow.hidden = mode === "model" || mode === "seedvr2";
    if (blockSwapRow) blockSwapRow.hidden = mode !== "seedvr2";
    if (modelWrap) modelWrap.hidden = mode === "latent";
    if (!info) return;
    const baseW = Number(settings.width) || 1024;
    const baseH = Number(settings.height) || 1024;
    const tools = window.SLMultitaskerComfyTools;
    const upModel = settings.upscaleModel || $("cm-up-model")?.value || "";
    const nativeScale = mode === "latent" ? 1.5 : mode === "seedvr2" ? 2 : (tools?.detectUpscaleNativeScale ? tools.detectUpscaleNativeScale(upModel) : 4);
    const reqScale = Number(settings.upscaleScale) || 0;
    const effScale = reqScale > 0 ? reqScale : nativeScale;
    const outW = Math.max(64, Math.round((baseW * effScale) / 8) * 8);
    const outH = Math.max(64, Math.round((baseH * effScale) / 8) * 8);
    const mp = (outW * outH) / 1e6;
    const vramGb = lastStatus?.vramTotal ? lastStatus.vramTotal / (1024 ** 3) : 0;
    const lowVramWarn = settings.upscaleEnabled && mp > 6.5 && (vramGb === 0 || vramGb <= 10.5);
    const scaleTag = reqScale > 0 ? `${reqScale}×` : `${nativeScale}× ${mode === "seedvr2" ? "SeedVR2" : "native"}`;
    if (mode !== "latent" && mode !== "seedvr2" && settings.upscaleEnabled && !upModel) {
      info.classList.add("is-warn");
      info.innerHTML = `No upscale model selected — pick a model or switch to Latent Hires.`;
      return;
    }
    info.classList.toggle("is-warn", lowVramWarn);
    info.innerHTML = `<strong>${baseW}×${baseH}</strong> → <strong>${outW}×${outH}</strong> · ${esc(scaleTag)} · ${mp.toFixed(1)} MP${lowVramWarn ? " · High VRAM load (consider 1.5× or 2×)" : ""}`;
  }

  function renderAdetailerInventory() {
    const tools = window.SLMultitaskerComfyTools;
    const lists = mergedLists();
    const countsEl = $("cm-ad-inv-counts");
    const listEl = $("cm-ad-inv-list");
    const warnEl = $("cm-ad-node-warn");
    const quickEl = $("cm-ad-quickadd");
    const allDet = lists.adetailerAll || [];
    const bboxCnt = (lists.adetailerBbox || []).length;
    const segmCnt = (lists.adetailerSegm || []).length;
    const samCnt = (lists.samModels || []).length;

    if (countsEl) {
      const total = allDet.length + samCnt;
      countsEl.textContent = total ? `${bboxCnt} bbox · ${segmCnt} segm · ${samCnt} SAM` : "0 found";
    }
    if (warnEl) {
      const dn = lastStatus?.detailerNodes || lastDisc?.detailerNodes || {};
      const packs = Array.isArray(dn.installedPacks) ? dn.installedPacks : [];
      if (lastStatus?.reachable && (dn.FaceDetailer === false || dn.UltralyticsDetectorProvider === false)) {
        warnEl.hidden = false;
        warnEl.innerHTML = `Missing ComfyUI custom nodes for ADetailer (<code>FaceDetailer</code> / <code>UltralyticsDetectorProvider</code>). Install <strong>ComfyUI-Impact-Pack</strong> + <strong>ComfyUI-Impact-Subpack</strong> via ComfyUI Manager, then restart ComfyUI.`;
      } else if (!lastStatus?.reachable && lastDisc?.installed && packs.length === 0) {
        warnEl.hidden = false;
        warnEl.innerHTML = `<code>ComfyUI-Impact-Pack</code> was not detected in <code>custom_nodes/</code> yet. Install it + <code>ComfyUI-Impact-Subpack</code> to run ADetailer passes.`;
      } else {
        warnEl.hidden = true;
        warnEl.innerHTML = "";
      }
    }
    if (quickEl && tools?.ADETAILER_TARGETS) {
      const grouped = tools.groupAdetailerModels ? tools.groupAdetailerModels(allDet) : {};
      quickEl.innerHTML = tools.ADETAILER_TARGETS.map(t => {
        const has = t.id === "custom" ? allDet.length > 0 : Boolean(grouped[t.id]?.length);
        const cnt = t.id === "custom" ? allDet.length : (grouped[t.id]?.length || 0);
        const title = has ? `Add ${t.label} pass (${cnt} model${cnt === 1 ? "" : "s"} found)` : `Add ${t.label} pass (pick model manually)`;
        return `<button type="button" data-ad-add="${esc(t.id)}" class="${has ? "has-model" : "no-model"}" title="${esc(title)}">+ ${esc(t.short)}</button>`;
      }).join("");
    }
    const presetEl = $("cm-ad-presets");
    if (presetEl && tools?.ADETAILER_STACK_PRESETS) {
      const hasAny = (settings.adetailerPasses || []).length > 0;
      presetEl.innerHTML = tools.ADETAILER_STACK_PRESETS.map(p =>
        `<button type="button" data-ad-preset="${esc(p.id)}" title="${esc(p.desc)}">${esc(p.label)}</button>`
      ).join("") + (hasAny ? `<button type="button" id="cm-ad-clear" class="cm-ad-clear" title="Remove all ADetailer passes">Clear all</button>` : "");
    }
    if (listEl) {
      if (!allDet.length && !samCnt) {
        listEl.innerHTML = `<div class="dim" style="font-size:11px">No detector models found in <code>ultralytics/bbox</code>, <code>ultralytics/segm</code>, <code>sams</code>, <code>adetailer</code>, or <code>extra_model_paths.yaml</code>.</div>`;
      } else if (tools?.groupAdetailerModels) {
        const grouped = tools.groupAdetailerModels([...allDet, ...lists.samModels]);
        const order = ["face", "eyes", "hands", "person", "mouth", "hair", "feet", "fashion", "anatomy", "custom", "sam"];
        const labels = {
          face: "Face", eyes: "Eyes", hands: "Hands", person: "Person / Body",
          mouth: "Mouth / Lips", hair: "Hair", feet: "Feet / Legs",
          fashion: "Clothing / Fashion", anatomy: "NSFW / Anatomy",
          custom: "Other Detectors", sam: "SAM Segmenters",
        };
        listEl.innerHTML = order.filter(k => grouped[k]?.length).map(k => `
          <div class="cm-ad-inv-grp">
            <div class="cm-ad-inv-grp-h">${esc(labels[k])} (${grouped[k].length})</div>
            ${grouped[k].map(item => `
              <button type="button" class="cm-ad-inv-item" data-ad-pick="${esc(item.name)}" data-ad-kind="${esc(item.kind)}" data-ad-target="${esc(k)}" title="${esc(item.kind === "sam" ? "Apply this SAM model to active passes" : `Add pass using ${item.name}`)}">
                <span class="t">${esc(item.name)}</span>
                <span class="k">${esc(item.kind)}</span>
              </button>`).join("")}
          </div>`).join("");
      }
    }
  }

  let adTagSyncLock = false;
  function isAdetailerTagSyncEnabled() {
    return settings.adetailerSyncTags !== false;
  }

  function syncAdetailerPassesFromMain(opts = {}) {
    if (adTagSyncLock || !isAdetailerTagSyncEnabled()) return false;
    const tools = window.SLMultitaskerComfyTools;
    if (!tools?.syncAdetailerPassFromMainPrompt) return false;
    const passes = Array.isArray(settings.adetailerPasses) ? settings.adetailerPasses : [];
    const mainPrompt = String(settings.prompt || "");
    const skipIdx = Number.isInteger(opts.skipIdx) ? opts.skipIdx : -1;
    let anyChanged = false;
    passes.forEach((p, idx) => {
      if (!p || idx === skipIdx) return;
      const res = tools.syncAdetailerPassFromMainPrompt(p, mainPrompt);
      if (res.changed) {
        anyChanged = true;
        const inp = $("cm-ad-list")?.querySelector(`[data-ad-idx="${idx}"] input[data-ad-field="prompt"]`);
        if (inp && document.activeElement !== inp) inp.value = p.prompt || "";
      }
    });
    return anyChanged;
  }

  function applyAdetailerPassPromptToMain(idx) {
    if (adTagSyncLock || !isAdetailerTagSyncEnabled()) return;
    const tools = window.SLMultitaskerComfyTools;
    const passes = Array.isArray(settings.adetailerPasses) ? settings.adetailerPasses : [];
    const pass = passes[idx];
    if (!pass || !tools?.applyAdetailerPromptEditToMain) return;
    adTagSyncLock = true;
    try {
      const res = tools.applyAdetailerPromptEditToMain(settings.prompt || "", pass.prompt || "", pass);
      if (res.changed) {
        settings.prompt = res.mainPrompt;
        const ta = $("cm-prompt");
        if (ta && document.activeElement !== ta) ta.value = res.mainPrompt;
        updatePromptTokenCounter();
        renderPromptLint();
        renderTriggerChips();
        refreshTagMirrors();
      }
      if (tools.syncAdetailerPassFromMainPrompt) {
        passes.forEach((other, j) => {
          if (!other || j === idx) return;
          const r2 = tools.syncAdetailerPassFromMainPrompt(other, settings.prompt || "");
          if (r2.changed) {
            const inp = $("cm-ad-list")?.querySelector(`[data-ad-idx="${j}"] input[data-ad-field="prompt"]`);
            if (inp && document.activeElement !== inp) inp.value = other.prompt || "";
          }
        });
      }
    } finally {
      adTagSyncLock = false;
    }
  }

  function renderAdetailerPasses() {
    const box = $("cm-ad-list");
    syncToolBadges();
    if (!box) return;
    const tools = window.SLMultitaskerComfyTools;
    const lists = mergedLists();
    const allDet = lists.adetailerAll || [];
    const samModels = lists.samModels || [];
    const passes = Array.isArray(settings.adetailerPasses) ? settings.adetailerPasses : [];
    if (!passes.length) {
      box.innerHTML = `<div class="dim" style="font-size:11.5px">No ADetailer passes yet. Click any target above or a detected model to add a pass.</div>`;
      return;
    }
    const buildModelOpts = (current) => {
      const merged = current && !allDet.includes(current) ? [current, ...allDet] : allDet;
      if (!merged.length) return `<option value="">No detector models found</option>`;
      if (tools?.groupAdetailerModels) {
        const grouped = tools.groupAdetailerModels(merged);
        const order = ["face", "eyes", "hands", "person", "mouth", "hair", "feet", "fashion", "anatomy", "custom"];
        const labels = {
          face: "Face", eyes: "Eyes", hands: "Hands", person: "Person",
          mouth: "Mouth", hair: "Hair", feet: "Feet", fashion: "Fashion",
          anatomy: "Anatomy", custom: "Other",
        };
        return order.filter(k => grouped[k]?.length).map(k => `
          <optgroup label="${esc(labels[k])}">
            ${grouped[k].map(it => `<option value="${esc(it.name)}" ${current === it.name ? "selected" : ""}>${esc(it.name)}</option>`).join("")}
          </optgroup>`).join("");
      }
      return merged.map(m => `<option value="${esc(m)}" ${current === m ? "selected" : ""}>${esc(m)}</option>`).join("");
    };
    const buildSamOpts = (current) => {
      const list = current && !samModels.includes(current) ? [current, ...samModels] : samModels;
      return `<option value="">None (bbox/segm only)</option>` + list.map(s => `<option value="${esc(s)}" ${current === s ? "selected" : ""}>${esc(s)}</option>`).join("");
    };
    const samHints = tools?.ADETAILER_SAM_HINTS || ["center-1", "horizontal-2", "vertical-2", "rect-4", "diamond-4", "mask-area", "mask-points", "mask-point-bbox", "none"];
    const sortOrders = tools?.ADETAILER_SORT_ORDERS || ["area", "left-to-right", "right-to-left", "top-to-bottom", "bottom-to-top", "confidence"];
    box.innerHTML = passes.map((p, idx) => {
      const info = tools?.classifyAdetailerModel ? tools.classifyAdetailerModel(p.model) : { kind: "bbox" };
      const label = p.label || (tools?.ADETAILER_TARGETS?.find(t => t.id === p.target)?.label) || "Pass";
      return `
        <div class="cm-ad-card ${p.enabled === false ? "is-off" : ""}" data-ad-idx="${idx}">
          <div class="cm-ad-card-head">
            <input type="checkbox" data-ad-field="enabled" ${p.enabled !== false ? "checked" : ""} aria-label="Enable pass">
            <strong>#${idx + 1} ${esc(label)}</strong>
            <span class="cm-ad-kind">${esc(p.model ? info.kind : "no model")}</span>
            <div class="cm-ad-card-acts">
              <button type="button" data-ad-act="up" ${idx === 0 ? "disabled" : ""} title="Move up">↑</button>
              <button type="button" data-ad-act="down" ${idx === passes.length - 1 ? "disabled" : ""} title="Move down">↓</button>
              <button type="button" data-ad-act="dup" title="Duplicate">⧉</button>
              <button type="button" data-ad-act="del" class="del" title="Remove">×</button>
            </div>
          </div>
          <label>Detector model<select data-ad-field="model">${buildModelOpts(p.model || "")}</select></label>
          <div class="cm-grid2">
            <label><span class="cm-row-val">Denoise <span data-ad-val="denoise">${Number(p.denoise ?? 0.4).toFixed(2)}</span></span><input type="range" data-ad-field="denoise" min="0.05" max="1" step="0.05" value="${Number(p.denoise ?? 0.4)}"></label>
            <label><span class="cm-row-val">Confidence <span data-ad-val="bboxThreshold">${Number(p.bboxThreshold ?? 0.5).toFixed(2)}</span></span><input type="range" data-ad-field="bboxThreshold" min="0.05" max="0.95" step="0.05" value="${Number(p.bboxThreshold ?? 0.5)}"></label>
          </div>
          <div class="cm-grid2">
            <label>Guide size<input type="number" data-ad-field="guideSize" min="64" max="4096" step="32" value="${Number(p.guideSize ?? 512)}"></label>
            <label>Max size<input type="number" data-ad-field="maxSize" min="256" max="4096" step="32" value="${Number(p.maxSize ?? 1024)}"></label>
          </div>
          <div class="cm-ad-prompt-row">
            <label><span>Pass prompt <span class="dim" style="font-size:10px">${isAdetailerTagSyncEnabled() && tools?.resolveAdetailerBodyTarget?.(p) ? `(synced: ${esc(tools.resolveAdetailerBodyTarget(p))})` : "(optional)"}</span></span><input type="text" data-ad-field="prompt" value="${esc(p.prompt || "")}" placeholder="${isAdetailerTagSyncEnabled() ? "auto-synced with main prompt tags…" : "detailed eyes, natural skin texture…"}"></label>
            <select data-ad-field="promptMode" aria-label="Pass prompt mode">
              <option value="append" ${(p.promptMode || "append") === "append" ? "selected" : ""}>Append</option>
              <option value="replace" ${p.promptMode === "replace" ? "selected" : ""}>Replace</option>
            </select>
          </div>
          <details class="cm-ad-adv">
            <summary>Advanced · SAM, mask, inpaint &amp; sampler</summary>
            <div class="cm-ad-adv-body">
              <div class="cm-ad-prompt-row">
                <label>Pass negative<input type="text" data-ad-field="negative" value="${esc(p.negative || "")}" placeholder="optional negative override"></label>
                <select data-ad-field="negativeMode" aria-label="Pass negative mode">
                  <option value="append" ${(p.negativeMode || "append") === "append" ? "selected" : ""}>Append</option>
                  <option value="replace" ${p.negativeMode === "replace" ? "selected" : ""}>Replace</option>
                </select>
              </div>
              <div class="cm-grid2">
                <label>SAM model<select data-ad-field="samModel">${buildSamOpts(p.samModel || "")}</select></label>
                <label>SAM hint<select data-ad-field="samHint">${samHints.map(h => `<option value="${esc(h)}" ${(p.samHint || "center-1") === h ? "selected" : ""}>${esc(h)}</option>`).join("")}</select></label>
              </div>
              <div class="cm-grid3">
                <label>SAM thresh<input type="number" data-ad-field="samThreshold" min="0" max="1" step="0.01" value="${Number(p.samThreshold ?? 0.93)}"></label>
                <label>SAM dilate<input type="number" data-ad-field="samDilation" min="-128" max="128" step="1" value="${Number(p.samDilation ?? 0)}"></label>
                <label>SAM expand<input type="number" data-ad-field="samBboxExpansion" min="0" max="256" step="2" value="${Number(p.samBboxExpansion ?? 0)}"></label>
              </div>
              <div class="cm-grid3">
                <label>Mask dilate<input type="number" data-ad-field="bboxDilation" min="-128" max="128" step="1" value="${Number(p.bboxDilation ?? 10)}"></label>
                <label>Feather<input type="number" data-ad-field="feather" min="0" max="100" step="1" value="${Number(p.feather ?? 5)}"></label>
                <label>Crop factor<input type="number" data-ad-field="bboxCropFactor" min="1" max="10" step="0.1" value="${Number(p.bboxCropFactor ?? 3.0)}"></label>
              </div>
              <div class="cm-grid3">
                <label>Steps (0=main)<input type="number" data-ad-field="steps" min="0" max="150" step="1" value="${Number(p.steps ?? 0)}"></label>
                <label>CFG (0=main)<input type="number" data-ad-field="cfg" min="0" max="30" step="0.5" value="${Number(p.cfg ?? 0)}"></label>
                <label>Cycle<input type="number" data-ad-field="cycle" min="1" max="10" step="1" value="${Number(p.cycle ?? 1)}"></label>
              </div>
              <div class="cm-grid2">
                <label>Sampler override<select data-ad-field="sampler"><option value="">Same as main</option>${lists.samplers.map(s => `<option value="${esc(s)}" ${p.sampler === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
                <label>Scheduler override<select data-ad-field="scheduler"><option value="">Same as main</option>${lists.schedulers.map(s => `<option value="${esc(s)}" ${p.scheduler === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
              </div>
              <div class="cm-grid3">
                <label>Drop size<input type="number" data-ad-field="dropSize" min="1" max="1024" step="1" value="${Number(p.dropSize ?? 10)}"></label>
                <label>Sort order<select data-ad-field="sortOrder">${sortOrders.map(s => `<option value="${esc(s)}" ${(p.sortOrder || "area") === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></label>
                <label>Max detect<input type="number" data-ad-field="maxDetections" min="0" max="50" step="1" value="${Number(p.maxDetections ?? 0)}"></label>
              </div>
              <div class="cm-dock-checks">
                <label class="cm-check" style="font-size:11px"><input type="checkbox" data-ad-field="guideSizeFor" ${p.guideSizeFor !== false ? "checked" : ""}>Guide size for bbox</label>
                <label class="cm-check" style="font-size:11px"><input type="checkbox" data-ad-field="noiseMask" ${p.noiseMask !== false ? "checked" : ""}>Noise mask</label>
                <label class="cm-check" style="font-size:11px"><input type="checkbox" data-ad-field="forceInpaint" ${p.forceInpaint !== false ? "checked" : ""}>Force inpaint</label>
              </div>
            </div>
          </details>
        </div>`;
    }).join("");
  }

  async function rescanAdetailerModels() {
    const btn = $("cm-ad-rescan");
    const countsEl = $("cm-ad-inv-counts");
    if (btn) { btn.disabled = true; btn.textContent = "Scanning…"; }
    if (countsEl) countsEl.textContent = "Scanning…";
    try {
      const res = await helper("/comfy/adetailer/scan");
      if (lastDisc) {
        lastDisc.adetailerModels = {
          bbox: res.bbox || [],
          segm: res.segm || [],
          sams: res.sams || [],
          other: res.other || [],
          all: res.all || [],
          installedPacks: res.installedPacks || [],
        };
      }
      if (lastStatus) {
        lastStatus.ultralyticsDetectors = res.all || [];
        lastStatus.ultralyticsBbox = res.bbox || [];
        lastStatus.ultralyticsSegm = res.segm || [];
        lastStatus.samModels = res.sams || [];
        lastStatus.adetailerOther = res.other || [];
        if (res.detailerNodes) lastStatus.detailerNodes = res.detailerNodes;
      }
      renderAdetailerInventory();
      renderAdetailerPasses();
      const inv = $("cm-ad-inv");
      if (inv) inv.open = true;
    } catch (e) {
      if (countsEl) countsEl.textContent = "Scan failed";
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Rescan"; }
    }
  }

  function renderLoraStack() {
    const box = $("cm-lora-list");
    syncToolBadges();
    if (!box) return;
    if (settings.loras.length && $("cm-lora-sec")) $("cm-lora-sec").open = true;
    if (!settings.loras.length) {
      box.innerHTML = `<div class="dim" style="font-size:12px">No LoRAs active. Pick one above to stack it.</div>`;
      return;
    }
    const f = Fams();
    const ckMeta = activeCkptMeta();
    box.innerHTML = settings.loras.map((l, i) => {
      const lm = f ? f.resolveModelMeta("loras", l.name, modelMetaMap()) : null;
      const compat = f ? f.checkLoraCompatibility(ckMeta, lm) : null;
      const famTag = lm && lm.family !== "other" ? `<span class="dim mono" style="font-size:10.5px;flex:none">${esc(f.getFamily(lm.family).short)}</span>` : "";
      const warnHtml = compat ? `<div class="cm-lora-compat ${compat.level === "warn" ? "is-warn" : ""}">${esc(compat.message)}</div>` : "";
      return `
      <div class="cm-lora-row" data-li="${i}">
        <div class="row" style="flex-wrap:nowrap">
          <input type="checkbox" data-lora-en="${i}" ${l.enabled !== false ? "checked" : ""} aria-label="Enable LoRA">
          <span class="mono grow" style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(l.name)}">${esc(l.name)}</span>
          ${famTag}
          <button type="button" class="quiet danger" data-lora-del="${i}" style="padding:2px 6px">×</button>
        </div>
        ${warnHtml}
        <div class="cm-grid2" style="gap:6px">
          <label style="font-size:11px">Model <span class="mono">${Number(l.strengthModel ?? 0.8).toFixed(2)}</span><input type="range" min="-2" max="2" step="0.05" value="${l.strengthModel ?? 0.8}" data-lora-sm="${i}"></label>
          <label style="font-size:11px">CLIP <span class="mono">${Number(l.strengthClip ?? 0.8).toFixed(2)}</span><input type="range" min="-2" max="2" step="0.05" value="${l.strengthClip ?? 0.8}" data-lora-sc="${i}"></label>
        </div>
      </div>`;
    }).join("");
    renderTriggerChips();
  }

  function collectActiveTriggers() {
    const inv = window.SLMultitaskerSources?.getInventory?.()?.items || [];
    if (!inv.length) return [];
    const byRel = new Map(), byBase = new Map();
    for (const x of inv) {
      if (!Array.isArray(x.triggerWords) || !x.triggerWords.length) continue;
      if (x.relPath) byRel.set(String(x.relPath).toLowerCase(), x);
      if (x.name) byBase.set(String(x.name).toLowerCase(), x);
    }
    const lookup = name => {
      const s = String(name || "").toLowerCase();
      if (!s) return null;
      return byRel.get(s) || byBase.get(s.split(/[\\/]/).pop()) || null;
    };
    const seen = new Set(), out = [];
    const addFrom = (label, item) => {
      if (!item?.triggerWords?.length) return;
      for (const raw of item.triggerWords) {
        const t = String(raw || "").trim();
        const k = t.toLowerCase();
        if (!t || seen.has(k)) continue;
        seen.add(k);
        out.push({ text: t, source: label });
      }
    };
    if (settings.mode === "animate") {
      addFrom("Style", lookup(videoStyle()));
      return out.slice(0, 20);
    }
    addFrom("Checkpoint", lookup(settings.checkpoint));
    for (const l of settings.loras || []) {
      if (l.enabled === false) continue;
      addFrom(String(l.name || "LoRA").split(/[\\/]/).pop().replace(/\.[^.]+$/, ""), lookup(l.name));
    }
    return out.slice(0, 20);
  }
  function renderTriggerChips() {
    const bar = $("cm-trig-bar");
    if (!bar) return;
    const list = collectActiveTriggers();
    if (!list.length) { bar.hidden = true; bar.innerHTML = ""; return; }
    const promptVal = $("cm-prompt")?.value || settings.prompt || "";
    const hasFn = window.SLMultitaskerQoL?.hasPromptTrigger;
    bar.hidden = false;
    bar.innerHTML = `<span class="cm-trig-lbl">Triggers</span>` + list.map(t => {
      const on = hasFn ? hasFn(promptVal, t.text) : promptVal.toLowerCase().includes(t.text.toLowerCase());
      return `<button type="button" class="cm-trig-chip${on ? " on" : ""}" data-trig-toggle="${esc(t.text)}" aria-pressed="${on}" title="From ${esc(t.source)} — click to ${on ? "remove" : "add"}">${esc(t.text)}</button>`;
    }).join("");
  }

  function updatePromptTokenCounter() {
    const el = $("cm-prompt-tokens");
    const ta = $("cm-prompt");
    if (!el || !ta) return;
    const est = window.SLMultitaskerComfyTools?.estimateClipTokens
      ? window.SLMultitaskerComfyTools.estimateClipTokens(ta.value)
      : { tokens: 0, chunks: 1, chunkLimit: 75, overChunk: false };
    el.textContent = est.chunks > 1 ? `${est.tokens} tok · ${est.chunks} chunks` : `${est.tokens} / ${est.chunkLimit}`;
    el.classList.toggle("is-warn", est.overChunk);
  }

  function renderQueuePanel() {
    const box = $("cm-queue-body");
    if (!box) return;
    const qr = lastStatus?.queueItems?.running || [];
    const qp = lastStatus?.queueItems?.pending || [];
    if (!lastStatus?.reachable) {
      box.innerHTML = `<div class="dim" style="font-size:12px">Start ComfyUI to run jobs and inspect the live queue.</div>`;
      return;
    }
    if (!qr.length && !qp.length) {
      box.innerHTML = `<div class="dim" style="font-size:12px">Queue is idle.</div>`;
      return;
    }
    box.innerHTML = [
      ...qr.map(it => `<div class="row cm-q-item"><span class="mono grow">#${it.number} · Running</span><button type="button" class="quiet danger" data-q-int="1">Stop</button></div>`),
      ...qp.map(it => `<div class="row cm-q-item"><span class="mono grow">#${it.number} · Queued</span><button type="button" class="quiet" data-q-del="${esc(it.promptId)}">Cancel</button></div>`),
    ].join("");
  }

  function setSyncStateUI(custom) {
    mirrorCustomDirty = Boolean(custom);
    const el = $("cm-mirror-sync-state");
    if (!el) return;
    el.textContent = custom ? "Custom wiring · Re-sync" : "Live sync";
    el.classList.toggle("is-custom", Boolean(custom));
  }

  function buildPreviewWorkflowForMirror() {
    const mode = mirrorBaseMode();
    if (mode === "music") {
      const tools = window.SLMultitaskerComfyTools;
      if (!tools?.compileMusicWorkflow) throw new Error("Music workflow builder is still loading.");
      const lists = mergedLists();
      const model = settings.musicModel || $("cm-music-model")?.value || lists.checkpoints.find(c => /ace[_-]?step/i.test(c)) || "";
      if (!model) {
        const err = new Error("No ACE-Step 1.5 music checkpoint is selected yet.");
        err.actionLabel = lists.checkpoints.length ? "Pick first checkpoint" : "Find music model";
        err.action = lists.checkpoints.length
          ? () => { settings.musicModel = lists.checkpoints[0]; saveSettings(); syncForm(); }
          : () => { window.SLMultitaskerModels?.show("models"); };
        throw err;
      }
      const built = tools.compileMusicWorkflow({
        model,
        tags: (settings.prompt || "").trim() || "synthwave, analog bass, 120 bpm",
        lyrics: settings.musicLyrics || "",
        duration: Number(settings.musicDuration) || 30,
        bpm: Number(settings.musicBpm) || 120,
        steps: Number(settings.musicSteps) || 8,
        cfg: Number(settings.musicCfg) ?? 1.0,
        seed: settings.musicSeed,
        format: settings.musicFormat || "mp3",
        installedNodes: lastStatus?.installedNodes || lastVideoCaps?.installedNodes || {},
      });
      return { workflow: built.graph, baseMode: "music" };
    }

    if (mode === "animate") {
      const aMod = Anim();
      if (!aMod?.buildAnimateWorkflow) throw new Error("Animate workflow builder is still loading.");
      const eng = effectiveAnimEngine();
      if (eng === "canvas") {
        const err = new Error("Instant Browser Motion renders directly in the browser without ComfyUI nodes. Switch to an AI video engine (like LTX-Video or Wan) to see its live ComfyUI node blocks.");
        err.actionLabel = "Switch to LTX-Video";
        err.action = () => {
          settings.animEngine = "ltxv";
          saveSettings();
          syncForm();
        };
        throw err;
      }
      const task = settings.animTask === "t2v" ? "t2v" : "i2v";
      const assets = lastVideoCaps?.localAssets || {};
      const ready = readyModel();
      const pool = getEngineVideoModels(eng, task, assets);
      const pickedModel = pool.includes(settings.animModel) ? settings.animModel : (pool[0] || "");
      const modelName = ready?.name || pickedModel;
      const modelInCkpt = Boolean((assets.checkpoints || []).includes(modelName) && !(assets.allDiffusion || []).includes(modelName));
      const plan = currentVideoPlan();
      const built = aMod.buildAnimateWorkflow({
        task,
        engine: eng,
        imageName: animSource.name || "start_frame.png",
        prompt: settings.prompt || animSource.prompt || "",
        negative: settings.negative || "",
        files: lastVideoCaps?.videoFiles,
        style: videoStyle(),
        modelName,
        modelInCheckpoints: modelInCkpt,
        checkpoint: settings.animCkpt || (assets.checkpoints || [])[0] || settings.checkpoint || "",
        vaeName: settings.animVae || "",
        textEncoder: settings.animClip || "",
        clipVision: settings.animClipVision || "",
        width: plan?.width || Number(settings.animWidth) || 640,
        height: plan?.height || Number(settings.animHeight) || 384,
        frames: plan?.framesPerSegment || Number(settings.animFrames) || 41,
        fps: plan?.fps || Number(settings.animFps) || 16,
        outputFormat: settings.animFormat || "mp4",
        saveVideoFormats: lastVideoCaps?.saveVideoFormats || [],
        loaderLists: lastVideoCaps?.loaderLists || null,
        modelMeta: lookupAnyModelMeta(modelName),
        steps: Number(settings.animSteps) || 20,
        cfg: Number(settings.animCfg) || 3.0,
        motionStrength: Number(settings.animStrength) || 0.85,
        sampler: settings.sampler || "euler",
        scheduler: settings.scheduler || "normal",
        seed: settings.animSeed,
        useTiledVae: Boolean(plan?.useTiledVae),
        cacheMode: settings.animCacheMode || "none",
        seedvr2: { enabled: Boolean(settings.animSeedVR2), blockSwap: settings.upscaleBlockSwap !== false ? 16 : 0 },
        installedNodes: lastVideoCaps?.installedNodes || lastStatus?.installedNodes || {},
      });
      return { workflow: built.workflow, baseMode: "animate" };
    }

    const lists = mergedLists();
    if (!settings.checkpoint && !lists.checkpoints.length) {
      const err = new Error("No image checkpoint is loaded yet. Download or point ComfyUI to a model folder to view its node blocks.");
      err.actionLabel = "Find models";
      err.action = () => { window.SLMultitaskerModels?.show("models"); };
      throw err;
    }
    const prevMode = settings.mode;
    settings.mode = "simple";
    try {
      const uploadedPreview = {
        ...(settings.img2imgEnabled ? { img2img: "init_canvas.png", hasMask: Boolean(inpaintPad?.hasMask()) } : {}),
        ...(settings.controlNetEnabled && (settings.controlNetModel || $("cm-cn-model")?.value) ? { controlNet: "control_ref.png" } : {}),
        ...(editRefDataUrl ? { editRef: editRefFileName || "edit_ref.png" } : {}),
      };
      const { workflow } = buildWorkflowFromUI(undefined, undefined, uploadedPreview, { plain: false });
      return { workflow, baseMode: "simple" };
    } finally {
      settings.mode = prevMode;
    }
  }

  function workflowSignaturesDiffer(a, b) {
    const sig = wf => Object.values(wf || {})
      .filter(n => n && n.class_type)
      .map(n => `${n.class_type}:${Number(n.mode || 0)}:${Object.entries(n.inputs || {}).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${k}=${v[1]}`).sort().join(",")}`)
      .sort()
      .join("|");
    return sig(a) !== sig(b);
  }

  function syncMirrorFromForm({ fit = false, force = false } = {}) {
    if (!graphEditor || mirrorSyncLock || !isMirrorVisible()) return;
    if (mirrorCustomDirty && !force) return;
    if (force) setSyncStateUI(false);
    const emptyEl = $("cm-mirror-empty");
    const emptyTitle = $("cm-mirror-empty-title");
    const emptyText = $("cm-mirror-empty-text");
    const emptyBtn = $("cm-mirror-init-btn");
    try {
      const { workflow, baseMode } = buildPreviewWorkflowForMirror();
      if (emptyEl) emptyEl.hidden = true;
      mirrorEmptyAction = null;
      const curNodes = graphEditor.getWorkflow();
      const hasLoaded = Object.keys(curNodes || {}).length > 0;
      const savedLayout = settings.mirrorLayouts?.[baseMode];
      graphEditor.loadWorkflow(workflow, { preservePositions: !fit && hasLoaded, fit: fit || (!hasLoaded && !savedLayout) });
      if (!hasLoaded && savedLayout) graphEditor.applyLayoutSnapshot(savedLayout);
      if ($("cm-json-text")) $("cm-json-text").value = JSON.stringify(workflow, null, 2);
      setSyncStateUI(false);
    } catch (err) {
      if (emptyEl) emptyEl.hidden = false;
      if (emptyTitle) emptyTitle.textContent = mirrorBaseMode() === "animate" ? "Video graph unavailable" : mirrorBaseMode() === "music" ? "Music graph unavailable" : "Checkpoint needed";
      if (emptyText) emptyText.textContent = err?.message || "Pick a model in the form to inspect its live ComfyUI node blocks.";
      mirrorEmptyAction = typeof err?.action === "function" ? err.action : () => {
        const lists = mergedLists();
        if (lists.checkpoints.length) {
          settings.checkpoint = lists.checkpoints[0];
          saveSettings(); syncForm();
        } else {
          setMirrorMode(false);
        }
      };
      if (emptyBtn) emptyBtn.textContent = err?.actionLabel || (mergedLists().checkpoints.length ? "Pick first available model" : "Return to Form");
    }
  }

  function setMirrorMode(on, { fit = true } = {}) {
    settings.mirrorMode = Boolean(on);
    if (!on && settings.mode === "graph") settings.mode = "simple";
    mirrorSyncLock = true;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
    mirrorSyncLock = false;
    syncForm({ skipMirrorSync: !on });
    if (on) {
      syncMirrorFromForm({ fit, force: !mirrorCustomDirty });
      renderMirrorPeek(lastPreviewItem);
    }
  }

  function syncForm(opts = {}) {
    if (!$("cm-prompt")) return;
    const preserveFocus = Boolean(opts.preserveFocus);
    const setVal = (id, v) => {
      const el = $(id);
      if (!el || (preserveFocus && document.activeElement === el)) return;
      el.value = v;
    };
    const setChk = (id, v) => {
      const el = $(id);
      if (el) el.checked = Boolean(v);
    };
    setVal("cm-prompt", settings.prompt || "");
    setVal("cm-negative", settings.negative || "");
    refreshTagMirrors();
    setVal("cm-width", settings.width || 1024);
    setVal("cm-height", settings.height || 1024);
    setVal("cm-steps", settings.steps || 24);
    setVal("cm-cfg", settings.cfg || 7);
    syncTuneBadge();
    syncClipSkipControlState(modelMetaMap(), Fams());
    setVal("cm-batch", settings.batchSize || 1);
    setVal("cm-denoise", settings.denoise ?? 0.72);
    if ($("cm-denoise-val")) $("cm-denoise-val").textContent = Number(settings.denoise ?? 0.72).toFixed(2);
    setVal("cm-mask-grow", settings.maskGrow ?? 6);
    setVal("cm-seed", settings.seed ?? "");
    setChk("cm-fix-hands", settings.fixHands);
    setVal("cm-engine", ["turbo", "all", "classic"].includes(settings.engine) ? settings.engine : "fast");
    setVal("cm-final-size", settings.finalSize || "same");
    setChk("cm-i2i-enable", settings.img2imgEnabled);
    setChk("cm-cn-enable", settings.controlNetEnabled);
    setVal("cm-cn-str", settings.controlNetStrength ?? 0.8);
    setVal("cm-cn-start", settings.controlNetStart ?? 0);
    setVal("cm-cn-end", settings.controlNetEnd ?? 1);
    setChk("cm-up-enable", settings.upscaleEnabled);
    setVal("cm-up-mode", settings.upscaleMode || "model");
    setVal("cm-up-scale", String(settings.upscaleScale ?? 0));
    setVal("cm-up-method", settings.upscaleMethod || "lanczos");
    setVal("cm-up-denoise", settings.upscaleDenoise ?? 0.40);
    if ($("cm-up-denoise-val")) $("cm-up-denoise-val").textContent = Number(settings.upscaleDenoise ?? 0.40).toFixed(2);
    setVal("cm-up-steps", settings.upscaleSteps ?? 0);
    setChk("cm-up-save-base", settings.upscaleSaveBase);
    setChk("cm-ad-enable", settings.adetailerEnabled);
    setChk("cm-ad-sync-tags", isAdetailerTagSyncEnabled());
    setVal("cm-ad-order", settings.adetailerOrder || "after_upscale");
    setVal("cm-cache-mode", settings.cacheMode || "none");
    setChk("cm-fast-vae", Boolean(settings.fastVae));
    setChk("cm-up-blockswap", settings.upscaleBlockSwap !== false);
    setChk("cm-unload-llm", settings.unloadLlmFirst);
    setChk("cm-autostart", settings.autoStartComfy);
    syncToolBadges();
    renderUpSizeInfo();
    renderStepCacheHint();
    updatePromptTokenCounter();

    const mirrorOn = isMirrorVisible();
    const viewEl = $("view-images");
    if (viewEl) viewEl.classList.toggle("is-mirror", mirrorOn);
    if ($("cm-mirror-toggle")) $("cm-mirror-toggle").setAttribute("aria-pressed", String(mirrorOn));
    const activeTabMode = mirrorOn ? mirrorBaseMode() : settings.mode;
    document.querySelectorAll("#cm-mode button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === activeTabMode)));
    $("cm-simple-fields").hidden = settings.mode !== "simple" || mirrorOn;
    if ($("cm-animate-fields")) $("cm-animate-fields").hidden = settings.mode !== "animate" || mirrorOn;
    if ($("cm-music-fields")) $("cm-music-fields").hidden = settings.mode !== "music" || mirrorOn;
    $("cm-graph-wrap").hidden = !mirrorOn;
    $("cm-json-fields").hidden = settings.mode !== "json" || mirrorOn;

    if ($("cm-prompt")) {
      $("cm-prompt").placeholder = settings.mode === "animate"
        ? (settings.animTask === "t2v"
          ? "Describe your 2–30s video scene & motion… (use | or new lines for multi-scene beats)"
          : "Describe motion & camera action (e.g., hair gently blowing in breeze, camera slowly orbits)…")
        : settings.mode === "music"
          ? "Describe style tags, genre, instruments, mood (e.g. synthwave, analog bass, female vocals, 120 bpm)…"
          : "Describe the image… (type tags for autocomplete, Ctrl+Enter to generate)";
    }
    setVal("cm-anim-engine", settings.animEngine || "canvas");
    setVal("cm-anim-cam-preset", settings.animCamPreset || "zoom-in");
    setVal("cm-anim-cam-fps", settings.animCamFps ?? 24);
    setVal("cm-anim-cam-int", settings.animCamInt ?? 0.55);
    if ($("cm-anim-cam-int-val")) $("cm-anim-cam-int-val").textContent = Number(settings.animCamInt ?? 0.55).toFixed(2);
    setVal("cm-anim-width", settings.animWidth || 640);
    setVal("cm-anim-height", settings.animHeight || 384);
    setVal("cm-anim-fps", settings.animFps || 16);
    setVal("cm-anim-fmt", settings.animFormat || "mp4");
    setVal("cm-anim-steps", settings.animSteps || 20);
    setVal("cm-anim-cfg", settings.animCfg ?? 3.0);
    setVal("cm-anim-str", settings.animStrength ?? 0.85);
    if ($("cm-anim-str-val")) $("cm-anim-str-val").textContent = Number(settings.animStrength ?? 0.85).toFixed(2);
    setVal("cm-anim-cache", settings.animCacheMode || "none");
    setChk("cm-anim-tiled-vae", settings.animTiledVae !== false);
    setChk("cm-anim-seedvr2", settings.animSeedVR2);
    setVal("cm-anim-seed", settings.animSeed ?? "");
    if ($("cm-music-model") && settings.musicModel) setVal("cm-music-model", settings.musicModel);
    setVal("cm-music-lyrics", settings.musicLyrics || "");
    setVal("cm-music-dur", settings.musicDuration || 30);
    setVal("cm-music-bpm", settings.musicBpm || 120);
    setVal("cm-music-fmt", settings.musicFormat || "mp3");
    setVal("cm-music-steps", settings.musicSteps || 8);
    setVal("cm-music-cfg", settings.musicCfg ?? 1.0);
    setVal("cm-music-seed", settings.musicSeed ?? "");
    syncAnimateFrameUI();
    if (settings.mode === "animate") {
      if (!lastVideoCaps) refreshVideoCapabilities();
      else { renderAnimateHwBanner(); populateAnimateSelectors(); }
    } else if ($("cm-gen")) {
      $("cm-gen").textContent = settings.mode === "music" ? "Generate Audio" : "Generate";
    }
    if ($("cm-mirror-gen")) {
      $("cm-mirror-gen").textContent = settings.mode === "music" ? "Queue Music" : settings.mode === "animate" ? "Queue Video" : "Queue Prompt";
    }
    if (mirrorOn && !opts.skipMirrorSync) {
      syncMirrorFromForm();
    }
    renderPresets();
    renderLoraStack();
    if (!preserveFocus) renderGallery();
  }

  function renderPresets() {
    const sel = $("cm-preset-select");
    if (!sel) return;
    sel.innerHTML = `<option value="">Custom workflow…</option>` +
      presets.map(p => `<option value="${esc(p.id)}" ${settings.activePresetId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  }

  const ALBUMS_KEY = "sl_multitasker_albums_v1";
  const GAL_PRESETS_KEY = "sl_multitasker_gal_presets_v1";
  const loadAlbums = () => {
    try {
      const r = JSON.parse(localStorage.getItem(ALBUMS_KEY) || "null");
      if (r && Array.isArray(r.albums) && r.map && typeof r.map === "object") return r;
    } catch {}
    return { albums: [], map: {} };
  };
  const saveAlbums = () => { try { localStorage.setItem(ALBUMS_KEY, JSON.stringify(albumState)); } catch {} };
  const loadGalPresets = () => {
    try { const r = JSON.parse(localStorage.getItem(GAL_PRESETS_KEY) || "[]"); return Array.isArray(r) ? r : []; } catch { return []; }
  };
  const saveGalPresets = () => { try { localStorage.setItem(GAL_PRESETS_KEY, JSON.stringify(galPresets)); } catch {} };
  const albumState = loadAlbums();
  let galPresets = loadGalPresets();
  let galSelectMode = false;
  const galSelected = new Set();
  let cmpShowUnchanged = false;
  const itemKey = im => String(im?.filename || im?.localClipId || "");

  const galFilter = { query: "", favoritesOnly: false, family: "all", orientation: "all", sort: "newest", albumId: "all" };
  // Compare slots hold the images themselves: positions shift whenever a new image arrives.
  let cmpA = null, cmpB = null;
  let lastPromptBeforeEnhance = "";

  function refreshGalleryFamilyOptions() {
    const sel = $("cm-gal-family"); if (!sel) return;
    const fams = [...new Set(gallery.map(im => im.family).filter(Boolean))];
    const cur = galFilter.family;
    sel.innerHTML = `<option value="all">All models</option>` + fams.map(f => `<option value="${esc(f)}" ${cur === f ? "selected" : ""}>${esc(Fams()?.getFamily?.(f)?.label || f)}</option>`).join("");
  }
  function renderAlbumAndPresetUI() {
    const albSel = $("cm-gal-album");
    if (albSel) {
      albSel.innerHTML = `<option value="all">All albums</option>` + albumState.albums.map(a => `<option value="${esc(a.id)}" ${galFilter.albumId === a.id ? "selected" : ""}>${esc(a.name)}</option>`).join("");
    }
    const moveSel = $("cm-bulk-album-sel");
    if (moveSel) {
      moveSel.innerHTML = `<option value="">Add to album…</option>` + albumState.albums.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("") + `<option value="__new__">+ New album…</option>`;
    }
    const pBar = $("cm-gal-presets");
    if (pBar) {
      pBar.hidden = !galPresets.length;
      pBar.innerHTML = galPresets.map(p => `<span class="cm-gp-chip"><button type="button" data-gp-apply="${esc(p.id)}">${esc(p.name)}</button><button type="button" class="cm-gp-x" data-gp-del="${esc(p.id)}" aria-label="Remove preset">×</button></span>`).join("");
    }
    const bulk = $("cm-gal-bulk");
    if (bulk) {
      bulk.hidden = !galSelectMode;
      const cnt = $("cm-bulk-cnt");
      if (cnt) cnt.textContent = `${galSelected.size} selected`;
    }
    const selBtn = $("cm-gal-select-btn");
    if (selBtn) selBtn.setAttribute("aria-pressed", String(galSelectMode));
  }

  const filteredGallery = () => window.SLMultitaskerQoL?.filterGallery
    ? window.SLMultitaskerQoL.filterGallery(gallery, { ...galFilter, albumMap: albumState.map })
    : gallery.map((item, idx) => ({ item, idx }));

  function renderGallery() {
    const grid = $("cm-gallery");
    if (!grid) return;
    refreshGalleryFamilyOptions();
    renderAlbumAndPresetUI();
    const list = filteredGallery();
    const cntEl = $("cm-gal-count");
    if (cntEl) cntEl.textContent = gallery.length ? (list.length === gallery.length ? `${gallery.length}` : `${list.length}/${gallery.length}`) : "";
    if (!lastPreviewItem && gallery.length) renderPreviewMedia(gallery[0]);
    if (!gallery.length) {
      const ico = window.SLMultitaskerQoL?.emptyStateSvg?.("images") || "";
      grid.innerHTML = `<div class="sl-empty">${ico}<strong>No images generated yet</strong><p>Pick a checkpoint, describe your scene, and click Generate — or drag a PNG here to inspect its metadata.</p></div>`;
      return;
    }
    if (!list.length) {
      grid.innerHTML = `<div class="sl-empty"><strong>No images match your filters</strong><p>Try clearing the search query or switching albums/favorites.</p><button type="button" id="cm-gal-reset">Clear filters</button></div>`;
      $("cm-gal-reset")?.addEventListener("click", () => {
        galFilter.query = ""; galFilter.favoritesOnly = false; galFilter.family = "all"; galFilter.orientation = "all"; galFilter.albumId = "all";
        if ($("cm-gal-q")) $("cm-gal-q").value = "";
        if ($("cm-gal-fav-btn")) $("cm-gal-fav-btn").setAttribute("aria-pressed", "false");
        if ($("cm-gal-family")) $("cm-gal-family").value = "all";
        if ($("cm-gal-orient")) $("cm-gal-orient").value = "all";
        if ($("cm-gal-album")) $("cm-gal-album").value = "all";
        renderGallery();
      });
      return;
    }
    grid.innerHTML = list.map(({ item: im, idx }) => {
      const famLbl = im.family ? (Fams()?.getFamily?.(im.family)?.label || im.family) : "";
      const cmpTag = im === cmpA ? "A" : im === cmpB ? "B" : "";
      const isVid = isVideoItem(im);
      const isAud = isAudioItem(im);
      const src = mediaSrc(im);
      const k = itemKey(im);
      const isSel = galSelectMode && galSelected.has(k);
      const albNames = (albumState.map[k] || []).map(id => albumState.albums.find(a => a.id === id)?.name).filter(Boolean);
      const mediaHtml = isAud
        ? `<div class="cm-audio-card" data-zoom="${idx}"><div class="cm-audio-badge">${esc(im.bpm ? `${im.bpm} BPM` : "Audio")}${im.durationSec ? ` · ${im.durationSec}s` : ""}</div><audio controls preload="metadata" src="${esc(src)}"></audio></div>`
        : isVid
          ? `<video ${src ? `src="${esc(src)}"` : ""} data-clip-id="${esc(im.localClipId || "")}" data-hover-play="1" loop muted playsinline preload="metadata" data-zoom="${idx}"></video>`
          : `<img src="${esc(src)}" alt="${esc(im.prompt || "Generated image")}" loading="lazy" data-zoom="${idx}">`;
      const durMeta = isAud
        ? `${im.durationSec ? `${im.durationSec}s` : "Audio"}${im.bpm ? ` · ${im.bpm} BPM` : ""} · seed ${esc(im.seed ?? "–")}`
        : isAnimatedItem(im)
          ? `${im.durationSec ? `${im.durationSec}s` : (im.frames ? `${im.frames}f` : "anim")}${im.fps ? ` · ${im.fps}fps` : ""}`
          : `seed ${esc(im.seed ?? "–")}`;
      const sizeStr = isAud ? "Audio" : `${im.width || "?"}×${im.height || "?"}`;
      return `
        <figure class="cm-card${isSel ? " is-selected" : ""}${galSelectMode ? " is-selecting" : ""}" data-idx="${idx}" data-item-key="${esc(k)}">
          ${galSelectMode ? `<button type="button" class="cm-card-sel" data-sel="${esc(k)}" aria-pressed="${isSel}" aria-label="Select item">${isSel ? "✓" : ""}</button>` : ""}
          <button type="button" class="cm-card-fav${im.favorite ? " on" : ""}" data-fav="${idx}" title="${im.favorite ? "Remove favorite" : "Favorite media"}" aria-label="Favorite">${im.favorite ? "★" : "☆"}</button>
          ${!isVid && !isAud ? `<button type="button" class="cm-card-cmp${cmpTag ? " on" : ""}" data-cmp="${idx}" title="Pick for A/B compare">${cmpTag || "A/B"}</button>` : ""}
          ${mediaHtml}
          <figcaption>
            <div class="cm-cap">${esc((im.prompt || "").slice(0, 90) || im.filename)}</div>
            <div class="cm-meta">${sizeStr} · ${durMeta}${famLbl ? ` · ${esc(famLbl)}` : ""}${albNames.length ? ` · ${esc(albNames.join(", "))}` : ""}</div>
            <div class="row">
              ${isUnsaved(im) ? `<button type="button" class="cm-save-btn" data-save="${idx}" title="${esc(SAVE_TITLE)}">Save</button>` : ""}
              <button type="button" class="quiet" data-dl="${idx}">Download</button>
              ${!isVid && !isAud ? `<button type="button" class="quiet" data-rerun="${idx}" title="Queue again with a new random seed">Re-run</button>` : ""}
              ${!isAud ? `<button type="button" class="quiet" data-anim="${idx}">${isVid ? "Extend" : "Animate"}</button>` : ""}
              ${!isVid && !isAud ? `<button type="button" class="quiet" data-i2i="${idx}">Img2img</button>` : ""}
              ${!isVid && im.seed != null ? `<button type="button" class="quiet" data-seed="${idx}">Seed</button>` : ""}
              <button type="button" class="quiet" data-copy="${idx}">${isAud ? "Tags" : "Prompt"}</button>
              ${!isVid && !isAud ? `<button type="button" class="quiet" data-portrait="${idx}">Portrait</button>` : ""}
            </div>
          </figcaption>
        </figure>`;
    }).join("");
    list.forEach(({ item: im }) => {
      if (im.localClipId && !localClipUrls.has(im.localClipId)) {
        ensureClipUrl(im).then(url => {
          if (!url) return;
          grid.querySelectorAll(`video[data-clip-id="${CSS.escape(im.localClipId)}"]`).forEach(v => { v.src = url; });
        });
      }
    });
    grid.querySelectorAll("video[data-hover-play]").forEach(v => {
      v.addEventListener("pointerenter", () => { try { v.play().catch(() => {}); } catch {} });
      v.addEventListener("pointerleave", () => { try { v.pause(); } catch {} });
    });
  }

  async function reuseGalleryItemSettings(im, toastMsg = "Restored generation settings") {
    if (!im) return;
    if (im.prompt != null && im.prompt !== "") settings.prompt = im.prompt;
    if (im.negative != null && im.negative !== "") settings.negative = im.negative;
    if (im.model && mergedLists().checkpoints.includes(im.model)) settings.checkpoint = im.model;
    if (im.baseWidth && im.baseHeight) { settings.width = im.baseWidth; settings.height = im.baseHeight; }
    else if (im.width && im.height && !im.upscaleScale) { settings.width = im.width; settings.height = im.height; }
    if (im.steps) settings.steps = im.steps;
    if (im.cfg) settings.cfg = im.cfg;
    if (im.sampler) settings.sampler = im.sampler;
    if (im.scheduler) settings.scheduler = im.scheduler;
    if (im.seed != null && im.seed !== "") settings.seed = im.seed;
    if (im.clipSkip) settings.clipSkip = im.clipSkip;
    if (im.vae && (im.vae === "default" || mergedLists().vaes?.includes(im.vae))) settings.vae = im.vae;
    if (Array.isArray(im.loras)) settings.loras = im.loras.map(l => ({ ...l }));
    if (im.turbo || im.upscaleMode === "Turbo") {
      settings.engine = "turbo";
      if (!canMakeLarge(im)) settings.finalSize = "4k";
    } else if (settings.engine === "turbo") {
      settings.engine = "fast";
      if (settings.finalSize === "4k") settings.finalSize = "same";
    }
    settings.mode = "simple";
    saveSettings();
    syncForm();
    if (toastMsg) toast(toastMsg);
  }

  async function sendGalleryItemToInpaint(im) {
    if (!im || !inpaintPad) return;
    try {
      await inpaintPad.loadFromUrl(viewUrl(im), im.filename || "init.png");
      settings.mode = "simple";
      settings.img2imgEnabled = true;
      saveSettings();
      syncForm();
      if ($("cm-i2i-details")) {
        $("cm-i2i-details").open = true;
        $("cm-i2i-details").scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      toast("Loaded into img2img / inpaint canvas");
    } catch (err) {
      toast(err.message || "Could not load image into Inpaint canvas");
    }
  }

  async function renderPreviewMedia(im) {
    const prev = $("cm-preview");
    if (!prev || !im) return;
    lastPreviewItem = im;
    const isVid = isVideoItem(im);
    const isAud = isAudioItem(im);
    const url = await ensureClipUrl(im);
    const mediaTag = isAud
      ? `<div class="cm-audio-preview"><div class="cm-audio-title">${esc((im.prompt || im.filename || "Generated audio").slice(0, 120))}</div><audio controls autoplay src="${esc(url)}"></audio></div>`
      : isVid
        ? `<video controls autoplay loop muted playsinline src="${esc(url)}"></video>`
        : `<img id="cm-prev-live-img" src="${esc(url)}" alt="${esc(im.prompt || "Generated media")}">`;
    const formatMeta = (w, h) => isAud
      ? [
          im.durationSec ? `${im.durationSec}s` : "Audio",
          im.bpm ? `${im.bpm} BPM` : "",
          im.seed != null && im.seed !== "" ? `seed ${im.seed}` : "",
        ].filter(Boolean).join(" · ")
      : [
          `${w || "?"}×${h || "?"}${im.upscaleScale && im.upscaleScale > 1 ? ` (${im.upscaleScale}×)` : ""}`,
          im.adetailerCount ? `${im.adetailerCount} AD` : "",
          im.frames ? `${im.frames} frames` : (im.durationSec ? `${im.durationSec}s` : ""),
          im.fps ? `${im.fps} fps` : "",
          im.seed != null && im.seed !== "" ? `seed ${im.seed}` : "",
        ].filter(Boolean).join(" · ");
    prev.innerHTML = `
      ${mediaTag}
      <div class="cm-prev-actions">
        <span id="cm-prev-meta" class="cm-prev-meta">${esc(formatMeta(im.width, im.height))}</span>
        <div class="cm-prev-btns">
          ${isUnsaved(im) ? `<button type="button" id="cm-prev-save-btn" class="cm-save-btn" title="${esc(SAVE_TITLE)}">Save</button>` : ""}
          ${!isVid && !isAud ? `<button type="button" id="cm-prev-reuse-btn" title="Restore prompt, model, size, and seed">Reuse</button>` : ""}
          ${!isVid && !isAud ? `<button type="button" id="cm-prev-i2i-btn" title="Load into Img2Img / Inpaint canvas">Inpaint</button>` : ""}
          ${!im.turbo && canMakeLarge(im) ? `<button type="button" id="cm-prev-up-btn" title="Enable upscale and re-run with this exact seed">Upscale</button>` : ""}
          ${canMakeLarge(im) ? `<button type="button" id="cm-prev-4k-btn" title="Add detail and enlarge this image to 4K with Turbo">Make 4K</button>` : ""}
          ${!isAnimatedItem(im) && !isAud ? `<button type="button" id="cm-prev-anim-btn">Animate</button>` : ""}
          ${!isAnimatedItem(im) && !isAud ? `<button type="button" id="cm-prev-3d-btn" title="Turn this image into a 3D model">Make 3D</button>` : ""}
          <button type="button" id="cm-prev-dl-btn">Download</button>
          ${!isAud ? `<button type="button" id="cm-prev-zoom-btn">Expand</button>` : ""}
        </div>
      </div>`;
    // Truthfully sync actual decoded pixel size when ComfyUI finishes writing an upscaled image
    if (!isVid && !isAud) {
      const imgEl = $("cm-prev-live-img");
      const metaEl = $("cm-prev-meta");
      imgEl?.addEventListener("load", () => {
        if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0 && (im.width !== imgEl.naturalWidth || im.height !== imgEl.naturalHeight)) {
          if (!im.baseWidth && im.width) { im.baseWidth = im.width; im.baseHeight = im.height; }
          im.width = imgEl.naturalWidth;
          im.height = imgEl.naturalHeight;
          saveGallery();
          if (metaEl) metaEl.textContent = formatMeta(im.width, im.height);
        }
      }, { once: true });
    }
    prev.querySelector("img, video, audio")?.addEventListener("error", e => {
      if (isUnsaved(im)) showMissingMedia(e.target, im, $("cm-prev-save-btn"));
    }, { once: true });
    $("cm-prev-save-btn")?.addEventListener("click", e => saveFromButton(im, e.currentTarget));
    $("cm-prev-reuse-btn")?.addEventListener("click", () => reuseGalleryItemSettings(im));
    $("cm-prev-i2i-btn")?.addEventListener("click", () => sendGalleryItemToInpaint(im));
    $("cm-prev-up-btn")?.addEventListener("click", () => {
      reuseGalleryItemSettings(im, "");
      settings.upscaleEnabled = true;
      if (!settings.upscaleModel && mergedLists().upscaleModels.length) settings.upscaleModel = mergedLists().upscaleModels[0];
      saveSettings(); syncForm();
      $("cm-up-details") && ($("cm-up-details").open = true);
      $("cm-gen")?.click();
    });
    $("cm-prev-4k-btn")?.addEventListener("click", () => makeLargeFromButton(im));
    $("cm-prev-3d-btn")?.addEventListener("click", () => window.SLMultitasker3D?.usePicture(url, window.SLMultitasker3D.pictureName(im)));
    $("cm-prev-anim-btn")?.addEventListener("click", () => loadGalleryItemIntoAnimate(im));
    $("cm-prev-dl-btn")?.addEventListener("click", () => downloadImage(im).catch(err => toast(err.message)));
    $("cm-prev-zoom-btn")?.addEventListener("click", () => openLightbox(im));
    renderMirrorPeek(im);
  }

  async function renderMirrorPeek(im) {
    const peek = $("cm-mirror-peek");
    const mediaBox = $("cm-mirror-peek-media");
    const metaEl = $("cm-mirror-peek-meta");
    const saveBtn = $("cm-mirror-peek-save");
    const openBtn = $("cm-mirror-peek-open");
    if (!peek || !mediaBox) return;
    if (!im) { peek.hidden = true; return; }
    const isVid = isVideoItem(im);
    const isAud = isAudioItem(im);
    const url = await ensureClipUrl(im);
    if (!url) { peek.hidden = true; return; }
    peek.hidden = false;
    mediaBox.innerHTML = isAud
      ? `<audio controls preload="metadata" src="${esc(url)}"></audio>`
      : isVid
        ? `<video muted loop playsinline autoplay src="${esc(url)}"></video>`
        : `<img src="${esc(url)}" alt="${esc(im.prompt || "Latest result")}">`;
    if (metaEl) {
      metaEl.textContent = isAud
        ? [im.durationSec ? `${im.durationSec}s` : "Audio", im.bpm ? `${im.bpm} BPM` : ""].filter(Boolean).join(" · ")
        : `${im.width || "?"}×${im.height || "?"}${im.seed != null && im.seed !== "" ? ` · ${im.seed}` : ""}`;
    }
    if (saveBtn) {
      saveBtn.hidden = !isUnsaved(im);
      saveBtn.onclick = () => saveFromButton(im, saveBtn);
    }
    if (openBtn) {
      openBtn.onclick = () => {
        if (!isAud) openLightbox(im);
        else setMirrorMode(false);
      };
    }
  }

  const canMakeLarge = im => !isAnimatedItem(im) && !isAudioItem(im) && !((im.width || 0) * (im.height || 0) > 6.5e6);

  // Redraws an image of any model at 4K: Turbo adds detail and keeps the picture as it is.
  async function makeLarge(im, onStatus) {
    if (generatingJob) throw new Error("An image is already generating. Click Stop first.");
    lastStatus = await ensureComfyReady(onStatus);
    const st = turboState();
    if (st.missing.length) throw new Error("4K needs a one-time download. Set Engine to Turbo to get it.");
    if (st.needsRestart) throw new Error("Restart ComfyUI once to turn on Turbo.");
    const checkpoint = pickFinisher(im.model);
    if (!checkpoint) throw new Error("4K needs an SDXL-type model, like Illustrious, NoobAI or Pony.");
    const pic = new Image();
    pic.src = viewUrl(im);
    await pic.decode().catch(() => { throw new Error(GONE_TEXT); });
    const { naturalWidth: width, naturalHeight: height } = pic;
    const built = window.SLMultitaskerComfyTools.compileStudioWorkflow({
      checkpoint,
      family: ckptFamily(checkpoint),
      turboLora: st.lora,
      handDetector: settings.fixHands ? handDetector() : "",
      prompt: im.prompt || "",
      seed: im.seed,
      clipSkip: settings.clipSkip,
      loras: im.model === checkpoint && checkpoint === settings.checkpoint ? settings.loras : [],
      img2img: { enabled: true, imageName: `${im.subfolder ? `${im.subfolder}/` : ""}${im.filename} [${im.type || "output"}]`, width, height },
      denoise: TURBO_KEEP,
      finalSize: "4k",
    });
    if (built.width * built.height <= width * height) throw new Error("This image is already that large.");
    const out = await runImageJob({
      workflowOverride: built.graph,
      paramsOverride: { prompt: im.prompt, checkpoint, width: built.width, height: built.height, seed: built.seed },
      pipelineKey: `simple:${checkpoint}::default`,
      skipGalleryAppend: true,
      onStatus,
    });
    const item = {
      ...im,
      filename: out.filename, subfolder: out.subfolder, type: out.type,
      baseWidth: im.baseWidth || width, baseHeight: im.baseHeight || height,
      width: built.width, height: built.height,
      upscaleScale: Number((built.width / width).toFixed(1)), upscaleMode: "Turbo",
      favorite: false, at: Date.now(),
    };
    gallery = [item, ...gallery].slice(0, 60);
    saveGallery();
    renderGallery();
    return item;
  }

  async function makeLargeFromButton(im) {
    const st = $("cm-job-status");
    try {
      const big = await makeLarge(im, msg => { st.textContent = msg; });
      await renderPreviewMedia(big);
      st.textContent = `Done · ${big.width}×${big.height}`;
    } catch (err) {
      st.textContent = err.message;
      toast(err.message);
    }
  }

  async function loadGalleryItemIntoAnimate(im) {
    if (!im) return;
    try {
      const prevCtx = buildComfyPipelineCtx();
      const url = await ensureClipUrl(im);
      const isVid = isVideoItem(im);
      if (isVid && Anim()?.captureLastFrameDataUrl) {
        const frameUrl = await Anim().captureLastFrameDataUrl(url, true);
        await setAnimateStartImageFromUrl(frameUrl, (im.filename || "clip").replace(/\.[^.]+$/, "") + "-end.png", im.prompt || "");
      } else {
        await setAnimateStartImageFromUrl(url, im.filename || "frame.png", im.prompt || "");
      }
      settings.mode = "animate";
      settings.animTask = "i2v";
      if (!settings.prompt?.trim() && im.prompt) settings.prompt = im.prompt;
      saveSettings();
      syncForm();
      maybeUnloadPipelineTransition(prevCtx, buildComfyPipelineCtx());
      toast(isVid ? "Captured last frame into From Image (I2V)" : "Loaded start image into Animate / Video");
    } catch (err) {
      toast(err.message || "Could not load media into Animate / Video");
    }
  }

  function updateCompareView() {
    const imgA = $("cm-cmp-img-a"), imgB = $("cm-cmp-img-b"), cap = $("cm-cmp-cap");
    const a = cmpA, b = cmpB;
    if (imgA && a) imgA.src = viewUrl(a);
    if (imgB && b) imgB.src = viewUrl(b);
    const pct = Number($("cm-cmp-range")?.value ?? 50);
    if ($("cm-cmp-top-wrap")) $("cm-cmp-top-wrap").style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    if ($("cm-cmp-line")) $("cm-cmp-line").style.left = pct + "%";
    if ($("cm-cmp-knob")) $("cm-cmp-knob").style.left = pct + "%";
    if (cap) cap.textContent = `A: ${a ? (a.prompt || a.filename).slice(0, 48) : "–"}  |  B: ${b ? (b.prompt || b.filename).slice(0, 48) : "–"}`;
    const diffBox = $("cm-cmp-diff");
    if (diffBox && window.SLMultitaskerQoL?.diffGenerationParams) {
      const df = window.SLMultitaskerQoL.diffGenerationParams(a, b);
      const rows = df.params.filter(p => cmpShowUnchanged || p.changed);
      const tableHtml = rows.length
        ? `<div class="cm-diff-grid">${rows.map(p => `<div class="cm-diff-row${p.changed ? " is-chg" : ""}"><span class="cm-diff-k">${esc(p.label)}</span><span class="cm-diff-a mono">${esc(p.a)}</span><span class="cm-diff-arr" aria-hidden="true">→</span><span class="cm-diff-b mono">${esc(p.b)}</span></div>`).join("")}</div>`
        : `<div class="dim" style="font-size:12px">All core parameters match.</div>`;
      const tagsHtml = (df.tagsAdded.length || df.tagsRemoved.length)
        ? `<div class="cm-diff-tags">${df.tagsAdded.map(t => `<span class="cm-tag-add">+ ${esc(t)}</span>`).join("")}${df.tagsRemoved.map(t => `<span class="cm-tag-rem">− ${esc(t)}</span>`).join("")}</div>`
        : "";
      diffBox.innerHTML = `<div class="row" style="margin-bottom:6px"><strong class="grow" style="font-size:12px">Differences (A → B)</strong><label class="cm-check" style="font-size:11.5px"><input id="cm-cmp-show-all" type="checkbox" ${cmpShowUnchanged ? "checked" : ""}>Show unchanged</label></div>${tableHtml}${tagsHtml}`;
      $("cm-cmp-show-all")?.addEventListener("change", e => { cmpShowUnchanged = e.target.checked; updateCompareView(); });
    }
  }

  function openCompare() {
    const stills = gallery.filter(im => !isVideoItem(im));
    if (stills.length < 2) { toast("Generate at least 2 images to compare."); return; }
    if (!stills.includes(cmpA)) cmpA = stills.find(im => im !== cmpB);
    if (!stills.includes(cmpB) || cmpB === cmpA) cmpB = stills.find(im => im !== cmpA);
    const opts = gallery.map((im, i) => isVideoItem(im) ? "" : `<option value="${i}">#${i + 1} · ${esc((im.prompt || im.filename || "").slice(0, 44))} (${im.width || "?"}×${im.height || "?"})</option>`).join("");
    if ($("cm-cmp-a")) { $("cm-cmp-a").innerHTML = opts; $("cm-cmp-a").value = String(gallery.indexOf(cmpA)); }
    if ($("cm-cmp-b")) { $("cm-cmp-b").innerHTML = opts; $("cm-cmp-b").value = String(gallery.indexOf(cmpB)); }
    if ($("cm-cmp-range")) $("cm-cmp-range").value = "50";
    updateCompareView();
    $("cm-compare-box")?.showModal();
  }

  function exportWorkflowBundle() {
    let wf = null;
    try { wf = buildWorkflowFromUI().workflow; } catch {}
    const bundle = window.SLMultitaskerQoL?.buildWorkflowBundle
      ? window.SLMultitaskerQoL.buildWorkflowBundle({ settings, presets, workflow: wf })
      : { format: "sl-multitasker-workflow", version: 1, settings, presets, workflow: wf };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
    a.download = "sl-multitasker-workflow.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast("Exported ComfyUI workflow bundle");
  }

  function importWorkflowBundle(data) {
    const res = window.SLMultitaskerQoL?.validateWorkflowBundle
      ? window.SLMultitaskerQoL.validateWorkflowBundle(data)
      : { ok: false, error: "QoL module not loaded." };
    if (!res.ok) { toast(res.error || "Invalid workflow file."); return; }
    if (res.kind === "bundle") {
      if (res.settings) settings = { ...settings, ...res.settings };
      if (res.presets?.length) {
        for (const p of res.presets) {
          if (!presets.some(x => x.name === p.name && x.json === p.json)) {
            presets.push({ id: "wf_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: p.name.slice(0, 60), json: p.json });
          }
        }
        savePresets();
      }
      if (res.workflow && $("cm-json-text")) $("cm-json-text").value = JSON.stringify(res.workflow, null, 2);
      saveSettings(); syncForm();
      toast("Imported workflow bundle");
    } else if (res.workflow) {
      if ($("cm-json-text")) $("cm-json-text").value = JSON.stringify(res.workflow, null, 2);
      settings.mode = "json"; saveSettings(); syncForm();
      toast("Imported ComfyUI API workflow JSON");
    }
  }

  // A thinking model would spend the whole reply budget on its thoughts and return nothing.
  function noThinking(messages) {
    const t = window.SLMultitasker?.applyThinkingMode?.(messages, "off");
    return t ? { messages: t.messages || messages, ...(t.extraBody || {}) } : { messages };
  }

  async function enhancePromptWithLLM() {
    const ta = $("cm-prompt"); if (!ta) return;
    const raw = ta.value.trim();
    if (!raw) { toast("Type a short image idea first."); return; }
    const model = window.SLMultitaskerModels?.getActiveModel?.();
    if (!model) { toast("Load a local LLM at the top first to enhance prompts."); return; }
    const btn = $("cm-enhance-btn");
    const meta = activeCkptMeta?.() || { family: "sdxl" };
    const video = settings.mode === "animate" && readyModel();
    const fam = video ? { video: true, label: video.name, promptTip: video.tip }
      : Fams()?.getFamily?.(meta.family) || { label: "SDXL", promptStyle: "mixed" };
    const messages = window.SLMultitaskerQoL?.buildPromptEnhanceMessages
      ? window.SLMultitaskerQoL.buildPromptEnhanceMessages(raw, fam)
      : [{ role: "system", content: `Refine this image prompt for ${fam.label}. Return only the refined prompt.` }, { role: "user", content: raw }];
    lastPromptBeforeEnhance = ta.value;
    btn.disabled = true; btn.textContent = "Enhancing…";
    try {
      const url = window.SLMultitaskerModels.apiUrl("/v1/chat/completions");
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, ...noThinking(messages), temperature: 0.65, max_tokens: 320 }),
      });
      const d = await resp.json();
      if (!resp.ok) throw new Error(d.error?.message || `HTTP ${resp.status}`);
      const next = String(d.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?(<\/think>|$)/gi, "").trim().replace(/^["'`]+|["'`]+$/g, "");
      if (!next) throw new Error("Model returned an empty prompt.");
      ta.value = next;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      if ($("cm-enhance-undo")) $("cm-enhance-undo").hidden = false;
      toast(`Prompt enhanced for ${fam.label}`);
    } catch (err) {
      toast("Enhance failed: " + err.message);
    } finally {
      btn.disabled = false; btn.textContent = "Enhance prompt";
    }
  }

  async function handleDroppedImage(file, asInit = false) {
    if (!file) return;
    if (asInit || !/\.png$/i.test(file.name)) {
      const url = URL.createObjectURL(file);
      try {
        await inpaintPad?.loadFromUrl(url, file.name);
        settings.mode = "simple"; settings.img2imgEnabled = true; saveSettings(); syncForm();
        if ($("cm-i2i-details")) $("cm-i2i-details").open = true;
        toast(`Loaded ${file.name} into img2img`);
      } catch (err) { toast(err.message); }
      finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
      return;
    }
    const inp = $("cm-png-file");
    if (inp) {
      const dt = new DataTransfer(); dt.items.add(file); inp.files = dt.files;
      inp.dispatchEvent(new Event("change"));
    }
  }

  async function waitForComfyBoot(onStatus, maxMs = 360000) {
    const port = lastDisc?.port || lastStatus?.port || 8188;
    const deadline = Date.now() + maxMs;
    let notStartingStreak = 0;
    let i = 0;
    bootState = { active: true, port, pct: 8, cue: `waiting for port ${port}…`, startedAt: bootState?.startedAt || Date.now() };
    renderStatusBar();
    try {
      while (Date.now() < deadline) {
        const delayMs = i < 12 ? 300 : i < 40 ? 500 : 750;
        await new Promise(r => setTimeout(r, delayMs));
        let st = null;
        try { st = await helper("/comfy/status?lite=1"); } catch {}
        if (st) lastStatus = st;
        if (st?.reachable) {
          // One full handshake now that the HTTP server is up
          let full = st;
          try { full = await helper("/comfy/status"); } catch {}
          if (full) { lastStatus = full; lastStatusAt = Date.now(); }
          bootState = null;
          renderStatusBar();
          return full || st;
        }
        if (st?.exited || st?.lastError) {
          throw new Error(st.lastError || `ComfyUI exited early (code ${st.exitCode ?? "?"}). Open Startup Log for details.`);
        }
        if (st && !st.starting) {
          notStartingStreak++;
          if (notStartingStreak >= 8) {
            throw new Error("ComfyUI stopped booting before the server became reachable. Check Startup Log for details.");
          }
        } else {
          notStartingStreak = 0;
        }
        const pct = 8 + Math.min(8, Math.floor(i / 4));
        const rawCue = stripAnsi(String(st?.logCue || "")).trim();
        const cue = rawCue && !/^---/.test(rawCue)
          ? `${rawCue.slice(0, 64)}${rawCue.length > 64 ? "…" : ""}`
          : `waiting for port ${port}…`;
        bootState = { ...bootState, active: true, port, pct, cue };
        renderStatusBar();
        onStatus?.(`Starting ComfyUI — ${cue}`, pct);
        i++;
      }
      throw new Error(`Timed out waiting for ComfyUI on port ${port} after ${Math.round(maxMs / 60000)}m. If it is still loading, click Rescan PC or open Startup Log.`);
    } finally {
      bootState = null;
      renderStatusBar();
    }
  }

  // `start` starts ComfyUI even without Auto-start, for a click in another tab that needs it.
  async function ensureComfyReady(onStatus, start = false) {
    if (lastStatus?.reachable && (Date.now() - lastStatusAt) < 10000) return lastStatus;
    let st = null;
    try { st = await helper("/comfy/status"); if (st?.reachable) lastStatusAt = Date.now(); } catch {}
    if (st?.reachable) return st;
    if (!lastDisc) await refreshDiscovery(false);
    if (st?.starting) {
      const port = lastDisc?.port || st.port || 8188;
      onStatus?.(`Waiting for ComfyUI startup on port ${port}…`, 8);
      if (!start) toggleLogDrawer(true);
      st = await waitForComfyBoot(onStatus, 360000);
      lastStatus = st;
      renderStatusBar();
      populateSelectors();
      return st;
    }
    if (lastDisc?.installed && (start || settings.autoStartComfy || lastDisc.autoStartComfy)) {
      const port = lastDisc?.port || 8188;
      onStatus?.(`Starting ComfyUI on port ${port}…`, 8);
      if (!start) toggleLogDrawer(true);
      const startRes = await helper("/comfy/start", { waitSecs: 2, launcherId: lastDisc?.launcherId || "" });
      st = startRes.started || startRes.alreadyRunning ? await helper("/comfy/status").catch(() => null) : null;
      if (!st?.reachable) st = await waitForComfyBoot(onStatus, 360000);
      if (st?.reachable) {
        lastStatus = st;
        renderStatusBar();
        populateSelectors();
        return st;
      }
    }
    throw new Error(lastDisc?.installed
      ? "ComfyUI is installed but not running. Click Start ComfyUI (or enable Auto-start)."
      : "ComfyUI was not found. Start it on 127.0.0.1:8188 or click Rescan PC.");
  }

  function buildWorkflowFromUI(overridePrompt, overrideSize, uploaded = {}, paramOverrides = null) {
    const ov = paramOverrides && typeof paramOverrides === "object" ? paramOverrides : {};
    const plain = ov.plain === true;    // only the picture itself, whatever else is switched on in Images
    const promptText = overridePrompt != null ? overridePrompt : settings.prompt;
    const width = overrideSize?.width || Number(ov.width || settings.width) || 1024;
    const height = overrideSize?.height || Number(ov.height || settings.height) || 1024;
    const seed = ov.seed != null && Number.isFinite(Number(ov.seed)) && Number(ov.seed) >= 0
      ? Math.floor(Number(ov.seed))
      : settings.seed !== "" && Number.isFinite(Number(settings.seed)) && Number(settings.seed) >= 0
        ? Math.floor(Number(settings.seed))
        : Math.floor(Math.random() * 2147483647);
    const lists = mergedLists();
    const metaMap = modelMetaMap();
    const f = Fams();
    const ckpt = ov.checkpoint || settings.checkpoint || lists.checkpoints[0] || "";
    const ckptMeta = f && ckpt ? f.resolveModelMeta("checkpoints", ckpt, metaMap) : null;
    const ckptFamily = ckptMeta?.family || "other";
    const isUnet = Boolean(lists.unetOnlySet?.has(String(ckpt).toLowerCase()));
    const tePick = f?.pickMatchingTextEncoder ? f.pickMatchingTextEncoder(ckptFamily, lists.textEncoders || [], settings.textEncoder || "") : { primary: settings.textEncoder || "", secondary: "" };
    const teRejected = Boolean(f?.isTextEncoderIncompatible?.(ckptFamily, settings.textEncoder));
    const effectiveTe = settings.textEncoder && settings.textEncoder !== "builtin" && !teRejected
      ? settings.textEncoder
      : ((f?.getPipelineProfile?.(ckptFamily)?.requiresExternalClip || isUnet) ? tePick.primary : "");
    const effectiveTe2 = effectiveTe && tePick.primary === effectiveTe ? (tePick.secondary || "") : "";
    let effectiveVae = settings.vae || "default";
    if (settings.fastVae) {
      const tiny = resolveTinyVae(ckptFamily, lists.vaes || []);
      if (tiny) effectiveVae = tiny;
    }
    if (effectiveVae === "default" && (f?.getPipelineProfile?.(ckptFamily)?.requiresExternalVae || isUnet)) {
      effectiveVae = f?.pickMatchingVae?.(ckptFamily, lists.vaes || [], metaMap) || "default";
    }
    const baseLoras = Array.isArray(settings.loras) ? settings.loras.map(l => ({ ...l })) : [];
    if (ov.lora_weight != null && Number.isFinite(Number(ov.lora_weight))) {
      const target = baseLoras.find(l => l.enabled !== false) || baseLoras[0];
      if (target) {
        const w = Math.max(-2, Math.min(2, Number(ov.lora_weight)));
        target.strengthModel = w;
        target.strengthClip = w;
        target.strength = w;
        target.enabled = true;
      }
    }
    const params = {
      prompt: promptText,
      negative: ov.negative ?? settings.negative,
      checkpoint: ckpt,
      family: ckptFamily,
      modelSource: isUnet ? "unet" : "checkpoint",
      vae: effectiveVae,
      textEncoder: effectiveTe,
      textEncoderSecondary: effectiveTe2,
      availableClipTypes: lastStatus?.clipTypes || null,
      fastEngine: settings.engine !== "classic" && lastStatus?.fastEngine ? (settings.engine === "all" ? "all" : "fast") : false,
      // An X/Y plot over these settings needs an engine that uses them.
      turboLora: settings.engine === "turbo" && turboState().ready && !["steps", "cfg", "sampler", "scheduler"].some(k => ov[k] != null) ? turboState().lora : "",
      handDetector: settings.fixHands && !plain ? handDetector() : "",
      finalSize: plain ? "same" : wantsTurboPass() ? "draft" : settings.finalSize || "same",
      clipSkip: Number(settings.clipSkip) || 1,
      cacheMode: settings.cacheMode || "none",
      installedNodes: lastStatus?.installedNodes || lastVideoCaps?.installedNodes || {},
      batchSize: ov.batchSize != null ? Number(ov.batchSize) || 1 : (Number(settings.batchSize) || 1),
      loras: baseLoras,
      width, height,
      steps: ov.steps != null && Number.isFinite(Number(ov.steps)) ? Math.max(1, Math.round(Number(ov.steps))) : (Number(settings.steps) || 24),
      cfg: ov.cfg != null && Number.isFinite(Number(ov.cfg)) ? Math.max(0.5, Number(ov.cfg)) : (Number(settings.cfg) || 7),
      sampler: ov.sampler || settings.sampler || "euler",
      scheduler: ov.scheduler || settings.scheduler || "normal",
      denoise: ov.denoise != null && Number.isFinite(Number(ov.denoise)) ? Math.max(0.05, Math.min(1, Number(ov.denoise))) : (Number(settings.denoise) || 0.72),
      seed,
      editRef: uploaded.editRef ? { imageName: uploaded.editRef } : null,
      img2img: uploaded.img2img ? { enabled: true, imageName: uploaded.img2img, ...uploaded.initSize, hasMask: Boolean(uploaded.hasMask), maskGrow: Number(settings.maskGrow) || 6 } : null,
      controlNet: (settings.controlNetEnabled && (settings.controlNetModel || $("cm-cn-model")?.value) && uploaded.controlNet)
        ? { enabled: true, model: settings.controlNetModel || $("cm-cn-model")?.value, imageName: uploaded.controlNet, strength: Number(settings.controlNetStrength) || 0.8, startPercent: Number(settings.controlNetStart) || 0, endPercent: Number(settings.controlNetEnd) || 1 }
        : null,
      upscale: (() => {
        const upMode = settings.upscaleMode || $("cm-up-mode")?.value || "model";
        const upModel = settings.upscaleModel || $("cm-up-model")?.value || "";
        if (plain || !settings.upscaleEnabled) return null;
        if (upMode !== "latent" && upMode !== "seedvr2" && !upModel) return null;
        return {
          enabled: true,
          mode: upMode,
          model: upModel,
          blockSwap: settings.upscaleBlockSwap !== false,
          scale: Number(settings.upscaleScale) || 0,
          method: settings.upscaleMethod || $("cm-up-method")?.value || "lanczos",
          denoise: Number(settings.upscaleDenoise) || 0.40,
          steps: Number(settings.upscaleSteps) || 0,
          saveBase: Boolean(settings.upscaleSaveBase),
        };
      })(),
      adetailer: (!plain && settings.adetailerEnabled && Array.isArray(settings.adetailerPasses) && settings.adetailerPasses.some(p => p && p.enabled !== false && p.model))
        ? {
            enabled: true,
            order: settings.adetailerOrder || "after_upscale",
            passes: settings.adetailerPasses.map(p => ({ ...p })),
          }
        : null,
    };
    if (!plain && settings.mode === "graph" && graphEditor) {
      return { workflow: graphEditor.getWorkflow(), params };
    }
    if (!plain && settings.mode === "json") {
      const raw = $("cm-json-text")?.value || presets.find(p => p.id === settings.activePresetId)?.json || "";
      return { workflow: applyWorkflowPlaceholders(raw, params), params };
    }
    if (window.SLMultitaskerComfyTools?.compileStudioWorkflow) {
      const compiled = window.SLMultitaskerComfyTools.compileStudioWorkflow(params);
      return {
        workflow: compiled.graph,
        params: {
          ...params, seed: compiled.seed, width: compiled.width, height: compiled.height, canvasWidth: width, canvasHeight: height,
          ...(compiled.turbo ? { turbo: true, upscale: null, steps: null, cfg: null, sampler: "", scheduler: "", negative: "" } : {}),
        },
      };
    }
    return { workflow: buildSimpleWorkflow(params), params };
  }

  async function uploadDataUrl(dataUrl, prefix) {
    const res = await helper("/comfy/upload", {
      dataUrl,
      filename: `${prefix}_${Date.now()}.png`,
      overwrite: true,
    });
    return res.name;
  }

  async function stopImageJob() {
    generatingJob = false;
    if (canvasAbort) canvasAbort.abort();
    try { await helper("/comfy/interrupt", {}); toast("Stopping job…"); } catch {}
  }

  async function runImageJob(opts = {}) {
    if (generatingJob) throw new Error("An image is already generating. Click Stop first.");
    const onStatus = opts.onStatus || (() => {});
    const job = {};          // Stop clears generatingJob, and a later job replaces it
    const checkStopped = () => { if (generatingJob !== job) throw new Error("Cancelled."); };
    generatingJob = job;
    activePromptId = "";
    jobStart = Date.now();
    const progBar = $("cm-prog-bar");
    const mirrorProg = $("cm-mirror-prog");
    let jobPct = 4;
    let stageLabel = "Preparing workflow…";
    let stageEta = null;
    let genPhase = "prep";
    let genPhaseStart = 0;
    let lastLiveProg = null;
    let lastExecNode = "";
    const executedNodeSet = new Set();
    const estSteps = Math.max(1, Number(settings.steps) || 24);
    const estBatch = Math.max(1, Number(settings.batchSize) || 1);
    const estTotalSec = Math.max(8, estSteps * 0.85 * Math.sqrt(estBatch));

    const elapsedSec = () => Math.max(0, Math.floor((Date.now() - jobStart) / 1000));
    const renderStageUI = () => {
      const s = elapsedSec();
      const etaTxt = stageEta && stageEta > 0 ? ` · ~${stageEta}s left` : "";
      const summary = `${stageLabel} · ${jobPct}% · ${s}s${etaTxt}`;
      if (progBar) progBar.value = jobPct;
      const stEl = $("cm-job-status");
      if (stEl && generatingJob) stEl.textContent = summary;
      if (mirrorProg && generatingJob) {
        mirrorProg.hidden = false;
        mirrorProg.textContent = summary;
      }
      window.SLMultitaskerTasks?.set("images", {
        active: true,
        percent: jobPct,
        label: `${jobPct}%`,
        detail: summary,
      });
      if (opts.onTick) opts.onTick(s, summary);
      else onStatus(summary);
      return summary;
    };
    const setStage = (label, pct = jobPct, etaSec = null) => {
      if (label) stageLabel = label;
      if (Number.isFinite(Number(pct))) jobPct = Math.max(jobPct, Math.min(99, Math.round(Number(pct))));
      stageEta = Number.isFinite(Number(etaSec)) && Number(etaSec) > 0 ? Math.round(Number(etaSec)) : null;
      return renderStageUI();
    };
    const wrapStatus = (msg, pct) => setStage(msg, pct ?? jobPct, null);

    let finishedOk = false;
    let finishedErr = "";
    const setRunBtn = () => {
      const btn = $("cm-gen"), stop = $("cm-stop-job");
      const mBtn = $("cm-mirror-gen"), mStop = $("cm-mirror-stop");
      if (btn) btn.disabled = Boolean(generatingJob);
      if (stop) stop.hidden = !generatingJob;
      if (mBtn) mBtn.disabled = Boolean(generatingJob);
      if (mStop) mStop.hidden = !generatingJob;
      if (mirrorProg && !generatingJob) { mirrorProg.hidden = true; mirrorProg.textContent = ""; }
      if (progBar) {
        progBar.hidden = !generatingJob;
        if (!generatingJob) progBar.value = 0;
      }
    };
    setRunBtn();
    setStage("Preparing ComfyUI job…", 4);
    clearInterval(timerTick);
    timerTick = setInterval(() => {
      if (!generatingJob) return;
      if (genPhase === "render" && !lastLiveProg?.wsConnected) {
        const gs = Math.max(0, (Date.now() - genPhaseStart) / 1000);
        const est = 20 + 72 * (1 - Math.exp((-gs * 1.45) / estTotalSec));
        const pctNow = Math.max(jobPct, Math.round(est));
        jobPct = Math.min(94, pctNow);
        if (!lastLiveProg?.nodeLabel) {
          stageLabel = `Processing workflow (est. from ${estSteps} steps)`;
        }
      }
      renderStageUI();
    }, 1000);

    try {
      const hasActiveLlm = Boolean(window.SLMultitaskerModels?.getActiveModel?.() && window.SLMultitaskerModels?.isRouter?.());
      if (settings.unloadLlmFirst && hasActiveLlm) {
        setStage("Unloading local LLM from VRAM…", 6);
        await window.SLMultitaskerModels.unloadActiveModel().catch(() => {});
      } else if (hasActiveLlm && window.SLMultitaskerQoL?.guardVramAsync) {
        const proceed = await window.SLMultitaskerQoL.guardVramAsync({ target: "comfy", label: "ComfyUI generation" });
        if (!proceed) throw new Error("Cancelled.");
      }
      checkStopped();
      setStage("Checking ComfyUI connection…", 8);
      const st = await ensureComfyReady(wrapStatus);
      lastStatus = st;
      checkStopped();
      if (!settings.checkpoint && mergedLists().checkpoints.length) {
        settings.checkpoint = mergedLists().checkpoints[0];
        populateSelectors();
      }
      const uploaded = {};
      if (settings.mode === "simple" && !opts.skipAttachments) {
        if (settings.img2imgEnabled && inpaintPad?.hasImage()) {
          setStage("Uploading init/mask image to ComfyUI…", 14);
          uploaded.img2img = await uploadDataUrl(inpaintPad.exportDataUrl(), "init");
          uploaded.hasMask = inpaintPad.hasMask();
          uploaded.initSize = inpaintPad.size();
        }
        if (settings.controlNetEnabled && cnImageDataUrl) {
          setStage("Uploading ControlNet image to ComfyUI…", 16);
          uploaded.controlNet = await uploadDataUrl(cnImageDataUrl, "cnet");
        }
        if (editRefDataUrl && activeCkptMeta()?.family === "qwenimage") {
          setStage("Uploading reference image for Qwen-Image-Edit…", 16);
          uploaded.editRef = await uploadDataUrl(editRefDataUrl, "qedit");
        }
      }
      const { workflow, params } = opts.workflowOverride
        ? { workflow: opts.workflowOverride, params: opts.paramsOverride || {} }
        : buildWorkflowFromUI(opts.prompt, opts.size, uploaded, opts.paramOverrides || null);
      const targetPipelineKey = opts.pipelineKey || `simple:${params.checkpoint || settings.checkpoint || ""}:${params.textEncoder || ""}:${params.vae || "default"}`;
      const needsPendingFlush = Boolean(unloadTimer || pendingUnloadLabel);
      if (unloadTimer) { clearTimeout(unloadTimer); unloadTimer = 0; }
      pendingUnloadLabel = "";
      if (!opts.skipPipelineUnload && (needsPendingFlush || (loadedComfyPipeline && loadedComfyPipeline !== targetPipelineKey))) {
        setStage("Unloading previous ComfyUI model from VRAM…", 17);
        await helper("/comfy/free", { unload_models: true, free_memory: true }).catch(() => {});
        loadedComfyPipeline = "";
      }
      const SPEED_CACHE_CLS = new Set(["ForecastCache", "EasyCache", "TeaCache", "MagCache", "ApplyFBCacheOnModel"]);
      const MODIFIER_CLS = new Set([
        ...SPEED_CACHE_CLS,
        "FreeU", "FreeU_V2", "PerturbedAttentionGuidance", "RescaleCFG", "DifferentialDiffusion",
        "ModelSamplingDiscrete", "ModelSamplingSD3", "ModelSamplingAuraFlow", "ModelSamplingFlux",
        "ModelSamplingContinuousEDM", "ModelSamplingContinuousV", "PatchModelAddDownscale",
        "LoraLoaderModelOnly", "LoraLoader", "Tomesd", "VideoLinearCFGGuidance",
        "ImageSharpen", "ImageBlur", "CLIPSetLastLayer",
      ]);
      const PRIMARY_IN = ["model", "samples", "latent_image", "latent", "images", "image", "conditioning", "positive", "clip", "vae", "audio", "video"];
      const isLinkRef = v => Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && Number.isInteger(v[1]);
      const isModifierNode = cls => MODIFIER_CLS.has(cls) || /^(IPAdapter|LoraLoader|FreeU|ModelSampling|TeaCache|MagCache|EasyCache|ForecastCache|ApplyFBCache)/.test(String(cls || ""));
      const bypassGraphNode = (g, nid) => {
        const node = g[nid];
        if (!node || typeof node !== "object") return false;
        const ins = node.inputs && typeof node.inputs === "object" ? node.inputs : {};
        const cls = String(node.class_type || "");
        const slotMap = {};
        if (cls === "LoraLoader") {
          if (isLinkRef(ins.model) && g[ins.model[0]]) slotMap[0] = [...ins.model];
          if (isLinkRef(ins.clip) && g[ins.clip[0]]) slotMap[1] = [...ins.clip];
        } else {
          let primary = null;
          for (const k of PRIMARY_IN) {
            if (isLinkRef(ins[k]) && g[ins[k][0]]) { primary = [...ins[k]]; break; }
          }
          if (!primary) {
            const links = Object.values(ins).filter(v => isLinkRef(v) && g[v[0]]);
            if (links.length === 1) primary = [...links[0]];
          }
          if (primary) slotMap[0] = primary;
        }
        if (!Object.keys(slotMap).length) return false;
        const updates = [];
        for (const [oid, onode] of Object.entries(g)) {
          if (oid === nid || !onode?.inputs) continue;
          for (const [k, v] of Object.entries(onode.inputs)) {
            if (isLinkRef(v) && v[0] === nid) {
              if (!(v[1] in slotMap)) return false;
              updates.push([onode.inputs, k, [...slotMap[v[1]]]]);
            }
          }
        }
        for (const [obj, k, val] of updates) obj[k] = val;
        delete g[nid];
        return true;
      };
      const applyRuntimeAutoFix = (wfSrc, errInfo, tried) => {
        const msg = String(errInfo?.error || "");
        const low = msg.toLowerCase();
        const cat = String(errInfo?.errorCategory || "");
        const nid = String(errInfo?.errorNodeId || "");
        const ntype = String(errInfo?.errorNodeType || "");
        if (cat === "interrupted" || msg === "Cancelled." || /cancelled|canceled|interrupted/i.test(msg)) return null;
        if (cat === "missing_file") return null;
        const g = JSON.parse(JSON.stringify(wfSrc));
        const tryKey = (key, fn) => {
          if (tried.has(key)) return null;
          const reason = fn();
          if (!reason) return null;
          tried.add(key);
          return { workflow: g, reason, key };
        };
        // 1) Preview / Save node fallback
        if (ntype === "SLQuickPreview" || ntype === "PreviewImage") {
          const hit = tryKey(`preview:${ntype}`, () => {
            let changed = false;
            for (const node of Object.values(g)) {
              if (node?.class_type === "SLQuickPreview") { node.class_type = "PreviewImage"; changed = true; }
              else if (node?.class_type === "PreviewImage" && ntype === "PreviewImage") {
                node.class_type = "SaveImage";
                node.inputs = { ...(node.inputs || {}), filename_prefix: "SLMultitasker" };
                changed = true;
              }
            }
            return changed ? `replaced ${ntype} with fallback output node` : "";
          });
          if (hit) return hit;
        }
        // 2) TeaCache CUDA -> CPU before full bypass
        if ((ntype === "TeaCache" || /teacache/i.test(low)) && /cuda|device|memory|oom|allocation|triton/i.test(low)) {
          const hit = tryKey("teacache:cpu", () => {
            let changed = false;
            for (const node of Object.values(g)) {
              if (node?.class_type === "TeaCache" && node.inputs?.cache_device === "cuda") {
                node.inputs.cache_device = "cpu";
                changed = true;
              }
            }
            return changed ? "switched TeaCache device to CPU" : "";
          });
          if (hit) return hit;
        }
        // 3) Failing speed-cache or modifier node bypass
        if (nid && g[nid] && (SPEED_CACHE_CLS.has(g[nid].class_type) || isModifierNode(g[nid].class_type))) {
          const cls = g[nid].class_type;
          const hit = tryKey(`bypass:${nid}:${cls}`, () => bypassGraphNode(g, nid) ? `bypassed ${cls}` : "");
          if (hit) return hit;
        }
        // 4) Any active speed-cache node on cache / dtype / attention / shape / nan / oom errors
        if (["cache", "dtype", "attention", "shape", "nan", "oom"].includes(cat) || /forecastcache|easycache|teacache|magcache|fbcache|max_skip/i.test(low)) {
          const hit = tryKey("bypass:caches", () => {
            const removed = [];
            for (const [id, node] of Object.entries(g)) {
              if (SPEED_CACHE_CLS.has(node?.class_type) && bypassGraphNode(g, id)) removed.push(node.class_type);
            }
            return removed.length ? `bypassed ${[...new Set(removed)].join(", ")}` : "";
          });
          if (hit) return hit;
        }
        // 5) OOM / VAE decode recovery
        if (cat === "oom" || ntype === "VAEDecode" || /out of memory|allocation on device|not enough memory/i.test(low)) {
          const hitTiled = tryKey("oom:tiled_and_batch", () => {
            const acts = [];
            for (const node of Object.values(g)) {
              if (node?.class_type === "VAEDecode" && node.inputs) {
                node.class_type = "VAEDecodeTiled";
                node.inputs = { ...node.inputs, tile_size: 512, overlap: 64 };
                if (!acts.includes("tiled VAE decode")) acts.push("tiled VAE decode");
              }
              if (node?.inputs && Number(node.inputs.batch_size) > 1 && /Latent/i.test(node.class_type || "")) {
                node.inputs.batch_size = 1;
                if (!acts.includes("batch size 1")) acts.push("batch size 1");
              }
            }
            return acts.length ? `freed VRAM + ${acts.join(" & ")}` : "";
          });
          if (hitTiled) return hitTiled;
          const hitDown = tryKey("oom:downscale", () => {
            let changed = false;
            for (const node of Object.values(g)) {
              if (node?.inputs && /Empty.*Latent/i.test(node.class_type || "") && Number(node.inputs.width) > 512 && Number(node.inputs.height) > 512) {
                node.inputs.width = Math.max(512, Math.round((Number(node.inputs.width) * 0.75) / 64) * 64);
                node.inputs.height = Math.max(512, Math.round((Number(node.inputs.height) * 0.75) / 64) * 64);
                changed = true;
              }
            }
            return changed ? "freed VRAM + lowered resolution 25%" : "";
          });
          if (hitDown) return hitDown;
        }
        // 6) Dtype / FP8 / attention backend fallback to default dtype
        if (["dtype", "attention"].includes(cat) || /float8|fp8|bfloat16|same dtype|expected scalar type|sageattention|flash_attn|triton/i.test(low)) {
          const hit = tryKey("dtype:default", () => {
            let changed = false;
            for (const node of Object.values(g)) {
              if ((node?.class_type === "UNETLoader" || node?.class_type === "CLIPLoader") && node.inputs?.weight_dtype && node.inputs.weight_dtype !== "default") {
                node.inputs.weight_dtype = "default";
                changed = true;
              }
            }
            return changed ? "reset model dtype to default" : "";
          });
          if (hit) return hit;
        }
        // 7) NaN / Inf / probability tensor stabilization
        if (cat === "nan" || /probability tensor|contains either inf|\bnan\b/i.test(low)) {
          const hit = tryKey("nan:safe_sampler", () => {
            let changed = false;
            for (const node of Object.values(g)) {
              if (node?.inputs && /KSampler|SLRelay/i.test(node.class_type || "")) {
                if (Number(node.inputs.cfg) > 6.5) { node.inputs.cfg = 6.5; changed = true; }
                if (node.inputs.sampler_name && node.inputs.sampler_name !== "euler") { node.inputs.sampler_name = "euler"; changed = true; }
                if (node.inputs.scheduler && node.inputs.scheduler !== "normal") { node.inputs.scheduler = "normal"; changed = true; }
              }
            }
            return changed ? "switched to safe euler/normal + lower CFG" : "";
          });
          if (hit) return hit;
        }
        // 8) Shape / latent dimension alignment
        if (cat === "shape" || /sizes of tensors must match|expected size|dimension|shape/i.test(low)) {
          const hit = tryKey("shape:snap64", () => {
            let changed = false;
            for (const node of Object.values(g)) {
              if (node?.inputs && /Empty.*Latent/i.test(node.class_type || "")) {
                const nw = Math.max(64, Math.round(Number(node.inputs.width || 1024) / 64) * 64);
                const nh = Math.max(64, Math.round(Number(node.inputs.height || 1024) / 64) * 64);
                if (nw !== node.inputs.width || nh !== node.inputs.height) {
                  node.inputs.width = nw;
                  node.inputs.height = nh;
                  changed = true;
                }
              }
            }
            return changed ? "aligned latent dimensions to multiples of 64" : "";
          });
          if (hit) return hit;
        }
        // 9) Transient network / 502 / 503 / 504 retry once
        if (/502|503|504|connection reset|econnreset|socket|temporarily/i.test(low)) {
          const hit = tryKey("transient:retry", () => "retrying after transient connection hiccup");
          if (hit) return { ...hit, waitMs: 1500 };
        }
        // 10) General node crash fallback: bypass any optional modifier still in graph
        if (cat === "node_crash" || cat === "shape") {
          const hit = tryKey("bypass:optional", () => {
            for (const [id, node] of Object.entries(g)) {
              if (isModifierNode(node?.class_type) && bypassGraphNode(g, id)) return `bypassed ${node.class_type}`;
            }
            return "";
          });
          if (hit) return hit;
        }
        return null;
      };

      let activeWorkflow = workflow;
      const canAutoFix = attnConfig.autoFix !== false && !opts.noAutoFix;
      const maxAutoRetries = canAutoFix ? 2 : 0;
      const triedFixes = new Set();

      for (let autoAttempt = 0; autoAttempt <= maxAutoRetries; autoAttempt++) {
        checkStopped();
        setStage(autoAttempt > 0 ? `Resubmitting repaired workflow (retry ${autoAttempt}/${maxAutoRetries})…` : "Submitting workflow to ComfyUI queue…", 18);
        const gen = await helper("/comfy/generate", { prompt: activeWorkflow });
        if (Array.isArray(gen.autoFixes) && gen.autoFixes.length) {
          toast(`Auto-fixed: ${gen.autoFixes[0]}${gen.autoFixes.length > 1 ? ` (+${gen.autoFixes.length - 1} more)` : ""}`);
        }
        if (!gen.promptId) throw new Error("ComfyUI did not return a prompt id.");
        if (generatingJob !== job) {       // stopped while it was being sent
          await helper("/comfy/queue/delete", { delete: [gen.promptId] }).catch(() => {});
          await helper("/comfy/interrupt", {}).catch(() => {});
          checkStopped();
        }
        loadedComfyPipeline = targetPipelineKey;
        activePromptId = gen.promptId;
        genPhase = "render";
        genPhaseStart = Date.now();
        setStage("Queued in ComfyUI — waiting to start…", 20);
        refreshQueueLive();
        let useHistoryOnly = false;
        let misses = 0;
        let retryFix = null;
        const deadline = Date.now() + (opts.workflowOverride ? 90 : 45) * 60 * 1000;
        while (Date.now() < deadline && generatingJob === job) {
          // While ComfyUI reports its progress by itself, asking the helper costs almost nothing.
          await new Promise(r => setTimeout(r, lastLiveProg?.wsConnected && lastLiveProg.phase !== "queued" ? 120 : 250));
          if (generatingJob !== job) break;
          let h = null;
          try {
            if (!useHistoryOnly) {
              try {
                h = await helper(`/comfy/progress?id=${encodeURIComponent(gen.promptId)}`);
              } catch (err) {
                if (/404|not implemented|unknown/i.test(err?.message || "")) useHistoryOnly = true;
              }
            }
            if (!h) h = await helper(`/comfy/history?id=${encodeURIComponent(gen.promptId)}`);
            misses = 0;
          } catch (err) {
            // One lost answer must not throw away a picture that is still rendering.
            if (++misses >= 8) throw err;
            await new Promise(r => setTimeout(r, 500 * misses));
            continue;
          }
          if (h.error) {
            if (canAutoFix && autoAttempt < maxAutoRetries) {
              retryFix = applyRuntimeAutoFix(activeWorkflow, h, triedFixes);
              if (retryFix) break;
            }
            throw new Error(h.error);
          }
          if (!h.done) {
            lastLiveProg = h;
            const gs = Math.max(0, (Date.now() - genPhaseStart) / 1000);
            const fallbackPct = h.wsConnected
              ? jobPct
              : Math.max(jobPct, Math.min(92, Math.round(20 + 72 * (1 - Math.exp((-gs * 1.45) / estTotalSec)))));
            const fmt = formatComfyProgress({ ...h, fallbackPct }, elapsedSec());
            if (h.currentNode) {
              const curNodeId = String(h.currentNode);
              if (lastExecNode && lastExecNode !== curNodeId) executedNodeSet.add(lastExecNode);
              lastExecNode = curNodeId;
            }
            graphEditor?.setExecutionState?.({
              currentNode: String(h.currentNode || ""),
              executedNodes: [...executedNodeSet],
              step: Number(h.step || 0),
              maxSteps: Number(h.maxSteps || 0),
              pct: fmt.pct,
            });
            setStage(fmt.shortLabel, fmt.pct, fmt.etaSec);
          }
          if (h.done && h.images?.length) {
            const curMeta = activeCkptMeta?.() || {};
            const tools = window.SLMultitaskerComfyTools;
            const outInfo = tools?.computeExpectedOutputSize
              ? tools.computeExpectedOutputSize(params)
              : { baseWidth: params.width, baseHeight: params.height, width: params.width, height: params.height, scale: 1, upscaled: false, mode: "" };
            const activeAdCount = params.adetailer?.enabled && Array.isArray(params.adetailer.passes)
              ? params.adetailer.passes.filter(p => p && p.enabled !== false && p.model).length
              : 0;
            const added = h.images.map(img => ({
              ...img,
              prompt: params.prompt,
              negative: params.negative,
              seed: params.seed,
              baseWidth: params.canvasWidth || outInfo.baseWidth,
              baseHeight: params.canvasHeight || outInfo.baseHeight,
              width: outInfo.width,
              height: outInfo.height,
              upscaleScale: outInfo.upscaled ? outInfo.scale : 0,
              upscaleMode: outInfo.upscaled ? (outInfo.mode || "model") : "",
              adetailerCount: activeAdCount,
              steps: params.steps || null,
              cfg: params.cfg || null,
              sampler: params.sampler || "",
              scheduler: params.scheduler || "",
              frames: params.frames || null,
              fps: params.fps || null,
              bpm: params.bpm || null,
              durationSec: params.durationSec || null,
              model: params.checkpoint || params.modelName || settings.checkpoint || "",
              family: params.family || (opts.workflowOverride ? params.engine : "") || curMeta.family || "",
              ...(params.clipSkip ? { clipSkip: params.clipSkip } : {}),
              ...(params.vae ? { vae: params.vae } : {}),
              ...(Array.isArray(params.loras) ? { loras: params.loras.map(l => ({ ...l })) } : {}),
              turbo: Boolean(params.turbo),
              favorite: false,
              at: Date.now(),
            }));
            if (!opts.skipGalleryAppend) {
              gallery = [...added, ...gallery.filter(x => !added.some(a => a.filename === x.filename && a.subfolder === x.subfolder))].slice(0, 60);
              saveGallery();
              renderGallery();
            }
            finishedOk = true;
            opts.collect?.push(...added);
            return added[0];
          }
          if (h.done && !h.images?.length) throw new Error("Workflow finished without producing an output.");
        }
        if (retryFix && generatingJob === job) {
          activeWorkflow = retryFix.workflow;
          lastLiveProg = null;
          lastExecNode = "";
          executedNodeSet.clear();
          setStage(`Auto-fixing: ${retryFix.reason} (retry ${autoAttempt + 1}/${maxAutoRetries})…`, 18);
          toast(`Auto-fixing: ${retryFix.reason}`);
          await helper("/comfy/free", { unload_models: true, free_memory: true }).catch(() => {});
          await new Promise(r => setTimeout(r, retryFix.waitMs || 350));
          continue;
        }
        checkStopped();
        throw new Error("Timed out waiting for ComfyUI.");
      }
    } catch (err) {
      finishedErr = err?.message || "Generation failed.";
      throw err;
    } finally {
      if (generatingJob === job) generatingJob = false;
      graphEditor?.clearExecutionState?.();
      if (!generatingJob) {
        activePromptId = "";
        clearInterval(timerTick);
        setRunBtn();
      }
      refreshQueueLive();
      // ComfyUI sometimes keeps the finished prompt in /queue for ~300-700ms after /history completes
      setTimeout(() => { if (!generatingJob) refreshQueueLive(); }, 900);
      if (finishedOk) {
        window.SLMultitaskerTasks?.set("images", { active: false, done: true, percent: 100, label: "Done", detail: "Ready" });
      } else if (finishedErr && finishedErr !== "Cancelled.") {
        window.SLMultitaskerTasks?.set("images", { active: false, error: true, label: "Failed", detail: finishedErr });
      } else {
        window.SLMultitaskerTasks?.clear("images");
      }
    }
  }

  let queueCheck = 0;
  async function refreshQueueLive() {
    const mine = ++queueCheck;
    try {
      const st = await helper("/comfy/status");
      if (mine !== queueCheck) return;      // a newer check is on its way
      lastStatus = st;
      renderQueuePanel();
    } catch {}
  }

  function showMissingMedia(mediaEl, im, saveBtn) {
    missingMedia.add(itemKey(im));
    const note = document.createElement("div");
    note.className = "cm-media-gone";
    note.textContent = GONE_TEXT;
    mediaEl.replaceWith(note);
    saveBtn?.remove();
  }

  async function saveToOutputs(im) {
    if (!isUnsaved(im)) return im;
    const oldKey = itemKey(im);
    const res = await helper("/comfy/save", { filename: im.filename, subfolder: im.subfolder || "", type: im.type });
    if (!res?.item?.filename) throw new Error(res?.error || "Could not save this result.");
    const from = { filename: im.filename, type: im.type };
    new Set([im, ...gallery.filter(x => itemKey(x) === oldKey)]).forEach(x => Object.assign(x, res.item));
    const newKey = itemKey(res.item);
    if (albumState.map[oldKey]) { albumState.map[newKey] = albumState.map[oldKey]; delete albumState.map[oldKey]; saveAlbums(); }
    if (galSelected.delete(oldKey)) galSelected.add(newKey);
    saveGallery();
    window.dispatchEvent(new CustomEvent("sl-comfy-saved", { detail: { from, item: res.item } }));
    return im;
  }

  async function saveFromButton(im, btn) {
    if (btn) btn.disabled = true;
    try {
      await saveToOutputs(im);
      toast(`Saved to ComfyUI's output folder as ${im.filename}`);
      if (btn?.isConnected) btn.textContent = "Saved";
      if (lastPreviewItem === im && btn?.id !== "cm-prev-save-btn") $("cm-prev-save-btn")?.remove();
      renderGallery();
    } catch (err) {
      if (btn) btn.disabled = false;
      toast(err.message);
    }
  }

  async function downloadImage(im) {
    if (im?.localClipId) {
      const url = await ensureClipUrl(im);
      if (!url) throw new Error("Local animation clip is no longer cached.");
      const a = document.createElement("a");
      a.href = url;
      a.download = im.filename || "sl-multitasker-motion.webm";
      a.click();
      return;
    }
    const resp = await fetch(viewUrl(im));
    if (!resp.ok) throw new Error("Media file is no longer available in ComfyUI.");
    const blob = await resp.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = isUnsaved(im)
      ? `SLMultitasker_${im.seed ?? Date.now()}${(im.filename.match(/\.\w+$/) || [".png"])[0]}`
      : (im.filename || "sl-multitasker-image.png");
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  const cmLbZoom = { scale: 1, tx: 0, ty: 0, dragging: false, moved: false, startX: 0, startY: 0, baseTx: 0, baseTy: 0 };
  let cmLbCurrentItem = null;

  function applyCmLbTransform(reset = false) {
    const stage = $("cm-lb-stage");
    const img = $("cm-lb-img");
    const pct = $("cm-lb-zoom-pct");
    if (reset) { cmLbZoom.scale = 1; cmLbZoom.tx = 0; cmLbZoom.ty = 0; }
    cmLbZoom.scale = Math.max(1, Math.min(4, cmLbZoom.scale));
    if (cmLbZoom.scale <= 1.001) { cmLbZoom.scale = 1; cmLbZoom.tx = 0; cmLbZoom.ty = 0; }
    if (img) img.style.transform = `translate3d(${cmLbZoom.tx}px, ${cmLbZoom.ty}px, 0) scale(${cmLbZoom.scale})`;
    if (stage) stage.classList.toggle("is-zoomed", cmLbZoom.scale > 1.01);
    if (pct) pct.textContent = `${Math.round(cmLbZoom.scale * 100)}%`;
  }

  function stepCmLbZoom(delta, centerToggle = false) {
    const vid = $("cm-lb-vid");
    if (vid && !vid.hidden) return;
    if (centerToggle) {
      if (cmLbZoom.scale > 1.05) applyCmLbTransform(true);
      else { cmLbZoom.scale = 2; applyCmLbTransform(false); }
      return;
    }
    cmLbZoom.scale = Math.round((cmLbZoom.scale + delta) * 100) / 100;
    applyCmLbTransform(false);
  }

  async function openLightbox(im) {
    if (isAudioItem(im)) { await renderPreviewMedia(im); return; }
    const dlg = $("cm-lightbox");
    if (!dlg || !im) return;
    cmLbCurrentItem = im;
    const url = await ensureClipUrl(im);
    const imgEl = $("cm-lb-img");
    const vidEl = $("cm-lb-vid");
    const zoomBar = $("cm-lb-zoom-bar");
    applyCmLbTransform(true);
    if (isVideoItem(im)) {
      if (imgEl) { imgEl.hidden = true; imgEl.removeAttribute("src"); }
      if (vidEl) { vidEl.hidden = false; vidEl.src = url; }
      if (zoomBar) zoomBar.hidden = true;
    } else {
      if (vidEl) { try { vidEl.pause(); } catch {} vidEl.hidden = true; vidEl.removeAttribute("src"); }
      if (imgEl) { imgEl.hidden = false; imgEl.src = url; imgEl.alt = im.prompt || im.filename || "Generated image"; }
      if (zoomBar) zoomBar.hidden = false;
    }
    $("cm-lb-cap").textContent = isUnsaved(im) ? "Not saved yet" : (im.filename || "Generated media");
    if ($("cm-lb-dims")) {
      const sizeStr = `${im.width || "?"}×${im.height || "?"}${im.upscaleScale > 1 ? ` (${im.upscaleScale}×)` : ""}${im.frames ? ` · ${im.frames}f` : ""}`;
      $("cm-lb-dims").textContent = sizeStr;
    }
    const gIdx = gallery.indexOf(im);
    if ($("cm-lb-idx")) $("cm-lb-idx").textContent = gIdx >= 0 ? `${gIdx + 1} / ${gallery.length}` : "1 / 1";
    if ($("cm-lb-prev")) $("cm-lb-prev").disabled = gIdx <= 0;
    if ($("cm-lb-next")) $("cm-lb-next").disabled = gIdx < 0 || gIdx >= gallery.length - 1;
    const promptEl = $("cm-lb-prompt");
    if (promptEl) {
      const hasPrompt = Boolean(im.prompt);
      promptEl.value = hasPrompt ? im.prompt : "No prompt recorded for this item.";
      promptEl.classList.toggle("is-empty", !hasPrompt);
    }
    if ($("cm-lb-neg-wrap") && $("cm-lb-neg")) {
      $("cm-lb-neg-wrap").hidden = !im.negative;
      $("cm-lb-neg").value = im.negative || "";
    }
    if ($("cm-lb-params")) {
      const rows = [
        ["Model", im.model || im.checkpoint || ""],
        ["Sampler", im.sampler ? `${im.sampler}${im.scheduler ? " / " + im.scheduler : ""}` : ""],
        ["Steps / CFG", im.steps ? `${im.steps}${im.cfg ? " · CFG " + im.cfg : ""}` : (im.cfg ? `CFG ${im.cfg}` : "")],
        ["Seed", im.seed !== undefined && im.seed !== null && im.seed !== "" ? String(im.seed) : ""],
        ["Engine", im.turbo ? "Turbo" : ""],
        ["Upscale", im.upscaleScale > 1 ? `${im.upscaleScale}× ${im.upscaleMode || "model"}` : ""],
        ["ADetailer", im.adetailerCount ? `${im.adetailerCount} pass${im.adetailerCount === 1 ? "" : "es"}` : ""],
      ].filter(([, v]) => v);
      $("cm-lb-params").hidden = !rows.length;
      $("cm-lb-params").innerHTML = rows.map(([k, v]) => `<div><span>${esc(k)}</span><br><b>${esc(v)}</b></div>`).join("");
    }
    if ($("cm-lb-copy-prompt")) $("cm-lb-copy-prompt").disabled = !im.prompt;
    if ($("cm-lb-copy-seed")) $("cm-lb-copy-seed").disabled = im.seed == null || im.seed === "";
    if ($("cm-lb-inpaint")) $("cm-lb-inpaint").disabled = isVideoItem(im);
    if ($("cm-lb-upscale")) $("cm-lb-upscale").disabled = isVideoItem(im) || Boolean(im.turbo);
    if ($("cm-lb-4k")) $("cm-lb-4k").disabled = !canMakeLarge(im);
    if ($("cm-lb-reuse")) $("cm-lb-reuse").disabled = isVideoItem(im);
    if ($("cm-lb-save")) {
      $("cm-lb-save").hidden = !isUnsaved(im);
      $("cm-lb-save").disabled = false;
      $("cm-lb-save").textContent = "Save to output folder";
      $("cm-lb-save").title = SAVE_TITLE;
    }
    if (!dlg.open) dlg.showModal();
  }

  function openPortraitPicker(im) {
    const list = (window.SLMultitasker?.list?.() || []).filter(p => p.id !== "default");
    const dlg = $("cm-portrait-box");
    if (!dlg) return;
    $("cm-portrait-list").innerHTML = list.length
      ? list.map(p => `<button type="button" class="cm-pick-char" data-cid="${esc(p.id)}">${window.SLMultitasker.face(p)}<span>${esc(p.name)}</span></button>`).join("")
      : `<div class="dim">Create a character first in the Characters tab.</div>`;
    dlg.dataset.filename = im.filename;
    dlg.dataset.subfolder = im.subfolder || "";
    dlg.dataset.type = im.type || "output";
    dlg.showModal();
  }

  // ---------- Danbooru tag autocomplete ----------
  const tagQueryCache = new Map();
  let tagCacheFile = "";
  let activeTagAc = null;

  function computeTagCacheKey(disc) {
    const datasets = Array.isArray(disc?.tagDatasets) ? disc.tagDatasets : [];
    const enabledSig = datasets
      .filter(d => d && d.enabled !== false)
      .map(d => `${d.id || ""}:${Number(d.count || 0)}`)
      .join(",");
    return `${disc?.tagFile || ""}|${enabledSig}`;
  }

  function hasActiveTagDatasets(disc) {
    const datasets = Array.isArray(disc?.tagDatasets) ? disc.tagDatasets : [];
    return Boolean(disc?.tagFile || datasets.some(d => d && d.enabled !== false && (Number(d.count || 0) > 0 || d.file)));
  }

  function updateComfyTagUI() {
    const datasets = Array.isArray(lastDisc?.tagDatasets) ? lastDisc.tagDatasets : [];
    const tools = window.SLMultitaskerComfyTools;
    if ($("cm-tag-hint")) {
      $("cm-tag-hint").textContent = tools?.formatTagAutocompleteHint
        ? tools.formatTagAutocompleteHint(datasets, lastDisc?.tagFile || "", lastDisc?.tagCount || 0)
        : (lastDisc?.tagFile ? `Tag autocomplete active · ${lastDisc.tagFile.split(/[\\/]/).pop()}` : "No local tag dataset active");
    }
    if ($("cm-tags-manage-btn")) {
      const hasAny = Boolean(lastDisc?.tagFile || datasets.length > 0);
      $("cm-tags-manage-btn").textContent = hasAny ? "Manage tags" : "Setup tags";
    }
  }

  const tagMirrorUpdaters = [];
  const tagExplainCache = new Map();
  const tagExplainInflight = new Map();
  let tagExplainTimer = 0;
  let activeExplainKey = "";
  let activeExplainTarget = null;

  function refreshTagMirrors() {
    if (!adTagSyncLock && syncAdetailerPassesFromMain({ preserveFocus: true })) {
      saveSettings();
    }
    tagMirrorUpdaters.forEach(fn => { try { fn(); } catch {} });
  }

  function hideTagExplainPop() {
    clearTimeout(tagExplainTimer);
    tagExplainTimer = 0;
    activeExplainKey = "";
    activeExplainTarget = null;
    const pop = $("cm-tag-explain-pop");
    if (pop) pop.hidden = true;
  }

  function formatTagExplainMeta(info) {
    const bits = [];
    if (info?.count > 0) {
      const n = Number(info.count);
      bits.push(n >= 1000000 ? `${(n / 1000000).toFixed(2).replace(/\.00$/, "")}M posts` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k posts` : `${n} posts`);
    }
    if (info?.weight != null && Math.abs(Number(info.weight) - 1) >= 0.01) {
      const w = Number(info.weight);
      bits.push(`${Math.abs(w - Math.round(w)) < 0.01 ? Math.round(w) : w.toFixed(2).replace(/0$/, "")}×`);
    }
    if (info?.dataset) bits.push(info.dataset);
    return bits.join(" · ");
  }

  function positionTagExplainPop(pop, anchorRect, opts = {}) {
    if (!pop || !anchorRect) return;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const pw = Math.min(330, Math.max(200, vw - 24));
    pop.style.width = `${pw}px`;
    const ph = pop.offsetHeight || 86;
    let left = anchorRect.left;
    let top = anchorRect.top - ph - 8;
    if (opts.preferSide === "right") {
      if (anchorRect.right + 10 + pw <= vw - 10) {
        left = anchorRect.right + 10;
        top = Math.max(10, Math.min(vh - ph - 10, anchorRect.top - 4));
      } else if (anchorRect.left - 10 - pw >= 10) {
        left = anchorRect.left - pw - 10;
        top = Math.max(10, Math.min(vh - ph - 10, anchorRect.top - 4));
      } else {
        left = Math.max(10, Math.min(vw - pw - 10, anchorRect.left));
        top = anchorRect.bottom + 8 + ph <= vh - 10 ? anchorRect.bottom + 8 : Math.max(10, anchorRect.top - ph - 8);
      }
    } else {
      if (left + pw > vw - 10) left = vw - pw - 10;
      if (left < 10) left = 10;
      if (top < 10) {
        top = anchorRect.bottom + 8;
        if (top + ph > vh - 10) top = Math.max(10, vh - ph - 10);
      }
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function renderTagExplainContent(pop, info) {
    const tools = window.SLMultitaskerComfyTools;
    const slug = String(info?.tag || "").trim();
    const disp = String(info?.display || slug.replace(/_/g, " ")).trim();
    const showSlug = slug && slug !== disp.toLowerCase().replace(/\s+/g, "_") && !/^<lora:/i.test(slug) && slug !== "BREAK";
    const slugHint = slug && slug.includes("_") && slug !== disp ? `<code>${esc(slug)}</code>` : (showSlug ? `<code>${esc(slug)}</code>` : "");
    const metaText = formatTagExplainMeta(info);
    pop.innerHTML =
      `<div class="cm-tag-exp-head">` +
        `<span class="cm-tag-exp-cat">${esc(info?.badge || (tools?.tagCategoryLabel?.(info?.cat, false) || "TAG").toUpperCase())}</span>` +
        (metaText ? `<span class="cm-tag-exp-meta">${esc(metaText)}</span>` : "") +
      `</div>` +
      `<div class="cm-tag-exp-title">${esc(disp)}${slugHint}</div>` +
      `<div class="cm-tag-exp-body">${esc(info?.text || "")}</div>`;
  }

  function resolveAndUpdateTagExplain(rawOrSeg, knownMeta, pop, anchorRect, opts, key) {
    const tools = window.SLMultitaskerComfyTools;
    if (!tools?.explainPromptTagLocal || !pop) return;
    const segObj = typeof rawOrSeg === "object" && rawOrSeg ? rawOrSeg : { kind: "tag", display: String(rawOrSeg || "").replace(/_/g, " "), slug: tools.normalizeTagName(rawOrSeg || ""), weight: 1 };
    const slug = String(segObj.slug || "").trim();
    const cachedBackend = slug ? tagExplainCache.get(slug) : null;
    const canFetchBackend = Boolean(
      slug
      && segObj.kind === "tag"
      && !cachedBackend
      && typeof helper === "function"
    );
    const mergedMeta = {
      ...(knownMeta || {}),
      ...(cachedBackend || {}),
      loading: canFetchBackend && !cachedBackend,
    };
    const localInfo = tools.explainPromptTagLocal(segObj, mergedMeta);
    renderTagExplainContent(pop, localInfo);
    pop.hidden = false;
    positionTagExplainPop(pop, anchorRect, opts);

    if (canFetchBackend && !tagExplainInflight.has(slug)) {
      const req = helper(`/comfy/tags/explain?tag=${encodeURIComponent(slug)}`)
        .then(res => {
          if (tagExplainCache.size >= 500) tagExplainCache.clear();
          const data = res && res.ok ? {
            cat: res.knownCat ? res.cat : (knownMeta?.cat ?? null),
            count: Number(res.count || 0) || (knownMeta?.count || 0),
            dataset: res.dataset || knownMeta?.dataset || "",
            summary: res.summary || "",
            source: res.source || "",
            sourcesFound: Array.isArray(res.sourcesFound) ? res.sourcesFound : [],
            wikiUrl: res.wikiUrl || "",
            civitaiFound: Boolean(res.civitaiFound),
            loading: false,
          } : {
            cat: knownMeta?.cat ?? null,
            count: knownMeta?.count || 0,
            dataset: knownMeta?.dataset || "",
            summary: "",
            source: "",
            sourcesFound: [],
            loading: false,
          };
          tagExplainCache.set(slug, data);
          if (activeExplainKey === key && !pop.hidden) {
            const refreshed = tools.explainPromptTagLocal(segObj, { ...(knownMeta || {}), ...data });
            renderTagExplainContent(pop, refreshed);
            positionTagExplainPop(pop, anchorRect, opts);
          }
        })
        .catch(() => {
          if (tagExplainCache.size < 500) tagExplainCache.set(slug, { summary: "", sourcesFound: [], loading: false });
          if (activeExplainKey === key && !pop.hidden) {
            const refreshed = tools.explainPromptTagLocal(segObj, { ...(knownMeta || {}), summary: "", sourcesFound: [], loading: false });
            renderTagExplainContent(pop, refreshed);
            positionTagExplainPop(pop, anchorRect, opts);
          }
        })
        .finally(() => { tagExplainInflight.delete(slug); });
      tagExplainInflight.set(slug, req);
    }
  }

  function scheduleTagExplain(rawOrSeg, anchorRect, opts = {}) {
    const pop = $("cm-tag-explain-pop");
    const tools = window.SLMultitaskerComfyTools;
    if (!pop || !tools?.explainPromptTagLocal) return;
    const slug = typeof rawOrSeg === "object" && rawOrSeg ? (rawOrSeg.slug || rawOrSeg.display || "") : String(rawOrSeg || "");
    const w = typeof rawOrSeg === "object" && rawOrSeg ? (rawOrSeg.weight ?? 1) : 1;
    const key = `${opts.targetKey || "ta"}:${slug}:${w}`;
    const alreadyVisible = !pop.hidden;
    activeExplainKey = key;
    activeExplainTarget = opts.targetEl || null;
    clearTimeout(tagExplainTimer);
    const showNow = () => {
      if (activeExplainKey !== key) return;
      resolveAndUpdateTagExplain(rawOrSeg, opts.knownMeta || null, pop, anchorRect, opts, key);
    };
    if (alreadyVisible) showNow();
    else tagExplainTimer = setTimeout(showNow, 110);
  }

  function ensureTagPopupWired(popup) {
    if (!popup || popup.dataset.wired) return;
    popup.dataset.wired = "1";
    popup.addEventListener("mousedown", e => {
      const b = e.target.closest("[data-tidx]");
      if (!b || !activeTagAc) return;
      e.preventDefault();
      activeTagAc.apply(Number(b.dataset.tidx));
    });
    popup.addEventListener("mousemove", e => {
      const b = e.target.closest("[data-tidx]");
      if (!b || !activeTagAc?.getItem) { hideTagExplainPop(); return; }
      const it = activeTagAc.getItem(Number(b.dataset.tidx));
      if (!it) { hideTagExplainPop(); return; }
      scheduleTagExplain(
        { kind: "tag", display: it.tag.replace(/_/g, " "), slug: it.tag, weight: 1.0 },
        b.getBoundingClientRect(),
        {
          preferSide: "right",
          targetKey: `ac-${b.dataset.tidx}`,
          targetEl: b,
          knownMeta: { cat: it.cat, count: it.count, dataset: it.dataset || "" },
        },
      );
    });
    popup.addEventListener("mouseleave", hideTagExplainPop);
  }

  function attachTagHoverHelper(textarea) {
    const tools = window.SLMultitaskerComfyTools;
    if (!textarea || !tools?.parsePromptTagSegments || textarea.dataset.tagHoverWired) return;
    textarea.dataset.tagHoverWired = "1";
    textarea.spellcheck = false;

    const wrap = document.createElement("div");
    wrap.className = "cm-tag-wrap";
    textarea.parentNode.insertBefore(wrap, textarea);
    const mirror = document.createElement("div");
    mirror.className = "cm-tag-mirror";
    mirror.setAttribute("aria-hidden", "true");
    wrap.appendChild(mirror);
    wrap.appendChild(textarea);
    textarea.classList.add("cm-tag-ta");

    let renderedText = null;
    let tagEntries = [];
    let hotIdx = -1;

    const syncMetrics = () => {
      const cs = getComputedStyle(textarea);
      for (const prop of [
        "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight",
        "letterSpacing", "wordSpacing", "textIndent",
        "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
        "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
        "borderStyle", "boxSizing",
      ]) {
        mirror.style[prop] = cs[prop];
      }
      const bw = parseFloat(cs.borderLeftWidth || 0) + parseFloat(cs.borderRightWidth || 0);
      const bh = parseFloat(cs.borderTopWidth || 0) + parseFloat(cs.borderBottomWidth || 0);
      mirror.style.width = `${textarea.clientWidth + bw}px`;
      mirror.style.height = `${textarea.clientHeight + bh}px`;
    };

    const clearHot = () => {
      if (hotIdx >= 0 && tagEntries[hotIdx]?.el) {
        tagEntries[hotIdx].el.classList.remove("is-hot");
      }
      hotIdx = -1;
      if (activeExplainTarget === textarea) hideTagExplainPop();
    };

    const renderMirror = () => {
      syncMetrics();
      const val = String(textarea.value || "");
      renderedText = val;
      hotIdx = -1;
      tagEntries = [];
      const segs = tools.parsePromptTagSegments(val);
      const frag = document.createDocumentFragment();
      for (const seg of segs) {
        if (seg.type === "tag") {
          const span = document.createElement("span");
          span.className = "cm-tag-hl";
          span.textContent = seg.raw;
          tagEntries.push({ el: span, seg });
          frag.appendChild(span);
        } else if (seg.raw) {
          frag.appendChild(document.createTextNode(seg.raw));
        }
      }
      if (val.endsWith("\n")) frag.appendChild(document.createTextNode(" "));
      mirror.replaceChildren(frag);
      mirror.scrollTop = textarea.scrollTop;
      mirror.scrollLeft = textarea.scrollLeft;
    };

    const hitTestEntry = (x, y) => {
      const mRect = mirror.getBoundingClientRect();
      if (x < mRect.left || x > mRect.right || y < mRect.top || y > mRect.bottom) return null;
      for (let i = 0; i < tagEntries.length; i++) {
        const { el, seg } = tagEntries[i];
        const b = el.getBoundingClientRect();
        if (y < b.top - 2 || y > b.bottom + 2) continue;
        const rects = el.getClientRects();
        for (let rIdx = 0; rIdx < rects.length; rIdx++) {
          const r = rects[rIdx];
          if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 1 && y <= r.bottom + 1) {
            return { idx: i, seg, rect: r };
          }
        }
      }
      return null;
    };

    textarea.addEventListener("input", () => {
      clearHot();
      renderMirror();
    });
    textarea.addEventListener("scroll", () => {
      mirror.scrollTop = textarea.scrollTop;
      mirror.scrollLeft = textarea.scrollLeft;
      if (activeExplainTarget === textarea) hideTagExplainPop();
    });
    textarea.addEventListener("mousemove", e => {
      const acPop = $("cm-tag-pop");
      if (acPop && !acPop.hidden && activeTagAc?.textarea === textarea) {
        clearHot();
        return;
      }
      if (textarea.value !== renderedText) renderMirror();
      const hit = hitTestEntry(e.clientX, e.clientY);
      if (!hit) {
        clearHot();
        return;
      }
      if (hotIdx !== hit.idx) {
        if (hotIdx >= 0 && tagEntries[hotIdx]?.el) tagEntries[hotIdx].el.classList.remove("is-hot");
        hotIdx = hit.idx;
        tagEntries[hotIdx].el.classList.add("is-hot");
      }
      scheduleTagExplain(hit.seg, hit.rect, {
        targetKey: `ta-${textarea.id || "p"}-${hit.idx}`,
        targetEl: textarea,
      });
    });
    textarea.addEventListener("mouseleave", clearHot);
    textarea.addEventListener("keydown", clearHot);
    textarea.addEventListener("blur", clearHot);
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        if (textarea.offsetParent !== null) renderMirror();
      }).observe(textarea);
    }
    tagMirrorUpdaters.push(renderMirror);
    requestAnimationFrame(renderMirror);
  }

  function attachTagAutocomplete(textarea) {
    if (!textarea || !window.SLMultitaskerComfyTools) return;
    const popup = $("cm-tag-pop");
    if (!popup) return;
    ensureTagPopupWired(popup);
    let deb = 0, activeIdx = 0, items = [], tokRange = null, reqSeq = 0, lastActiveDatasets = 1;

    const close = () => {
      if (activeTagAc?.textarea === textarea) activeTagAc = null;
      popup.hidden = true;
      items = [];
      hideTagExplainPop();
    };
    const apply = idx => {
      const it = items[idx];
      if (!it || !tokRange) return;
      const res = window.SLMultitaskerComfyTools.replacePromptToken(textarea.value, tokRange.start, tokRange.end, it.tag);
      textarea.value = res.text;
      textarea.setSelectionRange(res.cursor, res.cursor);
      textarea.dispatchEvent(new Event("input"));
      close();
    };
    const render = () => {
      if (!items.length) { close(); return; }
      const rect = textarea.getBoundingClientRect();
      const estH = Math.min(220, items.length * 32 + 12);
      const top = rect.bottom + estH + 8 > window.innerHeight
        ? Math.max(8, rect.top - estH - 4)
        : Math.min(window.innerHeight - 200, rect.bottom + 4);
      popup.style.left = `${Math.max(8, Math.min(window.innerWidth - 280, rect.left))}px`;
      popup.style.top = `${top}px`;
      popup.style.width = `${Math.min(420, rect.width)}px`;
      const catLabel = window.SLMultitaskerComfyTools.tagCategoryLabel;
      const dsEnabledCount = (lastDisc?.tagDatasets || []).filter(d => d && d.enabled !== false).length;
      const showDs = Math.max(lastActiveDatasets, dsEnabledCount) > 1;
      popup.innerHTML = items.map((it, i) => `
        <button type="button" class="cm-tag-opt ${i === activeIdx ? "active" : ""}" data-tidx="${i}">
          <span class="cm-tag-name">${esc(it.tag.replace(/_/g, " "))}</span>
          <span class="cm-tag-meta">${showDs && it.dataset ? `<span class="cm-tag-ds" title="${esc(it.dataset)}">${esc(it.dataset)}</span>` : ""}${catLabel && it.cat ? `<span class="cm-tag-cat">${esc(catLabel(it.cat, true))}</span>` : ""}${it.count ? `<small class="mono dim">${it.count.toLocaleString()}</small>` : ""}</span>
        </button>`).join("");
      popup.hidden = false;
      popup.querySelector(".active")?.scrollIntoView({ block: "nearest" });
    };

    const showItems = (list, tok) => {
      if (document.activeElement !== textarea) return;
      tokRange = tok;
      items = list || [];
      activeIdx = 0;
      activeTagAc = { textarea, apply, close, getItem: idx => items[idx] || null };
      render();
    };

    const tryCachedTags = key => {
      const cacheKey = computeTagCacheKey(lastDisc);
      if (tagCacheFile !== cacheKey) {
        tagQueryCache.clear();
        tagCacheFile = cacheKey;
      }
      if (tagQueryCache.has(key)) return tagQueryCache.get(key);
      // If a shorter prefix already returned fewer than 12 results, all matches are already in memory
      for (let len = key.length - 1; len >= 2; len--) {
        const subKey = key.slice(0, len);
        if (tagQueryCache.has(subKey)) {
          const parent = tagQueryCache.get(subKey);
          if (parent.length < 12) {
            const keySpace = key.replace(/_/g, " ");
            const pref = [];
            const sub = [];
            for (const it of parent) {
              const t = it.tag;
              const tSp = t.replace(/_/g, " ");
              if (t.startsWith(key) || tSp.startsWith(keySpace)) pref.push(it);
              else if (t.includes(key) || tSp.includes(keySpace)) sub.push(it);
            }
            const filtered = [...pref, ...sub].slice(0, 12);
            tagQueryCache.set(key, filtered);
            return filtered;
          }
          break;
        }
      }
      return null;
    };

    textarea.addEventListener("input", () => {
      clearTimeout(deb);
      reqSeq++;           // any answer still on its way is for text that has changed
      if (!hasActiveTagDatasets(lastDisc)) return;
      const tok = window.SLMultitaskerComfyTools.getPromptTokenAtCursor(textarea.value, textarea.selectionStart);
      if (tok.token.length < 2) { close(); return; }
      const qKey = tok.token.trim().toLowerCase().replace(/\s+/g, "_");
      const hit = tryCachedTags(qKey);
      if (hit) {
        showItems(hit, tok);
        return;
      }
      const seq = ++reqSeq;
      deb = setTimeout(async () => {
        try {
          const r = await helper(`/comfy/tags?q=${encodeURIComponent(tok.token)}&limit=12`);
          if (seq !== reqSeq) return;
          if (typeof r.activeDatasets === "number") lastActiveDatasets = r.activeDatasets;
          const list = r.items || [];
          if (tagQueryCache.size > 400) tagQueryCache.clear();
          tagQueryCache.set(qKey, list);
          showItems(list, tok);
        } catch {
          if (seq === reqSeq) close();
        }
      }, 35);
    });

    textarea.addEventListener("keydown", e => {
      if (popup.hidden || activeTagAc?.textarea !== textarea || !items.length) return;
      if (e.ctrlKey || e.metaKey) { if (e.key === "Enter") close(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); activeIdx = (activeIdx + 1) % items.length; render(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); activeIdx = (activeIdx - 1 + items.length) % items.length; render(); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); apply(activeIdx); }
      else if (e.key === "Escape") { close(); }
    });
    textarea.addEventListener("blur", () => {
      clearTimeout(deb);
      reqSeq++;
      setTimeout(() => { if (activeTagAc?.textarea === textarea) close(); }, 150);
    });
  }

  // ---------- Autocompletion Tag Dataset Manager ----------
  let openTagManagerFn = null;

  function initTagDatasetManager() {
    const dlg = $("cm-tags-box");
    const tools = window.SLMultitaskerComfyTools;
    if (!dlg || !tools) return;

    let stagingTags = [];
    let packsCache = null;
    let datasetsList = [];
    let editingDatasetId = null;
    let creatingNew = false;
    let lastStageSource = "";

    const getCheckedCats = containerId => [...document.querySelectorAll(`#${containerId} input[type="checkbox"]:checked`)].map(cb => Number(cb.value));

    const getFilterOptions = () => ({
      minCount: Math.max(0, Number($("cm-tags-min-count")?.value || 0) || 0),
      maxTags: Math.max(100, Math.min(120000, Number($("cm-tags-max-tags")?.value || 50000) || 50000)),
      categories: getCheckedCats("cm-tags-cat-filters"),
      blocklist: $("cm-tags-blocklist")?.value || "",
      query: $("cm-tags-search")?.value || "",
    });

    const getSaveOptions = () => ({
      ...getFilterOptions(),
      query: "",
    });

    const setStatus = (msg, warn = false) => {
      const el = $("cm-tags-status");
      if (!el) return;
      el.textContent = msg;
      el.className = warn ? "warn grow" : "dim grow";
    };

    const syncComfyTagState = (datasets, tagFile = "", total = 0) => {
      const list = Array.isArray(datasets) ? datasets : datasetsList;
      if (!lastDisc) lastDisc = { tagDatasets: list, tagFile: tagFile || "", tagCount: total };
      else {
        lastDisc.tagDatasets = list;
        lastDisc.tagFile = tagFile || "";
        lastDisc.tagCount = total;
      }
      tagQueryCache.clear();
      tagCacheFile = computeTagCacheKey(lastDisc);
      updateComfyTagUI();
    };

    const updateEditingControls = (combinedTotal = null) => {
      const isNew = creatingNew || !editingDatasetId;
      const enabled = datasetsList.filter(d => d && d.enabled !== false);
      const sumEnabled = combinedTotal !== null
        ? Number(combinedTotal || 0)
        : enabled.reduce((acc, d) => acc + (Number(d.count || 0) || 0), 0);
      if ($("cm-tags-editing-label")) {
        $("cm-tags-editing-label").textContent = isNew ? "New dataset name" : "Editing dataset name";
      }
      if ($("cm-tags-save-btn")) {
        $("cm-tags-save-btn").textContent = isNew ? "Create dataset" : "Save & Apply";
      }
      if ($("cm-tags-save-new-btn")) {
        $("cm-tags-save-new-btn").hidden = isNew;
      }
      if ($("cm-tags-ds-meta")) {
        $("cm-tags-ds-meta").textContent = datasetsList.length
          ? `${enabled.length} / ${datasetsList.length} enabled · Toggle checkboxes to stack in autocomplete`
          : "No datasets installed yet — click Add dataset on a starter pack or create one below.";
      }
      if ($("cm-tags-active-info")) {
        if (!datasetsList.length) {
          $("cm-tags-active-info").textContent = "No datasets installed — add one or more packs below";
        } else if (enabled.length === 0) {
          $("cm-tags-active-info").textContent = `${datasetsList.length} installed · Autocomplete paused (enable a dataset below)`;
        } else {
          $("cm-tags-active-info").textContent = `${enabled.length} active dataset${enabled.length > 1 ? "s" : ""} · ${sumEnabled.toLocaleString()} merged tags`;
        }
      }
    };

    const renderDatasetsList = () => {
      const host = $("cm-tags-ds-list");
      if (!host) return;
      if (!datasetsList.length) {
        host.innerHTML = `<div class="dim" style="font-size:12px;padding:6px 2px">No tag datasets added yet. Use Starter packs, Danbooru live API, URL import, or File / Paste to add your first dataset.</div>`;
        return;
      }
      host.innerHTML = datasetsList.map(d => {
        const isEdit = !creatingNew && editingDatasetId === d.id;
        const checked = d.enabled !== false;
        const subParts = [`${Number(d.count || 0).toLocaleString()} tags`];
        if (d.source) subParts.push(d.source);
        return `
          <div class="cm-tags-ds-row ${isEdit ? "is-editing" : ""} ${checked ? "" : "is-disabled"}" data-ds-id="${esc(d.id)}">
            <input type="checkbox" data-ds-toggle="${esc(d.id)}" ${checked ? "checked" : ""} aria-label="Enable ${esc(d.name)}">
            <div class="cm-tags-ds-info">
              <span class="cm-tags-ds-name" title="${esc(d.file || d.name)}">${esc(d.name)}</span>
              <span class="cm-tags-ds-sub">${esc(subParts.join(" · "))}</span>
            </div>
            <button type="button" class="quiet" data-ds-edit="${esc(d.id)}" style="padding:3px 8px;font-size:11.5px">${isEdit ? "Editing" : "Edit"}</button>
            ${d.removable !== false ? `<button type="button" class="quiet" data-ds-del="${esc(d.id)}" aria-label="Delete ${esc(d.name)}" style="padding:3px 7px;font-size:12px">×</button>` : ""}
          </div>`;
      }).join("");
    };

    const renderPreview = () => {
      const res = tools.filterTagEntries(stagingTags, getFilterOptions());
      const saveRes = tools.filterTagEntries(stagingTags, getSaveOptions());
      const c = saveRes.categoryCounts || {};
      $("cm-tags-tally").innerHTML = [
        `<span><b>${saveRes.items.length.toLocaleString()}</b> tags ready to save</span>`,
        `<span>·</span>`,
        `<span>${stagingTags.length.toLocaleString()} staged</span>`,
        `<span>·</span>`,
        `<span>Gen ${(c[0] || 0).toLocaleString()} · Art ${(c[1] || 0).toLocaleString()} · Copy ${(c[3] || 0).toLocaleString()} · Char ${(c[4] || 0).toLocaleString()} · Meta ${(c[5] || 0).toLocaleString()}</span>`,
      ].join("");

      const preview = res.items.slice(0, 250);
      const tbody = $("cm-tags-tbody");
      tbody.innerHTML = preview.length
        ? preview.map(it => `
          <tr>
            <td class="mono">${esc(it.tag)}</td>
            <td>${esc(tools.tagCategoryLabel(it.cat))}</td>
            <td class="num">${Number(it.count || 0).toLocaleString()}</td>
            <td class="act"><button type="button" class="quiet" data-tag-del="${esc(it.tag)}" aria-label="Remove ${esc(it.tag)}" style="padding:1px 6px;font-size:12px">×</button></td>
          </tr>`).join("")
        : `<tr><td colspan="4" class="dim" style="padding:14px;text-align:center">No tags staged yet. Pick a starter pack, sync from Danbooru, fetch a URL, or import a file below.</td></tr>`;
      $("cm-tags-table-note").textContent = res.items.length > preview.length
        ? `Showing top ${preview.length.toLocaleString()} of ${res.items.length.toLocaleString()} matching tags.`
        : "";
    };

    const stageIncoming = (incoming, sourceLabel = "", suggestedName = "", sourceKind = "") => {
      const mode = $("cm-tags-mode")?.value || "replace";
      if (mode === "merge") {
        stagingTags = tools.mergeTagEntries(stagingTags, incoming);
      } else {
        stagingTags = tools.mergeTagEntries([], incoming);
      }
      if (sourceKind) lastStageSource = sourceKind;
      const nameInput = $("cm-tags-ds-name");
      if ((creatingNew || !editingDatasetId) && suggestedName && nameInput && !nameInput.value.trim()) {
        nameInput.value = suggestedName;
      }
      renderPreview();
      if (sourceLabel) {
        const actionHint = (creatingNew || !editingDatasetId) ? "Create dataset" : "Save & Apply";
        setStatus(`${mode === "merge" ? "Merged" : "Staged"} ${incoming.length.toLocaleString()} tags from ${sourceLabel}. Click ${actionHint} to write changes.`);
      }
    };

    const loadPacks = async () => {
      if (packsCache) return;
      try {
        packsCache = await helper("/comfy/tags/packs");
        const packs = packsCache?.packs || [];
        $("cm-tags-packs-list").innerHTML = packs.map(p => `
          <div class="cm-tags-pack">
            <div class="row" style="justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:nowrap">
              <strong style="min-width:0">${esc(p.name)}</strong>
              <span class="dim mono" style="flex:none;white-space:nowrap;font-size:11px;font-variant-numeric:tabular-nums">${(p.tags?.length || 0).toLocaleString()} tags</span>
            </div>
            <p>${esc(p.description || "")}</p>
            <div class="row" style="gap:6px;margin-top:auto">
              <button type="button" class="main-btn" data-pack-add="${esc(p.id)}" style="padding:4px 10px;font-size:12px">Add dataset</button>
              <button type="button" class="quiet" data-pack-id="${esc(p.id)}" style="padding:4px 9px;font-size:12px">Stage into editor</button>
            </div>
          </div>`).join("");
        const presets = packsCache?.remotePresets || [];
        $("cm-tags-url-presets").innerHTML = presets.map((pr, idx) => `
          <button type="button" class="quiet" data-url-preset="${idx}" title="${esc(pr.description || pr.url)}" style="font-size:12px;padding:4px 9px">${esc(pr.name)}</button>`).join("");
      } catch (err) {
        setStatus(err.message || "Failed to load starter packs", true);
      }
    };

    const loadDatasetToStaging = async (datasetId = "") => {
      setStatus("Loading datasets…");
      try {
        const qs = datasetId ? `dataset=${encodeURIComponent(datasetId)}&` : "";
        const first = await helper(`/comfy/tags/summary?${qs}limit=1000&offset=0`);
        datasetsList = Array.isArray(first.datasets) ? first.datasets : [];
        const resolvedId = first.datasetId && first.datasetId !== "all"
          ? first.datasetId
          : (datasetsList.find(d => d.enabled !== false)?.id || datasetsList[0]?.id || null);
        editingDatasetId = resolvedId;
        creatingNew = !resolvedId;
        const targetEntry = datasetsList.find(d => d.id === resolvedId) || null;
        if ($("cm-tags-ds-name")) {
          $("cm-tags-ds-name").value = targetEntry?.name || first.datasetName || "";
        }
        lastStageSource = targetEntry?.source || "";

        const collected = [...(first.items || [])];
        let offset = collected.length;
        const total = Math.min(120000, Number(first.total || 0));
        const dsParam = resolvedId ? `dataset=${encodeURIComponent(resolvedId)}&` : "";
        while (offset < total) {
          setStatus(`Loading dataset (${offset.toLocaleString()} / ${total.toLocaleString()})…`);
          const page = await helper(`/comfy/tags/summary?${dsParam}limit=1000&offset=${offset}`);
          const chunk = page.items || [];
          if (!chunk.length) break;
          collected.push(...chunk);
          offset += chunk.length;
        }
        stagingTags = tools.mergeTagEntries([], collected);
        syncComfyTagState(datasetsList, first.tagFile || "", first.combinedTotal ?? total);
        renderDatasetsList();
        updateEditingControls(first.combinedTotal ?? null);
        renderPreview();
        setStatus(targetEntry
          ? `Editing "${targetEntry.name}" (${stagingTags.length.toLocaleString()} tags).`
          : "No datasets installed yet — add a starter pack or import tags below.");
      } catch (err) {
        setStatus(err.message || "Failed to load tag datasets", true);
      }
    };

    const persistStaging = async ({ forceNew = false } = {}) => {
      const asNew = Boolean(forceNew || creatingNew || !editingDatasetId);
      const filtered = tools.filterTagEntries(stagingTags, getSaveOptions()).items;
      const dsName = $("cm-tags-ds-name")?.value?.trim() || "";
      const btn = forceNew ? $("cm-tags-save-new-btn") : $("cm-tags-save-btn");
      if (btn) btn.disabled = true;
      setStatus(`Saving ${filtered.length.toLocaleString()} tags…`);
      try {
        const res = await helper("/comfy/tags/save", {
          mode: "replace",
          createNew: asNew,
          datasetId: asNew ? "" : (editingDatasetId || ""),
          datasetName: dsName,
          source: lastStageSource || "local",
          tags: filtered,
        });
        datasetsList = Array.isArray(res.datasets) ? res.datasets : datasetsList;
        editingDatasetId = res.dataset?.id || editingDatasetId;
        creatingNew = false;
        if ($("cm-tags-ds-name") && res.dataset?.name) {
          $("cm-tags-ds-name").value = res.dataset.name;
        }
        syncComfyTagState(datasetsList, res.tagFile || "", res.combinedTotal ?? res.total ?? filtered.length);
        renderDatasetsList();
        updateEditingControls(res.combinedTotal ?? null);
        const savedLabel = res.dataset?.name || dsName || "dataset";
        if (forceNew) {
          setStatus(`Created dataset "${savedLabel}" (${(res.total ?? filtered.length).toLocaleString()} tags).`);
          toast(`Added "${savedLabel}" (${(res.total ?? filtered.length).toLocaleString()} tags)`);
        } else {
          dlg.close();
          toast(`Saved "${savedLabel}" (${(res.total ?? filtered.length).toLocaleString()} tags)`);
        }
      } catch (err) {
        setStatus(err.message || "Failed to save dataset", true);
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    $("cm-tags-new-ds-btn")?.addEventListener("click", () => {
      creatingNew = true;
      editingDatasetId = null;
      lastStageSource = "custom";
      stagingTags = [];
      if ($("cm-tags-mode")) $("cm-tags-mode").value = "replace";
      if ($("cm-tags-ds-name")) {
        $("cm-tags-ds-name").value = "";
        $("cm-tags-ds-name").focus();
      }
      renderDatasetsList();
      updateEditingControls();
      renderPreview();
      setStatus("Ready to create a new dataset. Name it above, pick a source below, and click Create dataset.");
    });

    $("cm-tags-ds-list")?.addEventListener("change", async e => {
      const cb = e.target.closest("[data-ds-toggle]");
      if (!cb) return;
      const id = cb.dataset.dsToggle;
      cb.disabled = true;
      try {
        const res = await helper("/comfy/tags/datasets/toggle", { id, enabled: cb.checked });
        datasetsList = Array.isArray(res.datasets) ? res.datasets : datasetsList;
        syncComfyTagState(datasetsList, res.tagFile || "", res.total ?? 0);
        renderDatasetsList();
        updateEditingControls(res.total ?? null);
        setStatus(`${cb.checked ? "Enabled" : "Paused"} dataset (${Number(res.total || 0).toLocaleString()} active tags).`);
      } catch (err) {
        cb.checked = !cb.checked;
        setStatus(err.message || "Failed to toggle dataset", true);
      } finally {
        cb.disabled = false;
      }
    });

    $("cm-tags-ds-list")?.addEventListener("click", async e => {
      const editBtn = e.target.closest("[data-ds-edit]");
      if (editBtn) {
        await loadDatasetToStaging(editBtn.dataset.dsEdit);
        return;
      }
      const delBtn = e.target.closest("[data-ds-del]");
      if (!delBtn) return;
      const id = delBtn.dataset.dsDel;
      delBtn.disabled = true;
      try {
        const res = await helper("/comfy/tags/datasets/delete", { id });
        datasetsList = Array.isArray(res.datasets) ? res.datasets : [];
        syncComfyTagState(datasetsList, res.tagFile || "", res.total ?? 0);
        if (editingDatasetId === id) {
          if (datasetsList.length) {
            await loadDatasetToStaging(datasetsList[0].id);
          } else {
            creatingNew = true;
            editingDatasetId = null;
            stagingTags = [];
            if ($("cm-tags-ds-name")) $("cm-tags-ds-name").value = "";
            renderDatasetsList();
            updateEditingControls(0);
            renderPreview();
          }
        } else {
          renderDatasetsList();
          updateEditingControls(res.total ?? null);
        }
        setStatus("Dataset deleted.");
        toast("Removed tag dataset");
      } catch (err) {
        setStatus(err.message || "Failed to delete dataset", true);
      } finally {
        if (delBtn.isConnected) delBtn.disabled = false;
      }
    });

    $("cm-tags-src-tabs")?.addEventListener("click", e => {
      const b = e.target.closest("[data-tsrc]");
      if (!b) return;
      const src = b.dataset.tsrc;
      dlg.querySelectorAll("#cm-tags-src-tabs [data-tsrc]").forEach(btn => btn.setAttribute("aria-pressed", String(btn === b)));
      dlg.querySelectorAll("[data-tsrc-panel]").forEach(p => { p.hidden = p.dataset.tsrcPanel !== src; });
    });

    $("cm-tags-packs-list")?.addEventListener("click", async e => {
      const addBtn = e.target.closest("[data-pack-add]");
      if (addBtn) {
        const pack = (packsCache?.packs || []).find(p => p.id === addBtn.dataset.packAdd);
        if (!pack) return;
        addBtn.disabled = true;
        setStatus(`Adding "${pack.name}"…`);
        try {
          const res = await helper("/comfy/tags/save", {
            mode: "replace",
            createNew: true,
            datasetName: pack.name,
            source: "pack",
            tags: pack.tags || [],
          });
          datasetsList = Array.isArray(res.datasets) ? res.datasets : datasetsList;
          editingDatasetId = res.dataset?.id || editingDatasetId;
          creatingNew = false;
          lastStageSource = "pack";
          if ($("cm-tags-ds-name") && res.dataset?.name) {
            $("cm-tags-ds-name").value = res.dataset.name;
          }
          stagingTags = tools.mergeTagEntries([], pack.tags || []);
          syncComfyTagState(datasetsList, res.tagFile || "", res.combinedTotal ?? res.total ?? 0);
          renderDatasetsList();
          updateEditingControls(res.combinedTotal ?? null);
          renderPreview();
          const label = res.dataset?.name || pack.name;
          setStatus(`Added "${label}" (${(res.total ?? (pack.tags || []).length).toLocaleString()} tags) and enabled it for autocomplete.`);
          toast(`Added dataset "${label}"`);
        } catch (err) {
          setStatus(err.message || "Failed to add starter pack", true);
        } finally {
          addBtn.disabled = false;
        }
        return;
      }
      const b = e.target.closest("[data-pack-id]");
      if (!b) return;
      const pack = (packsCache?.packs || []).find(p => p.id === b.dataset.packId);
      if (pack) stageIncoming(pack.tags || [], pack.name, pack.name, "pack");
    });

    $("cm-tags-url-presets")?.addEventListener("click", e => {
      const b = e.target.closest("[data-url-preset]");
      if (!b) return;
      const pr = (packsCache?.remotePresets || [])[Number(b.dataset.urlPreset)];
      if (pr && $("cm-tags-url-input")) {
        $("cm-tags-url-input").value = pr.url;
        if ((creatingNew || !editingDatasetId) && $("cm-tags-ds-name") && !$("cm-tags-ds-name").value.trim()) {
          $("cm-tags-ds-name").value = pr.name;
        }
        setStatus(`Selected preset: ${pr.name}. Click Fetch URL to download.`);
      }
    });

    $("cm-tags-api-fetch")?.addEventListener("click", async () => {
      const btn = $("cm-tags-api-fetch");
      const cats = getCheckedCats("cm-tags-api-cats");
      if (!cats.length) { setStatus("Select at least one Danbooru category.", true); return; }
      btn.disabled = true;
      setStatus("Fetching live tags from Danbooru…");
      try {
        const res = await helper("/comfy/tags/sync-danbooru", {
          categories: cats,
          minCount: Number($("cm-tags-api-min")?.value || 100) || 0,
          limit: Number($("cm-tags-api-limit")?.value || 500) || 500,
          search: $("cm-tags-api-q")?.value || "",
        });
        const qHint = $("cm-tags-api-q")?.value?.trim();
        stageIncoming(res.items || [], "Danbooru API", qHint ? `Danbooru (${qHint})` : "Danbooru Live Tags", "danbooru");
      } catch (err) {
        setStatus(err.message || "Danbooru sync failed", true);
      } finally { btn.disabled = false; }
    });

    $("cm-tags-url-fetch")?.addEventListener("click", async () => {
      const btn = $("cm-tags-url-fetch");
      const url = $("cm-tags-url-input")?.value?.trim();
      if (!url) { setStatus("Enter an HTTPS URL first.", true); return; }
      btn.disabled = true;
      setStatus("Downloading remote tag dataset…");
      try {
        const res = await helper("/comfy/tags/fetch-url", {
          url,
          minCount: Number($("cm-tags-min-count")?.value || 0) || 0,
          maxTags: Number($("cm-tags-max-tags")?.value || 50000) || 50000,
        });
        const tail = url.split("/").pop()?.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ") || "Remote Tags";
        stageIncoming(res.items || [], "remote URL", tail, "url");
      } catch (err) {
        setStatus(err.message || "URL fetch failed", true);
      } finally { btn.disabled = false; }
    });

    $("cm-tags-file-in")?.addEventListener("change", async e => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      try {
        const items = tools.parseTagDatasetText(await f.text());
        const baseName = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
        stageIncoming(items, f.name, baseName, "file");
      } catch (err) {
        setStatus(err.message || "Failed to parse file", true);
      }
    });

    $("cm-tags-parse-btn")?.addEventListener("click", () => {
      const raw = $("cm-tags-paste")?.value || "";
      const items = tools.parseTagDatasetText(raw);
      if (!items.length) { setStatus("No valid tags found in pasted text.", true); return; }
      stageIncoming(items, "pasted text", "Custom Tag List", "custom");
    });

    ["cm-tags-min-count", "cm-tags-max-tags", "cm-tags-blocklist", "cm-tags-search"].forEach(id => {
      $(id)?.addEventListener("input", renderPreview);
    });
    $("cm-tags-cat-filters")?.addEventListener("change", renderPreview);

    $("cm-tags-add-btn")?.addEventListener("click", () => {
      const tag = tools.normalizeTagName($("cm-tags-new-name")?.value);
      if (!tag) { setStatus("Enter a valid tag name.", true); return; }
      const cat = tools.normalizeTagCategory($("cm-tags-new-cat")?.value);
      const count = Math.max(0, Number($("cm-tags-new-count")?.value || 0) || 0);
      stagingTags = tools.mergeTagEntries(stagingTags, [{ tag, cat, count }]);
      $("cm-tags-new-name").value = "";
      renderPreview();
      const actionHint = (creatingNew || !editingDatasetId) ? "Create dataset" : "Save & Apply";
      setStatus(`Added custom tag "${tag}". Click ${actionHint} to persist.`);
    });

    $("cm-tags-tbody")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-tag-del]");
      if (!btn) return;
      const target = btn.dataset.tagDel;
      stagingTags = stagingTags.filter(it => it.tag !== target);
      renderPreview();
      setStatus(`Removed "${target}" from staged list.`);
    });

    const downloadExport = format => {
      const out = tools.filterTagEntries(stagingTags, getSaveOptions()).items;
      const text = tools.serializeTagDataset(out, format);
      const blob = new Blob([text], { type: format === "txt" ? "text/plain" : "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      const slug = tools.slugifyDatasetId($("cm-tags-ds-name")?.value || "danbooru_tags");
      a.download = format === "txt" ? `${slug}.txt` : `${slug}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    };
    $("cm-tags-export-csv")?.addEventListener("click", () => downloadExport("csv"));
    $("cm-tags-export-txt")?.addEventListener("click", () => downloadExport("txt"));

    $("cm-tags-reload-active")?.addEventListener("click", () => loadDatasetToStaging(editingDatasetId || ""));
    $("cm-tags-close")?.addEventListener("click", () => dlg.close());
    $("cm-tags-cancel")?.addEventListener("click", () => dlg.close());

    $("cm-tags-save-btn")?.addEventListener("click", () => persistStaging({ forceNew: false }));
    $("cm-tags-save-new-btn")?.addEventListener("click", () => persistStaging({ forceNew: true }));

    openTagManagerFn = async () => {
      dlg.showModal();
      await loadPacks();
      await loadDatasetToStaging("");
    };
    $("cm-tags-manage-btn")?.addEventListener("click", () => openTagManagerFn?.());
  }

  // ---------- PNG Metadata Inspector ----------
  async function handlePngFile(file) {
    if (!file || !window.SLMultitaskerComfyTools) return;
    const dlg = $("cm-meta-box");
    const body = $("cm-meta-body");
    try {
      const buf = await file.arrayBuffer();
      const res = window.SLMultitaskerComfyTools.parsePngMetadata(buf);
      lastParsedMeta = res;
      if (!res.ok) {
        body.innerHTML = `<div class="note-warn">${esc(res.error)}</div>`;
      } else {
        const p = res.parsed || {};
        body.innerHTML = `
          <div class="dim mono" style="font-size:12px">${esc(`${file.name} · ${p.checkpoint || "unknown checkpoint"} · ${p.width || "?"}×${p.height || "?"} · steps ${p.steps ?? "?"} · CFG ${p.cfg ?? "?"} · seed ${p.seed ?? "?"}`)}</div>
          <label class="field">Positive<textarea readonly rows="3">${esc(p.positive || "")}</textarea></label>
          <label class="field">Negative<textarea readonly rows="2">${esc(p.negative || "")}</textarea></label>
          ${res.promptGraph ? `<div class="dim" style="font-size:12px">Embedded ComfyUI API graph detected (${Object.keys(res.promptGraph).length} nodes).</div>` : ""}
        `;
      }
      $("cm-meta-load-graph").disabled = !res.promptGraph;
      $("cm-meta-load-studio").disabled = !res.parsed;
      dlg.showModal();
    } catch (err) {
      toast("Failed to read PNG: " + err.message);
    }
  }

  function syncAspects() {
    document.querySelectorAll("#cm-aspects button").forEach(b =>
      b.setAttribute("aria-pressed", String(+b.dataset.w === Number(settings.width) && +b.dataset.h === Number(settings.height))));
  }

  function wireUI() {
    if (!$("view-images")) return;
    $("cm-aspects").innerHTML = ASPECT_PRESETS.map(p => `<button type="button" class="chipbtn" data-w="${p.width}" data-h="${p.height}">${p.label}</button>`).join("");
    const sizeChanged = () => { saveSettings(); renderUpSizeInfo(); syncToolBadges(); renderPromptLint(); };
    $("cm-aspects").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      settings.width = +b.dataset.w; settings.height = +b.dataset.h;
      $("cm-width").value = settings.width; $("cm-height").value = settings.height;
      sizeChanged();
    };
    $("cm-swap-wh")?.addEventListener("click", () => {
      const w = Number(settings.width) || 1024;
      const h = Number(settings.height) || 1024;
      settings.width = h;
      settings.height = w;
      if ($("cm-width")) $("cm-width").value = settings.width;
      if ($("cm-height")) $("cm-height").value = settings.height;
      sizeChanged();
    });
    $("cm-prompt-clean")?.addEventListener("click", () => {
      const ta = $("cm-prompt");
      if (!ta || !window.SLMultitaskerComfyTools?.cleanPromptTags) return;
      const cleaned = window.SLMultitaskerComfyTools.cleanPromptTags(ta.value);
      if (cleaned !== ta.value) {
        ta.value = cleaned;
        settings.prompt = cleaned;
        saveSettings();
        renderTriggerChips();
        updatePromptTokenCounter();
        renderPromptLint();
        refreshTagMirrors();
        toast("Cleaned & deduplicated prompt tags");
      } else {
        toast("Prompt is already clean");
      }
    });
    let lastPromptId = "cm-prompt";
    const syncWeightReadout = () => {
      const valBtn = $("cm-w-val");
      const getW = window.SLMultitaskerComfyTools?.getPromptTokenWeight;
      const ta = $(lastPromptId) || $("cm-prompt");
      if (!valBtn || !getW || !ta) return;
      const info = getW(ta.value, ta.selectionStart, ta.selectionEnd);
      const w = Number(info?.weight ?? 1);
      valBtn.textContent = Math.abs(w - Math.round(w)) < 0.001 ? `${Math.round(w)}.0` : w.toFixed(2).replace(/0$/, "");
      valBtn.title = info?.hasToken
        ? `"${info.label}" weight: ${valBtn.textContent}× — click to reset to 1.0`
        : "Select text or place cursor inside a tag to adjust weight (e.g. (dark_skin:2))";
      $("cm-weight-bar")?.querySelectorAll("[data-w-set]").forEach(b => {
        if (b.id === "cm-w-val") return;
        b.setAttribute("aria-pressed", String(info?.hasToken && Math.abs(w - Number(b.dataset.wSet)) < 0.01));
      });
    };
    const applyWeightEdit = (opts = {}) => {
      const ta = $(lastPromptId) || $("cm-prompt");
      const fn = window.SLMultitaskerComfyTools?.adjustPromptTokenWeight;
      if (!ta || !fn) return;
      const res = fn(ta.value, ta.selectionStart, ta.selectionEnd, opts.delta ?? 0, {
        targetWeight: opts.targetWeight,
        step: opts.step,
      });
      ta.focus();
      ta.value = res.text;
      ta.setSelectionRange(res.selStart, res.selEnd);
      settings[lastPromptId === "cm-negative" ? "negative" : "prompt"] = ta.value;
      saveSettings();
      if (lastPromptId === "cm-prompt") updatePromptTokenCounter();
      refreshTagMirrors();
      syncWeightReadout();
    };
    ["cm-prompt", "cm-negative"].forEach(id => {
      const ta = $(id);
      if (!ta) return;
      ta.addEventListener("focus", () => { lastPromptId = id; syncWeightReadout(); });
      ta.addEventListener("click", () => { lastPromptId = id; syncWeightReadout(); });
      ta.addEventListener("keyup", syncWeightReadout);
      ta.addEventListener("input", () => { if (id === "cm-prompt") updatePromptTokenCounter(); syncWeightReadout(); });
      ta.addEventListener("keydown", e => {
        if ((e.ctrlKey || e.metaKey) && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          lastPromptId = id;
          const step = e.shiftKey ? 0.05 : 0.1;
          applyWeightEdit({ delta: e.key === "ArrowUp" ? step : -step, step });
        }
      });
    });
    // Keep text selection alive when clicking the inline weight buttons
    $("cm-weight-bar")?.addEventListener("mousedown", e => {
      if (e.target.closest("button")) e.preventDefault();
    });
    $("cm-weight-bar")?.addEventListener("click", e => {
      const deltaBtn = e.target.closest("[data-w-delta]");
      if (deltaBtn) {
        applyWeightEdit({ delta: Number(deltaBtn.dataset.wDelta) || 0, step: 0.1 });
        return;
      }
      const setBtn = e.target.closest("[data-w-set]");
      if (setBtn) {
        applyWeightEdit({ targetWeight: Number(setBtn.dataset.wSet) || 1, step: 0.1 });
      }
    });
    syncWeightReadout();
    $("cm-queue-body")?.addEventListener("click", e => {
      if (e.target.closest("[data-q-int]")) {
        helper("/comfy/interrupt", {}).then(() => toast("Interrupt sent")).catch(() => {});
      }
    });
    $("cm-ad-presets")?.addEventListener("click", e => {
      if (e.target.closest("#cm-ad-clear")) {
        const hadModel = (settings.adetailerPasses || []).some(p => p && (shouldUnloadModelChange(p.model, "") || shouldUnloadModelChange(p.samModel, "")));
        settings.adetailerPasses = [];
        settings.adetailerEnabled = false;
        if ($("cm-ad-enable")) $("cm-ad-enable").checked = false;
        saveSettings();
        renderAdetailerInventory();
        renderAdetailerPasses();
        if (hadModel) scheduleComfyUnload("ADetailer model");
        toast("Cleared ADetailer passes");
        return;
      }
      const btn = e.target.closest("button[data-ad-preset]");
      if (!btn) return;
      const tools = window.SLMultitaskerComfyTools;
      if (!tools?.buildAdetailerStackPreset) return;
      const prevModels = (settings.adetailerPasses || []).flatMap(p => [p?.model || "", p?.samModel || ""]).filter(Boolean).join("|");
      const lists = mergedLists();
      const passes = tools.buildAdetailerStackPreset(btn.dataset.adPreset, lists.adetailerAll || [], lists.samModels || []);
      const nextModels = passes.flatMap(p => [p?.model || "", p?.samModel || ""]).filter(Boolean).join("|");
      settings.adetailerPasses = passes;
      settings.adetailerEnabled = passes.length > 0;
      if ($("cm-ad-enable")) $("cm-ad-enable").checked = settings.adetailerEnabled;
      syncAdetailerPassesFromMain();
      saveSettings();
      renderAdetailerInventory();
      renderAdetailerPasses();
      if (shouldUnloadModelChange(prevModels, nextModels)) scheduleComfyUnload("ADetailer model");
      toast(`Loaded ${btn.textContent} stack (${passes.length} pass${passes.length === 1 ? "" : "es"})`);
    });
    $("cm-mode").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      const prevCtx = buildComfyPipelineCtx();
      const chosen = b.dataset.mode;
      if (chosen === "graph") {
        if (settings.mode === "json") settings.mode = "simple";
        setMirrorMode(true, { fit: true });
      } else if (chosen === "json") {
        settings.mode = "json";
        settings.mirrorMode = false;
        saveSettings(); syncForm();
      } else {
        settings.mode = chosen;
        mirrorCustomDirty = false;
        saveSettings(); syncForm();
        if (isMirrorVisible()) syncMirrorFromForm({ fit: true, force: true });
      }
      maybeUnloadPipelineTransition(prevCtx, buildComfyPipelineCtx());
    };
    $("cm-mirror-toggle")?.addEventListener("click", () => setMirrorMode(!isMirrorVisible(), { fit: true }));
    $("cm-mirror-exit")?.addEventListener("click", () => setMirrorMode(false));
    $("cm-mirror-empty-exit")?.addEventListener("click", () => setMirrorMode(false));
    $("cm-mirror-init-btn")?.addEventListener("click", () => { if (typeof mirrorEmptyAction === "function") mirrorEmptyAction(); else setMirrorMode(false); });
    const bindInput = (id, key, isNum = false) => {
      const node = $(id); if (!node) return;
      node.addEventListener(node.type === "checkbox" || node.tagName === "SELECT" ? "change" : "input", () => {
        const prevVal = settings[key];
        settings[key] = node.type === "checkbox" ? node.checked : isNum ? (node.value === "" ? "" : Number(node.value)) : node.value;
        if (id === "cm-clip-skip") $("cm-clip-skip-val").textContent = node.value;
        if (id === "cm-denoise") $("cm-denoise-val").textContent = Number(node.value).toFixed(2);
        saveSettings();
        syncToolBadges();
        if (MODEL_UNLOAD_LABELS[key] && shouldUnloadModelChange(prevVal, settings[key])) {
          scheduleComfyUnload(MODEL_UNLOAD_LABELS[key]);
        } else if (prevVal === true && settings[key] === false) {
          if (key === "adetailerEnabled") scheduleComfyUnload("ADetailer model");
          else if (key === "controlNetEnabled") scheduleComfyUnload("ControlNet model");
          else if (key === "upscaleEnabled") scheduleComfyUnload("upscale model");
        }
        if (id === "cm-ckpt") {
          editingMetaOpen = false;
          const lists = mergedLists();
          const meta = modelMetaMap();
          const f = Fams();
          if (syncCheckpointPipelineState(prevVal, settings.checkpoint, lists, meta, f)) {
            saveSettings();
          }
          renderVaeOptions(lists, meta, f);
          renderTextEncoderOptions(lists, meta, f);
          renderEditRefRow(meta, f);
          syncClipSkipControlState(meta, f);
          renderPromptGuide(); renderLoraStack(); renderPromptLint();
          autoEnsureVaeForCheckpoint(lists, meta, f);
        } else if (id === "cm-cache-mode") {
          renderStepCacheHint();
        }
        else if (id === "cm-prompt" || id === "cm-negative" || id === "cm-cfg" || id === "cm-steps" || id === "cm-scheduler" || id === "cm-sampler" || id === "cm-width" || id === "cm-height") {
          renderPromptLint();
          if (id === "cm-prompt" && syncAdetailerPassesFromMain({ preserveFocus: true })) {
            saveSettings();
          }
        }
      });
    };
    const applyRecommendedForActive = () => {
      const f = Fams(); if (!f) return;
      const meta = activeCkptMeta();
      const rec = f.getRecommendedSettings(meta);
      settings.cfg = rec.cfg;
      settings.steps = rec.steps;
      settings.sampler = rec.sampler;
      settings.scheduler = rec.scheduler;
      settings.clipSkip = rec.clipSkip;
      settings.width = rec.width;
      settings.height = rec.height;
      saveSettings();
      syncForm();
      populateSelectors();
      toast(`Applied recommended ${f.getFamily(meta?.family).label} settings`);
    };
    const applyQualityPreset = () => {
      const f = Fams(); if (!f) return;
      const fam = f.getFamily(activeCkptMeta()?.family);
      if (!fam.qualityPreset) return;
      settings.prompt = f.insertPresetTags(settings.prompt, fam.qualityPreset);
      $("cm-prompt").value = settings.prompt;
      saveSettings(); renderPromptLint(); refreshTagMirrors();
      toast(`Added ${fam.label} quality tags`);
    };
    const applyNegativePreset = () => {
      const f = Fams(); if (!f) return;
      const fam = f.getFamily(activeCkptMeta()?.family);
      if (!fam.supportsNegative || !fam.negativePreset) return;
      settings.negative = f.insertPresetTags(settings.negative, fam.negativePreset);
      $("cm-negative").value = settings.negative;
      saveSettings(); renderPromptLint(); refreshTagMirrors();
      toast(`Added ${fam.label} negative preset`);
    };
    $("cm-family-chips")?.addEventListener("click", e => {
      const b = e.target.closest("[data-fam]"); if (!b) return;
      activeFamilyFilter = b.dataset.fam;
      populateSelectors();
    });
    $("cm-prompt-guide")?.addEventListener("click", async e => {
      const btn = e.target.closest("button");
      const id = btn?.id || "";
      if (!id) return;
      if (id === "cm-apply-rec") applyRecommendedForActive();
      else if (id === "cm-ins-qual") applyQualityPreset();
      else if (id === "cm-ins-neg") applyNegativePreset();
      else if (id === "cm-apply-gallery") {
        const d = activeTipsData(); if (d) applyGalleryConsensus(d);
      } else if (id === "cm-gal-analyze") {
        loadGalleryTipsForActive({ identify: true, refresh: true });
      } else if (id === "cm-gal-refresh" || id === "cm-gal-retry") {
        loadGalleryTipsForActive({ refresh: true });
      } else if (id === "cm-gal-browse" || id === "cm-gal-browse-top") {
        openTipsModal();
      } else if (id === "cm-author-use-prompt") {
        const feat = Fams()?.pickFeaturedAuthorExample?.(activeTipsData());
        if (feat?.example) applyTipsExample(feat.example, false);
      } else if (id === "cm-author-use-all") {
        const feat = Fams()?.pickFeaturedAuthorExample?.(activeTipsData());
        if (feat?.example) applyTipsExample(feat.example, true);
      } else if (id === "cm-author-copy") {
        const feat = Fams()?.pickFeaturedAuthorExample?.(activeTipsData());
        if (feat?.example?.prompt) {
          navigator.clipboard?.writeText(feat.example.prompt).then(() => toast("Copied prompt")).catch(() => {});
        }
      } else if (id === "cm-meta-edit-btn") { editingMetaOpen = !editingMetaOpen; renderPromptGuide(); }
      else if (id === "cm-meta-cancel") { editingMetaOpen = false; renderPromptGuide(); }
      else if (id === "cm-meta-save") {
        const fam = $("cm-meta-fam")?.value || "other";
        const pred = $("cm-meta-pred")?.value || "";
        const ck = settings.checkpoint;
        try {
          const res = await helper("/comfy/model-meta", { category: "checkpoints", name: ck, family: fam, prediction: pred });
          if (lastDisc && res?.key && res?.meta) {
            lastDisc.modelMeta = lastDisc.modelMeta || {};
            lastDisc.modelMeta[res.key] = res.meta;
          }
          editingMetaOpen = false;
          populateSelectors();
          toast("Model type saved");
        } catch (err) { toast(err.message); }
      } else if (id === "cm-meta-identify-btn") {
        const ck = settings.checkpoint; if (!ck || identifyingCkpt) return;
        identifyingCkpt = true; renderPromptGuide();
        try {
          const res = await helper("/comfy/identify", { category: "checkpoints", name: ck });
          if (lastDisc && res?.ok && res?.key && res?.meta) {
            lastDisc.modelMeta = lastDisc.modelMeta || {};
            lastDisc.modelMeta[res.key] = res.meta;
            toast(`Identified as ${Fams()?.getFamily(res.meta.family).label || res.meta.family}`);
          } else {
            toast(res?.error || "Could not identify model on Civitai");
          }
        } catch (err) { toast(err.message); }
        finally { identifyingCkpt = false; populateSelectors(); }
      }
    });
    $("cm-tips-close")?.addEventListener("click", () => $("cm-tips-box")?.close());
    $("cm-tips-refresh")?.addEventListener("click", () => loadGalleryTipsForActive({ refresh: true }));
    $("cm-tips-body")?.addEventListener("click", e => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const data = activeTipsData();
      const f = Fams();
      if (btn.id === "cm-tips-apply-consensus") {
        if (data) applyGalleryConsensus(data);
        return;
      }
      if (btn.dataset.tipsFilter) {
        tipsFilterAuthorOnly = btn.dataset.tipsFilter === "author";
        renderTipsModalBody();
        return;
      }
      if (btn.dataset.tipsAdd && data?.promptPatterns && f) {
        const kind = btn.dataset.tipsAdd;
        if (kind === "quality") {
          const tags = (data.promptPatterns.commonQualityTags || []).join(", ");
          if (tags) {
            settings.prompt = f.insertPresetTags(settings.prompt, tags);
            $("cm-prompt").value = settings.prompt;
            saveSettings(); renderPromptLint(); refreshTagMirrors();
            toast("Added common gallery quality tags");
          }
        } else if (kind === "negative") {
          const tags = (data.promptPatterns.commonNegativeTags || []).join(", ");
          if (tags) {
            settings.negative = f.insertPresetTags(settings.negative, tags);
            $("cm-negative").value = settings.negative;
            saveSettings(); renderPromptLint(); refreshTagMirrors();
            toast("Added common gallery negative terms");
          }
        } else if (kind === "triggers") {
          const trigs = data.promptPatterns.triggerWords || [];
          if (trigs.length) {
            settings.prompt = mergeTriggersIntoPrompt(settings.prompt, trigs);
            $("cm-prompt").value = settings.prompt;
            saveSettings(); renderPromptLint(); renderTriggerChips(); refreshTagMirrors();
            toast("Added trigger words to prompt");
          }
        }
        return;
      }
      const exs = Array.isArray(data?.examples) ? data.examples : [];
      if (btn.dataset.tipsUsePrompt != null) {
        const ex = exs[Number(btn.dataset.tipsUsePrompt)];
        if (ex) { applyTipsExample(ex, false); $("cm-tips-box")?.close(); }
      } else if (btn.dataset.tipsUseAll != null) {
        const ex = exs[Number(btn.dataset.tipsUseAll)];
        if (ex) { applyTipsExample(ex, true); $("cm-tips-box")?.close(); }
      } else if (btn.dataset.tipsCopy != null) {
        const ex = exs[Number(btn.dataset.tipsCopy)];
        if (ex?.prompt) {
          navigator.clipboard?.writeText(ex.prompt).then(() => toast("Copied prompt")).catch(() => {});
        }
      }
    });
    $("cm-prompt-lint")?.addEventListener("click", e => {
      const fix = e.target.dataset?.lintFix; if (!fix) return;
      const f = Fams(); if (!f) return;
      if (fix === "quality") applyQualityPreset();
      else if (fix === "apply-rec") applyRecommendedForActive();
      else if (fix === "strip-score") {
        settings.prompt = f.stripPonyScoreTags(settings.prompt);
        $("cm-prompt").value = settings.prompt;
        saveSettings(); renderPromptLint(); refreshTagMirrors();
        toast("Removed Pony score tags");
      } else if (fix === "clear-neg") {
        settings.negative = "";
        $("cm-negative").value = "";
        saveSettings(); renderPromptLint(); refreshTagMirrors();
        toast("Cleared negative prompt");
      }
    });
    bindInput("cm-prompt", "prompt");
    bindInput("cm-negative", "negative");
    bindInput("cm-ckpt", "checkpoint");
    bindInput("cm-vae", "vae");
    $("cm-fast-vae")?.addEventListener("change", async e => {
      settings.fastVae = Boolean(e.target.checked);
      saveSettings();
      if (settings.fastVae) {
        const fam = activeCkptMeta()?.family || "";
        const tiny = resolveTinyVae(fam, mergedLists().vaes || []);
        const hint = $("cm-vae-hint");
        if (tiny) {
          if (hint) { hint.hidden = false; hint.textContent = `Using fast Tiny VAE: ${tiny}`; }
          toast(`Fast Tiny VAE enabled (${tiny})`);
        } else if (tinyVaeGroupForFamily(fam)) {
          await ensureTinyVaeForFamily(fam);
        } else if (hint) {
          hint.hidden = false;
          hint.textContent = "Fast Tiny VAE enabled — will use taesdxl/taef1/taef2/taeqi2_1 when installed.";
        }
      } else {
        const hint = $("cm-vae-hint");
        if (hint && /Tiny VAE/i.test(hint.textContent || "")) { hint.hidden = true; hint.textContent = ""; }
      }
    });
    bindInput("cm-text-encoder", "textEncoder");
    $("cm-te-get")?.addEventListener("click", downloadTextEncoderForCheckpoint);
    bindInput("cm-clip-skip", "clipSkip", true);
    bindInput("cm-batch", "batchSize", true);
    bindInput("cm-width", "width", true);
    bindInput("cm-height", "height", true);
    keepSectionsOpen();
    bindInput("cm-steps", "steps", true);
    bindInput("cm-cfg", "cfg", true);
    bindInput("cm-sampler", "sampler");
    bindInput("cm-scheduler", "scheduler");
    bindInput("cm-engine", "engine");
    $("cm-engine")?.addEventListener("change", () => {
      if (settings.engine === "turbo") settings.finalSize = "4k";
      else if (settings.finalSize === "4k") settings.finalSize = "same";
      saveSettings();
      $("cm-final-size").value = settings.finalSize;
      renderEngineHint();
    });
    bindInput("cm-fix-hands", "fixHands");
    bindInput("cm-finisher", "finisher");
    $("cm-turbo-get")?.addEventListener("click", downloadTurboFiles);
    bindInput("cm-final-size", "finalSize");
    bindInput("cm-seed", "seed", true);
    bindInput("cm-denoise", "denoise", true);
    bindInput("cm-mask-grow", "maskGrow", true);
    bindInput("cm-i2i-enable", "img2imgEnabled");
    bindInput("cm-cn-enable", "controlNetEnabled");
    bindInput("cm-cn-model", "controlNetModel");
    bindInput("cm-cn-str", "controlNetStrength", true);
    bindInput("cm-cn-start", "controlNetStart", true);
    bindInput("cm-cn-end", "controlNetEnd", true);
    bindInput("cm-up-enable", "upscaleEnabled");
    bindInput("cm-up-model", "upscaleModel");
    bindInput("cm-up-mode", "upscaleMode");
    bindInput("cm-up-blockswap", "upscaleBlockSwap");
    bindInput("cm-up-scale", "upscaleScale", true);
    bindInput("cm-up-method", "upscaleMethod");
    bindInput("cm-up-denoise", "upscaleDenoise", true);
    bindInput("cm-up-steps", "upscaleSteps", true);
    bindInput("cm-up-save-base", "upscaleSaveBase");
    bindInput("cm-cache-mode", "cacheMode");
    bindInput("cm-ad-enable", "adetailerEnabled");
    bindInput("cm-ad-order", "adetailerOrder");
    $("cm-ad-sync-tags")?.addEventListener("change", (ev) => {
      settings.adetailerSyncTags = Boolean(ev.target.checked);
      if (settings.adetailerSyncTags) {
        syncAdetailerPassesFromMain();
        toast("Auto-syncing body-part tags with main prompt");
      } else {
        (settings.adetailerPasses || []).forEach(p => { if (p) delete p._syncedMainTags; });
        toast("Paused ADetailer body-tag sync");
      }
      saveSettings();
      renderAdetailerPasses();
    });
    ["cm-width", "cm-height", "cm-up-enable", "cm-up-model", "cm-up-mode", "cm-up-scale", "cm-up-denoise"].forEach(id => {
      const el = $(id);
      if (el) el.addEventListener("input", () => {
        if (id === "cm-up-denoise" && $("cm-up-denoise-val")) {
          $("cm-up-denoise-val").textContent = Number(el.value || 0.4).toFixed(2);
        }
        renderUpSizeInfo();
        syncToolBadges();
      });
      if (el) el.addEventListener("change", () => {
        renderUpSizeInfo();
        syncToolBadges();
      });
    });
    $("cm-ad-rescan")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      rescanAdetailerModels();
    });
    $("cm-ad-quickadd")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-ad-add]");
      if (!btn) return;
      const tools = window.SLMultitaskerComfyTools;
      if (!tools?.createDefaultAdetailerPass) return;
      const lists = mergedLists();
      const pass = tools.createDefaultAdetailerPass(btn.dataset.adAdd, lists.adetailerAll || [], lists.samModels || []);
      if (!Array.isArray(settings.adetailerPasses)) settings.adetailerPasses = [];
      settings.adetailerPasses.push(pass);
      settings.adetailerEnabled = true;
      if ($("cm-ad-enable")) $("cm-ad-enable").checked = true;
      syncAdetailerPassesFromMain();
      saveSettings();
      renderAdetailerPasses();
    });
    $("cm-ad-inv-list")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-ad-pick]");
      if (!btn) return;
      const modelName = btn.dataset.adPick || "";
      const kind = btn.dataset.adKind || "bbox";
      const target = btn.dataset.adTarget || "custom";
      const tools = window.SLMultitaskerComfyTools;
      if (!Array.isArray(settings.adetailerPasses)) settings.adetailerPasses = [];
      if (kind === "sam") {
        if (!settings.adetailerPasses.length && tools?.createDefaultAdetailerPass) {
          settings.adetailerPasses.push(tools.createDefaultAdetailerPass("face", mergedLists().adetailerAll || [], mergedLists().samModels || []));
        }
        const changedSam = settings.adetailerPasses.some(p => shouldUnloadModelChange(p.samModel, modelName));
        settings.adetailerPasses.forEach(p => { p.samModel = modelName; });
        if (changedSam) scheduleComfyUnload("SAM model");
      } else if (tools?.createDefaultAdetailerPass) {
        const pass = tools.createDefaultAdetailerPass(target, [modelName], mergedLists().samModels || []);
        pass.model = modelName;
        settings.adetailerPasses.push(pass);
      }
      settings.adetailerEnabled = true;
      if ($("cm-ad-enable")) $("cm-ad-enable").checked = true;
      syncAdetailerPassesFromMain();
      saveSettings();
      renderAdetailerPasses();
    });
    $("cm-ad-list")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-ad-act]");
      if (!btn) return;
      const card = btn.closest("[data-ad-idx]");
      if (!card) return;
      const idx = Number(card.dataset.adIdx);
      const passes = settings.adetailerPasses || [];
      if (!passes[idx]) return;
      const act = btn.dataset.adAct;
      if (act === "del") {
        const removed = passes.splice(idx, 1)[0];
        if (removed && (shouldUnloadModelChange(removed.model, "") || shouldUnloadModelChange(removed.samModel, ""))) {
          scheduleComfyUnload("ADetailer model");
        }
      }
      else if (act === "dup") passes.splice(idx + 1, 0, { ...passes[idx], id: `ad_${Date.now().toString(36)}`, _syncedMainTags: Array.isArray(passes[idx]._syncedMainTags) ? [...passes[idx]._syncedMainTags] : undefined });
      else if (act === "up" && idx > 0) [passes[idx - 1], passes[idx]] = [passes[idx], passes[idx - 1]];
      else if (act === "down" && idx < passes.length - 1) [passes[idx + 1], passes[idx]] = [passes[idx], passes[idx + 1]];
      saveSettings();
      renderAdetailerPasses();
    });
    const onAdFieldChange = (ev) => {
      const el = ev.target.closest("[data-ad-field]");
      if (!el) return;
      const card = el.closest("[data-ad-idx]");
      if (!card) return;
      const idx = Number(card.dataset.adIdx);
      const pass = (settings.adetailerPasses || [])[idx];
      if (!pass) return;
      const field = el.dataset.adField;
      const prevVal = pass[field];
      if (el.type === "checkbox") pass[field] = el.checked;
      else if (el.type === "number" || el.type === "range") pass[field] = Number(el.value);
      else pass[field] = el.value;
      if (field === "denoise" || field === "bboxThreshold") {
        const valEl = card.querySelector(`[data-ad-val="${field}"]`);
        if (valEl) valEl.textContent = Number(pass[field] || 0).toFixed(2);
      }
      if (field === "prompt") {
        applyAdetailerPassPromptToMain(idx);
      }
      if (field === "enabled") {
        card.classList.toggle("is-off", !pass.enabled);
        if (prevVal && !pass.enabled && (shouldUnloadModelChange(pass.model, "") || shouldUnloadModelChange(pass.samModel, ""))) {
          scheduleComfyUnload("ADetailer model");
        }
      }
      if (field === "model") {
        const kEl = card.querySelector(".cm-ad-kind");
        const tools = window.SLMultitaskerComfyTools;
        if (kEl) kEl.textContent = pass.model ? (tools?.classifyAdetailerModel?.(pass.model)?.kind || "bbox") : "no model";
        if (shouldUnloadModelChange(prevVal, pass.model)) scheduleComfyUnload("ADetailer detector");
        if (pass.target === "custom" && syncAdetailerPassesFromMain({ preserveFocus: true })) {
          renderAdetailerPasses();
        }
      } else if (field === "samModel" && shouldUnloadModelChange(prevVal, pass.samModel)) {
        scheduleComfyUnload("SAM model");
      }
      saveSettings();
      syncToolBadges();
    };
    $("cm-ad-list")?.addEventListener("input", onAdFieldChange);
    $("cm-ad-list")?.addEventListener("change", onAdFieldChange);
    bindInput("cm-unload-llm", "unloadLlmFirst");
    bindInput("cm-anim-cam-preset", "animCamPreset");
    bindInput("cm-anim-cam-fps", "animCamFps", true);
    bindInput("cm-anim-cam-int", "animCamInt", true);
    bindInput("cm-anim-model", "animModel");
    bindInput("cm-anim-ckpt", "animCkpt");
    bindInput("cm-anim-vae", "animVae");
    bindInput("cm-anim-clip", "animClip");
    bindInput("cm-anim-clipvision", "animClipVision");
    bindInput("cm-anim-width", "animWidth", true);
    bindInput("cm-anim-height", "animHeight", true);
    bindInput("cm-anim-fps", "animFps", true);
    bindInput("cm-anim-fmt", "animFormat");
    bindInput("cm-anim-steps", "animSteps", true);
    bindInput("cm-anim-cfg", "animCfg", true);
    bindInput("cm-anim-str", "animStrength", true);
    bindInput("cm-anim-cache", "animCacheMode");
    bindInput("cm-anim-tiled-vae", "animTiledVae");
    bindInput("cm-anim-seedvr2", "animSeedVR2");
    bindInput("cm-anim-seed", "animSeed", true);
    bindInput("cm-anim-size", "animSize");
    bindInput("cm-anim-shape", "animShape", true);
    bindInput("cm-music-model", "musicModel");
    bindInput("cm-music-lyrics", "musicLyrics");
    bindInput("cm-music-dur", "musicDuration", true);
    bindInput("cm-music-bpm", "musicBpm", true);
    bindInput("cm-music-fmt", "musicFormat");
    bindInput("cm-music-steps", "musicSteps", true);
    bindInput("cm-music-cfg", "musicCfg", true);
    bindInput("cm-music-seed", "musicSeed", true);
    $("cm-music-seed-rand")?.addEventListener("click", () => {
      settings.musicSeed = "";
      if ($("cm-music-seed")) $("cm-music-seed").value = "";
      saveSettings();
    });
    $("cm-anim-style")?.addEventListener("change", e => { settings.animStyle = e.target.value; saveSettings(); renderTriggerChips(); });
    $("cm-anim-find-style")?.addEventListener("click", () => {
      const rm = readyModel();
      if (rm?.civitai) window.SLMultitaskerSources?.openSearch?.({ source: "civitai", videoBase: rm.civitai });
    });
    ["cm-anim-size", "cm-anim-shape"].forEach(id => $(id)?.addEventListener("change", populateAnimateSelectors));
    window.addEventListener("sl-comfy-state", () => { if (settings.mode === "animate") populateAnimateSelectors(); });
    let videoLoading = false;
    window.addEventListener("sl-downloads-update", () => {
      const loading = videoSetup().text.startsWith("Downloading");
      if (videoLoading && !loading) refreshVideoCapabilities();
      else if (videoLoading !== loading) populateAnimateSelectors();
      videoLoading = loading;
    });
    ["cm-anim-width", "cm-anim-height", "cm-anim-fps", "cm-anim-cam-fps", "cm-anim-tiled-vae"].forEach(id => {
      $(id)?.addEventListener("change", () => renderDurationControls());
    });
    $("cm-anim-task")?.addEventListener("click", e => {
      const b = e.target.closest("[data-anim-task]");
      if (!b) return;
      settings.animTask = b.dataset.animTask === "t2v" ? "t2v" : "i2v";
      saveSettings();
      syncForm();
    });
    $("cm-anim-dur-tier")?.addEventListener("click", e => {
      const b = e.target.closest("[data-dur-tier]");
      if (!b) return;
      const tierId = b.dataset.durTier;
      const tier = Anim()?.DURATION_TIERS?.[tierId];
      settings.animDurTier = tierId;
      if (tier && (Number(settings.animDurSec) < tier.minSec || Number(settings.animDurSec) > tier.maxSec)) {
        settings.animDurSec = tier.defaultSec;
      }
      saveSettings();
      renderDurationControls();
    });
    $("cm-anim-dur-presets")?.addEventListener("click", e => {
      const b = e.target.closest("[data-dur-sec]");
      if (!b) return;
      settings.animDurSec = Number(b.dataset.durSec) || 3;
      saveSettings();
      renderDurationControls();
    });
    $("cm-anim-dur-sec")?.addEventListener("input", e => {
      const v = Math.max(1.5, Math.min(35, Number(e.target.value) || 3));
      settings.animDurSec = v;
      settings.animDurTier = v <= 5 ? "short" : v <= 12 ? "medium" : "long";
      saveSettings();
      renderDurationControls();
    });
    $("cm-anim-cam-int")?.addEventListener("input", () => {
      if ($("cm-anim-cam-int-val")) $("cm-anim-cam-int-val").textContent = Number($("cm-anim-cam-int").value).toFixed(2);
    });
    $("cm-anim-str")?.addEventListener("input", () => {
      if ($("cm-anim-str-val")) $("cm-anim-str-val").textContent = Number($("cm-anim-str").value).toFixed(2);
    });
    $("cm-anim-engine")?.addEventListener("change", () => {
      const prevCtx = buildComfyPipelineCtx();
      settings.animEngine = $("cm-anim-engine").value;
      saveSettings();
      renderAnimateHwBanner();
      populateAnimateSelectors();
      renderFieldGuides();
      maybeUnloadPipelineTransition(prevCtx, buildComfyPipelineCtx());
    });
    $("cm-anim-seed-rand")?.addEventListener("click", () => {
      settings.animSeed = "";
      if ($("cm-anim-seed")) $("cm-anim-seed").value = "";
      saveSettings();
    });
    $("cm-anim-file")?.addEventListener("change", e => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      const u = URL.createObjectURL(f);
      setAnimateStartImageFromUrl(u, f.name)
        .then(() => toast(`Loaded ${f.name} as start frame`))
        .catch(err => toast(err.message))
        .finally(() => setTimeout(() => URL.revokeObjectURL(u), 2000));
    });
    $("cm-anim-use-prev")?.addEventListener("click", () => {
      const candidate = (lastPreviewItem && !isVideoItem(lastPreviewItem)) ? lastPreviewItem : gallery.find(x => !isVideoItem(x));
      if (!candidate) { toast("Generate or load a still image first."); return; }
      loadGalleryItemIntoAnimate(candidate);
    });
    $("cm-anim-clear")?.addEventListener("click", () => {
      animSource = { url: "", dataUrl: "", name: "", width: 0, height: 0, prompt: "" };
      syncAnimateFrameUI();
    });
    $("cm-anim-hw")?.addEventListener("click", e => {
      const id = e.target.id;
      if (id === "cm-anim-rescan-hw") {
        refreshVideoCapabilities().then(() => toast("Hardware & video nodes refreshed"));
      } else if (id === "cm-anim-apply-safe") {
        const rec = Anim()?.recommendAnimatePreset?.(lastVideoCaps, { task: settings.animTask || "i2v" });
        if (!rec) return;
        settings.animWidth = rec.safeWidth;
        settings.animHeight = rec.safeHeight;
        settings.animFrames = rec.safeFrames;
        settings.animFps = rec.safeFps;
        settings.animSteps = rec.steps;
        settings.animCfg = rec.cfg;
        settings.animTiledVae = true;
        saveSettings(); syncForm();
        toast(`Applied ${rec.safeWidth}×${rec.safeHeight} @ ${rec.safeFps} fps optimized settings`);
      } else if (id === "cm-anim-find-model") {
        window.SLMultitaskerSources?.openSearch?.({
          source: e.target.dataset.src || "hf",
          query: e.target.dataset.q || "Wan2.1 T2V 1.3B",
        });
      }
    });
    $("cm-anim-ready-note")?.addEventListener("click", async e => {
      const getBtn = e.target.closest("[data-anim-get]");
      if (getBtn) {
        getBtn.disabled = true;
        try { await window.SLMultitaskerModels.downloadFiles(videoSetup().missing); }
        catch (err) { toast(err.message || "The download couldn't start."); }
        populateAnimateSelectors();
        return;
      }
      const btn = e.target.closest("[data-anim-find]");
      if (btn) {
        window.SLMultitaskerSources?.openSearch?.({
          source: btn.dataset.animFind || "hf",
          query: btn.dataset.q || "LTX-Video fp8",
        });
        return;
      }
      if (e.target.id === "cm-anim-use-cam") {
        settings.animEngine = "canvas";
        if ($("cm-anim-engine")) $("cm-anim-engine").value = "canvas";
        saveSettings();
        populateAnimateSelectors();
      } else if (e.target.id === "cm-anim-use-i2v") {
        settings.animTask = "i2v";
        saveSettings();
        syncForm();
      } else if (e.target.id === "cm-anim-refresh-gguf") {
        refreshVideoCapabilities().then(() => toast("Video model list refreshed"));
      } else if (e.target.id === "cm-anim-move-gguf") {
        const mvBtn = e.target;
        const name = mvBtn.dataset.name || "";
        const kind = mvBtn.dataset.kind || "unet";
        mvBtn.disabled = true;
        mvBtn.textContent = "Moving…";
        try {
          const res = await helper("/comfy/models/move-gguf", { name, kind });
          await refreshVideoCapabilities();
          toast(res.visibleInComfy
            ? `Moved to models/${res.to}/ — ready in ComfyUI!`
            : `Moved to models/${res.to}/. Restart ComfyUI once so it reloads the folder.`);
        } catch (err) {
          toast(err.message || "Could not move .gguf file.");
          mvBtn.disabled = false;
          mvBtn.textContent = `Move to models/${kind}/`;
        }
      }
    });
    $("cm-autostart")?.addEventListener("change", async e => {
      settings.autoStartComfy = e.target.checked; saveSettings();
      if (lastDisc) lastDisc.autoStartComfy = settings.autoStartComfy;
      try { await helper("/sources/config", { autoStartComfy: settings.autoStartComfy }); } catch {}
    });
    $("cm-attn-bar")?.addEventListener("click", async e => {
      const attnBtn = e.target.closest("[data-attn]");
      if (attnBtn) {
        const next = attnBtn.dataset.attn || "default";
        if (next === attnConfig.backend) return;
        attnConfig.backend = next;
        renderAttentionBar();
        await saveAttentionConfig({
          comfyAutoAttention: next === "auto",
          comfySageAttention: next === "sage",
          comfyFlashAttention: next === "flash",
          comfyKitchenAttention: next === "ck",
        }, true);
        return;
      }
      if (e.target.closest("#cm-attn-triton")) {
        attnConfig.triton = !attnConfig.triton;
        renderAttentionBar();
        await saveAttentionConfig({ comfyTritonAttention: attnConfig.triton }, true);
        return;
      }
      if (e.target.closest("#cm-attn-fast")) {
        attnConfig.fastMode = !attnConfig.fastMode;
        renderAttentionBar();
        await saveAttentionConfig({ comfyFastMode: attnConfig.fastMode }, true);
        return;
      }
      if (e.target.closest("#cm-modules-btn")) {
        openModulesDialog();
        return;
      }
      if (e.target.closest("#cm-auto-fix")) {
        attnConfig.autoFix = !attnConfig.autoFix;
        renderAttentionBar();
        await saveAttentionConfig({ comfyAutoFixErrors: attnConfig.autoFix }, false);
        return;
      }
      const rsBtn = e.target.closest("#cm-attn-restart");
      if (rsBtn) {
        rsBtn.disabled = true;
        rsBtn.textContent = "Restarting…";
        try {
          await helper("/comfy/stop", {});
          await new Promise(r => setTimeout(r, 600));
          attnConfig.dirty = false;
          const lid = $("cm-launcher-pick")?.value || lastDisc?.launcherId || "";
          await helper("/comfy/start", { waitSecs: 2, launcherId: lid });
          toast("Restarting ComfyUI with new settings…");
          await waitForComfyBoot(null, 360000);
          renderAttentionBar();
          renderStatusBar();
          populateSelectors();
          renderStepCacheHint();
        } catch (err) {
          toast("Restart failed: " + (err?.message || err));
        } finally {
          rsBtn.disabled = false;
          rsBtn.textContent = "Restart";
          renderAttentionBar();
        }
      }
    });
    $("cm-cache-install-btn")?.addEventListener("click", () => {
      const modId = $("cm-cache-install-btn")?.dataset.modId || "";
      if (modId) openModulesDialog(modId);
    });
    $("cm-mod-close")?.addEventListener("click", () => $("cm-modules-dlg")?.close());
    $("cm-mod-refresh")?.addEventListener("click", () => refreshModulesDialog());
    $("cm-mod-restart")?.addEventListener("click", async () => {
      const btn = $("cm-mod-restart");
      if (btn) { btn.disabled = true; btn.textContent = "Restarting…"; }
      try {
        await helper("/comfy/stop", {});
        await new Promise(r => setTimeout(r, 600));
        attnConfig.dirty = false;
        const lid = $("cm-launcher-pick")?.value || lastDisc?.launcherId || "";
        await helper("/comfy/start", { waitSecs: 2, launcherId: lid });
        toast("Restarting ComfyUI to load installed modules…");
        $("cm-modules-dlg")?.close();
        await waitForComfyBoot(null, 360000);
        renderAttentionBar();
        renderStatusBar();
        populateSelectors();
        renderStepCacheHint();
      } catch (err) {
        toast("Restart failed: " + (err?.message || err));
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Restart ComfyUI"; }
      }
    });
    $("cm-mod-list")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-install-mod]");
      if (btn && !btn.disabled) startModuleInstall(btn.dataset.installMod);
    });
    $("cm-seed-rand")?.addEventListener("click", () => { settings.seed = ""; $("cm-seed").value = ""; saveSettings(); });

    // LoRA stack events
    $("cm-lora-add-select")?.addEventListener("change", e => {
      const name = e.target.value;
      e.target.value = "";
      if (!name) return;
      settings.loras.push({ name, strengthModel: 0.8, strengthClip: 0.8, enabled: true });
      saveSettings(); renderLoraStack();
    });
    $("cm-lora-list")?.addEventListener("input", e => {
      const d = e.target.dataset;
      if (d.loraSm != null) {
        const i = +d.loraSm; if (!settings.loras[i]) return;
        settings.loras[i].strengthModel = Number(e.target.value);
        e.target.parentElement.querySelector(".mono").textContent = Number(e.target.value).toFixed(2);
        saveSettings();
      } else if (d.loraSc != null) {
        const i = +d.loraSc; if (!settings.loras[i]) return;
        settings.loras[i].strengthClip = Number(e.target.value);
        e.target.parentElement.querySelector(".mono").textContent = Number(e.target.value).toFixed(2);
        saveSettings();
      }
    });
    $("cm-lora-list")?.addEventListener("change", e => {
      if (e.target.dataset.loraEn != null) {
        const i = +e.target.dataset.loraEn; if (!settings.loras[i]) return;
        const wasOn = settings.loras[i].enabled !== false;
        settings.loras[i].enabled = e.target.checked;
        saveSettings();
        if (wasOn && !e.target.checked) scheduleComfyUnload("LoRA");
      }
    });
    $("cm-lora-list")?.addEventListener("click", e => {
      if (e.target.dataset.loraDel != null) {
        const removed = settings.loras.splice(+e.target.dataset.loraDel, 1)[0];
        saveSettings(); renderLoraStack();
        if (removed && removed.enabled !== false) scheduleComfyUnload("LoRA");
      }
    });

    // ControlNet & Qwen-Image-Edit reference upload
    $("cm-cn-file")?.addEventListener("change", e => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        cnImageDataUrl = String(r.result || "");
        $("cm-cn-img-state").textContent = f.name;
      };
      r.readAsDataURL(f);
    });
    $("cm-edit-ref-file")?.addEventListener("change", e => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        editRefDataUrl = String(r.result || "");
        editRefFileName = f.name;
        if ($("cm-edit-ref-info")) $("cm-edit-ref-info").textContent = f.name;
      };
      r.readAsDataURL(f);
    });
    $("cm-edit-ref-clear")?.addEventListener("click", () => {
      editRefDataUrl = "";
      editRefFileName = "";
      if ($("cm-edit-ref-info")) $("cm-edit-ref-info").textContent = "Optional reference";
    });

    // Inpaint pad
    if (window.SLMultitaskerComfyTools?.createInpaintPad) {
      inpaintPad = window.SLMultitaskerComfyTools.createInpaintPad({
        canvas: $("cm-i2i-canvas"),
        imgInput: $("cm-i2i-file"),
        brushInput: $("cm-i2i-brush"),
        modeButtons: document.querySelectorAll("[data-mask-mode]"),
        clearBtn: $("cm-i2i-clear-mask"),
        invertBtn: $("cm-i2i-invert-mask"),
        infoEl: $("cm-i2i-info"),
        onChange: info => {
          if (info.hasImage && !settings.img2imgEnabled) {
            settings.img2imgEnabled = true;
            $("cm-i2i-enable").checked = true;
            saveSettings();
          }
          renderEngineHint();
        },
      });
    }
    $("cm-i2i-clear-img")?.addEventListener("click", () => {
      inpaintPad?.clearAll();
      settings.img2imgEnabled = false;
      $("cm-i2i-enable").checked = false;
      saveSettings();
    });

    // Danbooru tag autocomplete + hover highlights/explanations + dataset manager
    attachTagAutocomplete($("cm-prompt"));
    attachTagAutocomplete($("cm-negative"));
    attachTagHoverHelper($("cm-prompt"));
    attachTagHoverHelper($("cm-negative"));
    initTagDatasetManager();

    // Interactive Node Graph & ComfyUI Mirror editor
    if (window.SLMultitaskerComfyGraph?.createGraphEditor && $("cm-graph-stage")) {
      const applyMirrorGraphToForm = wf => {
        if ($("cm-json-text")) $("cm-json-text").value = JSON.stringify(wf, null, 2);
        if (mirrorSyncLock) return;
        mirrorSyncLock = true;
        try {
          const baseMode = mirrorBaseMode();
          settings.mirrorLayouts[baseMode] = graphEditor.getLayoutSnapshot();
          const patch = window.SLMultitaskerComfyGraph.graphToStudioPatch?.(wf, baseMode) || {};
          for (const [k, v] of Object.entries(patch)) {
            if (k === "checkpoint" && shouldUnloadModelChange(settings.checkpoint, v)) scheduleComfyUnload("checkpoint");
            if (k === "loras" && Array.isArray(v)) settings.loras = v;
            else settings[k] = v;
          }
          let isCustom = false;
          try {
            const compiled = buildPreviewWorkflowForMirror().workflow;
            isCustom = workflowSignaturesDiffer(wf, compiled);
          } catch {}
          setSyncStateUI(isCustom);
          saveSettings();
          syncForm({ skipMirrorSync: true, preserveFocus: true });
        } finally {
          mirrorSyncLock = false;
        }
      };
      graphEditor = window.SLMultitaskerComfyGraph.createGraphEditor({
        stageEl: $("cm-graph-stage"),
        getModelLists: mergedLists,
        onZoomChange: pct => { if ($("cm-mirror-zoom-pct")) $("cm-mirror-zoom-pct").textContent = `${pct}%`; },
        onChange: applyMirrorGraphToForm,
      });
      const addSel = $("cm-ng-add");
      if (addSel) {
        addSel.innerHTML = `<option value="">+ Add node…</option>` +
          Object.entries(window.SLMultitaskerComfyGraph.NODE_DEFS).map(([cls, def]) => `<option value="${esc(cls)}">${esc(def.category)} · ${esc(def.title)}</option>`).join("");
        addSel.addEventListener("change", e => {
          if (e.target.value) { graphEditor.addNode(e.target.value); e.target.value = ""; }
        });
      }
      $("cm-ng-sync")?.addEventListener("click", () => {
        try {
          syncMirrorFromForm({ fit: true, force: true });
          toast("ComfyUI Mirror synced from form");
        } catch (err) { toast(err.message); }
      });
      $("cm-ng-layout")?.addEventListener("click", () => {
        graphEditor.autoLayout();
        settings.mirrorLayouts[mirrorBaseMode()] = graphEditor.getLayoutSnapshot();
        saveSettings();
      });
      $("cm-mirror-fit")?.addEventListener("click", () => graphEditor.fitView());
      $("cm-ng-zoom-in")?.addEventListener("click", () => graphEditor.zoomBy(1.15));
      $("cm-ng-zoom-out")?.addEventListener("click", () => graphEditor.zoomBy(0.87));
      $("cm-ng-reset")?.addEventListener("click", () => graphEditor.resetView());
      $("cm-ng-export")?.addEventListener("click", () => {
        const blob = new Blob([JSON.stringify(graphEditor.getActiveWorkflow ? graphEditor.getActiveWorkflow() : graphEditor.getWorkflow(), null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = "sl-multitasker-workflow.json"; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      });
      window.addEventListener("keydown", e => {
        const view = $("view-images");
        if (!view || view.hidden) return;
        if (document.querySelector("dialog[open]")) return;
        const inField = Boolean(e.target.closest("input, textarea, select, [contenteditable]"));
        if (!inField && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "g") {
          e.preventDefault();
          setMirrorMode(!isMirrorVisible(), { fit: true });
          return;
        }
        if (isMirrorVisible()) {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            $("cm-mirror-gen")?.click();
            return;
          }
          graphEditor?.handleKey?.(e);
        }
      });
    }

    // PNG metadata reader
    $("cm-png-file")?.addEventListener("change", e => {
      const f = e.target.files?.[0]; e.target.value = "";
      if (f) handlePngFile(f);
    });
    const viewEl = $("view-images");
    viewEl.addEventListener("click", e => {
      const pickBtn = e.target.closest?.("[data-field-pick-cat]");
      if (pickBtn) {
        window.SLMultitaskerSources?.jumpToPicksCategory?.(pickBtn.dataset.fieldPickCat || "all");
      }
    });
    renderFieldGuides();
    window.addEventListener("sl-hw-info", renderFieldGuides);

    $("cm-meta-close")?.addEventListener("click", () => $("cm-meta-box").close());
    $("cm-meta-load-studio")?.addEventListener("click", () => {
      const p = lastParsedMeta?.parsed; if (!p) return;
      if (p.positive != null) settings.prompt = p.positive;
      if (p.negative != null) settings.negative = p.negative;
      if (p.checkpoint) settings.checkpoint = p.checkpoint;
      if (p.steps) settings.steps = p.steps;
      if (p.cfg) settings.cfg = p.cfg;
      if (p.seed != null) settings.seed = p.seed;
      if (p.sampler) settings.sampler = p.sampler;
      if (p.scheduler) settings.scheduler = p.scheduler;
      if (p.width) settings.width = p.width;
      if (p.height) settings.height = p.height;
      if (p.loras?.length) settings.loras = p.loras;
      settings.mode = "simple";
      saveSettings(); syncForm(); populateSelectors();
      $("cm-meta-box").close();
      toast("Settings loaded from PNG");
    });
    $("cm-meta-load-graph")?.addEventListener("click", () => {
      if (!lastParsedMeta?.promptGraph) return;
      $("cm-json-text").value = JSON.stringify(lastParsedMeta.promptGraph, null, 2);
      setMirrorMode(true, { fit: true });
      graphEditor?.loadWorkflow(lastParsedMeta.promptGraph, { fit: true });
      setSyncStateUI(true);
      $("cm-meta-box").close();
      toast("Workflow loaded into ComfyUI Mirror");
    });

    // Startup log drawer
    $("cm-log-close")?.addEventListener("click", () => toggleLogDrawer(false));
    $("cm-log-refresh")?.addEventListener("click", refreshLog);

    // Queue management
    $("cm-queue-clear")?.addEventListener("click", async () => {
      try { await helper("/comfy/queue/delete", { clear: true }); toast("Queue cleared"); refreshQueueLive(); }
      catch (err) { toast(err.message); }
    });
    $("cm-queue-body")?.addEventListener("click", async e => {
      const id = e.target.dataset?.qDel; if (!id) return;
      try { await helper("/comfy/queue/delete", { delete: [id] }); toast("Cancelled queued job"); refreshQueueLive(); }
      catch (err) { toast(err.message); }
    });

    // JSON presets & placeholders
    $("cm-placeholders")?.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      const ta = $("cm-json-text"), tok = b.dataset.ph;
      const start = ta.selectionStart ?? ta.value.length, end = ta.selectionEnd ?? ta.value.length;
      ta.setRangeText(tok, start, end, "end"); ta.focus();
    });
    $("cm-json-file")?.addEventListener("change", async e => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      $("cm-json-text").value = await f.text();
    });
    $("cm-preset-select")?.addEventListener("change", e => {
      const id = e.target.value; settings.activePresetId = id; saveSettings();
      const found = presets.find(p => p.id === id);
      if (found) $("cm-json-text").value = found.json;
    });
    $("cm-preset-save")?.addEventListener("click", () => {
      const raw = $("cm-json-text").value.trim();
      try { JSON.parse(raw); } catch (err) { toast("Fix JSON first: " + err.message); return; }
      const name = prompt("Name this ComfyUI workflow preset:");
      if (!name?.trim()) return;
      const id = "wf_" + Date.now().toString(36);
      presets.push({ id, name: name.trim().slice(0, 60), json: raw });
      settings.activePresetId = id;
      savePresets(); saveSettings(); renderPresets(); toast("Workflow preset saved");
    });
    $("cm-preset-del")?.addEventListener("click", () => {
      const id = $("cm-preset-select").value; if (!id) return;
      presets = presets.filter(p => p.id !== id);
      settings.activePresetId = ""; savePresets(); saveSettings(); renderPresets(); toast("Preset deleted");
    });

    const runAnimateJob = async () => {
      const st = $("cm-job-status");
      const aMod = Anim();
      if (!aMod) throw new Error("Animate module not loaded.");
      const task = settings.animTask === "t2v" ? "t2v" : "i2v";
      const eng = effectiveAnimEngine(), ready = readyModel();
      if (ready) {
        await refreshVideoCapabilities();
        const { text } = videoSetup();
        if (text) throw new Error(text);
      }
      if (task === "i2v" && !animSource.dataUrl) {
        const usable = x => x && !isVideoItem(x) && !missingMedia.has(itemKey(x));
        const fallback = usable(lastPreviewItem) ? lastPreviewItem : gallery.find(usable);
        if (fallback) await setAnimateStartImageFromUrl(await ensureClipUrl(fallback), fallback.filename || "frame.png", fallback.prompt || "");
      }
      const plan = currentVideoPlan() || aMod.planVideoGeneration({
        task,
        engine: eng,
        durationSec: Number(settings.animDurSec) || 3,
        fps: eng === "canvas" ? (Number(settings.animCamFps) || 24) : (Number(settings.animFps) || 16),
        width: Number(settings.animWidth) || 640,
        height: Number(settings.animHeight) || 384,
        prompt: settings.prompt || "",
      }, lastVideoCaps || {});

      if (task === "i2v" && !animSource.dataUrl) throw new Error("Choose a start image first (or switch to From Text (T2V)).");

      if (eng === "canvas") {
        if (generatingJob) throw new Error("A job is already running. Click Stop first.");
        generatingJob = true;
        canvasAbort = new AbortController();
        const btn = $("cm-gen"), stop = $("cm-stop-job"), pb = $("cm-prog-bar");
        if (btn) btn.disabled = true;
        if (stop) stop.hidden = false;
        if (pb) { pb.hidden = false; pb.value = 5; }
        st.textContent = task === "t2v" ? "Rendering kinetic video clip…" : "Rendering camera motion clip…";
        try {
          const clip = task === "t2v"
            ? await aMod.renderCanvasTextMotionWebM({
                prompt: settings.prompt || animSource.prompt || "",
                width: plan.width,
                height: plan.height,
                durationSec: plan.durationSec,
                fps: plan.fps,
                signal: canvasAbort.signal,
                onProgress: (pct, sec) => {
                  if (pb) pb.value = Math.max(5, Math.min(99, pct));
                  st.textContent = `Rendering motion video · ${pct}% · ${sec.toFixed(1)}s`;
                },
              })
            : await aMod.renderCanvasMotionWebM({
                imageUrl: animSource.dataUrl,
                preset: settings.animCamPreset || "zoom-in",
                durationSec: plan.durationSec,
                fps: plan.fps,
                intensity: Number(settings.animCamInt) || 0.55,
                signal: canvasAbort.signal,
                onProgress: (pct, sec) => {
                  if (pb) pb.value = Math.max(5, Math.min(99, pct));
                  st.textContent = `Rendering camera motion · ${pct}% · ${sec.toFixed(1)}s`;
                },
              });
          const clipId = "clip_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
          await aMod.saveLocalClipBlob(clipId, clip.blob);
          localClipUrls.set(clipId, URL.createObjectURL(clip.blob));
          const presetObj = (aMod.CAMERA_PRESETS || []).find(p => p.id === (settings.animCamPreset || "zoom-in"));
          const labelPrefix = task === "t2v" ? "Kinetic Video" : (presetObj?.label || "Camera motion");
          const item = {
            localClipId: clipId,
            filename: `${task === "t2v" ? "slm-t2v" : (animSource.name || "motion").replace(/\.[^.]+$/, "")}-${clip.durationSec}s.webm`,
            mediaType: "video",
            prompt: `${labelPrefix} · ${settings.prompt || animSource.prompt || animSource.name || "Video clip"}`.slice(0, 140),
            width: clip.width,
            height: clip.height,
            fps: clip.fps,
            durationSec: clip.durationSec,
            family: "canvas",
            favorite: false,
            at: Date.now(),
          };
          gallery = [item, ...gallery].slice(0, 60);
          saveGallery();
          renderGallery();
          await renderPreviewMedia(item);
          st.textContent = `Done · ${clip.width}×${clip.height} · ${clip.durationSec}s @ ${clip.fps} fps`;
        } finally {
          generatingJob = false;
          canvasAbort = null;
          if (btn) btn.disabled = false;
          if (stop) stop.hidden = true;
          if (pb) { pb.hidden = true; pb.value = 0; }
        }
        return;
      }

      const assets = lastVideoCaps?.localAssets || {};
      const pool = getEngineVideoModels(eng, task, assets);
      const startedAt = Date.now();
      const pickedModel = pool.includes(settings.animModel) ? settings.animModel : (pool[0] || "");
      const modelName = ready?.name || pickedModel;
      const baseSeed = settings.animSeed !== "" && Number.isFinite(Number(settings.animSeed)) && Number(settings.animSeed) >= 0
        ? Math.floor(Number(settings.animSeed))
        : Math.floor(Math.random() * 2147483647);

      if (generatingJob) throw new Error("A job is already running. Click Stop first.");
      const btn = $("cm-gen"), stop = $("cm-stop-job"), pb = $("cm-prog-bar");
      if (btn) btn.disabled = true;
      if (stop) stop.hidden = false;
      const targetAnimPipeline = `anim:${eng}:${modelName}`;

      const totalSegs = Math.max(1, plan.segmentCount);
      const segOutputs = [];
      let nextStartDataUrl = task === "i2v" ? animSource.dataUrl : "";
      canvasAbort = new AbortController();

      try {
        st.textContent = "Checking ComfyUI capabilities…";
        lastStatus = await ensureComfyReady(msg => { st.textContent = msg; });
        if (loadedComfyPipeline !== targetAnimPipeline) {
          st.textContent = "Clearing previous model from VRAM for video engine…";
          await helper("/comfy/free", { unload_models: true, free_memory: true }).catch(() => {});
          loadedComfyPipeline = "";
        }
        for (let segIdx = 0; segIdx < totalSegs; segIdx++) {
          if (canvasAbort.signal.aborted) throw new Error("Cancelled.");
          const segTask = (segIdx === 0 && task === "t2v") ? "t2v" : "i2v";
          // If Segment 1 was T2V and user has T2V-only Wan model selected while an I2V model exists, prefer Wan I2V model for Segment 2..N
          let segModel = modelName;
          if (segIdx > 0 && eng === "wan" && /t2v/i.test(segModel) && (assets.wanI2vModels || []).length) {
            segModel = assets.wanI2vModels[0];
          }
          const segInCkpt = Boolean((assets.checkpoints || []).includes(segModel) && !(assets.allDiffusion || []).includes(segModel));
          let uploadedName = "";
          if (segTask === "i2v") {
            st.textContent = totalSegs > 1 ? `Segment ${segIdx + 1}/${totalSegs} · Uploading keyframe…` : "Uploading start frame…";
            uploadedName = await uploadDataUrl(nextStartDataUrl, `anim_s${segIdx + 1}`);
          }
          const segPrompt = plan.beats[segIdx] || settings.prompt || animSource.prompt || "";
          const built = aMod.buildAnimateWorkflow({
            task: segTask,
            engine: eng,
            imageName: uploadedName,
            prompt: segPrompt,
            negative: settings.negative || "",
            files: lastVideoCaps?.videoFiles,
            style: videoStyle(),
            modelName: segModel,
            modelInCheckpoints: segInCkpt,
            checkpoint: settings.animCkpt || (assets.checkpoints || [])[0] || settings.checkpoint || "",
            vaeName: settings.animVae || "",
            textEncoder: settings.animClip || "",
            clipVision: settings.animClipVision || "",
            width: plan.width,
            height: plan.height,
            frames: plan.framesPerSegment,
            fps: plan.fps,
            outputFormat: settings.animFormat || "mp4",
            saveVideoFormats: lastVideoCaps?.saveVideoFormats || [],
            loaderLists: lastVideoCaps?.loaderLists || null,
            modelMeta: lookupAnyModelMeta(segModel),
            steps: Number(settings.animSteps) || 20,
            cfg: Number(settings.animCfg) || 3.0,
            motionStrength: Number(settings.animStrength) || 0.85,
            sampler: settings.sampler || "euler",
            scheduler: settings.scheduler || "normal",
            seed: baseSeed + segIdx,
            useTiledVae: plan.useTiledVae,
            cacheMode: settings.animCacheMode || "none",
            seedvr2: { enabled: Boolean(settings.animSeedVR2), blockSwap: settings.upscaleBlockSwap !== false ? 16 : 0 },
            installedNodes: lastVideoCaps?.installedNodes || lastStatus?.installedNodes || {},
          });

          const segOut = await runImageJob({
            workflowOverride: built.workflow,
            skipGalleryAppend: totalSegs > 1,
            skipPipelineUnload: true,
            pipelineKey: targetAnimPipeline,
            paramsOverride: {
              prompt: settings.prompt || animSource.prompt || animSource.name || "Video clip",
              negative: settings.negative,
              seed: built.seed,
              width: built.width,
              height: built.height,
              frames: built.frames,
              fps: plan.fps,
              durationSec: Number((built.frames / plan.fps).toFixed(1)),
              modelName: segModel,
              engine: eng,
            },
            onStatus: msg => {
              st.textContent = totalSegs > 1 ? `Segment ${segIdx + 1}/${totalSegs} · ${msg}` : msg;
            },
          });
          segOutputs.push(segOut);

          if (segIdx < totalSegs - 1) {
            if (btn) btn.disabled = true;
            if (stop) stop.hidden = false;
            st.textContent = `Segment ${segIdx + 1}/${totalSegs} done · Capturing keyframe for next segment…`;
            nextStartDataUrl = await aMod.captureLastFrameDataUrl(viewUrl(segOut), isVideoItem(segOut));
          }
        }

        const hear = ready?.sound ? " · unmute to hear it" : "";
        if (ready) {
          settings.animTook[`${eng} ${clipSizeId()}`] = (Date.now() - startedAt) / 1000 / plan.actualSec;
          saveSettings();
          populateAnimateSelectors();
        }
        if (segOutputs.length === 1) {
          await renderPreviewMedia(segOutputs[0]);
          st.textContent = `Done · ${segOutputs[0].width}×${segOutputs[0].height} · ${plan.actualSec}s @ ${plan.fps} fps${hear}`;
          return;
        }

        // Stitch multi-segment outputs cleanly (FFmpeg fast MP4 if available, else browser WebM)
        if (btn) btn.disabled = true;
        if (stop) stop.hidden = false;
        if (pb) { pb.hidden = false; pb.value = 15; }
        st.textContent = `Stitching ${segOutputs.length} segments into ${plan.actualSec}s clip…`;
        let finalItem = null;
        try {
          const stitchRes = await helper("/comfy/stitch", {
            segments: segOutputs.map(s => ({ filename: s.filename, subfolder: s.subfolder || "", type: s.type || "output" })),
            fps: plan.fps,
            sound: Boolean(ready?.sound),
            format: !ready && settings.animFormat === "webm" ? "webm" : "mp4",
          });
          if (stitchRes?.ok && stitchRes.item) {
            finalItem = {
              ...stitchRes.item,
              prompt: settings.prompt || animSource.prompt || "Extended AI video",
              negative: settings.negative,
              seed: baseSeed,
              width: plan.width,
              height: plan.height,
              frames: plan.totalFrames,
              fps: plan.fps,
              durationSec: plan.actualSec,
              model: modelName,
              family: eng,
              favorite: false,
              at: Date.now(),
            };
          }
        } catch {}

        if (!finalItem) {
          const stitched = await aMod.stitchVideoSegmentsWebM({
            sources: segOutputs.map(s => ({ url: viewUrl(s), isVideo: isVideoItem(s) })),
            fps: plan.fps,
            sound: Boolean(ready?.sound),
            signal: canvasAbort.signal,
            onProgress: (pct, idx, tot) => {
              if (pb) pb.value = Math.max(15, Math.min(99, pct));
              st.textContent = `Stitching segment ${idx}/${tot} (${pct}%)…`;
            },
          });
          const clipId = "clip_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
          await aMod.saveLocalClipBlob(clipId, stitched.blob);
          localClipUrls.set(clipId, URL.createObjectURL(stitched.blob));
          finalItem = {
            localClipId: clipId,
            filename: `slm-${eng}-${stitched.durationSec}s.webm`,
            mediaType: "video",
            prompt: settings.prompt || animSource.prompt || "Extended AI video",
            seed: baseSeed,
            width: stitched.width,
            height: stitched.height,
            frames: plan.totalFrames,
            fps: stitched.fps,
            durationSec: stitched.durationSec,
            model: modelName,
            family: eng,
            favorite: false,
            at: Date.now(),
          };
        }

        gallery = [finalItem, ...gallery].slice(0, 60);
        saveGallery();
        renderGallery();
        await renderPreviewMedia(finalItem);
        st.textContent = `Done · ${finalItem.width}×${finalItem.height} · ${finalItem.durationSec || plan.actualSec}s @ ${finalItem.fps || plan.fps} fps${hear}`;
      } finally {
        canvasAbort = null;
        if (btn) btn.disabled = false;
        if (stop) stop.hidden = true;
        if (pb) { pb.hidden = true; pb.value = 0; }
      }
    };

    const runMusicJob = async () => {
      const st = $("cm-job-status");
      const tools = window.SLMultitaskerComfyTools;
      if (!tools?.compileMusicWorkflow) throw new Error("Music workflow compiler not loaded.");
      const model = settings.musicModel || $("cm-music-model")?.value || "";
      const tags = (settings.prompt || "").trim();
      const built = tools.compileMusicWorkflow({
        model,
        tags,
        lyrics: settings.musicLyrics || "",
        duration: Number(settings.musicDuration) || 30,
        bpm: Number(settings.musicBpm) || 120,
        steps: Number(settings.musicSteps) || 8,
        cfg: Number(settings.musicCfg) ?? 1.0,
        seed: settings.musicSeed,
        format: settings.musicFormat || "mp3",
        installedNodes: lastStatus?.installedNodes || lastVideoCaps?.installedNodes || {},
      });
      const audioOut = await runImageJob({
        workflowOverride: built.graph,
        pipelineKey: `music:${model}`,
        paramsOverride: {
          prompt: tags,
          seed: built.seed,
          steps: built.steps,
          cfg: built.cfg,
          bpm: built.bpm,
          durationSec: built.seconds,
          checkpoint: model,
          family: "acestep",
          engine: "music",
        },
        onStatus: msg => { st.textContent = msg; },
      });
      await renderPreviewMedia(audioOut);
      st.textContent = `Done · ${built.seconds}s @ ${built.bpm} BPM · seed ${built.seed}`;
    };

    const doGen = async () => {
      const st = $("cm-job-status");
      st.textContent = "Preparing…";
      try {
        if (isMirrorVisible() && graphEditor && mirrorCustomDirty) {
          const activeWf = graphEditor.getActiveWorkflow ? graphEditor.getActiveWorkflow() : graphEditor.getWorkflow();
          const im = await runImageJob({
            workflowOverride: activeWf,
            paramsOverride: {
              prompt: settings.prompt,
              negative: settings.negative,
              seed: settings.seed,
              width: settings.width,
              height: settings.height,
              steps: settings.steps,
              cfg: settings.cfg,
              sampler: settings.sampler,
              scheduler: settings.scheduler,
              checkpoint: settings.checkpoint,
              engine: mirrorBaseMode(),
            },
            onStatus: msg => { st.textContent = msg; },
          });
          await renderPreviewMedia(im);
          st.textContent = `Done · ${im.width || "?"}×${im.height || "?"} · seed ${im.seed ?? "–"}`;
          return;
        }
        if (settings.mode === "animate") {
          try { await runAnimateJob(); }
          catch (err) { throw err.message === "Cancelled." ? err : new Error(window.SLMultitasker3D?.explain?.(err.message) || err.message); }
          return;
        }
        if (settings.mode === "music") {
          await runMusicJob();
          return;
        }
        const report = msg => { st.textContent = msg; };
        const made = [];
        let im = await runImageJob({ onStatus: report, collect: made });
        await renderPreviewMedia(im);
        if (wantsTurboPass()) {
          for (const item of made) {
            im = await makeLarge(item, msg => report(`4K · ${msg}`));
            await renderPreviewMedia(im);
          }
        }
        const upTag = im.upscaleScale > 1 ? ` (${im.upscaleScale}×)` : "";
        const adTag = im.adetailerCount ? ` · ${im.adetailerCount} AD` : "";
        st.textContent = `Done · ${im.width}×${im.height}${upTag}${adTag} · seed ${im.seed}`;
      } catch (err) { st.textContent = err.message; toast(err.message); }
    };
    $("cm-gen")?.addEventListener("click", doGen);
    $("cm-mirror-gen")?.addEventListener("click", doGen);
    $("cm-mirror-stop")?.addEventListener("click", stopImageJob);
    $("cm-prompt")?.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doGen(); } });
    $("cm-stop-job")?.addEventListener("click", stopImageJob);
    $("cm-gallery")?.addEventListener("click", async e => {
      if (galSelectMode) {
        const card = e.target.closest(".cm-card[data-item-key]");
        if (card && !e.target.closest("[data-fav],[data-cmp]")) {
          const k = card.dataset.itemKey;
          if (galSelected.has(k)) galSelected.delete(k); else galSelected.add(k);
          renderGallery();
          return;
        }
      }
      const b = e.target.closest("[data-fav],[data-cmp],[data-save],[data-dl],[data-rerun],[data-anim],[data-i2i],[data-seed],[data-copy],[data-portrait],[data-zoom]");
      if (!b) return;
      const d = b.dataset;
      if (d.fav != null) {
        const im = gallery[+d.fav];
        if (im) { im.favorite = !im.favorite; saveGallery(); renderGallery(); }
        return;
      }
      if (d.cmp != null) {
        const im = gallery[+d.cmp];
        if (!im) return;
        if (cmpA !== im) { cmpB = cmpA; cmpA = im; }
        renderGallery();
        toast(`Compare slot A: #${gallery.indexOf(cmpA) + 1}${gallery.includes(cmpB) ? ` · B: #${gallery.indexOf(cmpB) + 1}` : ". Pick one more for slot B."}`);
        return;
      }
      if (d.rerun != null) {
        const im = gallery[+d.rerun];
        if (!im) return;
        reuseGalleryItemSettings(im, "");
        settings.seed = "";
        saveSettings(); syncForm();
        toast("Re-running with a fresh random seed");
        doGen();
        return;
      }
      if (d.zoom != null) { const im = gallery[+d.zoom]; if (im) return openLightbox(im); return; }
      if (d.save != null) { const im = gallery[+d.save]; if (im) return saveFromButton(im, b); return; }
      if (d.dl != null) { const im = gallery[+d.dl]; if (im) return downloadImage(im).catch(err => toast(err.message)); return; }
      if (d.anim != null) { const im = gallery[+d.anim]; if (im) return loadGalleryItemIntoAnimate(im); return; }
      if (d.i2i != null) {
        const im = gallery[+d.i2i];
        if (!im) return;
        inpaintPad?.loadFromUrl(viewUrl(im), im.filename || "init.png").then(() => {
          settings.mode = "simple"; settings.img2imgEnabled = true; saveSettings(); syncForm();
          $("cm-i2i-details").open = true;
          toast("Loaded into img2img / inpaint canvas");
        }).catch(err => toast(err.message));
      }
      if (d.seed != null) { const im = gallery[+d.seed]; if (!im) return; settings.seed = im.seed ?? ""; $("cm-seed").value = settings.seed; saveSettings(); toast("Seed loaded"); }
      if (d.copy != null) { const im = gallery[+d.copy]; if (im) navigator.clipboard?.writeText(im.prompt || "").then(() => toast("Prompt copied")).catch(() => {}); }
      if (d.portrait != null) { const im = gallery[+d.portrait]; if (im) openPortraitPicker(im); }
    });
    // Media load errors don't bubble, so listen in the capture phase
    $("cm-gallery")?.addEventListener("error", e => {
      const card = e.target.closest?.(".cm-card[data-idx]");
      const im = card && gallery[+card.dataset.idx];
      if (e.target.matches?.("img, video") && isUnsaved(im)) showMissingMedia(e.target, im, card.querySelector("[data-save]"));
    }, true);
    ["load", "loadeddata"].forEach(type => $("cm-gallery")?.addEventListener(type, e => {
      const im = gallery[+e.target.closest?.(".cm-card[data-idx]")?.dataset.idx];
      if (im) missingMedia.delete(itemKey(im));
    }, true));
    $("cm-gallery")?.addEventListener("contextmenu", e => {
      const card = e.target.closest(".cm-card[data-idx]");
      if (!card || !window.SLMultitaskerQoL?.openContextMenu) return;
      const idx = +card.dataset.idx, im = gallery[idx];
      if (!im) return;
      e.preventDefault();
      const isVid = isVideoItem(im);
      window.SLMultitaskerQoL.openContextMenu(e.clientX, e.clientY, [
        { label: "Inspect / Zoom", run: () => openLightbox(im) },
        { label: im.favorite ? "Remove favorite" : "Add to favorites", run: () => { im.favorite = !im.favorite; saveGallery(); renderGallery(); } },
        ...(!isVid ? [{ label: "Re-run (new seed)", run: () => card.querySelector("[data-rerun]")?.click() }] : []),
        ...(!isVid ? [{ label: "Pick for Compare A/B", run: () => card.querySelector("[data-cmp]")?.click() }] : []),
        { sep: true },
        { label: "Copy prompt", run: () => navigator.clipboard?.writeText(im.prompt || "").then(() => toast("Prompt copied")) },
        ...(isUnsaved(im) && !missingMedia.has(itemKey(im)) ? [{ label: "Save to output folder", run: () => saveFromButton(im) }] : []),
        { label: "Download", run: () => downloadImage(im).catch(err => toast(err.message)) },
        { sep: true },
        { label: "Remove from gallery", hint: "Undoable", danger: true, run: () => {
          const removed = gallery[idx];
          const k = itemKey(removed);
          const prevAlb = albumState.map[k] ? [...albumState.map[k]] : null;
          gallery.splice(idx, 1);
          delete albumState.map[k];
          saveGallery(); saveAlbums(); renderGallery();
          window.SLMultitaskerQoL.pushUndo({
            label: "Removed item from gallery",
            onUndo: () => {
              gallery.splice(Math.min(idx, gallery.length), 0, removed);
              if (prevAlb) albumState.map[k] = prevAlb;
              saveGallery(); saveAlbums(); renderGallery();
            },
          });
        }},
      ]);
    });
    // Trigger chips toggle bar
    $("cm-trig-bar")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-trig-toggle]");
      if (!btn || !window.SLMultitaskerQoL?.togglePromptTrigger) return;
      const ta = $("cm-prompt");
      if (!ta) return;
      ta.value = window.SLMultitaskerQoL.togglePromptTrigger(ta.value, btn.dataset.trigToggle);
      settings.prompt = ta.value;
      saveSettings();
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      renderTriggerChips();
    });
    $("cm-prompt")?.addEventListener("input", () => renderTriggerChips());
    window.addEventListener("sl-inventory-update", () => renderTriggerChips());

    // Smart gallery filter bar, albums, bulk actions & presets
    $("cm-gal-q")?.addEventListener("input", e => { galFilter.query = e.target.value; renderGallery(); });
    $("cm-gal-fav-btn")?.addEventListener("click", e => {
      galFilter.favoritesOnly = !galFilter.favoritesOnly;
      e.currentTarget.setAttribute("aria-pressed", String(galFilter.favoritesOnly));
      renderGallery();
    });
    $("cm-gal-family")?.addEventListener("change", e => { galFilter.family = e.target.value; renderGallery(); });
    $("cm-gal-orient")?.addEventListener("change", e => { galFilter.orientation = e.target.value; renderGallery(); });
    $("cm-gal-album")?.addEventListener("change", e => { galFilter.albumId = e.target.value; renderGallery(); });
    $("cm-gal-sort")?.addEventListener("change", e => { galFilter.sort = e.target.value; renderGallery(); });
    $("cm-gal-select-btn")?.addEventListener("click", () => {
      galSelectMode = !galSelectMode;
      if (!galSelectMode) galSelected.clear();
      renderGallery();
    });
    $("cm-gal-save-preset")?.addEventListener("click", () => {
      const name = prompt("Name this filter preset (e.g. Anime Favorites):");
      if (!name || !name.trim()) return;
      galPresets.unshift({ id: `gp_${Date.now().toString(36)}`, name: name.trim().slice(0, 32), ...galFilter });
      galPresets = galPresets.slice(0, 12);
      saveGalPresets();
      renderAlbumAndPresetUI();
      toast(`Saved filter "${name.trim()}"`);
    });
    $("cm-gal-presets")?.addEventListener("click", e => {
      const delBtn = e.target.closest("[data-gp-del]");
      if (delBtn) {
        galPresets = galPresets.filter(p => p.id !== delBtn.dataset.gpDel);
        saveGalPresets(); renderAlbumAndPresetUI();
        return;
      }
      const appBtn = e.target.closest("[data-gp-apply]");
      if (!appBtn) return;
      const p = galPresets.find(x => x.id === appBtn.dataset.gpApply);
      if (!p) return;
      Object.assign(galFilter, { query: p.query || "", favoritesOnly: Boolean(p.favoritesOnly), family: p.family || "all", orientation: p.orientation || "all", sort: p.sort || "newest", albumId: p.albumId || "all" });
      if ($("cm-gal-q")) $("cm-gal-q").value = galFilter.query;
      if ($("cm-gal-fav-btn")) $("cm-gal-fav-btn").setAttribute("aria-pressed", String(galFilter.favoritesOnly));
      if ($("cm-gal-family")) $("cm-gal-family").value = galFilter.family;
      if ($("cm-gal-orient")) $("cm-gal-orient").value = galFilter.orientation;
      if ($("cm-gal-sort")) $("cm-gal-sort").value = galFilter.sort;
      if ($("cm-gal-album")) $("cm-gal-album").value = galFilter.albumId;
      renderGallery();
    });
    $("cm-bulk-fav")?.addEventListener("click", () => {
      let count = 0;
      gallery.forEach(im => { if (galSelected.has(itemKey(im))) { im.favorite = true; count++; } });
      saveGallery(); renderGallery();
      toast(`Favorited ${count} item${count === 1 ? "" : "s"}`);
    });
    $("cm-bulk-save")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      const targets = gallery.filter(im => galSelected.has(itemKey(im)) && isUnsaved(im));
      if (!targets.length) { toast(galSelected.size ? "Everything selected is already saved" : "Select something to save first"); return; }
      btn.disabled = true;
      let saved = 0, lastErr = "";
      for (const im of targets) {
        try { await saveToOutputs(im); saved++; } catch (err) { lastErr = err.message; }
      }
      btn.disabled = false;
      if (targets.includes(lastPreviewItem) && !isUnsaved(lastPreviewItem)) $("cm-prev-save-btn")?.remove();
      renderGallery();
      toast(lastErr ? `Saved ${saved} of ${targets.length}. ${lastErr}` : `Saved ${saved} item${saved === 1 ? "" : "s"} to ComfyUI's output folder`);
    });
    $("cm-bulk-album-sel")?.addEventListener("change", e => {
      let aid = e.target.value;
      e.target.value = "";
      if (!aid || !galSelected.size) return;
      if (aid === "__new__") {
        const name = prompt("New album name:");
        if (!name || !name.trim()) return;
        aid = `alb_${Date.now().toString(36)}`;
        albumState.albums.push({ id: aid, name: name.trim().slice(0, 40), createdAt: Date.now() });
      }
      for (const k of galSelected) {
        const cur = Array.isArray(albumState.map[k]) ? albumState.map[k] : [];
        if (!cur.includes(aid)) albumState.map[k] = [...cur, aid];
      }
      saveAlbums(); renderGallery();
      const alb = albumState.albums.find(a => a.id === aid);
      toast(`Added ${galSelected.size} item${galSelected.size === 1 ? "" : "s"} to "${alb?.name || "album"}"`);
    });
    $("cm-bulk-del")?.addEventListener("click", () => {
      if (!galSelected.size) return;
      const snapshot = gallery.slice();
      const prevMap = JSON.parse(JSON.stringify(albumState.map));
      const before = gallery.length;
      gallery = gallery.filter(im => !galSelected.has(itemKey(im)));
      const removed = before - gallery.length;
      galSelected.forEach(k => delete albumState.map[k]);
      galSelected.clear();
      galSelectMode = false;
      saveGallery(); saveAlbums(); renderGallery();
      window.SLMultitaskerQoL?.pushUndo?.({
        label: `Removed ${removed} gallery item${removed === 1 ? "" : "s"}`,
        onUndo: () => {
          gallery = snapshot;
          albumState.map = prevMap;
          saveGallery(); saveAlbums(); renderGallery();
        },
      });
    });
    $("cm-bulk-cancel")?.addEventListener("click", () => { galSelectMode = false; galSelected.clear(); renderGallery(); });

    // Prompt enhance & undo
    $("cm-enhance-btn")?.addEventListener("click", enhancePromptWithLLM);
    $("cm-enhance-undo")?.addEventListener("click", () => {
      if (!lastPromptBeforeEnhance) return;
      const ta = $("cm-prompt");
      if (ta) { ta.value = lastPromptBeforeEnhance; ta.dispatchEvent(new Event("input", { bubbles: true })); }
      $("cm-enhance-undo").hidden = true;
      toast("Restored previous prompt");
    });

    // Workflow bundle export / import
    $("cm-wf-export")?.addEventListener("click", exportWorkflowBundle);
    $("cm-wf-import")?.addEventListener("change", async e => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      try { importWorkflowBundle(JSON.parse(await f.text())); }
      catch (err) { toast("Invalid JSON: " + err.message); }
    });

    // Compare A/B slider modal
    $("cm-cmp-open")?.addEventListener("click", openCompare);
    $("cm-cmp-close")?.addEventListener("click", () => $("cm-compare-box")?.close());
    $("cm-cmp-range")?.addEventListener("input", updateCompareView);
    $("cm-cmp-a")?.addEventListener("change", e => { cmpA = gallery[Number(e.target.value) || 0]; updateCompareView(); });
    $("cm-cmp-b")?.addEventListener("change", e => { cmpB = gallery[Number(e.target.value) || 0]; updateCompareView(); });
    $("cm-cmp-swap")?.addEventListener("click", () => {
      const t = cmpA; cmpA = cmpB; cmpB = t;
      if ($("cm-cmp-a")) $("cm-cmp-a").value = String(gallery.indexOf(cmpA));
      if ($("cm-cmp-b")) $("cm-cmp-b").value = String(gallery.indexOf(cmpB));
      updateCompareView();
    });

    // X/Y Grid Plot modal
    const XY_PREF_KEY = "sl_multitasker_xy_v1";
    let xyRunning = false, xyCancel = false, xyGridData = null;
    function getXyAxesMeta() {
      return window.SLMultitaskerQoL?.XY_AXES || [
        { id: "cfg", label: "CFG scale", sample: "4, 6, 8" },
        { id: "steps", label: "Steps", sample: "16, 24, 32" },
        { id: "sampler", label: "Sampler", sample: "euler, dpmpp_2m" },
        { id: "scheduler", label: "Scheduler", sample: "normal, karras" },
        { id: "seed", label: "Seed", sample: "101, 202, 303" },
        { id: "denoise", label: "Denoise", sample: "0.45, 0.65, 0.85" },
        { id: "lora_weight", label: "LoRA weight", sample: "0.4, 0.7, 1.0" },
      ];
    }
    function loadXyPrefs() {
      try {
        const d = JSON.parse(localStorage.getItem(XY_PREF_KEY) || "null");
        if (d && typeof d === "object") return d;
      } catch {}
      return { xAxis: "cfg", xVals: "4, 6, 8", yAxis: "steps", yVals: "16, 24" };
    }
    function saveXyPrefs() {
      try {
        localStorage.setItem(XY_PREF_KEY, JSON.stringify({
          xAxis: $("cm-xy-x-axis")?.value || "cfg",
          xVals: $("cm-xy-x-vals")?.value || "4, 6, 8",
          yAxis: $("cm-xy-y-axis")?.value || "steps",
          yVals: $("cm-xy-y-vals")?.value || "16, 24",
        }));
      } catch {}
    }
    function updateXyCount() {
      const expand = window.SLMultitaskerQoL?.expandXYGrid;
      if (!expand) return null;
      const g = expand($("cm-xy-x-axis")?.value || "cfg", $("cm-xy-x-vals")?.value || "", $("cm-xy-y-axis")?.value || "steps", $("cm-xy-y-vals")?.value || "");
      const info = $("cm-xy-info");
      if (info) {
        if (!g.total) info.textContent = "Enter at least one value for X and Y.";
        else if (g.total > 16) info.textContent = `${g.xValues.length} × ${g.yValues.length} = ${g.total} images — warning: large grids take longer.`;
        else info.textContent = `${g.xValues.length} × ${g.yValues.length} = ${g.total} images`;
      }
      if ($("cm-xy-run")) $("cm-xy-run").disabled = xyRunning || !g.total;
      return g;
    }
    function renderXyMatrix() {
      const host = $("cm-xy-matrix");
      if (!host) return;
      if (!xyGridData || !xyGridData.total) {
        host.innerHTML = `<div class="dim" style="padding:18px;text-align:center">Configure X and Y values above, then click Run Grid.</div>`;
        return;
      }
      const cols = xyGridData.xValues.length;
      const headRow = `<div class="cm-xy-corner">${esc(xyGridData.yAxis)} \\ ${esc(xyGridData.xAxis)}</div>` +
        xyGridData.xValues.map(v => `<div class="cm-xy-hdr mono">${esc(v)}</div>`).join("");
      const bodyRows = xyGridData.yValues.map((yv, yi) => {
        const rowHdr = `<div class="cm-xy-hdr cm-xy-rhdr mono">${esc(yv)}</div>`;
        const cellsHtml = xyGridData.xValues.map((xv, xi) => {
          const cell = xyGridData.cells[yi * cols + xi];
          if (cell.item) {
            return `<div class="cm-xy-cell is-done" data-xy-idx="${yi * cols + xi}">` +
              `<img src="${esc(viewUrl(cell.item))}" alt="${esc(xyGridData.xAxis)}=${esc(xv)} ${esc(xyGridData.yAxis)}=${esc(yv)}" loading="lazy">` +
              `<div class="cm-xy-acts">` +
                `<button type="button" data-xy-apply="${yi * cols + xi}" title="Apply parameters to generator">Use</button>` +
                `<button type="button" data-xy-save="${yi * cols + xi}" title="Add to Recent gallery">To gallery</button>` +
              `</div></div>`;
          }
          const st = cell.status === "running" ? "Running…" : cell.status === "error" ? (cell.err || "Error") : "Queued";
          return `<div class="cm-xy-cell is-${esc(cell.status || "queued")}"><span class="dim mono">${esc(st)}</span></div>`;
        }).join("");
        return rowHdr + cellsHtml;
      }).join("");
      host.style.gridTemplateColumns = `minmax(72px, 100px) repeat(${cols}, minmax(110px, 1fr))`;
      host.innerHTML = headRow + bodyRows;
    }
    function openXYPlot() {
      const dlg = $("cm-xy-box"); if (!dlg) return;
      const axes = getXyAxesMeta();
      const optsHtml = axes.map(a => `<option value="${esc(a.id)}">${esc(a.label)}</option>`).join("");
      const p = loadXyPrefs();
      if ($("cm-xy-x-axis")) { $("cm-xy-x-axis").innerHTML = optsHtml; $("cm-xy-x-axis").value = p.xAxis; }
      if ($("cm-xy-y-axis")) { $("cm-xy-y-axis").innerHTML = optsHtml; $("cm-xy-y-axis").value = p.yAxis; }
      if ($("cm-xy-x-vals")) $("cm-xy-x-vals").value = p.xVals;
      if ($("cm-xy-y-vals")) $("cm-xy-y-vals").value = p.yVals;
      updateXyCount();
      renderXyMatrix();
      if (!dlg.open) dlg.showModal();
    }
    async function runXYPlot() {
      const g = updateXyCount();
      if (!g || !g.total || xyRunning) return;
      saveXyPrefs();
      const fixedSeed = settings.seed !== "" && Number.isFinite(Number(settings.seed)) && Number(settings.seed) >= 0
        ? Math.floor(Number(settings.seed))
        : Math.floor(Math.random() * 2147483647);
      xyGridData = {
        ...g,
        cells: g.cells.map(c => ({ ...c, status: "queued", item: null, err: "" })),
      };
      xyRunning = true;
      xyCancel = false;
      if ($("cm-xy-run")) $("cm-xy-run").disabled = true;
      if ($("cm-xy-stop")) $("cm-xy-stop").hidden = false;
      renderXyMatrix();
      for (let i = 0; i < xyGridData.cells.length; i++) {
        if (xyCancel) break;
        const cell = xyGridData.cells[i];
        cell.status = "running";
        renderXyMatrix();
        if ($("cm-xy-info")) $("cm-xy-info").textContent = `Running ${i + 1} / ${xyGridData.cells.length} (${cell.xAxis}=${cell.xVal}, ${cell.yAxis}=${cell.yVal})…`;
        const overrides = { ...cell.overrides, batchSize: 1 };
        if (overrides.seed == null) overrides.seed = fixedSeed;
        try {
          const item = await runImageJob({
            paramOverrides: overrides,
            skipGalleryAppend: true,
            skipAttachments: true,
            onStatus: () => {},
          });
          if (item) {
            cell.item = { ...item, ...overrides };
            cell.status = "done";
          } else {
            cell.status = xyCancel ? "queued" : "error";
            cell.err = xyCancel ? "Stopped" : "Cancelled";
          }
        } catch (err) {
          cell.status = "error";
          cell.err = (err?.message || "Failed").slice(0, 60);
        }
        renderXyMatrix();
      }
      xyRunning = false;
      if ($("cm-xy-run")) $("cm-xy-run").disabled = false;
      if ($("cm-xy-stop")) $("cm-xy-stop").hidden = true;
      const doneCount = xyGridData.cells.filter(c => c.status === "done").length;
      if ($("cm-xy-info")) $("cm-xy-info").textContent = xyCancel ? `Stopped (${doneCount}/${xyGridData.cells.length} completed)` : `Done — ${doneCount}/${xyGridData.cells.length} generated (base seed ${fixedSeed})`;
    }
    $("cm-xy-open")?.addEventListener("click", openXYPlot);
    $("cm-xy-close")?.addEventListener("click", () => { xyCancel = true; $("cm-xy-box")?.close(); });
    $("cm-xy-run")?.addEventListener("click", runXYPlot);
    $("cm-xy-stop")?.addEventListener("click", () => { xyCancel = true; $("cm-stop-job")?.click(); });
    ["cm-xy-x-axis", "cm-xy-y-axis"].forEach(id => $(id)?.addEventListener("change", () => {
      const meta = getXyAxesMeta().find(a => a.id === $(id).value);
      const valEl = $(id === "cm-xy-x-axis" ? "cm-xy-x-vals" : "cm-xy-y-vals");
      if (meta && valEl) valEl.placeholder = meta.sample;
      updateXyCount();
    }));
    ["cm-xy-x-vals", "cm-xy-y-vals"].forEach(id => $(id)?.addEventListener("input", updateXyCount));
    $("cm-xy-matrix")?.addEventListener("click", e => {
      const appBtn = e.target.closest?.("[data-xy-apply]");
      if (appBtn && xyGridData) {
        const cell = xyGridData.cells[Number(appBtn.dataset.xyApply)];
        if (cell?.item) {
          for (const [k, v] of Object.entries(cell.overrides || {})) {
            if (k === "lora_weight") {
              const target = (settings.loras || []).find(l => l.enabled !== false) || settings.loras?.[0];
              if (target) { target.strengthModel = target.strengthClip = target.strength = Number(v); }
            } else if (k in settings) {
              settings[k] = v;
            }
          }
          if (cell.item.seed != null) settings.seed = cell.item.seed;
          saveSettings();
          syncForm();
          $("cm-xy-box")?.close();
          toast(`Applied ${cell.xAxis}=${cell.xVal}, ${cell.yAxis}=${cell.yVal}`);
        }
        return;
      }
      const saveBtn = e.target.closest?.("[data-xy-save]");
      if (saveBtn && xyGridData) {
        const cell = xyGridData.cells[Number(saveBtn.dataset.xySave)];
        if (cell?.item) {
          gallery = [cell.item, ...gallery.filter(x => x.filename !== cell.item.filename)].slice(0, 60);
          saveGallery();
          renderGallery();
          toast("Added to Recent gallery");
        }
        return;
      }
      const img = e.target.closest?.(".cm-xy-cell.is-done img");
      if (img && xyGridData) {
        const wrap = img.closest("[data-xy-idx]");
        const cell = wrap ? xyGridData.cells[Number(wrap.dataset.xyIdx)] : null;
        if (cell?.item) openLightbox(cell.item);
      }
    });
    window.__cmOpenXYPlot = openXYPlot;

    $("cm-portrait-list")?.addEventListener("click", async e => {
      const b = e.target.closest("[data-cid]"); if (!b) return;
      const dlg = $("cm-portrait-box");
      try {
        const resp = await fetch(viewUrl({ filename: dlg.dataset.filename, subfolder: dlg.dataset.subfolder, type: dlg.dataset.type }));
        if (!resp.ok) throw new Error("Could not fetch image from ComfyUI.");
        const blob = await resp.blob();
        await window.SLMultitasker.setCharacterAvatar(b.dataset.cid, blob);
        dlg.close(); toast("Character portrait updated");
      } catch (err) { toast(err.message); }
    });
    const cmLb = $("cm-lightbox");
    const cmStage = $("cm-lb-stage");
    const cmImg = $("cm-lb-img");
    $("cm-lb-close")?.addEventListener("click", () => cmLb?.close());
    cmLb?.addEventListener("click", e => { if (e.target === cmLb) cmLb.close(); });
    cmLb?.addEventListener("close", () => {
      try { $("cm-lb-vid")?.pause(); } catch {}
      applyCmLbTransform(true);
    });
    $("cm-lb-zoom-in")?.addEventListener("click", () => stepCmLbZoom(0.5));
    $("cm-lb-zoom-out")?.addEventListener("click", () => stepCmLbZoom(-0.5));
    $("cm-lb-zoom-fit")?.addEventListener("click", () => applyCmLbTransform(true));
    const stepLb = (dir) => {
      const list = filteredGallery().map(x => x.item), shown = list.includes(cmLbCurrentItem) ? list : gallery;
      const idx = shown.indexOf(cmLbCurrentItem);
      if (idx < 0) return;
      const next = shown[idx + dir];
      if (next) openLightbox(next);
    };
    $("cm-lb-prev")?.addEventListener("click", () => stepLb(-1));
    $("cm-lb-next")?.addEventListener("click", () => stepLb(1));
    $("cm-lb-copy-prompt")?.addEventListener("click", () => {
      if (cmLbCurrentItem?.prompt) navigator.clipboard?.writeText(cmLbCurrentItem.prompt).then(() => toast("Prompt copied")).catch(() => {});
    });
    $("cm-lb-copy-seed")?.addEventListener("click", () => {
      if (cmLbCurrentItem?.seed != null && cmLbCurrentItem.seed !== "") {
        navigator.clipboard?.writeText(String(cmLbCurrentItem.seed)).then(() => toast("Seed copied")).catch(() => {});
      }
    });
    $("cm-lb-reuse")?.addEventListener("click", () => {
      if (!cmLbCurrentItem) return;
      reuseGalleryItemSettings(cmLbCurrentItem);
      cmLb?.close();
    });
    $("cm-lb-save")?.addEventListener("click", e => {
      if (cmLbCurrentItem) saveFromButton(cmLbCurrentItem, e.currentTarget);
    });
    $("cm-lb-dl")?.addEventListener("click", () => {
      if (cmLbCurrentItem) downloadImage(cmLbCurrentItem).catch(err => toast(err.message));
    });
    $("cm-lb-inpaint")?.addEventListener("click", () => {
      if (!cmLbCurrentItem) return;
      const im = cmLbCurrentItem;
      cmLb?.close();
      sendGalleryItemToInpaint(im);
    });
    $("cm-lb-4k")?.addEventListener("click", () => {
      if (!cmLbCurrentItem) return;
      const im = cmLbCurrentItem;
      cmLb?.close();
      makeLargeFromButton(im);
    });
    $("cm-lb-upscale")?.addEventListener("click", () => {
      if (!cmLbCurrentItem) return;
      const im = cmLbCurrentItem;
      cmLb?.close();
      reuseGalleryItemSettings(im, "");
      settings.upscaleEnabled = true;
      if (!settings.upscaleModel && mergedLists().upscaleModels.length) settings.upscaleModel = mergedLists().upscaleModels[0];
      saveSettings(); syncForm();
      if ($("cm-up-details")) $("cm-up-details").open = true;
      $("cm-gen")?.click();
    });
    cmStage?.addEventListener("wheel", e => {
      if ($("cm-lb-vid") && !$("cm-lb-vid").hidden) return;
      e.preventDefault();
      stepCmLbZoom(e.deltaY < 0 ? 0.35 : -0.35);
    }, { passive: false });
    cmImg?.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      cmLbZoom.dragging = true;
      cmLbZoom.moved = false;
      cmLbZoom.startX = e.clientX;
      cmLbZoom.startY = e.clientY;
      cmLbZoom.baseTx = cmLbZoom.tx;
      cmLbZoom.baseTy = cmLbZoom.ty;
      cmStage?.classList.add("is-panning");
      try { cmImg.setPointerCapture(e.pointerId); } catch {}
    });
    cmImg?.addEventListener("pointermove", e => {
      if (!cmLbZoom.dragging) return;
      const dx = e.clientX - cmLbZoom.startX;
      const dy = e.clientY - cmLbZoom.startY;
      if (Math.hypot(dx, dy) > 4) cmLbZoom.moved = true;
      if (cmLbZoom.scale > 1.01) {
        cmLbZoom.tx = cmLbZoom.baseTx + dx;
        cmLbZoom.ty = cmLbZoom.baseTy + dy;
        applyCmLbTransform(false);
      }
    });
    const endCmDrag = () => {
      if (!cmLbZoom.dragging) return;
      const wasClick = !cmLbZoom.moved;
      cmLbZoom.dragging = false;
      cmStage?.classList.remove("is-panning");
      if (wasClick) stepCmLbZoom(0, true);
    };
    cmImg?.addEventListener("pointerup", endCmDrag);
    cmImg?.addEventListener("pointercancel", endCmDrag);
    cmLb?.addEventListener("keydown", e => {
      if (e.key === "ArrowLeft") { e.preventDefault(); stepLb(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepLb(1); }
      else if (e.key === "+" || e.key === "=") { e.preventDefault(); stepCmLbZoom(0.5); }
      else if (e.key === "-") { e.preventDefault(); stepCmLbZoom(-0.5); }
      else if (e.key === "0") { e.preventDefault(); applyCmLbTransform(true); }
    });
    $("cm-portrait-close")?.addEventListener("click", () => $("cm-portrait-box").close());
    syncForm();
  }

  function openChatModal(initialPrompt = "") {
    const dlg = $("cm-chat-box");
    if (!dlg) return;
    $("cm-chat-prompt").value = initialPrompt;
    $("cm-chat-size").value = `${settings.width}x${settings.height}`;
    dlg.showModal();
    $("cm-chat-prompt").focus();
  }

  window.addEventListener("sl-view", e => {
    clearInterval(queueTimer);
    if (e.detail === "images") {
      refreshDiscovery(false);
      queueTimer = setInterval(() => { if (lastStatus?.reachable && !generatingJob) refreshQueueLive(); }, 4000);
    } else {
      clearInterval(logTimer);
    }
  });
  window.addEventListener("sl-downloads-done", async e => {
    const done = e.detail || [];
    if (done.some(j => j.subfolder && j.subfolder !== "strata")) {
      await refreshDiscovery(true);
      const vaeDone = done.find(j => j.subfolder === "vae" && j.names?.[0]);
      if (vaeDone) {
        const fname = vaeDone.names[0];
        const f = Fams();
        const activeFam = f && settings.checkpoint ? f.resolveModelMeta("checkpoints", settings.checkpoint, modelMetaMap())?.family : "";
        const hint = $("cm-vae-hint");
        if (hint) { hint.hidden = true; hint.textContent = ""; }
        if (f && (!settings.vae || settings.vae === "default") && f.classifyVaeByName(fname) === f.vaeGroupForFamily(activeFam)) {
          settings.vae = fname;
          if ($("cm-vae")) $("cm-vae").value = fname;
          saveSettings();
          toast(`Selected ${fname} for ${f.getFamily(activeFam).short}`);
        }
      }
    }
  });

  function matchInstalledModel(candidates, query) {
    const q = String(query || "").trim();
    if (!q || !Array.isArray(candidates) || !candidates.length) return "";
    const low = q.toLowerCase();
    const stem = s => String(s || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "").toLowerCase();
    return candidates.find(c => c.toLowerCase() === low)
      || candidates.find(c => c.split(/[\\/]/).pop().toLowerCase() === low)
      || candidates.find(c => stem(c) === stem(q))
      || "";
  }

  function sendToImages(opts = {}) {
    const lists = mergedLists();
    const actions = [];
    if (opts.replacePrompt || opts.prompt != null) {
      settings.prompt = String(opts.prompt ?? "");
      actions.push("prompt");
    }
    if (opts.appendTriggers) {
      const nextP = mergeTriggersIntoPrompt(settings.prompt, opts.appendTriggers);
      if (nextP !== settings.prompt) {
        settings.prompt = nextP;
        if (!actions.includes("triggers")) actions.push("triggers");
      }
    }
    if (opts.negative != null) settings.negative = String(opts.negative);
    if (opts.checkpoint) {
      const ck = matchInstalledModel(lists.checkpoints, opts.checkpoint);
      if (ck) {
        const prevCk = settings.checkpoint;
        if (shouldUnloadModelChange(prevCk, ck)) scheduleComfyUnload("checkpoint");
        settings.checkpoint = ck;
        syncCheckpointPipelineState(prevCk, ck, lists, modelMetaMap(), Fams());
        actions.push("checkpoint");
      }
    }
    if (opts.addLora) {
      const loraName = matchInstalledModel(lists.loras, opts.addLora) || opts.addLora;
      const existing = settings.loras.find(l => l.name.toLowerCase() === loraName.toLowerCase());
      if (existing) existing.enabled = true;
      else settings.loras.push({ name: loraName, strengthModel: 0.8, strengthClip: 0.8, enabled: true });
      actions.push("LoRA");
    }
    if (opts.seed != null && opts.seed !== "" && Number.isFinite(Number(opts.seed))) settings.seed = Math.floor(Number(opts.seed));
    if (opts.steps != null && Number.isFinite(Number(opts.steps))) settings.steps = clampInt(opts.steps, 1, 150, settings.steps);
    if (opts.cfg != null && Number.isFinite(Number(opts.cfg))) settings.cfg = clampNum(opts.cfg, 0.1, 30, settings.cfg);
    if (opts.clipSkip != null && Number.isFinite(Number(opts.clipSkip))) settings.clipSkip = clampInt(opts.clipSkip, 1, 12, settings.clipSkip);
    if (opts.width != null && Number.isFinite(Number(opts.width))) settings.width = clampInt(opts.width, 64, 4096, settings.width);
    if (opts.height != null && Number.isFinite(Number(opts.height))) settings.height = clampInt(opts.height, 64, 4096, settings.height);
    if (opts.sampler && lists.samplers.includes(opts.sampler)) settings.sampler = opts.sampler;
    if (opts.scheduler && lists.schedulers.includes(opts.scheduler)) settings.scheduler = opts.scheduler;
    settings.mode = "simple";
    saveSettings();
    syncForm();
    window.SLMultitaskerModels?.show("images");
    setTimeout(() => { populateSelectors(); syncForm(); }, 80);
    toast(actions.length ? `Loaded ${actions.join(" + ")} into Images` : "Sent to Images tab");
  }

  window.SLMultitaskerComfy = {
    viewUrl,
    refreshDiscovery,
    parseImagineCommand,
    extractScenePrompt,
    runImageJob,
    stopImageJob,
    downloadImage,
    isUnsaved,
    saveToOutputs,
    openLightbox,
    openChatModal,
    sendToImages,
    shouldUnloadModelChange,
    openInImages: im => {
      if (im?.prompt) { settings.prompt = im.prompt; saveSettings(); syncForm(); }
      window.SLMultitaskerModels?.show("images");
    },
    useCheckpoint: name => {
      const vCls = Anim()?.classifyVideoModel?.(name, lookupAnyModelMeta(name, "checkpoints"));
      if (vCls && ["wan", "wan5b", "ltxv", "ltx25", "svd"].includes(vCls.engine)) {
        window.SLMultitaskerComfy?.useVideoAsset?.("checkpoints", name);
        return;
      }
      const prevCkpt = settings.checkpoint;
      if (shouldUnloadModelChange(prevCkpt, name)) scheduleComfyUnload("checkpoint");
      settings.checkpoint = name;
      syncCheckpointPipelineState(prevCkpt, name, mergedLists(), modelMetaMap(), Fams());
      saveSettings();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => populateSelectors(), 80);
    },
    useAdetailerModel: (name, targetHint = "face") => {
      const modelName = String(name || "").trim();
      if (!modelName) return;
      const tools = window.SLMultitaskerComfyTools;
      if (!Array.isArray(settings.adetailerPasses)) settings.adetailerPasses = [];
      const existing = settings.adetailerPasses.find(p => p && String(p.model || "").toLowerCase() === modelName.toLowerCase());
      if (existing) {
        existing.enabled = true;
      } else if (tools?.createDefaultAdetailerPass) {
        const pass = tools.createDefaultAdetailerPass(targetHint || "custom", [modelName], mergedLists().samModels || []);
        pass.model = modelName;
        settings.adetailerPasses.push(pass);
      } else {
        settings.adetailerPasses.push({ id: `ad_${Date.now().toString(36)}`, target: targetHint || "custom", label: targetHint || "Detail", enabled: true, model: modelName, denoise: 0.4, bboxThreshold: 0.5 });
      }
      settings.adetailerEnabled = true;
      settings.mode = "simple";
      syncAdetailerPassesFromMain();
      saveSettings(); syncForm();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => {
        populateSelectors(); renderAdetailerPasses(); syncToolBadges();
        const det = $("cm-ad-enable")?.closest("details");
        if (det) { det.open = true; det.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
      }, 90);
      toast(`Added ${modelName.split(/[\\/]/).pop()} to ADetailer`);
    },
    useSamModel: name => {
      const modelName = String(name || "").trim();
      if (!modelName) return;
      const tools = window.SLMultitaskerComfyTools;
      if (!Array.isArray(settings.adetailerPasses)) settings.adetailerPasses = [];
      if (!settings.adetailerPasses.length && tools?.createDefaultAdetailerPass) {
        settings.adetailerPasses.push(tools.createDefaultAdetailerPass("face", mergedLists().adetailerAll || [], mergedLists().samModels || []));
      }
      const changed = settings.adetailerPasses.some(p => shouldUnloadModelChange(p?.samModel, modelName));
      settings.adetailerPasses.forEach(p => { if (p) p.samModel = modelName; });
      if (changed) scheduleComfyUnload("SAM model");
      settings.adetailerEnabled = true;
      settings.mode = "simple";
      saveSettings(); syncForm();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => {
        populateSelectors(); renderAdetailerPasses(); syncToolBadges();
        const det = $("cm-ad-enable")?.closest("details");
        if (det) { det.open = true; det.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
      }, 90);
      toast(`Set SAM model to ${modelName.split(/[\\/]/).pop()}`);
    },
    useUpscaleModel: name => {
      const modelName = String(name || "").trim();
      if (!modelName) return;
      if (shouldUnloadModelChange(settings.upscaleModel, modelName)) scheduleComfyUnload("upscale model");
      settings.upscaleModel = modelName;
      settings.upscaleEnabled = true;
      settings.mode = "simple";
      saveSettings(); syncForm();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => {
        populateSelectors(); renderUpSizeInfo(); syncToolBadges();
        const det = $("cm-up-enable")?.closest("details");
        if (det) { det.open = true; det.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
      }, 90);
      toast(`Enabled upscaler: ${modelName.split(/[\\/]/).pop()}`);
    },
    useVae: name => {
      const modelName = String(name || "").trim();
      if (!modelName) return;
      if (shouldUnloadModelChange(settings.vae, modelName)) scheduleComfyUnload("VAE");
      settings.vae = modelName;
      settings.mode = "simple";
      saveSettings(); syncForm();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => { populateSelectors(); syncForm(); }, 90);
      toast(`Selected VAE: ${modelName.split(/[\\/]/).pop()}`);
    },
    useControlNet: name => {
      const modelName = String(name || "").trim();
      if (!modelName) return;
      if (shouldUnloadModelChange(settings.controlNetModel, modelName)) scheduleComfyUnload("ControlNet model");
      settings.controlNetModel = modelName;
      settings.controlNetEnabled = true;
      settings.mode = "simple";
      saveSettings(); syncForm();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => {
        populateSelectors(); syncToolBadges();
        const det = $("cm-cn-enable")?.closest("details");
        if (det) { det.open = true; det.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
      }, 90);
      toast(`Enabled ControlNet: ${modelName.split(/[\\/]/).pop()}`);
    },
    useEmbedding: (name, isNeg = false) => {
      const stem = String(name || "").split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i, "");
      if (!stem) return;
      const tok = `embedding:${stem}`;
      const key = isNeg ? "negative" : "prompt";
      const cur = String(settings[key] || "").trim();
      if (!cur.toLowerCase().includes(tok.toLowerCase())) {
        settings[key] = cur ? `${cur}, ${tok}` : tok;
      }
      settings.mode = "simple";
      saveSettings(); syncForm();
      window.SLMultitaskerModels?.show("images");
      setTimeout(() => { renderPromptLint(); $(isNeg ? "cm-negative" : "cm-prompt")?.focus(); }, 90);
      toast(`Added ${tok} to ${isNeg ? "negative" : "positive"} prompt`);
    },
    useVideoAsset: (kind, name, itemMeta = null) => {
      const modelName = String(name || "").trim();
      if (!modelName) return;
      const prevCtx = buildComfyPipelineCtx();
      const isAd = kind === "animatediff_models";
      const meta = (itemMeta && typeof itemMeta === "object" ? itemMeta : null) || lookupAnyModelMeta(modelName, kind);
      const vCls = !isAd && kind !== "clip_vision" && kind !== "text_encoders"
        ? Anim()?.classifyVideoModel?.(modelName, meta)
        : null;
      const field = kind === "clip_vision" ? "animClipVision" : kind === "text_encoders" ? "animClip" : "animModel";
      const label = kind === "clip_vision" ? "CLIP Vision model" : kind === "text_encoders" ? "text encoder" : isAd ? "AnimateDiff module" : "video model";
      if (shouldUnloadModelChange(settings[field], modelName)) scheduleComfyUnload(label);
      if (isAd) {
        settings.animEngine = "animatediff";
        settings[field] = modelName;
      } else if (vCls) {
        if (vCls.engine === "wan5b") settings.animEngine = "wan5bturbo";
        else if (vCls.engine === "ltx25") settings.animEngine = "ltx25";
        else if (vCls.engine === "wan" || vCls.engine === "ltxv" || vCls.engine === "svd") settings.animEngine = vCls.engine;
        if (Array.isArray(vCls.tasks) && vCls.tasks.length === 1) {
          settings.animTask = vCls.tasks[0];
        }
        settings[field] = modelName;
        if (lastVideoCaps?.localAssets) {
          const la = lastVideoCaps.localAssets;
          if (kind === "checkpoints" && Array.isArray(la.checkpoints) && !la.checkpoints.includes(modelName)) la.checkpoints.push(modelName);
          if (kind !== "checkpoints" && Array.isArray(la.allDiffusion) && !la.allDiffusion.includes(modelName)) la.allDiffusion.push(modelName);
        }
      } else {
        settings[field] = modelName;
      }
      if (meta && lastDisc) {
        lastDisc.modelMeta = lastDisc.modelMeta || {};
        const key = `${kind === "unet" ? "diffusion_models" : kind}:${modelName}`;
        if (!lastDisc.modelMeta[key]) {
          lastDisc.modelMeta[key] = {
            ...(lastDisc.modelMeta[key] || {}),
            civitaiBase: meta.civitaiBase || "",
            modelName: meta.modelName || "",
            versionName: meta.versionName || "",
            label: meta.label || meta.modelName || "",
          };
        }
      }
      settings.mode = "animate";
      saveSettings(); syncForm();
      maybeUnloadPipelineTransition(prevCtx, buildComfyPipelineCtx());
      window.SLMultitaskerModels?.show("images");
      refreshVideoCapabilities();
      setTimeout(() => { populateSelectors(); renderFieldGuides(); }, 90);
      toast(`Set ${label}: ${modelName.split(/[\\/]/).pop()}`);
    },
    openCompare,
    openXYPlot: () => window.__cmOpenXYPlot?.(),
    exportWorkflowBundle,
    importWorkflowBundle,
    handleDroppedImage,
    openTagManager: () => openTagManagerFn?.(),
    getGallery: () => gallery,
    ensureReady: onStatus => ensureComfyReady(onStatus, true),
    refresh: refreshDiscovery,
    getState: () => ({ disc: lastDisc, status: lastStatus, settings }),
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
