(() => {
  const isNode = typeof module !== "undefined" && module.exports;

  const COMFY_CATEGORY_SPECS = {
    all: {
      label: "All models",
      short: "Featured",
      source: "civitai",
      civitai: { type: "Checkpoint", sort: "Most Downloaded", period: "Month" },
      hf: { q: "sdxl safetensors", sort: "downloads" },
    },
    checkpoints: {
      label: "Checkpoints",
      short: "Checkpoints",
      source: "civitai",
      civitai: { type: "Checkpoint", sort: "Most Downloaded", period: "Month" },
      hf: { q: "illustrious checkpoint safetensors", sort: "downloads" },
    },
    loras: {
      label: "LoRAs",
      short: "LoRAs",
      source: "civitai",
      civitai: { type: "LORA", sort: "Most Downloaded", period: "Month" },
      hf: { q: "sdxl lora safetensors", sort: "downloads" },
    },
    ultralytics: {
      label: "ADetailer / Ultralytics",
      short: "ADetailer",
      source: "hybrid",
      civitai: { q: "adetailer", type: "All", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "adetailer", sort: "downloads" },
    },
    adetailer: {
      label: "ADetailer / Ultralytics",
      short: "ADetailer",
      source: "hybrid",
      civitai: { q: "adetailer", type: "All", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "adetailer", sort: "downloads" },
    },
    sams: {
      label: "SAM segmentation",
      short: "SAM",
      source: "hf",
      hf: { q: "sam_vit", sort: "downloads" },
      civitai: { q: "segment anything sam", type: "All", sort: "Most Downloaded", period: "AllTime" },
    },
    upscale_models: {
      label: "Upscalers",
      short: "Upscalers",
      source: "hybrid",
      civitai: { type: "Upscaler", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "esrgan upscaler", sort: "downloads" },
    },
    vae: {
      label: "VAEs",
      short: "VAEs",
      source: "hybrid",
      civitai: { type: "VAE", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "sdxl vae", sort: "downloads" },
    },
    controlnet: {
      label: "ControlNet",
      short: "ControlNet",
      source: "hybrid",
      civitai: { type: "Controlnet", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "controlnet sdxl", sort: "downloads" },
    },
    embeddings: {
      label: "Embeddings",
      short: "Embeddings",
      source: "civitai",
      civitai: { type: "TextualInversion", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "textual inversion embedding", sort: "downloads" },
    },
    diffusion_models: {
      label: "Video & DiT models",
      short: "Video / DiT",
      source: "hf",
      hf: { q: "wan 2.2", sort: "downloads" },
      civitai: { type: "Checkpoint", baseModel: "Wan Video", sort: "Most Downloaded", period: "Month" },
    },
    clip_vision: {
      label: "CLIP Vision",
      short: "CLIP Vision",
      source: "hf",
      hf: { q: "clip_vision", sort: "downloads" },
      civitai: { q: "clip vision", type: "All", sort: "Most Downloaded", period: "AllTime" },
    },
    text_encoders: {
      label: "Text Encoders",
      short: "Text Encoders",
      source: "hf",
      hf: { q: "umt5 t5xxl encoder", sort: "downloads" },
      civitai: { q: "t5xxl text encoder", type: "All", sort: "Most Downloaded", period: "AllTime" },
    },
  };

  const LLM_CATEGORY_SPECS = [
    { id: "trending", label: "Trending", sort: "trendingScore", q: "" },
    { id: "chat", label: "Chat", sort: "downloads", q: "instruct" },
    { id: "coding", label: "Coding", sort: "downloads", q: "coder" },
    { id: "roleplay", label: "Roleplay", sort: "downloads", q: "roleplay" },
    { id: "reasoning", label: "Reasoning", sort: "downloads", q: "reasoning" },
    { id: "vision", label: "Vision", sort: "downloads", q: "vl" },
    { id: "small", label: "Fast / Small", sort: "downloads", q: "4b", maxParamsB: 6 },
  ];

  function getComfyCategorySpec(category) {
    const key = String(category || "all").toLowerCase().trim();
    return COMFY_CATEGORY_SPECS[key] || COMFY_CATEGORY_SPECS.all;
  }

  function getLlmCategorySpec(id) {
    const key = String(id || "trending").toLowerCase().trim();
    return LLM_CATEGORY_SPECS.find(c => c.id === key) || LLM_CATEGORY_SPECS[0];
  }

  function inferDetectorBadge(name) {
    const low = String(name || "").toLowerCase();
    const isSeg = /seg\b|segm|_seg|-seg/.test(low);
    let target = "Detailer";
    if (/eye|iris|eyeful/.test(low)) target = "Eyes";
    else if (/mouth|lip/.test(low)) target = "Mouth";
    else if (/hair/.test(low)) target = "Hair";
    else if (/hand/.test(low)) target = "Hands";
    else if (/foot|feet/.test(low)) target = "Feet";
    else if (/person|body|full/.test(low)) target = "Person";
    else if (/face|head/.test(low)) target = "Face";
    else if (/cloth|fashion|dress|outfit/.test(low)) target = "Fashion";
    return { target, mode: isSeg ? "Segm" : "Bbox", label: `${target} · ${isSeg ? "Segm" : "Bbox"}` };
  }

  function isNegativeEmbedding(name) {
    return /neg|badhand|easyneg|deepnegative|boring_e621|verybadimageneg|bad_prompt|lowres|worst|ugly|poor/.test(String(name || "").toLowerCase());
  }

  function classifyLocalAction(item) {
    const sub = String(item?.subfolder || "").toLowerCase();
    const name = String(item?.name || "");
    switch (sub) {
      case "checkpoints":
        return { action: "use-ckpt", label: "Use in Images", primary: true, badge: "" };
      case "loras":
        return { action: "use-lora", label: "Add LoRA", primary: true, badge: "" };
      case "ultralytics":
      case "adetailer": {
        const det = inferDetectorBadge(name);
        return { action: "use-ad", label: "Use in ADetailer", primary: true, badge: det.label, target: det.target.toLowerCase() };
      }
      case "sams":
        return { action: "use-sam", label: "Set SAM", primary: true, badge: "Segmentation" };
      case "upscale_models":
        return { action: "use-upscale", label: "Use Upscaler", primary: true, badge: "Upscaler" };
      case "vae":
        return { action: "use-vae", label: "Use VAE", primary: true, badge: "VAE" };
      case "controlnet":
        return { action: "use-cn", label: "Use ControlNet", primary: true, badge: "ControlNet" };
      case "embeddings":
        return {
          action: "use-emb",
          label: isNegativeEmbedding(name) ? "Add to Negative" : "Add to Prompt",
          primary: true,
          badge: isNegativeEmbedding(name) ? "Negative" : "Positive",
        };
      case "clip_vision":
        return { action: "use-clip-vision", label: "Use in Video", primary: false, badge: "CLIP Vision" };
      case "text_encoders":
        return { action: "use-text-enc", label: "Use in Video", primary: false, badge: "Text Encoder" };
      case "diffusion_models":
        return { action: "use-diff", label: "Use in Video", primary: false, badge: "Diffusion / DiT" };
      default:
        return { action: "", label: "", primary: false, badge: "" };
    }
  }

  function normMatchToken(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/^[^/]+\//, "")
      .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i, "")
      .replace(/[-_.\s]+/g, " ")
      .trim();
  }

  const GENERIC_PACK_TOKENS = new Set([
    "adetailer", "ultralytics", "detailer", "checkpoint", "checkpoints",
    "upscaler", "upscale", "controlnet", "embeddings", "embedding",
    "safetensors", "diffusion", "instruct", "text encoder", "clip vision",
    "segment anything", "models", "model",
  ]);

  function isPickInstalled(pick, localNames = []) {
    if (!pick || !Array.isArray(localNames) || !localNames.length) return false;
    const candidates = [...new Set([
      normMatchToken(pick.title),
      normMatchToken(pick.id),
      normMatchToken(pick.repo),
      normMatchToken(String(pick.id || "").split("/").pop()),
    ].filter(t => t.length >= 4))];
    if (!candidates.length) return false;
    const locals = localNames.map(normMatchToken).filter(t => t.length >= 4);
    for (const c of candidates) {
      const allowSub = c.length >= 7 && !GENERIC_PACK_TOKENS.has(c);
      for (const l of locals) {
        if (l === c) return true;
        if (allowSub && l.length >= 7 && !GENERIC_PACK_TOKENS.has(l)) {
          const minLen = Math.min(c.length, l.length);
          const maxLen = Math.max(c.length, l.length);
          if (minLen / maxLen >= 0.65 && (l.includes(c) || c.includes(l))) return true;
        }
      }
    }
    return false;
  }

  function parseParamBillions(repo) {
    const ggufTotal = Number(repo?.gguf?.total) || 0;
    if (ggufTotal >= 1e8) return ggufTotal / 1e9;
    const raw = String(repo?.id || "");
    const m = raw.match(/(?:^|[-_./])(\d+(?:\.\d+)?)\s*b(?:$|[-_./])/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= 0.2 && n <= 1000) return n;
    }
    return 0;
  }

  function estimateLlmPickFit(repo, hw) {
    const paramsB = parseParamBillions(repo);
    if (!paramsB || !hw) return { tag: "", paramsB, estGB: 0 };
    // Rough Q4_K_M memory footprint (~0.62 GB per billion params + ~0.8 GB KV overhead)
    const estGB = paramsB * 0.62 + 0.8;
    const vramGB = (Number(hw.vram) || 0) / (1024 ** 3);
    const ramGB = (Number(hw.ram) || 0) / (1024 ** 3);
    let tag = "";
    if (vramGB > 0 && estGB <= vramGB * 0.88) tag = "GPU";
    else if (ramGB > 0 && estGB <= ramGB * 0.65) tag = "RAM";
    else if (ramGB > 0 && estGB <= ramGB * 0.85) tag = "TIGHT";
    else if (ramGB > 0 || vramGB > 0) tag = "HEAVY";
    return { tag, paramsB, estGB: Math.round(estGB * 10) / 10 };
  }

  const api = {
    COMFY_CATEGORY_SPECS,
    LLM_CATEGORY_SPECS,
    getComfyCategorySpec,
    getLlmCategorySpec,
    inferDetectorBadge,
    isNegativeEmbedding,
    classifyLocalAction,
    normMatchToken,
    isPickInstalled,
    parseParamBillions,
    estimateLlmPickFit,
  };

  if (isNode) module.exports = api;
  else window.SLMultitaskerPicks = api;
})();
