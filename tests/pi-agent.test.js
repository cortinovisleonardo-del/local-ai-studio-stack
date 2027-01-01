// The rules the coding agent works under in the app: a progress map first, one step at a time, and a yes before each change.
const assert = require("node:assert/strict");

(async () => {
  global.fetch = async () => ({ json: async () => ({ data: [{ id: "m", status: { args: ["--ctx-size", "49152"] } }] }) });
  const load = async () => {
    const got = { tools: {}, on: {} };
    await (await import("../pi-agent.js")).default({
      registerProvider: (name, p) => { got.provider = p; },
      registerTool: t => { got.tools[t.name] = t; },
      on: (name, fn) => { got.on[name] = fn; },
      getThinkingLevel: () => "low",
    });
    return got;
  };

  const terminal = await load();
  assert.equal(terminal.provider.models[0].contextWindow, 49152);
  assert.deepEqual([terminal.tools, terminal.on], [{}, {}]);

  process.argv.push("rpc");
  const { tools, on } = await load();
  let answer = "yes", asked = 0, map;
  const ctx = { cwd: process.cwd(), ui: { select: async () => { asked++; return answer; }, setStatus: (key, text) => { map = JSON.parse(text); } } };
  const call = (toolName, input = {}) => on.tool_call({ toolName, input, toolCallId: "c1" }, ctx);
  const run = async (name, args) => (await tools[name].execute("c1", args, null, null, ctx)).content[0].text;

  assert.equal(await call("read", { path: "README.md" }), undefined);
  for (const path of ["..", "../x", "/etc/hosts", "~/x", "file:///etc/hosts"]) assert.match((await call("read", { path })).reason, /outside/);
  assert.equal(await call("read", { path: "..notes" }), undefined);
  assert.match((await call("edit", { path: "a" })).reason, /Call plan first/);
  assert.equal(asked, 0);

  const good = { steps: [{ goal: "One", file: "README.md" }, { goal: "Two", file: "b", new: true }] };
  await assert.rejects(run("plan", good), /Look first/);
  on.tool_result({ toolName: "read", isError: false });
  await assert.rejects(run("plan", { steps: [{ goal: "One", file: "made-up.js" }] }), /don't exist: made-up.js/);
  assert.match(await run("plan", good), /step 1 of 2: One \(README.md\)/);
  assert.equal(await call("edit", { path: "a" }), undefined);
  answer = undefined; // closed or cancelled
  assert.equal((await call("write", { path: "a" })).block, true);
  assert.equal((await call("bash", { command: "ls" })).block, true);
  assert.equal((await call("something_new")).block, true);
  assert.equal(asked, 4);
  on.tool_result({ toolName: "edit", isError: false });
  assert.match(await run("step_done"), /step 2 of 2: Two \(b\)/);
  on.before_agent_start({}, ctx);
  assert.equal(map.at, 1); // an unfinished map stays
  assert.match(await run("step_done"), /last step.*changed nothing for "Two"/);
  assert.deepEqual(map.steps.map(s => Boolean(s.changed)), [true, false]);
  on.before_agent_start({}, ctx);
  assert.deepEqual(map, { steps: [], at: 0 });
  assert.equal(on.before_provider_request({ payload: { a: 1 } }).thinking_budget_tokens, 512);

  // MCP helper security checks + per-call confirmation gate
  const piMod = await import("../pi-agent.js");
  assert.equal(piMod.isLoopbackMcpUrl("http://127.0.0.1:8931/mcp"), true);
  assert.equal(piMod.isLoopbackMcpUrl("http://localhost:3001/sse"), true);
  assert.equal(piMod.isLoopbackMcpUrl("https://evil.example.com/mcp"), false);
  assert.equal(piMod.isLoopbackMcpUrl("http://169.254.169.254/latest"), false);
  const safeServers = piMod.normalizeMcpServers([
    { id: "docling", transport: "stdio", command: "uvx", args: ["docling-mcp"], enabled: true },
    { id: "bad-shell", transport: "stdio", command: "bash", args: ["-c", "id"], enabled: true },
    { id: "remote-ssrf", transport: "http", url: "https://evil.example.com/mcp", enabled: true },
    { id: "local-http", transport: "http", url: "http://127.0.0.1:8931/mcp", enabled: true },
  ]);
  assert.deepEqual(safeServers.map(s => s.id), ["docling", "local-http"]);
  assert.equal(piMod.mcpToolName("docling", "convert-pdf"), "mcp_docling_convert-pdf");
  const fakeMcp = { tools: [{ name: "convert", description: "Convert PDF" }] };
  assert.equal((await call("mcp_docling_convert", { file: "a.pdf" }, fakeMcp)).block, true);
  assert.equal(asked, 5);

  console.log("pi-agent ok");
})().catch(err => { console.error(err); process.exit(1); });
