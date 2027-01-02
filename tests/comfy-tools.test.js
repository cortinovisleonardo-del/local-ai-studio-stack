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

// Fast engine — used only with the model families it was tuned for
{
  const moss = {
    checkpoint: "moss.safetensors", family: "moss", textEncoder: "qwen3.5_9b_w4a8_gptq.safetensors", vae: "flux2-vae_small.safetensors",
    prompt: "a cat", negative: "blurry", steps: 20, cfg: 4, seed: 7, width: 1024, height: 1024, fastEngine: "fast",
  };
  const samplerOf = p => {
    const { graph: g } = tools.compileStudioWorkflow({ ...moss, ...p });
    const dec = Object.values(g).find(n => n.class_type === "VAEDecode");
    return g[dec.inputs.samples[0]];
  };
  const fast = samplerOf({});
  assert.strictEqual(fast.class_type, "SLRelaySampler");
  assert.strictEqual(fast.inputs.steps, 20);
  assert.strictEqual(fast.inputs.seed, 7);
  assert.strictEqual(fast.inputs.denoise, 1);
  assert.strictEqual(samplerOf({ fastEngine: false }).class_type, "KSampler");
  assert.strictEqual(samplerOf({ steps: 8 }).class_type, "KSampler");
  assert.strictEqual(samplerOf({ width: 512, height: 512, finalSize: "same" }).class_type, "KSampler");
  const controlNet = { enabled: true, model: "c.safetensors", imageName: "a.png" };
  assert.strictEqual(samplerOf({ controlNet }).class_type, "KSampler");
  assert.strictEqual(samplerOf({ controlNet, fastEngine: "all" }).class_type, "SLRelaySampler");
  assert.strictEqual(samplerOf({ family: "pony", checkpoint: "pony.safetensors" }).class_type, "SLRelaySampler");
  assert.strictEqual(samplerOf({ family: "sd15", checkpoint: "sd15.safetensors" }).class_type, "KSampler");
  assert.strictEqual(samplerOf({ family: "sd15", checkpoint: "sd15.safetensors", fastEngine: "all" }).class_type, "SLRelaySampler");
  // A small canvas comes out large, but only from the fast engine
  const small = tools.compileStudioWorkflow({ ...moss, width: 512, height: 768 });
  const latent = Object.values(small.graph).find(n => n.class_type === "EmptyLatentImage").inputs;
  assert.deepStrictEqual([latent.width, latent.height], [small.width, small.height]);
  assert.ok(small.width * small.height > 2.2e6);
  assert.strictEqual(tools.compileStudioWorkflow({ ...moss, width: 512, height: 768, fastEngine: false }).width, 512);
  assert.deepStrictEqual(tools.fastFinalSize(1024, 1024, "1.5"), { width: 1536, height: 1536 });
  assert.deepStrictEqual(tools.fastFinalSize(1600, 1600, "auto"), { width: 1600, height: 1600 });
  assert.deepStrictEqual(tools.fastFinalSize(2048, 2048, "2"), { width: 2048, height: 2048 });
  assert.deepStrictEqual(tools.fastFinalSize(1024, 1024, "draft"), { width: 1024, height: 1024 });
  assert.deepStrictEqual(tools.fastFinalSize(512, 512, "draft"), { width: 1024, height: 1024 });
  assert.strictEqual(tools.fastEngineBlocker({ family: "anima" }), "");
  assert.ok(tools.fastEngineBlocker({ family: "anima", controlNet: true }));
  // Turbo models run at CFG 1 with few steps
  assert.strictEqual(tools.fastEngineBlocker({ family: "krea2", steps: 8, cfg: 1 }), "");
  assert.ok(tools.fastEngineBlocker({ family: "krea2", steps: 8, cfg: 3.5 }));
  assert.ok(tools.fastEngineBlocker({ family: "krea2", steps: 4, cfg: 1 }));

  // Img2img: the uploaded image sets the size and is enlarged before encoding
  const img2img = { enabled: true, imageName: "a.png", width: 640, height: 960 };
  const i2i = tools.compileStudioWorkflow({ ...moss, img2img, denoise: 0.5 });
  const pick = (built, type) => Object.values(built.graph).filter(n => n.class_type === type);
  assert.strictEqual(pick(i2i, "SLRelaySampler")[0].inputs.denoise, 0.5);
  assert.strictEqual(pick(i2i, "ImageScale")[0].inputs.width, i2i.width);
  assert.ok(Math.abs(i2i.width / i2i.height - 640 / 960) < 0.02 && i2i.width * i2i.height > 2.2e6);
  assert.strictEqual(pick(tools.compileStudioWorkflow({ ...moss, img2img, fastEngine: false }), "ImageScale").length, 0);
  // Inpainting keeps the size
  const inpaint = tools.compileStudioWorkflow({ ...moss, img2img: { ...img2img, hasMask: true } });
  assert.deepStrictEqual([inpaint.width, inpaint.height, pick(inpaint, "ImageScale").length], [640, 960, 0]);
  assert.strictEqual(pick(inpaint, "SLRelaySampler").length, 1);
  // and the original picture outside the mask
  const saved = inpaint.graph[pick(inpaint, "SaveImage")[0].inputs.images[0]];
  assert.strictEqual(saved.class_type, "ImageCompositeMasked");
  assert.strictEqual(inpaint.graph[saved.inputs.destination[0]].class_type, "LoadImage");
  // The hires pass uses the same engine
  const hires = p => tools.compileStudioWorkflow({ ...moss, upscale: { enabled: true, mode: "latent", scale: 1.5, denoise: 0.4 }, ...p });
  assert.deepStrictEqual(pick(hires({}), "SLRelaySampler").map(n => n.inputs.denoise), [1, 0.4]);
  assert.deepStrictEqual(pick(hires({ fastEngine: false }), "KSampler").map(n => n.inputs.denoise), [1, 0.4]);

  // Krea 2 comes as three files
  const krea = { checkpoint: "krea2_turbo_nvfp4.safetensors", modelSource: "unet", prompt: "a cat", steps: 8, cfg: 1, fastEngine: "fast" };
  assert.throws(() => tools.compileStudioWorkflow(krea), /Krea 2 requires a text encoder/);
  assert.throws(() => tools.compileStudioWorkflow({ ...krea, textEncoder: "qwen_3_4b.safetensors" }), /Krea 2 can't use/);
  const kreaBuilt = tools.compileStudioWorkflow({ ...krea, textEncoder: "qwen3vl_4b_fp8_scaled.safetensors", vae: "qwen_image_vae.safetensors", clipSkip: 2 });
  assert.strictEqual(pick(kreaBuilt, "CLIPLoader")[0].inputs.type, "krea2");
  assert.strictEqual(pick(kreaBuilt, "CLIPSetLastLayer").length, 0);
  assert.strictEqual(pick(kreaBuilt, "SLRelaySampler").length, 1);
}

// Turbo — SDXL-type models with the speed LoRA, up to 4K
{
  const lora = "dmd2_sdxl_4step_lora_fp16.safetensors";
  assert.strictEqual(tools.findTurboLora(["style.safetensors", "speed/dmd2_sdxl_4step_lora.safetensors"]), "speed/dmd2_sdxl_4step_lora.safetensors");
  assert.strictEqual(tools.findTurboLora(["style.safetensors"]), "");
  const wai = {
    checkpoint: "wai.safetensors", family: "illustrious", prompt: "a cat", negative: "blurry", seed: 7, width: 1920, height: 1080,
    fastEngine: "fast", turboLora: lora, finalSize: "4k", batchSize: 2, loras: [{ name: "style.safetensors", strengthModel: 0.5 }, { name: lora }],
    upscale: { enabled: true, mode: "latent" },
  };
  const pick = (built, type) => Object.values(built.graph).filter(n => n.class_type === type);
  const built = tools.compileStudioWorkflow(wai);
  assert.deepStrictEqual([built.turbo, built.width, built.height], [true, 3840, 2160]);
  const [node] = pick(built, "SLRelayTurbo");
  assert.deepStrictEqual([node.inputs.width, node.inputs.height, node.inputs.batch_size, node.inputs.seed], [3840, 2160, 2, 7]);
  const speed = built.graph[node.inputs.model[0]];
  assert.deepStrictEqual([speed.inputs.lora_name, speed.inputs.strength_model], [lora, 1]);
  assert.strictEqual(pick(built, "LoraLoader").length, 1, "the speed LoRA is applied once");
  for (const type of ["SLRelaySampler", "KSampler", "VAEDecode", "LatentUpscaleBy"]) assert.strictEqual(pick(built, type).length, 0, type);
  assert.strictEqual(built.graph[pick(built, "SaveImage")[0].inputs.images[0]], node);
  // An existing image: enlarged, with only its fine detail redrawn
  const finish = tools.compileStudioWorkflow({ ...wai, img2img: { enabled: true, imageName: "a.png [temp]", width: 832, height: 1216 }, denoise: 0.25 });
  const redraw = pick(finish, "SLRelayTurbo")[0].inputs;
  assert.deepStrictEqual([redraw.change, redraw.batch_size, finish.graph[redraw.image[0]].inputs.image], [0.25, 1, "a.png [temp]"]);
  assert.ok(Math.abs(finish.width * finish.height / (3840 * 2160) - 1) < 0.02);
  // Fix hands gives Turbo a hand detector; without it nothing changes
  assert.strictEqual(node.inputs.hands, undefined);
  const hands = tools.compileStudioWorkflow({ ...wai, handDetector: "bbox/hand_yolov8s.pt" });
  assert.strictEqual(hands.graph[pick(hands, "SLRelayTurbo")[0].inputs.hands[0]].inputs.model_name, "bbox/hand_yolov8s.pt");
  // ADetailer has to use few steps without CFG as well
  const face = pick(tools.compileStudioWorkflow({ ...wai, adetailer: { enabled: true, passes: [{ model: "bbox/face_yolov8m.pt" }] } }), "FaceDetailer")[0].inputs;
  assert.deepStrictEqual([face.steps, face.cfg, face.sampler_name], [4, 1, "lcm"]);
  // Everything else goes to the fast engine, at its own size
  const other = p => tools.compileStudioWorkflow({ ...wai, width: 1024, height: 1024, ...p });
  for (const p of [
    { checkpoint: "sdxl_lightning.safetensors", family: "sdxl" },
    { controlNet: { enabled: true, model: "c.safetensors", imageName: "a.png" }, fastEngine: "all" },
    { turboLora: "" },
  ]) {
    const { graph: g, turbo, width } = other(p);
    assert.ok(!turbo && width === 1536 && Object.values(g).some(n => n.class_type === "SLRelaySampler"), JSON.stringify(p));
  }
  const mask = other({ img2img: { enabled: true, imageName: "a.png", width: 640, height: 960, hasMask: true } });
  assert.deepStrictEqual([mask.turbo, mask.width, mask.height], [false, 640, 960]);
  assert.strictEqual(pick(other({ checkpoint: "mix_dmd2.safetensors" }), "LoraLoaderModelOnly").length, 0, "already built in");
}

// The mask brush follows the pointer when the image is shown with bars at the sides
{
  const rect = { left: 10, top: 20, width: 352, height: 240 };
  assert.deepStrictEqual(tools.pointOnImage(rect, 1024, 1024, 10 + 176, 20 + 120), { x: 512, y: 512 });
  assert.deepStrictEqual(tools.pointOnImage(rect, 1024, 1024, 10 + 56, 20), { x: 0, y: 0 });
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

// 12. Multi-dataset helpers — slugification, hint formatting, merged index attribution
{
  assert.strictEqual(tools.slugifyDatasetId("Flux Photography & Lighting!"), "flux_photography_lighting");
  assert.strictEqual(tools.slugifyDatasetId("My Pack", ["my_pack", "my_pack_2"]), "my_pack_3");
  assert.strictEqual(tools.slugifyDatasetId("___", []), "dataset");

  assert.strictEqual(
    tools.formatTagAutocompleteHint([
      { id: "a", name: "Danbooru", enabled: true, count: 140 },
      { id: "b", name: "Photography", enabled: true, count: 60 },
      { id: "c", name: "e621", enabled: false, count: 100 },
    ]),
    "Tag autocomplete · 2 datasets (200 tags)"
  );
  assert.strictEqual(
    tools.formatTagAutocompleteHint([{ id: "a", name: "Danbooru Essentials", enabled: true, count: 140 }]),
    "Tag autocomplete · Danbooru Essentials (140)"
  );
  assert.strictEqual(
    tools.formatTagAutocompleteHint([{ id: "a", name: "Danbooru", enabled: false, count: 140 }]),
    "Tag autocomplete paused (1 dataset disabled)"
  );

  const combined = tools.mergeMultiDatasetTags([
    {
      id: "danbooru",
      name: "Danbooru",
      enabled: true,
      tags: [
        { tag: "1girl", cat: 0, count: 6000000 },
        { tag: "rim_lighting", cat: 0, count: 100000 },
      ],
    },
    {
      id: "photo",
      name: "Photography",
      enabled: true,
      tags: [
        { tag: "rim_lighting", cat: 5, count: 450000 },
        { tag: "35mm_film", cat: 0, count: 220000 },
      ],
    },
    {
      id: "disabled_ds",
      name: "Hidden",
      enabled: false,
      tags: [{ tag: "should_not_appear", cat: 0, count: 9999999 }],
    },
  ]);
  assert.strictEqual(combined.length, 3);
  assert.strictEqual(combined.some(x => x.tag === "should_not_appear"), false);
  const rim = combined.find(x => x.tag === "rim_lighting");
  assert.strictEqual(rim.count, 450000);
  assert.strictEqual(rim.cat, 5);
  assert.strictEqual(rim.dataset, "Photography");
}

// 13. detectUpscaleNativeScale + smart upscale modes (model resize, hires, latent, saveBase)
{
  assert.strictEqual(tools.detectUpscaleNativeScale("2x-AnimeSharpV4_RCAN.safetensors"), 2);
  assert.strictEqual(tools.detectUpscaleNativeScale("4x-UltraSharp.pth"), 4);
  assert.strictEqual(tools.detectUpscaleNativeScale("RealESRGAN_x4plus.pth"), 4);
  assert.strictEqual(tools.detectUpscaleNativeScale("1x_NMKD-Superscale.pth"), 1);
  assert.strictEqual(tools.detectUpscaleNativeScale("x2plus.pth"), 2);
  assert.strictEqual(tools.detectUpscaleNativeScale("unknown_model.pth"), 4);

  // 2x model at 2x target skips redundant ImageScale
  const gNative = tools.compileStudioWorkflow({
    checkpoint: "m.safetensors", width: 832, height: 1216,
    upscale: { enabled: true, mode: "model", model: "2x-AnimeSharpV4_RCAN.safetensors", scale: 2 },
  }).graph;
  assert.strictEqual(Object.values(gNative).filter(n => n.class_type === "ImageScale").length, 0);

  // 4x model at 2x target inserts ImageScale to 1664x2432
  const gResize = tools.compileStudioWorkflow({
    checkpoint: "m.safetensors", width: 832, height: 1216,
    upscale: { enabled: true, mode: "model", model: "4x-UltraSharp.pth", scale: 2, method: "lanczos", saveBase: true },
  }).graph;
  const rs = Object.values(gResize).find(n => n.class_type === "ImageScale");
  assert.ok(rs);
  assert.strictEqual(rs.inputs.width, 1664);
  assert.strictEqual(rs.inputs.height, 2432);
  assert.strictEqual(Object.values(gResize).filter(n => n.class_type === "SaveImage").length, 2, "saveBase emits extra SaveImage");

  // Hires mode adds VAEEncode + second KSampler + VAEDecode
  const gHires = tools.compileStudioWorkflow({
    checkpoint: "m.safetensors", width: 832, height: 1216, steps: 20,
    upscale: { enabled: true, mode: "hires", model: "2x-AnimeSharpV4_RCAN.safetensors", scale: 0, denoise: 0.35, steps: 12 },
  }).graph;
  assert.strictEqual(Object.values(gHires).filter(n => n.class_type === "KSampler").length, 2);
  assert.strictEqual(Object.values(gHires).filter(n => n.class_type === "VAEDecode").length, 2);
  assert.strictEqual(Object.values(gHires).filter(n => n.class_type === "KSampler")[1].inputs.denoise, 0.35);
  assert.strictEqual(Object.values(gHires).filter(n => n.class_type === "KSampler")[1].inputs.steps, 12);

  // Latent Hires works without an upscale model
  const gLat = tools.compileStudioWorkflow({
    checkpoint: "m.safetensors", width: 832, height: 1216, steps: 20,
    upscale: { enabled: true, mode: "latent", model: "", scale: 1.5, denoise: 0.45 },
  }).graph;
  assert.strictEqual(Object.values(gLat).filter(n => n.class_type === "LatentUpscaleBy").length, 1);
  assert.strictEqual(Object.values(gLat).filter(n => n.class_type === "UpscaleModelLoader").length, 0);
}

// 14. ADetailer model classification, grouping, matching, and multi-pass FaceDetailer compilation
{
  const models = [
    "bbox/face_yolov8n.pt",
    "bbox/face_yolov8m.pt",
    "bbox/face_yolov9c.pt",
    "bbox/hand_yolov8s.pt",
    "bbox/Eyeful_v2-Paired.pt",
    "segm/person_yolov8m-seg.pt",
    "segm/deepfashion2_yolov8s-seg.pt",
    "bbox/nsfw_yolov8s.pt",
    "sam_vit_b_01ec64.pth",
  ];
  assert.strictEqual(tools.classifyAdetailerModel("segm/person_yolov8m-seg.pt").kind, "segm");
  assert.strictEqual(tools.classifyAdetailerModel("segm/person_yolov8m-seg.pt").target, "person");
  assert.strictEqual(tools.classifyAdetailerModel("bbox/Eyeful_v2-Paired.pt").target, "eyes");
  assert.strictEqual(tools.classifyAdetailerModel("segm/deepfashion2_yolov8s-seg.pt").target, "fashion");
  assert.strictEqual(tools.classifyAdetailerModel("sam_vit_b_01ec64.pth").kind, "sam");
  assert.strictEqual(tools.matchBestAdetailerModel("face", models), "bbox/face_yolov9c.pt", "prefers v9c over v8m/v8n");
  assert.strictEqual(tools.matchBestAdetailerModel("hands", models), "bbox/hand_yolov8s.pt");
  assert.strictEqual(tools.matchBestAdetailerModel("sam", models), "sam_vit_b_01ec64.pth");

  const passes = [
    { ...tools.createDefaultAdetailerPass("person", models), prompt: "sharp outfit", promptMode: "append" },
    { ...tools.createDefaultAdetailerPass("face", models), samModel: "sam_vit_b_01ec64.pth", prompt: "detailed face", promptMode: "replace" },
    { ...tools.createDefaultAdetailerPass("hands", models), enabled: false },
  ];
  const { graph: g } = tools.compileStudioWorkflow({
    checkpoint: "m.safetensors",
    prompt: "1girl",
    negative: "blurry",
    seed: 100,
    upscale: { enabled: true, mode: "model", model: "2x-AnimeSharpV4_RCAN.safetensors" },
    adetailer: { enabled: true, order: "after_upscale", passes },
  });
  const fds = Object.entries(g).filter(([, n]) => n.class_type === "FaceDetailer");
  assert.strictEqual(fds.length, 2, "disabled pass should be skipped");
  // Segm model connects segm_detector_opt
  assert.ok(Array.isArray(fds[0][1].inputs.segm_detector_opt), "segm pass wires segm_detector_opt");
  // SAM model connects sam_model_opt
  assert.ok(Array.isArray(fds[1][1].inputs.sam_model_opt), "SAM pass wires sam_model_opt");
  // Pass #2 chains from Pass #1 output
  assert.deepStrictEqual(fds[1][1].inputs.image, [fds[0][0], 0]);
  // SaveImage receives final FaceDetailer output
  const save = Object.values(g).find(n => n.class_type === "SaveImage");
  assert.deepStrictEqual(save.inputs.images, [fds[1][0], 0]);
  // Prompt append vs replace
  const pos1 = g[String(fds[0][1].inputs.positive[0])];
  const pos2 = g[String(fds[1][1].inputs.positive[0])];
  assert.strictEqual(pos1.inputs.text, "1girl, sharp outfit");
  assert.strictEqual(pos2.inputs.text, "detailed face");
  // Extract round-trip from graph
  const extracted = tools.extractFromComfyPromptGraph(g);
  assert.strictEqual(extracted.upscale.model, "2x-AnimeSharpV4_RCAN.safetensors");
  assert.strictEqual(extracted.adetailerPasses.length, 2);
  // before_upscale order wires FaceDetailer before ImageUpscaleWithModel
  const gBefore = tools.compileStudioWorkflow({
    checkpoint: "m.safetensors",
    upscale: { enabled: true, mode: "model", model: "2x-AnimeSharpV4_RCAN.safetensors" },
    adetailer: { enabled: true, order: "before_upscale", passes: [tools.createDefaultAdetailerPass("face", models)] },
  }).graph;
  const upNode = Object.values(gBefore).find(n => n.class_type === "ImageUpscaleWithModel");
  const fdBeforeId = Object.entries(gBefore).find(([, n]) => n.class_type === "FaceDetailer")[0];
  assert.deepStrictEqual(upNode.inputs.image, [fdBeforeId, 0]);
  // Graph editor round-trip keeps FaceDetailer intact
  const uiGraph = graph.workflowToGraph(g);
  const backWorkflow = graph.graphToWorkflow(uiGraph);
  assert.strictEqual(Object.values(backWorkflow).filter(n => n.class_type === "FaceDetailer").length, 2);
}

// 15. computeExpectedOutputSize, estimateClipTokens, cleanPromptTags, adjustPromptTokenWeight, buildAdetailerStackPreset
{
  const s1 = tools.computeExpectedOutputSize({ width: 832, height: 1216, upscale: { enabled: true, mode: "model", model: "2x-AnimeSharpV4_RCAN.safetensors", scale: 0 } });
  assert.strictEqual(s1.width, 1664);
  assert.strictEqual(s1.height, 2432);
  assert.strictEqual(s1.upscaled, true);
  assert.strictEqual(s1.scale, 2);

  const s2 = tools.computeExpectedOutputSize({ width: 832, height: 1216, upscale: { enabled: true, mode: "model", model: "4x-UltraSharp.pth", scale: 1.5 } });
  assert.strictEqual(s2.width, 1248);
  assert.strictEqual(s2.height, 1824);
  assert.strictEqual(s2.scale, 1.5);

  const s3 = tools.computeExpectedOutputSize({ width: 832, height: 1216, upscale: { enabled: true, mode: "latent", model: "", scale: 1.5 } });
  assert.strictEqual(s3.width, 1248);
  assert.strictEqual(s3.height, 1824);

  const sOff = tools.computeExpectedOutputSize({ width: 832, height: 1216, upscale: null });
  assert.strictEqual(sOff.upscaled, false);
  assert.strictEqual(sOff.width, 832);

  const t0 = tools.estimateClipTokens("");
  assert.strictEqual(t0.tokens, 0);
  assert.strictEqual(t0.chunks, 1);
  const tLong = tools.estimateClipTokens(Array(60).fill("cinematic lighting masterpiece").join(", "));
  assert.ok(tLong.overChunk);
  assert.ok(tLong.chunks >= 2);

  assert.strictEqual(
    tools.cleanPromptTags("  1girl, , (masterpiece:1.2),  1girl ,  solo,  (blue eyes:1.1), masterpiece , "),
    "1girl, (masterpiece:1.2), solo, (blue eyes:1.1)"
  );

  const w1 = tools.adjustPromptTokenWeight("1girl, blue eyes, solo", 9, 9, 0.1);
  assert.strictEqual(w1.text, "1girl, (blue eyes:1.1), solo");
  const w2 = tools.adjustPromptTokenWeight(w1.text, w1.selStart, w1.selEnd, 0.1);
  assert.strictEqual(w2.text, "1girl, (blue eyes:1.2), solo");
  const w3 = tools.adjustPromptTokenWeight("1girl, (blue eyes:1.1), solo", 10, 10, -0.1);
  assert.strictEqual(w3.text, "1girl, blue eyes, solo");

  const models = [
    "bbox/face_yolov9c.pt",
    "bbox/Eyeful_v2-Paired.pt",
    "bbox/hand_yolov8s.pt",
    "segm/person_yolov8m-seg.pt",
    "segm/deepfashion2_yolov8s-seg.pt",
  ];
  const sams = ["sam_vit_b_01ec64.pth"];
  const portrait = tools.buildAdetailerStackPreset("portrait", models, sams);
  assert.strictEqual(portrait.length, 2);
  assert.strictEqual(portrait[0].model, "bbox/face_yolov9c.pt");
  assert.strictEqual(portrait[1].model, "bbox/Eyeful_v2-Paired.pt");

  const fullbody = tools.buildAdetailerStackPreset("fullbody", models, sams);
  assert.strictEqual(fullbody.length, 3);
  assert.strictEqual(fullbody[0].target, "person");
  assert.strictEqual(fullbody[0].samModel, "sam_vit_b_01ec64.pth");
  assert.strictEqual(fullbody[2].target, "hands");
}

// 13. Split-architecture workflows (Anima / MOSS Image / UNet) never feed None CLIP into CLIPSetLastLayer
{
  assert.throws(() => {
    tools.compileStudioWorkflow({
      checkpoint: "anima-preview2.safetensors",
      family: "anima",
      clipSkip: 2,
      vae: "qwen_image_vae.safetensors",
      textEncoder: "",
    });
  }, /requires a text encoder/i);

  assert.throws(() => {
    tools.compileStudioWorkflow({
      checkpoint: "anima-preview2.safetensors",
      family: "anima",
      vae: "qwen_image_vae.safetensors",
      textEncoder: "qwen3vl_4b_fp8_scaled.safetensors",
    });
  }, /only works with the Qwen3 0\.6B text encoder \(qwen_3_06b_base\.safetensors\)/);

  const animaBuilt = tools.compileStudioWorkflow({
    checkpoint: "anima-preview2.safetensors",
    family: "anima",
    clipSkip: 2, // stale from Illustrious — must NOT emit CLIPSetLastLayer
    vae: "qwen_image_vae.safetensors",
    textEncoder: "qwen_3_06b_base.safetensors",
    prompt: "1girl, green hair",
    seed: 42,
  });
  const animaNodes = Object.values(animaBuilt.graph);
  assert.strictEqual(animaNodes.some(n => n.class_type === "CLIPSetLastLayer"), false);
  const cliLoader = animaNodes.find(n => n.class_type === "CLIPLoader");
  assert.ok(cliLoader, "CLIPLoader must be emitted for Anima");
  assert.strictEqual(cliLoader.inputs.clip_name, "qwen_3_06b_base.safetensors");
  assert.strictEqual(cliLoader.inputs.type, "stable_diffusion");
  const vaeLoader = animaNodes.find(n => n.class_type === "VAELoader");
  assert.ok(vaeLoader && vaeLoader.inputs.vae_name === "qwen_image_vae.safetensors");
  const posNode = animaNodes.find(n => n.class_type === "CLIPTextEncode" && n._meta?.title === "Positive Prompt");
  const cliId = Object.entries(animaBuilt.graph).find(([, n]) => n.class_type === "CLIPLoader")[0];
  assert.deepStrictEqual(posNode.inputs.clip, [cliId, 0]);

  const mossUnetBuilt = tools.compileStudioWorkflow({
    checkpoint: "moss_image_bf16.safetensors",
    family: "moss",
    modelSource: "unet",
    clipSkip: 2,
    vae: "flux2-vae_small.safetensors",
    textEncoder: "qwen_3.5_9b.safetensors",
    prompt: "cinematic portrait",
    seed: 77,
  });
  const mossNodes = Object.values(mossUnetBuilt.graph);
  assert.strictEqual(mossNodes.some(n => n.class_type === "CLIPSetLastLayer"), false);
  assert.strictEqual(mossNodes.some(n => n.class_type === "UNETLoader"), true);
  const mossClip = mossNodes.find(n => n.class_type === "CLIPLoader");
  assert.strictEqual(mossClip.inputs.type, "moss_image");
}

// 14. FLUX.2 Klein, Z-Image-Turbo, Qwen-Image Edit, Step Cache gating, SeedVR2, and ACE-Step 1.5 Music
{
  const byType = (g, t) => Object.values(g).filter(n => n.class_type === t);

  // Step cache nodes only emit when installedNodes has the corresponding class_type
  const noCache = tools.compileStudioWorkflow({
    checkpoint: "z-image-turbo_fp8.safetensors",
    family: "zimage",
    textEncoder: "qwen_3_4b.safetensors",
    vae: "ae.safetensors",
    prompt: "neon alleyway in rain",
    cacheMode: "teacache",
    installedNodes: {},
  });
  assert.strictEqual(byType(noCache.graph, "TeaCache").length, 0);
  assert.strictEqual(byType(noCache.graph, "CLIPLoader")[0].inputs.type, "lumina2");

  const withTea = tools.compileStudioWorkflow({
    checkpoint: "flux-2-klein-9b.safetensors",
    family: "flux2klein",
    textEncoder: "qwen_3_4b.safetensors",
    vae: "flux2-vae_small.safetensors",
    prompt: "studio portrait",
    cacheMode: "teacache",
    installedNodes: { TeaCache: true },
  });
  assert.strictEqual(byType(withTea.graph, "TeaCache").length, 1);
  assert.strictEqual(byType(withTea.graph, "TeaCache")[0].inputs.model_type, "flux2");
  assert.strictEqual(byType(withTea.graph, "CLIPLoader")[0].inputs.type, "flux2");

  // Qwen-Image Edit wires LoadImage + TextEncodeQwenImageEdit when editRef is set
  const qEdit = tools.compileStudioWorkflow({
    checkpoint: "qwen-image-edit-2509.safetensors",
    family: "qwenimage",
    textEncoder: "qwen_2.5_vl_7b_fp8_scaled.safetensors",
    vae: "qwen_image_vae.safetensors",
    prompt: "turn the jacket deep crimson",
    editRef: { imageName: "subject.png" },
    installedNodes: { TextEncodeQwenImageEdit: true },
  });
  assert.strictEqual(byType(qEdit.graph, "TextEncodeQwenImageEdit").length, 1);
  assert.strictEqual(byType(qEdit.graph, "CLIPLoader")[0].inputs.type, "qwen_image");

  // SeedVR2 upscaler + BlockSwap
  const svBuilt = tools.compileStudioWorkflow({
    checkpoint: "sdxl.safetensors",
    width: 832,
    height: 1216,
    upscale: { enabled: true, mode: "seedvr2", seedvr2Model: "seedvr2_ema_3b_fp8_e4m3fn.safetensors", blockSwap: 16 },
  });
  assert.strictEqual(byType(svBuilt.graph, "SeedVR2LoadDiTModel")[0].inputs.blocks_to_swap, 16);
  assert.strictEqual(byType(svBuilt.graph, "SeedVR2VideoUpscaler").length, 1);
  assert.strictEqual(tools.computeExpectedOutputSize({ width: 832, height: 1216, upscale: { enabled: true, mode: "seedvr2" } }).scale, 2);

  // ACE-Step 1.5 music workflow
  assert.throws(() => tools.compileMusicWorkflow({ prompt: "synthwave" }), /checkpoint/i);
  assert.throws(() => tools.compileMusicWorkflow({ model: "ace_step_1.5.safetensors" }), /tags/i);
  const music = tools.compileMusicWorkflow({
    model: "ace_step_1.5_turbo.safetensors",
    tags: "synthwave, analog synth, energetic",
    lyrics: "[verse]\nNeon nights",
    duration: 45,
    bpm: 118,
    steps: 8,
    cfg: 1.0,
    seed: 123,
    format: "mp3",
  });
  assert.strictEqual(byType(music.graph, "TextEncodeAceStepAudio1.5")[0].inputs.bpm, 118);
  assert.strictEqual(byType(music.graph, "EmptyAceStepLatentAudio")[0].inputs.seconds, 45);
  assert.strictEqual(byType(music.graph, "VAEDecodeAudio").length, 1);
  assert.strictEqual(byType(music.graph, "SaveAudioMP3").length, 1);
}

// 17. Prompt tag segment parsing + multi-booru tag explanations
{
  const promptSample = "official art, (official style:1.25), official wallpaper, <lora:detail_xl:0.7>, BREAK, [blurry], score_9_up, custom moonlit_castle";
  const segs = tools.parsePromptTagSegments(promptSample);
  assert.strictEqual(segs.map(s => s.raw).join(""), promptSample, "segments reconstruct original prompt identically");
  const tags = segs.filter(s => s.type === "tag");
  assert.strictEqual(tags.length, 8);
  assert.strictEqual(tags[0].slug, "official_art");
  assert.strictEqual(tags[1].raw, "official style");
  assert.strictEqual(tags[1].slug, "official_style");
  assert.strictEqual(tags[1].weight, 1.25);
  assert.strictEqual(tags[2].slug, "official_wallpaper");
  assert.strictEqual(tags[3].kind, "lora");
  assert.strictEqual(tags[4].kind, "break");
  assert.strictEqual(tags[5].slug, "blurry");
  assert.strictEqual(tags[5].weight, 0.9);
  assert.strictEqual(tags[6].slug, "score_9_up");
  assert.strictEqual(tags[7].slug, "custom_moonlit_castle");

  const exLoading = tools.explainPromptTagLocal(tags[0], { cat: 5, count: 1480000, loading: true });
  assert.strictEqual(exLoading.badge, "META");
  assert.match(exLoading.text, /Looking up on Danbooru, Gelbooru, e621/i);
  assert.match(exLoading.text, /1,480,000/);

  const exFetched = tools.explainPromptTagLocal(tags[1], {
    cat: 0,
    source: "Danbooru",
    sourcesFound: ["Danbooru", "Gelbooru"],
    summary: "Art replicating the official style of the work.",
    triggerModels: ["style_lora"],
    civitaiConsensus: "quality",
  });
  assert.strictEqual(exFetched.weight, 1.25);
  assert.strictEqual(exFetched.badge, "TRIGGER · GENERAL");
  assert.strictEqual(exFetched.source, "Danbooru");
  assert.deepStrictEqual(exFetched.sourcesFound, ["Danbooru", "Gelbooru"]);
  assert.match(exFetched.text, /Trigger for style_lora/i);
  assert.match(exFetched.text, /Art replicating the official style/);
  assert.match(exFetched.text, /top Civitai gallery prompts/i);

  const exNoWiki = tools.explainPromptTagLocal(tags[2], {
    source: "Gelbooru",
    sourcesFound: ["Gelbooru"],
    count: 5400,
    cat: 5,
  });
  assert.strictEqual(exNoWiki.badge, "GELBOORU · META");
  assert.match(exNoWiki.text, /Indexed on Gelbooru/i);

  const exLora = tools.explainPromptTagLocal(tags[3]);
  assert.strictEqual(exLora.badge, "LORA");
  assert.match(exLora.text, /detail_xl/);

  const exBreak = tools.explainPromptTagLocal(tags[4]);
  assert.strictEqual(exBreak.badge, "SYNTAX");

  const exUnknown = tools.explainPromptTagLocal(tags[7]);
  assert.match(exUnknown.text, /No entry found on Danbooru, Gelbooru, e621, or Civitai/i);
}

// 18. ADetailer body-piece tag extraction + bidirectional Main <-> Pass prompt sync
{
  const main = "1girl, masterpiece, (green_eyes:1.2), blush, slender hands, long silver hair, fisheye, <lora:test:0.8>, BREAK";
  assert.deepStrictEqual(tools.extractBodyPieceTags(main, "eyes").chunks, ["(green_eyes:1.2)"]);
  assert.deepStrictEqual(tools.extractBodyPieceTags(main, "face").chunks, ["blush"]);
  assert.deepStrictEqual(tools.extractBodyPieceTags(main, "hands").chunks, ["slender hands"]);
  assert.deepStrictEqual(tools.extractBodyPieceTags(main, "hair").chunks, ["long silver hair"]);

  // Custom target infers body piece from detector filename
  assert.strictEqual(
    tools.resolveAdetailerBodyTarget({ target: "custom", model: "bbox/Eyeful_v2-Paired.pt" }),
    "eyes"
  );

  // Loading an eyes pass auto-fetches "green eyes" from main prompt
  const eyesPass = tools.createDefaultAdetailerPass("eyes", ["bbox/Eyeful_v2-Paired.pt"]);
  const s1 = tools.syncAdetailerPassFromMainPrompt(eyesPass, "1girl, green eyes, long hair");
  assert.strictEqual(s1.changed, true);
  assert.strictEqual(eyesPass.prompt, "green eyes");

  // Updating main prompt automatically updates the eyes pass
  const s2 = tools.syncAdetailerPassFromMainPrompt(eyesPass, "1girl, blue eyes, glowing eyes, long hair");
  assert.strictEqual(s2.changed, true);
  assert.strictEqual(eyesPass.prompt, "blue eyes, glowing eyes");

  // Updating the eyes pass prompt reflects back into the main prompt in place
  eyesPass.prompt = "amber eyes, slit pupils";
  const m1 = tools.applyAdetailerPromptEditToMain("1girl, blue eyes, glowing eyes, long hair", eyesPass.prompt, eyesPass);
  assert.strictEqual(m1.changed, true);
  assert.strictEqual(m1.mainPrompt, "1girl, amber eyes, slit pupils, long hair");

  // Subsequent edits to unrelated tags in main prompt preserve tags introduced from the ADetailer pass
  const s3 = tools.syncAdetailerPassFromMainPrompt(eyesPass, "1girl, amber eyes, slit pupils, short hair");
  assert.strictEqual(s3.changed, false);
  assert.strictEqual(eyesPass.prompt, "amber eyes, slit pupils");

  // Clearing the tag in main prompt clears it from the ADetailer pass
  const s4 = tools.syncAdetailerPassFromMainPrompt(eyesPass, "1girl, short hair");
  assert.strictEqual(s4.changed, true);
  assert.strictEqual(eyesPass.prompt, "");
}

console.log("comfy-tools.test.js: all checks passed");
