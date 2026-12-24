// SL Multitasker: QoL hub (command palette, accent themes, density, notifications, chime, idle VRAM, prompt templates, drag-and-drop, workflow/character pack validation).
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerQoL = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PREFS_KEY = "sl_multitasker_prefs_v1";
  const TPL_KEY = "sl_multitasker_templates_v1";
  const ACCENTS = ["mint", "sky", "amber", "violet"];
  const STYLES = Object.freeze([
    { id: "studio", name: "Default Studio", inspo: "Clean dark glass", tone: "dark", keywords: "default classic modern slate glass", swatches: { bg: "#0b0d10", panel: "#141820", line: "#2a313d", accent: "#2ee59d", r: "3px", bw: "1px", sh: "none" } },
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
  const DEFAULT_PREFS = Object.freeze({
    style: "studio",
    accent: "mint",
    accentOverride: false,
    density: "comfortable",
    notifyDesktop: false,
    notifySound: false,
    idleUnloadMin: 0,
  });

  const DEFAULT_TEMPLATES = Object.freeze([
    { id: "tpl_code_review", title: "Strict code review", target: "coding", text: "Review the active code for bugs, security risks, edge cases, and simpler structure. Return minimal unified diffs where helpful." },
    { id: "tpl_summarize", title: "Executive summary", target: "chat", text: "Summarize the key points concisely in 5 bullets, highlighting decisions, risks, and next actions." },
    { id: "tpl_anime_portrait", title: "Anime portrait (Danbooru)", target: "images", text: "1girl, solo, portrait, upper body, soft natural lighting, detailed eyes, clean lineart, depth of field", negative: "lowres, bad anatomy, bad hands, text, watermark, blurry" },
    { id: "tpl_photo_cinematic", title: "Cinematic photo (natural text)", target: "images", text: "A candid cinematic photograph taken on a 35mm lens during golden hour, soft natural shadows, shallow depth of field, authentic textures, calm atmosphere.", negative: "" },
  ]);

  function normalizePrefs(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const style = STYLE_IDS.includes(src.style) ? src.style : "studio";
    const accent = ACCENTS.includes(src.accent) ? src.accent : "mint";
    const density = src.density === "compact" ? "compact" : "comfortable";
    const idleRaw = Number(src.idleUnloadMin);
    const idleUnloadMin = [0, 5, 15, 30, 60].includes(idleRaw) ? idleRaw : 0;
    return {
      style,
      accent,
      accentOverride: Boolean(src.accentOverride),
      density,
      notifyDesktop: Boolean(src.notifyDesktop),
      notifySound: Boolean(src.notifySound),
      idleUnloadMin,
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

  function filterGallery(items, opts = {}) {
    const src = Array.isArray(items) ? items : [];
    const q = String(opts.query || "").trim().toLowerCase();
    const favOnly = Boolean(opts.favoritesOnly);
    const family = String(opts.family || "all").toLowerCase();
    const orient = String(opts.orientation || "all").toLowerCase();
    const sort = String(opts.sort || "newest").toLowerCase();

    const out = src.map((item, idx) => ({ item, idx })).filter(({ item }) => {
      if (!item) return false;
      if (favOnly && !item.favorite) return false;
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
        content: `You refine image generation prompts for ${label}. ${hint}${quality} Keep the user's core subject and intent strictly unchanged. Reply ONLY with the enhanced prompt text — no quotes, no preamble, no explanations, no negative prompt.`,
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

  // ---------- Browser runtime ----------
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const toast = msg => window.SLMultitasker?.toast?.(msg);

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

    // Wrap SLMultitaskerTasks.set to fire optional desktop alert + chime on off-tab completion/failure.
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
          const names = { chat: "Chat", images: "Images", coding: "Coding", models: "Models" };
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

    // Apply a saved prompt template directly into its target tab.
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
        { title: "Go to Images", subtitle: "ComfyUI Studio & Node Graph", category: "Navigate", keywords: "tab comfy art generate", run: go("images") },
        { title: "Go to Coding", subtitle: "Editor, Git, terminal & preview", category: "Navigate", keywords: "tab code ide", run: go("coding") },
        { title: "Go to Models", subtitle: "Local LLMs, HF, Civitai, GitHub", category: "Navigate", keywords: "tab download gguf lora", run: go("models") },
        { title: "Go to PC usage", subtitle: "Live CPU, GPU, VRAM & sparklines", category: "Navigate", keywords: "tab stats monitor", run: go("usage") },
        { title: "New chat", subtitle: "Start a fresh conversation", category: "Action", keywords: "reset clear", run: () => { $("new-chat")?.click(); } },
        { title: "Free VRAM now", subtitle: "Unload LLM & clear ComfyUI cache", category: "Action", keywords: "memory gpu unload clear", run: freeVram },
        { title: "Compare images (A/B)", subtitle: "Side-by-side wipe slider", category: "Images", keywords: "diff before after slider", run: () => { go("images")(); setTimeout(() => window.SLMultitaskerComfy?.openCompare?.(), 80); } },
        { title: "Export ComfyUI workflow bundle", subtitle: "Download settings, graph & presets JSON", category: "Images", keywords: "backup save json", run: () => { window.SLMultitaskerComfy?.exportWorkflowBundle?.(); } },
        { title: "Export character pack", subtitle: "Save characters & libraries JSON", category: "Characters", keywords: "backup share", run: () => { $("c-backup")?.click(); } },
        { title: "Search in coding files", subtitle: "Jump to text across workspace", category: "Coding", keywords: "grep find ctrl+shift+f", run: () => { go("coding")(); setTimeout(() => window.SLMultitaskerCoding?.openSearch?.(), 80); } },
        { title: "Open Preferences", subtitle: "Themes, density, sound, idle VRAM", category: "Settings", keywords: "theme accent dark compact notify", run: () => openPrefs() },
        { title: "Prompt templates", subtitle: "Saved reusable prompts across tabs", category: "Action", keywords: "snippets saved preset", run: () => openTemplates() },
        { title: "Keyboard shortcuts", subtitle: "View all quick keys", category: "Help", keywords: "hotkeys keys ?", run: () => openShortcuts() },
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
      // Coding project scripts
      const scripts = window.SLMultitaskerCoding?.getScripts?.() || [];
      for (const name of scripts.slice(0, 8)) {
        items.push({ title: `Run script: ${name}`, subtitle: "Coding confirm-first terminal", category: "Coding", keywords: "npm test build lint", run: () => { go("coding")(); setTimeout(() => window.SLMultitaskerCoding?.runScript?.(name), 80); } });
      }
      // Prompt templates
      for (const tpl of templates) {
        items.push({ title: tpl.title, subtitle: `${tpl.target} · ${tpl.text.slice(0, 56)}`, category: "Template", keywords: "prompt snippet", run: () => applyTemplate(tpl) });
      }
      // Characters
      const chars = window.SLMultitasker?.list?.() || [];
      for (const c of chars.slice(0, 20)) {
        items.push({ title: c.name, subtitle: c.tagline || c.category || "Character", category: "Character", keywords: "persona chat", run: () => { window.SLMultitaskerModels?.show?.("characters"); window.SLMultitasker?.edit?.(c.id); } });
      }
      // Recent image prompts (cross-tab history search)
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
      const resetBtn = $("qol-accent-reset");
      if (resetBtn) resetBtn.hidden = !(prefs.style !== "studio" && prefs.accentOverride);
      if ($("qol-notify-desk")) $("qol-notify-desk").checked = prefs.notifyDesktop;
      if ($("qol-notify-sound")) $("qol-notify-sound").checked = prefs.notifySound;
      if ($("qol-idle-min")) $("qol-idle-min").value = String(prefs.idleUnloadMin);
    }
    function openPrefs() { syncPrefsUI(); const d = $("qol-prefs-box"); if (d && !d.open) d.showModal(); }
    function openShortcuts() { const d = $("qol-keys-box"); if (d && !d.open) d.showModal(); }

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
      const hintFor = v => {
        if (v === "images") return "Drop PNG for metadata (Shift+drop for img2img) · JSON to import workflow";
        if (v === "coding") return "Drop text or code file to open in the editor";
        if (v === "characters") return "Drop character card (.png/.json) or character pack";
        return "Drop text/code to attach to prompt · PNG/JSON to check character card or metadata";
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
        // Default: Chat
        if (lower.endsWith(".json") || (lower.endsWith(".png") && !e.shiftKey)) {
          try {
            if (lower.endsWith(".json")) {
              const parsed = JSON.parse(await f.text());
              if (parsed.format === "sl-multitasker-workflow" || parsed.format === "sl-multitasker-characters" || Array.isArray(parsed.personas)) {
                if (parsed.format === "sl-multitasker-workflow") { window.SLMultitaskerComfy?.importWorkflowBundle?.(parsed); return; }
                const inp = $("c-file");
                if (inp) { const dt = new DataTransfer(); dt.items.add(f); inp.files = dt.files; inp.dispatchEvent(new Event("change")); return; }
              }
            }
          } catch {}
        }
        if (/\.(txt|md|js|ts|py|json|css|html|csv|log|yaml|yml)$/i.test(lower) && f.size <= 512 * 1024) {
          const text = await f.text();
          const p = $("prompt");
          if (p) {
            const block = `\n\n--- ${f.name} ---\n${text.slice(0, 12000)}\n`;
            p.value = (p.value || "") + block;
            p.dispatchEvent(new Event("input", { bubbles: true }));
            p.focus();
            toast(`Attached ${f.name} to prompt`);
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
      $("qol-notify-desk")?.addEventListener("change", async e => {
        if (e.target.checked && "Notification" in window && Notification.permission === "default") {
          try { await Notification.requestPermission(); } catch {}
        }
        prefs.notifyDesktop = e.target.checked && ("Notification" in window ? Notification.permission === "granted" : false);
        e.target.checked = prefs.notifyDesktop;
        savePrefs();
      });
      $("qol-notify-sound")?.addEventListener("change", e => { prefs.notifySound = e.target.checked; savePrefs(); if (prefs.notifySound) playChime(false); });
      $("qol-idle-min")?.addEventListener("change", e => { prefs.idleUnloadMin = Number(e.target.value) || 0; savePrefs(); });
      $("qol-keys-close")?.addEventListener("click", () => $("qol-keys-box")?.close());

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
          templates = templates.filter(t => t.id !== delId);
          saveTemplates();
          renderTemplates();
        }
      });

      // Global shortcuts
      window.addEventListener("keydown", e => {
        const tag = (e.target?.tagName || "").toLowerCase();
        const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          openPalette();
        } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
          e.preventDefault();
          window.SLMultitaskerModels?.show?.("coding");
          setTimeout(() => window.SLMultitaskerCoding?.openSearch?.(), 80);
        } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "t") {
          e.preventDefault();
          openTemplates();
        } else if (e.key === "?" && !typing && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          openShortcuts();
        }
      });
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
    else wireUI();

    return {
      PREFS_KEY, TPL_KEY, ACCENTS, STYLES, STYLE_IDS, DEFAULT_PREFS, DEFAULT_TEMPLATES,
      normalizePrefs, rankCommands, validateTemplate, upsertTemplate,
      buildWorkflowBundle, validateWorkflowBundle,
      buildCharacterPack, validateCharacterPack,
      filterGallery, buildPromptEnhanceMessages,
      logoSvg, emptyStateSvg,
      openPalette, openPrefs, openShortcuts, openTemplates, freeVram, playChime, setStyle,
      getPrefs: () => ({ ...prefs }),
    };
  }

  return {
    PREFS_KEY, TPL_KEY, ACCENTS, STYLES, STYLE_IDS, DEFAULT_PREFS, DEFAULT_TEMPLATES,
    normalizePrefs, rankCommands, validateTemplate, upsertTemplate,
    buildWorkflowBundle, validateWorkflowBundle,
    buildCharacterPack, validateCharacterPack,
    filterGallery, buildPromptEnhanceMessages,
    logoSvg, emptyStateSvg,
  };
});
