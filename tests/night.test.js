const assert = require("assert");
const { summary, took, isNews } = require("../webui/studio-night.js");

const job = (kind, state, results = []) => ({ kind, state, results });
const pic = { filename: "night_1.png", model: "sdxl.safetensors" };
const jobs = [job("picture", "done", [pic, pic]), job("3d", "done", [pic, { model: "Chair" }]), job("speed", "done", [{ speed: {} }]), job("picture", "failed", [])];
assert.strictEqual(summary(jobs), "2 pictures, 1 model in 3D, 1 speed test and 1 failed", "the picture behind a 3D model isn't counted");
assert.strictEqual(summary([jobs[0]]), "2 pictures");
assert.strictEqual(summary([job("picture", "waiting")]), "Nothing finished");

assert.deepStrictEqual([20e3, 60e3, 45 * 60e3, 200 * 60e3].map(took), ["less than a minute", "1 minute", "45 minutes", "3 h 20 min"]);

const night = { running: false, ended: 100, jobs };
assert.ok(isNews(night, 50));
assert.ok(!isNews(night, 100), "seen before");
assert.ok(!isNews({ ...night, running: true }, 50));
assert.ok(!isNews({ ...night, jobs: [job("picture", "waiting")] }, 50), "stopped before anything was made");
console.log("night ok");
