const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const ROOT = __dirname;
const WEBUI_DIR = path.join(ROOT, "webui");
const MODELS_DIR = path.join(ROOT, "models");
const DOCS_DIR = path.join(ROOT, "docs");

const LLAMA_SERVER_URL = (process.env.LLAMA_SERVER_URL || "").trim().replace(/\/+$/, "");

app.disable("x-powered-by");
app.use(express.json({ limit: "50mb" }));

// ---------- hardware stats (ported from studio.py using Node.js os/fs) ----------
function readCpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function getDiskFree() {
  try {
    if (typeof fs.statfsSync === "function") {
      const s = fs.statfsSync(ROOT);
      return Number(s.bavail) * Number(s.bsize);
    }
  } catch {
    // Fallback below if statfs is unavailable
  }
  return 0;
}

function getInstalledModels() {
  try {
    if (!fs.existsSync(MODELS_DIR)) return [];
    return fs
      .readdirSync(MODELS_DIR)
      .filter((name) => name.toLowerCase().endsWith(".gguf"));
  } catch {
    return [];
  }
}

let lastSampleTime = Date.now();
let lastCpu = readCpuTimes();
let cachedStats = null;

function getStats() {
  const now = Date.now();
  const dt = now - lastSampleTime;
  if (cachedStats && dt < 500) {
    return cachedStats;
  }
  const currentCpu = readCpuTimes();
  const totalDelta = currentCpu.total - lastCpu.total;
  const idleDelta = currentCpu.idle - lastCpu.idle;
  const cpuPct = totalDelta > 0 ? 100 * (1 - idleDelta / totalDelta) : 0;

  const ramTotal = os.totalmem();
  const ramUsed = Math.max(0, ramTotal - os.freemem());

  cachedStats = {
    cpu: Math.max(0, Math.min(100, Math.round(cpuPct * 10) / 10)),
    ram: { used: ramUsed, total: ramTotal },
    gpu: null,
    disk: { read: 0, write: 0 },
  };
  lastSampleTime = now;
  lastCpu = currentCpu;
  return cachedStats;
}

function getInfo() {
  const cpus = os.cpus() || [];
  return {
    cpu: cpus[0]?.model?.trim() || `${os.platform()} ${os.arch()} CPU`,
    threads: cpus.length || 1,
    ram: os.totalmem(),
    gpu: null,
    vram: 0,
    gpuEngine: false,
    diskFree: getDiskFree(),
    installed: getInstalledModels(),
  };
}

// ---------- downloads (in-memory stub for cloud/non-Windows runtime) ----------
const jobs = new Map();

function validateDownloadRequest(body) {
  const repo = typeof body?.repo === "string" ? body.repo : "";
  const files = Array.isArray(body?.files) ? body.files : [];
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || files.length === 0) {
    throw new Error("Invalid repository or file list");
  }
  for (const f of files) {
    const filePath = typeof f?.path === "string" ? f.path : "";
    const parts = filePath.split("/");
    const base = parts[parts.length - 1] || "";
    if (!/^[^\\:*?"<>|\x00-\x1f]+\.gguf$/.test(base) || parts.includes("..")) {
      throw new Error(`Invalid file name: ${filePath}`);
    }
    if (f?.sha && !/^[0-9a-f]{64}$/.test(String(f.sha))) {
      throw new Error("Invalid checksum");
    }
    if (!Number.isFinite(Number(f?.size)) || Number(f.size) < 0) {
      throw new Error("Invalid file size");
    }
  }
  return { repo, files };
}

function setNoStore(res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
}

app.get("/stats", (_req, res) => {
  setNoStore(res);
  res.json(getStats());
});

app.get("/info", (_req, res) => {
  setNoStore(res);
  res.json(getInfo());
});

app.get("/downloads", (_req, res) => {
  setNoStore(res);
  res.json([...jobs.values()]);
});

