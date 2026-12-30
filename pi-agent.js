// Tells the coding agent Pi about the models in SL Multitasker. `code-llm -agent` loads it, so Pi's own settings stay as they are.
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
        contextWindow, maxTokens: contextWindow,
        compat: { thinkingFormat: "qwen-chat-template" },
      };
    }),
  });
}
