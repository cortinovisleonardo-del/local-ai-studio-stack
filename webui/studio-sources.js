// SL Multitasker: Installed ComfyUI model inventory + multi-source showcase searcher & user gallery explorer.
(() => {
  // ---------- pure testable helpers ----------
  const PICKLE_EXTS = new Set([".ckpt", ".pt", ".pth", ".bin"]);
  const MODEL_EXTS = new Set([".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".sft"]);
  const ARCHIVE_EXTS = new Set([".zip"]);
  const COMFY_SUBFOLDERS = [
    "checkpoints", "loras", "vae", "controlnet",
    "upscale_models", "text_encoders", "clip",
    "embeddings", "diffusion_models", "unet",
    "clip_vision", "animatediff_models", "animatediff_motion_lora",
    "hypernetworks", "style_models", "ipadapter",
    "poses", "wildcards", "workflows",
    "ultralytics", "sams", "adetailer",
  ];

  function classifyModelFormat(filename) {
    const fn = String(filename || "").toLowerCase();
    const dot = fn.lastIndexOf(".");
    const ext = dot >= 0 ? fn.slice(dot) : "";
    if (ext === ".safetensors" || ext === ".sft") return { ext, safe: true, pickle: false, archive: false, label: "SAFETENSORS" };
    if (ext === ".gguf") return { ext, safe: true, pickle: false, archive: false, label: "GGUF" };
    if (ext === ".onnx") return { ext, safe: true, pickle: false, archive: false, label: "ONNX" };
    if (ARCHIVE_EXTS.has(ext)) return { ext, safe: true, pickle: false, archive: true, label: "ZIP" };
    if (PICKLE_EXTS.has(ext)) return { ext, safe: false, pickle: true, archive: false, label: "PICKLE" };
    return { ext, safe: false, pickle: false, archive: false, label: ext.replace(".", "").toUpperCase() || "FILE" };
  }

  const EXTRA_COMFY_SUBFOLDERS = ["latent_upscale_models", "background_removal", "vae_approx"];
  const KNOWN_PATH_SUBFOLDERS = {
    checkpoints: "checkpoints",
    loras: "loras",
    lora: "loras",
    vae: "vae",
    controlnet: "controlnet",
    upscale_models: "upscale_models",
    upscalers: "upscale_models",
    esrgan: "upscale_models",
    text_encoders: "text_encoders",
    text_encoder: "text_encoders",
    clip: "clip",
    embeddings: "embeddings",
    diffusion_models: "diffusion_models",
    unet: "unet",
    clip_vision: "clip_vision",
    animatediff_models: "animatediff_models",
    animatediff_motion_lora: "animatediff_motion_lora",
    hypernetworks: "hypernetworks",
    style_models: "style_models",
    ipadapter: "ipadapter",
    poses: "poses",
    wildcards: "wildcards",
    workflows: "workflows",
    ultralytics: "ultralytics",
    sams: "sams",
    adetailer: "adetailer",
    latent_upscale_models: "latent_upscale_models",
    background_removal: "background_removal",
    vae_approx: "vae_approx",
  };
  const DIFFUSION_HINT_RE = /(?:^|[\s_/|.,(\[-])(wan(?:2[._-]?\d)?|wan[-_\s]?video|ltx[-_\s]?[12v]?|ltxv|flux(?:[._-]?1|dev|schnell|kontext)?|sdxl|sd[-_\s]?3(?:[._-]?5)?|sd[-_\s]?1[._-]?5|pony|illustrious|noobai|chroma|hidream|hunyuan[-_\s]?video|cogvideo|mochi[-_\s]?1?|minimax[-_\s]?h\d|hailuo|lumina|auraflow|kolors|krea|qwen[-_\s]?image|z[-_\s]?image|anima|svd|stable[-_\s]?video|i2v|t2v|ti2v|fl2va?|v2v|text[-_\s]?to[-_\s]?video|image[-_\s]?to[-_\s]?video|diffusion[-_\s]?model|unet|transformer)(?:$|[\s_/|.,)\]-])/i;
  const STANDALONE_DIFFUSION_RE = /(?:^|[\s_/|.,(\[-])(wan(?:2[._-]?\d)?|wan[-_\s]?video|ltx[-_\s]?[12v]?|ltxv|flux(?:[._-]?1|dev|schnell|kontext)?|sd[-_\s]?3(?:[._-]?5)?|chroma|hidream|hunyuan[-_\s]?video|cogvideo|mochi[-_\s]?1?|minimax[-_\s]?h\d|hailuo|lumina|auraflow|qwen[-_\s]?image|z[-_\s]?image|trellis|pixal3d|hunyuan3d|tripo(?:sr)?|i2v|t2v|ti2v|fl2va?|v2v)(?:$|[\s_/|.,)\]-])/i;

  function classifyComfySubfolder(modelType = "", filename = "", meta = {}) {
    const mt = String(modelType || "").toLowerCase().trim();
    const fp = String(meta.path || filename || "").replace(/\\/g, "/");
    const fn = fp.split("/").pop().toLowerCase();
    const isGguf = fn.endsWith(".gguf");
    const tagStr = Array.isArray(meta.tags) ? meta.tags.map(t => String(t || "")).join(" ") : String(meta.tags || "");
    const primaryMeta = [meta.title, meta.versionName, meta.baseModel, tagStr, mt].filter(Boolean).join(" ").toLowerCase();
    const allMeta = `${primaryMeta} ${String(meta.description || "").slice(0, 400)}`.toLowerCase();
    const combined = `${fn} ${primaryMeta}`.trim();
    const source = String(meta.source || "").toLowerCase();

    // 1. Explicit subfolder inside repository path
    const dirParts = fp.split("/").slice(0, -1).map(p => p.toLowerCase()).filter(Boolean);
    for (let i = dirParts.length - 1; i >= 0; i--) {
      const part = dirParts[i];
      if (Object.prototype.hasOwnProperty.call(KNOWN_PATH_SUBFOLDERS, part)) {
        const mapped = KNOWN_PATH_SUBFOLDERS[part];
        if (isGguf && (mapped === "diffusion_models" || mapped === "unet")) {
          return { folder: "unet", reason: "GGUF diffusion model path → unet/" };
        }
        if (isGguf && (mapped === "text_encoders" || mapped === "clip")) {
          return { folder: "clip", reason: "GGUF text encoder path → clip/" };
        }
        return { folder: mapped, reason: `Matched repo folder ${part}/` };
      }
    }

    // 2. Explicit add-on / helper model types & filename markers
    if (mt === "motion_lora" || /motion[_-]lora|v\d+_lora_/.test(fn)) return { folder: "animatediff_motion_lora", reason: "AnimateDiff motion LoRA" };
    if (/^(lora|locon|dora|lycoris)$/.test(mt) || /(?:^|[_\-/.\s])lora(?:s)?(?:$|[_\-/.\s])/.test(fn)) return { folder: "loras", reason: "LoRA adapter" };
    if (/^(motionmodule|animatediff|motion_module)$/.test(mt) || /mm_sd|animatediff|v\d+_sd\d+_mm/.test(fn)) return { folder: "animatediff_models", reason: "AnimateDiff motion module" };
    if (mt === "hypernetwork") return { folder: "hypernetworks", reason: "Hypernetwork" };
    if (/^(aestheticgradient|style_model|stylemodel)$/.test(mt)) return { folder: "style_models", reason: "Style model" };
    if (mt === "ipadapter" || /ip[-_]?adapter/.test(fn)) return { folder: "ipadapter", reason: "IP-Adapter" };
    if (/^(poses?|pose)$/.test(mt)) return { folder: "poses", reason: "Pose reference" };
    if (/^(wildcards?|wildcard)$/.test(mt)) return { folder: "wildcards", reason: "Wildcards" };
    if (/^(workflows?|workflow)$/.test(mt)) return { folder: "workflows", reason: "Workflow" };
    if (/birefnet|rmbg|ben2|inspyrenet|isnet/.test(fn) || /background[_ -]?remov/.test(primaryMeta)) return { folder: "background_removal", reason: "Background removal model" };
    if (/latent[-_\s]?upscal|latent[-_\s]?spatial[-_\s]?upscal/.test(`${fn} ${primaryMeta}`)) return { folder: "latent_upscale_models", reason: "Latent upscaler" };
    if (/taesd|taef1|taehv|vae[_-]approx/.test(fn)) return { folder: "vae_approx", reason: "Tiny preview VAE" };
    if (mt === "clip_vision" || /clip[-_ ]?vision|sigclip|dino[-_]?v[23]|image[_-]?encoder/.test(fn)) return { folder: "clip_vision", reason: "CLIP Vision encoder" };
    if (/^(sam|sams|segment_anything)$/.test(mt) || /(^|[_\-/])sam(?:2|_vit|_hq|_b|_l|_h)|mobile_sam|fastsam/.test(fn)) return { folder: "sams", reason: "SAM segmentation model" };
    if (/^(adetailer|ultralytics|yolo|bbox|segm|detection)$/.test(mt) || /yolov\d|yoloseg|adetailer|eyeful|deepfashion|mediapipe|(?:face|hand|person)_yolo/.test(fn)) return { folder: "ultralytics", reason: "ADetailer / YOLO detector" };
    if (/controlnet|t2i-adapter/.test(mt) || /controlnet|control[_-]v11|control[_-]lora|t2i[-_]adapter/.test(fn)) return { folder: "controlnet", reason: "ControlNet / T2I-Adapter" };
    if (/upscaler|esrgan/.test(mt) || /upscal|esrgan|ultrasharp|animesharp|realesrgan|swinir|remacri|nomos\d|seedvr|\b[248]x[-_]/.test(fn)) return { folder: "upscale_models", reason: "Upscaler model" };
    if (/textualinversion|embedding/.test(mt) || /embed|easynegative|badhand|ng_deepnegative|verybadimagenegative/.test(fn)) return { folder: "embeddings", reason: "Textual inversion embedding" };

    // 3. Text encoders / CLIP (including GGUF T5/UMT5/CLIP encoders)
    const isTxtEnc = (
      mt === "text_encoder" || mt === "clip"
      || /t5xxl|umt5|t5[-_]v1|byt5|clip[-_][lgh]|text[-_]?enc|gemma.*with[-_]proj|llava[-_]llama3|[_-]txt[_.-]/.test(fn)
      || (!isGguf && /qwen[_-]?(?:2[._]5|3(?:[._]5)?)[_-]?(?:vl|\d+(?:\.\d+)?b)/.test(fn))
    );
    if (isTxtEnc && !/mmproj/.test(fn)) {
      return isGguf
        ? { folder: "clip", reason: "GGUF text encoder → clip/" }
        : { folder: "text_encoders", reason: "Text encoder → text_encoders/" };
    }

    // 4. VAE (avoid matching checkpoints that merely say baked_vae / with_vae / no_vae)
    if (mt === "vae" || (/(?:^|[_\-/.\s])vae(?:$|[_\-/.\s])|audio[-_]vae/.test(fn) && !/(?:baked|with|no|in)[_-]?vae|vae[_-]?(?:baked|fix)/.test(fn))) {
      return { folder: "vae", reason: "VAE" };
    }

    // 5. 3D generation models
    if (/(?:^|[_\-/.\s])(trellis|pixal3d|hunyuan3d|tripo(?:sr)?)(?:$|[_\-/.\s])/.test(combined) || mt === "text-to-3d" || mt === "image-to-3d") {
      return { folder: "diffusion_models", reason: "3D generation model" };
    }

    // 6. GGUF routing: distinguish diffusion/video GGUFs (→ unet/) from LLM GGUFs (→ strata/)
    if (isGguf) {
      if (/mmproj/.test(fn)) return { folder: "strata", reason: "LLM vision projector (mmproj)" };
      if (
        DIFFUSION_HINT_RE.test(combined)
        || DIFFUSION_HINT_RE.test(fp)
        || (source === "civitai" && (mt === "checkpoint" || mt === "diffusion_model" || mt === "unet"))
        || /^(diffusion_model|unet|text-to-image|image-to-image|text-to-video|image-to-video|video-to-video)$/.test(mt)
      ) {
        return { folder: "unet", reason: "GGUF image/video model → unet/ (UnetLoaderGGUF)" };
      }
      return { folder: "strata", reason: "LLM GGUF → SL Multitasker models/" };
    }

    // 7. Standalone diffusion/video models vs classic checkpoints
    if (mt === "diffusion_model" || mt === "unet" || /(?:^|[_\-/.\s])(unet|transformer)(?:$|[_\-/.\s])/.test(fn)) {
      return { folder: "diffusion_models", reason: "Diffusion / UNet model" };
    }
    if (STANDALONE_DIFFUSION_RE.test(combined) || /^(text-to-video|image-to-video|video-to-video)$/.test(mt)) {
      if (/all[-_]?in[-_]?one|\baio\b|baked[-_]?vae|with[-_]?vae/.test(`${fn} ${primaryMeta}`)) {
        return { folder: "checkpoints", reason: "All-in-one checkpoint (includes VAE/CLIP)" };
      }
      return { folder: "diffusion_models", reason: "Standalone video/diffusion model → diffusion_models/" };
    }

    // 8. Classic all-in-one checkpoints
    if (mt === "checkpoint" || mt === "ckpt") return { folder: "checkpoints", reason: "Checkpoint" };
    if (/lora/.test(primaryMeta) && !/checkpoint/.test(mt)) return { folder: "loras", reason: "LoRA (from metadata)" };
    if (STANDALONE_DIFFUSION_RE.test(allMeta) && !/sdxl|sd\s*1\.5|pony|illustrious|noobai|svd/.test(primaryMeta)) {
      return { folder: "diffusion_models", reason: "Video/diffusion model (from description)" };
    }
    return { folder: "checkpoints", reason: "Default checkpoint folder" };
  }

  function suggestComfySubfolder(modelType, filename = "", meta = {}) {
    return classifyComfySubfolder(modelType, filename, meta).folder;
  }

  function parseGithubRepoInput(input) {
    const s = String(input || "").trim();
    const m = s.match(/^(?:https?:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git|\/.*)?$/i);
    if (!m || !s.includes("/")) return "";
    return m[1];
  }

  function isAllowedDownloadHost(urlStr) {
    try {
      const u = new URL(String(urlStr || ""));
      if (u.protocol !== "https:") return false;
      const h = u.hostname.toLowerCase();
      return [
        "huggingface.co", "hf.co",
        "civitai.red", "civitai.com",
        "api.github.com", "github.com",
        "objects.githubusercontent.com", "release-assets.githubusercontent.com",
        "www.modelscope.cn", "modelscope.cn",
        "hub.opencsg.com", "opencsg.com",
        "gitlab.com", "archive.org",
        "cdn.jsdelivr.net",
      ].includes(h);
    } catch {
      return false;
    }
  }

  function normalizeTriggerList(raw, limit = 16) {
    const list = Array.isArray(raw) ? raw : String(raw || "").split(/[,\n]+/);
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const s = String(item || "").trim();
      if (!s || s.length > 90) continue;
      const low = s.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      out.push(s);
      if (out.length >= limit) break;
    }
    return out;
  }

  function cleanModelDescription(raw, maxLen = 1200) {
    let s = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
    if (!s) return "";
    if (s.startsWith("---\n")) {
      const endFm = s.indexOf("\n---", 4);
      if (endFm > 0 && endFm < 8000) s = s.slice(endFm + 4).trimStart();
    }
    s = s
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" }[e.toLowerCase()] || " "))
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|#|\/)[^)]*\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1");
    const lines = [];
    for (const rawLine of s.split("\n")) {
      let ln = rawLine.trim();
      if (!ln || /^[-=*_|:\s]{3,}$/.test(ln)) continue;
      ln = ln.replace(/[-=_]{3,}/g, " ").replace(/^#{1,6}\s+/, "").replace(/^>\s*/, "").replace(/[*_]{2,3}([^*_]+)[*_]{2,3}/g, "$1").replace(/\s+/g, " ").trim();
      if (!ln || /^(null|none|n\/a|readme|model card)$/i.test(ln)) continue;
      lines.push(ln);
    }
    let out = lines.join("\n").replace(/\n{2,}/g, "\n").trim();
    if (out.length > maxLen) {
      out = out.slice(0, maxLen).replace(/\s+\S*$/, "").replace(/[,;·:\-\s]+$/, "") + "…";
    }
    return out;
  }

  function normalizeVersionList(raw) {
    if (!Array.isArray(raw)) return [];
    const safeUrl = u => /^https:\/\//i.test(String(u || "")) ? String(u) : "";
    const out = [];
    const seen = new Set();
    for (const v of raw) {
      if (!v || typeof v !== "object") continue;
      const vid = String(v.id || "");
      if (vid && seen.has(vid)) continue;
      if (vid) seen.add(vid);
      out.push({
        id: vid,
        name: String(v.name || (vid ? `Version ${vid}` : "Default")),
        baseModel: String(v.baseModel || ""),
        publishedAt: String(v.publishedAt || "").slice(0, 10),
        description: cleanModelDescription(v.description || "", 1000),
        triggerWords: normalizeTriggerList(v.triggerWords, 20),
        thumbnail: safeUrl(v.thumbnail),
        files: Array.isArray(v.files) ? v.files : null,
        sizes: Array.isArray(v.sizes) ? v.sizes : [],
      });
    }
    return out;
  }

  function normalizeSourceResult(raw = {}, source = "hf") {
    const versions = normalizeVersionList(raw.versions);
    const v0 = versions[0] || null;
    const isCiv = (raw.source || source) === "civitai";
    return {
      id: String(raw.id || ""),
      source: raw.source || source,
      platform: String(raw.platform || ""),
      versionId: String((isCiv && v0?.id) || raw.versionId || ""),
      versionName: String((isCiv && v0?.name) || raw.versionName || ""),
      title: String(raw.title || raw.name || raw.id || ""),
      author: String(raw.author || ""),
      type: String(raw.type || ""),
      baseModel: String((isCiv && v0 ? v0.baseModel : raw.baseModel) || ""),
      downloads: Number(raw.downloads) || 0,
      likes: Number(raw.likes) || 0,
      thumbsDown: Number(raw.thumbsDown) || 0,
      comments: Number(raw.comments) || 0,
      favorites: Number(raw.favorites) || 0,
      rating: Number(raw.rating) || 0,
      ratingCount: Number(raw.ratingCount) || 0,
      allowCommercialUse: Array.isArray(raw.allowCommercialUse) ? raw.allowCommercialUse.map(String) : [],
      updated: String((isCiv && v0 ? v0.publishedAt : raw.updated) || "").slice(0, 10),
      thumbnail: /^https:\/\//i.test(String((isCiv && v0 ? v0.thumbnail : raw.thumbnail) || "")) ? String((isCiv && v0 ? v0.thumbnail : raw.thumbnail)) : "",
      nsfw: Boolean(raw.nsfw),
      gated: Boolean(raw.gated),
      url: /^https:\/\//i.test(String(raw.url || "")) ? String(raw.url) : "",
      description: cleanModelDescription(isCiv && v0 ? v0.description : (raw.description || ""), 1200),
      triggerWords: normalizeTriggerList(isCiv && v0 ? v0.triggerWords : raw.triggerWords, 20),
      versions,
      versionsCount: Number(raw.versionsCount) || versions.length,
      tags: Array.isArray(raw.tags) ? raw.tags.map(t => String(t || "")) : (Array.isArray(raw.topics) ? raw.topics.map(t => String(t || "")) : []),
      subfolder: String(raw.subfolder || "checkpoints"),
    };
  }

  function normalizeGalleryItem(raw = {}) {
    const safeUrl = u => /^https:\/\//i.test(String(u || "")) ? String(u) : "";
    const meta = raw.meta && typeof raw.meta === "object" ? raw.meta : {};
    const stats = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
    let width = Number(raw.width) || 0;
    let height = Number(raw.height) || 0;
    let baseWidth = Number(raw.baseWidth) || 0;
    let baseHeight = Number(raw.baseHeight) || 0;
    if (typeof meta.size === "string") {
      const m = meta.size.match(/^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i);
      if (m) {
        const mw = Number(m[1]) || 0;
        const mh = Number(m[2]) || 0;
        if (!width) width = mw;
        if (!height) height = mh;
        if (!baseWidth) baseWidth = mw;
        if (!baseHeight) baseHeight = mh;
      }
    }
    const rawSeed = raw.seed !== undefined && raw.seed !== null && raw.seed !== ""
      ? raw.seed
      : (meta.seed !== undefined && meta.seed !== null ? meta.seed : "");
    const prompt = String(raw.prompt ?? meta.prompt ?? "");
    const resources = Array.isArray(raw.resources)
      ? raw.resources.filter(r => r && (r.name || r.versionName)).map(r => ({
        name: String(r.name || r.type || "Resource"),
        versionName: String(r.versionName || ""),
        type: String(r.type || ""),
      }))
      : [];
    const isLocal = Boolean(raw.isLocal);
    return {
      id: String(raw.id || ""),
      url: safeUrl(raw.url) || String(raw.localUrl || ""),
      thumb: safeUrl(raw.thumb) || safeUrl(raw.url) || String(raw.localUrl || ""),
      mediaType: raw.mediaType === "video" ? "video" : "image",
      width,
      height,
      baseWidth,
      baseHeight,
      nsfw: Boolean(raw.nsfw),
      author: String(raw.author || raw.username || ""),
      reactions: Number(raw.reactions ?? stats.reactions) || 0,
      comments: Number(raw.comments ?? stats.comments) || 0,
      prompt,
      negative: String(raw.negative ?? meta.negativePrompt ?? meta.negative ?? ""),
      seed: rawSeed,
      steps: Number(raw.steps ?? meta.steps) || 0,
      cfg: Number(raw.cfg ?? meta.cfgScale ?? meta.cfg) || 0,
      sampler: String(raw.sampler ?? meta.sampler ?? ""),
      scheduler: String(raw.scheduler ?? meta.scheduler ?? ""),
      clipSkip: Number(raw.clipSkip ?? meta.clipSkip) || 0,
      model: String(raw.model ?? meta.model ?? ""),
      resources,
      metaStatus: prompt ? "loaded" : (isLocal ? "none" : "idle"),
      metaNote: "",
      metaError: "",
      triggers: normalizeTriggerList(raw.triggers ?? raw.triggerWords, 14),
      postUrl: safeUrl(raw.postUrl),
      isLocal,
    };
  }

  function filterSourceFiles(files, extFilter = "", includeArchives = false) {
    const list = Array.isArray(files) ? files : [];
    const wantExt = extFilter.toLowerCase();
    return list.filter(f => {
      const name = String(f?.name || "").toLowerCase();
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot) : "";
      if (!MODEL_EXTS.has(ext) && !(includeArchives && ARCHIVE_EXTS.has(ext))) return false;
      if (wantExt && ext !== wantExt) return false;
      return true;
    });
  }

  function filterUpdatesAgainstInstalled(item, upd, allItems) {
    if (!upd || !Array.isArray(upd.newerVersions) || !upd.newerVersions.length) {
      return upd ? { ...upd, hasUpdate: false, latestVersion: null, newerVersions: [] } : null;
    }
    const mid = String(item?.civitaiModelId || upd.modelId || "").trim();
    const list = Array.isArray(allItems) ? allItems : [];
    const sibIds = new Set();
    const sibNames = new Set();
    const sibShas = new Set();
    const sibDates = [];
    const curKey = item && (item.subfolder || item.relPath || item.name)
      ? `${item.subfolder || ""}:${item.relPath || item.name || ""}`
      : "";
    const curPath = String(item?.path || "");
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;

    if (mid) {
      for (const sib of list) {
        if (!sib || sib === item) continue;
        if (curPath && sib.path && String(sib.path) === curPath) continue;
        const sibKey = sib.subfolder || sib.relPath || sib.name
          ? `${sib.subfolder || ""}:${sib.relPath || sib.name || ""}`
          : "";
        if (curKey && sibKey && sibKey === curKey) continue;
        if (String(sib.civitaiModelId || "").trim() !== mid) continue;
        const sVid = String(sib.civitaiVersionId || "").trim();
        const sName = String(sib.versionName || "").trim().toLowerCase();
        const sSha = String(sib.sha256 || "").trim().toUpperCase();
        const sPub = String(sib.publishedAt || "").trim().slice(0, 10);
        if (sVid) sibIds.add(sVid);
        if (sName) sibNames.add(sName);
        if (sSha) sibShas.add(sSha);
        if (dateRe.test(sPub)) sibDates.push(sPub);
      }
    }

    const remaining = upd.newerVersions.filter(v => {
      if (!v) return false;
      const vId = String(v.id || "").trim();
      const vName = String(v.name || "").trim().toLowerCase();
      const vPub = String(v.publishedAt || "").trim().slice(0, 10);
      if (vId && sibIds.has(vId)) return false;
      if (vName && sibNames.has(vName)) return false;
      const files = Array.isArray(v.files) ? v.files : [];
      if (files.some(f => f?.sha && sibShas.has(String(f.sha).trim().toUpperCase()))) return false;
      if (dateRe.test(vPub) && sibDates.some(sd => sd > vPub)) return false;
      return true;
    });

    return {
      ...upd,
      hasUpdate: remaining.length > 0,
      latestVersion: remaining[0] || null,
      newerVersions: remaining,
      alreadyInstalledLatest: remaining.length === 0 && upd.newerVersions.length > 0,
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      COMFY_SUBFOLDERS,
      classifyModelFormat,
      classifyComfySubfolder,
      suggestComfySubfolder,
      parseGithubRepoInput,
      isAllowedDownloadHost,
      normalizeTriggerList,
      cleanModelDescription,
      normalizeSourceResult,
      normalizeGalleryItem,
      filterSourceFiles,
      filterUpdatesAgainstInstalled,
    };
  }
  if (typeof document === "undefined") return;

  // ---------- browser UI ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const GB = 2 ** 30;
  const size = b => !b ? "size unknown" : b >= GB ? (b / GB).toFixed(2) + " GB" : Math.max(1, Math.round(b / 2 ** 20)) + " MB";
  const compact = n => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n || 0);
  const helper = (p, body) => window.SLMultitaskerModels ? window.SLMultitaskerModels.helper(p, body) : Promise.reject(new Error("Helper unavailable"));
  const toast = msg => window.SLMultitasker?.toast?.(msg);
  const copyText = (txt, msg = "Copied") => navigator.clipboard?.writeText(String(txt || "")).then(() => toast(msg)).catch(() => {});

  const SOURCE_META = {
    all: { label: "All 11 sites", short: "All", region: "Global", color: "#2ee59d" },
    civitai: { label: "Civitai", short: "Civitai", region: "US", color: "#38bdf8" },
    hf: { label: "Hugging Face", short: "Hugging Face", region: "US/EU", color: "#fbbf24" },
    github: { label: "GitHub", short: "GitHub", region: "US", color: "#a78bfa" },
    modelscope: { label: "ModelScope", short: "ModelScope · CN", region: "China", color: "#f97316" },
    opencsg: { label: "OpenCSG", short: "OpenCSG · CN", region: "China", color: "#fb7185" },
    seaart: { label: "SeaArt", short: "SeaArt · SG", region: "Singapore", color: "#2dd4bf" },
    civarchive: { label: "CivArchive", short: "CivArchive", region: "Global", color: "#c084fc" },
    openmodeldb: { label: "OpenModelDB", short: "OpenModelDB", region: "Global", color: "#4ade80" },
    kaggle: { label: "Kaggle", short: "Kaggle", region: "US", color: "#60a5fa" },
    gitlab: { label: "GitLab", short: "GitLab · EU", region: "Europe", color: "#fb923c" },
    archive: { label: "Archive.org", short: "Archive.org", region: "US", color: "#94a3b8" },
  };
  const EXTRA_SOURCE_IDS = new Set(["modelscope", "opencsg", "seaart", "civarchive", "openmodeldb", "kaggle", "gitlab", "archive"]);
  let activeSource = "hf-gguf"; // "all" | "hf-gguf" | "hf-image" | "civitai" | "github" | EXTRA_SOURCE_IDS
  const srcSiteFilter = new Set();
  let lastSiteStats = null;
  let items = [], nextCursor = "", details = new Map(), opened = new Set(), blurNsfw = true;
  let invFilter = "all", invQuery = "", invData = null;
  let invSort = "name", invView = "grid", invLimit = 24, srcLimit = 0;
  let invSelectMode = false;
  const invSelected = new Set();
  let invLastShown = [];
  let invLastFiltered = [];
  const invPicksCache = new Map(); // cat -> { ts, items, sourceNote }
  let invPicksOpen = true;
  let invPicksHideInstalled = false;
  let invPicksReqToken = 0;
  try {
    invSort = localStorage.getItem("sl_multitasker_inv_sort") || "name";
    invView = localStorage.getItem("sl_multitasker_inv_view") === "list" ? "list" : "grid";
    invPicksOpen = localStorage.getItem("sl_multitasker_inv_picks_open") !== "0";
    invPicksHideInstalled = localStorage.getItem("sl_multitasker_inv_picks_hide") === "1";
    const il = localStorage.getItem("sl_multitasker_inv_limit");
    if (il !== null && Number.isFinite(Number(il)) && Number(il) >= 0) invLimit = Number(il);
    const sl = localStorage.getItem("sl_multitasker_src_limit");
    if (sl !== null && Number.isFinite(Number(sl)) && Number(sl) >= 0) srcLimit = Number(sl);
  } catch {}
  const selectedVersions = new Map(); // modelKey -> active versionId
  const imageMetaCache = new Map(); // imageId -> payload from /sources/image-meta
  const imageMetaInflight = new Map(); // imageId -> Promise
  const expandedDescs = new Set();
  const srcDescCache = new Map();
  const srcDescQueue = [];
  const srcDescInflight = new Set();
  let srcDescActive = 0;
  let srcDescObserver = null;
  let invEnrichRunning = false;
  let invEnrichStop = false;
  let invEnrichDone = 0;
  let invEnrichTotal = 0;
  let invAutoStarted = false;
  const invRematchOpen = new Set(); // stable modelKey strings showing inline custom search
  const invRematchDraft = new Map(); // stable modelKey -> typed search query draft
  const invEnrichBusy = new Set(); // stable modelKey strings currently fetching
  const invUpdates = new Map(); // stable modelKey -> /comfy/model-updates payload
  const invUpdBusy = new Set(); // stable modelKey strings checking updates
  let invUpdCheckRunning = false;
  let invUpdCheckStop = false;
  let invUpdDone = 0;
  let invUpdTotal = 0;
  let invUpdActive = null; // { key, entry, data }
  let searchAnimOnly = false;
  let searchQuickTag = "";

  function invModelKey(x) {
    return `${x?.subfolder || ""}:${x?.relPath || x?.name || ""}`;
  }

  function findInvItemByKey(key) {
    const list = invData?.items || [];
    return list.find(it => invModelKey(it) === key) || null;
  }

  try { blurNsfw = localStorage.getItem("sl_multitasker_blur_nsfw") !== "0"; } catch {}

  function initials(title) {
    const words = String(title || "M").replace(/[^a-zA-Z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "AI";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  function renderDescBlock(desc, key, extraCls = "src-desc") {
    const clean = cleanModelDescription(desc || "", 1200);
    if (!clean) return "";
    const isExp = expandedDescs.has(key);
    const needsToggle = clean.length > 155 || clean.includes("\n");
    return `<div class="src-desc-wrap">
      <div class="${extraCls}${isExp ? " expanded" : ""}">${esc(clean)}</div>
      ${needsToggle ? `<button type="button" class="src-desc-more" data-toggle-desc="${esc(key)}">${isExp ? "Show less" : "Read more"}</button>` : ""}
    </div>`;
  }

  function applyFetchedDesc(key, desc) {
    const clean = cleanModelDescription(desc || "", 1200);
    srcDescCache.set(key, clean);
    for (const m of items) {
      if (`${m.source}:${m.id}` === key && !m.description && clean) m.description = clean;
    }
    const slot = document.querySelector(`.src-desc-slot[data-desc-slot="${CSS.escape(key)}"]`);
    if (slot) slot.innerHTML = clean ? renderDescBlock(clean, key, "src-desc") : "";
  }

  let srcDescHelperOk = true;
  function pumpSrcDescQueue() {
    while (srcDescActive < 2 && srcDescQueue.length) {
      const task = srcDescQueue.shift();
      if (!task || srcDescCache.has(task.key) || srcDescInflight.has(task.key)) continue;
      if (!srcDescHelperOk) { srcDescCache.set(task.key, ""); continue; }
      srcDescInflight.add(task.key);
      srcDescActive++;
      helper(`/sources/description?source=${encodeURIComponent(task.source)}&id=${encodeURIComponent(task.id)}`)
        .then(res => {
          if (res?.unsupported) { srcDescHelperOk = false; return applyFetchedDesc(task.key, ""); }
          return applyFetchedDesc(task.key, res?.description || "");
        })
        .catch(err => {
          if (/501|404|405|not implemented|helper/i.test(String(err?.message || err))) srcDescHelperOk = false;
          srcDescCache.set(task.key, "");
        })
        .finally(() => {
          srcDescInflight.delete(task.key);
          srcDescActive--;
          pumpSrcDescQueue();
        });
    }
  }

  function scheduleLazyDescriptions() {
    const list = $("src-list");
    if (!list) return;
    srcDescObserver?.disconnect();
    const targets = [...list.querySelectorAll(".src-card[data-fetch-desc]")];
    if (!targets.length) return;
    const enqueueEl = card => {
      const key = card.dataset.fetchDesc;
      const source = card.dataset.descSrc;
      const id = card.dataset.descId;
      if (!key || !source || !id) return;
      if (srcDescCache.has(key)) {
        const cached = srcDescCache.get(key);
        if (cached) applyFetchedDesc(key, cached);
        return;
      }
      if (!srcDescInflight.has(key) && !srcDescQueue.some(t => t.key === key)) {
        srcDescQueue.push({ key, source, id });
        pumpSrcDescQueue();
      }
    };
    if (typeof IntersectionObserver !== "undefined") {
      srcDescObserver = new IntersectionObserver(entries => {
        for (const ent of entries) {
          if (ent.isIntersecting) {
            srcDescObserver?.unobserve(ent.target);
            enqueueEl(ent.target);
          }
        }
      }, { rootMargin: "160px 0px" });
      targets.forEach(t => srcDescObserver.observe(t));
    } else {
      targets.slice(0, 6).forEach(enqueueEl);
    }
  }

  function renderTriggerBar(triggers, sendBtnHtml) {
    const list = normalizeTriggerList(triggers, 8);
    if (!list.length) return "";
    const joined = list.join(", ");
    return `<div class="src-triggers">
      <span class="src-triggers-lbl">Triggers</span>
      ${list.map(t => `<button type="button" class="src-trig-tok" data-copy-trig="${esc(t)}" title="Click to copy trigger word">${esc(t)}</button>`).join("")}
      <button type="button" class="quiet src-trig-act" data-copy-trig="${esc(joined)}">Copy</button>
      ${sendBtnHtml || `<button type="button" class="quiet src-trig-act" data-send-trig="${esc(joined)}">Send to Images</button>`}
    </div>`;
  }

  let lastSyncedSource = "";
  function syncSourcePanels() {
    const isLegacyHf = activeSource === "hf-gguf";
    const isAll = activeSource === "all";
    const isCiv = activeSource === "civitai";
    const legacyEls = [$("m-form"), $("m-range"), $("m-filters"), $("m-safety-filters"), $("m-msg"), $("m-list"), $("m-more")];
    legacyEls.forEach(el => { if (el) el.hidden = !isLegacyHf; });
    const extBox = $("src-panel");
    if (extBox) extBox.hidden = isLegacyHf;
    document.querySelectorAll("#src-tabs button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.src === activeSource)));
    const siteSel = $("src-site-select");
    if (siteSel) {
      siteSel.value = EXTRA_SOURCE_IDS.has(activeSource) ? activeSource : "";
      siteSel.classList.toggle("is-active", EXTRA_SOURCE_IDS.has(activeSource));
    }
    const civOpts = $("src-civitai-opts");
    if (civOpts) civOpts.hidden = !(isCiv || isAll);
    const civAdv = $("src-civitai-adv");
    if (civAdv) civAdv.hidden = !(isCiv || isAll);
    const civSort = $("src-civ-sort");
    if (civSort) {
      civSort.querySelectorAll("[data-all-only]").forEach(opt => { opt.hidden = !isAll; });
      if (isAll && lastSyncedSource !== "all" && civSort.value === "Most Downloaded") {
        civSort.value = "Balanced";
      } else if (!isAll && civSort.value === "Balanced") {
        civSort.value = "Most Downloaded";
      }
    }
    const hfOpts = $("src-hf-opts");
    if (hfOpts) hfOpts.hidden = !(activeSource === "hf-image" || isAll);
    const hfSort = $("src-hf-sort");
    if (hfSort) hfSort.hidden = isAll;
    const ghOpts = $("src-gh-opts");
    if (ghOpts) ghOpts.hidden = activeSource !== "github";
    lastSyncedSource = activeSource;
    const q = $("src-q");
    if (q) {
      const meta = SOURCE_META[activeSource];
      q.placeholder = isAll
        ? "Search all 11 model sites at once (e.g. wan 2.2, flux, lora, upscaler)…"
        : isCiv
          ? "Search civitai.red (keyword, or paste model URL / id:12345)"
          : activeSource === "github"
            ? "Search GitHub or paste owner/repo"
            : meta
              ? `Search ${meta.label} (${meta.region})…`
              : "Search Hugging Face image models (e.g. flux, sdxl, lora)";
    }
    updateSrcResetVisibility();
    window.SLMultitaskerModels?.syncTabScope?.();
  }

  function hasActiveSearchFilters() {
    if (searchAnimOnly || searchQuickTag) return true;
    if (($("src-q")?.value || "").trim()) return true;
    if (activeSource === "civitai" || activeSource === "all") {
      return Boolean(
        ($("src-civ-type")?.value && $("src-civ-type").value !== "All") ||
        ($("src-civ-base")?.value && $("src-civ-base").value !== "All") ||
        ($("src-civ-sort")?.value && !["Most Downloaded", "Balanced"].includes($("src-civ-sort").value)) ||
        ($("src-civ-period")?.value && $("src-civ-period").value !== "AllTime") ||
        ($("src-civ-tag")?.value || "").trim() ||
        ($("src-civ-user")?.value || "").trim() ||
        ($("src-civ-comm")?.value || "") ||
        $("src-civ-primary")?.checked ||
        ($("src-civ-nsfw") && !$("src-civ-nsfw").checked) ||
        (activeSource === "all" && $("src-hf-filter")?.value && $("src-hf-filter").value !== "safetensors")
      );
    }
    if (activeSource === "hf-image") {
      return Boolean($("src-hf-filter")?.value && $("src-hf-filter").value !== "safetensors");
    }
    return false;
  }

  function updateSrcResetVisibility() {
    const btn = $("src-reset-filters");
    if (btn) btn.hidden = !hasActiveSearchFilters();
  }

  async function loadConfig() {
    try {
      const cfg = await helper("/sources/config");
      if (cfg?.unsupported) { window.__slSourcesUnsupported = true; srcDescHelperOk = false; }
      else { window.__slSourcesUnsupported = false; }
      if ($("cfg-comfy-dir")) $("cfg-comfy-dir").value = cfg.comfyInstallDir || "";
      if ($("cfg-comfy-models")) $("cfg-comfy-models").value = cfg.comfyModelsDir || "";
      if ($("cfg-comfy-port")) $("cfg-comfy-port").value = cfg.comfyPort || 8188;
      if ($("cfg-autostart")) $("cfg-autostart").checked = Boolean(cfg.autoStartComfy);
      const setKeyState = (id, has) => { const n = $(id); if (n) { n.textContent = has ? "Saved locally" : "Not set"; n.style.color = has ? "var(--good)" : ""; } };
      setKeyState("cfg-civitai-state", cfg.hasCivitaiKey);
      setKeyState("cfg-hf-state", cfg.hasHfToken);
      setKeyState("cfg-gh-state", cfg.hasGithubToken);
      if (cfg.authStatus) {
        authState.providers = cfg.authStatus;
        updateAuthIndicators();
      }
      const extraBox = $("cfg-extra-dirs");
      if (extraBox) {
        const entries = Object.entries(cfg.extraModelDirs || {});
        extraBox.innerHTML = entries.length
          ? `<div class="dim">extra_model_paths.yaml folders:</div>` + entries.map(([k, arr]) => `<div class="dim mono">${esc(k)}: ${esc(arr.join(", "))}</div>`).join("")
          : "";
      }
      return cfg;
    } catch {
      return null;
    }
  }

  // ---------- Accounts / OAuth Sign-In UI ----------
  function safeHttpUrl(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      return u.protocol === "https:" ? u.toString() : "";
    } catch {
      return "";
    }
  }
  const ALLOWED_OPEN_DOMAINS = [
    "github.com", "huggingface.co", "hf.co",
    "civitai.com", "civitai.red", "polyhaven.com",
    "modelscope.cn", "opencsg.com", "seaart.ai",
    "civarchive.com", "kaggle.com", "openmodeldb.info",
    "gitlab.com", "archive.org",
    "comfy.org", "arxiv.org", "reddit.com",
    "youtube.com", "youtu.be", "openrouter.ai",
    "ollama.com", "google.com", "openai.com",
    "anthropic.com", "groq.com", "deepseek.com",
    "x.ai", "mistral.ai", "together.ai",
    "fireworks.ai", "cohere.com", "perplexity.ai",
  ];
  function isAllowedOpenUrl(raw) {
    const safe = safeHttpUrl(raw);
    if (!safe || safe.length > 2048) return "";
    try {
      const host = new URL(safe).hostname.toLowerCase().replace(/\.+$/, "");
      return ALLOWED_OPEN_DOMAINS.some(d => host === d || host.endsWith("." + d)) ? safe : "";
    } catch {
      return "";
    }
  }
  async function openExternalUrl(raw) {
    const url = safeHttpUrl(raw);
    if (!url) return false;
    if (authState.runtime === "cloud" || !isAllowedOpenUrl(url)) {
      const win = window.open(url, "_blank", "noopener,noreferrer");
      if (!win) toast("Link blocked — right-click and copy the link address.");
      return Boolean(win);
    }
    try {
      const res = await helper("/api/auth/open-url", { url });
      if (res && res.ok === false) {
        toast("Could not open browser — right-click and copy the link address.");
        return false;
      }
      return true;
    } catch {
      const win = window.open(url, "_blank", "noopener,noreferrer");
      if (!win) toast("Link blocked — right-click and copy the link address.");
      return Boolean(win);
    }
  }
  const AUTH_META = {
    civitai: { ico: "CV", color: "#38bdf8", desc: "Download login-gated checkpoints, LoRAs & higher limits." },
    hf: { ico: "HF", color: "#fbbf24", desc: "Access gated Flux, Llama, and video models." },
    github: { ico: "GH", color: "#a78bfa", desc: "Higher rate limits for GitHub release downloads." },
  };
  const authState = {
    runtime: "local",
    providers: {},
    focusProvider: "",
    setupOpen: new Set(),
    busy: "",
    errors: {},
    popup: null,
    pollTimer: null,
    closeTimer: null,
  };

  function updateAuthIndicators() {
    const entries = Object.values(authState.providers || {});
    const connected = entries.filter(p => p?.connected);
    const dot = $("auth-open-dot");
    const lbl = $("auth-open-lbl");
    if (dot) dot.classList.toggle("is-on", connected.length > 0);
    if (lbl) lbl.textContent = connected.length ? `Accounts (${connected.length})` : "Sign in";
    const sum = $("cfg-accts-summary");
    if (sum) {
      sum.textContent = connected.length
        ? "Connected: " + connected.map(p => p.user ? `${p.label} (${p.user})` : p.label).join(" · ")
        : "Sign in with Civitai, Hugging Face, or GitHub instead of pasting API keys.";
    }
  }

  function stopAuthTimers() {
    if (authState.pollTimer) { clearInterval(authState.pollTimer); authState.pollTimer = null; }
    if (authState.closeTimer) { clearInterval(authState.closeTimer); authState.closeTimer = null; }
  }

  async function loadAuthStatus(silent = false) {
    try {
      const res = await helper("/api/auth/status");
      if (res && res.providers) {
        authState.runtime = res.runtime || "local";
        authState.providers = res.providers;
        updateAuthIndicators();
        const adv = $("auth-adv-details");
        if (adv) adv.hidden = authState.runtime === "cloud";
        const note = $("auth-runtime-note");
        if (note) {
          note.textContent = authState.runtime === "cloud"
            ? "Hosted preview mode: OAuth tokens stay in server memory for your session."
            : "Local helper mode: tokens are saved privately in studio-config.json and refresh automatically.";
        }
        if ($("auth-box")?.open) renderAuthDialog();
      }
      return res;
    } catch (err) {
      if (!silent) toast(err.message || "Could not check account status");
      return null;
    }
  }

  function renderAuthDialog() {
    const box = $("auth-list");
    if (!box) return;
    const order = ["civitai", "hf", "github"];
    box.innerHTML = order.map(pid => {
      const p = authState.providers[pid] || {
        provider: pid,
        label: pid === "hf" ? "Hugging Face" : pid === "github" ? "GitHub" : "Civitai",
        connected: false,
        mode: "none",
        user: "",
        keyVerified: false,
        clientConfigured: false,
        callbackUrl: "",
        setupUrl: "",
        envClientId: "",
      };
      const meta = AUTH_META[pid] || { ico: pid.toUpperCase().slice(0, 2), color: "#2ee59d", desc: "" };
      const dev = p.device && p.device.active ? p.device : null;
      const isFocus = authState.focusProvider === pid;
      const isBusy = authState.busy === pid;
      const errMsg = authState.errors[pid] || (p.device && p.device.status === "error" ? p.device.error : "") || (p.device && p.device.status === "expired" ? p.device.error : "");
      const useInlineKey = pid === "civitai" && !p.connected && !p.clientConfigured && authState.runtime === "local";
      const showSetup = authState.setupOpen.has(pid) && !p.connected && !useInlineKey;
      const showAdvOauth = authState.setupOpen.has(pid) && !p.connected && useInlineKey;

      let badgeHtml = `<span class="auth-badge">Not signed in</span>`;
      if (dev) badgeHtml = `<span class="auth-badge is-wait">Waiting for approval…</span>`;
      else if (p.connected && p.mode === "oauth") badgeHtml = `<span class="auth-badge is-on">${esc(p.user ? `Signed in · ${p.user}` : "Signed in")}</span>`;
      else if (p.connected && p.user) badgeHtml = `<span class="auth-badge is-on">${esc(`Connected · ${p.user}`)}</span>`;
      else if (p.connected && p.keyVerified) badgeHtml = `<span class="auth-badge is-on">Connected · Verified key</span>`;
      else if (p.connected) badgeHtml = `<span class="auth-badge is-on">Connected · API key</span>`;

      const acts = [];
      if (p.connected) {
        acts.push(`<button type="button" class="quiet" data-auth-logout="${esc(pid)}" ${isBusy ? "disabled" : ""}>Sign out</button>`);
      } else if (!dev) {
        if (useInlineKey) {
          acts.push(`<button type="button" class="quiet" data-auth-toggle-setup="${esc(pid)}">${showAdvOauth ? "Hide OAuth" : "OAuth app"}</button>`);
        } else {
          acts.push(`<button type="button" class="main-btn" data-auth-login="${esc(pid)}" ${isBusy ? "disabled" : ""}>${isBusy ? "Opening…" : `Sign in with ${esc(p.label)}`}</button>`);
          if (authState.runtime === "local") {
            acts.push(`<button type="button" class="quiet" data-auth-toggle-setup="${esc(pid)}">${showSetup ? "Hide setup" : (p.clientConfigured ? "OAuth app" : "Setup")}</button>`);
          } else if (!p.clientConfigured) {
            acts.push(`<button type="button" class="quiet" data-auth-toggle-setup="${esc(pid)}">${showSetup ? "Hide setup" : "Setup"}</button>`);
          }
        }
      }

      const inlineKeyHtml = useInlineKey ? `<div class="auth-setup">
        <p class="auth-setup-note">Sign in on Civitai using your personal API key (Civitai restricts OAuth apps to partners). Open <a class="src-ext-link" href="https://civitai.red/user/account#api-keys" data-auth-open="https://civitai.red/user/account#api-keys" target="_blank" rel="noopener noreferrer">civitai.red/user/account ↗</a> or <a class="src-ext-link" href="https://civitai.com/user/account#api-keys" data-auth-open="https://civitai.com/user/account#api-keys" target="_blank" rel="noopener noreferrer">civitai.com/user/account ↗</a>, scroll to <b>API Keys → + Add API key</b>, and paste it below.</p>
        <div class="row" style="gap:8px;align-items:center">
          <input type="password" class="grow" data-auth-inline-key="civitai" placeholder="Paste your Civitai API key…" autocomplete="off">
          <button type="button" class="main-btn" data-auth-connect-key="civitai" ${isBusy ? "disabled" : ""}>${isBusy ? "Verifying…" : "Verify & Connect"}</button>
        </div>
      </div>` : "";

      const devHtml = dev ? `<div class="auth-device">
        <div>Open <a class="src-ext-link" href="${esc(safeHttpUrl(dev.verificationUri))}" data-auth-open="${esc(safeHttpUrl(dev.verificationUri))}" target="_blank" rel="noopener noreferrer">${esc(dev.verificationUri)}</a> and enter this code:</div>
        <div class="row" style="gap:8px;align-items:center">
          <span class="auth-device-code">${esc(dev.userCode)}</span>
          <button type="button" class="quiet" data-auth-copy="${esc(dev.userCode)}">Copy code</button>
          <a class="quiet" href="${esc(safeHttpUrl(dev.verificationUri))}" data-auth-open="${esc(safeHttpUrl(dev.verificationUri))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;padding:6px 10px;border-radius:8px;border:1px solid var(--line)">Open GitHub</a>
          <span class="grow"></span>
          <button type="button" class="quiet" data-auth-dev-cancel="${esc(pid)}">Cancel</button>
        </div>
      </div>` : "";

      let setupHtml = "";
      if (showSetup || showAdvOauth) {
        const cbUrl = p.callbackUrl || `${location.origin}/auth/callback`;
        const setupLink = safeHttpUrl(p.setupUrl);
        if (authState.runtime === "cloud") {
          setupHtml = `<div class="auth-setup">
            <p class="auth-setup-note">Add <code>${esc(p.envClientId || `${pid.toUpperCase()}_CLIENT_ID`)}</code>${p.envClientSecret ? ` (and optional <code>${esc(p.envClientSecret)}</code>)` : ""} in <b>Settings → Secrets</b>, then click Sign in.</p>
            <div class="auth-cb-row"><code>${esc(cbUrl)}</code><button type="button" class="quiet" data-auth-copy="${esc(cbUrl)}">Copy URL</button></div>
            ${setupLink ? `<div class="auth-link-row"><a class="src-ext-link" href="${esc(setupLink)}" target="_blank" rel="noopener noreferrer">Open ${esc(p.label)} developer settings ↗</a><button type="button" class="quiet" data-auth-copy="${esc(setupLink)}">Copy URL</button></div>` : ""}
          </div>`;
        } else {
          const isDevFlow = p.flow === "device";
          setupHtml = `<div class="auth-setup">
            <p class="auth-setup-note">${isDevFlow
              ? `Create an OAuth App in ${esc(p.label)} settings, enable <b>Device Flow</b>, then paste its Client ID below (no secret needed).`
              : `One-time setup: create a free OAuth App in ${esc(p.label)} settings using the callback URL below, then paste the Client ID.`}</p>
            ${isDevFlow ? "" : `<div class="auth-cb-row"><code>${esc(cbUrl)}</code><button type="button" class="quiet" data-auth-copy="${esc(cbUrl)}">Copy URL</button></div>`}
            ${setupLink ? `<div class="auth-link-row"><a class="src-ext-link" href="${esc(setupLink)}" data-auth-open="${esc(setupLink)}" target="_blank" rel="noopener noreferrer">Open ${esc(p.label)} OAuth app settings ↗</a><button type="button" class="quiet" data-auth-copy="${esc(setupLink)}">Copy URL</button></div>` : ""}
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <label class="grow">Client ID<input type="text" data-auth-cid="${esc(pid)}" placeholder="Paste ${esc(p.label)} OAuth Client ID…" autocomplete="off"></label>
              ${isDevFlow ? "" : `<label class="grow">Client Secret <span class="dim">(optional)</span><input type="password" data-auth-csec="${esc(pid)}" placeholder="${p.hasClientSecret ? "Saved (leave blank to keep)" : "Optional for confidential apps"}" autocomplete="off"></label>`}
            </div>
            <div class="row" style="justify-content:flex-end;gap:6px">
              <button type="button" class="main-btn" data-auth-save-client="${esc(pid)}">Save &amp; Sign in</button>
            </div>
          </div>`;
        }
      }

      return `<div class="auth-card${isFocus ? " is-focus" : ""}${p.connected ? " is-on" : ""}" data-auth-card="${esc(pid)}">
        <div class="auth-card-top">
          <div class="auth-ico" style="--c:${meta.color}">${esc(meta.ico)}</div>
          <div class="auth-meta">
            <div class="auth-title-row"><span class="auth-name">${esc(p.label)}</span>${badgeHtml}</div>
            <div class="auth-desc">${esc(meta.desc)}</div>
          </div>
          <div class="auth-acts">${acts.join("")}</div>
        </div>
        ${inlineKeyHtml}
        ${devHtml}
        ${errMsg ? `<p class="auth-err" role="alert">${esc(errMsg)}</p>` : ""}
        ${setupHtml}
      </div>`;
    }).join("");
  }

  function startLocalAuthPolling(pid) {
    stopAuthTimers();
    const started = Date.now();
    authState.pollTimer = setInterval(async () => {
      if (Date.now() - started > 10 * 60 * 1000) {
        stopAuthTimers();
        authState.busy = "";
        renderAuthDialog();
        return;
      }
      const res = await loadAuthStatus(true);
      const p = res?.providers?.[pid];
      if (!p) return;
      if (p.connected) {
        stopAuthTimers();
        authState.busy = "";
        authState.errors[pid] = "";
        authState.setupOpen.delete(pid);
        renderAuthDialog();
        loadConfig();
        renderAuthRetryBanner();
        toast(`Signed in to ${p.label}${p.user ? ` as ${p.user}` : ""}`);
      } else if (p.device && (p.device.status === "error" || p.device.status === "expired")) {
        stopAuthTimers();
        authState.busy = "";
        authState.errors[pid] = p.device.error || "Sign-in did not complete.";
        renderAuthDialog();
      }
    }, 1200);
  }

  async function beginProviderSignIn(pid) {
    authState.errors[pid] = "";
    authState.busy = pid;
    renderAuthDialog();
    try {
      if (authState.runtime === "cloud") {
        const res = await fetch(`/api/auth/url?provider=${encodeURIComponent(pid)}`, { credentials: "include" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.url) {
          authState.busy = "";
          authState.errors[pid] = data.error || "Could not start sign-in.";
          if (data.configured === false) authState.setupOpen.add(pid);
          renderAuthDialog();
          return;
        }
        const safeUrl = safeHttpUrl(data.url);
        if (!safeUrl) throw new Error("Invalid provider URL");
        const popup = window.open(safeUrl, "oauth_popup", "width=600,height=720");
        if (!popup) {
          authState.busy = "";
          authState.errors[pid] = "Popups were blocked. Allow popups for this site and try again.";
          renderAuthDialog();
          return;
        }
        authState.popup = popup;
        stopAuthTimers();
        authState.closeTimer = setInterval(async () => {
          if (!popup.closed) return;
          stopAuthTimers();
          authState.popup = null;
          authState.busy = "";
          await loadAuthStatus(true);
          renderAuthDialog();
        }, 500);
        return;
      }

      const data = await helper("/api/auth/start", { provider: pid, openBrowser: false });
      if (!data || data.ok === false) {
        authState.busy = "";
        authState.errors[pid] = data?.error || "OAuth app setup required.";
        if (data?.configured === false) authState.setupOpen.add(pid);
        renderAuthDialog();
        return;
      }
      if (data.mode === "device") {
        authState.busy = "";
        await loadAuthStatus(true);
        startLocalAuthPolling(pid);
        return;
      }
      const safeUrl = safeHttpUrl(data.url);
      if (!safeUrl) throw new Error("Invalid provider URL");
      const popup = window.open(safeUrl, "slm_oauth", "width=600,height=720");
      if (!popup && !window.SLMultitaskerApp?.inApp) { // the app opens sign-ins in the normal browser
        authState.busy = "";
        authState.errors[pid] = "Popup was blocked by your browser. Click \"Allow popups\" and try again.";
        renderAuthDialog();
        return;
      }
      authState.busy = "";
      startLocalAuthPolling(pid);
    } catch (err) {
      authState.busy = "";
      authState.errors[pid] = err.message || "Could not start sign-in.";
      renderAuthDialog();
    }
  }

  function renderAuthRetryBanner() {
    const bar = $("auth-retry-banner");
    if (!bar) return;
    const jobsList = window.SLMultitaskerModels?.getJobs?.() || [];
    const retryable = jobsList.filter(j => (j.state === "error" || j.state === "cancelled") && window.SLMultitaskerModels?.hasRetryCapability?.(j));
    if (!retryable.length) {
      bar.hidden = true;
      bar.innerHTML = "";
      return;
    }
    const focusPid = authState.focusProvider || "";
    const matching = focusPid ? retryable.filter(j => (j.authSource || j.source) === focusPid) : retryable;
    const count = matching.length || retryable.length;
    bar.hidden = false;
    bar.innerHTML = `<span class="grow"><b>${count} failed download${count === 1 ? "" : "s"}</b> waiting in your queue</span>
      <button type="button" class="main-btn" data-auth-retry-failed="1">Retry ${count === retryable.length ? "all" : "failed"} (${count})</button>`;
  }

  async function openAuthDialog(focusProvider = "", opts = {}) {
    const pid = focusProvider === "huggingface" ? "hf" : focusProvider;
    authState.focusProvider = pid || "";
    const cfgDlg = $("src-cfg-box");
    if (cfgDlg?.open) cfgDlg.close();
    const dlg = $("auth-box");
    if (!dlg) return;
    await loadAuthStatus(true);
    const pObj = pid ? authState.providers[pid] : null;
    if (pid && pid !== "civitai" && pObj && !pObj.connected && !pObj.clientConfigured) {
      authState.setupOpen.add(pid);
    }
    renderAuthDialog();
    renderAuthRetryBanner();
    const adv = $("auth-adv-details");
    const shouldExpandAdv = Boolean(opts?.openAdvanced || (authState.runtime !== "cloud" && pid && pid !== "civitai" && pObj && !pObj.connected && !pObj.clientConfigured));
    if (adv && !adv.hidden) adv.open = shouldExpandAdv;
    if (!dlg.open) dlg.showModal();
    if (pid) {
      setTimeout(() => {
        const inlineInp = dlg.querySelector(`[data-auth-inline-key="${pid}"]`);
        if (inlineInp) { inlineInp.scrollIntoView({ block: "nearest", behavior: "smooth" }); inlineInp.focus(); return; }
        if (opts?.openAdvanced && adv && !adv.hidden) {
          const inp = $(`auth-key-${pid}`);
          if (inp) { inp.scrollIntoView({ block: "nearest", behavior: "smooth" }); inp.focus(); return; }
        }
        const card = dlg.querySelector(`[data-auth-card="${pid}"]`);
        card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }, 40);
    }
  }

  function invCategoryAccent(sub) {
    const s = String(sub || "").toLowerCase();
    if (s === "checkpoints") return "#2ee59d";
    if (s === "loras") return "#38bdf8";
    if (s === "vae") return "#a78bfa";
    if (s === "controlnet") return "#fbbf24";
    if (s === "embeddings") return "#f472b6";
    if (s === "diffusion_models" || s === "unet" || s === "animatediff_models") return "#fb923c";
    return "#94a3b8";
  }

  function invCleanTitle(x) {
    if (x.modelName) return String(x.modelName);
    return String(x.name || "").replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i, "").replace(/[_]+/g, " ").trim() || String(x.name || "");
  }

  function renderInvThumb(x, compactMode = false) {
    const accent = invCategoryAccent(x.subfolder);
    const title = invCleanTitle(x);
    const sub = (x.family && x.family !== "other" ? x.family : x.subfolder) || "model";
    const safeThumb = /^https:\/\//i.test(String(x.thumbnail || "")) ? String(x.thumbnail) : "";
    const fallback = `<div class="inv-monogram" style="--inv-accent:${accent}"><b>${esc(initials(title))}</b>${compactMode ? "" : `<small>${esc(sub)}</small>`}</div>`;
    if (safeThumb) {
      return `<div class="${compactMode ? "inv-mini-thumb" : "inv-thumb-wrap"}"><img src="${esc(safeThumb)}" alt="${esc(title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false;">${fallback.replace('class="inv-monogram"', 'class="inv-monogram" hidden')}</div>`;
    }
    return `<div class="${compactMode ? "inv-mini-thumb" : "inv-thumb-wrap"}">${fallback}</div>`;
  }

  function sortInvItems(arr) {
    const out = [...arr];
    if (invSort === "size") out.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    else if (invSort === "newest") out.sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0));
    else if (invSort === "category") out.sort((a, b) => String(a.subfolder).localeCompare(String(b.subfolder)) || invCleanTitle(a).localeCompare(invCleanTitle(b)));
    else out.sort((a, b) => invCleanTitle(a).localeCompare(invCleanTitle(b)));
    return out;
  }

  function applyMetaToLocalEntry(entry, meta) {
    if (!entry || !meta || typeof meta !== "object") return false;
    let changed = false;
    for (const k of [
      "family", "civitaiBase", "modelName", "versionName", "modelType",
      "author", "publishedAt", "thumbnail", "description",
      "civitaiModelId", "civitaiVersionId", "civitaiUrl", "matchType",
    ]) {
      if (meta[k] && entry[k] !== String(meta[k])) {
        entry[k] = String(meta[k]);
        changed = true;
      }
    }
    for (const nk of ["downloads", "likes", "searchedAt"]) {
      if (meta[nk] && Number(entry[nk] || 0) !== Number(meta[nk])) {
        entry[nk] = Number(meta[nk]) || 0;
        changed = true;
      }
    }
    if (Array.isArray(meta.triggerWords) && meta.triggerWords.length) {
      entry.triggerWords = normalizeTriggerList(meta.triggerWords, 16);
      changed = true;
    }
    if (typeof meta.notFound === "boolean" && entry.notFound !== meta.notFound) {
      entry.notFound = meta.notFound;
      changed = true;
    }
    return changed;
  }

  function getEffectiveUpdate(itemOrKey) {
    const item = typeof itemOrKey === "string" ? findInvItemByKey(itemOrKey) : itemOrKey;
    const key = typeof itemOrKey === "string" ? itemOrKey : (item ? invModelKey(item) : "");
    if (!key) return null;
    const raw = invUpdates.get(key);
    if (!raw) return null;
    return filterUpdatesAgainstInstalled(item, raw, invData?.items || []);
  }

  function countEffectiveUpdates() {
    let n = 0;
    for (const x of (invData?.items || [])) {
      if (getEffectiveUpdate(x)?.hasUpdate) n += 1;
    }
    return n;
  }

  function updateInvEnrichStatus() {
    const st = $("inv-enrich-status");
    const btn = $("inv-fetch-all");
    const updBtn = $("inv-check-updates");
    if (st) {
      if (invEnrichRunning) {
        st.hidden = false;
        st.textContent = `Looking up ${invEnrichDone}/${invEnrichTotal}…`;
      } else if (invUpdCheckRunning) {
        st.hidden = false;
        st.textContent = `Checking updates ${invUpdDone}/${invUpdTotal}…`;
      } else {
        const updCount = countEffectiveUpdates();
        if (updCount > 0) {
          st.hidden = false;
          st.textContent = `${updCount} ${updCount === 1 ? "update" : "updates"} available`;
        } else {
          st.hidden = true;
          st.textContent = "";
        }
      }
    }
    if (btn) btn.textContent = invEnrichRunning ? "Stop lookup" : "Fetch info";
    if (updBtn) updBtn.textContent = invUpdCheckRunning ? "Stop check" : "Check updates";
  }

  async function checkUpdatesForItem(key, refresh = false) {
    const x = findInvItemByKey(key);
    if (!x || !x.civitaiModelId || !x.civitaiVersionId) return null;
    invUpdBusy.add(key);
    try {
      const qs = new URLSearchParams({
        category: x.subfolder,
        relPath: x.relPath,
        modelId: String(x.civitaiModelId),
        versionId: String(x.civitaiVersionId),
      });
      if (refresh) qs.set("refresh", "1");
      const res = await helper(`/comfy/model-updates?${qs.toString()}`);
      if (res?.ok) invUpdates.set(key, res);
      return res;
    } catch {
      return null;
    } finally {
      invUpdBusy.delete(key);
      renderInventoryList();
    }
  }

  async function runInventoryUpdateCheck(forceAll = false) {
    if (invUpdCheckRunning) {
      invUpdCheckStop = true;
      updateInvEnrichStatus();
      return;
    }
    const list = invData?.items || [];
    const nowSec = Math.floor(Date.now() / 1000);
    const targets = [];
    list.forEach(x => {
      if (!x.civitaiModelId || !x.civitaiVersionId) return;
      const key = invModelKey(x);
      const prev = invUpdates.get(key);
      if (!forceAll && prev && prev.checkedAt && (nowSec - prev.checkedAt < 900)) return;
      targets.push(key);
    });
    if (!targets.length) {
      if (forceAll) toast("No Civitai-matched models to check for updates yet.");
      return;
    }
    invUpdCheckRunning = true;
    invUpdCheckStop = false;
    invUpdDone = 0;
    invUpdTotal = targets.length;
    updateInvEnrichStatus();
    let cursor = 0;
    const worker = async () => {
      while (!invUpdCheckStop && cursor < targets.length) {
        const key = targets[cursor++];
        await checkUpdatesForItem(key, forceAll);
        invUpdDone += 1;
        updateInvEnrichStatus();
      }
    };
    await Promise.all([worker(), worker()]);
    invUpdCheckRunning = false;
    invUpdCheckStop = false;
    updateInvEnrichStatus();
    if (forceAll) {
      const n = countEffectiveUpdates();
      toast(n ? `Found ${n} model ${n === 1 ? "update" : "updates"} available` : "All matched models are up to date.");
    }
  }

  function renderUpdateDialogSelection() {
    const ctx = invUpdActive;
    if (!ctx) return;
    const verSel = $("inv-upd-ver");
    const fileSel = $("inv-upd-file");
    const newer = ctx.data?.newerVersions || [];
    const chosenVer = newer.find(v => String(v.id) === String(verSel?.value || "")) || newer[0];
    if (!chosenVer) return;
    const files = Array.isArray(chosenVer.files) ? chosenVer.files : [];
    if (fileSel) {
      const curFileIdx = Math.max(0, Math.min(files.length - 1, Number(fileSel.dataset.forVer === String(chosenVer.id) ? fileSel.value : 0)));
      if (fileSel.dataset.forVer !== String(chosenVer.id)) {
        fileSel.dataset.forVer = String(chosenVer.id);
        fileSel.innerHTML = files.map((f, i) => `<option value="${i}" ${i === 0 ? "selected" : ""}>${esc(f.name)} · ${esc(size(f.size))}${f.pickle ? " (pickle)" : ""}</option>`).join("");
      }
      fileSel.value = String(curFileIdx);
    }
    const chosenFile = files[Number(fileSel?.value || 0)] || files[0];
    const metaEl = $("inv-upd-meta");
    if (metaEl) {
      const fmtLabel = chosenFile?.pickle ? "LEGACY PICKLE" : (chosenFile?.ext ? chosenFile.ext.replace(".", "").toUpperCase() : "");
      const parts = [
        chosenVer.baseModel ? glTerm(chosenVer.baseModel, chosenVer.baseModel) : "",
        chosenVer.publishedAt ? esc(`Released ${chosenVer.publishedAt}`) : "",
        chosenFile ? esc(size(chosenFile.size)) : "",
        fmtLabel ? glTerm(fmtLabel, chosenFile?.pickle ? "pickle" : fmtLabel) : "",
      ].filter(Boolean);
      metaEl.innerHTML = parts.join(" · ");
    }
    const descEl = $("inv-upd-desc");
    if (descEl) {
      const d = cleanModelDescription(chosenVer.description || "", 1000);
      descEl.hidden = !d;
      descEl.textContent = d;
    }
    const trigsEl = $("inv-upd-trigs");
    const trigs = normalizeTriggerList(chosenVer.triggerWords, 12);
    if (trigsEl) {
      trigsEl.hidden = !trigs.length;
      trigsEl.innerHTML = trigs.length
        ? `<span class="src-triggers-lbl">${esc(chosenVer.name)} triggers</span>` + trigs.map(t => `<span class="src-trig-tok">${esc(t)}</span>`).join("")
        : "";
    }
    const disableBtns = !chosenFile;
    if ($("inv-upd-side")) $("inv-upd-side").disabled = disableBtns;
    if ($("inv-upd-replace")) $("inv-upd-replace").disabled = disableBtns;
  }

  function openUpdateDialog(key) {
    const entry = findInvItemByKey(key);
    const data = getEffectiveUpdate(entry || key);
    const dlg = $("inv-update-box");
    if (!entry || !data?.hasUpdate || !dlg) return;
    invUpdActive = { key, entry, data };
    if ($("inv-upd-title")) $("inv-upd-title").textContent = `Update ${invCleanTitle(entry)}`;
    if ($("inv-upd-cur")) {
      const curBits = [
        entry.versionName || data.installedVersionName || "Current version",
        entry.civitaiBase || (entry.family && entry.family !== "other" ? entry.family.toUpperCase() : ""),
        size(entry.size),
        entry.name,
      ].filter(Boolean).join(" · ");
      $("inv-upd-cur").innerHTML = `<b>Installed:</b> ${esc(curBits)}`;
    }
    const verSel = $("inv-upd-ver");
    if (verSel) {
      verSel.innerHTML = (data.newerVersions || []).map(v => `<option value="${esc(v.id)}">${esc(v.name)}${v.baseModel ? ` · ${esc(v.baseModel)}` : ""}${v.publishedAt ? ` (${esc(v.publishedAt)})` : ""}</option>`).join("");
    }
    if ($("inv-upd-file")) $("inv-upd-file").dataset.forVer = "";
    if ($("inv-upd-status")) { $("inv-upd-status").hidden = true; $("inv-upd-status").textContent = ""; $("inv-upd-status").classList.remove("is-err"); }
    renderUpdateDialogSelection();
    if (!dlg.open) dlg.showModal();
  }

  async function startModelUpdate(mode) {
    const ctx = invUpdActive;
    if (!ctx) return;
    const newer = ctx.data?.newerVersions || [];
    const chosenVer = newer.find(v => String(v.id) === String($("inv-upd-ver")?.value || "")) || newer[0];
    const files = Array.isArray(chosenVer?.files) ? chosenVer.files : [];
    const chosenFile = files[Number($("inv-upd-file")?.value || 0)] || files[0];
    if (!chosenFile) return;
    const fmt = classifyModelFormat(chosenFile.name);
    if (fmt.pickle && !confirm(`${chosenFile.name} uses a legacy pickle format (${fmt.ext}). Only download pickle files from creators you trust.\n\nContinue?`)) return;
    if (mode === "replace" && !confirm(`Download "${chosenFile.name}" and replace "${ctx.entry.name}"?\n\nThe old file is only deleted after the new download completes and verifies.`)) return;

    const stEl = $("inv-upd-status");
    const sideBtn = $("inv-upd-side");
    const repBtn = $("inv-upd-replace");
    if (sideBtn) sideBtn.disabled = true;
    if (repBtn) repBtn.disabled = true;
    if (stEl) { stEl.hidden = false; stEl.classList.remove("is-err"); stEl.textContent = "Starting download…"; }
    try {
      const payload = {
        source: "civitai",
        url: chosenFile.url,
        filename: chosenFile.name,
        subfolder: ctx.entry.subfolder,
        size: chosenFile.size || 0,
        sha: chosenFile.sha || "",
        repo: String(ctx.entry.civitaiModelId || ""),
        civitaiModelId: String(ctx.entry.civitaiModelId || ""),
        civitaiVersionId: String(chosenVer.id || ""),
        versionTag: chosenVer.name || "",
      };
      if (mode === "replace") {
        payload.replacePath = ctx.entry.path;
        payload.oldMetaKey = `${ctx.entry.subfolder}:${ctx.entry.relPath}`;
      } else {
        payload.sideBySide = true;
      }
      const job = await helper("/download/ext", payload);
      window.SLMultitaskerModels?.recordDownloadIntent?.(job, "ext", payload);
      invUpdates.delete(ctx.key);
      $("inv-update-box")?.close();
      toast(mode === "replace" ? `Downloading ${chosenVer.name} to replace ${ctx.entry.name}…` : `Downloading ${chosenVer.name} alongside ${ctx.entry.name}…`);
      window.SLMultitaskerModels?.pollDownloads?.();
      renderInventoryList();
    } catch (err) {
      if (stEl) { stEl.hidden = false; stEl.classList.add("is-err"); stEl.textContent = err.message || "Could not start update download."; }
      if (sideBtn) sideBtn.disabled = false;
      if (repBtn) repBtn.disabled = false;
    }
  }

  async function identifyLocalItem(target, opts = {}) {
    const key = typeof target === "string" ? target : invModelKey(invData?.items?.[target]);
    const initial = findInvItemByKey(key);
    if (!initial) return null;
    if (!["checkpoints", "loras", "diffusion_models", "embeddings"].includes(initial.subfolder)) return null;
    invEnrichBusy.add(key);
    renderInventoryList();
    try {
      const res = await helper("/comfy/identify", {
        category: initial.subfolder,
        name: initial.relPath,
        allowSearch: true,
        customQuery: String(opts.customQuery || ""),
        force: Boolean(opts.force),
      });
      const current = findInvItemByKey(key);
      if (!current) return res;
      if (res?.ok && res.meta) {
        applyMetaToLocalEntry(current, res.meta);
        current.notFound = false;
        invRematchOpen.delete(key);
        invRematchDraft.delete(key);
        if (!opts.silent) toast(`Matched ${invCleanTitle(current)} (${res.matchType === "hash" ? "exact hash" : "name match"})`);
        return res;
      }
      current.notFound = true;
      current.searchedAt = Math.floor(Date.now() / 1000);
      if (!opts.silent) toast(res?.error || "No Civitai match found");
      return res;
    } catch (err) {
      if (!opts.silent) toast(err.message || "Lookup failed");
      return null;
    } finally {
      invEnrichBusy.delete(key);
      renderInventoryList();
    }
  }

  async function runInventoryLookup(forceAll = false) {
    if (invEnrichRunning) {
      invEnrichStop = true;
      updateInvEnrichStatus();
      return;
    }
    const list = invData?.items || [];
    const nowSec = Math.floor(Date.now() / 1000);
    const targets = [];
    list.forEach(x => {
      if (!["checkpoints", "loras", "diffusion_models", "embeddings"].includes(x.subfolder)) return;
      const hasRich = Boolean(x.civitaiModelId && x.thumbnail && x.modelName);
      if (forceAll) {
        if (!hasRich || !x.description || x.matchType === "search") targets.push(invModelKey(x));
      } else {
        const recentlyMissed = x.notFound && x.searchedAt && (nowSec - Number(x.searchedAt) < 86400);
        if (!hasRich && !recentlyMissed) targets.push(invModelKey(x));
      }
    });
    if (!targets.length) {
      if (forceAll) toast("All supported models already have online info.");
      return;
    }
    invEnrichRunning = true;
    invEnrichStop = false;
    invEnrichDone = 0;
    invEnrichTotal = targets.length;
    updateInvEnrichStatus();

    let cursor = 0;
    const worker = async () => {
      while (!invEnrichStop && cursor < targets.length) {
        const key = targets[cursor++];
        await identifyLocalItem(key, { silent: true, force: forceAll });
        invEnrichDone += 1;
        updateInvEnrichStatus();
      }
    };
    await Promise.all([worker(), worker()]);
    invEnrichRunning = false;
    invEnrichStop = false;
    updateInvEnrichStatus();
    if (forceAll) window.SLMultitaskerComfy?.refreshDiscovery?.(false);
    runInventoryUpdateCheck(false);
  }

  function glTerm(label, keyHint = "") {
    return window.SLMultitaskerSafety?.termBtnHTML
      ? window.SLMultitaskerSafety.termBtnHTML(label, keyHint)
      : esc(label);
  }

  function invMetaParts(x) {
    const fmt = classifyModelFormat(x.name);
    const fam = x.civitaiBase || (x.family && x.family !== "other" ? x.family.toUpperCase() : "");
    const fmtHtml = fmt.pickle
      ? `<span class="inv-pickle">${glTerm(fmt.label, "pickle")}</span>`
      : glTerm(fmt.label);
    return [
      `${glTerm(x.subfolder)}${x.isExtra ? " · extra" : ""}`,
      fam ? glTerm(fam) : "",
      esc(size(x.size)),
      fmtHtml,
      x.author ? esc(`by ${x.author}`) : "",
      x.downloads ? esc(`↓ ${compact(x.downloads)}`) : "",
      x.likes ? esc(`♥ ${compact(x.likes)}`) : "",
    ].filter(Boolean).join(" · ");
  }

  const INV_LOOKUP_CATS = ["checkpoints", "loras", "diffusion_models", "embeddings", "ultralytics", "adetailer", "sams", "upscale_models", "vae", "controlnet", "clip_vision", "text_encoders", "animatediff_models"];
  const PICKS_TTL_MS = 10 * 60 * 1000;

  function renderLocalActionBtn(x, realIdx) {
    const info = window.SLMultitaskerPicks?.classifyLocalAction?.(x);
    if (info?.action) {
      const cls = info.primary ? "main-btn" : "quiet";
      if (info.action === "use-ckpt") return `<button type="button" class="${cls}" data-use-ckpt="${esc(x.relPath)}">${esc(info.label)}</button>`;
      if (info.action === "use-lora") return `<button type="button" class="${cls}" data-use-lora="${realIdx}">${esc(info.label)}</button>`;
      return `<button type="button" class="${cls}" data-local-act="${esc(info.action)}" data-local-idx="${realIdx}" data-local-target="${esc(info.target || "")}">${esc(info.label)}</button>`;
    }
    if (x.subfolder === "checkpoints") return `<button type="button" class="main-btn" data-use-ckpt="${esc(x.relPath)}">Use in Images</button>`;
    if (x.subfolder === "loras") return `<button type="button" class="main-btn" data-use-lora="${realIdx}">Add LoRA</button>`;
    return "";
  }

  function renderLocalKindBadge(x) {
    const info = window.SLMultitaskerPicks?.classifyLocalAction?.(x);
    if (!info?.badge) return "";
    return `<span class="inv-card-match is-kind">${esc(info.badge)}</span>`;
  }

  function runLocalAction(action, x, targetHint = "") {
    const comfy = window.SLMultitaskerComfy;
    if (!x || !comfy) return;
    if (action === "use-ckpt") comfy.useCheckpoint?.(x.relPath);
    else if (action === "use-lora") comfy.sendToImages?.({ addLora: x.relPath, appendTriggers: x.triggerWords });
    else if (action === "use-ad") comfy.useAdetailerModel?.(x.relPath || x.name, targetHint || "custom");
    else if (action === "use-sam") comfy.useSamModel?.(x.relPath || x.name);
    else if (action === "use-upscale") comfy.useUpscaleModel?.(x.relPath || x.name);
    else if (action === "use-vae") comfy.useVae?.(x.relPath || x.name);
    else if (action === "use-cn") comfy.useControlNet?.(x.relPath || x.name);
    else if (action === "use-emb") comfy.useEmbedding?.(x.relPath || x.name, window.SLMultitaskerPicks?.isNegativeEmbedding?.(x.name));
    else if (action === "use-clip-vision") comfy.useVideoAsset?.("clip_vision", x.relPath || x.name);
    else if (action === "use-text-enc") comfy.useVideoAsset?.("text_encoders", x.relPath || x.name);
    else if (action === "use-diff") comfy.useVideoAsset?.(x.subfolder || "diffusion_models", x.relPath || x.name, x);
    else if (action === "use-anim-diff") comfy.useVideoAsset?.("animatediff_models", x.relPath || x.name, x);
  }

  async function fetchCategoryPicksData(cat, force = false) {
    const key = String(cat || "all").toLowerCase();
    const cached = invPicksCache.get(key);
    if (!force && cached && Date.now() - cached.ts < PICKS_TTL_MS) return cached;
    const spec = window.SLMultitaskerPicks?.getComfyCategorySpec?.(key) || {
      label: "All models", short: "Featured", source: "civitai",
      civitai: { type: "Checkpoint", sort: "Most Downloaded", period: "Month" },
      hf: { q: "sdxl safetensors", sort: "downloads" },
    };
    const results = [];
    const notes = [];
    const fetchCiv = async () => {
      if (!spec.civitai || window.__slSourcesUnsupported) return;
      const p = new URLSearchParams({ source: "civitai" });
      if (spec.civitai.q) p.set("q", spec.civitai.q);
      if (spec.civitai.type) p.set("type", spec.civitai.type);
      if (spec.civitai.baseModel) p.set("baseModel", spec.civitai.baseModel);
      if (spec.civitai.sort) p.set("sort", spec.civitai.sort);
      if (spec.civitai.period) p.set("period", spec.civitai.period);
      p.set("nsfw", $("src-civ-nsfw")?.checked ? "true" : "false");
      try {
        const res = await helper("/sources/search?" + p.toString());
        const norm = (res?.items || []).map(x => normalizeSourceResult(x, "civitai"));
        if (norm.length) {
          notes.push("civitai.red");
          for (const m of norm) {
            results.push({
              ...m,
              source: "civitai",
              id: m.id,
              title: m.title,
              author: m.author || "",
              downloads: Number(m.downloads) || 0,
              likes: Number(m.likes) || 0,
              baseModel: m.baseModel || m.type || "",
              thumbnail: m.thumbnail || "",
              url: m.url || "",
              nsfw: Boolean(m.nsfw),
              query: m.title,
            });
          }
        }
      } catch {}
    };
    const fetchHf = async () => {
      if (!spec.hf) return;
      const p = new URLSearchParams({ sort: spec.hf.sort || "downloads", limit: "8", direction: "-1" });
      if (spec.hf.q) p.set("search", spec.hf.q);
      for (const ex of ["downloads", "likes", "lastModified", "tags", "pipeline_tag"]) p.append("expand[]", ex);
      try {
        const r = await fetch("https://huggingface.co/api/models?" + p.toString());
        if (!r.ok) return;
        const arr = await r.json();
        if (Array.isArray(arr) && arr.length) {
          notes.push("Hugging Face");
          for (const m of arr) {
            const id = String(m.id || "");
            if (!id) continue;
            results.push({
              ...normalizeSourceResult({ id, tags: m.tags, type: m.pipeline_tag }, "hf"),
              source: "hf",
              id,
              repo: id,
              title: id.split("/").pop() || id,
              author: id.includes("/") ? id.split("/")[0] : (m.author || ""),
              downloads: Number(m.downloads) || 0,
              likes: Number(m.likes) || 0,
              baseModel: "Hugging Face",
              thumbnail: "",
              url: `https://huggingface.co/${encodeURIComponent(id).replace(/%2F/g, "/")}`,
              nsfw: false,
              query: id,
            });
          }
        }
      } catch {}
    };

    if (spec.source === "civitai") {
      await fetchCiv();
      if (!results.length) await fetchHf();
    } else if (spec.source === "hf") {
      await fetchHf();
      if (!results.length) await fetchCiv();
    } else {
      await Promise.all([fetchCiv(), fetchHf()]);
    }

    const dedup = [];
    const seen = new Set();
    for (const item of results) {
      const k = `${item.source}:${item.id}`.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      dedup.push(item);
    }
    const payload = { ts: Date.now(), items: dedup, sourceNote: [...new Set(notes)].join(" + ") };
    if (payload.items.length) invPicksCache.set(key, payload);
    return payload;
  }

  function renderInvPicksShell(cat, state = "loading", payload = null) {
    const box = $("inv-picks");
    if (!box) return;
    const picksApi = window.SLMultitaskerPicks;
    const spec = picksApi?.getComfyCategorySpec?.(cat) || { label: "All models", short: "Featured" };
    const localNames = (invData?.items || []).map(x => x.name);
    const hw = window.SLMultitaskerModels?.getHw?.() || null;
    const pcPlan = picksApi?.recommendComfyPicksForPc?.(cat, hw, localNames) || null;
    const rawItems = Array.isArray(payload?.items) ? payload.items : [];
    const enriched = fitFirst(rawItems).map(p => ({
      ...p,
      installed: picksApi?.isPickInstalled?.(p, localNames) || false,
    }));
    const shown = invPicksHideInstalled ? enriched.filter(p => !p.installed) : enriched;
    const srcLabel = payload?.sourceNote ? ` · ${payload.sourceNote}` : "";

    let pcBarHtml = "";
    if (invPicksOpen && pcPlan) {
      const curList = invPicksHideInstalled ? pcPlan.picks.filter(r => !r.installed) : pcPlan.picks;
      const curCardsHtml = curList.length
        ? `<div class="picks-cur-grid">${curList.slice(0, 4).map(r => {
            const fitCls = r.installed ? "is-ok"
              : r.fitTag === "BEST FOR PC" ? "is-best"
              : r.fitTag === "FITS VRAM" || r.fitTag === "GOOD FIT" ? "is-gpu"
              : r.fitTag === "TIGHT" ? "is-tight"
              : "is-heavy";
            const badgeLbl = r.installed ? "Installed" : r.fitTag;
            return `<div class="picks-cur-card${r.isBestForPc && !r.installed ? " is-best" : ""}${r.installed ? " is-installed" : ""}">
              <div class="picks-cur-top">
                <b class="picks-cur-title" title="${esc(r.title)}">${esc(r.title)}</b>
                <span class="pick-badge ${fitCls}">${esc(badgeLbl)}</span>
              </div>
              <div class="picks-cur-reason">${esc(r.reason)}</div>
              <div class="picks-cur-acts">
                <span class="dim mono" style="font-size:10px">${r.source === "hf" ? "HF" : "CIV"}${r.minVramGB ? ` · ${r.minVramGB}+ GB` : ""}</span>
                <button type="button" class="${r.installed ? "quiet" : "main-btn"}" data-pick-get="${esc(r.source)}" data-pick-q="${esc(r.query)}">${r.installed ? "Find" : "Get for PC"}</button>
              </div>
            </div>`;
          }).join("")}</div>`
        : "";
      pcBarHtml = `<div class="picks-pc-bar">
        <div class="picks-pc-head">
          <span><b>Best for ${esc(pcPlan.hwHeadline)}</b> · ${esc(pcPlan.tierInfo?.label || "")}</span>
          <span class="dim" style="font-size:11px">Recommended for ${esc(spec.label)}</span>
        </div>
        ${pcPlan.tip ? `<div class="picks-pc-tip">${esc(pcPlan.tip)}</div>` : ""}
        ${curCardsHtml}
      </div>`;
    }

    let bodyHtml = "";
    if (!invPicksOpen) {
      bodyHtml = "";
    } else if (state === "loading") {
      bodyHtml = `<div class="picks-grid">${Array.from({ length: 4 }, () => `<div class="pick-card is-skel"><div class="pick-skel-line" style="width:65%"></div><div class="pick-skel-line" style="width:40%"></div></div>`).join("")}</div>`;
    } else if (!shown.length) {
      bodyHtml = `<div class="dim" style="font-size:12px;padding:6px 2px">${enriched.length ? "All top live picks are already installed on this PC." : "Could not load live online picks right now — use the PC-matched recommendations above or click Refresh."}</div>`;
    } else {
      bodyHtml = `<div class="picks-grid">${shown.slice(0, 6).map((p, idx) => {
        const blurCls = p.nsfw && blurNsfw ? "nsfw-blur" : "";
        const thumb = p.thumbnail
          ? `<img class="pick-thumb ${blurCls}" src="${esc(p.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false;">`
          : "";
        const fb = `<div class="pick-thumb-fb"${p.thumbnail ? " hidden" : ""}>${esc(initials(p.title))}</div>`;
        const stats = [
          p.author ? esc(p.author) : "",
          p.downloads ? `↓ ${compact(p.downloads)}` : "",
          p.likes ? `♥ ${compact(p.likes)}` : "",
        ].filter(Boolean).join(" · ");
        return `<div class="pick-card${p.installed ? " is-installed" : ""}" data-pick-idx="${idx}">
          <div class="pick-media">${thumb}${fb}</div>
          <div class="pick-body">
            <div class="pick-title-row">
              <b class="pick-title" title="${esc(p.title)}">${esc(p.title)}</b>
              ${p.installed ? `<span class="pick-badge is-ok">Installed</span>` : fitHTML(p) || `<span class="pick-badge">${esc(p.source === "hf" ? "HF" : "CIV")}</span>`}
            </div>
            <div class="pick-meta">${stats || esc(p.baseModel || spec.short)}</div>
            <div class="pick-acts">
              <button type="button" class="${p.installed ? "quiet" : "main-btn"}" data-pick-get="${esc(p.source)}" data-pick-q="${esc(p.query || p.title)}">${p.installed ? "View" : "Get"}</button>
              ${p.url ? `<a class="src-ext-link" href="${esc(p.url)}" target="_blank" rel="noopener">Source</a>` : ""}
            </div>
          </div>
        </div>`;
      }).join("")}</div>`;
    }
    box.innerHTML = `
      <div class="picks-head">
        <button type="button" class="picks-toggle" data-picks-toggle="1" aria-expanded="${invPicksOpen}">
          <span class="m-sec-chev" aria-hidden="true">${invPicksOpen ? "▾" : "▸"}</span>
          <span>Best picks &amp; PC guide · <b>${esc(spec.label)}</b></span>
          <span class="dim" style="font-weight:400;font-size:11.5px">${esc(srcLabel)}</span>
        </button>
        <div class="picks-controls">
          <label class="cm-check" style="font-size:11.5px"><input type="checkbox" data-picks-hide="1" ${invPicksHideInstalled ? "checked" : ""}>Hide installed</label>
          <button type="button" class="quiet" data-picks-refresh="1" style="padding:2px 8px;font-size:11.5px">Refresh</button>
          <button type="button" class="quiet" data-picks-all="${esc(cat)}" style="padding:2px 8px;font-size:11.5px">Browse all →</button>
        </div>
      </div>
      ${pcBarHtml}
      ${bodyHtml}
    `;
  }

  async function loadInvPicks(cat, force = false) {
    const key = String(cat || "all").toLowerCase();
    const myTok = ++invPicksReqToken;
    const cached = !force ? invPicksCache.get(key) : null;
    if (cached && Date.now() - cached.ts < PICKS_TTL_MS) {
      renderInvPicksShell(key, "ready", cached);
      return;
    }
    renderInvPicksShell(key, "loading", null);
    const data = await fetchCategoryPicksData(key, force);
    if (myTok !== invPicksReqToken) return;
    renderInvPicksShell(key, "ready", data);
  }

  function jumpToCategorySearch(cat) {
    const key = String(cat || "all").toLowerCase();
    const spec = window.SLMultitaskerPicks?.getComfyCategorySpec?.(key);
    if (!spec) return;
    const preferHf = spec.source === "hf" || (window.__slSourcesUnsupported && spec.hf);
    if (preferHf && spec.hf) {
      activeSource = "hf-image";
      syncSourcePanels();
      if ($("src-q")) $("src-q").value = spec.hf.q || "";
      if ($("src-hf-sort")) $("src-hf-sort").value = spec.hf.sort || "downloads";
    } else if (spec.civitai) {
      activeSource = "civitai";
      syncSourcePanels();
      if ($("src-q")) $("src-q").value = spec.civitai.q || "";
      if ($("src-civ-type")) $("src-civ-type").value = spec.civitai.type || "All";
      if ($("src-civ-base")) $("src-civ-base").value = spec.civitai.baseModel || "All";
      if ($("src-civ-sort")) $("src-civ-sort").value = spec.civitai.sort || "Most Downloaded";
      if ($("src-civ-period")) $("src-civ-period").value = spec.civitai.period || "AllTime";
    }
    $("src-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
    searchExt(false);
  }

  function invMatchBadge(x, isBusy) {
    if (isBusy) return `<span class="inv-card-match">Searching…</span>`;
    const upd = getEffectiveUpdate(x);
    const updBadge = upd?.hasUpdate && upd.latestVersion
      ? ` <span class="inv-card-match is-update" title="Newer version available on Civitai: ${esc(upd.latestVersion.name)}">Update: ${esc(upd.latestVersion.name)}</span>`
      : "";
    if (x.matchType === "hash") return `<span class="inv-card-match is-hash" title="Verified exact file hash match on Civitai">Hash match</span>${updBadge}`;
    if (x.matchType === "search") return `<span class="inv-card-match is-search" title="Matched by model name on Civitai — click Re-match if this is the wrong model">Name match</span>${updBadge}`;
    if (x.notFound) return `<span class="inv-card-match" title="No automatic match found — click Find info to search manually">Unmatched</span>`;
    return updBadge.trim();
  }

  function triggerInvBulkDelete(targetItems) {
    const unique = [];
    const seen = new Set();
    for (const it of (targetItems || [])) {
      if (!it?.path || seen.has(it.path)) continue;
      seen.add(it.path);
      unique.push(it);
    }
    if (!unique.length) return;
    const totalBytes = unique.reduce((s, x) => s + (Number(x.size) || 0), 0);
    const runDelete = async () => {
      const paths = unique.map(x => x.path);
      let deleted = [];
      let failed = [];
      let freed = 0;
      let usedFallback = false;
      if (paths.length === 1) {
        const r = await helper("/comfy/models/delete", { path: paths[0] });
        if (r?.ok === false) failed.push({ path: paths[0], error: r.error || "Delete failed" });
        else { deleted.push(paths[0]); freed += Number(unique[0].size) || 0; }
      } else {
        try {
          const r = await helper("/comfy/models/delete-bulk", { paths });
          deleted = Array.isArray(r?.deleted) ? r.deleted : [];
          failed = Array.isArray(r?.failed) ? r.failed : [];
          freed = Number(r?.freedBytes) || 0;
        } catch (err) {
          const msg = String(err?.message || "");
          if (/404|405|501|not found|not supported|unknown/i.test(msg)) {
            usedFallback = true;
            for (const x of unique) {
              try {
                await helper("/comfy/models/delete", { path: x.path });
                deleted.push(x.path);
                freed += Number(x.size) || 0;
              } catch (e2) {
                failed.push({ path: x.path, error: e2?.message || "Delete failed" });
              }
            }
          } else {
            throw err;
          }
        }
      }
      const delSet = new Set(deleted.map(x => typeof x === "object" && x ? String(x.path || "") : String(x || "")).filter(Boolean));
      for (const p of delSet) invSelected.delete(p);
      if (!invSelected.size && deleted.length) invSelectMode = false;
      await loadInventory();
      window.SLMultitaskerComfy?.refreshDiscovery?.(true);
      if (deleted.length) {
        toast(`Deleted ${deleted.length} model${deleted.length === 1 ? "" : "s"}${freed > 0 ? ` · ${size(freed)} freed` : ""}${usedFallback ? " (per-file fallback)" : ""}`);
      }
      if (failed.length) {
        toast(`${failed.length} failed: ${failed[0].error || "unknown error"}`);
      }
    };
    const openModal = window.SLMultitaskerModels?.openBulkDeleteModal;
    if (openModal) {
      openModal({
        title: `Delete ${unique.length} ComfyUI model${unique.length === 1 ? "" : "s"}?`,
        desc: `Permanently delete ${unique.length} file${unique.length === 1 ? "" : "s"}${totalBytes > 0 ? ` and free ${size(totalBytes)}` : ""} from your ComfyUI folder. This cannot be undone.`,
        items: unique.map(x => ({ name: x.name, sub: x.subfolder || "", size: Number(x.size) || 0 })),
        confirmLabel: unique.length === 1 ? "Delete permanently" : `Delete ${unique.length} (${totalBytes > 0 ? size(totalBytes) : "files"})`,
        onConfirm: runDelete,
      });
    } else if (confirm(`Permanently delete ${unique.length} model${unique.length === 1 ? "" : "s"} from your ComfyUI folder?`)) {
      runDelete().catch(err => toast(err?.message || "Delete failed"));
    }
  }

  function renderInventoryList() {
    const body = $("inv-body");
    const chipsBox = $("inv-chips");
    if (!body || !invData?.modelsDir) return;
    const list = invData.items || [];
    const validPaths = new Set(list.map(x => x.path));
    for (const p of [...invSelected]) {
      if (!validPaths.has(p)) invSelected.delete(p);
    }
    const selBtn = $("inv-sel-btn");
    if (selBtn) {
      selBtn.setAttribute("aria-pressed", String(invSelectMode));
      selBtn.textContent = invSelectMode ? "Done" : "Select";
    }
    const counts = {};
    list.forEach(x => { counts[x.subfolder] = (counts[x.subfolder] || 0) + 1; });
    const coreCats = window.SLMultitaskerPicks?.CORE_COMFY_CATEGORIES || [];
    const extraCats = Object.keys(counts).filter(k => !coreCats.includes(k)).sort();
    const installedCore = coreCats.filter(k => (counts[k] || 0) > 0);
    const missingCore = coreCats.filter(k => !(counts[k] > 0));
    const orderedCats = [...installedCore, ...extraCats, ...missingCore];
    if (chipsBox) {
      chipsBox.innerHTML = [`<button type="button" class="chip" data-inv="all" aria-pressed="${invFilter === "all"}">All ${list.length}</button>`]
        .concat(orderedCats.map(k => {
          const n = counts[k] || 0;
          return `<button type="button" class="chip${n ? "" : " is-empty"}" data-inv="${esc(k)}" aria-pressed="${invFilter === k}" title="${n ? `${n} installed` : `No ${k} files installed yet — click for PC picks & tips`}">${esc(k)} ${n}</button>`;
        }))
        .join("");
    }
    const ql = invQuery.trim().toLowerCase();
    const filtered = list.filter(x => {
      if (invFilter !== "all" && x.subfolder !== invFilter) return false;
      if (!ql) return true;
      const hay = `${x.name} ${x.modelName || ""} ${x.versionName || ""} ${x.author || ""} ${x.relPath} ${x.subfolder} ${x.family || ""} ${x.civitaiBase || ""} ${x.description || ""} ${(x.triggerWords || []).join(" ")}`.toLowerCase();
      return hay.includes(ql);
    });
    const shown = sortInvItems(filtered);
    invLastFiltered = shown;
    if (!shown.length) {
      invLastShown = [];
      const emptyMsg = ql
        ? "No local models match your filter."
        : (invFilter !== "all"
          ? `No ${invFilter} models installed on disk yet — use the PC-matched recommendations above to grab one.`
          : "No ComfyUI model files found in this folder yet — pick a category chip above for PC picks.");
      body.innerHTML = `<div class="dim" style="padding:14px 4px">${esc(emptyMsg)}</div>`;
      return;
    }

    document.querySelectorAll("[data-inv-view]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.invView === invView)));

    // Save active rematch input focus/cursor/value so background enrichment re-renders never clobber typing
    const activeEl = document.activeElement;
    let savedFocusKey = "";
    let savedSelStart = null;
    let savedSelEnd = null;
    if (activeEl && activeEl.dataset?.rematchKey && body.contains(activeEl)) {
      savedFocusKey = activeEl.dataset.rematchKey;
      invRematchDraft.set(savedFocusKey, activeEl.value);
      try {
        savedSelStart = activeEl.selectionStart;
        savedSelEnd = activeEl.selectionEnd;
      } catch {}
    }

    const renderRematchRow = (x, key, isBusy) => {
      if (!invRematchOpen.has(key)) return "";
      const fallbackQ = String(x.modelName || x.name.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i, "").replace(/[_-]+/g, " ")).trim();
      const val = invRematchDraft.has(key) ? invRematchDraft.get(key) : fallbackQ;
      return `<div class="inv-rematch-row">
        <input type="text" data-rematch-key="${esc(key)}" value="${esc(val)}" placeholder="Search Civitai name…" aria-label="Search Civitai model name">
        <button type="button" data-rematch-go="${esc(key)}" ${isBusy ? "disabled" : ""}>Search</button>
        <button type="button" class="quiet" data-rematch-close="${esc(key)}">Cancel</button>
      </div>`;
    };

    const restoreRematchFocus = () => {
      if (!savedFocusKey) return;
      const nextInp = body.querySelector(`[data-rematch-key="${CSS.escape(savedFocusKey)}"]`);
      if (nextInp) {
        nextInp.focus();
        try {
          if (savedSelStart !== null && savedSelEnd !== null) nextInp.setSelectionRange(savedSelStart, savedSelEnd);
        } catch {}
      }
    };

    const invCnt = $("m-cnt-comfy");
    if (invCnt) {
      invCnt.hidden = !list.length;
      invCnt.textContent = list.length ? `${list.length} ${list.length === 1 ? "file" : "files"}` : "";
    }
    const maxInv = invLimit > 0 ? invLimit : shown.length;
    const shownSlice = shown.slice(0, maxInv);
    invLastShown = shownSlice;
    const hiddenInv = Math.max(0, shown.length - shownSlice.length);
    let bulkBarHtml = "";
    if (invSelectMode) {
      const selCount = invSelected.size;
      const byPath = new Map(list.map(x => [x.path, x]));
      const selBytes = [...invSelected].reduce((s, p) => s + (Number(byPath.get(p)?.size) || 0), 0);
      bulkBarHtml = `<div class="m-bulk-bar" id="inv-bulk-bar" style="margin-top:4px">
        <span><b>${selCount}</b> selected${selBytes > 0 ? ` · ${size(selBytes)}` : ""}</span>
        <button type="button" class="quiet" data-inv-sel-vis="1">Select visible (${shownSlice.length})</button>
        ${shown.length > shownSlice.length ? `<button type="button" class="quiet" data-inv-sel-filt="1">Select filtered (${shown.length})</button>` : ""}
        <button type="button" class="quiet" data-inv-sel-clear="1" ${selCount ? "" : "disabled"}>Clear</button>
        <button type="button" class="m-bulk-del-btn" data-inv-sel-del="1" style="margin-left:auto" ${selCount ? "" : "disabled"}>Delete selected${selCount ? ` (${selCount})` : ""}</button>
        <button type="button" class="quiet" data-inv-sel-toggle="1">Done</button>
      </div>`;
    }
    const invFootHtml = hiddenInv > 0
      ? `<div class="m-limit-bar"><span>Showing ${shownSlice.length} of ${shown.length} models</span><span class="row" style="gap:6px"><button type="button" class="quiet" data-inv-more="1">Show ${Math.min(24, hiddenInv)} more</button><button type="button" class="quiet" data-inv-all="1">Show all</button></span></div>`
      : "";

    if (invView === "list") {
      body.innerHTML = `${bulkBarHtml}<div class="inv-list">${shownSlice.map(x => {
        const realIdx = list.indexOf(x);
        const key = invModelKey(x);
        const title = invCleanTitle(x);
        const isBusy = invEnrichBusy.has(key);
        const isSel = invSelected.has(x.path);
        const metaParts = invMetaParts(x);
        const canLookup = INV_LOOKUP_CATS.includes(x.subfolder);
        const sendBtn = x.triggerWords?.length ? `<button type="button" class="quiet src-trig-act" data-local-send="${realIdx}">Send to Images</button>` : "";
        const trigHtml = renderTriggerBar(x.triggerWords, sendBtn);
        const descHtml = x.description ? renderDescBlock(x.description, `local:${key}`, "src-desc inv-row-desc") : "";
        const kindBadge = renderLocalKindBadge(x);
        const sMod = Safety();
        const localTags = sMod?.classifyModelTags ? sMod.classifyModelTags({
          name: `${title} ${x.name || ""}`,
          versionName: x.versionName || "",
          baseModel: x.civitaiBase || x.family || "",
          subfolder: x.subfolder || "",
          description: x.description || "",
          filenames: [x.name || ""],
        }) : [];
        const localTagsHtml = sMod?.renderModelTagsHTML ? sMod.renderModelTagsHTML(localTags, 5) : "";
        const badge = invMatchBadge(x, isBusy);
        const rematchHtml = renderRematchRow(x, key, isBusy);
        const chkHtml = invSelectMode ? `<label class="m-sel-chk" title="Select ${esc(title)}"><input type="checkbox" data-inv-chk="${esc(x.path)}" ${isSel ? "checked" : ""}></label>` : "";
        const actBtn = renderLocalActionBtn(x, realIdx);
        return `<div class="inv-row${invSelectMode ? " is-selecting" : ""}${invSelectMode && isSel ? " is-selected" : ""}" data-inv-idx="${realIdx}" data-inv-key="${esc(key)}" data-inv-path="${esc(x.path)}">
          <div class="inv-row-main">
            ${chkHtml}
            ${renderInvThumb(x, true)}
            <div class="grow" style="min-width:0">
              <div class="inv-row-name" title="${esc(x.name)}">${esc(title)}${x.versionName ? ` <span class="dim" style="font-weight:400">· ${esc(x.versionName)}</span>` : ""}${kindBadge ? ` ${kindBadge}` : ""}${badge ? ` ${badge}` : ""}</div>
              ${localTagsHtml}
              <div class="inv-row-meta">${metaParts}</div>
            </div>
            <div class="inv-row-acts">
              ${getEffectiveUpdate(x)?.hasUpdate ? `<button type="button" class="inv-upd-btn" data-local-update="${esc(key)}">Update</button>` : ""}
              ${actBtn}
              <button type="button" data-local-gal="${realIdx}">Gallery</button>
              <button type="button" class="quiet" data-local-ins="${realIdx}" title="Quick benchmarks, stats &amp; reviews">Reviews</button>
              ${canLookup ? `<button type="button" class="quiet" data-local-find="${esc(key)}" ${isBusy ? "disabled" : ""}>${x.civitaiModelId ? "Re-match" : "Find info"}</button>` : ""}
              <button type="button" class="quiet danger" data-del-path="${esc(x.path)}" data-del-name="${esc(x.name)}">Delete</button>
            </div>
          </div>
          ${descHtml}
          ${trigHtml}
          ${rematchHtml}
        </div>`;
      }).join("")}</div>${invFootHtml}`;
      restoreRematchFocus();
      return;
    }

    body.innerHTML = `${bulkBarHtml}<div class="inv-grid">${shownSlice.map(x => {
      const realIdx = list.indexOf(x);
      const key = invModelKey(x);
      const title = invCleanTitle(x);
      const isBusy = invEnrichBusy.has(key);
      const isSel = invSelected.has(x.path);
      const metaParts = invMetaParts(x);
      const canLookup = INV_LOOKUP_CATS.includes(x.subfolder);
      const sendBtn = x.triggerWords?.length ? `<button type="button" class="quiet src-trig-act" data-local-send="${realIdx}">Send to Images</button>` : "";
      const trigHtml = renderTriggerBar(x.triggerWords, sendBtn);
      const descHtml = x.description ? renderDescBlock(x.description, `local:${key}`, "src-desc inv-row-desc") : "";
      const kindBadge = renderLocalKindBadge(x);
      const sMod = Safety();
      const localTags = sMod?.classifyModelTags ? sMod.classifyModelTags({
        name: `${title} ${x.name || ""}`,
        versionName: x.versionName || "",
        baseModel: x.civitaiBase || x.family || "",
        subfolder: x.subfolder || "",
        description: x.description || "",
        filenames: [x.name || ""],
      }) : [];
      const localTagsHtml = sMod?.renderModelTagsHTML ? sMod.renderModelTagsHTML(localTags, 5) : "";
      const badge = invMatchBadge(x, isBusy);
      const rematchHtml = renderRematchRow(x, key, isBusy);
      const chkHtml = invSelectMode ? `<label class="m-sel-chk" style="margin-top:2px" title="Select ${esc(title)}"><input type="checkbox" data-inv-chk="${esc(x.path)}" ${isSel ? "checked" : ""}></label>` : "";
      const actBtn = renderLocalActionBtn(x, realIdx);
      return `<article class="inv-card${invSelectMode ? " is-selecting" : ""}${invSelectMode && isSel ? " is-selected" : ""}" data-inv-idx="${realIdx}" data-inv-key="${esc(key)}" data-inv-path="${esc(x.path)}">
        <div class="inv-card-head">
          ${chkHtml}
          ${renderInvThumb(x, false)}
          <div class="inv-card-body">
            <div class="row" style="gap:6px;align-items:baseline;flex-wrap:wrap">
              <b class="inv-card-title grow" title="${esc(x.name)}">${esc(title)}</b>
              ${kindBadge}
              ${badge}
            </div>
            ${x.versionName ? `<div class="inv-card-sub" title="${esc(x.versionName)}">${esc(x.versionName)}</div>` : ""}
            ${localTagsHtml}
            <div class="inv-card-meta">${metaParts}</div>
            ${descHtml}
            ${trigHtml}
            ${rematchHtml}
            <div class="inv-card-acts">
              ${getEffectiveUpdate(x)?.hasUpdate ? `<button type="button" class="inv-upd-btn" data-local-update="${esc(key)}">Update</button>` : ""}
              ${actBtn}
              <button type="button" data-local-gal="${realIdx}">Gallery</button>
              <button type="button" class="quiet" data-local-ins="${realIdx}" title="Quick benchmarks, stats &amp; reviews">Reviews</button>
              ${canLookup ? `<button type="button" class="quiet" data-local-find="${esc(key)}" ${isBusy ? "disabled" : ""}>${x.civitaiModelId ? "Re-match" : "Find info"}</button>` : ""}
              ${x.civitaiUrl ? `<a class="src-ext-link" href="${esc(x.civitaiUrl)}" target="_blank" rel="noopener">Source</a>` : ""}
              <button type="button" class="quiet danger" data-del-path="${esc(x.path)}" data-del-name="${esc(x.name)}">Delete</button>
            </div>
          </div>
        </div>
      </article>`;
    }).join("")}</div>${invFootHtml}`;
    restoreRematchFocus();
  }

  async function loadInventory() {
    const box = $("m-comfy-local");
    if (!box) return;
    try {
      invData = await helper("/comfy/models");
    } catch {
      invData = null;
      box.innerHTML = `<div class="dim">Start the local SL Multitasker helper to scan ComfyUI models on your PC.</div>`;
      return;
    }
    if (!invData?.modelsDir) {
      box.innerHTML = `<div class="dim">No ComfyUI models folder detected yet. <button type="button" class="link" id="inv-rescan">Scan PC now</button></div>`;
      $("inv-rescan")?.addEventListener("click", async () => {
        await helper("/comfy/discover?force=1").catch(() => {});
        await loadInventory();
        await loadConfig();
      });
      return;
    }
    const list = invData.items || [];
    if (!list.length) { invSelectMode = false; invSelected.clear(); }
    window.dispatchEvent(new CustomEvent("sl-inventory-update", { detail: invData }));
    const ckptCount = list.filter(x => x.subfolder === "checkpoints").length;
    const loraCount = list.filter(x => x.subfolder === "loras").length;
    const breakdown = [
      `${list.length} ${list.length === 1 ? "file" : "files"}`,
      size(invData.totalBytes),
      ckptCount ? `${ckptCount} checkpoints` : "",
      loraCount ? `${loraCount} LoRAs` : "",
    ].filter(Boolean).join(" · ");
    box.innerHTML = `
      <div class="inv-head">
        <div class="inv-summary">
          <span class="inv-summary-main">${esc(breakdown)} <span id="inv-enrich-status" class="inv-enrich-status" hidden></span></span>
          <span class="inv-summary-path" title="${esc(invData.modelsDir)}">${esc(invData.modelsDir)}</span>
        </div>
        <div class="inv-controls">
          ${list.length ? `<input id="inv-q" type="search" class="inv-search" value="${esc(invQuery)}" placeholder="Filter name or trigger…" aria-label="Filter local ComfyUI models">` : ""}
          ${list.length ? `<select id="inv-sort" class="inv-sort" aria-label="Sort local models">
            <option value="name" ${invSort === "name" ? "selected" : ""}>Name</option>
            <option value="size" ${invSort === "size" ? "selected" : ""}>Largest</option>
            <option value="newest" ${invSort === "newest" ? "selected" : ""}>Newest</option>
            <option value="category" ${invSort === "category" ? "selected" : ""}>Category</option>
          </select>` : ""}
          ${list.length ? `<div class="inv-view-tog" role="group" aria-label="View mode">
            <button type="button" data-inv-view="grid" aria-pressed="${invView === "grid"}">Grid</button>
            <button type="button" data-inv-view="list" aria-pressed="${invView === "list"}">List</button>
          </div>` : ""}
          ${list.length ? `<label class="m-limit-ctl">Show <select id="inv-limit" aria-label="How many ComfyUI models to show">${[6, 12, 24, 50, 100, 0].map(n => `<option value="${n}" ${invLimit === n ? "selected" : ""}>${n || "All"}</option>`).join("")}</select></label>` : ""}
          ${list.length ? `<button type="button" id="inv-sel-btn" class="quiet" aria-pressed="${invSelectMode}">${invSelectMode ? "Done" : "Select"}</button>` : ""}
          ${list.length ? `<button type="button" id="inv-fetch-all" title="Search Civitai for thumbnails, descriptions, triggers, and author stats on installed models">Fetch info</button>` : ""}
          ${list.length ? `<button type="button" id="inv-check-updates" title="Check matched Civitai models for newer versions">Check updates</button>` : ""}
          <button type="button" class="quiet" id="inv-refresh">Rescan</button>
        </div>
      </div>
      <div class="row" id="inv-chips"></div>
      <div id="inv-picks" class="picks-shelf"></div>
      <div id="inv-body"></div>
    `;
    $("inv-q")?.addEventListener("input", e => {
      invQuery = e.target.value;
      renderInventoryList();
    });
    $("inv-sort")?.addEventListener("change", e => {
      invSort = e.target.value;
      try { localStorage.setItem("sl_multitasker_inv_sort", invSort); } catch {}
      renderInventoryList();
    });
    $("inv-limit")?.addEventListener("change", e => {
      invLimit = Number(e.target.value) || 0;
      try { localStorage.setItem("sl_multitasker_inv_limit", String(invLimit)); } catch {}
      renderInventoryList();
    });
    $("inv-sel-btn")?.addEventListener("click", () => {
      invSelectMode = !invSelectMode;
      if (!invSelectMode) invSelected.clear();
      renderInventoryList();
    });
    $("inv-body")?.addEventListener("change", e => {
      const chk = e.target instanceof Element ? e.target.closest("input[data-inv-chk]") : null;
      if (!chk) return;
      const p = chk.dataset.invChk;
      if (chk.checked) invSelected.add(p); else invSelected.delete(p);
      renderInventoryList();
    });
    $("inv-body")?.addEventListener("click", e => {
      const btn = e.target instanceof Element ? e.target.closest("button") : null;
      if (btn) {
        if (btn.dataset.invSelToggle) {
          invSelectMode = !invSelectMode;
          if (!invSelectMode) invSelected.clear();
          renderInventoryList();
        } else if (btn.dataset.invSelVis) {
          for (const x of invLastShown) invSelected.add(x.path);
          renderInventoryList();
        } else if (btn.dataset.invSelFilt) {
          for (const x of invLastFiltered) invSelected.add(x.path);
          renderInventoryList();
        } else if (btn.dataset.invSelClear) {
          invSelected.clear();
          renderInventoryList();
        } else if (btn.dataset.invSelDel) {
          const byPath = new Map((invData?.items || []).map(x => [x.path, x]));
          triggerInvBulkDelete([...invSelected].map(p => byPath.get(p)).filter(Boolean));
        } else if (btn.dataset.invMore) {
          invLimit = (invLimit || 24) + 24;
          try { localStorage.setItem("sl_multitasker_inv_limit", String(invLimit)); } catch {}
          renderInventoryList();
        } else if (btn.dataset.invAll) {
          invLimit = 0;
          try { localStorage.setItem("sl_multitasker_inv_limit", "0"); } catch {}
          renderInventoryList();
        }
        return;
      }
      if (invSelectMode && e.target instanceof Element && !e.target.closest("a, input, label.m-sel-chk, select, .inv-rematch-row")) {
        const card = e.target.closest("[data-inv-path]");
        if (card) {
          const p = card.dataset.invPath;
          if (invSelected.has(p)) invSelected.delete(p); else invSelected.add(p);
          renderInventoryList();
        }
      }
    });
    $("inv-fetch-all")?.addEventListener("click", () => runInventoryLookup(true));
    $("inv-check-updates")?.addEventListener("click", () => runInventoryUpdateCheck(true));
    $("inv-refresh")?.addEventListener("click", async () => {
      await helper("/comfy/discover?force=1").catch(() => {});
      await loadInventory();
    });
    const validKeys = new Set(list.map(invModelKey));
    for (const k of [...invUpdates.keys()]) {
      if (!validKeys.has(k)) invUpdates.delete(k);
    }
    $("inv-picks")?.addEventListener("change", e => {
      const chk = e.target instanceof Element ? e.target.closest("input[data-picks-hide]") : null;
      if (!chk) return;
      invPicksHideInstalled = chk.checked;
      try { localStorage.setItem("sl_multitasker_inv_picks_hide", invPicksHideInstalled ? "1" : "0"); } catch {}
      const cached = invPicksCache.get(String(invFilter || "all").toLowerCase());
      renderInvPicksShell(invFilter, cached ? "ready" : "loading", cached || null);
    });
    $("inv-picks")?.addEventListener("click", e => {
      const btn = e.target instanceof Element ? e.target.closest("button") : null;
      if (!btn) return;
      if (btn.dataset.picksToggle) {
        invPicksOpen = !invPicksOpen;
        try { localStorage.setItem("sl_multitasker_inv_picks_open", invPicksOpen ? "1" : "0"); } catch {}
        const cached = invPicksCache.get(String(invFilter || "all").toLowerCase());
        if (invPicksOpen && !cached) loadInvPicks(invFilter, false);
        else renderInvPicksShell(invFilter, cached ? "ready" : "loading", cached || null);
        return;
      }
      if (btn.dataset.picksRefresh) {
        invPicksOpen = true;
        loadInvPicks(invFilter, true);
        return;
      }
      if (btn.dataset.picksAll != null) {
        jumpToCategorySearch(btn.dataset.picksAll);
        return;
      }
      if (btn.dataset.pickGet) {
        const src = btn.dataset.pickGet === "hf" ? "hf-image" : "civitai";
        const q = btn.dataset.pickQ || "";
        activeSource = src;
        syncSourcePanels();
        if ($("src-q")) $("src-q").value = q;
        $("src-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
        searchExt(false);
      }
    });
    updateInvEnrichStatus();
    renderInventoryList();
    if (invPicksOpen) loadInvPicks(invFilter, false);
    else renderInvPicksShell(invFilter, "ready", invPicksCache.get(String(invFilter || "all").toLowerCase()) || null);
    if (!invAutoStarted && list.length) {
      invAutoStarted = true;
      runInventoryLookup(false);
    }
  }

  // How well a result suits this PC. An add-on (LoRA) goes by the model it needs. "" for things that don't need a fit, such as a VAE.
  const isAddon = m => /^(lora|locon|dora)$/i.test(m.type) || (m.source === "hf" && (/lora/i.test(m.title) || m.tags.some(t => /^lora$/i.test(t))));
  function resultFit(m) {
    const Models = window.SLMultitaskerModels, hw = Models?.getHw?.();
    if (!hw || m.source === "github" || (m.source === "civitai" && !isAddon(m) && m.type !== "Checkpoint")) return "";
    const ver = m.source === "civitai" ? getActiveVersion(m, details.get(`civitai:${m.id}`)) : null;
    const family = ver ? ver.baseModel : `${m.tags.filter(t => t.startsWith("base_model:")).join(" ")} ${m.title}`;
    return Models.mediaFit(isAddon(m) ? [] : ver ? ver.sizes : m.sizes, family, hw);
  }
  const fitFirst = list => window.SLMultitaskerModels.byFit(list, m => resultFit(m) || "UNKNOWN");
  const fitHTML = m => (t => t && window.SLMultitaskerModels.tagHTML(t, isAddon(m) ? "For the model that this add-on needs: " : ""))(resultFit(m));
  // Hugging Face doesn't put file sizes in its search results.
  async function addHfSizes(list) {
    const queue = list.filter(m => !isAddon(m));
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let m; (m = queue.shift());) {
        try {
          const r = await fetch(`https://huggingface.co/api/models/${m.id}/tree/main?recursive=true`);
          if (r.ok) m.sizes = window.SLMultitaskerModels.mediaSizes(await r.json());
        } catch {}
      }
    }));
  }

  let searchSeq = 0;
  async function searchExt(more = false) {
    const mine = ++searchSeq; // a slow answer to an earlier search must not replace the newer one
    if (activeSource === "hf-gguf") return;
    const msg = $("src-msg");
    if (!more) { items = []; nextCursor = ""; opened.clear(); srcTaskFilter.clear(); srcSiteFilter.clear(); lastSiteStats = null; window.SLMultitaskerSafety?.clearSafetyFilter?.(srcSafetyFilter); }
    const src = activeSource === "hf-image" ? "hf" : activeSource;
    const srcLabel = SOURCE_META[src]?.label || src;
    msg.textContent = src === "all" ? "Searching 11 model sites worldwide…" : `Searching ${srcLabel}…`;
    const params = new URLSearchParams({ limit: src === "all" ? "40" : "40" });
    params.set("source", src);
    const q = ($("src-q")?.value || "").trim();
    if (q) params.set("q", q);
    if (searchAnimOnly) params.set("animation", "true");
    const customTag = ($("src-civ-tag")?.value || "").trim();
    const effectiveTag = ((src === "civitai" || src === "all") && customTag) ? customTag : searchQuickTag;
    if (effectiveTag) params.set("tag", effectiveTag);
    if (src === "civitai" || src === "all") {
      params.set("type", $("src-civ-type")?.value || "All");
      params.set("baseModel", $("src-civ-base")?.value || "All");
      params.set("sort", $("src-civ-sort")?.value || (src === "all" ? "Balanced" : "Most Downloaded"));
      params.set("period", $("src-civ-period")?.value || "AllTime");
      params.set("nsfw", $("src-civ-nsfw")?.checked ? "true" : "false");
      const user = ($("src-civ-user")?.value || "").trim();
      if (user) params.set("username", user);
      const comm = $("src-civ-comm")?.value || "";
      if (comm) params.set("allowCommercialUse", comm);
      if ($("src-civ-primary")?.checked) params.set("primaryFileOnly", "true");
      if (src === "all") {
        const hfFlt = $("src-hf-filter")?.value || "safetensors";
        params.set("filter", searchAnimOnly && hfFlt === "safetensors" ? "image-to-video" : hfFlt);
      } else if (more && nextCursor) {
        params.set("cursor", nextCursor);
      }
    } else if (src === "hf") {
      const hfFlt = $("src-hf-filter")?.value || "safetensors";
      params.set("filter", searchAnimOnly && hfFlt === "safetensors" ? "image-to-video" : hfFlt);
      params.set("sort", $("src-hf-sort")?.value || "downloads");
    } else if (src === "github") {
      params.set("sort", $("src-gh-sort")?.value || "stars");
    }
    updateSrcResetVisibility();
    try {
      const res = await helper("/sources/search?" + params.toString());
      if (mine !== searchSeq) return;
      if (!window.SLMultitaskerModels.getHw()) await window.SLMultitaskerModels.loadInfo();
      if (mine !== searchSeq) return;
      const before = more ? items : [];
      const rawNorm = (res.items || []).map(x => normalizeSourceResult(x, x.source || (src === "all" ? "hf" : src)));
      // Keep round-robin mix on global search so every site appears near the top; fitFirst for single-site.
      const norm = src === "all" ? rawNorm : fitFirst(rawNorm);
      items = more ? [...items, ...norm.filter(n => !items.some(x => x.source === n.source && x.id === n.id))] : norm;
      lastSiteStats = res.sources || null;
      nextCursor = res.next || "";
      const via = res.apiDomain && res.apiDomain !== "civitai.red" ? ` (via ${res.apiDomain} fallback)` : "";
      if (src === "all" && lastSiteStats) {
        const hitSites = Object.values(lastSiteStats).filter(st => st && st.count > 0).length;
        msg.textContent = items.length ? `${items.length} results from ${hitSites} of ${Object.keys(lastSiteStats).length} sites` : "No matching models found across sites.";
      } else {
        msg.textContent = items.length ? `${items.length} results${via}` : "No matching models found.";
      }
      $("src-more").hidden = !nextCursor;
      renderResults();
      const hfNorm = norm.filter(x => x.source === "hf");
      if (hfNorm.length && src === "hf") {
        await addHfSizes(hfNorm);
        if (mine !== searchSeq) return;
        items = [...before, ...fitFirst(items.slice(before.length))];
        renderResults();
      }
    } catch (err) {
      if (mine !== searchSeq) return;
      msg.textContent = "Search failed: " + err.message;
      renderResults();
    }
  }

  const Safety = () => window.SLMultitaskerSafety;
  const srcSafetyFilter = { group: "", subs: new Set() };
  const srcTaskFilter = new Set();

  function getCardVersions(m, det) {
    const detVers = Array.isArray(det?.versions) ? normalizeVersionList(det.versions) : [];
    if (detVers.length) return detVers;
    return Array.isArray(m?.versions) ? m.versions : [];
  }

  function getActiveVersion(m, det) {
    const key = `${m.source}:${m.id}`;
    const vers = getCardVersions(m, det);
    if (!vers.length) return null;
    const pickedId = selectedVersions.get(key) || m.versionId || "";
    return vers.find(v => v.id && v.id === pickedId) || vers[0];
  }

  function renderCoverHtml(m, thumbUrl = "", baseLabel = "") {
    const blurCls = m.nsfw && blurNsfw ? "nsfw-blur" : "";
    const fbSubtitle = baseLabel || m.baseModel || m.type || m.source || "Model";
    const cover = thumbUrl || m.thumbnail || "";
    const fb = `<div class="src-thumb-fallback" ${cover ? "hidden" : ""}><span>${esc(initials(m.title))}</span><small>${esc(fbSubtitle)}</small></div>`;
    const img = cover
      ? `<img class="src-thumb ${blurCls}" src="${esc(cover)}" alt="${esc(m.title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false;">`
      : "";
    const nsfwBadge = m.nsfw ? `<span class="src-thumb-nsfw">18+</span>` : "";
    return `<div class="src-thumb-wrap">${img}${fb}${nsfwBadge}</div>`;
  }

  function renderResults() {
    const list = $("src-list");
    if (!list) return;
    const s = Safety();
    const clsList = items.map(m => {
      const det = details.get(`${m.source}:${m.id}`);
      const activeVer = m.source === "civitai" ? getActiveVersion(m, det) : null;
      return s ? s.classifyModel({
        name: m.title || m.id,
        author: m.author,
        type: m.type,
        baseModel: activeVer ? activeVer.baseModel : m.baseModel,
        subfolder: m.subfolder,
        tags: [...(m.tags || []), ...(activeVer ? activeVer.triggerWords : (m.triggerWords || [])), m.type, activeVer ? activeVer.baseModel : m.baseModel].filter(Boolean),
        description: activeVer ? activeVer.description : m.description,
        nsfw: m.nsfw,
      }) : null;
    });
    const tagsList = items.map(m => {
      const det = details.get(`${m.source}:${m.id}`);
      const activeVer = m.source === "civitai" ? getActiveVersion(m, det) : null;
      const filenames = det?.files ? det.files.map(f => f.name) : [];
      return s?.classifyModelTags ? s.classifyModelTags({
        name: m.title || m.id,
        versionName: activeVer ? activeVer.name : (m.versionName || ""),
        baseModel: activeVer ? activeVer.baseModel : m.baseModel,
        type: m.type,
        subfolder: m.subfolder,
        tags: m.tags || [],
        description: activeVer ? activeVer.description : m.description,
        filenames,
      }) : [];
    });
    const siteBox = $("src-site-filters");
    if (siteBox) {
      const sCounts = {};
      for (const it of items) sCounts[it.source] = (sCounts[it.source] || 0) + 1;
      const siteIds = Object.keys(sCounts);
      const showSites = activeSource === "all" && siteIds.length > 0;
      siteBox.hidden = !showSites;
      if (showSites) {
        siteIds.sort((a, b) => (sCounts[b] || 0) - (sCounts[a] || 0));
        const allBtn = `<button type="button" class="chip src-site-chip" data-site-flt="" aria-pressed="${srcSiteFilter.size === 0}">All sites <span class="safety-cnt">${items.length}</span></button>`;
        const chips = siteIds.map(sid => {
          const sm = SOURCE_META[sid] || { label: sid, color: "#94a3b8" };
          return `<button type="button" class="chip src-site-chip" data-site-flt="${esc(sid)}" style="--c:${sm.color}" aria-pressed="${srcSiteFilter.has(sid)}">${esc(sm.label)} <span class="safety-cnt">${sCounts[sid]}</span></button>`;
        }).join("");
        siteBox.innerHTML = allBtn + chips;
      } else {
        siteBox.innerHTML = "";
      }
    }
    const sfBox = $("src-safety-filters");
    if (sfBox && s) {
      sfBox.hidden = !items.length;
      sfBox.innerHTML = items.length ? s.buildFilterBarHTML(clsList, srcSafetyFilter) : "";
    }
    const tfBox = $("src-task-filters");
    if (tfBox && s?.MODEL_TASK_FILTERS) {
      const tCounts = {};
      for (const tl of tagsList) for (const t of tl) tCounts[t.id] = (tCounts[t.id] || 0) + 1;
      const chips = s.MODEL_TASK_FILTERS.filter(f => (tCounts[f.id] || 0) > 0 || srcTaskFilter.has(f.id));
      tfBox.hidden = !chips.length;
      tfBox.innerHTML = chips.map(f => `<button type="button" class="chip src-task-chip" data-task-tag="${esc(f.id)}" aria-pressed="${srcTaskFilter.has(f.id)}">${esc(f.label)} <span class="safety-cnt">${tCounts[f.id] || 0}</span></button>`).join("");
    }
    const pairs = items.map((m, i) => ({ m, idx: i, cls: clsList[i], capTags: tagsList[i] }))
      .filter(({ m, cls, capTags }) => (!srcSiteFilter.size || srcSiteFilter.has(m.source))
        && (!s || s.matchesSafetyFilter(cls, srcSafetyFilter))
        && (!srcTaskFilter.size || capTags.some(t => srcTaskFilter.has(t.id))));
    const srcLimEl = $("src-limit");
    if (srcLimEl && Number(srcLimEl.value) !== srcLimit) srcLimEl.value = String(srcLimit);
    const visiblePairs = srcLimit > 0 ? pairs.slice(0, srcLimit) : pairs;
    const onlineCnt = $("m-cnt-online");
    if (onlineCnt && activeSource !== "hf-gguf") {
      onlineCnt.hidden = !items.length;
      onlineCnt.textContent = items.length ? `${pairs.length} shown` : "";
    }
    const msg = $("src-msg");
    if (msg && items.length) {
      if (srcSiteFilter.size || s?.hasActiveSafetyFilter?.(srcSafetyFilter) || srcTaskFilter.size) {
        msg.textContent = `${visiblePairs.length < pairs.length ? `Showing ${visiblePairs.length} of ${pairs.length}` : `${pairs.length}`} of ${items.length} results matching filter`;
      } else if (visiblePairs.length < pairs.length) {
        msg.textContent = `Showing ${visiblePairs.length} of ${pairs.length} results`;
      }
    }
    list.innerHTML = visiblePairs.map(({ m, idx, cls, capTags }) => {
      const key = `${m.source}:${m.id}`;
      const isOpen = opened.has(key);
      const det = details.get(key);
      const isCiv = m.source === "civitai";
      const vers = isCiv ? getCardVersions(m, det) : [];
      const activeVer = isCiv ? getActiveVersion(m, det) : null;
      const subText = s && cls ? s.safetySubsText(cls) : "";
      const approvalTotal = (Number(m.likes) || 0) + (Number(m.thumbsDown) || 0);
      const approvalStr = isCiv && approvalTotal > 0 && (Number(m.thumbsDown) || 0) > 0
        ? `${Math.round(100 * (Number(m.likes) || 0) / approvalTotal)}% up`
        : "";
      const statsStr = m.source === "github"
        ? `${compact(m.likes)} stars`
        : `${compact(m.downloads)} downloads · ${compact(m.likes)} likes${approvalStr ? ` (${approvalStr})` : ""}${m.comments ? ` · ${compact(m.comments)} comments` : ""}`;
      const cardBase = activeVer ? activeVer.baseModel : m.baseModel;
      const cardUpdated = activeVer ? activeVer.publishedAt : m.updated;
      const cardThumb = activeVer ? activeVer.thumbnail : m.thumbnail;
      const capTagsHtml = s?.renderModelTagsHTML ? s.renderModelTagsHTML(capTags, 6) : "";
      const metaParts = [
        m.author ? esc(m.author) : "",
        m.type ? glTerm(m.type) : "",
        cardBase ? glTerm(cardBase) : "",
        esc(statsStr),
        cardUpdated ? esc(cardUpdated) : "",
        m.nsfw ? esc("18+") : "",
        m.gated ? esc("Login required") : "",
        subText ? esc(subText) : "",
      ].filter(Boolean).join(" · ");

      // Strict per-version isolation: Civitai cards never mix triggers/descriptions from sibling versions.
      const cardTriggers = activeVer
        ? normalizeTriggerList(activeVer.triggerWords, 12)
        : (m.triggerWords.length ? m.triggerWords : normalizeTriggerList(det?.triggerWords, 10));
      const trigHtml = renderTriggerBar(
        cardTriggers,
        `<button type="button" class="quiet src-trig-act" data-send-src="${idx}">Send to Images</button>`
      );
      const cardDesc = activeVer
        ? cleanModelDescription(activeVer.description || "", 1000)
        : (m.description || srcDescCache.get(key) || det?.description || "");
      const descKey = activeVer ? `${key}:${activeVer.id}` : key;
      const needLazyDesc = !cardDesc && m.source === "hf" && !srcDescCache.has(key);

      const verSelectHtml = isCiv && vers.length > 1
        ? `<select class="src-ver-select" data-ver-key="${esc(key)}" aria-label="Select model version">${
          vers.map(v => `<option value="${esc(v.id)}" ${activeVer?.id === v.id ? "selected" : ""}>${esc(v.name)}${v.baseModel ? ` · ${esc(v.baseModel)}` : ""}</option>`).join("")
        }</select>`
        : "";

      let filesHtml = "";
      if (isOpen) {
        if (!det) {
          filesHtml = `<div class="src-files-drawer"><div class="dim">Loading files for this version…</div></div>`;
        } else if (!det.files?.length) {
          const noteTxt = det.note || "No downloadable model or .zip files found in this entry.";
          const pageLink = safeHttpUrl(det.pageUrl || m.url);
          filesHtml = `<div class="src-files-drawer"><div class="dim">${esc(noteTxt)}${pageLink ? ` <a href="${esc(pageLink)}" target="_blank" rel="noopener" style="color:var(--mint)">Open on ${esc(SOURCE_META[m.source]?.label || m.source)} ↗</a>` : ""}</div></div>`;
        } else {
          const indexedFiles = det.files.map((f, origIdx) => ({ f, origIdx }));
          const scopedFiles = activeVer
            ? indexedFiles.filter(({ f }) => !f.versionId || String(f.versionId) === activeVer.id)
            : indexedFiles;
          if (!scopedFiles.length) {
            filesHtml = `<div class="src-files-drawer"><div class="dim">No downloadable files listed for ${esc(activeVer?.name || "this version")}.</div></div>`;
          } else {
            const rows = scopedFiles.map(({ f, origIdx }) => {
              const fmt = classifyModelFormat(f.name);
              let pickedFolder = f.subfolder || "";
              let pickedReason = f.subfolderReason || "";
              if (!pickedReason || !pickedFolder) {
                const clientPick = classifyComfySubfolder(m.type, f.name, {
                  title: m.title,
                  versionName: f.version || activeVer?.name || "",
                  baseModel: cardBase || "",
                  tags: m.tags,
                  description: activeVer?.description || m.description || det?.description || "",
                  source: m.source,
                  path: f.path || f.relPath || f.name,
                });
                if (!pickedFolder || (pickedFolder === "strata" && clientPick.folder !== "strata") || (pickedFolder === "checkpoints" && clientPick.folder !== "checkpoints")) {
                  pickedFolder = clientPick.folder;
                  pickedReason = clientPick.reason;
                } else if (!pickedReason) {
                  pickedReason = clientPick.reason;
                }
              }
              const folderChoices = ["strata", ...COMFY_SUBFOLDERS];
              if (EXTRA_COMFY_SUBFOLDERS.includes(pickedFolder) && !folderChoices.includes(pickedFolder)) {
                folderChoices.push(pickedFolder);
              }
              const destOptions = folderChoices.map(sf => `<option value="${sf}" ${pickedFolder === sf ? "selected" : ""}>${sf === "strata" ? "SL Multitasker models/" : sf + "/"}</option>`).join("");
              const typeBadge = f.fileType && !["Model", "Pruned Model"].includes(f.fileType) ? `<span class="dim">(${esc(f.fileType)})</span>` : "";
              return `<div class="row file src-file">
                <span class="grow">${esc(f.name)} ${!activeVer && f.version ? `<span class="dim">(${esc(f.version)})</span>` : ""} ${typeBadge} <span class="dim">${size(f.size)}</span></span>
                <button type="button" class="tag plain gl-badge-btn" data-gl-term="${esc(fmt.pickle ? "pickle" : (fmt.archive ? "zip" : fmt.label.toLowerCase()))}" style="--c:${fmt.pickle ? "#fbbf24" : (fmt.archive ? "#38bdf8" : "#2ee59d")}" title="${esc(fmt.archive ? "Zip archive — will automatically extract model files into the destination folder" : `Click for info about ${fmt.label}`)}">${esc(fmt.label)}</button>
                <select class="src-dest" data-dest="${esc(key)}:${origIdx}" aria-label="Destination folder" title="${esc(pickedReason || "Auto-selected destination folder")}">${destOptions}</select>
                <button type="button" data-dl-key="${esc(key)}" data-dl-idx="${origIdx}">${fmt.archive ? "Download & Extract" : "Download"}</button>
              </div>`;
            }).join("");
            filesHtml = `<div class="src-files-drawer">${rows}</div>`;
          }
        }
      }

      const fetchAttrs = needLazyDesc
        ? ` data-fetch-desc="${esc(key)}" data-desc-src="${esc(m.source)}" data-desc-id="${esc(m.id)}"`
        : "";
      const sm = SOURCE_META[m.source] || { label: m.source, short: m.source, region: "", color: "#94a3b8" };
      const originLabel = m.source === "civarchive" && m.platform ? `CivArchive · ${m.platform}` : sm.short;
      const originBadge = `<span class="src-origin-tag" style="--c:${sm.color}" title="Source: ${esc(sm.label)}${sm.region ? ` (${esc(sm.region)})` : ""}">${esc(originLabel)}</span>`;
      const showGalBtn = isCiv || m.source === "hf";
      const showInsBtn = isCiv || m.source === "hf" || m.source === "github";
      return `<article class="card src-card"${fetchAttrs}>
        <div class="src-card-head">
          ${renderCoverHtml(m, cardThumb, cardBase)}
          <div class="src-card-body">
            <div class="src-title-row">
              <b class="src-title grow">${esc(m.title)}</b>
              ${originBadge}
              ${fitHTML(m)}
              ${cls && s?.safetyBadgeHTML ? s.safetyBadgeHTML(cls) : ""}
            </div>
            ${verSelectHtml}
            ${capTagsHtml}
            <div class="src-meta">${metaParts}</div>
            <div class="src-desc-slot" data-desc-slot="${esc(key)}">${cardDesc ? renderDescBlock(cardDesc, descKey, "src-desc") : ""}</div>
            ${trigHtml}
            <div class="src-actions">
              <button type="button" data-expand-key="${esc(key)}" data-src="${esc(m.source)}" data-id="${esc(m.id)}" data-ver-id="${esc(activeVer?.id || "")}">${isOpen ? "Hide files" : "Files"}</button>
              ${showGalBtn ? `<button type="button" data-gal-idx="${idx}">Gallery</button>` : ""}
              ${showInsBtn ? `<button type="button" class="quiet" data-ins-idx="${idx}" title="Quick benchmarks, stats &amp; reviews">Reviews</button>` : ""}
              ${m.url ? `<a class="src-ext-link" href="${esc(m.url)}" target="_blank" rel="noopener">Source</a>` : ""}
            </div>
          </div>
        </div>
        ${filesHtml}
      </article>`;
    }).join("") + (visiblePairs.length < pairs.length
      ? `<div class="m-limit-bar"><span>Showing ${visiblePairs.length} of ${pairs.length} results</span><span class="row" style="gap:6px"><button type="button" class="quiet" data-src-show-more="1">Show ${Math.min(12, pairs.length - visiblePairs.length)} more</button><button type="button" class="quiet" data-src-show-all="1">Show all</button></span></div>`
      : "");
    scheduleLazyDescriptions();
  }

  // ---------- In-App User Gallery Modal ----------
  const galState = {
    ctx: null,
    items: [],
    selectedIdx: -1,
    nextCursor: "",
    loading: false,
    sort: "Most Reactions",
    period: "AllTime",
    mediaFilter: "all",
    nsfw: true,
    blur: true,
    versionId: "",
    versionName: "",
    baseModel: "",
    matchedVersionId: "",
    versions: [],
    triggers: [],
    description: "",
    sourceUrl: "",
    note: "",
  };

  function getVisibleGalleryIndices() {
    const out = [];
    galState.items.forEach((it, idx) => {
      if (galState.mediaFilter === "image" && it.mediaType === "video") return;
      if (galState.mediaFilter === "video" && it.mediaType !== "video") return;
      out.push(idx);
    });
    return out;
  }

  function updateGalleryMediaBar() {
    const bar = $("src-gal-media");
    if (!bar) return;
    const total = galState.items.length;
    const vids = galState.items.filter(x => x.mediaType === "video").length;
    const imgs = total - vids;
    bar.querySelectorAll("[data-gal-media]").forEach(btn => {
      const m = btn.dataset.galMedia;
      btn.setAttribute("aria-pressed", String(galState.mediaFilter === m));
      if (m === "all") btn.textContent = total ? `All ${total}` : "All";
      else if (m === "image") btn.textContent = total ? `Pictures ${imgs}` : "Pictures";
      else if (m === "video") btn.textContent = total ? `Videos ${vids}` : "Videos";
    });
  }

  function matchingLocalRenders(ctx) {
    const all = window.SLMultitaskerComfy?.getGallery?.() || [];
    if (!ctx || !all.length) return [];
    const stem = s => String(s || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "").toLowerCase();
    const targetName = stem(ctx.filename || ctx.title || ctx.id);
    const rel = String(ctx.relPath || "").toLowerCase();
    const viewUrl = window.SLMultitaskerComfy?.viewUrl;
    const matched = [];
    for (const im of all) {
      const ck = String(im.checkpoint || "").toLowerCase();
      const loras = Array.isArray(im.loras) ? im.loras.map(l => String(l?.name || l || "").toLowerCase()) : [];
      const hit = (rel && (ck === rel || loras.includes(rel)))
        || (targetName && targetName.length >= 3 && (stem(ck).includes(targetName) || loras.some(l => stem(l).includes(targetName))));
      if (hit && viewUrl) {
        const isVid = im.mediaType === "video" || /\.(mp4|webm|mov|mkv)$/i.test(String(im.filename || ""));
        matched.push(normalizeGalleryItem({
          id: `local-${im.filename}`,
          localUrl: viewUrl(im),
          mediaType: isVid ? "video" : "image",
          width: im.width,
          height: im.height,
          author: "Your Studio",
          prompt: im.prompt || "",
          negative: im.negative || "",
          seed: im.seed,
          steps: im.steps,
          cfg: im.cfg,
          sampler: im.sampler,
          scheduler: im.scheduler,
          model: im.checkpoint || "",
          isLocal: true,
        }));
      }
    }
    return matched;
  }

  const galLbZoom = { scale: 1, tx: 0, ty: 0, dragging: false, moved: false, startX: 0, startY: 0, baseTx: 0, baseTy: 0 };

  function applyGalLbTransform(reset = false) {
    const stage = $("src-gal-lb-stage");
    const img = $("src-gal-lb-img");
    const pct = $("src-gal-lb-zoom-pct");
    if (reset) { galLbZoom.scale = 1; galLbZoom.tx = 0; galLbZoom.ty = 0; }
    galLbZoom.scale = Math.max(1, Math.min(4, galLbZoom.scale));
    if (galLbZoom.scale <= 1.001) { galLbZoom.scale = 1; galLbZoom.tx = 0; galLbZoom.ty = 0; }
    if (img) img.style.transform = `translate3d(${galLbZoom.tx}px, ${galLbZoom.ty}px, 0) scale(${galLbZoom.scale})`;
    if (stage) stage.classList.toggle("is-zoomed", galLbZoom.scale > 1.01);
    if (pct) pct.textContent = `${Math.round(galLbZoom.scale * 100)}%`;
  }

  function stepGalLbZoom(delta, centerToggle = false) {
    const vid = $("src-gal-lb-vid");
    if (vid && !vid.hidden) return;
    if (centerToggle) {
      if (galLbZoom.scale > 1.05) applyGalLbTransform(true);
      else { galLbZoom.scale = 2; applyGalLbTransform(false); }
      return;
    }
    galLbZoom.scale = Math.round((galLbZoom.scale + delta) * 100) / 100;
    applyGalLbTransform(false);
  }

  function buildParamsRows(item) {
    return [
      ["Model", item.model],
      ["Sampler", item.sampler ? `${item.sampler}${item.scheduler ? " / " + item.scheduler : ""}` : ""],
      ["Steps", item.steps ? String(item.steps) : ""],
      ["CFG Scale", item.cfg ? String(item.cfg) : ""],
      ["Seed", item.seed !== "" ? String(item.seed) : ""],
      ["CLIP Skip", item.clipSkip ? String(item.clipSkip) : ""],
    ].filter(([, v]) => v);
  }

  function emptyPromptLabel(item) {
    if (item?.metaStatus === "loading") return "Fetching author prompt…";
    if (item?.metaStatus === "error") return "Could not fetch prompt metadata right now. Click Retry to try again.";
    return item?.isLocal ? "No prompt recorded for this render." : "No prompt metadata returned for this image.";
  }

  function formatItemStats(item) {
    const parts = [];
    if (item.reactions) parts.push(`♥ ${compact(item.reactions)}`);
    if (item.comments) parts.push(`💬 ${compact(item.comments)}`);
    if (item.width && item.height) parts.push(`${item.width}×${item.height}`);
    if (item.baseWidth && item.baseHeight && (item.baseWidth !== item.width || item.baseHeight !== item.height)) {
      parts.push(`gen ${item.baseWidth}×${item.baseHeight}`);
    }
    return parts.join(" · ");
  }

  function renderResourcesHtml(item) {
    const list = Array.isArray(item?.resources) ? item.resources : [];
    if (!list.length) return "";
    return `<span class="src-triggers-lbl">Resources used</span>` +
      list.map(r => `<div class="gal-res-row"><span class="gal-res-name">${esc(r.name)}</span><span class="gal-res-ver">${esc([r.versionName, r.type].filter(Boolean).join(" · "))}</span></div>`).join("");
  }

  function applyImageMetaPayload(item, payload) {
    if (!item || !payload) return;
    const m = payload.meta && typeof payload.meta === "object" ? payload.meta : {};
    if (m.prompt) item.prompt = String(m.prompt);
    if (m.negativePrompt && !item.negative) item.negative = String(m.negativePrompt);
    if (m.sampler && !item.sampler) item.sampler = String(m.sampler);
    if (m.scheduler && !item.scheduler) item.scheduler = String(m.scheduler);
    if (m.steps && !item.steps) item.steps = Number(m.steps) || 0;
    if (m.cfgScale && !item.cfg) item.cfg = Number(m.cfgScale) || 0;
    if (m.seed !== undefined && m.seed !== null && m.seed !== "" && item.seed === "") item.seed = m.seed;
    if (m.model && !item.model) item.model = String(m.model);
    if (m.clipSkip && !item.clipSkip) item.clipSkip = Number(m.clipSkip) || 0;
    if (payload.baseWidth) item.baseWidth = Number(payload.baseWidth) || item.baseWidth;
    if (payload.baseHeight) item.baseHeight = Number(payload.baseHeight) || item.baseHeight;
    if (Array.isArray(payload.resources) && payload.resources.length) {
      item.resources = payload.resources.map(r => ({
        name: String(r.name || r.type || "Resource"),
        versionName: String(r.versionName || ""),
        type: String(r.type || ""),
      }));
    }
    item.metaNote = String(payload.note || "");
    if (payload.lookupError && !item.prompt) {
      item.metaStatus = "error";
      item.metaError = item.metaNote || "Upstream lookup failed";
    } else {
      item.metaStatus = item.prompt ? "loaded" : "none";
      item.metaError = "";
    }
  }

  function renderMetaNoteAndRetry(item, noteEl, retryBtn) {
    const showRetry = Boolean(item && !item.isLocal && !item.prompt && item.metaStatus !== "loading" && /^\d{1,12}$/.test(String(item.id || "")));
    if (retryBtn) retryBtn.hidden = !showRetry;
    if (noteEl) {
      const txt = !item?.prompt && item?.metaStatus !== "loading" ? (item?.metaNote || item?.metaError || "") : "";
      noteEl.hidden = !txt;
      noteEl.textContent = txt;
      noteEl.classList.toggle("is-err", item?.metaStatus === "error");
    }
  }

  function syncOpenMetaViews(item) {
    const active = galState.items[galState.selectedIdx];
    if (active === item) {
      renderGalleryInspector();
      if ($("src-gal-lightbox")?.open) renderGalleryLightbox(true);
    }
    // Update the tile's "P" indicator without resetting the whole grid scroll
    const idx = galState.items.indexOf(item);
    if (idx >= 0 && item.prompt) {
      document.querySelectorAll(`[data-gal-pick="${idx}"] .gal-tile-meta`).forEach(metaEl => {
        if (!metaEl.querySelector(".gal-tile-p")) {
          metaEl.insertAdjacentHTML("beforeend", `<span class="gal-tile-p" title="Includes author prompt & parameters">P</span>`);
        }
      });
    }
  }

  function ensureItemImageMeta(item, forceRefresh = false) {
    if (!item || item.isLocal) return;
    if (!forceRefresh && (item.prompt || item.metaStatus !== "idle")) return;
    if (!/^\d{1,12}$/.test(String(item.id || ""))) {
      item.metaStatus = "none";
      return;
    }
    const id = String(item.id);
    if (!forceRefresh && imageMetaCache.has(id)) {
      applyImageMetaPayload(item, imageMetaCache.get(id));
      syncOpenMetaViews(item);
      return;
    }
    if (forceRefresh) imageMetaCache.delete(id);
    const reqSeq = (item._metaReqSeq || 0) + 1;
    item._metaReqSeq = reqSeq;
    item.metaStatus = "loading";
    item.metaNote = "";
    item.metaError = "";
    syncOpenMetaViews(item);
    let p = !forceRefresh ? imageMetaInflight.get(id) : null;
    if (!p) {
      const qs = new URLSearchParams({ id });
      if (item.url && /^https:\/\//i.test(item.url)) qs.set("url", item.url);
      if (forceRefresh) qs.set("refresh", "1");
      p = helper(`/sources/image-meta?${qs.toString()}`)
        .then(res => {
          if (res && !res.lookupError) imageMetaCache.set(id, res);
          return res;
        })
        .catch(err => ({ ok: false, lookupError: true, note: err?.message || "Could not reach helper for prompt lookup." }))
        .finally(() => { imageMetaInflight.delete(id); });
      imageMetaInflight.set(id, p);
    }
    p.then(res => {
      if (item._metaReqSeq !== reqSeq) return;
      if (res) applyImageMetaPayload(item, res);
      else {
        item.metaStatus = "error";
        item.metaError = "Prompt lookup failed.";
      }
      syncOpenMetaViews(item);
    });
  }

  function renderGalleryVersionBar() {
    const sel = $("src-gal-ver");
    if (sel) {
      if (galState.versions.length > 1) {
        sel.hidden = false;
        sel.innerHTML = galState.versions.map(v => {
          const mark = galState.matchedVersionId && v.id === galState.matchedVersionId ? " (installed)" : "";
          const base = v.baseModel ? ` · ${v.baseModel}` : "";
          return `<option value="${esc(v.id)}" ${v.id === galState.versionId ? "selected" : ""}>${esc(v.name)}${esc(base)}${mark}</option>`;
        }).join("");
      } else {
        sel.hidden = true;
        sel.innerHTML = "";
      }
    }
    const subParts = [galState.ctx?.author, galState.versionName, galState.baseModel, galState.ctx?.category || galState.ctx?.source].filter(Boolean);
    if ($("src-gal-sub")) $("src-gal-sub").textContent = subParts.join(" · ");
    if ($("src-gal-desc")) {
      $("src-gal-desc").hidden = !galState.description;
      $("src-gal-desc").textContent = galState.description;
    }
    if ($("src-gal-send-trigs")) $("src-gal-send-trigs").hidden = !galState.triggers.length;
  }

  function applyGalleryVersion(ver) {
    if (!ver) return;
    galState.versionId = String(ver.id || "");
    galState.versionName = String(ver.name || "");
    galState.baseModel = String(ver.baseModel || "");
    galState.triggers = normalizeTriggerList(ver.triggerWords, 20);
    galState.description = cleanModelDescription(ver.description || "", 1200);
    renderGalleryVersionBar();
  }

  function renderGalleryLightbox(keepMedia = false) {
    const dlg = $("src-gal-lightbox");
    const item = galState.items[galState.selectedIdx];
    if (!dlg || !item) return;

    if (!keepMedia) {
      const imgEl = $("src-gal-lb-img");
      const vidEl = $("src-gal-lb-vid");
      const zoomBar = $("src-gal-lb-zoom-bar");
      applyGalLbTransform(true);
      if (item.mediaType === "video") {
        if (imgEl) { imgEl.hidden = true; imgEl.removeAttribute("src"); }
        if (vidEl) { vidEl.hidden = false; vidEl.src = item.url; }
        if (zoomBar) zoomBar.hidden = true;
      } else {
        if (vidEl) { try { vidEl.pause(); } catch {} vidEl.hidden = true; vidEl.removeAttribute("src"); }
        if (imgEl) {
          imgEl.hidden = false;
          imgEl.src = item.url;
          imgEl.alt = galState.ctx?.title || "Gallery image";
        }
        if (zoomBar) zoomBar.hidden = false;
      }
    }
    const vis = getVisibleGalleryIndices();
    const posInVis = vis.indexOf(galState.selectedIdx);
    const titleBits = [galState.ctx?.title || "Gallery preview", galState.versionName].filter(Boolean);
    if ($("src-gal-lb-title")) $("src-gal-lb-title").textContent = titleBits.join(" · ");
    if ($("src-gal-lb-counter")) $("src-gal-lb-counter").textContent = vis.length ? `${(posInVis >= 0 ? posInVis : 0) + 1} / ${vis.length}` : "0 / 0";
    if ($("src-gal-lb-dims")) $("src-gal-lb-dims").textContent = item.width && item.height ? `${item.width}×${item.height}` : "";
    if ($("src-gal-lb-credit")) $("src-gal-lb-credit").textContent = item.author ? `Author: ${item.author}` : (item.isLocal ? "Your Studio render" : "Community render");
    if ($("src-gal-lb-stats")) $("src-gal-lb-stats").textContent = formatItemStats(item);

    const rows = buildParamsRows(item);
    if ($("src-gal-lb-params")) {
      $("src-gal-lb-params").hidden = !rows.length;
      $("src-gal-lb-params").innerHTML = rows.map(([k, v]) => `<div><span>${esc(k)}</span><br><b>${esc(v)}</b></div>`).join("");
    }
    const resBox = $("src-gal-lb-resources");
    if (resBox) {
      const rHtml = renderResourcesHtml(item);
      resBox.hidden = !rHtml;
      resBox.innerHTML = rHtml;
    }
    const trigs = item.triggers?.length ? item.triggers : galState.triggers;
    if ($("src-gal-lb-trigs")) {
      if (trigs.length) {
        $("src-gal-lb-trigs").hidden = false;
        $("src-gal-lb-trigs").innerHTML = `<span class="src-triggers-lbl">${galState.versionName ? esc(galState.versionName) + " triggers" : "Triggers"}</span>` +
          trigs.slice(0, 12).map(t => `<button type="button" class="src-trig-tok" data-copy-trig="${esc(t)}">${esc(t)}</button>`).join("");
      } else {
        $("src-gal-lb-trigs").hidden = true;
        $("src-gal-lb-trigs").innerHTML = "";
      }
    }
    const posEl = $("src-gal-lb-pos");
    if (posEl) {
      const hasPrompt = Boolean(item.prompt);
      posEl.value = hasPrompt ? item.prompt : emptyPromptLabel(item);
      posEl.classList.toggle("is-empty", !hasPrompt);
    }
    if ($("src-gal-lb-neg-wrap") && $("src-gal-lb-neg")) {
      $("src-gal-lb-neg-wrap").hidden = !item.negative;
      $("src-gal-lb-neg").value = item.negative || "";
    }
    if ($("src-gal-lb-copy")) $("src-gal-lb-copy").disabled = !item.prompt;
    renderMetaNoteAndRetry(item, $("src-gal-lb-meta-note"), $("src-gal-lb-retry"));
    const extA = $("src-gal-lb-ext");
    if (extA) {
      const href = item.postUrl || galState.sourceUrl || "";
      extA.hidden = !href || item.isLocal;
      if (href) extA.href = href;
    }
    const multi = vis.length > 1;
    if ($("src-gal-lb-prev")) $("src-gal-lb-prev").hidden = !multi;
    if ($("src-gal-lb-next")) $("src-gal-lb-next").hidden = !multi;
    if (!keepMedia) ensureItemImageMeta(item);
  }

  function openGalleryLightbox(idx) {
    if (!galState.items.length) return;
    const safeIdx = ((idx % galState.items.length) + galState.items.length) % galState.items.length;
    galState.selectedIdx = safeIdx;
    renderGalleryGrid();
    renderGalleryLightbox(false);
    const dlg = $("src-gal-lightbox");
    if (dlg && !dlg.open) dlg.showModal();
  }

  function stepGalleryLightbox(delta) {
    const vis = getVisibleGalleryIndices();
    if (!vis.length) return;
    const curPos = vis.indexOf(galState.selectedIdx);
    const nextPos = curPos >= 0 ? (curPos + delta + vis.length) % vis.length : 0;
    galState.selectedIdx = vis[nextPos];
    renderGalleryGrid();
    renderGalleryLightbox(false);
  }

  function renderGalleryInspector() {
    const emptyEl = $("src-gal-empty-ins");
    const detailEl = $("src-gal-detail");
    if (!emptyEl || !detailEl) return;
    const item = galState.items[galState.selectedIdx];
    if (!item) {
      emptyEl.hidden = false;
      detailEl.hidden = true;
      return;
    }
    emptyEl.hidden = true;
    detailEl.hidden = false;
    const prev = $("src-gal-prev");
    if (prev && prev.dataset.renderedUrl !== item.url) {
      prev.dataset.renderedUrl = item.url;
      const zoomBtn = `<button type="button" class="gal-prev-zoom-btn" data-gal-zoom-current="1" title="Zoom & view full prompt">Zoom</button>`;
      prev.classList.toggle("is-zoomable", item.mediaType !== "video");
      if (item.mediaType === "video") {
        prev.innerHTML = `${zoomBtn}<video src="${esc(item.url)}" controls loop playsinline referrerpolicy="no-referrer"></video>`;
      } else {
        prev.innerHTML = `${zoomBtn}<img src="${esc(item.url)}" data-gal-zoom-current="1" alt="${esc(galState.ctx?.title || "Gallery image")}" title="Click to zoom" referrerpolicy="no-referrer" onerror="this.alt='Preview unavailable from remote host';">`;
      }
    }
    if ($("src-gal-credit")) {
      $("src-gal-credit").textContent = item.author ? `Author: ${item.author}` : (item.isLocal ? "Your Studio render" : "Community render");
    }
    if ($("src-gal-stats")) {
      $("src-gal-stats").textContent = formatItemStats(item);
    }
    const paramsBox = $("src-gal-params");
    if (paramsBox) {
      const rows = buildParamsRows(item);
      paramsBox.hidden = !rows.length;
      paramsBox.innerHTML = rows.map(([k, v]) => `<div><span>${esc(k)}</span><br><b>${esc(v)}</b></div>`).join("");
    }
    const resBox = $("src-gal-resources");
    if (resBox) {
      const rHtml = renderResourcesHtml(item);
      resBox.hidden = !rHtml;
      resBox.innerHTML = rHtml;
    }
    const trigBox = $("src-gal-trig-ins");
    const trigs = item.triggers?.length ? item.triggers : galState.triggers;
    if (trigBox) {
      if (trigs.length) {
        trigBox.hidden = false;
        trigBox.innerHTML = `<span class="src-triggers-lbl">${galState.versionName ? esc(galState.versionName) + " triggers" : "Triggers"}</span>` +
          trigs.slice(0, 12).map(t => `<button type="button" class="src-trig-tok" data-copy-trig="${esc(t)}">${esc(t)}</button>`).join("");
      } else {
        trigBox.hidden = true;
        trigBox.innerHTML = "";
      }
    }
    if ($("src-gal-pos-wrap") && $("src-gal-pos")) {
      $("src-gal-pos-wrap").hidden = false;
      const hasPrompt = Boolean(item.prompt);
      $("src-gal-pos").value = hasPrompt ? item.prompt : emptyPromptLabel(item);
      $("src-gal-pos").classList.toggle("is-empty", !hasPrompt);
    }
    if ($("src-gal-neg-wrap") && $("src-gal-neg")) {
      $("src-gal-neg-wrap").hidden = !item.negative;
      $("src-gal-neg").value = item.negative || "";
    }
    if ($("src-gal-copy-pos")) $("src-gal-copy-pos").disabled = !item.prompt;
    renderMetaNoteAndRetry(item, $("src-gal-meta-note"), $("src-gal-retry-meta"));
    ensureItemImageMeta(item);
  }

  function renderGalleryGrid() {
    const grid = $("src-gal-grid");
    const localSec = $("src-gal-local-sec");
    const localGrid = $("src-gal-local-grid");
    if (!grid) return;

    updateGalleryMediaBar();
    const visSet = new Set(getVisibleGalleryIndices());
    if (!visSet.has(galState.selectedIdx)) {
      const firstVis = [...visSet][0];
      galState.selectedIdx = firstVis !== undefined ? firstVis : -1;
    }

    const remoteItems = galState.items.filter((x, i) => !x.isLocal && visSet.has(i));
    const localItems = galState.items.filter((x, i) => x.isLocal && visSet.has(i));

    const tileHtml = (item, globalIdx) => {
      const blurCls = item.nsfw && galState.blur ? "nsfw-blur" : "";
      const sel = globalIdx === galState.selectedIdx ? "true" : "false";
      const hasPrompt = Boolean(item.prompt);
      const isVid = item.mediaType === "video";
      const stat = item.isLocal ? "Local" : (item.reactions ? `♥ ${compact(item.reactions)}` : (isVid ? "Video" : ""));
      const thumbIsVidFile = isVid && /\.(mp4|webm|mov|mkv)(\?|$)/i.test(String(item.thumb || ""));
      const mediaEl = thumbIsVidFile
        ? `<video src="${esc(item.thumb)}" muted preload="metadata" playsinline class="${blurCls}" referrerpolicy="no-referrer"></video>`
        : `<img src="${esc(item.thumb)}" alt="" loading="lazy" class="${blurCls}" referrerpolicy="no-referrer" onerror="this.style.opacity='0.2';">`;
      return `<div class="gal-tile-wrap">
        <button type="button" class="gal-tile" data-gal-pick="${globalIdx}" aria-selected="${sel}" title="Click to inspect · Double-click to zoom">
          ${mediaEl}
          ${isVid ? `<span class="gal-tile-vid">VIDEO</span>` : ""}
          <div class="gal-tile-meta"><span>${esc(stat)}</span>${hasPrompt ? `<span class="gal-tile-p" title="Includes author prompt & parameters">P</span>` : ""}</div>
        </button>
        <button type="button" class="gal-tile-zoom" data-gal-zoom="${globalIdx}" aria-label="Zoom image and view author prompt" title="Zoom & view prompt">Zoom</button>
      </div>`;
    };

    if (!remoteItems.length && !galState.loading) {
      const allRemoteCount = galState.items.filter(x => !x.isLocal).length;
      const filterLabel = galState.mediaFilter === "video" ? "videos" : (galState.mediaFilter === "image" ? "pictures" : "community images");
      const msg = allRemoteCount && galState.mediaFilter !== "all"
        ? `No ${filterLabel} in the ${allRemoteCount} loaded items yet.${galState.nextCursor ? " Click Load more to fetch additional results." : ""}`
        : (galState.note || (galState.ctx?.source === "local"
          ? "No Civitai community images matched this local file's hash or filename."
          : galState.ctx?.source === "github"
            ? "No preview images found in this GitHub repository."
            : `No ${filterLabel} found for this version and filter.`));
      grid.innerHTML = `<div class="sl-empty" style="grid-column:1 / -1"><strong>No ${esc(filterLabel)} shown</strong><p>${esc(msg)}</p></div>`;
    } else if (!remoteItems.length && galState.loading) {
      grid.innerHTML = `<div class="dim" style="grid-column:1 / -1;padding:24px;text-align:center">Loading community renders…</div>`;
    } else {
      grid.innerHTML = galState.items.map((item, idx) => (!item.isLocal && visSet.has(idx)) ? tileHtml(item, idx) : "").join("");
    }

    if (localSec && localGrid) {
      localSec.hidden = !localItems.length;
      localGrid.innerHTML = galState.items.map((item, idx) => (item.isLocal && visSet.has(idx)) ? tileHtml(item, idx) : "").join("");
    }
    if ($("src-gal-more")) $("src-gal-more").hidden = !galState.nextCursor;
    renderGalleryInspector();
  }

  async function fetchGalleryFeed(more = false) {
    const ctx = galState.ctx;
    if (!ctx) return;
    const reqVersionId = galState.versionId;
    const mine = galState.request = (galState.request || 0) + 1;
    galState.loading = true;
    const statusEl = $("src-gal-status");
    if (statusEl) statusEl.textContent = more ? "Loading more…" : "Fetching gallery…";
    if (!more) {
      galState.nextCursor = "";
      galState.note = "";
      galState.items = matchingLocalRenders(ctx);
      galState.selectedIdx = galState.items.length ? 0 : -1;
      if ($("src-gal-prev")) delete $("src-gal-prev").dataset.renderedUrl;
      renderGalleryGrid();
    }

    const params = new URLSearchParams();
    params.set("source", ctx.source);
    if (ctx.id) params.set("id", ctx.id);
    if (reqVersionId) params.set("versionId", reqVersionId);
    if (ctx.title) params.set("q", ctx.title);
    if (ctx.category) params.set("category", ctx.category);
    if (ctx.relPath) params.set("relPath", ctx.relPath);
    if (ctx.filename) params.set("name", ctx.relPath || ctx.filename);
    params.set("sort", galState.sort);
    params.set("period", galState.period);
    params.set("nsfw", galState.nsfw ? "true" : "false");
    params.set("limit", "24");
    if (more && galState.nextCursor) params.set("cursor", galState.nextCursor);

    try {
      const res = await helper("/sources/gallery?" + params.toString());
      // Ignore stale response if user switched model or version while fetching
      if (galState.request !== mine) return;

      const incVers = normalizeVersionList(res.versions);
      if (incVers.length) {
        galState.versions = incVers;
      }
      if (res.civitaiVersionId && !galState.matchedVersionId) {
        galState.matchedVersionId = String(res.civitaiVersionId);
      }
      if (res.activeVersion && typeof res.activeVersion === "object") {
        applyGalleryVersion(res.activeVersion);
      } else if (Array.isArray(res.triggerWords)) {
        galState.triggers = normalizeTriggerList(res.triggerWords, 20);
        renderGalleryVersionBar();
      }

      const incoming = (res.items || []).map(normalizeGalleryItem).filter(x => x.url);
      if (res.note) galState.note = String(res.note);
      const extUrl = res.sourceUrl || res.modelInfo?.url || res.modelMeta?.civitaiUrl;
      if (extUrl) galState.sourceUrl = extUrl;

      // Enrich local inventory cache immediately when Civitai match finds metadata/triggers
      if (ctx.source === "local" && typeof ctx.localIdx === "number" && invData?.items?.[ctx.localIdx]) {
        const localEntry = invData.items[ctx.localIdx];
        let changed = applyMetaToLocalEntry(localEntry, res.modelMeta);
        if (galState.matchedVersionId && !localEntry.civitaiVersionId) {
          localEntry.civitaiVersionId = galState.matchedVersionId;
          changed = true;
        }
        if (res.civitaiModelId && !localEntry.civitaiModelId) {
          localEntry.civitaiModelId = String(res.civitaiModelId);
          changed = true;
        }
        if (galState.triggers.length && !localEntry.triggerWords?.length) {
          localEntry.triggerWords = galState.triggers;
          changed = true;
        }
        if (changed) {
          renderInventoryList();
          window.SLMultitaskerComfy?.refreshDiscovery?.(false);
        }
      }

      const localOnly = galState.items.filter(x => x.isLocal);
      const prevRemote = more ? galState.items.filter(x => !x.isLocal) : [];
      const mergedRemote = [...prevRemote];
      const seenUrl = new Set(mergedRemote.map(x => x.url));
      for (const it of incoming) {
        if (!seenUrl.has(it.url)) { seenUrl.add(it.url); mergedRemote.push(it); }
      }
      galState.items = [...mergedRemote, ...localOnly];
      galState.nextCursor = res.next || "";
      if (galState.selectedIdx < 0 && galState.items.length) galState.selectedIdx = 0;

      const extA = $("src-gal-ext");
      if (extA) {
        const href = galState.sourceUrl || ctx.url || "";
        extA.hidden = !href;
        if (href) extA.href = href;
      }
      if (statusEl) {
        const totalRemote = mergedRemote.length;
        const totalLocal = localOnly.length;
        const bits = [];
        if (totalRemote) bits.push(`${totalRemote} community`);
        if (totalLocal) bits.push(`${totalLocal} local`);
        statusEl.textContent = bits.length ? bits.join(" · ") : "0 images";
      }
    } catch (err) {
      if (galState.request === mine && statusEl) statusEl.textContent = err.message || "Gallery lookup failed";
    } finally {
      if (galState.request === mine) {
        galState.loading = false;
        renderGalleryGrid();
      }
    }
  }

  function openModelGallery(ctx = {}) {
    const dlg = $("src-gallery-box");
    if (!dlg) return;
    galState.ctx = ctx;
    galState.versions = normalizeVersionList(ctx.versions);
    galState.versionId = String(ctx.versionId || galState.versions[0]?.id || "");
    galState.matchedVersionId = ctx.source === "local" ? String(ctx.versionId || "") : "";
    const activeVer = galState.versions.find(v => v.id === galState.versionId) || null;
    galState.versionName = String(activeVer ? activeVer.name : (ctx.versionName || ""));
    galState.baseModel = String(activeVer ? activeVer.baseModel : (ctx.baseModel || ""));
    galState.triggers = normalizeTriggerList(activeVer ? activeVer.triggerWords : ctx.triggerWords, 20);
    galState.description = cleanModelDescription(activeVer ? activeVer.description : (ctx.description || ""), 1200);
    galState.sourceUrl = ctx.url || "";
    galState.note = "";
    galState.sort = $("src-gal-sort")?.value || "Most Reactions";
    galState.period = $("src-gal-period")?.value || "AllTime";
    galState.mediaFilter = "all";
    galState.nsfw = $("src-gal-nsfw") ? $("src-gal-nsfw").checked : ($("src-civ-nsfw")?.checked ?? true);
    galState.blur = $("src-gal-blur") ? $("src-gal-blur").checked : blurNsfw;

    if ($("src-gal-nsfw")) $("src-gal-nsfw").checked = galState.nsfw;
    if ($("src-gal-blur")) $("src-gal-blur").checked = galState.blur;
    if ($("src-gal-title")) $("src-gal-title").textContent = `${ctx.title || ctx.filename || ctx.id || "Model"} · Gallery`;
    renderGalleryVersionBar();
    if ($("src-gal-ext")) {
      $("src-gal-ext").hidden = !galState.sourceUrl;
      if (galState.sourceUrl) $("src-gal-ext").href = galState.sourceUrl;
    }

    const barCivitaiOnly = ctx.source === "civitai" || ctx.source === "local";
    if ($("src-gal-sort")) $("src-gal-sort").hidden = !barCivitaiOnly;
    if ($("src-gal-period")) $("src-gal-period").hidden = !barCivitaiOnly;

    if (!dlg.open) dlg.showModal();
    if (srcDescHelperOk && !galState.description && (ctx.source === "hf" || ctx.source === "github") && ctx.id) {
      helper(`/sources/description?source=${encodeURIComponent(ctx.source)}&id=${encodeURIComponent(ctx.id)}`)
        .then(res => {
          if (res?.unsupported) { srcDescHelperOk = false; return; }
          const d = cleanModelDescription(res?.description || "", 1200);
          if (d && galState.ctx === ctx && $("src-gal-desc")) {
            galState.description = d;
            $("src-gal-desc").hidden = false;
            $("src-gal-desc").textContent = d;
          }
        }).catch(err => {
          if (/501|404|405|not implemented|helper/i.test(String(err?.message || err))) srcDescHelperOk = false;
        });
    }
    fetchGalleryFeed(false);
  }

  // ---------- Quick Benchmarks & Reviews Modal ----------
  const insState = { tab: "bench", ctx: null, data: null, loading: false, error: "", req: 0 };

  function buildPcEstimate(ctx, data) {
    const hw = window.SLMultitaskerModels?.getHw?.() || null;
    const vramGB = hw?.vram ? hw.vram / (2 ** 30) : 0;
    const tags = Safety()?.classifyModelTags ? Safety().classifyModelTags({
      name: ctx?.title || data?.title || "",
      versionName: ctx?.versionName || "",
      baseModel: data?.baseModel || ctx?.baseModel || "",
      type: data?.type || ctx?.type || "",
      tags: [...(ctx?.tags || []), ...(data?.tags || [])],
      description: data?.description || ctx?.description || "",
      filenames: ctx?.filenames || [],
    }) : [];
    const tagIds = new Set(tags.map(t => t.id));
    const notes = [];
    if (vramGB > 0) {
      notes.push(`Detected GPU VRAM: ${vramGB.toFixed(1)} GB${vramGB <= 8.5 ? " (compact/quantized builds recommended)" : ""}.`);
    }
    if (ctx?.localBytes) notes.push(`Installed file size: ${size(ctx.localBytes)}.`);
    else if (data?.versions?.length) {
      const sizes = data.versions.flatMap(v => [v.minBytes, v.maxBytes]).filter(n => n > 0);
      if (sizes.length) notes.push(`Download range across versions: ${size(Math.min(...sizes))} – ${size(Math.max(...sizes))}.`);
    }
    if (tagIds.has("t2v") && tagIds.has("i2v")) notes.push("Supports both Text to Video and Image to Video.");
    else if (tagIds.has("i2v")) notes.push("Needs a starting reference image (Image to Video).");
    else if (tagIds.has("t2v")) notes.push("Works directly from text prompts (Text to Video).");
    if (tagIds.has("fl2v")) notes.push("Supports First/Last Frame transitions.");
    if (tagIds.has("distilled")) notes.push("Distilled / fast variant — typically uses 4–8 steps and low CFG.");
    if (tagIds.has("quantized") && vramGB > 0 && vramGB <= 10) notes.push("Quantized weights help larger models fit with lower VRAM offload.");
    if (data?.versions?.some(v => v.pickle)) notes.push("Heads up: at least one version uses pickle (.ckpt/.pt) files — prefer .safetensors or .gguf.");
    return { tags, notes };
  }

  function renderInsightsModal() {
    const body = $("src-ins-body");
    if (!body) return;
    document.querySelectorAll("#src-ins-tabs button").forEach(b => {
      b.setAttribute("aria-pressed", String(b.dataset.insTab === insState.tab));
    });
    const ctx = insState.ctx || {};
    const data = insState.data;
    const ext = $("src-ins-ext");
    const extUrl = data?.url || ctx.url || "";
    if (ext) { ext.hidden = !extUrl; if (extUrl) ext.href = extUrl; }

    const { tags, notes } = buildPcEstimate(ctx, data);
    const st = data?.stats || {};
    const downloads = st.downloads ?? ctx.downloads ?? 0;
    const likes = st.likes ?? ctx.likes ?? 0;
    const comments = st.comments ?? ctx.comments ?? 0;
    const thumbsDown = st.thumbsDown ?? ctx.thumbsDown ?? 0;
    const approval = st.approvalPct ?? ((likes + thumbsDown > 0 && thumbsDown > 0) ? Math.round(1000 * likes / (likes + thumbsDown)) / 10 : null);
    const rating = st.rating || ctx.rating || 0;

    if (insState.loading && !data) {
      body.innerHTML = `${tags.length ? Safety().renderModelTagsHTML(tags, 8) : ""}<div class="dim">Loading live stats, benchmarks &amp; reviews…</div>`;
      return;
    }

    if (insState.tab === "reviews") {
      const revs = data?.reviews || [];
      const revLink = data?.reviewsUrl || data?.url || ctx.url || "";
      const listHtml = revs.length
        ? `<div class="src-ins-revs">${revs.map(r => `<article class="src-ins-rev">
            <div class="src-ins-rev-head">
              ${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title || r.author || "Review")}</a>` : `<b>${esc(r.author || "User")}</b>`}
              ${r.title ? `<span class="dim">by ${esc(r.author || "User")}</span>` : ""}
              ${r.recommended === true ? `<span class="src-tag" style="--tc:#2ee59d">Recommended</span>` : r.recommended === false ? `<span class="src-tag" style="--tc:#fb7185">Not rec.</span>` : ""}
              ${r.rating ? `<span class="dim">★ ${esc(r.rating)}/5</span>` : ""}
              ${r.status ? `<span class="dim">${esc(r.status)}</span>` : ""}
              ${r.comments ? `<span class="dim">${compact(r.comments)} replies</span>` : ""}
              ${r.date ? `<span class="dim" style="margin-left:auto">${esc(r.date)}</span>` : ""}
            </div>
            ${r.text ? `<p>${esc(r.text)}</p>` : ""}
          </article>`).join("")}</div>`
        : `<div class="src-ins-note">${esc(data?.reviewsNote || insState.error || "No public review text returned by the source API.")}${revLink ? ` <a href="${esc(revLink)}" target="_blank" rel="noopener" style="color:var(--mint)">Open reviews on source ↗</a>` : ""}</div>`;
      body.innerHTML = `${listHtml}${revs.length && revLink ? `<div class="dim" style="font-size:12px"><a href="${esc(revLink)}" target="_blank" rel="noopener" style="color:var(--mint)">See all reviews &amp; discussions ↗</a></div>` : ""}`;
      return;
    }

    if (insState.tab === "tags") {
      const tagRows = tags.length
        ? `<div class="src-ins-card"><h4>Detected capabilities &amp; specs</h4>${tags.map(t => `<div class="src-ins-tag-row"><span class="src-tag" style="--tc:${esc(t.color)}">${esc(t.label)}</span><span>${esc(t.tip || "")}</span></div>`).join("")}</div>`
        : `<div class="src-ins-note">No specialized video/speed/quantization tags were detected from this model's metadata.</div>`;
      const desc = data?.description || ctx.description || "";
      body.innerHTML = `${tagRows}${desc ? `<div class="src-ins-card"><h4>Summary from source</h4><div style="white-space:pre-wrap;color:var(--muted);font-size:12.5px">${esc(desc)}</div></div>` : ""}`;
      return;
    }

    // Benchmarks & stats tab
    const kpis = [
      ctx.fitLabel ? { k: "This PC", v: ctx.fitLabel } : null,
      approval != null ? { k: "Approval", v: `${approval}%` } : (rating > 0 ? { k: "Rating", v: `★ ${rating.toFixed(2)}` } : null),
      { k: data?.source === "github" ? "Stars" : "Downloads", v: compact(data?.source === "github" ? likes : downloads) },
      data?.source === "github" ? { k: "Forks", v: compact(st.forks || 0) } : { k: "Likes / Up", v: compact(likes) },
      (comments || st.ratingCount) ? { k: data?.source === "github" ? "Open issues" : "Comments", v: compact(comments || 0) } : null,
      st.totalParams ? { k: "Parameters", v: `${(st.totalParams / 1e9).toFixed(1)}B` } : null,
    ].filter(Boolean);
    const kpiHtml = `<div class="src-ins-kpis">${kpis.map(x => `<div class="src-ins-kpi"><span>${esc(x.k)}</span><b>${esc(x.v)}</b></div>`).join("")}</div>`;

    const benchRows = data?.benchmarks || [];
    const benchHtml = benchRows.length
      ? `<div class="src-ins-card"><h4>Published benchmarks (from model card)</h4><div class="src-ins-table-wrap"><table class="src-ins-table"><thead><tr><th>Metric</th><th>Value</th><th>Dataset / Row</th><th>Source</th></tr></thead><tbody>${
        benchRows.map(b => `<tr><td>${esc(b.metric)}</td><td><b>${esc(b.value)}</b></td><td>${esc(b.dataset || "—")}</td><td class="dim">${esc(b.source)}</td></tr>`).join("")
      }</tbody></table></div></div>`
      : `<div class="src-ins-note">${esc(data?.benchmarksNote || (insState.error ? `Live lookup failed: ${insState.error}` : "Showing local metadata & PC estimate."))}</div>`;

    const vers = data?.versions || [];
    const verHtml = vers.length
      ? `<div class="src-ins-card"><h4>Version comparison</h4><div class="src-ins-table-wrap"><table class="src-ins-table"><thead><tr><th>Version</th><th>Base</th><th>Size</th><th>Format</th><th>Downloads</th><th>Likes</th></tr></thead><tbody>${
        vers.map(v => `<tr><td>${esc(v.name)}${v.publishedAt ? ` <span class="dim">${esc(v.publishedAt)}</span>` : ""}</td><td>${esc(v.baseModel || "—")}</td><td>${v.minBytes ? (v.minBytes === v.maxBytes ? size(v.minBytes) : `${size(v.minBytes)}–${size(v.maxBytes)}`) : "—"}</td><td>${esc((v.formats || []).join("/") || "—")}${v.pickle ? ` <span style="color:#fbbf24" title="Contains pickle file">⚠</span>` : ""}</td><td>${compact(v.downloads)}</td><td>${compact(v.likes)}</td></tr>`).join("")
      }</tbody></table></div></div>`
      : "";

    const lic = data?.license || {};
    const licPills = [];
    if (lic.name) licPills.push(`License: ${lic.name}`);
    if (Array.isArray(lic.allowCommercialUse) && lic.allowCommercialUse.length) licPills.push(`Commercial: ${lic.allowCommercialUse.join(", ")}`);
    if (lic.allowNoCredit) licPills.push("No credit required");
    if (lic.allowDerivatives === false) licPills.push("No derivatives");
    const licHtml = licPills.length ? `<div class="src-ins-lic">${licPills.map(p => `<span class="src-tag" style="--tc:#94a3b8">${esc(p)}</span>`).join("")}</div>` : "";

    const pcHtml = notes.length
      ? `<div class="src-ins-card"><h4>Quick PC estimate <span class="dim" style="font-weight:400">(not a measured benchmark)</span></h4><ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:3px">${notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul></div>`
      : "";

    body.innerHTML = `${tags.length ? Safety().renderModelTagsHTML(tags, 8) : ""}${kpiHtml}${pcHtml}${benchHtml}${verHtml}${licHtml}`;
  }

  async function openModelInsights(ctx = {}) {
    const dlg = $("src-insights-box");
    if (!dlg) return;
    insState.tab = "bench";
    insState.ctx = ctx;
    insState.data = null;
    insState.error = "";
    insState.loading = Boolean(ctx.source && ctx.id && ctx.source !== "local");
    const mine = ++insState.req;
    if ($("src-ins-title")) $("src-ins-title").textContent = `${ctx.title || ctx.id || "Model"} · Stats & Reviews`;
    if ($("src-ins-sub")) $("src-ins-sub").textContent = [ctx.author, ctx.versionName, ctx.baseModel].filter(Boolean).join(" · ");
    renderInsightsModal();
    dlg.showModal();
    if (!insState.loading) return;
    try {
      const p = new URLSearchParams({ source: ctx.source, id: ctx.id });
      if (ctx.versionId) p.set("versionId", ctx.versionId);
      const res = await helper("/sources/insights?" + p.toString());
      if (insState.req !== mine) return;
      insState.data = res;
    } catch (err) {
      if (insState.req !== mine) return;
      insState.error = err?.message || "Could not reach source API.";
    } finally {
      if (insState.req === mine) {
        insState.loading = false;
        renderInsightsModal();
      }
    }
  }

  function wireUI() {
    if (!$("src-tabs")) return;
    $("src-safety-filters")?.addEventListener("click", e => {
      const s = Safety(); if (!s) return;
      const btn = e.target.closest("[data-safety-group],[data-safety-sub]");
      if (!btn) return;
      if (btn.dataset.safetyGroup) s.toggleSafetyGroup(srcSafetyFilter, btn.dataset.safetyGroup);
      else if (btn.dataset.safetySub) s.toggleSafetySub(srcSafetyFilter, btn.dataset.safetySub);
      renderResults();
    });
    $("src-task-filters")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-task-tag]");
      if (!btn) return;
      const id = btn.dataset.taskTag;
      if (srcTaskFilter.has(id)) srcTaskFilter.delete(id);
      else srcTaskFilter.add(id);
      renderResults();
    });
    $("src-ins-close")?.addEventListener("click", () => $("src-insights-box")?.close());
    $("src-insights-box")?.addEventListener("click", e => { if (e.target === $("src-insights-box")) $("src-insights-box").close(); });
    $("src-ins-tabs")?.addEventListener("click", e => {
      const b = e.target.closest("[data-ins-tab]");
      if (!b) return;
      insState.tab = b.dataset.insTab;
      renderInsightsModal();
    });
    $("src-site-filters")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-site-flt]");
      if (!btn) return;
      const sid = btn.dataset.siteFlt || "";
      if (!sid) {
        srcSiteFilter.clear();
      } else if (srcSiteFilter.has(sid)) {
        srcSiteFilter.delete(sid);
      } else {
        srcSiteFilter.add(sid);
      }
      renderResults();
    });
    $("src-tabs").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      activeSource = b.dataset.src;
      srcTaskFilter.clear();
      srcSiteFilter.clear();
      Safety()?.clearSafetyFilter?.(srcSafetyFilter);
      syncSourcePanels();
      if (activeSource !== "hf-gguf") searchExt(false);
    };
    $("src-site-select")?.addEventListener("change", e => {
      const val = e.currentTarget.value;
      if (!val) return;
      activeSource = val;
      srcTaskFilter.clear();
      srcSiteFilter.clear();
      Safety()?.clearSafetyFilter?.(srcSafetyFilter);
      syncSourcePanels();
      searchExt(false);
    });
    $("src-form")?.addEventListener("submit", e => { e.preventDefault(); searchExt(false); });
    $("src-more")?.addEventListener("click", () => searchExt(true));
    $("src-tag-anim")?.addEventListener("click", e => {
      searchAnimOnly = !searchAnimOnly;
      e.currentTarget.setAttribute("aria-pressed", String(searchAnimOnly));
      searchExt(false);
    });
    $("src-search-tags")?.addEventListener("click", e => {
      const btn = e.target.closest?.("[data-qtag]");
      if (!btn) return;
      const tag = btn.dataset.qtag || "";
      searchQuickTag = searchQuickTag === tag ? "" : tag;
      document.querySelectorAll("#src-search-tags [data-qtag]").forEach(b => {
        b.setAttribute("aria-pressed", String(b.dataset.qtag === searchQuickTag));
      });
      if ($("src-civ-tag") && searchQuickTag) $("src-civ-tag").value = "";
      searchExt(false);
    });
    ["src-civ-type", "src-civ-base", "src-civ-sort", "src-civ-period", "src-civ-comm", "src-civ-primary", "src-civ-nsfw", "src-hf-filter", "src-hf-sort", "src-gh-sort"].forEach(id => {
      $(id)?.addEventListener("change", () => searchExt(false));
    });
    ["src-civ-tag", "src-civ-user"].forEach(id => {
      $(id)?.addEventListener("keydown", e => {
        if (e.key === "Enter") { e.preventDefault(); searchExt(false); }
      });
      $(id)?.addEventListener("input", () => updateSrcResetVisibility());
    });
    $("src-q")?.addEventListener("input", () => updateSrcResetVisibility());
    $("src-reset-filters")?.addEventListener("click", () => {
      searchAnimOnly = false;
      searchQuickTag = "";
      if ($("src-tag-anim")) $("src-tag-anim").setAttribute("aria-pressed", "false");
      document.querySelectorAll("#src-search-tags [data-qtag]").forEach(b => b.setAttribute("aria-pressed", "false"));
      if ($("src-q")) $("src-q").value = "";
      if ($("src-civ-type")) $("src-civ-type").value = "All";
      if ($("src-civ-base")) $("src-civ-base").value = "All";
      if ($("src-civ-sort")) $("src-civ-sort").value = activeSource === "all" ? "Balanced" : "Most Downloaded";
      if ($("src-civ-period")) $("src-civ-period").value = "AllTime";
      if ($("src-civ-tag")) $("src-civ-tag").value = "";
      if ($("src-civ-user")) $("src-civ-user").value = "";
      if ($("src-civ-comm")) $("src-civ-comm").value = "";
      if ($("src-civ-primary")) $("src-civ-primary").checked = false;
      if ($("src-civ-nsfw")) $("src-civ-nsfw").checked = true;
      if ($("src-hf-filter")) $("src-hf-filter").value = "safetensors";
      updateSrcResetVisibility();
      searchExt(false);
    });
    const blurBtn = $("src-blur-toggle");
    if (blurBtn) {
      blurBtn.checked = blurNsfw;
      blurBtn.onchange = () => {
        blurNsfw = blurBtn.checked;
        try { localStorage.setItem("sl_multitasker_blur_nsfw", blurNsfw ? "1" : "0"); } catch {}
        renderResults();
      };
    }

    // Online showcase cards version selector + click handler
    $("src-list")?.addEventListener("change", e => {
      const sel = e.target.closest("[data-ver-key]");
      if (!sel) return;
      selectedVersions.set(sel.dataset.verKey, sel.value);
      renderResults();
    });
    $("src-limit")?.addEventListener("change", e => {
      srcLimit = Number(e.target.value) || 0;
      try { localStorage.setItem("sl_multitasker_src_limit", String(srcLimit)); } catch {}
      renderResults();
    });
    $("src-list")?.addEventListener("click", async e => {
      const limBtn = e.target instanceof Element ? e.target.closest("[data-src-show-more], [data-src-show-all]") : null;
      if (limBtn) {
        if (limBtn.hasAttribute("data-src-show-more")) srcLimit = (srcLimit || 12) + 12;
        else srcLimit = 0;
        try { localStorage.setItem("sl_multitasker_src_limit", String(srcLimit)); } catch {}
        renderResults();
        return;
      }
      const b = e.target.closest("button"); if (!b) return;
      const d = b.dataset;
      if (d.toggleDesc != null) {
        const k = d.toggleDesc;
        const wrap = b.closest(".src-desc-wrap");
        const txt = wrap?.querySelector(".src-desc, .m-desc");
        const exp = !expandedDescs.has(k);
        if (exp) expandedDescs.add(k); else expandedDescs.delete(k);
        if (txt) txt.classList.toggle("expanded", exp);
        b.textContent = exp ? "Show less" : "Read more";
        return;
      }
      if (d.copyTrig != null) return copyText(d.copyTrig, "Trigger word copied");
      if (d.sendTrig != null) {
        window.SLMultitaskerComfy?.sendToImages?.({ appendTriggers: d.sendTrig });
        return;
      }
      if (d.sendSrc != null) {
        const m = items[+d.sendSrc];
        if (!m) return;
        const det = details.get(`${m.source}:${m.id}`);
        const activeVer = m.source === "civitai" ? getActiveVersion(m, det) : null;
        const trigs = activeVer
          ? activeVer.triggerWords
          : (m.triggerWords?.length ? m.triggerWords : (det?.triggerWords || []));
        window.SLMultitaskerComfy?.sendToImages?.({ appendTriggers: trigs });
        return;
      }
      if (d.galIdx != null) {
        const m = items[+d.galIdx];
        if (!m) return;
        const k = `${m.source}:${m.id}`;
        const det = details.get(k);
        const vers = m.source === "civitai" ? getCardVersions(m, det) : [];
        const activeVer = m.source === "civitai" ? getActiveVersion(m, det) : null;
        openModelGallery({
          source: m.source,
          id: m.id,
          versionId: activeVer ? activeVer.id : (m.versionId || ""),
          versionName: activeVer ? activeVer.name : (m.versionName || ""),
          versions: vers,
          title: m.title,
          author: m.author,
          baseModel: activeVer ? activeVer.baseModel : m.baseModel,
          url: m.url,
          description: activeVer ? activeVer.description : (m.description || srcDescCache.get(k) || det?.description || ""),
          triggerWords: activeVer ? activeVer.triggerWords : (m.triggerWords?.length ? m.triggerWords : (det?.triggerWords || [])),
        });
        return;
      }
      if (d.insIdx != null) {
        const m = items[+d.insIdx];
        if (!m) return;
        const k = `${m.source}:${m.id}`;
        const det = details.get(k);
        const activeVer = m.source === "civitai" ? getActiveVersion(m, det) : null;
        const fit = resultFit(m);
        openModelInsights({
          source: m.source,
          id: m.id,
          versionId: activeVer ? activeVer.id : (m.versionId || ""),
          versionName: activeVer ? activeVer.name : (m.versionName || ""),
          title: m.title,
          author: m.author,
          type: m.type,
          baseModel: activeVer ? activeVer.baseModel : m.baseModel,
          url: m.url,
          downloads: m.downloads,
          likes: m.likes,
          thumbsDown: m.thumbsDown,
          comments: m.comments,
          rating: m.rating,
          tags: m.tags || [],
          description: activeVer ? activeVer.description : (m.description || srcDescCache.get(k) || det?.description || ""),
          filenames: det?.files ? det.files.map(f => f.name) : [],
          fitLabel: fit?.label || "",
        });
        return;
      }
      if (d.expandKey) {
        const k = d.expandKey;
        if (opened.has(k)) { opened.delete(k); renderResults(); return; }
        opened.add(k); renderResults();
        if (!details.has(k)) {
          try {
            const verParam = d.verId ? `&versionId=${encodeURIComponent(d.verId)}` : "";
            const det = await helper(`/sources/detail?source=${encodeURIComponent(d.src)}&id=${encodeURIComponent(d.id)}${verParam}`);
            details.set(k, det);
            const itemMatch = items.find(it => `${it.source}:${it.id}` === k);
            if (itemMatch) {
              if (itemMatch.source === "civitai") {
                const detVers = normalizeVersionList(det.versions);
                if (detVers.length) {
                  itemMatch.versions = detVers;
                  itemMatch.versionsCount = Math.max(itemMatch.versionsCount || 0, detVers.length);
                }
              } else {
                if (Array.isArray(det.triggerWords) && det.triggerWords.length && !itemMatch.triggerWords.length) {
                  itemMatch.triggerWords = normalizeTriggerList(det.triggerWords, 14);
                }
                if (det.description && !itemMatch.description) {
                  itemMatch.description = cleanModelDescription(det.description, 1200);
                }
              }
            }
          } catch (err) {
            opened.delete(k); // closed again, so another click retries
            toast("Could not load files: " + err.message);
          }
          renderResults();
        }
        return;
      }
      if (d.dlKey != null) {
        const det = details.get(d.dlKey), fi = +d.dlIdx, f = det?.files?.[fi];
        if (!f) return;
        const fmt = classifyModelFormat(f.name);
        if (fmt.pickle && !confirm(`${f.name} uses a legacy pickle format (${fmt.ext}). Only download pickle files from creators you trust.\n\nContinue?`)) return;
        const destSel = document.querySelector(`[data-dest="${CSS.escape(`${d.dlKey}:${fi}`)}"]`);
        const subfolder = destSel ? destSel.value : f.subfolder;
        b.disabled = true; b.textContent = "Starting…";
        try {
          const extPayload = {
            source: det.source,
            url: f.url,
            filename: f.name,
            subfolder,
            size: f.size || 0,
            sha: f.sha || "",
            repo: det.id || "",
            civitaiModelId: det.source === "civitai" ? String(det.id || "") : "",
            civitaiVersionId: det.source === "civitai" ? String(f.versionId || det.versionId || "") : "",
          };
          const job = await helper("/download/ext", extPayload);
          window.SLMultitaskerModels?.recordDownloadIntent?.(job, "ext", extPayload);
          toast(`${fmt.archive ? "Downloading & extracting" : "Downloading"} ${f.name} → ${subfolder}/`);
          window.SLMultitaskerModels?.pollDownloads?.();
        } catch (err) {
          toast("Download failed: " + err.message);
          b.disabled = false; b.textContent = fmt.archive ? "Download & Extract" : "Download";
        }
      }
    });

    // Local ComfyUI models inventory click handler
    $("m-comfy-local")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      const d = b.dataset;
      if (d.toggleDesc != null) {
        const k = d.toggleDesc;
        const wrap = b.closest(".src-desc-wrap");
        const txt = wrap?.querySelector(".src-desc, .inv-row-desc");
        const exp = !expandedDescs.has(k);
        if (exp) expandedDescs.add(k); else expandedDescs.delete(k);
        if (txt) txt.classList.toggle("expanded", exp);
        b.textContent = exp ? "Show less" : "Read more";
        return;
      }
      if (d.copyTrig != null) return copyText(d.copyTrig, "Trigger word copied");
      if (d.invView) {
        invView = d.invView === "list" ? "list" : "grid";
        try { localStorage.setItem("sl_multitasker_inv_view", invView); } catch {}
        renderInventoryList();
        return;
      }
      if (d.inv) {
        invFilter = d.inv;
        renderInventoryList();
        if (invPicksOpen) loadInvPicks(invFilter, false);
        else renderInvPicksShell(invFilter, "ready", invPicksCache.get(String(invFilter || "all").toLowerCase()) || null);
        return;
      }
      if (d.useCkpt) { window.SLMultitaskerComfy?.useCheckpoint?.(d.useCkpt); return; }
      if (d.useLora != null) {
        const x = invData?.items?.[+d.useLora];
        if (x) window.SLMultitaskerComfy?.sendToImages?.({ addLora: x.relPath, appendTriggers: x.triggerWords });
        return;
      }
      if (d.localAct && d.localIdx != null) {
        const x = invData?.items?.[+d.localIdx];
        if (x) runLocalAction(d.localAct, x, d.localTarget || "");
        return;
      }
      if (d.localSend != null) {
        const x = invData?.items?.[+d.localSend];
        if (!x) return;
        window.SLMultitaskerComfy?.sendToImages?.({
          appendTriggers: x.triggerWords,
          checkpoint: x.subfolder === "checkpoints" ? x.relPath : undefined,
          addLora: x.subfolder === "loras" ? x.relPath : undefined,
        });
        return;
      }
      if (d.localGal != null) {
        const idx = +d.localGal;
        const x = invData?.items?.[idx];
        if (!x) return;
        openModelGallery({
          source: "local",
          id: x.civitaiModelId || "",
          versionId: x.civitaiVersionId || "",
          versionName: x.versionName || "",
          title: invCleanTitle(x),
          filename: x.name,
          relPath: x.relPath,
          category: x.subfolder,
          baseModel: x.family && x.family !== "other" ? x.family : "",
          url: x.civitaiUrl || "",
          description: x.description || "",
          triggerWords: x.triggerWords || [],
          localIdx: idx,
        });
        return;
      }
      if (d.localIns != null) {
        const x = invData?.items?.[+d.localIns];
        if (!x) return;
        openModelInsights({
          source: x.civitaiModelId ? "civitai" : "local",
          id: x.civitaiModelId || "",
          versionId: x.civitaiVersionId || "",
          versionName: x.versionName || "",
          title: invCleanTitle(x),
          author: x.author || "",
          baseModel: x.civitaiBase || (x.family && x.family !== "other" ? x.family : ""),
          url: x.civitaiUrl || "",
          downloads: x.downloads || 0,
          likes: x.likes || 0,
          description: x.description || "",
          filenames: [x.name || ""],
          localBytes: Number(x.size) || 0,
          fitLabel: x.subfolder || "",
        });
        return;
      }
      if (d.localFind != null) {
        const key = String(d.localFind);
        const x = findInvItemByKey(key);
        if (!x) return;
        if (invRematchOpen.has(key)) invRematchOpen.delete(key);
        else invRematchOpen.add(key);
        renderInventoryList();
        if (invRematchOpen.has(key)) {
          setTimeout(() => document.querySelector(`[data-rematch-key="${CSS.escape(key)}"]`)?.focus(), 0);
        }
        return;
      }
      if (d.rematchGo != null) {
        const key = String(d.rematchGo);
        const inp = document.querySelector(`[data-rematch-key="${CSS.escape(key)}"]`);
        const qVal = (inp?.value ?? invRematchDraft.get(key) ?? "").trim();
        await identifyLocalItem(key, { customQuery: qVal, force: true });
        return;
      }
      if (d.localUpdate != null) {
        openUpdateDialog(String(d.localUpdate));
        return;
      }
      if (d.rematchClose != null) {
        const key = String(d.rematchClose);
        invRematchOpen.delete(key);
        invRematchDraft.delete(key);
        renderInventoryList();
        return;
      }
      if (d.delPath) {
        const hit = (invData?.items || []).find(x => x.path === d.delPath);
        triggerInvBulkDelete([hit || { path: d.delPath, name: d.delName || d.delPath, subfolder: "", size: 0 }]);
      }
    });
    $("m-comfy-local")?.addEventListener("input", e => {
      const inp = e.target.closest("[data-rematch-key]");
      if (!inp) return;
      invRematchDraft.set(inp.dataset.rematchKey, inp.value);
    });
    $("m-comfy-local")?.addEventListener("keydown", async e => {
      const inp = e.target.closest("[data-rematch-key]");
      if (!inp) return;
      const key = inp.dataset.rematchKey;
      if (e.key === "Enter") {
        e.preventDefault();
        await identifyLocalItem(key, { customQuery: inp.value.trim(), force: true });
      } else if (e.key === "Escape") {
        e.preventDefault();
        invRematchOpen.delete(key);
        invRematchDraft.delete(key);
        renderInventoryList();
      }
    });

    // User Gallery Modal wiring
    $("src-gal-close")?.addEventListener("click", () => $("src-gallery-box")?.close());
    $("src-gal-ver")?.addEventListener("change", e => {
      const nextVid = e.target.value;
      const ver = galState.versions.find(v => v.id === nextVid);
      if (ver) applyGalleryVersion(ver);
      else galState.versionId = nextVid;
      fetchGalleryFeed(false);
    });
    $("src-gal-sort")?.addEventListener("change", e => { galState.sort = e.target.value; fetchGalleryFeed(false); });
    $("src-gal-period")?.addEventListener("change", e => { galState.period = e.target.value; fetchGalleryFeed(false); });
    $("src-gal-media")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-gal-media]");
      if (!btn) return;
      galState.mediaFilter = btn.dataset.galMedia || "all";
      renderGalleryGrid();
    });
    $("src-gal-nsfw")?.addEventListener("change", e => { galState.nsfw = e.target.checked; fetchGalleryFeed(false); });
    $("src-gal-blur")?.addEventListener("change", e => { galState.blur = e.target.checked; renderGalleryGrid(); });
    $("src-gal-more")?.addEventListener("click", () => fetchGalleryFeed(true));
    // Installed model update dialog wiring
    $("inv-upd-close")?.addEventListener("click", () => $("inv-update-box")?.close());
    $("inv-update-box")?.addEventListener("click", e => { if (e.target === $("inv-update-box")) $("inv-update-box").close(); });
    $("inv-upd-ver")?.addEventListener("change", renderUpdateDialogSelection);
    $("inv-upd-file")?.addEventListener("change", renderUpdateDialogSelection);
    $("inv-upd-side")?.addEventListener("click", () => startModelUpdate("side"));
    $("inv-upd-replace")?.addEventListener("click", () => startModelUpdate("replace"));
    $("src-gal-feed")?.addEventListener("click", e => {
      const zoomBtn = e.target.closest("[data-gal-zoom]");
      if (zoomBtn) {
        e.stopPropagation();
        openGalleryLightbox(+zoomBtn.dataset.galZoom);
        return;
      }
      const btn = e.target.closest("[data-gal-pick]");
      if (!btn) return;
      galState.selectedIdx = +btn.dataset.galPick;
      renderGalleryGrid();
    });
    $("src-gal-feed")?.addEventListener("dblclick", e => {
      const btn = e.target.closest("[data-gal-pick]");
      if (!btn) return;
      openGalleryLightbox(+btn.dataset.galPick);
    });
    $("src-gal-prev")?.addEventListener("click", e => {
      if (e.target.closest("[data-gal-zoom-current]")) openGalleryLightbox(galState.selectedIdx);
    });
    $("src-gal-trig-ins")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-copy-trig]");
      if (btn) copyText(btn.dataset.copyTrig, "Trigger word copied");
    });
    $("src-gal-send-trigs")?.addEventListener("click", () => {
      if (!galState.triggers.length) return;
      const ctx = galState.ctx || {};
      $("src-gallery-box")?.close();
      window.SLMultitaskerComfy?.sendToImages?.({
        appendTriggers: galState.triggers,
        checkpoint: ctx.source === "local" && ctx.category === "checkpoints" ? ctx.relPath : undefined,
        addLora: ctx.source === "local" && ctx.category === "loras" ? ctx.relPath : undefined,
      });
    });
    const sendSelectedToImages = () => {
      const item = galState.items[galState.selectedIdx];
      const ctx = galState.ctx || {};
      const trigs = item?.triggers?.length ? item.triggers : galState.triggers;
      $("src-gal-lightbox")?.close();
      $("src-gallery-box")?.close();
      window.SLMultitaskerComfy?.sendToImages?.({
        prompt: item?.prompt || "",
        replacePrompt: Boolean(item?.prompt),
        appendTriggers: trigs,
        negative: item?.negative || undefined,
        seed: item?.seed !== "" ? item?.seed : undefined,
        steps: item?.steps || undefined,
        cfg: item?.cfg || undefined,
        sampler: item?.sampler || undefined,
        scheduler: item?.scheduler || undefined,
        clipSkip: item?.clipSkip || undefined,
        width: item?.width || undefined,
        height: item?.height || undefined,
        checkpoint: ctx.source === "local" && ctx.category === "checkpoints" ? ctx.relPath : undefined,
        addLora: ctx.source === "local" && ctx.category === "loras" ? ctx.relPath : undefined,
      });
    };
    $("src-gal-copy-pos")?.addEventListener("click", () => {
      const item = galState.items[galState.selectedIdx];
      if (item?.prompt) copyText(item.prompt, "Prompt copied");
    });
    $("src-gal-retry-meta")?.addEventListener("click", () => {
      const item = galState.items[galState.selectedIdx];
      if (item) ensureItemImageMeta(item, true);
    });
    $("src-gal-use-img")?.addEventListener("click", sendSelectedToImages);

    // Zoomed gallery lightbox wiring
    const galLb = $("src-gal-lightbox");
    const galStage = $("src-gal-lb-stage");
    const galImg = $("src-gal-lb-img");
    $("src-gal-lb-close")?.addEventListener("click", () => galLb?.close());
    galLb?.addEventListener("click", e => { if (e.target === galLb) galLb.close(); });
    galLb?.addEventListener("close", () => {
      try { $("src-gal-lb-vid")?.pause(); } catch {}
      applyGalLbTransform(true);
    });
    $("src-gal-lb-prev")?.addEventListener("click", () => stepGalleryLightbox(-1));
    $("src-gal-lb-next")?.addEventListener("click", () => stepGalleryLightbox(1));
    $("src-gal-lb-zoom-in")?.addEventListener("click", () => stepGalLbZoom(0.5));
    $("src-gal-lb-zoom-out")?.addEventListener("click", () => stepGalLbZoom(-0.5));
    $("src-gal-lb-zoom-fit")?.addEventListener("click", () => applyGalLbTransform(true));
    $("src-gal-lb-copy")?.addEventListener("click", () => {
      const item = galState.items[galState.selectedIdx];
      if (item?.prompt) copyText(item.prompt, "Prompt copied");
    });
    $("src-gal-lb-retry")?.addEventListener("click", () => {
      const item = galState.items[galState.selectedIdx];
      if (item) ensureItemImageMeta(item, true);
    });
    $("src-gal-lb-use")?.addEventListener("click", sendSelectedToImages);
    $("src-gal-lb-trigs")?.addEventListener("click", e => {
      const btn = e.target.closest("[data-copy-trig]");
      if (btn) copyText(btn.dataset.copyTrig, "Trigger word copied");
    });
    galStage?.addEventListener("wheel", e => {
      if ($("src-gal-lb-vid") && !$("src-gal-lb-vid").hidden) return;
      e.preventDefault();
      stepGalLbZoom(e.deltaY < 0 ? 0.35 : -0.35);
    }, { passive: false });
    galImg?.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      galLbZoom.dragging = true;
      galLbZoom.moved = false;
      galLbZoom.startX = e.clientX;
      galLbZoom.startY = e.clientY;
      galLbZoom.baseTx = galLbZoom.tx;
      galLbZoom.baseTy = galLbZoom.ty;
      galStage?.classList.add("is-panning");
      try { galImg.setPointerCapture(e.pointerId); } catch {}
    });
    galImg?.addEventListener("pointermove", e => {
      if (!galLbZoom.dragging) return;
      const dx = e.clientX - galLbZoom.startX;
      const dy = e.clientY - galLbZoom.startY;
      if (Math.hypot(dx, dy) > 4) galLbZoom.moved = true;
      if (galLbZoom.scale > 1.01) {
        galLbZoom.tx = galLbZoom.baseTx + dx;
        galLbZoom.ty = galLbZoom.baseTy + dy;
        applyGalLbTransform(false);
      }
    });
    const endGalDrag = () => {
      if (!galLbZoom.dragging) return;
      const wasClick = !galLbZoom.moved;
      galLbZoom.dragging = false;
      galStage?.classList.remove("is-panning");
      if (wasClick) stepGalLbZoom(0, true);
    };
    galImg?.addEventListener("pointerup", endGalDrag);
    galImg?.addEventListener("pointercancel", endGalDrag);
    galLb?.addEventListener("keydown", e => {
      if (e.key === "ArrowLeft") { e.preventDefault(); stepGalleryLightbox(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); stepGalleryLightbox(1); }
      else if (e.key === "+" || e.key === "=") { e.preventDefault(); stepGalLbZoom(0.5); }
      else if (e.key === "-") { e.preventDefault(); stepGalLbZoom(-0.5); }
      else if (e.key === "0") { e.preventDefault(); applyGalLbTransform(true); }
    });

    // Accounts / Sign-in modal
    $("auth-open-btn")?.addEventListener("click", () => openAuthDialog(""));
    $("cfg-open-auth")?.addEventListener("click", () => openAuthDialog(""));
    $("auth-close")?.addEventListener("click", () => { stopAuthTimers(); $("auth-box")?.close(); });
    $("auth-close-x")?.addEventListener("click", () => { stopAuthTimers(); $("auth-box")?.close(); });
    $("auth-box")?.addEventListener("close", () => { stopAuthTimers(); authState.focusProvider = ""; });
    $("auth-list")?.addEventListener("click", async e => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const copyBtn = t.closest("[data-auth-copy]");
      if (copyBtn) {
        const val = copyBtn.getAttribute("data-auth-copy") || "";
        try { await navigator.clipboard.writeText(val); toast("Copied to clipboard"); } catch { toast("Copy failed — select and copy manually"); }
        return;
      }
      const toggleBtn = t.closest("[data-auth-toggle-setup]");
      if (toggleBtn) {
        const pid = toggleBtn.getAttribute("data-auth-toggle-setup");
        if (authState.setupOpen.has(pid)) authState.setupOpen.delete(pid);
        else authState.setupOpen.add(pid);
        renderAuthDialog();
        return;
      }
      const loginBtn = t.closest("[data-auth-login]");
      if (loginBtn) {
        await beginProviderSignIn(loginBtn.getAttribute("data-auth-login"));
        return;
      }
      const saveClientBtn = t.closest("[data-auth-save-client]");
      if (saveClientBtn) {
        const pid = saveClientBtn.getAttribute("data-auth-save-client");
        const cid = $("auth-list")?.querySelector(`[data-auth-cid="${pid}"]`)?.value?.trim() || "";
        const csecEl = $("auth-list")?.querySelector(`[data-auth-csec="${pid}"]`);
        const csec = csecEl ? csecEl.value.trim() : "";
        if (!cid) {
          authState.errors[pid] = "Enter your OAuth Client ID first.";
          renderAuthDialog();
          return;
        }
        try {
          const payload = { provider: pid, clientId: cid };
          if (csec) payload.clientSecret = csec;
          await helper("/api/auth/client-config", payload);
          authState.errors[pid] = "";
          authState.setupOpen.delete(pid);
          await loadAuthStatus(true);
          await beginProviderSignIn(pid);
        } catch (err) {
          authState.errors[pid] = err.message || "Could not save OAuth app settings.";
          renderAuthDialog();
        }
        return;
      }
      const cancelDevBtn = t.closest("[data-auth-dev-cancel]");
      if (cancelDevBtn) {
        const pid = cancelDevBtn.getAttribute("data-auth-dev-cancel");
        stopAuthTimers();
        await helper("/api/auth/device/cancel", { provider: pid }).catch(() => {});
        await loadAuthStatus(true);
        return;
      }
      const logoutBtn = t.closest("[data-auth-logout]");
      if (logoutBtn) {
        const pid = logoutBtn.getAttribute("data-auth-logout");
        try {
          if (authState.runtime === "cloud") {
            await fetch("/api/auth/logout", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ provider: pid }),
            });
          } else {
            await helper("/api/auth/logout", { provider: pid });
          }
          authState.errors[pid] = "";
          await loadAuthStatus(true);
          await loadConfig();
          toast("Signed out");
        } catch (err) {
          authState.errors[pid] = err.message || "Could not sign out.";
          renderAuthDialog();
        }
      }
    });
    async function submitProviderApiKey(pid, rawVal, inputEl) {
      const val = String(rawVal || "").trim();
      if (!val) {
        authState.errors[pid] = "Paste your API key first.";
        renderAuthDialog();
        toast("Paste a key first");
        return;
      }
      authState.errors[pid] = "";
      authState.busy = pid;
      renderAuthDialog();
      try {
        let res;
        try {
          res = await helper("/api/auth/verify-key", { provider: pid, key: val, save: true });
        } catch (vErr) {
          if (/404|not found|unknown route/i.test(String(vErr?.message || ""))) {
            const field = pid === "hf" ? "hfToken" : pid === "github" ? "githubToken" : "civitaiKey";
            res = await helper("/sources/config", { [field]: val });
          } else {
            throw vErr;
          }
        }
        if (inputEl) inputEl.value = "";
        authState.busy = "";
        authState.errors[pid] = "";
        authState.setupOpen.delete(pid);
        await loadAuthStatus(true);
        await loadConfig();
        renderAuthRetryBanner();
        const jobsList = window.SLMultitaskerModels?.getJobs?.() || [];
        const failedCnt = jobsList.filter(j => (j.state === "error" || j.state === "cancelled") && window.SLMultitaskerModels?.hasRetryCapability?.(j)).length;
        const label = authState.providers[pid]?.label || pid;
        if (res?.warning) {
          toast(res.warning);
        } else {
          toast(failedCnt ? `${label} connected — click Retry (${failedCnt}) to resume failed downloads` : `${label} connected${res?.user ? ` as ${res.user}` : ""}`);
        }
      } catch (err) {
        authState.busy = "";
        authState.errors[pid] = err?.message || "Could not verify API key";
        renderAuthDialog();
        toast(err?.message || "Could not verify API key");
      }
    }
    $("auth-box")?.addEventListener("keydown", e => {
      if (e.key !== "Enter") return;
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      const inlinePid = t.getAttribute("data-auth-inline-key");
      if (inlinePid) {
        e.preventDefault();
        submitProviderApiKey(inlinePid, t.value, t);
      } else if (/^auth-key-(civitai|hf|github)$/.test(t.id)) {
        e.preventDefault();
        submitProviderApiKey(t.id.replace("auth-key-", ""), t.value, t);
      }
    });
    $("auth-box")?.addEventListener("click", async e => {
      const retryBtn = e.target instanceof Element ? e.target.closest("[data-auth-retry-failed]") : null;
      if (retryBtn) {
        retryBtn.disabled = true;
        $("auth-box")?.close();
        await window.SLMultitaskerModels?.retryFailedDownloads?.().catch(() => {});
        return;
      }
      const inlineBtn = e.target instanceof Element ? e.target.closest("[data-auth-connect-key]") : null;
      if (inlineBtn) {
        const pid = inlineBtn.getAttribute("data-auth-connect-key");
        const inp = $("auth-list")?.querySelector(`[data-auth-inline-key="${pid}"]`);
        await submitProviderApiKey(pid, inp?.value || "", inp);
        return;
      }
      const btn = e.target instanceof Element ? e.target.closest("[data-auth-save-key]") : null;
      if (!btn) return;
      const pid = btn.getAttribute("data-auth-save-key");
      const inputId = pid === "hf" ? "auth-key-hf" : pid === "github" ? "auth-key-github" : "auth-key-civitai";
      await submitProviderApiKey(pid, $(inputId)?.value || "", $(inputId));
    });
    window.addEventListener("message", async e => {
      if (e.origin !== window.location.origin) return;
      if (!authState.popup || e.source !== authState.popup) return;
      if (e.data?.type === "OAUTH_AUTH_SUCCESS") {
        stopAuthTimers();
        authState.popup = null;
        authState.busy = "";
        const pid = e.data.provider || "";
        if (pid) { authState.errors[pid] = ""; authState.setupOpen.delete(pid); }
        await loadAuthStatus(true);
        await loadConfig();
        renderAuthRetryBanner();
        const label = authState.providers[pid]?.label || "account";
        toast(`Signed in to ${label}`);
      } else if (e.data?.type === "OAUTH_AUTH_ERROR") {
        stopAuthTimers();
        authState.popup = null;
        authState.busy = "";
        const pid = e.data.provider || authState.focusProvider || "civitai";
        authState.errors[pid] = e.data.error || "Sign-in failed.";
        renderAuthDialog();
      }
    });

    // Settings / API keys drawer
    $("cfg-open-btn")?.addEventListener("click", async () => {
      await loadConfig();
      $("src-cfg-box").showModal();
    });
    $("cfg-close")?.addEventListener("click", () => $("src-cfg-box").close());
    $("cfg-rescan")?.addEventListener("click", async () => {
      toast("Scanning PC for ComfyUI…");
      await helper("/comfy/discover?force=1").catch(() => {});
      await loadConfig();
      await loadInventory();
      window.SLMultitaskerComfy?.refreshDiscovery?.(true);
    });
    $("m-comfy-local")?.addEventListener("contextmenu", e => {
      const card = e.target.closest?.("[data-inv-idx]");
      if (!card || !window.SLMultitaskerQoL?.openContextMenu) return;
      const idx = Number(card.dataset.invIdx);
      const x = invData?.items?.[idx];
      if (!x) return;
      e.preventDefault();
      const key = card.dataset.invKey || invModelKey(x);
      const items = [];
      if (getEffectiveUpdate(x)?.hasUpdate) items.push({ label: "Update model…", run: () => openUpdateDialog(key) });
      const actInfo = window.SLMultitaskerPicks?.classifyLocalAction?.(x);
      if (actInfo?.action) items.push({ label: actInfo.label, run: () => runLocalAction(actInfo.action, x, actInfo.target || "") });
      items.push({ label: "Open Gallery", run: () => card.querySelector("[data-local-gal]")?.click() });
      if (INV_LOOKUP_CATS.includes(x.subfolder)) {
        items.push({ label: x.civitaiModelId ? "Re-match metadata" : "Find metadata", run: () => card.querySelector("[data-local-find]")?.click() });
      }
      items.push({ sep: true });
      items.push({ label: "Copy filename", run: () => navigator.clipboard?.writeText(x.name || "").then(() => toast("Filename copied")) });
      if (x.relPath) items.push({ label: "Copy relative path", run: () => navigator.clipboard?.writeText(x.relPath).then(() => toast("Path copied")) });
      if (x.civitaiUrl) items.push({ label: "Open source page", run: () => openExternalUrl(x.civitaiUrl) });
      items.push({ sep: true });
      items.push({ label: "Delete file…", danger: true, run: () => card.querySelector("[data-del-path]")?.click() });
      window.SLMultitaskerQoL.openContextMenu(e.clientX, e.clientY, items);
    });
    $("cfg-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      const payload = {
        comfyInstallDir: $("cfg-comfy-dir").value.trim(),
        comfyModelsDir: $("cfg-comfy-models").value.trim(),
        comfyPort: Number($("cfg-comfy-port").value) || 8188,
        autoStartComfy: $("cfg-autostart").checked,
      };
      const ck = $("cfg-civitai-key").value.trim();
      const hk = $("cfg-hf-key").value.trim();
      const gk = $("cfg-gh-key").value.trim();
      if (ck) payload.civitaiKey = ck;
      if (hk) payload.hfToken = hk;
      if (gk) payload.githubToken = gk;
      try {
        await helper("/sources/config", payload);
        $("cfg-status").textContent = "";
        $("cfg-civitai-key").value = ""; $("cfg-hf-key").value = ""; $("cfg-gh-key").value = "";
        await loadConfig();
        await loadInventory();
        window.SLMultitaskerComfy?.refreshDiscovery?.(true);
        toast("Settings saved locally");
      } catch (err) {
        $("cfg-status").textContent = err.message;
      }
    });
    for (const [btnId, field] of [["cfg-clear-civitai", "civitaiKey"], ["cfg-clear-hf", "hfToken"], ["cfg-clear-gh", "githubToken"]]) {
      $(btnId)?.addEventListener("click", async () => {
        try {
          await helper("/sources/config", { [field]: "" });
          await loadConfig();
          toast("Key cleared");
        } catch (err) { toast(err.message); }
      });
    }
    syncSourcePanels();
    loadAuthStatus(true);
    // Route external model/source/OAuth links through the local helper so they always open in the desktop app.
    document.addEventListener("click", e => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (authState.runtime === "cloud") return;
      const a = e.target instanceof Element ? e.target.closest('a[target="_blank"], a[data-auth-open]') : null;
      if (!a) return;
      const raw = a.getAttribute("data-auth-open") || a.getAttribute("href") || "";
      const url = isAllowedOpenUrl(raw);
      if (!url) return;
      e.preventDefault();
      openExternalUrl(url);
    });
  }

  window.addEventListener("sl-view", e => {
    if (e.detail === "models") { loadInventory(); loadConfig(); loadAuthStatus(true); }
  });
  window.addEventListener("sl-downloads-done", async e => {
    const doneList = e.detail || [];
    const comfyDone = doneList.filter(j => j.subfolder && j.subfolder !== "strata");
    if (comfyDone.length) {
      await loadInventory();
      if (comfyDone.some(j => !j.metaSaved)) runInventoryLookup(false);
    }
  });

  window.SLMultitaskerSources = {
    loadInventory,
    loadConfig,
    loadAuthStatus,
    openExternalUrl,
    openAuth: openAuthDialog,
    openConfig: async (focusSource = "") => {
      await loadConfig();
      const dlg = $("src-cfg-box");
      if (dlg && !dlg.open) dlg.showModal();
      const targetId = focusSource === "hf" ? "cfg-hf-key" : focusSource === "github" ? "cfg-gh-key" : focusSource === "civitai" ? "cfg-civitai-key" : "";
      if (targetId) {
        const det = dlg?.querySelector("details.auth-adv");
        if (det) det.open = true;
        setTimeout(() => $(targetId)?.focus(), 60);
      }
    },
    openGallery: openModelGallery,
    focusComfy: () => {
      activeSource = "civitai";
      syncSourcePanels();
      searchExt(false);
    },
    openSearch: (opts = {}) => {
      const src = String(opts.source || "hf");
      const q = String(opts.query || "").trim();
      activeSource = src;
      syncSourcePanels();
      if (opts.videoBase) {   // styles for one video model
        $("src-reset-filters").click();
        $("src-civ-type").value = "LORA";
        $("src-civ-base").value = opts.videoBase;
        document.querySelector('#src-search-tags [data-qtag="style"]').click();
      }
      if ($("src-q") && q) $("src-q").value = q;
      window.SLMultitaskerModels?.show?.("models");
      setTimeout(() => {
        $("src-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
        if (src !== "hf-gguf") searchExt(false);
      }, 90);
    },
    jumpToCategory: jumpToCategorySearch,
    jumpToPicksCategory: async (cat = "all") => {
      const target = String(cat || "all").toLowerCase().trim() || "all";
      invFilter = target;
      invPicksOpen = true;
      try { localStorage.setItem("sl_multitasker_inv_picks_open", "1"); } catch {}
      window.SLMultitaskerModels?.show?.("models");
      if (!invData) await loadInventory();
      else renderInventoryList();
      loadInvPicks(invFilter, false);
      setTimeout(() => $("m-comfy-local")?.scrollIntoView({ behavior: "smooth", block: "start" }), 90);
    },
    refreshPicks: () => {
      const cached = invPicksCache.get(String(invFilter || "all").toLowerCase());
      renderInvPicksShell(invFilter, cached ? "ready" : "loading", cached || null);
    },
    switchSource: src => { activeSource = src; syncSourcePanels(); },
    getInventory: () => invData,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
