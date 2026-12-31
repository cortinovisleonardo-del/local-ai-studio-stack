// node tests/characters.test.js
const assert = require("node:assert"), { clean, fromCard, cardFromPNG, trim, retrieve, retrieveDeduped, formatFileRef, parseFileRefs, resolveLibraryRefs, fill, estimateTokens, updateCalibration, safetyBias, compactFiller, hashText, isExcludedTurn, filterHistory, summarizeExtractive, truncateMiddle, fitTextToTokens, parseContextError, detectRepetitionLoop, chunkKey, passages, lookupText, memoryOwner, pickMemories, readLearned, createTokenChunkCache, buildSlotMeta, thinkCapFor, applyThinkingMode, isRoleplayCategory, cleanExampleMessages, formatExampleMessages, buildLoreLibrary, computeCharacterTokens, resolveUserLook } = require("../webui/studio-extensions.js");

// a character card hidden in a PNG, with non-English text
const card = { spec: "chara_card_v2", data: { name: "Åsa", description: "{{char}} è una pilota.", personality: "calm", scenario: "", first_mes: "Ciao {{user}} ☕", mes_example: "", system_prompt: "", creator_notes: "<b>A pilot</b>\nmore", alternate_greetings: ["Hey"] } };
const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, "latin1"); data.copy(b, 8); return b; };
const png = (...parts) => { const b = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ...parts, chunk("IEND", Buffer.alloc(0))]); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const p = fromCard(cardFromPNG(png(chunk("tEXt", Buffer.from("chara\0" + Buffer.from(JSON.stringify(card)).toString("base64"), "latin1")))));
assert.equal(p.name, "Åsa"); assert.equal(p.tagline, "A pilot"); assert.equal(p.greeting, "Ciao {{user}} ☕"); assert.deepEqual(p.altGreetings, ["Hey"]);
assert.ok(p.prompt.includes("è una pilota") && p.prompt.includes("Personality: calm") && !p.prompt.includes("Scenario"));
assert.throws(() => cardFromPNG(png()), /no character/); assert.throws(() => cardFromPNG(new ArrayBuffer(4)), /not a PNG/); assert.throws(() => fromCard({ name: "x" }), /not a character card/);

// imported values are limited to safe types and ranges
const bad = clean({ id: 5, name: " ", avatar: 'https://x/"onerror=1', hue: "red", temp: 99, max: -1, starters: ["a", 3, ""], libs: "x" });
assert.equal(bad.name, "Unnamed"); assert.equal(bad.avatar, ""); assert.ok(bad.hue >= 0 && bad.hue <= 360); assert.deepEqual([bad.temp, bad.max, bad.starters, bad.libs], [2, 64, ["a"], []]);
assert.equal(clean({ name: "x", temp: 0 }).temp, 0);
assert.equal(fill("{{CHAR}} meets {{user}}", "A$&", ""), "A$& meets the user");

// long chats: the newest message always stays, and the first one kept is from the user
const m = (role, n) => ({ role, content: "x".repeat(n) }), chat = [m("user", 50), m("assistant", 50), m("user", 50), m("assistant", 50), m("user", 10)];
assert.equal(trim(chat, 1000).length, 5); assert.deepEqual(trim(chat, 65).map(x => x.role), ["user"]); assert.equal(trim(chat, 115).length, 3); assert.equal(trim([m("user", 500)], 10).length, 1);

// libraries: best match first, and one huge paragraph no longer hides everything
const libs = [{ name: "L", files: [{ name: "big.txt", text: "filler ".repeat(3000) + " zebra" }, { name: "b.txt", text: "The zebra eats grass.\n\n" + "other words ".repeat(200) }, { name: "i.png", isImage: true }] }];
const found = retrieve(libs, "what does the zebra eat?"); assert.ok(found.includes("L/b.txt") && found.includes("zebra") && found.length <= 6000);
assert.equal(retrieve(libs, "unrelated question"), "");
const capped = retrieve(libs, "zebra", 400); assert.ok(capped.length > 0 && capped.length <= 405 && capped.includes("zebra"));

