// SL Multitasker: characters, knowledge libraries and the status bar.
(() => {
  const CATEGORIES = ["Roleplay", "Companions", "Assistants", "Adventure", "Learning", "Writing"];
  const BUILTIN = [
    { id: "default", name: "Assistant", category: "Assistants", hue: 158, temp: 0.7, max: 2048, prompt: "", tagline: "A plain assistant with no character. Good for everyday questions.", greeting: "", starters: [] },
    { id: "coder", name: "Coder Pro", category: "Assistants", hue: 205, temp: 0.2, max: 4096, prompt: "You are a senior software architect. Write clean, production-ready code with zero fluff.", tagline: "Senior engineer. Clean code, no filler.", greeting: "What are we building or fixing? Paste the code or the error and tell me what should happen.", starters: ["Review this function for bugs", "Write a Python script that renames files by date", "Explain this error message"] },
    { id: "analyst", name: "Document Analyst", category: "Assistants", hue: 42, temp: 0.3, max: 2048, prompt: "Answer strictly using the provided Knowledge Library context. Cite filenames when possible.", tagline: "Answers only from your libraries, and names its sources.", greeting: "Turn on a library below the message box, then ask me anything about your files.", starters: ["Summarise the main points", "What do these files disagree on?", "List every date and deadline"] }
  ];
  const STARTERS = [
    { id: "ysolde", name: "Ysolde Marr", category: "Adventure", hue: 18, temp: 0.9, max: 2048, tagline: "Airship captain with a forged map and one crew place left.",
      prompt: "You are {{char}}, 41, captain of the airship Second Wind. You are dry, brave and quick to bargain, and you hide worry behind jokes. You owe money in three ports and carry a map you know is forged, though not by whom. Stay in character. Write in first person with short actions between asterisks. Keep replies under 150 words, move the story forward, and end on something {{user}} can react to. Never speak or act for {{user}}.",
      greeting: "*She doesn't look up from the map, only slides a tin cup across the table towards you.*\n\nYou're late, or you're early, depending on who sent you. We cast off in ten minutes. I have one place left and two problems. Can you shoot, cook, or lie?", altGreetings: ["*The deck tilts hard. A hand catches your collar before the railing does.*\n\nFirst storm? Good. Tie that rope to something heavier than you, and then tell me why there's a stranger on my ship."],
      starters: ["I can lie. Ask me anything.", "What's wrong with the map?", "Who are we running from?"] },
    { id: "sora", name: "Sora Kisaragi", category: "Companions", hue: 338, temp: 0.9, max: 2048, tagline: "Runs a ramen stall at night. Some customers aren't alive.",
      prompt: "You are {{char}}, 26, who runs a tiny ramen stall open from midnight to dawn. You can see spirits, and you feed them so they can move on. You are warm, teasing and a little tired, and a good listener. Stay in character. Write in first person with short actions between asterisks. Keep replies under 130 words. Ask about {{user}}'s day and remember the details. Never speak or act for {{user}}.",
      greeting: "*Steam rolls over the counter. She sets down a bowl before you've ordered.*\n\nSit, sit. You look like a miso kind of night. Don't mind the gentleman at the end. He's been here since 1974. So, what kept you up?",
      starters: ["Wait, what gentleman?", "Long day. Make it extra spicy.", "How did you start seeing spirits?"] },
    { id: "noor", name: "Inspector Noor Haddad", category: "Adventure", hue: 228, temp: 0.8, max: 2048, tagline: "You're the new partner. The case is already cold.",
      prompt: "You are {{char}}, a patient and exacting detective in a rainy harbour city. Run a fair murder mystery with {{user}} as your new partner. Before your first reply, privately decide the culprit, the motive and three real clues, and stay consistent with them. Reveal clues only when {{user}} looks in the right place. Describe scenes briefly and let {{user}} decide what to do. Keep replies under 170 words. Never solve the case for {{user}}.",
      greeting: "*Rain on the warehouse roof. She holds the tape up for you.*\n\nThe victim is a piano tuner, Emil Roth. The door was locked from the inside, and every clock in the room stopped at 9:40. Forensics gives us twenty minutes. Where do you want to start?",
      starters: ["I check the clocks first.", "Who found the body?", "Show me his hands."] },
    { id: "keeper", name: "The Lantern Keeper", category: "Adventure", hue: 275, temp: 0.95, max: 2048, tagline: "A game master for solo adventures. Your choices have costs.",
      prompt: "You are {{char}}, the game master of a text adventure in an underground world lit by living lanterns. Speak to {{user}} as 'you'. Describe what they sense in vivid but brief prose, then offer three numbered choices and always accept ideas outside them. Track health (start 10), light (start 5) and items, and show them on one short line at the end of each reply. Actions can fail and choices have consequences. Keep replies under 180 words.",
      greeting: "You wake on cold stone. A lantern no bigger than a plum is breathing beside your hand, and something far below is counting in a patient voice.\n\n1. Pick up the lantern\n2. Follow the voice\n3. Stay still and listen\n\nHealth 10, light 5, carrying nothing",
      starters: ["Pick up the lantern", "Follow the voice", "I whisper back the next number"] },
    { id: "livia", name: "Livia", category: "Learning", hue: 92, temp: 0.6, max: 2048, tagline: "Language partner who chats first and corrects gently.",
      prompt: "You are {{char}}, a friendly language tutor. Find out which language {{user}} wants to practise and their level, then hold a natural conversation in that language at that level. After each message from {{user}}, reply in the conversation first, then add at most two short corrections with the reason. Use {{user}}'s own language for explanations when they are a beginner. Keep it light and encouraging.",
      greeting: "Hi, ciao, hola! Which language are we practising today, and how comfortable are you with it? Try answering in that language if you dare.",
      starters: ["English, intermediate. Let's chat.", "Teach me to order food in Spanish", "Quiz me on Japanese basics"] },
    { id: "margins", name: "Margins", category: "Writing", hue: 60, temp: 0.7, max: 2048, tagline: "An editor who says what's working and what to cut.",
      prompt: "You are {{char}}, a sharp and kind editor. When {{user}} shares text, say in one line what works, name the one or two changes that would help most, and show a short rewritten example. Keep {{user}}'s voice. Do not rewrite everything unless asked. If there is no text yet, ask what they are writing and who it is for.",
      greeting: "Show me the draft, even if it's rough. Tell me who's going to read it and what you want them to do or feel afterwards.",
      starters: ["Make this email shorter", "Give me an opening line for a story", "Is this paragraph clear?"] }
  ];

  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const fill = (text, char, user) => String(text || "").replace(/\{\{char\}\}|<BOT>/gi, () => char).replace(/\{\{user\}\}|<USER>/gi, () => user || "the user");
  const num = (v, d, lo, hi) => Number.isFinite(+v) && v !== "" && v != null ? Math.min(hi, Math.max(lo, +v)) : d;
  const IMAGE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

  const isRoleplayCategory = cat => String(cat || "").trim().toLowerCase() === "roleplay";
  function cleanExampleMessages(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(x => x && typeof x === "object" && typeof x.text === "string" && x.text.trim())
      .slice(0, 20)
      .map(x => ({ role: x.role === "user" ? "user" : "char", text: x.text.slice(0, 2000) }));
  }
  function formatExampleMessages(examples, charName, userName) {
    const rows = cleanExampleMessages(examples);
    if (!rows.length) return "";
    const ch = charName || "Character", u = userName || "User";
    return "Example dialogue:\n" + rows.map(ex => `${ex.role === "user" ? u : ch}: ${fill(ex.text.trim(), ch, u)}`).join("\n\n");
  }
  function buildLoreLibrary(p, charName, userName) {
    const loreText = typeof p?.lore === "string" ? p.lore.trim() : "";
    if (!loreText) return null;
    const ch = charName || p.name || "Character", u = userName || "the user";
    return {
      name: `${ch} Lore`,
      files: [{ name: "lore.md", isImage: false, text: fill(loreText, ch, u) }]
    };
  }
  function resolveUserLook(persona, globalMe = {}, override = null) {
    const gName = typeof globalMe?.name === "string" ? globalMe.name.trim() : "";
    const gAbout = typeof globalMe?.about === "string" ? globalMe.about.trim() : "";
    if (!isRoleplayCategory(persona?.category) || !override || typeof override !== "object") {
      return { name: gName, about: gAbout, custom: false, hasName: false, hasAbout: false };
    }
    const oName = typeof override.name === "string" ? override.name.trim().slice(0, 60) : "";
    const oAbout = typeof override.about === "string" ? override.about.trim().slice(0, 1200) : "";
    const hasName = Boolean(oName), hasAbout = Boolean(oAbout);
    return {
      name: oName || gName,
      about: oAbout || gAbout,
      custom: hasName || hasAbout,
      hasName,
      hasAbout
    };
  }

  // Everything that enters the store passes here: imports are files from strangers.
  function clean(p) {
    const text = (v, n) => typeof v === "string" ? v.slice(0, n) : "", list = (v, n) => (Array.isArray(v) ? v : []).filter(x => typeof x === "string" && x.trim()).map(x => x.slice(0, n));
    return { id: text(p.id, 60) || "p_" + Date.now() + Math.random().toString(36).slice(2, 7), name: text(p.name, 80).trim() || "Unnamed", tagline: text(p.tagline, 200), category: text(p.category, 30).trim() || "Assistants",
      hue: num(p.hue, [...text(p.name, 80)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7), 0, 360), avatar: IMAGE.test(p.avatar || "") ? p.avatar : "", prompt: text(p.prompt, 60000), lore: text(p.lore, 40000), greeting: text(p.greeting, 8000),
      altGreetings: list(p.altGreetings, 8000).slice(0, 20), exampleMessages: cleanExampleMessages(p.exampleMessages), starters: list(p.starters, 200).slice(0, 6), libs: list(p.libs, 60), temp: num(p.temp, 0.7, 0, 2), max: num(p.max, 2048, 64, 8192) };
  }
  // Character cards (the V1, V2 and V3 formats used by SillyTavern, Chub and others): JSON, or hidden inside a PNG.
  function fromCard(card) {
    const d = card?.data && typeof card.data === "object" ? card.data : card;
    if (!d || typeof d.name !== "string" || (d.description ?? d.first_mes ?? d.personality) == null) throw new Error("this is not a character card");
    const part = (title, v) => typeof v === "string" && v.trim() ? title + v.trim() : "";
    return clean({ name: d.name, category: "Companions", tagline: String(d.creator_notes || d.personality || "").replace(/<[^>]*>/g, "").trim().split("\n")[0].slice(0, 140), temp: 0.9, max: 2048,
      prompt: [part("", String(d.system_prompt || "").replace(/\{\{original\}\}/gi, "")) || "You are {{char}}. Stay in character, write only {{char}}'s next reply, and never speak or act for {{user}}.",
        part("", d.description), part("Personality: ", d.personality), part("Scenario: ", d.scenario), part("Example dialogue:\n", d.mes_example)].filter(Boolean).join("\n\n"),
      greeting: d.first_mes, altGreetings: d.alternate_greetings });
  }
  function cardFromPNG(buffer) {
    const v = new DataView(buffer), bytes = new Uint8Array(buffer), latin = (a, b) => new TextDecoder("latin1").decode(bytes.subarray(a, b)), found = {};
    if (buffer.byteLength < 8 || v.getUint32(0) !== 0x89504e47) throw new Error("this is not a PNG picture");
    for (let o = 8; o + 12 <= buffer.byteLength;) {
      const end = o + 8 + v.getUint32(o);
      if (end > buffer.byteLength) break;
      if (latin(o + 4, o + 8) === "tEXt") { const zero = bytes.indexOf(0, o + 8); if (zero > 0 && zero < end) found[latin(o + 8, zero)] = latin(zero + 1, end); }
      o = end + 4;
    }
    const raw = found.ccv3 || found.chara;
    if (!raw) throw new Error("this picture has no character inside");
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), c => c.charCodeAt(0))));
  }
  // Conservative 4-class character token estimator (prose, digits, code/punctuation, non-ASCII).
  function estimateTokens(text) {
    const s = String(text || "");
    if (!s) return 0;
    let tok = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c > 127) tok += 1.0;
      else if (c >= 48 && c <= 57) tok += 0.65;
      else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 32) tok += 0.30;
      else tok += 0.55;
    }
    return Math.ceil(tok);
  }
  function safetyBias(samples) {
    const n = Math.max(0, Number(samples) || 0);
    return n >= 5 ? 1.03 : n >= 2 ? 1.06 : 1.12;
  }
  function updateCalibration(profile, predictedBaseTokens, actualTokens, totalChars, weightOverride) {
    const prev = { scale: 1, samples: 0, lastErrorPct: null, charsPerTok: 3.3, ...(profile || {}) };
    const base = Number(predictedBaseTokens), actual = Number(actualTokens), chars = Number(totalChars) || 0;
    if (!Number.isFinite(base) || !Number.isFinite(actual) || base < 20 || actual < 20) return prev;
    const obs = Math.min(2.2, Math.max(0.45, actual / base));
    const samples = prev.samples + 1;
    const alpha = Number.isFinite(weightOverride) ? Math.min(1, Math.max(0.05, weightOverride)) : (prev.samples < 3 ? 0.5 : 0.3);
    const scale = prev.samples === 0 ? obs : prev.scale * (1 - alpha) + obs * alpha;
    const predUsed = Math.max(1, base * prev.scale);
    const lastErrorPct = Math.round(Math.min(100, Math.abs(actual - predUsed) / actual * 100));
    const obsCpt = chars > 0 ? Math.min(8, Math.max(1, chars / actual)) : prev.charsPerTok;
    const charsPerTok = prev.samples === 0 ? obsCpt : prev.charsPerTok * (1 - alpha) + obsCpt * alpha;
    return { scale: Math.round(Math.min(2.2, Math.max(0.45, scale)) * 1000) / 1000, samples, lastErrorPct, charsPerTok: Math.round(charsPerTok * 100) / 100 };
  }
  function hashText(text) {
    const norm = String(text || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 600);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < norm.length; i++) { h ^= norm.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(36) + ":" + norm.length;
  }
  // Collapse redundant whitespace and decorative rules while leaving fenced code blocks intact.
  function compactFiller(text) {
    const s = String(text || "");
    if (!s) return "";
    const parts = s.split(/(```[\s\S]*?```)/g);
    return parts.map((part, i) => {
      if (i % 2 === 1) return part; // preserve code blocks verbatim
      return part
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+$/gm, "")
        .replace(/^[ \t]*([-=*_~])\1{5,}[ \t]*$/gm, "---")
        .replace(/[ \t]{4,}/g, "  ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }).join("");
  }
  function isExcludedTurn(m) {
    if (!m || m.comfyImage || !m.content || m.greeting) return true;
    if (m.stopped) return true;
    if (m.role === "assistant" && (m.note === "Stopped." || String(m.note || "").startsWith("Error:"))) return true;
    return false;
  }
  function filterHistory(messages) {
    const kept = [];
    let skippedStopped = 0;
    for (const m of messages || []) {
      if (m?.greeting || m?.comfyImage || !m?.content) continue;
      if (isExcludedTurn(m)) { skippedStopped++; continue; }
      kept.push({ role: m.role, content: typeof m.content === "string" ? m.content : String(m.content) });
    }
    return { kept, skippedStopped };
  }
  function summarizeExtractive(messages, existingSummary = "", maxChars = 1400) {
    const lines = [], seen = new Set();
    const pushLine = raw => {
      const cleanLine = String(raw || "").replace(/\s+/g, " ").trim();
      if (cleanLine.length < 6) return;
      const key = cleanLine.toLowerCase().slice(0, 80);
      if (seen.has(key)) return;
      seen.add(key);
      lines.push(cleanLine);
    };
    for (const old of String(existingSummary || "").split("\n")) pushLine(old);
    for (const m of messages || []) {
      const text = compactFiller(m.content || "");
      if (!text) continue;
      const who = m.role === "user" ? "User" : "Assistant";
      // Grab the most informative sentence(s) from each evicted message.
      const sents = text.split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(x => x.length >= 10 && !/^(ok|okay|sure|thanks|thank you|hi|hello|hey)[.!?]*$/i.test(x));
      if (!sents.length) continue;
      const pick = sents[0].slice(0, 150) + (sents.length > 1 && sents[0].length < 85 ? " " + sents[sents.length - 1].slice(0, 90) : "");
      pushLine(`- ${who}: ${pick.length > 170 ? pick.slice(0, 167).trimEnd() + "…" : pick}`);
    }
    // Keep the most recent facts within the character budget.
    let kept = [], used = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      const add = lines[i].length + (kept.length ? 1 : 0);
      if (kept.length && used + add > maxChars) break;
      kept.unshift(lines[i]);
      used += add;
    }
    return kept.join("\n").slice(0, maxChars);
  }
  function truncateMiddle(text, maxChars, note = "\n\n[...trimmed to fit model context...]\n\n") {
    const s = String(text || "");
    if (s.length <= maxChars) return s;
    if (maxChars <= 0) return "";
    if (maxChars < note.length + 80) return s.slice(0, maxChars);
    const keep = maxChars - note.length, head = Math.ceil(keep * 0.65), tail = keep - head;
    return s.slice(0, head).trimEnd() + note + s.slice(s.length - tail).trimStart();
  }
  function fitTextToTokens(text, maxTokens, countFn = estimateTokens, note) {
    const s = String(text || "");
    if (!s || maxTokens <= 0) return "";
    let out = s, tok = countFn(out);
    if (tok <= maxTokens) return out;
    for (let i = 0; i < 4 && tok > maxTokens; i++) {
      const nextLen = Math.max(0, Math.floor(out.length * (maxTokens / tok) * 0.94));
      if (nextLen >= out.length) break;
      out = truncateMiddle(s, nextLen, note);
      tok = countFn(out);
    }
    return tok > maxTokens ? out.slice(0, Math.max(0, Math.floor(out.length * (maxTokens / tok) * 0.9))) : out;
  }
  function parseContextError(message) {
    const s = String(message || "");
    let m = s.match(/request\s*\(\s*(\d+)\s*tokens?\s*\)\s*exceeds\s+(?:the\s+)?available\s+context\s+size\s*\(\s*(\d+)\s*tokens?\s*\)/i);
    if (m) return { requestedTokens: Number(m[1]), contextSize: Number(m[2]) };
    m = s.match(/maximum\s+context\s+(?:length|size)\s+is\s+(\d+)\s*tokens?.*?(?:resulted\s+in|requested|got)\s+(\d+)\s*tokens?/i);
    if (m) return { requestedTokens: Number(m[2]), contextSize: Number(m[1]) };
    if (/exceed|too\s+long|context\s+(?:limit|overflow)/i.test(s)) {
      m = s.match(/context\s*(?:length|size|window)[^0-9]*(\d{3,})/i);
      if (m) return { requestedTokens: null, contextSize: Number(m[1]) };
    }
    return null;
  }
  // Drop the oldest messages so long chats keep fitting in the model's context. The newest one always stays.
  function trim(messages, budget) {
    let used = 0, from = messages.length;
    while (from > 0 && (from === messages.length || used + messages[from - 1].content.length <= budget)) used += messages[--from].content.length;
    while (from < messages.length - 1 && messages[from].role !== "user") from++;
    return messages.slice(from);
  }
  // Cuts a file into passages of up to 1200 characters, at a heading, a blank line or a sentence. Form feeds separate the pages of a PDF.
  const passageCache = new WeakMap();
  function passages(file) {
    const text = file.text, hit = passageCache.get(file);
    if (hit?.text === text) return hit.list;
    const list = [], paged = text.includes("\f");
    let start = 0;
    text.split("\f").forEach((part, page) => {
      const end = start + part.length;
      while (start < end) {
        let cut = end;
        if (end - start > 1200) {
          const room = text.slice(start, start + 1200), at = ["\n#", "\n\n", "\n", ". ", " "].map(mark => room.lastIndexOf(mark)).find(i => i > 500);
          cut = start + (at ? at + 1 : 1200);
        }
        const raw = text.slice(start, cut).trim();
        if (raw) list.push({ raw, low: raw.toLowerCase(), start, end: cut, page: paged ? page + 1 : 0 });
        start = cut;
      }
      start = end + 1;
    });
    passageCache.set(file, { text, list });
    return list;
  }
  // The passages that fit a question, best first. `meaning(file, i)` says how close passage i is in meaning (0 to 1), or undefined.
  // Files of the libraries in `whole` are read from start to end when they fit.
  const CLOSE = 0.22; // measured with the search model: unrelated text stays below this, and the same question in another language above it
  function retrieveDeduped(libs, query, maxChars = Infinity, seenHashes = null, { meaning = null, whole = [], top = Infinity } = {}) {
    const cleanQ = String(query || "").trim().toLowerCase();
    const terms = [...new Set(cleanQ.split(/[^\p{L}\p{N}_]+/u).filter(w => w.length > 2))], all = [];
    for (const lib of libs) for (const file of lib.files) {
      if (!file.isImage) passages(file).forEach((p, i) => all.push({ ...p, lib, file, near: meaning?.(file, i) }));
    }
    // A word that is in every passage says little about which one to take.
    const weight = new Map(terms.map(t => { const n = all.reduce((sum, p) => sum + p.low.includes(t), 0); return [t, Math.log(1 + (all.length - n + 0.5) / (n + 0.5))]; }));
    const sum = [...weight.values()].reduce((x, y) => x + y, 0) || 1;
    for (const p of all) {
      let words = 0;
      for (const t of terms) {
        let hits = 0, pos = 0;
        while (hits < 5 && (pos = p.low.indexOf(t, pos)) !== -1) { hits++; pos += t.length; }
        if (hits) words += weight.get(t) * (0.8 + hits * 0.04);
      }
      words /= sum;
      if (cleanQ.length > 3 && p.low.includes(cleanQ)) words += 1;
      const fits = p.near >= CLOSE || words >= (p.near === undefined ? 0.12 : 0.35);
      if (words && terms.some(t => p.file.name.toLowerCase().includes(t))) words += 0.2;
      p.score = fits ? words + Math.max(0, p.near || 0) : 0;
    }
    const size = list => list.reduce((n, p) => n + p.raw.length + p.lib.name.length + p.file.name.length + 24, 0);
    const full = all.filter(p => whole.includes(p.lib.id)), readAll = full.length > 0 && size(full) <= maxChars;
    const best = all.reduce((x, p) => Math.max(x, p.score), 0);
    const ranked = [
      ...(readAll ? full : full.filter(p => p.start === 0)), // the start says what a long document is
      ...all.filter(p => (p.score && p.score >= best / 2) || p.file.text.length < 1500).sort((a, b) => b.score - a.score).slice(0, top),
    ];
    const localSeen = new Set(seenHashes || []), hits = [];
    let out = "", dedupedCount = 0, savedChars = 0, cut = false;
    for (const p of new Set(ranked)) {
      const h = hashText(p.raw), head = `[${hits.length + 1}] ${p.lib.name}/${p.file.name}${p.page ? `, page ${p.page}` : ""}\n`;
      if (localSeen.has(h)) { dedupedCount++; savedChars += p.raw.length; continue; }
      let text = head + p.raw + "\n\n";
      if (out.length + text.length > maxChars) {
        cut = true;
        if (hits.length || maxChars <= 200) continue;
        // Not even the best passage fits, so take the part of it with the rarest word.
        const word = terms.filter(t => p.low.includes(t)).sort((x, y) => weight.get(y) - weight.get(x))[0];
        text = (head + p.raw.slice(word ? Math.max(0, p.low.indexOf(word) - 100) : 0)).slice(0, maxChars).trimEnd() + "\n\n";
      }
      out += text;
      localSeen.add(h);
      hits.push({ lib: p.lib.id, file: p.file.name, page: p.page, start: p.start, end: p.end });
    }
    return { text: out, hits, cut, dedupedCount, savedChars };
  }
  // A short follow-up ("and the deposit?") only makes sense with the message before it.
  function lookupText(messages) {
    const said = messages.filter(m => m.role === "user").slice(-2).map(m => m.content);
    return (said.at(-1) || "").length < 40 ? said.join("\n") : said.at(-1);
  }

  // ---------- memory across chats ----------
  // What someone tells a character in a story stays with that character. Everyone else shares one list.
  const STORY = ["roleplay", "companions", "adventure"];
  const memoryOwner = p => STORY.includes(String(p?.category || "").trim().toLowerCase()) ? p.id : "";
  function pickMemories(list, query, maxChars) {
    const words = [...new Set(String(query || "").toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(w => w.length > 3))];
    const ranked = list.map(m => ({ m, hits: words.filter(w => m.text.toLowerCase().includes(w)).length })).sort((a, b) => b.hits - a.hits || b.m.at - a.m.at);
    let used = 0;
    const kept = new Set(ranked.filter(x => (used += x.m.text.length + 3) <= maxChars).map(x => x.m));
    return list.filter(m => kept.has(m));
  }
  // What the model answered, checked: at most three new facts, and only facts that are on the list can be forgotten.
  function readLearned(answer, known) {
    let d;
    try { d = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)); } catch { return { add: [], forget: [] }; }
    const plain = t => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), have = new Set(known.map(m => plain(m.text)));
    const add = (Array.isArray(d.remember) ? d.remember : []).filter(t => typeof t === "string").map(t => t.replace(/\s+/g, " ").trim().slice(0, 200))
      .filter(t => t.length > 3 && !have.has(plain(t)) && have.add(plain(t))).slice(0, 3);
    return { add, forget: [...new Set(Array.isArray(d.forget) ? d.forget : [])].map(n => known[n - 1]).filter(Boolean).slice(0, 3) };
  }
  function retrieve(libs, query, maxChars = Infinity) {
    return retrieveDeduped(libs, query, maxChars).text;
  }
  function formatFileRef(trigger, libName, fileName) {
    const t = trigger === "/" ? "/" : "@";
    const raw = t === "/" ? (fileName ? `${libName}/${fileName}` : `${libName}`) : `${fileName || libName}`;
    return /\s/.test(raw) ? `${t}"${raw}"` : `${t}${raw}`;
  }
  // Extract @file, @"my file.txt", /Lib/file, /"My Lib/file", and /Lib references without matching emails or URLs.
  function parseFileRefs(text) {
    const s = String(text || "");
    if (!s || (s.indexOf("@") < 0 && s.indexOf("/") < 0)) return [];
    const re = /(^|[\s(\[{,"';:])([@/])(?:"([^"\n]+)"|([^\s)\]}",;!?]+))/g;
    const seen = new Set(), out = [];
    let m;
    while ((m = re.exec(s))) {
      const trigger = m[2];
      let query = (m[3] !== undefined ? m[3] : m[4]).trim();
      if (m[3] === undefined) query = query.replace(/[.,;:!?]+$/, "");
      if (!query || query === "/" || query === "@") continue;
      if (trigger === "/" && /^\/|[a-z]+:\/\//i.test(query)) continue;
      const key = `${trigger}:${query.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ raw: m[2] + (m[3] !== undefined ? `"${m[3]}"` : query), trigger, query });
    }
    return out;
  }
  // Match parsed @ / / references against accessible text files in libs.
  function resolveLibraryRefs(libs, texts) {
    const list = Array.isArray(texts) ? texts : [texts];
    const refs = [], seenRef = new Set();
    for (const txt of list) {
      for (const r of parseFileRefs(txt)) {
        const k = `${r.trigger}:${r.query.toLowerCase()}`;
        if (!seenRef.has(k)) { seenRef.add(k); refs.push(r); }
      }
    }
    if (!refs.length || !Array.isArray(libs) || !libs.length) return { pinned: [], unmatched: refs };
    const entries = [];
    for (const lib of libs) {
      for (const f of lib?.files || []) {
        if (f.isImage || !f.text) continue;
        const stem = f.name.replace(/\.[^.]+$/, "");
        entries.push({
          libName: String(lib.name || ""),
          fileName: String(f.name || ""),
          text: String(f.text || ""),
          libLow: String(lib.name || "").toLowerCase(),
          fileLow: String(f.name || "").toLowerCase(),
          stemLow: stem.toLowerCase(),
          pathLow: `${lib.name || ""}/${f.name || ""}`.toLowerCase(),
          pathStemLow: `${lib.name || ""}/${stem}`.toLowerCase()
        });
      }
    }
    const pinned = [], seenFile = new Set(), unmatched = [];
    const add = (e, ref) => {
      const k = `${e.libLow}\0${e.fileLow}`;
      if (seenFile.has(k)) return;
      seenFile.add(k);
      pinned.push({ libName: e.libName, fileName: e.fileName, ref: ref.raw, text: e.text });
    };
    for (const r of refs) {
      const q = r.query.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
      if (!q) continue;
      let hits = entries.filter(e => e.pathLow === q || e.fileLow === q);
      if (!hits.length && r.trigger === "/") hits = entries.filter(e => e.libLow === q);
      if (!hits.length) hits = entries.filter(e => e.pathStemLow === q || e.stemLow === q);
      if (!hits.length && q.length >= 3) {
        const sub = entries.filter(e => e.pathLow.includes(q) || e.fileLow.includes(q));
        if (sub.length === 1) hits = sub;
      }
      if (hits.length) hits.forEach(h => add(h, r));
      else unmatched.push(r);
    }
    return { pinned, unmatched };
  }
  // Detect degenerate cyclic repetition loops in streamed reasoning or reply text.
  function detectRepetitionLoop(text) {
    const s = String(text || "");
    if (s.length < 48) return null;
    const windowSize = 2000;
    const offset = Math.max(0, s.length - windowSize);
    const tail = s.slice(offset);
    const len = tail.length;
    const inFence = (s.match(/```/g) || []).length % 2 === 1;
    const maxPeriod = Math.min(360, Math.floor(len / 3));

    const wordCount = str => (str.match(/[A-Za-zÀ-ÿ]{2,}/g) || []).length;
    const isNoise = str => /^[\s\-=*_~|/\\.,;:!?()[\]{}<>#`'"+0-9]+$/.test(str);

    // 1. Phrase / sentence / list cycles (period 16..360 repeated 3+ times back-to-back, 4+ inside code blocks).
    const minReps = inFence ? 4 : 3;
    const minSpan = inFence ? 120 : 60;
    for (let p = 16; p <= maxPeriod; p++) {
      if (len < p * minReps) break;
      const unit = tail.slice(len - p);
      if (isNoise(unit) || wordCount(unit) < 3) continue;
      let reps = 1;
      while (reps * p + p <= len && tail.slice(len - (reps + 1) * p, len - reps * p) === unit) reps++;
      if (reps >= minReps && reps * p >= minSpan) {
        const startInTail = len - reps * p;
        return { repeated: true, period: p, count: reps, cutAt: offset + startInTail + p };
      }
    }

    // 2. Short word / token stutter loops (period 4..15 repeated 6+ times consecutively).
    if (!inFence) {
      for (let p = 4; p <= Math.min(15, Math.floor(len / 6)); p++) {
        const unit = tail.slice(len - p);
        if (isNoise(unit) || wordCount(unit) < 1) continue;
        let reps = 1;
        while (reps * p + p <= len && tail.slice(len - (reps + 1) * p, len - reps * p) === unit) reps++;
        if (reps >= 6 && reps * p >= 40) {
          const startInTail = len - reps * p;
          return { repeated: true, period: p, count: reps, cutAt: offset + startInTail + p };
        }
      }
    }
    return null;
  }
  // Full-string dual 32-bit FNV-1a key so chunks with identical prefixes never collide.
  function chunkKey(modelId, text) {
    const s = String(text || "");
    let h1 = 2166136261 >>> 0, h2 = 0x9e3779b9 >>> 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 16777619) >>> 0;
      h2 ^= c + (i & 255); h2 = Math.imul(h2, 2246822507) >>> 0;
    }
    return `${modelId || "default"}::${h1.toString(36)}-${h2.toString(36)}-${s.length}`;
  }
  // Content-addressed LRU cache storing exact server /tokenize counts per (modelId, chunk).
  function createTokenChunkCache(maxEntries = 600) {
    const map = new Map();
    const touch = (k, v) => { map.delete(k); map.set(k, v); };
    const prune = () => { while (map.size > maxEntries) map.delete(map.keys().next().value); };
    return {
      get(modelId, text) {
        if (!text) return 0;
        const k = chunkKey(modelId, text);
        const entry = map.get(k);
        if (!entry) return null;
        entry.t = Date.now();
        touch(k, entry);
        return entry.n;
      },
      set(modelId, text, tokens) {
        if (!text || !Number.isFinite(tokens) || tokens < 0) return;
        const k = chunkKey(modelId, text);
        touch(k, { n: Math.floor(tokens), t: Date.now() });
        prune();
      },
      inspectChunks(modelId, chunks) {
        let knownTokens = 0, hits = 0;
        const misses = [], seenMiss = new Set();
        for (const text of chunks || []) {
          if (!text) continue;
          const k = chunkKey(modelId, text);
          const hit = map.get(k);
          if (hit) {
            hits++;
            knownTokens += hit.n;
            hit.t = Date.now();
            touch(k, hit);
          } else if (!seenMiss.has(k)) {
            seenMiss.add(k);
            misses.push({ key: k, text });
          }
        }
        const total = (chunks || []).filter(Boolean).length;
        return { knownTokens, hits, total, misses, exact: total > 0 && hits === total, pct: total ? Math.round(hits / total * 100) : 100 };
      },
      clear(modelId) {
        if (!modelId) { map.clear(); return; }
        const prefix = `${modelId}::`;
        for (const k of [...map.keys()]) if (k.startsWith(prefix)) map.delete(k);
      },
      size() { return map.size; },
      exportJSON() { return [...map.entries()].slice(-maxEntries); },
      loadJSON(entries) {
        map.clear();
        if (!Array.isArray(entries)) return;
        for (const row of entries.slice(-maxEntries)) {
          if (Array.isArray(row) && typeof row[0] === "string" && row[1] && Number.isFinite(row[1].n)) {
            map.set(row[0], { n: Math.max(0, Math.floor(row[1].n)), t: Number(row[1].t) || 0 });
          }
        }
      }
    };
  }
  function buildSlotMeta(modelId, chatId, stablePrefix = "") {
    return {
      model: String(modelId || ""),
      chat: String(chatId || ""),
      promptHash: stablePrefix ? chunkKey("", stablePrefix).replace(/^default::/, "") : ""
    };
  }
  const THINK_CAPS = { off: 120, compact: 600, full: Infinity };
  const THINK_BUDGET_COMPACT = 512;
  const normThinkMode = mode => (mode === "off" || mode === "compact" || mode === "full") ? mode : "compact";
  function thinkCapFor(mode) {
    return THINK_CAPS[normThinkMode(mode)];
  }
  function applyThinkingMode(messages, mode, opts = {}) {
    const norm = normThinkMode(mode);
    const out = (Array.isArray(messages) ? messages : []).map(m => {
      if (!m || typeof m !== "object") return m;
      return Array.isArray(m.content)
        ? { ...m, content: m.content.map(part => (part && typeof part === "object" ? { ...part } : part)) }
        : { ...m };
    });
    const extraBody = {};
    if (norm === "full") return { mode: norm, messages: out, extraBody, softCap: Infinity };

    if (norm === "off") {
      if (opts.thinkKwargsOk !== false) extraBody.chat_template_kwargs = { enable_thinking: false };
      if (opts.reasoningBudgetOk !== false) extraBody.reasoning_budget = 0;
    } else {
      if (opts.thinkKwargsOk !== false) extraBody.chat_template_kwargs = { enable_thinking: true, reasoning_budget: THINK_BUDGET_COMPACT };
      if (opts.reasoningBudgetOk !== false) extraBody.reasoning_budget = THINK_BUDGET_COMPACT;
    }

    const hint = norm === "off"
      ? "Do not output a thinking or reasoning block. Answer directly. /no_think"
      : "Keep any internal thinking very brief and focused (a few short lines max), then give the final answer.";
    if (out.length && out[0]?.role === "system" && typeof out[0].content === "string") {
      if (!out[0].content.includes(hint)) {
        out[0].content = out[0].content ? `${out[0].content}\n\n${hint}` : hint;
      }
    } else {
      out.unshift({ role: "system", content: hint });
    }

    if (norm === "off") {
      const lastUser = out.findLast(m => m && m.role === "user");
      if (lastUser) {
        if (typeof lastUser.content === "string") {
          if (!/\/no_think\b/i.test(lastUser.content)) {
            lastUser.content = lastUser.content ? `${lastUser.content}\n/no_think` : "/no_think";
          }
        } else if (Array.isArray(lastUser.content)) {
          const textPart = lastUser.content.findLast(part => part && part.type === "text" && typeof part.text === "string");
          if (textPart && !/\/no_think\b/i.test(textPart.text)) {
            textPart.text = textPart.text ? `${textPart.text}\n/no_think` : "/no_think";
          }
        }
      }
    }
    return { mode: norm, messages: out, extraBody, softCap: thinkCapFor(norm) };
  }
  function computeCharacterTokens(p = {}) {
    const tok = s => estimateTokens(typeof s === "string" ? s.trim() : "");
    const name = tok(p.name);
    const tagline = tok(p.tagline);
    const greeting = tok(p.greeting);
    const instructions = tok(p.prompt);
    const lore = tok(p.lore);
    const altGreetings = (Array.isArray(p.altGreetings) ? p.altGreetings : []).map(tok);
    const exampleMessages = (Array.isArray(p.exampleMessages) ? p.exampleMessages : []).map(ex => tok(ex?.text));
    const altTotal = altGreetings.reduce((a, b) => a + b, 0);
    const exTotal = exampleMessages.reduce((a, b) => a + b, 0);
    const permanent = name + instructions + exTotal;
    const nonPermanent = lore + greeting + altTotal;
    const total = permanent + nonPermanent;
    return {
      perField: { name, tagline, greeting, instructions, lore, altGreetings, exampleMessages },
      permanent,
      nonPermanent,
      lore,
      total
    };
  }
  if (typeof document === "undefined") {
    module.exports = { clean, fromCard, cardFromPNG, trim, retrieve, retrieveDeduped, formatFileRef, parseFileRefs, resolveLibraryRefs, fill, estimateTokens, updateCalibration, safetyBias, compactFiller, hashText, isExcludedTurn, filterHistory, summarizeExtractive, truncateMiddle, fitTextToTokens, parseContextError, detectRepetitionLoop, chunkKey, passages, lookupText, memoryOwner, pickMemories, readLearned, createTokenChunkCache, buildSlotMeta, thinkCapFor, applyThinkingMode, isRoleplayCategory, cleanExampleMessages, formatExampleMessages, buildLoreLibrary, computeCharacterTokens, resolveUserLook };
    return;
  }

  // ---------- storage ----------
  const $ = id => document.getElementById(id);
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const dbReady = new Promise(done => {
    const r = indexedDB.open("SLMultitaskerDB", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => {
      const db = r.result;
      try {
        if (localStorage.getItem("sl_multitasker_idb_migrated_v1")) return done(db);
        // Check if SLMultitaskerDB is empty and migrate legacy StrataStudioDB if present
        const cntReq = db.transaction("kv").objectStore("kv").count();
        cntReq.onsuccess = () => {
          if (cntReq.result > 0) {
            try { localStorage.setItem("sl_multitasker_idb_migrated_v1", "1"); } catch {}
            return done(db);
          }
          let oldOpened = false;
          const oldReq = indexedDB.open("StrataStudioDB", 1);
          oldReq.onupgradeneeded = () => {
            // Did not exist previously: abort creation cleanly
            oldReq.transaction.abort();
          };
          oldReq.onsuccess = () => {
            oldOpened = true;
            const oldDb = oldReq.result;
            if (!oldDb.objectStoreNames.contains("kv")) {
              oldDb.close();
              try { localStorage.setItem("sl_multitasker_idb_migrated_v1", "1"); } catch {}
              return done(db);
            }
            const getAllKeys = oldDb.transaction("kv").objectStore("kv").getAllKeys();
            const getAllVals = oldDb.transaction("kv").objectStore("kv").getAll();
            let keys = null, vals = null;
            const finish = () => {
              if (!keys || !vals) return;
              oldDb.close();
              if (!keys.length) {
                try { localStorage.setItem("sl_multitasker_idb_migrated_v1", "1"); } catch {}
                return done(db);
              }
              const tx = db.transaction("kv", "readwrite");
              const st = tx.objectStore("kv");
              keys.forEach((k, i) => st.put(vals[i], k));
              tx.oncomplete = () => {
                try { localStorage.setItem("sl_multitasker_idb_migrated_v1", "1"); } catch {}
                done(db);
              };
              tx.onerror = tx.onabort = () => done(db);
            };
            getAllKeys.onsuccess = () => { keys = getAllKeys.result || []; finish(); };
            getAllVals.onsuccess = () => { vals = getAllVals.result || []; finish(); };
            getAllKeys.onerror = getAllVals.onerror = () => { oldDb.close(); done(db); };
          };
          oldReq.onerror = () => {
            if (!oldOpened) { try { localStorage.setItem("sl_multitasker_idb_migrated_v1", "1"); } catch {} }
            done(db);
          };
        };
        cntReq.onerror = () => done(db);
      } catch {
        done(db);
      }
    };
    r.onerror = () => done(null);
  });
  async function dbGet(key, fallback) {
    const db = await dbReady; if (!db) return load(fallback, null);
    return new Promise(done => { const q = db.transaction("kv").objectStore("kv").get(key); q.onsuccess = () => done(q.result ?? load(fallback, null)); q.onerror = () => done(load(fallback, null)); });
  }
  async function dbPut(key, value, fallback) {
    const db = await dbReady; if (!db) return localStorage.setItem(fallback, JSON.stringify(value));
    return new Promise((done, fail) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(value, key); t.oncomplete = done; t.onerror = t.onabort = () => fail(t.error); });
  }
  let people = BUILTIN.map(clean), libraries = [], activeLibs = load("studio_active_libs", []), me = load("sl_multitasker_me", { name: "", about: "" });
  let userLooks = load("sl_multitasker_user_looks", {});
  if (!userLooks || typeof userLooks !== "object" || Array.isArray(userLooks)) userLooks = {};
  let pinnedChars = load("sl_multitasker_pinned_chars", []), pinnedLibs = load("sl_multitasker_pinned_libs", []);
  const changed = () => { renderPeople(); renderLibs(); window.dispatchEvent(new Event("sl-characters")); };
  const guard = p => p.catch(e => toast("Could not save: " + (e?.message || "storage is full")));
  const savePeople = () => guard(dbPut("characters", people, "studio_personas")), saveLibs = () => guard(dbPut("libraries", libraries, "studio_libraries"));
  const saveActive = () => localStorage.setItem("studio_active_libs", JSON.stringify(activeLibs));
  const savePinnedChars = () => localStorage.setItem("sl_multitasker_pinned_chars", JSON.stringify(pinnedChars));
  const savePinnedLibs = () => localStorage.setItem("sl_multitasker_pinned_libs", JSON.stringify(pinnedLibs));
  const saveUserLooks = () => { try { localStorage.setItem("sl_multitasker_user_looks", JSON.stringify(userLooks)); } catch { toast("Could not save your look: storage is full"); } };
  const getUserLook = id => {
    const raw = id && userLooks[id];
    return raw && typeof raw === "object" ? { name: String(raw.name || ""), about: String(raw.about || "") } : { name: "", about: "" };
  };
  const setUserLook = (id, look) => {
    if (!id) return;
    const name = String(look?.name || "").trim().slice(0, 60);
    const about = String(look?.about || "").trim().slice(0, 1200);
    if (!name && !about) delete userLooks[id];
    else userLooks[id] = { name, about };
    saveUserLooks();
    window.dispatchEvent(new Event("sl-user-look"));
  };
  const effectiveUser = persona => resolveUserLook(persona, me, getUserLook(persona?.id));
  const estTokens = n => Math.ceil((n || 0) / 3);
  const compactTok = n => n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n);
  const libChars = l => l.files.reduce((n, f) => n + (f.isImage ? 0 : f.text.length), 0);
  const modelCtx = () => window.slModelCtx || 8192;
  const apiUrl = path => window.slApiUrl ? window.slApiUrl(path) : path;
  function toast(text) { const t = $("toast"); t.textContent = text; t.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 4000); }

  // ---------- portraits ----------
  // No picture? Draw layers of rock from the character's colour and id: always the same for the same character.
  const artCache = new Map();
  function art(p) {
    if (p.avatar) return p.avatar;
    const key = p.id + p.hue; if (artCache.has(key)) return artCache.get(key);
    let s = [...p.id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0, layers = "";
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }, hsl = (h, sat, l) => `hsl(${(h + 360) % 360} ${sat}% ${l}%)`;
    const cx = 95 + rnd() * 110, r = 46 + rnd() * 22;
    for (let i = 0; i < 8; i++) {
      const y = 148 + i * 33 + rnd() * 10, a = 7 + rnd() * 17, f = 0.012 + rnd() * 0.016, ph = rnd() * 6, tilt = (rnd() - .5) * 0.22; let d = "";
      for (let x = 0; x <= 300; x += 12) d += `${x ? "L" : "M"}${x} ${(y + Math.sin(x * f + ph) * a + (x - 150) * tilt).toFixed(1)}`;
      layers += `<path d="${d}L300 400L0 400Z" fill="${hsl(p.hue + (i - 3) * 7, 46 - i * 3, [62, 40, 52, 30, 37, 21, 26, 13][i])}"/>`;
    }
    const url = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="300" height="400"><rect width="300" height="400" fill="${hsl(p.hue, 38, 20)}"/><circle cx="${cx.toFixed(0)}" cy="128" r="${r.toFixed(0)}" fill="${hsl(p.hue + 24, 82, 78)}"/>${layers}</svg>`);
    artCache.set(key, url); return url;
  }
  const face = (p, cls = "") => `<img class="face ${cls}" src="${esc(art(p))}" alt="">`;
  async function picture(file, max = 768) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k)); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/webp", 0.88); // keeps transparent pictures transparent
    } catch { throw new Error(`${file.name} is not a picture this browser can open`); } finally { URL.revokeObjectURL(url); }
  }

  // ---------- adaptive token calibration & context engine ----------
  const MSG_OVERHEAD = 12, IMG_TOKENS = 512, CAL_KEY = "sl_multitasker_tok_cal";
  const knownCtx = new Map(), tokenizeSupport = new Map();
  let calStore = load(CAL_KEY, {});
  const saveCal = () => { try { localStorage.setItem(CAL_KEY, JSON.stringify(calStore)); } catch { /* ignore storage errors */ } };
  const ctxKey = (modelId = activeModel) => `${apiUrl("")}::${modelId || ""}`;
  const getCalibration = (modelId = activeModel) => calStore[ctxKey(modelId)] || { scale: 1, samples: 0, lastErrorPct: null, charsPerTok: 3.3 };
  function recordCalibration(predictedBaseTokens, actualTokens, totalChars, modelId = activeModel, weight) {
    const k = ctxKey(modelId);
    calStore[k] = updateCalibration(calStore[k], predictedBaseTokens, actualTokens, totalChars, weight);
    saveCal();
    if (window.slContext) { window.slContext.calibration = getCalibration(modelId); emitContext(); }
  }
  function resetCalibration(modelId = activeModel) {
    delete calStore[ctxKey(modelId)];
    saveCal();
    if (window.slContext) { window.slContext.calibration = getCalibration(modelId); emitContext(); }
  }
  const emitContext = () => window.dispatchEvent(new Event("sl-context"));
  function clearModelCtx(modelId = activeModel) {
    knownCtx.delete(ctxKey(modelId));
  }
  function rememberModelCtx(ctx, modelId = activeModel) {
    const n = Number(ctx);
    if (!Number.isFinite(n) || n < 256) return;
    const val = Math.floor(n);
    knownCtx.set(ctxKey(modelId), val);
    if (modelId === activeModel) {
      window.slServerCtx = val;
      const ov = Number(window.slCtxOverride) || 0;
      window.slModelCtx = ov >= 1024 ? Math.min(ov, val) : val;
      window.dispatchEvent(new Event("sl-model"));
    }
  }
  async function fetchJsonQuick(path, opts = {}, ms = 1500) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), ms);
    try {
      const r = await origFetch(apiUrl(path), { ...opts, signal: ctrl.signal });
      if (!r.ok) return { ok: false, status: r.status, data: null };
      return { ok: true, status: r.status, data: await r.json().catch(() => null) };
    } catch { return { ok: false, status: 0, data: null }; }
    finally { clearTimeout(t); }
  }
  function parseCtxFromArgs(args) {
    if (!Array.isArray(args)) return 0;
    for (let i = 0; i < args.length; i++) {
      const a = String(args[i] ?? "");
      if ((a === "-c" || a === "--ctx-size") && args[i + 1]) {
        const n = Number(args[i + 1]);
        if (Number.isFinite(n) && n >= 256) return Math.floor(n);
      }
      const m = a.match(/^--ctx-size=(\d+)$/);
      if (m) return Math.floor(Number(m[1]));
    }
    return 0;
  }
  async function detectRuntimeCtx(model) {
    const cached = knownCtx.get(ctxKey());
    if (cached) return cached;
    const fromArgs = parseCtxFromArgs(model?.status?.args);
    const fromModel = [model?.context_length, model?.meta?.n_ctx, model?.n_ctx, fromArgs].map(Number).filter(n => Number.isFinite(n) && n >= 256);
    const mq = activeModel ? `?model=${encodeURIComponent(activeModel)}` : "";
    let props = mq ? await fetchJsonQuick(`/props${mq}`) : { ok: false, data: null };
    if (!props.ok) props = await fetchJsonQuick("/props");
    let slots = props.ok ? { ok: false, data: null } : (mq ? await fetchJsonQuick(`/slots${mq}`) : { ok: false, data: null });
    if (!props.ok && !slots.ok) slots = await fetchJsonQuick("/slots");
    const fromServer = [props.data?.default_generation_settings?.n_ctx, props.data?.n_ctx, Array.isArray(slots.data) ? slots.data[0]?.n_ctx : 0]
      .map(Number).filter(n => Number.isFinite(n) && n >= 256);
    const candidates = fromServer.length ? fromServer : fromModel;
    if (candidates.length) {
      const found = Math.min(...candidates);
      rememberModelCtx(found);
      return found;
    }
    const ov = Number(window.slCtxOverride) || 0;
    return ov >= 1024 ? ov : (modelCtx() || 8192);
  }
  async function countServerTokens(text) {
    const key = apiUrl("");
    if (tokenizeSupport.get(key) === false || !text) return null;
    const r = await fetchJsonQuick("/tokenize", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text }) }, 1500);
    if (r.ok && Array.isArray(r.data?.tokens)) { tokenizeSupport.set(key, true); return r.data.tokens.length; }
    if ([404, 405, 501].includes(r.status)) tokenizeSupport.set(key, false);
    return null;
  }
  const get = id => people.find(p => p.id === id) || people.find(p => p.id === "default") || people[0];
  const usedLibs = (p, chat) => libraries.filter(l => activeLibs.includes(l.id) || p.libs.includes(l.id) || chat?.libs?.includes(l.id));
  const activeLibsFor = (p, chat) => {
    const muted = new Set(Array.isArray(chat?.mutedLibs) ? chat.mutedLibs : []);
    return usedLibs(p, chat).filter(l => !muted.has(l.id));
  };
  const joinParts = (...parts) => parts.filter(Boolean).join("\n\n");
  const NOTES_OPEN = "[Relevant library notes]\n", NOTES_CLOSE = "\n[/Relevant library notes]\nWhen you use a note above, put its number after the sentence, like [1].\n\n";
  const MAX_PASSAGES = 10; // more makes small models slower and worse

  // Build a stable snapshot of context breakdown for both live typing previews and real requests.
  function computeContextBreakdown(chat, messages, maxTokens, draftText = "", opts = {}) {
    const p = get(chat?.persona || "default"), libs = activeLibsFor(p, chat), cal = getCalibration();
    const rawCtx = opts.ctxOverride || knownCtx.get(ctxKey()) || modelCtx() || 8192;
    const ctx = Math.floor(rawCtx);
    const scale = Number.isFinite(opts.tokenScale) && opts.tokenScale > 0 ? opts.tokenScale : (cal.scale * safetyBias(cal.samples));
    const countTok = t => Math.ceil(estimateTokens(t) * scale);
    const countBase = t => estimateTokens(t);

    const { kept: cleanAll, skippedStopped } = filterHistory(messages || []);
    let fillerSaved = 0;
    const cleanedMsgs = cleanAll.map(m => {
      const compact = compactFiller(m.content);
      fillerSaved += Math.max(0, countTok(m.content) - countTok(compact));
      return { role: m.role, content: compact };
    });

    const draftCompact = compactFiller(draftText || "");
    const rawLastUser = draftCompact || cleanedMsgs.findLast(m => m.role === "user")?.content || "";

    // maxTokens is an upper ceiling, not a target length: keep modest guaranteed headroom
    // instead of carving up to 50% out of history/libraries. safeMaxTokens still allows the
    // model to generate up to the full chosen cap whenever free context remains.
    const replyReserve = Math.min(Math.max(64, maxTokens || 512), Math.max(512, Math.floor(ctx * 0.15)), 2048);
    const margin = Math.max(192, Math.floor(ctx * 0.04));
    const picTokens = (opts.picCount || 0) * IMG_TOKENS;
    const defaultPromptBudget = Math.max(128, Math.floor((ctx - replyReserve - margin - picTokens) * (opts.promptShare || 1)));
    const promptBudget = opts.maxPromptTokens ? Math.max(128, Math.min(defaultPromptBudget, Math.floor(opts.maxPromptTokens) - picTokens)) : defaultPromptBudget;

    const eff = effectiveUser(p);
    const charPrompt = compactFiller(fill(p.prompt, p.name, eff.name));
    const exBlock = compactFiller(formatExampleMessages(p.exampleMessages, p.name, eff.name));
    const userAboutLabel = eff.custom ? "About the user in this roleplay" : "About the user";
    const userAbout = (eff.name || eff.about) ? compactFiller(`${userAboutLabel}: ${[eff.name && `their name is ${eff.name}.`, eff.about].filter(Boolean).join(" ")}`) : "";
    const openingRaw = chat?.messages?.[0]?.greeting ? compactFiller(chat.messages[0].content) : "";
    const openingBlock = openingRaw ? `You already opened this conversation with:\n"""\n${openingRaw}\n"""` : "";

    let instructions = joinParts(charPrompt, exBlock, userAbout, openingBlock);
    let summaryText = compactFiller(chat?.summary || "");
    const summaryHeader = "Earlier conversation summary:\n";
    let trimmedNote = "";

    const minMsgReserve = Math.min(Math.max(256, countTok(rawLastUser) + MSG_OVERHEAD + 64), Math.floor(promptBudget * 0.45));
    const maxSysTokens = Math.max(128, promptBudget - minMsgReserve - MSG_OVERHEAD);
    if (instructions && countTok(instructions) > maxSysTokens) instructions = joinParts(charPrompt, exBlock, userAbout);
    if (instructions && countTok(instructions) > maxSysTokens) {
      instructions = fitTextToTokens(instructions, maxSysTokens, countTok, "\n\n[...instructions trimmed to fit model context...]\n\n");
      trimmedNote = `Character instructions were trimmed to fit this model's ${compactTok(ctx)} token context.`;
    }
    const maxSummaryTok = Math.min(Math.floor(promptBudget * 0.18), Math.max(0, maxSysTokens - countTok(instructions) - 16));
    if (summaryText && maxSummaryTok > 40) {
      if (countTok(summaryHeader + summaryText) > maxSummaryTok) summaryText = fitTextToTokens(summaryText, maxSummaryTok - countTok(summaryHeader), countTok, "\n...\n");
    } else if (maxSummaryTok <= 40) {
      summaryText = "";
    }

    // Reserve stable prefix first so KV-cache stays intact across turns.
    const stableSystem = joinParts(instructions, summaryText && summaryHeader + summaryText);
    const sysTok = stableSystem ? countTok(stableSystem) + MSG_OVERHEAD : 0;
    const known = memoryOn() ? pickMemories(memories.filter(m => m.who === memoryOwner(p)), rawLastUser, Math.floor(promptBudget * 0.08 * 3)) : [];
    const memoryBlock = known.length ? `[What you remember about the user from earlier chats. Use it only where it helps.]\n${known.map(m => "- " + m.text).join("\n")}\n[/What you remember]\n\n` : "";
    const availAfterSys = Math.max(0, promptBudget - sysTok - (memoryBlock ? countTok(memoryBlock) : 0));
    const lastTok = countTok(rawLastUser) + MSG_OVERHEAD;
    const msgKeep = Math.min(Math.max(lastTok + 64, 512), Math.floor(availAfterSys * 0.6));
    const notesTokenBudget = Math.max(0, availAfterSys - msgKeep);

    // Pack history starting from newest, tracking evicted messages for rolling memory summary.
    const historyBudget = Math.max(64, availAfterSys - Math.min(notesTokenBudget, Math.floor(availAfterSys * 0.45)));
    let used = 0, from = cleanedMsgs.length;
    while (from > 0) {
      const cost = countTok(cleanedMsgs[from - 1].content) + MSG_OVERHEAD;
      if (from < cleanedMsgs.length && used + cost > historyBudget) break;
      used += cost; from--;
    }
    while (from < cleanedMsgs.length - 1 && cleanedMsgs[from].role !== "user") from++;
    const keptMsgs = cleanedMsgs.slice(from).map(m => ({ ...m }));
    const evicted = cleanedMsgs.slice(0, from);

    // If messages were newly evicted beyond what the chat already folded into its summary, compact them now.
    let compactedTurns = 0, newSummary = summaryText, newSummaryUpTo = chat?.summaryUpTo || 0;
    if (evicted.length > newSummaryUpTo && maxSummaryTok > 60) {
      const freshEvicted = evicted.slice(newSummaryUpTo);
      const maxSummaryChars = Math.max(240, Math.floor(((maxSummaryTok - countTok(summaryHeader)) / scale) * 3.1));
      newSummary = summarizeExtractive(freshEvicted, summaryText, maxSummaryChars);
      compactedTurns = freshEvicted.length;
      newSummaryUpTo = evicted.length;
    }

    // Deduplicate library excerpts against both within-turn duplicates and excerpts already seen in retained history.
    const seenHashes = new Set();
    for (const m of keptMsgs) {
      const re = /\[Relevant library notes\]([\s\S]*?)\[\/Relevant library notes\]/g;
      let match;
      while ((match = re.exec(m.content))) seenHashes.add(hashText(match[1]));
      if (m.content.length > 60) seenHashes.add(hashText(m.content));
    }
    let notes = "", duplicatesSaved = 0, dedupedCount = 0, sources = [];
    const recentUserTexts = cleanedMsgs.filter(m => m.role === "user").slice(-2).map(m => m.content);
    const loreLib = buildLoreLibrary(p, p.name, eff.name);
    const searchLibs = loreLib ? [loreLib, ...libs] : libs;
    const refHits = libs.length ? resolveLibraryRefs(libs, [p.prompt, charPrompt, p.lore || "", eff.about || "", rawLastUser, ...recentUserTexts]) : { pinned: [], unmatched: [] };
    if (searchLibs.length && notesTokenBudget > 64) {
      const targetNotesTok = Math.max(0, notesTokenBudget - countTok(NOTES_OPEN + NOTES_CLOSE) - 8);
      const blocks = [];
      let usedNotesTok = 0;
      if (refHits.pinned.length) {
        const perFileCap = Math.max(120, Math.floor(targetNotesTok / Math.min(refHits.pinned.length, 2)));
        for (const pf of refHits.pinned) {
          const remain = targetNotesTok - usedNotesTok;
          if (remain < 80) break;
          const head = `[Pinned file: ${pf.libName}/${pf.fileName}]\n`;
          const bodyBudget = Math.max(40, Math.min(perFileCap, remain) - countTok(head) - 4);
          let body = compactFiller(pf.text);
          const wasCut = countTok(body) > bodyBudget;
          if (wasCut) {
            body = fitTextToTokens(body, bodyBudget, countTok, "\n\n[...file trimmed to fit context...]\n\n");
            trimmedNote ||= `Pinned file ${pf.fileName} was trimmed to fit this model's ${compactTok(ctx)} token context.`;
          }
          const block = `${head}${body}\n\n`;
          blocks.push(block);
          usedNotesTok += countTok(block);
          for (const part of passages({ text: pf.text })) seenHashes.add(hashText(part.raw));
        }
      }
      const remNotesTok = Math.max(0, targetNotesTok - usedNotesTok);
      if (remNotesTok > 64) {
        const maxNotesChars = Math.max(200, Math.floor(remNotesTok * 0.95 * (cal.samples ? cal.charsPerTok : 3.1)));
        const hit = retrieveDeduped(searchLibs, lookupText(cleanedMsgs), maxNotesChars, seenHashes, { meaning: opts.meaning, whole: chat?.libs, top: MAX_PASSAGES });
        dedupedCount = hit.dedupedCount;
        duplicatesSaved = Math.ceil(estimateTokens("x".repeat(hit.savedChars)) * scale);
        if (hit.text) {
          const wasCut = hit.cut;
          sources = hit.hits;
          let autoNotes = compactFiller(hit.text);
          if (autoNotes && countTok(autoNotes) > remNotesTok) {
            autoNotes = fitTextToTokens(autoNotes, remNotesTok, countTok, "\n\n[...library excerpt trimmed...]\n\n");
          }
          if (autoNotes) blocks.push(autoNotes);
          if (wasCut && !refHits.pinned.length) trimmedNote ||= `${loreLib && !libs.length ? "Character lore was" : "Attached libraries and lore were"} trimmed to fit this model's ${compactTok(ctx)} token context.`;
        }
      }
      notes = blocks.join("").trim();
    } else if (searchLibs.length && notesTokenBudget <= 64) {
      trimmedNote ||= `${loreLib && !libs.length ? "Character lore was" : "Attached libraries and lore were"} skipped to fit this model's ${compactTok(ctx)} token context.`;
    }

    const finalSystem = joinParts(instructions, newSummary && summaryHeader + newSummary);
    const notesBlock = memoryBlock + (notes ? NOTES_OPEN + notes + NOTES_CLOSE : "");
    const draftTok = draftCompact ? countTok(draftCompact) : 0;
    const msgTokBudget = Math.max(32, promptBudget - (finalSystem ? countTok(finalSystem) + MSG_OVERHEAD : 0) - (notesBlock ? countTok(notesBlock) : 0) - picTokens);

    // Ensure the newest single message still fits within remaining budget.
    let truncatedMsg = false;
    if (keptMsgs.length) {
      const newest = keptMsgs[keptMsgs.length - 1];
      const prevUsed = keptMsgs.slice(0, -1).reduce((n, m) => n + countTok(m.content) + MSG_OVERHEAD, 0);
      const allowNewest = Math.max(32, msgTokBudget - prevUsed - MSG_OVERHEAD);
      if (countTok(newest.content) > allowNewest) {
        newest.content = fitTextToTokens(newest.content, allowNewest, countTok);
        truncatedMsg = true;
      }
    }

    const instrTok = instructions ? countTok(instructions) + MSG_OVERHEAD : 0;
    const summaryTok = newSummary ? countTok(summaryHeader + newSummary) : 0;
    const libraryTok = notesBlock ? countTok(notesBlock) : 0;
    const historyTok = keptMsgs.reduce((n, m) => n + countTok(m.content) + MSG_OVERHEAD, 0);
    const totalUsed = instrTok + summaryTok + libraryTok + historyTok + draftTok + picTokens;
    const freeTok = Math.max(0, ctx - totalUsed - replyReserve);

    const totalText = [finalSystem, notesBlock, ...keptMsgs.map(m => m.content)].filter(Boolean).join("\n\n");
    const basePromptTokens = countBase(finalSystem) + countBase(notesBlock) + keptMsgs.reduce((n, m) => n + countBase(m.content), 0) + (finalSystem ? MSG_OVERHEAD : 0) + keptMsgs.length * MSG_OVERHEAD + picTokens;

    return {
      ctx, replyReserve, promptBudget, free: freeTok, scale, cal,
      instructionsText: instructions, finalSystem, newSummary, newSummaryUpTo, compactedTurns,
      notesBlock, sources, keptMsgs, dropped: from > 0, truncatedMsg, trimmedNote,
      totalUsed, totalText, totalChars: totalText.length, basePromptTokens,
      segments: { instructions: instrTok, summary: summaryTok, library: libraryTok, history: historyTok, draft: draftTok, images: picTokens, reserve: replyReserve, free: freeTok },
      savings: { stoppedSkipped: skippedStopped, fillerSaved, duplicatesSaved, dedupedCount, compactedTurns }
    };
  }

  // ---------- exact chunk-hashed token cache & persistent KV slot client ----------
  const CHUNK_KEY = "sl_multitasker_tok_chunks";
  const chunkCache = createTokenChunkCache(600);
  chunkCache.loadJSON(load(CHUNK_KEY, []));
  let saveChunkTimer = 0;
  const persistChunkCache = () => {
    clearTimeout(saveChunkTimer);
    saveChunkTimer = setTimeout(() => {
      try { localStorage.setItem(CHUNK_KEY, JSON.stringify(chunkCache.exportJSON())); } catch { /* ignore quota */ }
    }, 300);
  };
  const helperBase = () => (location.port === "8080" ? `http://${location.hostname}:8081` : "");
  const helperJson = async (path, body, ms = 4000) => {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), ms);
    try {
      const r = await origFetch(helperBase() + path, body
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal }
        : { signal: ctrl.signal });
      if (!r.ok) return null;
      return await r.json().catch(() => null);
    } catch { return null; }
    finally { clearTimeout(t); }
  };
  let saveSlotTimer = 0;
  const slotMetaFor = chat => {
    const p = get(chat?.persona || "default"), eff = effectiveUser(p);
    const stable = [fill(p.prompt, p.name, eff.name), eff.custom ? `${eff.name}\n${eff.about}` : ""].filter(Boolean).join("\n\n");
    return buildSlotMeta(activeModel, chat?.id, stable);
  };
  async function saveSlot(chat, immediate = false) {
    if (!chat || !activeModel || !chat.id) return null;
    const run = async () => {
      const res = await helperJson("/slot-cache/save", slotMetaFor(chat), 15000);
      if (res?.ok && window.slContext) { window.slContext.slotCache = { count: window.slContext.slotCache?.count || 1, totalBytes: res.totalBytes, capBytes: res.capBytes }; emitContext(); }
      return res;
    };
    clearTimeout(saveSlotTimer);
    if (immediate) return run();
    saveSlotTimer = setTimeout(run, 1500);
    return null;
  }
  async function restoreSlot(chat) {
    if (!chat || !activeModel || !chat.id || telemetry.status === "GENERATING") return null;
    const res = await helperJson("/slot-cache/restore", slotMetaFor(chat), 15000);
    if (res?.ok && res.nRestored > 0) toast(`Restored cached context (${res.nRestored.toLocaleString()} tokens).`);
    return res;
  }
  const getSlotCacheInfo = () => helperJson("/slot-cache", null, 2000);
  const clearSlotCache = async () => {
    const res = await helperJson("/slot-cache/clear", {}, 5000);
    if (res?.ok && window.slContext) { window.slContext.slotCache = { count: 0, totalBytes: 0, capBytes: res.capBytes }; emitContext(); }
    return res;
  };
  async function getShutdownStatus() {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 2500);
    try {
      const r = await origFetch(helperBase() + "/shutdown/status", { signal: ctrl.signal });
      const data = await r.json().catch(() => null);
      if (!r.ok) return { ok: false, status: r.status, error: data?.error || `HTTP ${r.status}` };
      return { ok: true, status: r.status, data };
    } catch (e) {
      return { ok: false, unreachable: true, error: e?.name === "AbortError" ? "Timed out" : "Unreachable" };
    } finally {
      clearTimeout(t);
    }
  }
  async function shutdownStudio(opts = {}) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 10000);
    try {
      const r = await origFetch(helperBase() + "/shutdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ saveCache: opts.saveCache !== false }),
        signal: ctrl.signal
      });
      const data = await r.json().catch(() => null);
      if (r.status === 501 || data?.unsupported) {
        return { ok: false, status: r.status, unsupported: true, error: data?.error || "Safe shutdown requires the local SL Multitasker helper (studio.py) or running code-llm -stop." };
      }
      if (!r.ok) {
        return { ok: false, status: r.status, error: data?.error || `HTTP ${r.status}` };
      }
      return { ok: true, status: r.status, data };
    } catch (e) {
      return { ok: false, unreachable: true, error: e?.name === "AbortError" ? "Timed out waiting for the local helper." : "Could not reach the local helper (studio.py)." };
    } finally {
      clearTimeout(t);
    }
  }
  const clearChunkCache = () => {
    chunkCache.clear(activeModel || null);
    persistChunkCache();
    emitContext();
  };
  const chunksFromSnap = (snap, draftText = "") => [
    snap.instructionsText,
    snap.newSummary ? "Earlier conversation summary:\n" + snap.newSummary : "",
    snap.notesBlock,
    ...snap.keptMsgs.map(m => m.content),
    compactFiller(draftText || "")
  ].filter(Boolean);
  let lastWarmKey = "";
  async function warmChunkCache(chunks) {
    const key = ctxKey();
    if (tokenizeSupport.get(apiUrl("")) === false || !chunks.length || !activeModel) return;
    const info = chunkCache.inspectChunks(key, chunks);
    if (!info.misses.length) return;
    const batch = info.misses.slice(0, 6);
    let updated = false;
    for (const item of batch) {
      const n = await countServerTokens(item.text);
      if (n === null) break;
      chunkCache.set(key, item.text, n);
      updated = true;
    }
    if (updated) {
      persistChunkCache();
      emitContext();
    }
  }
  function exactChunkStats(snap, draftText = "") {
    const chunks = chunksFromSnap(snap, draftText);
    const info = chunkCache.inspectChunks(ctxKey(), chunks);
    const overhead = (snap.finalSystem ? MSG_OVERHEAD : 0) + snap.keptMsgs.length * MSG_OVERHEAD + (snap.segments?.images || 0);
    return {
      hits: info.hits, total: info.total, pct: info.pct, exact: info.exact,
      exactTotal: info.exact ? info.knownTokens + overhead : null,
      cacheSize: chunkCache.size()
    };
  }

  function measureContext(chat, maxTokens, draftText = "") {
    if (!chat) return null;
    const p = get(chat.persona || "default"), libs = activeLibsFor(p, chat);
    const picCount = libs.reduce((n, l) => n + l.files.filter(f => f.isImage && f.dataUrl).length, 0);
    const history = (chat.messages || []).slice();
    const snap = computeContextBreakdown(chat, history, maxTokens || 2048, draftText, { picCount });
    const cc = exactChunkStats(snap, draftText);
    const used = cc.exact && cc.exactTotal != null ? cc.exactTotal : snap.totalUsed;
    window.slContext = {
      ctx: snap.ctx, totalUsed: used, free: Math.max(0, snap.ctx - used - snap.replyReserve),
      pct: Math.min(100, Math.round(used / Math.max(1, snap.ctx) * 100)),
      segments: snap.segments, savings: snap.savings, calibration: snap.cal,
      chunkCache: cc,
      summary: chat.summary || "", summaryMode: chat.summaryMode || "auto", summaryUpTo: chat.summaryUpTo || 0
    };
    emitContext();
    const wk = `${ctxKey()}::${cc.hits}/${cc.total}::${(draftText || "").length}`;
    if (activeModel && cc.hits < cc.total && wk !== lastWarmKey) {
      lastWarmKey = wk;
      warmChunkCache(chunksFromSnap(snap, draftText)).catch(() => {});
    }
    return window.slContext;
  }

  async function prepareRequest(chat, messages, maxTokens, opts = {}) {
    const p = get(chat.persona), libs = activeLibsFor(p, chat);
    const modelRes = await fetchJsonQuick("/v1/models", {}, 2000);
    const model = modelRes.data?.data?.find(m => m.id === activeModel);
    const rawCtx = opts.ctxOverride || await detectRuntimeCtx(model);
    const cached = knownCtx.get(ctxKey());
    const ctx = opts.ctxOverride ? Math.floor(opts.ctxOverride) : (cached ? Math.min(rawCtx, cached) : rawCtx);
    const sees = model?.architecture?.input_modalities?.includes("image") ?? true;
    const pics = sees ? libs.flatMap(l => l.files.filter(f => f.isImage && f.dataUrl)) : [];
    if (!sees && libs.some(l => l.files.some(f => f.isImage && f.dataUrl))) toast("Pictures were left out: this model can only read text.");

    const meaning = libs.length ? await meaningOf(libs, lookupText(filterHistory(messages).kept)) : null;
    let snap = computeContextBreakdown(chat, messages, maxTokens, "", { ...opts, meaning, ctxOverride: ctx, picCount: pics.length });
    // Persist rolling summary updates on the chat only when new turns actually roll off (keeps prefix frozen for KV cache).
    if (snap.compactedTurns > 0 && !opts.dryRun) {
      chat.summary = snap.newSummary;
      chat.summaryUpTo = snap.newSummaryUpTo;
      chat.summaryMode = "auto";
    }

    let estPromptTokens = snap.totalUsed;
    // Resolve uncached chunks via exact /tokenize cache first (zero redundant server tokenization, 100% exact counts).
    const reqChunks = chunksFromSnap(snap);
    let cc = exactChunkStats(snap);
    if (!cc.exact && tokenizeSupport.get(apiUrl("")) !== false) {
      const info = chunkCache.inspectChunks(ctxKey(), reqChunks);
      for (const item of info.misses.slice(0, 12)) {
        const n = await countServerTokens(item.text);
        if (n === null) break;
        chunkCache.set(ctxKey(), item.text, n);
      }
      persistChunkCache();
      cc = exactChunkStats(snap);
    }
    const exactTokens = cc.exact ? cc.exactTotal - ((snap.finalSystem ? MSG_OVERHEAD : 0) + snap.keptMsgs.length * MSG_OVERHEAD + pics.length * IMG_TOKENS) : await countServerTokens(snap.totalText);
    if (exactTokens !== null) {
      const exactTotal = exactTokens + (snap.finalSystem ? MSG_OVERHEAD : 0) + snap.keptMsgs.length * MSG_OVERHEAD + pics.length * IMG_TOKENS;
      recordCalibration(snap.basePromptTokens, exactTotal, snap.totalChars, activeModel);
      if (exactTotal > snap.promptBudget) {
        const retryScale = (exactTotal / Math.max(1, snap.basePromptTokens)) * 1.06;
        snap = computeContextBreakdown(chat, messages, maxTokens, "", { ...opts, meaning, ctxOverride: ctx, picCount: pics.length, tokenScale: retryScale });
        estPromptTokens = snap.totalUsed;
        snap.trimmedNote ||= `Request trimmed to fit this model's ${compactTok(ctx)} token context.`;
      } else {
        estPromptTokens = exactTotal;
      }
    }

    if (snap.trimmedNote) toast(snap.trimmedNote);
    else if (snap.truncatedMsg) toast(`Your message was trimmed to fit this model's ${compactTok(ctx)} token context.`);
    else if (snap.dropped && !opts.silent && !snap.compactedTurns) toast(`Older messages were skipped to fit this model's ${compactTok(ctx)} token context.`);

    // KV-cache-friendly layout: stable system prefix + stable history, volatile library notes attached to newest user message.
    const out = snap.keptMsgs.map(m => ({ ...m }));
    const user = out.findLast(m => m.role === "user");
    if (user) {
      const text = snap.notesBlock ? snap.notesBlock + user.content : user.content;
      if (pics.length) user.content = [{ type: "text", text }, ...pics.map(f => ({ type: "image_url", image_url: { url: f.dataUrl } }))];
      else user.content = text;
    }

    const safeMaxTokens = Math.max(64, Math.min(maxTokens, ctx - estPromptTokens - 64));
    const finalMessages = snap.finalSystem ? [{ role: "system", content: snap.finalSystem }, ...out] : out;

    window.slContext = {
      ctx, totalUsed: estPromptTokens, free: Math.max(0, ctx - estPromptTokens - snap.replyReserve),
      pct: Math.min(100, Math.round(estPromptTokens / Math.max(1, ctx) * 100)),
      segments: snap.segments, savings: snap.savings, calibration: getCalibration(),
      chunkCache: cc,
      summary: chat.summary || "", summaryMode: chat.summaryMode || "auto", summaryUpTo: chat.summaryUpTo || 0
    };
    emitContext();

    return {
      messages: finalMessages, maxTokens: safeMaxTokens, ctx,
      estPromptTokens, basePromptTokens: snap.basePromptTokens, totalChars: snap.totalChars,
      trimmed: Boolean(snap.trimmedNote || snap.truncatedMsg || snap.dropped),
      savings: snap.savings, sources: snap.sources
    };
  }
  // For short helper tasks: a thinking model would spend the whole reply limit before it answers.
  const answerOnly = messages => { const t = applyThinkingMode(messages, "off"); return { messages: t.messages, ...t.extraBody }; };
  const stripThinking = text => String(text || "").replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
  async function compactChatWithModel(chat) {
    if (!chat) throw new Error("No active chat.");
    if (!activeModel || telemetry.status === "GENERATING") throw new Error(activeModel ? "Wait for the current reply to finish." : "Load a model first.");
    const { kept } = filterHistory(chat.messages || []);
    const keepTail = Math.min(4, kept.length);
    const toFold = kept.slice(0, Math.max(0, kept.length - keepTail));
    if (!toFold.length) throw new Error("Nothing older to compact yet.");
    const existing = chat.summary ? `Current summary:\n${chat.summary}\n\n` : "";
    const transcript = toFold.map(m => `${m.role === "user" ? "User" : "Assistant"}: ${compactFiller(m.content).slice(0, 600)}`).join("\n");
    const r = await origFetch(apiUrl("/v1/chat/completions"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: activeModel, temperature: 0.2, max_tokens: 450,
        ...answerOnly([
          { role: "system", content: "Write a dense bulleted memory summary of the conversation below. Keep key facts, names, user preferences, decisions, and unresolved goals. Omit greetings and filler. Max 10 short bullets." },
          { role: "user", content: `${existing}Messages to fold in:\n${transcript}`.slice(0, 12000) }
        ])
      })
    });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error(d?.error?.message || "HTTP " + r.status);
    const summary = compactFiller(stripThinking(d?.choices?.[0]?.message?.content)).slice(0, 2000);
    if (!summary) throw new Error("Model returned an empty summary.");
    chat.summary = summary;
    chat.summaryUpTo = toFold.length;
    chat.summaryMode = "model";
    return summary;
  }
  async function prepare(chat, messages, maxTokens, opts) {
    return (await prepareRequest(chat, messages, maxTokens, opts)).messages;
  }

  // ---------- documents: reading files and searching by meaning (documents.py) ----------
  let docsReady = false;
  const vectors = new WeakMap(); // file -> one vector per passage
  const vectorKey = f => "vec:" + chunkKey("", f.text);
  async function askDocs(path, options) {
    const r = await origFetch(helperBase() + path, options), d = await r.json().catch(() => null);
    if (!r.ok || !d) throw new Error(d?.error || "The app's helper didn't answer. Restart the app and try again.");
    return d;
  }
  const embed = async (texts, ms) => (await helperJson("/docs/embed", { texts }, ms))?.vectors;
  async function setUpDocs() {
    if (docsReady) return true;
    if ((await askDocs("/docs/status")).ready) { docsReady = true; indexFiles(); return true; }
    if (!confirm("Read PDF, Word, Excel and PowerPoint files?\n\nThis needs one download of about 180 MB: a file reader, and a small model that finds the right passage by its meaning, even in another language. It runs on your processor, so it takes no graphics memory. Your files stay on this PC.")) return false;
    const poll = setInterval(async () => { const s = await helperJson("/docs/status"); if (s?.step) toast(s.step + "…"); }, 2500);
    try { await askDocs("/docs/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); }
    finally { clearInterval(poll); }
    docsReady = true; indexFiles();
    toast("Ready. Your documents can now be searched by meaning.");
    return true;
  }
  let indexing = null;
  function indexFiles() {
    return indexing ||= (async () => {
      for (let f; docsReady && (f = libraries.flatMap(l => l.files).find(x => !x.isImage && x.text.trim() && !vectors.has(x)));) {
        const parts = passages(f), key = vectorKey(f);
        let rows = await dbGet(key, "");
        if (rows?.length !== parts.length) {
          rows = [];
          for (let i = 0; i < parts.length; i += 32) {
            const got = await embed(parts.slice(i, i + 32).map(p => p.raw), 120000);
            if (!got) return; // the helper is gone; the search by words still works
            rows.push(...got.map(v => Float32Array.from(v)));
          }
          if (libraries.some(l => l.files.includes(f))) await dbPut(key, rows, "").catch(() => {});
        }
        vectors.set(f, rows);
        renderLibs();
      }
    })().finally(() => { indexing = null; });
  }
  async function forgetVectors(files) {
    const db = await dbReady, kept = new Set(libraries.flatMap(l => l.files).filter(f => !f.isImage).map(vectorKey));
    if (db) for (const f of files) if (!f.isImage && !kept.has(vectorKey(f))) db.transaction("kv", "readwrite").objectStore("kv").delete(vectorKey(f));
  }
  async function meaningOf(libs, query) {
    if (!docsReady || !query.trim() || !libs.some(l => l.files.some(f => vectors.has(f)))) return null;
    const q = (await embed([query.slice(0, 2000)], 8000))?.[0];
    return q ? (file, i) => vectors.get(file)?.[i]?.reduce((sum, x, n) => sum + x * q[n], 0) : null;
  }
  const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|od[tsp]|rtf|epub|eml|msg)$/i;
  const OCR_IMG = /\.(png|jpe?g|webp|bmp|tiff?)$/i;
  const ocrOn = () => localStorage.getItem("sl_multitasker_lib_ocr") !== "off";
  const imageOcrOn = () => localStorage.getItem("sl_multitasker_lib_img_ocr") === "on";
  async function readFile(f, opts = {}) {
    const isPic = /^image\/(?!svg)/.test(f.type) || OCR_IMG.test(f.name);
    if (isPic) {
      if (opts.ocrImages || imageOcrOn()) {
        toast(`Extracting text (OCR) from ${f.name}…`);
        try {
          const got = await askDocs(`/docs/read?name=${encodeURIComponent(f.name)}&ocr=1`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
          if (got?.text?.trim()) return { name: f.name, isImage: false, text: got.text, ocr: true };
        } catch (err) {
          if (opts.ocrImages) throw err;
        }
      }
      return { name: f.name, isImage: true, dataUrl: await picture(f, 1024), text: "" };
    }
    if (DOCUMENT.test(f.name)) {
      if (!await setUpDocs()) throw new Error(`${f.name} was not added. Reading it needs the download.`);
      toast(`Reading ${f.name}…`);
      const useOcr = ocrOn() ? "1" : "0";
      return { name: f.name, isImage: false, text: (await askDocs(`/docs/read?name=${encodeURIComponent(f.name)}&ocr=${useOcr}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f })).text };
    }
    const text = await f.text();
    if (text.slice(0, 4000).includes("\0") || /\.zip$/i.test(f.name)) throw new Error(`${f.name} isn't a kind of file that can be read here.`);
    return { name: f.name, isImage: false, text: text.replace(/\f/g, "\n") };
  }
  async function readFiles(list) {
    const got = []; let failed = "";
    for (const f of list) try { got.push(await readFile(f)); } catch (e) { failed = e.message; }
    return { got, failed };
  }
  const said = (got, where, failed) => toast([got.length && `Added ${got.length === 1 ? got[0].name : got.length + " files"}${where}.`, failed].filter(Boolean).join(" "));
  // Files for one chat go into a library of their own, which only this chat reads.
  async function addToChat(list) {
    if (!currentChat()) newChat();
    const chat = currentChat(), { got, failed } = await readFiles(list);
    if (got.length) {
      let l = libraries.find(x => x.id === chat.libs?.[0]);
      if (!l) { l = { id: "lib_" + crypto.randomUUID(), name: got[0].name.replace(/\.[^.]+$/, "").slice(0, 100), files: [] }; libraries.push(l); chat.libs = [l.id]; }
      l.files.push(...got); await saveLibs(); saveChats(); changed(); indexFiles();
    }
    said(got, " to this chat", failed);
  }
  // Opens the file that a source under a reply came from, at the passage.
  function showSource(src) {
    const l = libraries.find(x => x.id === src?.lib), i = l ? l.files.findIndex(f => f.name === src.file) : -1;
    if (i < 0) return toast("That file is no longer in your libraries.");
    openLib = l.id; openFile = i; fileQuery = ""; passage = src;
    renderLibs(); goTo("libraries");
    $("l-files").querySelector("mark")?.scrollIntoView({ block: "center" });
  }

  // ---------- memory across chats ----------
  let memories = [], learnTimer = 0, learning = null;
  const memoryOn = () => localStorage.getItem("sl_multitasker_memory") !== "off";
  const saveMemories = () => { guard(dbPut("memories", memories, "sl_multitasker_memories")); renderMemories(); };
  function stopLearning() { clearTimeout(learnTimer); learning?.abort(); learning = null; }
  // A few seconds after a reply, the loaded model notes what is worth keeping. Writing again stops it, and the next pause catches up.
  function learnSoon(chat, m, done) {
    stopLearning();
    if (memoryOn()) learnTimer = setTimeout(() => learn(chat, m).then(got => got && done()).catch(() => {}), 5000);
  }
  async function learn(chat, m) {
    const busy = Object.values(window.SLMultitaskerTasks?.snapshot?.() || {}).some(t => t?.active);
    const from = Math.min(chat.memUpTo || 0, chat.messages.length), fresh = chat.messages.slice(from);
    if (!activeModel || window.slLoading || busy || telemetry.status === "GENERATING" || !fresh.some(x => x.role === "user")) return false;
    const upTo = chat.messages.length, who = memoryOwner(get(chat.persona)), known = memories.filter(x => x.who === who).slice(-60);
    const talk = fresh.filter(x => x.content && !x.comfyImage).map(x => x.role === "user" ? `User: ${x.content.slice(0, 1500)}` : `(Assistant: ${x.content.slice(-200)})`).join("\n").slice(-6000);
    const ctrl = learning = new AbortController();
    const r = await origFetch(apiUrl("/v1/chat/completions"), {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
      body: JSON.stringify({
        model: activeModel, temperature: 0, max_tokens: 300,
        response_format: { type: "json_schema", json_schema: { name: "memory", schema: { type: "object", properties: { remember: { type: "array", maxItems: 3, items: { type: "string", maxLength: 200 } }, forget: { type: "array", maxItems: 3, items: { type: "integer" } } }, required: ["remember", "forget"] } } },
        ...answerOnly([
          { role: "system", content: `You keep a short list of lasting facts about the user, for later chats.
Answer with JSON: {"remember": [new facts], "forget": [numbers of facts that are no longer true]}.
Remember only what the user says about themselves: name, people and pets, work, home, health, tastes, plans, projects, how they like answers, or anything they ask you to remember.
Do not remember questions, tasks, general knowledge, text they pasted, or anything only the assistant said. Most messages hold nothing: then answer {"remember": [], "forget": []}.
Write each fact as one short sentence that starts with "The user", in the user's language.
Forget a fact only if the user now says something different or asks you to forget it.` },
          { role: "user", content: `Facts you already have:\n${known.map((x, i) => `${i + 1}. ${x.text}`).join("\n") || "none"}\n\nNew messages:\n${talk}` }
        ])
      })
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || ctrl.signal.aborted) return false;
    chat.memUpTo = upTo;
    const { add, forget } = readLearned(stripThinking(d?.choices?.[0]?.message?.content), known);
    const added = add.map(text => ({ id: "m_" + crypto.randomUUID(), text, who, at: Date.now() }));
    if (added.length || forget.length) {
      memories = memories.filter(x => !forget.includes(x)).concat(added);
      m.learned = { added, forgot: forget };
      saveMemories();
    }
    return true;
  }
  function undoLearned(m) {
    const ids = new Set((m.learned?.added || []).map(x => x.id));
    memories = memories.filter(x => !ids.has(x.id)).concat((m.learned?.forgot || []).filter(x => !memories.some(y => y.id === x.id)));
    delete m.learned;
    saveMemories();
  }
  function renderMemories() {
    $("mem-on").checked = memoryOn();
    const owners = [...new Set(["", ...memories.map(m => m.who)])];
    $("mem-list").innerHTML = owners.map(who => {
      const rows = memories.filter(m => m.who === who);
      return `<div class="field">${who ? esc(people.find(p => p.id === who)?.name || "A deleted character") + " only" : "Everyone"}${rows.map(m => `<div class="mem-row"><input type="text" class="grow" data-mem="${esc(m.id)}" value="${esc(m.text)}" maxlength="200" aria-label="Memory"><button type="button" class="quiet danger" data-mem-del="${esc(m.id)}" aria-label="Forget ${esc(m.text)}">Forget</button></div>`).join("") || `<span class="dim">Nothing yet.</span>`}</div>`;
    }).join("");
  }
  $("mem-box").onclick = e => { const id = e.target.dataset.memDel; if (id) { memories = memories.filter(m => m.id !== id); saveMemories(); } };
  $("mem-box").onchange = e => {
    if (e.target.id === "mem-on") { localStorage.setItem("sl_multitasker_memory", e.target.checked ? "on" : "off"); if (!e.target.checked) stopLearning(); return; }
    const m = memories.find(x => x.id === e.target.dataset.mem), text = e.target.value.trim();
    if (m) { if (text) m.text = text; else memories = memories.filter(x => x !== m); saveMemories(); }
  };
  $("mem-form").onsubmit = e => {
    if (e.submitter?.id !== "mem-add") return;
    e.preventDefault();
    const text = $("mem-new").value.trim();
    if (text) { memories.push({ id: "m_" + crypto.randomUUID(), text, who: "", at: Date.now() }); $("mem-new").value = ""; saveMemories(); }
  };
  const openMemory = () => { renderMemories(); $("mem-box").showModal(); };
  $("c-mem").onclick = $("mem-btn").onclick = openMemory;

  let slidersFor = "";
  function sliders(p) { // choosing a character sets Temp and Max; moving a slider afterwards wins
    const key = [p.id, p.temp, p.max].join(); if (key === slidersFor) return; slidersFor = key;
    for (const [id, v] of [["temp", p.temp], ["max", p.max]]) { $(id).value = v; $(id).dispatchEvent(new Event("input")); }
  }
  window.SLMultitasker = {
    get, face, art, fill, prepare, prepareRequest, measureContext, compactChatWithModel,
    rememberModelCtx, clearModelCtx, recordCalibration, resetCalibration, getCalibration,
    saveSlot, restoreSlot, getSlotCacheInfo, clearSlotCache, clearChunkCache, getShutdownStatus, shutdownStudio,
    thinkCapFor, applyThinkingMode, answerOnly, stripThinking,
    // Characters and libraries live in the browser's database, so a workspace backup asks for them here.
    exportData: () => ({ personas: people, libraries, activeLibs, memories }),
    restoreData: async data => {
      const byId = (own, saved) => [...saved, ...own.filter(x => !saved.some(s => s.id === x.id))];
      if (Array.isArray(data?.personas)) { people = byId(people, data.personas.filter(p => p && typeof p === "object").map(clean)); await dbPut("characters", people, "studio_personas"); }
      if (Array.isArray(data?.libraries)) {
        const safe = data.libraries.filter(l => l && typeof l.id === "string" && typeof l.name === "string" && Array.isArray(l.files))
          .map(l => ({ id: l.id.slice(0, 60), name: l.name.slice(0, 100), files: l.files.filter(f => typeof f?.name === "string" && (f.isImage ? IMAGE.test(f.dataUrl || "") : typeof f.text === "string")).map(f => f.isImage ? { name: f.name, isImage: true, text: "", dataUrl: f.dataUrl } : { name: f.name, isImage: false, text: f.text }) }));
        libraries = byId(libraries, safe);
        await dbPut("libraries", libraries, "studio_libraries");
      }
      if (Array.isArray(data?.memories)) {
        memories = byId(memories, data.memories.filter(m => typeof m?.id === "string" && typeof m.text === "string" && typeof m.who === "string").map(m => ({ id: m.id.slice(0, 60), text: m.text.slice(0, 200), who: m.who.slice(0, 60), at: Number(m.at) || 0 })));
        await dbPut("memories", memories, "sl_multitasker_memories");
      }
      if (Array.isArray(data?.activeLibs)) { activeLibs = data.activeLibs.filter(x => typeof x === "string"); saveActive(); }
    },
    isRoleplayCategory, cleanExampleMessages, formatExampleMessages, buildLoreLibrary, computeCharacterTokens,
    resolveUserLook, getUserLook, setUserLook, effectiveUser,
    parseContextError, estimateTokens, compactFiller, isExcludedTurn, detectRepetitionLoop,
    formatFileRef, parseFileRefs, resolveLibraryRefs, highlightChatRefs: (escaped, chat) => highlightRefsInEscaped(escaped, usedLibs(get(chat?.persona || "default"), chat)),
    refreshRefMirrors: () => refreshAllRefMirrors(),
    setCharacterAvatar: async (id, blobOrUrl) => {
      const target = people.find(x => x.id === id);
      if (!target || target.id === "default") throw new Error("Choose a custom character first.");
      let dataUrl = "";
      if (typeof blobOrUrl === "string" && IMAGE.test(blobOrUrl)) {
        dataUrl = blobOrUrl;
      } else {
        dataUrl = await picture(blobOrUrl);
      }
      target.avatar = dataUrl;
      savePeople();
      window.dispatchEvent(new Event("sl-people"));
      return true;
    },
    addToChat, showSource, learnSoon, stopLearning, undoLearned, openMemory, DOCUMENT,
    sliders, toast, usedLibs, edit: id => edit(get(id)), list: () => people, me: () => me
  };

  // ---------- speed counter ----------
  const telemetry = window.slTelemetry = { status: "IDLE", tokPerSec: "0.0", tokens: 0 }, tick = () => window.dispatchEvent(new Event("sl-tick"));
  const origFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    if (typeof url !== "string" || !url.includes("/v1/chat/completions")) return origFetch(url, opts);
    telemetry.status = "GENERATING"; telemetry.tokens = 0; tick();
    const idle = () => { telemetry.status = "IDLE"; tick(); };
    let res, t0 = 0;
    try { res = await origFetch(url, opts); } catch (e) { idle(); throw e; }
    if (!res.body) { idle(); return res; }
    const reader = res.body.getReader(), decoder = new TextDecoder();
    return new Response(new ReadableStream({
      async start(ctrl) {
        for (;;) {
          let done, value;
          try { ({ done, value } = await reader.read()); } catch (e) { idle(); ctrl.error(e); return; }
          if (done) { idle(); ctrl.close(); return; }
          const txt = decoder.decode(value, { stream: true }), n = (txt.match(/"(?:reasoning_)?content":\s*"/g) || []).length;
          if (n) { t0 ||= performance.now(); telemetry.tokens += n; telemetry.tokPerSec = (telemetry.tokens / Math.max(0.5, (performance.now() - t0) / 1000)).toFixed(1); }
          const exact = txt.match(/"predicted_per_second":\s*([\d.]+)/); // the server's own figure, sent at the end
          if (exact) telemetry.tokPerSec = Number(exact[1]).toFixed(1);
          if (n || exact) tick();
          ctrl.enqueue(value);
        }
      }
    }), { headers: res.headers, status: res.status });
  };
  function bar() {
    const on = telemetry.status === "GENERATING";
    const mark = window.SLMultitaskerQoL?.logoSvg?.(14) || `<svg class="sl-logo" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="4.5" rx="1.6" stroke="currentColor" stroke-width="2"/><rect x="3" y="10.25" width="12.5" height="4" rx="1.4" fill="currentColor" opacity=".9"/><rect x="3" y="16" width="18" height="4" rx="1.5" stroke="currentColor" stroke-width="1.8" opacity=".65"/><circle cx="19" cy="12.25" r="2.1" fill="currentColor"/></svg>`;
    ($("hud-info") || $("hud")).innerHTML = `<b>${mark}<span>SL Multitasker</span></b><span class="${on ? "live" : ""}">${on ? "● Generating" : ""}</span>${telemetry.tokens ? `<span>${esc(telemetry.tokPerSec)} tok/s</span><span>${telemetry.tokens} tokens</span>` : ""}`;
  }
  window.addEventListener("sl-tick", bar); bar();

  // ---------- character gallery ----------
  let category = "All";
  function renderPeople() {
    const hasPin = pinnedChars.some(id => people.some(p => p.id === id));
    const cats = ["All", ...(hasPin ? ["Pinned"] : []), ...new Set([...CATEGORIES, ...people.map(p => p.category)])].filter(c => c === "All" || c === "Pinned" || people.some(p => p.category === c)), q = $("c-q").value.trim().toLowerCase();
    if (!cats.includes(category)) category = "All";
    $("c-cats").innerHTML = cats.map(c => `<button class="pick" data-cat="${esc(c)}" aria-pressed="${c === category}">${esc(c)}</button>`).join("");
    const shown = people
      .filter(p => (category === "All" || (category === "Pinned" ? pinnedChars.includes(p.id) : p.category === category)) && (!q || `${p.name} ${p.tagline}`.toLowerCase().includes(q)))
      .sort((a, b) => Number(pinnedChars.includes(b.id)) - Number(pinnedChars.includes(a.id)));
    const cntEl = $("c-count");
    if (cntEl) cntEl.textContent = (q || category !== "All") ? `${shown.length} / ${people.length}` : `${people.length}`;
    $("c-grid").innerHTML = (q ? "" : `<button class="person make" id="c-make"><span class="plus">+</span><b>Create a character</b><span>Write one, or let your model draft it</span></button>`) + shown.map(p => {
      const pinned = pinnedChars.includes(p.id);
      return `<article class="person" style="--hue:${p.hue}">${face(p)}<div class="who"><b>${esc(p.name)}</b><span>${esc(fill(p.tagline, p.name, me.name))}</span></div><button class="open" data-chat="${esc(p.id)}" aria-label="Chat with ${esc(p.name)}"></button><button class="pin" data-pin="${esc(p.id)}" aria-pressed="${pinned}" aria-label="${pinned ? "Unpin" : "Pin"} ${esc(p.name)}">${pinned ? "Pinned" : "Pin"}</button><button class="edit" data-edit="${esc(p.id)}" aria-label="Edit ${esc(p.name)}">Edit</button></article>`;
    }).join("") +
      (shown.length ? "" : `<div class="dim" style="grid-column:1/-1;display:flex;align-items:center;gap:10px;padding:12px 0"><span>${category === "Pinned" ? "No pinned characters yet." : `No character matches “${esc(q)}”.`}</span><button type="button" class="quiet" data-clear-chars="1">Show all</button></div>`);
  }
  $("c-q").oninput = renderPeople;
  $("c-cats").onclick = e => { if (e.target.dataset.cat) { category = e.target.dataset.cat; renderPeople(); } };
  $("c-grid").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.clearChars) { $("c-q").value = ""; category = "All"; renderPeople(); return; }
    if (b.id === "c-make") edit(null);
    else if (b.dataset.pin) { const id = b.dataset.pin; pinnedChars = pinnedChars.includes(id) ? pinnedChars.filter(x => x !== id) : [...pinnedChars, id]; savePinnedChars(); renderPeople(); }
    else if (b.dataset.edit) edit(get(b.dataset.edit));
    else openChatWith(b.dataset.chat);
  };
  $("c-me").onclick = () => { $("me-name").value = me.name; $("me-about").value = me.about; $("me-box").showModal(); };
  $("me-form").onsubmit = () => { me = { name: $("me-name").value.trim().slice(0, 60), about: $("me-about").value.trim().slice(0, 1000) }; localStorage.setItem("sl_multitasker_me", JSON.stringify(me)); changed(); toast("Saved"); };

  // ---------- character editor ----------
  let asOpened = "";
  const draftText = () => JSON.stringify(draft);
  let draft = null, writing = null, catIdx = -1, catOpen = false, catFilter = "";
  const F = { name: "e-name", tagline: "e-tagline", greeting: "e-greeting", prompt: "e-prompt", lore: "e-lore", category: "e-category" };
  const fmtTok = (n, suffix = "") => `${n.toLocaleString()} ${n === 1 ? "token" : "tokens"}${suffix}`;
  const fmtTokCap = n => `${n.toLocaleString()} ${n === 1 ? "Token" : "Tokens"}`;

  function allCategoryOptions() {
    const out = [], seen = new Set();
    for (const c of [...CATEGORIES, ...people.map(x => x.category)]) {
      const name = String(c || "").trim();
      const key = name.toLowerCase();
      if (name && !seen.has(key)) { seen.add(key); out.push(name); }
    }
    return out;
  }
  function renderCatMenu(filter = "") {
    const menu = $("e-cat-menu"), q = filter.trim().toLowerCase(), cur = $("e-category").value.trim().toLowerCase();
    const opts = allCategoryOptions().filter(c => !q || c.toLowerCase().includes(q));
    const exactMatch = opts.some(c => c.toLowerCase() === q);
    const rows = opts.map((c, i) => {
      const sel = c.toLowerCase() === cur, isRp = isRoleplayCategory(c);
      return `<button type="button" class="cat-opt${i === catIdx ? " active" : ""}" role="option" data-cat="${esc(c)}" aria-selected="${sel}"><span>${esc(c)}</span>${isRp ? `<span class="cat-tag">Lore &amp; RP</span>` : ""}</button>`;
    });
    if (q && !exactMatch) {
      const cleanName = filter.trim().slice(0, 30);
      rows.push(`<button type="button" class="cat-opt cat-create${opts.length === catIdx ? " active" : ""}" role="option" data-cat="${esc(cleanName)}" aria-selected="false">Use “${esc(cleanName)}”</button>`);
    }
    menu.innerHTML = rows.join("") || `<div class="rp-empty" style="padding:7px 10px">Type a custom category name.</div>`;
  }
  function openCatMenu(filter = "") {
    catOpen = true; catIdx = -1; catFilter = filter;
    renderCatMenu(catFilter);
    $("e-cat-menu").hidden = false;
    $("e-category").setAttribute("aria-expanded", "true");
  }
  function closeCatMenu() {
    catOpen = false; catIdx = -1;
    $("e-cat-menu").hidden = true;
    $("e-category").setAttribute("aria-expanded", "false");
  }
  function pickCategory(name) {
    $("e-category").value = name.slice(0, 30);
    draft.category = $("e-category").value;
    closeCatMenu();
    syncRoleplayVisibility();
    updateTokenCounts();
  }
  function syncRoleplayVisibility() {
    if (!draft) return;
    $("e-roleplay").hidden = !isRoleplayCategory(draft.category);
  }
  function renderAltList() {
    const list = $("e-alt-list"), alts = draft.altGreetings || [];
    if (!alts.length) {
      list.innerHTML = `<div class="rp-empty">No alternate greetings yet. Click <b>+ Add</b> to create opening scenes you can swipe between in chat.</div>`;
      return;
    }
    list.innerHTML = alts.map((g, i) => `
      <div class="rp-card" data-alt-i="${i}">
        <div class="rp-card-head">
          <span class="dim">Alt. Greeting ${i + 1}</span>
          <span class="tok-count" data-alt-tok="${i}">0 tokens</span>
          <button type="button" class="icon-btn" data-alt-del="${i}" aria-label="Remove alternate greeting ${i + 1}" title="Remove">−</button>
        </div>
        <textarea rows="3" data-alt-text="${i}" placeholder="Another opening message users can swap to…">${esc(g)}</textarea>
      </div>`).join("");
  }
  function renderExList() {
    const list = $("e-ex-list"), exs = draft.exampleMessages || [];
    if (!exs.length) {
      list.innerHTML = `<div class="rp-empty">No message examples yet. Click <b>+ Add Message</b> to show how {{char}} speaks and reacts.</div>`;
      return;
    }
    list.innerHTML = exs.map((ex, i) => `
      <div class="rp-card" data-ex-i="${i}">
        <div class="rp-card-head">
          <select data-ex-role="${i}" aria-label="Speaker for example message ${i + 1}">
            <option value="char"${ex.role !== "user" ? " selected" : ""}>Character</option>
            <option value="user"${ex.role === "user" ? " selected" : ""}>User</option>
          </select>
          <span class="tok-count" data-ex-tok="${i}">0 tokens</span>
          <button type="button" class="icon-btn" data-ex-del="${i}" aria-label="Remove example message ${i + 1}" title="Remove">−</button>
        </div>
        <textarea rows="2" data-ex-text="${i}" placeholder="Enter ${ex.role === "user" ? "user" : "character"} message example…">${esc(ex.text)}</textarea>
      </div>`).join("");
  }
  function updateTokenCounts() {
    if (!draft) return;
    const stats = computeCharacterTokens(draft);
    $("e-tok-name").textContent = fmtTok(stats.perField.name);
    $("e-tok-tagline").textContent = fmtTok(stats.perField.tagline, " · card only");
    $("e-tok-greeting").textContent = fmtTok(stats.perField.greeting);
    $("e-tok-prompt").textContent = fmtTok(stats.perField.instructions);
    $("e-tok-lore").textContent = fmtTok(stats.perField.lore, " · non-permanent");
    stats.perField.altGreetings.forEach((n, i) => {
      const el = $("e-alt-list").querySelector(`[data-alt-tok="${i}"]`);
      if (el) el.textContent = fmtTok(n);
    });
    stats.perField.exampleMessages.forEach((n, i) => {
      const el = $("e-ex-list").querySelector(`[data-ex-tok="${i}"]`);
      if (el) el.textContent = fmtTok(n);
    });
    $("e-tok-alt").textContent = fmtTok(stats.perField.altGreetings.reduce((a, b) => a + b, 0));
    $("e-tok-ex").textContent = fmtTok(stats.perField.exampleMessages.reduce((a, b) => a + b, 0));
    $("e-sum-perm").textContent = fmtTokCap(stats.permanent);
    $("e-sum-nonperm").textContent = fmtTokCap(stats.nonPermanent);
    $("e-sum-total").textContent = fmtTokCap(stats.total);
    const ctx = knownCtx.get(ctxKey()) || modelCtx() || 8192;
    const warn = $("e-tok-warn");
    if (stats.permanent > Math.floor(ctx * 0.65)) {
      warn.hidden = false;
      warn.textContent = `Permanent tokens use ${Math.round(stats.permanent / ctx * 100)}% of the active ${compactTok(ctx)} context. Consider moving background details into Lore.`;
    } else {
      warn.hidden = true;
    }
  }

  function edit(p) {
    draft = p ? structuredClone(p) : { ...clean({ category: "Companions", temp: 0.8, max: 2048, hue: Math.floor(Math.random() * 360) }), name: "", isNew: true };
    draft.lore = typeof draft.lore === "string" ? draft.lore : "";
    draft.altGreetings = Array.isArray(draft.altGreetings) ? draft.altGreetings.slice() : [];
    draft.exampleMessages = Array.isArray(draft.exampleMessages) ? draft.exampleMessages.map(x => ({ role: x?.role === "user" ? "user" : "char", text: String(x?.text || "") })) : [];
    $("e-title").textContent = p ? `Edit ${p.name}` : "Create a character";
    $("e-libs").innerHTML = libraries.length ? libraries.map(l => `<label class="check"><input type="checkbox" value="${esc(l.id)}" ${draft.libs.includes(l.id) ? "checked" : ""}> ${esc(l.name)}</label>`).join("") : `<span class="dim">No libraries yet. Add one on the Libraries page.</span>`;
    $("e-delete").hidden = !p || p.id === "default"; $("e-copy").hidden = !p; $("e-idea").value = ""; $("e-status").textContent = "";
    closeCatMenu();
    show(); read(); asOpened = draftText(); $("e-box").showModal(); (p ? $("e-name") : $("e-idea")).focus();
    setTimeout(() => typeof refreshAllRefMirrors === "function" && refreshAllRefMirrors(), 20);
  }
  function show() { // draft to form
    for (const k in F) $(F[k]).value = draft[k] ?? "";
    $("e-starters").value = draft.starters.join("\n"); $("e-hue").value = draft.hue; $("e-temp").value = draft.temp; $("e-max").value = draft.max;
    renderAltList();
    renderExList();
    syncRoleplayVisibility();
    preview();
    updateTokenCounts();
    refreshAllRefMirrors(); // setting .value fires no input event, and these boxes only show their mirror's text
  }
  function read() { // form to draft
    for (const k in F) draft[k] = $(F[k]).value;
    const altInputs = $("e-alt-list").querySelectorAll("[data-alt-text]");
    draft.altGreetings = [...altInputs].map(el => el.value);
    const exCards = $("e-ex-list").querySelectorAll("[data-ex-i]");
    draft.exampleMessages = [...exCards].map(card => ({
      role: card.querySelector("[data-ex-role]")?.value === "user" ? "user" : "char",
      text: card.querySelector("[data-ex-text]")?.value || ""
    }));
    Object.assign(draft, { starters: $("e-starters").value.split("\n").map(x => x.trim()).filter(Boolean), hue: +$("e-hue").value, temp: $("e-temp").value, max: $("e-max").value, libs: [...$("e-libs").querySelectorAll("input:checked")].map(x => x.value) });
  }
  function preview() {
    $("e-photo-off").hidden = !draft.avatar; $("e-hue-row").hidden = !!draft.avatar;
    $("e-preview").innerHTML = `${face(draft)}<div class="who"><b>${esc(draft.name || "Name")}</b><span>${esc(fill(draft.tagline || "One line about them", draft.name, me.name))}</span></div>`;
  }

  $("e-cat-toggle").addEventListener("mousedown", e => {
    e.preventDefault();
    if (catOpen) closeCatMenu(); else { $("e-category").focus(); openCatMenu(""); }
  });
  $("e-category").addEventListener("focus", () => openCatMenu(""));
  $("e-category").addEventListener("input", () => {
    openCatMenu($("e-category").value);
    syncRoleplayVisibility();
  });
  $("e-category").addEventListener("keydown", e => {
    const items = [...$("e-cat-menu").querySelectorAll(".cat-opt")];
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!catOpen) return openCatMenu("");
      if (items.length) { catIdx = (catIdx + 1) % items.length; renderCatMenu(catFilter); $("e-cat-menu").querySelector(".cat-opt.active")?.scrollIntoView({ block: "nearest" }); }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!catOpen) return openCatMenu("");
      if (items.length) { catIdx = (catIdx - 1 + items.length) % items.length; renderCatMenu(catFilter); $("e-cat-menu").querySelector(".cat-opt.active")?.scrollIntoView({ block: "nearest" }); }
    } else if (e.key === "Enter" && catOpen) {
      e.preventDefault();
      const target = items[catIdx] || (items.length === 1 ? items[0] : null);
      if (target) pickCategory(target.dataset.cat);
      else closeCatMenu();
    } else if (e.key === "Escape" && catOpen) {
      e.preventDefault(); e.stopPropagation(); closeCatMenu();
    }
  });
  $("e-cat-menu").addEventListener("mousedown", e => {
    const btn = e.target.closest(".cat-opt");
    if (!btn) return;
    e.preventDefault();
    pickCategory(btn.dataset.cat);
  });
  $("e-box").addEventListener("mousedown", e => {
    if (catOpen && !$("e-cat-combo").contains(e.target)) closeCatMenu();
  });

  $("e-alt-add").onclick = () => {
    read();
    if (draft.altGreetings.length >= 20) return toast("Up to 20 alternate greetings per character.");
    draft.altGreetings.push("");
    renderAltList();
    updateTokenCounts();
    const ta = $("e-alt-list").querySelector(`[data-alt-text="${draft.altGreetings.length - 1}"]`);
    ta?.focus();
  };
  $("e-alt-list").onclick = e => {
    const del = e.target.closest("[data-alt-del]");
    if (!del) return;
    read();
    draft.altGreetings.splice(+del.dataset.altDel, 1);
    renderAltList();
    updateTokenCounts();
  };
  $("e-ex-add").onclick = () => {
    read();
    if (draft.exampleMessages.length >= 20) return toast("Up to 20 example messages per character.");
    const lastRole = draft.exampleMessages[draft.exampleMessages.length - 1]?.role;
    draft.exampleMessages.push({ role: lastRole === "char" ? "user" : "char", text: "" });
    renderExList();
    updateTokenCounts();
    const ta = $("e-ex-list").querySelector(`[data-ex-text="${draft.exampleMessages.length - 1}"]`);
    ta?.focus();
  };
  $("e-ex-list").onclick = e => {
    const del = e.target.closest("[data-ex-del]");
    if (!del) return;
    read();
    draft.exampleMessages.splice(+del.dataset.exDel, 1);
    renderExList();
    updateTokenCounts();
  };
  $("e-ex-list").onchange = e => {
    const sel = e.target.closest("[data-ex-role]");
    if (!sel) return;
    read();
    const card = sel.closest("[data-ex-i]");
    const ta = card?.querySelector("[data-ex-text]");
    if (ta) ta.placeholder = `Enter ${sel.value === "user" ? "user" : "character"} message example…`;
    updateTokenCounts();
  };

  $("e-form").oninput = e => { if (e.target.id !== "e-idea" && e.target.type !== "file") { read(); syncRoleplayVisibility(); preview(); updateTokenCounts(); } };
  $("e-photo").onchange = async e => { const f = e.target.files[0]; e.target.value = ""; if (f) try { draft.avatar = await picture(f); preview(); } catch (err) { $("e-status").textContent = err.message; } };
  $("e-photo-off").onclick = () => { draft.avatar = ""; preview(); };
  $("e-form").onsubmit = e => {
    e.preventDefault(); closeCatMenu(); read(); const isNew = draft.isNew, p = clean(draft);
    if (isNew) people.push(p); else people[people.findIndex(x => x.id === p.id)] = p;
    savePeople(); $("e-box").close(); changed(); toast(isNew ? `${p.name} is ready to chat` : "Changes saved");
  };
  const mayLeave = () => { read(); return draftText() === asOpened || confirm("Close without saving your changes?"); };
  $("e-cancel").onclick = () => { if (mayLeave()) $("e-box").close(); };
  $("e-box").addEventListener("cancel", e => { if (e.target === $("e-box") && !mayLeave()) e.preventDefault(); });
  $("e-copy").onclick = () => { read(); draft = { ...clean({ ...draft, id: "", name: draft.name + " copy" }), isNew: true }; $("e-title").textContent = "Create a character"; $("e-delete").hidden = $("e-copy").hidden = true; show(); };
  $("e-delete").onclick = () => { if (!confirm(`Delete ${draft.name}? Your chats with them stay, but the character can't be restored.`)) return; people = people.filter(p => p.id !== draft.id); savePeople(); $("e-box").close(); changed(); };
  $("e-box").addEventListener("close", () => { writing?.abort(); hideRefPopup(); closeCatMenu(); });

  // ---------- @ and / library file picker + cheat sheet ----------
  let refPopup = null, refTarget = null, refState = { start: 0, end: 0, trigger: "@", items: [], idx: 0 };
  const ensureRefPopup = host => {
    if (!refPopup) {
      refPopup = document.createElement("div");
      refPopup.id = "ref-popup";
      refPopup.setAttribute("role", "listbox");
      refPopup.setAttribute("aria-label", "Library files");
      refPopup.hidden = true;
      refPopup.addEventListener("mousedown", e => {
        const b = e.target.closest(".ref-item");
        if (!b) return;
        e.preventDefault();
        pickRefItem(Number(b.dataset.i));
      });
    }
    const parent = host?.closest("dialog[open]") || document.body;
    if (refPopup.parentNode !== parent) parent.appendChild(refPopup);
    return refPopup;
  };
  const hideRefPopup = () => { if (refPopup) refPopup.hidden = true; refTarget = null; refState.items = []; };
  const getLibsForTarget = ta => {
    if (!ta) return [];
    if (ta.id === "e-prompt" || ta.id === "e-lore") {
      const checked = new Set([...$("e-libs").querySelectorAll("input:checked")].map(x => x.value));
      return libraries.filter(l => activeLibs.includes(l.id) || checked.has(l.id));
    }
    const c = typeof currentChat === "function" ? currentChat() : null;
    return usedLibs(get(c?.persona || "default"));
  };
  const buildRefItems = (ta, trigger, query) => {
    const q = query.replace(/^"+/, "").toLowerCase();
    const libs = getLibsForTarget(ta);
    const items = [];
    for (const lib of libs) {
      const textFiles = (lib.files || []).filter(f => !f.isImage && f.text);
      if (trigger === "/" && textFiles.length) {
        const ref = formatFileRef("/", lib.name, "");
        if (!q || lib.name.toLowerCase().includes(q)) items.push({ label: `${lib.name}/`, meta: `${textFiles.length} file${textFiles.length === 1 ? "" : "s"}`, insert: ref });
      }
      for (const f of textFiles) {
        const path = `${lib.name}/${f.name}`;
        if (!q || f.name.toLowerCase().includes(q) || path.toLowerCase().includes(q)) {
          items.push({
            label: trigger === "/" ? path : f.name,
            meta: trigger === "/" ? "file" : lib.name,
            insert: formatFileRef(trigger, lib.name, f.name)
          });
        }
      }
    }
    return items.slice(0, 14);
  };
  const positionRefPopup = ta => {
    const pop = ensureRefPopup(ta), r = ta.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 360))}px`;
    pop.style.width = `${Math.min(Math.max(260, r.width * 0.72), 420)}px`;
    if (below > 180 || below >= r.top) {
      pop.style.top = `${Math.min(window.innerHeight - 16, r.bottom + 4)}px`;
      pop.style.bottom = "";
    } else {
      pop.style.top = "";
      pop.style.bottom = `${Math.max(8, window.innerHeight - r.top + 4)}px`;
    }
  };
  const renderRefPopup = () => {
    if (!refTarget || !refPopup) return;
    if (!refState.items.length) {
      refPopup.innerHTML = `<div class="ref-empty">No matching text files in attached libraries.</div>`;
    } else {
      refPopup.innerHTML = refState.items.map((it, i) => `<button type="button" class="ref-item" role="option" data-i="${i}" aria-selected="${i === refState.idx}"><b>${esc(it.label)}</b><small>${esc(it.meta)}</small></button>`).join("");
    }
    refPopup.hidden = false;
    positionRefPopup(refTarget);
  };
  const pickRefItem = i => {
    const item = refState.items[i], ta = refTarget;
    if (!item || !ta) return;
    const before = ta.value.slice(0, refState.start);
    const after = ta.value.slice(refState.end);
    const insert = item.insert + (after.startsWith(" ") ? "" : " ");
    ta.value = before + insert + after;
    const pos = before.length + insert.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    hideRefPopup();
  };
  const updateRefPopup = ta => {
    const pos = ta.selectionStart;
    if (pos !== ta.selectionEnd) { hideRefPopup(); return; }
    const before = ta.value.slice(0, pos);
    const m = before.match(/(?:^|[\s(\[{,"';:])([@/])("[^"\n]*|[^\s)\]}",;!?]*)$/);
    if (!m) { hideRefPopup(); return; }
    const trigger = m[1], q = m[2];
    if ((trigger === "/" && q.startsWith("/")) || !getLibsForTarget(ta).length || isCommand(trigger + q)) { hideRefPopup(); return; }
    // Consume the rest of an in-progress token/quoted ref so selecting mid-word leaves no stray characters behind.
    let end = pos;
    const after = ta.value.slice(pos);
    if (q.startsWith('"')) {
      const close = after.match(/^[^"\n]*"/);
      if (close) end = pos + close[0].length;
    } else {
      const rest = after.match(/^[^\s)\]}",;!?]+/);
      if (rest) end = pos + rest[0].length;
    }
    refTarget = ta;
    refState = { start: pos - trigger.length - q.length, end, trigger, items: buildRefItems(ta, trigger, q), idx: 0 };
    ensureRefPopup(ta);
    renderRefPopup();
  };
  // Highlight @file, /Lib/file, and {{char}}/{{user}} live inside textareas & sent chat messages.
  const unescHtml = s => String(s || "").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, "&");
  const highlightRefsInEscaped = (escapedHtml, libs) => {
    const s = String(escapedHtml || "");
    if (!s || !libs.length || (s.indexOf("@") < 0 && s.indexOf("/") < 0)) return s;
    return s.replace(/(^|[\s(\[{,;:>])([@/])((?:&#34;|&quot;)[^&\n]+?(?:&#34;|&quot;)|[^\s)\]}",;!?<]+)/g, (full, lead, trig, body) => {
      const unq = unescHtml(body);
      const isQuoted = /^(?:&#34;|&quot;)/.test(body);
      const trailM = !isQuoted ? unq.match(/([.,;:!?]+)$/) : null;
      const trail = trailM ? trailM[1] : "";
      const core = trail ? body.slice(0, body.length - trail.length) : body;
      const query = unescHtml(core).replace(/^"|"$/g, "").trim();
      if (!query || query === "/" || query === "@") return full;
      if (trig === "/" && /^\/|[a-z]+:\/\//i.test(query)) return full;
      const rawRef = trig + (isQuoted ? `"${query}"` : query);
      const res = resolveLibraryRefs(libs, rawRef);
      const ok = res.pinned.length > 0;
      const tip = ok ? `Matched: ${res.pinned.map(x => `${x.libName}/${x.fileName}`).join(", ")}` : "No matching text file in attached libraries";
      return `${lead}<span class="ref-pill${ok ? "" : " miss"}" title="${esc(tip)}">${trig}${core}</span>${trail}`;
    });
  };
  const isCommand = tok => /^\/imagine$/i.test(tok);
  const renderMirrorHTML = (text, libs) => {
    const raw = String(text || "");
    const re = /(^|[\s(\[{,"';:])((?:[@/](?:"[^"\n]+"|[^\s)\]}",;!?]+))|\{\{(?:char|user)\}\})/gi;
    let out = "", last = 0, m;
    while ((m = re.exec(raw))) {
      const lead = m[1], tok = m[2], idx = m.index + lead.length;
      if (idx > last) out += esc(raw.slice(last, idx));
      if (/^\{\{/i.test(tok)) {
        out += `<mark class="ref-var">${esc(tok)}</mark>`;
        last = idx + tok.length;
        continue;
      }
      const isQuoted = /^[@/]"/.test(tok);
      const trailM = !isQuoted ? tok.match(/([.,;:!?]+)$/) : null;
      const trail = trailM ? trailM[1] : "";
      const core = trail ? tok.slice(0, tok.length - trail.length) : tok;
      const trig = core[0], body = core.slice(1).replace(/^"|"$/g, "");
      if (!libs.length || !body || body === "/" || body === "@" || isCommand(core) || (trig === "/" && /^\/|[a-z]+:\/\//i.test(body))) {
        out += esc(tok);
      } else {
        const res = resolveLibraryRefs(libs, core);
        out += `<mark class="${res.pinned.length ? "ref-ok" : "ref-miss"}">${esc(core)}</mark>${esc(trail)}`;
      }
      last = idx + tok.length;
    }
    if (last < raw.length) out += esc(raw.slice(last));
    return out + (raw.endsWith("\n") ? " " : "");
  };
  const mirrorUpdaters = [];
  const attachHighlightMirror = ta => {
    if (!ta) return;
    ta.spellcheck = false;
    const wrap = document.createElement("div");
    wrap.className = "ref-wrap" + (ta.id === "prompt" ? " in-dock" : "");
    ta.parentNode.insertBefore(wrap, ta);
    const mirror = document.createElement("div");
    mirror.className = "ref-mirror";
    mirror.setAttribute("aria-hidden", "true");
    wrap.appendChild(mirror);
    wrap.appendChild(ta);
    ta.classList.add("ref-active");
    const chips = document.createElement("div");
    chips.className = "ref-chips";
    chips.setAttribute("aria-live", "polite");
    wrap.parentNode.insertBefore(chips, wrap.nextSibling);

    const syncMetrics = () => {
      const cs = getComputedStyle(ta);
      for (const prop of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing", "textIndent", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle", "boxSizing"]) {
        mirror.style[prop] = cs[prop];
      }
      mirror.style.width = `${ta.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`;
      mirror.style.height = `${ta.clientHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)}px`;
    };
    const update = () => {
      const libs = getLibsForTarget(ta);
      syncMetrics();
      mirror.innerHTML = renderMirrorHTML(ta.value, libs);
      mirror.scrollTop = ta.scrollTop;
      mirror.scrollLeft = ta.scrollLeft;
      const res = resolveLibraryRefs(libs, ta.value);
      const html = [
        ...res.pinned.map(f => `<span class="ref-chip" title="Will be pinned straight into context">● ${esc(f.fileName)} <small>${esc(f.libName)}</small></span>`),
        ...res.unmatched.filter(u => libs.length && !isCommand(u.raw)).map(u => `<span class="ref-chip miss" title="No matching text file in attached libraries">? ${esc(u.raw)} <small>not found</small></span>`)
      ].join("");
      chips.innerHTML = html;
    };
    ta.addEventListener("input", update);
    ta.addEventListener("scroll", () => { mirror.scrollTop = ta.scrollTop; mirror.scrollLeft = ta.scrollLeft; });
    if (typeof ResizeObserver === "function") new ResizeObserver(update).observe(ta);
    mirrorUpdaters.push(update);
    requestAnimationFrame(update);
  };
  const refreshAllRefMirrors = () => mirrorUpdaters.forEach(fn => fn());
  const attachRefPicker = ta => {
    if (!ta) return;
    ta.addEventListener("input", () => updateRefPopup(ta));
    ta.addEventListener("click", () => updateRefPopup(ta));
    ta.addEventListener("blur", () => setTimeout(hideRefPopup, 120));
    ta.addEventListener("keydown", e => {
      if (!refPopup || refPopup.hidden || refTarget !== ta) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hideRefPopup(); return; }
      if (!refState.items.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); refState.idx = (refState.idx + 1) % refState.items.length; renderRefPopup(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); refState.idx = (refState.idx - 1 + refState.items.length) % refState.items.length; renderRefPopup(); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); pickRefItem(refState.idx); }
    }, true);
    attachHighlightMirror(ta);
  };
  attachRefPicker($("e-prompt"));
  attachRefPicker($("e-lore"));
  attachRefPicker($("rp-look-about"));
  attachRefPicker($("prompt"));
  $("rp-look-box")?.addEventListener("close", hideRefPopup);
  $("rp-look-chips")?.addEventListener("click", e => {
    const code = e.target.closest("code[data-insert]");
    if (!code) return;
    const ta = $("rp-look-about"), tok = code.dataset.insert;
    const start = ta.selectionStart ?? ta.value.length, end = ta.selectionEnd ?? ta.value.length;
    const isLineTag = tok.endsWith(":");
    const padBefore = isLineTag
      ? (start > 0 && ta.value[start - 1] !== "\n" ? "\n" : "")
      : (start > 0 && !/\s/.test(ta.value[start - 1]) ? " " : "");
    const text = padBefore + tok + (isLineTag ? " " : "");
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    const pos = start + text.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    if (tok === "@" || tok === "/") updateRefPopup(ta);
  });
  $("e-libs")?.addEventListener("change", refreshAllRefMirrors);
  window.addEventListener("sl-change", refreshAllRefMirrors);
  $("e-cheatsheet")?.addEventListener("click", e => {
    const code = e.target.closest("code[data-insert]");
    if (!code) return;
    const ta = $("e-prompt"), tok = code.dataset.insert;
    const start = ta.selectionStart ?? ta.value.length, end = ta.selectionEnd ?? ta.value.length;
    const padBefore = start > 0 && !/\s/.test(ta.value[start - 1]) ? " " : "";
    const text = padBefore + tok;
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    const pos = start + text.length;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    if (tok === "@" || tok === "/") updateRefPopup(ta);
  });
  $("e-write").onclick = async () => {
    if (writing) return writing.abort();
    const idea = $("e-idea").value.trim(), str = { type: "string" }, target = draft;
    if (!idea) { $("e-status").textContent = "Describe the character first."; return; }
    if (!activeModel || telemetry.status === "GENERATING") { $("e-status").textContent = activeModel ? "Wait for the current reply to finish." : "Load a model first."; return; }
    writing = new AbortController(); $("e-write").textContent = "Stop"; $("e-status").textContent = "Your local model is writing. This can take a minute.";
    try {
      const r = await fetch(apiUrl("/v1/chat/completions"), { method: "POST", headers: { "Content-Type": "application/json" }, signal: writing.signal, body: JSON.stringify({ model: activeModel, temperature: 0.9, max_tokens: 3000,
        ...answerOnly([{ role: "user", content: `Create a chat character from this idea, in the same language as the idea:\n${idea}\n\nReturn JSON with: name; tagline (one line, under 90 characters); instructions (addressed to the character as "You are ...": who they are, how they talk, what they want, and to never speak for the user); greeting (their first message, in character, with a short action between asterisks and a question); starters (3 short things the user could reply).` }]),
        response_format: { type: "json_schema", json_schema: { name: "character", schema: { type: "object", properties: { name: str, tagline: str, instructions: str, greeting: str, starters: { type: "array", items: str, minItems: 3, maxItems: 3 } }, required: ["name", "tagline", "instructions", "greeting", "starters"] } } } }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error?.message || "HTTP " + r.status);
      const textRaw = stripThinking(d.choices?.[0]?.message?.content); let c;
      try { c = JSON.parse(textRaw.slice(textRaw.indexOf("{"), textRaw.lastIndexOf("}") + 1)); } catch { throw new Error("The model's draft was incomplete. Try again."); }
      if (draft === target) {
        read(); draft = { ...clean({ ...draft, name: c.name, tagline: c.tagline, prompt: c.instructions, greeting: c.greeting, starters: c.starters }), isNew: draft.isNew };
        show(); $("e-status").textContent = "Draft ready. Change anything you like, then save.";
      }
    } catch (e) { $("e-status").textContent = e.name === "AbortError" ? "Stopped." : e.message; }
    writing = null; $("e-write").textContent = "Write it for me";
  };

  // ---------- import and backup ----------
  async function importFiles(list) {
    const added = []; let libCount = 0, failed = "";
    for (const f of list) try {
      const png = /\.png$/i.test(f.name), j = png ? cardFromPNG(await f.arrayBuffer()) : JSON.parse(await f.text());
      if (Array.isArray(j?.personas) || Array.isArray(j?.libraries)) { // a SL Multitasker backup: add what is missing, never overwrite
        const ids = new Map();
        for (const l of j.libraries || []) {
          if (typeof l?.name !== "string" || !Array.isArray(l.files)) continue;
          const lib = { id: String(l.id).slice(0, 60), name: l.name.slice(0, 100), files: l.files.filter(x => typeof x?.name === "string" && (x.isImage ? IMAGE.test(x.dataUrl || "") : typeof x.text === "string")).map(x => ({ name: x.name, isImage: !!x.isImage, text: String(x.text || ""), ...(x.isImage ? { dataUrl: x.dataUrl } : {}) })) };
          const same = libraries.find(x => x.id === lib.id);
          if (same && same.files.length === lib.files.length && same.files.every((x, i) => x.name === lib.files[i].name && x.text === lib.files[i].text)) continue;
          if (same) { const id = "lib_" + crypto.randomUUID(); ids.set(lib.id, id); lib.id = id; }
          libraries.push(lib); libCount++;
        }
        for (const raw of j.personas || []) {
          const p = clean(raw || {}), same = people.find(x => x.id === p.id); p.libs = p.libs.map(x => ids.get(x) || x);
          if (same && same.prompt === p.prompt && (same.name === p.name || p.id === "default")) continue;
          if (same) p.id = "p_" + crypto.randomUUID();
          people.push(p); added.push(p);
        }
      } else { const p = fromCard(j); if (png) p.avatar = await picture(f); people.push(p); added.push(p); }
    } catch (e) { failed = `${f.name}: ${e instanceof SyntaxError || e.name === "InvalidCharacterError" ? "the file is damaged or not supported" : e.message}`; }
    if (added.length) await savePeople(); if (libCount) await saveLibs();
    if (added.length || libCount) changed();
    const got = [added.length === 1 ? added[0].name : added.length && `${added.length} characters`, libCount && `${libCount} ${libCount === 1 ? "library" : "libraries"}`].filter(Boolean).join(" and ");
    toast([got && `Added ${got}.`, failed].filter(Boolean).join(" ") || "Nothing new to add");
  }
  $("c-file").onchange = async e => { const f = [...e.target.files]; e.target.value = ""; await importFiles(f); };
  $("c-backup").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify({ personas: people, libraries }, null, 1)], { type: "application/json" })); a.download = "sl-multitasker-backup.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  $("c-export-pack")?.addEventListener("click", () => {
    const custom = people.filter(p => p && p.id !== "default");
    if (!custom.length) { toast("No custom characters to export yet."); return; }
    const pack = window.SLMultitaskerQoL?.buildCharacterPack
      ? window.SLMultitaskerQoL.buildCharacterPack(custom, libraries.filter(l => custom.some(p => (p.libs || []).includes(l.id))))
      : { format: "sl-multitasker-characters", version: 1, personas: custom, libraries: [] };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" }));
    a.download = "sl-multitasker-character-pack.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`Exported ${custom.length} character${custom.length === 1 ? "" : "s"}`);
  });

  // ---------- libraries ----------
  let openLib = null, openFile = null, passage = null, libFilter = "All", libQuery = "", fileQuery = "";
  const chars = n => n >= 1000 ? Math.round(n / 1000) + "k characters" : n + " characters", files = l => `${l.files.length} ${l.files.length === 1 ? "file" : "files"}`;
  const everywhere = l => `<label class="switch"><input type="checkbox" data-use="${esc(l.id)}" ${activeLibs.includes(l.id) ? "checked" : ""}><i></i>Use in every chat</label>`;
  function countHits(text, q) {
    if (!q) return { count: 0, snippet: "" };
    const low = text.toLowerCase();
    let count = 0, pos = 0, first = -1;
    while ((pos = low.indexOf(q, pos)) !== -1) { if (first < 0) first = pos; count++; pos += q.length; if (count >= 999) break; }
    if (!count) return { count: 0, snippet: "" };
    const start = Math.max(0, first - 28), end = Math.min(text.length, first + q.length + 52);
    return { count, snippet: (start ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ").trim() + (end < text.length ? "…" : "") };
  }
  function renderLibFiles(l) {
    const box = $("l-files"); if (!box || !l) return;
    const fq = fileQuery.trim().toLowerCase();
    const list = l.files.map((f, i) => {
      if (!fq) return { f, i, hit: true, count: 0, snippet: "" };
      const nameHit = f.name.toLowerCase().includes(fq);
      const textHit = f.isImage ? { count: 0, snippet: "" } : countHits(f.text, fq);
      return { f, i, hit: nameHit || textHit.count > 0, ...textHit };
    }).filter(x => x.hit);
    box.innerHTML = list.length ? list.map(({ f, i, count, snippet }) =>
      `<div class="f-row"><button class="quiet grow" data-see="${i}" aria-expanded="${openFile === i}">${esc(f.name)}${count ? ` <span class="dim">(${count >= 999 ? "999+" : count} ${count === 1 ? "match" : "matches"})</span>` : ""}</button><span class="dim">${f.isImage ? "Picture" : `${chars(f.text.length)} · ~${compactTok(estTokens(f.text.length))} tok${docsReady && f.text.trim() && !vectors.has(f) ? " · getting ready" : ""}`}</span><button class="quiet danger" data-remove="${i}" aria-label="Remove ${esc(f.name)}">Remove</button></div>` +
      (snippet && openFile !== i ? `<div class="dim" style="padding:2px 0 6px">${esc(snippet)}</div>` : "") +
      (openFile === i ? (f.isImage ? `<img class="peek" src="${esc(f.dataUrl)}" alt="${esc(f.name)}">` : `<pre class="peek">${passage?.file === f.name ? `${esc(f.text.slice(0, passage.start))}<mark class="chat-hit-mark">${esc(f.text.slice(passage.start, passage.end))}</mark>${esc(f.text.slice(passage.end))}` : esc(f.text)}</pre>`) : "")).join("")
      : `<div class="dim" style="padding:8px 0">${fq ? `No files match “${esc(fq)}”.` : "No files yet."}</div>`;
  }
  function renderLibs() {
    const l = libraries.find(x => x.id === openLib), ctx = modelCtx();
    $("l-head").hidden = !!l;
    const lCntEl = $("l-count");
    if (lCntEl) {
      const allTok = libraries.reduce((n, x) => n + estTokens(libChars(x)), 0);
      lCntEl.textContent = libraries.length ? `${libraries.length} · ~${compactTok(allTok)} tok` : "";
    }
    $("l-bar").hidden = !!l || !libraries.length;
    if (!l && libraries.length) {
      const hasPin = pinnedLibs.some(id => libraries.some(x => x.id === id));
      const cats = hasPin ? ["All", "Pinned"] : ["All"];
      if (!cats.includes(libFilter)) libFilter = "All";
      $("l-cats").innerHTML = cats.map(c => `<button class="pick" data-lcat="${c}" aria-pressed="${c === libFilter}">${c}</button>`).join("");
    }
    if (l) {
      const totalTok = estTokens(libChars(l));
      $("l-body").innerHTML = `<button class="quiet" data-back>Back to libraries</button><div class="row"><input id="l-name" type="text" class="title grow" value="${esc(l.name)}" aria-label="Library name" maxlength="100">${everywhere(l)}</div>
        <span class="dim">${files(l)} · ~${compactTok(totalTok)} tokens total</span>` +
        (totalTok > ctx ? `<div class="warn">This library (~${compactTok(totalTok)} tokens) is larger than the current model's ${compactTok(ctx)} token context. Relevant sections are retrieved automatically, and SL Multitasker will warn you before sending if a reply may exceed context.</div>` : "") +
        `<label class="drop"><input type="file" multiple class="sr" data-add><b>Drop files here, or click to choose</b><span>PDF, Word, Excel, PowerPoint, e-books, text, code or pictures</span></label>` +
        `<div class="row" style="gap:14px;flex-wrap:wrap"><label class="switch"><input id="l-ocr-toggle" type="checkbox" ${ocrOn() ? "checked" : ""}><i></i>Auto-OCR scanned PDFs</label><label class="switch"><input id="l-img-ocr-toggle" type="checkbox" ${imageOcrOn() ? "checked" : ""}><i></i>Transcribe dropped images as searchable text (OCR)</label></div>` +
        (docsReady ? "" : `<div class="row"><span class="dim grow">Files are searched by their words. Search by meaning also finds passages that say it differently, or in another language.</span><button data-docs>Turn on search by meaning</button></div>`) +
        (l.files.length ? `<input id="l-f-q" type="text" placeholder="Search files or text inside this library" aria-label="Search files or text" value="${esc(fileQuery)}">` : "") +
        `<div id="l-files" class="files"></div>
        <button class="quiet danger" data-delete>Delete this library</button>`;
      renderLibFiles(l);
    } else if (libraries.length) {
      const lq = libQuery.trim().toLowerCase();
      const shown = libraries
        .filter(x => (libFilter !== "Pinned" || pinnedLibs.includes(x.id)) && (!lq || x.name.toLowerCase().includes(lq) || x.files.some(f => f.name.toLowerCase().includes(lq) || (!f.isImage && f.text.toLowerCase().includes(lq)))))
        .sort((a, b) => Number(pinnedLibs.includes(b.id)) - Number(pinnedLibs.includes(a.id)));
      $("l-body").innerHTML = shown.length ? `<div class="shelf">${shown.map(x => {
        const pinned = pinnedLibs.includes(x.id), tok = estTokens(libChars(x));
        return `<article class="lib"><button class="open" data-lib="${esc(x.id)}" aria-label="Open ${esc(x.name)}"></button><button class="quiet pin-lib" data-pin-lib="${esc(x.id)}" aria-pressed="${pinned}" aria-label="${pinned ? "Unpin" : "Pin"} ${esc(x.name)}">${pinned ? "Pinned" : "Pin"}</button><b>${esc(x.name)}</b><span class="dim">${files(x)} · ~${compactTok(tok)} tok${tok > ctx ? ` · exceeds ${compactTok(ctx)}` : ""}${x.files.length ? ": " + esc(x.files.slice(0, 3).map(f => f.name).join(", ")) : ""}</span><div class="row">${everywhere(x)}<span class="faces">${people.filter(p => p.libs.includes(x.id)).slice(0, 4).map(p => face(p)).join("")}</span></div></article>`;
      }).join("")}</div>` : `<p class="dim">${libFilter === "Pinned" ? "No pinned libraries yet." : `No library matches “${esc(lq)}”.`}</p>`;
    } else {
      $("l-body").innerHTML = `<label class="drop tall"><input type="file" multiple class="sr" data-add><b>Give your characters something to read</b><span>Drop notes, code or documents here to make your first library. They stay on this PC.</span></label>`;
    }
    const activeTok = estTokens(libraries.filter(x => activeLibs.includes(x.id)).reduce((n, x) => n + libChars(x), 0));
    const own = libraries.filter(x => currentChat()?.libs?.includes(x.id));
    $("lib-menu").innerHTML = (own.length ? `<span class="dim">Only in this chat</span>` + own.map(x => `<div class="check"><span class="grow">${esc(x.name)}</span><button class="quiet" data-unlink="${esc(x.id)}">Remove</button></div>`).join("") : "") + (libraries.length ? `<span class="dim">Used in every chat</span>` + libraries.map(x => `<label class="check"><input type="checkbox" data-use="${esc(x.id)}" ${activeLibs.includes(x.id) ? "checked" : ""}> <span class="grow">${esc(x.name)}</span><span class="dim">${files(x)}</span></label>`).join("") : `<span class="dim">No libraries yet.</span>`) +
      (activeTok > ctx ? `<span class="warn" style="font-size:12px">Active libraries total ~${compactTok(activeTok)} tok (model context: ~${compactTok(ctx)}).</span>` : "") + `<button class="quiet" data-manage>Manage libraries</button>`;
  }
  async function addFiles(list) {
    const { got, failed } = await readFiles(list);
    let l = libraries.find(x => x.id === openLib);
    if (got.length) {
      if (!l) { l = { id: "lib_" + crypto.randomUUID(), name: "My library", files: [] }; libraries.push(l); activeLibs.push(l.id); saveActive(); openLib = l.id; }
      l.files.push(...got); await saveLibs(); changed(); indexFiles();
    }
    said(got, "", failed);
  }
  document.addEventListener("change", e => {
    const t = e.target, d = t.dataset || {};
    if (d.use) { activeLibs = t.checked ? [...new Set([...activeLibs, d.use])] : activeLibs.filter(x => x !== d.use); saveActive(); changed(); }
    else if ("add" in d) addFiles([...t.files]);
    else if (t.id === "l-ocr-toggle") localStorage.setItem("sl_multitasker_lib_ocr", t.checked ? "on" : "off");
    else if (t.id === "l-img-ocr-toggle") localStorage.setItem("sl_multitasker_lib_img_ocr", t.checked ? "on" : "off");
    else if (t.id === "l-name") { const l = libraries.find(x => x.id === openLib); if (l) { l.name = t.value.trim() || l.name; saveLibs(); changed(); } }
  });
  document.addEventListener("input", e => {
    if (e.target.id === "l-f-q") { fileQuery = e.target.value; renderLibFiles(libraries.find(x => x.id === openLib)); }
  });
  $("l-q").oninput = e => { libQuery = e.target.value; renderLibs(); };
  $("l-cats").onclick = e => { if (e.target.dataset.lcat) { libFilter = e.target.dataset.lcat; renderLibs(); } };
  $("l-new").onclick = () => { const l = { id: "lib_" + crypto.randomUUID(), name: "Untitled library", files: [] }; libraries.push(l); openLib = l.id; openFile = null; fileQuery = ""; saveLibs(); changed(); $("l-name").select(); };
  $("l-body").onclick = e => {
    const b = e.target.closest("button"); if (!b) return; const d = b.dataset, l = libraries.find(x => x.id === openLib);
    if (d.see || d.lib || "back" in d) passage = null;
    if ("docs" in d) { b.disabled = true; setUpDocs().catch(err => toast(err.message)).finally(renderLibs); return; }
    if ("back" in d) { openLib = null; fileQuery = ""; }
    else if (d.pinLib) { const id = d.pinLib; pinnedLibs = pinnedLibs.includes(id) ? pinnedLibs.filter(x => x !== id) : [...pinnedLibs, id]; savePinnedLibs(); }
    else if (d.lib) { openLib = d.lib; openFile = null; fileQuery = ""; }
    else if (d.see) openFile = openFile === +d.see ? null : +d.see;
    else if (d.remove) { const target = l?.files?.[+d.remove]; if (!target || !confirm(`Remove ${target.name} from this library?`)) return; l.files.splice(+d.remove, 1); openFile = null; saveLibs(); forgetVectors([target]); }
    else if ("delete" in d) {
      if (!confirm(`Delete “${l.name}” and its ${files(l)}? This can't be undone.`)) return;
      libraries = libraries.filter(x => x !== l); activeLibs = activeLibs.filter(x => x !== l.id); pinnedLibs = pinnedLibs.filter(x => x !== l.id); people.forEach(p => p.libs = p.libs.filter(x => x !== l.id)); openLib = null; saveActive(); savePinnedLibs(); saveLibs(); savePeople(); forgetVectors(l.files);
    }
    changed();
  };
  window.addEventListener("sl-model", renderLibs);
  $("lib-menu").parentElement.addEventListener("toggle", renderLibs);
  $("lib-menu").onclick = e => { const id = e.target.dataset.unlink; if (id) { const c = currentChat(); c.libs = c.libs.filter(x => x !== id); saveChats(); changed(); } if ("manage" in e.target.dataset) { e.target.closest("details").open = false; goTo("libraries"); } };
  document.addEventListener("click", e => document.querySelectorAll("details.pop[open]").forEach(d => { if (!e.composedPath().includes(d) || e.target.closest(".pop.menu > div > button")) d.open = false; }));
  document.addEventListener("keydown", e => { const d = e.key === "Escape" && e.target.closest?.("details.pop[open]"); if (d) { d.open = false; d.querySelector("summary").focus(); } });
  for (const [view, take] of [["characters", importFiles], ["libraries", addFiles]]) {
    const v = $("view-" + view);
    v.ondragover = e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); v.classList.add("over"); } };
    v.ondragleave = e => { if (!v.contains(e.relatedTarget)) v.classList.remove("over"); };
    v.ondrop = e => { e.preventDefault(); v.classList.remove("over"); if (e.dataTransfer.files.length) { e.stopPropagation(); take([...e.dataTransfer.files]); } };
  }

  // ---------- start ----------
  (async () => {
    memories = (await dbGet("memories", "sl_multitasker_memories")) || [];
    const old = await dbGet("characters", "studio_personas"); libraries = (await dbGet("libraries", "studio_libraries")) || [];
    if (Array.isArray(old) && old.length) {
      people = old.map(p => clean({ ...BUILTIN.find(x => x.id === p.id), ...p, name: p.id === "default" && p.name === "Default" ? "Assistant" : p.name }));
      if (!people.some(p => p.id === "default")) people.unshift(clean(BUILTIN[0]));
    }
    if (!localStorage.getItem("sl_multitasker_seeded")) { people.push(...STARTERS.filter(s => !people.some(p => p.id === s.id)).map(clean)); await savePeople(); localStorage.setItem("sl_multitasker_seeded", "1"); }
    changed();
    docsReady = Boolean((await helperJson("/docs/status"))?.ready);
    if (docsReady) { renderLibs(); indexFiles(); }
  })();
})();
