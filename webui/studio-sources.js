// SL Multitasker: Installed ComfyUI model inventory + multi-source showcase searcher & user gallery explorer.
(() => {
  // ---------- pure testable helpers ----------
  const PICKLE_EXTS = new Set([".ckpt", ".pt", ".pth", ".bin"]);
  const MODEL_EXTS = new Set([".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".sft"]);
  const COMFY_SUBFOLDERS = [
    "checkpoints", "loras", "vae", "controlnet",
    "upscale_models", "text_encoders", "clip",
    "embeddings", "diffusion_models", "unet",
    "clip_vision", "animatediff_models", "animatediff_motion_lora",
  ];

  function classifyModelFormat(filename) {
    const fn = String(filename || "").toLowerCase();
    const dot = fn.lastIndexOf(".");
    const ext = dot >= 0 ? fn.slice(dot) : "";
    if (ext === ".safetensors" || ext === ".sft") return { ext, safe: true, pickle: false, label: "SAFETENSORS" };
    if (ext === ".gguf") return { ext, safe: true, pickle: false, label: "GGUF" };
    if (ext === ".onnx") return { ext, safe: true, pickle: false, label: "ONNX" };
    if (PICKLE_EXTS.has(ext)) return { ext, safe: false, pickle: true, label: "PICKLE" };
    return { ext, safe: false, pickle: false, label: ext.replace(".", "").toUpperCase() || "FILE" };
  }

  function suggestComfySubfolder(modelType, filename = "") {
    const mt = String(modelType || "").toLowerCase();
    const fn = String(filename || "").toLowerCase();
    if (fn.endsWith(".gguf") && !/flux|sdxl|sd1|pony|illustrious|unet|wan|ltx|hunyuan|cogvideo|i2v|t2v/.test(fn)) return "strata";
    if (/^(lora|locon|dora|lycoris)$/.test(mt) || /lora/.test(fn)) return "loras";
    if (/animatediff|motion_module/.test(mt) || /mm_sd|animatediff/.test(fn)) return "animatediff_models";
    if (/clip_vision/.test(mt) || /clip[-_ ]?vision/.test(fn)) return "clip_vision";
    if (mt === "vae" || /\bvae\b/.test(fn)) return "vae";
    if (/controlnet|t2i-adapter/.test(mt) || /controlnet/.test(fn)) return "controlnet";
    if (/upscaler|esrgan/.test(mt) || /upscale|esrgan/.test(fn)) return "upscale_models";
    if (/textualinversion|embedding/.test(mt) || /embed/.test(fn)) return "embeddings";
    if (/text_encoder|clip/.test(mt) || /t5xxl|umt5|clip_/.test(fn)) return "text_encoders";
    if (/diffusion_model|unet/.test(mt) || /unet|wan.*i2v|ltx.*video/.test(fn)) return "diffusion_models";
    return "checkpoints";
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
      ln = ln.replace(/^#{1,6}\s+/, "").replace(/^>\s*/, "").replace(/[*_]{2,3}([^*_]+)[*_]{2,3}/g, "$1").replace(/\s+/g, " ").trim();
      if (!ln || /^(null|none|n\/a|readme|model card)$/i.test(ln)) continue;
      lines.push(ln);
    }
    let out = lines.join("\n").replace(/\n{2,}/g, "\n").trim();
    if (out.length > maxLen) {
      out = out.slice(0, maxLen).replace(/\s+\S*$/, "").replace(/[,;·:\-\s]+$/, "") + "…";
    }
    return out;
  }

  function normalizeSourceResult(raw = {}, source = "hf") {
    return {
      id: String(raw.id || ""),
      source: raw.source || source,
      versionId: String(raw.versionId || ""),
      title: String(raw.title || raw.name || raw.id || ""),
      author: String(raw.author || ""),
      type: String(raw.type || ""),
      baseModel: String(raw.baseModel || ""),
      downloads: Number(raw.downloads) || 0,
      likes: Number(raw.likes) || 0,
      updated: String(raw.updated || "").slice(0, 10),
      thumbnail: /^https:\/\//i.test(String(raw.thumbnail || "")) ? String(raw.thumbnail) : "",
      nsfw: Boolean(raw.nsfw),
      gated: Boolean(raw.gated),
      url: /^https:\/\//i.test(String(raw.url || "")) ? String(raw.url) : "",
      description: cleanModelDescription(raw.description || "", 1200),
      triggerWords: normalizeTriggerList(raw.triggerWords, 14),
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
    if ((!width || !height) && typeof meta.size === "string") {
      const m = meta.size.match(/^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i);
      if (m) {
        if (!width) width = Number(m[1]) || 0;
        if (!height) height = Number(m[2]) || 0;
      }
    }
    const rawSeed = raw.seed !== undefined && raw.seed !== null && raw.seed !== ""
      ? raw.seed
      : (meta.seed !== undefined && meta.seed !== null ? meta.seed : "");
    return {
      id: String(raw.id || ""),
      url: safeUrl(raw.url) || String(raw.localUrl || ""),
      thumb: safeUrl(raw.thumb) || safeUrl(raw.url) || String(raw.localUrl || ""),
      mediaType: raw.mediaType === "video" ? "video" : "image",
      width,
      height,
      nsfw: Boolean(raw.nsfw),
      author: String(raw.author || raw.username || ""),
      reactions: Number(raw.reactions ?? stats.reactions) || 0,
      comments: Number(raw.comments ?? stats.comments) || 0,
      prompt: String(raw.prompt ?? meta.prompt ?? ""),
      negative: String(raw.negative ?? meta.negativePrompt ?? meta.negative ?? ""),
      seed: rawSeed,
      steps: Number(raw.steps ?? meta.steps) || 0,
      cfg: Number(raw.cfg ?? meta.cfgScale ?? meta.cfg) || 0,
      sampler: String(raw.sampler ?? meta.sampler ?? ""),
      scheduler: String(raw.scheduler ?? meta.scheduler ?? ""),
      clipSkip: Number(raw.clipSkip ?? meta.clipSkip) || 0,
      model: String(raw.model ?? meta.model ?? ""),
      triggers: normalizeTriggerList(raw.triggers ?? raw.triggerWords, 14),
      postUrl: safeUrl(raw.postUrl),
      isLocal: Boolean(raw.isLocal),
    };
  }

  function filterSourceFiles(files, extFilter = "") {
    const list = Array.isArray(files) ? files : [];
    return list.filter(f => {
      const name = String(f?.name || "").toLowerCase();
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot) : "";
      if (!MODEL_EXTS.has(ext)) return false;
      if (extFilter && ext !== extFilter.toLowerCase()) return false;
      return true;
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      COMFY_SUBFOLDERS,
      classifyModelFormat,
      suggestComfySubfolder,
      parseGithubRepoInput,
      isAllowedDownloadHost,
      normalizeTriggerList,
      cleanModelDescription,
      normalizeSourceResult,
      normalizeGalleryItem,
      filterSourceFiles,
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

  let activeSource = "hf-gguf"; // "hf-gguf" | "hf-image" | "civitai" | "github"
  let items = [], nextCursor = "", details = new Map(), opened = new Set(), blurNsfw = true;
  let invFilter = "all", invQuery = "", invData = null;
  const expandedDescs = new Set();
  const srcDescCache = new Map();
  const srcDescQueue = [];
  const srcDescInflight = new Set();
  let srcDescActive = 0;
  let srcDescObserver = null;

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

  function pumpSrcDescQueue() {
    while (srcDescActive < 2 && srcDescQueue.length) {
      const task = srcDescQueue.shift();
      if (!task || srcDescCache.has(task.key) || srcDescInflight.has(task.key)) continue;
      srcDescInflight.add(task.key);
      srcDescActive++;
      helper(`/sources/description?source=${encodeURIComponent(task.source)}&id=${encodeURIComponent(task.id)}`)
        .then(res => applyFetchedDesc(task.key, res?.description || ""))
        .catch(() => { srcDescCache.set(task.key, ""); })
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

  function syncSourcePanels() {
    const isLegacyHf = activeSource === "hf-gguf";
    const legacyEls = [$("m-form"), $("m-range"), $("m-filters"), $("m-msg"), $("m-list"), $("m-more")];
    legacyEls.forEach(el => { if (el) el.hidden = !isLegacyHf; });
    const extBox = $("src-panel");
    if (extBox) extBox.hidden = isLegacyHf;
    document.querySelectorAll("#src-tabs button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.src === activeSource)));
    const civOpts = $("src-civitai-opts");
    if (civOpts) civOpts.hidden = activeSource !== "civitai";
    const q = $("src-q");
    if (q) {
      q.placeholder = activeSource === "civitai"
        ? "Search civitai.red (e.g. realistic, anime, flux lora)"
        : activeSource === "github"
          ? "Search GitHub or paste owner/repo"
          : "Search Hugging Face image models (e.g. flux, sdxl, lora)";
    }
  }

  async function loadConfig() {
    try {
      const cfg = await helper("/sources/config");
      if ($("cfg-comfy-dir")) $("cfg-comfy-dir").value = cfg.comfyInstallDir || "";
      if ($("cfg-comfy-models")) $("cfg-comfy-models").value = cfg.comfyModelsDir || "";
      if ($("cfg-comfy-port")) $("cfg-comfy-port").value = cfg.comfyPort || 8188;
      if ($("cfg-autostart")) $("cfg-autostart").checked = Boolean(cfg.autoStartComfy);
      const setKeyState = (id, has) => { const n = $(id); if (n) { n.textContent = has ? "Saved locally" : "Not set"; n.style.color = has ? "#2ee59d" : ""; } };
      setKeyState("cfg-civitai-state", cfg.hasCivitaiKey);
      setKeyState("cfg-hf-state", cfg.hasHfToken);
      setKeyState("cfg-gh-state", cfg.hasGithubToken);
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

  function renderInventoryList() {
    const body = $("inv-body");
    const chipsBox = $("inv-chips");
    if (!body || !invData?.modelsDir) return;
    const list = invData.items || [];
    const counts = {};
    list.forEach(x => { counts[x.subfolder] = (counts[x.subfolder] || 0) + 1; });
    if (chipsBox) {
      chipsBox.innerHTML = [`<button type="button" class="chip" data-inv="all" aria-pressed="${invFilter === "all"}">All ${list.length}</button>`]
        .concat(Object.keys(counts).sort().map(k => `<button type="button" class="chip" data-inv="${esc(k)}" aria-pressed="${invFilter === k}">${esc(k)} ${counts[k]}</button>`))
        .join("");
    }
    const ql = invQuery.trim().toLowerCase();
    const shown = list.filter(x => {
      if (invFilter !== "all" && x.subfolder !== invFilter) return false;
      if (!ql) return true;
      const hay = `${x.name} ${x.relPath} ${x.subfolder} ${x.family || ""} ${x.description || ""} ${(x.triggerWords || []).join(" ")}`.toLowerCase();
      return hay.includes(ql);
    });
    if (!shown.length) {
      body.innerHTML = `<div class="dim" style="padding:10px 0">${list.length ? "No local models match your filter." : "No ComfyUI model files found in this folder yet."}</div>`;
      return;
    }
    body.innerHTML = `<div class="inv-list">${shown.slice(0, 150).map((x, idx) => {
      const realIdx = list.indexOf(x);
      const fmt = classifyModelFormat(x.name);
      const metaParts = [
        x.subfolder + (x.isExtra ? " · extra" : ""),
        size(x.size),
        x.family && x.family !== "other" ? x.family.toUpperCase() : "",
        fmt.label,
      ].filter(Boolean).join(" · ");
      const sendBtn = x.triggerWords?.length
        ? `<button type="button" class="quiet src-trig-act" data-local-send="${realIdx}">Send to Images</button>`
        : "";
      const trigHtml = renderTriggerBar(x.triggerWords, sendBtn);
      const descHtml = x.description ? renderDescBlock(x.description, `local:${realIdx}`, "src-desc inv-row-desc") : "";
      return `<div class="inv-row">
        <div class="inv-row-main">
          <div class="grow" style="min-width:0">
            <div class="inv-row-name">${esc(x.name)}</div>
            <div class="inv-row-meta">${esc(metaParts)}</div>
          </div>
          <div class="inv-row-acts">
            <button type="button" data-local-gal="${realIdx}">Gallery</button>
            ${x.subfolder === "checkpoints" ? `<button type="button" data-use-ckpt="${esc(x.relPath)}">Use in Images</button>` : ""}
            ${x.subfolder === "loras" ? `<button type="button" data-use-lora="${realIdx}">Add LoRA</button>` : ""}
            <button type="button" class="quiet danger" data-del-path="${esc(x.path)}" data-del-name="${esc(x.name)}">Delete</button>
          </div>
        </div>
        ${descHtml}
        ${trigHtml}
      </div>`;
    }).join("")}</div>`;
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
    box.innerHTML = `
      <div class="inv-head">
        <span class="grow mono dim" style="font-size:12px">${esc(invData.modelsDir)} · ${list.length} files (${size(invData.totalBytes)})</span>
        ${list.length ? `<input id="inv-q" type="search" class="inv-search" value="${esc(invQuery)}" placeholder="Filter name or trigger word…" aria-label="Filter local ComfyUI models">` : ""}
        <button type="button" class="quiet" id="inv-refresh">Rescan</button>
      </div>
      ${list.length ? `<div class="row" id="inv-chips"></div>` : ""}
      <div id="inv-body"></div>
    `;
    $("inv-q")?.addEventListener("input", e => {
      invQuery = e.target.value;
      renderInventoryList();
    });
    $("inv-refresh")?.addEventListener("click", async () => {
      await helper("/comfy/discover?force=1").catch(() => {});
      await loadInventory();
    });
    renderInventoryList();
  }

  async function searchExt(more = false) {
    if (activeSource === "hf-gguf") return;
    const msg = $("src-msg");
    if (!more) { items = []; nextCursor = ""; opened.clear(); window.SLMultitaskerSafety?.clearSafetyFilter?.(srcSafetyFilter); }
    msg.textContent = `Searching ${activeSource === "civitai" ? "civitai.red" : activeSource === "github" ? "GitHub" : "Hugging Face"}…`;
    const params = new URLSearchParams();
    const src = activeSource === "civitai" ? "civitai" : activeSource === "github" ? "github" : "hf";
    params.set("source", src);
    const q = ($("src-q")?.value || "").trim();
    if (q) params.set("q", q);
    if (src === "civitai") {
      params.set("type", $("src-civ-type")?.value || "All");
      params.set("baseModel", $("src-civ-base")?.value || "All");
      params.set("sort", $("src-civ-sort")?.value || "Most Downloaded");
      params.set("nsfw", $("src-civ-nsfw")?.checked ? "true" : "false");
      if (more && nextCursor) params.set("cursor", nextCursor);
    } else if (src === "hf") {
      params.set("filter", "safetensors");
      params.set("sort", "downloads");
    }
    try {
      const res = await helper("/sources/search?" + params.toString());
      const norm = (res.items || []).map(x => normalizeSourceResult(x, src));
      items = more ? [...items, ...norm] : norm;
      nextCursor = res.next || "";
      const via = res.apiDomain && res.apiDomain !== "civitai.red" ? ` (via ${res.apiDomain} fallback)` : "";
      msg.textContent = items.length ? `${items.length} results${via}` : "No matching models found.";
      $("src-more").hidden = !nextCursor;
      renderResults();
    } catch (err) {
      msg.textContent = "Search failed: " + err.message;
      renderResults();
    }
  }

  const Safety = () => window.SLMultitaskerSafety;
  const srcSafetyFilter = { group: "", subs: new Set() };

  function renderCoverHtml(m) {
    const blurCls = m.nsfw && blurNsfw ? "nsfw-blur" : "";
    const fbSubtitle = m.baseModel || m.type || m.source || "Model";
    const fb = `<div class="src-thumb-fallback" ${m.thumbnail ? "hidden" : ""}><span>${esc(initials(m.title))}</span><small>${esc(fbSubtitle)}</small></div>`;
    const img = m.thumbnail
      ? `<img class="src-thumb ${blurCls}" src="${esc(m.thumbnail)}" alt="${esc(m.title)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false;">`
      : "";
    const nsfwBadge = m.nsfw ? `<span class="src-thumb-nsfw">18+</span>` : "";
    return `<div class="src-thumb-wrap">${img}${fb}${nsfwBadge}</div>`;
  }

  function renderResults() {
    const list = $("src-list");
    if (!list) return;
    const s = Safety();
    const clsList = items.map(m => s ? s.classifyModel({
      name: m.title || m.id,
      author: m.author,
      tags: [...(m.tags || []), ...(m.triggerWords || []), m.type, m.baseModel].filter(Boolean),
      description: m.description,
      nsfw: m.nsfw,
    }) : null);
    const sfBox = $("src-safety-filters");
    if (sfBox && s) {
      sfBox.hidden = !items.length;
      sfBox.innerHTML = items.length ? s.buildFilterBarHTML(clsList, srcSafetyFilter) : "";
    }
    const pairs = items.map((m, i) => ({ m, idx: i, cls: clsList[i] })).filter(({ cls }) => !s || s.matchesSafetyFilter(cls, srcSafetyFilter));
    const msg = $("src-msg");
    if (msg && items.length && s?.hasActiveSafetyFilter?.(srcSafetyFilter)) {
      msg.textContent = `${pairs.length} of ${items.length} results matching filter`;
    }
    list.innerHTML = pairs.map(({ m, idx, cls }) => {
      const key = `${m.source}:${m.id}`;
      const isOpen = opened.has(key);
      const det = details.get(key);
      const subText = s && cls ? s.safetySubsText(cls) : "";
      const statsStr = m.source === "github"
        ? `${compact(m.likes)} stars`
        : `${compact(m.downloads)} downloads · ${compact(m.likes)} likes`;
      const metaParts = [
        m.author,
        m.type,
        m.baseModel,
        statsStr,
        m.updated,
        m.nsfw ? "18+" : "",
        m.gated ? "Login required" : "",
        subText,
      ].filter(Boolean).join(" · ");

      const detTriggers = det ? normalizeTriggerList(det.triggerWords, 10) : [];
      const cardTriggers = m.triggerWords.length ? m.triggerWords : detTriggers;
      const trigHtml = renderTriggerBar(
        cardTriggers,
        `<button type="button" class="quiet src-trig-act" data-send-src="${idx}">Send to Images</button>`
      );
      const cardDesc = m.description || srcDescCache.get(key) || det?.description || "";
      const needLazyDesc = !cardDesc && m.source === "hf" && !srcDescCache.has(key);

      let filesHtml = "";
      if (isOpen) {
        if (!det) {
          filesHtml = `<div class="src-files-drawer"><div class="dim">Loading files &amp; triggers…</div></div>`;
        } else if (!det.files?.length) {
          filesHtml = `<div class="src-files-drawer"><div class="dim">No downloadable model files (.safetensors / .gguf / .ckpt) found in this entry.</div></div>`;
        } else {
          const seenVerTrig = new Set();
          const seenVerDesc = new Set();
          const rows = det.files.map((f, fi) => {
            const fmt = classifyModelFormat(f.name);
            const destOptions = ["strata", ...COMFY_SUBFOLDERS].map(sf => `<option value="${sf}" ${f.subfolder === sf ? "selected" : ""}>${sf === "strata" ? "SL Multitasker models/" : sf + "/"}</option>`).join("");
            let verTrigHtml = "";
            const fTrigs = normalizeTriggerList(f.triggerWords || f.triggers, 10);
            const vKey = `${f.version || ""}:${fTrigs.join(",")}`;
            if (fTrigs.length && !seenVerTrig.has(vKey)) {
              seenVerTrig.add(vKey);
              const joined = fTrigs.join(", ");
              verTrigHtml = `<div class="src-triggers" style="margin:2px 0 4px">
                <span class="src-triggers-lbl">${f.version ? esc(f.version) + " triggers" : "Triggers"}</span>
                ${fTrigs.map(t => `<button type="button" class="src-trig-tok" data-copy-trig="${esc(t)}">${esc(t)}</button>`).join("")}
                <button type="button" class="quiet src-trig-act" data-copy-trig="${esc(joined)}">Copy</button>
                <button type="button" class="quiet src-trig-act" data-send-trig="${esc(joined)}">Send</button>
              </div>`;
            }
            let verDescHtml = "";
            const fDesc = cleanModelDescription(f.description || "", 500);
            const vdKey = `${f.version || ""}:${fDesc}`;
            if (fDesc && fDesc !== cardDesc && !seenVerDesc.has(vdKey)) {
              seenVerDesc.add(vdKey);
              verDescHtml = `<div class="src-ver-desc">${f.version ? `<b>${esc(f.version)}:</b> ` : ""}${esc(fDesc)}</div>`;
            }
            return `${verDescHtml}${verTrigHtml}<div class="row file src-file">
              <span class="grow">${esc(f.name)} ${f.version ? `<span class="dim">(${esc(f.version)})</span>` : ""} <span class="dim">${size(f.size)}</span></span>
              <span class="tag plain" style="--c:${fmt.pickle ? "#fbbf24" : "#2ee59d"}" title="${fmt.pickle ? "Pickle format — only download from creators you trust" : "Safe model format"}">${fmt.label}</span>
              <select class="src-dest" data-dest="${esc(key)}:${fi}" aria-label="Destination folder">${destOptions}</select>
              <button type="button" data-dl-key="${esc(key)}" data-dl-idx="${fi}">Download</button>
            </div>`;
          }).join("");
          filesHtml = `<div class="src-files-drawer">${rows}</div>`;
        }
      }

      const fetchAttrs = needLazyDesc
        ? ` data-fetch-desc="${esc(key)}" data-desc-src="${esc(m.source)}" data-desc-id="${esc(m.id)}"`
        : "";
      return `<article class="card src-card"${fetchAttrs}>
        <div class="src-card-head">
          ${renderCoverHtml(m)}
          <div class="src-card-body">
            <div class="src-title-row">
              <b class="src-title grow">${esc(m.title)}</b>
              ${cls && s?.safetyBadgeHTML ? s.safetyBadgeHTML(cls) : ""}
            </div>
            <div class="src-meta">${esc(metaParts)}</div>
            <div class="src-desc-slot" data-desc-slot="${esc(key)}">${cardDesc ? renderDescBlock(cardDesc, key, "src-desc") : ""}</div>
            ${trigHtml}
            <div class="src-actions">
              <button type="button" data-expand-key="${esc(key)}" data-src="${esc(m.source)}" data-id="${esc(m.id)}">${isOpen ? "Hide files" : "Files"}</button>
              <button type="button" data-gal-idx="${idx}">Gallery</button>
              ${m.url ? `<a class="src-ext-link" href="${esc(m.url)}" target="_blank" rel="noopener">Source</a>` : ""}
            </div>
          </div>
        </div>
        ${filesHtml}
      </article>`;
    }).join("");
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
    nsfw: true,
    blur: true,
    triggers: [],
    sourceUrl: "",
    note: "",
  };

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
        matched.push(normalizeGalleryItem({
          id: `local-${im.filename}`,
          localUrl: viewUrl(im),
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
    return item?.isLocal ? "No prompt recorded for this render." : "No prompt metadata shared by the author.";
  }

  function formatItemStats(item) {
    const parts = [];
    if (item.reactions) parts.push(`♥ ${compact(item.reactions)}`);
    if (item.comments) parts.push(`💬 ${compact(item.comments)}`);
    if (item.width && item.height) parts.push(`${item.width}×${item.height}`);
    return parts.join(" · ");
  }

  function renderGalleryLightbox() {
    const dlg = $("src-gal-lightbox");
    const item = galState.items[galState.selectedIdx];
    if (!dlg || !item) return;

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
    if ($("src-gal-lb-title")) $("src-gal-lb-title").textContent = galState.ctx?.title || "Gallery preview";
    if ($("src-gal-lb-counter")) $("src-gal-lb-counter").textContent = `${galState.selectedIdx + 1} / ${galState.items.length}`;
    if ($("src-gal-lb-dims")) $("src-gal-lb-dims").textContent = item.width && item.height ? `${item.width}×${item.height}` : "";
    if ($("src-gal-lb-credit")) $("src-gal-lb-credit").textContent = item.author ? `Author: ${item.author}` : (item.isLocal ? "Your Studio render" : "Community render");
    if ($("src-gal-lb-stats")) $("src-gal-lb-stats").textContent = formatItemStats(item);

    const rows = buildParamsRows(item);
    if ($("src-gal-lb-params")) {
      $("src-gal-lb-params").hidden = !rows.length;
      $("src-gal-lb-params").innerHTML = rows.map(([k, v]) => `<div><span>${esc(k)}</span><br><b>${esc(v)}</b></div>`).join("");
    }
    const trigs = item.triggers?.length ? item.triggers : galState.triggers;
    if ($("src-gal-lb-trigs")) {
      if (trigs.length) {
        $("src-gal-lb-trigs").hidden = false;
        $("src-gal-lb-trigs").innerHTML = `<span class="src-triggers-lbl">Triggers</span>` +
          trigs.slice(0, 8).map(t => `<button type="button" class="src-trig-tok" data-copy-trig="${esc(t)}">${esc(t)}</button>`).join("");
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
    const extA = $("src-gal-lb-ext");
    if (extA) {
      const href = item.postUrl || galState.sourceUrl || "";
      extA.hidden = !href || item.isLocal;
      if (href) extA.href = href;
    }
    const multi = galState.items.length > 1;
    if ($("src-gal-lb-prev")) $("src-gal-lb-prev").hidden = !multi;
    if ($("src-gal-lb-next")) $("src-gal-lb-next").hidden = !multi;
  }

  function openGalleryLightbox(idx) {
    if (!galState.items.length) return;
    const safeIdx = ((idx % galState.items.length) + galState.items.length) % galState.items.length;
    galState.selectedIdx = safeIdx;
    renderGalleryGrid();
    renderGalleryLightbox();
    const dlg = $("src-gal-lightbox");
    if (dlg && !dlg.open) dlg.showModal();
  }

  function stepGalleryLightbox(delta) {
    if (!galState.items.length) return;
    galState.selectedIdx = (galState.selectedIdx + delta + galState.items.length) % galState.items.length;
    renderGalleryGrid();
    renderGalleryLightbox();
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
    if (prev) {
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
    const trigBox = $("src-gal-trig-ins");
    const trigs = item.triggers?.length ? item.triggers : galState.triggers;
    if (trigBox) {
      if (trigs.length) {
        trigBox.hidden = false;
        trigBox.innerHTML = `<span class="src-triggers-lbl">Triggers</span>` +
          trigs.slice(0, 8).map(t => `<button type="button" class="src-trig-tok" data-copy-trig="${esc(t)}">${esc(t)}</button>`).join("");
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
  }

  function renderGalleryGrid() {
    const grid = $("src-gal-grid");
    const localSec = $("src-gal-local-sec");
    const localGrid = $("src-gal-local-grid");
    if (!grid) return;

    const remoteItems = galState.items.filter(x => !x.isLocal);
    const localItems = galState.items.filter(x => x.isLocal);

    const tileHtml = (item, globalIdx) => {
      const blurCls = item.nsfw && galState.blur ? "nsfw-blur" : "";
      const sel = globalIdx === galState.selectedIdx ? "true" : "false";
      const hasPrompt = Boolean(item.prompt);
      const stat = item.isLocal ? "Local" : (item.reactions ? `♥ ${compact(item.reactions)}` : (item.mediaType === "video" ? "Video" : ""));
      return `<div class="gal-tile-wrap">
        <button type="button" class="gal-tile" data-gal-pick="${globalIdx}" aria-selected="${sel}" title="Click to inspect · Double-click to zoom">
          <img src="${esc(item.thumb)}" alt="" loading="lazy" class="${blurCls}" referrerpolicy="no-referrer" onerror="this.style.opacity='0.2';">
          <div class="gal-tile-meta"><span>${esc(stat)}</span>${hasPrompt ? `<span class="gal-tile-p" title="Includes author prompt & parameters">P</span>` : ""}</div>
        </button>
        <button type="button" class="gal-tile-zoom" data-gal-zoom="${globalIdx}" aria-label="Zoom image and view author prompt" title="Zoom & view prompt">Zoom</button>
      </div>`;
    };

    if (!remoteItems.length && !galState.loading) {
      const msg = galState.note || (galState.ctx?.source === "local"
        ? "No Civitai community images matched this local file's hash or filename."
        : galState.ctx?.source === "github"
          ? "No preview images found in this GitHub repository."
          : "No community gallery images found for this model and filter.");
      grid.innerHTML = `<div class="sl-empty" style="grid-column:1 / -1"><strong>No community images found</strong><p>${esc(msg)}</p></div>`;
    } else if (!remoteItems.length && galState.loading) {
      grid.innerHTML = `<div class="dim" style="grid-column:1 / -1;padding:24px;text-align:center">Loading community renders…</div>`;
    } else {
      grid.innerHTML = galState.items.map((item, idx) => item.isLocal ? "" : tileHtml(item, idx)).join("");
    }

    if (localSec && localGrid) {
      localSec.hidden = !localItems.length;
      localGrid.innerHTML = galState.items.map((item, idx) => item.isLocal ? tileHtml(item, idx) : "").join("");
    }
    if ($("src-gal-more")) $("src-gal-more").hidden = !galState.nextCursor;
    renderGalleryInspector();
  }

  async function fetchGalleryFeed(more = false) {
    const ctx = galState.ctx;
    if (!ctx) return;
    galState.loading = true;
    const statusEl = $("src-gal-status");
    if (statusEl) statusEl.textContent = more ? "Loading more…" : "Fetching gallery…";
    if (!more) {
      galState.nextCursor = "";
      galState.note = "";
      galState.items = matchingLocalRenders(ctx);
      galState.selectedIdx = galState.items.length ? 0 : -1;
      renderGalleryGrid();
    }

    const params = new URLSearchParams();
    params.set("source", ctx.source);
    if (ctx.id) params.set("id", ctx.id);
    if (ctx.versionId) params.set("versionId", ctx.versionId);
    if (ctx.title) params.set("q", ctx.title);
    if (ctx.category) params.set("category", ctx.category);
    if (ctx.filename) params.set("name", ctx.relPath || ctx.filename);
    params.set("sort", galState.sort);
    params.set("period", galState.period);
    params.set("nsfw", galState.nsfw ? "true" : "false");
    params.set("limit", "24");
    if (more && galState.nextCursor) params.set("cursor", galState.nextCursor);

    try {
      const res = await helper("/sources/gallery?" + params.toString());
      const incoming = (res.items || []).map(normalizeGalleryItem).filter(x => x.url);
      if (res.note) galState.note = String(res.note);
      const incTrigs = res.triggerWords || res.triggers;
      if (Array.isArray(incTrigs) && incTrigs.length) {
        galState.triggers = normalizeTriggerList([...galState.triggers, ...incTrigs], 16);
      }
      const extUrl = res.sourceUrl || res.modelMeta?.civitaiUrl;
      if (extUrl) galState.sourceUrl = extUrl;

      // Enrich local inventory cache immediately when Civitai hash match finds metadata/triggers
      if (ctx.source === "local" && typeof ctx.localIdx === "number" && invData?.items?.[ctx.localIdx]) {
        const localEntry = invData.items[ctx.localIdx];
        let changed = false;
        if (galState.triggers.length && !localEntry.triggerWords?.length) {
          localEntry.triggerWords = galState.triggers;
          changed = true;
        }
      if (res.civitaiModelId && !localEntry.civitaiModelId) {
        localEntry.civitaiModelId = String(res.civitaiModelId);
        changed = true;
      }
      if (res.modelMeta?.description && !localEntry.description) {
        localEntry.description = String(res.modelMeta.description);
        changed = true;
      }
      if (res.modelMeta?.description && !galState.description) {
        galState.description = cleanModelDescription(res.modelMeta.description, 1200);
        if ($("src-gal-desc")) {
          $("src-gal-desc").hidden = !galState.description;
          $("src-gal-desc").textContent = galState.description;
        }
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

    const sendTrigsBtn = $("src-gal-send-trigs");
    if (sendTrigsBtn) sendTrigsBtn.hidden = !galState.triggers.length;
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
    if (statusEl) statusEl.textContent = err.message || "Gallery lookup failed";
  } finally {
    galState.loading = false;
    renderGalleryGrid();
  }
}

  function openModelGallery(ctx = {}) {
    const dlg = $("src-gallery-box");
    if (!dlg) return;
    galState.ctx = ctx;
    galState.triggers = normalizeTriggerList(ctx.triggerWords, 16);
    galState.sourceUrl = ctx.url || "";
    galState.note = "";
    galState.description = cleanModelDescription(ctx.description || "", 1200);
    galState.sort = $("src-gal-sort")?.value || "Most Reactions";
    galState.period = $("src-gal-period")?.value || "AllTime";
    galState.nsfw = $("src-gal-nsfw") ? $("src-gal-nsfw").checked : ($("src-civ-nsfw")?.checked ?? true);
    galState.blur = $("src-gal-blur") ? $("src-gal-blur").checked : blurNsfw;

    if ($("src-gal-nsfw")) $("src-gal-nsfw").checked = galState.nsfw;
    if ($("src-gal-blur")) $("src-gal-blur").checked = galState.blur;
    if ($("src-gal-title")) $("src-gal-title").textContent = `${ctx.title || ctx.filename || ctx.id || "Model"} · Gallery`;
    const subParts = [ctx.author, ctx.baseModel, ctx.category || ctx.source].filter(Boolean);
    if ($("src-gal-sub")) $("src-gal-sub").textContent = subParts.join(" · ");
    if ($("src-gal-desc")) {
      $("src-gal-desc").hidden = !galState.description;
      $("src-gal-desc").textContent = galState.description;
    }
    if ($("src-gal-send-trigs")) $("src-gal-send-trigs").hidden = !galState.triggers.length;
    if ($("src-gal-ext")) {
      $("src-gal-ext").hidden = !galState.sourceUrl;
      if (galState.sourceUrl) $("src-gal-ext").href = galState.sourceUrl;
    }

    const barCivitaiOnly = ctx.source === "civitai" || ctx.source === "local";
    if ($("src-gal-sort")) $("src-gal-sort").hidden = !barCivitaiOnly;
    if ($("src-gal-period")) $("src-gal-period").hidden = !barCivitaiOnly;

    if (!dlg.open) dlg.showModal();
    if (!galState.description && (ctx.source === "hf" || ctx.source === "github" || ctx.source === "civitai") && ctx.id) {
      helper(`/sources/description?source=${encodeURIComponent(ctx.source)}&id=${encodeURIComponent(ctx.id)}`)
        .then(res => {
          const d = cleanModelDescription(res?.description || "", 1200);
          if (d && galState.ctx === ctx && $("src-gal-desc")) {
            galState.description = d;
            $("src-gal-desc").hidden = false;
            $("src-gal-desc").textContent = d;
          }
        }).catch(() => {});
    }
    fetchGalleryFeed(false);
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
    $("src-tabs").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      activeSource = b.dataset.src;
      Safety()?.clearSafetyFilter?.(srcSafetyFilter);
      syncSourcePanels();
      if (activeSource !== "hf-gguf") searchExt(false);
    };
    $("src-form")?.addEventListener("submit", e => { e.preventDefault(); searchExt(false); });
    $("src-more")?.addEventListener("click", () => searchExt(true));
    $("src-civ-type")?.addEventListener("change", () => searchExt(false));
    $("src-civ-base")?.addEventListener("change", () => searchExt(false));
    $("src-civ-sort")?.addEventListener("change", () => searchExt(false));
    $("src-civ-nsfw")?.addEventListener("change", () => searchExt(false));
    const blurBtn = $("src-blur-toggle");
    if (blurBtn) {
      blurBtn.checked = blurNsfw;
      blurBtn.onchange = () => {
        blurNsfw = blurBtn.checked;
        try { localStorage.setItem("sl_multitasker_blur_nsfw", blurNsfw ? "1" : "0"); } catch {}
        renderResults();
      };
    }

    // Online showcase cards click handler
    $("src-list")?.addEventListener("click", async e => {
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
        const trigs = m.triggerWords?.length ? m.triggerWords : (det?.triggerWords || []);
        window.SLMultitaskerComfy?.sendToImages?.({ appendTriggers: trigs });
        return;
      }
      if (d.galIdx != null) {
        const m = items[+d.galIdx];
        if (!m) return;
        const k = `${m.source}:${m.id}`;
        const det = details.get(k);
        openModelGallery({
          source: m.source,
          id: m.id,
          versionId: m.versionId || "",
          title: m.title,
          author: m.author,
          baseModel: m.baseModel,
          url: m.url,
          description: m.description || srcDescCache.get(k) || det?.description || "",
          triggerWords: m.triggerWords?.length ? m.triggerWords : (det?.triggerWords || []),
        });
        return;
      }
      if (d.expandKey) {
        const k = d.expandKey;
        if (opened.has(k)) { opened.delete(k); renderResults(); return; }
        opened.add(k); renderResults();
        if (!details.has(k)) {
          try {
            const det = await helper(`/sources/detail?source=${encodeURIComponent(d.src)}&id=${encodeURIComponent(d.id)}`);
            details.set(k, det);
            const itemMatch = items.find(it => `${it.source}:${it.id}` === k);
            if (itemMatch) {
              if (Array.isArray(det.triggerWords) && det.triggerWords.length && !itemMatch.triggerWords.length) {
                itemMatch.triggerWords = normalizeTriggerList(det.triggerWords, 14);
              }
              if (det.description && !itemMatch.description) {
                itemMatch.description = cleanModelDescription(det.description, 1200);
              }
            }
          } catch (err) {
            details.set(k, { files: [] });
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
          await helper("/download/ext", {
            source: det.source,
            url: f.url,
            filename: f.name,
            subfolder,
            size: f.size || 0,
            sha: f.sha || "",
            repo: det.id || "",
          });
          toast(`Downloading ${f.name} → ${subfolder}/`);
          window.SLMultitaskerModels?.pollDownloads?.();
        } catch (err) {
          toast("Download failed: " + err.message);
          b.disabled = false; b.textContent = "Download";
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
      if (d.inv) { invFilter = d.inv; renderInventoryList(); return; }
      if (d.useCkpt) { window.SLMultitaskerComfy?.useCheckpoint?.(d.useCkpt); return; }
      if (d.useLora != null) {
        const x = invData?.items?.[+d.useLora];
        if (x) window.SLMultitaskerComfy?.sendToImages?.({ addLora: x.relPath, appendTriggers: x.triggerWords });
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
          title: x.name,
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
      if (d.delPath) {
        if (!confirm(`Permanently delete "${d.delName}" from your ComfyUI folder?`)) return;
        try {
          await helper("/comfy/models/delete", { path: d.delPath });
          toast("Model deleted");
          await loadInventory();
          window.SLMultitaskerComfy?.refreshDiscovery?.(true);
        } catch (err) { toast(err.message); }
      }
    });

    // User Gallery Modal wiring
    $("src-gal-close")?.addEventListener("click", () => $("src-gallery-box")?.close());
    $("src-gal-sort")?.addEventListener("change", e => { galState.sort = e.target.value; fetchGalleryFeed(false); });
    $("src-gal-period")?.addEventListener("change", e => { galState.period = e.target.value; fetchGalleryFeed(false); });
    $("src-gal-nsfw")?.addEventListener("change", e => { galState.nsfw = e.target.checked; fetchGalleryFeed(false); });
    $("src-gal-blur")?.addEventListener("change", e => { galState.blur = e.target.checked; renderGalleryGrid(); });
    $("src-gal-more")?.addEventListener("click", () => fetchGalleryFeed(true));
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
  }

  window.addEventListener("sl-view", e => {
    if (e.detail === "models") { loadInventory(); loadConfig(); }
  });
  window.addEventListener("sl-downloads-done", e => {
    if ((e.detail || []).some(j => j.subfolder && j.subfolder !== "strata")) loadInventory();
  });

  window.SLMultitaskerSources = {
    loadInventory,
    loadConfig,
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
      if ($("src-q") && q) $("src-q").value = q;
      window.SLMultitaskerModels?.show?.("models");
      setTimeout(() => {
        $("src-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
        if (src !== "hf-gguf") searchExt(false);
      }, 90);
    },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
