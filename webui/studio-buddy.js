// SL Multitasker: Tabby, the cat at the bottom of the sidebar. Gives tips on what the person is doing right now.
// It can be turned off in its own bubble, in Prefs and from the command palette. The tour (studio-guide.js) uses it as host.
//
// To add a tip, add an entry to TIPS:
//   id      short and unique
//   view    the tab it belongs to; leave out for any tab. Clicking Tabby goes through the tips of the open tab.
//   on      moments that show it by itself: "start", "view:images", "focus:cm-prompt" (the id of a field), "reply", "image", "download", "context"
//   when    facts => true if it is useful now (see facts() below)
//   text    the tip, or facts => the tip
//   act     optional button: { label, run }
//   again   true for tips that may come back. Others show by themselves only once.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerBuddy = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const KEY = "sl_multitasker_buddy_v1";
  const GB = 2 ** 30;
  const goTo = view => () => root.SLMultitaskerModels?.show(view);

  // What this PC can run, in words. `limit` comes from fitLimit in studio-models.js, the same sums as the fit tags.
  function pcLine(f) {
    if (!f.hw || !f.limit) return "";
    const size = f.limit.gb >= 10 ? Math.round(f.limit.gb) : Math.floor(f.limit.gb * 10) / 10;
    if (f.limit.on === "gpu") return `Your ${Math.round(f.hw.vram / GB)} GB graphics card runs model files up to about ${size} GB at full speed. Larger ones are slower.`;
    if (f.limit.unused) return "The app isn't using your graphics card yet, so replies are slow. Running the installer again can fix that.";
    if (size < 1) return "This PC has little free memory for models, so choose the smallest ones.";
    return `Models run on this PC's processor. Files up to about ${size} GB fit in its memory, and smaller ones answer faster.`;
  }

  const TIPS = [
    { id: "hello", on: ["start"], when: () => false, text: "Hi, I'm Tabby. I give tips on what you're doing. Click me for another one." }, // shown by greet()
    // Chat
    { id: "no-model", view: "chat", on: ["start", "view:chat", "focus:prompt"], again: true, when: f => f.known && !f.models, text: "You don't have a model yet, so nobody can answer. Get one in Models first.", act: { label: "Open Models", run: goTo("models") } },
    { id: "load-model", view: "chat", on: ["focus:prompt"], again: true, when: f => f.models > 0 && f.router && !f.active && !f.loading, text: "No model is loaded yet. Pick one at the top, then send your message." },
    { id: "loading", view: "chat", on: ["focus:prompt"], again: true, when: f => f.loading, text: "Your model is still loading. You can already write your message." },
    { id: "context-full", view: "chat", on: ["context"], again: true, when: f => f.context >= 80, text: f => `This chat fills ${f.context}% of what the model can see. Click Context at the top to make room, or start a new chat.` },
    { id: "slow-reply", view: "chat", on: ["reply"], when: f => f.speed > 0 && f.speed < 6, text: f => `That reply ran at ${f.speed.toFixed(1)} tokens per second. A smaller model answers faster. ${pcLine(f)}`.trim(), act: { label: "Open Models", run: goTo("models") } },
    { id: "try-again", view: "chat", on: ["reply"], when: () => true, text: "Not quite right? Try again writes another version and keeps the first, so you can switch between them." },
    { id: "pick-model", view: "chat", on: ["focus:model-select"], when: f => f.models > 1 && Boolean(pcLine(f)), text: pcLine },
    { id: "creativity", view: "chat", on: ["focus:temp"], when: () => true, text: "Low creativity suits facts and code. High creativity suits stories and ideas." },
    { id: "arena", view: "chat", when: () => true, text: "Can't decide between two models or characters? Click + and Compare in Arena to ask both the same question, side by side." },
    { id: "voice", view: "chat", when: () => true, text: "Hands full? Click the microphone next to Send and talk with your model, or pick Pocket TTS / Chatterbox Turbo to clone a short .wav voice sample." },
    { id: "kv-cache", view: "chat", when: () => true, text: "Need longer chats without overflowing VRAM? Click Context and pick FP8 or q8_0 KV cache precision for the next server start." },
    { id: "web", view: "chat", when: () => true, text: "Need something recent? Click Web under the message box, and your model can search the web while it answers." },
    { id: "documents", view: "chat", when: () => true, text: "Drop a PDF or image on the chat and ask about it. Scans and photos read via OCR automatically." },
    { id: "memory", view: "characters", when: () => true, text: "Memory lists what your models know about you. Change or delete anything there, or turn it off." },
    // Characters and libraries
    { id: "characters", view: "characters", on: ["view:characters"], when: () => true, text: "Click a character to start a chat. Import also reads SillyTavern cards." },
    { id: "about-you", view: "characters", when: () => true, text: "Fill in About you once, and your characters know your name and a little about you." },
    { id: "libraries", view: "libraries", on: ["view:libraries"], when: () => true, text: "A library can belong to one character, or be read in every chat. PDF, scans, images, Office, text and code files work." },
    // Images
    { id: "no-comfy", view: "images", on: ["view:images"], again: true, when: f => f.comfy === false, text: "I can't find ComfyUI, which draws the images. If it's on this PC, click Rescan PC at the top." },
    { id: "unsaved-many", view: "images", on: ["view:images", "image"], again: true, when: f => f.unsaved >= 8, text: f => `You have ${f.unsaved} unsaved images. ComfyUI deletes them when it restarts, so save the ones you like.` },
    { id: "unsaved", view: "images", on: ["image"], when: f => f.unsaved > 0, text: "New images are temporary. Click Save on the ones you like, because ComfyUI deletes the rest when it restarts." },
    { id: "share-memory", view: "images", on: ["view:images"], when: f => Boolean(f.active) && f.comfy === true && f.hw?.vram > 0 && f.hw.vram <= 12.5 * GB, text: "Your chat model is still in memory. Tick Unload LLM above Generate to give the images more room." },
    { id: "enhance", view: "images", on: ["focus:cm-prompt"], when: f => Boolean(f.active), text: "Short on words? Enhance prompt turns a short idea into a full description with your chat model." },
    { id: "prompt-order", view: "images", on: ["focus:cm-prompt"], when: f => !f.active, text: "Start with who or what is in the picture, then the place, the light and the style." },
    { id: "negative-turbo", view: "images", on: ["focus:cm-negative"], again: true, when: f => f.engine === "turbo", text: "Turbo ignores the negative prompt. Choose Fast under Engine if you need it." },
    { id: "engine", view: "images", on: ["focus:cm-engine"], when: () => true, text: "Turbo makes 4K images from SDXL-type models in the least time. Fast suits everyday use. Classic does the rest, such as ControlNet, FLUX.2 Klein, Z-Image and Qwen-Image." },
    { id: "music-mode", view: "images", on: ["focus:cm-mode"], when: () => true, text: "Switch Mode to Music with an ACE-Step 1.5 checkpoint to generate full songs with lyrics locally." },
    { id: "comfy-mirror", view: "images", on: ["focus:cm-mirror-toggle"], when: () => true, text: "Want to inspect or tweak the raw nodes? Click ComfyUI Mirror (or press G) for a live two-way LiteGraph canvas synced with your Studio, Animate, or Music settings." },
    { id: "seed", view: "images", on: ["focus:cm-seed"], when: () => true, text: "The same seed with the same settings gives the same image. Leave it empty for a new one each time." },
    { id: "steps", view: "images", on: ["focus:cm-steps", "focus:cm-cfg"], when: () => true, text: "Not sure about these numbers? Tips and settings for this model has recommended ones." },
    { id: "drop-png", view: "images", when: () => true, text: "Drop a ComfyUI image here to load its settings. Hold Shift to use it as the starting image instead." },
    // 3D
    { id: "3d-start", view: "3d", on: ["view:3d"], when: () => true, text: "Drop a 3D file here to open it. Find has free models if you want something to play with." },
    { id: "3d-picture", view: "3d", when: f => f.comfy === true, text: "For a 3D model from a picture, use one clear subject that isn't cut off at the edges." },
    { id: "3d-text", view: "3d", on: ["focus:t3-text"], when: () => true, text: "Name one thing, its colors and what it's made of. Not happy with the picture? Press Stop, change the words and try again." },
    { id: "3d-model", view: "3d", on: ["focus:t3-model"], when: () => true, text: "Try the same picture with another 3D model if the first one gets it wrong. Each one is a separate download." },
    { id: "3d-print", view: "3d", when: () => true, text: "Want to print it? Export has STL, and you choose the size in millimetres." },
    // Coding
    { id: "open-folder", view: "coding", on: ["view:coding"], when: f => !f.project, text: "Click Open Folder and choose a project to see its files here." },
    { id: "code-ai", view: "coding", on: ["focus:cd-ai-input"], when: () => true, text: "Say what to change. The Pi agent finds the files itself, and asks you before it saves a file or runs a command." },
    { id: "code-mcp", view: "coding", when: f => Boolean(f.project), text: "Click MCP above the Coding chat to connect local tools like docling-mcp or context7 for Pi." },
    { id: "agent", view: "coding", when: f => Boolean(f.project), text: "Commit to Git before you give the agent a big job. Then you can take back anything it changed." },
    { id: "terminal", view: "coding", on: ["focus:cd-term-cmd"], when: () => true, text: "Commands start in your project folder with your normal Windows permissions. Each one asks before it runs." },
    { id: "quick-open", view: "coding", on: ["view:coding"], when: f => Boolean(f.project), text: "Quick Open jumps to any file by name. Type # to jump to a function instead." },
    // Models
    { id: "pc-fit", view: "models", on: ["view:models"], when: f => Boolean(pcLine(f)), text: pcLine },
    { id: "quant", view: "models", on: ["focus:m-q"], when: () => true, text: "The Q number in a file name is its quality. Q4_K_M is a good balance of size and quality." },
    { id: "video-styles", view: "models", when: f => f.comfy === true, text: "Looking for video models? Under Find models online, choose civitai.red, click Animation / Video, then a style such as Anime or 2.5D." },
    { id: "speed-up", view: "models", when: f => f.models > 0 && f.router, text: "Speed up looks for the fastest settings for a model and tests them on your PC. Start it when you don't need to chat for a few minutes." },
    { id: "download", on: ["download"], when: () => true, text: "You can use the other tabs while this downloads. Downloads at the top shows how far it is." },
    // PC usage
    { id: "usage-gpu", view: "usage", on: ["view:usage"], when: f => f.hw?.vram > 0, text: "Keep an eye on GPU memory. When it's full, models and images get much slower." },
    { id: "usage-ram", view: "usage", on: ["view:usage"], when: f => Boolean(f.hw) && !(f.hw.vram > 0), text: "Keep an eye on RAM. When it's full, everything gets much slower." },
    // Anywhere
    { id: "palette", when: () => true, text: f => `${f.paletteKey} opens Commands. Type a few letters to find any tab, setting or character.` },
    { id: "colours", when: () => true, text: "I change colour with the tab and the style. Prefs has 12 styles to try." },
    { id: "undo", when: () => true, text: "Deleted something by mistake? Click Undo in the message that appears." },
  ];

  // The tip to show by itself at this moment, or null.
  function tipFor(moment, f, seen = []) {
    return TIPS.find(t => t.on?.includes(moment) && (!t.view || t.view === f.view) && t.when(f) && (t.again || !seen.includes(t.id))) || null;
  }
  // The next tip when Tabby is clicked: this tab's first, then the general ones, round and round.
  function nextTip(f, lastId = "") {
    const fits = TIPS.filter(t => t.when(f) && (!t.view || t.view === f.view)).sort((a, b) => Number(!a.view) - Number(!b.view));
    return fits[(fits.findIndex(t => t.id === lastId) + 1) % fits.length];
  }
  const textOf = (tip, f) => typeof tip.text === "function" ? tip.text(f) : tip.text;

  // One drawing, four moods. The colours follow the tab and the style.
  function catSvg() {
    return `<svg class="tabby" viewBox="0 0 72 60" aria-hidden="true">` +
      `<path class="tb-tail" d="M55 54C69 54 70 41 62 37"/>` +
      `<path class="tb-body" d="M15 59C13 42 22 33 36 33s23 9 21 26z"/>` +
      `<path class="tb-head" d="M17 27V9.500Q17 6 20 8l8.500 6Q36 12 43.500 14L52 8q3-2 3 1.500V27q0 15-19 15T17 27z"/>` +
      `<path class="tb-mark" d="M30.500 15.500v5M36 14.500v7.500M41.500 15.500v5M18.500 31h4M49.500 31h4"/>` +
      `<g class="tb-eyes"><ellipse cx="28" cy="28" rx="2.700" ry="3.500"/><ellipse cx="44" cy="28" rx="2.700" ry="3.500"/></g>` +
      `<path class="tb-happy" d="M24.500 29.500q3.500-5 7 0M40.500 29.500q3.500-5 7 0"/>` +
      `<path class="tb-sleep" d="M24.500 28q3.500 3.500 7 0M40.500 28q3.500 3.500 7 0"/>` +
      `<path class="tb-mouth" d="M32 34.500q2 2.200 4 0q2 2.200 4 0"/>` +
      `<g class="tb-paws"><ellipse cx="29" cy="56.500" rx="5" ry="3.300"/><ellipse cx="43" cy="56.500" rx="5" ry="3.300"/></g></svg>`;
  }

  const shared = { KEY, TIPS, pcLine, tipFor, nextTip, textOf, catSvg };
  if (typeof window === "undefined" || typeof document === "undefined") return shared;

  // ---------- Browser runtime ----------
  const $ = id => document.getElementById(id);
  let saved = { on: true, seen: [] };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    saved = { on: raw.on !== false, seen: Array.isArray(raw.seen) ? raw.seen.filter(x => typeof x === "string") : [] };
  } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch {} };

  // Everything the tips and the tour need to know about this PC and this moment.
  function facts() {
    const M = window.SLMultitaskerModels, hw = M?.getHw?.() || null, local = M?.getLocal?.() || [], sel = $("model-select");
    const comfy = window.SLMultitaskerComfy?.getState?.(), gallery = window.SLMultitaskerComfy?.getGallery?.() || [];
    const active = M?.getActiveModel?.() ? (sel?.selectedOptions[0]?.text || "Your model") : "";
    return {
      view: document.documentElement.dataset.view || "chat",
      hw, limit: M?.fitLimit?.(hw) || null,
      known: Boolean(hw) || local.length > 0, // false until the app has looked for models
      models: Math.max(local.length, hw?.installed?.length || 0),
      active, loading: Boolean(window.slLoading), router: Boolean(M?.isRouter?.()),
      generating: window.slTelemetry?.status === "GENERATING",
      speed: Number(window.slTelemetry?.tokPerSec) || 0,
      context: Number($("ctx-btn")?.textContent.match(/(\d+)%/)?.[1]) || 0,
      comfy: comfy?.disc || comfy?.status?.reachable ? Boolean(comfy.disc?.installed || comfy.status?.reachable) : null,
      engine: $("cm-engine")?.value || "",
      unsaved: gallery.filter(im => window.SLMultitaskerComfy.isUnsaved(im)).length,
      project: window.SLMultitaskerCoding?.getProject() || "",
      paletteKey: window.SLMultitaskerQoL?.getPrefs?.().keymap?.palette || "Ctrl+K",
      buddy: saved.on && getComputedStyle(box).display !== "none", // very short windows hide the cat
    };
  }

  const box = $("buddy"), bubble = $("buddy-bubble");
  $("buddy-cat").innerHTML = catSvg();
  let current = null, lastId = "", lastAuto = 0, hideTimer = 0, askTimer = 0;
  const touring = () => Boolean(window.SLMultitaskerGuide?.isRunning?.());
  const busyElsewhere = () => touring() || document.hidden || Boolean(document.querySelector("dialog[open]"));

  function show(tip, byItself) {
    const f = facts();
    current = tip; lastId = tip.id;
    $("buddy-text").textContent = textOf(tip, f);
    $("buddy-act").hidden = !tip.act;
    if (tip.act) $("buddy-act").textContent = tip.act.label;
    bubble.hidden = false;
    if (!saved.seen.includes(tip.id)) { saved.seen.push(tip.id); save(); }
    clearTimeout(hideTimer);
    if (byItself) { lastAuto = Date.now(); hideTimer = setTimeout(hideUnlessUsed, 25000); }
  }
  function hide() { clearTimeout(hideTimer); bubble.hidden = true; current = null; }
  function hideUnlessUsed() { if (bubble.matches(":hover, :focus-within")) hideTimer = setTimeout(hideUnlessUsed, 5000); else hide(); }

  // Something happened: show a tip if one fits. Waits a moment, so passing through doesn't set it off.
  function moment(name) {
    if (!saved.on) return;
    clearTimeout(askTimer);
    askTimer = setTimeout(() => {
      if (!saved.on || busyElsewhere()) return;
      const tip = tipFor(name, facts(), saved.seen);
      if (!tip || (tip === current && !bubble.hidden)) return;
      if (!tip.again && Date.now() - lastAuto < 12000) return; // not one after the other
      if (tip.again && tip.id === lastId && Date.now() - lastAuto < 180000) return;
      show(tip, true);
    }, 900);
  }

  function setOn(on, { quiet = false } = {}) {
    saved.on = Boolean(on); save();
    box.hidden = !saved.on;
    if (!saved.on) hide();
    if ($("buddy-on")) $("buddy-on").checked = saved.on;
    if (quiet) return;
    if (saved.on) show(TIPS[0], true);
    else window.SLMultitaskerQoL?.pushUndo?.({ label: "Tabby is off. You can turn it on again in Prefs.", onUndo: () => setOn(true) });
  }

  // ---------- Mood ----------
  let happyUntil = 0, lastMove = Date.now();
  const cheer = () => { happyUntil = Date.now() + 5000; mood(); };
  function mood() {
    const tasks = Object.values(window.SLMultitaskerTasks?.snapshot?.() || {});
    const now = Date.now(), busy = window.slLoading || window.slTelemetry?.status === "GENERATING" || tasks.some(t => t.active);
    box.dataset.mood = now < happyUntil ? "happy" : busy ? "busy" : now - lastMove > 240000 ? "sleep" : "idle";
  }

  // ---------- Noticing what happens ----------
  window.addEventListener("sl-view", e => { if (current?.view && current.view !== e.detail) hide(); moment("view:" + e.detail); });
  document.addEventListener("focusin", e => { if (e.isTrusted && e.target.id && !box.contains(e.target)) moment("focus:" + e.target.id); });
  for (const ev of ["pointermove", "keydown"]) window.addEventListener(ev, () => { lastMove = Date.now(); }, { passive: true });
  let wasGenerating = false;
  window.addEventListener("sl-tick", () => {
    const now = window.slTelemetry?.status === "GENERATING";
    if (wasGenerating && !now && window.slTelemetry.tokens > 0) { cheer(); moment(facts().context >= 80 ? "context" : "reply"); }
    wasGenerating = now;
  });
  let downloads = null;
  window.addEventListener("sl-downloads-update", e => {
    const ids = (Array.isArray(e.detail) ? e.detail : []).filter(j => j.state === "downloading").map(j => j.id);
    if (downloads && ids.some(id => !downloads.includes(id))) moment("download");
    downloads = ids;
  });
  window.addEventListener("sl-downloads-done", cheer);
  const newest = () => window.SLMultitaskerComfy?.getGallery?.()[0]?.filename || "";
  let newestImage = newest();
  setInterval(() => {
    if (!saved.on || document.hidden) return;
    const n = newest();
    if (n !== newestImage) { newestImage = n; if (n) { cheer(); moment("image"); } }
    mood();
  }, 1500);

  // ---------- Wiring ----------
  $("buddy-cat").onclick = () => { clearTimeout(askTimer); show(nextTip(facts(), lastId), false); };
  $("buddy-more").onclick = () => show(nextTip(facts(), lastId), false);
  $("buddy-off").onclick = () => setOn(false);
  $("buddy-x").onclick = () => { hide(); $("buddy-cat").focus(); };
  $("buddy-act").onclick = () => { const run = current?.act?.run; hide(); run?.(); };
  $("buddy-on").onchange = e => setOn(e.target.checked, { quiet: true });
  setOn(saved.on, { quiet: true });
  mood();

  // At the start: introduce itself once, then whatever fits. Not during the tour or What's new.
  function greet() {
    if (!saved.on || saved.seen.includes("hello")) return moment("start");
    if (busyElsewhere()) return setTimeout(greet, 2000);
    show(TIPS[0], true);
  }
  setTimeout(greet, 2500);
  const met = () => { if (!saved.seen.includes("hello")) { saved.seen.push("hello"); save(); } }; // the tour introduces it too

  return { ...shared, facts, show, hide, met, setOn, isOn: () => saved.on };
});
