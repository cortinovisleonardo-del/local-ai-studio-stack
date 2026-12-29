// The parts of the 3D tab that work without a page.
const assert = require("assert"), t = require("../webui/studio-3d.js");

const files = { model: "m", vision: "v", shapeVae: "s", colourVae: "c", background: "b" };
for (const quality of Object.keys(t.QUALITY)) for (const model of ["trellis_2_turbo_int8_convrot.safetensors", "trellis_2_bf16.safetensors"]) {
  const g = t.buildModelGraph({ image: "a.png", files: { ...files, model }, quality, seed: 7, prefix: "slm3d_0123456789ab" });
  for (const [id, node] of Object.entries(g)) for (const v of Object.values(node.inputs)) if (Array.isArray(v)) assert.ok(g[v[0]], `${quality}: ${id} uses ${v[0]}, which isn't there`);
  assert.strictEqual(g.save.inputs.filename_prefix, "slm3d_0123456789ab");
  assert.deepStrictEqual([g.shape.inputs.steps, g.shape.inputs.cfg], /turbo/.test(model) ? [4, 1] : [20, 7.5]);
  assert.strictEqual("detail" in g, quality !== "fast");
}

assert.match(t.textPrompt("A red dragon. "), /^A red dragon, single subject/);
assert.deepStrictEqual(t.missingFiles(files), []);
assert.strictEqual(t.missingFiles().length, 5);
assert.deepStrictEqual(t.missingFiles({ ...files, vision: "" }).map(f => f.subfolder), ["clip_vision"]);

assert.match(t.explain("['execution_error', {'exception_message': 'Allocation on device', 'x': 1}]"), /ran out of memory/);
assert.strictEqual(t.explain("['execution_error', {'exception_message': 'No voxels found\\n'}]"), "ComfyUI stopped: No voxels found");

const all = ["car/body.obj", "car/tex/Paint.PNG", "car/old/paint.png"].map(path => ({ path }));
assert.strictEqual(t.findFile(all, "C:\\Users\\me\\paint.png").path, "car/tex/Paint.PNG");
assert.strictEqual(t.findFile(all, "./old/paint.png").path, "car/old/paint.png");
assert.strictEqual(t.findFile(all, "missing%20one.png"), null);

assert.strictEqual(t.plainName("models/my_red__car.v2.glb"), "my red car.v2");
assert.strictEqual(t.printLength(1.7), 100);
assert.strictEqual(t.printLength(42.13), 42.1);
console.log("3d ok");
