// SL Multitasker: Night shift. A list of pictures, 3D models and speed tests that the helper (night_shift.py) works through one at a time.
//
// Another tab can put its own work on the list: add({ kind: "picture", title, steps, meta, count }).
//   steps  one to three ComfyUI graphs. "@picture" as an input becomes the picture that the step before made.
//   meta   what the gallery should know about the result, such as prompt, seed and model
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerNight = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const SEEN = "sl_multitasker_night_seen";
  const many = (n, one, more = one + "s") => `${n} ${n === 1 ? one : more}`;
  const isOpen = j => j.state === "waiting" || j.state === "running";
  const pictures = jobs => jobs.flatMap(j => j.kind === "picture" ? j.results : []);

  function summary(jobs) {
    const models = jobs.flatMap(j => j.results).filter(r => r.model && !r.filename).length;
    const speeds = jobs.filter(j => j.kind === "speed" && j.state === "done").length, failed = jobs.filter(j => j.state === "failed").length;
    const parts = [
      pictures(jobs).length && many(pictures(jobs).length, "picture"), models && many(models, "model in 3D", "models in 3D"),
      speeds && many(speeds, "speed test"), failed && `${failed} failed`,
    ].filter(Boolean);
    return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] || "Nothing finished";
  }
  function took(ms) {
    const min = Math.round(ms / 60000);
    return min < 1 ? "less than a minute" : min < 60 ? many(min, "minute") : `${Math.floor(min / 60)} h ${min % 60} min`;
  }
  // The finished shift that the person hasn't seen yet.
  const isNews = (night, seen) => !night.running && night.ended > seen && night.jobs.some(j => j.state === "failed" || j.results.length);

  const shared = { summary, took, isNews };
  if (typeof document === "undefined") return shared;

  // ---------- Page ----------
  const $ = id => document.getElementById(id);
  const Models = root.SLMultitaskerModels, Comfy = root.SLMultitaskerComfy, ThreeD = root.SLMultitasker3D;
  // The app's messages are behind an open window, so this one shows them itself.
  const say = msg => { $("night-note").textContent = box.open ? msg : ""; if (msg && !box.open) root.SLMultitasker?.toast?.(msg); };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const box = $("night-box");
  let night = { running: false, ended: 0, started: 0, jobs: [] }, timer = 0, drawn = "", testing = false;
  let seen = 0;
  try { seen = Number(localStorage.getItem(SEEN)) || 0; } catch {}
  function markSeen() {
    seen = night.ended;
    try { localStorage.setItem(SEEN, String(seen)); } catch {}
    root.SLMultitaskerTasks?.clear("night");
  }

  async function ask(what, body = {}) {
    night = await Models.helper(what ? `/night/${what}` : "/night", what ? body : undefined);
    draw();
    clearTimeout(timer);
    if (night.running) timer = setTimeout(poll, 2000);
  }
  // A lost answer must not stop the page from following a shift that goes on.
  const poll = () => ask().catch(() => { if (night.running) timer = setTimeout(poll, 5000); });
  const click = (what, body) => { say(""); return ask(what, body).catch(err => say(err.message)); };
  async function add(job) {
    await ask("add", job);
    const waiting = night.jobs.filter(isOpen).length;
    say(`Added to Night shift. ${many(waiting, "job")} on the list${night.running ? "." : ", and Start is in Night shift at the top."}`);
  }

  const KINDS = { picture: "Picture", "3d": "3D model", speed: "Speed test" };
  const why = j => ThreeD?.explain?.(j.error) || j.error;
  function openRow(j) {
    const running = j.state === "running";
    return `<li><span class="dim">${KINDS[j.kind]}</span><b title="${esc(j.title)}">${esc(j.title)}</b>
      ${running ? `<span class="dim">${j.count > 1 ? `${j.made + 1} of ${j.count}` : "Running"}</span>`
        : `${j.kind === "speed" ? "" : `<label>How many <input type="number" min="${j.made + 1}" max="100" value="${j.count}" data-count="${j.id}"></label>`}
      <button type="button" class="quiet danger" data-remove="${j.id}" aria-label="Remove ${esc(j.title)}">Remove</button>`}</li>`;
  }
  function doneRow(j) {
    const text = j.state === "failed" ? why(j) : j.kind === "speed" ? Models.speedText(j.results[0].speed) : "";
    const models = j.kind === "3d" ? j.results.filter(r => r.model && !r.filename) : [];
    if (!text && !models.length) return "";
    return `<li><span class="dim">${KINDS[j.kind]}</span><b title="${esc(j.title)}">${esc(j.title)}</b><span class="grow${j.state === "failed" ? " night-bad" : ""}">${esc(text)}</span>
      ${models.map(r => `<button type="button" data-model="${esc(r.model)}">Open ${esc(models.length > 1 ? r.model : "in 3D")}</button>`).join("")}
      ${j.state === "failed" ? `<button type="button" data-retry="${j.id}">Try again</button>` : ""}</li>`;
  }
  // Pictures of finished runs, also of a job that still has some to go. The ones drawn for a 3D model show what it was made from.
  const shown = () => night.jobs.flatMap(j => j.results).filter(r => r.filename);
  const unsaved = () => pictures(night.jobs).filter(r => !r.saved);

  function draw() {
    const open = night.jobs.filter(isOpen), closed = night.jobs.filter(j => !isOpen(j)), pics = shown(), now = night.jobs.find(j => j.state === "running");
    $("hud-night").textContent = open.length ? `Night shift · ${open.length}` : "Night shift";
    $("night-now").hidden = !night.running;
    $("night-now-text").textContent = night.stopping ? "Stopping…" : now ? `${now.title.slice(0, 60)}: ${night.step || "Working"}` : "Finishing…";
    $("night-bar").style.width = `${night.percent || 0}%`;
    $("night-start").hidden = night.running;
    $("night-start").disabled = !open.length;
    $("night-stop").hidden = !night.running;
    $("night-stop").disabled = Boolean(night.stopping);
    $("night-battery").hidden = night.plugged !== false;
    if (night.running) root.SLMultitaskerTasks?.set("night", { active: true, percent: night.percent, label: `${open.length} left`, detail: now ? `${now.title.slice(0, 60)}. ${night.step}` : "Working" });
    else if (isNews(night, seen)) root.SLMultitaskerTasks?.set("night", { done: true, detail: summary(night.jobs) });
    else root.SLMultitaskerTasks?.clear("night");
    // The Models tab follows a speed test by itself, once it knows that there is one.
    const speed = now?.kind === "speed" && night.running;
    if (speed && !testing) Models.pollSpeed?.();
    testing = speed;

    const sign = JSON.stringify([night.jobs, night.running, night.ended]);
    if (sign !== drawn && !document.activeElement?.matches("#night-list input")) {
      drawn = sign;
      $("night-list").innerHTML = open.map(openRow).join("") || `<li class="dim">Nothing yet. Set up a picture in Images or a model in 3D, then click For tonight. Speed tests can be added below.</li>`;
      $("night-done").hidden = !closed.length && !pics.length;
      $("night-sum").textContent = !night.running && !night.ended && night.started ? "The app or your PC went off before everything was done. Press Start to go on."
        : `${summary(night.jobs)}${night.ended ? `, finished ${new Date(night.ended).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} after ${took(night.ended - night.started)}` : " so far"}.`;
      $("night-pics").innerHTML = pics.map((r, i) => `<button type="button" data-pic="${i}" title="${esc((r.prompt || "").slice(0, 120))}"><img src="${esc(Comfy.viewUrl(r))}" alt="${esc((r.prompt || "Picture").slice(0, 80))}" loading="lazy">${r.saved ? "<span>Saved</span>" : ""}</button>`).join("");
      $("night-rows").innerHTML = closed.map(doneRow).join("");
      $("night-save").hidden = !unsaved().length;
      $("night-save").textContent = unsaved().length === 1 ? "Save the picture" : `Save all ${unsaved().length} pictures`;
      $("night-clear").hidden = !closed.length;
    }
    if (box.open && !night.running) markSeen();
    else showNews();
  }
  // The summary opens by itself, but never on top of something else.
  function showNews() {
    if (!isNews(night, seen) || document.hidden || document.querySelector("dialog[open]") || !$("gd-tour").hidden || document.activeElement?.matches("textarea, input")) return;
    open();
  }
  function open() {
    const models = Models.isRouter?.() ? Models.getLocal() : [];
    $("night-speed").hidden = !models.length;
    $("night-model").innerHTML = models.map(m => `<option>${esc(m.id)}</option>`).join("");
    if (!box.open) { $("night-note").textContent = ""; box.showModal(); }
    poll();
  }

  // ---------- Wiring ----------
  $("hud-night").onclick = open;
  $("night-close").onclick = () => box.close();
  $("night-start").onclick = () => click("start");
  $("night-stop").onclick = () => click("stop");
  $("night-add-speed").onclick = () => click("add", { kind: "speed", model: $("night-model").value });
  $("night-clear").onclick = () => {
    const n = unsaved().length;
    if (!n || confirm(`Clear the finished jobs? ${n === 1 ? "One picture isn't" : `${n} pictures aren't`} saved yet and will be deleted.`)) click("clear");
  };
  $("night-save").onclick = async e => {
    e.target.disabled = true;
    try { for (const r of unsaved()) await Comfy.saveToOutputs({ ...r }); say("Saved to ComfyUI's output folder. You'll also find them in Images."); }
    catch (err) { say(err.message); }
    e.target.disabled = false;
  };
  box.addEventListener("click", e => {
    const { remove, retry, pic, model } = e.target.closest("button")?.dataset || {};
    if (remove) {
      const job = night.jobs.find(j => j.id === remove), n = job.results.filter(r => r.filename && !r.saved).length;
      if (!n || confirm(`Remove this job? The ${n === 1 ? "picture" : `${n} pictures`} it already made will be deleted.`)) click("remove", { id: remove });
    }
    if (retry) click("retry", { id: retry });
    if (pic) { const r = shown()[pic]; Comfy.openLightbox({ ...r, ...r.saved }); }
    if (model) { box.close(); ThreeD.openModel(model).catch(err => say(err.message)); }
  });
  box.addEventListener("change", e => { if (e.target.dataset.count) { e.target.blur(); click("count", { id: e.target.dataset.count, count: e.target.value }); } });
  root.addEventListener("sl-comfy-saved", e => {
    const { from, item } = e.detail, r = shown().find(x => x.filename === from.filename);
    if (!r || r.saved) return;
    r.saved = { filename: item.filename, subfolder: item.subfolder, type: item.type };
    Comfy.addToGallery({ ...r, ...r.saved, saved: undefined, favorite: false });
    click("saved", { filename: from.filename, item: r.saved });
  });
  const tonight = (id, job, status) => $(id).addEventListener("click", async () => {
    const show = text => { if (status) $(status).textContent = text; };
    $(id).disabled = true;
    try { await add(await job(show)); show(""); } catch (err) { show(err.message); say(err.message); }
    $(id).disabled = false;
  });
  tonight("cm-night", show => Comfy.nightJob(show), "cm-job-status");
  tonight("t3-night", show => ThreeD.nightJob(show));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
  setTimeout(poll, 2500);     // after the tour and What's new have had their turn

  return { ...shared, add, open };
});
