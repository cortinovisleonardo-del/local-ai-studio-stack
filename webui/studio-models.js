// SL Multitasker: model switcher, online model search with fit tags, PC usage tab.
(() => {
  const GB = 2 ** 30;
  const TAGS = {
    FULL_GPU:  { label: "FULL GPU",         color: "var(--good)", tip: "Fits entirely in your graphics memory. Fastest option." },
    GPU_RAM:   { label: "GPU + RAM",        color: "var(--info)", tip: "Split between graphics memory and RAM. Works, but slower than FULL GPU." },
    GPU_READY: { label: "CPU NOW · GPU-READY", color: "#a3e635", tip: "Runs on your CPU today. Would fit entirely on your GPU with a GPU build of llama.cpp." },
    CPU:       { label: "CPU ONLY",         color: "#a78bfa", tip: "Fits in RAM and runs on the CPU. Expect slow replies with larger files." },
    TIGHT:     { label: "TIGHT FIT",        color: "var(--warn)", tip: "Barely fits. Close other apps first; it may be slow or fail to load." },
    NEEDS_GPU: { label: "NEEDS GPU BUILD",  color: "#fb923c", tip: "Too big for RAM alone, but it would fit across GPU + RAM with a GPU build of llama.cpp." },
    TOO_BIG:   { label: "TOO BIG",          color: "var(--bad)", tip: "Does not fit in this PC's memory." },
    UNKNOWN:   { label: "SIZE UNKNOWN",     color: "var(--muted)", tip: "No single-file GGUF size was available." }
  };
  const ORDER = Object.keys(TAGS);

  // Estimate: file + 3% + 0.5 GB for context/buffers (8k context), checked against a 6.2 GB model on an 8 GB card.
  // Keeps 0.65 GB of VRAM and 4.5 GB of RAM for Windows and apps.
  // ponytail: a rule of thumb. Long contexts need more; tune these numbers if tags feel off.
  function fitTag(bytes, hw) {
    if (!bytes || !hw) return "UNKNOWN";
    const need = bytes / GB * 1.03 + 0.5, V = Math.max(0, hw.vram / GB - 0.65), R = Math.max(0, hw.ram / GB - 4.5);
    if (hw.gpuEngine && V) return need <= V ? "FULL_GPU" : need <= (V + R) * 0.9 ? "GPU_RAM" : need <= V + R ? "TIGHT" : "TOO_BIG";
    if (need <= R * 0.9) return need <= V ? "GPU_READY" : "CPU";
    return need <= R ? "TIGHT" : need <= (V + R) * 0.9 && V ? "NEEDS_GPU" : "TOO_BIG";
  }

  // The largest file that runs well here, in GB: entirely on the graphics card ("gpu") or in RAM ("cpu"). The same sums as fitTag.
  function fitLimit(hw) {
    if (!hw?.ram) return null;
    const file = need => Math.max(0, (need - 0.5) / 1.03), V = Math.max(0, hw.vram / GB - 0.65), R = Math.max(0, hw.ram / GB - 4.5);
    if (hw.gpuEngine && file(V) >= 1) return { on: "gpu", gb: file(V) };
    return { on: "cpu", gb: file(R * 0.9), unused: !hw.gpuEngine && file(V) >= 1 };
  }

  // Files that cannot chat on their own: vision projectors, LoRAs, speculative-decoding helpers. "Model-mtp.gguf" is a full model.
  const HELPER_FILE = /mmproj|imatrix|denseonly|(?:^|[-_./])lora(?=[-_./])|(?:^|\/)(?:mtp|dflash|dspark|draft)[-_/]|-draft\.gguf$/i;
  // Turn a repo file tree into downloadable models: merges split files, drops helper files.
  function groupFiles(tree, params = 0) {
    const out = new Map();
    for (const f of tree) {
      if (!/\.gguf$/i.test(f.path) || HELPER_FILE.test(f.path)) continue;
      const m = f.path.match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i), key = m ? m[1] : f.path;
      const g = out.get(key) || { name: (m ? m[1] : f.path.replace(/\.gguf$/i, "")).split("/").pop(), size: 0, files: [], parts: m ? +m[3] : 1 };
      g.size += f.size; g.files.push({ path: f.path, size: f.size, sha: f.lfs?.oid || "" }); out.set(key, g);
    }
    return [...out.values()].filter(g => g.files.length === g.parts && g.size * 8 >= params).map(g => {
      g.files.sort((a, b) => a.path.localeCompare(b.path));
      g.quant = (g.name.match(/(?:^|[-._])((?:UD-)?(?:I?Q\d\w*|BF16|F16|F32|TQ\d\w*))$/i) || g.name.match(/[-._]((?:I?Q\d+(?:_[A-Z0-9]+)*)|BF16|F16|F32)(?=[-._]|$)/i) || [])[1] || "";
      return g;
    }).sort((a, b) => a.size - b.size);
  }
  // Best pick: the largest (= best quality) file in the best fit class, or the smallest one when nothing fits.
  function bestFile(groups, hw) {
    return groups.reduce((b, g) => {
      const r = ORDER.indexOf(fitTag(g.size, hw));
      return !b || r < b.r || (r === b.r && (ORDER[r] === "TOO_BIG" ? g.size < b.g.size : g.size > b.g.size)) ? { g, r } : b;
    }, null)?.g;
  }

  // What the usual 4-bit file of each image and video model takes, in GB. Going by the GGUF versions on Hugging Face, January 2027.
  // For add-ons, which need that model next to them, and for results that don't say their size.
  // shortcut: a family that isn't listed gets SIZE UNKNOWN, add it here when it becomes popular.
  const FAMILY_GB = [
    [/1[._]3b/i, 1], [/wan.*(?:ti2v|[^\d]5b)/i, 3.2], [/wan/i, 9], [/ltx[-_ ]?(?:v|video)?[-_ ]?2(?!b)/i, 12], [/ltx/i, 1.5], [/minimax[-_ ]?h3/i, 10.6], [/hunyuan[-_ ]?video/i, 7.3],
    [/flux[._ -]?2.*klein[-_ ]?4b/i, 2.5], [/flux[._ -]?2.*klein/i, 5.3], [/flux[._ -]?2/i, 18], [/flux[._ -]?3.*klein/i, 3.4], [/flux[._ -]?3/i, 0], [/flux|kontext/i, 6.4], [/chroma/i, 5.2], [/krea[-_ ]?2/i, 6.7],
    [/qwen[-_ ]?(?:image[-_ ]?)?2[._]1/i, 3.9], [/qwen/i, 12], [/z[-_ ]?image/i, 4], [/ernie/i, 4.7],
    [/sd[-_ ]?xl|stable-diffusion-xl|pony(?! v7)|illustrious|noob/i, 6.5], [/sd[-_ ]?3|stable-diffusion-3/i, 4.8], [/sd[-_ ]?[12]\.|stable-diffusion-(?:v1|2)/i, 2],
  ];
  const familySize = name => (FAMILY_GB.find(([re]) => re.test(name))?.[1] || 0) * GB;
  // The fit tag of an image or video model. ComfyUI uses the graphics card even when chat runs on the CPU.
  // sizes: the files to choose from. Without any, it goes by the model family in the name.
  function mediaFit(sizes, family, hw) {
    const tags = (sizes?.length ? sizes : [familySize(family)]).map(b => fitTag(b, hw && { ...hw, gpuEngine: true }));
    return ORDER[Math.min(...tags.map(t => ORDER.indexOf(t)))];
  }
  // The sizes of the main models in a Hugging Face repo: split files together, without the encoders, decoders and add-ons beside them.
  function mediaSizes(tree) {
    const out = new Map();
    for (const f of tree) {
      if (!/\.(safetensors|sft|gguf|ckpt)$/i.test(f.path) || /vae|encoder|clip|t5|gemma|qwen[^/]*vl|lora|upscal|connector|audio|vision|mmproj|safety|projector/i.test(f.path)) continue;
      const key = f.path.replace(/-\d{5}-of-\d{5}(?=\.)/, "");
      out.set(key, (out.get(key) || 0) + f.size);
    }
    return [...out.values()].filter(b => b > 0.3 * GB);
  }
  // Best fits first. Within a fit, the order of the site stays. What has no size comes before what can't run here.
  const fitRank = t => t === "UNKNOWN" ? ORDER.indexOf("NEEDS_GPU") - 0.5 : ORDER.indexOf(t);
  const byFit = (list, tagOf) => list.map(x => [fitRank(tagOf(x)), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]);

  // Auto-scan recommendation: choose the best llama.cpp Windows build for a device profile.
  function recommendInstall(hw) {
    const GB = 2 ** 30;
    const arch = /arm64|aarch64/i.test(String(hw?.arch || "")) ? "arm64" : "x64";
    const ramGB = (Number(hw?.ram) || 0) / GB;
    const diskGB = hw?.diskFree == null ? Infinity : Number(hw.diskFree) / GB;
    const isVirtual = name => /microsoft basic|remote desktop|parsec|virtual desktop|vmware|virtualbox|citrix|mirror driver|idd sample|meta virtual/i.test(String(name || ""));
    const rawGpus = Array.isArray(hw?.gpus) ? hw.gpus : (hw?.gpu ? [{ name: hw.gpu, vram: hw.vram || 0, cudaVersion: hw.cudaVersion || "" }] : []);
    const gpus = rawGpus.filter(g => g && g.name && !isVirtual(g.name));
    const normVendor = g => {
      const s = `${g.vendor || ""} ${g.name || ""}`.toLowerCase();
      if (/nvidia|geforce|rtx|gtx|quadro|tesla/.test(s)) return "nvidia";
      if (/amd|radeon|ryzen|instinct|firepro/.test(s)) return "amd";
      if (/intel|arc|iris|uhd/.test(s)) return "intel";
      if (/qualcomm|adreno|snapdragon/.test(s)) return "qualcomm";
      return "other";
    };
    const typed = gpus.map(g => ({ ...g, vendor: normVendor(g), vramGB: (Number(g.vram) || 0) / GB })).sort((a, b) => b.vramGB - a.vramGB);
    const pick = v => typed.find(g => g.vendor === v) || null;
    const nvidia = pick("nvidia"), amd = pick("amd"), intel = pick("intel"), qualcomm = pick("qualcomm");
    const primaryGpu = nvidia || amd || intel || qualcomm || typed[0] || null;
    const hasVulkan = Boolean(hw?.hasVulkan), hasRocm = Boolean(hw?.hasRocm), hasSycl = Boolean(hw?.hasSycl);
    const lowDiskBig = diskGB < 2.5;
    const ctxFor = (useGpu, vramGB) => {
      if (useGpu && vramGB >= 16) return 32768;
      if (useGpu && vramGB >= 11) return 16384;
      if (ramGB > 36) return 32768;
      if (ramGB > 20) return 16384;
      if (ramGB >= 12 || (useGpu && vramGB >= 6)) return 8192;
      return 4096;
    };

    let backend = "cpu", label = "CPU", reason = "No supported GPU detected", warn = "";
    if (arch === "arm64") {
      if (qualcomm && hw?.hasOpencl !== false) {
        backend = "opencl"; label = "OpenCL (Adreno ARM64)"; reason = `Qualcomm Adreno GPU detected (${qualcomm.name})`;
      } else if (primaryGpu && hasVulkan) {
        backend = "vulkan"; label = "Vulkan (ARM64)"; reason = `GPU detected (${primaryGpu.name}) with Vulkan runtime`;
      } else {
        backend = "cpu"; label = "CPU (ARM64)"; reason = primaryGpu ? `ARM64 fallback (${primaryGpu.name})` : "Windows on ARM64 without GPU acceleration";
      }
    } else if (nvidia) {
      if (nvidia.cudaVersion && !lowDiskBig) {
        backend = "cuda"; label = `CUDA ${nvidia.cudaVersion}`; reason = `NVIDIA GPU detected (${nvidia.name}) with CUDA ${nvidia.cudaVersion} driver`;
      } else if (hasVulkan) {
        backend = "vulkan"; label = "Vulkan";
        reason = lowDiskBig ? `Low disk space (${diskGB.toFixed(1)} GB free); Vulkan is much smaller than CUDA` : `NVIDIA GPU (${nvidia.name}) found, but nvidia-smi/CUDA driver was unavailable`;
        if (lowDiskBig) warn = "Free at least 2.5 GB to install the faster CUDA build.";
      } else {
        backend = "cpu"; label = "CPU"; reason = `NVIDIA GPU (${nvidia.name}) found, but neither CUDA nor Vulkan runtime was detected`;
        warn = "Install or update the NVIDIA driver for GPU acceleration.";
      }
    } else if (amd) {
      if (hasRocm && !lowDiskBig) {
        backend = "rocm"; label = "ROCm / HIP"; reason = `AMD GPU (${amd.name}) with ROCm/HIP runtime detected`;
      } else if (hasVulkan) {
        backend = "vulkan"; label = "Vulkan"; reason = `AMD GPU (${amd.name}) detected — Vulkan works out of the box with no extra SDK`;
      } else {
        backend = "cpu"; label = "CPU"; reason = `AMD GPU (${amd.name}) found, but Vulkan/ROCm runtime was missing`;
        warn = "Update your AMD Adrenalin driver to enable Vulkan GPU acceleration.";
      }
    } else if (intel) {
      if (hasSycl && !lowDiskBig) {
        backend = "sycl"; label = "SYCL (oneAPI)"; reason = `Intel GPU (${intel.name}) with oneAPI/SYCL runtime detected`;
      } else if (hasVulkan) {
        backend = "vulkan"; label = "Vulkan"; reason = `Intel GPU (${intel.name}) detected — Vulkan works out of the box`;
      } else {
        backend = "cpu"; label = "CPU"; reason = `Intel GPU (${intel.name}) found, but Vulkan/oneAPI runtime was missing`;
      }
    } else if (primaryGpu && hasVulkan) {
      backend = "vulkan"; label = "Vulkan"; reason = `GPU detected (${primaryGpu.name}) with Vulkan runtime`;
    }

    const useGpu = backend !== "cpu";
    const recommendedCtx = ctxFor(useGpu, primaryGpu?.vramGB || 0);
    return { backend, arch, label, reason, warn, recommendedCtx, gpu: primaryGpu?.name || null };
  }
  // Extract parameter count from HF gguf metadata, falling back to repo name tokens (e.g. 35B, 1.5B, 8x7B, 500M).
  function parseParams(m) {
    const rawTotal = Number(m?.gguf?.total);
    if (Number.isFinite(rawTotal) && rawTotal >= 1e8 && rawTotal <= 5e12) {
      return { count: rawTotal, billions: rawTotal / 1e9, inferred: false };
    }
    const id = String(m?.id || "").split("/").pop() || "";
    const moe = id.match(/(?:^|[-_.\s])(\d{1,2})x(\d+(?:\.\d+)?)[bB](?![a-zA-Z0-9])/);
    if (moe) {
      const b = Number(moe[1]) * Number(moe[2]);
      if (b >= 0.1 && b <= 2000) return { count: Math.round(b * 1e9), billions: b, inferred: true };
    }
    const bMatch = id.match(/(?:^|[-_.\s])(\d+(?:\.\d+)?)[bB](?![a-zA-Z0-9])/);
    if (bMatch) {
      const b = Number(bMatch[1]);
      if (b >= 0.1 && b <= 2000) return { count: Math.round(b * 1e9), billions: b, inferred: true };
    }
    const mMatch = id.match(/(?:^|[-_.\s])(\d+(?:\.\d+)?)[mM](?![a-zA-Z0-9])/);
    if (mMatch) {
      const mv = Number(mMatch[1]);
      if (mv >= 100 && mv < 1000) return { count: Math.round(mv * 1e6), billions: mv / 1000, inferred: true };
    }
    return null;
  }
  function inNumericRange(val, min, max) {
    if (min == null && max == null) return true;
    if (val == null || !Number.isFinite(val)) return false;
    if (min != null && val < min) return false;
    if (max != null && val > max) return false;
    return true;
  }
  function matchingVersions(groups, sizeMinGB, sizeMaxGB) {
    if (!Array.isArray(groups)) return null;
    if (sizeMinGB == null && sizeMaxGB == null) return groups;
    const GB = 2 ** 30;
    return groups.filter(g => inNumericRange(g.size / GB, sizeMinGB, sizeMaxGB));
  }
  function matchesModelFilter(m, groups, opts = {}) {
    const { sizeMinGB = null, sizeMaxGB = null, paramMinB = null, paramMaxB = null } = opts;
    if (paramMinB != null || paramMaxB != null) {
      const info = parseParams(m);
      if (!info || !inNumericRange(info.billions, paramMinB, paramMaxB)) return false;
    }
    if (sizeMinGB != null || sizeMaxGB != null) {
      if (!groups) return false;
      return matchingVersions(groups, sizeMinGB, sizeMaxGB).length > 0;
    }
    return true;
  }
  if (typeof document === "undefined") { module.exports = { fitTag, mediaFit, mediaSizes, byFit, fitLimit, groupFiles, bestFile, recommendInstall, parseParams, matchingVersions, matchesModelFilter }; return; }

  const el = id => document.getElementById(id), HELPER = location.port === "8080" ? `http://${location.hostname}:8081` : "";
  const normalizeServerUrl = raw => {
    const v = String(raw || "").trim().replace(/\/+$/, "");
    if (!v) return "";
    try {
      const u = new URL(v);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return v.replace(/\/v1$/i, "");
    } catch { return null; }
  };
  let serverUrl = "";
  try { serverUrl = normalizeServerUrl(localStorage.getItem("sl_multitasker_server_url")) || ""; } catch { serverUrl = ""; }
  const apiUrl = path => serverUrl ? serverUrl + path : path;
  window.slApiUrl = apiUrl;
  let ctxOverride = 0;
  try { const v = Number(localStorage.getItem("sl_multitasker_ctx_override") || 0); if (Number.isInteger(v) && v >= 1024 && v <= 262144) ctxOverride = v; } catch { ctxOverride = 0; }
  window.slCtxOverride = ctxOverride;
  window.slServerCtx = 0;
  window.slModelCtx = ctxOverride || 8192;
  const fmtCtx = n => n >= 1024 && n % 1024 === 0 ? `${n / 1024}k` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
  const updateCtxBtn = () => {
    const b = el("ctx-btn"); if (!b) return;
    const eff = window.slModelCtx || 8192, boosted = ctxOverride > 0 && eff > 8192;
    const snap = window.slContext;
    const pct = snap?.ctx === eff ? snap.pct : (snap ? Math.min(100, Math.round((snap.totalUsed || 0) / Math.max(1, eff) * 100)) : 0);
    b.textContent = snap ? `Context ${fmtCtx(eff)} · ${pct}%` : `Context ${fmtCtx(eff)}`;
    b.style.setProperty("--ctx-pct", `${pct}%`);
    b.style.setProperty("--ctx-bar", pct >= 90 ? "var(--bad)" : pct >= 70 ? "var(--warn)" : "var(--mint)");
    b.classList.toggle("boost", boosted);
    b.title = ctxOverride ? `Target context: ${ctxOverride.toLocaleString()} tokens (active: ${eff.toLocaleString()})` : `Active context window: ${eff.toLocaleString()} tokens (click to inspect or amplify)`;
  };
  updateCtxBtn();
  const updateServerBtn = () => { const b = el("srv-btn"); if (b) { b.textContent = serverUrl ? "Server ●" : "Server"; b.style.color = serverUrl ? "var(--mint)" : ""; b.title = serverUrl ? `Connected endpoint: ${serverUrl}` : "Connect to a custom OpenAI-compatible or llama.cpp server"; } };
  updateServerBtn();
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const size = b => b >= GB ? (b / GB).toFixed(1) + " GB" : Math.round(b / 2 ** 20) + " MB";
  const compact = n => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n || 0);
  const tagHTML = (k, about = "") => `<span class="tag" style="--c:${TAGS[k].color}" title="${esc(about + TAGS[k].tip)}">${TAGS[k].label}</span>`;
  const note = (t, color = "var(--muted)") => `<span class="tag plain" style="--c:${color}">${esc(t)}</span>`;
  async function api(url, body) {
    const r = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error?.message || d.error || `HTTP ${r.status}`);
    return d;
  }
  const helper = (path, body) => api(HELPER + path, body);
  const toast = msg => window.SLMultitasker?.toast?.(msg);
  let hw = null;
  const tele = () => window.slTelemetry || { status: "IDLE", tokPerSec: "0.0" };
  const generating = () => tele().status === "GENERATING";

  // ---------- views ----------
  function show(view) {
    document.querySelectorAll(".view").forEach(v => v.hidden = v.id !== "view-" + view);
    document.querySelectorAll("#views button").forEach(b => b.setAttribute("aria-selected", b.dataset.view === view));
    document.documentElement.dataset.view = view;
    if (view === "models") openModels();
    if (view === "usage") { sampleSoon(); drawUsage(); }
    window.dispatchEvent(new CustomEvent("sl-view", { detail: view }));
  }
  const visible = v => !el("view-" + v).hidden && !document.hidden;
  document.querySelectorAll("#views button").forEach(b => b.onclick = () => show(b.dataset.view));

  // ---------- local model switcher ----------
  const sel = el("model-select"), eject = el("model-eject"), state = el("model-state");
  let local = [], router = false, busy = false;
  const SPEED_TRIAL = "SL speed test"; // the section speedup.py tests with
  let speed = { running: false, results: {} }, speedTimer = 0;
  async function refreshLocal() {
    try {
      local = ((await api(apiUrl("/v1/models"))).data || []).filter(m => m.id !== SPEED_TRIAL);
      el("conn-dot").style.color = "var(--good)";
    } catch { el("conn-dot").style.color = "var(--bad)"; state.textContent = "disconnected"; sel.disabled = true; return; }
    router = local.some(m => m.status);
    const on = local.find(m => !router || m.status?.value === "loaded"), loading = local.find(m => m.status?.value === "loading");
    activeModel = on?.id || "";
    const parseCtxArgs = args => {
      if (!Array.isArray(args)) return 0;
      for (let i = 0; i < args.length; i++) {
        const a = String(args[i] ?? "");
        if ((a === "-c" || a === "--ctx-size") && Number(args[i + 1]) >= 256) return Math.floor(Number(args[i + 1]));
        const m = a.match(/^--ctx-size=(\d+)$/);
        if (m && Number(m[1]) >= 256) return Math.floor(Number(m[1]));
      }
      return 0;
    };
    let runtimeCtx = Number(on?.context_length || on?.meta?.n_ctx || on?.n_ctx) || parseCtxArgs(on?.status?.args) || 0;
    if (activeModel) {
      const mq = router ? `?model=${encodeURIComponent(activeModel)}` : "";
      let props = mq ? await api(apiUrl(`/props${mq}`)).catch(() => null) : null;
      if (!props) props = await api(apiUrl("/props")).catch(() => null);
      const pCtx = Number(props?.default_generation_settings?.n_ctx || props?.n_ctx) || 0;
      if (pCtx >= 256) runtimeCtx = pCtx;
      else if (!runtimeCtx) {
        let slots = mq ? await api(apiUrl(`/slots${mq}`)).catch(() => null) : null;
        if (!slots) slots = await api(apiUrl("/slots")).catch(() => null);
        runtimeCtx = Number(Array.isArray(slots) ? slots[0]?.n_ctx : 0) || 0;
      }
    }
    window.slServerCtx = runtimeCtx >= 256 ? Math.floor(runtimeCtx) : 0;
    if (window.slServerCtx) {
      window.slModelCtx = ctxOverride >= 1024 ? Math.min(ctxOverride, window.slServerCtx) : window.slServerCtx;
      window.SLMultitasker?.rememberModelCtx?.(window.slServerCtx, activeModel);
    } else {
      window.slModelCtx = ctxOverride >= 1024 ? ctxOverride : 8192;
    }
    updateCtxBtn();
    window.dispatchEvent(new Event("sl-model"));
    const name = m => m.id.startsWith("sha256-") ? (m.meta?.general?.name || m.id.slice(0, 16)) : m.id.split(/[\\/]/).pop();
    sel.innerHTML = (on || loading ? "" : `<option value="">${local.length ? "Choose a model to load" : "No models yet: open the Models tab"}</option>`) +
      local.map(m => `<option value="${esc(m.id)}">${esc(name(m))}</option>`).join("");
    sel.value = (loading || on)?.id || "";
    lock(); if (!busy) state.textContent = loading ? "loading" : on || !local.length ? "" : "nothing loaded";
    return { on, loading };
  }
  function lock() {
    const g = generating();
    sel.disabled = !router || busy || g; eject.hidden = !router; eject.disabled = busy || g || !activeModel;
    window.slLoading = busy;
  }
  async function until(test) {
    const t0 = Date.now();
    let misses = 0;
    while (Date.now() - t0 < 600000) {
      // A server that is busy loading can miss a check or two.
      try { local = (await api(apiUrl("/v1/models"))).data || []; misses = 0; }
      catch (err) { if (++misses > 5) throw err; await new Promise(r => setTimeout(r, 1000)); continue; }
      if (test()) return true;
      state.textContent = `${busy} ${Math.round((Date.now() - t0) / 1000)}s`;
      await new Promise(r => setTimeout(r, 400));
    }
    throw new Error("timed out");
  }
  async function change(id, load) {
    if (busy) return;
    busy = load ? "loading" : "unloading"; lock(); state.textContent = busy;
    let problem = "";
    try {
      const find = () => local.find(m => m.id === id);
      if (load && router && activeModel && activeModel !== id) {
        state.textContent = "unloading previous…";
        await api(apiUrl("/models/unload"), { model: activeModel }).catch(() => {});
        state.textContent = "loading";
      }
      await api(apiUrl(load ? "/models/load" : "/models/unload"), { model: id });
      await until(() => {
        const cur = find();
        if (load && cur?.status?.failed) throw new Error("it could not be loaded. It may need more free memory");
        return load ? cur?.status?.value === "loaded" : cur?.status?.value === "unloaded";
      });
    } catch (e) { problem = "Failed: " + e.message; }
    busy = false; await refreshLocal(); renderInstalled();
    if (problem) state.textContent = problem;
  }
  sel.onchange = () => sel.value && change(sel.value, true);
  eject.onclick = () => change(activeModel, false);

  // ---------- custom server URL dialog ----------
  const srvBox = el("srv-box"), srvInput = el("srv-url"), srvStatus = el("srv-status");
  if (el("srv-btn") && srvBox) {
    el("srv-btn").onclick = () => { srvInput.value = serverUrl; srvStatus.textContent = ""; srvBox.showModal(); srvInput.focus(); };
    el("srv-cancel").onclick = () => srvBox.close();
    el("srv-reset").onclick = () => {
      serverUrl = ""; srvInput.value = ""; localStorage.removeItem("sl_multitasker_server_url");
      updateServerBtn(); srvStatus.textContent = "Using default server.";
      refreshLocal().then(renderInstalled);
    };
    el("srv-test").onclick = async () => {
      const raw = srvInput.value.trim(), norm = raw ? normalizeServerUrl(raw) : "";
      if (raw && !norm) { srvStatus.textContent = "Enter a valid http:// or https:// URL."; return; }
      srvStatus.textContent = "Testing connection…";
      try {
        const d = await api((norm || "") + "/v1/models");
        const n = Array.isArray(d?.data) ? d.data.length : 0;
        srvStatus.textContent = `Connected. ${n} ${n === 1 ? "model" : "models"} available.`;
      } catch (e) {
        srvStatus.textContent = `Could not connect: ${e.message}. Check URL and CORS settings.`;
      }
    };
    el("srv-form").onsubmit = async e => {
      e.preventDefault();
      const raw = srvInput.value.trim(), norm = raw ? normalizeServerUrl(raw) : "";
      if (raw && !norm) { srvStatus.textContent = "Enter a valid http:// or https:// URL."; return; }
      serverUrl = norm || "";
      if (serverUrl) localStorage.setItem("sl_multitasker_server_url", serverUrl);
      else localStorage.removeItem("sl_multitasker_server_url");
      updateServerBtn(); srvBox.close();
      await refreshLocal(); renderInstalled();
    };
  }

  // ---------- context window dialog ----------
  const ctxBox = el("ctx-box"), ctxCustom = el("ctx-custom"), ctxStatus = el("ctx-status");
  const ctxSummary = el("ctx-summary"), ctxFlagWrap = el("ctx-flag-wrap"), ctxFlag = el("ctx-flag");
  let ctxDraft = ctxOverride;
  const syncCtxUI = () => {
    const srv = window.slServerCtx || 0, eff = window.slModelCtx || 8192;
    if (ctxSummary) {
      ctxSummary.textContent = srv
        ? `Server limit: ${srv.toLocaleString()} tokens · Active budget: ${eff.toLocaleString()} tokens${ctxOverride ? ` · Target: ${ctxOverride.toLocaleString()}` : ""}`
        : `Active budget: ${eff.toLocaleString()} tokens (server limit not reported)`;
    }
    const snap = window.slContext;
    const bar = el("ctx-bar"), legend = el("ctx-legend"), sav = el("ctx-savings"), calText = el("ctx-cal-text");
    if (bar && legend && snap) {
      const s = snap.segments || {}, total = Math.max(1, snap.ctx || eff);
      const parts = [
        ["Instructions", s.instructions || 0, "#818cf8"],
        ["Memory summary", s.summary || 0, "#c084fc"],
        ["Library", s.library || 0, "var(--info)"],
        ["Chat history", (s.history || 0) + (s.images || 0), "var(--mint)"],
        ["Draft", s.draft || 0, "#f472b6"],
        ["Max reply headroom", s.reserve || 0, "var(--warn)"],
        ["Free", s.free || 0, "var(--line)"]
      ];
      bar.innerHTML = parts.filter(([, v]) => v > 0).map(([lbl, v, c]) => `<i style="width:${(v / total * 100).toFixed(2)}%;background:${c}" title="${lbl}: ${v.toLocaleString()} tok"></i>`).join("");
      legend.innerHTML = parts.filter(([lbl, v]) => v > 0 || lbl === "Chat history" || lbl === "Free").map(([lbl, v, c]) => `<span><i style="background:${c}"></i>${lbl}<b>${v.toLocaleString()}</b></span>`).join("");
      const sv = snap.savings || {}, bits = [];
      if (sv.stoppedSkipped) bits.push(`${sv.stoppedSkipped} stopped skipped`);
      if (sv.dedupedCount) bits.push(`${sv.dedupedCount} dup excerpt${sv.dedupedCount === 1 ? "" : "s"} (${sv.duplicatesSaved} tok)`);
      if (sv.fillerSaved > 0) bits.push(`filler -${sv.fillerSaved} tok`);
      if (sv.compactedTurns) bits.push(`${sv.compactedTurns} compacted`);
      if (sav) { sav.hidden = !bits.length; sav.textContent = bits.length ? `Saved: ${bits.join(" · ")}` : ""; }
      const cc = snap.chunkCache;
      const cal = snap.calibration || window.SLMultitasker?.getCalibration?.() || { samples: 0, charsPerTok: 3.3, lastErrorPct: null };
      if (calText) {
        if (cc && cc.total > 0 && cc.hits > 0) {
          calText.textContent = `Exact cache · ${cc.hits}/${cc.total} chunks (${cc.pct}% hit)${cc.exact ? " · lossless" : ""}`;
        } else {
          calText.textContent = cal.samples
            ? `Calibrated · ${cal.samples} sample${cal.samples === 1 ? "" : "s"} · ${cal.charsPerTok} ch/tok${cal.lastErrorPct != null ? ` · ±${cal.lastErrorPct}%` : ""}`
            : "Calibrating (safe prior until first reply)";
        }
      }
      const slotText = el("ctx-slot-text");
      if (slotText && snap.slotCache) {
        const mb = (snap.slotCache.totalBytes || 0) / 2 ** 20, cap = (snap.slotCache.capBytes || 4 * 2 ** 30) / 2 ** 30;
        slotText.textContent = `KV cache · ${snap.slotCache.count || 0} slot${snap.slotCache.count === 1 ? "" : "s"} · ${mb.toFixed(1)} MB / ${cap.toFixed(0)} GB`;
      }
      const memText = el("ctx-mem-text"), memMeta = el("ctx-mem-meta"), memClear = el("ctx-mem-clear");
      if (memText) memText.textContent = snap.summary || "No older messages have been compacted into memory yet.";
      if (memMeta) memMeta.textContent = snap.summaryUpTo ? `(${snap.summaryUpTo} turns · ${snap.summaryMode === "model" ? "AI" : "auto"})` : "";
      if (memClear) memClear.disabled = !snap.summary;
    }
    el("ctx-presets")?.querySelectorAll("[data-ctx]").forEach(btn => btn.setAttribute("aria-pressed", Number(btn.dataset.ctx) === ctxDraft));
    if (ctxCustom && document.activeElement !== ctxCustom) ctxCustom.value = ctxDraft || "";
    const showFlag = ctxDraft > 0 && srv > 0 && ctxDraft > srv;
    if (ctxFlagWrap && ctxFlag) {
      ctxFlagWrap.hidden = !showFlag;
      ctxFlag.textContent = `llama-server -c ${ctxDraft}`;
    }
  };
  const saveCtxOverride = val => {
    ctxOverride = val;
    window.slCtxOverride = val;
    try {
      if (val) localStorage.setItem("sl_multitasker_ctx_override", String(val));
      else localStorage.removeItem("sl_multitasker_ctx_override");
    } catch { /* ignore storage errors */ }
    const srv = window.slServerCtx || 0;
    window.slModelCtx = srv ? (val ? Math.min(val, srv) : srv) : (val || 8192);
    updateCtxBtn();
    window.dispatchEvent(new Event("sl-model"));
  };
  async function applyContext(target) {
    if (busy || generating()) { ctxStatus.textContent = "Wait for the current action to finish."; return; }
    const cleanTarget = Number(target) || 0;
    if (cleanTarget !== 0 && (!Number.isInteger(cleanTarget) || cleanTarget < 1024 || cleanTarget > 262144)) {
      ctxStatus.textContent = "Enter a whole number between 1024 and 262144 (or leave blank for Auto).";
      return;
    }
    const label = cleanTarget ? fmtCtx(cleanTarget) : "Auto", modelId = activeModel;
    if (modelId && router) {
      ctxStatus.textContent = `Applying ${label} context and reloading model…`;
      el("ctx-apply").disabled = true;
      let helperWorked = false;
      try {
        await helper("/context", { model: modelId, ctx: cleanTarget });
        helperWorked = true;
        saveCtxOverride(cleanTarget);
        window.SLMultitasker?.clearModelCtx?.(modelId);
        const wasLoaded = local.some(m => m.id === modelId && m.status?.value === "loaded");
        if (wasLoaded) await change(modelId, false);
        await api(apiUrl("/models?reload=1")).catch(() => {});
        if (wasLoaded) await change(modelId, true);
        window.SLMultitasker?.clearModelCtx?.(modelId);
        await refreshLocal();
        el("ctx-apply").disabled = false;
        syncCtxUI();
        if (wasLoaded && !local.some(m => m.id === modelId && m.status?.value === "loaded")) {
          ctxStatus.textContent = `Could not reload model with ${label} context. It may need more free VRAM/RAM — try a smaller size or Reset to Auto.`;
          return;
        }
        if (cleanTarget && window.slServerCtx && window.slServerCtx < cleanTarget) {
          ctxStatus.textContent = `Model reloaded, but the server is still locked at ${fmtCtx(window.slServerCtx)} (it may have been started with -c ${window.slServerCtx}). Restart SL Multitasker to apply ${label}.`;
          return;
        }
        ctxStatus.textContent = cleanTarget ? `Applied ${fmtCtx(window.slModelCtx)} context.` : "Reset to server default.";
        window.SLMultitasker?.toast?.(cleanTarget ? `Context set to ${fmtCtx(window.slModelCtx)}` : "Context reset to Auto");
        ctxBox.close();
        return;
      } catch (err) {
        el("ctx-apply").disabled = false;
        if (helperWorked) {
          ctxStatus.textContent = `Updated config, but reload failed: ${err.message}`;
          return;
        }
      }
    }
    saveCtxOverride(cleanTarget);
    syncCtxUI();
    const srv = window.slServerCtx || 0;
    if (cleanTarget && srv && cleanTarget > srv) {
      ctxStatus.textContent = `Saved ${label} target, but this server is currently capped at ${fmtCtx(srv)}. Restart it with -c ${cleanTarget} to expand it.`;
    } else {
      ctxStatus.textContent = "";
      window.SLMultitasker?.toast?.(cleanTarget ? `Context window set to ${fmtCtx(cleanTarget)}` : "Context window reset to Auto");
      ctxBox.close();
    }
  }
  let kvDraft = "auto";
  async function loadKvCache() {
    const sel = el("ctx-kv-type"), hint = el("ctx-kv-hint");
    if (!sel) return;
    try {
      const res = await fetch(`${HELPER}/llm/kv-cache`).then(r => r.ok ? r.json() : null).catch(() => null);
      if (!res || res.unsupported) {
        if (hint) hint.textContent = "KV cache tuning applies when running with the local Python helper (studio.py).";
        return;
      }
      kvDraft = res.kvType || "auto";
      const sup = new Set(res.supported || ["auto", "f16", "q8_0", "q4_0"]);
      for (const opt of sel.options) {
        const ok = sup.has(opt.value);
        opt.disabled = !ok;
        opt.textContent = opt.textContent.replace(/ \(unsupported by engine\)$/, "") + (ok ? "" : " (unsupported by engine)");
      }
      sel.value = kvDraft;
      const caps = res.caps || {};
      const badges = [
        caps.jinja ? "--jinja templates active" : "",
        caps.fp8 ? "FP8 KV supported" : "",
        caps.turboQuant ? "TurboQuant supported" : "",
      ].filter(Boolean);
      if (hint) {
        hint.textContent = badges.length
          ? `${badges.join(" · ")}. Takes effect on next server restart (code-llm -restart).`
          : "Compresses chat memory in VRAM. Takes effect on next server restart.";
      }
    } catch {}
  }
  el("ctx-kv-type")?.addEventListener("change", async e => {
    const val = e.target.value;
    try {
      const r = await helper("/llm/kv-cache", { kvType: val });
      kvDraft = r.kvType || val;
      if (r.note) ctxStatus.textContent = r.note;
    } catch (err) {
      ctxStatus.textContent = err.message;
    }
  });
  if (el("ctx-btn") && ctxBox) {
    el("ctx-btn").onclick = async () => {
      window.SLMultitasker?.measureContext?.(typeof currentChat === "function" ? currentChat() : null, parseInt(el("max")?.value || "2048"), el("prompt")?.value || "");
      ctxDraft = ctxOverride; ctxStatus.textContent = ""; syncCtxUI(); ctxBox.showModal();
      loadKvCache();
      const sc = await window.SLMultitasker?.getSlotCacheInfo?.();
      if (sc && window.slContext) { window.slContext.slotCache = sc; syncCtxUI(); }
      else if (el("ctx-slot-text")) el("ctx-slot-text").textContent = "KV cache · local helper offline";
    };
    el("ctx-cancel").onclick = () => ctxBox.close();
    el("ctx-reset").onclick = () => { ctxDraft = 0; if (ctxCustom) ctxCustom.value = ""; syncCtxUI(); applyContext(0); };
    el("ctx-cal-reset").onclick = () => {
      window.SLMultitasker?.resetCalibration?.();
      window.SLMultitasker?.clearChunkCache?.();
      window.SLMultitasker?.measureContext?.(typeof currentChat === "function" ? currentChat() : null, parseInt(el("max")?.value || "2048"), el("prompt")?.value || "");
      syncCtxUI();
      window.SLMultitasker?.toast?.("Token cache & calibration reset");
    };
    el("ctx-slot-save")?.addEventListener("click", async () => {
      const c = typeof currentChat === "function" ? currentChat() : null;
      if (!c) return;
      ctxStatus.textContent = "Saving KV slot to disk…";
      const res = await window.SLMultitasker?.saveSlot?.(c, true);
      if (res?.ok) {
        ctxStatus.textContent = `Saved slot (${(res.bytes / 2 ** 20).toFixed(1)} MB).`;
        syncCtxUI();
      } else {
        ctxStatus.textContent = res?.error || "KV slot save unavailable (restart with updated code-llm -restart).";
      }
    });
    el("ctx-slot-clear")?.addEventListener("click", async () => {
      const res = await window.SLMultitasker?.clearSlotCache?.();
      if (res?.ok) {
        ctxStatus.textContent = `Cleared ${res.removed || 0} cached slot(s).`;
        syncCtxUI();
      } else {
        ctxStatus.textContent = "Could not clear KV slot cache.";
      }
    });
    el("ctx-mem-clear").onclick = () => {
      const c = typeof currentChat === "function" ? currentChat() : null;
      if (!c) return;
      delete c.summary; delete c.summaryUpTo; delete c.summaryMode;
      if (typeof saveChats === "function") saveChats();
      window.SLMultitasker?.measureContext?.(c, parseInt(el("max")?.value || "2048"), el("prompt")?.value || "");
      syncCtxUI();
      window.SLMultitasker?.toast?.("Rolling summary cleared");
    };
    el("ctx-compact").onclick = async () => {
      const c = typeof currentChat === "function" ? currentChat() : null;
      const btn = el("ctx-compact");
      if (!c || !btn) return;
      btn.disabled = true; btn.textContent = "Compacting…"; ctxStatus.textContent = "Summarizing older messages…";
      try {
        await window.SLMultitasker.compactChatWithModel(c);
        if (typeof saveChats === "function") saveChats();
        window.SLMultitasker?.measureContext?.(c, parseInt(el("max")?.value || "2048"), el("prompt")?.value || "");
        ctxStatus.textContent = "Memory summary updated.";
        syncCtxUI();
      } catch (err) {
        ctxStatus.textContent = err.message;
      } finally {
        btn.disabled = false; btn.textContent = "Compact with model";
      }
    };
    el("ctx-presets").onclick = e => {
      const btn = e.target.closest("button"); if (!btn) return;
      if (btn.id === "ctx-double") {
        const base = ctxDraft || window.slServerCtx || window.slModelCtx || 8192;
        ctxDraft = Math.min(262144, base * 2);
      } else if ("ctx" in btn.dataset) {
        ctxDraft = Number(btn.dataset.ctx) || 0;
      }
      if (ctxCustom) ctxCustom.value = ctxDraft || "";
      syncCtxUI();
    };
    ctxCustom.oninput = () => {
      const raw = ctxCustom.value.trim();
      ctxDraft = raw ? Math.round(Number(raw)) : 0;
      syncCtxUI();
    };
    el("ctx-copy").onclick = () => navigator.clipboard?.writeText(ctxFlag.textContent)?.then(() => window.SLMultitasker?.toast?.("Copied")).catch(() => {});
    el("ctx-form").onsubmit = e => {
      e.preventDefault();
      const raw = ctxCustom.value.trim();
      applyContext(raw ? Number(raw) : ctxDraft);
    };
  }
  window.addEventListener("sl-model", updateCtxBtn);
  window.addEventListener("sl-context", () => { updateCtxBtn(); if (ctxBox?.open) syncCtxUI(); });

  // ---------- models tab ----------
  let repos = [], next = "", token = 0, started = false, filter = new Set();
  const trees = new Map(), open = new Set();
  async function openModels() {
    if (started) { if (!hw) loadInfo(); return; }
    started = true;
    await loadInfo(); pollDownloads(); search(); loadLlmPicks(llmPickCat, false);
  }
  async function loadInfo() {
    try { hw = await helper("/info"); } catch { hw = null; }
    const backendLabel = hw?.backend ? String(hw.backend).toUpperCase() : (hw?.gpuEngine ? "GPU" : "CPU");
    const recBackend = hw?.recommendedBackend || "";
    const mismatch = hw && recBackend && hw.backend && recBackend !== hw.backend;
    const mismatchWarn = mismatch
      ? `<div class="m-hw-warn">Best build for this device is <b>${esc(recBackend.toUpperCase())}</b>${hw.recommendedReason ? ` (${esc(hw.recommendedReason)})` : ""}, but <b>${esc(backendLabel)}</b> is installed. Re-run <code>install.ps1</code> to auto-switch.</div>`
      : (hw?.vram && !hw?.gpuEngine ? `<div class="m-hw-warn">Your llama.cpp is the CPU-only build, so models do not use the GPU yet. Re-run <code>install.ps1</code> to install the best GPU build automatically.</div>` : "");
    el("m-hw").innerHTML = hw
      ? `<div class="m-hw-grid">
          <div class="m-hw-cell"><span class="m-hw-k">GPU &amp; VRAM</span><span class="m-hw-v" title="${esc(hw.gpu || "No dedicated GPU")}">${esc(hw.gpu || "No dedicated GPU")}</span><span class="m-hw-sub">${hw.vram ? size(hw.vram) + " dedicated VRAM" : "Integrated / CPU fallback"}</span></div>
          <div class="m-hw-cell"><span class="m-hw-k">System RAM</span><span class="m-hw-v">${size(hw.ram)}</span><span class="m-hw-sub" title="${esc(hw.cpu || "")}">${esc(hw.cpu || "Host CPU")}</span></div>
          <div class="m-hw-cell"><span class="m-hw-k">Free Disk</span><span class="m-hw-v">${size(hw.diskFree)}</span><span class="m-hw-sub">${hw.installed?.length || 0} local GGUF file${(hw.installed?.length || 0) === 1 ? "" : "s"}</span></div>
          <div class="m-hw-cell"><span class="m-hw-k">LLM Engine</span><span class="m-hw-v">${esc(backendLabel)}${hw.arch ? ` · ${esc(hw.arch)}` : ""}</span><span class="m-hw-sub">${hw.gpuEngine ? "GPU offload active" : "CPU execution"}</span></div>
        </div>` + mismatchWarn
      : `<div class="m-hw-warn">The local helper is not running, so fit tags and downloads are off. Start the studio with <code>code-llm -chat</code>.</div>`;
    renderInstalled();
    renderDiskHealth();
    const cachedPicks = llmPicksCache.get(llmPickCat);
    renderLlmPicksShell(llmPickCat, cachedPicks ? "ready" : (started ? "loading" : "loading"), cachedPicks || null);
    window.SLMultitaskerSources?.refreshPicks?.();
    window.dispatchEvent(new CustomEvent("sl-hw-info", { detail: hw }));
  }
  const mDescCache = new Map(), mDescInflight = new Set(), mDescQueue = [], mHasReadme = new Set(), mExpDescs = new Set();
  let mDescActive = 0, mDescObserver = null;
  const cleanMDesc = (raw, maxLen = 1000) => {
    if (window.SLMultitaskerSources?.cleanModelDescription) return window.SLMultitaskerSources.cleanModelDescription(raw, maxLen);
    let s = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
    if (!s) return "";
    if (s.startsWith("---\n")) { const e = s.indexOf("\n---", 4); if (e > 0 && e < 8000) s = s.slice(e + 4).trimStart(); }
    s = s.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, " ").replace(/!\[[^\]]*\]\([^)]*\)/g, " ").replace(/<[^>]+>/g, " ").replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]+)\]\((?:https?:\/\/|#|\/)[^)]*\)/g, "$1").replace(/`([^`]+)`/g, "$1");
    const lines = s.split("\n").map(l => l.trim().replace(/^#{1,6}\s+/, "").replace(/^>\s*/, "").replace(/[*_]{2,3}([^*_]+)[*_]{2,3}/g, "$1").replace(/\s+/g, " ")).filter(l => l && !/^[-=*_|:\s]{3,}$/.test(l) && !/^(null|none|n\/a|readme|model card)$/i.test(l));
    let out = lines.join("\n").replace(/\n{2,}/g, "\n").trim();
    if (out.length > maxLen) out = out.slice(0, maxLen).replace(/\s+\S*$/, "").replace(/[,;·:\-\s]+$/, "") + "…";
    return out;
  };
  const renderMDescBlock = (desc, key, cls = "m-desc") => {
    const clean = cleanMDesc(desc, 1000);
    if (!clean) return "";
    const exp = mExpDescs.has(key);
    const needsToggle = clean.length > 155 || clean.includes("\n");
    return `<div class="m-desc-wrap"><div class="${cls}${exp ? " expanded" : ""}">${esc(clean)}</div>${needsToggle ? `<button type="button" class="src-desc-more" data-toggle-desc="${esc(key)}">${exp ? "Show less" : "Read more"}</button>` : ""}</div>`;
  };
  const findInstalledMeta = id => {
    const map = hw?.installedMeta || {};
    if (map[id]) return { fn: id, meta: map[id] };
    if (map[id + ".gguf"]) return { fn: id + ".gguf", meta: map[id + ".gguf"] };
    const low = String(id || "").toLowerCase();
    for (const [fn, meta] of Object.entries(map)) {
      if (fn.replace(/\.gguf$/i, "").toLowerCase() === low) return { fn, meta };
    }
    return null;
  };
  const applyMDesc = (id, desc) => {
    const clean = cleanMDesc(desc, 1000);
    mDescCache.set(id, clean);
    const repo = repos.find(r => r.id === id);
    if (repo && clean && !repo.description) repo.description = clean;
    const slot = document.querySelector(`.m-desc-slot[data-m-desc-slot="${CSS.escape(id)}"]`);
    if (slot) slot.innerHTML = clean ? renderMDescBlock(clean, `hf:${id}`, "m-desc") : "";
  };
  let hfDescHelperOk = true;
  const pumpMDescQueue = () => {
    while (mDescActive < 2 && mDescQueue.length) {
      const id = mDescQueue.shift();
      if (!id || mDescCache.has(id) || mDescInflight.has(id)) continue;
      if (hw && (!hfDescHelperOk || window.__slSourcesUnsupported)) { mDescCache.set(id, ""); continue; }
      mDescInflight.add(id);
      mDescActive++;
      const fetcher = hw
        ? helper(`/sources/description?source=hf&id=${encodeURIComponent(id)}`).then(r => {
            if (r?.unsupported) { hfDescHelperOk = false; return ""; }
            return r?.description || "";
          }).catch(err => {
            if (/501|404|405|not implemented|helper/i.test(String(err?.message || err))) hfDescHelperOk = false;
            return "";
          })
        : fetch(`https://huggingface.co/${id}/raw/main/README.md`).then(r => r.ok ? r.text() : "");
      fetcher
        .then(txt => applyMDesc(id, txt))
        .catch(() => { mDescCache.set(id, ""); })
        .finally(() => { mDescInflight.delete(id); mDescActive--; pumpMDescQueue(); });
    }
  };
  const scheduleMDescriptions = () => {
    const list = el("m-list");
    if (!list) return;
    mDescObserver?.disconnect();
    const cards = [...list.querySelectorAll(".card[data-fetch-m-desc]")];
    if (!cards.length) return;
    const enqueue = card => {
      const id = card.dataset.fetchMDesc;
      if (!id) return;
      if (mDescCache.has(id)) {
        const d = mDescCache.get(id);
        if (d) applyMDesc(id, d);
        return;
      }
      if (!mDescInflight.has(id) && !mDescQueue.includes(id)) {
        mDescQueue.push(id);
        pumpMDescQueue();
      }
    };
    if (typeof IntersectionObserver !== "undefined") {
      mDescObserver = new IntersectionObserver(entries => {
        for (const ent of entries) {
          if (ent.isIntersecting) { mDescObserver?.unobserve(ent.target); enqueue(ent.target); }
        }
      }, { rootMargin: "160px 0px" });
      cards.forEach(c => mDescObserver.observe(c));
    } else {
      cards.slice(0, 6).forEach(enqueue);
    }
  };

  function parseLocalLlmDisplay(id, meta) {
    const raw = String(id || "").split(/[\\/]/).pop().replace(/\.gguf$/i, "");
    const parts = raw.replace(/[-_]+/g, " ").trim();
    const quantMatch = raw.match(/(?:^|[-_.])((?:I?Q\d+(?:_[A-Z0-9]+)*|F16|BF16|FP8))(?:$|[-_.])/i);
    const paramMatch = raw.match(/(?:^|[-_.])(\d+(?:\.\d+)?[BM])(?:$|[-_.])/i);
    const words = parts.split(/\s+/).filter(Boolean);
    const mono = words.length >= 2 ? (words[0][0] + words[1][0]).toUpperCase() : (words[0] || "LM").slice(0, 2).toUpperCase();
    const sizeBytes = Number(meta?.size) || 0;
    const infoBits = [
      paramMatch ? paramMatch[1].toUpperCase() : "",
      quantMatch ? quantMatch[1].toUpperCase() : "",
      sizeBytes > 0 ? size(sizeBytes) : "",
    ].filter(Boolean);
    return {
      title: parts || id,
      mono,
      metaLine: infoBits.join(" · ") || "GGUF",
      repo: String(meta?.repo || ""),
    };
  }

  const readNumPref = (key, def) => {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return def;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : def;
    } catch { return def; }
  };
  let localLimit = readNumPref("sl_multitasker_llm_limit", 12);
  let repoLimit = readNumPref("sl_multitasker_m_limit", 0);
  let llmSelectMode = false;
  const llmSelected = new Set();
  const llmPicksCache = new Map();
  let llmPickCat = "trending", llmPicksOpen = true, llmPicksHideInstalled = false, llmPicksReqToken = 0;
  try {
    llmPickCat = localStorage.getItem("sl_multitasker_llm_pick_cat") || "trending";
    llmPicksOpen = localStorage.getItem("sl_multitasker_llm_picks_open") !== "0";
    llmPicksHideInstalled = localStorage.getItem("sl_multitasker_llm_picks_hide") === "1";
  } catch {}
  const LLM_PICKS_TTL_MS = 10 * 60 * 1000;

  function renderLlmPicksShell(cat, state = "loading", payload = null) {
    const box = el("m-llm-picks");
    if (!box) return;
    const picksApi = window.SLMultitaskerPicks;
    const specs = picksApi?.LLM_CATEGORY_SPECS || [
      { id: "trending", label: "Trending", sort: "trendingScore", q: "" },
    ];
    const spec = specs.find(s => s.id === cat) || specs[0];
    const localNames = local.map(m => m.id);
    const pcAdvice = picksApi?.recommendLlmForPc?.(hw, spec.id) || null;
    const raw = Array.isArray(payload?.items) ? payload.items : [];
    const enriched = raw.map(r => {
      const fit = picksApi?.scoreLlmPickForPc?.(r, hw)
        || picksApi?.estimateLlmPickFit?.(r, hw)
        || { tag: "", paramsB: 0, estGB: 0, isBestForPc: false, rank: 5 };
      const installed = picksApi?.isPickInstalled?.({ title: r.title, id: r.id, repo: r.id }, localNames) || false;
      return { ...r, fit, installed };
    });
    if (hw) {
      enriched.sort((a, b) => {
        if (a.installed !== b.installed) return a.installed ? 1 : -1;
        return (a.fit.rank ?? 5) - (b.fit.rank ?? 5);
      });
    }
    const shown = llmPicksHideInstalled ? enriched.filter(r => !r.installed) : enriched;
    const tabsHtml = specs.map(s => `<button type="button" class="chip" data-llm-pick-cat="${esc(s.id)}" aria-pressed="${s.id === spec.id}" title="${esc(s.tip || s.label)}">${esc(s.label)}</button>`).join("");

    const pcBarHtml = llmPicksOpen && pcAdvice
      ? `<div class="picks-pc-bar">
          <div class="picks-pc-head">
            <span><b>${esc(pcAdvice.headline)}</b></span>
          </div>
          <div class="picks-pc-tip">${esc(pcAdvice.catTip ? `${pcAdvice.catTip} · ${pcAdvice.quantTip}` : pcAdvice.quantTip)}</div>
        </div>`
      : "";

    let bodyHtml = "";
    if (!llmPicksOpen) {
      bodyHtml = "";
    } else if (state === "loading") {
      bodyHtml = `<div class="picks-grid">${Array.from({ length: 4 }, () => `<div class="pick-card is-skel"><div class="pick-skel-line" style="width:65%"></div><div class="pick-skel-line" style="width:42%"></div></div>`).join("")}</div>`;
    } else if (!shown.length) {
      bodyHtml = `<div class="dim" style="font-size:12px;padding:6px 2px">${enriched.length ? "All top picks in this category are already installed." : "Could not fetch live picks from Hugging Face right now. Try Refresh."}</div>`;
    } else {
      bodyHtml = `<div class="picks-grid">${shown.slice(0, 6).map(r => {
        const isBest = Boolean(r.fit.isBestForPc && !r.installed);
        const fitCls = r.fit.tag === "GPU" ? (isBest ? "is-best" : "is-gpu") : r.fit.tag === "RAM" ? "is-ram" : r.fit.tag === "TIGHT" ? "is-tight" : r.fit.tag === "HEAVY" ? "is-heavy" : "";
        const badgeText = r.installed ? "Installed" : (isBest ? "Best for PC" : r.fit.tag);
        const stats = [
          r.author ? esc(r.author) : "",
          r.fit.paramsB ? `${Math.round(r.fit.paramsB * 10) / 10}B` : "",
          r.downloads ? `↓ ${compact(r.downloads)}` : "",
          r.likes ? `♥ ${compact(r.likes)}` : "",
        ].filter(Boolean).join(" · ");
        return `<div class="pick-card is-text${r.installed ? " is-installed" : ""}${isBest ? " is-best" : ""}">
          <div class="pick-mono" aria-hidden="true">${esc(r.title.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "LM")}</div>
          <div class="pick-body">
            <div class="pick-title-row">
              <b class="pick-title" title="${esc(r.id)}">${esc(r.title)}</b>
              ${badgeText ? `<span class="pick-badge ${r.installed ? "is-ok" : fitCls}" title="${r.fit.estGB ? `~${r.fit.estGB} GB est. at Q4` : ""}">${esc(badgeText)}</span>` : ""}
            </div>
            <div class="pick-meta">${stats || "GGUF"}</div>
            <div class="pick-acts">
              <button type="button" class="${r.installed ? "quiet" : "main-btn"}" data-llm-pick-get="${esc(r.id)}">${r.installed ? "View" : "Get"}</button>
              <a class="src-ext-link" href="${esc(r.url)}" target="_blank" rel="noopener">Source</a>
            </div>
          </div>
        </div>`;
      }).join("")}</div>`;
    }
    box.innerHTML = `
      <div class="picks-head">
        <button type="button" class="picks-toggle" data-llm-picks-toggle="1" aria-expanded="${llmPicksOpen}">
          <span class="m-sec-chev" aria-hidden="true">${llmPicksOpen ? "▾" : "▸"}</span>
          <span>Best LLM picks · <b>${esc(spec.label)}</b></span>
          <span class="dim" style="font-weight:400;font-size:11.5px"> · Hugging Face GGUF</span>
        </button>
        <div class="picks-controls">
          <label class="cm-check" style="font-size:11.5px"><input type="checkbox" data-llm-picks-hide="1" ${llmPicksHideInstalled ? "checked" : ""}>Hide installed</label>
          <button type="button" class="quiet" data-llm-picks-refresh="1" style="padding:2px 8px;font-size:11.5px">Refresh</button>
          <button type="button" class="quiet" data-llm-picks-all="1" style="padding:2px 8px;font-size:11.5px">Browse all →</button>
        </div>
      </div>
      ${llmPicksOpen ? `<div class="picks-tabs row">${tabsHtml}</div>` : ""}
      ${pcBarHtml}
      ${bodyHtml}
    `;
  }

  async function loadLlmPicks(cat = "trending", force = false) {
    const spec = window.SLMultitaskerPicks?.getLlmCategorySpec?.(cat) || { id: "trending", label: "Trending", sort: "trendingScore", q: "" };
    llmPickCat = spec.id;
    const cached = !force ? llmPicksCache.get(spec.id) : null;
    if (cached && Date.now() - cached.ts < LLM_PICKS_TTL_MS) {
      renderLlmPicksShell(spec.id, "ready", cached);
      return;
    }
    const myTok = ++llmPicksReqToken;
    renderLlmPicksShell(spec.id, "loading", null);
    const p = new URLSearchParams({ filter: "gguf", sort: spec.sort || "trendingScore", limit: "16" });
    if (spec.q) p.set("search", spec.q);
    for (const x of ["gguf", "downloads", "likes", "lastModified"]) p.append("expand[]", x);
    let items = [];
    try {
      const r = await fetch("https://huggingface.co/api/models?" + p.toString());
      if (r.ok) {
        const found = await r.json();
        if (Array.isArray(found)) {
          items = found.filter(m => {
            if (!m?.id) return false;
            if (spec.maxParamsB) {
              const pb = window.SLMultitaskerPicks?.parseParamBillions?.(m) || 0;
              if (pb > spec.maxParamsB) return false;
            }
            return true;
          }).slice(0, 8).map(m => {
            const id = String(m.id);
            return {
              id,
              title: id.split("/").pop().replace(/-GGUF$/i, "").replace(/[-_]+/g, " "),
              author: id.includes("/") ? id.split("/")[0] : "",
              downloads: Number(m.downloads) || 0,
              likes: Number(m.likes) || 0,
              gguf: m.gguf || null,
              url: `https://huggingface.co/${encodeURIComponent(id).replace(/%2F/g, "/")}`,
            };
          });
        }
      }
    } catch {}
    if (myTok !== llmPicksReqToken) return;
    const payload = { ts: Date.now(), items };
    if (items.length) llmPicksCache.set(spec.id, payload);
    renderLlmPicksShell(spec.id, "ready", payload);
  }

  el("m-llm-picks")?.addEventListener("change", e => {
    const chk = e.target.closest?.("input[data-llm-picks-hide]");
    if (!chk) return;
    llmPicksHideInstalled = chk.checked;
    try { localStorage.setItem("sl_multitasker_llm_picks_hide", llmPicksHideInstalled ? "1" : "0"); } catch {}
    const cached = llmPicksCache.get(llmPickCat);
    renderLlmPicksShell(llmPickCat, cached ? "ready" : "loading", cached || null);
  });
  el("m-llm-picks")?.addEventListener("click", e => {
    const btn = e.target.closest?.("button");
    if (!btn) return;
    if (btn.dataset.llmPickCat) {
      llmPickCat = btn.dataset.llmPickCat;
      try { localStorage.setItem("sl_multitasker_llm_pick_cat", llmPickCat); } catch {}
      llmPicksOpen = true;
      loadLlmPicks(llmPickCat, false);
      return;
    }
    if (btn.dataset.llmPicksToggle) {
      llmPicksOpen = !llmPicksOpen;
      try { localStorage.setItem("sl_multitasker_llm_picks_open", llmPicksOpen ? "1" : "0"); } catch {}
      const cached = llmPicksCache.get(llmPickCat);
      if (llmPicksOpen && !cached) loadLlmPicks(llmPickCat, false);
      else renderLlmPicksShell(llmPickCat, cached ? "ready" : "loading", cached || null);
      return;
    }
    if (btn.dataset.llmPicksRefresh) {
      llmPicksOpen = true;
      loadLlmPicks(llmPickCat, true);
      return;
    }
    if (btn.dataset.llmPicksAll || btn.dataset.llmPickGet) {
      const spec = window.SLMultitaskerPicks?.getLlmCategorySpec?.(llmPickCat);
      window.SLMultitaskerSources?.switchSource?.("hf-gguf");
      if (btn.dataset.llmPickGet) {
        if (el("m-q")) el("m-q").value = btn.dataset.llmPickGet;
        if (el("m-sort")) el("m-sort").value = "downloads";
      } else if (spec) {
        if (el("m-q")) el("m-q").value = spec.q || "";
        if (el("m-sort")) el("m-sort").value = spec.sort || "trendingScore";
      }
      el("src-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
      search(false);
    }
  });

  function getLlmByteSize(id, found) {
    const metaSize = Number(found?.meta?.size) || 0;
    if (metaSize > 0) return metaSize;
    const sizes = hw?.installedSizes;
    if (!sizes || typeof sizes !== "object") return 0;
    if (found?.fn && Number(sizes[found.fn]) > 0) return Number(sizes[found.fn]);
    if (Number(sizes[id]) > 0) return Number(sizes[id]);
    if (Number(sizes[id + ".gguf"]) > 0) return Number(sizes[id + ".gguf"]);
    const base = String(id || "").split(/[\\/]/).pop().toLowerCase();
    for (const [k, v] of Object.entries(sizes)) {
      if (k.toLowerCase() === base || k.replace(/\.gguf$/i, "").toLowerCase() === base) return Number(v) || 0;
    }
    return 0;
  }

  function resolveLlmTarget(id) {
    const m = local.find(x => x.id === id);
    const found = findInstalledMeta(id);
    const rawFn = found?.fn || String(id || "").split(/[\\/]/).pop();
    const fn = rawFn && !/\.gguf$/i.test(rawFn) ? `${rawFn}.gguf` : rawFn;
    const info = parseLocalLlmDisplay(id, found?.meta);
    const bytes = getLlmByteSize(id, found);
    const isLoaded = Boolean(m && (!router || m.status?.value === "loaded"));
    return { id, fn, display: info.title || fn || id, bytes, isLoaded };
  }

  function openBulkDeleteModal({ title, desc, warn, items = [], confirmLabel, onConfirm }) {
    const dlg = el("m-bulk-del-box");
    const tEl = el("m-bd-title");
    const dEl = el("m-bd-desc");
    const wEl = el("m-bd-warn");
    const lEl = el("m-bulk-del-list");
    const cancelBtn = el("m-bd-cancel");
    const okBtn = el("m-bd-confirm");
    if (!dlg || !tEl || !dEl || !lEl || !cancelBtn || !okBtn) {
      if (!window.confirm(`${title || "Delete selected models?"}\n\n${items.map(i => i.name).join("\n")}`)) return;
      Promise.resolve(onConfirm?.()).catch(err => window.SLMultitasker?.toast?.(err?.message || "Delete failed"));
      return;
    }
    tEl.textContent = title || `Delete ${items.length} selected model${items.length === 1 ? "" : "s"}?`;
    dEl.textContent = desc || "These files will be permanently removed from disk.";
    if (wEl) {
      wEl.hidden = !warn;
      wEl.textContent = warn || "";
    }
    lEl.innerHTML = items.map(it => {
      const sz = Number(it.size) > 0 ? size(Number(it.size)) : "—";
      const label = it.sub ? `${it.name} (${it.sub})` : it.name;
      return `<div class="m-bulk-del-item"><span title="${esc(label)}">${esc(label)}</span><span class="dim" style="flex:none">${esc(sz)}</span></div>`;
    }).join("");
    const baseConfirm = confirmLabel || (items.length === 1 ? "Delete permanently" : `Delete ${items.length} permanently`);
    okBtn.textContent = baseConfirm;
    okBtn.disabled = false;
    cancelBtn.disabled = false;
    let running = false;
    const closeDlg = () => { if (!running && dlg.open) dlg.close(); };
    cancelBtn.onclick = closeDlg;
    dlg.oncancel = e => { if (running) e.preventDefault(); };
    dlg.onclick = e => { if (e.target === dlg) closeDlg(); };
    okBtn.onclick = async () => {
      if (running) return;
      running = true;
      okBtn.disabled = true;
      cancelBtn.disabled = true;
      okBtn.textContent = "Deleting…";
      try {
        await onConfirm?.();
        running = false;
        if (dlg.open) dlg.close();
      } catch (err) {
        running = false;
        okBtn.disabled = false;
        cancelBtn.disabled = false;
        okBtn.textContent = baseConfirm;
        window.SLMultitasker?.toast?.(err?.message || "Delete failed");
      }
    };
    if (!dlg.open) dlg.showModal();
  }

  function triggerLlmBulkDelete(ids) {
    const uniqueIds = [...new Set((ids || []).filter(Boolean))];
    if (!uniqueIds.length) return;
    const targets = uniqueIds.map(resolveLlmTarget);
    const totalBytes = targets.reduce((s, t) => s + (t.bytes || 0), 0);
    const loadedTargets = targets.filter(t => t.isLoaded);
    const warn = loadedTargets.length
      ? (router
        ? `${loadedTargets.length === 1 ? `"${loadedTargets[0].display}" is` : `${loadedTargets.length} selected models are`} currently loaded in memory and will be unloaded before deleting.`
        : "Your single-model server is currently running without router mode — stop it if deletion fails due to a file lock.")
      : "";
    openBulkDeleteModal({
      title: `Delete ${targets.length} local LLM${targets.length === 1 ? "" : "s"}?`,
      desc: `Permanently delete ${targets.length} file${targets.length === 1 ? "" : "s"}${totalBytes > 0 ? ` and free ${size(totalBytes)}` : ""} from your models folder. This cannot be undone.`,
      warn,
      items: targets.map(t => ({ name: t.fn, sub: t.isLoaded ? "loaded" : "", size: t.bytes })),
      confirmLabel: targets.length === 1 ? "Delete permanently" : `Delete ${targets.length} (${totalBytes > 0 ? size(totalBytes) : "files"})`,
      onConfirm: async () => {
        if (router) {
          for (const t of loadedTargets) {
            await change(t.id, false).catch(() => {});
          }
        }
        const res = await helper("/models/delete", { names: targets.map(t => t.fn) });
        const deleted = Array.isArray(res?.deleted) ? res.deleted : [];
        const failed = Array.isArray(res?.failed) ? res.failed : [];
        const freed = Number(res?.freedBytes) || 0;
        const deletedSet = new Set(deleted.map(x => String(typeof x === "object" && x ? x.name || x.path || "" : x).toLowerCase()).filter(Boolean));
        for (const t of targets) {
          if (deletedSet.has(t.fn.toLowerCase()) || deletedSet.has(t.id.toLowerCase())) llmSelected.delete(t.id);
        }
        if (!llmSelected.size && deleted.length) llmSelectMode = false;
        await refreshLocal();
        await loadInfo();
        if (deleted.length) {
          window.SLMultitasker?.toast?.(`Deleted ${deleted.length} LLM${deleted.length === 1 ? "" : "s"}${freed > 0 ? ` · ${size(freed)} freed` : ""}`);
        }
        if (failed.length) {
          window.SLMultitasker?.toast?.(`${failed.length} failed: ${failed[0].error || "unknown error"}`);
        }
      },
    });
  }

  const loadCollapsePrefs = () => {
    try { return JSON.parse(localStorage.getItem("sl_multitasker_m_collapse") || "{}") || {}; } catch { return {}; }
  };
  const applyCollapseState = () => {
    const prefs = loadCollapsePrefs();
    document.querySelectorAll("[data-m-collapse]").forEach(btn => {
      const key = btn.getAttribute("data-m-collapse");
      const target = el(btn.getAttribute("aria-controls") || "");
      const collapsed = Boolean(prefs[key]);
      btn.setAttribute("aria-expanded", String(!collapsed));
      if (target) target.hidden = collapsed;
    });
  };
  document.addEventListener("click", e => {
    const btn = e.target instanceof Element ? e.target.closest("[data-m-collapse]") : null;
    if (!btn) return;
    const key = btn.getAttribute("data-m-collapse");
    const target = el(btn.getAttribute("aria-controls") || "");
    const prefs = loadCollapsePrefs();
    const nextCollapsed = btn.getAttribute("aria-expanded") !== "false";
    prefs[key] = nextCollapsed;
    try { localStorage.setItem("sl_multitasker_m_collapse", JSON.stringify(prefs)); } catch {}
    btn.setAttribute("aria-expanded", String(!nextCollapsed));
    if (target) target.hidden = nextCollapsed;
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", applyCollapseState);
  else applyCollapseState();

  // ---------- speed test: speedup.py finds the fastest way for a model to write ahead ----------
  async function pollSpeed() {
    clearTimeout(speedTimer);
    const was = speed.running;
    try { speed = await helper("/speedup"); } catch { if (was) speedTimer = setTimeout(pollSpeed, 3000); return; }
    if (speed.running) {
      if (!busy) { busy = "speed test"; lock(); state.textContent = busy; }
      speedTimer = setTimeout(pollSpeed, 1500);
      const line = el("m-speed");
      if (was && line) { line.querySelector("span").textContent = speedLine(); return; }
    } else if (was) {
      if (busy === "speed test") busy = false;
      toast(speed.error ? "Speed test stopped: " + speed.error : "Speed test finished");
      await refreshLocal();
    }
    renderInstalled();
  }
  const speedLine = () => `Speeding up ${speed.model}. ${speed.step}${speed.left ? ` · ${speed.left} more after this` : ""}`;
  function speedResult(id) {
    const r = speed.results?.[id];
    if (!r) return "";
    const text = r.error ? `Speed test failed: ${r.error}`
      : r.way ? `${r.before} → ${r.after} tokens per second with ${r.way}`
      : `${r.before} tokens per second. ${r.tried ? "Nothing tested was faster." : "No add-on found. Only repeated text is sped up."}`;
    return `<div class="m-local-meta" data-speed-result="1">${esc(text)}${r.note ? ` ${esc(r.note)}.` : ""}</div>`;
  }
  async function startSpeed(ids) {
    if (busy || generating()) { toast("Wait for the current action to finish."); return; }
    const many = ids.length > 1 ? `${ids.length} models` : ids[0];
    if (!confirm(`Speed up ${many}?\n\nThe app looks on Hugging Face for a small add-on for each model and downloads it (often under 1 GB). It then loads the model a few times and keeps the fastest settings. This can take several minutes per model, and you can't chat meanwhile.`)) return;
    try { await helper("/speedup", { models: ids }); } catch (e) { toast(e.message); }
    await pollSpeed();
  }

  function renderInstalled() {
    if (!started) return;
    const toHydrate = [];
    const box = el("m-local");
    const cntBadge = el("m-cnt-llms");
    if (cntBadge) {
      cntBadge.hidden = !local.length;
      cntBadge.textContent = local.length ? `${local.length} ${local.length === 1 ? "model" : "models"}` : "";
    }
    if (!local.length) {
      llmSelectMode = false;
      llmSelected.clear();
      box.innerHTML = `<div class="dim">No models installed yet. Pick one below.</div>`;
      return;
    }
    const validIds = new Set(local.map(m => m.id));
    for (const id of [...llmSelected]) {
      if (!validIds.has(id)) llmSelected.delete(id);
    }
    const loadedCount = local.filter(m => !router || m.status?.value === "loaded").length;
    const limitSel = `<label class="m-limit-ctl">Show <select id="m-local-limit" aria-label="How many installed LLMs to show">${[4, 6, 12, 24, 0].map(n => `<option value="${n}" ${localLimit === n ? "selected" : ""}>${n || "All"}</option>`).join("")}</select></label>`;
    const selToggleBtn = `<button type="button" class="quiet m-local-sel-toggle" data-llm-sel-toggle="1" aria-pressed="${llmSelectMode}" style="padding:2px 8px;font-size:11.5px">${llmSelectMode ? "Done" : "Select"}</button>`;
    const summaryHtml = `<div class="m-local-summary"><span><b>${local.length}</b> ${local.length === 1 ? "model" : "models"} installed</span><span class="row" style="gap:8px;flex-wrap:wrap"><span>${loadedCount ? `${loadedCount} active in memory` : "Ready to load"}</span>${limitSel}${selToggleBtn}${router ? `<button type="button" class="quiet" id="m-speed-all" data-speed-all="1" style="padding:2px 8px;font-size:11.5px" ${busy || generating() ? "disabled" : ""}>Speed up all</button>` : ""}<button type="button" class="quiet" data-llm-fetch="1" style="padding:2px 8px;font-size:11.5px">Fetch info</button></span></div>${speed.running ? `<div class="m-local-summary" id="m-speed" role="status"><span>${esc(speedLine())}</span><button type="button" data-speed-stop="1">Stop</button></div>` : ""}`;
    const visibleLocal = localLimit > 0 ? local.slice(0, localLimit) : local;
    let bulkBarHtml = "";
    if (llmSelectMode) {
      const selCount = llmSelected.size;
      const selBytes = [...llmSelected].reduce((s, id) => s + getLlmByteSize(id, findInstalledMeta(id)), 0);
      bulkBarHtml = `<div class="m-bulk-bar" id="m-llm-bulk-bar">
        <span><b>${selCount}</b> selected${selBytes > 0 ? ` · ${size(selBytes)}` : ""}</span>
        <button type="button" class="quiet" data-llm-sel-vis="1">Select visible</button>
        ${local.length > visibleLocal.length ? `<button type="button" class="quiet" data-llm-sel-all="1">Select all (${local.length})</button>` : ""}
        <button type="button" class="quiet" data-llm-sel-clear="1" ${selCount ? "" : "disabled"}>Clear</button>
        <button type="button" class="m-bulk-del-btn" data-llm-sel-del="1" style="margin-left:auto" ${selCount ? "" : "disabled"}>Delete selected${selCount ? ` (${selCount})` : ""}</button>
        <button type="button" class="quiet" data-llm-sel-toggle="1">Done</button>
      </div>`;
    }
    const cardsHtml = visibleLocal.map(m => {
      const on = !router || m.status?.value === "loaded";
      const isSel = llmSelected.has(m.id);
      const found = findInstalledMeta(m.id);
      const cachedInfo = mDescCache.get(`llmi:${m.id}`) || null;
      const desc = found?.meta?.description || cachedInfo?.description || "";
      const info = parseLocalLlmDisplay(m.id, found?.meta);
      const effRepo = info.repo || cachedInfo?.repo || "";
      const gl = window.SLMultitaskerSafety?.termBtnHTML;
      const metaPartsHtml = [
        ...(String(info.metaLine || "").split(" · ").filter(Boolean).map(p => gl ? gl(p) : esc(p))),
        cachedInfo?.author ? esc(`by ${cachedInfo.author}`) : "",
        cachedInfo?.downloads ? esc(`↓ ${compact(cachedInfo.downloads)}`) : "",
        cachedInfo?.likes ? esc(`♥ ${compact(cachedInfo.likes)}`) : "",
      ].filter(Boolean).join(" · ");
      if (!cachedInfo && !mDescInflight.has(`llmi:${m.id}`) && !mDescCache.has(`llmi:${m.id}`)) {
        toHydrate.push({ id: m.id, fn: found?.fn || m.id, repo: info.repo });
      }
      const stateText = on ? "● ACTIVE" : "READY";
      const repoUrl = effRepo && /^[\w.-]+\/[\w.-]+$/.test(effRepo) ? `https://huggingface.co/${encodeURIComponent(effRepo).replace(/%2F/g, "/")}` : "";
      const chkHtml = llmSelectMode ? `<label class="m-sel-chk" title="Select ${esc(info.title)}"><input type="checkbox" data-llm-chk="${esc(m.id)}" ${isSel ? "checked" : ""}></label>` : "";
      return `<article class="m-local-card${on ? " is-loaded" : ""}${llmSelectMode ? " is-selecting" : ""}${llmSelectMode && isSel ? " is-selected" : ""}" data-llm-id="${esc(m.id)}" data-llm-on="${on ? "1" : "0"}" data-llm-url="${esc(repoUrl)}">
        <div class="m-local-head">
          ${chkHtml}
          <div class="m-local-tile" aria-hidden="true">${esc(info.mono)}</div>
          <div class="m-local-info">
            <div class="m-local-title-row">
              <b class="m-local-name grow" title="${esc(m.id)}">${esc(info.title)}</b>
              <span class="m-local-state${on ? "" : " idle"}">${stateText}</span>
            </div>
            <div class="m-local-meta">${metaPartsHtml}</div>
            ${speedResult(m.id)}
            <div class="m-local-id" title="${esc(m.id)}">${esc(effRepo || m.id)}</div>
          </div>
        </div>
        ${desc ? renderMDescBlock(desc, `llm:${m.id}`, "m-desc m-local-desc") : ""}
        <div class="m-local-foot">
          ${router ? `<button type="button" class="${on ? "" : "main-btn"}" data-${on ? "unload" : "load"}="${esc(m.id)}" ${busy || generating() ? "disabled" : ""}>${on ? "Unload" : "Load"}</button>
          <button type="button" data-speed="${esc(m.id)}" ${busy || generating() ? "disabled" : ""}>${speed.results?.[m.id] ? "Test speed again" : "Speed up"}</button>` : ""}
          ${repoUrl ? `<a class="src-ext-link" href="${repoUrl}" target="_blank" rel="noopener" style="margin-left:auto;font-size:11.5px">Source</a>` : ""}
        </div>
      </article>`;
    }).join("");
    const hiddenLocal = Math.max(0, local.length - visibleLocal.length);
    const footHtml = hiddenLocal > 0
      ? `<div class="m-limit-bar"><span>Showing ${visibleLocal.length} of ${local.length} installed models</span><span class="row" style="gap:6px"><button type="button" class="quiet" data-local-more="1">Show ${Math.min(12, hiddenLocal)} more</button><button type="button" class="quiet" data-local-all="1">Show all</button></span></div>`
      : "";
    box.innerHTML = `${summaryHtml}${bulkBarHtml}<div class="m-local-grid">${cardsHtml}</div>${footHtml}`;
    const sel = el("m-local-limit");
    if (sel) {
      sel.onchange = () => {
        localLimit = Number(sel.value) || 0;
        try { localStorage.setItem("sl_multitasker_llm_limit", String(localLimit)); } catch {}
        renderInstalled();
      };
    }
    for (const item of toHydrate.slice(0, 4)) {
      const ck = `llmi:${item.id}`;
      mDescInflight.add(ck);
      const qs = new URLSearchParams({ name: item.fn });
      if (item.repo) qs.set("repo", item.repo);
      helper(`/sources/llm-info?${qs.toString()}`)
        .then(res => {
          if (res?.ok) {
            const clean = {
              repo: String(res.repo || ""),
              author: String(res.author || ""),
              downloads: Number(res.downloads) || 0,
              likes: Number(res.likes) || 0,
              description: cleanMDesc(res.description || "", 1000),
            };
            mDescCache.set(ck, clean);
            if (hw?.installedMeta?.[item.fn] && clean.description) hw.installedMeta[item.fn].description = clean.description;
            renderInstalled();
          } else {
            mDescCache.set(ck, { notFound: true });
          }
        })
        .catch(() => { mDescCache.set(ck, { notFound: true }); })
        .finally(() => mDescInflight.delete(ck));
    }
  }
  el("m-local").addEventListener("change", e => {
    const chk = e.target.closest?.("input[data-llm-chk]");
    if (!chk) return;
    const id = chk.dataset.llmChk;
    if (chk.checked) llmSelected.add(id); else llmSelected.delete(id);
    renderInstalled();
  });
  el("m-local").onclick = e => {
    const b = e.target.closest("button");
    if (b) {
      if (b.dataset.llmSelToggle) {
        llmSelectMode = !llmSelectMode;
        if (!llmSelectMode) llmSelected.clear();
        renderInstalled();
        return;
      }
      if (b.dataset.speed) { startSpeed([b.dataset.speed]); return; }
      if (b.dataset.speedAll) {
        const fresh = local.filter(m => { const r = speed.results?.[m.id]; return !r || r.error || r.note; });
        startSpeed((fresh.length ? fresh : local).map(m => m.id));
        return;
      }
      if (b.dataset.speedStop) { b.disabled = true; helper("/speedup/stop", {}).catch(e => toast(e.message)); return; }
      if (b.dataset.llmSelVis) {
        const vis = localLimit > 0 ? local.slice(0, localLimit) : local;
        for (const m of vis) llmSelected.add(m.id);
        renderInstalled();
        return;
      }
      if (b.dataset.llmSelAll) {
        for (const m of local) llmSelected.add(m.id);
        renderInstalled();
        return;
      }
      if (b.dataset.llmSelClear) {
        llmSelected.clear();
        renderInstalled();
        return;
      }
      if (b.dataset.llmSelDel) {
        triggerLlmBulkDelete([...llmSelected]);
        return;
      }
      if (b.dataset.localMore) {
        localLimit = Math.min(local.length, (localLimit || 12) + 12);
        try { localStorage.setItem("sl_multitasker_llm_limit", String(localLimit)); } catch {}
        renderInstalled();
        return;
      }
      if (b.dataset.localAll) {
        localLimit = 0;
        try { localStorage.setItem("sl_multitasker_llm_limit", "0"); } catch {}
        renderInstalled();
        return;
      }
      if (b.dataset.llmFetch) {
        for (const m of local) mDescCache.delete(`llmi:${m.id}`);
        renderInstalled();
        return;
      }
      if (b.dataset.toggleDesc != null) {
        const k = b.dataset.toggleDesc;
        const txt = b.closest(".m-desc-wrap")?.querySelector(".m-desc");
        const exp = !mExpDescs.has(k);
        if (exp) mExpDescs.add(k); else mExpDescs.delete(k);
        if (txt) txt.classList.toggle("expanded", exp);
        b.textContent = exp ? "Show less" : "Read more";
        return;
      }
      const { load, unload } = b.dataset;
      if (load) {
        const wantLoad = async () => { await change(load, true); renderInstalled(); };
        if (window.SLMultitaskerQoL?.guardVram) {
          window.SLMultitaskerQoL.guardVram({ target: "llm", label: load.split(/[\\/]/).pop() || load, onContinue: wantLoad });
        } else {
          wantLoad();
        }
        return;
      }
      if (unload) change(unload, false);
      renderInstalled();
      return;
    }
    if (llmSelectMode && !e.target.closest("a, input, label.m-sel-chk, select")) {
      const card = e.target.closest(".m-local-card[data-llm-id]");
      if (card) {
        const id = card.dataset.llmId;
        if (llmSelected.has(id)) llmSelected.delete(id); else llmSelected.add(id);
        renderInstalled();
      }
    }
  };
  el("m-local")?.addEventListener("contextmenu", e => {
    const card = e.target.closest?.(".m-local-card[data-llm-id]");
    if (!card || !window.SLMultitaskerQoL?.openContextMenu) return;
    e.preventDefault();
    const mid = card.dataset.llmId;
    const isOn = card.dataset.llmOn === "1";
    const url = card.dataset.llmUrl || "";
    const items = [];
    if (router) {
      items.push(isOn
        ? { label: "Unload from VRAM", run: () => change(mid, false) }
        : { label: "Load model", run: () => card.querySelector("[data-load]")?.click() });
    }
    items.push({ label: "Copy model ID", run: () => navigator.clipboard?.writeText(mid).then(() => window.SLMultitasker?.toast?.("Model ID copied")) });
    if (url) items.push({ label: "Open Hugging Face page", run: () => (window.SLMultitaskerSources?.openExternalUrl ? window.SLMultitaskerSources.openExternalUrl(url) : window.open(url, "_blank", "noopener")) });
    items.push({ label: "Delete file…", run: () => triggerLlmBulkDelete([mid]) });
    window.SLMultitaskerQoL.openContextMenu(e.clientX, e.clientY, items);
  });
  async function search(more) {
    const my = more ? token : ++token;
    if (!more) { repos = []; next = ""; filter.clear(); window.SLMultitaskerSafety?.clearSafetyFilter?.(safetyFilter); }
    el("m-msg").textContent = "Searching Hugging Face…";
    const p = new URLSearchParams({ filter: "gguf", sort: el("m-sort").value, limit: "20" }), q = el("m-q").value.trim();
    if (q) p.set("search", q);
    for (const x of ["gguf", "gated", "downloads", "likes", "lastModified", "pipeline_tag", "tags"]) p.append("expand[]", x);
    try {
      const r = await fetch(more ? next : "https://huggingface.co/api/models?" + p);
      if (!r.ok) throw new Error(r.status === 429 ? "too many requests, wait a few minutes" : `HTTP ${r.status}`);
      const found = await r.json();
      if (my !== token) return;
      next = (r.headers.get("Link") || "").match(/<(https:\/\/huggingface\.co\/[^>]+)>;\s*rel="next"/)?.[1] || "";
      repos.push(...found.filter(m => !repos.some(x => x.id === m.id)));
      const queue = found.filter(m => !trees.has(m.id)); renderRepos();
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let m; (m = queue.shift()) && my === token;) {
          try {
            const t = await fetch(`https://huggingface.co/api/models/${m.id}/tree/main?recursive=true`);
            if (t.ok) {
              const rawTree = await t.json();
              if (Array.isArray(rawTree) && rawTree.some(f => /^readme\.md$/i.test(String(f?.path || "")))) mHasReadme.add(m.id);
              trees.set(m.id, groupFiles(rawTree, m.gguf?.total));
            } else {
              trees.set(m.id, []);
            }
          } catch { trees.set(m.id, []); }
          if (my === token) renderRepos();
        }
      }));
      if (my !== token) return;
      const fresh = new Set(found.map(m => m.id));   // earlier pages stay where they are
      repos = [...repos.filter(m => !fresh.has(m.id)), ...byFit(repos.filter(m => fresh.has(m.id)), m => repoTag(m))];
      renderRepos();
    } catch (e) { if (my === token) el("m-msg").textContent = "Search failed: " + e.message; }
  }
  const parseBound = v => { const s = String(v ?? "").trim(); if (!s) return null; const n = Number(s); return Number.isFinite(n) && n >= 0 ? n : null; };
  const readRangeFilter = () => {
    const sp = el("m-size-preset")?.value || "", pp = el("m-param-preset")?.value || "";
    const pair = (preset, minId, maxId) => {
      if (preset === "custom") return [parseBound(el(minId)?.value), parseBound(el(maxId)?.value)];
      if (!preset) return [null, null];
      const [lo, hi] = preset.split("-");
      return [lo ? Number(lo) : null, hi ? Number(hi) : null];
    };
    const [sizeMinGB, sizeMaxGB] = pair(sp, "m-size-min", "m-size-max");
    const [paramMinB, paramMaxB] = pair(pp, "m-param-min", "m-param-max");
    return { sizeMinGB, sizeMaxGB, paramMinB, paramMaxB, hasSize: sizeMinGB != null || sizeMaxGB != null, hasParam: paramMinB != null || paramMaxB != null };
  };
  const syncRangeUI = () => {
    if (el("m-size-custom")) el("m-size-custom").hidden = el("m-size-preset")?.value !== "custom";
    if (el("m-param-custom")) el("m-param-custom").hidden = el("m-param-preset")?.value !== "custom";
  };
  const repoTag = (m, rf) => {
    const g = trees.get(m.id);
    if (!g) return "UNKNOWN";
    const pool = rf?.hasSize ? matchingVersions(g, rf.sizeMinGB, rf.sizeMaxGB) : g;
    const b = bestFile(pool.length ? pool : g, hw);
    return b ? fitTag(b.size, hw) : "UNKNOWN";
  };
  const Safety = () => window.SLMultitaskerSafety;
  const safetyFilter = { group: "", subs: new Set() };
  const classifyRepo = m => {
    const s = Safety();
    if (!s) return null;
    const [org, ...rest] = String(m.id || "").split("/");
    return s.classifyModel({
      name: rest.join("/") || m.id,
      author: org,
      tags: Array.isArray(m.tags) ? m.tags : [],
      architecture: m.gguf?.architecture || "",
      pipelineTag: m.pipeline_tag || "",
      description: m.description || "",
    });
  };
  function renderRepos() {
    const s = Safety();
    const rf = readRangeFilter();
    const anyRange = rf.hasSize || rf.hasParam;
    const anySafety = Boolean(s?.hasActiveSafetyFilter?.(safetyFilter));
    const clearBtn = el("m-clear-filters");
    if (clearBtn) clearBtn.hidden = !(anyRange || filter.size || anySafety);

    const ready = repos.filter(m => trees.has(m.id)), count = {};
    const eligible = ready.filter(m => matchesModelFilter(m, trees.get(m.id), rf));
    const clsMap = new Map();
    repos.forEach(m => clsMap.set(m.id, classifyRepo(m)));
    const onHfGguf = Boolean(el("m-form") && !el("m-form").hidden);
    const sfBox = el("m-safety-filters");
    if (sfBox && s) {
      sfBox.hidden = !onHfGguf || !repos.length;
      sfBox.innerHTML = onHfGguf && repos.length ? s.buildFilterBarHTML(repos.map(m => clsMap.get(m.id)), safetyFilter) : "";
    }
    const eligibleSafety = eligible.filter(m => !s || s.matchesSafetyFilter(clsMap.get(m.id), safetyFilter));
    eligibleSafety.forEach(m => { const t = repoTag(m, rf); count[t] = (count[t] || 0) + 1; });
    if (el("m-filters")) {
      el("m-filters").hidden = !onHfGguf;
      el("m-filters").innerHTML = onHfGguf ? ORDER.filter(k => count[k]).map(k =>
        `<button class="chip" data-tag="${k}" aria-pressed="${filter.has(k)}" style="--c:${TAGS[k].color}" title="${esc(TAGS[k].tip)}">${TAGS[k].label} ${count[k]}</button>`).join("") : "";
    }
    const shown = repos.filter(m => {
      const g = trees.get(m.id);
      if (rf.hasParam && !matchesModelFilter(m, g, { paramMinB: rf.paramMinB, paramMaxB: rf.paramMaxB })) return false;
      if (rf.hasSize && (!g || !matchesModelFilter(m, g, { sizeMinGB: rf.sizeMinGB, sizeMaxGB: rf.sizeMaxGB }))) return false;
      if (s && !s.matchesSafetyFilter(clsMap.get(m.id), safetyFilter)) return false;
      if (filter.size && (!g || !filter.has(repoTag(m, rf)))) return false;
      return true;
    });
    const mLimEl = el("m-limit");
    if (mLimEl && Number(mLimEl.value) !== repoLimit) mLimEl.value = String(repoLimit);
    const visibleRepos = repoLimit > 0 ? shown.slice(0, repoLimit) : shown;
    const onlineCnt = el("m-cnt-online");
    if (onHfGguf && onlineCnt) {
      onlineCnt.hidden = !repos.length;
      onlineCnt.textContent = repos.length ? `${shown.length} shown` : "";
    }
    const filterSuffix = anyRange || filter.size || anySafety ? " matching filters" : "";
    if (el("m-msg")) {
      el("m-msg").hidden = !onHfGguf;
      el("m-msg").textContent = ready.length < repos.length
        ? `Checking sizes ${ready.length}/${repos.length}…${shown.length !== repos.length ? ` (${shown.length} matching)` : ""}`
        : repos.length ? `${visibleRepos.length < shown.length ? `Showing ${visibleRepos.length} of ${shown.length}` : `${shown.length} of ${repos.length}`} models${filterSuffix}` : "No GGUF models found.";
    }
    if (el("m-more")) el("m-more").hidden = !onHfGguf || !next;
    if (el("m-list")) el("m-list").hidden = !onHfGguf;
    if (!onHfGguf) return;
    el("m-list").innerHTML = visibleRepos.map(m => {
      const groups = trees.get(m.id);
      const matched = rf.hasSize && groups ? matchingVersions(groups, rf.sizeMinGB, rf.sizeMaxGB) : groups;
      const best = matched?.length ? bestFile(matched, hw) : (groups && bestFile(groups, hw));
      const tag = repoTag(m, rf);
      const pInfo = parseParams(m);
      const showParams = pInfo && (!best || !pInfo.count || pInfo.inferred || best.size * 8 / pInfo.count < 34);
      const paramText = showParams ? `${pInfo.inferred ? "~" : ""}${compact(pInfo.count)} params · ` : "";
      const [org, ...n] = m.id.split("/");
      const cls = clsMap.get(m.id);
      const subText = s && cls ? s.safetySubsText(cls) : "";
      const badges = [
        cls && s?.safetyBadgeHTML?.(cls),
        m.gated && note("LOGIN NEEDED", "#fb923c"),
        /image/.test(m.pipeline_tag || "") && note("VISION MODEL"),
        /moe/i.test(m.gguf?.architecture || "") && note("MoE"),
      ].filter(Boolean).join("");
      const bestLabel = rf.hasSize ? "Best match" : (tag === "TOO_BIG" ? "Smallest version" : "Best for this PC");
      const ordered = groups && rf.hasSize ? [...matched, ...groups.filter(g => !matched.includes(g))] : groups;
      const allLabel = rf.hasSize && matched && groups && matched.length < groups.length
        ? `All ${groups.length} versions (${matched.length} in size range)`
        : `All ${groups?.length || 0} versions`;
      const cardDesc = m.description || mDescCache.get(m.id) || "";
      const wantDescFetch = !cardDesc && mHasReadme.has(m.id) && !mDescCache.has(m.id);
      return `<article class="card"${wantDescFetch ? ` data-fetch-m-desc="${esc(m.id)}"` : ""}><div class="row"><div class="grow"><b>${esc(n.join("/"))}</b> <span class="dim">${esc(org)}</span></div>${groups ? tagHTML(tag) : `<span class="dim">checking…</span>`}</div>
        <div class="row dim"><span class="grow">${paramText}${compact(m.downloads)} downloads · ${compact(m.likes)} likes · ${esc((m.lastModified || "").slice(0, 10))}${subText ? ` · <span class="safety-subs">${esc(subText)}</span>` : ""}</span>${badges}</div>
        <div class="m-desc-slot" data-m-desc-slot="${esc(m.id)}">${cardDesc ? renderMDescBlock(cardDesc, `hf:${m.id}`, "m-desc") : ""}</div>
        ${best ? fileRow(m, best, bestLabel) : ""}
        <div class="row" style="gap:8px;margin-top:2px">
          ${groups?.length > 1 ? `<button type="button" class="quiet" data-open="${esc(m.id)}">${open.has(m.id) ? "Hide versions" : allLabel}</button>` : ""}
          <button type="button" data-open-gallery="${esc(m.id)}">Gallery</button>
          <a class="dim" style="margin-left:auto" href="https://huggingface.co/${esc(m.id)}" target="_blank" rel="noopener">Open source</a>
        </div>
        ${open.has(m.id) && ordered ? ordered.map(g => fileRow(m, g)).join("") : ""}
        </article>`;
    }).join("") + (visibleRepos.length < shown.length
      ? `<div class="m-limit-bar"><span>Showing ${visibleRepos.length} of ${shown.length} results</span><span class="row" style="gap:6px"><button type="button" class="quiet" data-m-show-more="1">Show ${Math.min(12, shown.length - visibleRepos.length)} more</button><button type="button" class="quiet" data-m-show-all="1">Show all</button></span></div>`
      : "");
    scheduleMDescriptions();
  }
  function fileRow(m, g, label) {
    const have = g.files.every(f => hw?.installed.includes(f.path.split("/").pop())), names = g.files.map(f => f.path.split("/").pop());
    const job = jobs.find(j => j.state === "downloading" && names.includes(j.names?.[0])), low = hw && g.size + 2 * GB > hw.diskFree;
    return `<div class="row file"><span class="grow">${label ? `<span class="dim">${label}:</span> ` : ""}${esc(g.quant || g.name)} <span class="dim">${size(g.size)}${g.parts > 1 ? `, ${g.parts} parts` : ""}</span></span>${label ? "" : tagHTML(fitTag(g.size, hw))}` +
      (have ? note("INSTALLED", "var(--good)") : job ? note("DOWNLOADING", "var(--info)") : low ? note("NO DISK SPACE", "var(--bad)")
        : `<button data-repo="${esc(m.id)}" data-file="${esc(g.files[0].path)}" ${hw ? "" : "disabled"}>Download</button>`) + `</div>`;
  }
  el("m-list").onclick = async e => {
    const b = e.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.mShowMore) {
      repoLimit = (repoLimit || 12) + 12;
      try { localStorage.setItem("sl_multitasker_m_limit", String(repoLimit)); } catch {}
      renderRepos();
      return;
    }
    if (d.mShowAll) {
      repoLimit = 0;
      try { localStorage.setItem("sl_multitasker_m_limit", "0"); } catch {}
      renderRepos();
      return;
    }
    if (d.toggleDesc != null) {
      const k = d.toggleDesc;
      const txt = b.closest(".m-desc-wrap")?.querySelector(".m-desc");
      const exp = !mExpDescs.has(k);
      if (exp) mExpDescs.add(k); else mExpDescs.delete(k);
      if (txt) txt.classList.toggle("expanded", exp);
      b.textContent = exp ? "Show less" : "Read more";
      return;
    }
    if (d.openGallery) {
      const [org, ...rest] = d.openGallery.split("/");
      const repoObj = repos.find(r => r.id === d.openGallery);
      window.SLMultitaskerSources?.openGallery?.({
        source: "hf",
        id: d.openGallery,
        title: rest.join("/") || d.openGallery,
        author: org || "",
        description: repoObj?.description || mDescCache.get(d.openGallery) || "",
        url: `https://huggingface.co/${d.openGallery}`,
      });
      return;
    }
    if (d.open) { open.has(d.open) ? open.delete(d.open) : open.add(d.open); renderRepos(); return; }
    if (!d.repo) return;
    const g = trees.get(d.repo)?.find(x => x.files?.[0]?.path === d.file);
    if (!g) return;
    const tag = fitTag(g.size, hw);
    if (["TOO_BIG", "NEEDS_GPU"].includes(tag) && !confirm(`${TAGS[tag].label}: ${TAGS[tag].tip}\n\nDownload ${size(g.size)} anyway?`)) return;
    b.disabled = true;
    try {
      const job = await helper("/download", { repo: d.repo, files: g.files });
      recordDownloadIntent(job, "hf-repo", { repo: d.repo, files: g.files });
      await pollDownloads();
    }
    catch (err) { el("m-msg").textContent = "Download not started: " + err.message; b.disabled = false; }
  };
  if (el("m-limit")) {
    el("m-limit").value = String(repoLimit);
    el("m-limit").onchange = () => {
      repoLimit = Number(el("m-limit").value) || 0;
      try { localStorage.setItem("sl_multitasker_m_limit", String(repoLimit)); } catch {}
      renderRepos();
    };
  }
  el("m-filters").onclick = e => { const t = e.target.dataset.tag; if (t) { filter.has(t) ? filter.delete(t) : filter.add(t); renderRepos(); } };
  el("m-safety-filters")?.addEventListener("click", e => {
    const s = Safety(); if (!s) return;
    const btn = e.target.closest("[data-safety-group],[data-safety-sub]");
    if (!btn) return;
    if (btn.dataset.safetyGroup) s.toggleSafetyGroup(safetyFilter, btn.dataset.safetyGroup);
    else if (btn.dataset.safetySub) s.toggleSafetySub(safetyFilter, btn.dataset.safetySub);
    renderRepos();
  });
  for (const id of ["m-size-preset", "m-param-preset"]) {
    const node = el(id);
    if (node) node.onchange = () => { syncRangeUI(); renderRepos(); };
  }
  for (const id of ["m-size-min", "m-size-max", "m-param-min", "m-param-max"]) {
    const node = el(id);
    if (node) node.oninput = () => renderRepos();
  }
  el("m-clear-filters")?.addEventListener("click", () => {
    filter.clear();
    Safety()?.clearSafetyFilter?.(safetyFilter);
    for (const id of ["m-size-preset", "m-param-preset", "m-size-min", "m-size-max", "m-param-min", "m-param-max"]) {
      const node = el(id);
      if (node) node.value = "";
    }
    syncRangeUI();
    renderRepos();
  });
  syncRangeUI();
  el("m-form").onsubmit = e => { e.preventDefault(); search(); };
  el("m-sort").onchange = () => search();
  el("m-more").onclick = () => search(true);

  function cleanAuthErr(errMsg, src, alreadySignedIn = false) {
    const raw = String(errMsg || "");
    if (!alreadySignedIn && !/rejected your current sign-in/i.test(raw) && /(401|403)/.test(raw) && /api key|sources\s*&\s*folders/i.test(raw)) {
      const lbl = src === "hf" ? "Hugging Face" : src === "github" ? "GitHub" : "Civitai";
      const code = raw.match(/\((401|403)\)/)?.[1] || "401";
      return `Access denied (${code}). Sign in to ${lbl} to download this model.`;
    }
    return raw;
  }
  function renderDiskHealth() {
    const box = el("m-disk-health");
    if (!box) return;
    const inv = window.SLMultitaskerSources?.getInventory?.() || null;
    const invItems = Array.isArray(inv?.items) ? inv.items : [];
    const comfyBytes = Number(inv?.totalBytes) || invItems.reduce((s, x) => s + (Number(x.size) || 0), 0);
    // Prefer exact on-disk byte sum from helper (counts ALL installed GGUFs even if unloaded)
    let llmBytes = Number(hw?.llmBytes) || 0;
    if (!llmBytes && hw?.installedSizes && typeof hw.installedSizes === "object") {
      llmBytes = Object.values(hw.installedSizes).reduce((s, v) => s + (Number(v) || 0), 0);
    }
    if (!llmBytes && Array.isArray(hw?.installed) && hw?.installedMeta) {
      llmBytes = hw.installed.reduce((s, fn) => s + (Number(hw.installedMeta[fn]?.size) || 0), 0);
    }
    if (!llmBytes) {
      llmBytes = local.reduce((s, m) => s + (Number(m.size) || Number(findInstalledMeta(m.id)?.meta?.size) || 0), 0);
    }
    const freeBytes = Number(hw?.diskFree) || 0;
    const diskTotal = Number(hw?.diskTotal) || 0;
    const hasExactVolume = diskTotal > 0 && (freeBytes + llmBytes + comfyBytes) <= diskTotal * 1.02;
    const otherBytes = hasExactVolume ? Math.max(0, diskTotal - freeBytes - llmBytes - comfyBytes) : 0;
    const barTotal = hasExactVolume ? Math.max(diskTotal, llmBytes + comfyBytes + otherBytes + freeBytes) : (llmBytes + comfyBytes + freeBytes);
    if (!comfyBytes && !llmBytes && !freeBytes) { box.hidden = true; return; }
    box.hidden = false;
    // Detect duplicate files by identical SHA256 (when available) or identical lowercase basename + size
    const byKey = new Map();
    for (const x of invItems) {
      const k = x.sha256 ? `sha:${x.sha256}` : (x.size > 0 ? `ns:${String(x.name || "").toLowerCase()}|${x.size}` : "");
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(x);
    }
    const dupGroups = [...byKey.values()].filter(arr => arr.length > 1);
    const dupBytes = dupGroups.reduce((s, arr) => s + (Number(arr[0]?.size) || 0) * (arr.length - 1), 0);
    const freeGB = freeBytes / GB;
    const warnCls = freeBytes > 0 && freeGB < 5 ? " is-crit" : (freeBytes > 0 && freeGB < 15 ? " is-warn" : "");
    const warnTxt = freeBytes > 0 && freeGB < 5 ? "Critical disk space" : (freeBytes > 0 && freeGB < 15 ? "Low disk space" : "");
    const pctOf = b => barTotal > 0 ? ((b / barTotal) * 100) : 0;
    const llmPct = pctOf(llmBytes);
    const comfyPct = pctOf(comfyBytes);
    const otherPct = pctOf(otherBytes);
    const freePct = pctOf(freeBytes);
    const dupOpen = box.dataset.dupsOpen === "1";
    const totalLabel = hasExactVolume ? ` <span class="dim" style="font-weight:400;font-size:11.5px">· ${size(diskTotal)} drive</span>` : "";
    box.innerHTML = `<div class="dh-row">
      <div class="dh-title">Storage &amp; health${totalLabel}${warnTxt ? `<span class="dh-warn${warnCls}">${warnTxt}</span>` : ""}</div>
      <div class="dh-stats mono">
        <span><i class="dh-dot dh-llm"></i>LLMs ${llmBytes ? size(llmBytes) : "–"}</span>
        <span><i class="dh-dot dh-comfy"></i>ComfyUI ${comfyBytes ? size(comfyBytes) : "–"}</span>
        ${hasExactVolume ? `<span><i class="dh-dot dh-other"></i>Other ${size(otherBytes)}</span>` : ""}
        <span><i class="dh-dot dh-free"></i>Free ${freeBytes ? size(freeBytes) : "–"}</span>
        ${dupGroups.length ? `<button type="button" class="quiet dh-dup-btn" data-dh-dups="1">${dupGroups.length} duplicate${dupGroups.length === 1 ? "" : "s"} (${size(dupBytes)})</button>` : `<span class="dim">No duplicates</span>`}
      </div>
    </div>
    ${barTotal > 0 ? `<div class="dh-bar" aria-label="Disk partition breakdown">` +
      `<i class="dh-llm" style="width:${llmPct.toFixed(2)}%" title="LLMs: ${size(llmBytes)} (${llmPct.toFixed(1)}%)"></i>` +
      `<i class="dh-comfy" style="width:${comfyPct.toFixed(2)}%" title="ComfyUI: ${size(comfyBytes)} (${comfyPct.toFixed(1)}%)"></i>` +
      `${hasExactVolume ? `<i class="dh-other" style="width:${otherPct.toFixed(2)}%" title="Other files &amp; OS: ${size(otherBytes)} (${otherPct.toFixed(1)}%)"></i>` : ""}` +
      `<i class="dh-free" style="width:${freePct.toFixed(2)}%" title="Free: ${size(freeBytes)} (${freePct.toFixed(1)}%)"></i>` +
    `</div>` : ""}
    ${dupGroups.length && dupOpen ? `<div class="dh-dup-list">${dupGroups.map(grp => `<div class="dh-dup-item"><div class="grow"><b>${esc(grp[0]?.name || "Duplicate")}</b> <span class="dim mono">· ${size(grp[0]?.size || 0)} each</span><div class="dim mono" style="font-size:11px">${grp.map(f => esc(f.relPath || f.path || f.name)).join(" · ")}</div></div></div>`).join("")}</div>` : ""}`;
  }
  el("m-disk-health")?.addEventListener("click", e => {
    if (e.target.closest?.("[data-dh-dups]")) {
      const box = el("m-disk-health");
      box.dataset.dupsOpen = box.dataset.dupsOpen === "1" ? "0" : "1";
      renderDiskHealth();
    }
  });
  window.addEventListener("sl-inventory-update", () => renderDiskHealth());
  let jobs = [], timer = 0;
  const finished = new Set(), failedSeen = new Set(), retryingIds = new Set();
  const DL_SPECS_KEY = "sl_multitasker_dl_specs";
  let savedDlSpecs = (() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(DL_SPECS_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch { return {}; }
  })();
  function persistDlSpecs() {
    const keys = Object.keys(savedDlSpecs);
    if (keys.length > 80) {
      for (const k of keys.slice(0, keys.length - 80)) delete savedDlSpecs[k];
    }
    try { localStorage.setItem(DL_SPECS_KEY, JSON.stringify(savedDlSpecs)); } catch {}
  }
  // Files that a tab needs from Hugging Face: { repo, folder (when it isn't the subfolder), subfolder, filename }
  async function downloadFiles(files) {
    for (const f of files) {
      const payload = { source: "hf", url: `https://huggingface.co/${f.repo}/resolve/main/${f.folder || f.subfolder}/${f.filename}`, filename: f.filename, subfolder: f.subfolder, repo: f.repo };
      try { recordDownloadIntent(await helper("/download/ext", payload), "ext", payload); }
      catch (err) { if (!/already (installed|downloading)/i.test(err.message || "")) throw err; }
    }
    await pollDownloads();
  }
  function recordDownloadIntent(job, kind, body) {
    if (!body || typeof body !== "object") return;
    const entry = { kind, body, ts: Date.now() };
    if (job?.id) savedDlSpecs[`id:${job.id}`] = entry;
    const fname = job?.names?.[0] || body?.filename || "";
    if (fname) savedDlSpecs[`name:${fname}`] = entry;
    persistDlSpecs();
  }
  function findSavedDlSpec(j) {
    if (!j) return null;
    if (j.id && savedDlSpecs[`id:${j.id}`]) return savedDlSpecs[`id:${j.id}`];
    const fname = j.names?.[0];
    if (fname && savedDlSpecs[`name:${fname}`]) return savedDlSpecs[`name:${fname}`];
    return null;
  }
  function hasRetryCapability(j) {
    return Boolean(j?.canRetry || findSavedDlSpec(j));
  }
  function renderJobsPanel() {
    const box = el("m-jobs");
    if (!box) return;
    const srcLabel = s => s === "civitai" ? "Civitai" : s === "github" ? "GitHub" : "HF";
    const visibleJobs = jobs.filter(j => j.state === "downloading" || j.state === "error" || (j.state === "cancelled" && hasRetryCapability(j)));
    const retryableJobs = visibleJobs.filter(j => (j.state === "error" || j.state === "cancelled") && hasRetryCapability(j));
    const failedOnly = visibleJobs.filter(j => j.state === "error" || j.state === "cancelled");
    const headerHtml = failedOnly.length ? `<div class="jobs-bar">
      <div class="grow"><b>${failedOnly.length} download${failedOnly.length === 1 ? "" : "s"} ${failedOnly.some(j => j.state === "error") ? "failed" : "paused"}</b> <span class="dim" style="font-size:12px">· Kept in your queue until retried or dismissed</span></div>
      ${retryableJobs.length ? `<button type="button" class="main-btn" data-retry-all="1">Retry all (${retryableJobs.length})</button>` : ""}
      <button type="button" class="quiet" data-clear-failed="1">Clear failed</button>
    </div>` : "";
    box.innerHTML = headerHtml + visibleJobs.map(j => {
      const pc = j.size ? Math.min(100, Math.floor(100 * (j.done || 0) / Math.max(1, j.size || 1))) : 0;
      const badge = j.source ? note(srcLabel(j.source), j.source === "civitai" ? "#f472b6" : j.source === "github" ? "#a78bfa" : "var(--info)") : "";
      const dest = j.subfolder && j.subfolder !== "strata" ? `<span class="dim"> → ${esc(j.subfolder)}</span>` : "";
      const keySrc = j.authSource || j.source || "civitai";
      const isBusyRetry = retryingIds.has(j.id);
      const label = j.state === "downloading"
        ? (j.speed === "verifying"
            ? `Verifying ${pc}% of ${size(j.size)}${j.eta ? " · " + esc(j.eta) + " left" : ""}`
            : (!j.speed && pc === 0 ? `Starting download${j.size ? ` (${size(j.size)})` : ""}…` : `${j.size ? pc + "% of " + size(j.size) : size(j.done || 0)}${j.speed ? " · " + esc(j.speed) + "/s" : ""}${j.eta ? " · " + esc(j.eta) + " left" : ""}`))
        : j.state === "done"
          ? (j.replaced
              ? `Updated · replaced ${esc(j.replaceName || "old file")}`
              : (j.sideBySide && j.subfolder && j.subfolder !== "strata"
                  ? `Installed alongside in ${esc(j.subfolder)}`
                  : (j.subfolder && j.subfolder !== "strata" ? `Saved to ${esc(j.subfolder)}` : "Downloaded")))
          : j.state === "cancelled"
            ? "Paused / cancelled"
            : "Failed: " + esc(cleanAuthErr(j.error, keySrc, Boolean(j.authAlreadySignedIn)));
      const isAuthErr = j.state === "error" && (j.authRequired || /\((401|403)\)/.test(String(j.error || "")));
      const keyBtnLabel = j.authAlreadySignedIn
        ? (keySrc === "civitai" ? "Add API key" : keySrc === "hf" ? "Manage HF" : "Manage GitHub")
        : (keySrc === "hf" ? "Sign in to HF" : keySrc === "github" ? "Sign in to GitHub" : "Sign in to Civitai");
      const advAttr = j.authAlreadySignedIn ? ` data-open-auth-adv="1"` : "";
      const canRetry = (j.state === "error" || j.state === "cancelled") && hasRetryCapability(j);
      const retryBtn = canRetry ? `<button type="button" class="${isAuthErr ? "quiet" : "main-btn"}" data-retry="${esc(j.id)}" ${isBusyRetry ? "disabled" : ""}>${isBusyRetry ? "Retrying…" : "Retry"}</button>` : "";
      const authBtn = isAuthErr ? `<button type="button" class="quiet" data-open-cfg-key="${esc(keySrc)}"${advAttr} style="color:var(--mint);border-color:color-mix(in srgb,var(--mint) 45%,transparent)">${keyBtnLabel}</button>` : "";
      const dismissBtn = j.state !== "downloading" ? `<button type="button" class="quiet" data-dismiss-job="${esc(j.id)}" title="Remove from queue" aria-label="Dismiss ${esc(j.names?.[0] || "download")}">×</button>` : "";
      const acts = [retryBtn, authBtn, j.state === "downloading" ? `<button type="button" data-cancel="${esc(j.id)}">Cancel</button>` : "", dismissBtn].filter(Boolean).join("");
      return `<div class="job${j.state === "error" ? " is-error" : ""}"><div class="row"><span class="grow">${badge} <b>${esc(j.names?.[0] || "")}</b>${dest}</span><span class="dim mono">${label}</span>
        ${acts ? `<span class="job-acts">${acts}</span>` : ""}</div>${j.state === "downloading" ? `<progress max="100" value="${pc}"></progress>` : ""}</div>`;
    }).join("");
  }
  async function retryDownload(jobId) {
    const j = jobs.find(x => x.id === jobId);
    if (!jobId) return null;
    retryingIds.add(jobId);
    renderJobsPanel();
    try {
      try {
        const updated = await helper("/download/retry", { id: jobId });
        if (updated?.id) {
          const idx = jobs.findIndex(x => x.id === updated.id);
          if (idx >= 0) jobs[idx] = updated; else jobs.push(updated);
        }
        return updated;
      } catch (err) {
        const msg = String(err?.message || "");
        const fallback = findSavedDlSpec(j);
        if (fallback && /(not implemented|404|not found|501|unsupported|unknown)/i.test(msg)) {
          const endpoint = fallback.kind === "hf-repo" ? "/download" : "/download/ext";
          const created = await helper(endpoint, fallback.body);
          if (created?.id) recordDownloadIntent(created, fallback.kind, fallback.body);
          await helper("/downloads/remove", { id: jobId }).catch(() => {});
          return created;
        }
        throw err;
      }
    } finally {
      retryingIds.delete(jobId);
      await pollDownloads();
    }
  }
  async function retryFailedDownloads(opts = {}) {
    const retryable = jobs.filter(j => (j.state === "error" || j.state === "cancelled") && hasRetryCapability(j) && (!opts.source || j.source === opts.source));
    if (!retryable.length) return { ok: true, retried: [] };
    retryable.forEach(j => retryingIds.add(j.id));
    renderJobsPanel();
    try {
      try {
        const res = await helper("/downloads/retry-failed", {
          ids: retryable.map(j => j.id),
          source: opts.source || "",
          includeCancelled: true,
        });
        const count = Array.isArray(res?.retried) ? res.retried.length : retryable.length;
        window.SLMultitasker?.toast?.(`Retrying ${count} download${count === 1 ? "" : "s"}…`);
        if (Array.isArray(res?.failed) && res.failed.length) {
          window.SLMultitasker?.toast?.(`${res.failed.length} could not start: ${res.failed[0].error || "check details"}`);
        }
        return res;
      } catch (err) {
        const msg = String(err?.message || "");
        if (/(not implemented|404|not found|501|unsupported|unknown)/i.test(msg)) {
          let okCount = 0;
          for (const j of retryable) {
            try { await retryDownload(j.id); okCount += 1; } catch {}
          }
          if (okCount) window.SLMultitasker?.toast?.(`Retrying ${okCount} download${okCount === 1 ? "" : "s"}…`);
          return { ok: true, retried: retryable.slice(0, okCount).map(j => j.id) };
        }
        window.SLMultitasker?.toast?.(err.message || "Could not retry downloads");
        throw err;
      }
    } finally {
      retryable.forEach(j => retryingIds.delete(j.id));
      await pollDownloads();
    }
  }
  async function dismissDownloadJob(jobId) {
    if (!jobId) return;
    try {
      await helper("/downloads/remove", { id: jobId });
    } catch {
      jobs = jobs.filter(j => j.id !== jobId);
    }
    await pollDownloads();
  }
  async function clearFailedDownloads() {
    try {
      await helper("/downloads/clear", { onlyFailed: true });
    } catch {}
    await pollDownloads();
  }
  async function pollDownloads() {
    clearTimeout(timer);
    try { jobs = await helper("/downloads"); } catch { if (jobs.some(j => j.state === "downloading")) timer = setTimeout(pollDownloads, 3000); return; }
    window.dispatchEvent(new CustomEvent("sl-downloads-update", { detail: jobs }));
    renderJobsPanel();
    const fresh = jobs.filter(j => j.state === "done" && !finished.has(j.id));
    if (fresh.length) {
      fresh.forEach(j => finished.add(j.id));
      if (fresh.some(j => !j.subfolder || j.subfolder === "strata")) {
        if (router) await api(apiUrl("/models?reload=1")).catch(() => {});
        await refreshLocal(); await loadInfo();
      }
      window.dispatchEvent(new CustomEvent("sl-downloads-done", { detail: fresh }));
    }
    const freshFail = jobs.filter(j => j.state === "error" && !failedSeen.has(j.id));
    if (freshFail.length) freshFail.forEach(j => failedSeen.add(j.id));
    const activeDl = jobs.filter(j => j.state === "downloading");
    // On the first look after opening the page, older results are not news.
    const firstLook = !pollDownloads.looked;
    pollDownloads.looked = true;
    if (window.SLMultitaskerTasks) {
      if (activeDl.length) {
        const sumSize = activeDl.reduce((s, j) => s + (Number(j.size) || 0), 0);
        const sumDone = activeDl.reduce((s, j) => s + (Number(j.done) || 0), 0);
        const verifying = activeDl.every(j => j.speed === "verifying");
        if (sumSize > 0) {
          const pct = Math.min(99, Math.floor(100 * sumDone / sumSize));
          const detail = `${verifying ? "Verifying" : "Downloading"} ${activeDl.length} file${activeDl.length === 1 ? "" : "s"} · ${pct}% (${size(sumDone)} / ${size(sumSize)})`;
          window.SLMultitaskerTasks.set("models", { active: true, percent: pct, label: `${pct}%`, detail });
        } else {
          const detail = `Downloading ${activeDl.length} file${activeDl.length === 1 ? "" : "s"} · ${size(sumDone)}`;
          window.SLMultitaskerTasks.set("models", { active: true, indet: true, label: size(sumDone), detail });
        }
      } else if (firstLook) {
        // nothing to announce
      } else if (freshFail.length) {
        window.SLMultitaskerTasks.set("models", { active: false, error: true, label: "Failed", detail: freshFail[0].error || "Download failed" });
      } else if (fresh.length) {
        window.SLMultitaskerTasks.set("models", { active: false, done: true, percent: 100, label: "Done", detail: `Downloaded ${fresh.length} file${fresh.length === 1 ? "" : "s"}` });
      } else if (window.SLMultitaskerTasks.get("models")?.active) {
        window.SLMultitaskerTasks.clear("models");
      }
    }
    const now = jobs.map(j => j.id + j.state).join();
    if (now !== pollDownloads.seen) { pollDownloads.seen = now; renderRepos(); }
    if (activeDl.length) timer = setTimeout(pollDownloads, 1000);
  }
  el("m-jobs").onclick = async e => {
    const cfgBtn = e.target.closest?.("[data-open-cfg-key]");
    if (cfgBtn) {
      const openAdv = cfgBtn.dataset.openAuthAdv === "1";
      if (window.SLMultitaskerSources?.openAuth) window.SLMultitaskerSources.openAuth(cfgBtn.dataset.openCfgKey, { openAdvanced: openAdv });
      else window.SLMultitaskerSources?.openConfig?.(cfgBtn.dataset.openCfgKey);
      return;
    }
    const retryBtn = e.target.closest?.("[data-retry]");
    if (retryBtn) {
      try { await retryDownload(retryBtn.dataset.retry); }
      catch (err) { window.SLMultitasker?.toast?.(err.message || "Could not retry download"); }
      return;
    }
    if (e.target.closest?.("[data-retry-all]")) {
      await retryFailedDownloads().catch(() => {});
      return;
    }
    if (e.target.closest?.("[data-clear-failed]")) {
      await clearFailedDownloads();
      return;
    }
    const dismissBtn = e.target.closest?.("[data-dismiss-job]");
    if (dismissBtn) {
      await dismissDownloadJob(dismissBtn.dataset.dismissJob);
      return;
    }
    const cancelBtn = e.target.closest?.("[data-cancel]");
    if (cancelBtn) { await helper("/cancel", { id: cancelBtn.dataset.cancel }).catch(() => {}); pollDownloads(); }
  };
  window.SLMultitaskerModels = {
    show, helper, api, apiUrl, refreshLocal, loadInfo, pollDownloads,
    syncTabScope: () => { renderRepos(); },
    renderDiskHealth,
    openBulkDeleteModal,
    recordDownloadIntent, downloadFiles,
    hasRetryCapability,
    retryDownload,
    retryFailedDownloads,
    dismissDownloadJob,
    clearFailedDownloads,
    getJobs: () => jobs.slice(),
    getLocal: () => local.slice(),
    getHw: () => hw,
    fitLimit, mediaFit, mediaSizes, byFit, tagHTML, loadInfo,
    // Opens or closes the picks without changing what the person chose. Returns how it was.
    openLlmPicks: on => {
      const was = llmPicksOpen;
      if (on !== was) {
        llmPicksOpen = on;
        const cached = llmPicksCache.get(llmPickCat);
        if (on && !cached) loadLlmPicks(llmPickCat, false);
        else renderLlmPicksShell(llmPickCat, cached ? "ready" : "loading", cached || null);
      }
      return was;
    },
    getActiveModel: () => activeModel,
    isRouter: () => router,
    // Reloads the active model when its context is smaller than this.
    ensureContext: async min => {
      if ((window.slServerCtx || 0) >= min) return;
      await applyContext(min);
      if ((window.slServerCtx || 0) < min) throw new Error(ctxStatus.textContent || "the model couldn't get a larger context");
    },
    unloadActiveModel: async () => {
      if (!activeModel || !router) return false;
      const target = activeModel;
      await api(apiUrl("/models/unload"), { model: target });
      await refreshLocal();
      return true;
    },
    HELPER,
  };

  // ---------- PC usage tab ----------
  const KEEP = 120, hist = [];
  const METRICS = [
    { k: "cpu", name: "CPU", unit: "%", max: () => 100, get: s => s.cpu },
    { k: "ram", name: "RAM", unit: " GB", d: 1, max: s => Math.max(1, (s.ram?.total || 0) / GB), get: s => s.ram ? (s.ram.used || 0) / GB : null },
    { k: "gpu", name: "GPU", unit: "%", max: () => 100, get: s => s.gpu?.util },
    { k: "vram", name: "GPU memory", unit: " GB", d: 1, max: s => s.gpu?.total ? s.gpu.total / GB : 1, get: s => s.gpu && s.gpu.total ? (s.gpu.used || 0) / GB : null },
    { k: "temp", name: "GPU temperature", unit: " °C", max: () => 100, get: s => s.gpu?.temp },
    { k: "power", name: "GPU power", unit: " W", get: s => s.gpu?.power },
    { k: "disk", name: "Disk read", unit: " MB/s", get: s => (s.disk?.read || 0) / 2 ** 20 },
    { k: "tok", name: "Speed", unit: " tok/s", d: 1, get: s => s.tok }
  ];
  let runs = (() => { try { const r = JSON.parse(localStorage.getItem("sl_multitasker_runs") || "[]"); return Array.isArray(r) ? r : []; } catch { return []; } })(), run = null, hover = null, tick = 0, helperOk = true, usagePaused = false, usageInterval = 1000;
  el("u-tiles").innerHTML = METRICS.map(m => `<div class="tile" data-k="${m.k}"><div class="row"><span class="grow dim">${m.name}</span><span class="dim of"></span></div><div class="val">–</div><svg viewBox="0 0 ${KEEP - 1} 40" preserveAspectRatio="none" aria-hidden="true"></svg></div>`).join("");
  const fmt = (m, v) => v == null ? "–" : v.toFixed(m.d || 0) + m.unit;
  async function sample() {
    clearTimeout(tick); tick = 0;
    const g = generating();
    if (usagePaused && !g && !run) return;
    if (!visible("usage") && !g && !run) return;
    try {
      const s = await helper("/stats"); helperOk = true;
      window.dispatchEvent(new CustomEvent("sl-helper-status", { detail: { ok: true, stats: s } }));
      const now = generating();
      Object.assign(s, { t: Date.now(), gen: now, tok: now ? parseFloat(tele().tokPerSec) || 0 : 0 });
      hist.push(s); if (hist.length > KEEP) hist.shift();
      if (now) { run ||= { at: Date.now(), model: activeModel, s: [] }; run.s.push(METRICS.map(m => m.get(s) ?? null)); }
      else if (run) finishRun();
    } catch { helperOk = false; window.dispatchEvent(new CustomEvent("sl-helper-status", { detail: { ok: false } })); if (!generating()) run = null; }
    if (visible("usage")) drawUsage();
    tick = setTimeout(sample, usageInterval);
  }
  const sampleSoon = () => { if (!usagePaused && !tick) tick = setTimeout(sample, 0); };
  function finishRun() {
    const col = i => run.s.map(r => r[i]).filter(v => v != null), avg = a => a.length ? a.reduce((x, y) => x + y) / a.length : null;
    runs = [{ at: run.at, model: run.model, secs: Math.round((Date.now() - run.at) / 1000), tok: parseFloat(tele().tokPerSec) || 0,
      avg: METRICS.map((_, i) => avg(col(i))), peak: METRICS.map((_, i) => col(i).length ? Math.max(...col(i)) : null) }, ...runs].slice(0, 10);
    localStorage.setItem("sl_multitasker_runs", JSON.stringify(runs)); run = null;
  }
  function drawUsage() {
    const last = hist.at(-1), off = KEEP - hist.length, at = hover != null ? hist[hover - off] : null;
    const pauseLbl = usagePaused ? "Paused · click Resume to continue sampling." : "Live. Shaded areas mark when a reply was being generated.";
    el("u-msg").textContent = !helperOk ? "The local helper is not running. Start the studio with code-llm -chat." : at ? `${Math.round((last.t - at.t) / 1000)} seconds ago${at.gen ? ", while generating" : ""}` : generating() ? "Generating now" : pauseLbl;
    const clearRunsBtn = el("u-clear-runs");
    if (clearRunsBtn) clearRunsBtn.hidden = !runs.length;
    if (last) for (const m of METRICS) {
      const tile = el("u-tiles").querySelector(`[data-k=${m.k}]`), vals = hist.map(m.get), valid = vals.filter(v => v != null);
      const top = Math.max(0.001, Number(m.max ? m.max(last) : Math.max(1, ...valid) * 1.1) || 1);
      const curVal = m.get(at || last);
      const peakVal = valid.length ? Math.max(...valid) : null;
      tile.querySelector(".val").textContent = fmt(m, curVal);
      const noGpu = (m.k === "vram" || m.k === "gpu") && !(last.gpu && last.gpu.total);
      tile.querySelector(".of").textContent = noGpu ? "no GPU" : (m.max && m.unit !== " °C" ? "of " + fmt({ ...m, d: 0 }, top) : (peakVal != null ? "peak " + fmt(m, peakVal) : (curVal == null ? "—" : "")));
      const yNum = v => Number((38 - 34 * Math.min(1, v / top)).toFixed(1));
      const ptsArr = vals.map((v, i) => v == null ? null : [i + off, yNum(v)]).filter(Boolean);
      const pts = ptsArr.map(([x, y]) => `${x},${y}`).join(" ");
      const strokeCol = (m.k === "temp" && curVal >= 83) ? "var(--bad)" : (m.k === "gpu" || m.k === "vram" || m.k === "tok" ? "var(--mint)" : "var(--info)");
      const gid = `u-grad-${m.k}`;
      const area = ptsArr.length >= 2 ? `<path d="M ${ptsArr[0][0]},38.5 L ${ptsArr.map(p => `${p[0]},${p[1]}`).join(" L ")} L ${ptsArr.at(-1)[0]},38.5 Z" fill="url(#${gid})"/>` : "";
      const lastPt = ptsArr.at(-1);
      const dot = lastPt ? `<circle class="${m.k === "temp" && curVal >= 83 ? "u-dot-hot" : "u-dot"}" cx="${lastPt[0]}" cy="${lastPt[1]}" r="2.1" vector-effect="non-scaling-stroke" style="fill:${strokeCol}"/>` : "";
      tile.querySelector("svg").innerHTML = `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${strokeCol}" stop-opacity="0.28"/><stop offset="100%" stop-color="${strokeCol}" stop-opacity="0.01"/></linearGradient></defs>` +
        hist.map((s, i) => s.gen ? `<rect x="${i + off - .5}" y="0" width="1.05" height="40" style="fill:var(--raise)"/>` : "").join("") +
        `<line x1="0" x2="${KEEP}" y1="19" y2="19" style="stroke:var(--line)" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>` +
        `<line x1="0" x2="${KEEP}" y1="38.5" y2="38.5" style="stroke:var(--line)" vector-effect="non-scaling-stroke"/>` +
        area + `<polyline points="${pts}" fill="none" stroke="${strokeCol}" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` + dot +
        (at ? `<line x1="${hover}" x2="${hover}" y1="0" y2="40" style="stroke:var(--muted)" vector-effect="non-scaling-stroke"/>` : "");
    }
    const ix = k => METRICS.findIndex(m => m.k === k), pair = (r, k) => { const i = ix(k), m = METRICS[i]; return !Array.isArray(r.avg) || r.avg[i] == null || !Array.isArray(r.peak) || r.peak[i] == null ? "–" : `${r.avg[i].toFixed(m.d || 0)} / ${r.peak[i].toFixed(m.d || 0)}${m.unit}`; };
    el("u-runs").innerHTML = runs.length ? `<table><thead><tr><th>Reply</th><th>Model</th><th>Speed</th><th>CPU</th><th>RAM</th><th>GPU</th><th>GPU memory</th></tr></thead><tbody>` +
      runs.map(r => `<tr><td>${new Date(r.at || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, ${r.secs || 0}s</td><td>${esc(r.model || "")}</td><td>${Number(r.tok || 0).toFixed(1)} tok/s</td><td>${pair(r, "cpu")}</td><td>${pair(r, "ram")}</td><td>${pair(r, "gpu")}</td><td>${pair(r, "vram")}</td></tr>`).join("") + `</tbody></table>` : `<div class="dim">Send a message in the chat and its usage will show up here.</div>`;
  }
  el("u-tiles").onmousemove = e => {
    const svg = e.target.closest(".tile")?.querySelector("svg"); if (!svg) return;
    const b = svg.getBoundingClientRect(), x = Math.round((e.clientX - b.left) / b.width * (KEEP - 1));
    hover = hist[x - (KEEP - hist.length)] ? x : null; drawUsage();
  };
  el("u-tiles").onmouseleave = () => { hover = null; drawUsage(); };
  el("u-pause-btn")?.addEventListener("click", () => {
    usagePaused = !usagePaused;
    const btn = el("u-pause-btn");
    if (btn) { btn.textContent = usagePaused ? "Resume" : "Pause"; btn.setAttribute("aria-pressed", String(usagePaused)); }
    if (usagePaused) { clearTimeout(tick); tick = 0; }
    else sampleSoon();
    drawUsage();
  });
  el("u-interval")?.addEventListener("change", e => {
    usageInterval = Math.max(500, Math.min(10000, Number(e.target.value) || 1000));
    if (!usagePaused && visible("usage")) { clearTimeout(tick); tick = 0; sampleSoon(); }
  });
  el("u-clear-btn")?.addEventListener("click", () => {
    hist.length = 0; hover = null;
    for (const m of METRICS) {
      const tile = el("u-tiles").querySelector(`[data-k=${m.k}]`);
      if (tile) { tile.querySelector(".val").textContent = "–"; tile.querySelector(".of").textContent = ""; tile.querySelector("svg").innerHTML = ""; }
    }
    drawUsage();
    toast("Cleared PC usage chart history");
  });
  el("u-clear-runs")?.addEventListener("click", () => {
    runs = []; localStorage.setItem("sl_multitasker_runs", "[]"); drawUsage(); toast("Cleared reply usage history");
  });
  el("u-copy-btn")?.addEventListener("click", () => {
    const last = hist.at(-1);
    if (!last) { toast("No samples yet"); return; }
    const lines = ["SL Multitasker PC snapshot (" + new Date(last.t || Date.now()).toLocaleTimeString() + ")"];
    for (const m of METRICS) {
      const v = m.get(last);
      if (v != null) lines.push(`${m.name}: ${fmt(m, v)}`);
    }
    navigator.clipboard?.writeText(lines.join("\n"))?.then(() => toast("Copied PC snapshot")).catch(() => {});
  });

  let was = "";
  window.addEventListener("sl-tick", () => { const s = tele().status; if (s !== was) { was = s; lock(); renderInstalled(); if (s === "GENERATING") sampleSoon(); } });
  document.addEventListener("visibilitychange", () => visible("usage") && sampleSoon());
  // The launcher may still be loading the model picked in the terminal.
  (async function boot() { const r = await refreshLocal(); if (!r || r.loading) setTimeout(boot, 1000); else renderInstalled(); })();
  setTimeout(() => { pollDownloads(); pollSpeed(); }, 1500); // downloads and speed tests keep running while the page is closed
})();
