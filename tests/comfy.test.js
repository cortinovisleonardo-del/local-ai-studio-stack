// Unit tests for SL Multitasker ComfyUI pure helpers
const assert = require("node:assert/strict");
const {
  validateComfyViewParams,
  buildSimpleWorkflow,
  applyWorkflowPlaceholders,
  parseImagineCommand,
  extractScenePrompt,
  formatComfyStatus,
  formatComfyProgress,
  mergeTriggersIntoPrompt,
} = require("../webui/studio-comfy.js");
const { isExcludedTurn, filterHistory } = require("../webui/studio-extensions.js");

// validateComfyViewParams blocks traversal and invalid types
assert.equal(validateComfyViewParams({ filename: "SLMultitasker_00001_.png", subfolder: "", type: "output" }), true);
assert.equal(validateComfyViewParams({ filename: "img.png", subfolder: "sub", type: "temp" }), true);
assert.equal(validateComfyViewParams({ filename: "../secret.png", subfolder: "", type: "output" }), false);
assert.equal(validateComfyViewParams({ filename: "a/b.png", subfolder: "", type: "output" }), false);
assert.equal(validateComfyViewParams({ filename: "a\\b.png", subfolder: "", type: "output" }), false);
assert.equal(validateComfyViewParams({ filename: "img.png", subfolder: "..", type: "output" }), false);
assert.equal(validateComfyViewParams({ filename: "img.png", subfolder: "", type: "system" }), false);
assert.equal(validateComfyViewParams({ filename: "", subfolder: "", type: "output" }), false);

// buildSimpleWorkflow creates valid standard txt2img graph
const wf = buildSimpleWorkflow({
  checkpoint: "sdxl.safetensors",
  prompt: "rainy neon street",
  negative: "blurry",
  width: 832,
  height: 1216,
  steps: 28,
  cfg: 6.5,
  sampler: "dpmpp_2m",
  scheduler: "karras",
  seed: 42,
});
assert.equal(wf["4"].class_type, "CheckpointLoaderSimple");
assert.equal(wf["4"].inputs.ckpt_name, "sdxl.safetensors");
assert.equal(wf["5"].inputs.width, 832);
assert.equal(wf["5"].inputs.height, 1216);
assert.equal(wf["3"].inputs.seed, 42);
assert.equal(wf["3"].inputs.steps, 28);
assert.equal(wf["3"].inputs.cfg, 6.5);
assert.equal(wf["6"].inputs.text, "rainy neon street");
assert.equal(wf["7"].inputs.text, "blurry");
assert.throws(() => buildSimpleWorkflow({ prompt: "hi" }), /checkpoint/i);

// applyWorkflowPlaceholders preserves numeric types and escapes quotes/newlines safely
const template = JSON.stringify({
  "1": { class_type: "KSampler", inputs: { seed: "{{seed}}", steps: "{{steps}}", cfg: "{{cfg}}" } },
  "2": { class_type: "CLIPTextEncode", inputs: { text: "cinematic, {{prompt}}" } },
  "3": { class_type: "EmptyLatentImage", inputs: { width: "{{width}}", height: "{{height}}" } },
});
const applied = applyWorkflowPlaceholders(template, {
  prompt: 'a "quoted"\nline',
  seed: 12345,
  steps: 30,
  cfg: 5.5,
  width: 768,
  height: 1024,
});
assert.equal(applied["1"].inputs.seed, 12345);
assert.equal(typeof applied["1"].inputs.seed, "number");
assert.equal(applied["1"].inputs.steps, 30);
assert.equal(applied["1"].inputs.cfg, 5.5);
assert.equal(applied["3"].inputs.width, 768);
assert.equal(applied["2"].inputs.text, 'cinematic, a "quoted"\nline');
assert.throws(() => applyWorkflowPlaceholders("{bad json", {}), /Invalid workflow JSON/);

// parseImagineCommand
assert.deepEqual(parseImagineCommand("/imagine glowing forest"), { prompt: "glowing forest" });
assert.deepEqual(parseImagineCommand("/imagine"), { prompt: "" });
assert.equal(parseImagineCommand("hello /imagine"), null);

// extractScenePrompt prefers *action* snippets in roleplay replies
const rpText = "Hello! *She adjusts her crimson scarf under the flickering station lantern.* Where are we heading? *Rain streams down the tall arched windows.*";
const scene = extractScenePrompt(rpText);
assert.ok(scene.includes("crimson scarf") && scene.includes("flickering station lantern"));
assert.ok(!scene.includes("Where are we heading"));

// formatComfyStatus
assert.equal(formatComfyStatus({ installed: false }, { reachable: false }).state, "missing");
assert.equal(formatComfyStatus({ installed: true, selected: { variant: "portable", installDir: "D:\\ComfyUI" } }, { reachable: false }).state, "sleeping");
assert.equal(formatComfyStatus({ installed: true, port: 8188 }, { reachable: false, starting: true, port: 8188 }).state, "starting");
assert.equal(formatComfyStatus({ installed: true, port: 8188 }, { reachable: true, port: 8188, vramFree: 6 * 2 ** 30 }).state, "online");

// formatComfyProgress
{
  const q = formatComfyProgress({ phase: "queued", queuePosition: 2 }, 5);
  assert.match(q.summary, /Waiting in queue \(#2 ahead\).*18% · 5s/);
  const ck = formatComfyProgress({ phase: "executing", currentNodeType: "CheckpointLoaderSimple", nodeLabel: "Loading checkpoint", nodeDetail: "sdxl.safetensors", completedNodes: 0, totalNodes: 7 }, 9);
  assert.match(ck.summary, /Loading checkpoint: sdxl\.safetensors \(1\/7\)/);
  const samp = formatComfyProgress({ phase: "sampling", nodeLabel: "Sampling", step: 14, maxSteps: 28, secPerStep: 1.5, etaSec: 21 }, 23);
  assert.equal(samp.pct, 56);
  assert.match(samp.summary, /Sampling · step 14\/28 \(50%\) · 1\.5s\/step · 56% · 23s · ~21s left/);
  const vae = formatComfyProgress({ phase: "executing", currentNodeType: "VAEDecode", nodeLabel: "Decoding latent image (VAE)", completedNodes: 5, totalNodes: 7 }, 45);
  assert.equal(vae.pct, 94);
  assert.match(vae.summary, /Decoding latent image \(VAE\) \(6\/7\) · 94% · 45s/);
}

// Inline comfyImage messages are excluded from LLM context history
const imgMsg = { role: "assistant", content: "", comfyImage: { filename: "x.png", prompt: "cat" } };
assert.equal(isExcludedTurn(imgMsg), true);
const filtered = filterHistory([{ role: "user", content: "hi" }, imgMsg, { role: "assistant", content: "hello" }]);
assert.equal(filtered.kept.length, 2);
assert.equal(filtered.skippedStopped, 0);

// mergeTriggersIntoPrompt appends unique triggers cleanly
assert.equal(mergeTriggersIntoPrompt("", ["cyber_look", "neon visor"]), "cyber_look, neon visor");
assert.equal(mergeTriggersIntoPrompt("portrait, Cyber_Look, ", ["cyber_look", "neon visor", "NEON VISOR"]), "portrait, Cyber_Look, neon visor");
assert.equal(mergeTriggersIntoPrompt("1girl, solo", ""), "1girl, solo");
assert.equal(mergeTriggersIntoPrompt("", []), "");

console.log("comfy tests ok");
