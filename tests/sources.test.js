// Unit tests for SL Multitasker multi-source model searcher helpers
const assert = require("node:assert/strict");
const {
  classifyModelFormat,
  suggestComfySubfolder,
  parseGithubRepoInput,
  isAllowedDownloadHost,
  normalizeTriggerList,
  cleanModelDescription,
  normalizeSourceResult,
  normalizeGalleryItem,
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

// normalizeTriggerList deduplicates case-insensitively and enforces limit
assert.deepEqual(
  normalizeTriggerList("  anime style, Anime Style\nretro vibe , , " + "x".repeat(95), 3),
  ["anime style", "retro vibe"]
);

// cleanModelDescription strips HTML, YAML frontmatter, badges, and markdown noise
const dirtyDesc = `---
license: mit
tags: [anime]
---
# My Awesome LoRA
[![badge](https://img.shields.io/badge.svg)](https://example.com)
<p>Trained on <strong>Illustrious XL</strong> for crisp lighting.<br/>Check out [the guide](https://example.com/guide)!</p>`;
assert.equal(
  cleanModelDescription(dirtyDesc),
  "My Awesome LoRA\nTrained on Illustrious XL for crisp lighting.\nCheck out the guide!"
);

// normalizeSourceResult drops unsafe URLs and preserves versionId + normalized triggers + clean description
const norm = normalizeSourceResult({
  id: "42",
  versionId: 901,
  title: "Test LoRA",
  thumbnail: "javascript:alert(1)",
  url: "https://civitai.red/models/42",
  nsfw: true,
  description: "<p>Rich &amp; vibrant style.</p>",
  triggerWords: ["cyberpunk_girl", "Cyberpunk_Girl", "neon jacket"],
}, "civitai");
assert.equal(norm.thumbnail, "");
assert.equal(norm.url, "https://civitai.red/models/42");
assert.equal(norm.nsfw, true);
assert.equal(norm.versionId, "901");
assert.equal(norm.description, "Rich & vibrant style.");
assert.deepEqual(norm.triggerWords, ["cyberpunk_girl", "neon jacket"]);

// normalizeGalleryItem filters unsafe URLs and normalizes generation recipe fields
const gal = normalizeGalleryItem({
  id: 77,
  url: "https://image.civitai.com/sample.png",
  thumb: "http://insecure.example.com/thumb.png",
  postUrl: "javascript:alert(2)",
  width: "832",
  height: 1216,
  steps: "28",
  cfg: "6.5",
  seed: 123456,
  sampler: "dpmpp_2m",
  scheduler: "karras",
  clipSkip: 2,
  prompt: "masterpiece, silver hair",
  negative: "blurry",
  triggers: ["silver hair", "SILVER HAIR", "mecha suit"],
  nsfw: 1,
});
assert.equal(gal.id, "77");
assert.equal(gal.url, "https://image.civitai.com/sample.png");
assert.equal(gal.thumb, "https://image.civitai.com/sample.png");
assert.equal(gal.postUrl, "");
assert.equal(gal.width, 832);
assert.equal(gal.height, 1216);
assert.equal(gal.steps, 28);
assert.equal(gal.cfg, 6.5);
assert.equal(gal.seed, 123456);
assert.equal(gal.clipSkip, 2);
assert.equal(gal.nsfw, true);
assert.deepEqual(gal.triggers, ["silver hair", "mecha suit"]);

// normalizeGalleryItem also accepts nested Civitai backend shape (meta, stats, username)
const nestedGal = normalizeGalleryItem({
  id: "999",
  url: "https://image.civitai.com/nested.png",
  username: "creator99",
  stats: { reactions: 42, comments: 7 },
  meta: {
    prompt: "1girl, neon_coat",
    negativePrompt: "lowres",
    steps: 30,
    cfgScale: 5.5,
    seed: 98765,
    sampler: "euler_a",
    clipSkip: 2,
    model: "IllustriousXL",
    size: "768x1024",
  },
});
assert.equal(nestedGal.author, "creator99");
assert.equal(nestedGal.reactions, 42);
assert.equal(nestedGal.comments, 7);
assert.equal(nestedGal.prompt, "1girl, neon_coat");
assert.equal(nestedGal.negative, "lowres");
assert.equal(nestedGal.steps, 30);
assert.equal(nestedGal.cfg, 5.5);
assert.equal(nestedGal.seed, 98765);
assert.equal(nestedGal.sampler, "euler_a");
assert.equal(nestedGal.clipSkip, 2);
assert.equal(nestedGal.model, "IllustriousXL");
assert.equal(nestedGal.width, 768);
assert.equal(nestedGal.height, 1024);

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
