const assert = require("assert");
const tools = require("../webui/studio-comfy-tools.js");
const graph = require("../webui/studio-comfy-graph.js");

function makePng(chunks) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1, 0);
  ihdrData.writeUInt32BE(1, 4);
  ihdrData[8] = 8; ihdrData[9] = 2;
  const allChunks = [{ type: "IHDR", data: ihdrData }, ...chunks];
  const parts = [sig];
  for (const { type, data } of allChunks) {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    parts.push(lenBuf, typeBuf, data, crcBuf);
  }
  const iendLen = Buffer.alloc(4);
  const iendType = Buffer.from("IEND", "ascii");
  const iendCrc = Buffer.alloc(4);
  parts.push(iendLen, iendType, iendCrc);
  const full = Buffer.concat(parts);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

// 1. compileStudioWorkflow — missing checkpoint throws
assert.throws(() => tools.compileStudioWorkflow({}), /checkpoint/i);

// 2. compileStudioWorkflow — full studio graph with LoRA chain, VAE, CLIP skip, batch, ControlNet, inpaint, upscale
{
  const { graph: g, seed } = tools.compileStudioWorkflow({
    checkpoint: "pony/animagine.safetensors",
    vae: "sdxl_vae.safetensors",
    clipSkip: 2,
    batchSize: 3,
    width: 832,
    height: 1216,
    steps: 28,
    cfg: 6.5,
    sampler: "dpmpp_2m",
    scheduler: "karras",
    seed: 12345,
    prompt: "1girl, solo",
    negative: "lowres",
    loras: [
      { name: "style_a.safetensors", strengthModel: 0.7, strengthClip: 0.6, enabled: true },
      { name: "disabled.safetensors", strengthModel: 1.0, enabled: false },
      { name: "detail_b.safetensors", strengthModel: 0.4, enabled: true },
    ],
    controlNet: { enabled: true, model: "cn_canny.safetensors", imageName: "canny.png", strength: 0.85, startPercent: 0.1, endPercent: 0.9 },
    img2img: { enabled: true, imageName: "init.png", hasMask: true, maskGrow: 10 },
    denoise: 0.62,
    upscale: { enabled: true, model: "4x-UltraSharp.pth" },
  });
  assert.strictEqual(seed, 12345);
  const byType = t => Object.entries(g).filter(([, n]) => n.class_type === t);
  assert.strictEqual(byType("CheckpointLoaderSimple").length, 1);
  assert.strictEqual(byType("VAELoader").length, 1);
  const loras = byType("LoraLoader");
  assert.strictEqual(loras.length, 2, "disabled LoRA should be skipped");
  assert.deepStrictEqual(loras[1][1].inputs.model, [loras[0][0], 0], "second LoRA should chain from first");
  assert.strictEqual(byType("CLIPSetLastLayer")[0][1].inputs.stop_at_clip_layer, -2);
  assert.strictEqual(byType("ControlNetApplyAdvanced").length, 1);
  assert.strictEqual(byType("VAEEncodeForInpaint")[0][1].inputs.grow_mask_by, 10);
  assert.strictEqual(byType("KSampler")[0][1].inputs.denoise, 0.62);
  assert.strictEqual(byType("UpscaleModelLoader")[0][1].inputs.model_name, "4x-UltraSharp.pth");
  assert.strictEqual(byType("ImageUpscaleWithModel").length, 1);
  const saveNode = byType("SaveImage")[0][1];
  const upId = byType("ImageUpscaleWithModel")[0][0];
  assert.deepStrictEqual(saveNode.inputs.images, [upId, 0]);
}

// 3. compileStudioWorkflow — txt2img uses EmptyLatentImage with batch and denoise=1
{
  const { graph: g } = tools.compileStudioWorkflow({
    checkpoint: "model.safetensors",
    batchSize: 4,
    width: 768,
    height: 1024,
    denoise: 0.4,
    prompt: "sunset",
  });
  const lat = Object.values(g).find(n => n.class_type === "EmptyLatentImage");
  assert.strictEqual(lat.inputs.batch_size, 4);
  const ks = Object.values(g).find(n => n.class_type === "KSampler");
  assert.strictEqual(ks.inputs.denoise, 1);
}

// 4. compileStudioWorkflow — img2img without mask uses VAEEncode
{
  const { graph: g } = tools.compileStudioWorkflow({
    checkpoint: "model.safetensors",
    img2img: { enabled: true, imageName: "photo.png", hasMask: false },
    denoise: 0.55,
  });
  assert.ok(Object.values(g).some(n => n.class_type === "VAEEncode"));
  assert.ok(!Object.values(g).some(n => n.class_type === "VAEEncodeForInpaint"));
  const ks = Object.values(g).find(n => n.class_type === "KSampler");
  assert.strictEqual(ks.inputs.denoise, 0.55);
}

