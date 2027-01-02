// SL Multitasker: safe Markdown for chat replies. Everything is escaped first; only the tags written here come out.
(() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

  const KEYWORDS = new Set(("abstract and as assert async await begin bool break case catch char class const continue def default defer del do double elif else elseif end enum "
    + "except export extends false final finally float fn for foreach from func function global go if impl implements import in instanceof int interface is lambda let local long "
    + "loop match mod module mut namespace new nil none not null of or package param pass private protected public pub raise ref return select self short signed sizeof static string "
    + "struct super switch template then this throw trait true try type typedef typeof undefined union unless until use using var virtual void when where while with yield "
    + "insert update delete create table values into join group order by limit").split(" "));
  const HASH_COMMENT = /^(?:py|python|sh|bash|zsh|shell|ps1|powershell|pwsh|rb|ruby|yaml|yml|toml|r|perl|makefile|dockerfile|ini|conf)$/;
  const DASH_COMMENT = /^(?:sql|lua|haskell|hs|ada)$/;
  const PLAIN = /^(?:|text|txt|plain|plaintext|output|console|log|md|markdown)$/;

  const _RE_CACHE = new Map();
  const _HL_CACHE = new Map();
  const _MD_CACHE = new Map();
  const _HL_MAX = 120;
  const _MD_MAX = 80;
  const _lruGet = (map, key) => {
    if (!map.has(key)) return undefined;
    const v = map.get(key);
    map.delete(key);
    map.set(key, v);
    return v;
  };
  const _lruSet = (map, key, val, max) => {
    if (map.has(key)) map.delete(key);
    map.set(key, val);
    if (map.size > max) map.delete(map.keys().next().value);
    return val;
  };
  const _isCallAhead = (code, at) => {
    let i = at;
    const end = code.length;
    while (i < end && (code.charCodeAt(i) === 32 || code.charCodeAt(i) === 9)) i++;
    return i < end && code.charCodeAt(i) === 40;
  };

  // One pass over the code: comments, strings, numbers and keywords. Unknown languages stay readable.
  function highlight(code, lang = "") {
    const l = String(lang || "").toLowerCase();
    if (PLAIN.test(l) || code.length > 20000) return esc(code);
    const cacheKey = code.length <= 8000 ? `${l}\0${code}` : "";
    if (cacheKey) {
      const hit = _lruGet(_HL_CACHE, cacheKey);
      if (hit !== undefined) return hit;
    }
    let result;
    if (l === "diff" || l === "patch") {
      result = code.split("\n").map(line => {
        const cls = /^(?:\+\+\+|---|diff |index )/.test(line) ? "t-c" : line[0] === "+" ? "t-add" : line[0] === "-" ? "t-del" : line.startsWith("@@") ? "t-k" : "";
        return cls ? `<span class="${cls}">${esc(line)}</span>` : esc(line);
      }).join("\n");
    } else {
      const comment = HASH_COMMENT.test(l) ? "#[^\\n]*" : DASH_COMMENT.test(l) ? "--[^\\n]*" : /^(?:html|xml|svg|vue)$/.test(l) ? "<!--[\\s\\S]*?(?:-->|$)" : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)";
      let re = _RE_CACHE.get(comment);
      if (!re) {
        re = new RegExp(`(${comment})|("""[\\s\\S]*?(?:"""|$)|'''[\\s\\S]*?(?:'''|$)|"(?:\\\\.|[^"\\\\\\n])*"?|'(?:\\\\.|[^'\\\\\\n])*'?|\`(?:\\\\.|[^\`\\\\])*\`?)|(\\b(?:0x[\\da-f]+|\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b)|([A-Za-z_$][\\w$]*)`, "gi");
        _RE_CACHE.set(comment, re);
      }
      re.lastIndex = 0;
      const isSql = l === "sql", isPy = /^py/.test(l);
      let out = "", at = 0, m;
      while ((m = re.exec(code))) {
        out += esc(code.slice(at, m.index));
        at = re.lastIndex;
        if (m[1]) out += `<span class="t-c">${esc(m[1])}</span>`;
        else if (m[2]) out += `<span class="t-s">${esc(m[2])}</span>`;
        else if (m[3]) out += `<span class="t-n">${esc(m[3])}</span>`;
        else if (KEYWORDS.has(isSql ? m[4].toLowerCase() : m[4]) || (isPy && (m[4] === "None" || m[4] === "True" || m[4] === "False"))) out += `<span class="t-k">${esc(m[4])}</span>`;
        else if (_isCallAhead(code, at)) out += `<span class="t-f">${esc(m[4])}</span>`;
        else out += esc(m[4]);
      }
      result = out + esc(code.slice(at));
    }
    return cacheKey ? _lruSet(_HL_CACHE, cacheKey, result, _HL_MAX) : result;
  }

  const LIST = /^(\s*)([*+-]|\d{1,9}[.)]) +(.*)$/;
  const HR = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
  const cells = row => {
    let r = row.trim();
    if (r.startsWith("|")) r = r.slice(1);
    if (r.endsWith("|") && !r.endsWith("\\|")) r = r.slice(0, -1);
    return r.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, "|"));
  };
  const isDivider = s => s != null && s.includes("-") && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(s) && s.includes("|");

  // text -> HTML. opts.inline(html) may decorate the finished text (library @file links).
  function toHtml(text, opts = {}) {
    const rawText = String(text ?? "");
    const mdKey = !opts.inline && rawText.length <= 16000 ? rawText : "";
    if (mdKey) {
      const hit = _lruGet(_MD_CACHE, mdKey);
      if (hit !== undefined) return hit;
    }
    const kept = [], keep = h => { kept.push(h); return `\u0001${kept.length - 1}\u0001`; };
    const src = rawText.replace(/\u0001/g, "").replace(/\r\n?/g, "\n")
      .replace(/^([ \t]*)(```+|~~~+)([^\n`]*)\n([\s\S]*?)(?:\n?^[ \t]*\2[ \t]*$|$(?![\s\S]))/gm, (_, pad, fence, info, code) => {
        const lang = (info.trim().split(/\s+/)[0] || "").toLowerCase().replace(/[^\w+#.-]/g, "").slice(0, 20);
        const body = (pad ? code.replace(new RegExp(`^[ \\t]{1,${pad.length}}`, "gm"), "") : code).replace(/\n$/, "");
        return `${pad}${keep(`<pre${lang ? ` data-lang="${esc(lang)}"` : ""}><button data-do="code">Copy</button><code>${highlight(body, lang)}</code></pre>`)}`;
      })
      .replace(/(?<!`)(`{1,3})(?!`)([^\n]*?[^`\n])\1(?!`)/g, (_, t, c) => keep(`<code>${esc(c.replace(/^ (.*\S.*) $/, "$1"))}</code>`));

    const link = (url, label) => keep(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">`) + label + keep("</a>");
    const inline = s => {
      let h = s
        .replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"\n]*")?\)/g, (_, label, url) => link(url, label))
        .replace(/(^|[\s(])(https?:\/\/[^\s<>\u0001]+)/g, (_, pre, url) => {
          const tail = (url.match(/[.,;:!?'"*)\]]+$/) || [""])[0], clean = url.slice(0, url.length - tail.length);
          return /^https?:\/\/[^/]/.test(clean) ? pre + link(clean, keep(esc(clean))) + tail : pre + url;
        });
      h = esc(h)
        .replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g, "<strong><em>$1</em></strong>")
        .replace(/\*\*(?=\S)(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]+?)\*(?![\w*])/g, "<em>$1</em>")
        .replace(/(?<![\w_])_(?=[^\s_])([^_\n]+?)_(?![\w_])/g, "<em>$1</em>")
        .replace(/~~(?=\S)(.+?)~~/g, "<del>$1</del>");
      return h;
    };

    function blocks(lines, depth = 0) {
      let out = "", para = [];
      const flush = () => {
        if (!para.length) return;
        // A code block alone in a paragraph is already a block of its own.
        for (const part of para.join("\n").split(/^(\s*\u0001\d+\u0001\s*)$/m)) {
          const only = part.trim().match(/^\u0001(\d+)\u0001$/);
          if (only && kept[only[1]].startsWith("<pre")) out += part.trim();
          else if (part.trim()) out += `<p>${inline(part.replace(/^\n+|\n+$/g, ""))}</p>`;
        }
        para = [];
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if (!line.trim()) { flush(); continue; }
        if ((m = line.match(/^ {0,3}(#{1,6}) +(.+?)(?: +#+)?$/))) { flush(); out += `<div class="h h${m[1].length}" role="heading" aria-level="${Math.min(6, m[1].length + 2)}">${inline(m[2])}</div>`; continue; }
        if (HR.test(line)) { flush(); out += "<hr>"; continue; }
        if (/^ {0,3}>/.test(line) && depth < 6) {
          flush();
          const inner = [];
          for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) inner.push(lines[i].replace(/^ {0,3}> ?/, ""));
          i--;
          out += `<blockquote>${blocks(inner, depth + 1)}</blockquote>`;
          continue;
        }
        if (line.includes("|") && isDivider(lines[i + 1])) {
          const head = cells(line), align = cells(lines[i + 1]);
          if (head.length === align.length) {
            flush();
            const cls = align.map(a => a.endsWith(":") ? (a.startsWith(":") ? ' class="mid"' : ' class="end"') : "");
            const rows = [];
            for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]));
            i--;
            out += `<div class="md-table"><table><thead><tr>${head.map((c, n) => `<th${cls[n]}>${inline(c)}</th>`).join("")}</tr></thead><tbody>`
              + rows.map(r => `<tr>${head.map((_, n) => `<td${cls[n]}>${inline(r[n] || "")}</td>`).join("")}</tr>`).join("") + "</tbody></table></div>";
            continue;
          }
        }
        if ((m = line.match(LIST)) && depth < 6) {
          flush();
          const base = m[1].length, ordered = /\d/.test(m[2]), items = [];
          for (; i < lines.length; i++) {
            const l = lines[i], im = l.match(LIST);
            if (im && im[1].length <= base + 1) {
              if (im[1].length < base || /\d/.test(im[2]) !== ordered || HR.test(l)) break;
              items.push([im[3]]);
            } else if (!l.trim()) {
              const next = lines[i + 1] || "", nm = next.match(LIST);
              if (!(nm && nm[1].length >= base && (nm[1].length > base + 1 || /\d/.test(nm[2]) === ordered)) && !/^\s{2,}\S/.test(next)) break;
              items.at(-1).push("");
            } else if (/^\s/.test(l) && l.search(/\S/) > base) items.at(-1).push(l.slice(Math.min(l.search(/\S/), base + (ordered ? 3 : 2))));
            else break;
          }
          i--;
          const start = ordered ? parseInt(m[2], 10) : 1;
          out += `<${ordered ? `ol${start !== 1 ? ` start="${start}"` : ""}` : "ul"}>` + items.map(it => {
            const task = it[0].match(/^\[([ xX])\] +(.*)$/);
            const first = task ? task[2] : it[0], rest = it.slice(1);
            const cut = rest.findIndex(l => !l.trim() || LIST.test(l) || /^\s*(?:>|\u0001\d+\u0001\s*$)/.test(l));
            const lead = [first, ...(cut < 0 ? rest : rest.slice(0, cut))].join("\n"), body = cut < 0 ? [] : rest.slice(cut);
            return `<li${task ? ` class="task${task[1] === " " ? "" : " done"}"` : ""}>${inline(lead)}${body.length ? blocks(body, depth + 1) : ""}</li>`;
          }).join("") + `</${ordered ? "ol" : "ul"}>`;
          continue;
        }
        para.push(line);
      }
      flush();
      return out;
    }

    let html = blocks(src.split("\n"));
    if (opts.inline) html = opts.inline(html);
    // Kept pieces can hold other kept pieces (a link whose label has code in it).
    for (let n = 0; n < 4 && html.includes("\u0001"); n++) html = html.replace(/\u0001(\d+)\u0001/g, (_, i) => kept[i] ?? "");
    return mdKey ? _lruSet(_MD_CACHE, mdKey, html, _MD_MAX) : html;
  }

  const api = { toHtml, highlight, esc };
  if (typeof window !== "undefined") window.SLMultitaskerMarkdown = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
