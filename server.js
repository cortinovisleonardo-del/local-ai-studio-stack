const express = require("express");
const crypto = require("node:crypto");
const dns = require("node:dns").promises;
const fs = require("node:fs");
const net = require("node:net");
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
// Trust upstream Nginx reverse proxy so X-Forwarded-Proto: https works for Secure cookies
app.set("trust proxy", 1);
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

function getDiskUsage() {
  try {
    if (typeof fs.statfsSync === "function") {
      const s = fs.statfsSync(ROOT);
      const bsize = Number(s.bsize) || 0;
      const total = Number(s.blocks) * bsize;
      const free = Number(s.bavail) * bsize;
      return { total, used: Math.max(0, total - free), free };
    }
  } catch {
    // Fallback below if statfs is unavailable
  }
  return { total: 0, used: 0, free: 0 };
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
  const disk = getDiskUsage();
  const installed = getInstalledModels();
  const installedSizes = {};
  let llmBytes = 0;
  for (const name of installed) {
    try {
      const sz = fs.statSync(path.join(MODELS_DIR, name)).size;
      installedSizes[name] = sz;
      llmBytes += sz;
    } catch {
      installedSizes[name] = 0;
    }
  }
  return {
    cpu: cpus[0]?.model?.trim() || `${os.platform()} ${os.arch()} CPU`,
    threads: cpus.length || 1,
    ram: os.totalmem(),
    gpu: null,
    vram: 0,
    gpuEngine: false,
    diskTotal: disk.total,
    diskUsed: disk.used,
    diskFree: disk.free,
    llmBytes,
    installedSizes,
    installed,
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

app.post("/download/retry", (req, res) => {
  setNoStore(res);
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const job = jobs.get(id);
  if (!job) {
    return res.status(404).json({ error: "Download job not found" });
  }
  return res.status(501).json({
    error: "Retrying downloads requires the local Windows helper (studio.py).",
  });
});

app.post("/downloads/retry-failed", (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    error: "Retrying failed downloads requires the local Windows helper (studio.py).",
  });
});

app.post("/downloads/remove", (req, res) => {
  setNoStore(res);
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const job = jobs.get(id);
  if (!job) return res.json({ ok: true, removed: 0 });
  if (job.state === "downloading") {
    return res.status(400).json({ error: "Cancel the active download before removing it." });
  }
  jobs.delete(id);
  return res.json({ ok: true, removed: 1 });
});

