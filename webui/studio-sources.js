// SL Multitasker: Installed ComfyUI model inventory + multi-source searcher/downloader (Hugging Face, civitai.red, GitHub).
(() => {
  // ---------- pure testable helpers ----------
  const PICKLE_EXTS = new Set([".ckpt", ".pt", ".pth", ".bin"]);
  const MODEL_EXTS = new Set([".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".sft"]);
  const COMFY_SUBFOLDERS = [
    "checkpoints", "loras", "vae", "controlnet",
    "upscale_models", "text_encoders", "clip",
    "embeddings", "diffusion_models", "unet",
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
    if (fn.endsWith(".gguf") && !/flux|sdxl|sd1|pony|illustrious|unet/.test(fn)) return "strata";
    if (/^(lora|locon|dora|lycoris)$/.test(mt) || /lora/.test(fn)) return "loras";
    if (mt === "vae" || /\bvae\b/.test(fn)) return "vae";
    if (/controlnet|t2i-adapter/.test(mt) || /controlnet/.test(fn)) return "controlnet";
    if (/upscaler|esrgan/.test(mt) || /upscale|esrgan/.test(fn)) return "upscale_models";
    if (/textualinversion|embedding/.test(mt) || /embed/.test(fn)) return "embeddings";
    if (/text_encoder|clip/.test(mt) || /t5xxl|clip_/.test(fn)) return "text_encoders";
    if (/diffusion_model|unet/.test(mt) || /unet/.test(fn)) return "diffusion_models";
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

  function normalizeSourceResult(raw = {}, source = "hf") {
    return {
      id: String(raw.id || ""),
      source: raw.source || source,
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
      description: String(raw.description || ""),
      triggerWords: Array.isArray(raw.triggerWords) ? raw.triggerWords.slice(0, 12) : [],
      tags: Array.isArray(raw.tags) ? raw.tags.map(t => String(t || "")) : (Array.isArray(raw.topics) ? raw.topics.map(t => String(t || "")) : []),
      subfolder: String(raw.subfolder || "checkpoints"),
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
      normalizeSourceResult,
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

  let activeSource = "hf-gguf"; // "hf-gguf" | "hf-image" | "civitai" | "github"
  let items = [], nextCursor = "", details = new Map(), opened = new Set(), blurNsfw = true;
  let invFilter = "all", invData = null;

  try { blurNsfw = localStorage.getItem("sl_multitasker_blur_nsfw") !== "0"; } catch {}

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
    const counts = {};
    list.forEach(x => { counts[x.subfolder] = (counts[x.subfolder] || 0) + 1; });
    const chips = [`<button type="button" class="chip" data-inv="all" aria-pressed="${invFilter === "all"}">All ${list.length}</button>`]
      .concat(Object.keys(counts).sort().map(k => `<button type="button" class="chip" data-inv="${esc(k)}" aria-pressed="${invFilter === k}">${esc(k)} ${counts[k]}</button>`))
      .join("");
    const shown = invFilter === "all" ? list : list.filter(x => x.subfolder === invFilter);
    box.innerHTML = `
      <div class="row dim">
        <span class="grow mono">${esc(invData.modelsDir)} · ${list.length} files (${size(invData.totalBytes)})</span>
        <button type="button" class="quiet" id="inv-refresh">Rescan</button>
      </div>
      ${list.length ? `<div class="row" id="inv-chips">${chips}</div>` : ""}
      ${shown.length ? `<div class="inv-list">${shown.slice(0, 120).map(x => {
        const fmt = classifyModelFormat(x.name);
        return `<div class="row file">
          <span class="grow">${esc(x.name)} <span class="dim">${esc(x.subfolder)}${x.isExtra ? " · extra" : ""} · ${size(x.size)}</span></span>
          <span class="tag plain" style="--c:${fmt.pickle ? "#fbbf24" : "#2ee59d"}" title="${fmt.pickle ? "Legacy pickle format — only use files from trusted sources" : "Safe model format"}">${fmt.label}</span>
          ${x.subfolder === "checkpoints" ? `<button type="button" class="quiet" data-use-ckpt="${esc(x.relPath)}">Use in Images</button>` : ""}
          <button type="button" class="quiet" data-del-path="${esc(x.path)}" data-del-name="${esc(x.name)}">Delete</button>
        </div>`;
      }).join("")}</div>` : `<div class="dim">No ComfyUI model files found in this folder yet.</div>`}
    `;
    $("inv-refresh")?.addEventListener("click", async () => {
      await helper("/comfy/discover?force=1").catch(() => {});
      await loadInventory();
    });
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
    const pairs = items.map((m, i) => ({ m, cls: clsList[i] })).filter(({ cls }) => !s || s.matchesSafetyFilter(cls, srcSafetyFilter));
    const msg = $("src-msg");
    if (msg && items.length && s?.hasActiveSafetyFilter?.(srcSafetyFilter)) {
      msg.textContent = `${pairs.length} of ${items.length} results matching filter`;
    }
    list.innerHTML = pairs.map(({ m, cls }) => {
      const key = `${m.source}:${m.id}`;
      const isOpen = opened.has(key);
      const det = details.get(key);
      const blurCls = m.nsfw && blurNsfw ? "nsfw-blur" : "";
      const thumb = m.thumbnail
        ? `<img class="src-thumb ${blurCls}" src="${esc(m.thumbnail)}" alt="${esc(m.title)}" loading="lazy">`
        : "";
      const subText = s && cls ? s.safetySubsText(cls) : "";
      const badges = [
        cls && s?.safetyBadgeHTML?.(cls),
        m.type && `<span class="tag plain" style="--c:#94a3b8">${esc(m.type)}</span>`,
        m.baseModel && `<span class="tag plain" style="--c:#38bdf8">${esc(m.baseModel)}</span>`,
        m.nsfw && `<span class="tag plain" style="--c:#f472b6">18+</span>`,
        m.gated && `<span class="tag plain" style="--c:#fb923c">LOGIN</span>`,
      ].filter(Boolean).join("");
      const triggers = m.triggerWords.length
        ? `<div class="row src-triggers"><span class="dim">Triggers:</span>${m.triggerWords.slice(0, 6).map(t => `<span class="mono">${esc(t)}</span>`).join("")}<button type="button" class="quiet" data-copy-trig="${esc(m.triggerWords.join(", "))}">Copy</button></div>`
        : "";
      const filesHtml = isOpen ? (det ? (det.files?.length ? det.files.map((f, fi) => {
        const fmt = classifyModelFormat(f.name);
        const destOptions = ["strata", ...COMFY_SUBFOLDERS].map(sf => `<option value="${sf}" ${f.subfolder === sf ? "selected" : ""}>${sf === "strata" ? "SL Multitasker models/" : sf + "/"}</option>`).join("");
        return `<div class="row file src-file">
          <span class="grow">${esc(f.name)} ${f.version ? `<span class="dim">(${esc(f.version)})</span>` : ""} <span class="dim">${size(f.size)}</span></span>
          <span class="tag plain" style="--c:${fmt.pickle ? "#fbbf24" : "#2ee59d"}" title="${fmt.pickle ? "Pickle format — only download from creators you trust" : "Safe model format"}">${fmt.label}</span>
          <select class="src-dest" data-dest="${esc(key)}:${fi}" aria-label="Destination folder">${destOptions}</select>
          <button type="button" data-dl-key="${esc(key)}" data-dl-idx="${fi}">Download</button>
        </div>`;
      }).join("") : `<div class="dim">No downloadable model files (.safetensors / .gguf / .ckpt) found in this entry.</div>`) : `<div class="dim">Loading files…</div>`) : "";
      return `<article class="card src-card">
        <div class="src-card-head">
          ${thumb}
          <div class="grow">
            <div class="row"><b class="grow">${esc(m.title)}</b>${badges}</div>
            <div class="dim">${esc(m.author)} · ${m.source === "github" ? `${compact(m.likes)} stars` : `${compact(m.downloads)} downloads · ${compact(m.likes)} likes`} · ${esc(m.updated)}${subText ? ` · <span class="safety-subs">${esc(subText)}</span>` : ""}</div>
            ${m.description ? `<div class="dim src-desc">${esc(m.description)}</div>` : ""}
            ${triggers}
            <div class="row" style="margin-top:6px">
              <button type="button" data-expand-key="${esc(key)}" data-src="${esc(m.source)}" data-id="${esc(m.id)}">${isOpen ? "Hide files" : "Show files"}</button>
              ${m.url ? `<a class="dim" href="${esc(m.url)}" target="_blank" rel="noopener">Open source</a>` : ""}
            </div>
          </div>
        </div>
        ${filesHtml}
      </article>`;
    }).join("");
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
    $("src-list")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      const d = b.dataset;
      if (d.copyTrig) return navigator.clipboard?.writeText(d.copyTrig).then(() => toast("Trigger words copied"));
      if (d.expandKey) {
        const k = d.expandKey;
        if (opened.has(k)) { opened.delete(k); renderResults(); return; }
        opened.add(k); renderResults();
        if (!details.has(k)) {
          try {
            const det = await helper(`/sources/detail?source=${encodeURIComponent(d.src)}&id=${encodeURIComponent(d.id)}`);
            details.set(k, det);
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
    $("m-comfy-local")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.inv) { invFilter = b.dataset.inv; loadInventory(); return; }
      if (b.dataset.useCkpt) { window.SLMultitaskerComfy?.useCheckpoint?.(b.dataset.useCkpt); return; }
      if (b.dataset.delPath) {
        if (!confirm(`Permanently delete "${b.dataset.delName}" from your ComfyUI folder?`)) return;
        try {
          await helper("/comfy/models/delete", { path: b.dataset.delPath });
          toast("Model deleted");
          await loadInventory();
          window.SLMultitaskerComfy?.refreshDiscovery?.(true);
        } catch (err) { toast(err.message); }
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
    focusComfy: () => {
      activeSource = "civitai";
      syncSourcePanels();
      searchExt(false);
    },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
