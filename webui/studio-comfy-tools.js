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

  function compileStudioWorkflow(params = {}) {
    const checkpoint = String(params.checkpoint || "").trim();
    if (!checkpoint) throw new Error("Choose a checkpoint model first.");
    const width = clampInt(params.width, 64, 4096, 1024);
    const height = clampInt(params.height, 64, 4096, 1024);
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

    const graph = {};
    let nextId = 1;
    const addNode = (class_type, inputs, metaTitle = "") => {
      const id = String(nextId++);
      graph[id] = { class_type, inputs };
      if (metaTitle) graph[id]._meta = { title: metaTitle };
      return id;
    };

    const ckptId = addNode("CheckpointLoaderSimple", { ckpt_name: checkpoint }, "Load Checkpoint");
    let modelRef = [ckptId, 0];
    let clipRef = [ckptId, 1];
    let vaeRef = [ckptId, 2];

    if (params.vae && String(params.vae).trim() && params.vae !== "default") {
      const vaeId = addNode("VAELoader", { vae_name: String(params.vae).trim() }, "Load VAE");
      vaeRef = [vaeId, 0];
    }

    const loras = Array.isArray(params.loras) ? params.loras.filter(l => l && l.enabled !== false && String(l.name || "").trim()) : [];
    for (const l of loras) {
      const loraId = addNode("LoraLoader", {
        lora_name: String(l.name).trim(),
        strength_model: clampNum(l.strengthModel, -4, 4, 0.8),
        strength_clip: clampNum(l.strengthClip ?? l.strengthModel, -4, 4, 0.8),
        model: modelRef,
        clip: clipRef,
      }, `LoRA: ${String(l.name).split("/").pop()}`);
      modelRef = [loraId, 0];
      clipRef = [loraId, 1];
    }

    if (clipSkip > 1) {
      const csId = addNode("CLIPSetLastLayer", {
        stop_at_clip_layer: -clipSkip,
        clip: clipRef,
      }, `CLIP Skip (-${clipSkip})`);
      clipRef = [csId, 0];
    }

    const posId = addNode("CLIPTextEncode", { text: positive, clip: clipRef }, "Positive Prompt");
    const negId = addNode("CLIPTextEncode", { text: negative, clip: clipRef }, "Negative Prompt");
    let posRef = [posId, 0];
    let negRef = [negId, 0];

    if (params.controlNet?.enabled && params.controlNet.model && params.controlNet.imageName) {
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
    let effectiveDenoise = 1;
    if (params.img2img?.enabled && params.img2img.imageName) {
      const imgNodeId = addNode("LoadImage", {
        image: String(params.img2img.imageName).trim(),
      }, params.img2img.hasMask ? "Inpaint Image" : "Init Image");
      if (params.img2img.hasMask) {
        const encId = addNode("VAEEncodeForInpaint", {
          pixels: [imgNodeId, 0],
          vae: vaeRef,
          mask: [imgNodeId, 1],
          grow_mask_by: clampInt(params.img2img.maskGrow, 0, 64, 6),
        }, "Encode Inpaint");
        latentRef = [encId, 0];
      } else {
        const encId = addNode("VAEEncode", {
          pixels: [imgNodeId, 0],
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

    const ksId = addNode("KSampler", {
      seed,
      steps,
      cfg,
      sampler_name: sampler,
      scheduler,
      denoise: effectiveDenoise,
      model: modelRef,
      positive: posRef,
      negative: negRef,
      latent_image: latentRef,
    }, "KSampler");

    const decId = addNode("VAEDecode", {
      samples: [ksId, 0],
      vae: vaeRef,
    }, "VAE Decode");
    let imgOutRef = [decId, 0];

    if (params.upscale?.enabled && params.upscale.model) {
      const upLoadId = addNode("UpscaleModelLoader", {
        model_name: String(params.upscale.model).trim(),
      }, "Load Upscaler");
      const upId = addNode("ImageUpscaleWithModel", {
        upscale_model: [upLoadId, 0],
        image: imgOutRef,
      }, "Upscale Image");
      imgOutRef = [upId, 0];
    }

    addNode("SaveImage", {
      filename_prefix: prefix,
      images: imgOutRef,
    }, "Save Image");

    return { graph, seed };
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
    const ks = nodes.find(n => n?.class_type === "KSampler" || n?.class_type === "KSamplerAdvanced");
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

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      compileStudioWorkflow,
      parsePngMetadata,
      parseA1111Parameters,
      getPromptTokenAtCursor,
      replacePromptToken,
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
    };
  }
  if (typeof document === "undefined") return;

  // ---------- browser helpers: Inpaint canvas + Tag autocomplete ----------
  window.SLMultitaskerComfyTools = {
    compileStudioWorkflow,
    parsePngMetadata,
    parseA1111Parameters,
    getPromptTokenAtCursor,
    replacePromptToken,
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
    createInpaintPad(opts) {
      const { canvas, imgInput, brushInput, modeButtons, clearBtn, invertBtn, infoEl, onChange } = opts;
      if (!canvas) return null;
      const ctx = canvas.getContext("2d");
      const maskCanvas = document.createElement("canvas");
      const maskCtx = maskCanvas.getContext("2d");
      let baseImg = null;
      let drawing = false;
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
          const maxSide = 1024;
          let w = img.naturalWidth, h = img.naturalHeight;
          if (w > maxSide || h > maxSide) {
            const s = maxSide / Math.max(w, h);
            w = Math.round(w * s);
            h = Math.round(h * s);
          }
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
        const rect = canvas.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
        const y = ((e.clientY - rect.top) / rect.height) * canvas.height;
        const r = Number(brushInput?.value || 28);
        maskCtx.save();
        maskCtx.globalCompositeOperation = mode === "erase" ? "destination-out" : "source-over";
        maskCtx.fillStyle = "#2ee59d";
        maskCtx.beginPath();
        maskCtx.arc(x, y, r, 0, Math.PI * 2);
        maskCtx.fill();
        maskCtx.restore();
        render();
      };

      canvas.addEventListener("pointerdown", e => {
        if (!baseImg) return;
        drawing = true;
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