app.post("/downloads/clear", (req, res) => {
  setNoStore(res);
  const onlyFailed = Boolean(req.body?.onlyFailed);
  const includeFailed = req.body?.includeFailed === undefined ? true : Boolean(req.body.includeFailed);
  let removed = 0;
  for (const [id, job] of jobs.entries()) {
    const shouldDrop = onlyFailed
      ? (job.state === "error" || job.state === "cancelled")
      : (includeFailed ? job.state !== "downloading" : (job.state !== "downloading" && job.state !== "error"));
    if (shouldDrop) {
      jobs.delete(id);
      removed += 1;
    }
  }
  return res.json({ ok: true, removed });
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

app.get("/llm/kv-cache", (_req, res) => {
  setNoStore(res);
  return res.json({
    kvType: "auto",
    supported: ["auto", "f16", "q8_0", "q4_0"],
    caps: { fp8: false, turboQuant: false, jinja: false },
    unsupported: true,
  });
});

app.post("/llm/kv-cache", (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "KV cache precision configuration requires the local Windows helper (studio.py).",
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

app.get("/shutdown/status", (_req, res) => {
  setNoStore(res);
  return res.json({
    supported: false,
    reason: "Safe shutdown requires the local SL Multitasker helper (studio.py) or running code-llm -stop."
  });
});

app.post("/shutdown", (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    unsupported: true,
    error: "Safe shutdown requires the local SL Multitasker helper (studio.py) or running code-llm -stop."
  });
});

// ---------- Tag dataset engine (full parity for Express preview & offline mode) ----------
const TAGS_DIR = path.join(ROOT, "presets", "tags");
const TAG_FALLBACK_FILE = path.join(TAGS_DIR, "danbooru_tags.csv");
const TAG_MANIFEST_FILE = path.join(TAGS_DIR, "datasets.json");
const TAG_MAX_BYTES = 16 * 1024 * 1024;
const TAG_MAX_ENTRIES = 120000;
const TAG_MAX_DATASETS = 32;
const VALID_TAG_CATS = [0, 1, 3, 4, 5];
const TAG_CAT_MAP = {
  "0": 0, general: 0, tag: 0,
  "1": 1, artist: 1, creator: 1,
  "3": 3, copyright: 3, series: 3, parody: 3,
  "4": 4, character: 4, char: 4,
  "5": 5, meta: 5, quality: 5, "7": 5, "8": 5,
};
const TAG_ALLOWED_HOSTS = new Set([
  "huggingface.co",
  "hf.co",
  "raw.githubusercontent.com",
  "gist.githubusercontent.com",
  "github.com",
  "danbooru.donmai.us",
  "cdn.donmai.us",
]);
const TAG_CDN_SUFFIXES = [".hf.co", ".huggingface.co", ".githubusercontent.com", ".donmai.us"];
const TAG_REMOTE_PRESETS = [
  {
    id: "a1111_danbooru_csv",
    label: "Danbooru Selected Tags CSV (~120k tags)",
    url: "https://raw.githubusercontent.com/DominikDoom/a1111-sd-webui-tagcomplete/main/tags/danbooru.csv",
    note: "Standard DominikDoom tagcomplete CSV with categories and post counts",
  },
  {
    id: "a1111_e621_csv",
    label: "e621 Tags CSV (a1111-tagcomplete)",
    url: "https://raw.githubusercontent.com/DominikDoom/a1111-sd-webui-tagcomplete/main/tags/e621.csv",
    note: "Standard e621 CSV tag list from a1111-sd-webui-tagcomplete",
  },
];

function mkPackTags(spec) {
  return spec.map(([tag, cat, count]) => ({ tag, cat, count }));
}

const TAG_STARTER_PACKS = [
  {
    id: "danbooru_essentials",
    name: "Danbooru Essentials",
    description: "High-frequency characters, composition, lighting, outfits, backgrounds, and meta quality tags (~140 tags, zero network).",
    tags: mkPackTags([
      ["1girl", 0, 6268955], ["solo", 0, 5120000], ["long_hair", 0, 4180000], ["breasts", 0, 3910000],
      ["looking_at_viewer", 0, 3620000], ["blush", 0, 3190000], ["smile", 0, 3100000], ["open_mouth", 0, 2750000],
      ["short_hair", 0, 2540000], ["blue_eyes", 0, 2320000], ["blonde_hair", 0, 2190000], ["brown_hair", 0, 2150000],
      ["black_hair", 0, 2080000], ["1boy", 0, 1980000], ["red_eyes", 0, 1790000], ["simple_background", 0, 1760000],
      ["shirt", 0, 1730000], ["thighhighs", 0, 1680000], ["dress", 0, 1640000], ["white_background", 0, 1590000],
      ["skirt", 0, 1540000], ["hair_ornament", 0, 1510000], ["glove", 0, 1490000], ["hat", 0, 1420000],
      ["ribbon", 0, 1390000], ["brown_eyes", 0, 1340000], ["bow", 0, 1310000], ["school_uniform", 0, 1290000],
      ["animal_ears", 0, 1260000], ["bangs", 0, 1240000], ["upper_body", 0, 1210000], ["sitting", 0, 1180000],
      ["twintails", 0, 1140000], ["green_eyes", 0, 1110000], ["silver_hair", 0, 1080000], ["lying", 0, 1040000],
      ["standing", 0, 1020000], ["outdoors", 0, 990000], ["sky", 0, 970000], ["cloud", 0, 940000],
      ["purple_eyes", 0, 910000], ["hair_between_eyes", 0, 890000], ["closed_eyes", 0, 875000], ["sweat", 0, 860000],
      ["tail", 0, 850000], ["jacket", 0, 840000], ["collarbone", 0, 825000], ["ponytail", 0, 810000],
      ["white_hair", 0, 795000], ["choker", 0, 780000], ["flower", 0, 760000], ["red_hair", 0, 745000],
      ["blue_hair", 0, 730000], ["yellow_eyes", 0, 715000], ["pink_hair", 0, 700000], ["glasses", 0, 685000],
      ["night", 0, 670000], ["hoodie", 0, 655000], ["boots", 0, 640000], ["wings", 0, 625000],
      ["cowboy_shot", 0, 610000], ["portrait", 0, 595000], ["full_body", 0, 580000], ["backlighting", 0, 565000],
      ["depth_of_field", 0, 550000], ["cinematic_lighting", 0, 535000], ["dramatic_shadows", 0, 520000], ["moonlight", 0, 505000],
      ["rain", 0, 490000], ["water", 0, 475000], ["forest", 0, 460000], ["city", 0, 445000],
      ["window", 0, 430000], ["reflection", 0, 415000], ["sparkles", 0, 400000], ["floating_hair", 0, 390000],
      ["wind", 0, 380000], ["sunset", 0, 370000], ["lantern", 0, 360000], ["sword", 0, 350000],
      ["witch_hat", 0, 340000], ["cape", 0, 330000], ["armor", 0, 320000], ["katana", 0, 310000],
      ["scarf", 0, 300000], ["earrings", 0, 290000], ["necklace", 0, 280000], ["halo", 0, 270000],
      ["horns", 0, 260000], ["fang", 0, 250000], ["freckles", 0, 240000], ["tears", 0, 230000],
      ["sleeping", 0, 220000], ["running", 0, 210000], ["jumping", 0, 200000], ["dutch_angle", 0, 195000],
      ["from_above", 0, 190000], ["from_below", 0, 185000], ["from_behind", 0, 180000], ["close-up", 0, 175000],
      ["masterpiece", 5, 2950000], ["best_quality", 5, 2650000], ["highres", 5, 4800000], ["absurdres", 5, 2400000],
      ["amazing_quality", 5, 1100000], ["very_aesthetic", 5, 950000], ["newest", 5, 820000], ["lowres", 5, 1500000],
      ["worst_quality", 5, 1400000], ["bad_anatomy", 5, 920000], ["bad_hands", 5, 880000], ["watermark", 5, 760000],
      ["signature", 5, 680000], ["text", 5, 640000], ["blurry", 5, 590000], ["chromatic_aberration", 5, 310000],
      ["touhou", 3, 980000], ["original", 3, 1850000], ["genshin_impact", 3, 620000], ["blue_archive", 3, 540000],
      ["fate/grand_order", 3, 490000], ["honkai:_star_rail", 3, 410000], ["hololive", 3, 510000], ["pokemon", 3, 460000],
      ["hatsune_miku", 4, 385000], ["hakurei_reimu", 4, 245000], ["kirisame_marisa", 4, 215000], ["artoria_pendragon", 4, 175000],
      ["raiden_shogun", 4, 145000], ["furina_(genshin_impact)", 4, 130000], ["remilia_scarlet", 4, 128000], ["izayoi_sakuya", 4, 125000],
      ["wlop", 1, 92000], ["ilya_kuvshinov", 1, 68000], ["kantoku", 1, 62000], ["mika_pikazo", 1, 58000],
      ["ask_(askzy)", 1, 54000], ["loundraw", 1, 48000], ["cutesexyrobutts", 1, 74000], ["chihuri", 1, 42000],
    ]),
  },
  {
    id: "pony_illustrious",
    name: "Pony / Illustrious Quality & Composition",
    description: "Curated Pony XL, Illustrious XL, and NoobAI quality triggers, camera angles, lighting, and negative tags.",
    tags: mkPackTags([
      ["score_9", 5, 3200000], ["score_8_up", 5, 3100000], ["score_7_up", 5, 3050000], ["score_6_up", 5, 2100000],
      ["score_5_up", 5, 1600000], ["score_4_up", 5, 1200000], ["source_anime", 5, 1900000], ["source_cartoon", 5, 520000],
      ["source_pony", 5, 480000], ["source_furry", 5, 410000], ["rating_safe", 5, 1450000], ["rating_questionable", 5, 620000],
      ["masterpiece", 5, 3400000], ["best_quality", 5, 3100000], ["amazing_quality", 5, 2400000], ["very_aesthetic", 5, 2200000],
      ["absurdres", 5, 2600000], ["highres", 5, 2900000], ["newest", 5, 1700000], ["recent", 5, 1300000],
      ["worst_quality", 5, 2800000], ["low_quality", 5, 2500000], ["lowres", 5, 2400000], ["bad_anatomy", 5, 1900000],
      ["bad_hands", 5, 1850000], ["missing_fingers", 5, 1350000], ["extra_digits", 5, 1250000], ["fewer_digits", 5, 1150000],
      ["jpeg_artifacts", 5, 980000], ["signature", 5, 940000], ["watermark", 5, 930000], ["username", 5, 860000],
      ["1girl", 0, 5800000], ["1boy", 0, 2100000], ["solo", 0, 4900000], ["2girls", 0, 1200000],
      ["dynamic_angle", 0, 680000], ["dynamic_pose", 0, 640000], ["cinematic_composition", 0, 590000], ["dramatic_lighting", 0, 720000],
      ["rim_lighting", 0, 610000], ["volumetric_lighting", 0, 540000], ["soft_lighting", 0, 520000], ["depth_of_field", 0, 780000],
      ["bokeh", 0, 490000], ["lens_flare", 0, 340000], ["motion_blur", 0, 310000], ["foreshortening", 0, 360000],
      ["looking_at_viewer", 0, 3400000], ["looking_away", 0, 640000], ["looking_back", 0, 620000], ["eye_contact", 0, 420000],
      ["painterly", 0, 450000], ["anime_coloring", 0, 510000], ["cel_shading", 0, 440000], ["impasto", 0, 260000],
      ["lineart", 0, 480000], ["sketch", 0, 410000], ["monochrome", 0, 530000], ["greyscale", 0, 490000],
      ["vibrant_colors", 0, 430000], ["warm_lighting", 0, 390000], ["cool_lighting", 0, 370000], ["neon_lights", 0, 340000],
      ["cyberpunk", 0, 320000], ["fantasy", 0, 470000], ["sci-fi", 0, 310000], ["steampunk", 0, 210000],
      ["cherry_blossoms", 0, 390000], ["snow", 0, 350000], ["starry_sky", 0, 410000], ["golden_hour", 0, 380000],
    ]),
  },
  {
    id: "e621_essentials",
    name: "e621 Essentials",
    description: "Popular e621 species, shading, environment, and style tags for furry/anthro models.",
    tags: mkPackTags([
      ["anthro", 0, 2650000], ["solo", 0, 2100000], ["female", 0, 1950000], ["male", 0, 1850000],
      ["fur", 0, 1740000], ["clothed", 0, 1420000], ["clothing", 0, 1380000], ["hair", 0, 1310000],
      ["looking_at_viewer", 0, 1290000], ["smile", 0, 1210000], ["mammal", 0, 2400000], ["canid", 0, 980000],
      ["canine", 0, 960000], ["felid", 0, 740000], ["feline", 0, 720000], ["fox", 0, 690000],
      ["wolf", 0, 650000], ["dragon", 0, 580000], ["scalie", 0, 540000], ["avian", 0, 320000],
      ["feral", 0, 510000], ["tuft", 0, 490000], ["snout", 0, 470000], ["tail", 0, 1620000],
      ["paws", 0, 620000], ["claws", 0, 590000], ["wings", 0, 480000], ["horns", 0, 460000],
      ["fangs", 0, 440000], ["big_tail", 0, 390000], ["fluffy", 0, 380000], ["fluffy_tail", 0, 370000],
      ["digital_media_(artwork)", 5, 1950000], ["hi_res", 5, 1820000], ["absurd_res", 5, 1120000], ["detailed_background", 0, 610000],
      ["simple_background", 0, 890000], ["outside", 0, 670000], ["inside", 0, 580000], ["night", 0, 420000],
      ["forest", 0, 360000], ["portrait", 0, 440000], ["half-length_portrait", 0, 350000], ["full-length_portrait", 0, 340000],
      ["shaded", 0, 720000], ["soft_shading", 0, 410000], ["cel_shading", 0, 390000], ["eyeshine", 0, 280000],
      ["ears_back", 0, 270000], ["inner_ear_fluff", 0, 330000], ["whiskers", 0, 310000], ["countershading", 0, 450000],
      ["two_tone_fur", 0, 360000], ["markings", 0, 420000], ["stripes", 0, 340000], ["spots", 0, 310000],
      ["pokemon_(species)", 3, 680000], ["digimon_(species)", 3, 190000], ["zootopia", 3, 145000], ["beastars", 3, 125000],
      ["nick_wilde", 4, 98000], ["judy_hopps", 4, 94000], ["krystal", 4, 86000], ["lucario", 4, 142000],
    ]),
  },
  {
    id: "flux_photography",
    name: "Photography, Realism & Flux Lighting",
    description: "Camera optics, film stocks, studio lighting, materials, skin/fabric detail, and realism terms for Flux, SDXL, and Qwen (~80 tags).",
    tags: mkPackTags([
      ["photorealistic", 5, 2200000], ["raw_photo", 5, 1950000], ["editorial_photography", 5, 1450000], ["film_photography", 5, 1320000],
      ["35mm_film", 0, 1480000], ["medium_format", 0, 920000], ["kodak_portra_400", 0, 840000], ["fujifilm_pro_400h", 0, 620000],
      ["cinestill_800t", 0, 710000], ["ilford_hp5", 0, 410000], ["85mm_f/1.4", 0, 1180000], ["50mm_f/1.2", 0, 1120000],
      ["24mm_wide_angle", 0, 780000], ["anamorphic_lens", 0, 690000], ["shallow_depth_of_field", 0, 1650000], ["creamy_bokeh", 0, 940000],
      ["film_grain", 0, 1380000], ["natural_skin_texture", 0, 1250000], ["skin_pores", 0, 890000], ["subsurface_scattering", 0, 760000],
      ["chiaroscuro", 0, 820000], ["rembrandt_lighting", 0, 790000], ["split_lighting", 0, 560000], ["butterfly_lighting", 0, 480000],
      ["softbox_lighting", 0, 720000], ["ring_light", 0, 440000], ["golden_hour", 0, 1520000], ["blue_hour", 0, 980000],
      ["overcast_daylight", 0, 830000], ["window_light", 0, 910000], ["practical_lighting", 0, 640000], ["volumetric_haze", 0, 860000],
      ["neon_reflections", 0, 770000], ["wet_asphalt", 0, 690000], ["rainy_street", 0, 740000], ["candid_portrait", 0, 1190000],
      ["environmental_portrait", 0, 850000], ["fashion_editorial", 0, 1080000], ["architectural_photography", 0, 760000], ["street_photography", 0, 1140000],
      ["macro_photography", 0, 880000], ["long_exposure", 0, 670000], ["motion_blur", 0, 790000], ["tilt_shift", 0, 420000],
      ["color_grading", 0, 950000], ["teal_and_orange", 0, 530000], ["muted_tones", 0, 680000], ["high_contrast", 0, 970000],
      ["matte_finish", 0, 490000], ["brushed_metal", 0, 580000], ["linen_texture", 0, 430000], ["weathered_concrete", 0, 470000],
      ["condensation_droplets", 0, 460000], ["caustics", 0, 510000], ["dust_motes", 0, 620000], ["lens_flare", 0, 730000],
      ["catchlight", 0, 810000], ["flyaway_hairs", 0, 640000], ["faint_freckles", 0, 590000], ["specular_highlights", 0, 660000],
    ]),
  },
  {
    id: "anime_styles_effects",
    name: "Anime Styles, Effects & Framing",
    description: "Traditional & digital art mediums, expressive camera angles, atmospheric effects, and stylized rendering tags (~70 tags).",
    tags: mkPackTags([
      ["watercolor_(medium)", 0, 890000], ["oil_painting_(medium)", 0, 760000], ["ink_(medium)", 0, 640000], ["gouache_(medium)", 0, 410000],
      ["colored_pencil_(medium)", 0, 380000], ["pastel_(medium)", 0, 340000], ["cel_shading", 0, 920000], ["painterly", 0, 980000],
      ["thick_outline", 0, 520000], ["lineless", 0, 460000], ["sketch", 0, 1120000], ["pixel_art", 0, 740000],
      ["ukiyo-e", 0, 360000], ["stained_glass", 0, 440000], ["retro_artstyle", 0, 680000], ["1990s_(style)", 0, 610000],
      ["1980s_(style)", 0, 430000], ["anime_screencap", 0, 870000], ["key_visual", 0, 590000], ["official_art", 5, 1480000],
      ["fisheye", 0, 620000], ["vanishing_point", 0, 540000], ["extreme_perspective", 0, 490000], ["dutch_angle", 0, 690000],
      ["low-angle_view", 0, 810000], ["high-angle_view", 0, 770000], ["bird's-eye_view", 0, 530000], ["worm's-eye_view", 0, 450000],
      ["over-the-shoulder_shot", 0, 510000], ["wide_shot", 0, 720000], ["panoramic", 0, 390000], ["split_screen", 0, 420000],
      ["motion_lines", 0, 680000], ["speed_lines", 0, 590000], ["impact_frame", 0, 350000], ["chromatic_aberration", 0, 740000],
      ["bloom", 0, 660000], ["light_particles", 0, 840000], ["floating_petals", 0, 790000], ["sakura_petals", 0, 710000],
      ["falling_leaves", 0, 560000], ["snowflakes", 0, 670000], ["embers", 0, 640000], ["bioluminescence", 0, 580000],
      ["magic_circle", 0, 610000], ["aurora", 0, 470000], ["crescent_moon", 0, 630000], ["torii", 0, 520000],
      ["floating_island", 0, 410000], ["ruins", 0, 550000], ["library", 0, 480000], ["cathedral", 0, 440000],
      ["train_interior", 0, 460000], ["classroom_window", 0, 530000], ["starry_night", 0, 650000], ["sunbeam", 0, 720000],
    ]),
  },
];

const tagState = {
  signature: "",
  path: "",
  tags: [],
  prefix2: new Map(),
  queryCache: new Map(),
  fileCache: new Map(),
  memoryDatasets: new Map(),
};

function normTagCat(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  const s = String(raw).trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TAG_CAT_MAP, s)) return TAG_CAT_MAP[s];
  const n = Number.parseInt(s, 10);
  if (VALID_TAG_CATS.includes(n)) return n;
  if (n === 7 || n === 8) return 5;
  return 0;
}