// deduplicated retrieval skips repeated paragraphs within and across turns
const dupLibs = [{ name: "D", files: [{ name: "a.txt", text: "The cobalt engine runs at 900 RPM.\n\nSecond unique fact about turbines." }, { name: "b.txt", text: "The cobalt engine runs at 900 RPM." }] }];
dupLibs[0].files.push({ name: "c.txt", text: dupLibs[0].files[1].text });
const dd = retrieveDeduped(dupLibs, "cobalt engine turbines");
assert.equal(dd.dedupedCount, 1); assert.ok(dd.savedChars > 0);
const ddSeen = retrieveDeduped([{ name: "D", files: [dupLibs[0].files[1]] }], "cobalt engine", Infinity, new Set([hashText("The cobalt engine runs at 900 RPM.")]));
assert.ok(!ddSeen.text.includes("900 RPM") && ddSeen.dedupedCount >= 1);

// passages: exact slices of the file, with the page of a PDF, cut between sentences
const pdf = { name: "lease.pdf", text: "Intro. " + "Rent is due monthly. ".repeat(90) + "\fPets are welcome." }, cuts = passages(pdf);
assert.deepEqual([...new Set(cuts.map(c => c.page))], [1, 2]); assert.ok(cuts.every(c => pdf.text.slice(c.start, c.end).trim() === c.raw && c.raw.length <= 1200));
assert.ok(cuts[0].raw.endsWith("."));
assert.equal(cuts.map(c => c.raw).join(" ").replace(/\s+/g, " "), pdf.text.replace(/\s+/g, " "));

// search by meaning finds what shares no word, common words alone find nothing, and a file added to the chat is read whole if it fits
const long = "The house has a garden and the tenant pays for the water. ".repeat(40), lease = [{ id: "l1", name: "Home", files: [{ name: "lease.pdf", text: long + "\f" + long + "\fEither party may terminate with notice." }] }];
const last = passages(lease[0].files[0]).length - 1, near = (f, i) => i === last ? 0.4 : 0.1;
assert.equal(retrieveDeduped(lease, "posso disdire?").text, "");
const meant = retrieveDeduped(lease, "posso disdire?", Infinity, null, { meaning: near });
assert.deepEqual(meant.hits.map(h => [h.lib, h.file, h.page]), [["l1", "lease.pdf", 3]]); assert.ok(meant.text.startsWith("[1] Home/lease.pdf, page 3\n"));
assert.equal(retrieveDeduped(lease, "what is the weather today and tomorrow", Infinity, null, { meaning: () => 0.1 }).text, "");
const whole = retrieveDeduped(lease, "summarize", Infinity, null, { whole: ["l1"], top: 3 }); assert.deepEqual(new Set(whole.hits.map(h => h.page)), new Set([1, 3])); // page 2 repeats page 1
const partly = retrieveDeduped(lease, "terminate", 1800, null, { whole: ["l1"], top: 3 }); assert.deepEqual(partly.hits.map(h => h.page), [1, 3]);
assert.equal(lookupText([{ role: "user", content: "How high is the rent for this flat, all included?" }, { role: "assistant", content: "850" }, { role: "user", content: "and heating?" }]), "How high is the rent for this flat, all included?\nand heating?");

// memory: story characters keep their own, answers are checked, and the ones that fit the question come first
assert.equal(memoryOwner({ id: "p1", category: "Roleplay" }), "p1"); assert.equal(memoryOwner({ id: "p2", category: "Writing" }), "");
const mems = [{ id: "a", text: "The user is allergic to peanuts.", at: 1 }, { id: "b", text: "The user lives in Rome.", at: 2 }];
assert.deepEqual(readLearned('```{"remember":["The user lives in Oslo."," the user LIVES in rome ", 5],"forget":[2,2,9,"x"]}```', mems), { add: ["The user lives in Oslo."], forget: [mems[1]] });
assert.deepEqual(readLearned("sorry", mems), { add: [], forget: [] });
assert.deepEqual(pickMemories(mems, "a snack with peanuts", 40).map(m => m.id), ["a"]); assert.deepEqual(pickMemories(mems, "hello", 40).map(m => m.id), ["b"]); assert.equal(pickMemories(mems, "", 999).length, 2);