app.post("/download", (req, res) => {
  setNoStore(res);
  try {
    validateDownloadRequest(req.body);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  return res.status(501).json({
    error: "Model downloads are not available in this hosted environment (requires local aria2c and disk storage).",
  });
});

app.post("/cancel", (req, res) => {
  setNoStore(res);
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const job = jobs.get(id);
  if (!job) {
    return res.status(404).json({ error: "Download job not found" });
  }
  if (job.state === "downloading") {
    job.state = "cancelled";
  }
  return res.json(job);
});

app.post("/context", (req, res) => {
  setNoStore(res);
  const ctx = Number(req.body?.ctx);
  if (!Number.isInteger(ctx) || (ctx !== 0 && (ctx < 1024 || ctx > 262144))) {
    return res.status(400).json({ error: "Context size must be between 1024 and 262144 (or 0 for default)." });
  }
  return res.status(501).json({
    error: "Live context resizing requires the local Windows helper (studio.py). Restart your model server with the new context flag instead.",
  });
});

app.get("/slot-cache", (_req, res) => {
  setNoStore(res);
  res.json({ count: 0, totalBytes: 0, capBytes: 4 * 2 ** 30, unsupported: true });
});

app.post(["/slot-cache/save", "/slot-cache/restore", "/slot-cache/clear"], (_req, res) => {
  setNoStore(res);
  res.status(501).json({ ok: false, error: "Persistent KV slot cache requires the local Windows helper (studio.py)." });
});

// ---------- optional llama.cpp / OpenAI-compatible proxy ----------
function isSafeProxyTarget(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function proxyRequest(req, res, targetPath) {
  const upstreamUrl = `${LLAMA_SERVER_URL}${targetPath}`;
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  const headers = { "Content-Type": "application/json" };
  if (typeof req.headers.authorization === "string") {
    headers.Authorization = req.headers.authorization;
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers: req.method === "GET" ? undefined : headers,
      body: req.method === "GET" ? undefined : JSON.stringify(req.body ?? {}),
      signal: controller.signal,
    });

    res.status(upstream.status);
    const contentType = upstream.headers.get("content-type");
    if (contentType) res.setHeader("Content-Type", contentType);
    setNoStore(res);

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    if (!res.headersSent) {
      res.status(502).json({
        error: { message: `Unable to reach LLAMA_SERVER_URL: ${err.message}` },
      });
    }
  }
}

const hasLlamaServer = Boolean(LLAMA_SERVER_URL) && isSafeProxyTarget(LLAMA_SERVER_URL);

app.get("/v1/models", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    return proxyRequest(req, res, `/v1/models${qs}`);
  }
  return res.json({ object: "list", data: [] });
});

app.get("/models", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    return proxyRequest(req, res, `/models${qs}`);
  }
  return res.json({ object: "list", data: [] });
});

app.post("/models/load", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    return proxyRequest(req, res, "/models/load");
  }
  return res.status(501).json({
    error: "Model loading requires a connected llama.cpp server (set LLAMA_SERVER_URL).",
  });
});

app.post("/models/unload", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    return proxyRequest(req, res, "/models/unload");
  }
  return res.status(501).json({
    error: "Model unloading requires a connected llama.cpp server (set LLAMA_SERVER_URL).",
  });
});

app.post("/v1/chat/completions", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    return proxyRequest(req, res, "/v1/chat/completions");
  }
  return res.status(501).json({
    error: {
      message: "No local llama.cpp server is connected. Set LLAMA_SERVER_URL to connect an OpenAI-compatible server.",
    },
  });
});

app.get("/props", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    return proxyRequest(req, res, `/props${qs}`);
  }
  return res.status(404).json({ error: "No llama.cpp server connected." });
});

app.get("/slots", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    const qs = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    return proxyRequest(req, res, `/slots${qs}`);
  }
  return res.status(404).json({ error: "No llama.cpp server connected." });
});

app.post("/tokenize", (req, res) => {
  setNoStore(res);
  if (hasLlamaServer) {
    return proxyRequest(req, res, "/tokenize");
  }
  return res.status(404).json({ error: "No llama.cpp server connected." });
});

app.post("/shutdown", (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    unsupported: true,
    error: "Safe shutdown requires the local SL Multitasker helper (studio.py) or running code-llm -stop."
  });
});

// ---------- ComfyUI & multi-source model stubs (local helper studio.py only) ----------
app.get("/comfy/discover", (_req, res) => {
  setNoStore(res);
  return res.json({
    installed: false,
    running: false,
    installs: [],
    selected: null,
    launchers: [],
    launcherId: "",
    extraArgs: "",
    tagFile: "",
    modelsDir: "",
    extraModelDirs: {},
    subfolders: {},
    offlineModels: {},
    modelMeta: {},
    port: 8188,
    startedBySL: false,
    unsupported: true,
    error: "ComfyUI PC scanning requires the local Windows helper (studio.py)."
  });
});

