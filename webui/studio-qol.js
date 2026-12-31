// SL Multitasker: QoL hub (command palette, themes, density, notifications, chime, idle VRAM, live VRAM meter,
// smart VRAM handoff guard, global downloads drawer, undo toast stack, context menu, offline reconnect banner,
// workspace snapshot backup/restore, prompt templates, drag-and-drop, workflow/character pack validation).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerQoL = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PREFS_KEY = "sl_multitasker_prefs_v1";
  const TPL_KEY = "sl_multitasker_templates_v1";
  const ACCENTS = ["tabs", "mint", "sky", "amber", "violet"];
  const HANDOFF_MODES = ["ask", "auto", "off"];
  const STYLES = Object.freeze([
    { id: "studio", name: "Default Studio", inspo: "One colour per tab", tone: "dark", keywords: "default classic modern plum colour color tabs", swatches: { bg: "#17131c", panel: "#2b2434", line: "#5a4c69", accent: "#ff9471", r: "3px", bw: "1px", sh: "none" } },
    { id: "phantom", name: "Phantom Zine", inspo: "Persona 5", tone: "dark", keywords: "persona p5 comic rebel crimson red zine skewed", swatches: { bg: "#0b0a0c", panel: "#18141a", line: "#f4f1ea", accent: "#e60012", r: "0px", bw: "2px", sh: "2px 2px 0 #e60012" } },
    { id: "overgrown", name: "Overgrown Field", inspo: "The Last of Us", tone: "dark", keywords: "tlou last of us survival moss journal forest rust grain", swatches: { bg: "#121613", panel: "#1e261f", line: "#5a6b54", accent: "#9eb878", r: "3px 6px 4px 5px", bw: "1px", sh: "none" } },
    { id: "crt", name: "Amber CRT", inspo: "Alien / Fallout", tone: "dark", keywords: "retro phosphor terminal monitor scanline fallout pipboy mono", swatches: { bg: "#0c0803", panel: "#1a1206", line: "#805810", accent: "#ffb000", r: "0px", bw: "1px", sh: "inset 0 0 0 1px #ffb00044" } },
    { id: "tactical", name: "Tactical HUD", inspo: "Halo / Star Citizen", tone: "dark", keywords: "scifi sci-fi hud halo chamfered cyan radar", swatches: { bg: "#080e14", panel: "#12202d", line: "#335870", accent: "#5ad8e6", r: "0px", bw: "1px", sh: "none" } },
    { id: "blueprint", name: "Blueprint Desk", inspo: "Architectural draft", tone: "dark", keywords: "architecture engineering cad grid navy drafting technical", swatches: { bg: "#0c2238", panel: "#133252", line: "#9fd2fa", accent: "#89d0ff", r: "0px", bw: "1px", sh: "none" } },
    { id: "cassette", name: "Cassettepunk", inspo: "Alien / NASA / TE", tone: "dark", keywords: "nasa apollo teenage engineering hardware analog keycap bevel orange", swatches: { bg: "#171614", panel: "#2a2722", line: "#6b6456", accent: "#ec5b2a", r: "3px", bw: "1px", sh: "0 2px 0 #090807" } },
    { id: "deco", name: "Rapture Deco", inspo: "BioShock / Metropolis", tone: "dark", keywords: "bioshock art deco brass gold emerald luxury gatsby 1930s", swatches: { bg: "#071516", panel: "#102728", line: "#b89852", accent: "#dfc07a", r: "1px", bw: "1px", sh: "inset 0 0 0 1px #dfc07a55" } },
    { id: "acid", name: "Acid Deck", inspo: "WipEout / Cyberpunk", tone: "dark", keywords: "wipeout cyberpunk racing yellow chartreuse acid brutal designers republic", swatches: { bg: "#0c0d0a", panel: "#191c13", line: "#d8f838", accent: "#d8f838", r: "0px", bw: "1px", sh: "2px 2px 0 #d8f838" } },
    { id: "yorha", name: "YoRHa Archive", inspo: "NieR: Automata", tone: "light", keywords: "nier automata yorha light parchment beige sand desert minimal", swatches: { bg: "#dbd5c4", panel: "#e8e3d5", line: "#6d6656", accent: "#2d2a23", r: "0px", bw: "1px", sh: "2px 2px 0 #a9a18c" } },
    { id: "editorial", name: "Criterion Press", inspo: "Swiss Print / Braun", tone: "light", keywords: "light paper white swiss braun criterion editorial minimal print vermilion", swatches: { bg: "#f4f2ec", panel: "#ffffff", line: "#141413", accent: "#d6361c", r: "1px", bw: "1px", sh: "none" } },
    { id: "manga", name: "Shōnen Panel", inspo: "Spider-Verse / Manga", tone: "light", keywords: "light manga comic spider-verse anime ink halftone panel pop", swatches: { bg: "#f8f6f0", panel: "#ffffff", line: "#111111", accent: "#1d4ed8", r: "1px", bw: "2px", sh: "2px 2px 0 #111111" } },
  ]);
  const STYLE_IDS = STYLES.map(s => s.id);
  const KEYMAP_META = Object.freeze([
    { id: "palette", label: "Open Command Palette", defaultKey: "Ctrl+K", allowInInput: true },
    { id: "quickOpen", label: "Quick-Open file or symbol (Coding)", defaultKey: "Ctrl+P", allowInInput: true },
    { id: "codeSearch", label: "Search text across Coding workspace", defaultKey: "Ctrl+Shift+F", allowInInput: true },
    { id: "templates", label: "Open Prompt Templates", defaultKey: "Ctrl+Shift+T", allowInInput: true },
    { id: "arena", label: "Open LLM Mini-Arena (A vs B)", defaultKey: "Ctrl+Shift+A", allowInInput: false },
    { id: "xyPlot", label: "Open ComfyUI X/Y Grid Plot", defaultKey: "Ctrl+Shift+X", allowInInput: false },
    { id: "undo", label: "Undo last deleted or cleared item", defaultKey: "Ctrl+Z", allowInInput: false },
    { id: "shortcuts", label: "Show Keyboard Shortcuts", defaultKey: "?", allowInInput: false },
  ]);
  const DEFAULT_KEYMAP = Object.freeze(Object.fromEntries(KEYMAP_META.map(m => [m.id, m.defaultKey])));

  const XY_AXES = Object.freeze([
    { id: "cfg", label: "CFG scale", type: "number", sample: "4, 6, 8" },
    { id: "steps", label: "Steps", type: "number", sample: "16, 24, 32" },
    { id: "sampler", label: "Sampler", type: "string", sample: "euler, dpmpp_2m" },
    { id: "scheduler", label: "Scheduler", type: "string", sample: "normal, karras" },
    { id: "seed", label: "Seed", type: "number", sample: "101, 202, 303" },
    { id: "denoise", label: "Denoise", type: "number", sample: "0.45, 0.65, 0.85" },
    { id: "lora_weight", label: "LoRA weight", type: "number", sample: "0.4, 0.7, 1.0" },
  ]);

  function normalizeChord(input) {
    if (!input) return "";
    if (typeof input === "object" && "key" in input) {
      const k = String(input.key || "");
      if (["Control", "Shift", "Alt", "Meta"].includes(k)) return "";
      const parts = [];
      if (input.ctrlKey || input.metaKey) parts.push("Ctrl");
      if (input.altKey) parts.push("Alt");
      if (input.shiftKey && !(k.length === 1 && !input.ctrlKey && !input.metaKey && !input.altKey)) parts.push("Shift");
      const keyLabel = k === " " ? "Space"
        : k.length === 1 ? k.toUpperCase()
        : k;
      parts.push(keyLabel);
      return parts.join("+");
    }
    const raw = String(input).trim();
    if (!raw) return "";
    if (raw === "?") return "?";
    const tokens = raw.split("+").map(t => t.trim()).filter(Boolean);
    const mods = [];
    let main = "";
    for (const tok of tokens) {
      const low = tok.toLowerCase();
      if (low === "ctrl" || low === "control" || low === "cmd" || low === "meta") { if (!mods.includes("Ctrl")) mods.push("Ctrl"); }
      else if (low === "alt" || low === "option") { if (!mods.includes("Alt")) mods.push("Alt"); }
      else if (low === "shift") { if (!mods.includes("Shift")) mods.push("Shift"); }
      else main = tok.length === 1 ? tok.toUpperCase() : (low === "space" ? "Space" : tok[0].toUpperCase() + tok.slice(1));
    }
    return main ? [...mods, main].join("+") : "";
  }

  function normalizeKeymap(raw) {
    const out = { ...DEFAULT_KEYMAP };
    if (!raw || typeof raw !== "object") return out;
    for (const m of KEYMAP_META) {
      if (typeof raw[m.id] === "string") {
        const chord = normalizeChord(raw[m.id]);
        if (chord) out[m.id] = chord;
      }
    }
    return out;
  }

  function detectKeymapConflict(keymap, actionId, candidate) {
    const norm = normalizeChord(candidate);
    if (!norm) return "";
    const km = keymap && typeof keymap === "object" ? keymap : DEFAULT_KEYMAP;
    for (const m of KEYMAP_META) {
      if (m.id === actionId) continue;
      if (normalizeChord(km[m.id] || m.defaultKey) === norm) return m.id;
    }
    return "";
  }

  function parseXYAxisValues(axisType, rawStr) {
    const meta = XY_AXES.find(a => a.id === axisType) || XY_AXES[0];
    const parts = String(rawStr || "").split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
    const out = [];
    const seen = new Set();
    for (const p of parts) {
      if (meta.type === "number") {
        const n = Number(p);
        if (!Number.isFinite(n)) continue;
        const val = axisType === "steps" || axisType === "seed" ? Math.max(0, Math.round(n)) : Math.round(n * 1000) / 1000;
        const key = String(val);
        if (!seen.has(key)) { seen.add(key); out.push(val); }
      } else {
        const clean = p.slice(0, 64);
        if (!seen.has(clean)) { seen.add(clean); out.push(clean); }
      }
      if (out.length >= 10) break;
    }
    return out;
  }

  function expandXYGrid(xAxis, xRaw, yAxis, yRaw) {
    const xValues = parseXYAxisValues(xAxis, xRaw);
    const yValues = parseXYAxisValues(yAxis, yRaw);
    const cells = [];
    for (let yi = 0; yi < yValues.length; yi++) {
      for (let xi = 0; xi < xValues.length; xi++) {
        cells.push({
          xi, yi,
          xAxis, xVal: xValues[xi],
          yAxis, yVal: yValues[yi],
          overrides: xAxis === yAxis
            ? { [xAxis]: xValues[xi] }
            : { [xAxis]: xValues[xi], [yAxis]: yValues[yi] },
        });
      }
    }
    return { xValues, yValues, cells, total: cells.length };
  }

  const DEFAULT_PREFS = Object.freeze({
    style: "studio",
    accent: "tabs",
    accentV: 2,
    accentOverride: false,
    density: "comfortable",
    notifyDesktop: false,
    notifySound: false,
    idleUnloadMin: 0,
    vramHandoff: "ask",
    keymap: DEFAULT_KEYMAP,
  });

  const DEFAULT_TEMPLATES = Object.freeze([
    { id: "tpl_code_review", title: "Strict code review", target: "coding", text: "Review the active code for bugs, security risks, edge cases, and simpler structure. Return minimal unified diffs where helpful." },
    { id: "tpl_summarize", title: "Executive summary", target: "chat", text: "Summarize the key points concisely in 5 bullets, highlighting decisions, risks, and next actions." },
    { id: "tpl_anime_portrait", title: "Anime portrait (Danbooru)", target: "images", text: "1girl, solo, portrait, upper body, soft natural lighting, detailed eyes, clean lineart, depth of field", negative: "lowres, bad anatomy, bad hands, text, watermark, blurry" },
    { id: "tpl_photo_cinematic", title: "Cinematic photo (natural text)", target: "images", text: "A candid cinematic photograph taken on a 35mm lens during golden hour, soft natural shadows, shallow depth of field, authentic textures, calm atmosphere.", negative: "" },
  ]);

  const SECRET_KEY_RE = /(api[_-]?key|secret|token|password|oauth|auth_state|credential)/i;

  function normalizePrefs(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const style = STYLE_IDS.includes(src.style) ? src.style : "studio";
    // Before accentV 2 "mint" was only the default, so it becomes the per-tab colours unless it was chosen over a style.
    const accent = !ACCENTS.includes(src.accent) || (src.accentV !== 2 && src.accent === "mint" && !src.accentOverride) ? "tabs" : src.accent;
    const density = src.density === "compact" ? "compact" : "comfortable";
    const idleRaw = Number(src.idleUnloadMin);
    const idleUnloadMin = [0, 5, 15, 30, 60].includes(idleRaw) ? idleRaw : 0;
    const vramHandoff = HANDOFF_MODES.includes(src.vramHandoff) ? src.vramHandoff : "ask";
    const keymap = normalizeKeymap(src.keymap);
    return {
      style,
      accent,
      accentV: 2,
      accentOverride: Boolean(src.accentOverride),
      density,
      notifyDesktop: Boolean(src.notifyDesktop),
      notifySound: Boolean(src.notifySound),
      idleUnloadMin,
      vramHandoff,
      keymap,
    };
  }

  function rankCommands(items, query) {
    const list = Array.isArray(items) ? items : [];
    const q = String(query || "").trim().toLowerCase();
    if (!q) return list.slice();
    const tokens = q.split(/\s+/).filter(Boolean);
    const scored = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const title = String(it.title || "").toLowerCase();
      const sub = String(it.subtitle || "").toLowerCase();
      const cat = String(it.category || "").toLowerCase();
      const kw = String(it.keywords || "").toLowerCase();
      const hay = `${title} ${sub} ${cat} ${kw}`;
      let ok = true, score = 0;
      for (const tok of tokens) {
        if (!hay.includes(tok)) { ok = false; break; }
        if (title === tok) score += 120;
        else if (title.startsWith(tok)) score += 60;
        else if (title.includes(tok)) score += 35;
        else if (cat.includes(tok)) score += 15;
        else if (sub.includes(tok)) score += 12;
        else score += 6;
      }
      if (ok) scored.push({ it, score, i });
    }
    scored.sort((a, b) => (b.score - a.score) || (a.i - b.i));
    return scored.map(x => x.it);
  }

  function validateTemplate(raw) {
    if (!raw || typeof raw !== "object") return null;
    const title = String(raw.title || "").trim().slice(0, 80);
    const text = String(raw.text || "").trim().slice(0, 8000);
    if (!title || !text) return null;
    const target = ["chat", "images", "coding"].includes(raw.target) ? raw.target : "chat";
    const negative = String(raw.negative || "").trim().slice(0, 2000);
    const id = String(raw.id || `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`).slice(0, 60);
    return { id, title, target, text, negative, updatedAt: Number(raw.updatedAt) || Date.now() };
  }

  function upsertTemplate(list, raw) {
    const clean = validateTemplate(raw);
    if (!clean) return Array.isArray(list) ? list.slice() : [];
    const arr = Array.isArray(list) ? list.slice() : [];
    const idx = arr.findIndex(x => x.id === clean.id);
    if (idx >= 0) arr[idx] = clean;
    else arr.unshift(clean);
    return arr.slice(0, 100);
  }

  function buildWorkflowBundle(payload = {}) {
    return {
      format: "sl-multitasker-workflow",
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: payload.settings && typeof payload.settings === "object" ? payload.settings : {},
      presets: Array.isArray(payload.presets) ? payload.presets : [],
      workflow: payload.workflow && typeof payload.workflow === "object" ? payload.workflow : null,
    };
  }

  function validateWorkflowBundle(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, error: "File must be a JSON object." };
    }
    if (data.format === "sl-multitasker-workflow") {
      return {
        ok: true,
        kind: "bundle",
        settings: data.settings && typeof data.settings === "object" ? data.settings : null,
        presets: Array.isArray(data.presets) ? data.presets.filter(p => p && typeof p.name === "string" && typeof p.json === "string") : [],
        workflow: data.workflow && typeof data.workflow === "object" ? data.workflow : null,
      };
    }
    // Also accept raw ComfyUI API-format workflow JSON (node id -> { class_type, inputs }).
    const vals = Object.values(data);
    if (vals.length && vals.some(v => v && typeof v === "object" && typeof v.class_type === "string" && v.inputs)) {
      return { ok: true, kind: "api-workflow", workflow: data, settings: null, presets: [] };
    }
    return { ok: false, error: "Unrecognized workflow JSON format." };
  }

  function buildCharacterPack(personas, libraries) {
    return {
      format: "sl-multitasker-characters",
      version: 1,
      exportedAt: new Date().toISOString(),
      personas: Array.isArray(personas) ? personas.filter(p => p && p.id !== "default") : [],
      libraries: Array.isArray(libraries) ? libraries : [],
    };
  }

  function validateCharacterPack(data) {
    if (!data || typeof data !== "object") return { ok: false, error: "Invalid character pack file." };
    if (data.format === "sl-multitasker-characters" || Array.isArray(data.personas) || Array.isArray(data.libraries)) {
      const personas = Array.isArray(data.personas) ? data.personas.filter(p => p && typeof p.name === "string") : [];
      const libraries = Array.isArray(data.libraries) ? data.libraries.filter(l => l && typeof l.name === "string" && Array.isArray(l.files)) : [];
      if (!personas.length && !libraries.length) return { ok: false, error: "No characters or libraries found in pack." };
      return { ok: true, personas, libraries };
    }
    return { ok: false, error: "Not a valid SL Multitasker character pack." };
  }

  function buildWorkspaceSnapshot(entries) {
    const clean = {};
    const src = entries && typeof entries === "object" ? entries : {};
    for (const [k, v] of Object.entries(src)) {
      if (!k.startsWith("sl_multitasker_")) continue;
      if (SECRET_KEY_RE.test(k)) continue;
      if (typeof v === "string") clean[k] = v;
    }
    return {
      format: "sl-multitasker-snapshot",
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: clean,
    };
  }

  function validateWorkspaceSnapshot(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, error: "Snapshot file must be a JSON object." };
    }
    if (data.format !== "sl-multitasker-snapshot" || !data.entries || typeof data.entries !== "object" || Array.isArray(data.entries)) {
      return { ok: false, error: "Unrecognized SL Multitasker workspace snapshot." };
    }
    const entries = {};
    let keyCount = 0;
    for (const [k, v] of Object.entries(data.entries)) {
      if (!k.startsWith("sl_multitasker_") || SECRET_KEY_RE.test(k)) continue;
      if (typeof v !== "string") continue;
      entries[k] = v;
      keyCount++;
    }
    if (!keyCount) return { ok: false, error: "Snapshot contains no restorable workspace data." };
    const safeLen = k => {
      try { const p = JSON.parse(entries[k] || "null"); return Array.isArray(p) ? p.length : 0; } catch { return 0; }
    };
    const lists = {};
    for (const k of ["personas", "libraries", "activeLibs"]) if (Array.isArray(data[k])) lists[k] = data[k];
    return {
      ok: true,
      exportedAt: String(data.exportedAt || ""),
      entries,
      data: lists, // missing in backups made before 2027
      counts: {
        keys: keyCount,
        chats: safeLen("sl_multitasker_chats"),
        personas: lists.personas?.length ?? safeLen("sl_multitasker_personas"),
        libraries: lists.libraries?.length ?? safeLen("sl_multitasker_libraries"),
        templates: safeLen("sl_multitasker_templates_v1"),
      },
    };
  }

  function filterGallery(items, opts = {}) {
    const src = Array.isArray(items) ? items : [];
    const q = String(opts.query || "").trim().toLowerCase();
    const favOnly = Boolean(opts.favoritesOnly);
    const family = String(opts.family || "all").toLowerCase();
    const orient = String(opts.orientation || "all").toLowerCase();
    const sort = String(opts.sort || "newest").toLowerCase();
    const albumId = String(opts.albumId || "all");
    const albumMap = opts.albumMap && typeof opts.albumMap === "object" ? opts.albumMap : null;

    const out = src.map((item, idx) => ({ item, idx })).filter(({ item }) => {
      if (!item) return false;
      if (favOnly && !item.favorite) return false;
      if (albumId && albumId !== "all" && albumMap) {
        const key = String(item.filename || item.localClipId || "");
        const list = Array.isArray(albumMap[key]) ? albumMap[key] : [];
        if (!list.includes(albumId)) return false;
      }
      if (family && family !== "all") {
        const f = String(item.family || "").toLowerCase();
        if (f !== family) return false;
      }
      if (orient && orient !== "all") {
        const w = Number(item.width) || 0, h = Number(item.height) || 0;
        if (!w || !h) return false;
        const ratio = w / h;
        if (orient === "landscape" && ratio <= 1.08) return false;
        if (orient === "portrait" && ratio >= 0.92) return false;
        if (orient === "square" && (ratio < 0.92 || ratio > 1.08)) return false;
      }
      if (q) {
        const hay = `${item.prompt || ""} ${item.negative || ""} ${item.filename || ""} ${item.seed ?? ""} ${item.model || ""} ${item.family || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sort === "favorites") {
      out.sort((a, b) => (Number(Boolean(b.item.favorite)) - Number(Boolean(a.item.favorite))) || ((b.item.at || 0) - (a.item.at || 0)));
    } else if (sort === "oldest") {
      out.sort((a, b) => (a.item.at || 0) - (b.item.at || 0));
    } else {
      out.sort((a, b) => (b.item.at || 0) - (a.item.at || 0));
    }
    return out;
  }

  function buildPromptEnhanceMessages(promptText, familyInfo) {
    const label = familyInfo?.label || "SDXL";
    const isTags = familyInfo?.promptStyle === "tags";
    const hint = familyInfo?.promptTip || (isTags
      ? "Use concise comma-separated Danbooru-style tags (subject, appearance, pose, lighting, framing, style)."
      : "Use clear, vivid natural language describing subject, setting, lighting, lens/style, and composition.");
    const quality = Array.isArray(familyInfo?.qualityTags) && familyInfo.qualityTags.length
      ? ` Optional quality prefix if fitting: ${familyInfo.qualityTags.slice(0, 6).join(", ")}.`
      : "";
    return [
      {
        role: "system",
        content: `You refine ${familyInfo?.video ? "video" : "image"} generation prompts for ${label}. ${hint}${quality} Keep the user's core subject and intent strictly unchanged. Reply ONLY with the enhanced prompt text — no quotes, no preamble, no explanations, no negative prompt.`,
      },
      { role: "user", content: String(promptText || "").trim() },
    ];
  }

  function logoSvg(size = 14) {
    return `<svg class="sl-logo" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
      `<rect x="3" y="4" width="18" height="4.5" rx="1.6" stroke="currentColor" stroke-width="2"/>` +
      `<rect x="3" y="10.25" width="12.5" height="4" rx="1.4" fill="currentColor" opacity=".9"/>` +
      `<rect x="3" y="16" width="18" height="4" rx="1.5" stroke="currentColor" stroke-width="1.8" opacity=".65"/>` +
      `<circle cx="19" cy="12.25" r="2.1" fill="currentColor"/></svg>`;
  }

  function emptyStateSvg(kind) {
    const paths = {
      chat: `<rect x="4" y="6" width="16" height="11" rx="2.5"/><path d="M8 10h8M8 13.5h5M8 17l-2.5 3v-3"/>`,
      images: `<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="9.5" r="1.6"/><path d="M4 16.5l4.8-4.5 3.6 3.5 3-2.8L20.5 17"/>`,
      models: `<path d="M12 3.5L20 8v8l-8 4.5L4 16V8l8-4.5z"/><path d="M4 8l8 4.5L20 8M12 12.5v8"/>`,
      coding: `<path d="M8.5 8l-4 4 4 4M15.5 8l4 4-4 4M13.5 6.5l-3 11"/>`,
      libraries: `<path d="M5 4.5h4v15H5zM9 4.5h4v15H9zM14.5 5.5l3.5-1 3.5 14-3.5 1z"/>`,
    };
    return `<svg class="sl-empty-ico" width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[kind] || paths.chat}</svg>`;
  }

  function togglePromptTrigger(promptText, trigger) {
    const trig = String(trigger || "").trim();
    if (!trig) return String(promptText || "");
    const parts = String(promptText || "").split(",").map(s => s.trim()).filter(Boolean);
    const lower = trig.toLowerCase();
    const idx = parts.findIndex(p => p.toLowerCase() === lower);
    if (idx >= 0) parts.splice(idx, 1);
    else parts.push(trig);
    return parts.join(", ");
  }

  function hasPromptTrigger(promptText, trigger) {
    const trig = String(trigger || "").trim().toLowerCase();
    if (!trig) return false;
    return String(promptText || "").split(",").some(s => s.trim().toLowerCase() === trig);
  }

  function diffGenerationParams(a, b) {
    const A = a && typeof a === "object" ? a : {};
    const B = b && typeof b === "object" ? b : {};
    const fmtSize = x => (x.width && x.height) ? `${x.width}×${x.height}` : "–";
    const fmtVal = v => (v === undefined || v === null || v === "") ? "–" : String(v);
    const defs = [
      ["model", "Model", x => x.model || x.checkpoint || ""],
      ["family", "Family", x => x.family || ""],
      ["size", "Size", fmtSize],
      ["seed", "Seed", x => x.seed],
      ["steps", "Steps", x => x.steps],
      ["cfg", "CFG", x => x.cfg],
      ["sampler", "Sampler", x => x.sampler],
      ["scheduler", "Scheduler", x => x.scheduler],
    ];
    const params = defs.map(([key, label, fn]) => {
      const av = fmtVal(fn(A)), bv = fmtVal(fn(B));
      return { key, label, a: av, b: bv, changed: av !== bv };
    });
    const tokSet = s => {
      const map = new Map();
      String(s || "").split(/[,;\n]+/).map(t => t.trim()).filter(Boolean).forEach(t => {
        const k = t.toLowerCase();
        if (!map.has(k)) map.set(k, t);
      });
      return map;
    };
    const ta = tokSet(A.prompt), tb = tokSet(B.prompt);
    const tagsAdded = [], tagsRemoved = [];
    for (const [k, v] of tb.entries()) if (!ta.has(k)) tagsAdded.push(v);
    for (const [k, v] of ta.entries()) if (!tb.has(k)) tagsRemoved.push(v);
    return { params, tagsAdded, tagsRemoved, hasChanges: params.some(p => p.changed) || tagsAdded.length > 0 || tagsRemoved.length > 0 };
  }

  function findChatSearchMatch(chat, query, personaName = "") {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return { hit: true, msgIdx: -1, snippet: "" };
    const title = String(chat?.title || "");
    const hay = `${title} ${personaName}`.toLowerCase();
    if (hay.includes(q)) return { hit: true, msgIdx: -1, snippet: "" };
    const msgs = Array.isArray(chat?.messages) ? chat.messages : [];
    for (let i = 0; i < msgs.length; i++) {
      const c = msgs[i]?.content;
      if (typeof c !== "string") continue;
      const idx = c.toLowerCase().indexOf(q);
      if (idx >= 0) {
        const start = Math.max(0, idx - 22);
        const end = Math.min(c.length, idx + q.length + 38);
        const snippet = (start ? "…" : "") + c.slice(start, end).replace(/\s+/g, " ").trim() + (end < c.length ? "…" : "");
        return { hit: true, msgIdx: i, snippet };
      }
    }
    return { hit: false, msgIdx: -1, snippet: "" };
  }

  function sanitizeAuthError(errMsg, src) {
    const raw = String(errMsg || "");
    if (/(401|403)/.test(raw) && /api key|sources\s*&\s*folders/i.test(raw)) {
      const lbl = src === "hf" ? "Hugging Face" : src === "github" ? "GitHub" : "Civitai";
      const code = raw.match(/\((401|403)\)/)?.[1] || "401";
      return `Access denied (${code}). Sign in to ${lbl} to download this model.`;
    }
    return raw;
  }

  function buildShutdownSummary(snap = {}) {
    const s = snap && typeof snap === "object" ? snap : {};
    const gb = 2 ** 30;
    const gpuTotal = Number(s.gpuTotalBytes) || 0;
    const gpuUsed = Number(s.gpuUsedBytes) || 0;
    const vramLine = gpuTotal > 0
      ? `GPU memory: ${(gpuUsed / gb).toFixed(1)} / ${(gpuTotal / gb).toFixed(1)} GB used (${Math.round(Math.max(0, Math.min(100, (gpuUsed / gpuTotal) * 100)))}%)`
      : "";
    const shortName = name => {
      const base = String(name || "").split(/[\\/]/).pop().replace(/\.gguf$/i, "");
      return base.length > 28 ? base.slice(0, 27) + "…" : base;
    };
    const activeModel = String(s.activeModel || "").trim();
    const uiPort = Number(s.uiPort) || 0;
    const comfyPort = Number(s.comfyPort) || 0;
    const comfyQueue = Math.max(0, Number(s.comfyQueue) || 0);
    const dlCount = Math.max(0, Number(s.activeDownloads) || 0);
    const cmdCount = Math.max(0, Number(s.codingRunningJobs) || 0);

    const rows = [
      {
        id: "llm",
        name: "Local LLM",
        sub: "llama-server",
        stateText: activeModel
          ? `Active (${shortName(activeModel)}) · stops & frees VRAM`
          : (uiPort ? `Standby (port ${uiPort}) · closes server` : "Standby · closes server"),
        tone: activeModel ? "active" : "muted",
      },
      {
        id: "comfy",
        name: "ComfyUI",
        sub: comfyPort ? `Image & video backend · port ${comfyPort}` : "Image & video backend",
        stateText: s.comfyStarting
          ? "Starting · cancels boot"
          : (s.comfyRunning && s.comfyStartedBySL)
            ? (comfyQueue > 0 ? `Running (${comfyQueue} queued) · interrupts & stops` : "Running · stops & frees VRAM")
            : s.comfyRunning
              ? "External instance · kept open"
              : "Offline",
        tone: s.comfyStarting
          ? "warn"
          : (s.comfyRunning && s.comfyStartedBySL)
            ? "active"
            : s.comfyRunning
              ? "muted"
              : "idle",
      },
      {
        id: "downloads",
        name: "Downloads & transfers",
        sub: "Hugging Face · Civitai · GitHub",
        stateText: dlCount > 0
          ? `${dlCount} active · pauses cleanly for resume`
          : "None running",
        tone: dlCount > 0 ? "warn" : "idle",
      },
      {
        id: "coding",
        name: "Coding commands",
        sub: "Workspace terminal tasks",
        stateText: cmdCount > 0
          ? `${cmdCount} running · terminates`
          : "None running",
        tone: cmdCount > 0 ? "warn" : "idle",
      },
      {
        id: "helper",
        name: "Local helper",
        sub: Number(s.helperPort) ? `studio.py · port ${Number(s.helperPort)}` : "studio.py",
        stateText: s.helperSupported === false
          ? "Not connected · use code-llm -stop"
          : s.helperReachable === false
            ? "Unreachable · retry or use CLI"
            : "Connected · shuts down",
        tone: (s.helperSupported === false || s.helperReachable === false) ? "warn" : "active",
      },
    ];

    const slotActive = Boolean(s.activeSlotActive);
    const slotModel = String(s.activeSlotModel || activeModel || "").trim();
    const cacheNote = slotActive
      ? (slotModel ? `Ready for ${shortName(slotModel)}` : "Active slot ready")
      : activeModel
        ? "Best effort for current chat"
        : "No active chat slot loaded";

    return { vramLine, rows, cacheNote };
  }

  function formatShutdownOutcome(data = {}) {
    const d = data && typeof data === "object" ? data : {};
    const notes = ["All SL-managed background processes stopped safely."];
    if (d.stoppedComfy) notes.push("ComfyUI stopped and VRAM released.");
    if (d.savedSlot?.ok) notes.push("Active KV cache was saved.");
    const cancelled = Math.max(0, Number(d.cancelledDownloads) || 0);
    if (cancelled > 0) notes.push(`${cancelled} download${cancelled === 1 ? "" : "s"} paused cleanly for resume.`);
    const codeStopped = Math.max(0, Number(d.stoppedCodeJobs) || 0);
    if (codeStopped > 0) notes.push(`${codeStopped} coding command${codeStopped === 1 ? "" : "s"} terminated.`);
    return notes.join(" ") + " You can close this tab.";
  }

  // ---------- Browser runtime ----------
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const toast = msg => window.SLMultitasker?.toast?.(msg);
    const GB = 2 ** 30;
    const fmtSize = b => {
      const n = Number(b) || 0;
      return n >= GB ? (n / GB).toFixed(1) + " GB" : n >= 2 ** 20 ? (n / 2 ** 20).toFixed(0) + " MB" : n > 0 ? Math.max(1, Math.round(n / 1024)) + " KB" : "0 B";
    };

    let prefs = DEFAULT_PREFS;
    try { prefs = normalizePrefs(JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")); } catch {}
    let templates = DEFAULT_TEMPLATES.slice();
    try {
      const saved = JSON.parse(localStorage.getItem(TPL_KEY) || "null");
      if (Array.isArray(saved) && saved.length) templates = saved.map(validateTemplate).filter(Boolean);
    } catch {}

    const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch {} };
    const saveTemplates = () => { try { localStorage.setItem(TPL_KEY, JSON.stringify(templates)); } catch {} };

    let swapTimer = 0;
    function applyPrefs(animateSwap = false) {
      const root = document.documentElement;
      const changed = root.dataset.style !== prefs.style;
      root.dataset.style = prefs.style;
      root.dataset.accent = prefs.accent;
      if (prefs.accentOverride && prefs.style !== "studio") root.dataset.accentOverride = "1";
      else delete root.dataset.accentOverride;
      root.dataset.density = prefs.density;
      if (animateSwap && changed) {
        root.classList.remove("sl-style-swap");
        void root.offsetWidth;
        root.classList.add("sl-style-swap");
        clearTimeout(swapTimer);
        swapTimer = setTimeout(() => root.classList.remove("sl-style-swap"), 240);
      }
    }
    applyPrefs(false);

    function setStyle(id) {
      if (!STYLE_IDS.includes(id)) return;
      prefs.style = id;
      prefs.accentOverride = false;
      savePrefs();
      applyPrefs(true);
      syncPrefsUI();
      const meta = STYLES.find(s => s.id === id);
      if (meta) toast(`Style: ${meta.name} (${meta.inspo})`);
    }

    // ---------- Undo Toast Stack ----------
    let undoSeq = 0;
    const undoStack = [];
    function renderUndoStack() {
      const host = $("qol-undo-stack");
      if (!host) return;
      if (!undoStack.length) { host.innerHTML = ""; host.hidden = true; return; }
      host.hidden = false;
      host.innerHTML = undoStack.slice(-3).map(u => {
        const dur = Math.max(1000, Number(u.durationMs) || 8000);
        return `<div class="qol-undo-item" data-undo-id="${u.id}" role="status" aria-live="polite">` +
          `<span class="qol-undo-msg">${esc(u.label)}</span>` +
          `<button type="button" class="qol-undo-btn" data-undo-run="${u.id}">Undo</button>` +
          `<button type="button" class="qol-undo-x" data-undo-dismiss="${u.id}" aria-label="Dismiss">×</button>` +
          `<span class="qol-undo-bar" style="animation-duration:${dur}ms"></span>` +
        `</div>`;
      }).join("");
    }
    function removeUndo(id, runCommit = false) {
      const idx = undoStack.findIndex(u => u.id === id);
      if (idx < 0) return null;
      const [item] = undoStack.splice(idx, 1);
      clearTimeout(item.timer);
      renderUndoStack();
      if (runCommit) { try { item.onCommit?.(); } catch {} }
      return item;
    }
    function triggerUndo(id) {
      const item = id != null ? removeUndo(id, false) : (undoStack.length ? removeUndo(undoStack[undoStack.length - 1].id, false) : null);
      if (!item) return false;
      try { item.onUndo?.(); } catch (err) { toast("Could not undo: " + err.message); }
      return true;
    }
    function pushUndo({ label = "Action completed", onUndo = null, onCommit = null, durationMs = 8000 } = {}) {
      const id = ++undoSeq;
      const entry = {
        id,
        label: String(label || "Undone"),
        onUndo,
        onCommit,
        durationMs,
        timer: setTimeout(() => removeUndo(id, true), durationMs),
      };
      undoStack.push(entry);
      renderUndoStack();
      return id;
    }

    // ---------- Shared Right-Click Context Menu ----------
    let ctxItems = [], ctxIdx = -1;
    function closeContextMenu() {
      const m = $("qol-ctx-menu");
      if (!m) return;
      m.hidden = true;
      m.innerHTML = "";
      ctxItems = [];
      ctxIdx = -1;
    }
    function highlightCtxItem(nextIdx) {
      const m = $("qol-ctx-menu"); if (!m) return;
      const btns = [...m.querySelectorAll("button.qol-ctx-item")];
      if (!btns.length) return;
      ctxIdx = (nextIdx + btns.length) % btns.length;
      btns.forEach((b, i) => b.classList.toggle("on", i === ctxIdx));
      btns[ctxIdx]?.focus?.({ preventScroll: true });
    }
    function openContextMenu(x, y, items) {
      const m = $("qol-ctx-menu"); if (!m) return;
      const clean = (Array.isArray(items) ? items : []).filter(it => it && (it.sep || it.label));
      // Collapse leading/trailing/duplicate separators
      const norm = [];
      for (const it of clean) {
        if (it.sep) { if (norm.length && !norm[norm.length - 1].sep) norm.push(it); }
        else norm.push(it);
      }
      if (norm.length && norm[norm.length - 1].sep) norm.pop();
      if (!norm.length) return;
      ctxItems = norm;
      let btnIdx = 0;
      m.innerHTML = norm.map(it => {
        if (it.sep) return `<div class="qol-ctx-sep" role="separator"></div>`;
        const idx = btnIdx++;
        return `<button type="button" class="qol-ctx-item${it.danger ? " is-danger" : ""}" data-ctx-idx="${idx}" role="menuitem">${esc(it.label)}${it.hint ? `<span class="qol-ctx-hint">${esc(it.hint)}</span>` : ""}</button>`;
      }).join("");
      m.hidden = false;
      m.style.left = "0px";
      m.style.top = "0px";
      const rect = m.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, Number(x) || 0));
      const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, Number(y) || 0));
      m.style.left = `${Math.round(left)}px`;
      m.style.top = `${Math.round(top)}px`;
      ctxIdx = -1;
    }

    // ---------- Global Downloads & Transfers Drawer ----------
    let dlJobs = [], dlDismissed = new Set();
    try {
      const d = JSON.parse(localStorage.getItem("sl_multitasker_dl_dismissed") || "[]");
      if (Array.isArray(d)) dlDismissed = new Set(d);
    } catch {}
    const saveDlDismissed = () => { try { localStorage.setItem("sl_multitasker_dl_dismissed", JSON.stringify([...dlDismissed].slice(-200))); } catch {} };

    function renderDownloadsDrawer() {
      const btn = $("hud-dl-btn");
      const active = dlJobs.filter(j => j.state === "downloading");
      const visible = dlJobs.filter(j => !dlDismissed.has(j.id));
      const doneOrErr = visible.filter(j => j.state !== "downloading");
      if (btn) {
        btn.hidden = false;
        const lbl = $("hud-dl-lbl");
        const bar = $("hud-dl-bar");
        if (active.length) {
          const sumSize = active.reduce((s, j) => s + (Number(j.size) || 0), 0);
          const sumDone = active.reduce((s, j) => s + (Number(j.done) || 0), 0);
          const pct = sumSize > 0 ? Math.min(99, Math.floor(100 * sumDone / sumSize)) : 0;
          if (lbl) lbl.textContent = sumSize > 0 ? `Downloads ${active.length} · ${pct}%` : `Downloads ${active.length}`;
          if (bar) { bar.hidden = false; bar.style.width = `${sumSize > 0 ? pct : 35}%`; }
          btn.classList.add("is-active");
        } else {
          const errCount = visible.filter(j => j.state === "error").length;
          if (lbl) lbl.textContent = errCount ? `Downloads (${errCount} failed)` : (visible.length ? `Downloads (${visible.length})` : "Downloads");
          if (bar) { bar.hidden = true; bar.style.width = "0%"; }
          btn.classList.toggle("is-active", false);
          btn.classList.toggle("is-error", errCount > 0);
        }
      }
      const drawer = $("qol-dl-drawer");
      if (!drawer || drawer.hidden) return;
      const body = $("qol-dl-list");
      const meta = $("qol-dl-meta");
      const clrBtn = $("qol-dl-clear");
      const retryAllBtn = $("qol-dl-retry-all");
      const doneVisible = visible.filter(j => j.state === "done" || j.state === "cancelled");
      const retryableFailed = visible.filter(j => (j.state === "error" || j.state === "cancelled") && window.SLMultitaskerModels?.hasRetryCapability?.(j));
      if (clrBtn) clrBtn.hidden = !doneVisible.length;
      if (retryAllBtn) {
        retryAllBtn.hidden = !retryableFailed.length;
        if (retryableFailed.length) retryAllBtn.textContent = `Retry all (${retryableFailed.length})`;
      }
      if (meta) {
        if (active.length) {
          const sumSize = active.reduce((s, j) => s + (Number(j.size) || 0), 0);
          const sumDone = active.reduce((s, j) => s + (Number(j.done) || 0), 0);
          meta.textContent = `${active.length} active${sumSize ? ` · ${fmtSize(sumDone)} / ${fmtSize(sumSize)}` : ""}`;
        } else {
          const failCnt = visible.filter(j => j.state === "error").length;
          meta.textContent = failCnt ? `${failCnt} failed · ${visible.length} total` : (visible.length ? `${visible.length} recent` : "Idle");
        }
      }
      if (!body) return;
      if (!visible.length) {
        body.innerHTML = `<div class="qol-dl-empty">No active or recent transfers. Downloads started in Models appear here across every tab.</div>`;
        return;
      }
      const srcLabel = s => s === "civitai" ? "Civitai" : s === "github" ? "GitHub" : "HF";
      body.innerHTML = visible.map(j => {
        const pc = j.size ? Math.min(100, Math.floor(100 * (j.done || 0) / Math.max(1, j.size || 1))) : 0;
        const keySrc = j.authSource || j.source || "civitai";
        const isAuthErr = j.state === "error" && (j.authRequired || /\((401|403)\)/.test(String(j.error || "")));
        const canRetry = (j.state === "error" || j.state === "cancelled") && window.SLMultitaskerModels?.hasRetryCapability?.(j);
        const sub = j.state === "downloading"
          ? (j.speed === "verifying"
              ? `Verifying ${pc}%${j.eta ? " · " + esc(j.eta) + " left" : ""}`
              : (!j.speed && pc === 0 ? "Starting…" : `${j.size ? pc + "% of " + fmtSize(j.size) : fmtSize(j.done || 0)}${j.speed ? " · " + esc(j.speed) + "/s" : ""}${j.eta ? " · " + esc(j.eta) : ""}`))
          : j.state === "done"
            ? (j.replaced ? `Replaced ${esc(j.replaceName || "old file")}` : `Saved${j.subfolder && j.subfolder !== "strata" ? " to " + esc(j.subfolder) : ""}`)
            : j.state === "cancelled"
              ? "Paused / cancelled"
              : esc(sanitizeAuthError(j.error, keySrc));
        const authLabel = j.authAlreadySignedIn
          ? (keySrc === "civitai" ? "Add API key" : keySrc === "hf" ? "Manage HF" : "Manage GH")
          : (keySrc === "hf" ? "Sign in to HF" : keySrc === "github" ? "Sign in to GitHub" : "Sign in to Civitai");
        return `<div class="qol-dl-row is-${esc(j.state || "idle")}">
          <div class="qol-dl-top">
            <span class="qol-dl-src">${esc(srcLabel(j.source))}</span>
            <b class="qol-dl-name grow" title="${esc(j.names?.[0] || "")}">${esc(j.names?.[0] || "Model file")}</b>
            ${j.state === "downloading" ? `<button type="button" class="quiet" data-dl-cancel="${esc(j.id)}">Cancel</button>` : `<button type="button" class="quiet" data-dl-dismiss="${esc(j.id)}" title="Remove from list" aria-label="Remove ${esc(j.names?.[0] || "download")}">×</button>`}
          </div>
          <div class="qol-dl-sub mono">${sub}</div>
          ${(canRetry || isAuthErr) ? `<div class="qol-dl-acts">${canRetry ? `<button type="button" class="${isAuthErr ? "quiet" : "main-btn"} qol-dl-retry" data-dl-retry="${esc(j.id)}">Retry</button>` : ""}${isAuthErr ? `<button type="button" class="quiet qol-dl-auth" data-dl-auth="${esc(keySrc)}" data-dl-auth-adv="${j.authAlreadySignedIn ? "1" : "0"}">${authLabel}</button>` : ""}</div>` : ""}
          ${j.state === "downloading" ? `<div class="qol-dl-track"><i style="width:${pc}%"></i></div>` : ""}
        </div>`;
      }).join("");
    }
    function toggleDownloadsDrawer(force) {
      const d = $("qol-dl-drawer");
      if (!d) return;
      const open = typeof force === "boolean" ? force : d.hidden;
      d.hidden = !open;
      $("hud-dl-btn")?.setAttribute("aria-expanded", String(open));
      if (open) {
        window.SLMultitaskerModels?.pollDownloads?.();
        renderDownloadsDrawer();
      }
    }

    // ---------- Live VRAM Meter & Offline Reconnect Banner ----------
    let lastStats = null, helperMisses = 0, statsTimer = 0, offlineShown = false;
    function updateVramHud(s) {
      const wrap = $("hud-vram"), fill = $("hud-vram-fill"), txt = $("hud-vram-txt");
      if (!wrap || !fill || !txt) return;
      const total = Number(s?.gpu?.total) || 0;
      const used = Number(s?.gpu?.used) || 0;
      if (!total) { wrap.hidden = true; return; }
      wrap.hidden = false;
      const pct = Math.max(0, Math.min(100, (used / total) * 100));
      fill.style.width = `${pct.toFixed(1)}%`;
      wrap.classList.toggle("is-warn", pct >= 80 && pct < 92);
      wrap.classList.toggle("is-crit", pct >= 92);
      txt.textContent = `${(used / GB).toFixed(1)} / ${(total / GB).toFixed(1)} GB`;
      const activeLlm = window.SLMultitaskerModels?.getActiveModel?.();
      wrap.title = `VRAM: ${(used / GB).toFixed(1)} of ${(total / GB).toFixed(1)} GB (${Math.round(pct)}%)${activeLlm ? " · LLM loaded" : ""} · Click to free VRAM`;
    }
    function updateOfflineBanner(ok) {
      const bar = $("qol-offline-bar");
      if (!bar) return;
      if (ok) {
        helperMisses = 0;
        if (offlineShown) { offlineShown = false; bar.hidden = true; toast("Reconnected to local helper"); }
      } else {
        helperMisses++;
        if (helperMisses >= 2 && !offlineShown) { offlineShown = true; bar.hidden = false; }
      }
    }
    async function pollHudStats() {
      clearTimeout(statsTimer);
      if (document.hidden) { statsTimer = setTimeout(pollHudStats, 5000); return; }
      const helperFn = window.SLMultitaskerModels?.helper;
      if (helperFn) {
        try {
          const s = await helperFn("/stats");
          lastStats = s;
          updateVramHud(s);
          updateOfflineBanner(true);
        } catch {
          updateOfflineBanner(false);
        }
      }
      syncIdleCountdown();
      statsTimer = setTimeout(pollHudStats, 3000);
    }

    // ---------- Smart VRAM Handoff Guard ----------
    function openHandoffDialog({ target = "comfy", label = "task", freeGb = null, totalGb = null }) {
      return new Promise(resolve => {
        const dlg = $("qol-handoff-box");
        if (!dlg) { resolve("continue"); return; }
        const desc = $("qol-handoff-desc");
        const rem = $("qol-handoff-remember");
        if (rem) rem.checked = false;
        const vramTxt = freeGb != null && totalGb != null
          ? ` Only ${freeGb.toFixed(1)} GB of ${totalGb.toFixed(1)} GB VRAM is currently free.`
          : "";
        if (desc) {
          desc.textContent = target === "comfy"
            ? `A local LLM is currently loaded in GPU memory.${vramTxt} Unloading it before starting ${label} prevents out-of-memory crashes.`
            : `ComfyUI is currently holding GPU memory.${vramTxt} Clearing ComfyUI cache before loading ${label} helps it fit cleanly in VRAM.`;
        }
        const finish = choice => {
          if (choice === "free" && rem?.checked) {
            prefs.vramHandoff = "auto";
            savePrefs();
            syncPrefsUI();
            toast("Smart VRAM handoff set to Auto (change anytime in Preferences)");
          }
          dlg.removeEventListener("close", onClose);
          if (dlg.open) dlg.close();
          resolve(choice);
        };
        const onClose = () => resolve("cancel");
        $("qol-ho-free").onclick = () => finish("free");
        $("qol-ho-keep").onclick = () => finish("continue");
        $("qol-ho-cancel").onclick = () => finish("cancel");
        dlg.addEventListener("close", onClose, { once: true });
        if (!dlg.open) dlg.showModal();
      });
    }
    async function guardVramAsync({ target = "comfy", label = "task" } = {}) {
      if (prefs.vramHandoff === "off") return true;
      const total = Number(lastStats?.gpu?.total) || 0;
      const used = Number(lastStats?.gpu?.used) || 0;
      const freeGb = total > 0 ? Math.max(0, (total - used) / GB) : null;
      const totalGb = total > 0 ? total / GB : null;
      const tight = freeGb === null ? true : (totalGb <= 8.5 ? freeGb < 3.5 : freeGb < 4.5);
      const hasLlm = Boolean(window.SLMultitaskerModels?.getActiveModel?.() && window.SLMultitaskerModels?.isRouter?.());
      if (target === "comfy" && !hasLlm) return true;
      if (target === "llm" && !tight) return true;
      if (target === "comfy" && !tight && prefs.vramHandoff === "ask") return true;

      if (prefs.vramHandoff === "auto") {
        if (target === "comfy" && hasLlm) {
          await window.SLMultitaskerModels.unloadActiveModel?.().catch(() => {});
          toast("Auto-unloaded LLM to free VRAM for Images");
        } else if (target === "llm" && window.SLMultitaskerModels?.helper) {
          await window.SLMultitaskerModels.helper("/comfy/free", { unload_models: true, free_memory: true }).catch(() => {});
          toast("Auto-cleared ComfyUI VRAM before loading LLM");
        }
        return true;
      }

      const choice = await openHandoffDialog({ target, label, freeGb, totalGb });
      if (choice === "cancel") return false;
      if (choice === "free") {
        if (target === "comfy" && hasLlm) {
          await window.SLMultitaskerModels.unloadActiveModel?.().catch(() => {});
          toast("LLM unloaded — starting ComfyUI job");
        } else if (target === "llm" && window.SLMultitaskerModels?.helper) {
          await window.SLMultitaskerModels.helper("/comfy/free", { unload_models: true, free_memory: true }).catch(() => {});
          toast("ComfyUI cache freed — loading LLM");
        }
      }
      return true;
    }
    async function guardVram(opts = {}) {
      const ok = await guardVramAsync(opts);
      if (ok) await opts.onContinue?.();
    }

    // ---------- Workspace Snapshot Backup & Restore ----------
    let pendingSnapshot = null;
    async function exportSnapshot() {
      const entries = {};
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith("sl_multitasker_")) entries[k] = localStorage.getItem(k);
        }
      } catch {}
      const snap = { ...buildWorkspaceSnapshot(entries), ...(window.SLMultitasker?.exportData?.() || {}) };
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `sl-multitasker-snapshot-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const n = k => (Array.isArray(snap[k]) ? snap[k].length : 0);
      let chatCount = 0;
      try { chatCount = JSON.parse(entries.sl_multitasker_chats || "[]").length; } catch {}
      toast(`Backup saved: ${chatCount} chats, ${n("personas")} characters, ${n("libraries")} libraries and your settings`);
    }
    function openRestoreFilePicker() {
      const inp = $("qol-snap-file");
      if (!inp) return;
      inp.value = "";
      inp.click();
    }
    function previewRestoreSnapshot(parsed) {
      const res = validateWorkspaceSnapshot(parsed);
      if (!res.ok) { toast(res.error); return; }
      pendingSnapshot = res;
      const dlg = $("qol-restore-box");
      const info = $("qol-restore-summary");
      if (info) {
        const dt = res.exportedAt ? new Date(res.exportedAt).toLocaleString() : "unknown date";
        info.innerHTML = `<div class="qol-snap-meta">Snapshot from <b>${esc(dt)}</b></div>` +
          `<div class="qol-snap-grid mono">` +
          `<div><span>Chats</span><b>${res.counts.chats}</b></div>` +
          `<div><span>Characters</span><b>${res.counts.personas}</b></div>` +
          `<div><span>Libraries</span><b>${res.counts.libraries}</b></div>` +
          `<div><span>Templates</span><b>${res.counts.templates}</b></div>` +
          `</div>`;
      }
      if (dlg && !dlg.open) dlg.showModal();
    }
    async function applyPendingSnapshot() {
      if (!pendingSnapshot?.entries) return;
      const before = {}, entries = { ...pendingSnapshot.entries };
      // Chats made since the backup stay; the ones in the backup come back as they were.
      try {
        const saved = JSON.parse(entries.sl_multitasker_chats || "null"), own = JSON.parse(localStorage.getItem("sl_multitasker_chats") || "[]");
        if (Array.isArray(saved) && Array.isArray(own)) entries.sl_multitasker_chats = JSON.stringify([...own.filter(c => !saved.some(s => s?.id === c?.id)), ...saved]);
      } catch {}
      try {
        for (const [k, v] of Object.entries(entries)) { before[k] = localStorage.getItem(k); localStorage.setItem(k, v); }
        await window.SLMultitasker?.restoreData?.(pendingSnapshot.data);
      } catch (err) {
        for (const [k, v] of Object.entries(before)) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} }
        toast(`Nothing was restored: ${/quota/i.test(`${err?.name} ${err?.message}`) ? "the browser's storage is full. Delete some old chats first." : err?.message || "storage error"}`);
        return;
      }
      pendingSnapshot = null;
      $("qol-restore-box")?.close();
      toast("Workspace restored — reloading…");
      setTimeout(() => location.reload(), 450);
    }

    // Subtle two-tone harmonic chime via Web Audio (zero external files).
    function playChime(isError = false) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        const now = ctx.currentTime;
        const notes = isError ? [310, 230] : [523.25, 659.25];
        notes.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + i * 0.1);
          gain.gain.setValueAtTime(0.0001, now + i * 0.1);
          gain.gain.exponentialRampToValueAtTime(0.06, now + i * 0.1 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.1 + 0.34);
          osc.connect(gain); gain.connect(ctx.destination);
          osc.start(now + i * 0.1);
          osc.stop(now + i * 0.1 + 0.36);
        });
        setTimeout(() => { try { ctx.close(); } catch {} }, 800);
      } catch {}
    }

    function sendDesktopNote(title, body) {
      if (!prefs.notifyDesktop || !("Notification" in window) || Notification.permission !== "granted") return;
      try { new Notification(title, { body, silent: prefs.notifySound }); } catch {}
    }

    const lastTaskState = {};
    function hookTasks() {
      const api = window.SLMultitaskerTasks;
      if (!api || api._qolHooked) return;
      const origSet = api.set.bind(api);
      api.set = (view, info = {}) => {
        const prev = lastTaskState[view];
        const curSel = document.querySelector('#views button[aria-selected="true"]')?.dataset?.view;
        const offTab = document.hidden || curSel !== view;
        origSet(view, info);
        const nowDone = !info.active && Boolean(info.done);
        const nowErr = !info.active && Boolean(info.error);
        const prevActive = Boolean(prev?.active);
        if (prevActive && (nowDone || nowErr) && offTab) {
          const names = { chat: "Chat", images: "Images", "3d": "3D", coding: "Coding", models: "Models" };
          const label = names[view] || view;
          if (prefs.notifySound) playChime(nowErr);
          sendDesktopNote(`SL Multitasker · ${label} ${nowErr ? "failed" : "finished"}`, info.detail || (nowErr ? "Check the tab for details." : "Ready to view."));
        }
        lastTaskState[view] = { active: Boolean(info.active), done: nowDone, error: nowErr };
      };
      api._qolHooked = true;
    }

    // Idle LLM auto-unload & manual Free VRAM.
    let lastLlmActiveAt = Date.now();
    window.addEventListener("sl-tick", () => {
      if (window.slTelemetry?.status === "GENERATING") lastLlmActiveAt = Date.now();
    });
    function syncIdleCountdown() {
      const pill = $("qol-idle-countdown");
      if (!pill) return;
      const active = window.SLMultitaskerModels?.getActiveModel?.();
      if (!prefs.idleUnloadMin || !active || !window.SLMultitaskerModels?.isRouter?.()) {
        pill.hidden = true;
        return;
      }
      const remMs = Math.max(0, prefs.idleUnloadMin * 60 * 1000 - (Date.now() - lastLlmActiveAt));
      const mins = Math.floor(remMs / 60000);
      const secs = Math.floor((remMs % 60000) / 1000);
      pill.hidden = false;
      pill.textContent = `Idle unload in ${mins}:${String(secs).padStart(2, "0")}`;
    }

    async function freeVram() {
      const freed = [];
      try {
        if (window.SLMultitaskerModels?.getActiveModel?.() && window.SLMultitaskerModels?.isRouter?.()) {
          const ok = await window.SLMultitaskerModels.unloadActiveModel();
          if (ok) freed.push("LLM unloaded");
        }
      } catch {}
      try {
        if (window.SLMultitaskerModels?.helper) {
          await window.SLMultitaskerModels.helper("/comfy/free", { unload_models: true, free_memory: true });
          freed.push("ComfyUI cache freed");
        }
      } catch {}
      toast(freed.length ? `VRAM freed: ${freed.join(" · ")}` : "Nothing to unload right now.");
      pollHudStats();
    }

    setInterval(() => {
      if (!prefs.idleUnloadMin) return;
      if (window.slTelemetry?.status === "GENERATING") { lastLlmActiveAt = Date.now(); return; }
      const active = window.SLMultitaskerModels?.getActiveModel?.();
      if (!active || !window.SLMultitaskerModels?.isRouter?.()) return;
      if (Date.now() - lastLlmActiveAt >= prefs.idleUnloadMin * 60 * 1000) {
        lastLlmActiveAt = Date.now();
        window.SLMultitaskerModels.unloadActiveModel?.().then(ok => {
          if (ok) toast(`Auto-unloaded idle LLM (${prefs.idleUnloadMin}m idle) to free VRAM.`);
        }).catch(() => {});
      }
    }, 30000);

    function applyTemplate(tpl) {
      if (!tpl) return;
      const show = v => window.SLMultitaskerModels?.show?.(v);
      if (tpl.target === "images") {
        show("images");
        const p = $("cm-prompt"), n = $("cm-negative");
        if (p) { p.value = tpl.text; p.dispatchEvent(new Event("input", { bubbles: true })); }
        if (n && tpl.negative) { n.value = tpl.negative; n.dispatchEvent(new Event("input", { bubbles: true })); }
        toast(`Applied "${tpl.title}" to Images`);
      } else if (tpl.target === "coding") {
        show("coding");
        const i = $("cd-ai-input");
        if (i) { i.value = tpl.text; i.focus(); }
        toast(`Applied "${tpl.title}" to Coding AI`);
      } else {
        show("chat");
        const i = $("prompt");
        if (i) {
          i.value = i.value.trim() ? `${i.value.trim()}\n${tpl.text}` : tpl.text;
          i.dispatchEvent(new Event("input", { bubbles: true }));
          i.focus();
        }
        toast(`Applied "${tpl.title}" to Chat`);
      }
    }

    // ---------- Command Palette (Ctrl+K) ----------
    let palIdx = 0, palResults = [];
    function collectCommands() {
      const go = v => () => window.SLMultitaskerModels?.show?.(v);
      const items = [
        { title: "Go to Chat", subtitle: "Local chat & roleplay", category: "Navigate", keywords: "tab message", run: go("chat") },
        { title: "Go to Characters", subtitle: "Personas, avatars & packs", category: "Navigate", keywords: "tab persona", run: go("characters") },
        { title: "Go to Libraries", subtitle: "Knowledge files & references", category: "Navigate", keywords: "tab rag docs", run: go("libraries") },
        { title: "Memory", subtitle: "What your models remember about you", category: "Chat", keywords: "remember forget facts about me", run: () => window.SLMultitasker?.openMemory?.() },
        { title: "Go to Images", subtitle: "ComfyUI Studio & Node Graph", category: "Navigate", keywords: "tab comfy art generate", run: go("images") },
        { title: "Go to 3D", subtitle: "Build, import & find 3D models", category: "Navigate", keywords: "tab model mesh glb stl obj blender print", run: go("3d") },
        { title: "Go to Coding", subtitle: "Editor, Git, terminal & preview", category: "Navigate", keywords: "tab code ide", run: go("coding") },
        { title: "Go to Models", subtitle: "Local LLMs, HF, Civitai, GitHub", category: "Navigate", keywords: "tab download gguf lora", run: go("models") },
        { title: "Go to PC usage", subtitle: "Live CPU, GPU, VRAM & sparklines", category: "Navigate", keywords: "tab stats monitor", run: go("usage") },
        { title: "Open Downloads drawer", subtitle: "Active transfers, speed, ETA & errors", category: "Action", keywords: "queue transfer progress cancel", run: () => toggleDownloadsDrawer(true) },
        { title: "New chat", subtitle: "Start a fresh conversation", category: "Action", keywords: "reset clear", run: () => { $("new-chat")?.click(); } },
        { title: "Free VRAM now", subtitle: "Unload LLM & clear ComfyUI cache", category: "Action", keywords: "memory gpu unload clear", run: freeVram },
        { title: "Export workspace snapshot", subtitle: "Save all chats, characters, libraries & prefs JSON", category: "Backup", keywords: "export backup json save", run: exportSnapshot },
        { title: "Restore workspace snapshot", subtitle: "Import a full workspace backup JSON", category: "Backup", keywords: "import restore json load", run: openRestoreFilePicker },
        { title: "Compare images (A/B)", subtitle: "Side-by-side wipe slider", category: "Images", keywords: "diff before after slider", run: () => { go("images")(); setTimeout(() => window.SLMultitaskerComfy?.openCompare?.(), 80); } },
        { title: "ComfyUI X/Y Grid Plot", subtitle: "Sweep two parameters in a labeled matrix", category: "Images", keywords: "matrix sweep grid cfg steps sampler", run: () => { go("images")(); setTimeout(() => window.SLMultitaskerComfy?.openXYPlot?.(), 80); } },
        { title: "Export ComfyUI workflow bundle", subtitle: "Download settings, graph & presets JSON", category: "Images", keywords: "backup save json", run: () => { window.SLMultitaskerComfy?.exportWorkflowBundle?.(); } },
        { title: "LLM Mini-Arena (A vs B)", subtitle: "Compare two setups side by side and promote winner", category: "Chat", keywords: "arena compare benchmark model persona", run: () => openArena() },
        { title: "Export character pack", subtitle: "Save characters & libraries JSON", category: "Characters", keywords: "backup share", run: () => { $("c-backup")?.click(); } },
        { title: "Quick-Open file or symbol", subtitle: "Jump to file or #symbol in Coding", category: "Coding", keywords: "open file symbol fuzzy ctrl+p", run: () => { go("coding")(); setTimeout(() => window.SLMultitaskerCoding?.openQuickOpen?.(), 80); } },
        { title: "Search in coding files", subtitle: "Jump to text across workspace", category: "Coding", keywords: "grep find ctrl+shift+f", run: () => { go("coding")(); setTimeout(() => window.SLMultitaskerCoding?.openSearch?.(), 80); } },
        { title: "Open Preferences", subtitle: "Themes, density, sound, VRAM handoff", category: "Settings", keywords: "theme accent dark compact notify", run: () => openPrefs() },
        { title: "Prompt templates", subtitle: "Saved reusable prompts across tabs", category: "Action", keywords: "snippets saved preset", run: () => openTemplates() },
        { title: "What's new", subtitle: "What changed in each update", category: "Help", keywords: "changelog guide update version news", run: () => window.SLMultitaskerGuide?.openNews() },
        { title: "Take the tour", subtitle: "A short walk through every tab", category: "Help", keywords: "tutorial guide help start onboarding", run: () => window.SLMultitaskerGuide?.startTour() },
        { title: `Tabby's tips: ${window.SLMultitaskerBuddy?.isOn() ? "Turn off" : "Turn on"}`, subtitle: "The cat in the sidebar that gives tips", category: "Help", keywords: "mascot cat buddy assistant tips help", run: () => window.SLMultitaskerBuddy?.setOn(!window.SLMultitaskerBuddy.isOn()) },
        { title: "Keyboard shortcuts & remapper", subtitle: "View or remap quick keys", category: "Help", keywords: "hotkeys keys remap ?", run: () => openShortcuts() },
        { title: `Density: ${prefs.density === "compact" ? "Switch to Comfortable" : "Switch to Compact"}`, subtitle: "Adjust UI spacing", category: "Theme", keywords: "size padding", run: () => { prefs.density = prefs.density === "compact" ? "comfortable" : "compact"; savePrefs(); applyPrefs(); toast(`Density: ${prefs.density}`); } },
      ];
      for (const st of STYLES) {
        items.push({
          title: `Style: ${st.name}`,
          subtitle: prefs.style === st.id ? `Active style · ${st.inspo}` : `${st.inspo} · ${st.tone}`,
          category: "Style",
          keywords: `theme hub menu skin ui ${st.keywords}`,
          run: () => setStyle(st.id),
        });
      }
      for (const acc of ACCENTS) {
        const isCurrent = (prefs.style === "studio" || prefs.accentOverride) && prefs.accent === acc;
        items.push({
          title: `Accent: ${acc[0].toUpperCase() + acc.slice(1)}`,
          subtitle: isCurrent ? "Active accent" : `Apply ${acc} accent on current style`,
          category: "Theme",
          keywords: "color theme",
          run: () => {
            prefs.accent = acc;
            prefs.accentOverride = prefs.style !== "studio";
            savePrefs(); applyPrefs(false); syncPrefsUI();
            toast(`Accent: ${acc[0].toUpperCase() + acc.slice(1)}`);
          },
        });
      }
      const scripts = window.SLMultitaskerCoding?.getScripts?.() || [];
      for (const name of scripts.slice(0, 8)) {
        items.push({ title: `Run script: ${name}`, subtitle: "Coding confirm-first terminal", category: "Coding", keywords: "npm test build lint", run: () => { go("coding")(); setTimeout(() => window.SLMultitaskerCoding?.runScript?.(name), 80); } });
      }
      for (const tpl of templates) {
        items.push({ title: tpl.title, subtitle: `${tpl.target} · ${tpl.text.slice(0, 56)}`, category: "Template", keywords: "prompt snippet", run: () => applyTemplate(tpl) });
      }
      const chars = window.SLMultitasker?.list?.() || [];
      for (const c of chars.slice(0, 20)) {
        items.push({ title: c.name, subtitle: c.tagline || c.category || "Character", category: "Character", keywords: "persona chat", run: () => window.openChatWith?.(c.id) });
      }
      const gal = window.SLMultitaskerComfy?.getGallery?.() || [];
      for (let i = 0; i < Math.min(12, gal.length); i++) {
        const im = gal[i];
        items.push({ title: (im.prompt || im.filename || "Image").slice(0, 62), subtitle: `${im.width || "?"}×${im.height || "?"}${im.seed != null ? " · seed " + im.seed : ""}`, category: "History", keywords: "image gallery", run: () => { go("images")(); setTimeout(() => window.SLMultitaskerComfy?.openLightbox?.(im), 80); } });
      }
      return items;
    }

    function renderPalette() {
      const box = $("qol-pal-list"); if (!box) return;
      const q = $("qol-pal-input")?.value || "";
      palResults = rankCommands(collectCommands(), q).slice(0, 28);
      if (palIdx >= palResults.length) palIdx = 0;
      box.innerHTML = palResults.length
        ? palResults.map((it, i) => `<button type="button" class="qol-pal-row${i === palIdx ? " on" : ""}" data-pi="${i}" role="option" aria-selected="${i === palIdx}"><span class="qol-pal-cat">${esc(it.category)}</span><span class="qol-pal-main"><b>${esc(it.title)}</b>${it.subtitle ? `<small>${esc(it.subtitle)}</small>` : ""}</span></button>`).join("")
        : `<div class="dim" style="padding:18px;text-align:center">No matching commands, templates, or history.</div>`;
      box.querySelector(".on")?.scrollIntoView({ block: "nearest" });
    }

    function openPalette() {
      const dlg = $("qol-pal-box"); if (!dlg) return;
      palIdx = 0;
      const inp = $("qol-pal-input");
      if (inp) inp.value = "";
      renderPalette();
      if (!dlg.open) dlg.showModal();
      inp?.focus();
    }

    function runPaletteIdx(idx) {
      const it = palResults[idx];
      if (!it) return;
      $("qol-pal-box")?.close();
      try { it.run?.(); } catch (err) { toast(err.message); }
    }

    // ---------- Preferences modal ----------
    let styleToneFilter = "all";
    function renderStyleGrid() {
      const grid = $("qol-style-grid"); if (!grid) return;
      const list = styleToneFilter === "all" ? STYLES : STYLES.filter(s => s.tone === styleToneFilter);
      grid.innerHTML = list.map(s => {
        const sw = s.swatches;
        const vars = `--pv-bg:${sw.bg};--pv-panel:${sw.panel};--pv-line:${sw.line};--pv-accent:${sw.accent};--pv-r:${sw.r};--pv-bw:${sw.bw};--pv-sh:${sw.sh}`;
        return `<button type="button" class="qol-style-card" data-qol-style="${esc(s.id)}" data-pv="${esc(s.id)}" aria-pressed="${String(prefs.style === s.id)}" style="${vars}">` +
          `<div class="qol-style-prev" aria-hidden="true"><div class="pv-rail"><i class="pv-tab"></i><i class="pv-tab dim"></i><i class="pv-tab dim"></i></div><div class="pv-main"><i class="pv-box"></i><i class="pv-btn"></i></div></div>` +
          `<div class="qol-style-meta"><b>${esc(s.name)}</b><small>${esc(s.inspo)} · ${s.tone === "light" ? "Light" : "Dark"}</small></div>` +
        `</button>`;
      }).join("");
      document.querySelectorAll("[data-qol-st-filter]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.qolStFilter === styleToneFilter)));
    }
    function syncPrefsUI() {
      renderStyleGrid();
      const showAccActive = prefs.style === "studio" || prefs.accentOverride;
      document.querySelectorAll("[data-qol-accent]").forEach(b => b.setAttribute("aria-pressed", String(showAccActive && b.dataset.qolAccent === prefs.accent)));
      document.querySelectorAll("[data-qol-density]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.qolDensity === prefs.density)));
      document.querySelectorAll("[data-qol-handoff]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.qolHandoff === prefs.vramHandoff)));
      const resetBtn = $("qol-accent-reset");
      if (resetBtn) resetBtn.hidden = !(prefs.style !== "studio" && prefs.accentOverride);
      if ($("qol-notify-desk")) $("qol-notify-desk").checked = prefs.notifyDesktop;
      if ($("qol-notify-sound")) $("qol-notify-sound").checked = prefs.notifySound;
      if ($("qol-idle-min")) $("qol-idle-min").value = String(prefs.idleUnloadMin);
      syncIdleCountdown();
    }
    function openPrefs() { syncPrefsUI(); const d = $("qol-prefs-box"); if (d && !d.open) d.showModal(); }
    // ---------- Custom keyboard shortcut remapper ----------
    let capturingActionId = "";
    let pendingConflict = null;
    function renderKeymapTable() {
      const box = $("qol-key-grid");
      if (!box) return;
      const km = normalizeKeymap(prefs.keymap);
      const rows = KEYMAP_META.map(m => {
        const cur = km[m.id] || m.defaultKey;
        const isDef = cur === m.defaultKey;
        const isCap = capturingActionId === m.id;
        return `<div class="qol-km-row${isCap ? " is-capturing" : ""}">` +
          `<div class="qol-km-label"><span>${esc(m.label)}</span>${isDef ? "" : ` <span class="dim" style="font-size:11px">· default ${esc(m.defaultKey)}</span>`}</div>` +
          `<kbd class="qol-km-kbd">${isCap ? "Press key…" : esc(cur)}</kbd>` +
          `<button type="button" class="quiet qol-km-btn" data-km-remap="${esc(m.id)}">${isCap ? "Cancel" : "Remap"}</button>` +
          `<button type="button" class="quiet qol-km-btn" data-km-reset="${esc(m.id)}" ${isDef ? "disabled" : ""}>Reset</button>` +
        `</div>`;
      });
      rows.push(`<div class="qol-km-row qol-km-static"><div class="qol-km-label"><span>Generate image (Images tab) · Save active file (Coding)</span></div><kbd class="qol-km-kbd">Ctrl+Enter / Ctrl+S</kbd><span class="dim" style="font-size:11px">Fixed</span><span></span></div>`);
      box.innerHTML = rows.join("");
      const warn = $("qol-km-conflict");
      if (warn) {
        if (pendingConflict) {
          const aMeta = KEYMAP_META.find(x => x.id === pendingConflict.actionId);
          const bMeta = KEYMAP_META.find(x => x.id === pendingConflict.conflictId);
          warn.hidden = false;
          warn.innerHTML = `<span><b>${esc(pendingConflict.chord)}</b> is already used by <b>${esc(bMeta?.label || pendingConflict.conflictId)}</b>.</span> ` +
            `<button type="button" id="qol-km-swap" class="quiet">Swap with ${esc(aMeta?.label || "")}</button>` +
            `<button type="button" id="qol-km-dismiss" class="quiet">Cancel</button>`;
        } else {
          warn.hidden = true;
          warn.innerHTML = "";
        }
      }
      const palKbd = document.querySelector("#qol-open-pal kbd");
      if (palKbd) palKbd.textContent = (km.palette || "Ctrl+K").replace("Ctrl+", "^");
    }
    function openShortcuts() {
      capturingActionId = "";
      pendingConflict = null;
      renderKeymapTable();
      const d = $("qol-keys-box");
      if (d && !d.open) d.showModal();
    }

    // ---------- LLM Mini-Arena (A vs B) ----------
    let arenaAbort = null;
    let arenaRunning = false;
    let arenaState = { prompt: "", a: null, b: null };

    function populateArenaPersonas(selId, selectedVal) {
      const sel = $(selId); if (!sel) return;
      const people = window.SLMultitasker?.list?.() || [];
      sel.innerHTML = people.map(p => `<option value="${esc(p.id)}" ${p.id === selectedVal ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    }
    async function populateArenaModels() {
      const active = window.SLMultitaskerModels?.getActiveModel?.() || "";
      let list = active ? [active] : [];
      try {
        const r = await fetch(window.SLMultitaskerModels?.apiUrl?.("/v1/models") || "/v1/models");
        if (r.ok) {
          const d = await r.json();
          const ids = (d?.data || []).map(x => x.id).filter(Boolean);
          if (ids.length) list = [...new Set([...list, ...ids])];
        }
      } catch {}
      const opts = list.length
        ? list.map(id => `<option value="${esc(id)}">${esc(id)}</option>`).join("")
        : `<option value="">Active model (none loaded)</option>`;
      if ($("qol-arena-a-model")) $("qol-arena-a-model").innerHTML = opts;
      if ($("qol-arena-b-model")) $("qol-arena-b-model").innerHTML = opts;
    }
    function openArena() {
      populateArenaPersonas("qol-arena-a-persona", $("qol-arena-a-persona")?.value || "default");
      populateArenaPersonas("qol-arena-b-persona", $("qol-arena-b-persona")?.value || "default");
      populateArenaModels();
      const curPrompt = $("prompt")?.value?.trim() || "";
      if (curPrompt && $("qol-arena-prompt") && !$("qol-arena-prompt").value.trim()) {
        $("qol-arena-prompt").value = curPrompt;
      }
      const d = $("qol-arena-box");
      if (d && !d.open) d.showModal();
    }
    function readArenaSide(side) {
      const pId = $(`qol-arena-${side}-persona`)?.value || "default";
      const model = $(`qol-arena-${side}-model`)?.value || window.SLMultitaskerModels?.getActiveModel?.() || "";
      const temp = Math.max(0, Math.min(2, Number($(`qol-arena-${side}-temp`)?.value ?? 0.7)));
      const maxTokens = Math.max(64, Math.min(4096, Number($(`qol-arena-${side}-max`)?.value ?? 512)));
      const think = $(`qol-arena-${side}-think`)?.value || "compact";
      const person = window.SLMultitasker?.get?.(pId);
      const label = `${person?.name || "Assistant"} · T ${temp.toFixed(1)} · ${think}`;
      return { side, pId, person, model, temp, maxTokens, think, label };
    }
    function renderArenaCard(side, res) {
      const meta = $(`qol-arena-${side}-meta`);
      const out = $(`qol-arena-${side}-out`);
      const btn = $(`qol-arena-use-${side}`);
      if (meta) {
        if (!res) meta.textContent = "Ready";
        else if (res.running) meta.textContent = `Generating… ${res.tokens || 0} tok`;
        else if (res.error) meta.textContent = `Error: ${res.error}`;
        else meta.textContent = `${(res.elapsedMs / 1000).toFixed(1)}s · ~${res.tokens} tok · ${res.tokPerSec} tok/s`;
      }
      if (out) {
        if (!res) out.textContent = "Click Run A vs B to compare responses.";
        else if (res.error) out.textContent = res.error;
        else out.textContent = res.text || (res.running ? "Thinking…" : "(empty reply)");
      }
      if (btn) btn.disabled = !res || res.running || Boolean(res.error) || !res.text;
    }
    async function streamArenaSide(cfg, promptText, signal, onUpdate) {
      const start = Date.now();
      const sl = window.SLMultitasker, messages = [];
      const you = sl?.effectiveUser?.(cfg.person)?.name || "";
      const instructions = cfg.person?.prompt ? (sl?.fill?.(cfg.person.prompt, cfg.person.name, you) || cfg.person.prompt) : "";
      if (instructions) messages.push({ role: "system", content: instructions });
      messages.push({ role: "user", content: promptText });
      const think = sl?.applyThinkingMode?.(messages, cfg.think);
      const body = {
        model: cfg.model || undefined,
        temperature: cfg.temp,
        max_tokens: cfg.maxTokens,
        messages: think?.messages || messages,
        ...(think?.extraBody || {}),
        stream: true,
      };
      const resp = await fetch(window.SLMultitaskerModels?.apiUrl?.("/v1/chat/completions") || "/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (!resp.ok) {
        const d = await resp.json().catch(() => null);
        throw new Error(d?.error?.message || `HTTP ${resp.status}`);
      }
      const ctype = resp.headers.get("content-type") || "";
      let text = "", thought = "";
      const answer = () => text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
      const measure = () => {
        const elapsedMs = Math.max(1, Date.now() - start);
        const tokens = Math.max(1, Math.round((text.length + thought.length) / 3.8));
        return { elapsedMs, tokens, tokPerSec: (tokens / (elapsedMs / 1000)).toFixed(1) };
      };
      if (ctype.includes("text/event-stream") && resp.body) {
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let j;
            try { j = JSON.parse(data); } catch { continue; }
            if (j?.error) throw new Error(j.error.message || String(j.error));
            const part = j?.choices?.[0]?.delta || {};
            thought += part.reasoning_content || "";
            if (part.content) text += part.content;
            if (part.content || part.reasoning_content) onUpdate({ running: true, ...measure(), text: answer() });
          }
        }
      } else {
        const j = await resp.json().catch(() => ({}));
        if (j?.error) throw new Error(j.error.message || String(j.error));
        text = j?.choices?.[0]?.message?.content || "";
        thought = j?.choices?.[0]?.message?.reasoning_content || "";
      }
      if (!answer() && (text || thought)) throw new Error("It used the whole reply limit on thinking. Raise Max tokens or turn thinking off.");
      return { running: false, ...measure(), text: answer(), cfg };
    }
    async function runArena() {
      const promptText = $("qol-arena-prompt")?.value?.trim() || "";
      if (!promptText) { toast("Enter a prompt to compare."); return; }
      if (arenaRunning) return;
      const cfgA = readArenaSide("a");
      const cfgB = readArenaSide("b");
      if (!cfgA.model && !cfgB.model) {
        toast("Load an LLM model first in the Models tab.");
        return;
      }
      arenaRunning = true;
      arenaAbort = new AbortController();
      arenaState = { prompt: promptText, a: null, b: null };
      if ($("qol-arena-run")) $("qol-arena-run").disabled = true;
      if ($("qol-arena-stop")) $("qol-arena-stop").hidden = false;
      renderArenaCard("a", { running: true, text: "", tokens: 0 });
      renderArenaCard("b", { running: false, text: "Waiting for Side A…" });
      try {
        const resA = await streamArenaSide(cfgA, promptText, arenaAbort.signal, u => {
          arenaState.a = u;
          renderArenaCard("a", u);
        });
        arenaState.a = resA;
        renderArenaCard("a", resA);
      } catch (err) {
        arenaState.a = { running: false, error: err?.name === "AbortError" ? "Stopped" : (err.message || "Failed") };
        renderArenaCard("a", arenaState.a);
      }
      if (!arenaAbort.signal.aborted) {
        renderArenaCard("b", { running: true, text: "", tokens: 0 });
        try {
          const resB = await streamArenaSide(cfgB, promptText, arenaAbort.signal, u => {
            arenaState.b = u;
            renderArenaCard("b", u);
          });
          arenaState.b = resB;
          renderArenaCard("b", resB);
        } catch (err) {
          arenaState.b = { running: false, error: err?.name === "AbortError" ? "Stopped" : (err.message || "Failed") };
          renderArenaCard("b", arenaState.b);
        }
      } else {
        renderArenaCard("b", { running: false, error: "Stopped" });
      }
      arenaRunning = false;
      arenaAbort = null;
      if ($("qol-arena-run")) $("qol-arena-run").disabled = false;
      if ($("qol-arena-stop")) $("qol-arena-stop").hidden = true;
    }
    function promoteArenaWinner(side) {
      const winner = arenaState[side];
      if (!winner?.text || !arenaState.prompt) return;
      window.dispatchEvent(new CustomEvent("sl-arena-promote", {
        detail: {
          prompt: arenaState.prompt,
          reply: winner.text,
          side: side.toUpperCase(),
          label: winner.cfg?.label || `Side ${side.toUpperCase()}`,
          personaId: winner.cfg?.pId || "default",
        }
      }));
      $("qol-arena-box")?.close();
      window.SLMultitaskerModels?.show?.("chat");
      toast(`Added Arena Side ${side.toUpperCase()} to chat`);
    }

    // ---------- Prompt templates modal ----------
    function renderTemplates() {
      const listEl = $("qol-tpl-list"); if (!listEl) return;
      const q = ($("qol-tpl-q")?.value || "").trim().toLowerCase();
      const rows = templates.filter(t => !q || `${t.title} ${t.target} ${t.text}`.toLowerCase().includes(q));
      listEl.innerHTML = rows.length
        ? rows.map(t => `<div class="qol-tpl-row"><div class="grow"><b>${esc(t.title)}</b> <span class="dim">· ${esc(t.target)}</span><div class="dim qol-tpl-snip">${esc(t.text.slice(0, 120))}</div></div><button type="button" data-tpl-use="${esc(t.id)}" class="main-btn">Use</button><button type="button" data-tpl-del="${esc(t.id)}" class="quiet danger">Delete</button></div>`).join("")
        : `<div class="dim" style="padding:12px">No saved templates yet. Add one below.</div>`;
    }
    function openTemplates(defaultTarget) {
      if (defaultTarget && $("qol-tpl-target")) $("qol-tpl-target").value = defaultTarget;
      renderTemplates();
      const d = $("qol-tpl-box"); if (d && !d.open) d.showModal();
    }

    // ---------- Global Drag-and-Drop Router ----------
    function wireDragDrop() {
      let depth = 0;
      const overlay = $("qol-drop-overlay");
      const getView = () => document.querySelector('#views button[aria-selected="true"]')?.dataset?.view || "chat";
      // A page that takes the drop itself stops the event, so the overlay closes on the way down.
      window.addEventListener("drop", () => { depth = 0; show(false); }, true);
      const hintFor = v => {
        if (v === "images") return "Drop PNG for metadata (Shift+drop for img2img) · JSON to import workflow";
        if (v === "3d") return "Drop 3D files or a zip to import them · one picture to turn it into 3D";
        if (v === "coding") return "Drop text or code file to open in the editor";
        if (v === "characters") return "Drop character card (.png/.json) or character pack";
        return "Drop a PDF, Office file or text to ask about it · PNG/JSON to check character card or metadata";
      };
      const show = on => {
        if (!overlay) return;
        overlay.hidden = !on;
        if (on) $("qol-drop-hint").textContent = hintFor(getView());
      };
      window.addEventListener("dragenter", e => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        depth++; show(true);
      });
      window.addEventListener("dragover", e => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
      });
      window.addEventListener("dragleave", e => {
        if (!e.relatedTarget) { depth = 0; show(false); return; }
        depth = Math.max(0, depth - 1);
        if (!depth) show(false);
      });
      window.addEventListener("dragend", () => { depth = 0; show(false); });
      window.addEventListener("drop", async e => {
        if (e.defaultPrevented) { depth = 0; show(false); return; }
        if (!e.dataTransfer?.files?.length) return;
        e.preventDefault();
        depth = 0; show(false);
        const files = [...e.dataTransfer.files];
        const view = getView();
        const f = files[0];
        const lower = (f.name || "").toLowerCase();

        if (view === "3d") { window.SLMultitasker3D?.dropped(files); return; }
        if (view === "coding") {
          for (const file of files.slice(0, 5)) {
            if (file.size > 2 * 1024 * 1024) { toast(`${file.name} is too large (>2 MB).`); continue; }
            const text = await file.text();
            window.SLMultitaskerCoding?.openDroppedFile?.(file.name, text);
          }
          toast(`Opened ${files.length === 1 ? f.name : files.length + " files"} in Coding`);
          return;
        }
        if (view === "images") {
          if (lower.endsWith(".json")) {
            try { window.SLMultitaskerComfy?.importWorkflowBundle?.(JSON.parse(await f.text())); }
            catch (err) { toast("Invalid JSON: " + err.message); }
          } else if (/\.(png|jpe?g|webp)$/i.test(lower)) {
            window.SLMultitaskerComfy?.handleDroppedImage?.(f, e.shiftKey);
          } else toast("Drop a PNG/JPG/WebP image or workflow JSON.");
          return;
        }
        if (view === "characters") {
          if (/\.(png|json)$/i.test(lower)) {
            const inp = $("c-file");
            if (inp) {
              const dt = new DataTransfer();
              files.forEach(x => dt.items.add(x));
              inp.files = dt.files;
              inp.dispatchEvent(new Event("change"));
            }
          }
          return;
        }
        if (lower.endsWith(".json")) {
          try {
            const parsed = JSON.parse(await f.text());
            if (parsed.format === "sl-multitasker-snapshot") { previewRestoreSnapshot(parsed); return; }
            if (parsed.format === "sl-multitasker-workflow") { window.SLMultitaskerComfy?.importWorkflowBundle?.(parsed); return; }
            if (parsed.format === "sl-multitasker-characters" || Array.isArray(parsed.personas)) {
              const inp = $("c-file");
              if (inp) { const dt = new DataTransfer(); dt.items.add(f); inp.files = dt.files; inp.dispatchEvent(new Event("change")); return; }
            }
          } catch {}
        }
        const isText = /\.(txt|md|js|ts|py|json|css|html|csv|log|yaml|yml)$/i;
        // A short text goes into the message. Documents, long texts and several files at once are read by the chat.
        const docs = files.filter(x => window.SLMultitasker.DOCUMENT.test(x.name) || isText.test(x.name));
        if (view === "chat" && docs.length && (docs.length > 1 || !isText.test(lower) || f.size > 40000)) { window.SLMultitasker.addToChat(docs); return; }
        if (isText.test(lower) && f.size <= 512 * 1024) {
          const text = await f.text();
          const p = $("prompt");
          if (p) {
            const block = `\n\n--- ${f.name} ---\n${text.slice(0, 40000)}\n`;
            p.value = (p.value || "") + block;
            p.dispatchEvent(new Event("input", { bubbles: true }));
            p.focus();
            toast(text.length > 40000 ? `Attached the first 40,000 characters of ${f.name}. Put it in a library to use all of it.` : `Attached ${f.name} to your message`);
          }
          return;
        }
        if (/\.(png|jpe?g|webp)$/i.test(lower)) {
          window.SLMultitaskerModels?.show?.("images");
          setTimeout(() => window.SLMultitaskerComfy?.handleDroppedImage?.(f, e.shiftKey), 80);
        }
      });
    }

    function wireUI() {
      hookTasks();
      wireDragDrop();

      $("qol-open-pal")?.addEventListener("click", openPalette);
      $("qol-open-prefs")?.addEventListener("click", openPrefs);
      $("qol-free-vram")?.addEventListener("click", freeVram);
      $("qol-tpl-open-chat")?.addEventListener("click", () => openTemplates("chat"));
      $("qol-tpl-open-img")?.addEventListener("click", () => openTemplates("images"));

      // Top HUD VRAM meter & Downloads drawer
      $("hud-vram")?.addEventListener("click", freeVram);
      $("hud-dl-btn")?.addEventListener("click", () => toggleDownloadsDrawer());
      $("qol-dl-close")?.addEventListener("click", () => toggleDownloadsDrawer(false));
      $("qol-dl-retry-all")?.addEventListener("click", async () => {
        await window.SLMultitaskerModels?.retryFailedDownloads?.().catch(() => {});
        renderDownloadsDrawer();
      });
      $("qol-dl-clear")?.addEventListener("click", async () => {
        const clearedIds = dlJobs.filter(j => (j.state === "done" || j.state === "cancelled") && !dlDismissed.has(j.id)).map(j => j.id);
        if (!clearedIds.length) return;
        clearedIds.forEach(id => dlDismissed.add(id));
        saveDlDismissed();
        renderDownloadsDrawer();
        pushUndo({
          label: `Cleared ${clearedIds.length} finished transfer${clearedIds.length === 1 ? "" : "s"}`,
          onUndo: () => {
            clearedIds.forEach(id => dlDismissed.delete(id));
            saveDlDismissed();
            renderDownloadsDrawer();
          },
          onCommit: () => {
            window.SLMultitaskerModels?.helper?.("/downloads/clear", { includeFailed: false }).then(() => {
              window.SLMultitaskerModels?.pollDownloads?.();
            }).catch(() => {});
          },
        });
      });
      $("qol-dl-list")?.addEventListener("click", async e => {
        const retryBtn = e.target.closest?.("[data-dl-retry]");
        if (retryBtn) {
          retryBtn.disabled = true;
          try { await window.SLMultitaskerModels?.retryDownload?.(retryBtn.dataset.dlRetry); }
          catch (err) { toast(err.message || "Could not retry download"); }
          renderDownloadsDrawer();
          return;
        }
        const dismissBtn = e.target.closest?.("[data-dl-dismiss]");
        if (dismissBtn) {
          await window.SLMultitaskerModels?.dismissDownloadJob?.(dismissBtn.dataset.dlDismiss);
          renderDownloadsDrawer();
          return;
        }
        const cancelBtn = e.target.closest?.("[data-dl-cancel]");
        if (cancelBtn) {
          await window.SLMultitaskerModels?.helper?.("/cancel", { id: cancelBtn.dataset.dlCancel }).catch(() => {});
          window.SLMultitaskerModels?.pollDownloads?.();
          return;
        }
        const authBtn = e.target.closest?.("[data-dl-auth]");
        if (authBtn) {
          const openAdv = authBtn.dataset.dlAuthAdv === "1";
          toggleDownloadsDrawer(false);
          if (window.SLMultitaskerSources?.openAuth) window.SLMultitaskerSources.openAuth(authBtn.dataset.dlAuth, { openAdvanced: openAdv });
          else window.SLMultitaskerSources?.openConfig?.(authBtn.dataset.dlAuth);
        }
      });
      window.addEventListener("sl-downloads-update", e => {
        dlJobs = Array.isArray(e.detail) ? e.detail : [];
        renderDownloadsDrawer();
      });
      window.addEventListener("sl-helper-status", e => {
        if (e.detail?.ok) {
          if (e.detail.stats) { lastStats = e.detail.stats; updateVramHud(e.detail.stats); }
          updateOfflineBanner(true);
        } else {
          updateOfflineBanner(false);
        }
      });
      document.addEventListener("pointerdown", e => {
        const d = $("qol-dl-drawer");
        if (d && !d.hidden && !d.contains(e.target) && !e.target.closest?.("#hud-dl-btn")) {
          toggleDownloadsDrawer(false);
        }
        const cm = $("qol-ctx-menu");
        if (cm && !cm.hidden && !cm.contains(e.target)) {
          closeContextMenu();
        }
      });

      // Undo toast stack interactions
      $("qol-undo-stack")?.addEventListener("click", e => {
        const runBtn = e.target.closest?.("[data-undo-run]");
        if (runBtn) { triggerUndo(Number(runBtn.dataset.undoRun)); return; }
        const xBtn = e.target.closest?.("[data-undo-dismiss]");
        if (xBtn) removeUndo(Number(xBtn.dataset.undoDismiss), true);
      });

      // Context menu interactions
      $("qol-ctx-menu")?.addEventListener("click", e => {
        const btn = e.target.closest?.("[data-ctx-idx]");
        if (!btn) return;
        const runnable = ctxItems.filter(it => !it.sep);
        const item = runnable[Number(btn.dataset.ctxIdx)];
        closeContextMenu();
        try { item?.run?.(); } catch (err) { toast(err.message); }
      });
      window.addEventListener("scroll", closeContextMenu, true);
      window.addEventListener("resize", closeContextMenu);

      // Reconnect banner
      $("qol-offline-retry")?.addEventListener("click", async () => {
        toast("Checking local helper…");
        await pollHudStats();
        window.SLMultitaskerModels?.loadInfo?.();
      });

      // Snapshot backup / restore
      $("qol-snap-export")?.addEventListener("click", exportSnapshot);
      $("qol-snap-import")?.addEventListener("click", openRestoreFilePicker);
      $("qol-snap-file")?.addEventListener("change", async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        try { previewRestoreSnapshot(JSON.parse(await f.text())); }
        catch { toast("Could not read JSON snapshot file."); }
      });
      $("qol-restore-cancel")?.addEventListener("click", () => { pendingSnapshot = null; $("qol-restore-box")?.close(); });
      $("qol-restore-apply")?.addEventListener("click", applyPendingSnapshot);

      // Palette interactions
      $("qol-pal-input")?.addEventListener("input", () => { palIdx = 0; renderPalette(); });
      $("qol-pal-input")?.addEventListener("keydown", e => {
        if (e.key === "ArrowDown") { e.preventDefault(); palIdx = (palIdx + 1) % Math.max(1, palResults.length); renderPalette(); }
        else if (e.key === "ArrowUp") { e.preventDefault(); palIdx = (palIdx - 1 + Math.max(1, palResults.length)) % Math.max(1, palResults.length); renderPalette(); }
        else if (e.key === "Enter") { e.preventDefault(); runPaletteIdx(palIdx); }
      });
      $("qol-pal-list")?.addEventListener("click", e => {
        const b = e.target.closest("[data-pi]");
        if (b) runPaletteIdx(Number(b.dataset.pi));
      });
      $("qol-pal-box")?.addEventListener("click", e => { if (e.target.id === "qol-pal-box") e.target.close(); });

      // Preferences interactions
      $("qol-prefs-close")?.addEventListener("click", () => $("qol-prefs-box")?.close());
      $("qol-prefs-vram")?.addEventListener("click", freeVram);
      $("qol-test-sound")?.addEventListener("click", () => { playChime(false); toast("Played completion chime"); });
      $("qol-style-grid")?.addEventListener("click", e => {
        const b = e.target.closest("[data-qol-style]");
        if (b) setStyle(b.dataset.qolStyle);
      });
      document.querySelectorAll("[data-qol-st-filter]").forEach(b => b.addEventListener("click", () => {
        styleToneFilter = b.dataset.qolStFilter || "all";
        renderStyleGrid();
      }));
      document.querySelectorAll("[data-qol-accent]").forEach(b => b.addEventListener("click", () => {
        prefs.accent = b.dataset.qolAccent;
        prefs.accentOverride = prefs.style !== "studio";
        savePrefs(); applyPrefs(false); syncPrefsUI();
      }));
      $("qol-accent-reset")?.addEventListener("click", () => {
        prefs.accentOverride = false;
        savePrefs(); applyPrefs(false); syncPrefsUI();
      });
      document.querySelectorAll("[data-qol-density]").forEach(b => b.addEventListener("click", () => {
        prefs.density = b.dataset.qolDensity; savePrefs(); applyPrefs(false); syncPrefsUI();
      }));
      document.querySelectorAll("[data-qol-handoff]").forEach(b => b.addEventListener("click", () => {
        prefs.vramHandoff = b.dataset.qolHandoff; savePrefs(); syncPrefsUI();
        toast(`VRAM handoff: ${prefs.vramHandoff}`);
      }));
      $("qol-notify-desk")?.addEventListener("change", async e => {
        if (e.target.checked && "Notification" in window && Notification.permission === "default") {
          try { await Notification.requestPermission(); } catch {}
        }
        prefs.notifyDesktop = e.target.checked && ("Notification" in window ? Notification.permission === "granted" : false);
        e.target.checked = prefs.notifyDesktop;
        savePrefs();
      });
      $("qol-notify-sound")?.addEventListener("change", e => { prefs.notifySound = e.target.checked; savePrefs(); if (prefs.notifySound) playChime(false); });
      $("qol-idle-min")?.addEventListener("change", e => { prefs.idleUnloadMin = Number(e.target.value) || 0; savePrefs(); syncIdleCountdown(); });
      $("qol-keys-close")?.addEventListener("click", () => { capturingActionId = ""; pendingConflict = null; $("qol-keys-box")?.close(); });
      $("qol-keys-reset-all")?.addEventListener("click", () => {
        prefs.keymap = { ...DEFAULT_KEYMAP };
        savePrefs();
        capturingActionId = "";
        pendingConflict = null;
        renderKeymapTable();
        toast("Keyboard shortcuts reset to defaults");
      });
      $("qol-key-grid")?.addEventListener("click", e => {
        const remapBtn = e.target.closest?.("[data-km-remap]");
        if (remapBtn) {
          const id = remapBtn.dataset.kmRemap;
          capturingActionId = capturingActionId === id ? "" : id;
          pendingConflict = null;
          renderKeymapTable();
          return;
        }
        const resetBtn = e.target.closest?.("[data-km-reset]");
        if (resetBtn) {
          const id = resetBtn.dataset.kmReset;
          prefs.keymap = { ...normalizeKeymap(prefs.keymap), [id]: DEFAULT_KEYMAP[id] };
          savePrefs();
          pendingConflict = null;
          renderKeymapTable();
          toast("Shortcut reset");
        }
      });
      $("qol-km-conflict")?.addEventListener("click", e => {
        if (e.target.id === "qol-km-swap" && pendingConflict) {
          const km = normalizeKeymap(prefs.keymap);
          const prev = km[pendingConflict.actionId];
          km[pendingConflict.actionId] = pendingConflict.chord;
          km[pendingConflict.conflictId] = prev;
          prefs.keymap = km;
          savePrefs();
          pendingConflict = null;
          renderKeymapTable();
          toast("Shortcuts swapped");
        } else if (e.target.id === "qol-km-dismiss") {
          pendingConflict = null;
          renderKeymapTable();
        }
      });
      // Arena interactions
      $("qol-arena-close")?.addEventListener("click", () => { arenaAbort?.abort(); $("qol-arena-box")?.close(); });
      $("qol-arena-run")?.addEventListener("click", runArena);
      $("qol-arena-stop")?.addEventListener("click", () => arenaAbort?.abort());
      $("qol-arena-use-a")?.addEventListener("click", () => promoteArenaWinner("a"));
      $("qol-arena-use-b")?.addEventListener("click", () => promoteArenaWinner("b"));
      $("qol-arena-open-chat")?.addEventListener("click", openArena);

      // Templates interactions
      $("qol-tpl-close")?.addEventListener("click", () => $("qol-tpl-box")?.close());
      $("qol-tpl-q")?.addEventListener("input", renderTemplates);
      $("qol-tpl-form")?.addEventListener("submit", e => {
        e.preventDefault();
        const title = $("qol-tpl-title").value.trim();
        const target = $("qol-tpl-target").value;
        const text = $("qol-tpl-text").value.trim();
        const negative = $("qol-tpl-neg").value.trim();
        if (!title || !text) { toast("Enter a title and prompt text."); return; }
        templates = upsertTemplate(templates, { title, target, text, negative });
        saveTemplates();
        $("qol-tpl-title").value = ""; $("qol-tpl-text").value = ""; $("qol-tpl-neg").value = "";
        renderTemplates();
        toast("Template saved");
      });
      $("qol-tpl-list")?.addEventListener("click", e => {
        const useId = e.target.dataset?.tplUse;
        const delId = e.target.dataset?.tplDel;
        if (useId) {
          const tpl = templates.find(t => t.id === useId);
          $("qol-tpl-box")?.close();
          applyTemplate(tpl);
        } else if (delId) {
          const idx = templates.findIndex(t => t.id === delId);
          const removed = idx >= 0 ? templates[idx] : null;
          if (!removed) return;
          templates = templates.filter(t => t.id !== delId);
          saveTemplates();
          renderTemplates();
          pushUndo({
            label: `Deleted template "${removed.title}"`,
            onUndo: () => {
              templates.splice(Math.min(idx, templates.length), 0, removed);
              saveTemplates();
              renderTemplates();
            },
          });
        }
      });

      // Global shortcuts (dynamic custom keymap + capture mode)
      window.addEventListener("keydown", e => {
        if (capturingActionId && $("qol-keys-box")?.open) {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); capturingActionId = ""; renderKeymapTable(); return; }
          const chord = normalizeChord(e);
          if (!chord) return;
          e.preventDefault();
          e.stopPropagation();
          const km = normalizeKeymap(prefs.keymap);
          const conflictId = detectKeymapConflict(km, capturingActionId, chord);
          if (conflictId) {
            pendingConflict = { actionId: capturingActionId, conflictId, chord };
            capturingActionId = "";
            renderKeymapTable();
            return;
          }
          km[capturingActionId] = chord;
          prefs.keymap = km;
          savePrefs();
          capturingActionId = "";
          pendingConflict = null;
          renderKeymapTable();
          toast(`Bound to ${chord}`);
          return;
        }
        const cm = $("qol-ctx-menu");
        if (cm && !cm.hidden) {
          if (e.key === "Escape") { e.preventDefault(); closeContextMenu(); return; }
          if (e.key === "ArrowDown") { e.preventDefault(); highlightCtxItem(ctxIdx + 1); return; }
          if (e.key === "ArrowUp") { e.preventDefault(); highlightCtxItem(ctxIdx - 1); return; }
        }
        const tag = (e.target?.tagName || "").toLowerCase();
        const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;
        if (e.key === "Escape" && $("qol-dl-drawer") && !$("qol-dl-drawer").hidden) {
          toggleDownloadsDrawer(false);
          return;
        }
        const chord = normalizeChord(e);
        if (!chord) return;
        const km = normalizeKeymap(prefs.keymap);
        const match = id => {
          const meta = KEYMAP_META.find(m => m.id === id);
          if (!meta) return false;
          if (typing && !meta.allowInInput) return false;
          return chord === normalizeChord(km[id] || meta.defaultKey);
        };
        if (match("palette")) {
          e.preventDefault();
          openPalette();
        } else if (match("quickOpen")) {
          e.preventDefault();
          window.SLMultitaskerModels?.show?.("coding");
          setTimeout(() => window.SLMultitaskerCoding?.openQuickOpen?.(), 60);
        } else if (match("undo") && !typing && undoStack.length) {
          e.preventDefault();
          triggerUndo();
        } else if (match("codeSearch")) {
          e.preventDefault();
          window.SLMultitaskerModels?.show?.("coding");
          setTimeout(() => window.SLMultitaskerCoding?.openSearch?.(), 80);
        } else if (match("templates")) {
          e.preventDefault();
          openTemplates();
        } else if (match("arena")) {
          e.preventDefault();
          openArena();
        } else if (match("xyPlot")) {
          e.preventDefault();
          window.SLMultitaskerModels?.show?.("images");
          setTimeout(() => window.SLMultitaskerComfy?.openXYPlot?.(), 80);
        } else if (match("shortcuts")) {
          e.preventDefault();
          openShortcuts();
        }
      });

      // Start lightweight HUD polling after initial settle
      renderDownloadsDrawer();
      setTimeout(pollHudStats, 1200);
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
    else wireUI();

    return {
      PREFS_KEY, TPL_KEY, ACCENTS, HANDOFF_MODES, STYLES, STYLE_IDS, DEFAULT_PREFS, DEFAULT_TEMPLATES,
      KEYMAP_META, DEFAULT_KEYMAP, XY_AXES,
      normalizePrefs, rankCommands, validateTemplate, upsertTemplate,
      buildWorkflowBundle, validateWorkflowBundle,
      buildCharacterPack, validateCharacterPack,
      buildWorkspaceSnapshot, validateWorkspaceSnapshot,
      filterGallery, buildPromptEnhanceMessages, sanitizeAuthError,
      togglePromptTrigger, hasPromptTrigger, diffGenerationParams, findChatSearchMatch,
      normalizeChord, normalizeKeymap, detectKeymapConflict, parseXYAxisValues, expandXYGrid,
      buildShutdownSummary, formatShutdownOutcome,
      logoSvg, emptyStateSvg,
      openPalette, openPrefs, openShortcuts, openTemplates, openArena,
      freeVram, playChime, setStyle,
      pushUndo, triggerUndo,
      openContextMenu, closeContextMenu,
      toggleDownloadsDrawer,
      guardVram, guardVramAsync,
      exportSnapshot, openRestoreFilePicker,
      getLastStats: () => lastStats,
      getPrefs: () => ({ ...prefs }),
    };
  }

  return {
    PREFS_KEY, TPL_KEY, ACCENTS, HANDOFF_MODES, STYLES, STYLE_IDS, DEFAULT_PREFS, DEFAULT_TEMPLATES,
    KEYMAP_META, DEFAULT_KEYMAP, XY_AXES,
    normalizePrefs, rankCommands, validateTemplate, upsertTemplate,
    buildWorkflowBundle, validateWorkflowBundle,
    buildCharacterPack, validateCharacterPack,
    buildWorkspaceSnapshot, validateWorkspaceSnapshot,
    filterGallery, buildPromptEnhanceMessages, sanitizeAuthError,
    togglePromptTrigger, hasPromptTrigger, diffGenerationParams, findChatSearchMatch,
    normalizeChord, normalizeKeymap, detectKeymapConflict, parseXYAxisValues, expandXYGrid,
    buildShutdownSummary, formatShutdownOutcome,
    logoSvg, emptyStateSvg,
  };
});
