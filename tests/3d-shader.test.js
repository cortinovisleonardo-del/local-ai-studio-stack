// Pure-JS and Python-syntax tests for the procedural Blender shader helper.
const assert = require("assert");
const { spawnSync } = require("child_process");
const s = require("../webui/studio-3d-shader.js");

const presetKeys = Object.keys(s.PRESETS);
assert.ok(presetKeys.length >= 6, "expected at least 6 starter presets");

// Check sRGB -> linear math
assert.deepStrictEqual(s.hexToLinearRgba("#000000"), [0, 0, 0, 1]);
assert.deepStrictEqual(s.hexToLinearRgba("#ffffff"), [1, 1, 1, 1]);
assert.strictEqual(s.safeIdentifier("Weathered Copper #2!"), "weathered_copper_2");
assert.strictEqual(s.safeIdentifier("   "), "procedural_material");

for (const key of presetKeys) {
  for (const coord of ["Object", "UV"]) {
    const py = s.buildBlenderScript({ preset: key, coord, blender: "4.x/5.x" });
    assert.ok(py.startsWith("# SPDX-License-Identifier: MIT"), `${key}: missing MIT header`);
    assert.ok(py.includes(`tex_coord.outputs["${coord}"]`), `${key}: missing ${coord} coord`);
    assert.ok(py.includes("PARAMS = {"), `${key}: missing PARAMS dict`);
    assert.ok(py.includes("ShaderNodeBsdfPrincipled"), `${key}: missing Principled BSDF`);

    const check = spawnSync("python3", ["-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: py, encoding: "utf8" });
    assert.strictEqual(check.status, 0, `${key} (${coord}) invalid Python: ${check.stderr}`);
  }

  const prompt = s.buildAgentPrompt({ preset: key });
  assert.ok(prompt.includes("PARAMS"), `${key}: prompt should ask for PARAMS dict`);
  assert.ok(prompt.includes("```python"), `${key}: prompt should include starting reference script`);
  assert.ok(prompt.includes("grazing"), `${key}: prompt should include grazing-angle critique step`);
}

// Adversarial escaping & Blender 3.6 socket ordering
const weird = {
  preset: "oxidized_copper",
  name: `Copper "Test"\n''' # inject`,
  description: `Patina with \\slashes\\ and "quotes"`,
  color: "#abc",
  accent: "not-a-color",
  scale: -5,
  roughness: 9,
  metallic: "bad",
  blender: "3.6",
  coat: 0.4,
  sheen: 0.2,
  transmission: 0.1,
};
const norm = s.normalizeSpec(weird);
assert.strictEqual(norm.color, "#aabbcc");
assert.strictEqual(norm.accent, s.PRESETS.oxidized_copper.accent);
assert.strictEqual(norm.scale, 0.25);
assert.strictEqual(norm.roughness, 1);
assert.strictEqual(norm.metallic, s.PRESETS.oxidized_copper.metallic);

const weirdPy = s.buildBlenderScript(weird);
assert.ok(weirdPy.includes("['Clearcoat','Coat Weight']"), "3.6 should prefer Clearcoat socket name");
assert.ok(weirdPy.includes("['Sheen','Sheen Weight']"), "3.6 should prefer Sheen socket name");
assert.ok(weirdPy.includes("['Transmission','Transmission Weight']"), "3.6 should prefer Transmission socket name");
const weirdCheck = spawnSync("python3", ["-c", "import ast, sys; ast.parse(sys.stdin.read())"], { input: weirdPy, encoding: "utf8" });
assert.strictEqual(weirdCheck.status, 0, `escaped script invalid Python: ${weirdCheck.stderr}`);

console.log("3d-shader ok");
