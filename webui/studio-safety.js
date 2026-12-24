// SL Multitasker: Model safety/alignment classifier (CENSORED vs ABLITERATED + subcategories) shared across all search sources.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerSafety = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const GROUPS = Object.freeze({
    censored: Object.freeze({
      id: "censored",
      emoji: "🍼",
      label: "CENSORED",
      color: "#94a3b8",
      tip: "Standard aligned / general-release models without explicit uncensor or abliteration markers.",
      subs: Object.freeze([
        { id: "instruct", label: "Instruct" },
        { id: "reasoning", label: "Reasoning" },
        { id: "coding", label: "Coding" },
        { id: "vision", label: "Vision" },
        { id: "moe", label: "MoE" },
      ]),
    }),
    abliterated: Object.freeze({
      id: "abliterated",
      emoji: "🔞",
      label: "ABLITERATED",
      color: "#fb7185",
      tip: "Models marked as abliterated, heretic, huihui, uncensored, dolphin, roleplay-tuned, or 18+/NSFW.",
      subs: Object.freeze([
        { id: "heretic", label: "Heretic / Huihui" },
        { id: "uncensored", label: "Uncensored / Dolphin" },
        { id: "roleplay", label: "Roleplay / Creative" },
        { id: "vision", label: "Vision" },
        { id: "moe", label: "MoE" },
      ]),
    }),
  });

  const SUB_LABELS = Object.freeze({
    instruct: "Instruct",
    reasoning: "Reasoning",
    coding: "Coding",
    heretic: "Heretic / Huihui",
    uncensored: "Uncensored / Dolphin",
    roleplay: "Roleplay / Creative",
    vision: "Vision",
    moe: "MoE",
  });

  const ABLIT_PATTERNS = [
    ["heretic", /\bheretic\b/i, "heretic"],
    ["heretic", /\bhuihui(?:-ai)?\b/i, "huihui"],
    ["heretic", /abliterat\w*/i, "abliterated"],
    ["heretic", /obliterat\w*/i, "obliterated"],
    ["heretic", /lorablat\w*/i, "lorablated"],
    ["heretic", /\bfailspy\b/i, "failspy"],
    ["heretic", /\bjosiefied\b/i, "josiefied"],
    ["heretic", /no[-_\s]?refusal|anti[-_\s]?refusal|refusal[-_\s]?remov/i, "refusal removed"],
    ["uncensored", /uncensor\w*/i, "uncensored"],
    ["uncensored", /unfilter\w*/i, "unfiltered"],
    ["uncensored", /derestrict\w*/i, "derestricted"],
    ["uncensored", /\bunalign\w*/i, "unaligned"],
    ["uncensored", /\bdolphin\b/i, "dolphin"],
    ["uncensored", /\blexi[-_\s]?(?:llama|mistral|gemma)/i, "lexi"],
    ["uncensored", /\bdavidau\b/i, "davidau"],
    ["uncensored", /\bdark[-_\s]?idol\b/i, "dark-idol"],
    ["uncensored", /\bnsfw\b/i, "nsfw"],
    ["uncensored", /\berotica?\b|\bsmut\b|\bhentai\b|\bporn\b|\blewd\b|\b18\+/i, "explicit/18+"],
  ];

  const ROLEPLAY_RE = /\broleplay\b|\brp\b|sillytavern|mythomax|midnight[-_\s]?miqu|mag[-_\s]?mell|cydonia|stheno|lumimaid|rocinante|creative[-_\s]?writing|storytell|erotic[-_\s]?rp|character[-_\s]?chat|novel/i;
  const REASONING_RE = /\breason(?:ing|er)?\b|\bthinking\b|\bthink\b|\bqwq\b|\br1\b|\bcot\b|distill|\bo1\b|\bo3\b/i;
  const CODING_RE = /\bcoder\b|\bcoding\b|\bcode\b|programming|devstral|codestral|starcoder|deepseek[-_\s]?coder|\bswe[-_\s]?/i;
  const VISION_RE = /\bvision\b|\bmultimodal\b|\bllava\b|\bpixtral\b|qwen\d*[-_\s.]?\d*vl|\bimage[-_\s]?text\b|visual/i;
  const MOE_RE = /\bmoe\b|mixture[-_\s]?of[-_\s]?experts|\bmixtral\b|\ba\d+b\b/i;
  const INSTRUCT_RE = /\binstruct\b|\bchat\b|\bassistant\b|\bit\b/i;

  function classifyModel(meta = {}) {
    const name = String(meta.name || meta.title || meta.id || "");
    const author = String(meta.author || "");
    const tags = Array.isArray(meta.tags) ? meta.tags.map(t => String(t || "")) : [];
    const desc = String(meta.description || "");
    const arch = String(meta.architecture || "");
    const pipe = String(meta.pipelineTag || meta.pipeline_tag || "");

    const hay = [name, author, tags.join(" "), desc, arch, pipe].filter(Boolean).join(" ");
    const reasons = [];
    const ablitSubs = new Set();

    if (meta.nsfw === true) {
      reasons.push("NSFW / 18+ flagged");
      ablitSubs.add("uncensored");
    }
    for (const [sub, re, label] of ABLIT_PATTERNS) {
      if (re.test(hay)) {
        if (!reasons.includes(label)) reasons.push(label);
        ablitSubs.add(sub);
      }
    }

    const isVision = VISION_RE.test(hay) || /image/.test(pipe.toLowerCase());
    const isMoe = MOE_RE.test(hay) || /moe/i.test(arch);

    if (reasons.length > 0) {
      if (ROLEPLAY_RE.test(hay)) ablitSubs.add("roleplay");
      if (isVision) ablitSubs.add("vision");
      if (isMoe) ablitSubs.add("moe");
      if (!ablitSubs.size) ablitSubs.add("uncensored");
      const g = GROUPS.abliterated;
      return {
        group: g.id,
        emoji: g.emoji,
        label: g.label,
        color: g.color,
        subs: g.subs.map(s => s.id).filter(id => ablitSubs.has(id)),
        reasons: reasons.slice(0, 4),
      };
    }

    const cenSubs = new Set();
    if (REASONING_RE.test(hay)) cenSubs.add("reasoning");
    if (CODING_RE.test(hay)) cenSubs.add("coding");
    if (isVision) cenSubs.add("vision");
    if (isMoe) cenSubs.add("moe");
    if (INSTRUCT_RE.test(hay) || !cenSubs.size) cenSubs.add("instruct");

    const g = GROUPS.censored;
    return {
      group: g.id,
      emoji: g.emoji,
      label: g.label,
      color: g.color,
      subs: g.subs.map(s => s.id).filter(id => cenSubs.has(id)),
      reasons: ["no uncensored/abliterated markers"],
    };
  }

  function createFilterState() {
    return { group: "", subs: new Set() };
  }

  function hasActiveSafetyFilter(st) {
    return Boolean(st && (st.group || (st.subs && st.subs.size)));
  }

  function clearSafetyFilter(st) {
    if (!st) return;
    st.group = "";
    st.subs?.clear?.();
  }

  function toggleSafetyGroup(st, groupId) {
    if (!st) return;
    if (st.group === groupId) {
      st.group = "";
      st.subs.clear();
    } else {
      st.group = groupId;
      st.subs.clear();
    }
  }

  function toggleSafetySub(st, subId) {
    if (!st || !st.group) return;
    if (st.subs.has(subId)) st.subs.delete(subId);
    else st.subs.add(subId);
  }

  function matchesSafetyFilter(cls, st) {
    if (!st || !st.group) return true;
    if (!cls || cls.group !== st.group) return false;
    if (!st.subs || !st.subs.size) return true;
    return cls.subs.some(id => st.subs.has(id));
  }

  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function safetyBadgeHTML(cls) {
    if (!cls) return "";
    const tip = `${cls.emoji} ${cls.label} — ${cls.reasons.join(", ")}`;
    return `<span class="tag plain safety-badge safety-${esc(cls.group)}" style="--c:${esc(cls.color)}" title="${esc(tip)}">${cls.emoji} ${esc(cls.label)}</span>`;
  }

  function safetySubsText(cls) {
    if (!cls || !Array.isArray(cls.subs) || !cls.subs.length) return "";
    return cls.subs.map(id => SUB_LABELS[id] || id).join(" · ");
  }

  function buildFilterBarHTML(classifications, st) {
    const list = Array.isArray(classifications) ? classifications : [];
    const counts = { censored: 0, abliterated: 0 };
    const subCounts = {};
    for (const c of list) {
      if (!c) continue;
      counts[c.group] = (counts[c.group] || 0) + 1;
      if (st?.group && c.group === st.group) {
        for (const s of c.subs) subCounts[s] = (subCounts[s] || 0) + 1;
      }
    }
    const row1 = ["censored", "abliterated"].map(id => {
      const g = GROUPS[id];
      const on = st?.group === id;
      return `<button type="button" class="chip safety-chip safety-chip-${id}" data-safety-group="${id}" aria-pressed="${on}" style="--c:${g.color}" title="${esc(g.tip)}">${g.emoji} ${g.label} <span class="safety-cnt">${counts[id] || 0}</span></button>`;
    }).join("");

    let row2 = "";
    if (st?.group && GROUPS[st.group]) {
      const g = GROUPS[st.group];
      const chips = g.subs.filter(s => (subCounts[s.id] || 0) > 0 || st.subs.has(s.id)).map(s => {
        const on = st.subs.has(s.id);
        return `<button type="button" class="chip safety-sub-chip" data-safety-sub="${s.id}" aria-pressed="${on}" style="--c:${g.color}">${esc(s.label)} <span class="safety-cnt">${subCounts[s.id] || 0}</span></button>`;
      }).join("");
      if (chips) {
        row2 = `<div class="safety-sub-row" role="group" aria-label="${esc(g.label)} subcategories">${chips}</div>`;
      }
    }
    return `<div class="safety-main-row" role="group" aria-label="Safety and alignment filter">${row1}</div>${row2}`;
  }

  return {
    GROUPS,
    SUB_LABELS,
    classifyModel,
    createFilterState,
    hasActiveSafetyFilter,
    clearSafetyFilter,
    toggleSafetyGroup,
    toggleSafetySub,
    matchesSafetyFilter,
    safetyBadgeHTML,
    safetySubsText,
    buildFilterBarHTML,
  };
});