app.get("/comfy/status", (_req, res) => {
  setNoStore(res);
  return res.json({
    reachable: false,
    offline: true,
    url: "http://127.0.0.1:8188",
    queueRunning: 0,
    queuePending: 0,
    queueItems: { running: [], pending: [] },
    vramFree: 0,
    vramTotal: 0,
    checkpoints: [],
    loras: [],
    vaes: [],
    controlnets: [],
    upscaleModels: [],
    embeddings: [],
    clipModels: [],
    unetModels: [],
    samplers: [],
    schedulers: [],
    startedBySL: false,
    unsupported: true
  });
});

app.get("/comfy/models", (_req, res) => {
  setNoStore(res);
  return res.json({ modelsDir: "", items: [], totalBytes: 0, unsupported: true });
});

app.get("/comfy/log", (_req, res) => {
  setNoStore(res);
  return res.json({ lines: [], text: "", exists: false, unsupported: true });
});

app.get("/comfy/tags", (_req, res) => {
  setNoStore(res);
  return res.json({ tagFile: "", total: 0, items: [], unsupported: true });
});

app.post(["/comfy/start", "/comfy/stop", "/comfy/generate", "/comfy/upload", "/comfy/interrupt", "/comfy/queue/delete", "/comfy/free", "/comfy/models/delete", "/comfy/model-meta", "/comfy/identify"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "ComfyUI control requires the local Windows helper (studio.py)."
  });
});

app.get(["/comfy/history", "/comfy/view"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "ComfyUI output access requires the local Windows helper (studio.py)."
  });
});

app.get("/sources/config", (_req, res) => {
  setNoStore(res);
  return res.json({
    comfyInstallDir: "",
    comfyModelsDir: "",
    comfyPort: 8188,
    comfyLauncherId: "",
    comfyExtraArgs: "",
    launchers: [],
    autoStartComfy: false,
    subfolders: {},
    hasCivitaiKey: false,
    hasHfToken: false,
    hasGithubToken: false,
    unsupported: true
  });
});

app.post(["/sources/config", "/download/ext"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "Multi-source model config and downloads require the local Windows helper (studio.py)."
  });
});

app.get(["/sources/search", "/sources/detail"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "Multi-source model search requires the local SL Multitasker helper (studio.py)."
  });
});

// ---------- Coding workspace stubs (local helper studio.py only) ----------
app.get("/code/workspace", (_req, res) => {
  setNoStore(res);
  return res.json({
    root: "",
    name: "",
    recent: [],
    scripts: {},
    isGit: false,
    unsupported: true,
    error: "Local folder access requires the local SL Multitasker helper (studio.py)."
  });
});

app.get(["/code/tree", "/code/search", "/code/file", "/code/git/status", "/code/git/diff", "/code/exec/poll"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "Local coding workspace tools require the local SL Multitasker helper (studio.py)."
  });
});

app.post(["/code/workspace", "/code/file", "/code/file/delete", "/code/mkdir", "/code/git/action", "/code/exec/start", "/code/exec/stop"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "Local coding workspace tools require the local SL Multitasker helper (studio.py)."
  });
});

// ---------- static frontend ----------
app.use("/docs", express.static(DOCS_DIR, { fallthrough: true }));
app.use(
  express.static(WEBUI_DIR, {
    etag: false,
    setHeaders: (res) => setNoStore(res),
  })
);

app.use((req, res, next) => {
  if (req.method !== "GET" || path.extname(req.path)) {
    return next();
  }
  setNoStore(res);
  res.sendFile(path.join(WEBUI_DIR, "index.html"));
});

app.use((err, _req, res, _next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON body" });
  }
  console.error("[SL Multitasker] Server error:", err?.message || err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, HOST, () => {
  console.log(`SL Multitasker server listening on http://${HOST}:${PORT}`);
  if (hasLlamaServer) {
    console.log(`Proxying model API requests to ${LLAMA_SERVER_URL}`);
  }
});
