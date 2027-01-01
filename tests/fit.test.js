// node tests/fit.test.js
const assert = require("node:assert"), { fitTag, mediaFit, mediaSizes, byFit, groupFiles, bestFile, recommendInstall, parseParams, matchingVersions, matchesModelFilter } = require("../webui/studio-models.js");
const GB = 2 ** 30, cpu = { vram: 8 * GB, ram: 15.6 * GB, gpuEngine: false }, gpu = { ...cpu, gpuEngine: true }, none = { vram: 0, ram: 16 * GB, gpuEngine: false };
const t = (gb, hw) => fitTag(gb * GB, hw);
assert.deepEqual([4, 7, 9.6, 14, 40].map(g => t(g, cpu)), ["GPU_READY", "CPU", "TIGHT", "NEEDS_GPU", "TOO_BIG"]);
assert.deepEqual([4, 7, 14, 15.8, 40].map(g => t(g, gpu)), ["FULL_GPU", "GPU_RAM", "GPU_RAM", "TIGHT", "TOO_BIG"]);
assert.equal(t(6.18, gpu), "FULL_GPU"); // measured: gemma 12B IQ4_XS fits entirely on an 8 GB card
assert.deepEqual([4, 14].map(g => t(g, none)), ["CPU", "TOO_BIG"]);
assert.equal(fitTag(0, cpu), "UNKNOWN"); assert.equal(fitTag(GB, null), "UNKNOWN");
// image and video models: ComfyUI uses the graphics card even when chat runs on the CPU
assert.equal(mediaFit([6.5 * GB], "", cpu), "FULL_GPU");
assert.equal(mediaFit([26 * GB, 9 * GB], "", cpu), "GPU_RAM", "goes by the version that suits this PC best");
for (const [name, tag] of [["SDXL 1.0", "FULL_GPU"], ["LTXV 2.5", "GPU_RAM"], ["Wan Video 2.2 TI2V-5B", "FULL_GPU"], ["Wan Video 2.2 I2V-A14B", "GPU_RAM"], ["ltx-video-2b-v0.9.5", "FULL_GPU"], ["Flux.2 D", "TOO_BIG"], ["Something new", "UNKNOWN"]])
  assert.equal(mediaFit([], name, cpu), tag, name);
assert.equal(mediaFit([GB], "", null), "UNKNOWN");
const file = (path, gb) => ({ path, size: gb * GB });
assert.deepEqual(mediaSizes([file("transformer/m-00001-of-00002.safetensors", 5), file("transformer/m-00002-of-00002.safetensors", 4), file("vae/m.safetensors", 1), file("text_encoder/m.safetensors", 9), file("m-Q4.gguf", 3)]).map(b => b / GB), [9, 3]);
assert.deepEqual(byFit(["TOO_BIG", "UNKNOWN", "GPU_RAM", "FULL_GPU", "TIGHT", "FULL_GPU"].map((t, i) => [t, i]), x => x[0]).map(x => x[1]), [3, 5, 2, 4, 1, 0]);
const f = (path, gb) => ({ path, size: gb * GB, lfs: { oid: "a".repeat(64) } });
const g = groupFiles([f("M-Q4_K_M.gguf", 4), f("M-Q8_0.gguf", 8), f("mmproj-F16.gguf", 1), f("imatrix.gguf", 1), f("README.md", 0),
  f("big/M-BF16-00002-of-00002.gguf", 10), f("big/M-BF16-00001-of-00002.gguf", 10), f("M-F32-00001-of-00003.gguf", 9)]);
assert.deepEqual(g.map(x => [x.quant, x.size / GB, x.files.length]), [["Q4_K_M", 4, 1], ["Q8_0", 8, 1], ["BF16", 20, 2]]);
assert.ok(g[2].files[0].path.includes("00001")); // llama.cpp must be given the first part
assert.equal(bestFile(g, cpu).quant, "Q4_K_M");
assert.equal(bestFile(groupFiles([f("M-Q4_K_M.gguf", 4), f("M-Q5_K_M.gguf", 5)]), gpu).quant, "Q5_K_M");
assert.equal(bestFile(groupFiles([f("M-Q8_0.gguf", 80), f("M-Q4_0.gguf", 40)]), cpu).quant, "Q4_0"); // nothing fits: smallest
// helper files that cannot chat alone are dropped; "-mtp" at the end is a full model
const names = ["M-LoRA.gguf", "lora/M.gguf", "mtp-M-Q8_0.gguf", "MTP/M-BF16.gguf", "dflash-M-Q4_K_M.gguf", "x/dspark-M.gguf", "M-draft.gguf", "M-DenseOnly.gguf", "M-Q4_0-mtp.gguf", "Explorable-Q4_0.gguf"];
assert.deepEqual(groupFiles(names.map(n => f(n, 4))).map(x => x.name).sort(), ["Explorable-Q4_0", "M-Q4_0-mtp"]);
assert.equal(groupFiles([f("M-Q8_0.gguf", 1)], 30e9).length, 0); // under 1 bit per weight: not the whole model

