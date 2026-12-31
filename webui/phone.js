// SL Multitasker on a phone: the page that phone.py serves through Tailscale. Chats stay in this phone's browser.
(() => {
  "use strict";
  const $ = id => document.getElementById(id), { toHtml, esc } = window.SLMultitaskerMarkdown;
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let messages = load("messages", []).map(m => m.role === "assistant" && !m.content && !m.error ? { ...m, error: "The connection to your PC was lost." } : m), gallery = load("gallery", []), model = load("model", ""), aborter = null, timer = 0, state = null;

  async function call(path, body, signal) {
    const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal } : { signal });
    if (r.ok) return r;
    if (r.status === 401) showLink();
    throw new Error((await r.json().catch(() => null))?.error || "Your PC didn't answer.");
  }
  const said = e => e instanceof TypeError ? "The connection to your PC was lost." : e.message;   // fetch reports a lost connection as a TypeError

  // ---------- link ----------
  function showLink() {
    clearTimeout(timer);
    $("app").hidden = true;
    $("link").hidden = false;
  }
  $("link").onsubmit = async e => {
    e.preventDefault();
    $("link-error").hidden = true;
    try {
      await call("link", { code: $("code").value });
      $("link").hidden = true;
      refresh();
    } catch (err) {
      $("link-error").textContent = said(err);
      $("link-error").hidden = false;
    }
  };

  // ---------- what the PC is doing ----------
  async function refresh() {
    clearTimeout(timer);
    try {
      state = await (await call("status")).json();
      $("lost").hidden = true;
      $("app").hidden = false;
      show();
    } catch {
      if (!$("link").hidden) return;
      $("app").hidden = false;
      $("lost").hidden = false;
    }
    if (!document.hidden) timer = setTimeout(refresh, state?.picture.state === "working" ? 1000 : 4000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && $("link").hidden) refresh(); });

  function show() {
    const names = state.models.map(m => m.id);
    if (!names.includes(model)) model = (state.models.find(m => m.loaded) || state.models[0])?.id || "";
    const options = state.models.length ? state.models.map(m => `<option value="${esc(m.id)}">${esc(m.id)}</option>`).join("") : `<option value="">${state.engine ? "No models yet" : "The chat engine isn't running"}</option>`;
    if ($("model").dataset.was !== options) { $("model").innerHTML = $("model").dataset.was = options; }
    $("model").value = model;

    const p = state.picture, working = p.state === "working";
    const work = working ? state.work.filter(w => w.name !== "ComfyUI" || $("pictures").hidden) : state.work;
    $("work").hidden = !work.length;
    $("work").innerHTML = work.map(w => `<div><span>${esc(w.name)}: ${esc(w.detail)}</span><span>${w.percent == null ? "" : w.percent + "%"}</span></div>`).join("");

    $("making").hidden = !working;
    $("make").hidden = working;
    $("cancel").hidden = !working;
    if (working) {
      $("making-what").textContent = p.label;
      $("making-pct").textContent = p.percent == null ? "" : p.percent + "%";
      if (p.percent == null) $("making-bar").removeAttribute("value"); else $("making-bar").value = p.percent;
    }
    $("picture-error").hidden = p.state !== "error";
    if (p.state === "error") $("picture-error").textContent = p.label;
    if (p.state === "done" && p.key !== gallery[0]?.key) {
      gallery = [...p.pictures.map(n => ({ n, key: p.key, prompt: p.prompt })), ...gallery].slice(0, 30);
      store("gallery", gallery);
    }
    showGallery();
  }
  function showGallery() {
    const html = gallery.map((g, i) => `<figure><img src="picture/${Number(g.n)}?${encodeURIComponent(g.key)}" alt="${esc(g.prompt)}" loading="lazy" data-key="${esc(g.key)}"><figcaption><span class="dim">${esc(g.prompt)}</span><button type="button" data-keep="${i}"${g.kept ? " disabled" : ""}>${g.kept ? "Saved" : "Save on PC"}</button></figcaption></figure>`).join("")
      || (state?.picture.state === "working" ? "" : `<div class="empty"><h1>Make a picture on your PC</h1><p class="dim">${state?.canDraw === false ? "Make one picture in Images on your PC first. This page uses the same model and settings." : "It uses the model and settings from Images on your PC."}</p></div>`);
    if ($("gallery").dataset.was !== html) $("gallery").innerHTML = $("gallery").dataset.was = html;
  }
  // Pictures that weren't saved are gone once ComfyUI or the app restarts.
  $("gallery").addEventListener("error", async e => {
    if (e.target.tagName !== "IMG") return;
    const key = e.target.dataset.key;
    const r = await fetch(e.target.src).catch(() => null);
    if (r?.status !== 404) return;
    gallery = gallery.filter(g => g.key !== key);
    store("gallery", gallery);
    showGallery();
  }, true);
  $("gallery").onclick = async e => {
    const g = gallery[e.target.dataset.keep];
    if (!g) return;
    e.target.disabled = true;
    try {
      await call("picture/keep", { number: g.n, key: g.key });
      g.kept = true;
      store("gallery", gallery);
      showGallery();
    } catch (err) {
      e.target.disabled = false;
      $("picture-error").textContent = said(err);
      $("picture-error").hidden = false;
    }
  };
  $("draw").onsubmit = async e => {
    e.preventDefault();
    try {
      $("make").disabled = true;
      await call("picture", { prompt: $("idea").value });
      $("pictures").querySelector(".scroll").scrollTop = 0;
      await refresh();
    } catch (err) {
      $("picture-error").textContent = said(err);
      $("picture-error").hidden = false;
    } finally { $("make").disabled = false; }
  };
  $("cancel").onclick = () => call("picture/stop", {}).then(refresh, refresh);

  // ---------- chat ----------
  const pane = $("messages");
  const bubble = m => m.role === "user" ? esc(m.content)
    : (m.content ? toHtml(m.content) : m.error ? "" : `<p class="dim">${m.thinking ? "Thinking" : "Waiting for your PC"}…</p>`) + (m.error ? `<p class="bad" role="alert">${esc(m.error)}</p>` : "");
  function showChat() {
    pane.innerHTML = messages.map(m => `<div class="msg ${m.role === "user" ? "user" : ""}">${bubble(m)}</div>`).join("")
      || `<div class="empty"><h1>Ask your own AI</h1><p class="dim">The model runs on your PC. This chat is kept on this phone.</p></div>`;
    pane.scrollTop = pane.scrollHeight;
  }
  $("ask").onsubmit = async e => {
    e.preventDefault();
    const text = $("prompt").value.trim();
    if (!text || aborter) return;
    const m = { role: "assistant", content: "" };
    messages.push({ role: "user", content: text }, m);
    $("prompt").value = "";
    store("messages", messages);
    showChat();
    aborter = new AbortController();
    $("send").hidden = true; $("stop").hidden = false;
    const update = () => {
      if (messages.at(-1) !== m) return;      // a new chat was started
      const atEnd = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
      if (pane.lastElementChild) pane.lastElementChild.innerHTML = bubble(m);
      if (atEnd) pane.scrollTop = pane.scrollHeight;
    };
    try {
      // A question without an answer is left out: many models refuse two questions in a row.
      const sent = messages.slice(0, -1).filter((x, i) => x.content && (x.role === "assistant" || messages[i + 1] === m || messages[i + 1].content)).map(({ role, content }) => ({ role, content }));
      const reader = (await call("chat", { model, messages: sent }, aborter.signal)).body.getReader(), decoder = new TextDecoder();
      let buffer = "", ended = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          if (line.trim() === "data: [DONE]") { ended = true; continue; }
          const d = JSON.parse(line.slice(5));
          if (d.error) throw new Error(d.error.message || "The model stopped.");
          const delta = d.choices?.[0]?.delta || {};
          if (delta.reasoning_content) m.thinking = true;
          if (delta.content) m.content += delta.content;
        }
        update();
      }
      if (!ended) throw new TypeError();
      if (!m.content) m.error = "The model gave no answer. Try again.";
    } catch (err) {
      if (err.name !== "AbortError") m.error = said(err);
      else if (!m.content) m.error = "Stopped.";
    }
    aborter = null;
    $("send").hidden = false; $("stop").hidden = true;
    update();
    store("messages", messages);
  };
  $("stop").onclick = () => aborter?.abort();
  $("new").onclick = () => {
    if (messages.length && !confirm("Start a new chat? This one is deleted from your phone.")) return;
    aborter?.abort();
    messages = [];
    store("messages", messages);
    showChat();
  };
  $("model").onchange = e => { model = e.target.value; store("model", model); };

  document.querySelector("nav").onclick = e => {
    const tab = e.target.dataset.tab;
    if (!tab) return;
    document.documentElement.dataset.tab = tab;
    $("chat").hidden = tab !== "chat"; $("pictures").hidden = tab !== "pictures";
    document.querySelector("header").hidden = tab !== "chat";
    document.querySelectorAll("nav button").forEach(b => b.setAttribute("aria-pressed", b === e.target));
    if (state) show();
  };

  showChat();
  // The square code on the PC holds the link code after #, which browsers never send to a server.
  const code = location.hash.slice(1);
  if (code) {
    history.replaceState(null, "", location.pathname);
    $("code").value = code;
    showLink();
  } else refresh();
})();
