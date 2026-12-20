// node tests/fit.test.js
const assert = require("node:assert"), { fitTag, groupFiles, bestFile } = require("../webui/studio-models.js");
const GB = 2 ** 30, cpu = { vram: 8 * GB, ram: 15.6 * GB, gpuEngine: false }, gpu = { ...cpu, gpuEngine: true }, none = { vram: 0, ram: 16 * GB, gpuEngine: false };
const t = (gb, hw) => fitTag(gb * GB, hw);
assert.deepEqual([4, 7, 9.6, 14, 40].map(g => t(g, cpu)), ["GPU_READY", "CPU", "TIGHT", "NEEDS_GPU", "TOO_BIG"]);
assert.deepEqual([4, 7, 14, 15.8, 40].map(g => t(g, gpu)), ["FULL_GPU", "GPU_RAM", "GPU_RAM", "TIGHT", "TOO_BIG"]);
assert.equal(t(6.18, gpu), "FULL_GPU"); // measured: gemma 12B IQ4_XS fits entirely on an 8 GB card
assert.deepEqual([4, 14].map(g => t(g, none)), ["CPU", "TOO_BIG"]);
assert.equal(fitTag(0, cpu), "UNKNOWN"); assert.equal(fitTag(GB, null), "UNKNOWN");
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
console.log("fit tests ok");
