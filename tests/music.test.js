// The parts of the Music tab that work without a page.
const assert = require("assert"), m = require("../webui/studio-music.js");

for (const video of [undefined, "clip.mp4 [temp]"]) {
  const g = m.buildMusicGraph({ file: "f", caption: "Piano", seconds: 5, seed: 7, prefix: "slmusic_0123456789ab", video });
  for (const [id, node] of Object.entries(g)) for (const v of Object.values(node.inputs)) if (Array.isArray(v)) assert.ok(g[v[0]], `${id} uses ${v[0]}, which isn't there`);
  assert.strictEqual(g.song.inputs.filename_prefix, "slmusic_0123456789ab");
  assert.strictEqual("video" in g, Boolean(video), "the helper reads the output of the node named video");
}
assert.strictEqual(m.videoFile({ filename: "a.mp4", subfolder: "video", type: "temp" }), "video/a.mp4 [temp]");
assert.strictEqual(m.videoFile({ filename: "a.mp4" }), "a.mp4 [output]");
assert.strictEqual(m.themeText({ name: "Ada", tagline: "Fixes clocks. " }), "Instrumental theme music for Ada. Fixes clocks.");
assert.deepStrictEqual([5.0625, 30, 9999, 0.1].map(m.wholeFrames), [5.08, 30, 600, 1]);
assert.deepStrictEqual([5.0625, 125].map(m.clock), ["5.1 seconds", "2:05 minutes"]);
console.log("music ok");
