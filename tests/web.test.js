const assert = require("assert"), web = require("../webui/studio-web.js");
const call = (name, args, id = "") => ({ id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } });

(async () => {
  // Tool calls arrive in pieces
  const calls = [];
  web.addCalls(calls, [{ index: 0, id: "a", function: { name: "web_search", arguments: '{"que' } }]);
  web.addCalls(calls, [{ index: 0, function: { arguments: 'ry":"x"}' } }, { index: 1, id: "b", function: { name: "open_page", arguments: "{}" } }]);
  assert.deepStrictEqual(calls.map(c => [c.id, c.function.name, c.function.arguments]), [["a", "web_search", '{"query":"x"}'], ["b", "open_page", "{}"]]);

  const asked = [];
  const post = async (path, body) => {
    asked.push([path, body.query || body.url]);
    if (body.query === "fails") throw new Error("blocked");
    return path === "/web/search" ? { results: [{ title: "One <b>", url: "https://one.example/a", text: "first" }] } : { text: "x".repeat(50000) };
  };
  const m = {}, history = [{ role: "user", content: "See https://mine.example/page." }, { role: "assistant", content: "https://notknown.example" }];
  const s = web.start(history, m, { post, today: "today" });
  s.setRoom(4000);
  assert.ok(s.body().tools.length === 2 && !s.body().tool_choice);
  const last = () => s.messages.at(-1).content;
  const run = (...c) => s.answer(c, "", "", undefined, () => {});

  // Only addresses from the results or from the user are opened, so a page can't send the chat away in a link
  await run(call("open_page", { url: "https://one.example/a" }));
  assert.match(last(), /^Error: only addresses/);
  await run(call("web_search", { query: "one" }), call("open_page", { url: "https://notknown.example" }), call("open_page", { url: "http://127.0.0.1:8080/" }));
  assert.ok(s.messages.at(-3).content.includes("https://one.example/a") && /only addresses/.test(s.messages.at(-2).content) && /only addresses/.test(last()));
  await run(call("open_page", { url: "https://mine.example/page" }));
  assert.deepStrictEqual(asked, [["/web/search", "one"], ["/web/read", "https://mine.example/page"]]);

  // Results never take more than their part of the context, and then the model has to answer
  const total = s.messages.filter(x => x.role === "tool").reduce((n, x) => n + x.content.length, 0);
  assert.ok(total < 4000 * 0.65 * 3 && last().endsWith("[cut to fit]"));
  assert.strictEqual(s.body().tool_choice, "none");
  const ids = s.messages.flatMap(x => x.tool_calls?.map(c => c.id) || []);
  assert.ok(ids.every(Boolean) && new Set(ids).size === ids.length, "every call has its own id");

  // Failures reach the model and the person, and bad arguments don't break the next request
  const m2 = {}, s2 = web.start([], m2, { post });
  s2.setRoom(8000);
  const bad = call("web_search", '{"query":');
  await s2.answer([bad, call("web_search", { query: "fails" }), call("nope", {})], "", "", undefined, () => {});
  assert.deepStrictEqual(s2.messages.slice(1).map(x => x.content.slice(0, 14)), ["Error: the arg", "Error: blocked", "Error: there i"]);
  assert.strictEqual(bad.function.arguments, "{}");
  assert.match(web.html(m2).steps, /Searched for “fails”: blocked/);
  for (let i = 1; i < web.MAX_ROUNDS; i++) await s2.answer([call("nope", {})], "", "", undefined, () => {});
  assert.strictEqual(s2.body().tool_choice, "none", "it can't search forever");

  // Stop reaches the search
  const stop = Object.assign(new Error("stop"), { name: "AbortError" });
  const s3 = web.start([], {}, { post: async () => { throw stop; } });
  s3.setRoom(8000);
  await assert.rejects(s3.answer([call("web_search", { query: "x" })], "", "", undefined, () => {}), stop);

  // Page titles and links can't add HTML
  const shown = web.html({ web: { steps: [], sources: [{ title: "<img>", url: 'https://a.example/"x' }, { title: "bad", url: "javascript:alert(1)" }] } }).sources;
  assert.ok(!shown.includes("<img>") && !shown.includes('/"x') && !shown.includes("javascript:"));
  assert.deepStrictEqual(web.html({}), { steps: "", sources: "" });
  console.log("web ok");
})().catch(e => { console.error(e); process.exit(1); });
