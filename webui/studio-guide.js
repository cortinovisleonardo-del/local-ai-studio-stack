// SL Multitasker: the "What's new" window after an update, and the tour for new users.
// The updates themselves are in studio-changelog.js. index.html marks new users before anything else is stored.
(function (root, factory) {
  const api = typeof require === "function" ? factory(require("./studio-changelog.js"), require("./studio-buddy.js")) : factory(root.SLMultitaskerChangelog, root.SLMultitaskerBuddy);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerGuide = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (changelog, Buddy) {
  "use strict";

  const KEY = "sl_multitasker_guide_v1";
  const MODES = ["on", "next", "off"]; // opens by itself, stays off until the next update, stays off
  const VIEWS = ["chat", "characters", "libraries", "images", "3d", "music", "coding", "models", "usage"];
  const latest = changelog[0].version;

  // Each stop can hold plain values or functions of the facts from studio-buddy.js, so it fits this PC and changes while people look at it.
  //   lead   shown first, while pointing at the stop's tab: people open the tab themselves
  //   task   something to try: { text, click: selector } or { text, when: (now, atStart) => done }. `stay` keeps the stop open afterwards.
  //   setup  runs when the stop opens; what it returns runs when it closes
  const short = s => s.length > 36 ? s.slice(0, 35) + "…" : s;
  const TOUR = [
    { title: "Hi, I'm Tabby", text: "I'll show you around SL Multitasker. You try things as we go, and you can skip anything you like." },
    { at: ["#views"], title: "Nine tabs, each with its own colour",
      text: "A tab that is working fills up like a progress bar, so you can chat while a model downloads. Let's start where the models are.",
      task: { text: "Click Models", click: '#views [data-view="models"]' } },
    { view: "models", at: ["#m-llm-picks", "#view-models"],
      setup: () => { const was = window.SLMultitaskerModels?.openLlmPicks?.(true); return () => { if (was === false) window.SLMultitaskerModels.openLlmPicks(false); }; },
      title: f => f.models ? "Find more models" : "First, get a model",
      text: f => [
        f.models ? `You already have ${f.models} model${f.models === 1 ? "" : "s"}.` : "Models are the AIs that run on your PC, and you need one to chat. Click Get on one of these to see its files.",
        Buddy.pcLine(f), "The tag on each pick shows how well it fits.",
      ].filter(Boolean).join(" "),
      task: { text: "Try another category, such as Coding", click: "[data-llm-pick-cat]", stay: true } },
    { view: "chat", at: ["#model-select"], lead: { title: "Back to Chat", text: "This is where you use your models." },
      title: "Choose who answers",
      text: f => f.active ? `${short(f.active)} is loaded and ready. Switch to another model here, or click ⋯ and Unload model to free its memory.`
        : f.loading ? "Your model is loading. That can take a minute, so let's go on."
        : f.models ? "Your models are listed here. Loading one can take a minute, and you can go on in the meantime."
        : "Once you've downloaded a model, it's listed here. Pick it to load it.",
      task: f => f.models && f.router && !f.active && !f.loading ? { text: "Pick a model to load it", when: now => now.loading || Boolean(now.active) } : null },
    { view: "chat", at: ["#dock-inner"], after: ["#talk"], focus: "#prompt",
      title: "Write a message",
      text: "The buttons below the text choose a character, add your files or search the web. Click + to insert a saved prompt, make an image or compare two setups.",
      task: f => f.active ? { text: "Ask something and press Enter", when: now => now.generating, stay: true, done: "Your model is answering" }
        : { text: f.loading ? "Write something while the model loads" : "Write something. You can send it once a model is loaded", when: () => document.getElementById("prompt").value.trim().length > 2, stay: true } },
    { view: "characters", at: ["#c-grid"], lead: { title: "Someone to talk to", text: "Every character has its own personality and its own chats." },
      title: "Meet the characters", text: "You can also create your own with the first card, or import SillyTavern cards.",
      task: { text: "Click a character to start a chat", click: "#c-grid [data-chat]" } },
    { view: "libraries", at: ["#l-body"], lead: { title: "Something to read", text: "Libraries hold notes, code and documents for your models." },
      title: "Add your files", text: "The app looks up the parts that matter for each message. The files stay on your PC, unless you link a cloud AI in Coding and pin them there." },
    { view: "images", at: [".cm-controls", "#view-images"], lead: { title: "Make a picture", text: "Images are drawn on your PC too, by a program called ComfyUI." },
      title: "Describe it, then click Generate",
      text: f => (f.comfy === false ? "I can't find ComfyUI on this PC yet. Install it, then click Rescan PC at the top. You can look around until then."
        : f.comfy ? "ComfyUI is on this PC, so you can start right away." : "This needs ComfyUI, which the app finds but doesn't install.") + " New images are temporary until you click Save.",
      task: { text: "Describe a picture in the Prompt box", when: (now, before) => now.imagePrompt !== before.imagePrompt && now.imagePrompt.trim().length > 7, stay: true } },
    { view: "3d", at: ["#t3-shapes", "#t3-panel"], lead: { title: "Now in 3D", text: "Build, open and collect 3D models here." },
      title: "Start with a shape", text: "Click an object to move, turn, resize or color it. Library keeps your models, Find has free ones, and Create also makes models from an image or a text.",
      task: { text: "Add a shape", click: "#t3-shapes [data-shape]", stay: true } },
    { view: "music", at: ["#mu-panel"], lead: { title: "Add some music", text: "ComfyUI makes the music too." },
      title: "Say how it should sound", text: "Choose a character to give them a theme. For a soundtrack, click Add music under a video in Images. The music you make stays in the list next to this." },
    { view: "coding", at: ["#cd-open-ws"], lead: { title: "Work on code", text: "An editor, a terminal, a live preview, Git and an AI that knows your project." },
      title: f => f.project ? `${short(f.project)} is open` : "Open a project",
      text: f => (f.project ? "Click Open Folder to switch to another project." : "Choose a folder with code in it.") + " The AI chat on the right suggests changes, and you see each one before you apply it.",
      task: f => f.project ? null : { text: "Click Open Folder, or go on if you don't write code", click: "#cd-open-ws", stay: true, done: "You can do this at any time" } },
    { view: "usage", at: ["#u-tiles"], lead: { title: "How is your PC doing?", text: "One last tab." },
      title: "Watch your PC",
      text: f => f.hw?.vram > 0 ? "Look here when something feels slow. GPU memory is the one to watch: when it's full, models and images get much slower."
        : "Look here when something feels slow. RAM is the one to watch: when it's full, everything gets much slower." },
    { at: ["#qol-side-bar"], keys: true, title: "Find anything",
      text: "Commands finds any tab, setting or character by name. Free VRAM clears the graphics card's memory. Prefs has 12 styles, sounds and backups.",
      task: f => ({ text: `Press ${f.paletteKey} or click Commands, then close it with Esc`, when: () => Boolean(document.getElementById("qol-pal-box").open) }) },
    { at: ["#buddy", "#hud-guide"], title: f => f.buddy ? "I'll be right here" : "You're ready",
      text: f => (f.buddy ? "I give a tip when it fits what you're doing. Click me for another one, or to turn me off. " : "") + "To take this tour again, click What's new at the top." },
  ];

  // "2026-12-29.10" is newer than "2026-12-29.9"
  function compareVersions(a, b) {
    const parts = v => { const [day, n] = String(v || "").split("."); return [day, Number(n) || 0]; };
    const [dayA, nA] = parts(a), [dayB, nB] = parts(b);
    return dayA === dayB ? nA - nB : dayA < dayB ? -1 : 1;
  }
  function normalizeState(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    return {
      mode: MODES.includes(s.mode) ? s.mode : "on",
      until: typeof s.until === "string" ? s.until : "",   // the version that "next" was chosen in
      seen: typeof s.seen === "string" ? s.seen : "",      // the newest version the person has seen; "" is unknown
      tour: s.tour === "pending" ? "pending" : "done",
    };
  }
  // "Off until the next update" ends by itself once that update is here.
  function wake(state, newest = latest) {
    return state.mode === "next" && compareVersions(newest, state.until) > 0 ? { ...state, mode: "on", until: "" } : state;
  }
  function unseen(state, list = changelog) {
    return state.seen ? list.filter(r => compareVersions(r.version, state.seen) > 0) : list.slice(0, 1);
  }
  // What to open when the app starts: "tour", "news" or nothing.
  function decide(state, list = changelog) {
    if (wake(state, list[0].version).mode !== "on") return "";
    if (state.tour === "pending") return "tour";
    return unseen(state, list).length ? "news" : "";
  }
  function setMode(state, mode, newest = latest) {
    if (mode === "next") return { ...state, mode, until: newest, seen: newest };
    return { ...state, mode, until: "" };
  }
  function validateChangelog(list) {
    const errors = [];
    list.forEach((r, i) => {
      const where = r.version || `entry ${i + 1}`;
      if (!/^\d{4}-\d{2}-\d{2}\.\d+$/.test(r.version || "")) errors.push(`${where}: the version must look like 2027-01-05.1`);
      if (i && compareVersions(list[i - 1].version, r.version) <= 0) errors.push(`${where}: must be older than the entry above it`);
      if (!r.title) errors.push(`${where}: needs a title`);
      if (!r.items?.length) errors.push(`${where}: needs at least one item`);
      for (const it of r.items || []) {
        if (!it.title || !it.text) errors.push(`${where}: every item needs a title and a text`);
        if (it.view && !VIEWS.includes(it.view)) errors.push(`${where}: "${it.title}" has an unknown tab, ${it.view}`);
      }
    });
    return errors;
  }

  const shared = { KEY, MODES, VIEWS, TOUR, latest, compareVersions, normalizeState, wake, unseen, decide, setMode, validateChangelog };
  if (typeof window === "undefined" || typeof document === "undefined") return shared;

  // ---------- Browser runtime ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const tabBtn = view => document.querySelector(`#views button[data-view="${view}"]`);
  const tabColour = view => getComputedStyle(tabBtn(view || "chat")).getPropertyValue("--ws").trim();
  const iconOf = view => (view ? tabBtn(view).querySelector("svg").outerHTML : window.SLMultitaskerQoL.logoSvg(19)); // no tab: the whole app
  const showView = view => { if (document.documentElement.dataset.view !== view) tabBtn(view)?.click(); };

  let state;
  try { state = wake(normalizeState(JSON.parse(localStorage.getItem(KEY)))); }
  catch { state = normalizeState({ seen: latest }); }
  const save = next => { state = next; try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} syncModeUI(); };
  const chooseMode = mode => save(setMode(state, mode));

  function syncModeUI() {
    if ($("gd-mode")) $("gd-mode").value = state.mode;
    document.querySelectorAll("[data-gd-mode]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.gdMode === state.mode)));
  }

  // ---------- What's new ----------
  const dayOf = v => new Date(v.split(".")[0] + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  function itemHtml(it, release, i) {
    return `<li style="--ws:${esc(tabColour(it.view))}"><span class="gd-ico" aria-hidden="true">${iconOf(it.view)}</span>` +
      `<div><h3>${esc(it.title)}</h3><p>${esc(it.text)}</p></div>` +
      (it.at || it.view ? `<button type="button" data-gd-show="${esc(release.version)}" data-gd-item="${i}" aria-label="Show me: ${esc(it.title)}">Show me</button>` : "") + `</li>`;
  }
  const itemsHtml = r => `<ul class="gd-items">${r.items.map((it, i) => itemHtml(it, r, i)).join("")}</ul>`;

  function renderNews() {
    const fresh = unseen(state), open = fresh.length ? fresh : changelog.slice(0, 1);
    const older = changelog.filter(r => !open.includes(r));
    $("gd-news-body").innerHTML =
      open.map(r => `<section><div class="gd-rel"><h2>${esc(r.title)}</h2><time>${esc(dayOf(r.version))}</time></div>${itemsHtml(r)}</section>`).join("") +
      (older.length ? `<section class="gd-older"><h2>Earlier updates</h2>${older.map(r => `<details><summary><span>${esc(r.title)}</span><time>${esc(dayOf(r.version))}</time></summary>${itemsHtml(r)}</details>`).join("")}</section>` : "");
  }
  function openNews({ keep = false } = {}) {
    const dlg = $("gd-news");
    if (dlg.open) return;
    if (!keep) renderNews(); // after Show me, the list comes back as it was left
    syncModeUI();
    const at = keep ? newsScroll : 0;
    dlg.showModal();
    $("gd-news-body").scrollTop = at;
  }
  let newsScroll = 0;

  // ---------- Tour: points at the real app, one stop at a time. The highlighted part works, the rest waits. ----------
  let run = null; // { kind, steps, i, home, lead, asking, before, done, cleanup, target }
  const val = (x, f) => typeof x === "function" ? x(f) : x;
  const now = () => ({ ...Buddy.facts(), imagePrompt: $("cm-prompt")?.value || "" });
  const appDialog = () => document.querySelector("dialog[open]");
  const visible = node => { const r = node.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(node).visibility !== "hidden"; };
  function selectors() {
    const step = run.steps[run.i];
    if (run.lead) return [`#views [data-view="${step.view}"]`];
    return (run.done && step.after) || step.at || [];
  }
  // The best target can appear late, when the page has loaded its content.
  function aim() {
    run.target = null;
    for (const sel of selectors()) { const node = document.querySelector(sel); if (node && visible(node)) { run.target = node; break; } }
    const node = run.target;
    if (!node) return;
    const r = node.getBoundingClientRect(), gone = r.bottom < 90 || r.top > innerHeight - 60;
    if (node !== run.shown || gone || Date.now() < run.settleUntil) node.scrollIntoView({ block: node.offsetHeight > innerHeight * .7 ? "start" : "nearest" });
    run.shown = node;
  }
  function start(kind, steps, i = 0) {
    if (run) stop();
    run = { kind, steps, i, home: document.documentElement.dataset.view || "chat" };
    const box = $("gd-tour");
    box.classList.add("is-first"); // no slide-in from the corner
    box.hidden = false;
    Buddy.hide();
    showStep(true);
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove("is-first")));
    run.timer = setInterval(tick, 200); // the page behind can still load, move and change
  }
  function cleanup() { const undo = run.cleanup; run.cleanup = null; undo?.(); }
  function stop(view) {
    if (!run) return;
    clearInterval(run.timer); clearTimeout(run.advance);
    cleanup();
    $("sidebar").classList.remove("on");
    showView(view || run.home);
    run = null;
    delete document.documentElement.dataset.touring;
    $("gd-tour").hidden = true;
  }

  // Opens a stop. Going forward, a stop in another tab first asks the person to open that tab.
  function showStep(forward = false) {
    const step = run.steps[run.i];
    clearTimeout(run.advance);
    cleanup();
    run.asking = run.done = false;
    run.lead = forward && Boolean(step.lead) && document.documentElement.dataset.view !== step.view;
    run.shown = run.task = null; run.drawn = "";
    run.settleUntil = Date.now() + 2500;
    if (!run.lead) {
      if (step.view) showView(step.view);
      run.cleanup = step.setup?.() || null;
    }
    run.before = now();
    // On narrow windows the sidebar is a drawer: open it for the stops that are inside it.
    $("sidebar").classList.toggle("on", selectors().some(sel => $("sidebar").contains(document.querySelector(sel))));
    draw(run.before);
    place();
    const field = !run.lead && step.focus && document.querySelector(step.focus);
    (field || $("gd-acts").querySelector(".main-btn")).focus({ preventScroll: true });
  }
  const taskOf = f => run.lead ? { text: `Click ${tabBtn(run.steps[run.i].view).textContent.trim()}` } : val(run.steps[run.i].task, f) || null;

  function draw(f) {
    const step = run.steps[run.i], total = run.steps.length, tour = run.kind === "tour";
    // Doing a task changes the facts, so a task stays even when it would no longer be offered.
    if (!run.done) run.task = taskOf(f) || run.task;
    const title = run.lead ? step.lead.title : val(step.title, f), text = run.lead ? step.lead.text : val(step.text, f), task = run.task;
    const first = run.i === 0, last = run.i === total - 1;
    const btn = (act, label, cls = "") => `<button type="button" data-gd-act="${act}" class="${cls}">${label}</button>`;
    const acts = tour
      ? (last ? (f.known && !f.models ? btn("done", "Finish") + btn("models", "Find a model", "main-btn") : btn("done", "Start chatting", "main-btn"))
        : first ? btn("leave", "Not now", "quiet") + btn("next", "Show me around", "main-btn")
        : btn("leave", "Leave", "quiet") + btn("back", "Back") + btn("next", task && !run.done && !run.lead ? "Skip" : "Next", "main-btn"))
      : btn("news", "All changes", "quiet") + (first ? "" : btn("back", "Back")) + (last ? btn("done", "Done", "main-btn") : btn("next", "Next", "main-btn"));
    // One cat at a time: on the last stop, it's the one in the sidebar.
    const home = tour && last && f.buddy;
    document.documentElement.dataset.touring = home ? "home" : run.kind;
    $("gd-tour").classList.toggle("has-cat", tour && !home);
    const drawn = JSON.stringify([title, text, task?.text, run.done, acts]);
    if (drawn === run.drawn) return;
    run.drawn = drawn;
    const focused = document.activeElement?.dataset?.gdAct;
    $("gd-title").textContent = title;
    $("gd-text").textContent = text;
    $("gd-task").hidden = !task;
    $("gd-task").classList.toggle("is-done", Boolean(run.done));
    $("gd-task").textContent = task ? (run.done && task.done) || task.text : "";
    $("gd-cat").dataset.mood = run.done || last ? "happy" : "idle";
    $("gd-bar").innerHTML = total < 2 ? "" : run.steps.map((s, i) => `<i class="${i <= run.i ? "on" : ""}" style="--ws:${esc(tabColour(s.view))}"></i>`).join("");
    $("gd-count").textContent = `${run.i + 1} of ${total}`;
    $("gd-acts").innerHTML = acts;
    if (focused) $("gd-acts").querySelector(`[data-gd-act="${focused}"]`)?.focus({ preventScroll: true });
  }

  function complete() {
    if (run.done || run.lead) return;
    run.done = true;
    draw(now());
    if (!run.task.stay) moveOn();
  }
  // Goes to the next stop by itself, but never while a window of the app is open.
  function moveOn() { clearTimeout(run.advance); run.advance = setTimeout(() => appDialog() ? moveOn() : act("next"), 900); }

  function tick() {
    if (!run || run.asking) return place();
    if (run.lead) { if (document.documentElement.dataset.view === run.steps[run.i].view) return showStep(); }
    else if (!run.done) {
      const f = now();
      draw(f);
      if (run.task?.when?.(f, run.before)) complete();
    } else draw(now());
    place();
  }
  document.addEventListener("click", e => {
    if (!run || run.asking || run.lead || run.done || !run.task?.click) return;
    if (e.target.closest?.(run.task.click)) complete();
  }, true);

  // Leaving the tour early: the person decides when it comes back.
  function ask() {
    clearTimeout(run.advance);
    cleanup();
    run.asking = true;
    run.target = null;
    $("gd-title").textContent = "When should the tour come back?";
    $("gd-text").textContent = "You can start it yourself at any time from What's new.";
    $("gd-task").hidden = true;
    $("gd-bar").innerHTML = ""; $("gd-count").textContent = "";
    $("gd-acts").innerHTML = `<div class="gd-choices">` +
      `<button type="button" data-gd-act="later">Next time I open the app</button>` +
      `<button type="button" data-gd-act="next-update">After the next update</button>` +
      `<button type="button" data-gd-act="off">Never, and don't show what's new either</button>` +
      `<button type="button" data-gd-act="resume" class="quiet">Continue the tour</button></div>`;
    place();
    $("gd-acts").querySelector("button").focus({ preventScroll: true });
  }
  function leave() {
    if (run.kind === "news") { stop(); openNews({ keep: true }); }
    else if (state.tour === "pending" && !run.asking) ask();
    else stop();
  }
  function finish(view) {
    if (run.kind === "tour") { Buddy.met(); save({ ...state, tour: "done" }); }
    stop(view);
  }
  function act(name) {
    if (name === "next") { if (run.lead) showStep(); else { run.i++; showStep(true); } }
    else if (name === "back") { run.i--; showStep(); }
    else if (name === "resume") showStep();
    else if (name === "leave" || name === "news") leave();
    else if (name === "later") stop();
    else if (name === "next-update") { chooseMode("next"); stop(); }
    else if (name === "off") { chooseMode("off"); stop(); }
    else if (name === "models") finish("models");
    else if (name === "done") finish(run.kind === "tour" ? "chat" : run.steps[run.i].view); // stay where the last change is
  }

  function place() {
    if (!run) return;
    const spot = $("gd-spot"), veil = $("gd-veil"), card = $("gd-card"), W = innerWidth, H = innerHeight, gap = 14, edge = 12;
    const head = $("gd-tour").classList.contains("has-cat") && $("gd-cat").offsetHeight ? 44 : 0; // room for the cat on top of the card
    if (!run.asking) aim();
    const cw = card.offsetWidth, ch = card.offsetHeight + head;
    const put = (x, y) => { card.style.left = Math.round(Math.max(edge, Math.min(W - cw - edge, x))) + "px"; card.style.top = Math.round(Math.max(edge, Math.min(H - ch - edge, y)) + head) + "px"; };
    if (!run.target) {
      spot.style.cssText = `left:${W / 2}px;top:${H / 2}px;width:0;height:0`;
      spot.classList.add("is-none");
      veil.style.clipPath = "none";
      return put((W - cw) / 2, (H - ch) / 2);
    }
    spot.classList.remove("is-none");
    const r = run.target.getBoundingClientRect(), pad = 6;
    const box = { l: Math.max(4, r.left - pad), t: Math.max(4, r.top - pad), r: Math.min(W - 4, r.right + pad), b: Math.min(H - 4, r.bottom + pad) };
    spot.style.cssText = `left:${box.l}px;top:${box.t}px;width:${Math.max(0, box.r - box.l)}px;height:${Math.max(0, box.b - box.t)}px`;
    // The veil catches clicks everywhere except in this hole.
    veil.style.clipPath = `polygon(evenodd, 0 0, ${W}px 0, ${W}px ${H}px, 0 ${H}px, 0 0, ${box.l}px ${box.t}px, ${box.r}px ${box.t}px, ${box.r}px ${box.b}px, ${box.l}px ${box.b}px, ${box.l}px ${box.t}px)`;
    if (W - box.r >= cw + gap + edge) return put(box.r + gap, box.t);
    if (H - box.b >= ch + gap + edge) return put(box.l, box.b + gap);
    if (box.t >= ch + gap + edge) return put(box.l + (box.r - box.l - cw) / 2, box.t - gap - ch);
    if (box.l >= cw + gap + edge) return put(box.l - gap - cw, box.t);
    const input = run.target.querySelector("#dock-inner"); // stay clear of the message box
    put(box.r - cw - gap, (input ? input.getBoundingClientRect().top : H) - ch - gap); // no room beside the target: sit at the bottom
  }

  // ---------- Wiring ----------
  function startTour() {
    document.querySelectorAll("dialog[open]").forEach(d => d.close());
    if (!window.SLMultitaskerModels?.getHw()) window.SLMultitaskerModels?.loadInfo(); // the texts depend on the PC
    start("tour", TOUR);
  }
  function showItem(version, i) {
    const release = changelog.find(r => r.version === version);
    newsScroll = $("gd-news-body").scrollTop;
    $("gd-news").close();
    const shown = release.items.filter(it => it.at || it.view); // changes outside the page have nothing to point at
    start("news", shown.map(it => ({ ...it, at: [it.at, it.view && `#views button[data-view="${it.view}"]`].filter(Boolean) })), shown.indexOf(release.items[i]));
  }

  $("gd-news").addEventListener("click", e => {
    const b = e.target.closest("[data-gd-show]");
    if (b) showItem(b.dataset.gdShow, Number(b.dataset.gdItem));
  });
  $("gd-news").addEventListener("close", () => save({ ...state, seen: latest }));
  $("gd-news-close").onclick = () => $("gd-news").close();
  $("gd-news-tour").onclick = startTour;
  $("gd-mode").onchange = e => chooseMode(e.target.value);
  $("gd-tour").addEventListener("click", e => { const b = e.target.closest("[data-gd-act]"); if (b && run) act(b.dataset.gdAct); });
  // Before the app's own shortcuts, which wait until the tour is over (except on the stop about them).
  window.addEventListener("keydown", e => {
    if (!run || appDialog()) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); leave(); return; }
    const editing = e.target.matches?.("input, textarea, select"), chord = (e.ctrlKey || e.metaKey) && !/^[acvxz]$/i.test(e.key);
    if ((chord || (e.key === "?" && !editing)) && !run.steps[run.i].keys) { e.stopPropagation(); if (/^[kp]$/i.test(e.key)) e.preventDefault(); return; }
    if (run.asking || !$("gd-card").contains(e.target)) return;
    if (e.key === "ArrowRight" && run.i < run.steps.length - 1) act("next");
    if (e.key === "ArrowLeft" && run.i > 0) act("back");
  }, true);
  window.addEventListener("resize", place);
  $("hud-guide").onclick = () => openNews();
  $("qol-prefs-news").onclick = () => { $("qol-prefs-box").close(); openNews(); };
  $("qol-prefs-tour").onclick = startTour;
  $("qol-prefs-box").addEventListener("click", e => { const b = e.target.closest("[data-gd-mode]"); if (b) chooseMode(b.dataset.gdMode); });
  $("gd-cat").innerHTML = Buddy.catSvg();
  syncModeUI();

  const todo = decide(state);
  if (todo) setTimeout(() => {
    if (document.querySelector("dialog[open]")) return; // never on top of something the person opened; next start tries again
    if (todo === "tour") startTour(); else openNews();
  }, 700);

  return { ...shared, isRunning: () => Boolean(run), openNews, startTour, setMode: chooseMode, getState: () => ({ ...state }) };
});
