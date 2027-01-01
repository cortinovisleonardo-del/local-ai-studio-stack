// SL Multitasker: ComfyUI base-model families, offline classification fallback,
// grouped picker builder, prompting guide presets, LoRA compatibility, and live prompt linter.
(() => {
  const FAMILY_ORDER = ["illustrious", "noobai", "pony", "sdxl", "flux", "flux2klein", "zimage", "qwenimage", "krea2", "moss", "anima", "sd3", "sd15", "other"];

  const MODEL_FAMILIES = {
    illustrious: {
      id: "illustrious",
      label: "Illustrious XL",
      short: "ILXL",
      arch: "sdxl",
      promptStyle: "Danbooru tags",
      summary: "Order: quality tags -> character/series -> artist/style -> pose, outfit, lighting.",
      qualityPreset: "masterpiece, best quality, amazing quality, aesthetic, highres",
      negativePreset: "lowres, bad anatomy, bad hands, worst quality, low quality, blurry, watermark",
      supportsNegative: true,
      recommended: { cfg: 5.5, steps: 28, sampler: "euler_ancestral", scheduler: "karras", clipSkip: 2, width: 832, height: 1216 },
      cfgRange: "4.5 - 7.0",
    },
    noobai: {
      id: "noobai",
      label: "NoobAI XL",
      short: "NoobAI",
      arch: "sdxl",
      promptStyle: "Danbooru / e621 tags + era",
      summary: "Strict booru tags. Add era tags like 'newest' or 'recent' for modern lighting and linework.",
      qualityPreset: "masterpiece, best quality, newest, absurdres, highres",
      negativePreset: "worst quality, old, early, low quality, lowres, signature, username, watermark, bad anatomy",
      supportsNegative: true,
      recommended: { cfg: 5.0, steps: 30, sampler: "euler", scheduler: "normal", clipSkip: 2, width: 832, height: 1216 },
      vpredRecommended: { cfg: 2.0, steps: 30, sampler: "euler", scheduler: "normal", clipSkip: 2, width: 832, height: 1216 },
      cfgRange: "4.5 - 6.0",
      vpredCfgRange: "1.5 - 2.5",
    },
    pony: {
      id: "pony",
      label: "Pony XL",
      short: "Pony",
      arch: "sdxl",
      promptStyle: "Score tags + Danbooru tags",
      summary: "Requires score_9 prefix (plus source_anime / source_furry / source_pony) before subject tags.",
      qualityPreset: "score_9, score_8_up, score_7_up, source_anime",
      negativePreset: "score_4, score_5, score_6, worst quality, low quality, bad anatomy, blurry",
      supportsNegative: true,
      recommended: { cfg: 6.0, steps: 28, sampler: "euler_ancestral", scheduler: "normal", clipSkip: 2, width: 832, height: 1216 },
      cfgRange: "5.0 - 7.0",
    },
    sdxl: {
      id: "sdxl",
      label: "SDXL",
      short: "SDXL",
      arch: "sdxl",
      promptStyle: "Natural language or hybrid",
      summary: "Clear descriptive sentences or concise keyword phrases. Works best near 1024px side scale.",
      qualityPreset: "high quality, detailed, sharp focus",
      negativePreset: "blurry, low quality, distorted, watermark, text",
      supportsNegative: true,
      recommended: { cfg: 6.5, steps: 30, sampler: "dpmpp_2m", scheduler: "karras", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "5.0 - 8.0",
    },
    flux: {
      id: "flux",
      label: "Flux",
      short: "Flux",
      arch: "flux",
      promptStyle: "Natural language sentences",
      summary: "Write full descriptive English sentences (lighting, camera, text in quotes). Avoid tag spam and negatives.",
      qualityPreset: "",
      negativePreset: "",
      supportsNegative: false,
      recommended: { cfg: 3.5, steps: 24, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      schnellRecommended: { cfg: 1.0, steps: 4, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "3.0 - 4.0 (Dev) / 1.0 (Schnell)",
    },
    flux2klein: {
      id: "flux2klein",
      label: "FLUX.2 Klein",
      short: "Flux2 Klein",
      arch: "flux2klein",
      promptStyle: "Natural language sentences",
      summary: "Compact FLUX.2 family (4B / 9B) tuned for 4-step distilled speed, crisp text, and edit fidelity on 8–12 GB GPUs.",
      qualityPreset: "",
      negativePreset: "",
      supportsNegative: false,
      recommended: { cfg: 1.0, steps: 4, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      baseRecommended: { cfg: 3.5, steps: 20, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "1.0 (Distilled) / 3.5 (Base)",
    },
    zimage: {
      id: "zimage",
      label: "Z-Image-Turbo",
      short: "Z-Image",
      arch: "zimage",
      promptStyle: "Natural language bilingual prompts",
      summary: "Fast 6B single-stream DiT: renders photoreal scenes and bilingual English/Chinese text in 8 steps at CFG 1.0 with ae.safetensors + Qwen-3 4B.",
      qualityPreset: "",
      negativePreset: "",
      supportsNegative: false,
      recommended: { cfg: 1.0, steps: 8, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "1.0 - 1.5",
    },
    qwenimage: {
      id: "qwenimage",
      label: "Qwen-Image / Edit",
      short: "Qwen-Image",
      arch: "qwenimage",
      promptStyle: "Descriptive sentences or edit instructions",
      summary: "20B MMDiT flagship for layout accuracy, dense text, and instruction-based image editing (pair with qwen_image_vae + Qwen2.5-VL 7B encoder).",
      qualityPreset: "",
      negativePreset: "low quality, blurry, watermark",
      supportsNegative: true,
      recommended: { cfg: 4.0, steps: 28, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "3.0 - 5.0",
    },
    krea2: {
      id: "krea2",
      label: "Krea 2",
      short: "Krea 2",
      arch: "krea2",
      promptStyle: "Natural language sentences",
      summary: "Describe the scene in full sentences. The Turbo model needs only 8 steps at CFG 1, where a negative prompt does nothing.",
      qualityPreset: "",
      negativePreset: "",
      supportsNegative: false,
      recommended: { cfg: 1.0, steps: 8, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      rawRecommended: { cfg: 3.5, steps: 52, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "1.0 (Turbo) / 3.5 (Raw)",
    },
    moss: {
      id: "moss",
      label: "MOSS Image",
      short: "MOSS",
      arch: "moss",
      promptStyle: "Natural language / detailed description",
      summary: "Requires a MOSS / FLUX.2 VAE (e.g. flux2-vae). Use clear lighting, skin texture, and framing details.",
      qualityPreset: "high quality, detailed, natural lighting",
      negativePreset: "blurry, low quality, distorted, watermark",
      supportsNegative: true,
      recommended: { cfg: 4.0, steps: 28, sampler: "euler", scheduler: "simple", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "3.0 - 5.5",
    },
    anima: {
      id: "anima",
      label: "Anima",
      short: "Anima",
      arch: "anima",
      promptStyle: "Danbooru tags / concise phrases",
      summary: "Requires qwen_image_vae.safetensors. Works cleanly with anime style, character, and lighting tags.",
      qualityPreset: "masterpiece, best quality, highres",
      negativePreset: "lowres, worst quality, low quality, blurry, watermark",
      supportsNegative: true,
      recommended: { cfg: 4.5, steps: 28, sampler: "euler", scheduler: "normal", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "3.5 - 6.0",
    },
    sd3: {
      id: "sd3",
      label: "SD 3.5",
      short: "SD 3.5",
      arch: "sd3",
      promptStyle: "Natural language sentences",
      summary: "Detailed natural-language scene description including framing, atmosphere, and surface texture.",
      qualityPreset: "",
      negativePreset: "blurry, low quality, distorted, watermark",
      supportsNegative: true,
      recommended: { cfg: 4.5, steps: 28, sampler: "euler", scheduler: "sgm_uniform", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "3.5 - 5.5",
    },
    sd15: {
      id: "sd15",
      label: "SD 1.5",
      short: "SD 1.5",
      arch: "sd15",
      promptStyle: "Keywords / Danbooru tags",
      summary: "Short comma-separated descriptors and style keywords. Keep base resolution near 512px - 768px.",
      qualityPreset: "masterpiece, best quality, highly detailed",
      negativePreset: "worst quality, low quality, bad anatomy, bad hands, blurry, watermark",
      supportsNegative: true,
      recommended: { cfg: 7.0, steps: 25, sampler: "dpmpp_2m", scheduler: "karras", clipSkip: 2, width: 512, height: 768 },
      cfgRange: "6.0 - 8.5",
    },
    other: {
      id: "other",
      label: "Other / Unclassified",
      short: "Other",
      arch: "other",
      promptStyle: "Check model card",
      summary: "Could not identify architecture automatically. Use 'Edit type' or 'Identify via Civitai' above.",
      qualityPreset: "masterpiece, best quality",
      negativePreset: "worst quality, low quality, blurry",
      supportsNegative: true,
      recommended: { cfg: 6.0, steps: 26, sampler: "euler_ancestral", scheduler: "normal", clipSkip: 1, width: 1024, height: 1024 },
      cfgRange: "5.0 - 7.5",
    },
  };

  function getFamily(id) {
    return MODEL_FAMILIES[id] || MODEL_FAMILIES.other;
  }

  function getRecommendedSettings(meta) {
    const fam = getFamily(meta?.family);
    if (fam.id === "noobai" && meta?.prediction === "vpred" && fam.vpredRecommended) {
      return { ...fam.vpredRecommended };
    }
    if (fam.id === "flux" && meta?.variant === "schnell" && fam.schnellRecommended) {
      return { ...fam.schnellRecommended };
    }
    if (fam.id === "flux2klein" && meta?.variant === "base" && fam.baseRecommended) {
      return { ...fam.baseRecommended };
    }
    if (fam.id === "krea2" && meta?.variant === "raw") {
      return { ...fam.rawRecommended };
    }
    return { ...fam.recommended };
  }

  function classifyModelByName(relPath = "") {
    // Names glue words together ("anima_baseV10", "realismSDXL"), so match the name as written and split into words.
    const written = String(relPath || "").replace(/\\/g, "/");
    const s = `${written} ${written.replace(/([a-z])([A-Z])/g, "$1-$2").replace(/_/g, "-")}`.toLowerCase();
    const isVpred = /(^|[^a-z])(v[-_ ]?pred|vpred|v[-_ ]?prediction)([^a-z]|$)/i.test(s);
    const isSchnell = /schnell/i.test(s);
    if (/\bnoob(?:ai)?\b|noob[_-]?ai|noobxl|nai[-_]?xl|rouwei|hassaku.*noob/i.test(s)) {
      return { family: "noobai", prediction: isVpred ? "vpred" : "epsilon", variant: "", source: "filename", confidence: "high" };
    }
    if (/illustrious|ilxl|\bil[-_ ]?v?\d|\bilsdxl|wai[-_ ]?(?:nsfw[-_ ]?)?(?:illust|il)|hassaku.*xl/i.test(s)) {
      return { family: "illustrious", prediction: isVpred ? "vpred" : "epsilon", variant: "", source: "filename", confidence: "high" };
    }
    if (/\bpony\b|pdxl|autismmix|ebara[_-]?pony|ponyrealism|cyberrealistic[_-]?pony|pony[-_ ]?diff/i.test(s)) {
      return { family: "pony", prediction: "epsilon", variant: "", source: "filename", confidence: "high" };
    }
    if (/\bmoss\b|moss[-_ ]?image/i.test(s)) {
      return { family: "moss", prediction: "flow", variant: "", source: "filename", confidence: "high" };
    }
    if (/\banima\b|circlestone.*anima/i.test(s) && !/animagine/i.test(s)) {
      return { family: "anima", prediction: "flow", variant: "", source: "filename", confidence: "high" };
    }
    if (/krea[-_ ]?2(?!\d)/i.test(s) && !/flux/i.test(s)) {
      return { family: "krea2", prediction: "flow", variant: /krea[-_ ]?2[-_ ]?(?:raw|base)/i.test(s) ? "raw" : "turbo", source: "filename", confidence: "high" };
    }
    if (/z[-_ ]?image/i.test(s)) {
      return { family: "zimage", prediction: "flow", variant: /turbo/i.test(s) ? "turbo" : "base", source: "filename", confidence: "high" };
    }
    if (/qwen[-_ ]?image/i.test(s)) {
      return { family: "qwenimage", prediction: "flow", variant: /edit/i.test(s) ? "edit" : "base", source: "filename", confidence: "high" };
    }
    if (/flux[-_. ]?2|klein[-_ ]?[49]b|flux2[-_ ]?klein/i.test(s)) {
      return { family: "flux2klein", prediction: "flow", variant: /base/i.test(s) ? "base" : "distilled", source: "filename", confidence: "high" };
    }
    if (/\bflux\b|flux\.?1|flux1|kontext|chroma/i.test(s)) {
      return { family: "flux", prediction: "flow", variant: isSchnell ? "schnell" : "dev", source: "filename", confidence: "high" };
    }
    if (/\bsd[-_ ]?3(?:\.?5)?\b|stable[-_ ]?diffusion[-_ ]?3/i.test(s)) {
      return { family: "sd3", prediction: "flow", variant: "", source: "filename", confidence: "high" };
    }
    if (/\bsd[-_ ]?xl\b|juggernaut|realvisxl|animagine|dreamshaper[_-]?xl|protovision|albedo|epicrealism[_-]?xl|\bxl[_-]?(?:base|turbo|lightning|v\d)/i.test(s)) {
      return { family: "sdxl", prediction: isVpred ? "vpred" : "epsilon", variant: "", source: "filename", confidence: "medium" };
    }
    if (/\bsd[-_ ]?1\.?5\b|v1[-_ ]?5|dreamshaper[_-]?8|realisticvision|rev[-_ ]?animated|anything[-_ ]?v[345]|counterfeit|majicmix/i.test(s)) {
      return { family: "sd15", prediction: "epsilon", variant: "", source: "filename", confidence: "medium" };
    }
    if (isVpred) {
      return { family: "noobai", prediction: "vpred", variant: "", source: "filename", confidence: "low" };
    }
    return { family: "other", prediction: "", variant: "", source: "unknown", confidence: "low" };
  }

  function resolveModelMeta(category, relPath, metaMap = {}) {
    const key = `${category}:${relPath}`;
    const stored = metaMap && (metaMap[key] || metaMap[`${category}:${String(relPath).replace(/\\/g, "/")}`]);
    if (stored && stored.family && MODEL_FAMILIES[stored.family]) {
      const civitaiUrl = stored.civitaiUrl || "";
      const civitaiModelId = String(stored.civitaiModelId || civitaiUrl.match(/\/models\/(\d+)/)?.[1] || "");
      const civitaiVersionId = String(stored.civitaiVersionId || civitaiUrl.match(/modelVersionId=(\d+)/)?.[1] || "");
      const hfRepo = String(stored.hfRepo || "");
      const versionName = String(stored.versionName || "");
      if (stored.family === "other" && stored.source !== "manual") {
        const inferred = classifyModelByName(relPath);
        if (inferred.family !== "other") {
          return {
            ...inferred,
            label: stored.label || "",
            civitaiUrl,
            civitaiModelId,
            civitaiVersionId,
            hfRepo,
            versionName,
          };
        }
      }
      return {
        family: stored.family,
        prediction: stored.prediction || (["flux", "flux2klein", "zimage", "qwenimage", "moss", "anima", "sd3", "krea2"].includes(stored.family) ? "flow" : ""),
        variant: stored.variant || "",
        source: stored.source || "filename",
        confidence: stored.confidence || "medium",
        label: stored.label || "",
        civitaiUrl,
        civitaiModelId,
        civitaiVersionId,
        hfRepo,
        versionName,
      };
    }
    return classifyModelByName(relPath);
  }

  function groupModelsByFamily(items = [], category = "checkpoints", metaMap = {}, filterFamily = "all") {
    const counts = { all: 0 };
    const buckets = {};
    for (const fid of FAMILY_ORDER) { counts[fid] = 0; buckets[fid] = []; }
    for (const name of items) {
      const m = resolveModelMeta(category, name, metaMap);
      const fid = MODEL_FAMILIES[m.family] ? m.family : "other";
      counts.all += 1;
      counts[fid] += 1;
      buckets[fid].push({ name, meta: m });
    }
    const groups = [];
    for (const fid of FAMILY_ORDER) {
      if (filterFamily && filterFamily !== "all" && filterFamily !== fid) continue;
      if (!buckets[fid].length) continue;
      groups.push({ id: fid, label: MODEL_FAMILIES[fid].label, short: MODEL_FAMILIES[fid].short, items: buckets[fid] });
    }
    return { groups, counts };
  }

  function checkLoraCompatibility(ckptMeta, loraMeta) {
    if (!ckptMeta || !loraMeta) return null;
    if (ckptMeta.family === "other" || loraMeta.family === "other") return null;
    const cf = getFamily(ckptMeta.family);
    const lf = getFamily(loraMeta.family);
    if (cf.arch !== lf.arch) {
      return { level: "warn", message: `${lf.short} LoRA may not work with ${cf.label} checkpoint.` };
    }
    if (cf.id !== lf.id && (cf.id === "pony" || lf.id === "pony")) {
      return { level: "info", message: `Trained for ${lf.label}; results on ${cf.label} may need weight tuning.` };
    }
    return null;
  }

  function insertPresetTags(currentText = "", presetText = "") {
    const cur = String(currentText || "").trim();
    const presetTokens = String(presetText || "").split(",").map(s => s.trim()).filter(Boolean);
    if (!presetTokens.length) return cur;
    if (!cur) return presetTokens.join(", ");
    const existingSet = new Set(
      cur.split(/[\n,]+/).map(s => s.trim().toLowerCase().replace(/_/g, " ")).filter(Boolean)
    );
    const missing = presetTokens.filter(t => !existingSet.has(t.toLowerCase().replace(/_/g, " ")));
    if (!missing.length) return cur;
    return `${missing.join(", ")}, ${cur}`;
  }

  function stripPonyScoreTags(text = "") {
    return String(text || "")
      .replace(/(?:^|,)\s*score_\d(?:_up|_down)?\s*(?=,|$)/gi, "")
      .replace(/(?:^|,)\s*source_(?:anime|pony|furry|cartoon)\s*(?=,|$)/gi, "")
      .replace(/^\s*,\s*/, "")
      .replace(/,\s*,+/g, ", ")
      .trim();
  }

  function lintPromptForModel(promptText = "", negativeText = "", meta = null, genParams = {}) {
    const warnings = [];
    const p = String(promptText || "").trim();
    const neg = String(negativeText || "").trim();
    const famId = meta?.family || "other";
    const fam = getFamily(famId);

    const hasScoreTags = /\bscore_[4-9](?:_up)?\b/i.test(p);
    const hasQualityTags = /\b(masterpiece|best quality|absurdres)\b/i.test(p);
    const commaCount = (p.match(/,/g) || []).length;
    const wordCount = p ? p.split(/\s+/).length : 0;
    const hasSentence = /[.!?]\s+[A-Z]/.test(p) || (wordCount >= 14 && commaCount <= 1);
    const looksLikeTags = commaCount >= 4 && wordCount / Math.max(1, commaCount + 1) <= 3.2;

    if (famId === "pony") {
      if (p && !/\bscore_9\b/i.test(p)) {
        warnings.push({ id: "pony-missing-score", severity: "warn", text: "Pony XL strongly expects score_9, score_8_up, score_7_up at the start.", fix: "quality" });
      }
    } else if (hasScoreTags && famId !== "other") {
      warnings.push({ id: "unexpected-score-tags", severity: "warn", text: `Pony score tags detected, which ${fam.label} does not use.`, fix: "strip-score" });
    }

    if ((famId === "illustrious" || famId === "noobai" || famId === "pony") && p && hasSentence) {
      warnings.push({ id: "prose-on-booru", severity: "info", text: `${fam.label} works best with concise Danbooru tags rather than long sentences.`, fix: "" });
    }

    if (famId === "flux" || famId === "flux2klein" || famId === "zimage") {
      if (p && (looksLikeTags || hasQualityTags)) {
        warnings.push({ id: "tags-on-flux", severity: "info", text: `${fam.label} prefers natural-language sentences over Danbooru or quality tags.`, fix: "" });
      }
      if (neg) {
        warnings.push({ id: "neg-on-flux", severity: "info", text: `${fam.label} ignores negative prompts — move exclusions into your main description.`, fix: "clear-neg" });
      }
    }

    if (famId === "noobai" && meta?.prediction === "vpred") {
      const cfg = Number(genParams.cfg);
      const sched = String(genParams.scheduler || "").toLowerCase();
      if (Number.isFinite(cfg) && cfg > 3.5) {
        warnings.push({ id: "vpred-cfg", severity: "warn", text: `NoobAI V-Pred burns out above CFG 3.5 (current: ${cfg}). Aim for 1.5 - 2.5.`, fix: "apply-rec" });
      }
      if (sched === "karras" || sched === "sgm_uniform") {
        warnings.push({ id: "vpred-sched", severity: "warn", text: `Avoid '${sched}' scheduler on NoobAI V-Pred — use Euler + Normal.`, fix: "apply-rec" });
      }
    }

    const w = Number(genParams.width), h = Number(genParams.height);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      const area = w * h;
      if (fam.arch === "sdxl" && area < 640 * 640) {
        warnings.push({ id: "res-low-xl", severity: "info", text: `${fam.label} is native to ~1024px scale (${w}x${h} may produce artifacts).`, fix: "apply-rec" });
      } else if (famId === "sd15" && area > 900 * 900) {
        warnings.push({ id: "res-high-15", severity: "info", text: `SD 1.5 may duplicate subjects at ${w}x${h}. Try 512x768 + upscale.`, fix: "apply-rec" });
      }
    }

    return warnings;
  }

  const VAE_GROUP_META = {
    moss: { label: "FLUX.2 / MOSS Image", families: ["moss", "flux2klein"] },
    anima: { label: "Anima / Qwen Image", families: ["anima", "krea2", "qwenimage"] },
    flux: { label: "Flux / Z-Image", families: ["flux", "zimage"] },
    sdxl: { label: "SDXL / Illustrious / Pony", families: ["sdxl", "illustrious", "noobai", "pony"] },
    sd3: { label: "SD 3.5", families: ["sd3"] },
    sd15: { label: "SD 1.5", families: ["sd15"] },
    video: { label: "Video (Wan / LTXV / Hunyuan)", families: [] },
    other: { label: "Other VAEs", families: [] },
  };
  const VAE_GROUP_ORDER = ["moss", "anima", "flux", "sdxl", "sd3", "sd15", "video", "other"];

  function vaeGroupForFamily(familyId = "") {
    const f = String(familyId || "").toLowerCase();
    for (const gid of VAE_GROUP_ORDER) {
      if (VAE_GROUP_META[gid].families.includes(f)) return gid;
    }
    return "other";
  }

  function classifyVaeByName(relPath = "", metaMap = {}) {
    const key = `vae:${relPath}`;
    const stored = metaMap && (metaMap[key] || metaMap[`vae:${String(relPath).replace(/\\/g, "/")}`]);
    const hint = `${relPath} ${stored?.civitaiBase || ""} ${stored?.modelName || ""} ${stored?.family || ""}`.toLowerCase();
    if (/flux[-_ ]?2|\bmoss\b/.test(hint)) return "moss";
    if (/qwen[-_ ]?image|\banima\b/.test(hint) && !/animagine/.test(hint)) return "anima";
    if (/(?:^|[\\/])ae(?:\.|[-_])|flux[-_ ]?1|\bflux\b|z[-_ ]?image|chroma/.test(hint)) return "flux";
    if (/wan|ltx|hunyuan.*video|cogvideo|svd/.test(hint)) return "video";
    if (/sd[-_ ]?3(?:\.?5)?/.test(hint)) return "sd3";
    if (/sdxl|fp16[-_ ]?fix|illustrious|noob|pony|animagine|\bxl\b/.test(hint)) return "sdxl";
    if (/ft[-_ ]?mse|ft[-_ ]?ema|sd[-_ ]?1\.?5|kl[-_ ]?f8|orangemix|anything|vae[-_ ]?ft/.test(hint)) return "sd15";
    return "other";
  }

  function groupVaesByFamily(vaes = [], metaMap = {}, preferredFamily = "") {
    const buckets = {};
    for (const gid of VAE_GROUP_ORDER) buckets[gid] = [];
    for (const name of (Array.isArray(vaes) ? vaes : [])) {
      const gid = classifyVaeByName(name, metaMap);
      buckets[gid].push(name);
    }
    for (const gid of VAE_GROUP_ORDER) {
      buckets[gid].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    }
    const prefGroup = vaeGroupForFamily(preferredFamily);
    const orderedIds = prefGroup !== "other"
      ? [prefGroup, ...VAE_GROUP_ORDER.filter(id => id !== prefGroup)]
      : VAE_GROUP_ORDER;
    const groups = [];
    for (const gid of orderedIds) {
      if (!buckets[gid].length) continue;
      groups.push({
        id: gid,
        label: VAE_GROUP_META[gid].label,
        recommended: prefGroup !== "other" && gid === prefGroup,
        items: buckets[gid],
      });
    }
    return { groups, preferredGroup: prefGroup, hasRecommended: prefGroup !== "other" && buckets[prefGroup].length > 0 };
  }

  const AUTO_VAE_SPECS = {
    moss: { group: "moss", filename: "flux2-vae_small.safetensors", repo: "Comfy-Org/MOSS-Image", label: "MOSS Image VAE (flux2-vae_small)" },
    anima: { group: "anima", filename: "qwen_image_vae.safetensors", repo: "Comfy-Org/Qwen-Image", label: "Qwen Image VAE (qwen_image_vae)" },
    flux: { group: "flux", filename: "ae.safetensors", repo: "Comfy-Org/Z-Image-Turbo", label: "Flux / Z-Image VAE (ae.safetensors)" },
    sdxl: { group: "sdxl", filename: "sdxl_vae.safetensors", repo: "stabilityai/sdxl-vae", label: "SDXL VAE (sdxl_vae)" },
    sd15: { group: "sd15", filename: "vae-ft-mse-840000-ema-pruned.safetensors", repo: "stabilityai/sd-vae-ft-mse-original", label: "SD 1.5 VAE (ft-mse)" },
  };

  function bestVaeSpecForFamily(familyId = "") {
    const gid = vaeGroupForFamily(familyId);
    return AUTO_VAE_SPECS[gid] || null;
  }

  function normalizeCivitaiSampler(rawSampler = "", rawScheduler = "") {
    const sRaw = String(rawSampler || "").trim();
    const scRaw = String(rawScheduler || "").trim();
    const low = sRaw.toLowerCase().replace(/\s+/g, " ").trim();
    const scLow = scRaw.toLowerCase().replace(/\s+/g, " ").trim();

    let scheduler = "";
    if (scLow.includes("karras")) scheduler = "karras";
    else if (scLow.includes("exponential")) scheduler = "exponential";
    else if (scLow.includes("sgm")) scheduler = "sgm_uniform";
    else if (scLow.includes("ddim")) scheduler = "ddim_uniform";
    else if (scLow.includes("simple")) scheduler = "simple";
    else if (scLow.includes("beta")) scheduler = "beta";
    else if (scLow.includes("normal") || scLow.includes("automatic") || scLow.includes("align")) scheduler = "normal";

    if (!scheduler) {
      if (low.includes("karras")) scheduler = "karras";
      else if (low.includes("exponential")) scheduler = "exponential";
      else if (low.includes("sgm")) scheduler = "sgm_uniform";
      else if (low.includes("simple")) scheduler = "simple";
      else if (low.includes("beta")) scheduler = "beta";
    }

    const cleaned = low
      .replace(/\b(karras|exponential|sgm[_ ]?uniform|simple|normal|beta)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();

    const map = {
      "euler": "euler",
      "euler a": "euler_ancestral",
      "euler ancestral": "euler_ancestral",
      "euler_ancestral": "euler_ancestral",
      "euler_a": "euler_ancestral",
      "heun": "heun",
      "dpm2": "dpm_2",
      "dpm2 a": "dpm_2_ancestral",
      "dpm2 ancestral": "dpm_2_ancestral",
      "dpm++ 2s a": "dpmpp_2s_ancestral",
      "dpm++ 2s ancestral": "dpmpp_2s_ancestral",
      "dpm++ 2m": "dpmpp_2m",
      "dpmpp_2m": "dpmpp_2m",
      "dpm++ 2m sde": "dpmpp_2m_sde",
      "dpmpp_2m_sde": "dpmpp_2m_sde",
      "dpm++ 2m sde gpu": "dpmpp_2m_sde_gpu",
      "dpm++ sde": "dpmpp_sde",
      "dpmpp_sde": "dpmpp_sde",
      "dpm++ sde gpu": "dpmpp_sde_gpu",
      "dpm++ 3m sde": "dpmpp_3m_sde",
      "ddim": "ddim",
      "unipc": "uni_pc",
      "uni_pc": "uni_pc",
      "lcm": "lcm",
      "res_multistep": "res_multistep",
      "ipndm": "ipndm",
    };
    const sampler = map[cleaned] || map[low] || (sRaw ? sRaw.toLowerCase().replace(/\s+/g, "_") : "");
    return { sampler, scheduler };
  }

  function buildGallerySettingsPatch(tipsPayload = {}, fallbackRec = null) {
    const c = tipsPayload?.consensus || {};
    const out = {};
    if (c.cfg?.median != null && Number.isFinite(Number(c.cfg.median))) out.cfg = Number(c.cfg.median);
    else if (fallbackRec?.cfg != null) out.cfg = fallbackRec.cfg;

    if (c.steps?.median != null && Number.isFinite(Number(c.steps.median))) out.steps = Math.round(Number(c.steps.median));
    else if (fallbackRec?.steps != null) out.steps = fallbackRec.steps;

    const norm = normalizeCivitaiSampler(c.sampler?.value || "", c.scheduler?.value || "");
    if (norm.sampler) out.sampler = norm.sampler;
    else if (fallbackRec?.sampler) out.sampler = fallbackRec.sampler;

    if (norm.scheduler) out.scheduler = norm.scheduler;
    else if (fallbackRec?.scheduler) out.scheduler = fallbackRec.scheduler;

    if (c.clipSkip?.value != null && Number.isFinite(Number(c.clipSkip.value))) out.clipSkip = Math.round(Number(c.clipSkip.value));
    else if (fallbackRec?.clipSkip != null) out.clipSkip = fallbackRec.clipSkip;

    const sz = Array.isArray(c.sizes) ? c.sizes[0] : null;
    if (sz?.width && sz?.height) {
      out.width = Number(sz.width);
      out.height = Number(sz.height);
    } else if (fallbackRec?.width && fallbackRec?.height) {
      out.width = fallbackRec.width;
      out.height = fallbackRec.height;
    }
    return out;
  }

  function pickFeaturedAuthorExample(tipsPayload = {}) {
    const exs = Array.isArray(tipsPayload?.examples) ? tipsPayload.examples : [];
    if (!exs.length) return { example: null, isAuthorPrompt: false, label: "" };
    const authorPrompt = exs.find(x => x && x.isAuthor && x.prompt);
    if (authorPrompt) {
      const who = authorPrompt.username ? `@${authorPrompt.username}` : "author";
      return { example: authorPrompt, isAuthorPrompt: true, label: `Author prompt · ${who}` };
    }
    const anyPrompt = exs.find(x => x && x.prompt);
    if (anyPrompt) {
      const who = anyPrompt.username ? `@${anyPrompt.username}` : "community";
      return { example: anyPrompt, isAuthorPrompt: false, label: `Top gallery prompt · ${who}` };
    }
    const fallback = exs[0];
    const who = fallback.username ? `@${fallback.username}` : "showcase";
    return {
      example: fallback,
      isAuthorPrompt: Boolean(fallback.isAuthor),
      label: fallback.isAuthor ? `Author settings · ${who}` : `Gallery settings · ${who}`,
    };
  }

  function formatGalleryConsensusLine(tipsPayload = {}) {
    const c = tipsPayload?.consensus || {};
    const bits = [];
    if (c.cfg?.median != null) bits.push(`CFG ${c.cfg.median}`);
    if (c.steps?.median != null) bits.push(`${c.steps.median} steps`);
    if (c.sampler?.value) {
      bits.push(c.scheduler?.value ? `${c.sampler.value} / ${c.scheduler.value}` : c.sampler.value);
    }
    if (c.clipSkip?.value != null) bits.push(`CLIP skip ${c.clipSkip.value}`);
    const sz = Array.isArray(c.sizes) ? c.sizes[0] : null;
    if (sz?.width && sz?.height) bits.push(`${sz.width}x${sz.height}`);
    return bits.join(" · ");
  }

  // Families that work with one encoder only: `match` is that encoder, `named` a file named after the family.
  const EXACT_TEXT_ENCODERS = {
    anima: { match: /qwen[_-]?3[_-]?0?\.?6b/i, named: /anima/i, otherFamily: /moss|krea/i },
    moss: { match: /qwen[_-]?3[._-]?5[_-]?9b/i, named: /moss/i, otherFamily: /anima|krea/i },
    krea2: { match: /qwen[_-]?3[_-]?vl[_-]?4b/i, named: /krea[_-]?2/i, otherFamily: /anima|moss/i },
  };
  const NO_CLIP_SKIP_FAMILIES = new Set(["flux", "flux2klein", "zimage", "qwenimage", "krea2", "moss", "anima", "sd3"]);

  function allowsClipSkip(familyId = "") {
    return !NO_CLIP_SKIP_FAMILIES.has(String(familyId || "").trim().toLowerCase());
  }

  function getPipelineProfile(metaOrFamily, availableClipTypes = null) {
    const fam = typeof metaOrFamily === "string"
      ? String(metaOrFamily || "other").trim().toLowerCase()
      : String(metaOrFamily?.family || "other").trim().toLowerCase();
    const clipList = Array.isArray(availableClipTypes) ? availableClipTypes.map(x => String(x || "").trim()).filter(Boolean) : null;
    const pickType = (preferred, fallbacks = []) => {
      if (!clipList || !clipList.length) return preferred;
      for (const c of [preferred, ...fallbacks]) {
        if (c && clipList.includes(c)) return c;
      }
      return preferred;
    };

    if (fam === "anima") {
      return {
        family: "anima",
        requiresExternalClip: true,
        requiresExternalVae: true,
        clipType: pickType("stable_diffusion", ["anima", "qwen_image", "lumina2"]),
        dualClipType: "",
        allowsClipSkip: false,
        recommendedClipLabel: "qwen_3_06b_base.safetensors",
        recommendedClipHint: "Anima checkpoints do not embed CLIP — ComfyUI loads a Qwen-3 0.6B encoder via CLIPLoader + qwen_image_vae.",
      };
    }
    if (fam === "moss") {
      return {
        family: "moss",
        requiresExternalClip: true,
        requiresExternalVae: true,
        clipType: pickType("moss_image", ["qwen_image", "stable_diffusion"]),
        dualClipType: "",
        allowsClipSkip: false,
        recommendedClipLabel: "qwen3.5_9b_w4a8_gptq.safetensors",
        recommendedClipHint: "MOSS Image does not embed CLIP — ComfyUI loads a Qwen3.5 / MOSS encoder via CLIPLoader + flux2-vae.",
      };
    }
    if (fam === "krea2") {
      return {
        family: "krea2",
        requiresExternalClip: true,
        requiresExternalVae: true,
        clipType: "krea2",
        dualClipType: "",
        allowsClipSkip: false,
        recommendedClipLabel: "qwen3vl_4b_fp8_scaled.safetensors",
        recommendedClipHint: "Krea 2 needs the Qwen3-VL 4B text encoder and qwen_image_vae.",
      };
    }
    if (fam === "flux2klein") {
      return {
        family: "flux2klein",
        requiresExternalClip: true,
        requiresExternalVae: true,
        clipType: pickType("flux2", ["lumina2", "qwen_image", "flux"]),
        dualClipType: "",
        allowsClipSkip: false,
        recommendedClipLabel: "qwen_3_4b.safetensors",
        recommendedClipHint: "FLUX.2 Klein split diffusion models load Qwen-3 4B / 8B via CLIPLoader + flux2-vae.",
      };
    }
    if (fam === "zimage") {
      return {
        family: "zimage",
        requiresExternalClip: true,
        requiresExternalVae: true,
        clipType: pickType("lumina2", ["qwen_image", "flux"]),
        dualClipType: "",
        allowsClipSkip: false,
        recommendedClipLabel: "qwen_3_4b.safetensors",
        recommendedClipHint: "Z-Image-Turbo uses Qwen-3 4B via CLIPLoader (lumina2) + ae.safetensors.",
      };
    }
    if (fam === "qwenimage") {
      return {
        family: "qwenimage",
        requiresExternalClip: true,
        requiresExternalVae: true,
        clipType: pickType("qwen_image", ["lumina2", "stable_diffusion"]),
        dualClipType: "",
        allowsClipSkip: false,
        recommendedClipLabel: "qwen_2.5_vl_7b_fp8_scaled.safetensors",
        recommendedClipHint: "Qwen-Image / Edit loads Qwen2.5-VL 7B via CLIPLoader (qwen_image) + qwen_image_vae.safetensors.",
      };
    }
    if (fam === "flux") {
      return {
        family: "flux",
        requiresExternalClip: false,
        requiresExternalVae: false,
        clipType: pickType("lumina2", ["flux", "stable_diffusion"]),
        dualClipType: pickType("flux"),
        allowsClipSkip: false,
        recommendedClipLabel: "t5xxl + clip_l or qwen_3_4b",
        recommendedClipHint: "Full Flux checkpoints bundle CLIP/VAE; split Flux/Z-Image diffusion models need text_encoders/ + ae.safetensors.",
      };
    }
    if (fam === "sd3") {
      return {
        family: "sd3",
        requiresExternalClip: false,
        requiresExternalVae: false,
        clipType: pickType("sd3"),
        dualClipType: pickType("sd3"),
        allowsClipSkip: false,
        recommendedClipLabel: "t5xxl + clip_l / clip_g",
        recommendedClipHint: "Full SD 3.5 checkpoints bundle text encoders; medium/large UNet-only files need separate encoders.",
      };
    }
    return {
      family: fam || "other",
      requiresExternalClip: false,
      requiresExternalVae: false,
      clipType: "stable_diffusion",
      dualClipType: "",
      allowsClipSkip: true,
      recommendedClipLabel: "",
      recommendedClipHint: "",
    };
  }

  // Encoders the app can fetch itself when a family needs one exact file.
  const AUTO_TEXT_ENCODER_SPECS = {
    anima: {
      filename: "qwen_3_06b_base.safetensors",
      repo: "circlestone-labs/Anima",
      url: "https://huggingface.co/circlestone-labs/Anima/resolve/main/split_files/text_encoders/qwen_3_06b_base.safetensors",
    },
    // The smaller of the two official MOSS encoders (7.3 GB; the int8_convrot one is 9.8 GB).
    moss: {
      filename: "qwen3.5_9b_w4a8_gptq.safetensors",
      repo: "Comfy-Org/MOSS-Image",
      url: "https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors",
    },
    krea2: {
      filename: "qwen3vl_4b_fp8_scaled.safetensors",
      repo: "Comfy-Org/Krea-2",
      url: "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/text_encoders/qwen3vl_4b_fp8_scaled.safetensors",
    },
    zimage: {
      filename: "qwen_3_4b.safetensors",
      repo: "Comfy-Org/z_image_turbo",
      url: "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors",
    },
    flux2klein: {
      filename: "qwen_3_4b.safetensors",
      repo: "Comfy-Org/flux2-klein",
      url: "https://huggingface.co/Comfy-Org/flux2-klein/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors",
    },
    qwenimage: {
      filename: "qwen_2.5_vl_7b_fp8_scaled.safetensors",
      repo: "Comfy-Org/Qwen-Image_ComfyUI",
      url: "https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors",
    },
  };

  function bestTextEncoderSpecForFamily(familyId = "") {
    return AUTO_TEXT_ENCODER_SPECS[String(familyId || "").trim().toLowerCase()] || null;
  }

  // True when the filename shows the encoder cannot work with the family. Anima takes 1024-wide
  // embeddings (Qwen3 0.6B) and MOSS 4096 (Qwen3.5 9B); a 4B encoder outputs 2560 and ComfyUI fails with
  // "mat1 and mat2 shapes cannot be multiplied".
  function isTextEncoderIncompatible(familyId = "", filename = "") {
    const spec = EXACT_TEXT_ENCODERS[String(familyId || "").trim().toLowerCase()];
    if (!spec) return false;
    const base = String(filename || "").replace(/\\/g, "/").split("/").pop().toLowerCase();
    if (!base || spec.match.test(base)) return false;
    return spec.otherFamily.test(base)
      || /qwen.*?(?:vl|image|2[._-]?5|3[._-]5|\d+b)/.test(base)
      || /t5|clip[_-]?[lg](?![a-z])|gemma|llama|mistral|ministral/.test(base);
  }

  function scoreTextEncoderForFamily(familyId = "", filename = "") {
    const fam = String(familyId || "").toLowerCase();
    const s = String(filename || "").replace(/\\/g, "/").toLowerCase();
    if (!s) return -1;
    const exact = EXACT_TEXT_ENCODERS[fam];
    if (exact) {
      if (isTextEncoderIncompatible(fam, s)) return 0;
      if (exact.match.test(s)) return 100;
      if (exact.named.test(s)) return 90;
      return 20;
    }
    if (fam === "flux") {
      if (/qwen[_-]?3[_-]?4b|lumina/i.test(s)) return 95;
      if (/t5xxl|t5/i.test(s)) return 90;
      if (/clip_l/i.test(s)) return 50;
      return 10;
    }
    if (fam === "zimage" || fam === "flux2klein") {
      if (/qwen[_-]?3[_-]?(?:4b|8b)/i.test(s)) return 100;
      if (/qwen[_-]?3/i.test(s)) return 85;
      return 10;
    }
    if (fam === "qwenimage") {
      if (/qwen[_-]?2\.?5[_-]?vl/i.test(s)) return 100;
      if (/qwen[_-]?vl/i.test(s)) return 80;
      return 10;
    }
    if (fam === "sd3") {
      if (/t5xxl|t5/i.test(s)) return 90;
      if (/clip_g|clip_l/i.test(s)) return 60;
      return 10;
    }
    return 10;
  }

  function pickMatchingTextEncoder(familyId = "", textEncoders = [], preferred = "") {
    const list = Array.isArray(textEncoders) ? textEncoders.map(x => String(x || "").trim()).filter(Boolean) : [];
    const fam = String(familyId || "").toLowerCase();
    if (!list.length) return { primary: "", secondary: "", matched: false, score: 0 };

    const pref = String(preferred || "").trim();
    if (EXACT_TEXT_ENCODERS[fam]) {
      // Only one encoder size works, so never fall back to "closest". A file the user picked is
      // kept unless its name shows it is the wrong model.
      const ranked = list
        .map(name => ({ name, score: scoreTextEncoderForFamily(fam, name) }))
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
      const kept = ranked.find(x => x.name === pref && x.score > 0);
      const pick = kept || (ranked[0].score >= 50 ? ranked[0] : null);
      return { primary: pick?.name || "", secondary: "", matched: (pick?.score || 0) >= 50, score: pick?.score || 0 };
    }
    if (pref && pref !== "builtin" && list.includes(pref)) {
      const prefScore = scoreTextEncoderForFamily(fam, pref);
      const bestScore = Math.max(...list.map(x => scoreTextEncoderForFamily(fam, x)));
      if (prefScore >= 50 || prefScore >= bestScore) {
        let secondary = "";
        if (fam === "flux" && /t5/i.test(pref)) {
          secondary = list.find(x => x !== pref && /clip[_-]?l\b/i.test(x)) || "";
        }
        return { primary: pref, secondary, matched: prefScore >= 50, score: prefScore };
      }
    }

    const ranked = list
      .map(name => ({ name, score: scoreTextEncoderForFamily(fam, name) }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const best = ranked[0];
    let secondary = "";
    if (fam === "flux" && /t5/i.test(best.name)) {
      secondary = list.find(x => x !== best.name && /clip[_-]?l\b/i.test(x)) || "";
    }
    return {
      primary: best.name,
      secondary,
      matched: best.score >= 50,
      score: best.score,
    };
  }

  function pickMatchingVae(familyId = "", vaes = [], metaMap = {}) {
    const list = Array.isArray(vaes) ? vaes.map(x => String(x || "").trim()).filter(Boolean) : [];
    if (!list.length) return "";
    const grouped = groupVaesByFamily(list, metaMap, familyId);
    if (grouped.hasRecommended && grouped.groups[0]?.items?.length) {
      return grouped.groups[0].items[0];
    }
    return "";
  }

  function reconcileCheckpointChange({
    prevFamily = "",
    nextFamily = "other",
    currentClipSkip = 1,
    currentVae = "default",
    currentTextEncoder = "",
    vaes = [],
    textEncoders = [],
    metaMap = {},
    isUnetModel = false,
  } = {}) {
    const pf = String(prevFamily || "").toLowerCase();
    const nf = String(nextFamily || "other").toLowerCase();
    const profile = getPipelineProfile(nf);
    const switchedFamily = Boolean(pf && pf !== nf);

    let clipSkip = Math.max(1, Math.min(12, Math.round(Number(currentClipSkip) || 1)));
    if (!profile.allowsClipSkip) {
      clipSkip = 1;
    } else if (switchedFamily) {
      clipSkip = getRecommendedSettings({ family: nf }).clipSkip || 1;
    }

    const expectedVaeGroup = vaeGroupForFamily(nf);
    const curVae = String(currentVae || "default").trim() || "default";
    const matchedVae = pickMatchingVae(nf, vaes, metaMap);
    let vae = curVae;
    if (profile.requiresExternalVae || isUnetModel) {
      const curGroup = curVae !== "default" ? classifyVaeByName(curVae, metaMap) : "other";
      const curMatches = curVae !== "default" && (curGroup === expectedVaeGroup || expectedVaeGroup === "other") && vaes.includes(curVae);
      if (!curMatches) vae = matchedVae || "default";
    } else if (switchedFamily && curVae !== "default") {
      const curGroup = classifyVaeByName(curVae, metaMap);
      if (expectedVaeGroup !== "other" && curGroup !== expectedVaeGroup) {
        vae = "default";
      }
    }

    let textEncoder = String(currentTextEncoder || "").trim();
    if (textEncoder === "builtin") textEncoder = "";
    let textEncoderSecondary = "";
    if (profile.requiresExternalClip || isUnetModel) {
      const tePick = pickMatchingTextEncoder(nf, textEncoders, textEncoder);
      textEncoder = tePick.primary || "";
      textEncoderSecondary = tePick.secondary || "";
    } else if (switchedFamily) {
      textEncoder = "";
    }

    return { clipSkip, vae, textEncoder, textEncoderSecondary, profile };
  }

  const api = {
    FAMILY_ORDER,
    MODEL_FAMILIES,
    VAE_GROUP_META,
    VAE_GROUP_ORDER,
    getFamily,
    getRecommendedSettings,
    classifyModelByName,
    resolveModelMeta,
    groupModelsByFamily,
    checkLoraCompatibility,
    insertPresetTags,
    stripPonyScoreTags,
    lintPromptForModel,
    vaeGroupForFamily,
    classifyVaeByName,
    groupVaesByFamily,
    bestVaeSpecForFamily,
    allowsClipSkip,
    getPipelineProfile,
    bestTextEncoderSpecForFamily,
    isTextEncoderIncompatible,
    pickMatchingTextEncoder,
    pickMatchingVae,
    reconcileCheckpointChange,
    normalizeCivitaiSampler,
    buildGallerySettingsPatch,
    pickFeaturedAuthorExample,
    formatGalleryConsensusLine,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerComfyFamilies = api;
})();
