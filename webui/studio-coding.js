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

  // Commands for the Test/Lint/Build/Dev buttons. The helper lists scripts as { command: description },
  // so the key ("npm run test") is what runs.
  function quickRunCommands(scripts = {}) {
    return ["test", "lint", "build", "dev"]
      .map(name => ({ label: name[0].toUpperCase() + name.slice(1), command: `npm run ${name}` }))
      .filter(x => Object.hasOwn(scripts || {}, x.command));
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
      if (line === "" && cur.oldRem > 0 && cur.newRem > 0) { // models drop the space of an empty context line
        cur.lines.push(" "); cur.oldRem--; cur.newRem--;
        continue;
      }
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

  // Characters of each kind of context to send. Cloud models take far more than a typical local context.
  const CONTEXT_LIMITS = {
    local: { file: 18000, selection: 6000, extra: 8000, diff: 8000 },
    cloud: { file: 200000, selection: 40000, extra: 60000, diff: 80000 },
  };

  // Splits a reply stream (server-sent events, OpenAI style) into text, notes and errors.
  function createStreamParser({ onText, onThinking = () => {}, onNote = () => {}, onError = () => {}, onEnd = () => {} }) {
    let buf = "";
    return chunk => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        let j;
        try { j = JSON.parse(payload); } catch { continue; }
        if (j.error) onError(String(j.error.message || j.error));
        if (j.note) onNote(String(j.note));
        const choice = j.choices?.[0];
        if (choice?.delta?.reasoning_content) onThinking(choice.delta.reasoning_content);
        if (choice?.delta?.content) onText(choice.delta.content);
        if (choice?.finish_reason) onEnd(choice.finish_reason);
      }
    };
  }

  // OpenRouter names its models "company/model"; group those, leave other lists flat.
  function groupModels(models = []) {
    const groups = new Map();
    for (const m of models) {
      const vendor = models.length > 40 && m.id.includes("/") ? m.id.split("/")[0] : "";
      if (!groups.has(vendor)) groups.set(vendor, []);
      groups.get(vendor).push(m);
    }
    return [...groups].map(([label, items]) => ({ label, items })).sort((a, b) => a.label.localeCompare(b.label));
  }

  function buildCodingMessages({ question = "", history = [], activeFile = null, selection = "", extraFiles = [], gitDiff = "", limits = CONTEXT_LIMITS.local } = {}) {
    const sys = [
      "You are an expert senior software engineer inside SL Multitasker.",
      "You can't open, search or change files yourself. If you need a file that isn't included, ask the user to open or pin it. Never answer with a made-up action or tool call.",
      "Give concise, accurate answers. When proposing edits to an existing file, prefer a clean unified diff inside a ```diff fenced block (with --- a/path, +++ b/path, and @@ hunks) OR a complete replacement code block tagged with the file path.",
      "Never fabricate file contents that were not provided.",
    ].join(" ");
    const ctxParts = [];
    if (activeFile?.path) {
      ctxParts.push(`### Active file: ${activeFile.path}\n\`\`\`${detectLanguage(activeFile.path)}\n${String(activeFile.content || "").slice(0, limits.file)}\n\`\`\``);
    }
    if (selection && selection.trim()) {
      ctxParts.push(`### Selected lines\n\`\`\`\n${selection.slice(0, limits.selection)}\n\`\`\``);
    }
    for (const f of extraFiles || []) {
      if (!f?.path || f.path === activeFile?.path) continue;
      ctxParts.push(`### Reference file: ${f.path}\n\`\`\`${detectLanguage(f.path)}\n${String(f.content || "").slice(0, limits.extra)}\n\`\`\``);
    }
    if (gitDiff && gitDiff.trim()) {
      ctxParts.push(`### Current Git diff\n\`\`\`diff\n${gitDiff.slice(0, limits.diff)}\n\`\`\``);
    }
    const msgs = [{ role: "system", content: sys }];
    for (const h of (history || []).slice(-10)) {
      if (h?.role && h?.content && !h.failed) msgs.push({ role: h.role, content: String(h.content) });
    }
    const userText = ctxParts.length ? `${ctxParts.join("\n\n")}\n\n---\n${question}` : question;
    msgs.push({ role: "user", content: userText });
    return msgs;
  }

  // What one of the agent's tool calls does, for its card in the chat: { kind, title, body }. Reading needs no card, only a line.
  function describeToolCall(name, args = {}, root = "") {
    const a = args && typeof args === "object" ? args : {};
    const slash = p => String(p || "").replace(/\\/g, "/");
    const base = `${slash(root).replace(/\/$/, "")}/`;
    const full = slash(a.path);
    const path = full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : full.replace(/^\.\//, "");
    if (name === "plan") return { kind: "look", path, title: "Made the progress map" };
    if (name === "step_done") return { kind: "look", path, title: "Finished a step" };
    if (name === "read") return { kind: "look", title: `Read ${path}` };
    if (name === "ls") return { kind: "look", title: `Listed ${path || "the project folder"}` };
    if (name === "grep" || name === "find") return { kind: "look", title: `Searched for ${a.pattern}` };
    if (name === "bash" || name === "powershell") return { kind: "run", title: "Run a command", body: String(a.command || "") };
    if (name === "write") return { kind: "edit", path, title: `Write ${path}`, body: String(a.content ?? "").split("\n").map(l => `+${l}`).join("\n") };
    if (name === "edit") {
      return { kind: "edit", path, title: `Change ${path}`, body: (Array.isArray(a.edits) ? a.edits : []).map(e => computeUnifiedDiff(e?.oldText, e?.newText, path).diff.split("\n").slice(3).join("\n")).join("\n⋯\n") };
    }
    if (String(name || "").startsWith("mcp_")) {
      return { kind: "run", title: `MCP tool: ${name.slice(4).replace(/_/g, " · ")}`, body: JSON.stringify(a, null, 2) };
    }
    return { kind: "run", title: `Use ${name}`, body: JSON.stringify(a, null, 2) };
  }

  // A short map of the project for the agent's first message, so it doesn't guess file names.
  function projectOutline(tree = [], max = 80) {
    const top = tree.filter(e => e.type === "dir" && !e.path.includes("/")).map(e => `${e.path}/`);
    const code = tree.filter(e => e.type === "file" && detectLanguage(e.path) !== "text").map(e => e.path);
    return [
      top.length && `Folders: ${top.slice(0, 40).join(", ")}`,
      code.length && `Code files${code.length > max ? ` (first ${max} of ${code.length})` : ""}: ${code.slice(0, max).join(", ")}`,
    ].filter(Boolean).join("\n");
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

  // ---------- Phase 3 pure helpers: multi-hunk diff, Quick-Open, terminal links ----------
  function parseDiffHunks(oldText = "", newText = "", filePath = "file", context = 3) {
    const a = String(oldText).replace(/\r\n/g, "\n").split("\n");
    const b = String(newText).replace(/\r\n/g, "\n").split("\n");
    if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") {
      return { hunks: [], added: 0, removed: 0, diff: "" };
    }
    // Build line-level edit ops (LCS for moderate sizes, fallback to trimmed block)
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length - 1, endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
    if (start > endA && start > endB) {
      return { hunks: [], added: 0, removed: 0, diff: "" };
    }
    const ops = [];
    for (let i = 0; i < start; i++) ops.push({ t: " ", s: a[i], oi: i, ni: i });
    const midA = a.slice(start, endA + 1);
    const midB = b.slice(start, endB + 1);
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
        if (midA[i] === midB[j]) { ops.push({ t: " ", s: midA[i], oi: start + i, ni: start + j }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: "-", s: midA[i], oi: start + i, ni: -1 }); i++; }
        else { ops.push({ t: "+", s: midB[j], oi: -1, ni: start + j }); j++; }
      }
      while (i < m) { ops.push({ t: "-", s: midA[i], oi: start + i, ni: -1 }); i++; }
      while (j < n) { ops.push({ t: "+", s: midB[j], oi: -1, ni: start + j }); j++; }
    } else {
      for (let i = 0; i < midA.length; i++) ops.push({ t: "-", s: midA[i], oi: start + i, ni: -1 });
      for (let j = 0; j < midB.length; j++) ops.push({ t: "+", s: midB[j], oi: -1, ni: start + j });
    }
    const tailOffset = b.length - a.length;
    for (let i = endA + 1; i < a.length; i++) ops.push({ t: " ", s: a[i], oi: i, ni: i + tailOffset });

    // Group changed ops into independent hunks separated by > 2 * context equal lines
    const changeIdxs = [];
    for (let i = 0; i < ops.length; i++) if (ops[i].t !== " ") changeIdxs.push(i);
    const groups = [];
    for (const ci of changeIdxs) {
      const s = Math.max(0, ci - context);
      const e = Math.min(ops.length - 1, ci + context);
      if (groups.length && s <= groups[groups.length - 1].end + 1) groups[groups.length - 1].end = e;
      else groups.push({ start: s, end: e });
    }
    let totalAdded = 0, totalRemoved = 0;
    const hunks = groups.map((g, idx) => {
      const slice = ops.slice(g.start, g.end + 1);
      let added = 0, removed = 0, oldStart = -1, newStart = -1;
      for (const o of slice) {
        if (o.t === "+") { added++; if (newStart < 0 && o.ni >= 0) newStart = o.ni + 1; }
        else if (o.t === "-") { removed++; if (oldStart < 0 && o.oi >= 0) oldStart = o.oi + 1; }
        else {
          if (oldStart < 0 && o.oi >= 0) oldStart = o.oi + 1;
          if (newStart < 0 && o.ni >= 0) newStart = o.ni + 1;
        }
      }
      totalAdded += added;
      totalRemoved += removed;
      const oldLen = slice.filter(o => o.t !== "+").length;
      const newLen = slice.filter(o => o.t !== "-").length;
      const os = Math.max(1, oldStart > 0 ? oldStart : 1);
      const ns = Math.max(1, newStart > 0 ? newStart : 1);
      const lines = slice.map(o => o.t + o.s);
      return {
        id: idx,
        oldStart: os,
        oldLen,
        newStart: ns,
        newLen,
        added,
        removed,
        header: `@@ -${os},${oldLen} +${ns},${newLen} @@`,
        lines,
      };
    });
    const diff = hunks.length
      ? [`--- a/${filePath}`, `+++ b/${filePath}`, ...hunks.flatMap(h => [h.header, ...h.lines])].join("\n")
      : "";
    return { hunks, added: totalAdded, removed: totalRemoved, diff };
  }

  function applySelectedHunks(oldText = "", hunks = [], selectedSet = new Set()) {
    const out = String(oldText).replace(/\r\n/g, "\n").split("\n");
    const chosen = Array.isArray(hunks)
      ? hunks.filter(h => (selectedSet instanceof Set ? selectedSet.has(h.id) : Boolean(selectedSet?.[h.id])))
      : [];
    chosen.sort((a, b) => a.oldStart - b.oldStart);
    let delta = 0;
    for (const h of chosen) {
      const expected = h.lines.filter(l => !l.startsWith("+")).map(l => l.slice(1));
      const replacement = h.lines.filter(l => !l.startsWith("-")).map(l => l.slice(1));
      const idx = Math.max(0, Math.min(out.length, h.oldStart - 1 + delta));
      out.splice(idx, expected.length, ...replacement);
      delta += replacement.length - expected.length;
    }
    return out.join("\n");
  }

  function extractSymbols(content = "", filePath = "") {
    const lines = String(content || "").split(/\r?\n/);
    const syms = [];
    const seen = new Set();
    const patterns = [
      { re: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/, kind: "fn" },
      { re: /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: "class" },
      { re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: "fn" },
      { re: /^\s*def\s+([A-Za-z_][\w]*)\s*\(/, kind: "def" },
      { re: /^\s*class\s+([A-Za-z_][\w]*)\s*[:(]/, kind: "class" },
      { re: /^\s*(?:id|class)="([^"]+)"/, kind: "dom" },
    ];
    for (let i = 0; i < lines.length && syms.length < 250; i++) {
      const ln = lines[i];
      if (!ln || ln.length > 220) continue;
      for (const p of patterns) {
        const m = ln.match(p.re);
        if (m) {
          const name = m[1];
          const k = `${p.kind}:${name}:${i + 1}`;
          if (!seen.has(k)) { seen.add(k); syms.push({ name, kind: p.kind, line: i + 1, path: filePath }); }
          break;
        }
      }
    }
    return syms;
  }

  function fuzzyScore(text, query) {
    const t = String(text || "").toLowerCase();
    const q = String(query || "").toLowerCase();
    if (!q) return 1;
    if (t === q) return 1000;
    const idx = t.indexOf(q);
    if (idx >= 0) return 500 - idx + (idx === 0 ? 120 : 0);
    let ti = 0, qi = 0, score = 0, streak = 0;
    while (ti < t.length && qi < q.length) {
      if (t[ti] === q[qi]) {
        score += 10 + streak * 6;
        streak++;
        qi++;
      } else {
        streak = 0;
      }
      ti++;
    }
    return qi === q.length ? score : 0;
  }

  function rankQuickOpen(tree = [], activeContent = "", activePath = "", query = "") {
    const raw = String(query || "").trim();
    const symOnly = raw.startsWith("#");
    const q = symOnly ? raw.slice(1).trim() : raw;
    const results = [];
    if (!symOnly) {
      for (const entry of (Array.isArray(tree) ? tree : [])) {
        const p = typeof entry === "string" ? entry : (entry?.path || "");
        if (!p || (typeof entry === "object" && entry?.type === "dir")) continue;
        const base = p.split("/").pop() || p;
        const score = q ? Math.max(fuzzyScore(base, q) * 1.4, fuzzyScore(p, q)) : 10;
        if (score > 0) results.push({ kind: "file", path: p, label: base, detail: p, line: 0, score });
      }
    }
    if (activeContent && activePath && (symOnly || q.length >= 2)) {
      const syms = extractSymbols(activeContent, activePath);
      for (const s of syms) {
        const score = q ? fuzzyScore(s.name, q) * 1.15 : 8;
        if (score > 0) results.push({ kind: "symbol", symKind: s.kind, path: activePath, label: s.name, detail: `${s.kind} · line ${s.line}`, line: s.line, score });
      }
    }
    results.sort((a, b) => (b.score - a.score) || a.label.localeCompare(b.label));
    return results.slice(0, 40);
  }

  function parseTerminalLinks(text = "") {
    const out = [];
    const re = /((?:[A-Za-z0-9_.\-/\\]+)\.(?:js|mjs|cjs|jsx|ts|tsx|py|css|scss|html|json|md|rs|go|java|c|cpp|h|cs)):(\d+)(?::(\d+))?/g;
    let m;
    let last = 0;
    const s = String(text || "");
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) out.push({ type: "text", value: s.slice(last, m.index) });
      out.push({
        type: "link",
        value: m[0],
        path: m[1].replace(/\\/g, "/").replace(/^\.\//, ""),
        line: parseInt(m[2], 10) || 1,
        col: m[3] ? parseInt(m[3], 10) : 1,
      });
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push({ type: "text", value: s.slice(last) });
    return out;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      detectLanguage,
      quickRunCommands,
      isRiskyCommand,
      computeUnifiedDiff,
      applyUnifiedPatch,
      parseDiffHunks,
      applySelectedHunks,
      extractSymbols,
      rankQuickOpen,
      parseTerminalLinks,
      parseCodeBlocks,
      buildCodingMessages,
      createStreamParser,
      groupModels,
      CONTEXT_LIMITS,
      describeToolCall,
      projectOutline,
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
    shut: new Set(),      // folders closed in the file list
    railTab: "files",     // files | search | git
    centerTab: "code",    // code | diff | preview
    tabs: [],             // [{ path, content, original, dirty, lang, scratch }]
    activePath: "",
    pinned: [],           // extra rel paths attached to AI chat
    git: { isGit: false, branch: "", branches: [], files: [] },
    diffView: { title: "", diff: "", added: 0, removed: 0 },
    chat: [],             // [{ role, content, blocks, log }] — log: what the agent said and did, in order
    chatWriting: false,
    chatAbort: null,
    ai: { providers: [], provider: "", models: [], picked: {}, loading: false, error: "" }, // provider "" = the agent, "local" = the local model without tools
    pi: null,             // { id, next, key } of the running agent
    map: { steps: [], at: 0 }, // the agent's progress map
    cmdHistory: [],
    cmdIdx: -1,

    previewMobile: false,
    helperOnline: true,
    pendingDiff: null,    // { path, oldText, newText, hunks, selected:Set, onApply }
    pendingDiffAction: null,
    pendingCmd: "",
    splitRatio: 52,
    termTabs: [],         // [{ id, name, output, exitCode, badgeColor, lastCmd, updatedAt }]
    activeTermId: "",
  };

  const TERM_STORE_KEY = "sl_multitasker_term_v1";
  const SPLIT_STORE_KEY = "sl_multitasker_cd_split_v1";
  try { state.cmdHistory = JSON.parse(localStorage.getItem("sl_multitasker_code_cmd_hist") || "[]").slice(0, 40); } catch {}
  try {
    const r = Number(localStorage.getItem(SPLIT_STORE_KEY));
    if (Number.isFinite(r) && r >= 25 && r <= 75) state.splitRatio = r;
  } catch {}
  const AI_STORE_KEY = "sl_multitasker_cd_ai_v1";
  try {
    const saved = JSON.parse(localStorage.getItem(AI_STORE_KEY) || "{}") || {};
    state.ai.provider = String(saved.provider || "");
    state.ai.picked = saved.picked && typeof saved.picked === "object" ? saved.picked : {};
  } catch {}
  const saveAiChoice = () => { try { localStorage.setItem(AI_STORE_KEY, JSON.stringify({ provider: state.ai.provider, picked: state.ai.picked })); } catch {} };
  const saveCmdHist = () => { try { localStorage.setItem("sl_multitasker_code_cmd_hist", JSON.stringify(state.cmdHistory.slice(0, 40))); } catch {} };
  const saveSplitRatio = () => { try { localStorage.setItem(SPLIT_STORE_KEY, String(Math.round(state.splitRatio))); } catch {} };

  const termBusy = t => Boolean(t?.jobId || t?.starting);
  const newTermTab = n => ({ id: "t_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: `Shell ${n}`, output: "", exitCode: "", badgeColor: "", lastCmd: "", updatedAt: Date.now() });
  let termLoadedFor = null;

  function termWsKey() {
    return (state.workspace?.root || "__scratch__").replace(/\\/g, "/").toLowerCase();
  }
  function activeTermTab() {
    let t = state.termTabs.find(x => x.id === state.activeTermId);
    if (!t) {
      if (!state.termTabs.length) {
        state.termTabs.push({ id: "t1", name: "Shell 1", output: "", exitCode: "", badgeColor: "", lastCmd: "", updatedAt: Date.now() });
      }
      t = state.termTabs[0];
      state.activeTermId = t.id;
    }
    return t;
  }
  function loadTermTabsForWorkspace() {
    // Only another folder needs other tabs. Reloading them here would cut off a running command.
    if (termLoadedFor === termWsKey()) { renderTermTabs(); renderTermOutput(); return; }
    termLoadedFor = termWsKey();
    let store = {};
    try { store = JSON.parse(localStorage.getItem(TERM_STORE_KEY) || "{}") || {}; } catch {}
    const saved = store[termWsKey()];
    if (saved && Array.isArray(saved.tabs) && saved.tabs.length) {
      state.termTabs = saved.tabs.slice(0, 8).map((t, i) => ({
        id: String(t.id || `t${i + 1}`),
        name: String(t.name || `Shell ${i + 1}`).slice(0, 28),
        output: String(t.output || "").slice(-24000),
        exitCode: t.exitCode === "Running…" ? "Interrupted" : String(t.exitCode || ""),
        badgeColor: t.exitCode === "Running…" ? "var(--warn, #fbbf24)" : String(t.badgeColor || ""),
        lastCmd: String(t.lastCmd || ""),
        updatedAt: Number(t.updatedAt) || Date.now(),
      }));
      state.activeTermId = saved.activeTabId && state.termTabs.some(x => x.id === saved.activeTabId) ? saved.activeTabId : state.termTabs[0].id;
    } else {
      state.termTabs = [newTermTab(1)];
      state.activeTermId = state.termTabs[0].id;
    }
    renderTermTabs();
    renderTermOutput();
  }
  function saveTermTabsForWorkspace() {
    let store = {};
    try { store = JSON.parse(localStorage.getItem(TERM_STORE_KEY) || "{}") || {}; } catch {}
    store[termWsKey()] = {
      activeTabId: state.activeTermId,
      tabs: state.termTabs.slice(0, 8).map(t => ({
        id: t.id,
        name: t.name,
        output: String(t.output || "").slice(-24000),
        exitCode: t.exitCode || "",
        badgeColor: t.badgeColor || "",
        lastCmd: t.lastCmd || "",
        updatedAt: t.updatedAt || Date.now(),
      })),
    };
    try { localStorage.setItem(TERM_STORE_KEY, JSON.stringify(store)); } catch {}
  }
  function renderTermTabs() {
    const bar = $("cd-term-tabs");
    if (!bar) return;
    bar.innerHTML = state.termTabs.map(t => `<span class="cd-ttab${t.id === state.activeTermId ? " active" : ""}${termBusy(t) ? " is-running" : ""}">` +
      `<button type="button" class="cd-ttab-sel" data-term-sel="${esc(t.id)}">${esc(t.name)}</button>` +
      (state.termTabs.length > 1 ? `<button type="button" class="cd-ttab-x" data-term-close="${esc(t.id)}" aria-label="Close terminal tab">×</button>` : "") +
    `</span>`).join("") + (state.termTabs.length < 8 ? `<button type="button" id="cd-term-add" class="quiet cd-ttab-add" title="New terminal tab">+</button>` : "");
  }
  function renderTermOutput() {
    const out = $("cd-term-out"), badge = $("cd-term-badge");
    const t = activeTermTab();
    if (out) {
      const segs = parseTerminalLinks(t.output || "");
      out.innerHTML = segs.map(s => s.type === "link"
        ? `<button type="button" class="cd-term-link" data-term-path="${esc(s.path)}" data-term-line="${s.line}">${esc(s.value)}</button>`
        : esc(s.value)).join("");
      out.scrollTop = out.scrollHeight;
    }
    if (badge) {
      badge.textContent = t.exitCode || "";
      badge.style.color = t.badgeColor || "";
    }
    if ($("cd-term-stop")) $("cd-term-stop").hidden = !termBusy(t);
  }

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
      loadTermTabsForWorkspace();
    } catch {
      state.helperOnline = false;
      ensureScratchpad();
    }
    renderAll();
  }

  // Files that changed on disk (a branch switch, a formatter) replace open tabs without unsaved edits.
  async function reloadCleanTabs() {
    for (const t of state.tabs.filter(x => !x.scratch && !x.dirty)) {
      try {
        const fresh = await helper(`/code/file?path=${encodeURIComponent(t.path)}`);
        if (!t.dirty && fresh.content !== t.original) t.content = t.original = fresh.content;
      } catch {} // deleted, or not readable any more: keep what is on screen
    }
    renderEditor();
  }

  const unsavedTabs = () => state.tabs.filter(t => t.dirty && !t.scratch);

  let treeRoot = null;
  async function refreshTree() {
    if (!state.workspace.root || !state.helperOnline) return;
    try {
      const r = await helper("/code/tree");
      state.tree = r.entries || [];
      if (treeRoot !== state.workspace.root) { // a big project opens with its folders closed
        treeRoot = state.workspace.root;
        state.shut = new Set(state.tree.length > 150 ? state.tree.filter(e => e.type === "dir").map(e => e.path) : []);
      }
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

  function renderPendingDiffHunks() {
    const pd = state.pendingDiff;
    if (!pd) return;
    const body = $("cd-diff-body");
    const stats = $("cd-diff-stats");
    const applyBtn = $("cd-diff-apply");
    const total = pd.hunks.length;
    const chosen = pd.hunks.filter(h => pd.selected.has(h.id));
    const addSel = chosen.reduce((n, h) => n + h.added, 0);
    const remSel = chosen.reduce((n, h) => n + h.removed, 0);
    if (stats) stats.textContent = `${pd.path} · ${chosen.length}/${total} hunks selected (+${addSel} / -${remSel})`;
    if (applyBtn) {
      applyBtn.disabled = total > 0 && chosen.length === 0;
      applyBtn.textContent = total > 1 ? `Apply selected (${chosen.length}/${total})` : "Apply changes";
    }
    if (!body) return;
    if (!total) {
      body.innerHTML = renderDiffLines(`--- a/${pd.path}\n+++ b/${pd.path}\n(New empty file)`);
      return;
    }
    const toolbar = total > 1
      ? `<div class="cd-hunk-bar"><button type="button" class="quiet" id="cd-hunk-all">Select all</button><button type="button" class="quiet" id="cd-hunk-none">Select none</button><span class="dim mono" style="font-size:11px;margin-left:auto">${total} hunks</span></div>`
      : "";
    body.innerHTML = toolbar + pd.hunks.map(h => {
      const checked = pd.selected.has(h.id);
      return `<div class="cd-hunk-card${checked ? "" : " is-skipped"}">` +
        `<label class="cd-hunk-head"><input type="checkbox" data-hunk-id="${h.id}" ${checked ? "checked" : ""}><span class="mono">${esc(h.header)}</span><span class="dim mono" style="margin-left:auto">+${h.added} / -${h.removed}</span></label>` +
        `<div class="cd-hunk-lines">${renderDiffLines(h.lines.join("\n"))}</div>` +
      `</div>`;
    }).join("");
  }

  function askConfirmDiff({ title, path, oldText, newText, onApply }) {
    const res = parseDiffHunks(oldText, newText, path);
    if (!res.hunks.length && oldText === newText && title && !/^Create new file/i.test(title)) {
      toast("No changes to save.");
      return;
    }
    state.pendingDiff = {
      path,
      oldText: String(oldText ?? ""),
      newText: String(newText ?? ""),
      hunks: res.hunks,
      selected: new Set(res.hunks.map(h => h.id)),
      onApply,
    };
    state.pendingDiffAction = onApply;
    $("cd-diff-title").textContent = title || `Apply changes to ${path}`;
    renderPendingDiffHunks();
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

  function syncCodingTask(outcome) {
    if (!window.SLMultitaskerTasks) return;
    const running = state.termTabs.filter(termBusy).at(-1);
    if (running) {
      const s = Math.max(0, Math.floor((Date.now() - running.startedAt) / 1000));
      window.SLMultitaskerTasks.set("coding", {
        active: true,
        indet: true,
        label: `${s}s`,
        detail: `Running "${running.lastCmd.length > 36 ? running.lastCmd.slice(0, 35) + "…" : running.lastCmd}" (${s}s)`,
      });
      return;
    }
    if (askingCall()) {
      window.SLMultitaskerTasks.set("coding", { active: true, indet: true, label: "Your OK?", detail: "The agent is waiting for your answer in Coding" });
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
    // A dev server keeps its tab: the next command runs beside it.
    let termTab = activeTermTab();
    if (termBusy(termTab)) {
      termTab = state.termTabs.find(t => !termBusy(t));
      if (!termTab && state.termTabs.length < 8) state.termTabs.push(termTab = newTermTab(state.termTabs.length + 1));
      if (!termTab) { toast("Eight commands are already running. Stop one first."); return; }
      state.activeTermId = termTab.id;
    }
    const home = termLoadedFor;
    const show = () => { if (state.activeTermId === termTab.id && termLoadedFor === home) renderTermOutput(); };
    const save = () => { if (termLoadedFor === home) saveTermTabsForWorkspace(); };
    const finish = (label, color, outcome) => {
      termTab.jobId = "";
      termTab.starting = false;
      termTab.exitCode = label;
      termTab.badgeColor = color;
      show(); save();
      if (termLoadedFor === home) renderTermTabs();
      syncCodingTask(outcome);
    };
    Object.assign(termTab, { lastCmd: cmd, output: `$ ${cmd}\n`, exitCode: "Running…", badgeColor: "var(--info, #38bdf8)", updatedAt: Date.now(), startedAt: Date.now(), starting: true, jobId: "" });
    renderTermTabs(); renderTermOutput(); save();
    if ($("cd-term-cmd")?.value === cmd) $("cd-term-cmd").value = "";
    try {
      termTab.jobId = (await helper("/code/exec/start", { command: cmd })).id;
      termTab.starting = false;
    } catch (err) {
      termTab.output += `[error] ${err.message}\n`;
      finish("Failed", "var(--bad, #f87171)", "error");
      return;
    }
    syncCodingTask();
    for (let misses = 0; ;) {
      await new Promise(r => setTimeout(r, 350));
      let poll;
      try {
        poll = await helper(`/code/exec/poll?id=${encodeURIComponent(termTab.jobId)}`);
        misses = 0;
      } catch (err) {
        if (++misses < 6) continue;
        termTab.output += `\n[lost touch with the command: ${err.message}]\n`;
        finish("Unknown", "var(--warn, #fbbf24)", "error");
        return;
      }
      const text = `$ ${cmd}\n${poll.output || ""}`.slice(-24000);
      if (text !== termTab.output) { termTab.output = text; termTab.updatedAt = Date.now(); show(); }
      if (poll.state === "running") { syncCodingTask(); continue; }
      const ok = poll.state === "done" && poll.exitCode === 0;
      finish(poll.state === "stopped" ? "Stopped" : `Exit ${poll.exitCode ?? "?"}`, ok ? "var(--good, #2ee59d)" : poll.state === "stopped" ? "var(--warn, #fbbf24)" : "var(--bad, #f87171)", poll.state === "stopped" ? "clear" : ok ? "done" : "error");
      refreshTree(); refreshGit(); reloadCleanTabs();
      return;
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
      qrun.innerHTML = quickRunCommands(state.workspace.scripts).map(x => `<button type="button" class="quiet" data-qrun="${esc(x.command)}" title="Run ${esc(x.command)} (confirm first)">${esc(x.label)}</button>`).join("");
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
      const inShut = p => [...state.shut].some(d => p.startsWith(d + "/"));
      const list = state.tree.filter(e => filter ? e.path.toLowerCase().includes(filter) : !inShut(e.path));
      body.innerHTML = list.length ? list.map(e => {
        const depth = Math.max(0, e.path.split("/").length - 1);
        const name = e.path.split("/").pop();
        if (e.type === "dir") {
          const shut = !filter && state.shut.has(e.path);
          return `<button type="button" class="cd-tree-dir" data-dir="${esc(e.path)}" aria-expanded="${!shut}" style="padding-left:${8 + depth * 12}px">${esc(name)}</button>`;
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
    const changed = state.git.files.filter(f => f.unstaged || !f.staged); // a file can be in both lists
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

  let wordWrap = (() => { try { return localStorage.getItem("sl_multitasker_cd_wrap") === "1"; } catch { return false; } })();

  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function updateStatusBar() {
    const sb = $("cd-statusbar"), ta = $("cd-editor");
    if (!sb) return;
    const tab = activeTab();
    if (!tab) { sb.textContent = "No file open"; return; }
    const text = tab.content || "";
    const pos = ta && document.activeElement === ta ? ta.selectionStart : (ta?.selectionStart || 0);
    const before = text.slice(0, pos);
    const ln = before.split("\n").length;
    const lastNl = before.lastIndexOf("\n");
    const col = pos - lastNl;
    const lines = Math.max(1, text.split("\n").length);
    const bytes = new Blob([text]).size;
    const tok = estTok(text);
    const lang = tab.lang || detectLanguage(tab.path);
    const flag = tab.dirty ? `<span class="is-dirty">Modified</span>` : (tab.scratch ? `<span>Scratchpad</span>` : `<span>Saved</span>`);
    sb.innerHTML = `<span>${esc(lang)}</span><span>Ln ${ln}, Col ${col}</span><span>${lines} ${lines === 1 ? "line" : "lines"}</span><span>~${tok} tok</span><span>${fmtBytes(bytes)}</span><span class="cd-sb-right">${wordWrap ? "<span>Wrap</span>" : ""}<span>UTF-8</span>${flag}</span>`;
  }

  function applyWrapUi() {
    const ta = $("cd-editor"), btn = $("cd-wrap-btn");
    ta?.classList.toggle("is-wrap", wordWrap);
    btn?.setAttribute("aria-pressed", String(wordWrap));
    updateStatusBar();
  }

  function updateGutter() {
    const ta = $("cd-editor"), gut = $("cd-gutter");
    if (!ta || !gut) return;
    const count = Math.max(1, ta.value.split("\n").length);
    gut.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
    updateStatusBar();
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
    const codeWrap = $("cd-code-wrap"), diffWrap = $("cd-diff-wrap"), prevWrap = $("cd-preview-wrap"), splitHandle = $("cd-split-handle"), stage = $("cd-center-stage");
    const isSplit = state.centerTab === "split";
    if (stage) {
      stage.classList.toggle("is-split", isSplit);
      stage.style.gridTemplateColumns = isSplit ? `${state.splitRatio}% 6px 1fr` : "";
    }
    if (codeWrap) codeWrap.hidden = state.centerTab !== "code" && !isSplit;
    if (diffWrap) diffWrap.hidden = state.centerTab !== "diff";
    if (prevWrap) prevWrap.hidden = state.centerTab !== "preview" && !isSplit;
    if (splitHandle) splitHandle.hidden = !isSplit;

    const tab = activeTab();
    if ($("cd-save-btn")) $("cd-save-btn").disabled = !tab || tab.scratch || !tab.dirty;
    if ($("cd-del-btn")) $("cd-del-btn").disabled = !tab || tab.scratch || !state.helperOnline;
    if ($("cd-copy-btn")) $("cd-copy-btn").disabled = !tab;

    if (state.centerTab === "code" || isSplit) {
      const ta = $("cd-editor");
      if (ta) {
        const val = tab ? tab.content : "";
        if (ta.value !== val) ta.value = val;
        ta.disabled = !tab;
        ta.classList.toggle("is-wrap", wordWrap);
        updateGutter();
      }
    } else {
      updateStatusBar();
    }
    if (state.centerTab === "diff") {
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
    } else if (state.centerTab === "preview" || isSplit) {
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

  // Prose between the code blocks, in the order the model wrote them.
  const prose = t => window.SLMultitaskerMarkdown ? window.SLMultitaskerMarkdown.toHtml(t) : esc(t);
  let chatFrame = 0;
  function renderChat(now = !state.chatWriting) {
    if (now) { cancelAnimationFrame(chatFrame); chatFrame = 0; drawChat(); }
    else chatFrame ||= requestAnimationFrame(() => { chatFrame = 0; drawChat(); });
  }
  const askingCall = () => state.chat.at(-1)?.log?.find(e => e.ask);
  function drawAgentStep(e, mi, ei) {
    if (e.text !== undefined) return e.text.trim() ? `<div class="cd-msg-text text">${prose(e.text.trim())}</div>` : "";
    const d = describeToolCall(e.name, e.args, state.workspace.root);
    if (d.kind === "look") return `<div class="cd-msg-by">${esc(d.title)}${e.failed ? " (didn't work)" : ""}</div>`;
    const lang = d.kind === "edit" ? "diff" : "bash";
    const risk = d.kind === "run" ? isRiskyCommand(d.body) : {};
    const buttons = e.ask
      ? `<button type="button" class="quiet" data-agent-no="${mi}:${ei}">Don't</button><button type="button" class="main-btn" data-agent-yes="${mi}:${ei}">${d.kind === "edit" ? "Save" : "Run"}</button>`
      : `<span class="dim" style="font-size:11px">${esc(e.refused ? "Not done" : e.failed ? "Didn't work" : e.done ? "Done" : "Working…")}</span>`;
    return `<div class="cd-code-card">
      <div class="row"><span class="mono grow" style="font-size:11px">${esc(d.title)}</span>${buttons}</div>
      ${e.ask && risk.risky ? `<div class="note-warn" role="alert">⚠ ${esc(risk.reason)}</div>` : ""}
      <pre class="mono">${window.SLMultitaskerMarkdown ? window.SLMultitaskerMarkdown.highlight(d.body, lang) : esc(d.body)}</pre>
      ${e.output && !e.refused && (d.kind === "run" || e.failed) ? `<pre class="mono dim">${esc(e.output)}</pre>` : ""}
    </div>`;
  }
  function renderOneChatMsg(m, mi) {
    if (m.role === "user") {
      return `<div class="cd-msg user"><div class="cd-msg-text">${esc(m.content)}</div></div>`;
    }
    const by = m.from ? `<div class="cd-msg-by">${esc(m.from)}</div>` : "";
    const note = m.note ? `<div class="note-warn" role="alert">${esc(m.note)}</div>` : "";
    if (m.log) {
      const busy = state.chatWriting && mi === state.chat.length - 1 && !askingCall();
      const now = m.status || (m.thinking ? `Thinking… ~${Math.ceil(m.thinking / 4)} tokens` : "Working…");
      return `<div class="cd-msg assistant">${by}${m.log.map((e, ei) => drawAgentStep(e, mi, ei)).join("")}${busy ? `<div class="dim">${esc(now)}</div>` : ""}${note}</div>`;
    }
    const blocks = parseCodeBlocks(m.content || "");
    const between = String(m.content || "").split(/```[^\n`]*\n[\s\S]*?```/);
    const text = t => t?.trim() ? `<div class="cd-msg-text text">${prose(t.trim())}</div>` : "";
    const blocksHtml = text(between[0]) + blocks.map((b, bi) => `
      <div class="cd-code-card">
        <div class="row">
          <span class="mono dim grow" style="font-size:11px">${esc(b.isDiff ? "DIFF" : b.lang.toUpperCase())}${b.hintPath ? " · " + esc(b.hintPath) : ""}</span>
          <button type="button" class="quiet" data-copy-blk="${mi}:${bi}">Copy</button>
          <button type="button" class="quiet" data-apply-blk="${mi}:${bi}">${b.isDiff ? "Preview & Apply Patch" : "Preview & Apply"}</button>
        </div>
        <pre class="mono">${window.SLMultitaskerMarkdown ? window.SLMultitaskerMarkdown.highlight(b.code, b.isDiff ? "diff" : b.lang) : esc(b.code)}</pre>
      </div>${text(between[bi + 1])}`).join("");
    const waiting = state.chatWriting && mi === state.chat.length - 1 && !m.content ? `<div class="dim">${m.thinking ? `Thinking… ~${Math.ceil(m.thinking / 4)} tokens` : `Waiting for ${esc(m.from || "the model")}…`}</div>` : "";
    return `<div class="cd-msg assistant">${by}${waiting}${blocksHtml}${note}</div>`;
  }
  function drawChat() {
    const box = $("cd-ai-log");
    if (!box) return;
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    if (!state.chat.length) {
      box.innerHTML = `<div class="dim" style="font-size:12.5px;padding:10px">Say what you want changed or explained. The agent looks through the open folder by itself, and asks you before it saves a file or runs a command.</div>`;
      return;
    }
    if (state.chatWriting && box.children.length === state.chat.length && box.lastElementChild?.classList?.contains("cd-msg")) {
      const lastIdx = state.chat.length - 1;
      const tmp = document.createElement("div");
      tmp.innerHTML = renderOneChatMsg(state.chat[lastIdx], lastIdx);
      if (tmp.firstElementChild) box.replaceChild(tmp.firstElementChild, box.lastElementChild);
    } else {
      box.innerHTML = state.chat.map((m, mi) => renderOneChatMsg(m, mi)).join("");
    }
    if (atEnd) box.scrollTop = box.scrollHeight;
  }

  // ---------- which AI answers: the agent, the local model alone, or a linked cloud provider ----------
  const cloudProvider = () => state.ai.providers.find(p => p.id === state.ai.provider && p.linked) || null;

  function renderAiPicker() {
    const prov = $("cd-ai-provider"), model = $("cd-ai-model"), note = $("cd-ai-note");
    if (!prov || !model || !note) return;
    const cloud = cloudProvider();
    prov.innerHTML = `<option value="">Pi agent, on your local model</option><option value="local">Local model, chat only</option>` +
      state.ai.providers.filter(p => p.linked).map(p => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join("");
    prov.value = cloud ? cloud.id : state.ai.provider === "local" ? "local" : "";
    prov.disabled = state.chatWriting;
    model.hidden = !cloud;
    model.disabled = state.chatWriting || state.ai.loading || !state.ai.models.length;
    if (!cloud) {
      const local = window.SLMultitaskerModels?.getActiveModel?.() || "";
      note.textContent = local ? `${local}, on your PC` : "Choose a local model at the top, or link a cloud AI.";
      return;
    }
    const picked = state.ai.picked[cloud.id] || "";
    const opt = m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`;
    model.innerHTML = `<option value="">${state.ai.loading ? "Loading models…" : "Choose a model…"}</option>` +
      groupModels(state.ai.models).map(g => g.label ? `<optgroup label="${esc(g.label)}">${g.items.map(opt).join("")}</optgroup>` : g.items.map(opt).join("")).join("");
    model.value = state.ai.models.some(m => m.id === picked) ? picked : "";
    note.textContent = state.ai.error || `Sends your question, this chat, and the open and pinned files to ${cloud.label}.`;
  }

  async function loadAiModels(force = false) {
    const cloud = cloudProvider();
    state.ai.models = [];
    state.ai.error = "";
    state.ai.loading = Boolean(cloud);
    renderAiPicker();
    if (!cloud) return;
    let rows = [], error = "";
    try {
      rows = (await helper(`/code/ai/models?provider=${encodeURIComponent(cloud.id)}${force ? "&force=1" : ""}`)).models || [];
      if (!rows.length) error = `${cloud.label} lists no chat models for this account.`;
    } catch (err) { error = err.message; }
    if (state.ai.provider !== cloud.id) return; // switched meanwhile
    Object.assign(state.ai, { models: rows, error, loading: false });
    renderAiPicker();
  }

  async function refreshAi() {
    try { state.ai.providers = (await helper("/code/ai/status")).providers || []; } catch { state.ai.providers = []; }
    if (cloudProvider() && (state.ai.models.length || state.ai.loading)) renderAiPicker();
    else await loadAiModels();
  }

  function pickProvider(id) {
    state.ai.provider = id;
    saveAiChoice();
    return loadAiModels();
  }

  function renderLinks(message = "", bad = false) {
    const box = $("cd-link-list");
    if (!box) return;
    // Keep a half-typed key when the list redraws
    const typed = Object.fromEntries([...box.querySelectorAll("input[data-link-field]")].map(i => [i.dataset.linkField, i.value]));
    const open = new Set([...box.querySelectorAll("details[open]")].map(d => d.dataset.link));
    box.innerHTML = state.ai.providers.map(p => {
      const wait = p.signInStatus === "waiting";
      const stateText = p.linked ? `Linked${p.account ? ` as ${p.account}` : ""}` : wait ? "Waiting for your browser…" : "Not linked";
      const signIn = p.signIn ? `<div class="row"><button type="button" class="main-btn" data-link-signin="${esc(p.id)}">${p.id === "chatgpt" ? "Continue with ChatGPT" : `Sign in with ${esc(p.label)}`}</button><span class="dim">Opens in your browser.</span></div>` : "";
      const key = p.key ? `<form class="cd-link-form" data-link-form="${esc(p.id)}">
          ${p.needsUrl ? `<label class="field">Address<input type="text" data-link-field="${esc(p.id)}:url" placeholder="https://api.example.com/v1" value="${esc(p.baseUrl)}" autocomplete="off" required></label>` : ""}
          <label class="field">API key${p.keyOptional ? " (if it needs one)" : ""}<input type="password" data-link-field="${esc(p.id)}:key" autocomplete="off" spellcheck="false" ${p.keyOptional ? "" : "required"}></label>
          <div class="row"><button type="submit">${p.linked ? "Replace" : "Link"}</button>${p.keyUrl ? `<a href="${esc(p.keyUrl)}" target="_blank" rel="noopener noreferrer">Get a key</a>` : ""}</div>
        </form>` : "";
      return `<details class="cd-link" data-link="${esc(p.id)}"${open.has(p.id) ? " open" : ""}>
        <summary><b class="grow">${esc(p.label)}</b><span class="${p.linked ? "cd-link-on" : "dim"}">${esc(stateText)}</span></summary>
        <div class="cd-link-body"><span class="dim">${esc(p.hint)}</span>
          ${p.signInError && !p.linked ? `<div class="note-warn" role="alert">${esc(p.signInError)}</div>` : ""}${signIn}${key}
          ${p.linked ? `<div class="row"><button type="button" class="quiet danger" data-link-remove="${esc(p.id)}">Unlink</button></div>` : ""}
        </div></details>`;
    }).join("") || `<div class="dim">Cloud AIs need the local helper. Start the app with <code>code-llm -chat</code>, or restart it if you just updated.</div>`;
    for (const i of box.querySelectorAll("input[data-link-field]")) if (typed[i.dataset.linkField]) i.value = typed[i.dataset.linkField];
    const msg = $("cd-link-msg");
    msg.textContent = message;
    msg.className = `grow ${bad ? "note-warn" : "dim"}`;
  }

  // After linking, use the new provider straight away.
  async function afterLink(id, providers) {
    state.ai.providers = providers;
    const label = providers.find(p => p.id === id)?.label || id;
    const field = $("cd-link-list")?.querySelector(`input[data-link-field="${id}:key"]`);
    if (field) field.value = "";
    renderLinks(`${label} is linked. Choose its model in the coding chat.`);
    await pickProvider(id);
  }

  let signInTimer = 0;
  function watchSignIn(id) {
    clearInterval(signInTimer);
    const until = Date.now() + 10 * 60000;
    signInTimer = setInterval(async () => {
      let providers;
      try { providers = (await helper("/code/ai/status")).providers || []; } catch { return; }
      const p = providers.find(x => x.id === id);
      if (p?.signInStatus === "waiting" && Date.now() < until) return;
      clearInterval(signInTimer);
      state.ai.providers = providers;
      if (p?.signInStatus === "done" && p.linked) await afterLink(id, providers);
      else renderLinks(p?.signInError || "The sign-in wasn't finished. Try again.", true);
    }, 2000);
  }

  function wireAiLinks() {
    $("cd-ai-provider")?.addEventListener("change", e => pickProvider(e.target.value));
    $("cd-ai-model")?.addEventListener("change", e => {
      if (e.target.value) state.ai.picked[state.ai.provider] = e.target.value;
      else delete state.ai.picked[state.ai.provider];
      saveAiChoice();
    });
    $("cd-ai-link")?.addEventListener("click", async () => {
      renderLinks();
      $("cd-link-box").showModal();
      await refreshAi();
      renderLinks();
    });
    $("cd-link-close")?.addEventListener("click", () => $("cd-link-box").close());
    $("cd-link-list")?.addEventListener("submit", async e => {
      const id = e.target.dataset.linkForm;
      if (!id) return;
      e.preventDefault();
      const val = f => e.target.querySelector(`[data-link-field="${id}:${f}"]`)?.value.trim() || "";
      const btn = e.target.querySelector("button[type=submit]");
      btn.disabled = true;
      btn.textContent = "Checking…";
      try {
        const res = await helper("/code/ai/link", { provider: id, key: val("key"), baseUrl: val("url") });
        await afterLink(id, res.providers);
      } catch (err) { renderLinks(err.message, true); }
    });
    $("cd-link-list")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      const signIn = b.dataset.linkSignin, remove = b.dataset.linkRemove;
      if (!signIn && !remove) return;
      b.disabled = true;
      try {
        if (signIn) {
          await helper("/code/ai/signin", { provider: signIn });
          state.ai.providers = (await helper("/code/ai/status")).providers || [];
          renderLinks("Finish signing in in your browser, then come back here.");
          watchSignIn(signIn);
        } else {
          const res = await helper("/code/ai/unlink", { provider: remove });
          state.ai.providers = res.providers;
          delete state.ai.picked[remove];
          if (state.ai.provider === remove) await pickProvider("");
          else { saveAiChoice(); renderAiPicker(); }
          renderLinks(res.warning || "Unlinked.", Boolean(res.warning));
        }
      } catch (err) { renderLinks(err.message, true); }
    });
  }

  function syncSendButton() {
    const b = $("cd-ai-send");
    if (!b) return;
    b.textContent = state.chatWriting ? "Stop" : "Send";
    b.classList.toggle("main-btn", !state.chatWriting);
  }

  // ---------- the coding agent Pi, which runs hidden in the helper ----------
  const PI_CONTEXT = 49152; // Pi shortens the chat once less than 16k is free and keeps the last 20k, so it needs more than 36k
  const piSend = record => helper("/code/pi/send", { id: state.pi?.id, record });
  const answerPi = (e, yes) => { const id = e.ask; e.ask = ""; e.refused = !yes; renderChat(true); syncCodingTask(); return piSend({ type: "extension_ui_response", id, value: yes ? "yes" : "no" }); };

  async function startPi(model, reply) {
    if ((window.slServerCtx || 0) < PI_CONTEXT) {
      reply.status = "Giving the model 48k context, which the agent needs…";
      renderChat();
      await window.SLMultitaskerModels.ensureContext(PI_CONTEXT);
    }
    const key = `${state.workspace.root}|${model}|${window.slServerCtx}`;
    if (state.pi?.key === key) return false;
    reply.status = "Starting Pi…";
    renderChat();
    state.pi = null;
    state.pi = { ...await helper("/code/pi/start", { model }), key };
    return true;
  }

  // Which files the agent will change, in order. The one it is on opens in the editor.
  function renderMap() {
    const box = $("cd-map"), { steps, at } = state.map;
    box.hidden = !steps.length;
    box.innerHTML = `<b>Progress map</b> <span class="dim">${at} of ${steps.length}</span><ol>${steps.map((s, i) =>
      `<li class="${i < at ? "done" : i === at ? "now" : ""}"><span aria-hidden="true">${i < at ? (s.changed ? "✓" : "–") : i === at ? "●" : "○"}</span> ${esc(s.goal)}${i < at && !s.changed ? " (no edit)" : ""} <button type="button" class="quiet mono" data-map-file="${esc(s.file)}">${esc(s.file)}</button></li>`).join("")}</ol>`;
  }
  const projectPath = p => describeToolCall("edit", { path: p }, state.workspace.root).path;
  const showFile = async p => { if (state.tree.some(e => e.type === "file" && e.path === projectPath(p))) await openFile(projectPath(p)); };

  // Reads the agent's events until it is finished.
  async function followPi(reply) {
    for (;;) {
      const got = await helper(`/code/pi/events?id=${state.pi.id}&after=${state.pi.next}`);
      state.pi.next = got.next;
      for (const ev of got.events) {
        const call = ev.toolCallId && reply.log.find(e => e.id === ev.toolCallId);
        if (ev.type !== "extension_ui_request") reply.status = "";
        if (ev.type === "text_delta") {
          if (reply.log.at(-1)?.text === undefined) reply.log.push({ text: "" });
          reply.log.at(-1).text += ev.delta;
          reply.content += ev.delta;
        } else if (ev.type === "thinking_delta") reply.thinking = (reply.thinking || 0) + ev.delta.length;
        else if (ev.type === "tool_execution_start") { reply.thinking = 0; reply.log.push({ id: ev.toolCallId, name: ev.toolName, args: ev.args }); }
        else if (ev.type === "tool_execution_end" && call) {
          if (ev.isError && (call.name === "plan" || ev.text.startsWith("Call plan first"))) { reply.log.splice(reply.log.indexOf(call), 1); continue; } // it tries again after planning
          Object.assign(call, { ask: "", done: true, failed: ev.isError, output: ev.text });
          if (!ev.isError && describeToolCall(call.name, call.args).kind === "edit") await reloadOpenFiles();
        } else if (ev.type === "extension_ui_request" && ev.statusKey === "map") {
          state.map = JSON.parse(ev.statusText);
          renderMap();
          if (state.map.steps[state.map.at]) await showFile(state.map.steps[state.map.at].file);
        } else if (ev.type === "extension_ui_request" && ev.method === "select") {
          const asked = reply.log.find(e => e.id === ev.title);
          if (asked) asked.ask = ev.id;
          if (asked?.args?.path) await showFile(asked.args.path);
          if (!asked || state.chatAbort?.signal.aborted) await answerPi(asked || { ask: ev.id }, false);
        } else if (ev.type === "compaction_start") reply.status = "Shortening the earlier chat…";
        else if (ev.type === "message_end") reply.note = `Error: ${ev.error}`;
        else if (ev.type === "response" && !ev.success) throw new Error(ev.error);
        else if (ev.type === "exit") { state.pi = null; throw new Error(ev.error); }
        else if (ev.type === "agent_settled") return;
      }
      renderChat();
      syncCodingTask();
    }
  }

  async function askPi(q) {
    const model = window.SLMultitaskerModels?.getActiveModel?.() || "";
    if (!model) { toast("Choose a model at the top first."); return false; }
    const unsaved = unsavedTabs();
    if (unsaved.length) { toast(`Save ${unsaved[0].path} first, so the agent works on what you see.`); return false; }
    let pi;
    try { pi = await helper("/code/pi"); } catch (err) { toast(err.message); return false; }
    if (!pi.installed) {
      toast("The agent needs Pi, a free program. Install it once, then send your message again.");
      $("cd-term").hidden = false;
      askConfirmCommand(pi.npm ? "npm install -g --ignore-scripts @earendil-works/pi-coding-agent" : 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://pi.dev/install.ps1 | iex"');
      return false;
    }
    if (state.chatWriting) return false; // a second click while Pi was looked up
    state.chatWriting = true;
    const abort = state.chatAbort = new AbortController();
    const asked = { role: "user", content: q }, reply = { role: "assistant", content: "", log: [], from: "Pi" };
    const stop = () => {
      reply.log.filter(e => e.ask).forEach(e => answerPi(e, false).catch(() => {}));
      if (state.pi) piSend({ type: "abort" }).catch(() => {});
    };
    abort.signal.addEventListener("abort", stop);
    let failed = false;
    try {
      state.chat.push(asked, reply);
      syncSendButton(); renderAiPicker(); syncCodingTask(); renderChat(true);
      const isNew = await startPi(model, reply);
      if (abort.signal.aborted) return true;
      const tab = activeTab(), ta = $("cd-editor");
      const selection = tab && ta && ta.selectionEnd > ta.selectionStart ? ta.value.slice(ta.selectionStart, ta.selectionEnd).slice(0, CONTEXT_LIMITS.local.selection) : "";
      const about = [
        isNew && projectOutline(state.tree),
        tab && !tab.scratch && `Open in the editor: ${tab.path}`,
        state.pinned.length && `Pinned files: ${state.pinned.join(", ")}`,
        selection && `Selected lines:\n\`\`\`\n${selection}\n\`\`\``,
      ].filter(Boolean).join("\n");
      await piSend({ type: "set_thinking_level", level: { off: "off", full: "high" }[document.body.dataset.thinkMode] || "low" });
      await piSend({ type: "prompt", message: about ? `${q}\n\n${about}` : q });
      await followPi(reply);
      if (!reply.log.length && !reply.note) reply.note = "The model sent an empty reply.";
    } catch (err) {
      if (!abort.signal.aborted) { failed = true; reply.note = `Error: ${err.message}`; }
      if (/agent was restarted/.test(err.message)) state.pi = null;
    } finally {
      if (abort.signal.aborted) reply.note = "Stopped.";
      if (!reply.content) asked.failed = reply.failed = true;
      reply.log.forEach(e => { e.ask = ""; });
      state.chatWriting = false;
      state.chatAbort = null;
      syncSendButton(); renderAiPicker(); renderChat(true);
      syncCodingTask(failed ? "error" : "done");
      if (reply.log.some(e => e.done && !e.failed && describeToolCall(e.name, e.args).kind !== "look")) await reloadOpenFiles();
    }
    return true;
  }

  async function reloadOpenFiles() {
    for (const t of state.tabs.filter(t => !t.scratch && !t.dirty)) {
      try {
        const { content } = await helper(`/code/file?path=${encodeURIComponent(t.path)}`);
        if (!t.dirty) t.content = t.original = content;
      } catch {} // deleted meanwhile: the tab keeps its text
    }
    renderEditor();
    await refreshTree();
    await refreshGit();
  }

  // Returns false when nothing was sent, so the question can go back into the box.
  async function askCodingAI(question, action = "") {
    if (state.chatWriting) return;
    const q = String(question || "").trim();
    if (!q) return;
    const cloud = cloudProvider();
    if (!cloud && state.ai.provider !== "local" && state.helperOnline && state.workspace.root) return askPi(q);
    let model;
    if (cloud) {
      model = $("cd-ai-model")?.value || "";
      if (!model) { toast(state.ai.error || `Choose a model for ${cloud.label} above the chat first.`); return; }
    } else {
      model = window.SLMultitaskerModels?.getActiveModel?.() || "";
      if (!model) { toast("Choose a model at the top first."); return; }
    }
    state.chatWriting = true; // from here on, so a second click can't send twice while files load
    const abort = state.chatAbort = new AbortController();
    const reply = { role: "assistant", content: "", from: cloud ? `${state.ai.models.find(m => m.id === model)?.name || model} · ${cloud.label}` : "" };
    const asked = { role: "user", content: q };
    let aiFailed = false;
    try {
      const tab = activeTab();
      const ta = $("cd-editor");
      const selection = ta && ta.selectionEnd > ta.selectionStart ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : "";
      const history = state.chat.slice();
      state.chat.push(asked, reply);
      syncSendButton();
      renderAiPicker();
      syncCodingTask();
      renderChat();
      const extraFiles = [];
      for (const p of state.pinned.slice(0, 4)) {
        if (p === tab?.path) continue;
        const open = state.tabs.find(t => t.path === p);
        if (open) extraFiles.push({ path: open.path, content: open.content });
        else try { extraFiles.push(await helper(`/code/file?path=${encodeURIComponent(p)}`)); } catch (err) { toast(`${p} wasn't sent: ${err.message}`); }
      }
      let gitDiff = "";
      if (action === "review" && state.git?.isGit) {
        try { gitDiff = [(await helper("/code/git/diff?staged=1")).diff, (await helper("/code/git/diff")).diff].filter(Boolean).join("\n"); } catch {}
      }
      const messages = buildCodingMessages({ question: q, history, activeFile: tab, selection, extraFiles, gitDiff, limits: cloud ? CONTEXT_LIMITS.cloud : CONTEXT_LIMITS.local });
      const url = cloud ? `${window.SLMultitaskerModels.HELPER}/code/ai/chat` : window.SLMultitaskerModels.apiUrl("/v1/chat/completions");
      const think = cloud ? null : window.SLMultitasker?.applyThinkingMode?.(messages, document.body.dataset.thinkMode || "compact");
      const body = cloud ? { provider: cloud.id, model, messages } : {
        model,
        messages: think?.messages || messages,
        ...(think?.extraBody || {}),
        stream: true,
        temperature: Number.isFinite(Number($("temp")?.value)) ? Number($("temp").value) : 0.3,
        max_tokens: Number($("max")?.value) || 2048,
      };
      const resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: abort.signal });
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}));
        throw new Error(d.error?.message || (typeof d.error === "string" ? d.error : "") || `HTTP ${resp.status}`);
      }
      let streamError = "", lastProgPush = 0;
      const feed = createStreamParser({
        onText: t => {
          reply.content += t;
          renderChat();
          const now = Date.now();
          if (now - lastProgPush > 350) { lastProgPush = now; syncCodingTask(); }
        },
        onThinking: t => { reply.thinking = (reply.thinking || 0) + t.length; renderChat(); },
        onEnd: why => { if (why === "length" && !reply.note) reply.note = "Reached the max reply limit. Raise Max reply in Chat if you want longer answers."; },
        onNote: t => { reply.note = t; },
        onError: t => { streamError = t; },
      });
      const reader = resp.body.getReader(), dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        feed(dec.decode(value, { stream: true }));
      }
      if (streamError) throw new Error(streamError);
      if (!reply.content && !reply.note) reply.note = "The model sent an empty reply.";
    } catch (err) {
      if (abort.signal.aborted) reply.note = "Stopped.";
      else { aiFailed = true; reply.note = `Error: ${err.message}`; }
    } finally {
      if (!reply.content) asked.failed = reply.failed = true; // don't resend an unanswered question as history
      state.chatWriting = false;
      state.chatAbort = null;
      syncSendButton();
      renderAiPicker();
      renderChat();
      syncCodingTask(aiFailed ? "error" : "done");
    }
  }

  function renderAll() {
    renderHeader();
    renderRail();
    renderEditor();
    renderChatContext();
    renderAiPicker();
    renderChat();
    if (!state.termTabs.length) loadTermTabsForWorkspace();
    else { renderTermTabs(); renderTermOutput(); }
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
      const unsaved = unsavedTabs();
      if (unsaved.length && !confirm(`Open another folder and lose the unsaved changes in ${unsaved.map(t => t.path).join(", ")}?`)) return;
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
    // In a narrow window the AI chat floats over the editor, so it starts closed there.
    const narrow = window.matchMedia?.("(max-width: 1120px)");
    const placeAi = () => { if ($("cd-ai")) $("cd-ai").hidden = narrow.matches; };
    if (narrow) { placeAi(); narrow.addEventListener("change", placeAi); }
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
      if (state.tree.some(e => e.path.toLowerCase() === rel.toLowerCase())) { toast(`${rel} already exists.`); return openFile(state.tree.find(e => e.path.toLowerCase() === rel.toLowerCase()).path); }
      askConfirmDiff({
        title: `Create new file: ${rel}`,
        path: rel,
        oldText: "",
        newText: "",
        onApply: async () => {
          await helper("/code/file", { path: rel, content: "", create: true });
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
      if (d.dir) {
        if (state.shut.has(d.dir)) state.shut.delete(d.dir); else state.shut.add(d.dir);
        const top = $("cd-rail-body").scrollTop;
        renderRail();
        $("cd-rail-body").scrollTop = top;
        $("cd-rail-body").querySelector(`[data-dir="${CSS.escape(d.dir)}"]`)?.focus();
        return;
      }
      if (d.pin) {
        const p = d.pin;
        state.pinned = state.pinned.includes(p) ? state.pinned.filter(x => x !== p) : [...state.pinned, p];
        renderRail(); renderChatContext();
        return;
      }
      if (d.hitPath) return openFile(d.hitPath, +d.hitLine || 1);
      if (d.gitDiff) {
        const file = state.git.files.find(f => f.path === d.gitDiff);
        if (file?.code === "??" || (file?.code[0] === "A" && d.gitStaged !== "1")) return openFile(d.gitDiff); // a new file has nothing to compare with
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
          await reloadCleanTabs();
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
      if (state.centerTab === "split") renderPreview();
    });
    ta?.addEventListener("scroll", () => { if ($("cd-gutter")) $("cd-gutter").scrollTop = ta.scrollTop; });
    ta?.addEventListener("click", updateStatusBar);
    ta?.addEventListener("keyup", updateStatusBar);
    ta?.addEventListener("select", updateStatusBar);
    let tabLeaves = false;
    ta?.addEventListener("blur", () => { tabLeaves = false; });
    ta?.addEventListener("input", () => { tabLeaves = false; });
    // execCommand keeps the browser's own undo working in the editor
    const insertText = t => { if (!document.execCommand("insertText", false, t)) { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, "end"); ta.dispatchEvent(new Event("input")); } };
    window.addEventListener("beforeunload", e => { if (unsavedTabs().length) e.preventDefault(); });
    ta?.addEventListener("keydown", e => {
      if (e.key === "Escape") { tabLeaves = true; return; } // Escape, then Tab, leaves the editor
      if (e.key === "Tab" && !tabLeaves) {
        e.preventDefault();
        const s = ta.selectionStart, end = ta.selectionEnd, from = ta.value.lastIndexOf("\n", s - 1) + 1;
        if (e.shiftKey || ta.value.slice(s, end).includes("\n")) {
          const old = ta.value.slice(from, end), next = e.shiftKey ? old.replace(/^(?: {1,2}|\t)/gm, "") : old.replace(/^(?=.)/gm, "  ");
          const lead = e.shiftKey ? old.length - old.replace(/^(?: {1,2}|\t)/, "").length : -2;
          if (next !== old) { ta.setSelectionRange(from, end); insertText(next); ta.setSelectionRange(Math.max(from, s - lead), from + next.length); }
        } else insertText("  ");
      } else if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        $("cd-save-btn")?.click();
      } else if ((e.key === "z" || e.key === "Z") && e.altKey) {
        e.preventDefault();
        $("cd-wrap-btn")?.click();
      }
    });
    $("cd-wrap-btn")?.addEventListener("click", () => {
      wordWrap = !wordWrap;
      try { localStorage.setItem("sl_multitasker_cd_wrap", wordWrap ? "1" : "0"); } catch {}
      applyWrapUi();
    });
    $("cd-copy-btn")?.addEventListener("click", () => {
      const tab = activeTab();
      if (!tab) return;
      navigator.clipboard?.writeText(tab.content || "")?.then(() => toast(`Copied ${tab.path.split("/").pop()}`)).catch(() => {});
    });
    applyWrapUi();
    $("cd-save-btn")?.addEventListener("click", () => {
      const tab = activeTab();
      if (!tab || tab.scratch || !tab.dirty) return;
      askConfirmDiff({
        title: `Save ${tab.path}`,
        path: tab.path,
        oldText: tab.original,
        newText: tab.content,
        onApply: async (patchedContent) => {
          const next = typeof patchedContent === "string" ? patchedContent : tab.content;
          const prev = tab.original;
          await helper("/code/file", { path: tab.path, content: next });
          // Changes that were left out of this save stay in the editor, still unsaved.
          tab.original = next;
          tab.dirty = tab.content !== next;
          if (tab.dirty) toast("Saved the selected changes. The others are still unsaved in the editor.");
          renderEditor();
          refreshGit();
          if (window.SLMultitaskerQoL?.pushUndo && prev !== next) {
            window.SLMultitaskerQoL.pushUndo({
              label: `Saved ${tab.path}`,
              onUndo: async () => {
                await helper("/code/file", { path: tab.path, content: prev });
                tab.content = tab.original = prev;
                tab.dirty = false;
                renderEditor();
                refreshGit();
              },
            });
          } else toast(`Saved ${tab.path}`);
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
    $("cd-diff-body")?.addEventListener("change", e => {
      const cb = e.target.closest?.("[data-hunk-id]");
      if (!cb || !state.pendingDiff) return;
      const id = Number(cb.dataset.hunkId);
      if (cb.checked) state.pendingDiff.selected.add(id);
      else state.pendingDiff.selected.delete(id);
      renderPendingDiffHunks();
    });
    $("cd-diff-body")?.addEventListener("click", e => {
      if (!state.pendingDiff) return;
      if (e.target.id === "cd-hunk-all") {
        state.pendingDiff.selected = new Set(state.pendingDiff.hunks.map(h => h.id));
        renderPendingDiffHunks();
      } else if (e.target.id === "cd-hunk-none") {
        state.pendingDiff.selected.clear();
        renderPendingDiffHunks();
      }
    });
    $("cd-diff-apply")?.addEventListener("click", async () => {
      const pd = state.pendingDiff;
      const fn = pd?.onApply || state.pendingDiffAction;
      state.pendingDiff = null;
      state.pendingDiffAction = null;
      $("cd-diff-box").close();
      if (!fn) return;
      const patchedContent = pd && pd.hunks.length
        ? applySelectedHunks(pd.oldText, pd.hunks, pd.selected)
        : pd?.newText;
      try { await fn(patchedContent, pd); } catch (err) { toast("Apply failed: " + err.message); }
    });
    $("cd-diff-cancel")?.addEventListener("click", () => { state.pendingDiff = null; state.pendingDiffAction = null; $("cd-diff-box").close(); });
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
      const id = activeTermTab().jobId;
      if (!id) return;
      try { await helper("/code/exec/stop", { id }); toast("Stopping command…"); } catch (err) { toast(err.message); }
    });
    $("cd-term-clear")?.addEventListener("click", () => {
      const t = activeTermTab();
      if (termBusy(t)) { toast("Stop the command first, then clear it."); return; }
      const prevOut = t.output;
      const prevExit = t.exitCode;
      t.output = ""; t.exitCode = ""; t.badgeColor = "";
      renderTermOutput();
      saveTermTabsForWorkspace();
      if (prevOut && window.SLMultitaskerQoL?.pushUndo) {
        window.SLMultitaskerQoL.pushUndo({
          label: `Cleared ${t.name}`,
          onUndo: () => { t.output = prevOut; t.exitCode = prevExit; renderTermOutput(); saveTermTabsForWorkspace(); },
        });
      }
    });
    $("cd-term-tabs")?.addEventListener("click", e => {
      if (e.target.id === "cd-term-add") {
        if (state.termTabs.length >= 8) { toast("Maximum 8 terminal tabs per workspace."); return; }
        const tab = newTermTab(state.termTabs.length + 1);
        state.termTabs.push(tab);
        state.activeTermId = tab.id;
        renderTermTabs(); renderTermOutput(); saveTermTabsForWorkspace();
        $("cd-term-cmd")?.focus();
        return;
      }
      const sel = e.target.closest?.("[data-term-sel]");
      if (sel) {
        state.activeTermId = sel.dataset.termSel;
        renderTermTabs(); renderTermOutput(); saveTermTabsForWorkspace();
        return;
      }
      const cls = e.target.closest?.("[data-term-close]");
      if (cls && state.termTabs.length > 1) {
        const id = cls.dataset.termClose;
        const idx = state.termTabs.findIndex(x => x.id === id);
        if (idx < 0) return;
        const removed = state.termTabs[idx];
        if (termBusy(removed)) { toast("A command is still running there. Stop it first."); return; }
        state.termTabs.splice(idx, 1);
        if (state.activeTermId === id) state.activeTermId = state.termTabs[Math.max(0, idx - 1)].id;
        renderTermTabs(); renderTermOutput(); saveTermTabsForWorkspace();
        if (removed.output && window.SLMultitaskerQoL?.pushUndo) {
          window.SLMultitaskerQoL.pushUndo({
            label: `Closed ${removed.name}`,
            onUndo: () => {
              state.termTabs.splice(Math.min(idx, state.termTabs.length), 0, removed);
              state.activeTermId = removed.id;
              renderTermTabs(); renderTermOutput(); saveTermTabsForWorkspace();
            },
          });
        }
      }
    });
    $("cd-term-out")?.addEventListener("click", e => {
      const lnk = e.target.closest?.("[data-term-path]");
      if (!lnk) return;
      const rel = lnk.dataset.termPath;
      const line = Number(lnk.dataset.termLine) || 1;
      if (rel) openFile(rel, line);
    });
    // Quick-Open button & modal
    let qoResults = [], qoIdx = 0;
    function renderQuickOpen() {
      const box = $("cd-qo-list"); if (!box) return;
      const q = $("cd-qo-input")?.value || "";
      const tab = activeTab();
      qoResults = rankQuickOpen(state.tree, tab?.content || "", tab?.path || "", q);
      if (qoIdx >= qoResults.length) qoIdx = 0;
      box.innerHTML = qoResults.length
        ? qoResults.map((it, i) => `<button type="button" class="qol-pal-row${i === qoIdx ? " on" : ""}" data-qi="${i}">` +
            `<span class="qol-pal-cat">${esc(it.kind === "symbol" ? it.symKind : "file")}</span>` +
            `<span class="qol-pal-main"><b>${esc(it.label)}</b><small>${esc(it.detail)}</small></span>` +
          `</button>`).join("")
        : `<div class="dim" style="padding:14px">${state.workspace.root ? "No matching files or symbols." : "Open a project folder or type # to jump symbols in scratchpad."}</div>`;
    }
    function runQuickOpenIdx(i) {
      const it = qoResults[i];
      if (!it) return;
      $("cd-qo-box")?.close();
      openFile(it.path, it.line || 0);
    }
    $("cd-qo-btn")?.addEventListener("click", openQuickOpen);
    $("cd-qo-input")?.addEventListener("input", () => { qoIdx = 0; renderQuickOpen(); });
    $("cd-qo-input")?.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { e.preventDefault(); qoIdx = (qoIdx + 1) % Math.max(1, qoResults.length); renderQuickOpen(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); qoIdx = (qoIdx - 1 + Math.max(1, qoResults.length)) % Math.max(1, qoResults.length); renderQuickOpen(); }
      else if (e.key === "Enter") { e.preventDefault(); runQuickOpenIdx(qoIdx); }
    });
    $("cd-qo-list")?.addEventListener("click", e => {
      const b = e.target.closest?.("[data-qi]");
      if (b) runQuickOpenIdx(Number(b.dataset.qi));
    });
    $("cd-qo-box")?.addEventListener("click", e => { if (e.target.id === "cd-qo-box") e.target.close(); });
    // Draggable split divider
    const splitEl = $("cd-split-handle");
    if (splitEl) {
      let dragging = false;
      splitEl.addEventListener("pointerdown", e => {
        dragging = true;
        splitEl.setPointerCapture(e.pointerId);
      });
      splitEl.addEventListener("pointermove", e => {
        if (!dragging) return;
        const stage = $("cd-center-stage");
        if (!stage) return;
        const r = stage.getBoundingClientRect();
        const pct = ((e.clientX - r.left) / Math.max(1, r.width)) * 100;
        state.splitRatio = Math.max(25, Math.min(75, Math.round(pct)));
        stage.style.gridTemplateColumns = `${state.splitRatio}% 6px 1fr`;
      });
      const endDrag = () => { if (dragging) { dragging = false; saveSplitRatio(); } };
      splitEl.addEventListener("pointerup", endDrag);
      splitEl.addEventListener("pointercancel", endDrag);
      splitEl.addEventListener("dblclick", () => {
        state.splitRatio = 50;
        const stage = $("cd-center-stage");
        if (stage) stage.style.gridTemplateColumns = "50% 6px 1fr";
        saveSplitRatio();
      });
    }
    window.__cdRenderQuickOpen = renderQuickOpen;
    wireAiLinks();
    $("cd-ai-new")?.addEventListener("click", () => {
      if (state.chatWriting || !state.chat.length) return;
      const old = state.chat;
      state.chat = [];
      state.map = { steps: [], at: 0 };
      renderMap();
      if (state.pi) { state.pi = null; helper("/code/pi/stop", {}).catch(() => {}); } // a new chat starts the agent afresh
      renderChat();
      window.SLMultitaskerQoL?.pushUndo?.({ label: "Cleared the coding chat", onUndo: () => { state.chat = old; renderChat(); } });
    });
    $("cd-ai-form")?.addEventListener("submit", e => {
      e.preventDefault();
      if (state.chatWriting) { state.chatAbort?.abort(); return; }
      const q = $("cd-ai-input").value.trim();
      if (!q) return;
      $("cd-ai-input").value = "";
      askCodingAI(q).then(sent => { if (sent === false && !$("cd-ai-input").value) $("cd-ai-input").value = q; });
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
    $("cd-map")?.addEventListener("click", e => { const f = e.target.closest("[data-map-file]")?.dataset.mapFile; if (f) showFile(f); });
    $("cd-ai-log")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.do === "code") { navigator.clipboard?.writeText(b.nextElementSibling.textContent).then(() => toast("Copied")).catch(() => {}); return; }
      if (b.dataset.agentYes || b.dataset.agentNo) {
        const [mi, ei] = (b.dataset.agentYes || b.dataset.agentNo).split(":").map(Number);
        const step = state.chat[mi]?.log?.[ei];
        const clash = b.dataset.agentYes && step?.args?.path && unsavedTabs().find(t => t.path === projectPath(step.args.path));
        if (clash) { toast(`You changed ${clash.path} in the editor. Save it first.`); return; }
        if (step?.ask) answerPi(step, Boolean(b.dataset.agentYes)).catch(err => toast(err.message));
        return;
      }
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
          // Only a file that isn't there yet starts empty. One that can't be read must not be replaced.
          try { baseContent = (await helper(`/code/file?path=${encodeURIComponent(targetPath)}`)).content; }
          catch (err) { if (!/not found/i.test(err.message)) { toast(err.message); return; } }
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
          onApply: async (patchedContent) => {
            if (!state.helperOnline || !state.workspace.root) throw new Error("Open a local project folder first.");
            const finalText = typeof patchedContent === "string" ? patchedContent : nextContent;
            await helper("/code/file", { path: targetPath, content: finalText });
            await openFile(targetPath);
            const t = state.tabs.find(x => x.path === targetPath);
            if (t) { t.content = t.original = finalText; t.dirty = false; }
            renderEditor();
            refreshGit();
            if (window.SLMultitaskerQoL?.pushUndo && baseContent !== finalText) {
              window.SLMultitaskerQoL.pushUndo({
                label: `Applied patch to ${targetPath}`,
                onUndo: async () => {
                  await helper("/code/file", { path: targetPath, content: baseContent });
                  const tx = state.tabs.find(x => x.path === targetPath);
                  if (tx) { tx.content = tx.original = baseContent; tx.dirty = false; }
                  renderEditor();
                  refreshGit();
                },
              });
            } else toast(`Applied changes to ${targetPath}`);
          },
        });
      }
    });
    $("cd-quick-run")?.addEventListener("click", e => {
      const b = e.target.closest("button[data-qrun]"); if (!b) return;
      runScript(b.dataset.qrun);
    });
    wireMcpManager();
    renderAll();
  }

  let mcpData = { servers: [], presets: [] };
  function renderMcpDialog(msg = "", bad = false) {
    const preBox = $("cd-mcp-presets"), listBox = $("cd-mcp-list"), statusEl = $("cd-mcp-msg");
    if (preBox) {
      const added = new Set((mcpData.servers || []).map(s => s.id));
      preBox.innerHTML = (mcpData.presets || []).map(p =>
        `<button type="button" class="quiet" data-mcp-preset="${esc(p.id)}" ${added.has(p.id) ? "disabled" : ""} title="${esc(p.description || "")}">${added.has(p.id) ? `✓ ${esc(p.name)}` : `+ Add ${esc(p.name)}`}</button>`
      ).join("");
    }
    if (listBox) {
      listBox.innerHTML = (mcpData.servers || []).length
        ? mcpData.servers.map((s, idx) => `
          <div class="cd-mcp-row">
            <label class="switch"><input type="checkbox" data-mcp-toggle="${idx}" ${s.enabled !== false ? "checked" : ""}><i></i></label>
            <div class="grow">
              <div><b>${esc(s.name || s.id)}</b> <span class="mono dim">(${esc(s.id)})</span></div>
              <div class="mono dim" style="font-size:11px">${s.transport === "http" ? esc(s.url) : esc(`${s.command} ${(s.args || []).join(" ")}`)}</div>
            </div>
            <button type="button" class="quiet" data-mcp-test="${idx}">Test</button>
            <button type="button" class="quiet danger" data-mcp-del="${idx}">Remove</button>
          </div>`).join("")
        : `<div class="dim" style="padding:8px 0">No MCP servers configured yet. Add a preset above or a custom command below.</div>`;
    }
    if (statusEl) {
      statusEl.textContent = msg;
      statusEl.className = `grow ${bad ? "note-warn" : "dim"}`;
    }
  }
  async function loadMcpConfig(msg = "") {
    try {
      mcpData = await helper("/code/mcp");
      renderMcpDialog(msg);
    } catch (err) {
      renderMcpDialog(err.message, true);
    }
  }
  async function saveMcpServers(servers, msg = "Saved. Next Pi run will use the updated MCP tools.") {
    const res = await helper("/code/mcp", { servers });
    mcpData = { servers: res.servers || [], presets: res.presets || mcpData.presets || [] };
    state.pi = null;
    renderMcpDialog(msg);
  }
  function wireMcpManager() {
    $("cd-mcp-btn")?.addEventListener("click", async () => {
      $("cd-mcp-box")?.showModal();
      await loadMcpConfig();
    });
    $("cd-mcp-close")?.addEventListener("click", () => $("cd-mcp-box")?.close());
    $("cd-mcp-transport")?.addEventListener("change", e => {
      const isHttp = e.target.value === "http";
      if ($("cd-mcp-stdio-fields")) $("cd-mcp-stdio-fields").hidden = isHttp;
      if ($("cd-mcp-http-fields")) $("cd-mcp-http-fields").hidden = !isHttp;
    });
    $("cd-mcp-presets")?.addEventListener("click", async e => {
      const b = e.target.closest("button[data-mcp-preset]");
      if (!b) return;
      const preset = (mcpData.presets || []).find(p => p.id === b.dataset.mcpPreset);
      if (!preset) return;
      try {
        await saveMcpServers([...(mcpData.servers || []), { ...preset }], `Added ${preset.name}. Click Test to verify its tools.`);
      } catch (err) { renderMcpDialog(err.message, true); }
    });
    $("cd-mcp-list")?.addEventListener("change", async e => {
      if (!("mcpToggle" in e.target.dataset)) return;
      const idx = Number(e.target.dataset.mcpToggle);
      const next = (mcpData.servers || []).map((s, i) => i === idx ? { ...s, enabled: e.target.checked } : s);
      try { await saveMcpServers(next); } catch (err) { renderMcpDialog(err.message, true); }
    });
    $("cd-mcp-list")?.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      if ("mcpDel" in b.dataset) {
        const idx = Number(b.dataset.mcpDel);
        const next = (mcpData.servers || []).filter((_, i) => i !== idx);
        try { await saveMcpServers(next, "Removed MCP server."); } catch (err) { renderMcpDialog(err.message, true); }
        return;
      }
      if ("mcpTest" in b.dataset) {
        const srv = (mcpData.servers || [])[Number(b.dataset.mcpTest)];
        if (!srv) return;
        b.disabled = true;
        renderMcpDialog(`Testing ${srv.name || srv.id}…`);
        try {
          const r = await helper("/code/mcp/test", { server: srv });
          const names = (r.tools || []).map(t => t.name).slice(0, 8);
          renderMcpDialog(names.length ? `OK (${r.tools.length} tools): ${names.join(", ")}` : "Connected, no tools reported.");
        } catch (err) {
          renderMcpDialog(err.message, true);
        } finally {
          b.disabled = false;
        }
      }
    });
    $("cd-mcp-add-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      const name = $("cd-mcp-name")?.value.trim() || "";
      const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      const transport = $("cd-mcp-transport")?.value === "http" ? "http" : "stdio";
      const srv = transport === "http"
        ? { id, name, transport: "http", url: $("cd-mcp-url")?.value.trim() || "", enabled: true }
        : {
            id, name, transport: "stdio",
            command: $("cd-mcp-cmd")?.value.trim() || "",
            args: ($("cd-mcp-args")?.value.trim() || "").split(/\s+/).filter(Boolean),
            enabled: true,
          };
      try {
        await saveMcpServers([...(mcpData.servers || []), srv]);
        e.target.reset();
        if ($("cd-mcp-stdio-fields")) $("cd-mcp-stdio-fields").hidden = false;
        if ($("cd-mcp-http-fields")) $("cd-mcp-http-fields").hidden = true;
      } catch (err) {
        renderMcpDialog(err.message, true);
      }
    });
  }

  function openSearch() {
    state.railTab = "search";
    renderRail();
    setTimeout(() => $("cd-search-q")?.focus(), 40);
  }

  function openQuickOpen() {
    const dlg = $("cd-qo-box");
    if (!dlg) return;
    const inp = $("cd-qo-input");
    if (inp) inp.value = "";
    window.__cdRenderQuickOpen?.();
    if (!dlg.open) dlg.showModal();
    setTimeout(() => inp?.focus(), 20);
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

  function runScript(cmd) {
    if (!Object.hasOwn(state.workspace.scripts || {}, cmd)) return;
    if ($("cd-term-cmd")) $("cd-term-cmd").value = cmd;
    askConfirmCommand(cmd);
  }

  window.addEventListener("sl-view", e => {
    if (e.detail === "coding") { refreshWorkspace(); refreshAi(); }
  });

  window.SLMultitaskerCoding = {
    refreshWorkspace,
    openFile,
    openSearch,
    openQuickOpen,
    openDroppedFile,
    runScript,
    getUnsavedCount: () => unsavedTabs().length,
    getProject: () => state.workspace.root ? state.workspace.name : "",
    getScripts: () => Object.keys(state.workspace.scripts || {}),
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireUI);
  else wireUI();
})();