// auto device scan backend selection
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, gpus: [{ name: "NVIDIA GeForce RTX 5050 Laptop GPU", vram: 8 * GB, cudaVersion: "12.8" }] }).backend, "cuda");
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 1.5 * GB, hasVulkan: true, gpus: [{ name: "NVIDIA GeForce RTX 4060", vram: 8 * GB, cudaVersion: "12.4" }] }).backend, "vulkan");
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, gpus: [{ name: "NVIDIA GeForce GTX 1060", vram: 6 * GB }] }).backend, "vulkan");
assert.equal(recommendInstall({ arch: "x64", ram: 32 * GB, diskFree: 50 * GB, hasVulkan: true, hasRocm: true, gpus: [{ name: "AMD Radeon RX 7900 XTX", vram: 24 * GB }] }).backend, "rocm");
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, hasRocm: false, gpus: [{ name: "AMD Radeon RX 7800 XT", vram: 16 * GB }] }).backend, "vulkan");
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, hasSycl: true, gpus: [{ name: "Intel Arc B580", vram: 12 * GB }] }).backend, "sycl");
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, hasSycl: false, gpus: [{ name: "Intel Arc A770", vram: 16 * GB }] }).backend, "vulkan");
assert.equal(recommendInstall({ arch: "arm64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, gpus: [{ name: "Qualcomm Adreno X1-85", vram: 0 }] }).backend, "opencl");
assert.equal(recommendInstall({ arch: "arm64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, hasOpencl: false, gpus: [{ name: "Qualcomm Adreno X1-85", vram: 0 }] }).backend, "vulkan");
assert.equal(recommendInstall({ arch: "arm64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: false, gpus: [] }).backend, "cpu");
assert.equal(recommendInstall({ arch: "x64", ram: 16 * GB, diskFree: 50 * GB, hasVulkan: true, gpus: [{ name: "Microsoft Basic Display Adapter", vram: 0 }] }).backend, "cpu");
assert.equal(recommendInstall({ arch: "x64", ram: 32 * GB, diskFree: 50 * GB, hasVulkan: true, gpus: [{ name: "NVIDIA GeForce RTX 4090", vram: 24 * GB, cudaVersion: "12.8" }] }).recommendedCtx, 32768);
assert.equal(recommendInstall({ arch: "x64", ram: 8 * GB, diskFree: 50 * GB, hasVulkan: false, gpus: [] }).recommendedCtx, 4096);

// parameter parsing and model size/param filtering
assert.equal(parseParams({ id: "org/Huihui-Qwen4-35B-A3B-GGUF", gguf: { total: 19.1e9 } }).billions, 19.1);
assert.equal(parseParams({ id: "SC117/Qwen4-35B-A3B-abliterated-UD-GGUF" }).billions, 35);
assert.equal(parseParams({ id: "bartowski/Qwen2.5-Coder-1.5B-Instruct-GGUF" }).billions, 1.5);
assert.equal(parseParams({ id: "org/Mixtral-8x7B-Instruct-GGUF" }).billions, 56);
assert.equal(parseParams({ id: "org/SmolLM-360M-GGUF" }).billions, 0.36);
assert.equal(parseParams({ id: "org/Huihui-Qwythos-9B-Claude-Mythos-5-1M-abliterated" }).billions, 9);
assert.equal(parseParams({ id: "org/NoParams-4bit-Q4_K_M-1M-GGUF" }), null);

const sampleGroups = [{ name: "q2", size: 6 * GB }, { name: "q4", size: 12 * GB }, { name: "q8", size: 24 * GB }];
assert.deepEqual(matchingVersions(sampleGroups, 5, 15).map(x => x.name), ["q2", "q4"]);
assert.equal(matchesModelFilter({ id: "org/Model-14B-GGUF" }, sampleGroups, { sizeMinGB: 10, sizeMaxGB: 15, paramMinB: 8, paramMaxB: 16 }), true);
assert.equal(matchesModelFilter({ id: "org/Model-14B-GGUF" }, sampleGroups, { sizeMinGB: 30, sizeMaxGB: null }), false);
assert.equal(matchesModelFilter({ id: "org/Model-70B-GGUF" }, sampleGroups, { paramMinB: 3, paramMaxB: 8 }), false);
assert.equal(matchesModelFilter({ id: "org/Unknown-GGUF" }, sampleGroups, { paramMinB: 3, paramMaxB: 8 }), false);
console.log("fit tests ok");
