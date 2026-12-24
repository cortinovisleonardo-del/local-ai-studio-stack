// Unit tests for SL Multitasker multi-source model searcher helpers
const assert = require("node:assert/strict");
const {
  classifyModelFormat,
  suggestComfySubfolder,
  parseGithubRepoInput,
  isAllowedDownloadHost,
  normalizeSourceResult,
  filterSourceFiles,
} = require("../webui/studio-sources.js");

// classifyModelFormat
assert.equal(classifyModelFormat("flux.safetensors").safe, true);
assert.equal(classifyModelFormat("flux.safetensors").pickle, false);
assert.equal(classifyModelFormat("qwen.gguf").label, "GGUF");
assert.equal(classifyModelFormat("model.ckpt").pickle, true);
assert.equal(classifyModelFormat("weights.pt").pickle, true);
assert.equal(classifyModelFormat("upscaler.pth").pickle, true);

// suggestComfySubfolder
assert.equal(suggestComfySubfolder("LORA", "detail.safetensors"), "loras");
assert.equal(suggestComfySubfolder("VAE", "ae.safetensors"), "vae");
assert.equal(suggestComfySubfolder("Controlnet", "canny.safetensors"), "controlnet");
assert.equal(suggestComfySubfolder("Upscaler", "4x_esrgan.pth"), "upscale_models");
assert.equal(suggestComfySubfolder("TextualInversion", "badhand.pt"), "embeddings");
assert.equal(suggestComfySubfolder("Checkpoint", "sdxl.safetensors"), "checkpoints");
assert.equal(suggestComfySubfolder("LLM", "Qwen3-8B-Q4_K_M.gguf"), "strata");
assert.equal(suggestComfySubfolder("", "flux1-dev-Q4_K_S.gguf"), "checkpoints");

// parseGithubRepoInput
assert.equal(parseGithubRepoInput("owner/repo"), "owner/repo");
assert.equal(parseGithubRepoInput("https://github.com/org/my-models"), "org/my-models");
assert.equal(parseGithubRepoInput("https://github.com/org/my-models/releases/tag/v1"), "org/my-models");
assert.equal(parseGithubRepoInput("just a search phrase"), "");

// isAllowedDownloadHost
assert.equal(isAllowedDownloadHost("https://huggingface.co/org/repo/resolve/main/a.safetensors"), true);
assert.equal(isAllowedDownloadHost("https://civitai.red/api/download/models/123"), true);
assert.equal(isAllowedDownloadHost("https://civitai.com/api/download/models/123"), true);
assert.equal(isAllowedDownloadHost("https://github.com/org/repo/releases/download/v1/m.gguf"), true);
assert.equal(isAllowedDownloadHost("http://civitai.red/api/download/models/123"), false);
assert.equal(isAllowedDownloadHost("https://127.0.0.1/evil.safetensors"), false);
assert.equal(isAllowedDownloadHost("https://evil.example.com/m.safetensors"), false);

// normalizeSourceResult drops unsafe URLs
const norm = normalizeSourceResult({
  id: "42",
  title: "Test LoRA",
  thumbnail: "javascript:alert(1)",
  url: "https://civitai.red/models/42",
  nsfw: true,
}, "civitai");
assert.equal(norm.thumbnail, "");
assert.equal(norm.url, "https://civitai.red/models/42");
assert.equal(norm.nsfw, true);

// filterSourceFiles keeps only model weights
const files = filterSourceFiles([
  { name: "README.md" },
  { name: "model.safetensors" },
  { name: "legacy.ckpt" },
  { name: "script.py" },
  { name: "llm.gguf" },
]);
assert.equal(files.length, 3);
assert.equal(filterSourceFiles(files, ".safetensors").length, 1);

console.log("sources tests ok");