function normTagName(raw) {
  const t = String(raw || "").trim().toLowerCase().replace(/\s+/g, "_").replace(/_{2,}/g, "_").replace(/^,+|,+$/g, "");
  if (!t || t.length > 100 || /[\r\n\0]/.test(t)) return "";
  return t;
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQ = false;
      } else {
        cur += ch;
      }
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

function parseTagText(rawText) {
  const map = new Map();
  const lines = String(rawText || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (map.size >= TAG_MAX_ENTRIES) break;
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const row = parseCsvLine(line);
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
      if (/^\d+$/.test(c3)) {
        cat = normTagCat(c2);
        count = Number.parseInt(c3, 10);
      } else if (/^\d+$/.test(c2)) {
        count = Number.parseInt(c2, 10);
        cat = normTagCat(c3);
      }
    } else if (row.length === 2) {
      const c2 = String(row[1] || "").trim();
      if (/^\d+$/.test(c2)) count = Number.parseInt(c2, 10);
      else cat = normTagCat(c2);
    } else if (first.includes("\t")) {
      const parts = first.split("\t");
      tagRaw = parts[0].trim();
      if (parts.length >= 3 && /^\d+$/.test(parts[2].trim())) {
        cat = normTagCat(parts[1]);
        count = Number.parseInt(parts[2].trim(), 10);
      } else if (parts.length >= 2 && /^\d+$/.test(parts[1].trim())) {
        count = Number.parseInt(parts[1].trim(), 10);
      }
    } else {
      const m = first.match(/^(\S+)\s+(\d+)$/);
      if (m) {
        tagRaw = m[1];
        count = Number.parseInt(m[2], 10);
      }
    }
    const tag = normTagName(tagRaw);
    if (!tag) continue;
    const prev = map.get(tag);
    if (!prev || count > prev.count || (count === prev.count && prev.cat === 0 && cat !== 0)) {
      map.set(tag, { tag, sp: tag.replace(/_/g, " "), count: Math.max(0, count), cat });
    }
  }
  return [...map.values()].sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

function buildPrefix2(tags) {
  const idx = new Map();
  for (const e of tags) {
    if (e.tag.length >= 2) {
      const k1 = e.tag.slice(0, 2);
      if (!idx.has(k1)) idx.set(k1, []);
      idx.get(k1).push(e);
      const k2 = e.sp.slice(0, 2);
      if (k2 !== k1) {
        if (!idx.has(k2)) idx.set(k2, []);
        idx.get(k2).push(e);
      }
    }
  }
  return idx;
}

function slugifyDatasetId(rawName, usedIds = []) {
  const used = new Set([...usedIds].map((x) => String(x || "").toLowerCase()));
  let base = String(rawName || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36);
  if (!base || !/^[a-z0-9]/.test(base)) base = "dataset";
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const cand = `${base.slice(0, 30)}_${n}`;
    if (!used.has(cand)) return cand;
  }
  return `dataset_${Date.now()}`;
}

function titleFromFilename(filePath) {
  const stem = path.basename(filePath, path.extname(filePath));
  if (stem.toLowerCase() === "danbooru_tags") return "Danbooru Tags";
  return stem.replace(/[_-]+/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()).trim() || stem;
}

function safeDatasetPathInDir(id) {
  const cleanId = String(id || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(cleanId)) {
    throw new Error("Invalid dataset identifier");
  }
  const dirResolved = path.resolve(TAGS_DIR);
  const fileName = cleanId === "danbooru_tags" ? "danbooru_tags.csv" : `${cleanId}.csv`;
  const target = path.resolve(dirResolved, fileName);
  if (!target.startsWith(dirResolved + path.sep)) {
    throw new Error("Dataset path outside presets/tags directory");
  }
  return target;
}

function readDatasetFileCached(filePath, dsId = "") {
  if (dsId && tagState.memoryDatasets.has(dsId) && (!filePath || filePath === "(in-memory)")) {
    return { mtimeMs: tagState.memoryDatasets.get(dsId).mtimeMs, tags: tagState.memoryDatasets.get(dsId).tags };
  }
  if (!filePath || filePath === "(in-memory)" || !fs.existsSync(filePath)) {
    return { mtimeMs: 0, tags: [] };
  }
  const st = fs.statSync(filePath);
  const prev = tagState.fileCache.get(filePath);
  if (prev && prev.mtimeMs === st.mtimeMs) return prev;
  const raw = fs.readFileSync(filePath, "utf8").slice(0, TAG_MAX_BYTES);
  const parsed = parseTagText(raw);
  const rec = { mtimeMs: st.mtimeMs, tags: parsed };
  tagState.fileCache.set(filePath, rec);
  return rec;
}

function saveDatasetRegistry(list) {
  try {
    fs.mkdirSync(TAGS_DIR, { recursive: true });
    const clean = list.slice(0, TAG_MAX_DATASETS).map((d) => ({
      id: d.id,
      name: d.name,
      file: d.file,
      enabled: d.enabled !== false,
      source: d.source || "local",
      count: Number(d.count || 0),
    }));
    const tmp = TAG_MANIFEST_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ datasets: clean }, null, 2), "utf8");
    fs.renameSync(tmp, TAG_MANIFEST_FILE);
  } catch {
    // Ignore read-only disk errors; memoryDatasets keeps runtime state
  }
}

function loadDatasetRegistry() {
  const dirResolved = path.resolve(TAGS_DIR);
  const entries = [];
  const seenFiles = new Set();
  const seenIds = new Set();
  let manifestLoaded = false;

  try {
    if (fs.existsSync(TAG_MANIFEST_FILE)) {
      const raw = JSON.parse(fs.readFileSync(TAG_MANIFEST_FILE, "utf8") || "{}");
      if (Array.isArray(raw?.datasets)) {
        manifestLoaded = true;
        for (const row of raw.datasets) {
          if (!row || typeof row !== "object") continue;
          const f = String(row.file || "").trim();
          const id = String(row.id || "").trim().toLowerCase();
          if (!/^[a-z0-9][a-z0-9_-]{0,48}$/.test(id) || seenIds.has(id)) continue;
          const inMem = f === "(in-memory)" && tagState.memoryDatasets.has(id);
          if (!inMem && (!f || !fs.existsSync(f))) continue;
          const rec = readDatasetFileCached(f, id);
          seenIds.add(id);
          if (f && f !== "(in-memory)") seenFiles.add(path.resolve(f));
          entries.push({
            id,
            name: String(row.name || titleFromFilename(f || id)).trim().slice(0, 60),
            file: f,
            enabled: row.enabled !== false,
            source: String(row.source || "local"),
            count: rec.tags.length || Number(row.count || 0),
            removable: true,
          });
        }
      }
    }
  } catch {
    // Recover from disk scan below
  }

  // Auto-discover CSV/TXT/TSV files dropped into presets/tags/
  try {
    if (fs.existsSync(TAGS_DIR)) {
      const dirFiles = fs.readdirSync(TAGS_DIR)
        .filter((fn) => /\.(csv|txt|tsv)$/i.test(fn))
        .sort((a, b) => (a === "danbooru_tags.csv" ? -1 : b === "danbooru_tags.csv" ? 1 : a.localeCompare(b)));
      for (const fn of dirFiles) {
        if (entries.length >= TAG_MAX_DATASETS) break;
        const full = path.resolve(dirResolved, fn);
        if (!full.startsWith(dirResolved + path.sep) || seenFiles.has(full)) continue;
        if (!fs.statSync(full).isFile()) continue;
        const id = fn.toLowerCase() === "danbooru_tags.csv" && !seenIds.has("danbooru_tags")
          ? "danbooru_tags"
          : slugifyDatasetId(path.basename(fn, path.extname(fn)), seenIds);
        const rec = readDatasetFileCached(full, id);
        seenIds.add(id);
        seenFiles.add(full);
        entries.push({
          id,
          name: titleFromFilename(fn),
          file: full,
          enabled: true,
          source: "local",
          count: rec.tags.length,
          removable: true,
        });
      }
    }
  } catch {
    // Ignore scan failure
  }

  // Include any memory-only fallback datasets
  for (const [id, mem] of tagState.memoryDatasets.entries()) {
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    entries.push({
      id,
      name: mem.name,
      file: "(in-memory)",
      enabled: mem.enabled !== false,
      source: mem.source || "local",
      count: mem.tags.length,
      removable: true,
    });
  }

  if (entries.length && !manifestLoaded) {
    saveDatasetRegistry(entries);
  }
  return entries;
}

