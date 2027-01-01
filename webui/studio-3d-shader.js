// SL Multitasker: MIT-clean procedural Blender shader-script & prompt helper.
// Generates editable Blender 4.x/5.x bpy shader scripts (with a top-level PARAMS dict)
// and structured refinement prompts for coding agents or chat models. Zero external deps.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitasker3DShader = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const PRESETS = {
    brushed_metal: {
      label: "Brushed Metal",
      description: "Fine directional brushed aluminum with subtle oil-smudge roughness breakup.",
      recipe: "anisotropic_brush",
      color: "#b7bec7",
      accent: "#7b8490",
      scale: 8.0,
      roughness: 0.28,
      metallic: 1.0,
      bump: 0.14,
      weathering: 0.25,
      coat: 0.0,
      sheen: 0.0,
      transmission: 0.0,
      ior: 1.5,
    },
    oxidized_copper: {
      label: "Oxidized Copper",
      description: "Warm hammered copper plate with matte turquoise verdigris patina collecting in crevices.",
      recipe: "patina_metal",
      color: "#c26d45",
      accent: "#4f8d7c",
      scale: 4.5,
      roughness: 0.34,
      metallic: 0.92,
      bump: 0.24,
      weathering: 0.52,
      coat: 0.0,
      sheen: 0.0,
      transmission: 0.0,
      ior: 1.5,
    },
    weathered_stone: {
      label: "Weathered Stone",
      description: "Layered sedimentary stone with cracked grains, subtle moss in recesses, and rough pores.",
      recipe: "layered_stone",
      color: "#7a7771",
      accent: "#4c5a3e",
      scale: 3.5,
      roughness: 0.84,
      metallic: 0.0,
      bump: 0.45,
      weathering: 0.48,
      coat: 0.0,
      sheen: 0.0,
      transmission: 0.0,
      ior: 1.5,
    },
    wood_grain: {
      label: "Wood Grain",
      description: "Warm oiled walnut planks with organic wave rings, fine wood pores, and satin sheen.",
      recipe: "wood_grain",
      color: "#7c5234",
      accent: "#3d2515",
      scale: 3.0,
      roughness: 0.52,
      metallic: 0.0,
      bump: 0.22,
      weathering: 0.22,
      coat: 0.18,
      sheen: 0.0,
      transmission: 0.0,
      ior: 1.5,
    },
    glazed_ceramic: {
      label: "Glazed Ceramic",
      description: "Hand-thrown speckled stoneware glaze with glossy clearcoat and soft wheel wobble.",
      recipe: "speckled_glaze",
      color: "#ddd4c4",
      accent: "#6e5c4e",
      scale: 10.0,
      roughness: 0.24,
      metallic: 0.0,
      bump: 0.12,
      weathering: 0.2,
      coat: 0.85,
      sheen: 0.0,
      transmission: 0.0,
      ior: 1.52,
    },
    woven_fabric: {
      label: "Woven Fabric",
      description: "Tightly woven linen cloth with warp-and-weft height detail and soft grazing sheen.",
      recipe: "woven_cloth",
      color: "#6b7385",
      accent: "#454c5c",
      scale: 18.0,
      roughness: 0.88,
      metallic: 0.0,
      bump: 0.32,
      weathering: 0.18,
      coat: 0.0,
      sheen: 0.72,
      transmission: 0.0,
      ior: 1.5,
    },
    wet_concrete: {
      label: "Wet Concrete",
      description: "Troweled urban concrete with damp dark patches, mirror-smooth puddles, and fine grit.",
      recipe: "wet_concrete",
      color: "#6f7276",
      accent: "#3a3d40",
      scale: 4.0,
      roughness: 0.78,
      metallic: 0.0,
      bump: 0.36,
      weathering: 0.55,
      coat: 0.0,
      sheen: 0.0,
      transmission: 0.0,
      ior: 1.5,
    },
    frosted_glass: {
      label: "Frosted Glass",
      description: "Acid-etched translucent glass with micro-frost roughness scatter and subtle tint.",
      recipe: "frosted_glass",
      color: "#d4e6ea",
      accent: "#9bbcc4",
      scale: 12.0,
      roughness: 0.26,
      metallic: 0.0,
      bump: 0.08,
      weathering: 0.15,
      coat: 0.1,
      sheen: 0.0,
      transmission: 0.94,
      ior: 1.48,
    },
  };

  const clamp = (v, lo, hi, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };
  const round = (v, d = 3) => Number(Number(v).toFixed(d));
  const normalizeHex = (h, fallback = "#b7bec7") => {
    const s = String(h || "").trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) return ("#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    return fallback;
  };
  const safeIdentifier = name => {
    const cleaned = String(name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    return cleaned || "procedural_material";
  };
  const pyStr = s => JSON.stringify(String(s ?? ""));
  const hexToRgb255 = hex => {
    const h = normalizeHex(hex).slice(1);
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  };
  const srgbChanToLinear = c => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const hexToLinearRgba = hex => {
    const [r, g, b] = hexToRgb255(hex);
    return [round(srgbChanToLinear(r), 4), round(srgbChanToLinear(g), 4), round(srgbChanToLinear(b), 4), 1.0];
  };

  function normalizeSpec(raw = {}) {
    const presetKey = PRESETS[raw.preset] ? raw.preset : "oxidized_copper";
    const base = PRESETS[presetKey];
    const coord = raw.coord === "UV" ? "UV" : "Object";
    const blender = raw.blender === "3.6" ? "3.6" : "4.x/5.x";
    const name = String(raw.name || base.label).trim().slice(0, 64) || base.label;
    const description = String(raw.description ?? base.description).trim().slice(0, 600) || base.description;
    return {
      preset: presetKey,
      recipe: base.recipe,
      name,
      fileStem: safeIdentifier(name),
      description,
      color: normalizeHex(raw.color, base.color),
      accent: normalizeHex(raw.accent, base.accent),
      scale: round(clamp(raw.scale, 0.25, 40, base.scale), 2),
      roughness: round(clamp(raw.roughness, 0, 1, base.roughness), 2),
      metallic: round(clamp(raw.metallic, 0, 1, base.metallic), 2),
      bump: round(clamp(raw.bump, 0, 1, base.bump), 2),
      weathering: round(clamp(raw.weathering, 0, 1, base.weathering), 2),
      coat: round(clamp(raw.coat, 0, 1, base.coat), 2),
      sheen: round(clamp(raw.sheen, 0, 1, base.sheen), 2),
      transmission: round(clamp(raw.transmission, 0, 1, base.transmission), 2),
      ior: round(clamp(raw.ior, 1.0, 2.5, base.ior), 2),
      coord,
      blender,
    };
  }

  function recipeNodesPy(spec) {
    const coordSocket = spec.coord === "UV" ? "UV" : "Object";
    const common = [
      `    tex_coord = nodes.new("ShaderNodeTexCoord")`,
      `    tex_coord.location = (-1000, 0)`,
      `    mapping = nodes.new("ShaderNodeMapping")`,
      `    mapping.location = (-800, 0)`,
      `    mapping.inputs["Scale"].default_value = (PARAMS["scale"], PARAMS["scale"], PARAMS["scale"])`,
      `    links.new(tex_coord.outputs["${coordSocket}"], mapping.inputs["Vector"])`,
    ];

    switch (spec.recipe) {
      case "anisotropic_brush":
        return [
          ...common,
          `    # Directional brushing: stretch coordinates strongly along one axis.`,
          `    brush_map = nodes.new("ShaderNodeMapping")`,
          `    brush_map.location = (-600, 120)`,
          `    brush_map.inputs["Scale"].default_value = (1.0, 18.0, 1.0)`,
          `    links.new(mapping.outputs["Vector"], brush_map.inputs["Vector"])`,
          `    brush = nodes.new("ShaderNodeTexNoise")`,
          `    brush.location = (-400, 120)`,
          `    brush.inputs["Scale"].default_value = 6.0`,
          `    brush.inputs["Detail"].default_value = 10.0`,
          `    brush.inputs["Roughness"].default_value = 0.65`,
          `    links.new(brush_map.outputs["Vector"], brush.inputs["Vector"])`,
          `    smudge = nodes.new("ShaderNodeTexNoise")`,
          `    smudge.location = (-400, -140)`,
          `    smudge.inputs["Scale"].default_value = 1.6`,
          `    smudge.inputs["Detail"].default_value = 5.0`,
          `    links.new(mapping.outputs["Vector"], smudge.inputs["Vector"])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (-120, 220)`,
          `    col_mix.inputs["A"].default_value = base_rgba`,
          `    col_mix.inputs["B"].default_value = accent_rgba`,
          `    wear_mul = nodes.new("ShaderNodeMath")`,
          `    wear_mul.operation = "MULTIPLY"`,
          `    wear_mul.location = (-260, -20)`,
          `    wear_mul.inputs[1].default_value = PARAMS["weathering"]`,
          `    links.new(smudge.outputs["Fac"], wear_mul.inputs[0])`,
          `    links.new(wear_mul.outputs["Value"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    rough_map = nodes.new("ShaderNodeMapRange")`,
          `    rough_map.location = (-120, -40)`,
          `    rough_map.inputs["To Min"].default_value = max(0.04, PARAMS["roughness"] - 0.12)`,
          `    rough_map.inputs["To Max"].default_value = min(0.95, PARAMS["roughness"] + 0.18 * (0.4 + PARAMS["weathering"]))`,
          `    links.new(brush.outputs["Fac"], rough_map.inputs["Value"])`,
          `    links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (-120, -260)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.004`,
          `    links.new(brush.outputs["Fac"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "patina_metal":
        return [
          ...common,
          `    # Noise + Ambient Occlusion mask drives patina inside crevices and worn spots.`,
          `    noise = nodes.new("ShaderNodeTexNoise")`,
          `    noise.location = (-560, 120)`,
          `    noise.inputs["Scale"].default_value = 2.8`,
          `    noise.inputs["Detail"].default_value = 10.0`,
          `    noise.inputs["Roughness"].default_value = 0.62`,
          `    links.new(mapping.outputs["Vector"], noise.inputs["Vector"])`,
          `    micro = nodes.new("ShaderNodeTexNoise")`,
          `    micro.location = (-560, -180)`,
          `    micro.inputs["Scale"].default_value = 14.0`,
          `    micro.inputs["Detail"].default_value = 6.0`,
          `    links.new(mapping.outputs["Vector"], micro.inputs["Vector"])`,
          `    ao = nodes.new("ShaderNodeAmbientOcclusion")`,
          `    ao.location = (-560, 320)`,
          `    ao.samples = 8`,
          `    ao.inputs["Distance"].default_value = 0.35`,
          `    ao_inv = nodes.new("ShaderNodeMath")`,
          `    ao_inv.operation = "SUBTRACT"`,
          `    ao_inv.location = (-360, 260)`,
          `    ao_inv.inputs[0].default_value = 1.0`,
          `    links.new(ao.outputs["AO"], ao_inv.inputs[1])`,
          `    mask_add = nodes.new("ShaderNodeMath")`,
          `    mask_add.operation = "MULTIPLY_ADD"`,
          `    mask_add.location = (-360, 80)`,
          `    mask_add.inputs[1].default_value = 0.7`,
          `    links.new(ao_inv.outputs["Value"], mask_add.inputs[0])`,
          `    links.new(noise.outputs["Fac"], mask_add.inputs[2])`,
          `    ramp = nodes.new("ShaderNodeValToRGB")`,
          `    ramp.location = (-180, 180)`,
          `    lo = max(0.05, 0.92 - PARAMS["weathering"] * 0.78)`,
          `    ramp.color_ramp.elements[0].position = lo`,
          `    ramp.color_ramp.elements[1].position = min(0.99, lo + 0.16)`,
          `    links.new(mask_add.outputs["Value"], ramp.inputs["Fac"])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (60, 220)`,
          `    col_mix.inputs["A"].default_value = base_rgba`,
          `    col_mix.inputs["B"].default_value = accent_rgba`,
          `    links.new(ramp.outputs["Color"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    met_map = nodes.new("ShaderNodeMapRange")`,
          `    met_map.location = (60, 20)`,
          `    met_map.inputs["To Min"].default_value = PARAMS["metallic"]`,
          `    met_map.inputs["To Max"].default_value = 0.05`,
          `    links.new(ramp.outputs["Color"], met_map.inputs["Value"])`,
          `    links.new(met_map.outputs["Result"], bsdf.inputs["Metallic"])`,
          `    rough_map = nodes.new("ShaderNodeMapRange")`,
          `    rough_map.location = (60, -160)`,
          `    rough_map.inputs["To Min"].default_value = PARAMS["roughness"]`,
          `    rough_map.inputs["To Max"].default_value = 0.88`,
          `    links.new(ramp.outputs["Color"], rough_map.inputs["Value"])`,
          `    links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (60, -340)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.012`,
          `    links.new(micro.outputs["Fac"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "layered_stone":
        return [
          ...common,
          `    vor = nodes.new("ShaderNodeTexVoronoi")`,
          `    vor.location = (-560, 140)`,
          `    vor.feature = "DISTANCE_TO_EDGE"`,
          `    vor.inputs["Scale"].default_value = 2.4`,
          `    links.new(mapping.outputs["Vector"], vor.inputs["Vector"])`,
          `    noise = nodes.new("ShaderNodeTexNoise")`,
          `    noise.location = (-560, -120)`,
          `    noise.inputs["Scale"].default_value = 5.5`,
          `    noise.inputs["Detail"].default_value = 12.0`,
          `    noise.inputs["Roughness"].default_value = 0.72`,
          `    links.new(mapping.outputs["Vector"], noise.inputs["Vector"])`,
          `    cracks = nodes.new("ShaderNodeValToRGB")`,
          `    cracks.location = (-340, 180)`,
          `    cracks.color_ramp.elements[0].position = 0.0`,
          `    cracks.color_ramp.elements[1].position = max(0.06, 0.22 * (0.3 + PARAMS["weathering"]))`,
          `    links.new(vor.outputs["Distance"], cracks.inputs["Fac"])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (-80, 200)`,
          `    col_mix.inputs["A"].default_value = accent_rgba`,
          `    col_mix.inputs["B"].default_value = base_rgba`,
          `    links.new(cracks.outputs["Color"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    rough_map = nodes.new("ShaderNodeMapRange")`,
          `    rough_map.location = (-80, -20)`,
          `    rough_map.inputs["To Min"].default_value = max(0.45, PARAMS["roughness"] - 0.14)`,
          `    rough_map.inputs["To Max"].default_value = min(0.98, PARAMS["roughness"] + 0.12)`,
          `    links.new(noise.outputs["Fac"], rough_map.inputs["Value"])`,
          `    links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    h_mix = nodes.new("ShaderNodeMath")`,
          `    h_mix.operation = "MULTIPLY_ADD"`,
          `    h_mix.location = (-260, -200)`,
          `    h_mix.inputs[1].default_value = 0.45`,
          `    links.new(cracks.outputs["Color"], h_mix.inputs[0])`,
          `    links.new(noise.outputs["Fac"], h_mix.inputs[2])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (-60, -240)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.025`,
          `    links.new(h_mix.outputs["Value"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "wood_grain":
        return [
          ...common,
          `    wood_map = nodes.new("ShaderNodeMapping")`,
          `    wood_map.location = (-600, 80)`,
          `    wood_map.inputs["Scale"].default_value = (1.0, 0.28, 1.0)`,
          `    links.new(mapping.outputs["Vector"], wood_map.inputs["Vector"])`,
          `    wave = nodes.new("ShaderNodeTexWave")`,
          `    wave.location = (-380, 140)`,
          `    wave.wave_type = "RINGS"`,
          `    wave.rings_direction = "Y"`,
          `    wave.wave_profile = "SAW"`,
          `    wave.inputs["Scale"].default_value = 2.6`,
          `    wave.inputs["Distortion"].default_value = 4.2 + PARAMS["weathering"] * 3.0`,
          `    wave.inputs["Detail"].default_value = 8.0`,
          `    links.new(wood_map.outputs["Vector"], wave.inputs["Vector"])`,
          `    pores = nodes.new("ShaderNodeTexNoise")`,
          `    pores.location = (-380, -140)`,
          `    pores.inputs["Scale"].default_value = 28.0`,
          `    pores.inputs["Detail"].default_value = 6.0`,
          `    links.new(wood_map.outputs["Vector"], pores.inputs["Vector"])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (-100, 180)`,
          `    col_mix.inputs["A"].default_value = accent_rgba`,
          `    col_mix.inputs["B"].default_value = base_rgba`,
          `    links.new(wave.outputs["Fac"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    rough_map = nodes.new("ShaderNodeMapRange")`,
          `    rough_map.location = (-100, -20)`,
          `    rough_map.inputs["To Min"].default_value = max(0.15, PARAMS["roughness"] - 0.14)`,
          `    rough_map.inputs["To Max"].default_value = min(0.92, PARAMS["roughness"] + 0.18)`,
          `    links.new(wave.outputs["Fac"], rough_map.inputs["Value"])`,
          `    links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (-100, -240)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.008`,
          `    links.new(pores.outputs["Fac"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "speckled_glaze":
        return [
          ...common,
          `    speck = nodes.new("ShaderNodeTexVoronoi")`,
          `    speck.location = (-520, 140)`,
          `    speck.inputs["Scale"].default_value = 16.0`,
          `    links.new(mapping.outputs["Vector"], speck.inputs["Vector"])`,
          `    wobble = nodes.new("ShaderNodeTexNoise")`,
          `    wobble.location = (-520, -120)`,
          `    wobble.inputs["Scale"].default_value = 2.2`,
          `    wobble.inputs["Detail"].default_value = 3.0`,
          `    links.new(mapping.outputs["Vector"], wobble.inputs["Vector"])`,
          `    ramp = nodes.new("ShaderNodeValToRGB")`,
          `    ramp.location = (-300, 160)`,
          `    ramp.color_ramp.elements[0].position = 0.0`,
          `    ramp.color_ramp.elements[1].position = 0.18 + PARAMS["weathering"] * 0.25`,
          `    links.new(speck.outputs["Distance"], ramp.inputs["Fac"])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (-60, 180)`,
          `    col_mix.inputs["A"].default_value = accent_rgba`,
          `    col_mix.inputs["B"].default_value = base_rgba`,
          `    links.new(ramp.outputs["Color"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    set_input(bsdf, "Roughness", PARAMS["roughness"])`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (-60, -180)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.006`,
          `    links.new(wobble.outputs["Fac"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "woven_cloth":
        return [
          ...common,
          `    warp = nodes.new("ShaderNodeTexWave")`,
          `    warp.location = (-520, 180)`,
          `    warp.wave_type = "BANDS"`,
          `    warp.bands_direction = "X"`,
          `    warp.inputs["Scale"].default_value = 4.0`,
          `    warp.inputs["Distortion"].default_value = 0.4 + PARAMS["weathering"] * 1.2`,
          `    links.new(mapping.outputs["Vector"], warp.inputs["Vector"])`,
          `    weft = nodes.new("ShaderNodeTexWave")`,
          `    weft.location = (-520, -80)`,
          `    weft.wave_type = "BANDS"`,
          `    weft.bands_direction = "Y"`,
          `    weft.inputs["Scale"].default_value = 4.0`,
          `    weft.inputs["Distortion"].default_value = 0.4 + PARAMS["weathering"] * 1.2`,
          `    links.new(mapping.outputs["Vector"], weft.inputs["Vector"])`,
          `    weave = nodes.new("ShaderNodeMath")`,
          `    weave.operation = "MULTIPLY"`,
          `    weave.location = (-280, 60)`,
          `    links.new(warp.outputs["Fac"], weave.inputs[0])`,
          `    links.new(weft.outputs["Fac"], weave.inputs[1])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (-80, 180)`,
          `    col_mix.inputs["A"].default_value = accent_rgba`,
          `    col_mix.inputs["B"].default_value = base_rgba`,
          `    links.new(weave.outputs["Value"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    set_input(bsdf, "Roughness", PARAMS["roughness"])`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (-80, -180)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.006`,
          `    links.new(weave.outputs["Value"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "wet_concrete":
        return [
          ...common,
          `    macro = nodes.new("ShaderNodeTexNoise")`,
          `    macro.location = (-560, 160)`,
          `    macro.inputs["Scale"].default_value = 1.4`,
          `    macro.inputs["Detail"].default_value = 8.0`,
          `    macro.inputs["Roughness"].default_value = 0.6`,
          `    links.new(mapping.outputs["Vector"], macro.inputs["Vector"])`,
          `    grit = nodes.new("ShaderNodeTexNoise")`,
          `    grit.location = (-560, -120)`,
          `    grit.inputs["Scale"].default_value = 18.0`,
          `    grit.inputs["Detail"].default_value = 12.0`,
          `    grit.inputs["Roughness"].default_value = 0.78`,
          `    links.new(mapping.outputs["Vector"], grit.inputs["Vector"])`,
          `    puddles = nodes.new("ShaderNodeValToRGB")`,
          `    puddles.location = (-340, 160)`,
          `    wet_edge = max(0.08, 0.85 - PARAMS["weathering"] * 0.65)`,
          `    puddles.color_ramp.elements[0].position = wet_edge`,
          `    puddles.color_ramp.elements[1].position = min(0.99, wet_edge + 0.14)`,
          `    links.new(macro.outputs["Fac"], puddles.inputs["Fac"])`,
          `    col_mix = nodes.new("ShaderNodeMix")`,
          `    col_mix.data_type = "RGBA"`,
          `    col_mix.location = (-80, 200)`,
          `    col_mix.inputs["A"].default_value = base_rgba`,
          `    col_mix.inputs["B"].default_value = accent_rgba`,
          `    links.new(puddles.outputs["Color"], col_mix.inputs["Factor"])`,
          `    links.new(col_mix.outputs["Result"], bsdf.inputs["Base Color"])`,
          `    rough_map = nodes.new("ShaderNodeMapRange")`,
          `    rough_map.location = (-80, 0)`,
          `    rough_map.inputs["To Min"].default_value = PARAMS["roughness"]`,
          `    rough_map.inputs["To Max"].default_value = 0.06`,
          `    links.new(puddles.outputs["Color"], rough_map.inputs["Value"])`,
          `    links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    dry_mask = nodes.new("ShaderNodeMath")`,
          `    dry_mask.operation = "SUBTRACT"`,
          `    dry_mask.location = (-260, -180)`,
          `    dry_mask.inputs[0].default_value = 1.0`,
          `    links.new(puddles.outputs["Color"], dry_mask.inputs[1])`,
          `    bump_str = nodes.new("ShaderNodeMath")`,
          `    bump_str.operation = "MULTIPLY"`,
          `    bump_str.location = (-100, -180)`,
          `    bump_str.inputs[1].default_value = PARAMS["bump"]`,
          `    links.new(dry_mask.outputs["Value"], bump_str.inputs[0])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (80, -180)`,
          `    bump.inputs["Distance"].default_value = 0.015`,
          `    links.new(bump_str.outputs["Value"], bump.inputs["Strength"])`,
          `    links.new(grit.outputs["Fac"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];

      case "frosted_glass":
      default:
        return [
          ...common,
          `    frost = nodes.new("ShaderNodeTexNoise")`,
          `    frost.location = (-480, 120)`,
          `    frost.inputs["Scale"].default_value = 24.0`,
          `    frost.inputs["Detail"].default_value = 8.0`,
          `    frost.inputs["Roughness"].default_value = 0.55`,
          `    links.new(mapping.outputs["Vector"], frost.inputs["Vector"])`,
          `    set_input(bsdf, "Base Color", base_rgba)`,
          `    set_input(bsdf, "Metallic", PARAMS["metallic"])`,
          `    rough_map = nodes.new("ShaderNodeMapRange")`,
          `    rough_map.location = (-140, 20)`,
          `    rough_map.inputs["To Min"].default_value = max(0.02, PARAMS["roughness"] - 0.08)`,
          `    rough_map.inputs["To Max"].default_value = min(0.85, PARAMS["roughness"] + 0.14 * (0.5 + PARAMS["weathering"]))`,
          `    links.new(frost.outputs["Fac"], rough_map.inputs["Value"])`,
          `    links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])`,
          `    bump = nodes.new("ShaderNodeBump")`,
          `    bump.location = (-140, -180)`,
          `    bump.inputs["Strength"].default_value = PARAMS["bump"]`,
          `    bump.inputs["Distance"].default_value = 0.002`,
          `    links.new(frost.outputs["Fac"], bump.inputs["Height"])`,
          `    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])`,
        ];
    }
  }

  function buildBlenderScript(raw = {}) {
    const s = normalizeSpec(raw);
    const coatSocket = s.blender === "3.6" ? ["Clearcoat", "Coat Weight"] : ["Coat Weight", "Clearcoat"];
    const sheenSocket = s.blender === "3.6" ? ["Sheen", "Sheen Weight"] : ["Sheen Weight", "Sheen"];
    const transSocket = s.blender === "3.6" ? ["Transmission", "Transmission Weight"] : ["Transmission Weight", "Transmission"];
    const lines = [
      `# SPDX-License-Identifier: MIT`,
      `# Procedural Blender shader: ${s.name.replace(/[\r\n]+/g, " ")}`,
      `# Target: Blender ${s.blender} | Coordinates: ${s.coord}`,
      `# Run inside Blender's Scripting tab (or via: blender --background --python ${s.fileStem}_shader.py)`,
      ``,
      `import bpy`,
      ``,
      `# Editable parameters — tweak values here and re-run to iterate quickly.`,
      `PARAMS = {`,
      `    "name": ${pyStr(s.name)},`,
      `    "base_color_hex": ${pyStr(s.color)},`,
      `    "accent_color_hex": ${pyStr(s.accent)},`,
      `    "scale": ${s.scale},`,
      `    "roughness": ${s.roughness},`,
      `    "metallic": ${s.metallic},`,
      `    "bump": ${s.bump},`,
      `    "weathering": ${s.weathering},`,
      `    "coat": ${s.coat},`,
      `    "sheen": ${s.sheen},`,
      `    "transmission": ${s.transmission},`,
      `    "ior": ${s.ior},`,
      `}`,
      ``,
      ``,
      `def srgb_to_linear(c):`,
      `    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4`,
      ``,
      ``,
      `def hex_to_linear_rgba(hex_code):`,
      `    h = hex_code.lstrip("#")`,
      `    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))`,
      `    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), 1.0)`,
      ``,
      ``,
      `def set_input(node, names, value):`,
      `    candidates = (names,) if isinstance(names, str) else names`,
      `    for name in candidates:`,
      `        if name in node.inputs:`,
      `            node.inputs[name].default_value = value`,
      `            return True`,
      `    return False`,
      ``,
      ``,
      `def build_material(apply_to_active=True):`,
      `    mat = bpy.data.materials.get(PARAMS["name"]) or bpy.data.materials.new(name=PARAMS["name"])`,
      `    mat.use_nodes = True`,
      `    nodes = mat.node_tree.nodes`,
      `    links = mat.node_tree.links`,
      `    nodes.clear()`,
      ``,
      `    out = nodes.new("ShaderNodeOutputMaterial")`,
      `    out.location = (620, 0)`,
      `    bsdf = nodes.new("ShaderNodeBsdfPrincipled")`,
      `    bsdf.location = (320, 0)`,
      `    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])`,
      ``,
      `    base_rgba = hex_to_linear_rgba(PARAMS["base_color_hex"])`,
      `    accent_rgba = hex_to_linear_rgba(PARAMS["accent_color_hex"])`,
      `    set_input(bsdf, "IOR", PARAMS["ior"])`,
      ...(s.coat > 0 ? [`    set_input(bsdf, ${JSON.stringify(coatSocket).replace(/"/g, "'")}, PARAMS["coat"])`, `    set_input(bsdf, ("Coat Roughness", "Clearcoat Roughness"), 0.08)`] : []),
      ...(s.sheen > 0 ? [`    set_input(bsdf, ${JSON.stringify(sheenSocket).replace(/"/g, "'")}, PARAMS["sheen"])`] : []),
      ...(s.transmission > 0 ? [`    set_input(bsdf, ${JSON.stringify(transSocket).replace(/"/g, "'")}, PARAMS["transmission"])`] : []),
      ``,
      ...recipeNodesPy(s),
      ``,
      `    if apply_to_active and bpy.context.active_object and bpy.context.active_object.type == "MESH":`,
      `        obj = bpy.context.active_object`,
      `        if obj.data.materials:`,
      `            obj.data.materials[0] = mat`,
      `        else:`,
      `            obj.data.materials.append(mat)`,
      `    return mat`,
      ``,
      ``,
      `if __name__ == "__main__":`,
      `    build_material()`,
      ``,
    ];
    return lines.join("\n");
  }

  function buildAgentPrompt(raw = {}) {
    const s = normalizeSpec(raw);
    const presetLabel = PRESETS[s.preset]?.label || "Custom";
    const baseLin = hexToLinearRgba(s.color);
    const accentLin = hexToLinearRgba(s.accent);
    const extras = [];
    if (s.coat > 0) extras.push(`coat ${s.coat}`);
    if (s.sheen > 0) extras.push(`sheen ${s.sheen}`);
    if (s.transmission > 0) extras.push(`transmission ${s.transmission} (IOR ${s.ior})`);

    return [
      `Write a clean, MIT-licensed standalone Blender ${s.blender} Python script (\`${s.fileStem}_shader.py\`) that builds a 100% procedural Cycles/EEVEE material named "${s.name}" (no image textures, no external downloads).`,
      ``,
      `### Target Look`,
      `- Base family: ${presetLabel}`,
      `- Description: ${s.description}`,
      `- Primary color: ${s.color} (linear RGBA ≈ ${baseLin.join(", ")})`,
      `- Secondary / crevice color: ${s.accent} (linear RGBA ≈ ${accentLin.join(", ")})`,
      `- Coordinates: ${s.coord} (scale ${s.scale})`,
      `- BSDF targets: roughness ${s.roughness}, metallic ${s.metallic}, bump ${s.bump}, weathering ${s.weathering}${extras.length ? ", " + extras.join(", ") : ""}`,
      ``,
      `### Script Structure Rules`,
      `1. Put every continuous artistic knob in a single top-level \`PARAMS\` dictionary so values can be tuned cleanly without rewriting node wiring.`,
      `2. Convert hex colors from sRGB to linear RGBA before assigning \`Base Color\` or \`Mix\` sockets.`,
      `3. Use Blender ${s.blender} \`Principled BSDF\` socket names (${s.blender === "3.6" ? "Clearcoat, Sheen, Transmission" : "Coat Weight, Sheen Weight, Transmission Weight, Specular IOR Level"}) through a safe \`set_input()\` helper.`,
      `4. Layer the shader cleanly: (a) coordinate mapping, (b) macro pattern variation, (c) micro detail / pores / grain, (d) crevice or edge weathering mask, (e) roughness + bump + BSDF response.`,
      `5. Lay out node positions cleanly left-to-right, avoid unused nodes, and attach the material to \`bpy.context.active_object\` when it is a mesh.`,
      ``,
      `### Visual Critique & Refinement Loop (Run if you have Blender CLI access)`,
      `1. Render a shader ball (or beveled sphere + flat swatch plane) under neutral softbox lighting from two angles: front 3/4 and grazing backlight.`,
      `2. Check four things: silhouette readability at grazing angle, specular/roughness breakup (no uniform plastic shine), macro-vs-micro pattern scale, and crevice/weathering placement.`,
      `3. Tighten \`PARAMS\` values first (roughness range, bump distance, weathering threshold); only change node topology if the pattern structure itself looks wrong.`,
      `4. Re-render and confirm the final script runs cleanly with \`blender --background --python ${s.fileStem}_shader.py\`.`,
      ``,
      `### Starting Reference Script`,
      `\`\`\`python`,
      buildBlenderScript(s).trimEnd(),
      `\`\`\``,
    ].join("\n");
  }

  const shared = { PRESETS, normalizeSpec, safeIdentifier, hexToLinearRgba, buildBlenderScript, buildAgentPrompt };
  if (typeof document === "undefined") return shared;

  // ---------- Page ----------
  const $ = id => document.getElementById(id);
  if (!$("t3-shader")) return shared;

  const PREFS = "sl_multitasker_3d_shader";
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const toast = msg => root.SLMultitasker?.toast?.(msg);

  let mode = "prompt";
  let state = normalizeSpec(load(PREFS, {}));

  const swatchEl = $("t3s-swatch");
  const outEl = $("t3s-out");
  const modalOutEl = $("t3s-box-out");
  const modalEl = $("t3s-box");

  // Fill preset dropdown safely without innerHTML.
  const presetSel = $("t3s-preset");
  presetSel.textContent = "";
  for (const [key, p] of Object.entries(PRESETS)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = p.label;
    presetSel.appendChild(opt);
  }

  function syncInputs() {
    presetSel.value = state.preset;
    $("t3s-name").value = state.name;
    $("t3s-desc").value = state.description;
    $("t3s-color").value = state.color;
    $("t3s-accent").value = state.accent;
    $("t3s-scale").value = state.scale;
    $("t3s-rough").value = state.roughness;
    $("t3s-metal").value = state.metallic;
    $("t3s-bump").value = state.bump;
    $("t3s-wear").value = state.weathering;
    $("t3s-coord").value = state.coord;
    $("t3s-blender").value = state.blender;
    updateReadouts();
  }

  function updateReadouts() {
    $("t3s-scale-v").textContent = String(state.scale);
    $("t3s-rough-v").textContent = state.roughness.toFixed(2);
    $("t3s-metal-v").textContent = state.metallic.toFixed(2);
    $("t3s-bump-v").textContent = state.bump.toFixed(2);
    $("t3s-wear-v").textContent = state.weathering.toFixed(2);
    const specAlpha = (0.18 + (1 - state.roughness) * 0.52).toFixed(2);
    const specSize = Math.round(16 + state.roughness * 42);
    swatchEl.style.setProperty("--sw-a", state.color);
    swatchEl.style.setProperty("--sw-b", state.accent);
    swatchEl.style.setProperty("--sw-spec", `rgba(255,255,255,${specAlpha})`);
    swatchEl.style.setProperty("--sw-size", `${specSize}%`);
    swatchEl.style.setProperty("--sw-metal", String(Math.round(state.metallic * 100)) + "%");
    swatchEl.title = `${state.name} · ${state.color} / ${state.accent}`;
  }

  function activeText(which = mode) {
    return which === "script" ? buildBlenderScript(state) : buildAgentPrompt(state);
  }

  function render() {
    store(PREFS, state);
    updateReadouts();
    document.querySelectorAll("#t3s-mode button, #t3s-box-mode button").forEach(b => {
      b.setAttribute("aria-pressed", b.dataset.t3sm === mode ? "true" : "false");
    });
    const text = activeText();
    outEl.value = text;
    if (modalOutEl) modalOutEl.value = text;
    if ($("t3s-box-title")) $("t3s-box-title").textContent = `${state.name} — ${mode === "script" ? "Blender Python" : "Agent Prompt"}`;
  }

  function readInputs() {
    state = normalizeSpec({
      ...state,
      preset: presetSel.value,
      name: $("t3s-name").value,
      description: $("t3s-desc").value,
      color: $("t3s-color").value,
      accent: $("t3s-accent").value,
      scale: $("t3s-scale").value,
      roughness: $("t3s-rough").value,
      metallic: $("t3s-metal").value,
      bump: $("t3s-bump").value,
      weathering: $("t3s-wear").value,
      coord: $("t3s-coord").value,
      blender: $("t3s-blender").value,
    });
    render();
  }

  function applyPreset(key) {
    const p = PRESETS[key];
    if (!p) return;
    state = normalizeSpec({ ...p, preset: key, name: p.label, coord: state.coord, blender: state.blender });
    syncInputs();
    render();
  }

  async function copyText(which = mode) {
    const text = activeText(which);
    try {
      await navigator.clipboard.writeText(text);
      toast(which === "script" ? "Copied Blender Python script." : "Copied shader prompt.");
    } catch {
      const target = modalEl?.open ? modalOutEl : outEl;
      target.focus();
      target.select();
      toast("Selected output — press Ctrl+C to copy.");
    }
  }

  function downloadScript() {
    const blob = new Blob([buildBlenderScript(state)], { type: "text/x-python;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.fileStem}_shader.py`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Saved ${state.fileStem}_shader.py`);
  }

  presetSel.addEventListener("change", () => applyPreset(presetSel.value));
  for (const id of ["t3s-name", "t3s-desc", "t3s-color", "t3s-accent", "t3s-scale", "t3s-rough", "t3s-metal", "t3s-bump", "t3s-wear", "t3s-coord", "t3s-blender"]) {
    $(id).addEventListener("input", readInputs);
    $(id).addEventListener("change", readInputs);
  }
  const onMode = e => {
    const b = e.target.closest("[data-t3sm]");
    if (!b) return;
    mode = b.dataset.t3sm;
    render();
  };
  $("t3s-mode").addEventListener("click", onMode);
  $("t3s-box-mode").addEventListener("click", onMode);
  $("t3s-copy").addEventListener("click", () => copyText(mode));
  $("t3s-box-copy").addEventListener("click", () => copyText(mode));
  $("t3s-dl").addEventListener("click", downloadScript);
  $("t3s-box-dl").addEventListener("click", downloadScript);
  $("t3s-expand").addEventListener("click", () => { render(); modalEl.showModal(); });
  $("t3s-reset").addEventListener("click", () => applyPreset(state.preset));

  syncInputs();
  render();
  return shared;
});