// 5. parsePngMetadata — ComfyUI tEXt prompt chunk
{
  const { graph: sampleGraph } = tools.compileStudioWorkflow({
    checkpoint: "sdxl.safetensors",
    prompt: "silver hair, moonlit city",
    negative: "blurry",
    steps: 30,
    cfg: 7.5,
    seed: 99,
    width: 1024,
    height: 768,
    sampler: "euler_ancestral",
    scheduler: "sgm_uniform",
    loras: [{ name: "glow.safetensors", strengthModel: 0.5 }],
  });
  const buf = makePng([
    { type: "tEXt", data: Buffer.from(`prompt\0${JSON.stringify(sampleGraph)}`, "utf8") },
  ]);
  const meta = tools.parsePngMetadata(buf);
  assert.strictEqual(meta.ok, true);
  assert.strictEqual(meta.parsed.checkpoint, "sdxl.safetensors");
  assert.strictEqual(meta.parsed.positive, "silver hair, moonlit city");
  assert.strictEqual(meta.parsed.negative, "blurry");
  assert.strictEqual(meta.parsed.steps, 30);
  assert.strictEqual(meta.parsed.cfg, 7.5);
  assert.strictEqual(meta.parsed.seed, 99);
  assert.strictEqual(meta.parsed.width, 1024);
  assert.strictEqual(meta.parsed.height, 768);
  assert.strictEqual(meta.parsed.sampler, "euler_ancestral");
  assert.strictEqual(meta.parsed.scheduler, "sgm_uniform");
  assert.strictEqual(meta.parsed.loras.length, 1);
  assert.strictEqual(meta.parsed.loras[0].name, "glow.safetensors");
}

// 6. parsePngMetadata — A1111 parameters text & iTXt
{
  const a1111 = [
    "1boy, rooftop, sunset",
    "Negative prompt: bad hands, watermark",
    "Steps: 22, Sampler: DPM++ 2M, Schedule type: Karras, CFG scale: 6.0, Seed: 777, Size: 832x1216, Model: epicRealism",
  ].join("\n");
  const parsed = tools.parseA1111Parameters(a1111);
  assert.strictEqual(parsed.positive, "1boy, rooftop, sunset");
  assert.strictEqual(parsed.negative, "bad hands, watermark");
  assert.strictEqual(parsed.steps, 22);
  assert.strictEqual(parsed.cfg, 6);
  assert.strictEqual(parsed.seed, 777);
  assert.strictEqual(parsed.width, 832);
  assert.strictEqual(parsed.height, 1216);
  assert.strictEqual(parsed.sampler, "DPM++ 2M");
  assert.strictEqual(parsed.scheduler, "Karras");
  assert.strictEqual(parsed.checkpoint, "epicRealism");

  const itxtData = Buffer.concat([
    Buffer.from("parameters\0", "utf8"),
    Buffer.from([0, 0]),
    Buffer.from("\0\0", "utf8"),
    Buffer.from(a1111, "utf8"),
  ]);
  const meta = tools.parsePngMetadata(makePng([{ type: "iTXt", data: itxtData }]));
  assert.strictEqual(meta.ok, true);
  assert.strictEqual(meta.parsed.seed, 777);
}

// 7. parsePngMetadata — invalid bytes & empty PNG
{
  const bad = tools.parsePngMetadata(new TextEncoder().encode("not a png").buffer);
  assert.strictEqual(bad.ok, false);
  const empty = tools.parsePngMetadata(makePng([]));
  assert.strictEqual(empty.ok, false);
  assert.match(empty.error, /no comfyui/i);
}

// 8. Danbooru tag token helpers
{
  const t1 = tools.getPromptTokenAtCursor("1girl, blue_h", 13);
  assert.strictEqual(t1.token, "blue_h");
  assert.strictEqual(t1.start, 7);
  assert.strictEqual(t1.end, 13);

  const r1 = tools.replacePromptToken("1girl, blue_h", t1.start, t1.end, "blue_hair");
  assert.strictEqual(r1.text, "1girl, blue hair, ");
  assert.strictEqual(r1.cursor, r1.text.length);

  const t2 = tools.getPromptTokenAtCursor("1girl, (bl", 10);
  assert.strictEqual(t2.token, "bl");
  const r2 = tools.replacePromptToken("1girl, (bl, smile", t2.start, t2.end, "blush");
  assert.strictEqual(r2.text, "1girl, (blush, smile");
}

