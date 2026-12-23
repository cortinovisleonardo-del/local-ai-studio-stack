// STRATA: ComfyUI integration — auto-discovery status, Images tab, Simple & Workflow JSON modes, Gallery, and inline chat generation.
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
      "4": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: checkpoint },
      },
      "5": {
        class_type: "EmptyLatentImage",
        inputs: { width, height, batch_size: 1 },
      },
      "6": {
        class_type: "CLIPTextEncode",
        inputs: { text: positive, clip: ["4", 1] },
      },
      "7": {
        class_type: "CLIPTextEncode",
        inputs: { text: negative, clip: ["4", 1] },
      },
      "8": {
        class_type: "VAEDecode",
        inputs: { samples: ["3", 0], vae: ["4", 2] },
      },
      "9": {
        class_type: "SaveImage",
        inputs: { filename_prefix: prefix, images: ["8", 0] },
      },
    };
  }

  function applyWorkflowPlaceholders(jsonStr, params = {}) {
    let parsed;
    try {
      parsed = JSON.parse(String(jsonStr || ""));
    } catch (e) {
      throw new Error("Invalid workflow JSON: " + e.message);
    }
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
    // Prefer *action/visual description* snippets if present (common in roleplay)
    const actions = [...clean.matchAll(/\*([^*]{6,180})\*/g)].map(m => m[1].trim());
    const joined = actions.length ? actions.slice(0, 3).join(", ") : clean;
    if (joined.length <= maxLen) return joined;
    return joined.slice(0, maxLen).replace(/\s+\S*$/, "").trim();
  }

  function formatComfyStatus(disc, st) {
    if (st?.reachable) {
      const gb = b => b ? (b / 2 ** 30).toFixed(1) + " GB" : "";
      const vram = st.vramFree ? ` · ${gb(st.vramFree)} VRAM free` : "";
      const q = (st.queueRunning || st.queuePending) ? ` · ${st.queueRunning} running, ${st.queuePending} queued` : "";
      return { state: "online", label: `Connected · 127.0.0.1:${st.port || disc?.port || 8188}${vram}${q}` };
    }
    if (disc?.installed && disc.selected) {
      const v = disc.selected.variant ? ` (${disc.selected.variant})` : "";
      return { state: "sleeping", label: `Found ComfyUI${v} at ${disc.selected.installDir} · Not running` };
    }
    return { state: "missing", label: "ComfyUI not found yet on this PC" };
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
    };
  }
  if (typeof document === "undefined") return;

  // ---------- browser UI ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const SETTINGS_KEY = "strata_comfy_settings";
  const PRESETS_KEY = "strata_comfy_presets";
  const GALLERY_KEY = "strata_comfy_gallery";
  const DEFAULT_SETTINGS = {
    mode: "simple",
    prompt: "",
    negative: "low quality, blurry, watermark, distorted, bad anatomy",
    checkpoint: "",
    width: 1024,
    height: 1024,
    steps: 24,
    cfg: 7,
    sampler: "euler",
    scheduler: "normal",
    seed: "",
    unloadLlmFirst: false,
    autoStartComfy: false,
    activePresetId: "",
  };

  let settings = { ...DEFAULT_SETTINGS };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch {}
  let presets = [];
  try { presets = JSON.parse(localStorage.getItem(PRESETS_KEY) || "[]"); if (!Array.isArray(presets)) presets = []; } catch { presets = []; }
  let gallery = [];
  try { gallery = JSON.parse(localStorage.getItem(GALLERY_KEY) || "[]"); if (!Array.isArray(gallery)) gallery = []; } catch { gallery = []; }

  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {} };
  const savePresets = () => { try { localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)); } catch {} };
  const saveGallery = () => { try { localStorage.setItem(GALLERY_KEY, JSON.stringify(gallery.slice(0, 60))); } catch {} };

  const helperBase = () => window.StrataModels?.HELPER || "http://127.0.0.1:8081";
  const helper = (p, body) => window.StrataModels ? window.StrataModels.helper(p, body) : Promise.reject(new Error("Models helper not ready"));
  const toast = msg => window.Strata?.toast?.(msg);
  const viewUrl = im => `${helperBase()}/comfy/view?filename=${encodeURIComponent(im.filename)}&subfolder=${encodeURIComponent(im.subfolder || "")}&type=${encodeURIComponent(im.type || "output")}`;

  let lastDisc = null, lastStatus = null, generatingJob = false, activePromptId = "", timerTick = 0, jobStart = 0;

  async function refreshDiscovery(force = false) {
    try {
      lastDisc = await helper(`/comfy/discover${force ? "?force=1" : ""}`);
      if (typeof lastDisc.autoStartComfy === "boolean") {
        settings.autoStartComfy = lastDisc.autoStartComfy;
        saveSettings();
      }
    } catch {
      lastDisc = null;
    }
    try {
      lastStatus = await helper("/comfy/status");
    } catch {
      lastStatus = null;
    }
    renderStatusBar();
    populateSelectors();
    window.dispatchEvent(new CustomEvent("strata-comfy-state", { detail: { disc: lastDisc, status: lastStatus } }));
    return { disc: lastDisc, status: lastStatus };
  }

  function renderStatusBar() {
    const bar = $("cm-status-bar");
    if (!bar) return;
    const info = formatComfyStatus(lastDisc, lastStatus);
    const dotColor = info.state === "online" ? "#2ee59d" : info.state === "sleeping" ? "#fbbf24" : "#f87171";
    const installs = lastDisc?.installs || [];
    const installPicker = installs.length > 1
      ? `<select id="cm-install-pick" aria-label="Select ComfyUI installation">${installs.map(x => `<option value="${esc(x.installDir)}" ${lastDisc?.selected?.installDir === x.installDir ? "selected" : ""}>${esc(x.variant)} · ${esc(x.installDir)}</option>`).join("")}</select>`
      : "";
    const unsupported = lastDisc?.unsupported || lastStatus?.unsupported;
    bar.innerHTML = `
      <div class="cm-status-line">
        <span style="color:${dotColor}">●</span>
        <span class="grow">${esc(unsupported ? "ComfyUI scanning & generation require the local SL Multitasker helper (studio.py)." : info.label)}</span>
        ${installPicker}
        ${info.state === "online" ? `<button type="button" id="cm-free" title="Unload ComfyUI models and free GPU memory">Free VRAM</button>` : ""}
        ${info.state === "online" && lastStatus?.startedByStrata ? `<button type="button" id="cm-stop-srv" class="quiet">Stop ComfyUI</button>` : ""}
        ${info.state === "sleeping" ? `<button type="button" id="cm-start-srv" class="main-btn">Start ComfyUI</button>` : ""}
        <button type="button" id="cm-rescan" class="quiet" title="Scan PC for ComfyUI installs and models">Rescan PC</button>
        <button type="button" id="cm-find-models" class="quiet">Find Models</button>
      </div>
      ${info.state === "missing" && !unsupported ? `<div class="cm-offline-note">Install ComfyUI (Portable, Desktop, Stability Matrix, or Pinokio), or set the folder manually in <b>Models → Sources &amp; Folders</b>, then click <b>Rescan PC</b>.</div>` : ""}
    `;
    $("cm-rescan")?.addEventListener("click", async () => {
      toast("Scanning PC for ComfyUI…");
      await refreshDiscovery(true);
      toast(lastDisc?.installed ? `Found ComfyUI at ${lastDisc.selected.installDir}` : "ComfyUI not found");
    });
    $("cm-find-models")?.addEventListener("click", () => {
      window.StrataModels?.show("models");
      setTimeout(() => window.StrataSources?.focusComfy?.(), 80);
    });
    $("cm-free")?.addEventListener("click", async () => {
      try { await helper("/comfy/free", {}); toast("ComfyUI VRAM freed"); refreshDiscovery(false); }
      catch (err) { toast("Could not free VRAM: " + err.message); }
    });
    $("cm-start-srv")?.addEventListener("click", async e => {
      e.target.disabled = true; e.target.textContent = "Starting…";
      try {
        const res = await helper("/comfy/start", { waitSecs: 25 });
        toast(res.started || res.alreadyRunning ? "ComfyUI is ready" : "ComfyUI is starting…");
        await refreshDiscovery(false);
      } catch (err) {
        toast("Start failed: " + err.message);
      } finally {
        renderStatusBar();
      }
    });
    $("cm-stop-srv")?.addEventListener("click", async () => {
      try { await helper("/comfy/stop", {}); toast("ComfyUI stopped"); await refreshDiscovery(false); }
      catch (err) { toast("Could not stop ComfyUI: " + err.message); }
    });
    $("cm-install-pick")?.addEventListener("change", async e => {
      try {
        await helper("/sources/config", { comfyInstallDir: e.target.value });
        await refreshDiscovery(true);
      } catch (err) { toast(err.message); }
    });
  }

  function populateSelectors() {
    const ck = $("cm-ckpt"), smp = $("cm-sampler"), sch = $("cm-scheduler");
    if (!ck || !smp || !sch) return;
    const cks = lastStatus?.checkpoints || [];
    ck.innerHTML = cks.length
      ? cks.map(x => `<option value="${esc(x)}" ${settings.checkpoint === x ? "selected" : ""}>${esc(x)}</option>`).join("")
      : `<option value="">${lastStatus?.reachable ? "No checkpoints found" : "Start ComfyUI to load checkpoints"}</option>`;
    if (cks.length && (!settings.checkpoint || !cks.includes(settings.checkpoint))) {
      settings.checkpoint = cks[0];
      ck.value = cks[0];
      saveSettings();
    }
    const smps = lastStatus?.samplers?.length ? lastStatus.samplers : ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_sde", "ddim", "uni_pc"];
    smp.innerHTML = smps.map(x => `<option value="${esc(x)}" ${settings.sampler === x ? "selected" : ""}>${esc(x)}</option>`).join("");
    const schs = lastStatus?.schedulers?.length ? lastStatus.schedulers : ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform"];
    sch.innerHTML = schs.map(x => `<option value="${esc(x)}" ${settings.scheduler === x ? "selected" : ""}>${esc(x)}</option>`).join("");
  }

  function syncForm() {
    if (!$("cm-prompt")) return;
    $("cm-prompt").value = settings.prompt || "";
    $("cm-negative").value = settings.negative || "";
    $("cm-width").value = settings.width || 1024;
    $("cm-height").value = settings.height || 1024;
    $("cm-steps").value = settings.steps || 24;
    $("cm-cfg").value = settings.cfg || 7;
    $("cm-seed").value = settings.seed ?? "";
    $("cm-unload-llm").checked = Boolean(settings.unloadLlmFirst);
    $("cm-autostart").checked = Boolean(settings.autoStartComfy);
    document.querySelectorAll("#cm-mode button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === settings.mode)));
    $("cm-simple-fields").hidden = settings.mode !== "simple";
    $("cm-json-fields").hidden = settings.mode !== "json";
    renderPresets();
    renderGallery();
  }

  function renderPresets() {
    const sel = $("cm-preset-select");
    if (!sel) return;
    sel.innerHTML = `<option value="">Custom workflow…</option>` +
      presets.map(p => `<option value="${esc(p.id)}" ${settings.activePresetId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  }

  function renderGallery() {
    const grid = $("cm-gallery");
    if (!grid) return;
    grid.innerHTML = gallery.length
      ? gallery.map((im, idx) => `
        <figure class="cm-card" data-idx="${idx}">
          <img src="${esc(viewUrl(im))}" alt="${esc(im.prompt || "Generated image")}" loading="lazy" data-zoom="${idx}">
          <figcaption>
            <div class="cm-cap">${esc((im.prompt || "").slice(0, 90) || im.filename)}</div>
            <div class="cm-meta">${im.width || "?"}×${im.height || "?"} · seed ${esc(im.seed ?? "–")}</div>
            <div class="row">
              <button type="button" class="quiet" data-dl="${idx}">Download</button>
              <button type="button" class="quiet" data-seed="${idx}">Seed</button>
              <button type="button" class="quiet" data-copy="${idx}">Prompt</button>
              <button type="button" class="quiet" data-portrait="${idx}">Portrait</button>
            </div>
          </figcaption>
        </figure>`).join("")
      : `<div class="dim cm-empty">Generated images appear here (and inline images from chat too).</div>`;
  }

  async function ensureComfyReady(onStatus) {
    let st = null;
    try { st = await helper("/comfy/status"); } catch {}
    if (st?.reachable) return st;
    if (!lastDisc) await refreshDiscovery(false);
    if (lastDisc?.installed && (settings.autoStartComfy || lastDisc.autoStartComfy)) {
      onStatus?.("Starting ComfyUI automatically…");
      await helper("/comfy/start", { waitSecs: 45 });
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 1200));
        try { st = await helper("/comfy/status"); if (st?.reachable) break; } catch {}
      }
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

  function buildWorkflowFromUI(overridePrompt, overrideSize) {
    const promptText = overridePrompt != null ? overridePrompt : settings.prompt;
    const width = overrideSize?.width || Number(settings.width) || 1024;
    const height = overrideSize?.height || Number(settings.height) || 1024;
    const seed = settings.seed !== "" && Number.isFinite(Number(settings.seed)) && Number(settings.seed) >= 0
      ? Math.floor(Number(settings.seed))
      : Math.floor(Math.random() * 2147483647);
    const params = {
      prompt: promptText,
      negative: settings.negative,
      checkpoint: settings.checkpoint || (lastStatus?.checkpoints?.[0] || ""),
      width, height,
      steps: Number(settings.steps) || 24,
      cfg: Number(settings.cfg) || 7,
      sampler: settings.sampler || "euler",
      scheduler: settings.scheduler || "normal",
      seed,
    };
    if (settings.mode === "json") {
      const raw = $("cm-json-text")?.value || presets.find(p => p.id === settings.activePresetId)?.json || "";
      return { workflow: applyWorkflowPlaceholders(raw, params), params };
    }
    return { workflow: buildSimpleWorkflow(params), params };
  }

  async function runImageJob(opts = {}) {
    if (generatingJob) throw new Error("An image is already generating. Click Stop first.");
    const onStatus = opts.onStatus || (() => {});
    generatingJob = true;
    activePromptId = "";
    jobStart = Date.now();
    const setRunBtn = () => {
      const btn = $("cm-gen"), stop = $("cm-stop-job");
      if (btn) btn.disabled = generatingJob;
      if (stop) stop.hidden = !generatingJob;
    };
    setRunBtn();
    clearInterval(timerTick);
    timerTick = setInterval(() => {
      const s = Math.floor((Date.now() - jobStart) / 1000);
      if (opts.onTick) opts.onTick(s);
      const stEl = $("cm-job-status");
      if (stEl && generatingJob) stEl.textContent = `Generating… ${s}s`;
    }, 1000);

    try {
      if (settings.unloadLlmFirst && window.StrataModels?.getActiveModel?.() && window.StrataModels?.isRouter?.()) {
        onStatus("Unloading LLM to free VRAM…");
        await window.StrataModels.unloadActiveModel().catch(() => {});
      }
      const st = await ensureComfyReady(onStatus);
      lastStatus = st;
      if (!settings.checkpoint && st.checkpoints?.length) {
        settings.checkpoint = st.checkpoints[0];
        populateSelectors();
      }
      const { workflow, params } = buildWorkflowFromUI(opts.prompt, opts.size);
      onStatus("Queueing image in ComfyUI…");
      const gen = await helper("/comfy/generate", { prompt: workflow });
      if (!gen.promptId) throw new Error("ComfyUI did not return a prompt id.");
      activePromptId = gen.promptId;
      const deadline = Date.now() + 5 * 60 * 1000;
      while (Date.now() < deadline && generatingJob) {
        await new Promise(r => setTimeout(r, 1200));
        const h = await helper(`/comfy/history?id=${encodeURIComponent(activePromptId)}`);
        if (h.error) throw new Error(h.error);
        if (h.done && h.images?.length) {
          const im = {
            ...h.images[0],
            prompt: params.prompt,
            negative: params.negative,
            seed: params.seed,
            width: params.width,
            height: params.height,
            at: Date.now(),
          };
          gallery = [im, ...gallery.filter(x => !(x.filename === im.filename && x.subfolder === im.subfolder))].slice(0, 60);
          saveGallery();
          renderGallery();
          return im;
        }
        if (h.done && !h.images?.length) throw new Error("Workflow finished without producing an image.");
      }
      if (!generatingJob) throw new Error("Cancelled.");
      throw new Error("Timed out waiting for ComfyUI.");
    } finally {
      generatingJob = false;
      activePromptId = "";
      clearInterval(timerTick);
      setRunBtn();
    }
  }

  async function downloadImage(im) {
    const resp = await fetch(viewUrl(im));
    if (!resp.ok) throw new Error("Image file is no longer available in ComfyUI.");
    const blob = await resp.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = im.filename || "strata-image.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function openLightbox(im) {
    const dlg = $("cm-lightbox");
    if (!dlg) return;
    $("cm-lb-img").src = viewUrl(im);
    $("cm-lb-cap").textContent = `${im.prompt || im.filename} · ${im.width || "?"}×${im.height || "?"} · seed ${im.seed ?? "–"}`;
    dlg.showModal();
  }

  function openPortraitPicker(im) {
    const list = (window.Strata?.list?.() || []).filter(p => p.id !== "default");
    const dlg = $("cm-portrait-box");
    if (!dlg) return;
    $("cm-portrait-list").innerHTML = list.length
      ? list.map(p => `<button type="button" class="cm-pick-char" data-cid="${esc(p.id)}">${window.Strata.face(p)}<span>${esc(p.name)}</span></button>`).join("")
      : `<div class="dim">Create a character first in the Characters tab.</div>`;
    dlg.dataset.filename = im.filename;
    dlg.dataset.subfolder = im.subfolder || "";
    dlg.dataset.type = im.type || "output";
    dlg.showModal();
  }

  function wireUI() {
    if (!$("view-images")) return;
    $("cm-aspects").innerHTML = ASPECT_PRESETS.map(p => `<button type="button" class="chipbtn" data-w="${p.width}" data-h="${p.height}">${p.label}</button>`).join("");
    $("cm-aspects").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      settings.width = +b.dataset.w; settings.height = +b.dataset.h;
      $("cm-width").value = settings.width; $("cm-height").value = settings.height;
      saveSettings();
    };
    $("cm-mode").onclick = e => {
      const b = e.target.closest("button"); if (!b) return;
      settings.mode = b.dataset.mode;
      saveSettings(); syncForm();
    };
    const bindInput = (id, key, isNum = false) => {
      const node = $(id); if (!node) return;
      node.addEventListener(node.type === "checkbox" || node.tagName === "SELECT" ? "change" : "input", () => {
        settings[key] = node.type === "checkbox" ? node.checked : isNum ? (node.value === "" ? "" : Number(node.value)) : node.value;
        saveSettings();
      });
    };
    bindInput("cm-prompt", "prompt");
    bindInput("cm-negative", "negative");
    bindInput("cm-ckpt", "checkpoint");
    bindInput("cm-width", "width", true);
    bindInput("cm-height", "height", true);
    bindInput("cm-steps", "steps", true);
    bindInput("cm-cfg", "cfg", true);
    bindInput("cm-sampler", "sampler");
    bindInput("cm-scheduler", "scheduler");
    bindInput("cm-seed", "seed", true);
    bindInput("cm-unload-llm", "unloadLlmFirst");
    $("cm-autostart")?.addEventListener("change", async e => {
      settings.autoStartComfy = e.target.checked;
      saveSettings();
      try { await helper("/sources/config", { autoStartComfy: settings.autoStartComfy }); } catch {}
    });
    $("cm-seed-rand")?.addEventListener("click", () => {
      settings.seed = "";
      $("cm-seed").value = "";
      saveSettings();
    });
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
      const id = e.target.value;
      settings.activePresetId = id; saveSettings();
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
      savePresets(); saveSettings(); renderPresets();
      toast("Workflow preset saved");
    });
    $("cm-preset-del")?.addEventListener("click", () => {
      const id = $("cm-preset-select").value;
      if (!id) return;
      presets = presets.filter(p => p.id !== id);
      settings.activePresetId = "";
      savePresets(); saveSettings(); renderPresets();
      toast("Preset deleted");
    });
    const doGen = async () => {
      const st = $("cm-job-status"), prev = $("cm-preview");
      st.textContent = "Preparing…";
      try {
        const im = await runImageJob({ onStatus: msg => { st.textContent = msg; } });
        prev.innerHTML = `<img src="${esc(viewUrl(im))}" alt="${esc(im.prompt || "Generated image")}">`;
        st.textContent = `Done · ${im.width}×${im.height} · seed ${im.seed}`;
      } catch (err) {
        st.textContent = err.message;
      }
    };
    $("cm-gen")?.addEventListener("click", doGen);
    $("cm-prompt")?.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doGen(); } });
    $("cm-stop-job")?.addEventListener("click", async () => {
      generatingJob = false;
      try { await helper("/comfy/interrupt", {}); toast("Stopping ComfyUI job…"); } catch {}
    });
    $("cm-gallery")?.addEventListener("click", async e => {
      const b = e.target.closest("[data-dl],[data-seed],[data-copy],[data-portrait],[data-zoom]");
      if (!b) return;
      const d = b.dataset;
      if (d.zoom != null) return openLightbox(gallery[+d.zoom]);
      if (d.dl != null) return downloadImage(gallery[+d.dl]).catch(err => toast(err.message));
      if (d.seed != null) {
        settings.seed = gallery[+d.seed].seed ?? "";
        $("cm-seed").value = settings.seed; saveSettings(); toast("Seed loaded");
      }
      if (d.copy != null) navigator.clipboard?.writeText(gallery[+d.copy].prompt || "").then(() => toast("Prompt copied"));
      if (d.portrait != null) openPortraitPicker(gallery[+d.portrait]);
    });
    $("cm-portrait-list")?.addEventListener("click", async e => {
      const b = e.target.closest("[data-cid]"); if (!b) return;
      const dlg = $("cm-portrait-box");
      try {
        const resp = await fetch(viewUrl({ filename: dlg.dataset.filename, subfolder: dlg.dataset.subfolder, type: dlg.dataset.type }));
        if (!resp.ok) throw new Error("Could not fetch image from ComfyUI.");
        const blob = await resp.blob();
        await window.Strata.setCharacterAvatar(b.dataset.cid, blob);
        dlg.close();
        toast("Character portrait updated");
      } catch (err) { toast(err.message); }
    });
    $("cm-lb-close")?.addEventListener("click", () => $("cm-lightbox").close());
    $("cm-portrait-close")?.addEventListener("click", () => $("cm-portrait-box").close());
    syncForm();
  }

  // Inline chat image prompt modal
  function openChatModal(initialPrompt = "") {
    const dlg = $("cm-chat-box");
    if (!dlg) return;
    $("cm-chat-prompt").value = initialPrompt;
    $("cm-chat-size").value = `${settings.width}x${settings.height}`;
    dlg.showModal();
    $("cm-chat-prompt").focus();
  }

  window.addEventListener("strata-view", e => {
    if (e.detail === "images") refreshDiscovery(false);
  });
  window.addEventListener("strata-downloads-done", e => {
    if ((e.detail || []).some(j => j.subfolder && j.subfolder !== "strata")) {
      refreshDiscovery(true);
    }
  });

  window.StrataComfy = {
    viewUrl,
    refreshDiscovery,
    parseImagineCommand,
    extractScenePrompt,
    runImageJob,
    downloadImage,
    openLightbox,
    openChatModal,
    openInImages: im => {
      if (im?.prompt) { settings.prompt = im.prompt; saveSettings(); syncForm(); }
      window.StrataModels?.show("images");
    },
    useCheckpoint: name => {
      settings.checkpoint = name;
      saveSettings();
      window.StrataModels?.show("images");
      setTimeout(() => populateSelectors(), 80);
    },
    getState: () => ({ disc: lastDisc, status: lastStatus, settings }),
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
