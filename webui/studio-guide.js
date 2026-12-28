// SL Multitasker: the "What's new" window after an update, and the tour for new users.
// The updates themselves are in studio-changelog.js. index.html marks new users before anything else is stored.
(function (root, factory) {
  const api = factory(typeof require === "function" ? require("./studio-changelog.js") : root.SLMultitaskerChangelog);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerGuide = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (changelog) {
  "use strict";

  const KEY = "sl_multitasker_guide_v1";
  const MODES = ["on", "next", "off"]; // opens by itself, stays off until the next update, stays off
  const VIEWS = ["chat", "characters", "libraries", "images", "coding", "models", "usage"];
  const latest = changelog[0].version;

  const TOUR = [
    { title: "Welcome to SL Multitasker", text: "Chat with AI, make images and work on code, all on your own PC. This tour takes a couple of minutes." },
    { view: "chat", at: ["#views"], title: "Seven tabs, each with its own colour", text: "The tab you're on lights up. A tab that is working fills up like a progress bar, so you can chat while a model downloads." },
    { view: "models", at: ["#m-llm-picks", "#view-models"], title: "First, get a model", text: "Models are the AIs that run on your PC, and you need at least one to chat. Pick one here or search below. The tag on each shows how well it fits your PC. FULL GPU is the fastest." },
    { view: "chat", at: ["#model-select"], title: "Choose who answers", text: "Your downloaded models are listed here. Pick one to load it. Unload frees its memory again." },
    { view: "chat", at: ["#dock-inner"], title: "Write your message", text: "Press Enter to send. The buttons below the text choose a character, add your files, insert a saved prompt, compare two setups or make an image." },
    { view: "characters", at: ["#c-grid"], title: "Talk to a character", text: "Click one to start a chat. You can also create your own, or import SillyTavern cards." },
    { view: "libraries", at: ["#l-body"], title: "Give it something to read", text: "Drop in notes, code or documents. The app looks up the parts that matter for each message. The files stay on your PC." },
    { view: "images", at: [".cm-controls", "#view-images"], title: "Make images", text: "Describe a picture, choose a checkpoint and click Generate. This needs ComfyUI, which the app finds but doesn't install. New images are temporary until you click Save." },
    { view: "coding", at: ["#cd-open-ws"], title: "Work on code", text: "Open a project folder to get an editor, a terminal, a live preview and Git. The AI chat beside it suggests changes, and you see each one before it's saved." },
    { view: "usage", at: ["#u-tiles"], title: "Watch your PC", text: "Processor, memory, graphics card and reply speed, live. Look here when something feels slow." },
    { view: "chat", at: ["#qol-side-bar"], title: "Shortcuts for everything", text: "Commands finds any tab, setting or character by name. Free VRAM clears the graphics card's memory. Prefs has 12 styles, sounds and backups." },
    { view: "chat", at: ["#hud-guide"], title: "You're ready", text: "Click What's new to see what each update brings, or to take this tour again." },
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

  // ---------- Tour: points at the real app, one stop at a time ----------
  let run = null; // { steps, i, kind, home }
  const visible = node => { const r = node.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(node).visibility !== "hidden"; };
  function targetOf(step) {
    for (const sel of step.at || []) { const node = document.querySelector(sel); if (node && visible(node)) return node; }
    return null;
  }
  // The best target can appear late, when the page has loaded its content.
  function aim() {
    const node = targetOf(run.steps[run.i]);
    if (node && node !== run.target) node.scrollIntoView({ block: node.offsetHeight > innerHeight * .7 ? "start" : "nearest" });
    run.target = node;
  }
  function start(kind, steps, i = 0) {
    run = { kind, steps, i, home: document.documentElement.dataset.view || "chat", asking: false };
    const dlg = $("gd-tour");
    dlg.classList.add("is-first"); // no slide-in from the corner
    if (!dlg.open) dlg.showModal();
    showStep();
    requestAnimationFrame(() => requestAnimationFrame(() => dlg.classList.remove("is-first")));
    run.timer = setInterval(place, 200); // the page behind can still load and move
  }
  function stop(view) {
    if (!run) return;
    clearInterval(run.timer);
    $("sidebar").classList.remove("on");
    showView(view || run.home);
    run = null;
    $("gd-tour").close();
  }

  function showStep() {
    const step = run.steps[run.i], total = run.steps.length, tour = run.kind === "tour";
    run.asking = false;
    if (step.view) showView(step.view);
    // On narrow windows the sidebar is a drawer: open it for the stops that are inside it.
    const inSidebar = (step.at || []).some(sel => $("sidebar").contains(document.querySelector(sel)));
    $("sidebar").classList.toggle("on", inSidebar);
    aim();
    $("gd-title").textContent = step.title;
    $("gd-text").textContent = step.text;
    $("gd-bar").innerHTML = total < 2 ? "" : run.steps.map((s, i) => `<i class="${i <= run.i ? "on" : ""}" style="--ws:${esc(tabColour(s.view))}"></i>`).join("");
    $("gd-count").textContent = `${run.i + 1} of ${total}`;
    const first = run.i === 0, last = run.i === total - 1;
    const btn = (act, label, cls = "") => `<button type="button" data-gd-act="${act}" class="${cls}">${label}</button>`;
    $("gd-acts").innerHTML = tour
      ? (last ? btn("models", "Find a model") + btn("done", "Start chatting", "main-btn")
        : first ? btn("leave", "Not now", "quiet") + btn("next", "Show me around", "main-btn")
        : btn("leave", "Skip", "quiet") + btn("back", "Back") + btn("next", "Next", "main-btn"))
      : btn("news", "All changes", "quiet") + (first ? "" : btn("back", "Back")) + (last ? btn("done", "Done", "main-btn") : btn("next", "Next", "main-btn"));
    place();
    $("gd-acts").querySelector(".main-btn").focus({ preventScroll: true });
  }
  // Leaving the tour early: the person decides when it comes back.
  function ask() {
    run.asking = true;
    run.target = null;
    $("gd-title").textContent = "When should the tour come back?";
    $("gd-text").textContent = "You can start it yourself at any time from What's new.";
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
    if (run.kind === "tour") save({ ...state, tour: "done" });
    stop(view);
  }
  function act(name) {
    if (name === "next") { run.i++; showStep(); }
    else if (name === "back") { run.i--; showStep(); }
    else if (name === "resume") showStep();
    else if (name === "leave" || name === "news") leave();
    else if (name === "later") stop();
    else if (name === "next-update") { chooseMode("next"); stop(); }
    else if (name === "off") { chooseMode("off"); stop(); }
    else if (name === "models") finish("models");
    else if (name === "done") finish(run.steps[run.i].view); // stay where the last stop was
  }

  function place() {
    if (!run) return;
    const spot = $("gd-spot"), card = $("gd-card"), W = innerWidth, H = innerHeight, gap = 14, edge = 12;
    if (!run.asking) aim();
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const put = (x, y) => { card.style.left = Math.round(Math.max(edge, Math.min(W - cw - edge, x))) + "px"; card.style.top = Math.round(Math.max(edge, Math.min(H - ch - edge, y))) + "px"; };
    if (!run.target) {
      spot.style.cssText = `left:${W / 2}px;top:${H / 2}px;width:0;height:0`;
      spot.classList.add("is-none");
      return put((W - cw) / 2, (H - ch) / 2);
    }
    spot.classList.remove("is-none");
    const r = run.target.getBoundingClientRect(), pad = 6;
    const box = { l: Math.max(4, r.left - pad), t: Math.max(4, r.top - pad), r: Math.min(W - 4, r.right + pad), b: Math.min(H - 4, r.bottom + pad) };
    spot.style.cssText = `left:${box.l}px;top:${box.t}px;width:${Math.max(0, box.r - box.l)}px;height:${Math.max(0, box.b - box.t)}px`;
    if (W - box.r >= cw + gap + edge) return put(box.r + gap, box.t);
    if (H - box.b >= ch + gap + edge) return put(box.l, box.b + gap);
    if (box.t >= ch + gap + edge) return put(box.l + (box.r - box.l - cw) / 2, box.t - gap - ch);
    if (box.l >= cw + gap + edge) return put(box.l - gap - cw, box.t);
    put(box.r - cw - gap, box.b - ch - gap); // the target fills the window: sit in its corner
  }

  // ---------- Wiring ----------
  function startTour() { document.querySelectorAll("dialog[open]").forEach(d => d.close()); start("tour", TOUR); }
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
  $("gd-tour").addEventListener("cancel", e => { e.preventDefault(); if (run) leave(); });
  $("gd-tour").addEventListener("close", () => { if (run) stop(); }); // the browser can force it closed
  $("gd-tour").addEventListener("keydown", e => {
    e.stopPropagation(); // the app's own shortcuts wait until the tour is over
    if (!run) return;
    // Handled here because a browser may close the dialog without asking when nothing was clicked yet.
    if (e.key === "Escape") { e.preventDefault(); leave(); return; }
    if (run.asking) return;
    if (e.key === "ArrowRight" && run.i < run.steps.length - 1) act("next");
    if (e.key === "ArrowLeft" && run.i > 0) act("back");
  });
  window.addEventListener("resize", place);
  $("hud-guide").onclick = () => openNews();
  $("qol-prefs-news").onclick = () => { $("qol-prefs-box").close(); openNews(); };
  $("qol-prefs-tour").onclick = startTour;
  $("qol-prefs-box").addEventListener("click", e => { const b = e.target.closest("[data-gd-mode]"); if (b) chooseMode(b.dataset.gdMode); });
  syncModeUI();

  const todo = decide(state);
  if (todo) setTimeout(() => {
    if (document.querySelector("dialog[open]")) return; // never on top of something the person opened; next start tries again
    if (todo === "tour") startTour(); else openNews();
  }, 700);

  return { ...shared, openNews, startTour, setMode: chooseMode, getState: () => ({ ...state }) };
});
