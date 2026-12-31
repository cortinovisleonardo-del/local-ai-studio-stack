const assert = require("assert"), v = require("../webui/studio-voice.js");

// A reply is cut into pieces while it is written, and nothing is lost or said twice
const reply = "Sure! Pi is 3.14, roughly. Here is code:\n```js\nlet a = 1. ;\n```\nDone, **enjoy** it. 😀";
function pieces(text, step) {
  const out = []; let from = 0;
  for (let n = step; ; n += step) {
    const done = n >= text.length, now = text.slice(0, n);
    for (let p; (p = v.nextPart(now, from, done, !from)); from = p.end) out.push(p.text);
    if (done) return { out: out.map(v.speakable).filter(Boolean), from };
  }
}
const want = ["Sure! Pi is 3.14, roughly.", "Here is code:", "Done, enjoy it."];
for (const step of [1, 7, 1000]) {
  const { out, from } = pieces(reply, step);
  assert.strictEqual(out.join(" "), want.join(" "), "step " + step);
  assert.ok(reply.slice(from).trim() === "", "everything was taken");
}
assert.strictEqual(v.nextPart("This isn't finished", 0, false, true), null);
assert.strictEqual(v.nextPart("```js\nlet a", 0, false, true), null, "waits for the end of the code");
const long = "Well, in that old town by the wide river, which nobody";
assert.strictEqual(v.nextPart(long, 0, false, true).text, "Well, in that old town by the wide river,", "the first piece may end at a comma, to start sooner");
assert.strictEqual(v.nextPart(long, 0, false, false), null);
assert.strictEqual(v.speakable("- See [the docs](https://a.b/c) at https://x.y and `run`"), "See the docs at and run");

// Nodding along isn't an interruption, but real words are
for (const s of ["Yeah.", "Mm-hmm.", "Uh-huh, okay.", "Sì, certo.", ""]) assert.ok(v.isNod(s), s);
for (const s of ["Wait.", "No.", "Yeah but why?", "Aspetta"]) assert.ok(!v.isNod(s), s);
assert.ok(v.isHush("Stop.") && v.isHush("Basta!") && v.isHush("Stop, please.") && !v.isHush("Stop the timer at nine"));
assert.ok(v.isEcho("light scatters in the", "Blue light scatters in the air.") && !v.isEcho("what about red", "Blue light scatters in the air.") && !v.isEcho("", "Blue"));

// The model is told only what was heard
const text = "First one here. Second one follows.", played = [{ at: 0, until: 2, from: 0, end: 15 }, { at: 2, until: 4, from: 15, end: 35 }];
assert.strictEqual(v.heardUpTo(text, played, -1), "");
assert.strictEqual(v.heardUpTo(text, played, 9), text);
assert.strictEqual(v.heardUpTo(text, played, 3), "First one here. Second");
const old = [{ role: "user", content: "a" }, { role: "assistant", content: text, heard: "First one", note: "x" }], sent = v.history(old);
assert.ok(sent[0] === old[0] && sent[1].content.startsWith("First one…") && !sent[1].content.includes("Second") && old[1].content === text);
assert.ok(v.brief([{ role: "system", content: "A" }])[0].content.startsWith("A\n\n") && v.brief([{ role: "user", content: "A" }])[0].role === "system");
console.log("voice ok");