function ensureTagIndexLoaded(forceRebuild = false) {
  const datasets = loadDatasetRegistry();
  const active = datasets.filter((d) => d.enabled);
  const sigParts = [];
  const loadedParts = [];

  for (const ds of active) {
    try {
      const rec = readDatasetFileCached(ds.file, ds.id);
      ds.count = rec.tags.length;
      sigParts.push(`${ds.id}:${ds.file}:${rec.mtimeMs}:${rec.tags.length}`);
      loadedParts.push({ ds, tags: rec.tags });
    } catch {
      sigParts.push(`${ds.id}:err`);
    }
  }

  const nextSig = sigParts.join("|");
  if (!forceRebuild && nextSig === tagState.signature && (tagState.tags.length > 0 || active.length === 0)) {
    return tagState.tags;
  }

  const merged = new Map();
  for (const { ds, tags } of loadedParts) {
    for (const e of tags) {
      const prev = merged.get(e.tag);
      if (!prev) {
        merged.set(e.tag, { tag: e.tag, sp: e.sp, count: e.count, cat: e.cat, datasetId: ds.id, dataset: ds.name });
      } else {
        const takeNew = e.count > prev.count;
        const bestCat = (e.cat !== 0 && (prev.cat === 0 || takeNew)) ? e.cat : prev.cat;
        merged.set(e.tag, {
          tag: e.tag,
          sp: e.sp,
          count: Math.max(prev.count, e.count),
          cat: bestCat,
          datasetId: takeNew ? ds.id : prev.datasetId,
          dataset: takeNew ? ds.name : prev.dataset,
        });
      }
    }
  }

  const combined = [...merged.values()]
    .sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
    .slice(0, TAG_MAX_ENTRIES);

  tagState.signature = nextSig;
  tagState.path = active.length ? active[0].file : "";
  tagState.tags = combined;
  tagState.prefix2 = buildPrefix2(combined);
  tagState.queryCache.clear();
  return tagState.tags;
}

function getCategoryCounts(tags) {
  const counts = { "0": 0, "1": 0, "3": 0, "4": 0, "5": 0 };
  for (const e of tags) {
    const k = String(VALID_TAG_CATS.includes(e.cat) ? e.cat : 0);
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

function isPublicIpAddress(ipStr) {
  const clean = String(ipStr || "").trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!clean) return false;
  if (clean === "::" || clean === "::1" || clean === "0.0.0.0") return false;
  if (clean.startsWith("::ffff:")) {
    return isPublicIpAddress(clean.slice(7));
  }
  const kind = net.isIP(clean);
  if (kind === 4) {
    const p = clean.split(".").map((x) => Number.parseInt(x, 10));
    if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return false;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
    if (p[0] === 169 && p[1] === 254) return false;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
    if (p[0] === 192 && p[1] === 168) return false;
    if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return false;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19 || (p[1] === 51 && p[2] === 100))) return false;
    if (p[0] === 203 && p[1] === 0 && p[2] === 113) return false;
    if (p[0] >= 224) return false;
    return true;
  }
  if (kind === 6) {
    if (clean.startsWith("fe8") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) return false;
    if (clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("ff")) return false;
    return true;
  }
  return false;
}

async function assertSafeTagUrl(rawUrl, allowCdn = false) {
  let u;
  try {
    u = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid URL");
  }
  if (u.protocol !== "https:" || !u.hostname) {
    throw new Error("Only HTTPS URLs on Hugging Face, GitHub, or Danbooru are allowed");
  }
  const host = u.hostname.toLowerCase();
  const hostOk = TAG_ALLOWED_HOSTS.has(host) || (allowCdn && TAG_CDN_SUFFIXES.some((s) => host.endsWith(s)));
  if (!hostOk) {
    throw new Error("Blocked external host: " + host);
  }
  if (net.isIP(host)) {
    if (!isPublicIpAddress(host)) throw new Error("Blocked non-public IP address");
    return u.toString();
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const r of records) {
      if (!isPublicIpAddress(r.address)) {
        throw new Error("Blocked private or loopback DNS target");
      }
    }
  } catch (err) {
    if (err && /Blocked/.test(err.message)) throw err;
  }
  return u.toString();
}

function normalizeRemoteTagUrl(rawUrl) {
  let u = String(rawUrl || "").trim();
  const gh = u.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+)$/i);
  if (gh) u = `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}`;
  const hf = u.match(/^https:\/\/(huggingface\.co|hf\.co)\/([^/]+\/[^/]+)\/blob\/(.+)$/i);
  if (hf) u = `https://${hf[1]}/${hf[2]}/resolve/${hf[3]}`;
  return u;
}

