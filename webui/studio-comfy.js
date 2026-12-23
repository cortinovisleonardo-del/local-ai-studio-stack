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

  function formatComfyStatus(disc, st) {
    if (st?.reachable) {
      const gb = b => b ? (b / 2 ** 30).toFixed(1) + " GB" : "";
      const vram = st.vramFree ? ` · ${gb(st.vramFree)} VRAM free` : "";
      const q = (st.queueRunning || st.queuePending) ? ` · ${st.queueRunning} running, ${st.queuePending} queued` : "";
      return { state: "online", label: `Connected · 127.0.0.1:${st.port || disc?.port || 8188}${vram}${q}` };
    }
    if (disc?.installed && disc.selected) {
      const v = disc.selected.variant ? ` (${disc.selected.variant})` : "";
      const cnt = disc.selected.totalModels ? ` · ${disc.selected.totalModels} models indexed` : "";
      return { state: "sleeping", label: `Found ComfyUI${v} at ${disc.selected.installDir}${cnt} · Not running` };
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
    mode: "simple", // simple | graph | json
    prompt: "",
    negative: "low quality, blurry, watermark, distorted, bad anatomy",
    checkpoint: "",
    vae: "default",
    clipSkip: 1,
    batchSize: 1,
    loras: [], // [{ name, strengthModel, strengthClip, enabled }]
    width: 1024,
    height: 1024,
    steps: 24,
    cfg: 7,
    sampler: "euler",
    scheduler: "normal",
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
    unloadLlmFirst: false,
    autoStartComfy: false,
    activePresetId: "",
  };

  let settings = { ...DEFAULT_SETTINGS };
  try {
    Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"));
    if (!Array.isArray(settings.loras)) settings.loras = [];
  } catch {}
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
  let logTimer = 0, queueTimer = 0;
  let inpaintPad = null, graphEditor = null, cnImageDataUrl = "";
  let lastParsedMeta = null;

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
    return {
      checkpoints: merge(lastStatus?.checkpoints, off.checkpoints),
      loras: merge(lastStatus?.loras, off.loras),
      vaes: merge(lastStatus?.vaes, off.vae),
      controlnets: merge(lastStatus?.controlnets, off.controlnet),
      upscaleModels: merge(lastStatus?.upscaleModels, off.upscale_models),
      embeddings: merge(lastStatus?.embeddings, off.embeddings),
      samplers: lastStatus?.samplers?.length ? lastStatus.samplers : ["euler", "euler_ancestral", "dpmpp_2m", "dpmpp_2m_sde", "dpmpp_sde", "ddim", "uni_pc"],
      schedulers: lastStatus?.schedulers?.length ? lastStatus.schedulers : ["normal", "karras", "exponential", "sgm_uniform", "simple", "ddim_uniform"],
    };
  }

  async function refreshDiscovery(force = false) {
    try {
      lastDisc = await helper(`/comfy/discover${force ? "?force=1" : ""}`);
      if (typeof lastDisc.autoStartComfy === "boolean") {
        settings.autoStartComfy = lastDisc.autoStartComfy;
        saveSettings();
      }
    } catch { lastDisc = null; }
    try { lastStatus = await helper("/comfy/status"); } catch { lastStatus = null; }
    renderStatusBar();
    populateSelectors();
    renderLoraStack();
    renderQueuePanel();
    graphEditor?.refreshDropdowns?.();
    if ($("cm-tag-hint")) {
      $("cm-tag-hint").textContent = lastDisc?.tagFile
        ? `Tag autocomplete active · ${lastDisc.tagFile.split(/[\\/]/).pop()}`
        : "No local danbooru_tags.txt detected";
    }
    window.dispatchEvent(new CustomEvent("strata-comfy-state", { detail: { disc: lastDisc, status: lastStatus } }));
    return { disc: lastDisc, status: lastStatus };
  }

  async function refreshLog() {
    const out = $("cm-log-out");
    if (!out) return;
    try {
      const r = await helper("/comfy/log?lines=160");
      out.textContent = r.text || "No startup log entries yet.";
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

  function renderStatusBar() {
    const bar = $("cm-status-bar");
    if (!bar) return;
    const info = formatComfyStatus(lastDisc, lastStatus);
    const dotColor = info.state === "online" ? "#2ee59d" : info.state === "sleeping" ? "#fbbf24" : "#f87171";
    const installs = lastDisc?.installs || [];
    const installPicker = installs.length > 1
      ? `<select id="cm-install-pick" aria-label="Select ComfyUI installation">${installs.map(x => `<option value="${esc(x.installDir)}" ${lastDisc?.selected?.installDir === x.installDir ? "selected" : ""}>${esc(x.variant)} · ${esc(x.installDir)}</option>`).join("")}</select>`
      : "";
    const launchers = lastDisc?.launchers || [];
    const launcherPicker = launchers.length
      ? `<select id="cm-launcher-pick" aria-label="Select ComfyUI launcher">${launchers.map(l => `<option value="${esc(l.id)}" ${lastDisc?.launcherId === l.id ? "selected" : ""}>${esc(l.label)}</option>`).join("")}</select>`
      : "";
    const unsupported = lastDisc?.unsupported || lastStatus?.unsupported;
    bar.innerHTML = `
      <div class="cm-status-line">
        <span style="color:${dotColor}">●</span>
        <span class="grow">${esc(unsupported ? "ComfyUI scanning & generation require the local SL Multitasker helper (studio.py)." : info.label)}</span>
        ${installPicker}
        ${launcherPicker}
        ${info.state === "online" ? `<button type="button" id="cm-free" title="Unload ComfyUI models and free GPU memory">Free VRAM</button>` : ""}
        ${info.state === "online" && lastStatus?.startedByStrata ? `<button type="button" id="cm-stop-srv" class="quiet">Stop ComfyUI</button>` : ""}
        ${info.state === "sleeping" ? `<button type="button" id="cm-start-srv" class="main-btn">Start ComfyUI</button>` : ""}
        <button type="button" id="cm-toggle-log" class="quiet">Startup Log</button>
        <button type="button" id="cm-rescan" class="quiet" title="Scan PC for ComfyUI installs and models">Rescan PC</button>
        <button type="button" id="cm-find-models" class="quiet">Find Models</button>
      </div>
      ${info.state === "missing" && !unsupported ? `<div class="cm-offline-note">Install ComfyUI (Portable, Desktop, Stability Matrix, or Pinokio), or set the folder manually in <b>Models → Sources &amp; Folders</b>, then click <b>Rescan PC</b>.</div>` : ""}
    `;
    $("cm-toggle-log")?.addEventListener("click", () => toggleLogDrawer());
    $("cm-rescan")?.addEventListener("click", async () => {
      toast("Scanning PC for ComfyUI and models…");
      await refreshDiscovery(true);
      const cnt = mergedLists().checkpoints.length;
      toast(lastDisc?.installed ? `Found ComfyUI · ${cnt} checkpoints indexed` : "ComfyUI not found");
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
      toggleLogDrawer(true);
      try {
        const lid = $("cm-launcher-pick")?.value || lastDisc?.launcherId || "";
        const res = await helper("/comfy/start", { waitSecs: 40, launcherId: lid });
        toast(res.started || res.alreadyRunning ? "ComfyUI is ready" : "ComfyUI is starting… watch Startup Log");
        await refreshDiscovery(false);
        await refreshLog();
      } catch (err) {
        toast("Start failed: " + err.message);
        await refreshLog();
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
    $("cm-launcher-pick")?.addEventListener("change", async e => {
      try {
        await helper("/sources/config", { comfyLauncherId: e.target.value });
        if (lastDisc) lastDisc.launcherId = e.target.value;
        toast("Launcher saved");
      } catch (err) { toast(err.message); }
    });
  }

  function populateSelectors() {
    const lists = mergedLists();
    const fill = (id, opts, current, emptyLabel) => {
      const node = $(id); if (!node) return;
      const merged = current && !opts.includes(current) && current !== "default" ? [current, ...opts] : opts;
      node.innerHTML = merged.length
        ? merged.map(x => `<option value="${esc(x)}" ${current === x ? "selected" : ""}>${esc(x)}</option>`).join("")
        : `<option value="">${esc(emptyLabel)}</option>`;
    };
    const offTag = lastStatus?.reachable ? "" : " (offline scan)";
    fill("cm-ckpt", lists.checkpoints, settings.checkpoint, `No checkpoints found${offTag}`);
    if (lists.checkpoints.length && (!settings.checkpoint || !lists.checkpoints.includes(settings.checkpoint))) {
      settings.checkpoint = lists.checkpoints[0];
      const ck = $("cm-ckpt"); if (ck) ck.value = lists.checkpoints[0];
      saveSettings();
    }
    const vaeNode = $("cm-vae");
    if (vaeNode) {
      vaeNode.innerHTML = `<option value="default" ${settings.vae === "default" ? "selected" : ""}>Checkpoint built-in VAE</option>` +
        lists.vaes.map(x => `<option value="${esc(x)}" ${settings.vae === x ? "selected" : ""}>${esc(x)}</option>`).join("");
    }
    fill("cm-sampler", lists.samplers, settings.sampler, "euler");
    fill("cm-scheduler", lists.schedulers, settings.scheduler, "normal");
    fill("cm-cn-model", lists.controlnets, settings.controlNetModel, "No ControlNet models found");
    fill("cm-up-model", lists.upscaleModels, settings.upscaleModel, "No upscale models found");
    const loraAdd = $("cm-lora-add-select");
    if (loraAdd) {
      loraAdd.innerHTML = lists.loras.length
        ? `<option value="">Add LoRA (${lists.loras.length} found)…</option>` + lists.loras.map(x => `<option value="${esc(x)}">${esc(x)}</option>`).join("")
        : `<option value="">No LoRAs found on disk</option>`;
    }
    const ckHint = $("cm-offline-hint");
    if (ckHint) {
      const c = lists.checkpoints.length, l = lists.loras.length, v = lists.vaes.length;
      ckHint.textContent = lastStatus?.reachable
        ? `Live · ${c} ckpt · ${l} LoRA · ${v} VAE`
        : (c || l || v) ? `Indexed offline · ${c} ckpt · ${l} LoRA · ${v} VAE` : "";
    }
  }

  function renderLoraStack() {
    const box = $("cm-lora-list");
    if (!box) return;
    if (!settings.loras.length) {
      box.innerHTML = `<div class="dim" style="font-size:12px">No LoRAs active. Pick one above to stack it.</div>`;
      return;
    }
    box.innerHTML = settings.loras.map((l, i) => `
      <div class="cm-lora-row" data-li="${i}">
        <div class="row" style="flex-wrap:nowrap">
          <input type="checkbox" data-lora-en="${i}" ${l.enabled !== false ? "checked" : ""} aria-label="Enable LoRA">
          <span class="mono grow" style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(l.name)}">${esc(l.name)}</span>
          <button type="button" class="quiet danger" data-lora-del="${i}" style="padding:2px 6px">×</button>
        </div>
        <div class="cm-grid2" style="gap:6px">
          <label style="font-size:11px">Model <span class="mono">${Number(l.strengthModel ?? 0.8).toFixed(2)}</span><input type="range" min="-2" max="2" step="0.05" value="${l.strengthModel ?? 0.8}" data-lora-sm="${i}"></label>
          <label style="font-size:11px">CLIP <span class="mono">${Number(l.strengthClip ?? 0.8).toFixed(2)}</span><input type="range" min="-2" max="2" step="0.05" value="${l.strengthClip ?? 0.8}" data-lora-sc="${i}"></label>
        </div>
      </div>`).join("");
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
      ...qr.map(it => `<div class="row cm-q-item"><span class="mono grow">#${it.number} · Running</span><button type="button" class="quiet danger" id="cm-q-int">Stop</button></div>`),
      ...qp.map(it => `<div class="row cm-q-item"><span class="mono grow">#${it.number} · Queued</span><button type="button" class="quiet" data-q-del="${esc(it.promptId)}">Cancel</button></div>`),
    ].join("");
    $("cm-q-int")?.addEventListener("click", () => helper("/comfy/interrupt", {}).then(() => toast("Interrupt sent")).catch(() => {}));
  }

  function syncForm() {
    if (!$("cm-prompt")) return;
    $("cm-prompt").value = settings.prompt || "";
    $("cm-negative").value = settings.negative || "";
    $("cm-width").value = settings.width || 1024;
    $("cm-height").value = settings.height || 1024;
    $("cm-steps").value = settings.steps || 24;
    $("cm-cfg").value = settings.cfg || 7;
    $("cm-clip-skip").value = settings.clipSkip || 1;
    $("cm-clip-skip-val").textContent = String(settings.clipSkip || 1);
    $("cm-batch").value = settings.batchSize || 1;
    $("cm-denoise").value = settings.denoise ?? 0.72;
    $("cm-denoise-val").textContent = Number(settings.denoise ?? 0.72).toFixed(2);
    $("cm-mask-grow").value = settings.maskGrow ?? 6;
    $("cm-seed").value = settings.seed ?? "";
    $("cm-i2i-enable").checked = Boolean(settings.img2imgEnabled);
    $("cm-cn-enable").checked = Boolean(settings.controlNetEnabled);
    $("cm-cn-str").value = settings.controlNetStrength ?? 0.8;
    $("cm-cn-start").value = settings.controlNetStart ?? 0;
    $("cm-cn-end").value = settings.controlNetEnd ?? 1;
    $("cm-up-enable").checked = Boolean(settings.upscaleEnabled);
    $("cm-unload-llm").checked = Boolean(settings.unloadLlmFirst);
    $("cm-autostart").checked = Boolean(settings.autoStartComfy);
    document.querySelectorAll("#cm-mode button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === settings.mode)));
    $("cm-simple-fields").hidden = settings.mode !== "simple";
    $("cm-graph-wrap").hidden = settings.mode !== "graph";
    $("cm-json-fields").hidden = settings.mode !== "json";
    if (settings.mode === "graph" && graphEditor) {
      try {
        const curJson = $("cm-json-text")?.value?.trim();
        if (curJson) graphEditor.loadWorkflow(JSON.parse(curJson));
        else {
          const { workflow } = buildWorkflowFromUI();
          graphEditor.loadWorkflow(workflow);
        }
      } catch {}
    }
    renderPresets();
    renderLoraStack();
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
              <button type="button" class="quiet" data-i2i="${idx}">Img2img</button>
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
      toggleLogDrawer(true);
      await helper("/comfy/start", { waitSecs: 45, launcherId: lastDisc?.launcherId || "" });
      for (let i = 0; i < 25; i++) {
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

  function buildWorkflowFromUI(overridePrompt, overrideSize, uploaded = {}) {
    const promptText = overridePrompt != null ? overridePrompt : settings.prompt;
    const width = overrideSize?.width || Number(settings.width) || 1024;
    const height = overrideSize?.height || Number(settings.height) || 1024;
    const seed = settings.seed !== "" && Number.isFinite(Number(settings.seed)) && Number(settings.seed) >= 0
      ? Math.floor(Number(settings.seed))
      : Math.floor(Math.random() * 2147483647);
    const ckpt = settings.checkpoint || mergedLists().checkpoints[0] || "";
    const params = {
      prompt: promptText,
      negative: settings.negative,
      checkpoint: ckpt,
      vae: settings.vae || "default",
      clipSkip: Number(settings.clipSkip) || 1,
      batchSize: Number(settings.batchSize) || 1,
      loras: settings.loras || [],
      width, height,
      steps: Number(settings.steps) || 24,
      cfg: Number(settings.cfg) || 7,
      sampler: settings.sampler || "euler",
      scheduler: settings.scheduler || "normal",
      denoise: Number(settings.denoise) || 0.72,
      seed,
      img2img: uploaded.img2img ? { enabled: true, imageName: uploaded.img2img, hasMask: Boolean(uploaded.hasMask), maskGrow: Number(settings.maskGrow) || 6 } : null,
      controlNet: (settings.controlNetEnabled && settings.controlNetModel && uploaded.controlNet)
        ? { enabled: true, model: settings.controlNetModel, imageName: uploaded.controlNet, strength: Number(settings.controlNetStrength) || 0.8, startPercent: Number(settings.controlNetStart) || 0, endPercent: Number(settings.controlNetEnd) || 1 }
        : null,
      upscale: (settings.upscaleEnabled && settings.upscaleModel) ? { enabled: true, model: settings.upscaleModel } : null,
    };
    if (settings.mode === "graph" && graphEditor) {
      return { workflow: graphEditor.getWorkflow(), params };
    }
    if (settings.mode === "json") {
      const raw = $("cm-json-text")?.value || presets.find(p => p.id === settings.activePresetId)?.json || "";
      return { workflow: applyWorkflowPlaceholders(raw, params), params };
    }
    if (window.StrataComfyTools?.compileStudioWorkflow) {
      const compiled = window.StrataComfyTools.compileStudioWorkflow(params);
      return { workflow: compiled.graph, params: { ...params, seed: compiled.seed } };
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

  async function runImageJob(opts = {}) {
    if (generatingJob) throw new Error("An image is already generating. Click Stop first.");
    const onStatus = opts.onStatus || (() => {});
    generatingJob = true;
    activePromptId = "";
    jobStart = Date.now();
    const progBar = $("cm-prog-bar");
    const setRunBtn = () => {
      const btn = $("cm-gen"), stop = $("cm-stop-job");
      if (btn) btn.disabled = generatingJob;
      if (stop) stop.hidden = !generatingJob;
      if (progBar) progBar.hidden = !generatingJob;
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
      const uploaded = {};
      if (settings.mode === "simple" && !opts.skipAttachments) {
        if (settings.img2imgEnabled && inpaintPad?.hasImage()) {
          onStatus("Uploading init/mask image to ComfyUI…");
          uploaded.img2img = await uploadDataUrl(inpaintPad.exportDataUrl(), "init");
          uploaded.hasMask = inpaintPad.hasMask();
        }
        if (settings.controlNetEnabled && cnImageDataUrl) {
          onStatus("Uploading ControlNet image to ComfyUI…");
          uploaded.controlNet = await uploadDataUrl(cnImageDataUrl, "cnet");
        }
      }
      const { workflow, params } = buildWorkflowFromUI(opts.prompt, opts.size, uploaded);
      onStatus("Queueing workflow in ComfyUI…");
      const gen = await helper("/comfy/generate", { prompt: workflow });
      if (!gen.promptId) throw new Error("ComfyUI did not return a prompt id.");
      activePromptId = gen.promptId;
      refreshQueueLive();
      const deadline = Date.now() + 8 * 60 * 1000;
      while (Date.now() < deadline && generatingJob) {
        await new Promise(r => setTimeout(r, 1200));
        const h = await helper(`/comfy/history?id=${encodeURIComponent(activePromptId)}`);
        if (h.error) throw new Error(h.error);
        if (h.done && h.images?.length) {
          const added = h.images.map(img => ({
            ...img,
            prompt: params.prompt,
            negative: params.negative,
            seed: params.seed,
            width: params.width,
            height: params.height,
            at: Date.now(),
          }));
          gallery = [...added, ...gallery.filter(x => !added.some(a => a.filename === x.filename && a.subfolder === x.subfolder))].slice(0, 60);
          saveGallery();
          renderGallery();
          return added[0];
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
      refreshQueueLive();
    }
  }

  async function refreshQueueLive() {
    try {
      lastStatus = await helper("/comfy/status");
      renderQueuePanel();
    } catch {}
  }

  async function downloadImage(im) {
    const resp = await fetch(viewUrl(im));
    if (!resp.ok) throw new Error("Image file is no longer available in ComfyUI.");
    const blob = await resp.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = im.filename || "sl-multitasker-image.png";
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

  // ---------- Danbooru tag autocomplete ----------
  function attachTagAutocomplete(textarea) {
    if (!textarea || !window.StrataComfyTools) return;
    const popup = $("cm-tag-pop");
    if (!popup) return;
    let deb = 0, activeIdx = 0, items = [], activeTa = null, tokRange = null;

    const close = () => { popup.hidden = true; items = []; activeTa = null; };
    const apply = idx => {
      const it = items[idx];
      if (!it || !activeTa || !tokRange) return;
      const res = window.StrataComfyTools.replacePromptToken(activeTa.value, tokRange.start, tokRange.end, it.tag);
      activeTa.value = res.text;
      activeTa.setSelectionRange(res.cursor, res.cursor);
      activeTa.dispatchEvent(new Event("input"));
      close();
    };
    const render = () => {
      if (!items.length || !activeTa) { close(); return; }
      const rect = activeTa.getBoundingClientRect();
      popup.style.left = `${Math.max(8, Math.min(window.innerWidth - 280, rect.left))}px`;
      popup.style.top = `${Math.min(window.innerHeight - 200, rect.bottom + 4)}px`;
      popup.style.width = `${Math.min(360, rect.width)}px`;
      popup.innerHTML = items.map((it, i) => `
        <button type="button" class="cm-tag-opt ${i === activeIdx ? "active" : ""}" data-tidx="${i}">
          <span>${esc(it.tag.replace(/_/g, " "))}</span>
          ${it.count ? `<small class="mono dim">${it.count.toLocaleString()}</small>` : ""}
        </button>`).join("");
      popup.hidden = false;
    };

    popup.addEventListener("mousedown", e => {
      const b = e.target.closest("[data-tidx]");
      if (!b) return;
      e.preventDefault();
      apply(Number(b.dataset.tidx));
    });

    textarea.addEventListener("input", () => {
      if (!lastDisc?.tagFile) return;
      clearTimeout(deb);
      const tok = window.StrataComfyTools.getPromptTokenAtCursor(textarea.value, textarea.selectionStart);
      if (tok.token.length < 2) { close(); return; }
      deb = setTimeout(async () => {
        try {
          const r = await helper(`/comfy/tags?q=${encodeURIComponent(tok.token)}&limit=12`);
          if (document.activeElement !== textarea) return;
          activeTa = textarea;
          tokRange = tok;
          items = r.items || [];
          activeIdx = 0;
          render();
        } catch { close(); }
      }, 120);
    });

    textarea.addEventListener("keydown", e => {
      if (popup.hidden || activeTa !== textarea || !items.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); activeIdx = (activeIdx + 1) % items.length; render(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); activeIdx = (activeIdx - 1 + items.length) % items.length; render(); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); apply(activeIdx); }
      else if (e.key === "Escape") { close(); }
    });
    textarea.addEventListener("blur", () => setTimeout(close, 150));
  }

  // ---------- PNG Metadata Inspector ----------
  async function handlePngFile(file) {
    if (!file || !window.StrataComfyTools) return;
    const dlg = $("cm-meta-box");
    const body = $("cm-meta-body");
    try {
      const buf = await file.arrayBuffer();
      const res = window.StrataComfyTools.parsePngMetadata(buf);
      lastParsedMeta = res;
      if (!res.ok) {
        body.innerHTML = `<div class="note-warn">${esc(res.error)}</div>`;
      } else {
        const p = res.parsed || {};
        body.innerHTML = `
          <div class="dim mono" style="font-size:12px">${esc(file.name)} · ${p.checkpoint || "unknown checkpoint"} · ${p.width || "?"}×${p.height || "?"} · steps ${p.steps ?? "?"} · CFG ${p.cfg ?? "?"} · seed ${p.seed ?? "?"}</div>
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
        if (id === "cm-clip-skip") $("cm-clip-skip-val").textContent = node.value;
        if (id === "cm-denoise") $("cm-denoise-val").textContent = Number(node.value).toFixed(2);
        saveSettings();
      });
    };
    bindInput("cm-prompt", "prompt");
    bindInput("cm-negative", "negative");
    bindInput("cm-ckpt", "checkpoint");
    bindInput("cm-vae", "vae");
    bindInput("cm-clip-skip", "clipSkip", true);
    bindInput("cm-batch", "batchSize", true);
    bindInput("cm-width", "width", true);
    bindInput("cm-height", "height", true);
    bindInput("cm-steps", "steps", true);
    bindInput("cm-cfg", "cfg", true);
    bindInput("cm-sampler", "sampler");
    bindInput("cm-scheduler", "scheduler");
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
    bindInput("cm-unload-llm", "unloadLlmFirst");
    $("cm-autostart")?.addEventListener("change", async e => {
      settings.autoStartComfy = e.target.checked; saveSettings();
      try { await helper("/sources/config", { autoStartComfy: settings.autoStartComfy }); } catch {}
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
        const i = +d.loraSm; settings.loras[i].strengthModel = Number(e.target.value);
        e.target.parentElement.querySelector(".mono").textContent = Number(e.target.value).toFixed(2);
        saveSettings();
      } else if (d.loraSc != null) {
        const i = +d.loraSc; settings.loras[i].strengthClip = Number(e.target.value);
        e.target.parentElement.querySelector(".mono").textContent = Number(e.target.value).toFixed(2);
        saveSettings();
      }
    });
    $("cm-lora-list")?.addEventListener("change", e => {
      if (e.target.dataset.loraEn != null) {
        settings.loras[+e.target.dataset.loraEn].enabled = e.target.checked;
        saveSettings();
      }
    });
    $("cm-lora-list")?.addEventListener("click", e => {
      if (e.target.dataset.loraDel != null) {
        settings.loras.splice(+e.target.dataset.loraDel, 1);
        saveSettings(); renderLoraStack();
      }
    });

    // ControlNet image upload
    $("cm-cn-file")?.addEventListener("change", e => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        cnImageDataUrl = String(r.result || "");
        $("cm-cn-img-state").textContent = f.name;
      };
      r.readAsDataURL(f);
    });

    // Inpaint pad
    if (window.StrataComfyTools?.createInpaintPad) {
      inpaintPad = window.StrataComfyTools.createInpaintPad({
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
        },
      });
    }
    $("cm-i2i-clear-img")?.addEventListener("click", () => {
      inpaintPad?.clearAll();
      settings.img2imgEnabled = false;
      $("cm-i2i-enable").checked = false;
      saveSettings();
    });

    // Danbooru tag autocomplete
    attachTagAutocomplete($("cm-prompt"));
    attachTagAutocomplete($("cm-negative"));

    // Interactive Node Graph editor
    if (window.StrataComfyGraph?.createGraphEditor && $("cm-graph-stage")) {
      graphEditor = window.StrataComfyGraph.createGraphEditor({
        stageEl: $("cm-graph-stage"),
        getModelLists: mergedLists,
        onChange: wf => { if ($("cm-json-text")) $("cm-json-text").value = JSON.stringify(wf, null, 2); },
      });
      const addSel = $("cm-ng-add");
      if (addSel) {
        addSel.innerHTML = `<option value="">+ Add node…</option>` +
          Object.entries(window.StrataComfyGraph.NODE_DEFS).map(([cls, def]) => `<option value="${esc(cls)}">${esc(def.category)} · ${esc(def.title)}</option>`).join("");
        addSel.addEventListener("change", e => {
          if (e.target.value) { graphEditor.addNode(e.target.value); e.target.value = ""; }
        });
      }
      $("cm-ng-sync")?.addEventListener("click", () => {
        try {
          const prevMode = settings.mode;
          settings.mode = "simple";
          const { workflow } = buildWorkflowFromUI();
          settings.mode = prevMode;
          graphEditor.loadWorkflow(workflow);
          $("cm-json-text").value = JSON.stringify(workflow, null, 2);
          toast("Node graph synced from Studio");
        } catch (err) { toast(err.message); }
      });
      $("cm-ng-layout")?.addEventListener("click", () => graphEditor.autoLayout());
      $("cm-ng-zoom-in")?.addEventListener("click", () => graphEditor.zoomBy(1.15));
      $("cm-ng-zoom-out")?.addEventListener("click", () => graphEditor.zoomBy(0.87));
      $("cm-ng-reset")?.addEventListener("click", () => graphEditor.resetView());
      $("cm-ng-export")?.addEventListener("click", () => {
        const blob = new Blob([JSON.stringify(graphEditor.getWorkflow(), null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = "sl-multitasker-workflow.json"; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      });
    }

    // PNG metadata reader
    $("cm-png-file")?.addEventListener("change", e => {
      const f = e.target.files?.[0]; e.target.value = "";
      if (f) handlePngFile(f);
    });
    const viewEl = $("view-images");
    viewEl.addEventListener("dragover", e => { if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault(); });
    viewEl.addEventListener("drop", e => {
      const f = [...(e.dataTransfer?.files || [])].find(x => x.type === "image/png" || x.name.toLowerCase().endsWith(".png"));
      if (f) { e.preventDefault(); handlePngFile(f); }
    });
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
      settings.mode = "graph";
      saveSettings(); syncForm();
      $("cm-meta-box").close();
      toast("Workflow loaded into Node Graph");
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

    const doGen = async () => {
      const st = $("cm-job-status"), prev = $("cm-preview");
      st.textContent = "Preparing…";
      try {
        const im = await runImageJob({ onStatus: msg => { st.textContent = msg; } });
        prev.innerHTML = `<img src="${esc(viewUrl(im))}" alt="${esc(im.prompt || "Generated image")}">`;
        st.textContent = `Done · ${im.width}×${im.height} · seed ${im.seed}`;
      } catch (err) { st.textContent = err.message; }
    };
    $("cm-gen")?.addEventListener("click", doGen);
    $("cm-prompt")?.addEventListener("keydown", e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doGen(); } });
    $("cm-stop-job")?.addEventListener("click", async () => {
      generatingJob = false;
      try { await helper("/comfy/interrupt", {}); toast("Stopping ComfyUI job…"); } catch {}
    });
    $("cm-gallery")?.addEventListener("click", async e => {
      const b = e.target.closest("[data-dl],[data-i2i],[data-seed],[data-copy],[data-portrait],[data-zoom]");
      if (!b) return;
      const d = b.dataset;
      if (d.zoom != null) return openLightbox(gallery[+d.zoom]);
      if (d.dl != null) return downloadImage(gallery[+d.dl]).catch(err => toast(err.message));
      if (d.i2i != null) {
        const im = gallery[+d.i2i];
        inpaintPad?.loadFromUrl(viewUrl(im), im.filename || "init.png").then(() => {
          settings.mode = "simple"; settings.img2imgEnabled = true; saveSettings(); syncForm();
          $("cm-i2i-details").open = true;
          toast("Loaded into img2img / inpaint canvas");
        }).catch(err => toast(err.message));
      }
      if (d.seed != null) { settings.seed = gallery[+d.seed].seed ?? ""; $("cm-seed").value = settings.seed; saveSettings(); toast("Seed loaded"); }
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
        dlg.close(); toast("Character portrait updated");
      } catch (err) { toast(err.message); }
    });
    $("cm-lb-close")?.addEventListener("click", () => $("cm-lightbox").close());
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

  window.addEventListener("strata-view", e => {
    clearInterval(queueTimer);
    if (e.detail === "images") {
      refreshDiscovery(false);
      queueTimer = setInterval(() => { if (lastStatus?.reachable && !generatingJob) refreshQueueLive(); }, 4000);
    } else {
      clearInterval(logTimer);
    }
  });
  window.addEventListener("strata-downloads-done", e => {
    if ((e.detail || []).some(j => j.subfolder && j.subfolder !== "strata")) refreshDiscovery(true);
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
      settings.checkpoint = name; saveSettings();
      window.StrataModels?.show("images");
      setTimeout(() => populateSelectors(), 80);
    },
    getState: () => ({ disc: lastDisc, status: lastStatus, settings }),
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