// 9. studio-comfy-graph.js — links, auto-layout, round-trip
{
  assert.strictEqual(graph.isLink(["1", 0]), true);
  assert.strictEqual(graph.isLink([1, 2]), true);
  assert.strictEqual(graph.isLink(["1", 1.5]), false);
  assert.strictEqual(graph.isLink("hello"), false);
  assert.strictEqual(graph.validateLink("MODEL", "MODEL"), true);
  assert.strictEqual(graph.validateLink("MODEL", "CLIP"), false);

  const { graph: apiGraph } = tools.compileStudioWorkflow({
    checkpoint: "test.safetensors",
    prompt: "landscape",
    seed: 101,
  });
  const gs = graph.workflowToGraph(apiGraph);
  const ckNode = Object.values(gs.nodes).find(n => n.class_type === "CheckpointLoaderSimple");
  const ksNode = Object.values(gs.nodes).find(n => n.class_type === "KSampler");
  const svNode = Object.values(gs.nodes).find(n => n.class_type === "SaveImage");
  assert.ok(ckNode.x < ksNode.x && ksNode.x < svNode.x, "auto-layout should order nodes left-to-right");

  const rt = graph.graphToWorkflow(gs);
  assert.deepStrictEqual(Object.keys(rt).sort(), Object.keys(apiGraph).sort());
  assert.strictEqual(rt[ksNode.id].inputs.seed, 101);
  assert.strictEqual(rt[ckNode.id].inputs.ckpt_name, "test.safetensors");
}

// 10. replacePromptToken — whitespace before existing comma does not duplicate comma
{
  const r = tools.replacePromptToken("1girl, bl   , smile", 7, 9, "blush");
  assert.strictEqual(r.text, "1girl, blush, smile");
}

// 11. Tag dataset parsing, filtering, merging, and serialization
{
  const raw = [
    "tag,category,count,aliases",
    "1girl,0,6268955,\"girl,female\"",
    "wlop,1,150000",
    "hatsune_miku,4,385000",
    "bad_hands\t5\t880000",
    "masterpiece 2950000",
    "custom_tag",
    "1girl,0,100",
  ].join("\n");
  const parsed = tools.parseTagDatasetText(raw);
  assert.strictEqual(parsed.length, 6);
  const girl = parsed.find(x => x.tag === "1girl");
  assert.strictEqual(girl.count, 6268955);
  assert.strictEqual(parsed.find(x => x.tag === "wlop").cat, 1);
  assert.strictEqual(parsed.find(x => x.tag === "hatsune_miku").cat, 4);
  assert.strictEqual(parsed.find(x => x.tag === "bad_hands").cat, 5);
  assert.strictEqual(parsed.find(x => x.tag === "masterpiece").count, 2950000);
  assert.strictEqual(parsed.find(x => x.tag === "custom_tag").cat, 0);

  const jsonParsed = tools.parseTagDatasetText(JSON.stringify([
    { name: "touhou", category: 3, post_count: 980000 },
    "simple_tag",
  ]));
  assert.strictEqual(jsonParsed.length, 2);
  assert.strictEqual(jsonParsed[0].cat, 3);

  const filtered = tools.filterTagEntries(parsed, {
    minCount: 100000,
    categories: [0, 4, 5],
    blocklist: "bad_*, hatsune_*",
    maxTags: 2,
  });
  assert.strictEqual(filtered.items.length, 2);
  assert.deepStrictEqual(filtered.items.map(x => x.tag), ["1girl", "masterpiece"]);
  assert.strictEqual(filtered.droppedByCount, 1); // custom_tag (count 0)
  assert.strictEqual(filtered.droppedByCat, 1);   // wlop (cat 1)
  assert.strictEqual(filtered.droppedByBlock, 2); // bad_hands, hatsune_miku

  const merged = tools.mergeTagEntries(
    [{ tag: "1girl", cat: 0, count: 500000 }, { tag: "solo", cat: 0, count: 400000 }],
    [{ tag: "1girl", cat: 0, count: 6268955 }, { tag: "remilia_scarlet", cat: 4, count: 128000 }]
  );
  assert.strictEqual(merged.length, 3);
  assert.strictEqual(merged[0].count, 6268955);

  const csvOut = tools.serializeTagDataset(merged.slice(0, 2), "csv");
  assert.ok(csvOut.includes("1girl,0,6268955"));
  const txtOut = tools.serializeTagDataset(merged.slice(0, 2), "txt");
  assert.strictEqual(txtOut, "1girl\nsolo\n");
}

console.log("comfy-tools.test.js: all checks passed");
