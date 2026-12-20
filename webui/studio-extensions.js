(() => {
  const DEFAULT_PERSONAS = [
    { id: "default", name: "Default", temp: 0.7, max: 2048, prompt: "" },
    { id: "coder", name: "Coder Pro", temp: 0.2, max: 4096, prompt: "You are a senior software architect. Write clean, production-ready code with zero fluff." },
    { id: "analyst", name: "Document Analyst", temp: 0.3, max: 2048, prompt: "Answer strictly using the provided Knowledge Library context. Cite filenames when possible." }
  ];

  const load = (k, d) => JSON.parse(localStorage.getItem(k) || "null") || d;
  const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

  let personas = load("studio_personas", DEFAULT_PERSONAS);
  let libraries = [];
  // Choosing or editing a persona sets the Temp and Max sliders; moving a slider afterwards wins.
  let slidersFor = "";
  function syncSliders(p) {
    const key = [p.id, p.temp, p.max].join();
    if (key === slidersFor) return;
    slidersFor = key;
    for (const [id, v] of [["temp", p.temp], ["max", p.max]]) {
      const s = document.getElementById(id);
      if (s) { s.value = v; s.dispatchEvent(new Event("input")); }
    }
  }
  let activePersonaId = localStorage.getItem("studio_active_persona") || "default";
  let activeLibIds = load("studio_active_libs", []);
  let openLibIds = new Set();
  let telemetry = { status: "IDLE", tokPerSec: "0.0", tokens: 0, model: "local-model" };
  window.strataTelemetry = telemetry;

  // IndexedDB wrapper for large screenshot & document libraries
  const dbReady = new Promise((resolve) => {
    const req = indexedDB.open("StrataStudioDB", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });

  async function loadLibsDB() {
    const db = await dbReady;
    if (!db) { libraries = load("studio_libraries", []); return; }
    return new Promise((res) => {
      const tx = db.transaction("kv", "readonly").objectStore("kv").get("libraries");
      tx.onsuccess = () => {
        libraries = tx.result || load("studio_libraries", []);
        res();
      };
      tx.onerror = () => { libraries = []; res(); };
    });
  }

  async function saveLibsDB() {
    const db = await dbReady;
    if (!db) { save("studio_libraries", libraries); return; }
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(libraries, "libraries");
  }

  async function readLibraryFile(file) {
    if (file.type.startsWith("image/")) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
          URL.revokeObjectURL(img.src);
          resolve({
            name: file.name,
            isImage: true,
            dataUrl: canvas.toDataURL("image/jpeg", 0.85),
            text: `[Screenshot Reference: ${file.name}]`
          });
        };
        img.src = URL.createObjectURL(file);
      });
    }
    return { name: file.name, isImage: false, text: await file.text() };
  }

  const strataCSS = `
    :root {
      --s-bg: #0b0d10; --s-panel: #111419; --s-border: #222730;
      --s-mint: #2ee59d; --s-cyan: #38bdf8; --s-text: #e2e8f0; --s-muted: #64748b;
      --s-mono: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body, html { background: var(--s-bg) !important; color: var(--s-text) !important; font-family: 'Inter', system-ui, sans-serif !important; }
    aside, [class*="sidebar"] { background: var(--s-panel) !important; border-right: 1px solid var(--s-border) !important; }
    header, [class*="header"], [class*="topbar"] { background: var(--s-panel) !important; border-bottom: 1px solid var(--s-border) !important; padding-top: 34px !important; }
    button { border-radius: 5px !important; font-family: var(--s-mono) !important; font-size: 12px !important; border: 1px solid var(--s-border) !important; background: #161a22 !important; color: var(--s-text) !important; }
    button:hover { border-color: var(--s-mint) !important; color: var(--s-mint) !important; }
    textarea, input[type="text"] { background: var(--s-panel) !important; border: 1px solid var(--s-border) !important; border-radius: 6px !important; color: #f8fafc !important; font-family: var(--s-mono) !important; font-size: 13px !important; }
    textarea:focus, input[type="text"]:focus { border-color: var(--s-mint) !important; outline: none !important; box-shadow: none !important; }
    pre, code { background: #08090c !important; border: 1px solid var(--s-border) !important; border-radius: 6px !important; font-family: var(--s-mono) !important; }
    #strata-hud { position: fixed; top: 0; left: 0; right: 0; height: 30px; z-index: 9998; background: #0d1015; border-bottom: 1px solid var(--s-border); display: flex; align-items: center; justify-content: space-between; padding: 0 14px; font-family: var(--s-mono); font-size: 11.5px; }
    .s-pill { padding: 2px 7px; border-radius: 4px; background: rgba(46,229,157,0.12); color: var(--s-mint); border: 1px solid rgba(46,229,157,0.3); }
    .s-btn-inline { background: #161a22; border: 1px solid var(--s-border); color: var(--s-text); padding: 2px 9px; border-radius: 4px; cursor: pointer; font-family: var(--s-mono); font-size: 11px; }
    .s-btn-inline:hover { border-color: var(--s-mint); color: var(--s-mint); }
    #st-modal { display: none; position: fixed; inset: 0; background: rgba(5,7,10,0.82); z-index: 10000; align-items: center; justify-content: center; }
    .st-card { background: var(--s-panel); border: 1px solid var(--s-border); border-radius: 8px; width: 640px; max-width: 94vw; font-family: var(--s-mono); overflow: hidden; }
    .st-head, .st-tabs { display: flex; align-items: center; border-bottom: 1px solid var(--s-border); padding: 10px 16px; gap: 10px; }
    .st-tab { background: none !important; border: none !important; color: var(--s-muted) !important; cursor: pointer; padding: 4px 8px; }
    .st-tab.active { color: var(--s-mint) !important; border-bottom: 2px solid var(--s-mint) !important; }
    .st-body { padding: 16px; display: flex; flex-direction: column; gap: 10px; max-height: 75vh; overflow-y: auto; }
    .st-in, .st-sel, .st-ta { background: var(--s-bg); border: 1px solid var(--s-border); color: var(--s-text); padding: 7px 9px; border-radius: 5px; font-family: var(--s-mono); font-size: 12px; }
  `;
  function retrieveContext(query, maxChars = 6000) {
    const activeLibs = libraries.filter(l => activeLibIds.includes(l.id));
    if (!activeLibs.length) return "";
    const terms = query.toLowerCase().split(/\W+/).filter(w => w.length > 2);
    const scored = [];
    for (const lib of activeLibs) {
      for (const f of lib.files) {
        if (f.isImage) continue;
        for (const c of f.text.split(/\n{2,}/)) {
          const low = c.toLowerCase();
          const score = terms.reduce((acc, t) => acc + (low.includes(t) ? 1 : 0), 0);
          if (score > 0 || f.text.length < 1500) scored.push({ score, source: `${lib.name}/${f.name}`, text: c.trim() });
        }
      }
    }
    scored.sort((a, b) => b.score - a.score);
    let out = "", used = 0;
    for (const item of scored) {
      const block = `[Source: ${item.source}]\n${item.text}\n\n`;
      if (used + block.length > maxChars) break;
      out += block; used += block.length;
    }
    return out;
  }

  const origFetch = window.fetch;
  window.fetch = async (url, opts = {}) => {
    if (typeof url === "string" && url.includes("/v1/chat/completions") && opts.body) {
      const body = JSON.parse(opts.body);
      const persona = personas.find(p => p.id === activePersonaId);
      const lastUser = [...(body.messages || [])].reverse().find(m => m.role === "user");
      const queryStr = typeof lastUser?.content === "string" ? lastUser.content : "";
      const kbContext = retrieveContext(queryStr);
      const sysParts = [persona?.prompt, kbContext ? "=== KNOWLEDGE LIBRARY ===\n" + kbContext : ""].filter(Boolean);

      if (sysParts.length) {
        const sysMsg = { role: "system", content: sysParts.join("\n\n") };
        body.messages = body.messages?.[0]?.role === "system"
          ? [{ role: "system", content: sysParts.join("\n\n") + "\n\n" + body.messages[0].content }, ...body.messages.slice(1)]
          : [sysMsg, ...(body.messages || [])];
      }

      const activeImgs = libraries
        .filter(l => activeLibIds.includes(l.id))
        .flatMap(l => l.files.filter(f => f.isImage && f.dataUrl));

      if (activeImgs.length && body.messages?.length) {
        const lastIdx = body.messages.map(m => m.role).lastIndexOf("user");
        if (lastIdx !== -1) {
          const prev = body.messages[lastIdx].content;
          const textPart = typeof prev === "string" ? [{ type: "text", text: prev }] : prev;
          body.messages[lastIdx].content = [
            ...textPart,
            ...activeImgs.map(im => ({ type: "image_url", image_url: { url: im.dataUrl } }))
          ];
        }
      }

      opts.body = JSON.stringify(body);
      telemetry.status = "GENERATING"; telemetry.tokens = 0;
      let t0 = 0;
      const idle = () => { telemetry.status = "IDLE"; window.dispatchEvent(new Event("strata-tick")); };
      window.dispatchEvent(new Event("strata-tick"));
      let res;
      try { res = await origFetch(url, opts); } catch (e) { idle(); throw e; }

      if (res.body && body.stream) {
        const reader = res.body.getReader();
        const stream = new ReadableStream({
          async start(ctrl) {
            while (true) {
              let done, value;
              try { ({ done, value } = await reader.read()); } catch (e) { idle(); ctrl.error(e); break; }
              if (done) { idle(); ctrl.close(); break; }
              const txt = new TextDecoder().decode(value);
              const chunks = (txt.match(/"(?:reasoning_)?content":\s*"/g) || []).length;
              if (chunks) {
                t0 ||= performance.now(); // from the first token, so reading the prompt does not count
                telemetry.tokens += chunks;
                telemetry.tokPerSec = (telemetry.tokens / Math.max(0.5, (performance.now() - t0) / 1000)).toFixed(1);
                window.dispatchEvent(new Event("strata-tick"));
              }
              const exact = txt.match(/"predicted_per_second":\s*([\d.]+)/); // the server's own figure, sent at the end
              if (exact) telemetry.tokPerSec = Number(exact[1]).toFixed(1);
              ctrl.enqueue(value);
            }
          }
        });
        return new Response(stream, { headers: res.headers, status: res.status });
      }
      idle();
      return res;
    }
    return origFetch(url, opts);
  };
  async function mountUI() {
    await loadLibsDB();
    const style = document.createElement("style");
    style.textContent = strataCSS;
    document.head.appendChild(style);

    const hud = document.createElement("div");
    hud.id = "strata-hud";
    const modal = document.createElement("div");
    modal.id = "st-modal";
    modal.innerHTML = `
      <div class="st-card">
        <div class="st-head" style="justify-content:space-between">
          <span style="color:var(--s-mint)">STRATA // PERSONAS & LIBRARIES</span>
          <div style="display:flex;gap:6px">
            <button id="st-export" class="s-btn-inline">EXPORT JSON</button>
            <button id="st-import" class="s-btn-inline">IMPORT JSON</button>
            <input id="st-import-file" type="file" accept=".json" style="display:none">
            <button id="st-close" class="s-btn-inline">[ESC]</button>
          </div>
        </div>
        <div class="st-tabs">
          <button class="st-tab active" data-tab="personas">1 Personas</button>
          <button class="st-tab" data-tab="libs">2 Libraries</button>
        </div>
        <div id="st-pane-personas" class="st-body">
          <div style="display:flex;gap:6px">
            <select id="st-persona-sel" class="st-sel" style="flex:1"></select>
            <button id="st-persona-new" class="s-btn-inline">+ NEW</button>
            <button id="st-persona-del" class="s-btn-inline" style="color:#f87171">DEL</button>
          </div>
          <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:6px">
            <input id="st-p-name" class="st-in" placeholder="Name">
            <input id="st-p-temp" class="st-in" type="number" step="0.1" min="0" max="2" placeholder="Temp">
            <input id="st-p-max" class="st-in" type="number" step="256" placeholder="Max">
          </div>
          <textarea id="st-p-prompt" class="st-ta" rows="5" placeholder="System instructions..."></textarea>
          <button id="st-p-save" class="s-btn-inline" style="align-self:flex-end;border-color:var(--s-mint);color:var(--s-mint)">SAVE PRESET</button>
        </div>
        <div id="st-pane-libs" class="st-body" style="display:none">
          <div style="display:flex;gap:6px">
            <input id="st-lib-name" class="st-in" placeholder="Library name..." style="flex:1">
            <input id="st-lib-files" type="file" multiple accept=".txt,.md,.json,.csv,.py,.js,.ts,.cs,.ps1,.html,.png,.jpg,.jpeg,.webp" style="font-size:11px;max-width:180px">
            <button id="st-lib-add" class="s-btn-inline" style="border-color:var(--s-mint);color:var(--s-mint)">ADD</button>
          </div>
          <div id="st-lib-list" style="display:flex;flex-direction:column;gap:6px"></div>
        </div>
      </div>`;
    document.body.append(hud, modal);

    const updateHUD = () => {
      const cur = personas.find(p => p.id === activePersonaId) || personas[0] || DEFAULT_PERSONAS[0];
      syncSliders(cur);
      const stColor = telemetry.status === "GENERATING" ? "var(--s-mint)" : "var(--s-muted)";
      hud.innerHTML = `
        <div style="display:flex;align-items:center;gap:12px">
          <span style="color:var(--s-mint);font-weight:700">≡ STRATA</span>
          <span style="color:var(--s-muted)">127.0.0.1:8080</span>
          <span style="color:${stColor}">● [${telemetry.status}]</span>
          <span style="color:var(--s-cyan)">${telemetry.tokPerSec} tok/s</span>
          <span style="color:var(--s-muted)">${telemetry.tokens} tok</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="s-pill">${cur.name} (T:${cur.temp})</span>
          <span style="color:var(--s-muted)">LIBS: ${activeLibIds.length}</span>
          <button id="st-open" class="s-btn-inline">[CONFIGURE]</button>
        </div>`;
      hud.querySelector("#st-open").onclick = () => { renderPersonas(); renderLibs(); modal.style.display = "flex"; };
    };

    const sel = modal.querySelector("#st-persona-sel"), pName = modal.querySelector("#st-p-name");
    const pTemp = modal.querySelector("#st-p-temp"), pMax = modal.querySelector("#st-p-max"), pPrompt = modal.querySelector("#st-p-prompt");
    const renderPersonas = () => {
      sel.innerHTML = personas.map(p => `<option value="${p.id}" ${p.id === activePersonaId ? "selected" : ""}>${p.name} (T:${p.temp})</option>`).join("");
      const cur = personas.find(p => p.id === activePersonaId) || personas[0] || DEFAULT_PERSONAS[0];
      activePersonaId = cur.id; localStorage.setItem("studio_active_persona", activePersonaId);
      pName.value = cur.name; pTemp.value = cur.temp; pMax.value = cur.max; pPrompt.value = cur.prompt;
      updateHUD();
    };

    const renderLibs = () => {
      const list = modal.querySelector("#st-lib-list");
      list.innerHTML = libraries.length ? libraries.map(l => {
        const isOpen = openLibIds.has(l.id);
        return `
        <div style="background:var(--s-bg);border:1px solid var(--s-border);padding:8px 10px;border-radius:5px;font-size:12px;display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              <input type="checkbox" class="lib-active-cb" data-id="${l.id}" ${activeLibIds.includes(l.id) ? "checked" : ""}>
              <span>${l.name} <span style="color:var(--s-muted)">(${l.files.length} files)</span></span>
            </label>
            <div style="display:flex;gap:6px">
              <button data-edit="${l.id}" class="s-btn-inline">${isOpen ? "CLOSE" : "EDIT"}</button>
              <button data-del="${l.id}" class="s-btn-inline" style="color:#f87171">DEL</button>
            </div>
          </div>
          <div id="edit-box-${l.id}" style="display:${isOpen ? "flex" : "none"};flex-direction:column;gap:8px;border-top:1px solid var(--s-border);padding-top:8px">
            <div style="display:flex;gap:6px">
              <input data-rename="${l.id}" class="st-in" value="${l.name}" style="flex:1">
              <input data-addf="${l.id}" type="file" multiple accept=".txt,.md,.json,.csv,.py,.js,.ts,.cs,.ps1,.html,.png,.jpg,.jpeg,.webp" style="font-size:11px;max-width:170px">
              <button data-save="${l.id}" class="s-btn-inline" style="border-color:var(--s-mint);color:var(--s-mint)">SAVE</button>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="color:var(--s-muted);font-size:11px">Click filename to preview · Check files to delete</span>
              <button data-rm-sel="${l.id}" class="s-btn-inline" style="color:#f87171">DELETE SELECTED</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:4px">
              ${l.files.map((f, idx) => `
                <div style="display:flex;justify-content:space-between;align-items:center;background:#111419;padding:5px 8px;border-radius:4px">
                  <div style="display:flex;align-items:center;gap:8px;overflow:hidden">
                    <input type="checkbox" class="file-sel-cb-${l.id}" value="${idx}">
                    <span data-prev="${l.id}:${idx}" style="color:var(--s-cyan);cursor:pointer;text-decoration:underline;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${f.name}</span>
                  </div>
                  <span style="color:var(--s-muted);font-size:11px">${f.isImage ? "IMG" : f.text.length + " chars"}</span>
                </div>`).join("")}
            </div>
            <div id="prev-box-${l.id}" style="display:none;max-height:220px;overflow:auto;padding:8px;background:#08090c;border:1px solid var(--s-border);border-radius:5px;font-size:11px;color:#cbd5e1;white-space:pre-wrap"></div>
          </div>
        </div>`;
      }).join("") : "<span style='color:var(--s-muted);font-size:12px'>No libraries indexed.</span>";
      list.querySelectorAll(".lib-active-cb").forEach(cb => cb.onchange = () => {
        activeLibIds = cb.checked ? [...new Set([...activeLibIds, cb.dataset.id])] : activeLibIds.filter(x => x !== cb.dataset.id);
        save("studio_active_libs", activeLibIds); updateHUD();
      });
      list.querySelectorAll("button[data-edit]").forEach(b => b.onclick = () => {
        const id = b.dataset.edit;
        if (openLibIds.has(id)) openLibIds.delete(id); else openLibIds.add(id);
        renderLibs();
      });
      list.querySelectorAll("button[data-save]").forEach(b => b.onclick = async () => {
        const lib = libraries.find(x => x.id === b.dataset.save);
        if (!lib) return;
        const newName = modal.querySelector(`input[data-rename="${lib.id}"]`).value.trim();
        if (newName) lib.name = newName;
        const addInp = modal.querySelector(`input[data-addf="${lib.id}"]`);
        for (const f of addInp.files) lib.files.push(await readLibraryFile(f));
        await saveLibsDB(); renderLibs(); updateHUD();
      });
      list.querySelectorAll("button[data-rm-sel]").forEach(b => b.onclick = async () => {
        const lid = b.dataset.rmSel;
        const lib = libraries.find(x => x.id === lid);
        const checked = [...modal.querySelectorAll(`.file-sel-cb-${lid}:checked`)].map(c => Number(c.value));
        if (!lib || !checked.length) return;
        lib.files = lib.files.filter((_, i) => !checked.includes(i));
        await saveLibsDB(); renderLibs();
      });
      list.querySelectorAll("span[data-prev]").forEach(sp => sp.onclick = () => {
        const [lid, idx] = sp.dataset.prev.split(":");
        const lib = libraries.find(x => x.id === lid);
        const box = modal.querySelector(`#prev-box-${lid}`);
        if (!lib || !box) return;
        const file = lib.files[Number(idx)];
        if (box.style.display === "block" && box.dataset.cur === idx) { box.style.display = "none"; return; }
        box.dataset.cur = idx;
        if (file.isImage) {
          box.innerHTML = `<div style="margin-bottom:6px;color:var(--s-mint)">${file.name}</div><img src="${file.dataUrl}" style="max-width:100%;max-height:180px;border-radius:4px;border:1px solid var(--s-border)">`;
        } else {
          box.textContent = `=== ${file.name} ===\n\n` + file.text;
        }
        box.style.display = "block";
      });
      list.querySelectorAll("button[data-del]").forEach(b => b.onclick = async () => {
        libraries = libraries.filter(l => l.id !== b.dataset.del);
        activeLibIds = activeLibIds.filter(x => x !== b.dataset.del);
        openLibIds.delete(b.dataset.del);
        await saveLibsDB(); save("studio_active_libs", activeLibIds); renderLibs(); updateHUD();
      });
    };

    modal.querySelectorAll(".st-tab").forEach(t => t.onclick = () => {
      modal.querySelectorAll(".st-tab").forEach(x => x.classList.remove("active")); t.classList.add("active");
      modal.querySelector("#st-pane-personas").style.display = t.dataset.tab === "personas" ? "flex" : "none";
      modal.querySelector("#st-pane-libs").style.display = t.dataset.tab === "libs" ? "flex" : "none";
    });
    sel.onchange = () => { activePersonaId = sel.value; renderPersonas(); };
    modal.querySelector("#st-persona-new").onclick = () => {
      const id = "p_" + Date.now(); personas.push({ id, name: "Custom", temp: 0.7, max: 2048, prompt: "" });
      activePersonaId = id; save("studio_personas", personas); renderPersonas();
    };
    modal.querySelector("#st-persona-del").onclick = () => {
      if (personas.length <= 1) return;
      personas = personas.filter(p => p.id !== activePersonaId); activePersonaId = personas[0].id;
      save("studio_personas", personas); renderPersonas();
    };
    modal.querySelector("#st-p-save").onclick = () => {
      const cur = personas.find(p => p.id === activePersonaId);
      if (cur) { cur.name = pName.value.trim() || "Unnamed"; cur.temp = parseFloat(pTemp.value) || 0.7; cur.max = parseInt(pMax.value) || 2048; cur.prompt = pPrompt.value; }
      save("studio_personas", personas); renderPersonas();
    };
    modal.querySelector("#st-lib-add").onclick = async () => {
      const name = modal.querySelector("#st-lib-name").value.trim(), inp = modal.querySelector("#st-lib-files");
      if (!name || !inp.files.length) return;
      const files = []; for (const f of inp.files) files.push(await readLibraryFile(f));
      const id = "lib_" + Date.now(); libraries.push({ id, name, files }); activeLibIds.push(id); openLibIds.add(id);
      await saveLibsDB(); save("studio_active_libs", activeLibIds);
      modal.querySelector("#st-lib-name").value = ""; inp.value = ""; renderLibs(); updateHUD();
    };

    modal.querySelector("#st-export").onclick = () => {
      const data = JSON.stringify({ personas, libraries }, null, 2);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([data], { type: "application/json" }));
      a.download = "strata-presets-and-libraries.json";
      a.click();
    };
    const impInp = modal.querySelector("#st-import-file");
    modal.querySelector("#st-import").onclick = () => impInp.click();
    impInp.onchange = async () => {
      if (!impInp.files.length) return;
      try {
        const parsed = JSON.parse(await impInp.files[0].text());
        if (Array.isArray(parsed.personas)) { personas = parsed.personas; save("studio_personas", personas); }
        if (Array.isArray(parsed.libraries)) { libraries = parsed.libraries; await saveLibsDB(); }
        renderPersonas(); renderLibs(); updateHUD();
      } catch (e) { alert("Invalid JSON preset file."); }
      impInp.value = "";
    };

    const close = () => { modal.style.display = "none"; };
    modal.querySelector("#st-close").onclick = close;
    modal.onclick = e => { if (e.target === modal) close(); };
    window.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
    window.addEventListener("strata-tick", updateHUD);
    updateHUD();

    const cleanShaNodes = (realName) => {
      document.querySelectorAll("span, div, p, code").forEach(el => {
        if (el.children.length === 0 && /^sha256-[a-f0-9]{16,}/i.test(el.textContent.trim())) {
          el.textContent = realName;
        }
      });
    };
    fetch("/v1/models").then(r => r.json()).then(d => {
      const m = d?.data?.[0];
      const rawId = m?.id || "";
      const label = rawId.startsWith("sha256-") ? (m?.meta?.general?.name || rawId.slice(0, 14) + "…") : rawId.split(/[\\/]/).pop();
      if (label) {
        telemetry.model = label;
        setInterval(() => cleanShaNodes(label), 800);
        updateHUD();
      }
    }).catch(() => {});
  }

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", mountUI);
  } else {
    mountUI();
  }
})();
