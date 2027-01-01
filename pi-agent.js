// Tells the coding agent Pi about the models in SL Multitasker. The coding chat and `code-llm -agent` load it, so Pi's own settings stay as they are.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";

const BLOCKED_CMDS = new Set(["cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe", "bash", "bash.exe", "sh", "wscript", "wscript.exe", "cscript", "cscript.exe", "mshta", "mshta.exe"]);

export function isLoopbackMcpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ""));
    if (u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function normalizeMcpServers(rawJson) {
  let list = [];
  if (typeof rawJson === "string") {
    try { list = JSON.parse(rawJson || "[]"); } catch { return []; }
  } else if (Array.isArray(rawJson)) {
    list = rawJson;
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || item.enabled === false) continue;
    const id = String(item.id || "").trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(id)) continue;
    const transport = item.transport === "http" ? "http" : "stdio";
    if (transport === "http") {
      if (!isLoopbackMcpUrl(item.url)) continue;
      out.push({ id, name: String(item.name || id).slice(0, 80), transport: "http", url: String(item.url) });
    } else {
      const cmd = String(item.command || "").trim();
      const base = cmd.split(/[\\/]/).pop()?.toLowerCase() || "";
      if (!cmd || /[;&|`$><\r\n\0]/.test(cmd) || BLOCKED_CMDS.has(base)) continue;
      const args = Array.isArray(item.args)
        ? item.args.map(a => String(a ?? "")).filter(a => a && !/[\r\n\0]/.test(a)).slice(0, 24)
        : [];
      out.push({ id, name: String(item.name || id).slice(0, 80), transport: "stdio", command: cmd, args });
    }
  }
  return out;
}

export const mcpToolName = (serverId, toolName) =>
  `mcp_${String(serverId || "").replace(/[^a-zA-Z0-9_-]/g, "_")}_${String(toolName || "").replace(/[^a-zA-Z0-9_-]/g, "_")}`;

function createStdioClient(srv) {
  let proc = null, buf = "", nextId = 1, ready = null;
  const pending = new Map();
  const stop = err => {
    const reason = err instanceof Error ? err : new Error("MCP server closed.");
    for (const [, p] of pending) p.reject(reason);
    pending.clear();
    try { proc?.kill(); } catch {}
    proc = null; ready = null;
  };
  const sendLine = obj => {
    if (!proc || proc.killed || !proc.stdin.writable) throw new Error(`MCP server ${srv.id} is not running.`);
    proc.stdin.write(JSON.stringify(obj) + "\n");
  };
  const request = (method, params = {}, timeoutMs = 20000) => new Promise((res, rej) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); rej(new Error(`MCP ${srv.id} timed out (${method}).`)); }, timeoutMs);
    pending.set(id, {
      resolve: v => { clearTimeout(timer); res(v); },
      reject: e => { clearTimeout(timer); rej(e); },
    });
    try { sendLine({ jsonrpc: "2.0", id, method, params }); }
    catch (err) { clearTimeout(timer); pending.delete(id); rej(err); }
  });
  const ensure = async () => {
    if (ready) return ready;
    ready = (async () => {
      proc = spawn(srv.command, srv.args || [], { shell: false, stdio: ["pipe", "pipe", "pipe"] });
      proc.on("error", err => stop(err));
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", chunk => {
        buf += chunk;
        for (let nl; (nl = buf.indexOf("\n")) >= 0;) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.id != null && pending.has(msg.id)) {
              const p = pending.get(msg.id);
              pending.delete(msg.id);
              if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
              else p.resolve(msg.result);
            }
          } catch {}
        }
      });
      proc.on("exit", () => stop());
      await request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "sl-multitasker-pi", version: "1.0.0" },
      }, 15000);
      sendLine({ jsonrpc: "2.0", method: "notifications/initialized" });
    })();
    return ready;
  };
  return {
    async listTools() { await ensure(); return (await request("tools/list", {}, 15000))?.tools || []; },
    async callTool(name, args) { await ensure(); return await request("tools/call", { name, arguments: args || {} }, 45000); },
    stop,
  };
}

function createHttpClient(srv) {
  let nextId = 1, initialized = false;
  const post = async (method, params = {}) => {
    if (!isLoopbackMcpUrl(srv.url)) throw new Error("Blocked non-loopback MCP HTTP URL.");
    const r = await fetch(srv.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    });
    const d = await r.json();
    if (d?.error) throw new Error(d.error.message || "MCP HTTP error");
    return d?.result;
  };
  const ensure = async () => {
    if (initialized) return;
    await post("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "sl-multitasker-pi", version: "1.0.0" } });
    initialized = true;
  };
  return {
    async listTools() { await ensure(); return (await post("tools/list", {}))?.tools || []; },
    async callTool(name, args) { await ensure(); return await post("tools/call", { name, arguments: args || {} }); },
    stop() {},
  };
}

export default async function (pi) {
  const { data } = await (await fetch("http://127.0.0.1:8080/v1/models")).json();
  pi.registerProvider("sl-multitasker", {
    baseUrl: "http://127.0.0.1:8080/v1",
    apiKey: "local",
    api: "openai-completions",
    models: data.map(({ id, status }) => {
      const args = status?.args || [];
      const contextWindow = Number(args[args.indexOf("--ctx-size") + 1]) || 8192;
      return {
        id, name: id, reasoning: true, input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow, maxTokens: Math.min(contextWindow, 8192), // a small model that starts repeating itself has to stop
        compat: { thinkingFormat: "qwen-chat-template" },
      };
    }),
  });

  // The rest is for the coding chat in the app, which runs Pi in its "rpc" mode.
  if (!process.argv.includes("rpc")) return;

  // The progress map: the agent lists its steps once, then does them one file at a time.
  let steps = [], at = 0, looked = false;
  const show = ctx => ctx.ui.setStatus("map", JSON.stringify({ steps, at }));
  const next = () => at < steps.length
    ? `Now do step ${at + 1} of ${steps.length}: ${steps[at].goal} (${steps[at].file}). Only work on this step. Call step_done when it is finished.`
    : `That was the last step. Tell the user in one or two plain sentences what you changed.${steps.filter(s => !s.changed).map(s => ` You changed nothing for "${s.goal}", so say that too.`).join("")}`;
  const say = text => ({ content: [{ type: "text", text }], details: {} });
  pi.registerTool({
    name: "plan", label: "Progress map",
    promptSnippet: "Show the user which files you will change, before you change them",
    promptGuidelines: [
      "The user's project is the cwd. When they want something changed, look for it there yourself with grep, find and read before you ask them anything. Use paths relative to the cwd.",
      "Then call plan, and work through its steps one file at a time. Call step_done after each step.",
    ],
    description: "Shows the user your progress map. Call it before you change anything, once you have found the files you need with grep, find and read. One step per file, in the order you will work.",
    parameters: {
      type: "object", required: ["steps"],
      properties: { steps: { type: "array", minItems: 1, items: { type: "object", required: ["goal", "file"], properties: {
        goal: { type: "string", description: "What you will change, in a few plain words" },
        file: { type: "string", description: "Path of the file, from the project folder" },
        new: { type: "boolean", description: "true if the file doesn't exist yet" },
      } } } },
    },
    // Small models like to plan with files they made up, so the map only takes real ones.
    async execute(id, args, signal, onUpdate, ctx) {
      if (!looked) throw new Error("Look first: find the code with grep, then read it. After that, call plan.");
      const missing = args.steps.filter(s => !s.new && !existsSync(resolve(ctx.cwd, s.file))).map(s => s.file);
      if (missing.length) throw new Error(`These files don't exist: ${missing.join(", ")}. Find the right ones with grep, find or read, then call plan again.`);
      steps = args.steps; at = 0; show(ctx);
      return say(next());
    },
  });
  pi.registerTool({
    name: "step_done", label: "Step done",
    description: "Marks the current step of the progress map as finished and gives you the next one.",
    parameters: { type: "object", properties: {} },
    async execute(id, args, signal, onUpdate, ctx) { if (steps[at]) at++; show(ctx); return say(next()); },
  });

  // Register configured local MCP servers (always gated by per-call user confirmation below).
  const mcpServers = normalizeMcpServers(process.env.SL_MCP_CONFIG || "[]");
  const mcpClients = [];
  for (const srv of mcpServers) {
    const client = srv.transport === "http" ? createHttpClient(srv) : createStdioClient(srv);
    mcpClients.push(client);
    try {
      const tools = await client.listTools();
      for (const tool of tools.slice(0, 32)) {
        if (!tool?.name) continue;
        const regName = mcpToolName(srv.id, tool.name);
        pi.registerTool({
          name: regName,
          label: `${srv.name}: ${tool.name}`,
          description: `[MCP ${srv.name}] ${tool.description || tool.name}`.slice(0, 600),
          parameters: tool.inputSchema && typeof tool.inputSchema === "object"
            ? tool.inputSchema
            : { type: "object", properties: {} },
          async execute(_id, args) {
            const res = await client.callTool(tool.name, args);
            const parts = Array.isArray(res?.content) ? res.content : [];
            const txt = parts.map(p => (typeof p?.text === "string" ? p.text : JSON.stringify(p))).join("\n").slice(0, 24000)
              || JSON.stringify(res || {});
            return say(txt);
          },
        });
      }
    } catch {
      client.stop();
    }
  }
  process.on("exit", () => { for (const c of mcpClients) c.stop(); });

  pi.on("before_agent_start", (event, ctx) => { if (at >= steps.length) { steps = []; at = 0; show(ctx); } }); // an unfinished map stays, for "go on"

  // Thinking set to Compact in the app
  pi.on("before_provider_request", ({ payload }) => pi.getThinkingLevel() === "low" ? { ...payload, thinking_budget_tokens: 512 } : undefined);

  pi.on("tool_result", e => {
    if (e.isError) return;
    if (e.toolName === "read") looked = true;
    if (["edit", "write"].includes(e.toolName) && steps[at]) steps[at].changed = true;
  });

  // File tools stay inside the project. Everything except looking at files (including all MCP tools) waits for a yes. The chat finds the details by the call's id.
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName === "plan" || event.toolName === "step_done") return;
    const files = ["read", "grep", "find", "ls", "edit", "write"].includes(event.toolName);
    const path = event.input.path || ".";
    if (files && (/^(~|file:)/i.test(path) || /^\.\.([\\/]|$)|^([\\/]|[A-Za-z]:)/.test(relative(ctx.cwd, resolve(ctx.cwd, path))))) {
      return { block: true, reason: 'That is outside the project folder. Use paths that start at the project folder, such as "." for the folder itself.' };
    }
    if (["read", "grep", "find", "ls"].includes(event.toolName)) return;
    if (["edit", "write"].includes(event.toolName) && at >= steps.length) return { block: true, reason: "Call plan first, with one step for each file you will change." };
    if (await ctx.ui.select(event.toolCallId, ["yes", "no"]) !== "yes") {
      return { block: true, reason: "The user said no to this. Stop and ask what they want instead." };
    }
  });
}