async function safeFetchTagText(startUrl, headers = {}) {
  let cur = await assertSafeTagUrl(startUrl, false);
  for (let hop = 0; hop < 5; hop++) {
    const resp = await fetch(cur, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(25000),
    });
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get("location")) {
      const next = new URL(resp.headers.get("location"), cur).toString();
      cur = await assertSafeTagUrl(next, true);
      continue;
    }
    if (!resp.ok) {
      throw new Error(`Remote host returned HTTP ${resp.status}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    return { url: cur, text: buf.subarray(0, TAG_MAX_BYTES).toString("utf8") };
  }
  throw new Error("Too many redirects");
}

function requireSameOrigin(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const oHost = new URL(origin).host.toLowerCase();
    const rHost = String(req.headers.host || "").toLowerCase();
    if (oHost && rHost && oHost === rHost) return true;
  } catch {
    // Reject invalid Origin
  }
  res.status(403).json({ error: "Cross-origin tag dataset mutation blocked" });
  return false;
}

// ---------- ComfyUI & multi-source model stubs + real tag dataset API ----------
app.get("/comfy/discover", (_req, res) => {
  setNoStore(res);
  const tags = ensureTagIndexLoaded();
  const datasets = loadDatasetRegistry();
  const active = datasets.filter((d) => d.enabled);
  return res.json({
    installed: false,
    running: false,
    installs: [],
    selected: null,
    launchers: [],
    launcherId: "",
    extraArgs: "",
    tagFile: active.length ? (active[0].file || tagState.path || TAG_FALLBACK_FILE) : "",
    tagCount: tags.length,
    tagDatasets: datasets,
    modelsDir: "",
    extraModelDirs: {},
    subfolders: {},
    offlineModels: {},
    adetailerModels: { bbox: [], segm: [], sams: [], other: [], all: [], installedPacks: [] },
    detailerNodes: { installedPacks: [] },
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
    ultralyticsDetectors: [],
    ultralyticsBbox: [],
    ultralyticsSegm: [],
    samModels: [],
    adetailerOther: [],
    detailerNodes: {
      FaceDetailer: false,
      UltralyticsDetectorProvider: false,
      SAMLoader: false,
      DetailerForEach: false,
      ImageScale: false,
      ImageScaleBy: false,
      LatentUpscaleBy: false,
      installedPacks: [],
    },
    fastEngine: false,
    samplers: [],
    schedulers: [],
    startedBySL: false,
    unsupported: true
  });
});

app.get("/comfy/adetailer/scan", (_req, res) => {
  setNoStore(res);
  return res.json({
    ok: false,
    bbox: [],
    segm: [],
    sams: [],
    other: [],
    all: [],
    installedPacks: [],
    detailerNodes: {
      FaceDetailer: false,
      UltralyticsDetectorProvider: false,
      SAMLoader: false,
      DetailerForEach: false,
      ImageScale: false,
      ImageScaleBy: false,
      LatentUpscaleBy: false,
      installedPacks: [],
    },
    reachable: false,
    unsupported: true,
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

app.get("/comfy/tags", (req, res) => {
  setNoStore(res);
  const tags = ensureTagIndexLoaded();
  const datasets = loadDatasetRegistry();
  const activeCount = datasets.filter((d) => d.enabled).length;
  const q = String(req.query?.q || "").trim().toLowerCase().replace(/\s+/g, "_");
  const lim = Math.max(1, Math.min(40, Number.parseInt(String(req.query?.limit || "20"), 10) || 20));
  const rawCat = String(req.query?.cat ?? "").trim();
  const catFilter = rawCat !== "" ? normTagCat(rawCat) : null;
  const tagFile = tags.length ? (tagState.path || TAG_FALLBACK_FILE) : "";
  if (!tags.length) return res.json({ tagFile: "", activeDatasets: activeCount, total: 0, items: [] });

  const toItem = (e) => ({ tag: e.tag, count: e.count, cat: e.cat, dataset: e.dataset || "" });
  const okCat = (k) => catFilter === null || k === catFilter;
  if (!q) {
    const out = [];
    for (const e of tags) {
      if (okCat(e.cat)) {
        out.push(toItem(e));
        if (out.length >= lim) break;
      }
    }
    return res.json({ tagFile, activeDatasets: activeCount, total: tags.length, items: out });
  }

  const cKey = `${q}|${lim}|${catFilter ?? ""}`;
  if (tagState.queryCache.has(cKey)) {
    return res.json({ tagFile, activeDatasets: activeCount, total: tags.length, items: tagState.queryCache.get(cKey) });
  }

  const qSpace = q.replace(/_/g, " ");
  const prefix = [];
  const seen = new Set();
  if (q.length >= 2 && tagState.prefix2.size) {
    const b1 = tagState.prefix2.get(q.slice(0, 2)) || [];
    const b2 = qSpace.slice(0, 2) !== q.slice(0, 2) ? (tagState.prefix2.get(qSpace.slice(0, 2)) || []) : [];
    for (const bucket of [b1, b2]) {
      for (const e of bucket) {
        if (seen.has(e.tag) || !okCat(e.cat)) continue;
        if (e.tag.startsWith(q) || e.sp.startsWith(qSpace)) {
          prefix.push(toItem(e));
          seen.add(e.tag);
          if (prefix.length >= lim) break;
        }
      }
      if (prefix.length >= lim) break;
    }
  } else {
    for (const e of tags) {
      if (!okCat(e.cat)) continue;
      if (e.tag.startsWith(q) || e.sp.startsWith(qSpace)) {
        prefix.push(toItem(e));
        seen.add(e.tag);
        if (prefix.length >= lim) break;
      }
    }
  }
  let items = prefix;
  if (prefix.length < lim) {
    const substr = [];
    const need = lim - prefix.length;
    for (const e of tags) {
      if (!okCat(e.cat) || seen.has(e.tag)) continue;
      if (e.tag.includes(q) || e.sp.includes(qSpace)) {
        substr.push(toItem(e));
        if (substr.length >= need) break;
      }
    }
    items = prefix.concat(substr);
  }
  if (tagState.queryCache.size >= 512) tagState.queryCache.clear();
  tagState.queryCache.set(cKey, items);
  return res.json({ tagFile, activeDatasets: activeCount, total: tags.length, items });
});

const tagExplainCache = new Map();

function cleanBooruDtext(body, maxLen = 280) {
  const raw = String(body || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return "";
  const lines = [];
  for (const ln of raw.split("\n")) {
    const s = ln.trim();
    if (!s) {
      if (lines.length) break;
      continue;
    }
    if (/^(?:h[1-6]\.|!\[)/i.test(s)) {
      if (lines.length && /see also|external link|related/i.test(s)) break;
      continue;
    }
    if (/^(?:see also|external link)/i.test(s)) break;
    lines.push(s);
    if (lines.join(" ").length >= maxLen + 120) break;
  }
  let text = lines.length ? lines.join(" ") : raw;
  text = text
    .replace(/\[\[tag_group:[^\]]+\]\]/gi, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/"([^"]+)"\s*:\s*\[[^\]]+\]/g, "$1")
    .replace(/"([^"]+)"\s*:\s*\/wiki_pages\/\S+/g, "$1")
    .replace(/\[(?:b|i|u|s|tn|nodtext|spoiler|quote)\b[^\]]*\]/gi, "")
    .replace(/\[\/(?:b|i|u|s|tn|nodtext|spoiler|quote|expand)\]/gi, "")
    .replace(/\[expand[^\]]*\]/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > maxLen) {
    const cut = text.slice(0, maxLen);
    const dot = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    if (dot >= 80) text = cut.slice(0, dot + 1);
    else {
      const sp = cut.lastIndexOf(" ");
      text = (sp >= 60 ? cut.slice(0, sp) : cut).replace(/[,;:\-\s]+$/, "") + "…";
    }
  }
  return text;
}

async function fetchTagJson(url, timeoutMs = 2200) {
  const res = await fetch(url, {
    headers: { "User-Agent": "SL-Multitasker/1.0 (tag-explain)", Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  return await res.json();
}

app.get("/comfy/tags/explain", async (req, res) => {
  setNoStore(res);
  const raw = String(req.query?.tag || "").trim();
  const cleaned = raw
    .replace(/^[([{]+/, "")
    .replace(/:[-+]?\d+(?:\.\d+)?[)\]}]*$/, "")
    .replace(/[)\]}]+$/, "")
    .replace(/\\([()])/g, "$1")
    .trim();
  const norm = normTagName(cleaned);
  if (!norm) return res.json({ ok: false, tag: "", found: false });

  const tags = ensureTagIndexLoaded();
  let hit = null;
  for (const e of tags) {
    if (e.tag === norm) { hit = e; break; }
  }
  let cat = hit ? hit.cat : null;
  let count = hit ? hit.count : 0;
  const dataset = hit ? (hit.dataset || "") : "";

  let remote = tagExplainCache.get(norm) || null;
  const skipRemote = norm.startsWith("<lora:") || norm.startsWith("<lyco:") || norm.startsWith("embedding:") || norm.startsWith("ti:") || norm === "break" || norm.length < 2;
  if (!remote && !skipRemote) {
    const enc = encodeURIComponent(norm);
    const [danWiki, danTag, gelTag, e6Wiki, e6Tag] = await Promise.all([
      fetchTagJson(`https://danbooru.donmai.us/wiki_pages.json?search[title]=${enc}`).catch(() => null),
      fetchTagJson(`https://danbooru.donmai.us/tags.json?search[name]=${enc}`).catch(() => null),
      fetchTagJson(`https://gelbooru.com/index.php?page=dapi&s=tag&q=index&json=1&name=${enc}`).catch(() => null),
      fetchTagJson(`https://e621.net/wiki_pages.json?search[title]=${enc}`).catch(() => null),
      fetchTagJson(`https://e621.net/tags.json?search[name]=${enc}`).catch(() => null),
    ]);

    const rDan = { source: "Danbooru", found: false, cat: null, count: 0, summary: "", wikiUrl: "" };
    if (Array.isArray(danWiki) && danWiki[0] && !danWiki[0].is_deleted) {
      const b = cleanBooruDtext(danWiki[0].body || "");
      if (b) { rDan.summary = b; rDan.found = true; rDan.wikiUrl = `https://danbooru.donmai.us/wiki_pages/${enc}`; }
    }
    if (Array.isArray(danTag)) {
      const t = danTag.find((x) => String(x?.name || "").toLowerCase() === norm);
      if (t) { rDan.found = true; rDan.cat = normTagCat(t.category); rDan.count = Math.max(0, Number(t.post_count) || 0); }
    }

    const rGel = { source: "Gelbooru", found: false, cat: null, count: 0, summary: "", wikiUrl: "" };
    const gelRows = Array.isArray(gelTag?.tag) ? gelTag.tag : (Array.isArray(gelTag) ? gelTag : []);
    const gMatch = gelRows.find((x) => String(x?.name || "").toLowerCase() === norm);
    if (gMatch) {
      rGel.found = true;
      rGel.cat = normTagCat(gMatch.type);
      rGel.count = Math.max(0, Number(gMatch.count) || 0);
      rGel.wikiUrl = `https://gelbooru.com/index.php?page=post&s=list&tags=${enc}`;
    }

    const rE6 = { source: "e621", found: false, cat: null, count: 0, summary: "", wikiUrl: "" };
    if (Array.isArray(e6Wiki) && e6Wiki[0] && !e6Wiki[0].is_deleted) {
      const b = cleanBooruDtext(e6Wiki[0].body || "");
      if (b) { rE6.summary = b; rE6.found = true; rE6.wikiUrl = `https://e621.net/wiki_pages/${enc}`; }
    }
    if (Array.isArray(e6Tag)) {
      const t = e6Tag.find((x) => String(x?.name || "").toLowerCase() === norm);
      if (t) {
        const rc = Number(t.category) || 0;
        rE6.found = true;
        rE6.cat = rc === 5 ? 0 : (rc >= 6 && rc <= 8 ? 5 : normTagCat(rc));
        rE6.count = Math.max(0, Number(t.post_count) || 0);
      }
    }

    const rOther = { source: "", found: false, cat: null, count: 0, summary: "", wikiUrl: "" };
    if (!rDan.summary && !rE6.summary) {
      const [kona, safeTag] = await Promise.all([
        fetchTagJson(`https://konachan.com/wiki.json?query=${enc}`).catch(() => null),
        fetchTagJson(`https://safebooru.org/index.php?page=dapi&s=tag&q=index&json=1&name=${enc}`).catch(() => null),
      ]);
      if (Array.isArray(kona)) {
        const kMatch = kona.find((p) => String(p?.title || "").toLowerCase() === norm);
        if (kMatch) {
          const b = cleanBooruDtext(kMatch.body || "");
          if (b) { rOther.source = "Konachan"; rOther.summary = b; rOther.found = true; rOther.wikiUrl = `https://konachan.com/wiki/show?title=${enc}`; }
        }
      }
      if (!rOther.found) {
        const sRows = Array.isArray(safeTag) ? safeTag : (Array.isArray(safeTag?.tag) ? safeTag.tag : []);
        const sMatch = sRows.find((x) => String(x?.name || "").toLowerCase() === norm);
        if (sMatch) {
          rOther.source = "Safebooru";
          rOther.found = true;
          rOther.cat = normTagCat(sMatch.type);
          rOther.count = Math.max(0, Number(sMatch.count) || 0);
        }
      }
    }

    const sourcesFound = [rDan, rGel, rE6, rOther].filter((r) => r.found && r.source).map((r) => r.source);
    const wikiWinner = [rDan, rE6, rOther].find((r) => r.summary);
    const metaWinner = [rDan, rGel, rE6, rOther].find((r) => r.found) || {};
    remote = {
      summary: wikiWinner ? wikiWinner.summary : "",
      source: wikiWinner ? wikiWinner.source : (sourcesFound[0] || ""),
      sourcesFound,
      wikiUrl: (wikiWinner && wikiWinner.wikiUrl) || metaWinner.wikiUrl || "",
      wikiFound: Boolean(wikiWinner),
      cat: metaWinner.cat,
      count: Number(metaWinner.count || 0),
    };
    if (tagExplainCache.size >= 600) tagExplainCache.clear();
    tagExplainCache.set(norm, remote);
  }

  if (remote) {
    if (cat === null && remote.cat !== null && remote.cat !== undefined) cat = Number(remote.cat);
    if (count <= 0 && remote.count) count = Number(remote.count);
  }
  const sourcesFound = [...((remote && remote.sourcesFound) || [])];
  if (hit && !sourcesFound.length) sourcesFound.push("Local Dataset");
  const source = (remote && remote.source) || sourcesFound[0] || "";
  const summary = (remote && remote.summary) || "";

  return res.json({
    ok: true,
    tag: norm,
    display: norm.replace(/_/g, " "),
    found: Boolean(hit || summary || sourcesFound.length),
    cat: cat === null ? 0 : cat,
    knownCat: cat !== null,
    count,
    dataset,
    summary,
    wikiFound: Boolean(summary),
    wikiUrl: (remote && remote.wikiUrl) || "",
    source,
    sourcesFound,
  });
});