// context budgeting helpers
assert.deepEqual(parseContextError("request (9078 tokens) exceeds the available context size (8192 tokens), try increasing it"), { requestedTokens: 9078, contextSize: 8192 });
assert.deepEqual(parseContextError("This model's maximum context length is 4096 tokens. However, your messages resulted in 5120 tokens."), { requestedTokens: 5120, contextSize: 4096 });
assert.equal(parseContextError("HTTP 500 Internal Server Error"), null);
assert.ok(estimateTokens("hello world") < estimateTokens("1234567890!") && estimateTokens("1234567890!") < estimateTokens("你好世界àèéìòù"));
const mid = truncateMiddle("HEAD_" + "x".repeat(500) + "_TAIL", 180);
assert.ok(mid.startsWith("HEAD_") && mid.endsWith("_TAIL") && mid.length <= 180);
const fitted = fitTextToTokens("word ".repeat(2000), 300);
assert.ok(estimateTokens(fitted) <= 300);

// adaptive EMA calibration converges safely and ignores tiny/corrupt samples
assert.ok(safetyBias(0) > safetyBias(3) && safetyBias(3) > safetyBias(6));
let cal = updateCalibration(null, 1000, 800, 3600);
assert.equal(cal.samples, 1); assert.equal(cal.scale, 0.8);
cal = updateCalibration(cal, 1000, 800, 3600);
assert.equal(cal.samples, 2); assert.equal(cal.scale, 0.8); assert.equal(cal.lastErrorPct, 0);
assert.deepEqual(updateCalibration(cal, 5, 5, 20), cal);
assert.ok(updateCalibration(cal, 1000, 99999, 4000).scale <= 2.2);

// filler compaction collapses noise while preserving fenced code blocks
const messy = "Intro   \n\n\n\n============\n\nLine      text\n\n```py\ndef f():\n    return 1\n```\n\n\nOutro";
const cleanOut = compactFiller(messy);
assert.ok(!cleanOut.includes("\n\n\n") && cleanOut.includes("---") && cleanOut.includes("    return 1") && !cleanOut.includes("Line      text"));

// stopped/errored turns are excluded by default
const mixed = [
  { role: "assistant", greeting: true, content: "Hi!" },
  { role: "user", content: "First question" },
  { role: "assistant", content: "Partial reply", stopped: true, note: "Stopped." },
  { role: "assistant", content: "Old stopped", note: "Stopped." },
  { role: "assistant", content: "Broken", note: "Error: timeout" },
  { role: "assistant", content: "Real answer" }
];
assert.equal(isExcludedTurn(mixed[2]), true);
assert.equal(isExcludedTurn(mixed[5]), false);
const filt = filterHistory(mixed);
assert.equal(filt.skippedStopped, 3);
assert.deepEqual(filt.kept.map(x => x.content), ["First question", "Real answer"]);

// extractive rolling summary condenses evicted turns within maxChars
const sum = summarizeExtractive([
  { role: "user", content: "My name is Marco and I am building a stealth drone." },
  { role: "assistant", content: "Got it, Marco. We will prioritize low acoustic signature and carbon frames." }
], "", 240);
assert.ok(sum.includes("Marco") && sum.includes("stealth drone") && sum.length <= 240);

// repetition loop detector catches cyclic adjective/sentence/stutter loops without false positives
const cycle = "heavy, plush, soft, massive, voluptuous, pendulous, heaving, lush, bountiful, swollen, taut, perky, drooping, ";
const looped = "Intro reasoning text: " + cycle.repeat(5) + "heavy, plush, soft";
const hit = detectRepetitionLoop(looped);
assert.ok(hit && hit.repeated && hit.count >= 3 && hit.cutAt < looped.length);
assert.ok(looped.slice(0, hit.cutAt).includes("heavy, plush") && looped.slice(0, hit.cutAt).length < looped.length / 2);

