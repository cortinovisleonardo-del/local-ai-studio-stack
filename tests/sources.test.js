// Unit tests for SL Multitasker multi-source model searcher helpers
const assert = require("node:assert/strict");
const {
  classifyModelFormat,
  classifyComfySubfolder,
  suggestComfySubfolder,
  parseGithubRepoInput,
  isAllowedDownloadHost,
  normalizeTriggerList,
  cleanModelDescription,
  normalizeSourceResult,
  normalizeGalleryItem,
  filterSourceFiles,
  filterUpdatesAgainstInstalled,
} = require("../webui/studio-sources.js");

// classifyModelFormat
assert.equal(classifyModelFormat("flux.safetensors").safe, true);
assert.equal(classifyModelFormat("flux.safetensors").pickle, false);
assert.equal(classifyModelFormat("qwen.gguf").label, "GGUF");
assert.equal(classifyModelFormat("Eyeful_v2-Paired.zip").archive, true);
assert.equal(classifyModelFormat("Eyeful_v2-Paired.zip").safe, true);
assert.equal(classifyModelFormat("Eyeful_v2-Paired.zip").label, "ZIP");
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
assert.equal(suggestComfySubfolder("Checkpoint", "anima_baseV10_txt.safetensors"), "text_encoders");
assert.equal(suggestComfySubfolder("Checkpoint", "mossImage_sft_txt_int8.safetensors"), "text_encoders");
assert.equal(suggestComfySubfolder("", "qwen3vl_4b_fp8_scaled.safetensors"), "text_encoders");
assert.equal(suggestComfySubfolder("", "qwen3.5_9b_w4a8_gptq.safetensors"), "text_encoders");
assert.equal(suggestComfySubfolder("Checkpoint", "MiaoMiao Anime reality Ani1.1.safetensors"), "checkpoints");
assert.equal(suggestComfySubfolder("DoRA", "style.safetensors"), "loras");
assert.equal(suggestComfySubfolder("LoCon", "detail.safetensors"), "loras");
assert.equal(suggestComfySubfolder("MotionModule", "mm.safetensors"), "animatediff_models");
assert.equal(suggestComfySubfolder("Hypernetwork", "hn.pt"), "hypernetworks");
assert.equal(suggestComfySubfolder("AestheticGradient", "ag.pt"), "style_models");
assert.equal(suggestComfySubfolder("Poses", "standing.zip"), "poses");
assert.equal(suggestComfySubfolder("Wildcards", "colors.txt"), "wildcards");
assert.equal(suggestComfySubfolder("Workflows", "flux.json"), "workflows");
assert.equal(suggestComfySubfolder("LLM", "Qwen3-8B-Q4_K_M.gguf"), "strata");
assert.equal(suggestComfySubfolder("", "flux1-dev-Q4_K_S.gguf"), "unet");
assert.equal(suggestComfySubfolder("", "Wan2_2-I2V-A14B-NSFW_fast_move-HIGH_Q8(lightning_edition)V2.gguf"), "unet");
assert.equal(suggestComfySubfolder("", "umt5-xxl-encoder-Q5_K_M.gguf"), "clip");
assert.equal(suggestComfySubfolder("", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"), "text_encoders");
assert.equal(suggestComfySubfolder("Checkpoint", "wan2.2_ti2v_5B_fp16.safetensors", { baseModel: "Wan Video 2.2 TI2V-5B" }), "diffusion_models");
assert.equal(suggestComfySubfolder("Checkpoint", "sdxl_baked_vae.safetensors", { baseModel: "SDXL 1.0" }), "checkpoints");
assert.equal(suggestComfySubfolder("", "high_noise_Q8_0.gguf", { title: "Wan 2.2 T2V" }), "unet");
assert.equal(suggestComfySubfolder("", "BiRefNet-general.safetensors"), "background_removal");
assert.equal(suggestComfySubfolder("", "ltx-latent-upscaler.safetensors"), "latent_upscale_models");
assert.equal(suggestComfySubfolder("", "taehv.safetensors"), "vae_approx");
assert.equal(suggestComfySubfolder("", "model.safetensors", { path: "split_files/diffusion_models/model.safetensors" }), "diffusion_models");
assert.equal(classifyComfySubfolder("", "Wan2.2_I2V_Q4_K_M.gguf").folder, "unet");
assert.ok(classifyComfySubfolder("", "Wan2.2_I2V_Q4_K_M.gguf").reason.includes("unet/"));
assert.equal(suggestComfySubfolder("adetailer", "face_yolov8m.pt"), "ultralytics");
assert.equal(suggestComfySubfolder("", "hand_yolov8s.pt"), "ultralytics");
assert.equal(suggestComfySubfolder("sam", "sam_vit_b_01ec64.pth"), "sams");
assert.equal(suggestComfySubfolder("", "sam2_hiera_base.pt"), "sams");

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

// filterSourceFiles keeps only model weights by default, or includes .zip archives when enabled
const files = filterSourceFiles([
  { name: "README.md" },
  { name: "model.safetensors" },
  { name: "legacy.ckpt" },
  { name: "script.py" },
  { name: "llm.gguf" },
  { name: "Eyeful_v2-Paired.zip" },
]);
assert.equal(files.length, 3);
assert.equal(filterSourceFiles(files, ".safetensors").length, 1);
const filesWithZip = filterSourceFiles([
  { name: "README.md" },
  { name: "model.safetensors" },
  { name: "Eyeful_v2-Paired.zip" },
], "", true);
assert.equal(filesWithZip.length, 2);
assert.equal(filterSourceFiles(filesWithZip, ".zip", true).length, 1);

// filterUpdatesAgainstInstalled suppresses already-installed sibling versions
const oldCkpt = {
  subfolder: "checkpoints",
  relPath: "miaomiao_eps14.safetensors",
  path: "C:/models/checkpoints/miaomiao_eps14.safetensors",
  civitaiModelId: "1001",
  civitaiVersionId: "2001",
  versionName: "EPS-v1.4",
  publishedAt: "2025-10-01",
};
const sibMossByName = {
  subfolder: "checkpoints",
  relPath: "miaomiao_moss.safetensors",
  path: "C:/models/checkpoints/miaomiao_moss.safetensors",
  civitaiModelId: "1001",
  civitaiVersionId: "9999", // different ID from a name match
  versionName: "MOSS 1.0",
  publishedAt: "2026-02-01",
};
const sibById = {
  subfolder: "checkpoints",
  relPath: "other_v5.safetensors",
  path: "C:/models/checkpoints/other_v5.safetensors",
  civitaiModelId: "1001",
  civitaiVersionId: "2005",
  versionName: "Renamed Local Copy",
  publishedAt: "2026-03-01",
};
const sibBySha = {
  subfolder: "checkpoints",
  relPath: "sha_match.safetensors",
  path: "C:/models/checkpoints/sha_match.safetensors",
  civitaiModelId: "1001",
  civitaiVersionId: "",
  versionName: "",
  sha256: "abcdef0123456789",
};
const unrelatedModel = {
  subfolder: "checkpoints",
  relPath: "unrelated.safetensors",
  path: "C:/models/checkpoints/unrelated.safetensors",
  civitaiModelId: "7777",
  civitaiVersionId: "2002",
  versionName: "MOSS 1.0",
  publishedAt: "2026-12-01",
};
const rawUpd = {
  ok: true,
  modelId: "1001",
  hasUpdate: true,
  latestVersion: { id: "2002", name: "MOSS 1.0", publishedAt: "2026-02-01", files: [{ sha: "1111" }] },
  newerVersions: [
    { id: "2002", name: "MOSS 1.0", publishedAt: "2026-02-01", files: [{ sha: "1111" }] },
  ],
};

// 1. Sibling versionName match suppresses update even when versionId differs
const resName = filterUpdatesAgainstInstalled(oldCkpt, rawUpd, [oldCkpt, sibMossByName]);
assert.equal(resName.hasUpdate, false);
assert.equal(resName.alreadyInstalledLatest, true);
assert.equal(resName.latestVersion, null);

// 2. Sibling versionId match suppresses update
const resId = filterUpdatesAgainstInstalled(oldCkpt, {
  ...rawUpd,
  newerVersions: [{ id: "2005", name: "v5.0", publishedAt: "2026-03-01", files: [] }],
}, [oldCkpt, sibById]);
assert.equal(resId.hasUpdate, false);

// 3. Sibling SHA match suppresses update
const resSha = filterUpdatesAgainstInstalled(oldCkpt, {
  ...rawUpd,
  newerVersions: [{ id: "2006", name: "v6.0", publishedAt: "2026-04-01", files: [{ sha: "ABCDEF0123456789" }] }],
}, [oldCkpt, sibBySha]);
assert.equal(resSha.hasUpdate, false);

// 4. Sibling with newer publishedAt suppresses older candidate
const resDate = filterUpdatesAgainstInstalled(oldCkpt, {
  ...rawUpd,
  newerVersions: [{ id: "2003", name: "v1.5", publishedAt: "2026-01-15", files: [] }],
}, [oldCkpt, sibMossByName]);
assert.equal(resDate.hasUpdate, false);

// 5. Truly newer uninstalled version still reports hasUpdate: true
const resNewer = filterUpdatesAgainstInstalled(oldCkpt, {
  ...rawUpd,
  newerVersions: [
    { id: "2010", name: "MOSS 2.0", publishedAt: "2026-06-01", files: [{ sha: "9999" }] },
    { id: "2002", name: "MOSS 1.0", publishedAt: "2026-02-01", files: [{ sha: "1111" }] },
  ],
}, [oldCkpt, sibMossByName]);
assert.equal(resNewer.hasUpdate, true);
assert.equal(resNewer.latestVersion.id, "2010");
assert.equal(resNewer.newerVersions.length, 1);

// 6. Different civitaiModelId does NOT suppress update
const resUnrelated = filterUpdatesAgainstInstalled(oldCkpt, rawUpd, [oldCkpt, unrelatedModel]);
assert.equal(resUnrelated.hasUpdate, true);
assert.equal(resUnrelated.latestVersion.id, "2002");

// 7. Python studio.py retry/persistence/auth helpers
const { execFileSync } = require("node:child_process");
const pyOut = execFileSync("python3", ["-c", `
import ast, json, os, tempfile, threading, time
src = open("studio.py", encoding="utf-8").read()
tree = ast.parse(src, filename="studio.py")
wanted = {
    "_serialize_job_disk", "_save_download_jobs", "_load_download_jobs",
    "public", "_normalize_api_token", "_oauth_status_payload", "_get_provider_tokens",
    "_retry_download_job", "_retry_failed_downloads", "_remove_download_job",
    "_oauth_refresh_if_needed", "_load_config", "_save_config",
}
ns = {
    "json": json, "os": os, "time": time, "threading": threading,
    "jobs": {}, "jobs_lock": threading.Lock(),
    "_MAX_SAVED_DONE_JOBS": 20,
    "OAUTH_PROVIDERS": {
        "civitai": {"label": "Civitai", "tokenKey": "civitaiKey", "flow": "pkce", "setupUrl": "https://civitai.com/user/account", "envClientId": "CIVITAI_CLIENT_ID"},
        "hf": {"label": "Hugging Face", "tokenKey": "hfToken", "flow": "pkce", "setupUrl": "https://huggingface.co/settings/connected-applications", "envClientId": "HF_CLIENT_ID"},
        "github": {"label": "GitHub", "tokenKey": "githubToken", "flow": "device", "setupUrl": "https://github.com/settings/developers", "envClientId": "GITHUB_CLIENT_ID"},
    },
    "oauth_lock": threading.Lock(),
    "oauth_refresh_lock": threading.Lock(),
    "_oauth_device": {},
    "_oauth_client_creds": lambda p, cfg=None: ("", ""),
    "_oauth_callback_url": lambda p: f"http://127.0.0.1:8080/auth/callback/{p}",
}
with tempfile.TemporaryDirectory() as td:
    ns["DOWNLOAD_JOBS_PATH"] = os.path.join(td, "download-jobs.json")
    ns["CONFIG_PATH"] = os.path.join(td, "studio-config.json")
    started = []
    ns["_start_hf_repo_download"] = lambda body, existing_job=None: (started.append(("hf", body, existing_job["id"])), existing_job.update({"state": "downloading", "error": ""}) or existing_job)[1]
    ns["_start_ext_download"] = lambda body, existing_job=None: (started.append(("ext", body, existing_job["id"])), existing_job.update({"state": "downloading", "error": ""}) or existing_job)[1]
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in wanted:
            exec(compile(ast.Module(body=[node], type_ignores=[]), "studio.py", "exec"), ns)

    ns["jobs"]["j1"] = {
        "id": "j1", "source": "civitai", "subfolder": "checkpoints", "names": ["modelA.safetensors"],
        "size": 1000, "done": 250, "state": "downloading", "error": "",
        "_retry": {"kind": "ext", "body": {"url": "https://civitai.com/api/download/models/1", "filename": "modelA.safetensors", "source": "civitai"}},
    }
    ns["jobs"]["j2"] = {"id": "j2", "source": "hf", "names": ["ok.gguf"], "state": "done", "done": 100, "size": 100}
    ns["_save_download_jobs"]()
    ns["jobs"].clear()
    ns["_load_download_jobs"]()
    assert "j1" in ns["jobs"] and ns["jobs"]["j1"]["state"] == "error"
    assert "interrupted" in ns["jobs"]["j1"]["error"].lower()
    pub = ns["public"](ns["jobs"]["j1"])
    assert "_retry" not in pub and pub["canRetry"] is True

    res_all = ns["_retry_failed_downloads"]()
    assert res_all["retried"] == ["j1"] and len(started) == 1
    assert ns["jobs"]["j1"]["state"] == "downloading"
    try:
        ns["_remove_download_job"]("j1")
        raise AssertionError("expected ValueError for active job")
    except ValueError:
        pass
    assert ns["_remove_download_job"]("j2") == 1

    with open(ns["CONFIG_PATH"], "w", encoding="utf-8") as f:
        json.dump({
            "civitaiKey": "personal_key_123",
            "oauth": {"civitai": {"accessToken": "oauth_tok_456", "expiresAt": int(time.time()) + 3600, "user": "bob"}},
        }, f)
    toks = ns["_get_provider_tokens"]("civitaiKey")
    assert toks == ["personal_key_123", "oauth_tok_456"], toks

    with open(ns["CONFIG_PATH"], "w", encoding="utf-8") as f:
        json.dump({
            "civitaiKey": "",
            "oauth": {"civitai": {"accessToken": "expired_tok", "expiresAt": int(time.time()) - 60, "user": "alice"}},
        }, f)
    status = ns["_oauth_status_payload"]()
    civ = status["providers"]["civitai"]
    assert civ["connected"] is False, civ
    assert civ["mode"] == "none" and civ["expired"] is True, civ
    print("py_ok")
`], { encoding: "utf8" });
assert.equal(pyOut.trim(), "py_ok");

console.log("sources tests ok");