app.get("/comfy/tags/datasets", (_req, res) => {
  setNoStore(res);
  const tags = ensureTagIndexLoaded();
  const datasets = loadDatasetRegistry();
  const active = datasets.filter((d) => d.enabled);
  return res.json({
    datasets,
    total: tags.length,
    tagFile: active.length ? (active[0].file || tagState.path || TAG_FALLBACK_FILE) : "",
  });
});

app.get("/comfy/tags/summary", (req, res) => {
  setNoStore(res);
  const combined = ensureTagIndexLoaded();
  const datasets = loadDatasetRegistry();
  const reqDs = String(req.query?.dataset || "").trim().toLowerCase();
  let targetDs = null;
  let sourceTags = combined;
  if (reqDs && reqDs !== "all") {
    targetDs = datasets.find((d) => d.id === reqDs) || null;
    if (targetDs) {
      sourceTags = readDatasetFileCached(targetDs.file, targetDs.id).tags.map((e) => ({
        ...e,
        datasetId: targetDs.id,
        dataset: targetDs.name,
      }));
    } else {
      sourceTags = [];
    }
  } else if (!reqDs && datasets.length === 1) {
    targetDs = datasets[0];
    sourceTags = readDatasetFileCached(targetDs.file, targetDs.id).tags.map((e) => ({
      ...e,
      datasetId: targetDs.id,
      dataset: targetDs.name,
    }));
  } else if (!reqDs && datasets.length > 0) {
    targetDs = datasets.find((d) => d.enabled) || datasets[0];
    sourceTags = readDatasetFileCached(targetDs.file, targetDs.id).tags.map((e) => ({
      ...e,
      datasetId: targetDs.id,
      dataset: targetDs.name,
    }));
  }

  const q = String(req.query?.q || "").trim().toLowerCase().replace(/\s+/g, "_");
  const qSp = q.replace(/_/g, " ");
  const minCount = Math.max(0, Number.parseInt(String(req.query?.minCount || "0"), 10) || 0);
  const limit = Math.max(1, Math.min(1000, Number.parseInt(String(req.query?.limit || "200"), 10) || 200));
  const offset = Math.max(0, Number.parseInt(String(req.query?.offset || "0"), 10) || 0);
  const rawCat = String(req.query?.cat ?? "").trim();
  const catSet = rawCat ? new Set(rawCat.split(",").map((x) => normTagCat(x))) : null;
  const matched = [];
  for (const e of sourceTags) {
    if (e.count < minCount) continue;
    if (catSet && !catSet.has(e.cat)) continue;
    if (q && !e.tag.includes(q) && !e.sp.includes(qSp)) continue;
    matched.push({ tag: e.tag, count: e.count, cat: e.cat });
  }
  const active = datasets.filter((d) => d.enabled);
  return res.json({
    datasetId: reqDs === "all" ? "all" : (targetDs?.id || ""),
    datasetName: reqDs === "all" ? "All enabled datasets" : (targetDs?.name || ""),
    tagFile: targetDs ? targetDs.file : (active.length ? active[0].file : ""),
    datasets,
    combinedTotal: combined.length,
    total: sourceTags.length,
    filteredTotal: matched.length,
    categoryCounts: getCategoryCounts(sourceTags),
    items: matched.slice(offset, offset + limit),
  });
});

app.get("/comfy/tags/packs", (_req, res) => {
  setNoStore(res);
  ensureTagIndexLoaded();
  return res.json({ packs: TAG_STARTER_PACKS, remotePresets: TAG_REMOTE_PRESETS, datasets: loadDatasetRegistry() });
});

app.post("/comfy/tags/sync-danbooru", async (req, res) => {
  setNoStore(res);
  if (!requireSameOrigin(req, res)) return;
  try {
    const body = req.body || {};
    const rawCats = Array.isArray(body.categories) && body.categories.length ? body.categories : VALID_TAG_CATS;
    const cats = [...new Set(rawCats.map((c) => normTagCat(c)))];
    const minCount = Math.max(0, Number.parseInt(String(body.minCount ?? 100), 10) || 0);
    const limit = Math.max(20, Math.min(2000, Number.parseInt(String(body.limit ?? 500), 10) || 500));
    const search = String(body.search || "").trim().slice(0, 80);
    const collected = new Map();
    const perCatLimit = Math.max(50, Math.min(1000, limit));
    for (const cat of cats) {
      const pages = Math.max(1, Math.min(6, Math.ceil(perCatLimit / 200)));
      let catCount = 0;
      for (let page = 1; page <= pages; page++) {
        const sp = new URLSearchParams({
          "search[order]": "count",
          "search[category]": String(cat),
          "search[hide_empty]": "true",
          limit: "200",
          page: String(page),
        });
        if (search) sp.set("search[name_matches]", search.includes("*") ? search : `*${search}*`);
        const { text } = await safeFetchTagText(`https://danbooru.donmai.us/tags.json?${sp.toString()}`, {
          "User-Agent": "SL-Multitasker/1.0 (+local-desktop)",
          Accept: "application/json",
        });
        const rows = JSON.parse(text || "[]");
        if (!Array.isArray(rows) || !rows.length) break;
        let hitBelow = false;
        for (const r of rows) {
          if (!r || typeof r !== "object") continue;
          const cnt = Number.parseInt(String(r.post_count || 0), 10) || 0;
          if (cnt < minCount) {
            hitBelow = true;
            continue;
          }
          const t = normTagName(r.name);
          if (!t) continue;
          const cVal = normTagCat(r.category ?? cat);
          const prev = collected.get(t);
          if (!prev || cnt > prev.count) {
            collected.set(t, { tag: t, cat: cVal, count: cnt });
            catCount++;
          }
        }
        if (hitBelow || rows.length < 200 || catCount >= perCatLimit) break;
      }
    }
    const items = [...collected.values()]
      .sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
      .slice(0, limit);
    return res.json({ ok: true, fetched: items.length, items });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Danbooru sync failed" });
  }
});

app.post("/comfy/tags/fetch-url", async (req, res) => {
  setNoStore(res);
  if (!requireSameOrigin(req, res)) return;
  try {
    const body = req.body || {};
    const normUrl = normalizeRemoteTagUrl(body.url);
    const maxTags = Math.max(50, Math.min(TAG_MAX_ENTRIES, Number.parseInt(String(body.maxTags ?? 50000), 10) || 50000));
    const minCount = Math.max(0, Number.parseInt(String(body.minCount ?? 0), 10) || 0);
    const { url, text } = await safeFetchTagText(normUrl, {
      "User-Agent": "SL-Multitasker/1.0",
      Accept: "text/csv, text/plain, application/json",
    });
    const trimmed = text.trimStart();
    const items = [];
    if (trimmed.startsWith("[")) {
      const data = JSON.parse(trimmed);
      if (Array.isArray(data)) {
        for (const row of data) {
          if (items.length >= maxTags) break;
          if (row && typeof row === "object") {
            const t = normTagName(row.tag || row.name);
            const cnt = Math.max(0, Number.parseInt(String(row.count ?? row.post_count ?? 0), 10) || 0);
            const cat = normTagCat("cat" in row ? row.cat : row.category);
            if (t && cnt >= minCount) items.push({ tag: t, cat, count: cnt });
          } else if (typeof row === "string") {
            const t = normTagName(row);
            if (t && minCount <= 0) items.push({ tag: t, cat: 0, count: 0 });
          }
        }
      }
    } else {
      for (const e of parseTagText(text)) {
        if (e.count < minCount) continue;
        items.push({ tag: e.tag, cat: e.cat, count: e.count });
        if (items.length >= maxTags) break;
      }
    }
    return res.json({ ok: true, url, fetched: items.length, items });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Failed to fetch dataset URL" });
  }
});