const stutter = detectRepetitionLoop("She looked very very very very very very very very ");
assert.ok(stutter && stutter.repeated && stutter.count >= 6);

assert.equal(detectRepetitionLoop("This is a normal, well-written reply with varied words and structure."), null);
assert.equal(detectRepetitionLoop("=".repeat(120) + "\n" + "-".repeat(120)), null);
assert.equal(detectRepetitionLoop("```js\nconst a = 1;\nconst a = 1;\nconst a = 1;\n```"), null);

// chunk-hashed exact /tokenize cache: collision-free, per-model isolated, LRU bounded, serializable
assert.notEqual(chunkKey("modelA", "A".repeat(200) + "X"), chunkKey("modelA", "A".repeat(200) + "Y"));
assert.notEqual(chunkKey("modelA", "same text"), chunkKey("modelB", "same text"));
const cache = createTokenChunkCache(3);
cache.set("modelA", "alpha", 11);
cache.set("modelA", "beta", 22);
cache.set("modelB", "alpha", 99);
assert.equal(cache.get("modelA", "alpha"), 11);
assert.equal(cache.get("modelB", "alpha"), 99);
assert.equal(cache.get("modelA", "missing"), null);
assert.equal(cache.get("modelA", ""), 0);

const insp = cache.inspectChunks("modelA", ["alpha", "gamma", "beta", "gamma"]);
assert.equal(insp.hits, 2);
assert.equal(insp.total, 4);
assert.equal(insp.knownTokens, 33);
assert.equal(insp.exact, false);
assert.equal(insp.pct, 50);
assert.equal(insp.misses.length, 1);
assert.equal(insp.misses[0].text, "gamma");

// adding a 4th entry evicts the least-recently-used key (modelB/alpha since modelA alpha & beta were just touched)
cache.set("modelA", "delta", 44);
assert.equal(cache.size(), 3);
assert.equal(cache.get("modelB", "alpha"), null);
assert.equal(cache.get("modelA", "alpha"), 11);
assert.equal(cache.get("modelA", "delta"), 44);

const restored = createTokenChunkCache(3);
restored.loadJSON(cache.exportJSON());
assert.equal(restored.get("modelA", "beta"), 22);
assert.equal(restored.inspectChunks("modelA", ["alpha", "beta", "delta"]).exact, true);
restored.clear("modelA");
assert.equal(restored.size(), 0);

const meta = buildSlotMeta("qwen-9b", "chat-1", "You are helpful.");
assert.equal(meta.model, "qwen-9b");
assert.equal(meta.chat, "chat-1");
assert.ok(meta.promptHash.length > 0 && !meta.promptHash.startsWith("default::") && meta.promptHash.length <= 64);
assert.equal(buildSlotMeta("qwen-9b", "chat-1", "").promptHash, "");

