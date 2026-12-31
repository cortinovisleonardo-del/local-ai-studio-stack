// SL Multitasker: the Music tab. Music made by ComfyUI from a description: on its own, as a character's theme, or as long as a video.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerMusic = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const FILE = { repo: "Comfy-Org/ACE-Music-V1-Flash", subfolder: "checkpoints", filename: "ace_music_v1_flash_int8_convrot.safetensors", bytes: 6916029163 };

  // ComfyUI's own template (ACE Music V1 Flash: Text to Music). With a video, a copy of it gets the music, and its picture isn't encoded again.
  function buildMusicGraph({ file, caption, lyrics = "", seconds, seed = 0, prefix, video }) {
    const n = (class_type, inputs) => ({ class_type, inputs });
    const song = { clip: ["model", 1], caption, lyrics, duration: seconds, seed };
    return {
      model: n("CheckpointLoaderSimple", { ckpt_name: file }),
      score: n("AceMusicFlashGenerateABC", { ...song, max_abc_tokens: 8192 }),
      notes: n("TextEncodeAceMusicFlash", { ...song, use_abc: false, abc: ["score", 0], plan_mode: "use supplied plan", "plan_mode.plan": ["score", 1] }),
      nothing: n("ConditioningZeroOut", { conditioning: ["notes", 0] }),
      empty: n("EmptyAceMusicFlashLatentAudio", { seconds: ["notes", 1], batch_size: 1 }),
      sound: n("KSampler", { model: ["model", 0], positive: ["notes", 0], negative: ["nothing", 0], latent_image: ["empty", 0], seed, steps: 15, cfg: 1, sampler_name: "ab3", scheduler: "simple", denoise: 1 }),
      audio: n("VAEDecodeAudio", { samples: ["sound", 0], vae: ["model", 2] }),
      song: n("SaveAudioMP3", { audio: ["audio", 0], filename_prefix: prefix, quality: "V0" }),
      ...(video && {
        clip: n("LoadVideo", { file: video }),
        joined: n("ConcatenateVideo", { "videos.video0": ["clip", 0], codec: "auto", complete_audio: ["audio", 0] }),
        video: n("SaveVideo", { video: ["joined", 0], filename_prefix: prefix, format: "auto", "format.codec": "auto" }),
      }),
    };
  }
  // Where ComfyUI finds a video of the gallery.
  const videoFile = im => `${im.subfolder ? `${im.subfolder}/` : ""}${im.filename} [${im.type || "output"}]`;
  const themeText = p => `Instrumental theme music for ${p.name}${p.tagline ? `. ${p.tagline.trim().replace(/[.\s]+$/, "")}` : ""}.`;
  // The model counts in steps of 0.04 seconds and stops at ten minutes.
  const wholeFrames = seconds => Math.min(600, Math.max(1, Math.ceil(seconds * 25 - 1e-6) / 25));
  const clock = s => s < 60 ? `${Math.round(s * 10) / 10} seconds` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")} minutes`;

  const shared = { FILE, buildMusicGraph, videoFile, themeText, wholeFrames, clock };
  if (typeof document === "undefined") return shared;

  // ---------- Page ----------
  const $ = id => document.getElementById(id);
  const Models = root.SLMultitaskerModels, Comfy = root.SLMultitaskerComfy, Jobs = root.SLMultitasker3D, People = root.SLMultitasker;
  const { esc, mb, load, store } = Jobs, helper = Models.helper;
  const JOB = "sl_multitasker_music_job";
  const explain = message => Jobs.explain(message, "Choose a shorter length");
  const fileUrl = name => `${Models.HELPER}/music/file?name=${encodeURIComponent(name)}`;
  const characters = () => People.list().filter(p => p.id !== "default");
  let library = [], status = null, video = null, job = null, filled = "";

  // ---------- Themes ----------
  const player = new Audio();
  let playing = "";
  const showPlaying = () => document.querySelectorAll("[data-tune]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.tune === playing)));
  function toggleTheme(name) {
    if (playing === name) player.pause();
    else {
      playing = name;
      player.src = fileUrl(name);
      player.play().catch(err => { if (err.name !== "AbortError") People.toast("This theme is no longer in your Music library."); });
    }
    showPlaying();
  }
  player.onpause = player.onended = player.onerror = () => { playing = ""; showPlaying(); };

  // ---------- Library ----------
  async function refreshLibrary() {
    try { library = (await helper("/music/library")).items; $("mu-note").textContent = ""; }
    catch (err) { $("mu-note").textContent = `Your music can't be read: ${err.message}`; }
    drawLibrary();
  }
  function drawLibrary() {
    $("mu-list").innerHTML = library.map(i => {
      const of = characters().find(p => p.theme === i.name)?.id;
      return `<div class="mu-item" data-name="${esc(i.name)}"><b>${esc(i.name)}</b>
        <audio controls preload="none" src="${esc(fileUrl(i.name))}&v=${i.at}" aria-label="${esc(i.name)}"></audio>
        <div class="row"><select aria-label="Whose theme is ${esc(i.name)}?"><option value="">No one's theme</option>${characters().map(p => `<option value="${esc(p.id)}"${p.id === of ? " selected" : ""}>${esc(p.name)}'s theme</option>`).join("")}</select>
        <button type="button" class="quiet" data-do="rename">Rename</button><button type="button" class="quiet danger" data-do="delete">Delete</button></div></div>`;
    }).join("") || `<p class="dim">The music you make is kept here.</p>`;
  }
  const setTheme = (from, to) => { for (const p of characters()) if (p.theme === from) People.setCharacterTheme(p.id, to); };
  async function libraryAction(name, what) {
    if (what === "delete") {
      if (!confirm(`Delete ${name}? The file is removed from this PC.`)) return;
      await helper("/music/delete", { name });
      setTheme(name, "");
    } else {
      const to = prompt("New name", name)?.trim();
      if (!to || to === name) return;
      setTheme(name, (await helper("/music/rename", { name, to })).name);
    }
    await refreshLibrary();
  }

  // ---------- Create ----------
  const missing = () => status && !status.files?.flash;
  const downloading = () => (Models.getJobs?.() || []).some(j => j.state === "downloading" && j.names?.includes(FILE.filename));
  async function refreshStatus() {
    try { status = await helper("/music/status"); } catch { status = null; }
    drawCreate();
  }
  function drawCreate() {
    const who = $("mu-who").value;
    $("mu-who").innerHTML = `<option value="">No one</option>${characters().map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}`;
    $("mu-who").value = characters().some(p => p.id === who) ? who : "";
    $("mu-video").hidden = !video;
    $("mu-length").hidden = $("mu-for").hidden = Boolean(video);
    if (video) $("mu-video-text").textContent = `As long as your video: ${clock(video.seconds)}. You get a copy of the video with this music instead of its own sound.`;
    const setup = !status ? "The app's local helper isn't answering, so music can't be made right now."
      : !status.installed && !status.reachable ? "This needs ComfyUI, the program that also makes your images. The app can't find it on this PC yet. Install it, then click Rescan PC in Images."
        : status.supported === false ? "Your ComfyUI is too old for this. Update it to 0.49 or newer, restart it, then come back here."
          : missing() ? (downloading() ? "Downloading the music model. You can keep using the app, and Downloads at the top shows how far it is." : "This needs one file from Hugging Face, once.") : "";
    $("mu-setup").hidden = !setup;
    $("mu-setup-text").textContent = setup;
    const get = !status || status.supported === false || !missing() || downloading() || !(status.installed || status.reachable);
    $("mu-get").hidden = $("mu-terms").hidden = get;
    $("mu-get").textContent = `Download (${mb(FILE.bytes)})`;
    $("mu-make").hidden = Boolean(job);
    $("mu-make").disabled = !$("mu-text").value.trim() || Boolean(setup);
    $("mu-job").hidden = !job;
  }
  function setJob(text, percent) {
    $("mu-job-text").textContent = text;
    $("mu-job-bar").style.width = `${percent}%`;
    root.SLMultitaskerTasks?.set("music", { active: true, percent, detail: text });
  }
  function endJob(mine, err) {
    if (job !== mine) return;
    job = null;
    store(JOB, null);
    const stopped = err?.message === "Stopped.";
    root.SLMultitaskerTasks?.set("music", err ? (stopped ? {} : { error: true, detail: explain(err.message) }) : { done: true, detail: "Your music is ready" });
    if (err) People.toast(explain(err.message));
    drawCreate();
  }
  async function make() {
    const caption = $("mu-text").value.trim();
    if (job || !caption) return;
    const person = !video && characters().find(p => p.id === $("mu-who").value);
    const mine = job = { name: video ? "Soundtrack" : person ? `${person.name} theme` : Jobs.pictureName({ prompt: caption }), who: person?.id, video: video?.im, at: Date.now() };
    const seconds = wholeFrames(video ? video.seconds : Number($("mu-seconds").value)), lyrics = $("mu-lyrics").value.trim();
    const check = () => { if (job !== mine) throw new Error("Stopped."); };
    drawCreate();
    try {
      setJob("Getting ready…", 1);
      if (root.SLMultitaskerQoL?.guardVramAsync && !await root.SLMultitaskerQoL.guardVramAsync({ target: "comfy", label: "music" })) throw new Error("Stopped.");
      check();
      await Comfy.ensureReady((text, pct) => { if (job === mine) setJob(text, Math.min(8, (pct || 0) / 12)); });
      check();
      await refreshStatus();
      check();
      if (!$("mu-setup").hidden) throw new Error($("mu-setup-text").textContent);
      const prefix = `slmusic_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const sent = await helper("/comfy/generate", { prompt: buildMusicGraph({ file: status.files.flash, caption, lyrics, seconds, seed: Math.floor(Math.random() * 2 ** 32), prefix, video: mine.video && videoFile(mine.video) }) });
      if (!sent.promptId) throw new Error(sent.error || "ComfyUI didn't accept the job.");
      if (job !== mine) { Jobs.cancel(sent.promptId); return; }
      mine.promptId = sent.promptId;
      store(JOB, mine);
      await follow(mine);
    } catch (err) { endJob(mine, err); }
  }
  // Also picks up a job that was running when the page closed.
  async function follow(mine) {
    if (!await Jobs.watchJob(mine, () => job === mine, setJob)) return;
    setJob("Adding it to your library…", 99);
    const got = await helper("/music/collect", { promptId: mine.promptId, name: mine.name });
    if (mine.who) People.setCharacterTheme(mine.who, got.name);
    if (got.video) Comfy.addToGallery({ ...mine.video, ...got.video, favorite: false, at: Date.now() });
    endJob(mine);
    if (mine.video && video?.im.filename === mine.video.filename) video = null;
    drawCreate();
    People.toast(got.video ? "Your video with music is in Images. Save it there to keep it." : mine.video ? "The music is ready, but it couldn't be put on the video." : `${got.name} is ready.`);
    await refreshLibrary();
  }
  function stop() {
    if (!job) return;
    const { promptId, phase } = job;
    endJob(job, new Error("Stopped."));
    if (promptId) Jobs.cancel(promptId, phase && phase !== "queued");
  }
  // Used by the Images tab.
  async function useVideo(im) {
    try {
      const seconds = await new Promise((ok, fail) => {
        const v = document.createElement("video");
        v.preload = "metadata";
        v.onloadedmetadata = () => ok(Number.isFinite(v.duration) ? v.duration : im.durationSec);
        v.onerror = () => fail(new Error("This video isn't there any more."));
        v.src = Comfy.viewUrl(im);
      });
      if (!(seconds > 0)) throw new Error("The length of this video can't be read.");
      if (seconds > 600) throw new Error("Music can be up to ten minutes long, and this video is longer.");
      video = { im, seconds };
      Models.show("music");
      drawCreate();
      $("mu-text").focus();
    } catch (err) { People.toast(err.message); }
  }

  // ---------- Wiring ----------
  $("mu-text").oninput = drawCreate;
  $("mu-who").onchange = () => {
    const p = characters().find(x => x.id === $("mu-who").value), text = $("mu-text");
    if (!text.value.trim() || text.value === filled) text.value = filled = p ? themeText(p) : "";
    drawCreate();
  };
  $("mu-video-off").onclick = () => { video = null; drawCreate(); };
  $("mu-get").onclick = async () => { $("mu-get").disabled = true; await Jobs.getFiles([FILE]); $("mu-get").disabled = false; drawCreate(); };
  $("mu-make").onclick = make;
  $("mu-stop").onclick = stop;
  $("mu-folder").onclick = () => helper("/music/folder", {}).catch(err => People.toast(err.message));
  $("mu-list").onclick = e => {
    const b = e.target.closest("[data-do]");
    if (b) libraryAction(b.closest("[data-name]").dataset.name, b.dataset.do).catch(err => People.toast(err.message));
  };
  $("mu-list").onchange = e => {
    const name = e.target.closest("[data-name]").dataset.name;
    setTheme(name, "");
    if (e.target.value) People.setCharacterTheme(e.target.value, name);
    drawLibrary();   // a character has one theme, so another piece may have lost its place
  };
  root.addEventListener("sl-view", e => { if (e.detail === "music") { refreshStatus(); refreshLibrary(); } });
  let wasLoading = false;
  root.addEventListener("sl-downloads-update", () => {
    const loading = downloading();
    if (wasLoading && !loading) refreshStatus();
    else if (wasLoading !== loading) drawCreate();
    wasLoading = loading;
  });

  drawCreate();
  const left = load(JOB, null);
  if (left?.promptId) {
    job = { ...left, lost: 0 };
    drawCreate();
    follow(job).catch(err => endJob(job, err));
  }

  return { ...shared, useVideo, toggleTheme, isPlaying: name => playing === name };
});