app.post("/comfy/tags/save", (req, res) => {
  setNoStore(res);
  if (!requireSameOrigin(req, res)) return;
  try {
    const body = req.body || {};
    const mode = String(body.mode || "replace").toLowerCase() === "merge" ? "merge" : "replace";
    const createNew = Boolean(body.createNew);
    if (!Array.isArray(body.tags)) {
      return res.status(400).json({ ok: false, error: "tags list is required" });
    }
    const existingList = loadDatasetRegistry();
    const existingIds = existingList.map((d) => d.id);
    const reqId = String(body.datasetId || "").trim().toLowerCase();
    let target = !createNew && reqId ? existingList.find((d) => d.id === reqId) : null;
    if (!createNew && !reqId && existingList.length && !String(body.datasetName || "").trim()) {
      target = existingList.find((d) => d.id === "danbooru_tags") || existingList[0];
    }

    let dsId = target ? target.id : "";
    let dsName = String(body.datasetName || "").trim().slice(0, 60);
    if (!dsId) {
      if (existingList.length >= TAG_MAX_DATASETS) {
        return res.status(400).json({ ok: false, error: `Maximum of ${TAG_MAX_DATASETS} tag datasets reached` });
      }
      if (!dsName) dsName = existingList.length ? `Custom Dataset ${existingList.length + 1}` : "Danbooru Tags";
      dsId = existingList.length === 0 && dsName === "Danbooru Tags"
        ? "danbooru_tags"
        : slugifyDatasetId(dsName, existingIds);
    } else if (!dsName) {
      dsName = target.name;
    }

    const merged = new Map();
    if (mode === "merge" && target) {
      for (const e of readDatasetFileCached(target.file, target.id).tags) {
        merged.set(e.tag, { tag: e.tag, sp: e.sp, count: e.count, cat: e.cat });
      }
    }
    for (const row of body.tags) {
      if (merged.size >= TAG_MAX_ENTRIES) break;
      const t = normTagName(typeof row === "string" ? row : (row?.tag || row?.name));
      if (!t) continue;
      const cnt = typeof row === "string" ? 0 : Math.max(0, Number.parseInt(String(row?.count ?? 0), 10) || 0);
      const cat = typeof row === "string" ? 0 : normTagCat(row && "cat" in row ? row.cat : row?.category);
      const prev = merged.get(t);
      if (!prev) {
        merged.set(t, { tag: t, sp: t.replace(/_/g, " "), count: cnt, cat });
      } else {
        const bestCnt = Math.max(prev.count, cnt);
        const bestCat = (cat !== 0 && (prev.cat === 0 || mode === "replace")) ? cat : prev.cat;
        merged.set(t, { tag: t, sp: t.replace(/_/g, " "), count: bestCnt, cat: bestCat });
      }
    }
    const nextTags = [...merged.values()]
      .sort((a, b) => (b.count - a.count) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
      .slice(0, TAG_MAX_ENTRIES);

    const csvEscape = (v) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const csvText = nextTags.map((e) => `${csvEscape(e.tag)},${e.cat},${e.count}`).join("\n") + (nextTags.length ? "\n" : "");
    let writtenPath = target?.file && target.file !== "(in-memory)" ? target.file : safeDatasetPathInDir(dsId);
    let mtimeMs = Date.now();
    try {
      fs.mkdirSync(path.dirname(writtenPath), { recursive: true });
      const tmp = writtenPath + ".tmp";
      fs.writeFileSync(tmp, csvText, "utf8");
      fs.renameSync(tmp, writtenPath);
      mtimeMs = fs.statSync(writtenPath).mtimeMs;
      tagState.fileCache.set(writtenPath, { mtimeMs, tags: nextTags });
    } catch {
      writtenPath = "(in-memory)";
      tagState.memoryDatasets.set(dsId, {
        id: dsId,
        name: dsName,
        enabled: body.enabled !== false,
        source: String(body.source || target?.source || "local"),
        mtimeMs,
        tags: nextTags,
      });
    }

    const enabledVal = body.enabled !== undefined ? Boolean(body.enabled) : (target ? target.enabled !== false : true);
    const savedEntry = {
      id: dsId,
      name: dsName,
      file: writtenPath,
      enabled: enabledVal,
      source: String(body.source || target?.source || "local"),
      count: nextTags.length,
      removable: true,
    };
    const nextRegistry = target
      ? existingList.map((d) => (d.id === dsId ? savedEntry : d))
      : [...existingList, savedEntry];
    saveDatasetRegistry(nextRegistry);
    const combined = ensureTagIndexLoaded(true);
    const datasets = loadDatasetRegistry();
    const active = datasets.filter((d) => d.enabled);

    return res.json({
      ok: true,
      dataset: savedEntry,
      datasets,
      tagFile: active.length ? (active[0].file || writtenPath) : "",
      combinedTotal: combined.length,
      total: nextTags.length,
      categoryCounts: getCategoryCounts(nextTags),
    });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Failed to save tag dataset" });
  }
});

app.post("/comfy/tags/datasets/toggle", (req, res) => {
  setNoStore(res);
  if (!requireSameOrigin(req, res)) return;
  try {
    const body = req.body || {};
    const id = String(body.id || "").trim().toLowerCase();
    if (!id) return res.status(400).json({ ok: false, error: "Dataset id is required" });
    const list = loadDatasetRegistry();
    const idx = list.findIndex((d) => d.id === id);
    if (idx === -1) return res.status(404).json({ ok: false, error: "Dataset not found" });
    const nextEnabled = body.enabled !== undefined ? Boolean(body.enabled) : !list[idx].enabled;
    list[idx] = { ...list[idx], enabled: nextEnabled };
    if (tagState.memoryDatasets.has(id)) {
      tagState.memoryDatasets.get(id).enabled = nextEnabled;
    }
    saveDatasetRegistry(list);
    const combined = ensureTagIndexLoaded(true);
    const datasets = loadDatasetRegistry();
    const active = datasets.filter((d) => d.enabled);
    return res.json({
      ok: true,
      datasets,
      total: combined.length,
      tagFile: active.length ? (active[0].file || "") : "",
    });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Failed to toggle dataset" });
  }
});

app.post("/comfy/tags/datasets/delete", (req, res) => {
  setNoStore(res);
  if (!requireSameOrigin(req, res)) return;
  try {
    const body = req.body || {};
    const id = String(body.id || "").trim().toLowerCase();
    if (!id) return res.status(400).json({ ok: false, error: "Dataset id is required" });
    const list = loadDatasetRegistry();
    const target = list.find((d) => d.id === id);
    if (!target) return res.status(404).json({ ok: false, error: "Dataset not found" });

    const dirResolved = path.resolve(TAGS_DIR);
    if (target.file && target.file !== "(in-memory)") {
      const resolved = path.resolve(target.file);
      if (resolved.startsWith(dirResolved + path.sep) && fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
      tagState.fileCache.delete(target.file);
    }
    tagState.memoryDatasets.delete(id);
    const nextList = list.filter((d) => d.id !== id);
    saveDatasetRegistry(nextList);
    const combined = ensureTagIndexLoaded(true);
    const datasets = loadDatasetRegistry();
    const active = datasets.filter((d) => d.enabled);
    return res.json({
      ok: true,
      datasets,
      total: combined.length,
      tagFile: active.length ? (active[0].file || "") : "",
    });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err?.message || "Failed to delete dataset" });
  }
});

app.post(["/models/delete", "/comfy/start", "/comfy/stop", "/comfy/generate", "/comfy/upload", "/comfy/interrupt", "/comfy/queue/delete", "/comfy/free", "/comfy/models/delete", "/comfy/models/delete-bulk", "/comfy/model-meta", "/comfy/identify", "/comfy/stitch", "/comfy/save", "/comfy/ensure-vae", "/3d/save", "/3d/thumb", "/3d/rename", "/3d/delete", "/3d/folder", "/3d/get", "/3d/collect", "/web/install", "/voice/install", "/voice/start", "/voice/stop", "/voice/hear", "/voice/say", "/voice/clones", "/voice/clones/delete", "/web/search", "/web/read", "/docs/install", "/docs/read", "/docs/embed"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "Local model deletion and ComfyUI control require the local Windows helper (studio.py)."
  });
});

app.get(["/comfy/history", "/comfy/progress", "/comfy/view", "/comfy/video-capabilities", "/comfy/model-updates", "/comfy/model-tips", "/3d/library", "/3d/file", "/3d/thumb", "/3d/status", "/3d/find", "/web/status", "/voice/status", "/voice/clones", "/docs/status"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "ComfyUI output access requires the local Windows helper (studio.py)."
  });
});

// ---------- OAuth 2.0 login (Civitai, Hugging Face, GitHub) ----------
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_MAX_STATES = 1000;
const OAUTH_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_MAX_SESSIONS = 5000;
const STATE_COOKIE_NAME = "oauth_state_nonce";
const SESSION_COOKIE_NAME = "oauth_session";

const globalOAuth = globalThis;
const oauthPendingStates = (globalOAuth.__slOAuthPendingStates ??= new Map());
const oauthSessions = (globalOAuth.__slOAuthSessions ??= new Map());

const OAUTH_PROVIDERS = {
  civitai: {
    id: "civitai",
    label: "Civitai",
    authorizeUrl: "https://auth.civitai.com/api/auth/oauth/authorize",
    tokenUrl: "https://auth.civitai.com/api/auth/oauth/token",
    userinfoUrl: "https://auth.civitai.com/api/auth/oauth/userinfo",
    scope: "5",
    pkce: true,
    basicAuth: false,
    clientIdEnv: "CIVITAI_CLIENT_ID",
    clientSecretEnv: "CIVITAI_CLIENT_SECRET",
    setupUrl: "https://civitai.com/user/account",
  },
  hf: {
    id: "hf",
    label: "Hugging Face",
    authorizeUrl: "https://huggingface.co/oauth/authorize",
    tokenUrl: "https://huggingface.co/oauth/token",
    userinfoUrl: "https://huggingface.co/api/whoami-v2",
    scope: "openid profile read-repos gated-repos",
    pkce: true,
    basicAuth: true,
    clientIdEnv: "HF_CLIENT_ID",
    clientSecretEnv: "HF_CLIENT_SECRET",
    setupUrl: "https://huggingface.co/settings/connected-applications",
  },
  github: {
    id: "github",
    label: "GitHub",
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    userinfoUrl: "https://api.github.com/user",
    scope: "read:user",
    pkce: false,
    basicAuth: false,
    clientIdEnv: "GITHUB_CLIENT_ID",
    clientSecretEnv: "GITHUB_CLIENT_SECRET",
    setupUrl: "https://github.com/settings/developers",
  },
};

function normOAuthProvider(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "huggingface") return "hf";
  return Object.prototype.hasOwnProperty.call(OAUTH_PROVIDERS, s) ? s : "";
}

function getAppUrl() {
  const raw = String(process.env["APP_URL"] || `http://localhost:${PORT}`).trim();
  return raw.replace(/\/+$/, "");
}

function getExpectedOrigin() {
  return new URL(getAppUrl()).origin;
}

function isHttpsApp() {
  return getExpectedOrigin().startsWith("https:");
}

function getRedirectUri() {
  return `${getAppUrl()}/auth/callback`;
}

function isAllowedOAuthOrigin(originHeader) {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

function sha256Hex(v) {
  return crypto.createHash("sha256").update(String(v), "utf8").digest("hex");
}

function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || "");
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function cookieBaseOpts(cookiePath = "/") {
  return {
    httpOnly: true,
    secure: isHttpsApp(),
    sameSite: isHttpsApp() ? "none" : "lax",
    path: cookiePath,
  };
}