// @ and / library file references: quoted names, library-wide refs, stem matching, ignoring emails/URLs
assert.equal(formatFileRef("@", "Lore", "rules.md"), "@rules.md");
assert.equal(formatFileRef("@", "Lore", "my rules.md"), '@"my rules.md"');
assert.equal(formatFileRef("/", "World Lore", "map.txt"), '/"World Lore/map.txt"');
assert.equal(formatFileRef("/", "Lore", ""), "/Lore");
const parsedRefs = parseFileRefs('Check @rules.md, @"my rules.md", /Lore/map.txt, and /"Lore/extra notes.txt"! Ignore me@example.com, https://example.com/a/b, and foo/bar.');
assert.deepEqual(parsedRefs.map(r => [r.trigger, r.query]), [
  ["@", "rules.md"],
  ["@", "my rules.md"],
  ["/", "Lore/map.txt"],
  ["/", "Lore/extra notes.txt"]
]);
const refLibs = [
  { name: "Lore", files: [
    { name: "rules.md", text: "Rule 1: stay concise." },
    { name: "my rules.md", text: "Extra style notes." },
    { name: "map.txt", text: "Harbour is north." },
    { name: "pic.png", isImage: true, text: "" }
  ]},
  { name: "Notes", files: [{ name: "bio.txt", text: "Born in 2042." }] }
];
const resolved1 = resolveLibraryRefs(refLibs, ['Follow @rules and /Lore/map.txt']);
assert.deepEqual(resolved1.pinned.map(x => `${x.libName}/${x.fileName}`), ["Lore/rules.md", "Lore/map.txt"]);
const resolved2 = resolveLibraryRefs(refLibs, ['/Notes and @"my rules.md" and @missing.txt']);
assert.deepEqual(resolved2.pinned.map(x => `${x.libName}/${x.fileName}`), ["Notes/bio.txt", "Lore/my rules.md"]);
assert.equal(resolved2.unmatched.length, 1);
assert.equal(resolved2.unmatched[0].query, "missing.txt");

// thinking mode controls: soft caps, payload flags, hidden hints, non-mutation, /no_think dedup, multimodal support
assert.equal(thinkCapFor("off"), 120);
assert.equal(thinkCapFor("compact"), 600);
assert.equal(thinkCapFor("full"), Infinity);
assert.equal(thinkCapFor("unknown"), 600);

const origMsgs = [
  { role: "system", content: "You are concise." },
  { role: "user", content: "Explain gravity." }
];
const offRes = applyThinkingMode(origMsgs, "off");
assert.equal(offRes.mode, "off");
assert.equal(offRes.softCap, 120);
assert.deepEqual(offRes.extraBody.chat_template_kwargs, { enable_thinking: false });
assert.equal(offRes.extraBody.reasoning_budget, 0);
assert.equal(offRes.messages.length, 2); // appended to existing system message
assert.ok(offRes.messages[0].content.includes("/no_think") && offRes.messages[0].content.includes("You are concise."));
assert.ok(offRes.messages[1].content.endsWith("/no_think"));
// original messages remain untouched
assert.equal(origMsgs[0].content, "You are concise.");
assert.equal(origMsgs[1].content, "Explain gravity.");

