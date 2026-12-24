// SL Multitasker: Coding workspace — local folder tree, editor, unified diff, AI coding chat with apply-patch,
// confirm-first terminal runner, sandboxed live HTML/JS preview, and Git status/diff/commit/branch tools.
(() => {
  // ---------- pure testable helpers ----------
  const LANG_MAP = {
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    ts: "typescript", tsx: "typescript",
    py: "python",
    html: "html", htm: "html",
    css: "css", scss: "css",
    json: "json",
    md: "markdown",
    ps1: "powershell",
    sh: "bash", bash: "bash",
    yaml: "yaml", yml: "yaml",
    sql: "sql",
    rs: "rust", go: "go", java: "java", c: "c", cpp: "cpp", h: "c", cs: "csharp",
  };

  function detectLanguage(filePath = "") {
    const fn = String(filePath || "").toLowerCase();
    const dot = fn.lastIndexOf(".");
    if (dot < 0) return "text";
    return LANG_MAP[fn.slice(dot + 1)] || "text";
  }

  function isRiskyCommand(cmd = "") {
    const s = String(cmd || "").trim();
    const patterns = [
      { re: /\brm\s+(-[a-z]*[rf][a-z]*|--recursive|--force)\b/i, reason: "Deletes files recursively or forcefully" },
      { re: /\b(del|erase)\s+\/[sqf]/i, reason: "Deletes files quietly/recursively (Windows)" },
      { re: /\b(rmdir|rd)\s+\/s/i, reason: "Removes directory tree (Windows)" },
      { re: /\bremove-item\b.*-(recurse|force)/i, reason: "Deletes files recursively/forcefully (PowerShell)" },
      { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+.*(-f|--force))/i, reason: "Destructive Git history or working-tree change" },
      { re: /\b(format|diskpart|mkfs|dd\s+if=)\b/i, reason: "Low-level disk or formatting command" },
      { re: /\b(curl|wget|iwr|invoke-webrequest)\b.*\|\s*(sh|bash|iex|powershell|pwsh)/i, reason: "Downloads and executes remote script" },
      { re: /\bsudo\b/i, reason: "Runs with elevated administrator privileges" },
      { re: /\b(shutdown|reboot|taskkill\s+\/f|kill\s+-9)\b/i, reason: "Terminates processes or shuts down system" },
    ];
    for (const p of patterns) {
      if (p.re.test(s)) return { risky: true, reason: p.reason };
    }
    return { risky: false, reason: "" };
  }

  function computeUnifiedDiff(oldText = "", newText = "", filePath = "file", context = 3) {
    const a = String(oldText).replace(/\r\n/g, "\n").split("\n");
    const b = String(newText).replace(/\r\n/g, "\n").split("\n");
    if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") {
      return { diff: "", added: 0, removed: 0, hunks: [] };
    }
    // Simple prefix/suffix trim + bounded LCS so large files stay snappy
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length - 1, endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
    if (start > endA && start > endB) {
      return { diff: "", added: 0, removed: 0, hunks: [] };
    }
    const midA = a.slice(start, endA + 1);
    const midB = b.slice(start, endB + 1);
    const ops = [];
    // Bounded DP for middle window; fallback to replace block if very large
    if (midA.length * midB.length <= 60000) {
      const m = midA.length, n = midB.length;
      const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < m && j < n) {
        if (midA[i] === midB[j]) { ops.push({ t: " ", s: midA[i] }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: "-", s: midA[i] }); i++; }
        else { ops.push({ t: "+", s: midB[j] }); j++; }
      }
      while (i < m) ops.push({ t: "-", s: midA[i++] });
      while (j < n) ops.push({ t: "+", s: midB[j++] });
    } else {
      for (const s of midA) ops.push({ t: "-", s });
      for (const s of midB) ops.push({ t: "+", s });
    }
    let added = 0, removed = 0;
    for (const o of ops) { if (o.t === "+") added++; else if (o.t === "-") removed++; }
    const preStart = Math.max(0, start - context);
    const postEnd = Math.min(a.length, endA + 1 + context);
    const pre = a.slice(preStart, start).map(s => " " + s);
    const post = a.slice(endA + 1, postEnd).map(s => " " + s);
    const body = ops.map(o => o.t + o.s);
    const oldLen = pre.length + midA.length + post.length;
    const newLen = pre.length + midB.length + post.length;
    const header = [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ -${preStart + 1},${oldLen} +${preStart + 1},${newLen} @@`,
    ];
    const diff = [...header, ...pre, ...body, ...post].join("\n");
    return { diff, added, removed, hunks: [{ oldStart: preStart + 1, oldLen, newStart: preStart + 1, newLen }] };
  }

  function applyUnifiedPatch(originalText = "", patchText = "") {
    const src = String(originalText).replace(/\r\n/g, "\n").split("\n");
    const lines = String(patchText).replace(/\r\n/g, "\n").split("\n");
    const hunks = [];
    let cur = null;
    for (const line of lines) {
      const m = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
      if (m) {
        if (cur) hunks.push(cur);
        cur = {
          oldStart: parseInt(m[1], 10),
          oldRem: m[2] != null ? parseInt(m[2], 10) : 1,
          newRem: m[4] != null ? parseInt(m[4], 10) : 1,
          lines: [],
        };
        continue;
      }
      if (!cur) continue;
      if (line.startsWith("\\ No newline")) continue;
      const inHunk = cur.oldRem > 0 || cur.newRem > 0;
      if (!inHunk && (line.startsWith("diff ") || line.startsWith("--- ") || line.startsWith("+++ "))) {
        hunks.push(cur); cur = null; continue;
      }
      if (line.startsWith(" ") || line.startsWith("+") || line.startsWith("-")) {
        cur.lines.push(line);
        if (line.startsWith(" ")) { cur.oldRem--; cur.newRem--; }
        else if (line.startsWith("-")) { cur.oldRem--; }
        else if (line.startsWith("+")) { cur.newRem--; }
      } else if (line.startsWith("diff ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
        hunks.push(cur); cur = null;
      }
    }
    if (cur) hunks.push(cur);
    if (!hunks.length) throw new Error("No unified diff hunks (@@ ... @@) found in patch.");

    const out = [...src];
    let delta = 0;
    for (const h of hunks) {
      const expected = h.lines.filter(l => !l.startsWith("+")).map(l => l.slice(1));
      const replacement = h.lines.filter(l => !l.startsWith("-")).map(l => l.slice(1));
      let idx = Math.max(0, h.oldStart - 1 + delta);
      const matchesAt = pos => {
        if (pos < 0 || pos + expected.length > out.length) return false;
        for (let k = 0; k < expected.length; k++) {
          if (out[pos + k] !== expected[k]) return false;
        }
        return true;
      };
      if (!matchesAt(idx)) {
        // Search nearby window (+/- 25 lines) for small line-number drift
        let found = -1;
        for (let off = 1; off <= 25; off++) {
          if (matchesAt(idx - off)) { found = idx - off; break; }
          if (matchesAt(idx + off)) { found = idx + off; break; }
        }
        if (found < 0) {
          throw new Error(`Patch context did not match around line ${h.oldStart}. Refresh the file and try again.`);
        }
        idx = found;
      }
      out.splice(idx, expected.length, ...replacement);
      delta += replacement.length - expected.length;
    }
    return out.join("\n");
  }

  function parseCodeBlocks(markdown = "") {
    const out = [];
    const re = /```([^\n`]*)\n([\s\S]*?)```/g;
    let m;
    while ((m = re.exec(String(markdown || "")))) {
      const meta = (m[1] || "").trim();
      const parts = meta.split(/\s+/).filter(Boolean);
      const lang = (parts[0] || "text").toLowerCase();
      let hintPath = parts.slice(1).join(" ").trim();
      const code = m[2].replace(/\n$/, "");
      if (!hintPath && lang === "diff") {
        const pm = code.match(/^\+\+\+\s+b\/(.+)$/m);
        if (pm) hintPath = pm[1].trim();
      }
      if (!hintPath) {
        const firstLine = code.split("\n")[0] || "";
        const cm = firstLine.match(/^(?:\/\/|#|<!--)\s*(?:file:|path:)?\s*([\w./-]+\.[A-Za-z0-9]+)/i);
        if (cm) hintPath = cm[1].trim();
      }
      out.push({ lang, code, hintPath, isDiff: lang === "diff" || /^@@\s+-\d+/m.test(code) });
    }
    return out;
  }

  function buildCodingMessages({ question = "", history = [], activeFile = null, selection = "", extraFiles = [], gitDiff = "" } = {}) {
    const sys = [
      "You are an expert senior software engineer inside SL Multitasker.",
      "Give concise, accurate answers. When proposing edits to an existing file, prefer a clean unified diff inside a ```diff fenced block (with --- a/path, +++ b/path, and @@ hunks) OR a complete replacement code block tagged with the file path.",
      "Never fabricate file contents that were not provided.",
    ].join(" ");
    const ctxParts = [];
    if (activeFile?.path) {
      ctxParts.push(`### Active file: ${activeFile.path}\n\`\`\`${detectLanguage(activeFile.path)}\n${String(activeFile.content || "").slice(0, 18000)}\n\`\`\``);
    }
    if (selection && selection.trim()) {
      ctxParts.push(`### Selected lines\n\`\`\`\n${selection.slice(0, 6000)}\n\`\`\``);
    }
    for (const f of extraFiles || []) {
      if (!f?.path || f.path === activeFile?.path) continue;
      ctxParts.push(`### Reference file: ${f.path}\n\`\`\`${detectLanguage(f.path)}\n${String(f.content || "").slice(0, 8000)}\n\`\`\``);
    }
    if (gitDiff && gitDiff.trim()) {
      ctxParts.push(`### Current Git diff\n\`\`\`diff\n${gitDiff.slice(0, 8000)}\n\`\`\``);
    }
    const msgs = [{ role: "system", content: sys }];
    for (const h of (history || []).slice(-10)) {
      if (h?.role && h?.content) msgs.push({ role: h.role, content: String(h.content) });
    }
    const userText = ctxParts.length ? `${ctxParts.join("\n\n")}\n\n---\n${question}` : question;
    msgs.push({ role: "user", content: userText });
    return msgs;
  }

  function safePreviewDoc(code = "", lang = "html") {
    const body = String(code || "");
    if (lang === "html" || /<html|<!doctype/i.test(body)) return body;
    if (lang === "css") return `<!doctype html><html><head><style>${body}</style></head><body><div class="preview">CSS preview loaded</div></body></html>`;
    if (lang === "javascript" || lang === "typescript") {
      const safeJs = body.replace(/<\/script/gi, "<\\/script");
      return `<!doctype html><html><head><style>body{font-family:ui-monospace,monospace;background:#0e1217;color:#dbe7f3;padding:14px;margin:0}pre{white-space:pre-wrap;margin:6px 0}</style></head><body><pre id="out"></pre><script>const out=document.getElementById("out");const log=(...a)=>{out.textContent+=a.map(x=>typeof x==="object"?JSON.stringify(x,null,2):String(x)).join(" ")+"\\n";};console.log=log;console.error=(...a)=>log("ERROR:",...a);try{${safeJs}}catch(e){log("ERROR:",e.message);}</script></body></html>`;
    }
    return `<!doctype html><html><body style="font-family:system-ui;background:#0e1217;color:#cbd5e1;padding:16px">Open an HTML, CSS, or JS file to preview it live.</body></html>`;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      detectLanguage,
      isRiskyCommand,
      computeUnifiedDiff,
      applyUnifiedPatch,
      parseCodeBlocks,
      buildCodingMessages,
      safePreviewDoc,
    };
  }
  if (typeof document === "undefined") return;

  // ---------- browser UI ----------
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const helper = (p, body) => window.SLMultitaskerModels ? window.SLMultitaskerModels.helper(p, body) : Promise.reject(new Error("Local helper unavailable"));
  const toast = msg => window.SLMultitasker?.toast?.(msg);
  const estTok = s => window.SLMultitasker?.estimateTokens ? window.SLMultitasker.estimateTokens(s) : Math.ceil(String(s || "").length / 4);

  const state = {
    workspace: { root: "", name: "", recent: [], scripts: {}, isGit: false, unsupported: false },
    tree: [],
    railTab: "files",     // files | search | git
    centerTab: "code",    // code | diff | preview
    tabs: [],             // [{ path, content, original, dirty, lang, scratch }]
    activePath: "",
    pinned: [],           // extra rel paths attached to AI chat
    git: { isGit: false, branch: "", branches: [], files: [] },
    diffView: { title: "", diff: "", added: 0, removed: 0 },
    chat: [],             // [{ role, content, blocks }]
    chatWriting: false,
    cmdHistory: [],
    cmdIdx: -1,
    execJobId: "",
    execTimer: 0,
    previewMobile: false,
    helperOnline: true,
    pendingDiffAction: null,
    pendingCmd: "",
  };

  try { state.cmdHistory = JSON.parse(localStorage.getItem("sl_multitasker_code_cmd_hist") || "[]").slice(0, 40); } catch {}
  const saveCmdHist = () => { try { localStorage.setItem("sl_multitasker_code_cmd_hist", JSON.stringify(state.cmdHistory.slice(0, 40))); } catch {} };

  function ensureScratchpad() {
    if (!state.tabs.length) {
      state.tabs.push({
        path: "scratchpad.html",
        content: `<!doctype html>\n<html>\n<head>\n  <style>\n    body { font-family: system-ui; background: #0e1217; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; }\n    button { background: #2ee59d; color: #052014; border: 0; border-radius: 8px; padding: 10px 18px; font-weight: 600; cursor: pointer; }\n  </style>\n</head>\n<body>\n  <div>\n    <h2>SL Multitasker Sandbox</h2>\n    <button onclick="this.textContent='Clicked! ' + new Date().toLocaleTimeString()">Test click</button>\n  </div>\n</body>\n</html>`,
        original: "",
        dirty: false,
        lang: "html",
        scratch: true,
      });
      state.activePath = "scratchpad.html";
    }
  }

  function activeTab() {
    return state.tabs.find(t => t.path === state.activePath) || null;
  }

  function renderDiffLines(diffText) {
    if (!diffText) return `<div class="dim" style="padding:14px">No differences to show.</div>`;
    return diffText.split("\n").map(line => {
      const cls = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") ? "df-meta"
        : line.startsWith("@@") ? "df-hunk"
        : line.startsWith("+") ? "df-add"
        : line.startsWith("-") ? "df-del" : "df-ctx";
      return `<div class="${cls}">${esc(line || " ")}</div>`;
    }).join("");
  }

  async function refreshWorkspace() {
    try {
      const ws = await helper("/code/workspace");
      state.workspace = ws;
      state.helperOnline = !ws.unsupported;
      if (ws.root && !ws.unsupported) {
        await Promise.all([refreshTree(), refreshGit()]);
      } else {
        state.tree = [];
        ensureScratchpad();
      }
    } catch {
      state.helperOnline = false;
      ensureScratchpad();
    }
    renderAll();
  }

  async function refreshTree() {
    if (!state.workspace.root || !state.helperOnline) return;
    try {
      const r = await helper("/code/tree");
      state.tree = r.entries || [];
    } catch { state.tree = []; }
    renderRail();
  }

  async function refreshGit() {
    if (!state.workspace.root || !state.helperOnline) return;
    try {
      state.git = await helper("/code/git/status");
    } catch {
      state.git = { isGit: false, branch: "", branches: [], files: [] };
    }
    renderRail();
  }

  async function openFile(relPath, jumpLine = 0) {
    const existing = state.tabs.find(t => t.path === relPath);
    if (existing) {
      state.activePath = relPath;
      state.centerTab = "code";
      renderEditor();
      if (jumpLine > 0) focusLine(jumpLine);
      return;
    }
    try {
      const data = await helper(`/code/file?path=${encodeURIComponent(relPath)}`);
      state.tabs.push({ path: data.path, content: data.content, original: data.content, dirty: false, lang: detectLanguage(data.path), scratch: false });
      state.activePath = data.path;
      state.centerTab = "code";
      renderEditor();
      renderChatContext();
      if (jumpLine > 0) focusLine(jumpLine);
    } catch (err) {
      toast("Could not open file: " + err.message);
    }
  }

  function focusLine(lineNo) {
    const ta = $("cd-editor");
    if (!ta) return;
    const lines = ta.value.split("\n");
    let pos = 0;
    for (let i = 0; i < Math.min(lineNo - 1, lines.length); i++) pos += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(pos, pos + (lines[lineNo - 1]?.length || 0));
  }

  function askConfirmDiff({ title, path, oldText, newText, onApply }) {
    const res = computeUnifiedDiff(oldText, newText, path);
    if (!res.diff && oldText === newText) { toast("No changes to save."); return; }
    state.pendingDiffAction = onApply;
    $("cd-diff-title").textContent = title || `Apply changes to ${path}`;
    $("cd-diff-stats").textContent = `${path} · +${res.added} / -${res.removed}`;
    $("cd-diff-body").innerHTML = renderDiffLines(res.diff || `--- a/${path}\n+++ b/${path}\n(New empty file)`);
    $("cd-diff-box").showModal();
  }

  function askConfirmCommand(cmd) {
    const clean = String(cmd || "").trim();
    if (!clean) return;
    if (!state.helperOnline || !state.workspace.root) {
      toast("Open a local project folder first (requires studio.py).");
      return;
    }
    const risk = isRiskyCommand(clean);
    state.pendingCmd = clean;
    $("cd-cmd-text").textContent = clean;
    $("cd-cmd-cwd").textContent = state.workspace.root;
    const warn = $("cd-cmd-risk");
    warn.hidden = !risk.risky;
    warn.textContent = risk.risky ? `⚠ Caution: ${risk.reason}` : "";
    $("cd-cmd-box").showModal();
  }

  let execStartAt = 0, execCmdLabel = "";
  function syncCodingTask(outcome) {
    if (!window.SLMultitaskerTasks) return;
    if (state.execJobId) {
      const s = execStartAt ? Math.max(0, Math.floor((Date.now() - execStartAt) / 1000)) : 0;
      window.SLMultitaskerTasks.set("coding", {
        active: true,
        indet: true,
        label: `${s}s`,
        detail: `Running "${execCmdLabel}" (${s}s)`,
      });
      return;
    }
    if (state.chatWriting) {
      const last = state.chat[state.chat.length - 1];
      const toks = last?.role === "assistant" ? Math.round((last.content || "").length / 3.8) : 0;
      window.SLMultitaskerTasks.set("coding", {
        active: true,
        indet: true,
        label: toks ? `${toks} tok` : "…",
        detail: toks ? `AI coding reply (${toks} tokens)` : "AI coding reply…",
      });
      return;
    }
    if (outcome === "done") window.SLMultitaskerTasks.set("coding", { active: false, done: true, percent: 100, label: "Done", detail: "Task finished" });
    else if (outcome === "error") window.SLMultitaskerTasks.set("coding", { active: false, error: true, label: "Failed", detail: "Command or AI task failed" });
    else window.SLMultitaskerTasks.clear("coding");
  }

  async function executeConfirmedCommand(cmd) {
    state.cmdHistory = [cmd, ...state.cmdHistory.filter(x => x !== cmd)].slice(0, 40);
    saveCmdHist();
    state.cmdIdx = -1;
    const out = $("cd-term-out"), badge = $("cd-term-badge"), stopBtn = $("cd-term-stop");
    out.textContent = `$ ${cmd}\n`;
    badge.textContent = "Running…";
    badge.style.color = "#38bdf8";
    stopBtn.hidden = false;
    execCmdLabel = cmd.length > 36 ? cmd.slice(0, 35) + "…" : cmd;
    execStartAt = Date.now();
    try {
      const res = await helper("/code/exec/start", { command: cmd });
      state.execJobId = res.id;
      syncCodingTask();
      clearInterval(state.execTimer);
      state.execTimer = setInterval(async () => {
        try {
          const poll = await helper(`/code/exec/poll?id=${encodeURIComponent(state.execJobId)}`);
          out.textContent = `$ ${cmd}\n${poll.output || ""}`;
          out.scrollTop = out.scrollHeight;
          if (poll.state !== "running") {
            clearInterval(state.execTimer);
            state.execJobId = "";
            stopBtn.hidden = true;
            const ok = poll.state === "done" && poll.exitCode === 0;
            badge.textContent = poll.state === "stopped" ? "Stopped" : `Exit ${poll.exitCode ?? "?"}`;
            badge.style.color = ok ? "#2ee59d" : poll.state === "stopped" ? "#fbbf24" : "#f87171";
            syncCodingTask(poll.state === "stopped" ? "clear" : ok ? "done" : "error");
            refreshTree();
            refreshGit();
          } else {
            syncCodingTask();
          }
        } catch {
          clearInterval(state.execTimer);
          state.execJobId = "";
          stopBtn.hidden = true;
          syncCodingTask("error");
        }
      }, 350);
    } catch (err) {
      out.textContent += `[error] ${err.message}\n`;
      badge.textContent = "Failed";
      badge.style.color = "#f87171";
      stopBtn.hidden = true;
      state.execJobId = "";
      syncCodingTask("error");
    }
  }

  function renderHeader() {
    const label = $("cd-ws-label");
    if (label) {
      label.textContent = state.workspace.root
        ? `${state.workspace.name} — ${state.workspace.root}`
        : state.helperOnline ? "No project folder open (scratchpad active)" : "Local helper offline — sandbox & scratchpad mode";
    }
    const presets = $("cd-term-presets");
    if (presets) {
      const entries = Object.keys(state.workspace.scripts || {});
      presets.innerHTML = entries.map(k => `<button type="button" class="chipbtn" data-preset="${esc(k)}">${esc(k)}</button>`).join("");
    }
    const qrun = $("cd-quick-run");
    if (qrun) {
      const scripts = state.workspace.scripts || {};
      const preferred = ["test", "lint", "build", "dev"].filter(k => scripts[k]);
      qrun.innerHTML = preferred.map(k => `<button type="button" class="quiet" data-qrun="${esc(k)}" title="Run ${esc(k)} (confirm first)">${esc(k[0].toUpperCase() + k.slice(1))}</button>`).join("");
    }
  }

  function renderRail() {
    const body = $("cd-rail-body");
    if (!body) return;
    document.querySelectorAll("#cd-rail-tabs button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.rail === state.railTab)));
    const filter = ($("cd-file-filter")?.value || "").trim().toLowerCase();

    if (state.railTab === "files") {
      if (!state.helperOnline || !state.workspace.root) {
        body.innerHTML = `<div class="dim" style="padding:10px;font-size:12.5px">${state.helperOnline ? "Click <b>Open Folder</b> above to browse local files." : "Start the local helper (<code>code-llm -chat</code>) to browse & edit local folders."}</div>`;
        return;
      }
      const gitMap = new Map((state.git.files || []).map(f => [f.path, f.code.trim() || "M"]));
      const list = state.tree.filter(e => !filter || e.path.toLowerCase().includes(filter));
      body.innerHTML = list.length ? list.map(e => {
        const depth = Math.max(0, e.path.split("/").length - 1);
        const name = e.path.split("/").pop();
        if (e.type === "dir") {
          return `<div class="cd-tree-dir" style="padding-left:${8 + depth * 12}px">▸ ${esc(name)}</div>`;
        }
        const st = gitMap.get(e.path) || "";
        const isAct = e.path === state.activePath;
        const isPin = state.pinned.includes(e.path);
        return `<div class="cd-tree-row ${isAct ? "active" : ""}" style="padding-left:${10 + depth * 12}px">
          <button type="button" class="cd-tree-file" data-open="${esc(e.path)}" title="${esc(e.path)}">${esc(name)}</button>
          ${st ? `<span class="cd-git-dot">${esc(st)}</span>` : ""}
          <button type="button" class="cd-pin ${isPin ? "on" : ""}" data-pin="${esc(e.path)}" title="${isPin ? "Remove from AI context" : "Pin to AI context"}">@</button>
        </div>`;
      }).join("") : `<div class="dim" style="padding:10px;font-size:12.5px">No files match filter.</div>`;
      return;
    }

    if (state.railTab === "search") {
      body.innerHTML = `
        <form id="cd-search-form" class="row" style="padding:6px">
          <input id="cd-search-q" type="text" class="grow" placeholder="Search text in workspace…" style="min-width:0">
          <button type="submit">Go</button>
        </form>
        <div id="cd-search-hits" class="dim" style="padding:6px;font-size:12px">Enter at least 2 characters.</div>`;
      $("cd-search-form")?.addEventListener("submit", async e => {
        e.preventDefault();
        const q = $("cd-search-q").value.trim();
        const hitsBox = $("cd-search-hits");
        if (q.length < 2) { hitsBox.textContent = "Enter at least 2 characters."; return; }
        hitsBox.textContent = "Searching…";
        try {
          const r = await helper(`/code/search?q=${encodeURIComponent(q)}`);
          hitsBox.innerHTML = r.hits?.length
            ? r.hits.map(h => `<button type="button" class="cd-hit" data-hit-path="${esc(h.path)}" data-hit-line="${h.line}"><b>${esc(h.path)}:${h.line}</b><small>${esc(h.text)}</small></button>`).join("")
            : "No matches found.";
        } catch (err) { hitsBox.textContent = err.message; }
      });
      return;
    }

    // Git tab
    if (!state.git?.isGit) {
      body.innerHTML = `<div class="dim" style="padding:10px;font-size:12.5px">${state.workspace.root ? "This folder is not a Git repository." : "Open a Git project folder to view status, diffs, branches, and commits."}</div>`;
      return;
    }
    const staged = state.git.files.filter(f => f.staged);
    const changed = state.git.files.filter(f => !f.staged);
    const branchOpts = (state.git.branches || []).map(b => `<option value="${esc(b)}" ${b === state.git.branch ? "selected" : ""}>${esc(b)}</option>`).join("");
    const fileItem = (f, isStaged) => `<div class="cd-git-row">
      <button type="button" class="cd-git-path" data-git-diff="${esc(f.path)}" data-git-staged="${isStaged ? "1" : "0"}" title="View diff">${esc(f.path)}</button>
      <span class="cd-git-dot">${esc(f.code.trim())}</span>
      <button type="button" class="quiet" data-git-act="${isStaged ? "unstage" : "stage"}" data-git-path="${esc(f.path)}" title="${isStaged ? "Unstage" : "Stage"}">${isStaged ? "−" : "+"}</button>
      ${!isStaged && f.code !== "??" ? `<button type="button" class="quiet" data-git-act="discard" data-git-path="${esc(f.path)}" title="Discard changes">↺</button>` : ""}
    </div>`;
    body.innerHTML = `
      <div style="padding:8px;display:flex;flex-direction:column;gap:8px">
        <div class="row">
          <select id="cd-git-branch" class="grow" aria-label="Git branch">${branchOpts}</select>
          <button type="button" id="cd-git-newbr" class="quiet" title="Create new branch">+ Branch</button>
        </div>
        <div class="row">
          <input id="cd-git-msg" type="text" class="grow" placeholder="Commit message…" style="min-width:0">
          <button type="button" id="cd-git-commit" class="main-btn" ${staged.length ? "" : "disabled"}>Commit</button>
        </div>
        <div class="cd-git-sec">
          <div class="row"><b class="grow">Staged (${staged.length})</b></div>
          ${staged.length ? staged.map(f => fileItem(f, true)).join("") : `<div class="dim">Nothing staged.</div>`}
        </div>
        <div class="cd-git-sec">
          <div class="row"><b class="grow">Changes (${changed.length})</b>${changed.length ? `<button type="button" class="quiet" data-git-act="stage" data-git-path=".">Stage all</button>` : ""}</div>
          ${changed.length ? changed.map(f => fileItem(f, false)).join("") : `<div class="dim">Working tree clean.</div>`}
        </div>
      </div>`;
  }

  function updateGutter() {
    const ta = $("cd-editor"), gut = $("cd-gutter");
    if (!ta || !gut) return;
    const count = Math.max(1, ta.value.split("\n").length);
    gut.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
  }

  function renderEditor() {
    const tabsEl = $("cd-tabs");
    if (tabsEl) {
      tabsEl.innerHTML = state.tabs.map(t => `<div class="cd-tab ${t.path === state.activePath ? "active" : ""}">
        <button type="button" class="cd-tab-open" data-tab="${esc(t.path)}">${esc(t.path.split("/").pop())}${t.dirty ? `<span class="cd-dirty">●</span>` : ""}</button>
        <button type="button" class="cd-tab-x" data-close-tab="${esc(t.path)}" aria-label="Close tab">×</button>
      </div>`).join("");
    }
    document.querySelectorAll("#cd-center-tabs button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.center === state.centerTab)));
    const codeWrap = $("cd-code-wrap"), diffWrap = $("cd-diff-wrap"), prevWrap = $("cd-preview-wrap");
    if (codeWrap) codeWrap.hidden = state.centerTab !== "code";
    if (diffWrap) diffWrap.hidden = state.centerTab !== "diff";
    if (prevWrap) prevWrap.hidden = state.centerTab !== "preview";

    const tab = activeTab();
    if ($("cd-save-btn")) $("cd-save-btn").disabled = !tab || tab.scratch || !tab.dirty;
    if ($("cd-del-btn")) $("cd-del-btn").disabled = !tab || tab.scratch || !state.helperOnline;

    if (state.centerTab === "code") {
      const ta = $("cd-editor");
      if (ta) {
        const val = tab ? tab.content : "";
        if (ta.value !== val) ta.value = val;
        ta.disabled = !tab;
        updateGutter();
      }
    } else if (state.centerTab === "diff") {
      const head = $("cd-diff-view-head"), body = $("cd-diff-view-body");
      if (tab && tab.dirty && !tab.scratch) {
        const d = computeUnifiedDiff(tab.original, tab.content, tab.path);
        head.textContent = `Unsaved edits: ${tab.path} (+${d.added} / -${d.removed})`;
        body.innerHTML = renderDiffLines(d.diff);
      } else if (state.diffView.diff) {
        head.textContent = state.diffView.title;
        body.innerHTML = renderDiffLines(state.diffView.diff);
      } else {
        head.textContent = tab ? `No unsaved changes in ${tab.path}` : "Diff view";
        body.innerHTML = `<div class="dim" style="padding:14px">Edit a file or click a Git change to inspect its unified diff.</div>`;
      }
    } else if (state.centerTab === "preview") {
      renderPreview();
    }
  }

  function renderPreview() {
    const frame = $("cd-preview-frame");
    if (!frame) return;
    const tab = activeTab();
    frame.style.width = state.previewMobile ? "390px" : "100%";
    frame.srcdoc = safePreviewDoc(tab ? tab.content : "", tab ? tab.lang : "html");
  }

  function renderChatContext() {
    const box = $("cd-ai-ctx");
    if (!box) return;
    const tab = activeTab();
    const parts = [];
    if (tab) parts.push(`<span class="chipbtn">${esc(tab.path.split("/").pop())}</span>`);
    for (const p of state.pinned) {
      if (p === tab?.path) continue;
      parts.push(`<button type="button" class="chipbtn" data-unpin="${esc(p)}" title="Click to detach">${esc(p.split("/").pop())} ×</button>`);
    }
    const totalChars = (tab?.content?.length || 0) + state.pinned.length * 1000;
    box.innerHTML = `${parts.join("")}<span class="dim" style="font-size:11px;margin-left:auto">~${estTok("x".repeat(totalChars))} tok</span>`;
  }

  function renderChat() {
    const box = $("cd-ai-log");
    if (!box) return;
    if (!state.chat.length) {
      box.innerHTML = `<div class="dim" style="font-size:12.5px;padding:10px">Ask your local model about the open file, ask for a bug fix, or click a quick action. Suggested diffs get a <b>Preview Diff → Apply</b> button.</div>`;
      return;
    }
    box.innerHTML = state.chat.map((m, mi) => {
      if (m.role === "user") {
        return `<div class="cd-msg user"><div class="cd-msg-text">${esc(m.content)}</div></div>`;
      }
      const blocks = parseCodeBlocks(m.content || "");
      const blocksHtml = blocks.map((b, bi) => `
        <div class="cd-code-card">
          <div class="row">
            <span class="mono dim grow" style="font-size:11px">${esc(b.isDiff ? "DIFF" : b.lang.toUpperCase())}${b.hintPath ? " · " + esc(b.hintPath) : ""}</span>
            <button type="button" class="quiet" data-copy-blk="${mi}:${bi}">Copy</button>
            <button type="button" class="quiet" data-apply-blk="${mi}:${bi}">${b.isDiff ? "Preview & Apply Patch" : "Preview & Apply"}</button>
          </div>
          <pre class="mono">${esc(b.code)}</pre>
        </div>`).join("");
      const plainText = String(m.content || "").replace(/```[\s\S]*?```/g, "").trim();
      return `<div class="cd-msg assistant">${plainText ? `<div class="cd-msg-text">${esc(plainText)}</div>` : ""}${blocksHtml}</div>`;
    }).join("");
    box.scrollTop = box.scrollHeight;
  }

  async function askCodingAI(question, action = "") {
    if (state.chatWriting) return;
    const model = window.SLMultitaskerModels?.getActiveModel?.() || "";
    if (!model) { toast("Choose a model at the top first."); return; }
    const q = String(question || "").trim();
    if (!q) return;
    const tab = activeTab();
    const ta = $("cd-editor");
    const selection = ta && ta.selectionEnd > ta.selectionStart ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : "";
    const extraFiles = [];
    for (const p of state.pinned.slice(0, 4)) {
      if (p === tab?.path) continue;
      const open = state.tabs.find(t => t.path === p);
      if (open) extraFiles.push({ path: open.path, content: open.content });
      else try { extraFiles.push(await helper(`/code/file?path=${encodeURIComponent(p)}`)); } catch {}
    }
    let gitDiff = "";
    if (action === "review" && state.git?.isGit) {
      try { gitDiff = (await helper("/code/git/diff")).diff || ""; } catch {}
    }
    const messages = buildCodingMessages({ question: q, history: state.chat, activeFile: tab, selection, extraFiles, gitDiff });
    state.chat.push({ role: "user", content: q });
    const reply = { role: "assistant", content: "" };
    state.chat.push(reply);
    state.chatWriting = true;
    $("cd-ai-send").disabled = true;
    syncCodingTask();
    renderChat();
    let aiFailed = false;
    let lastProgPush = 0;
    try {
      const url = window.SLMultitaskerModels.apiUrl("/v1/chat/completions");
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: Number.isFinite(Number($("temp")?.value)) ? Number($("temp").value) : 0.3,
          max_tokens: Number($("max")?.value) || 2048,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const reader = resp.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") break;
          try {
            const j = JSON.parse(payload);
            const delta = j.choices?.[0]?.delta?.content || "";
            if (delta) {
              reply.content += delta;
              renderChat();
              const now = Date.now();
              if (now - lastProgPush > 350) { lastProgPush = now; syncCodingTask(); }
            }
          } catch {}
        }
      }
    } catch (err) {
      aiFailed = true;
      reply.content = `Error: ${err.message}`;
      renderChat();
    } finally {
      state.chatWriting = false;
      $("cd-ai-send").disabled = false;
      syncCodingTask(aiFailed ? "error" : "done");
    }
  }

  function renderAll() {
    renderHeader();
    renderRail();
    renderEditor();
    renderChatContext();
    renderChat();
  }

  function wireUI() {
    if (!$("view-coding")) return;
    $("cd-open-ws")?.addEventListener("click", () => {
      const sel = $("cd-ws-recent");
      const recent = state.workspace.recent || [];
      sel.innerHTML = recent.length
        ? `<option value="">Pick a recent folder…</option>` + recent.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join("")
        : `<option value="">No recent folders yet</option>`;
      $("cd-ws-input").value = state.workspace.root || "";
      $("cd-ws-err").textContent = "";
      $("cd-ws-box").showModal();
    });
    $("cd-ws-recent")?.addEventListener("change", e => { if (e.target.value) $("cd-ws-input").value = e.target.value; });
    $("cd-ws-cancel")?.addEventListener("click", () => $("cd-ws-box").close());
    $("cd-ws-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      const root = $("cd-ws-input").value.trim();
      if (!root) return;
      try {
        await helper("/code/workspace", { root });
        state.tabs = [];
        state.activePath = "";
        state.pinned = [];
        $("cd-ws-box").close();
        await refreshWorkspace();
        toast("Project folder opened");
      } catch (err) {
        $("cd-ws-err").textContent = err.message;
      }
    });
    $("cd-refresh")?.addEventListener("click", () => refreshWorkspace());
    $("cd-file-filter")?.addEventListener("input", renderRail);
    $("cd-rail-tabs")?.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      state.railTab = b.dataset.rail;
      renderRail();
    });
    $("cd-center-tabs")?.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      state.centerTab = b.dataset.center;
      renderEditor();
    });
    $("cd-toggle-term")?.addEventListener("click", () => { const el = $("cd-term"); el.hidden = !el.hidden; });
    $("cd-toggle-ai")?.addEventListener("click", () => { const el = $("cd-ai"); el.hidden = !el.hidden; });
    $("cd-preview-reload")?.addEventListener("click", renderPreview);
    $("cd-preview-mob")?.addEventListener("click", e => {
      state.previewMobile = !state.previewMobile;
      e.target.textContent = state.previewMobile ? "Desktop" : "Mobile";
      renderPreview();
    });
    $("cd-new-file")?.addEventListener("click", async () => {
      if (!state.workspace.root) return toast("Open a project folder first.");
      const name = prompt("New file path (relative to project folder):");
      if (!name?.trim()) return;
      const rel = name.trim().replace(/^\/+/, "");
      askConfirmDiff({
        title: `Create new file: ${rel}`,
        path: rel,
        oldText: "",
        newText: "",
        onApply: async () => {
          await helper("/code/file", { path: rel, content: "" });
          await refreshTree();
          await openFile(rel);
          toast("File created");
        },
      });
    });
    $("cd-new-dir")?.addEventListener("click", async () => {
      if (!state.workspace.root) return toast("Open a project folder first.");
      const name = prompt("New folder path (relative to project folder):");
      if (!name?.trim()) return;
      try {
        await helper("/code/mkdir", { path: name.trim().replace(/^\/+/, "") });
        await refreshTree();
        toast("Folder created");
      } catch (err) { toast(err.message); }
    });
    $("cd-rail-body")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      const d = b.dataset;
      if (d.open) return openFile(d.open);
      if (d.pin) {
        const p = d.pin;
        state.pinned = state.pinned.includes(p) ? state.pinned.filter(x => x !== p) : [...state.pinned, p];
        renderRail(); renderChatContext();
        return;
      }
      if (d.hitPath) return openFile(d.hitPath, +d.hitLine || 1);
      if (d.gitDiff) {
        try {
          const r = await helper(`/code/git/diff?path=${encodeURIComponent(d.gitDiff)}&staged=${d.gitStaged || "0"}`);
          state.diffView = { title: `Git ${d.gitStaged === "1" ? "staged " : ""}diff: ${d.gitDiff}`, diff: r.diff || "" };
          state.centerTab = "diff";
          renderEditor();
        } catch (err) { toast(err.message); }
        return;
      }
      if (d.gitAct) {
        const p = d.gitPath;
        if (d.gitAct === "discard" && !confirm(`Discard all unstaged changes in "${p}"? This cannot be undone.`)) return;
        try {
          const r = await helper("/code/git/action", { action: d.gitAct, path: p });
          state.git = r.status || state.git;
          renderRail();
          if (d.gitAct === "discard") {
            const tab = state.tabs.find(t => t.path === p);
            if (tab) { const fresh = await helper(`/code/file?path=${encodeURIComponent(p)}`); tab.content = tab.original = fresh.content; tab.dirty = false; renderEditor(); }
          }
          toast(d.gitAct === "stage" ? "Staged" : d.gitAct === "unstage" ? "Unstaged" : "Changes discarded");
        } catch (err) { toast(err.message); }
        return;
      }
      if (b.id === "cd-git-commit") {
        const msg = $("cd-git-msg")?.value.trim();
        if (!msg) return toast("Enter a commit message.");
        if (!confirm(`Commit staged changes with message:\n\n"${msg}"`)) return;
        try {
          const r = await helper("/code/git/action", { action: "commit", message: msg });
          state.git = r.status || state.git;
          renderRail();
          toast("Committed!");
        } catch (err) { toast(err.message); }
        return;
      }
      if (b.id === "cd-git-newbr") {
        const br = prompt("New branch name:");
        if (!br?.trim()) return;
        try {
          const r = await helper("/code/git/action", { action: "checkout", branch: br.trim(), create: true });
          state.git = r.status || state.git;
          renderRail();
          toast(`Switched to new branch ${br.trim()}`);
        } catch (err) { toast(err.message); }
      }
    });
    $("cd-rail-body")?.addEventListener("change", async e => {
      if (e.target.id === "cd-git-branch") {
        const br = e.target.value;
        if (!confirm(`Switch Git branch to "${br}"?`)) { renderRail(); return; }
        try {
          const r = await helper("/code/git/action", { action: "checkout", branch: br, create: false });
          state.git = r.status || state.git;
          await refreshTree();
          toast(`Switched to ${br}`);
        } catch (err) { toast(err.message); renderRail(); }
      }
    });
    $("cd-tabs")?.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.tab) { state.activePath = b.dataset.tab; renderEditor(); renderChatContext(); }
      if (b.dataset.closeTab) {
        const target = state.tabs.find(t => t.path === b.dataset.closeTab);
        if (target?.dirty && !confirm(`Close "${target.path}" and discard unsaved changes?`)) return;
        state.tabs = state.tabs.filter(t => t.path !== b.dataset.closeTab);
        if (state.activePath === b.dataset.closeTab) state.activePath = state.tabs[0]?.path || "";
        renderEditor(); renderChatContext();
      }
    });
    const ta = $("cd-editor");
    ta?.addEventListener("input", () => {
      const tab = activeTab();
      if (!tab) return;
      tab.content = ta.value;
      tab.dirty = !tab.scratch && tab.content !== tab.original;
      updateGutter();
      if ($("cd-save-btn")) $("cd-save-btn").disabled = tab.scratch || !tab.dirty;
      const dirtyDot = document.querySelector(`.cd-tab.active .cd-tab-open`);
      if (dirtyDot) {
        const curDot = dirtyDot.querySelector(".cd-dirty");
        if (tab.dirty && !curDot) dirtyDot.insertAdjacentHTML("beforeend", `<span class="cd-dirty">●</span>`);
        else if (!tab.dirty && curDot) curDot.remove();
      }
    });
    ta?.addEventListener("scroll", () => { if ($("cd-gutter")) $("cd-gutter").scrollTop = ta.scrollTop; });
    ta?.addEventListener("keydown", e => {
      if (e.key === "Tab") {
        e.preventDefault();
        const s = ta.selectionStart, end = ta.selectionEnd;
        ta.setRangeText("  ", s, end, "end");
        ta.dispatchEvent(new Event("input"));
      } else if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        $("cd-save-btn")?.click();
      }
    });
    $("cd-save-btn")?.addEventListener("click", () => {
      const tab = activeTab();
      if (!tab || tab.scratch || !tab.dirty) return;
      askConfirmDiff({
        title: `Save ${tab.path}`,
        path: tab.path,
        oldText: tab.original,
        newText: tab.content,
        onApply: async () => {
          await helper("/code/file", { path: tab.path, content: tab.content });
          tab.original = tab.content;
          tab.dirty = false;
          renderEditor();
          refreshGit();
          toast(`Saved ${tab.path}`);
        },
      });
    });
    $("cd-del-btn")?.addEventListener("click", async () => {
      const tab = activeTab();
      if (!tab || tab.scratch) return;
      if (!confirm(`Permanently delete "${tab.path}" from disk?`)) return;
      try {
        await helper("/code/file/delete", { path: tab.path });
        state.tabs = state.tabs.filter(t => t.path !== tab.path);
        state.activePath = state.tabs[0]?.path || "";
        await refreshTree(); await refreshGit(); renderEditor();
        toast("File deleted");
      } catch (err) { toast(err.message); }
    });
    $("cd-diff-apply")?.addEventListener("click", async () => {
      const fn = state.pendingDiffAction;
      state.pendingDiffAction = null;
      $("cd-diff-box").close();
      if (!fn) return;
      try { await fn(); } catch (err) { toast("Apply failed: " + err.message); }
    });
    $("cd-diff-cancel")?.addEventListener("click", () => { state.pendingDiffAction = null; $("cd-diff-box").close(); });
    $("cd-cmd-run")?.addEventListener("click", () => {
      const cmd = state.pendingCmd;
      state.pendingCmd = "";
      $("cd-cmd-box").close();
      if (cmd) executeConfirmedCommand(cmd);
    });
    $("cd-cmd-cancel")?.addEventListener("click", () => { state.pendingCmd = ""; $("cd-cmd-box").close(); });
    $("cd-term-form")?.addEventListener("submit", e => {
      e.preventDefault();
      askConfirmCommand($("cd-term-cmd").value);
    });
    $("cd-term-cmd")?.addEventListener("keydown", e => {
      if (e.key === "ArrowUp" && state.cmdHistory.length) {
        e.preventDefault();
        state.cmdIdx = Math.min(state.cmdHistory.length - 1, state.cmdIdx + 1);
        e.target.value = state.cmdHistory[state.cmdIdx] || "";
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        state.cmdIdx = Math.max(-1, state.cmdIdx - 1);
        e.target.value = state.cmdIdx >= 0 ? state.cmdHistory[state.cmdIdx] : "";
      }
    });
    $("cd-term-presets")?.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      $("cd-term-cmd").value = b.dataset.preset;
      askConfirmCommand(b.dataset.preset);
    });
    $("cd-term-stop")?.addEventListener("click", async () => {
      try { await helper("/code/exec/stop", { id: state.execJobId }); toast("Stopping command…"); } catch {}
    });
    $("cd-term-clear")?.addEventListener("click", () => { $("cd-term-out").textContent = ""; $("cd-term-badge").textContent = ""; });
    $("cd-ai-form")?.addEventListener("submit", e => {
      e.preventDefault();
      const q = $("cd-ai-input").value.trim();
      if (!q) return;
      $("cd-ai-input").value = "";
      askCodingAI(q);
    });
    $("cd-ai-quick")?.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      const map = {
        explain: "Explain how this code works clearly and highlight any subtle details.",
        fix: "Find any bugs or edge cases in this code and propose a minimal unified diff fix.",
        refactor: "Refactor this code to be cleaner and more readable while keeping behavior identical. Return a unified diff.",
        tests: "Write focused unit tests covering the main paths and edge cases.",
        review: "Review the current Git diff for bugs, security risks, or regressions.",
      };
      const act = b.dataset.quick;
      if (map[act]) askCodingAI(map[act], act);
    });
    $("cd-ai-ctx")?.addEventListener("click", e => {
      const b = e.target.closest("[data-unpin]"); if (!b) return;
      state.pinned = state.pinned.filter(p => p !== b.dataset.unpin);
      renderRail(); renderChatContext();
    });
    $("cd-ai-log")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.copyBlk) {
        const [mi, bi] = b.dataset.copyBlk.split(":").map(Number);
        const blk = parseCodeBlocks(state.chat[mi]?.content || "")[bi];
        if (blk) navigator.clipboard?.writeText(blk.code)?.then(() => toast("Copied")).catch(() => {});
        return;
      }
      if (b.dataset.applyBlk) {
        const [mi, bi] = b.dataset.applyBlk.split(":").map(Number);
        const blk = parseCodeBlocks(state.chat[mi]?.content || "")[bi];
        if (!blk) return;
        const tab = activeTab();
        const targetPath = blk.hintPath || tab?.path || "";
        if (!targetPath || (tab?.scratch && !blk.hintPath)) {
          toast("Open a local project file first (or specify a file path).");
          return;
        }
        let baseContent = "";
        const openTab = state.tabs.find(t => t.path === targetPath);
        if (openTab) baseContent = openTab.content;
        else if (state.helperOnline && state.workspace.root) {
          try { baseContent = (await helper(`/code/file?path=${encodeURIComponent(targetPath)}`)).content; } catch { baseContent = ""; }
        }
        let nextContent = blk.code;
        if (blk.isDiff) {
          try { nextContent = applyUnifiedPatch(baseContent, blk.code); }
          catch (err) { toast(err.message); return; }
        }
        askConfirmDiff({
          title: `Apply AI ${blk.isDiff ? "patch" : "edit"} to ${targetPath}`,
          path: targetPath,
          oldText: baseContent,
          newText: nextContent,
          onApply: async () => {
            if (!state.helperOnline || !state.workspace.root) throw new Error("Open a local project folder first.");
            await helper("/code/file", { path: targetPath, content: nextContent });
            await openFile(targetPath);
            const t = state.tabs.find(x => x.path === targetPath);
            if (t) { t.content = t.original = nextContent; t.dirty = false; }
            renderEditor();
            refreshGit();
            toast(`Applied changes to ${targetPath}`);
          },
        });
      }
    });
    $("cd-quick-run")?.addEventListener("click", e => {
      const b = e.target.closest("button[data-qrun]"); if (!b) return;
      const name = b.dataset.qrun;
      const cmd = state.workspace.scripts?.[name];
      if (!cmd) return;
      if ($("cd-term-cmd")) $("cd-term-cmd").value = cmd;
      askConfirmCommand(cmd);
    });
    renderAll();
  }

  function openSearch() {
    state.railTab = "search";
    renderRail();
    setTimeout(() => $("cd-search-q")?.focus(), 40);
  }

  function openDroppedFile(name, text) {
    const safeName = String(name || "dropped.txt").slice(0, 120);
    const existing = state.tabs.find(t => t.path === safeName);
    if (existing) {
      existing.content = text;
      existing.dirty = existing.content !== existing.original;
      state.activePath = existing.path;
    } else {
      state.tabs.push({ path: safeName, content: text, original: text, dirty: false, scratch: true });
      state.activePath = safeName;
    }
    state.centerTab = "code";
    renderEditor();
  }

  function runScript(name) {
    const cmd = state.workspace.scripts?.[name];
    if (!cmd) return;
    if ($("cd-term-cmd")) $("cd-term-cmd").value = cmd;
    askConfirmCommand(cmd);
  }

  window.addEventListener("sl-view", e => {
    if (e.detail === "coding") refreshWorkspace();
  });

  window.SLMultitaskerCoding = {
    refreshWorkspace,
    openFile,
    openSearch,
    openDroppedFile,
    runScript,
    getScripts: () => Object.keys(state.workspace.scripts || {}),
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
