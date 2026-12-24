// SL Multitasker: ComfyUI base-model families, offline classification fallback,
// grouped picker builder, prompting guide presets, LoRA compatibility, and live prompt linter.
(() => {
  const FAMILY_ORDER = ["illustrious", "noobai", "pony", "sdxl", "flux", "sd3", "sd15", "other"];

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
    return { ...fam.recommended };
  }

  function classifyModelByName(relPath = "") {
    const s = String(relPath || "").replace(/\\/g, "/").toLowerCase();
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
      return {
        family: stored.family,
        prediction: stored.prediction || (stored.family === "flux" || stored.family === "sd3" ? "flow" : ""),
        variant: stored.variant || "",
        source: stored.source || "filename",
        confidence: stored.confidence || "medium",
        label: stored.label || "",
        civitaiUrl: stored.civitaiUrl || "",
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

    if (famId === "flux") {
      if (p && (looksLikeTags || hasQualityTags)) {
        warnings.push({ id: "tags-on-flux", severity: "info", text: "Flux prefers natural-language sentences over Danbooru or quality tags.", fix: "" });
      }
      if (neg) {
        warnings.push({ id: "neg-on-flux", severity: "info", text: "Flux ignores negative prompts — move exclusions into your main description.", fix: "clear-neg" });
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

  const api = {
    FAMILY_ORDER,
    MODEL_FAMILIES,
    getFamily,
    getRecommendedSettings,
    classifyModelByName,
    resolveModelMeta,
    groupModelsByFamily,
    checkLoraCompatibility,
    insertPresetTags,
    stripPonyScoreTags,
    lintPromptForModel,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerComfyFamilies = api;
})();