// dedupes /no_think and handles multimodal user content without mutating input parts
const mmOrig = [{ role: "user", content: [{ type: "text", text: "Describe this /no_think" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }];
const mmOff = applyThinkingMode(mmOrig, "off", { thinkKwargsOk: false, reasoningBudgetOk: false });
assert.equal(mmOff.messages[0].role, "system");
assert.deepEqual(mmOff.extraBody, {});
assert.equal(mmOff.messages[1].content[0].text, "Describe this /no_think"); // no duplicate /no_think

const mmOrig2 = [{ role: "user", content: [{ type: "text", text: "Describe this" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }];
const mmOff2 = applyThinkingMode(mmOrig2, "off");
assert.ok(mmOff2.messages[1].content[0].text.endsWith("/no_think"));
assert.equal(mmOrig2[0].content[0].text, "Describe this");

const compactRes = applyThinkingMode(origMsgs, "compact");
assert.equal(compactRes.mode, "compact");
assert.equal(compactRes.softCap, 600);
assert.deepEqual(compactRes.extraBody.chat_template_kwargs, { enable_thinking: true, reasoning_budget: 512 });
assert.equal(compactRes.extraBody.reasoning_budget, 512);
assert.ok(compactRes.messages[0].content.includes("brief"));
assert.equal(compactRes.messages[1].content, "Explain gravity.");

const fullRes = applyThinkingMode(origMsgs, "full");
assert.equal(fullRes.mode, "full");
assert.equal(fullRes.softCap, Infinity);
assert.deepEqual(fullRes.extraBody, {});
assert.deepEqual(fullRes.messages, origMsgs);

// roleplay helpers: category detection, lore & exampleMessages sanitization, virtual lore matching, token summary
assert.equal(isRoleplayCategory("Roleplay"), true);
assert.equal(isRoleplayCategory("  roleplay "), true);
assert.equal(isRoleplayCategory("Companions"), false);

const rpChar = clean({
  name: "Lyra",
  category: "Roleplay",
  tagline: "Starship archivist with a locked memory vault",
  prompt: "You are {{char}}, calm and observant.",
  lore: "The Obsidian Spire orbits a dying violet star.\n\nLyra secretly forged the navigation charter in 2194.",
  greeting: "*She adjusts her spectacles.*",
  altGreetings: ["*Rain taps the viewport.*", "   "],
  exampleMessages: [
    { role: "user", text: "Who is {{char}}?" },
    { role: "weird", text: "I keep what others forget, {{user}}." },
    { role: "char", text: "   " }
  ]
});
assert.equal(rpChar.altGreetings.length, 1);
assert.deepEqual(rpChar.exampleMessages, [
  { role: "user", text: "Who is {{char}}?" },
  { role: "char", text: "I keep what others forget, {{user}}." }
]);
const exText = formatExampleMessages(rpChar.exampleMessages, "Lyra", "Alex");
assert.ok(exText.includes("Alex: Who is Lyra?") && exText.includes("Lyra: I keep what others forget, Alex."));

const loreLib = buildLoreLibrary({
  ...rpChar,
  lore: "The Obsidian Spire orbits a dying violet star and houses forgotten astrolabes.\n\n" +
    "Harbour customs require every courier to stamp their manifesto in brass ink. ".repeat(15) + "Lyra secretly forged the navigation charter in 2194."
}, "Lyra", "Alex");
assert.ok(loreLib && loreLib.name === "Lyra Lore");
const loreHit = retrieve([loreLib], "tell me about the Obsidian Spire", 260);
assert.ok(loreHit.includes("Lyra Lore/lore.md") && loreHit.includes("Obsidian Spire") && !loreHit.includes("2194"));
assert.equal(buildLoreLibrary({ name: "Empty", lore: "   " }, "Empty", "Alex"), null);

const tokStats = computeCharacterTokens(rpChar);
assert.ok(tokStats.perField.instructions > 0 && tokStats.perField.lore > 0);
assert.equal(tokStats.permanent, tokStats.perField.name + tokStats.perField.instructions + tokStats.perField.exampleMessages.reduce((a, b) => a + b, 0));
assert.equal(tokStats.nonPermanent, tokStats.perField.lore + tokStats.perField.greeting + tokStats.perField.altGreetings.reduce((a, b) => a + b, 0));
assert.equal(tokStats.total, tokStats.permanent + tokStats.nonPermanent);

// per-character roleplay user look overrides apply strictly to Roleplay characters
const globalMe = { name: "Leo", about: "Software engineer" };
assert.deepEqual(
  resolveUserLook({ category: "Assistants" }, globalMe, { name: "Sir Leo", about: "Silver armor" }),
  { name: "Leo", about: "Software engineer", custom: false, hasName: false, hasAbout: false }
);
assert.deepEqual(
  resolveUserLook({ category: "Roleplay" }, globalMe, { name: "  ", about: "Silver hair, dark cloak" }),
  { name: "Leo", about: "Silver hair, dark cloak", custom: true, hasName: false, hasAbout: true }
);
assert.deepEqual(
  resolveUserLook({ category: "roleplay" }, globalMe, { name: "Kael", about: "Cybernetic arm" }),
  { name: "Kael", about: "Cybernetic arm", custom: true, hasName: true, hasAbout: true }
);
assert.deepEqual(
  resolveUserLook({ category: "Roleplay" }, globalMe, { name: "", about: "   " }),
  { name: "Leo", about: "Software engineer", custom: false, hasName: false, hasAbout: false }
);

console.log("character tests ok");
