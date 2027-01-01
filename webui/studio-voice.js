// SL Multitasker: voice conversations in Chat. The local helper (voice_chat.py) turns speech into text and sentences into sound.
// This file keeps the turns: it speaks a reply while the model still writes it, and stops when you talk over it.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerVoice = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const KEY = "sl_multitasker_voices"; // character id -> voice number
  const ENG_KEY = "sl_multitasker_voice_engines"; // character id -> { engine, clone }
  const BARELY = 1.5; // seconds of a reply that count as not heard: you were still talking
  const BRIEF = "This is a spoken conversation: your reply is read aloud. Answer in the user's language, in one to three short sentences unless they ask for more. No lists, headings, emojis or stage directions. Their words come from speech recognition, so expect small mistakes.";

  // The next piece of a reply that can be spoken, or null while its end isn't written yet. The first one is short, so that it starts soon.
  function nextPart(text, from, done, first) {
    const rest = text.slice(from), part = n => ({ text: rest.slice(0, n), end: from + n });
    if (!rest.trim()) return null;
    if (/^\s*```/.test(rest)) { // code is shown, not read
      const close = rest.indexOf("```", rest.indexOf("```") + 3);
      return close < 0 && !done ? null : { text: "", end: close < 0 ? text.length : from + close + 3 };
    }
    const fence = rest.indexOf("```"), body = fence < 0 ? rest : rest.slice(0, fence);
    for (const m of body.matchAll(/[.!?…:]["'”’»)*_]*(?=\s)|[。！？]|\n|[,;](?=\s)/g)) {
      const n = m.index + m[0].length;
      if (/[,;]/.test(m[0]) ? (first && n >= 40) || n >= 250 : n >= 20 || /[。！？]/.test(m[0])) return part(n);
    }
    return done || fence >= 0 ? part(body.length) : null;
  }
  const speakable = text => text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/^\s*(?:[-+*]|#+|>)\s+/gm, "")
    .replace(/ ?\[\d{1,2}(?:, ?\d{1,2})*\]/g, "").replace(/[*_`~|#]+/g, "").replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, "").replace(/\s+/g, " ").trim();
  const canSay = text => /[\p{L}\p{N}]/u.test(text);

  const words = text => String(text || "").toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  // Said while listening, not to take the turn
  const NODS = new Set("mhm mm mmm hm hmm uh huh um ah oh yeah yes yep yup ok okay right sure sì si già certo esatto vabbè ja genau oui ouais d'accord claro vale sim".split(" "));
  const HUSH = /^(?:please )?(?:stop|stop it|stop talking|be quiet|quiet|shut up|basta|fermati|zitto|zitta|silenzio|stopp|arrête|para|cállate)(?: please| grazie)?$/;
  const isNod = text => words(text).every(w => NODS.has(w));
  const isHush = text => HUSH.test(words(text).join(" "));
  // The microphone can pick up the app's own voice, mostly from laptop speakers.
  const isEcho = (text, spoken) => { const own = new Set(words(spoken)), w = words(text); return w.length > 0 && w.filter(x => own.has(x)).length >= w.length * 0.6; };

  // How much of the reply was heard at `now`. `played` has { at, until, from, end } for each spoken piece.
  function heardUpTo(text, played, now) {
    const p = played.findLast(x => x.at < now);
    if (!p) return "";
    if (now >= p.until) return text.slice(0, p.end);
    const cut = text.slice(0, p.from + Math.round((p.end - p.from) * (now - p.at) / (p.until - p.at)));
    return cut.slice(0, Math.max(p.from, cut.search(/\s\S*$/))).trimEnd();
  }

  // For the model: only what you heard of a reply you interrupted, so it knows where you came in.
  const history = messages => messages.map(m => m.heard ? { ...m, content: m.heard + "… [the user interrupted here]", stopped: false, note: "" } : m);
  function brief(messages) {
    if (messages[0]?.role === "system") messages[0].content += "\n\n" + BRIEF; else messages.unshift({ role: "system", content: BRIEF });
    return messages;
  }

  const shared = { nextPart, speakable, isNod, isHush, isEcho, heardUpTo, history, brief };
  if (typeof window === "undefined" || typeof document === "undefined") return shared;

  const el = id => document.getElementById(id), btn = el("voice-btn"), bar = el("voice-bar"), picker = el("voice-pick");
  const engPick = el("voice-engine"), clonePick = el("voice-clone-pick"), cloneUpload = el("voice-clone-upload"), cloneFile = el("voice-clone-file"), cloneDel = el("voice-clone-del");
  const toast = text => root.SLMultitasker.toast(text), sleep = ms => new Promise(r => setTimeout(r, ms));
  let on = false, mic = null, ears = null, out = null, volume = null, timer = 0, clones = [], engineStatus = {};
  let turn = 0, reply = null, played = [], sources = [], playAt = 0; // the reply being spoken
  let unheard = null, hearing = false, partial = "", waiting = [], sending = false, cutting = null;

  async function post(path, body) {
    const r = await fetch(root.SLMultitaskerModels.HELPER + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || "The app's helper didn't answer.");
    return r;
  }
  const ask = async (path, body) => (await post(path, body)).json();

  const persona = () => currentChat()?.persona || "default";
  const voices = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const enginePrefs = () => { try { return JSON.parse(localStorage.getItem(ENG_KEY)) || {}; } catch { return {}; } };
  const activeEnginePref = () => {
    const p = enginePrefs()[persona()];
    return { engine: p?.engine || "supertonic", clone: p?.clone || "" };
  };
  function syncCloneUI() {
    const pref = activeEnginePref(), isClone = pref.engine === "pocket_tts" || pref.engine === "chatterbox_turbo";
    if (engPick && document.activeElement !== engPick && engPick.value !== pref.engine) engPick.value = pref.engine;
    if (picker) picker.hidden = isClone;
    if (clonePick) {
      clonePick.hidden = !isClone;
      const opts = clones.length
        ? clones.map(c => `<option value="${String(c.id).replace(/"/g, "&quot;")}">${String(c.name).replace(/[<>&]/g, s => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[s]))} (${c.duration || "?"}s)</option>`).join("")
        : `<option value="">Upload a .wav sample…</option>`;
      if (clonePick.innerHTML !== opts) clonePick.innerHTML = opts;
      const chosen = clones.some(c => c.id === pref.clone) ? pref.clone : (clones[0]?.id || "");
      if (document.activeElement !== clonePick && clonePick.value !== chosen) clonePick.value = chosen;
    }
    if (cloneUpload) cloneUpload.hidden = !isClone;
    if (cloneDel) cloneDel.hidden = !isClone || !clones.length;
  }
  async function refreshVoiceMeta() {
    try {
      const s = await ask("/voice/status");
      clones = Array.isArray(s.clones) ? s.clones : [];
      engineStatus = s.engines || {};
      if (engPick) {
        for (const opt of engPick.options) {
          const st = engineStatus[opt.value];
          if (st && !st.available && st.cloning) opt.textContent = `${st.label} (needs package)`;
          else if (st) opt.textContent = st.label;
        }
      }
      syncCloneUI();
    } catch {}
  }
  function show(text) {
    const speaking = reply && out && played.some(p => p.at <= out.currentTime && out.currentTime < p.until);
    const state = text || (hearing ? "Hearing you" : speaking ? "Speaking" : reply ? "Thinking" : "Listening");
    if (el("voice-state").textContent !== state) el("voice-state").textContent = state;
    bar.dataset.state = text ? "busy" : state.split(" ")[0].toLowerCase();
    el("voice-words").textContent = hearing ? partial : "";
    const v = String(voices()[persona()] || 0);
    if (document.activeElement !== picker && picker.value !== v) picker.value = v;
    syncCloneUI();
  }

  // ---------- Speaking ----------
  function hush() {
    turn++; reply = null; playAt = 0;
    for (const s of sources) try { s.stop(); } catch {}
    sources = []; played = [];
  }
  async function speak(m) {
    hush();
    const mine = turn, live = () => on && turn === mine;
    let from = 0;
    reply = m;
    try {
      while (live()) {
        if (m.stopped && writing !== m) break; // stopped with the button
        const done = writing !== m, part = nextPart(m.content, from, done, !from);
        if (!part) { if (done) break; await sleep(60); continue; }
        const start = from, text = speakable(part.text);
        from = part.end;
        if (!canSay(text)) continue;
        while (live() && playAt - out.currentTime > 8) await sleep(100); // far enough ahead
        if (!live()) return;
        const pref = activeEnginePref();
        const cloneId = pref.clone || clones[0]?.id || "";
        const wav = await (await post("/voice/say", {
          text,
          voice: voices()[persona()] || 0,
          engine: pref.engine,
          clone: cloneId
        })).arrayBuffer();
        if (!live()) return;
        const buffer = await out.decodeAudioData(wav);
        if (!live()) return;
        const s = out.createBufferSource(), at = Math.max(out.currentTime + 0.02, playAt);
        s.buffer = buffer; s.connect(volume); s.start(at);
        playAt = at + buffer.duration;
        sources.push(s); played.push({ at, until: playAt, from: start, end: from, text });
      }
      while (live() && !m.stopped && out.currentTime < playAt) await sleep(60);
    } catch (e) { if (live()) toast(e.message); }
    if (live()) hush();
  }

  // ---------- Your turn ----------
  // Someone talks over the reply: stop it, and keep what was heard.
  function interrupt() {
    return cutting ||= (async () => {
      const m = reply, heard = played[0]?.at < out.currentTime - BARELY ? heardUpTo(m.content, played, out.currentTime) : "", last = played.at(-1), all = writing !== m && last && last.at < out.currentTime && last.until - out.currentTime < 0.4;
      hush();
      if (writing === m) aborter.abort();
      while (writing === m) await sleep(20);
      if (!all && currentChat()?.messages.includes(m)) {
        if (heard) { m.heard = heard; m.stopped = false; m.note = `You came in after “${heard.split(/\s+/).slice(-4).join(" ")}”.`; saveChats(); render(); }
        else unheard = m;
      }
    })().finally(() => { cutting = null; });
  }
  async function send(text) {
    if (cutting) await cutting;
    if (!on) return;
    // You went on talking before the reply got going: the two halves are one message.
    const chat = currentChat(), i = unheard ? chat?.messages.indexOf(unheard) ?? -1 : -1;
    unheard = null;
    for (let n = 0; n < 50 && (writing || root.slTelemetry?.status === "GENERATING"); n++) await sleep(100);
    if (i > 0 && i === chat.messages.length - 1 && chat.messages[i - 1].role === "user" && !chat.messages[i - 1].branches && !chat.messages[i].alts) {
      dropStaleSummary(chat, i - 1);
      text = chat.messages.splice(i - 1, 2)[0].content + " " + text;
    }
    if (!say(text)) { root.setPrompt(text); render(); saveChats(); }
  }
  function heardFromMic(r) {
    hearing = r.speaking && Boolean(r.partial); partial = r.partial;
    const now = out.currentTime, own = played.filter(p => p.at < now && p.until > now - 4).map(p => p.text).join(" ");
    const said = r.final || r.partial, mine = said && !(own && isEcho(said, own));
    if (reply) {
      volume.gain.setTargetAtTime(r.speaking && (!said || mine) ? 0.25 : 1, now, 0.03); // quieter at once, silent once there are words
      if (mine && !isNod(said) && (r.final || words(said).length > 1 || isHush(said))) interrupt();
      else if (r.final) return;
    } else volume.gain.setTargetAtTime(1, now, 0.03);
    if (r.final && mine) isHush(r.final) ? cutting?.then(() => { unheard = null; }) : send(r.final);
  }
  async function pump() {
    if (sending) return;
    sending = true;
    try {
      while (on && waiting.length) {
        const pieces = waiting.splice(0, 10), bytes = new Uint8Array(pieces.reduce((n, p) => n + p.byteLength, 0));
        pieces.reduce((n, p) => { bytes.set(new Uint8Array(p), n); return n + p.byteLength; }, 0);
        const r = await ask("/voice/hear", { audio: btoa(String.fromCharCode(...bytes)) });
        if (on) heardFromMic(r);
      }
    } catch (e) { if (on) { toast(e.message); stop(); } }
    finally { sending = false; }
  }

  // ---------- On and off ----------
  const EARS = `registerProcessor("ears", class extends AudioWorkletProcessor {
    constructor() { super(); this.a = new Int16Array(1600); this.n = 0; }
    process([input]) {
      for (const x of input[0] || []) {
        this.a[this.n++] = Math.max(-1, Math.min(1, x)) * 32767;
        if (this.n === 1600) { this.port.postMessage(this.a.buffer, [this.a.buffer]); this.a = new Int16Array(1600); this.n = 0; }
      }
      return true;
    }
  });`;
  async function start() {
    if (!(await ask("/voice/status")).ready) {
      if (!confirm("Turn on voice?\n\nTalk to your model and hear it answer, in English, Italian and many other languages. Everything runs on this PC's processor, so your graphics memory stays free. Your voice never leaves this PC.\n\nThis needs one download (about 650 MB).")) return;
      bar.hidden = false;
      let s = await ask("/voice/install", {});
      while (s.busy) { show(`Installing voice, ${s.percent}%`); await sleep(1000); s = await ask("/voice/status"); }
      if (!s.ready) throw new Error(s.error);
    }
    bar.hidden = false; show("Starting");
    try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { throw new Error(e.name === "NotFoundError" ? "No microphone found. Connect one, then try again." : "The microphone is blocked. Allow it for this app, also in Windows under Settings, Privacy, Microphone. Then try again."); }
    await ask("/voice/start", {});
    out = new AudioContext(); volume = out.createGain(); volume.connect(out.destination);
    ears = new AudioContext({ sampleRate: 16000 });
    const url = URL.createObjectURL(new Blob([EARS], { type: "text/javascript" }));
    try { await ears.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const node = new AudioWorkletNode(ears, "ears", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    node.port.onmessage = e => { waiting.push(e.data); pump(); };
    ears.createMediaStreamSource(mic).connect(node);
    mic.getAudioTracks()[0].onended = () => { if (on) { toast("The microphone was disconnected."); stop(); } };
    on = true;
    await refreshVoiceMeta();
    timer = setInterval(() => { if (writing && writing !== reply && !cutting) speak(writing); show(); }, 80);
  }
  function stop() {
    const was = on;
    on = false; clearInterval(timer); hush();
    mic?.getTracks().forEach(t => t.stop()); ears?.close(); out?.close();
    mic = ears = out = volume = unheard = null; waiting = []; hearing = false; partial = "";
    bar.hidden = true; btn.setAttribute("aria-pressed", "false");
    if (was) post("/voice/stop", {}).catch(() => {});
  }

  btn.onclick = async () => {
    if (on) return stop();
    btn.disabled = true;
    try { await start(); btn.setAttribute("aria-pressed", String(on)); } catch (e) { toast(e.message); }
    finally { btn.disabled = false; if (!on) stop(); }
  };
  el("voice-end").onclick = () => { stop(); btn.focus(); };
  picker.onchange = () => {
    localStorage.setItem(KEY, JSON.stringify({ ...voices(), [persona()]: +picker.value }));
    if (on && !reply) speak({ content: `${root.SLMultitasker.get(persona()).name}.` }); // how it sounds
  };
  if (engPick) engPick.onchange = () => {
    const prefs = enginePrefs(), cur = prefs[persona()] || {};
    prefs[persona()] = { ...cur, engine: engPick.value };
    localStorage.setItem(ENG_KEY, JSON.stringify(prefs));
    syncCloneUI();
  };
  if (clonePick) clonePick.onchange = () => {
    const prefs = enginePrefs(), cur = prefs[persona()] || {};
    prefs[persona()] = { engine: engPick?.value || "pocket_tts", ...cur, clone: clonePick.value };
    localStorage.setItem(ENG_KEY, JSON.stringify(prefs));
  };
  if (cloneFile) cloneFile.onchange = async e => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    if (f.size > (15 << 20)) return toast("Keep reference .wav samples under 15 MB.");
    try {
      const buf = await f.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const baseName = f.name.replace(/\.[^.]+$/, "").slice(0, 64) || "Voice sample";
      const created = await ask("/voice/clones", { name: baseName, audio: btoa(bin) });
      const prefs = enginePrefs();
      prefs[persona()] = { engine: engPick?.value || "pocket_tts", clone: created.id };
      localStorage.setItem(ENG_KEY, JSON.stringify(prefs));
      await refreshVoiceMeta();
      toast(`Saved voice sample "${created.name}".`);
    } catch (err) { toast(err.message); }
  };
  if (cloneDel) cloneDel.onclick = async () => {
    const cid = clonePick?.value;
    if (!cid) return;
    try {
      await ask("/voice/clones/delete", { id: cid });
      await refreshVoiceMeta();
      toast("Removed voice sample.");
    } catch (err) { toast(err.message); }
  };
  return { ...shared, isOn: () => on };
});