function createOAuthState(provider) {
  const now = Date.now();
  for (const [k, entry] of oauthPendingStates.entries()) {
    if (entry.expiresAt <= now) oauthPendingStates.delete(k);
  }
  while (oauthPendingStates.size >= OAUTH_MAX_STATES) {
    const oldest = oauthPendingStates.keys().next().value;
    if (!oldest) break;
    oauthPendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString("hex");
  const nonce = crypto.randomBytes(32).toString("hex");
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  oauthPendingStates.set(state, {
    provider,
    nonceHash: sha256Hex(nonce),
    verifier,
    expiresAt: now + OAUTH_STATE_TTL_MS,
  });
  return { state, nonce, challenge };
}

function consumeOAuthState(incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) return null;
  const entry = oauthPendingStates.get(incomingState);
  if (!entry) return null;
  oauthPendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return null;
  const expected = Buffer.from(entry.nonceHash, "utf8");
  const actual = Buffer.from(sha256Hex(cookieNonce), "utf8");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  return entry;
}

function getOrCreateSession(sessionId) {
  const now = Date.now();
  for (const [k, entry] of oauthSessions.entries()) {
    if (entry.expiresAt <= now) oauthSessions.delete(k);
  }
  if (sessionId && oauthSessions.has(sessionId)) {
    const existing = oauthSessions.get(sessionId);
    if (existing.expiresAt > now) return { sid: sessionId, data: existing };
    oauthSessions.delete(sessionId);
  }
  while (oauthSessions.size >= OAUTH_MAX_SESSIONS) {
    const oldest = oauthSessions.keys().next().value;
    if (!oldest) break;
    oauthSessions.delete(oldest);
  }
  const sid = crypto.randomBytes(32).toString("hex");
  const data = { accounts: {}, expiresAt: now + OAUTH_SESSION_TTL_MS };
  oauthSessions.set(sid, data);
  return { sid, data };
}

function readSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies[SESSION_COOKIE_NAME];
  if (!sid) return null;
  const entry = oauthSessions.get(sid);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    oauthSessions.delete(sid);
    return null;
  }
  return { sid, data: entry };
}

function buildAuthStatus(req) {
  const sess = readSession(req);
  const accounts = sess?.data?.accounts || {};
  const redirectUri = getRedirectUri();
  const providers = {};
  for (const [pid, spec] of Object.entries(OAUTH_PROVIDERS)) {
    const acct = accounts[pid];
    const hasOAuth = Boolean(acct && acct.accessToken);
    providers[pid] = {
      provider: pid,
      label: spec.label,
      flow: "pkce",
      connected: hasOAuth,
      mode: hasOAuth ? "oauth" : "none",
      user: hasOAuth ? String(acct.user || "") : "",
      hasApiKey: false,
      clientConfigured: Boolean(process.env[spec.clientIdEnv]),
      hasClientSecret: Boolean(process.env[spec.clientSecretEnv]),
      callbackUrl: redirectUri,
      setupUrl: spec.setupUrl,
      envClientId: spec.clientIdEnv,
      envClientSecret: spec.clientSecretEnv,
      device: null,
    };
  }
  return { runtime: "cloud", callbackUrl: redirectUri, providers };
}

function renderOAuthCallbackHtml(success, provider, errorMessage) {
  const payload = success
    ? { type: "OAUTH_AUTH_SUCCESS", provider }
    : { type: "OAUTH_AUTH_ERROR", provider, error: errorMessage || "Authentication failed" };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success
    ? "Authentication successful. This window will close automatically."
    : "Authentication failed. You can close this window and try again.";
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Sign-in</title></head>
  <body style="background:#0b0e14;color:#e6edf3;font:14px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

app.get("/api/auth/status", (req, res) => {
  setNoStore(res);
  return res.json(buildAuthStatus(req));
});

app.get("/api/auth/url", (req, res) => {
  setNoStore(res);
  const pid = normOAuthProvider(req.query?.provider || "civitai");
  if (!pid) {
    return res.status(400).json({ error: "Unsupported provider" });
  }
  const spec = OAUTH_PROVIDERS[pid];
  const clientId = String(process.env[spec.clientIdEnv] || "").trim();
  if (!clientId) {
    return res.status(400).json({
      configured: false,
      provider: pid,
      envVar: spec.clientIdEnv,
      callbackUrl: getRedirectUri(),
      setupUrl: spec.setupUrl,
      error: `${spec.clientIdEnv} is not configured in Settings > Secrets.`,
    });
  }
  const { state, nonce, challenge } = createOAuthState(pid);
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...cookieBaseOpts("/auth/callback"),
    maxAge: OAUTH_STATE_TTL_MS,
  });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: "code",
    scope: spec.scope,
    state,
  });
  if (spec.pkce) {
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
  }
  return res.json({ provider: pid, url: `${spec.authorizeUrl}?${params.toString()}`, callbackUrl: getRedirectUri() });
});

app.get(["/auth/callback", "/auth/callback/", "/auth/callback/:provider", "/auth/callback/:provider/"], async (req, res) => {
  setNoStore(res);
  const error = typeof req.query?.error === "string" ? req.query.error : "";
  const code = typeof req.query?.code === "string" ? req.query.code : "";
  const state = typeof req.query?.state === "string" ? req.query.state : "";
  const cookies = parseCookies(req);
  const stateNonce = cookies[STATE_COOKIE_NAME];

  res.clearCookie(STATE_COOKIE_NAME, cookieBaseOpts("/auth/callback"));

  const stateEntry = !error && code ? consumeOAuthState(state, stateNonce) : null;
  const pid = stateEntry?.provider || normOAuthProvider(req.params?.provider || "");
  if (error || !code || !stateEntry || !pid) {
    return res.status(400).type("html").send(renderOAuthCallbackHtml(false, pid, error || "Invalid or expired OAuth state"));
  }
  const spec = OAUTH_PROVIDERS[pid];
  const clientId = String(process.env[spec.clientIdEnv] || "").trim();
  const clientSecret = String(process.env[spec.clientSecretEnv] || "").trim();

  try {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: getRedirectUri(),
    });
    if (clientSecret) form.set("client_secret", clientSecret);
    if (spec.pkce) form.set("code_verifier", stateEntry.verifier);
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "SL-Multitasker/1.0",
    };
    if (spec.basicAuth && clientSecret) {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
    }
    const tokenResp = await fetch(spec.tokenUrl, { method: "POST", headers, body: form, signal: AbortSignal.timeout(15000) });
    const rawText = await tokenResp.text();
    let tokenData = {};
    try {
      tokenData = JSON.parse(rawText || "{}");
    } catch {
      throw new Error("Provider returned a non-JSON token response");
    }
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || `Token exchange failed (${tokenResp.status})`);
    }
    let user = "";
    try {
      const uiResp = await fetch(spec.userinfoUrl, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${tokenData.access_token}`,
          "User-Agent": "SL-Multitasker/1.0",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (uiResp.ok) {
        const ui = await uiResp.json();
        user = String(ui?.username || ui?.preferred_username || ui?.login || ui?.name || ui?.email || "").trim().slice(0, 80);
      }
    } catch {
      // Optional user profile fetch
    }
    const { sid, data } = getOrCreateSession(cookies[SESSION_COOKIE_NAME]);
    data.accounts[pid] = { accessToken: tokenData.access_token, user, connectedAt: Date.now() };
    res.cookie(SESSION_COOKIE_NAME, sid, {
      ...cookieBaseOpts("/"),
      maxAge: OAUTH_SESSION_TTL_MS,
    });
    return res.type("html").send(renderOAuthCallbackHtml(true, pid));
  } catch (err) {
    console.error("OAuth callback error:", err?.message || err);
    return res.status(500).type("html").send(renderOAuthCallbackHtml(false, pid, "Token exchange failed"));
  }
});

app.post("/api/auth/logout", (req, res) => {
  setNoStore(res);
  if (!isAllowedOAuthOrigin(req.headers.origin)) {
    return res.status(403).json({ error: "Forbidden origin" });
  }
  const sess = readSession(req);
  const pid = normOAuthProvider(req.body?.provider || "");
  if (sess) {
    if (pid) {
      delete sess.data.accounts[pid];
      if (!Object.keys(sess.data.accounts).length) {
        oauthSessions.delete(sess.sid);
        res.clearCookie(SESSION_COOKIE_NAME, cookieBaseOpts("/"));
      }
    } else {
      oauthSessions.delete(sess.sid);
      res.clearCookie(SESSION_COOKIE_NAME, cookieBaseOpts("/"));
    }
  }
  return res.json(buildAuthStatus(req));
});

app.get("/sources/config", (req, res) => {
  setNoStore(res);
  const status = buildAuthStatus(req);
  return res.json({
    comfyInstallDir: "",
    comfyModelsDir: "",
    comfyPort: 8188,
    comfyLauncherId: "",
    comfyExtraArgs: "",
    launchers: [],
    autoStartComfy: false,
    comfySageAttention: false,
    subfolders: {},
    hasCivitaiKey: Boolean(status.providers.civitai?.connected),
    hasHfToken: Boolean(status.providers.hf?.connected),
    hasGithubToken: Boolean(status.providers.github?.connected),
    authStatus: status.providers,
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

app.get(["/sources/search", "/sources/detail", "/sources/gallery", "/sources/description", "/sources/image-meta", "/sources/llm-info"], (_req, res) => {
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

app.get(["/code/tree", "/code/search", "/code/file", "/code/git/status", "/code/git/diff", "/code/exec/poll", "/code/ai/status", "/code/ai/models", "/code/mcp"], (_req, res) => {
  setNoStore(res);
  return res.status(501).json({
    ok: false,
    unsupported: true,
    error: "Local coding workspace tools require the local SL Multitasker helper (studio.py)."
  });
});

app.post(["/code/workspace", "/code/file", "/code/file/delete", "/code/mkdir", "/code/git/action", "/code/exec/start", "/code/exec/stop", "/code/ai/link", "/code/ai/unlink", "/code/ai/signin", "/code/ai/chat", "/code/mcp", "/code/mcp/test"], (_req, res) => {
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
