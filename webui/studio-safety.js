// SL Multitasker: Model safety/alignment classifier (CENSORED vs ABLITERATED + subcategories) shared across all search sources.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerSafety = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const GROUPS = Object.freeze({
    censored: Object.freeze({
      id: "censored",
      emoji: "🍼",
      label: "CENSORED",
      color: "#94a3b8",
      tip: "Standard aligned / general-release models without explicit uncensor or abliteration markers.",
      subs: Object.freeze([
        { id: "instruct", label: "Instruct" },
        { id: "reasoning", label: "Reasoning" },
        { id: "coding", label: "Coding" },
        { id: "vision", label: "Vision" },
        { id: "moe", label: "MoE" },
      ]),
    }),
    abliterated: Object.freeze({
      id: "abliterated",
      emoji: "🔞",
      label: "ABLITERATED",
      color: "#fb7185",
      tip: "Models marked as abliterated, heretic, huihui, uncensored, dolphin, roleplay-tuned, or 18+/NSFW.",
      subs: Object.freeze([
        { id: "heretic", label: "Heretic / Huihui" },
        { id: "uncensored", label: "Uncensored / Dolphin" },
        { id: "roleplay", label: "Roleplay / Creative" },
        { id: "vision", label: "Vision" },
        { id: "moe", label: "MoE" },
      ]),
    }),
  });

  const SUB_LABELS = Object.freeze({
    instruct: "Instruct",
    reasoning: "Reasoning",
    coding: "Coding",
    heretic: "Heretic / Huihui",
    uncensored: "Uncensored / Dolphin",
    roleplay: "Roleplay / Creative",
    vision: "Vision",
    moe: "MoE",
  });

  const ABLIT_PATTERNS = [
    ["heretic", /\bheretic\b/i, "heretic"],
    ["heretic", /\bhuihui(?:-ai)?\b/i, "huihui"],
    ["heretic", /abliterat\w*/i, "abliterated"],
    ["heretic", /obliterat\w*/i, "obliterated"],
    ["heretic", /lorablat\w*/i, "lorablated"],
    ["heretic", /\bfailspy\b/i, "failspy"],
    ["heretic", /\bjosiefied\b/i, "josiefied"],
    ["heretic", /no[-_\s]?refusal|anti[-_\s]?refusal|refusal[-_\s]?remov/i, "refusal removed"],
    ["uncensored", /uncensor\w*/i, "uncensored"],
    ["uncensored", /unfilter\w*/i, "unfiltered"],
    ["uncensored", /derestrict\w*/i, "derestricted"],
    ["uncensored", /\bunalign\w*/i, "unaligned"],
    ["uncensored", /\bdolphin\b/i, "dolphin"],
    ["uncensored", /\blexi[-_\s]?(?:llama|mistral|gemma)/i, "lexi"],
    ["uncensored", /\bdavidau\b/i, "davidau"],
    ["uncensored", /\bdark[-_\s]?idol\b/i, "dark-idol"],
    ["uncensored", /\bnsfw\b/i, "nsfw"],
    ["uncensored", /\berotica?\b|\bsmut\b|\bhentai\b|\bporn\b|\blewd\b|\b18\+/i, "explicit/18+"],
  ];

  const ROLEPLAY_RE = /\broleplay\b|\brp\b|sillytavern|mythomax|midnight[-_\s]?miqu|mag[-_\s]?mell|cydonia|stheno|lumimaid|rocinante|creative[-_\s]?writing|storytell|erotic[-_\s]?rp|character[-_\s]?chat|novel/i;
  const REASONING_RE = /\breason(?:ing|er)?\b|\bthinking\b|\bthink\b|\bqwq\b|\br1\b|\bcot\b|distill|\bo1\b|\bo3\b/i;
  const CODING_RE = /\bcoder\b|\bcoding\b|\bcode\b|programming|devstral|codestral|starcoder|deepseek[-_\s]?coder|\bswe[-_\s]?/i;
  const VISION_RE = /\bvision\b|\bmultimodal\b|\bllava\b|\bpixtral\b|qwen\d*[-_\s.]?\d*vl|\bimage[-_\s]?text\b|visual/i;
  const MOE_RE = /\bmoe\b|mixture[-_\s]?of[-_\s]?experts|\bmixtral\b|\ba\d+b\b/i;
  const INSTRUCT_RE = /\binstruct\b|\bchat\b|\bassistant\b|\bit\b/i;
  const MEDIA_TYPE_RE = /^(checkpoint|lora|locon|lycoris|dora|controlnet|vae|motionmodule|upscaler|textualinversion|hypernetwork|poses|workflows|wildcards|aestheticgradient|diffusion_models|unet|animatediff_models|clip_vision|text_encoders|upscale_models|ultralytics|sams|embeddings|text-to-image|image-to-image|text-to-video|image-to-video|video-to-video|text-to-3d|image-to-3d|unconditional-image-generation)$/i;
  const MEDIA_NAME_RE = /\b(wan\s*video|wan\s*2\.?\d|minimax\s*h\d|hailuo|ltx[-_\s]?[12v]|hunyuan[-_\s]?video|cogvideo|mochi[-_\s]?1|animatediff|svd\b|stable[-_\s]?video|sdxl|sd\s*1\.?5|illustrious|noobai|pony|flux\.?1|chroma|z[-_\s]?image|qwen[-_\s]?image|hidream|kolors|auraflow|lumina|krea|trellis|pixal3d|tripo|hunyuan3d)\b/i;

  function isMediaModel(meta = {}) {
    if (meta.media === true) return true;
    const type = String(meta.type || meta.pipelineTag || meta.pipeline_tag || "").trim();
    const base = String(meta.baseModel || meta.civitaiBase || "").trim();
    const sub = String(meta.subfolder || "").trim();
    const name = String(meta.name || meta.title || meta.id || "");
    if (MEDIA_TYPE_RE.test(type) || MEDIA_TYPE_RE.test(sub)) return true;
    if (MEDIA_NAME_RE.test(base) || MEDIA_NAME_RE.test(name)) return true;
    return false;
  }

  function classifyModel(meta = {}) {
    const name = String(meta.name || meta.title || meta.id || "");
    const author = String(meta.author || "");
    const tags = Array.isArray(meta.tags) ? meta.tags.map(t => String(t || "")) : [];
    const desc = String(meta.description || "");
    const arch = String(meta.architecture || "");
    const pipe = String(meta.pipelineTag || meta.pipeline_tag || "");
    const media = isMediaModel(meta);

    const hay = [name, author, tags.join(" "), desc, arch, pipe].filter(Boolean).join(" ");
    const reasons = [];
    const ablitSubs = new Set();

    if (meta.nsfw === true) {
      reasons.push("NSFW / 18+ flagged");
      ablitSubs.add("uncensored");
    }
    for (const [sub, re, label] of ABLIT_PATTERNS) {
      if (re.test(hay)) {
        if (!reasons.includes(label)) reasons.push(label);
        ablitSubs.add(sub);
      }
    }

    const isVision = VISION_RE.test(hay) || /image/.test(pipe.toLowerCase());
    const isMoe = MOE_RE.test(hay) || /moe/i.test(arch);

    if (reasons.length > 0) {
      if (!media && ROLEPLAY_RE.test(hay)) ablitSubs.add("roleplay");
      if (!media && isVision) ablitSubs.add("vision");
      if (!media && isMoe) ablitSubs.add("moe");
      if (!ablitSubs.size) ablitSubs.add("uncensored");
      const g = GROUPS.abliterated;
      return {
        group: g.id,
        emoji: g.emoji,
        label: g.label,
        color: g.color,
        subs: g.subs.map(s => s.id).filter(id => ablitSubs.has(id)),
        reasons: reasons.slice(0, 4),
      };
    }

    const cenSubs = new Set();
    if (!media) {
      if (REASONING_RE.test(hay)) cenSubs.add("reasoning");
      if (CODING_RE.test(hay)) cenSubs.add("coding");
      if (isVision) cenSubs.add("vision");
      if (isMoe) cenSubs.add("moe");
      if (INSTRUCT_RE.test(hay) || !cenSubs.size) cenSubs.add("instruct");
    }

    const g = GROUPS.censored;
    return {
      group: g.id,
      emoji: g.emoji,
      label: g.label,
      color: g.color,
      subs: g.subs.map(s => s.id).filter(id => cenSubs.has(id)),
      reasons: ["no uncensored/abliterated markers"],
    };
  }

  // ---------- Model capability & spec tags (video modes, speed, quantization, size) ----------
  const MODEL_TASK_FILTERS = Object.freeze([
    { id: "t2v", label: "Text to Video" },
    { id: "i2v", label: "Image to Video" },
    { id: "fl2v", label: "First/Last Frame" },
    { id: "v2v", label: "Video to Video" },
    { id: "av", label: "Audio + Video" },
    { id: "distilled", label: "Fast" },
    { id: "quantized", label: "Quantized" },
    { id: "3d-gen", label: "3D" },
  ]);

  function classifyModelTags(meta = {}) {
    const primary = [
      meta.name || meta.title || "",
      meta.versionName || "",
      meta.baseModel || meta.civitaiBase || "",
      meta.type || "",
      meta.pipelineTag || meta.pipeline_tag || "",
      meta.subfolder || "",
      ...(Array.isArray(meta.tags) ? meta.tags : []),
      ...(Array.isArray(meta.filenames) ? meta.filenames : []),
    ].filter(Boolean).join(" ");
    const desc = String(meta.description || "").slice(0, 600);

    const tags = [];
    const seen = new Set();
    const push = (id, label, color, group = "spec", tip = "") => {
      if (seen.has(id)) return;
      seen.add(id);
      tags.push({ id, label, color, group, glTerm: id, tip: tip || label });
    };

    const D = `(?:^|[\\s_/|.,(\\[\\-+&:;'!*~])`;
    const E = `(?:$|[\\s_/|.,)\\]\\-+&:;'!*~])`;
    const ti2vRe = new RegExp(`${D}(ti2v|t2i2v|text[-_\\s/+&]*image[-_\\s]*to[-_\\s]*video|text[-_\\s]+and[-_\\s]+image[-_\\s]+to[-_\\s]+video|image[-_\\s/+&]*text[-_\\s]*to[-_\\s]*video)${E}`, "i");
    const t2vRe = new RegExp(`${D}(t2v|t2va|text\\s*2\\s*video|text[-_\\s]+to[-_\\s]+video|txt2vid(?:eo)?|text2vid(?:eo)?)${E}`, "i");
    const i2vRe = new RegExp(`${D}(i2v|i2va|img\\s*2\\s*vid(?:eo)?|image\\s*2\\s*video|image[-_\\s]+to[-_\\s]+video|img2video)${E}`, "i");
    const fl2vRe = new RegExp(`${D}(fl2va?|flf2v|first[-_/\\s]*last(?:[-_\\s]*frame)?|keyframe[-_\\s]*to[-_\\s]*video)${E}`, "i");
    const v2vRe = new RegExp(`${D}(v2v|vid\\s*2\\s*vid(?:eo)?|video[-_\\s]+to[-_\\s]+video|video2video)${E}`, "i");
    const avRe = new RegExp(`${D}(fl2va|t2va|i2va|audio[-_\\s+]+video|with[-_\\s]+audio|lip[-_\\s]?sync|synced[-_\\s]+audio)${E}`, "i");

    const detectModes = text => ({
      ti2v: ti2vRe.test(text),
      t2v: t2vRe.test(text),
      i2v: i2vRe.test(text),
      fl2v: fl2vRe.test(text),
      v2v: v2vRe.test(text),
    });

    // Prefer title / version / baseModel / tags / filenames so a sibling link in description
    // (e.g. "also try my I2V version") never mislabels a T2V-only checkpoint.
    let modes = detectModes(primary);
    if (!modes.ti2v && !modes.t2v && !modes.i2v && !modes.fl2v && !modes.v2v && desc) {
      modes = detectModes(desc);
    }
    const hasAv = avRe.test(primary) || /\bltx[-_\s]?2\.?\d?\b/i.test(primary) || (!modes.t2v && !modes.i2v && avRe.test(desc));

    if (modes.ti2v || modes.t2v) {
      push("t2v", "Text to Video", "#2ee59d", "mode", "Generates video clips from a text prompt");
    }
    if (modes.ti2v || modes.i2v) {
      push("i2v", "Image to Video", "#38bdf8", "mode", "Animates a starting reference image");
    }
    if (modes.fl2v) push("fl2v", "First/Last Frame", "#fbbf24", "mode", "Animates between first and last keyframes");
    if (modes.v2v) push("v2v", "Video to Video", "#60a5fa", "mode", "Restyles or edits an existing input video");
    if (hasAv) push("av", "Audio + Video", "#f59e0b", "mode", "Generates synchronized audio alongside video");

    if (/(?:^|[\s_/|.,(\[-])(trellis|pixal3d|hunyuan3d|tripo(?:sr)?|text[-_\s]+to[-_\s]+3d|image[-_\s]+to[-_\s]+3d)(?:$|[\s_/|.,)\]-])/i.test(primary)) {
      push("3d-gen", "3D", "#fb7185", "mode", "Generates 3D geometry / mesh assets");
    }
    if (/\b(animatediff|motion[-_\s]?module|motion[-_\s]?lora)\b/i.test(primary)) {
      push("motion", "Motion", "#22d3ee", "mode", "Motion module / LoRA for animated loops");
    }
    if (/\b(inpaint(?:ing)?|outpaint(?:ing)?)\b/i.test(primary)) {
      push("inpaint", "Inpaint", "#c084fc", "mode", "Specialized for editing masked regions");
    }
    if (/\b(controlnet|ip[-_\s]?adapter|union[-_\s]?sdxl|canny|openpose)\b/i.test(primary)) {
      push("controlnet", "Control", "#2dd4bf", "mode", "Conditioning / structural guidance model");
    }

    if (/(?:^|[\s_/|.,(\[-])(lightning|turbo|lightspeed|lcm|dmd2?|hyper|distill(?:ed)?|fusionx|schnell|[2468][-_\s]?steps?)(?:$|[\s_/|.,)\]-])/i.test(primary)) {
      push("distilled", "Fast / Distilled", "#a3e635", "perf", "Distilled for fewer sampling steps and faster runs");
    }
    if (/(?:^|[\s_/|.,(\[-])(gguf|fp8|fp4|int8|int6|int4|nvfp4|mxfp8|w4a8|convrot|nf4|awq|gptq|q[234568]_k[_\w]*|q8_0)(?:$|[\s_/|.,)\]-])/i.test(primary)) {
      push("quantized", "Quantized", "#94a3b8", "spec", "Compressed weights to reduce VRAM usage");
    }
    if (/\bpruned\b/i.test(primary)) {
      push("pruned", "Pruned", "#cbd5e1", "spec", "Trimmed checkpoint with smaller file size");
    }
    if (/(?:^|[\s_/|.,(\[-])(a14b|dual[-_\s]?noise|high[-_\s]?noise|low[-_\s]?noise|moe)(?:$|[\s_/|.,)\]-])/i.test(primary)) {
      push("dual-moe", "MoE / Dual", "#f472b6", "spec", "Mixture-of-Experts or high/low noise paired architecture");
    }
    const paramM = primary.match(/(?:^|[\s_/\-(])(\d{1,3}(?:\.\d+)?[bB])(?:$|[\s_/.,)\]-])/);
    if (paramM && !seen.has("params")) {
      const pLabel = paramM[1].toUpperCase();
      if (!/^(?:0B|1B)$/.test(pLabel) || /1\.?3B|1B/.test(pLabel)) {
        tags.push({ id: "params", label: pLabel, color: "#64748b", group: "spec", glTerm: "", tip: `Approx. ${pLabel} parameters` });
      }
    }
    return tags;
  }

  function createFilterState() {
    return { group: "", subs: new Set() };
  }

  function hasActiveSafetyFilter(st) {
    return Boolean(st && (st.group || (st.subs && st.subs.size)));
  }

  function clearSafetyFilter(st) {
    if (!st) return;
    st.group = "";
    st.subs?.clear?.();
  }

  function toggleSafetyGroup(st, groupId) {
    if (!st) return;
    if (st.group === groupId) {
      st.group = "";
      st.subs.clear();
    } else {
      st.group = groupId;
      st.subs.clear();
    }
  }

  function toggleSafetySub(st, subId) {
    if (!st || !st.group) return;
    if (st.subs.has(subId)) st.subs.delete(subId);
    else st.subs.add(subId);
  }

  function matchesSafetyFilter(cls, st) {
    if (!st || !st.group) return true;
    if (!cls || cls.group !== st.group) return false;
    if (!st.subs || !st.subs.size) return true;
    return cls.subs.some(id => st.subs.has(id));
  }

  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const GLOSSARY = Object.freeze({
    // Capability & task tags
    t2v: {
      cat: "Video mode",
      title: "Text to Video (T2V)",
      desc: "Creates a brand-new video clip directly from your text prompt with no starting image required.",
      tip: "In the Images tab, switch to Video mode and leave Start Image empty.",
    },
    i2v: {
      cat: "Video mode",
      title: "Image to Video (I2V)",
      desc: "Animates a starting reference image according to your motion prompt.",
      tip: "Best for keeping character identity, outfits, and composition locked across the clip.",
    },
    ti2v: {
      cat: "Video mode",
      title: "Text & Image to Video (TI2V)",
      desc: "Unified model that handles both Text to Video (prompt only) and Image to Video (starting frame).",
      tip: "Great all-rounder — Wan 2.2 TI2V-5B fits comfortably on smaller GPUs.",
    },
    fl2v: {
      cat: "Video mode",
      title: "First / Last Frame (FL2V)",
      desc: "Generates smooth motion transitioning between a supplied starting frame and ending frame.",
      tip: "Ideal for controlled camera moves, loops, and exact before-and-after shots.",
    },
    v2v: {
      cat: "Video mode",
      title: "Video to Video (V2V)",
      desc: "Transforms or restyles an existing video clip while following its motion.",
      tip: "Use moderate denoise values to keep temporal stability.",
    },
    av: {
      cat: "Video mode",
      title: "Audio + Video",
      desc: "Generates synchronized audio (speech, ambience, or effects) alongside the video frames.",
      tip: "Describe both visual action and sound cues in your prompt.",
    },
    "3d-gen": {
      cat: "Task",
      title: "3D Generation",
      desc: "Creates 3D meshes and geometry assets from images or text.",
      tip: "Use these in the 3D tab rather than Images / Video.",
    },
    motion: {
      cat: "Video add-on",
      title: "Motion Module",
      desc: "Adds temporal motion capabilities to an image checkpoint (e.g. AnimateDiff for SD 1.5).",
      tip: "Lightweight (~1.6 GB) and fast for short stylized loops on 6–8 GB VRAM.",
    },
    inpaint: {
      cat: "Task",
      title: "Inpainting",
      desc: "Fine-tuned specifically to repaint masked areas cleanly while matching surroundings.",
      tip: "Produces fewer seams than standard checkpoints when editing parts of an image.",
    },
    distilled: {
      cat: "Speed",
      title: "Fast / Distilled",
      desc: "Distilled to reach full quality in far fewer steps (often 4–8 steps instead of 20–50).",
      tip: "Usually needs low CFG (1.0–2.0) — check the model card for exact step counts.",
    },
    quantized: {
      cat: "Format",
      title: "Quantized Weights",
      desc: "Lower-precision weights (GGUF, FP8, INT8, INT4, ConvRot) that cut VRAM use dramatically.",
      tip: "On 8 GB GPUs, Q4–Q8 GGUF or FP8/INT8 lets you run much larger video models.",
    },
    pruned: {
      cat: "Format",
      title: "Pruned",
      desc: "Extra training weights (like optimizer states) were removed to shrink disk size.",
      tip: "Same inference quality in a smaller download.",
    },
    "dual-moe": {
      cat: "Architecture",
      title: "MoE / Dual-Noise",
      desc: "Uses Mixture-of-Experts routing or separate High-Noise and Low-Noise passes.",
      tip: "Wan 2.2 A14B activates fewer parameters per step; check whether HIGH/LOW pairs are needed.",
    },
    // Model families (Image & Video)
    anima: {
      cat: "Model family",
      title: "Anima",
      desc: "Anime-focused image generation model family known for crisp linework, stylized lighting, and expressive characters.",
      tip: "Often paired with Anima-trained LoRAs — avoid mixing with SDXL or Flux LoRAs.",
    },
    illustrious: {
      cat: "Model family",
      title: "Illustrious",
      desc: "SDXL-based anime and illustration family trained heavily on danbooru-style tags for strong pose and character control.",
      tip: "Best results come from comma-separated booru tags and Illustrious-specific LoRAs.",
    },
    noobai: {
      cat: "Model family",
      title: "NoobAI",
      desc: "Anime-oriented fine-tune derived from Illustrious with expanded tag coverage and sharper illustration styling.",
      tip: "Most Illustrious LoRAs work well on NoobAI; check v-pred vs eps variants.",
    },
    pony: {
      cat: "Model family",
      title: "Pony",
      desc: "SDXL-based stylized and anime family famous for score-tag prompting (score_9, score_8_up) and broad concept knowledge.",
      tip: "Pony LoRAs rarely behave cleanly on base SDXL or Flux checkpoints.",
    },
    flux: {
      cat: "Model family",
      title: "Flux",
      desc: "Black Forest Labs' transformer-based image family offering strong anatomy, lighting, and accurate text rendering.",
      tip: "Prefers natural-language sentences over booru tag lists and usually needs more VRAM.",
    },
    sdxl: {
      cat: "Model family",
      title: "SDXL",
      desc: "Stable Diffusion XL (1024×1024 native) — the most widely supported ecosystem for checkpoints, LoRAs, and ControlNets.",
      tip: "Good balance of quality, speed, and community add-on compatibility.",
    },
    sd15: {
      cat: "Model family",
      title: "SD 1.5",
      desc: "Classic lightweight Stable Diffusion (512×512 native). Very fast on modest GPUs with a massive archive of older LoRAs.",
      tip: "Use Hires Fix or an upscaler for larger outputs.",
    },
    chroma: {
      cat: "Model family",
      title: "Chroma",
      desc: "Open, uncensored image generation family built on an Apache-licensed Flux architecture.",
      tip: "Designed for broad community fine-tuning with natural-language prompts.",
    },
    wan: {
      cat: "Video model",
      title: "Wan",
      desc: "Open text-to-video and image-to-video model family capable of smooth motion and longer animated clips.",
      tip: "Video models are heavy — FP8 variants help fit within consumer VRAM.",
    },
    ltxv: {
      cat: "Video model",
      title: "LTXV",
      desc: "Fast, lightweight open video generation family (LTX-Video) built for quick iteration on animation and motion clips.",
      tip: "A great starting point for local video generation on 8–16 GB GPUs.",
    },
    hunyuan: {
      cat: "Video model",
      title: "Hunyuan Video",
      desc: "High-fidelity open video generation family producing cinematic motion and lighting from text prompts.",
      tip: "Typically uses FP8 or quantized weights to fit on desktop GPUs.",
    },
    cogvideox: {
      cat: "Video model",
      title: "CogVideoX",
      desc: "Open text-to-video and image-to-video family focused on coherent multi-second clips and smooth camera movement.",
      tip: "Check the matching VAE and text encoder files required by the workflow.",
    },
    animatediff: {
      cat: "Video model",
      title: "AnimateDiff",
      desc: "Motion module add-on that turns standard SD 1.5 or SDXL image checkpoints into frame-by-frame animation generators.",
      tip: "Combine with a matching checkpoint family (e.g., SD 1.5 motion module with SD 1.5 checkpoint).",
    },
    svd: {
      cat: "Video model",
      title: "SVD",
      desc: "Stable Video Diffusion — an image-to-video model that animates a single still image into a short looping clip.",
      tip: "Best for subtle camera pans and gentle character motion.",
    },

    // File & precision terms
    safetensors: {
      cat: "File format",
      title: "SAFETENSORS",
      desc: "Safe, fast model weight format created by Hugging Face. Stores only tensors so it cannot run hidden code when loaded.",
      tip: "Always prefer .safetensors over legacy pickle (.ckpt / .pt) files.",
    },
    pickle: {
      cat: "File format",
      title: "PICKLE",
      desc: "Legacy PyTorch weight format (.ckpt, .pt, .bin) that can execute arbitrary Python code while loading.",
      tip: "Only load pickle files from creators you trust completely.",
    },
    gguf: {
      cat: "File format",
      title: "GGUF",
      desc: "Compact quantized model format used primarily for local LLMs (and some quantized image/video encoders) in llama.cpp.",
      tip: "Lower Q-numbers (like Q4) use less RAM/VRAM with slightly softer accuracy.",
    },
    onnx: {
      cat: "File format",
      title: "ONNX",
      desc: "Cross-platform inference format for optimized runtime execution on CPU, DirectML, or specialized accelerators.",
      tip: "Usually requires an ONNX-specific runner rather than standard ComfyUI loaders.",
    },
    fp8: {
      cat: "Precision",
      title: "FP8",
      desc: "8-bit floating-point weights. Cuts VRAM usage roughly in half compared to FP16 with very small quality loss.",
      tip: "Ideal for running larger checkpoints, Flux, and video models on 8–16 GB GPUs.",
    },
    fp16: {
      cat: "Precision",
      title: "FP16 / BF16",
      desc: "16-bit half-precision weights — the standard full-quality format for modern image and video models.",
      tip: "Noticeably smaller than FP32 with virtually identical visual quality.",
    },
    fp32: {
      cat: "Precision",
      title: "FP32",
      desc: "32-bit full-precision weights. Rarely needed for image generation; takes about twice the VRAM and disk space of FP16.",
      tip: "Mainly used for training or certain VAEs sensitive to precision.",
    },
    int8: {
      cat: "Precision",
      title: "INT8",
      desc: "8-bit integer quantized weights designed to shrink file size and VRAM footprint significantly.",
      tip: "Confirm your ComfyUI loader node supports INT8 quantization before downloading.",
    },
    sft: {
      cat: "Training term",
      title: "SFT",
      desc: "Supervised Fine-Tuning — training a base model further on curated prompt-and-output pairs to improve style or instruction following.",
      tip: "Commonly listed in filenames of fine-tuned checkpoints and LLMs.",
    },
    moss: {
      cat: "Training term",
      title: "MOSS",
      desc: "Specialized model/fine-tune naming tag used by certain creators to identify their training pipeline or variant.",
      tip: "Check the model card's Source link for recommended sampler and CFG settings.",
    },

    // ComfyUI types
    checkpoint: {
      cat: "ComfyUI type",
      title: "Checkpoint",
      desc: "A full, standalone base model (usually 2–12 GB) that generates images on its own without requiring another base checkpoint.",
      tip: "Stored in ComfyUI's checkpoints folder.",
    },
    lora: {
      cat: "ComfyUI type",
      title: "LoRA",
      desc: "A lightweight add-on (typically 10–300 MB) that steers a compatible checkpoint toward a character, outfit, concept, or art style.",
      tip: "Must match the base model family (e.g., SDXL LoRA with SDXL checkpoint).",
    },
    vae: {
      cat: "ComfyUI type",
      title: "VAE",
      desc: "Variational Autoencoder — converts latent math into visible pixels. Fixes washed-out colors or murky contrast when needed.",
      tip: "Many modern checkpoints already bake a VAE inside.",
    },
    controlnet: {
      cat: "ComfyUI type",
      title: "ControlNet",
      desc: "Structural guidance add-on that locks generation to a pose, depth map, outline, or layout from a reference image.",
      tip: "Must match the checkpoint's base family.",
    },
    upscaler: {
      cat: "ComfyUI type",
      title: "Upscaler",
      desc: "Dedicated enlargement model (like ESRGAN or UltraSharp) that increases image resolution and sharpens fine details.",
      tip: "Runs after generation in an upscale pass.",
    },
    motionmodule: {
      cat: "ComfyUI type",
      title: "Motion Module",
      desc: "Temporal animation weights that add frame-to-frame motion to a still-image model (commonly used with AnimateDiff).",
      tip: "Stored in the motion_models / animatediff_models folder.",
    },
    embedding: {
      cat: "ComfyUI type",
      title: "Embedding / TI",
      desc: "Textual Inversion — a tiny file (often a few KB) defining a custom trigger word for a style, concept, or negative prompt.",
      tip: "Use the filename or trigger word inside your positive or negative prompt.",
    },
    clip: {
      cat: "ComfyUI type",
      title: "CLIP / Text Encoder",
      desc: "Translates your written prompt into embeddings that guide the image or video model.",
      tip: "Some Flux, SD3, and video workflows require loading a separate text encoder file.",
    },
    unet: {
      cat: "ComfyUI type",
      title: "UNet / Diffusion Model",
      desc: "Core image-denoising network packaged without a baked-in VAE or text encoder — common for Flux, Wan, and LTXV.",
      tip: "Pair with the matching CLIP/text encoder and VAE in ComfyUI.",
    },

    // Safety / alignment tags
    abliterated: {
      cat: "Safety tag",
      title: "Abliterated",
      desc: "Model whose refusal direction has been mathematically removed or reduced, or that carries uncensored / 18+ training markers.",
      tip: "Follows instructions with fewer built-in refusals; review output carefully.",
    },
    censored: {
      cat: "Safety tag",
      title: "Censored / Aligned",
      desc: "Standard general-release model without explicit uncensor, heretic, or abliteration markers in its metadata.",
      tip: "Usually includes built-in safety tuning and default assistant alignment.",
    },
    uncensored: {
      cat: "Safety tag",
      title: "Uncensored",
      desc: "Fine-tuned or filtered-less model trained with fewer refusal examples for open creative or roleplay use.",
      tip: "Often grouped under the Abliterated filter in LLM search.",
    },
  });

  const GLOSSARY_ALIASES = Object.freeze({
    anima: "anima",
    illustrious: "illustrious",
    ilxl: "illustrious",
    "illustrious-xl": "illustrious",
    noobai: "noobai",
    "noobai-xl": "noobai",
    nai: "noobai",
    pony: "pony",
    pdxl: "pony",
    flux: "flux",
    "flux.1": "flux",
    flux1: "flux",
    "flux.1-d": "flux",
    "flux.1-dev": "flux",
    "flux.1-schnell": "flux",
    "flux-dev": "flux",
    sdxl: "sdxl",
    "sd-xl": "sdxl",
    "sdxl-1.0": "sdxl",
    "sdxl-turbo": "sdxl",
    "sdxl-lightning": "sdxl",
    sd15: "sd15",
    "sd-1.5": "sd15",
    "sd-15": "sd15",
    "sd-1.4": "sd15",
    chroma: "chroma",
    wan: "wan",
    wan2: "wan",
    "wan-video": "wan",
    "wan-2.1": "wan",
    "wan-2.2": "wan",
    ltxv: "ltxv",
    "ltx-video": "ltxv",
    ltx: "ltxv",
    hunyuan: "hunyuan",
    "hunyuan-video": "hunyuan",
    hunyuanvideo: "hunyuan",
    cogvideox: "cogvideox",
    cogvideo: "cogvideox",
    animatediff: "animatediff",
    svd: "svd",
    "svd-xt": "svd",
    safetensors: "safetensors",
    safetensor: "safetensors",
    pickle: "pickle",
    "legacy-pickle": "pickle",
    "pickle-tensor": "pickle",
    pickletensor: "pickle",
    ckpt: "pickle",
    pt: "pickle",
    pth: "pickle",
    gguf: "gguf",
    onnx: "onnx",
    fp8: "fp8",
    fp8_e4m3fn: "fp8",
    fp16: "fp16",
    bf16: "fp16",
    fp32: "fp32",
    int8: "int8",
    sft: "sft",
    moss: "moss",
    checkpoint: "checkpoint",
    checkpoints: "checkpoint",
    ckpt_model: "checkpoint",
    lora: "lora",
    loras: "lora",
    locon: "lora",
    loha: "lora",
    dora: "lora",
    lycoris: "lora",
    vae: "vae",
    vaes: "vae",
    controlnet: "controlnet",
    controlnets: "controlnet",
    upscaler: "upscaler",
    upscalers: "upscaler",
    "upscale_models": "upscaler",
    motionmodule: "motionmodule",
    "motion-module": "motionmodule",
    motion_models: "motionmodule",
    animatediff_models: "motionmodule",
    embedding: "embedding",
    embeddings: "embedding",
    textualinversion: "embedding",
    "textual-inversion": "embedding",
    ti: "embedding",
    clip: "clip",
    textencoder: "clip",
    "text-encoder": "clip",
    unet: "unet",
    diffusion_models: "unet",
    diffusionmodel: "unet",
    abliterated: "abliterated",
    censored: "censored",
    uncensored: "uncensored",
  });

  function normKey(raw) {
    return String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/^legacy\s+/, "")
      .replace(/^\.+/, "")
      .replace(/[()[\]]/g, "")
      .replace(/\s+/g, "-");
  }

  function lookupTerm(raw) {
    const s = normKey(raw);
    if (!s) return null;
    if (GLOSSARY_ALIASES[s]) return GLOSSARY[GLOSSARY_ALIASES[s]] || null;
    const flat = s.replace(/[-_.\s]/g, "");
    for (const [alias, id] of Object.entries(GLOSSARY_ALIASES)) {
      if (alias.replace(/[-_.\s]/g, "") === flat) return GLOSSARY[id] || null;
    }
    const tokens = String(raw || "").split(/[\s/()\[\]·,_-]+/).filter(Boolean);
    for (const tok of tokens) {
      const k = tok.toLowerCase();
      if (GLOSSARY_ALIASES[k]) return GLOSSARY[GLOSSARY_ALIASES[k]] || null;
    }
    if (/\bwan\b|wan2/i.test(s)) return GLOSSARY.wan;
    if (/\bflux\b/i.test(s)) return GLOSSARY.flux;
    if (/illustrious/i.test(s)) return GLOSSARY.illustrious;
    if (/noobai/i.test(s)) return GLOSSARY.noobai;
    if (/\bpony\b/i.test(s)) return GLOSSARY.pony;
    if (/\banima\b/i.test(s)) return GLOSSARY.anima;
    if (/ltx/i.test(s)) return GLOSSARY.ltxv;
    if (/hunyuan/i.test(s)) return GLOSSARY.hunyuan;
    if (/cogvideo/i.test(s)) return GLOSSARY.cogvideox;
    if (/animatediff/i.test(s)) return GLOSSARY.animatediff;
    if (/sdxl/i.test(s)) return GLOSSARY.sdxl;
    if (/sd\s*1\.?5/i.test(s)) return GLOSSARY.sd15;
    if (/pickle/i.test(s)) return GLOSSARY.pickle;
    if (/safetensor/i.test(s)) return GLOSSARY.safetensors;
    return null;
  }

  function safetyBadgeHTML(cls) {
    if (!cls) return "";
    const tip = `${cls.emoji} ${cls.label} — ${cls.reasons.join(", ")} (click for info)`;
    return `<button type="button" class="tag plain safety-badge safety-${esc(cls.group)} gl-badge-btn" data-gl-term="${esc(cls.group)}" style="--c:${esc(cls.color)}" title="${esc(tip)}">${cls.emoji} ${esc(cls.label)}</button>`;
  }

  function safetySubsText(cls) {
    if (!cls || !Array.isArray(cls.subs) || !cls.subs.length) return "";
    return cls.subs.map(id => SUB_LABELS[id] || id).join(" · ");
  }

  function renderModelTagsHTML(tags, max = 6) {
    const list = Array.isArray(tags) ? tags.slice(0, max) : [];
    if (!list.length) return "";
    return `<div class="src-tags">${list.map(t => {
      const style = `--tc:${esc(t.color || "#94a3b8")}`;
      if (t.glTerm && GLOSSARY[t.glTerm]) {
        return `<button type="button" class="src-tag src-tag-${esc(t.group || "spec")} gl-badge-btn" data-gl-term="${esc(t.glTerm)}" style="${style}" title="${esc(t.tip + " (click for info)")}">${esc(t.label)}</button>`;
      }
      return `<span class="src-tag src-tag-${esc(t.group || "spec")}" style="${style}" title="${esc(t.tip || t.label)}">${esc(t.label)}</span>`;
    }).join("")}</div>`;
  }

  function buildFilterBarHTML(classifications, st) {
    const list = Array.isArray(classifications) ? classifications : [];
    const counts = { censored: 0, abliterated: 0 };
    const subCounts = {};
    for (const c of list) {
      if (!c) continue;
      counts[c.group] = (counts[c.group] || 0) + 1;
      if (st?.group && c.group === st.group) {
        for (const s of c.subs) subCounts[s] = (subCounts[s] || 0) + 1;
      }
    }
    const row1 = ["censored", "abliterated"].map(id => {
      const g = GROUPS[id];
      const on = st?.group === id;
      return `<button type="button" class="chip safety-chip safety-chip-${id}" data-safety-group="${id}" aria-pressed="${on}" style="--c:${g.color}" title="${esc(g.tip)}">${g.emoji} ${g.label} <span class="safety-cnt">${counts[id] || 0}</span></button>`;
    }).join("");

    let row2 = "";
    if (st?.group && GROUPS[st.group]) {
      const g = GROUPS[st.group];
      const chips = g.subs.filter(s => (subCounts[s.id] || 0) > 0 || st.subs.has(s.id)).map(s => {
        const on = st.subs.has(s.id);
        return `<button type="button" class="chip safety-sub-chip" data-safety-sub="${s.id}" aria-pressed="${on}" style="--c:${g.color}">${esc(s.label)} <span class="safety-cnt">${subCounts[s.id] || 0}</span></button>`;
      }).join("");
      if (chips) {
        row2 = `<div class="safety-sub-row" role="group" aria-label="${esc(g.label)} subcategories">${chips}</div>`;
      }
    }
    return `<div class="safety-main-row" role="group" aria-label="Safety and alignment filter">${row1}</div>${row2}`;
  }

  function termBtnHTML(label, keyHint = "") {
    const text = String(label ?? "");
    if (!text) return "";
    const entry = lookupTerm(keyHint || text) || lookupTerm(text);
    if (!entry) return esc(text);
    const key = keyHint || text;
    return `<button type="button" class="gl-term" data-gl-term="${esc(key)}" title="${esc(entry.title + " — click for info")}">${esc(text)}</button>`;
  }

  if (typeof document !== "undefined") {
    let activeTrigger = null;

    const getPop = () => document.getElementById("sl-glossary-pop");

    const closePop = () => {
      const pop = getPop();
      if (pop) pop.hidden = true;
      activeTrigger = null;
    };

    const showPop = (trigger, rawKey) => {
      const pop = getPop();
      const entry = lookupTerm(rawKey) || lookupTerm(trigger?.textContent || "");
      if (!pop || !entry) return;
      if (activeTrigger === trigger && !pop.hidden) {
        closePop();
        return;
      }
      activeTrigger = trigger;
      pop.innerHTML =
        `<div class="gl-pop-head">` +
          `<div><div class="gl-pop-cat">${esc(entry.cat)}</div><div class="gl-pop-title">${esc(entry.title)}</div></div>` +
          `<button type="button" class="gl-pop-x" aria-label="Close description">×</button>` +
        `</div>` +
        `<div class="gl-pop-body">${esc(entry.desc)}</div>` +
        (entry.tip ? `<div class="gl-pop-tip">${esc(entry.tip)}</div>` : "");
      pop.hidden = false;

      const rect = trigger.getBoundingClientRect();
      const vw = window.innerWidth || 1024;
      const vh = window.innerHeight || 768;
      const pw = Math.min(310, Math.max(220, vw - 24));
      pop.style.width = `${pw}px`;
      const ph = pop.offsetHeight || 140;
      let left = rect.left;
      if (left + pw > vw - 12) left = vw - pw - 12;
      if (left < 12) left = 12;
      let top = rect.bottom + 8;
      if (top + ph > vh - 12 && rect.top - ph - 8 >= 12) top = rect.top - ph - 8;
      else if (top + ph > vh - 12) top = Math.max(12, vh - ph - 12);
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    };

    document.addEventListener("click", (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const pop = getPop();
      if (target.closest(".gl-pop-x")) {
        closePop();
        return;
      }
      const trigger = target.closest("[data-gl-term]");
      if (trigger) {
        e.preventDefault();
        e.stopPropagation();
        showPop(trigger, trigger.getAttribute("data-gl-term") || "");
        return;
      }
      if (pop && !pop.hidden && !pop.contains(target)) {
        closePop();
      }
    }, true);

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closePop();
    });

    window.addEventListener("scroll", closePop, true);
    window.addEventListener("resize", closePop);
    document.addEventListener("sl-view", closePop);
  }

  return {
    GROUPS,
    SUB_LABELS,
    GLOSSARY,
    MODEL_TASK_FILTERS,
    isMediaModel,
    classifyModel,
    classifyModelTags,
    renderModelTagsHTML,
    createFilterState,
    hasActiveSafetyFilter,
    clearSafetyFilter,
    toggleSafetyGroup,
    toggleSafetySub,
    matchesSafetyFilter,
    safetyBadgeHTML,
    safetySubsText,
    buildFilterBarHTML,
    lookupTerm,
    termBtnHTML,
  };
});
