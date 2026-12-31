// SL Multitasker: the 3D tab. A viewer and scene (three.js), a library of GLB files, and models made from a picture by ComfyUI.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitasker3D = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  // ---------- Models from a picture ----------
  const HF = "https://huggingface.co/";
  const DOWNLOADS = {
    // TRELLIS.2 trained to need 4 steps for the shape instead of 20 and 12
    turbo: { repo: "voyager-so/TRELLIS.2-Turbo", folder: "comfyui", subfolder: "diffusion_models", filename: "trellis_2_turbo_int8_convrot.safetensors", bytes: 5253048176 },
    trellis: { repo: "Comfy-Org/TRELLIS.2", subfolder: "diffusion_models", filename: "trellis_2_int8_convrot.safetensors", bytes: 5253048192 },
    pixal: { repo: "Comfy-Org/Pixal3D", subfolder: "diffusion_models", filename: "pixal3d_int8_convrot.safetensors", bytes: 5584555824 },
    pixalVision: { repo: "Comfy-Org/Pixal3D", subfolder: "clip_vision", filename: "dino_v3_L_naf_fp32.safetensors", bytes: 1215214176 },
    vision: { repo: "Comfy-Org/TRELLIS.2", subfolder: "clip_vision", filename: "dino_v3_vit_l.safetensors", bytes: 1212559776 },
    shapeVae: { repo: "Comfy-Org/TRELLIS.2", subfolder: "vae", filename: "trellis_2_shape_vae_bf16.safetensors", bytes: 1095844024 },
    colourVae: { repo: "Comfy-Org/TRELLIS.2", subfolder: "vae", filename: "trellis_2_texture_vae_bf16.safetensors", bytes: 948461364 },
    background: { repo: "Comfy-Org/BiRefNet", subfolder: "background_removal", filename: "birefnet.safetensors", bytes: 444473596 },
  };
  // The keys are also the names in DOWNLOADS and in the helper's _3D_FILES.
  const MODELS = {
    turbo: { name: "TRELLIS.2 Turbo", note: "The quickest. It needs 4 steps for each pass of the shape." },
    trellis: { name: "TRELLIS.2", note: "The original that Turbo was made from. It needs up to 20 steps for each pass, so it's slower." },
    pixal: { name: "Pixal3D", vision: "pixalVision", note: "Made to follow your picture closely. Slower, and it needs the most memory." },
  };
  const missingFiles = (files = {}, model = "turbo") => [model, MODELS[model].vision || "vision", "shapeVae", "colourVae", "background"].filter(k => !files[k]).map(k => DOWNLOADS[k]);
  const QUALITY = {
    // Skips the detail pass, so it reads the picture's shape from the first small grid.
    // shortcut: ComfyUI only has the colour model for the 1024 grid, add the 512 one when ComfyUI does.
    fast: { grid: 512, remesh: 384, faces: 50000, texture: 1024 },
    standard: { grid: 1024, remesh: 512, faces: 100000, texture: 2048 },
    high: { grid: 1536, remesh: 768, faces: 300000, texture: 4096 },
  };
  // ComfyUI's own TRELLIS.2 template (Pixal3D & TRELLIS.2: Image to Model), with fewer faces so the result stays easy to handle,
  // and with the steps from the Turbo model's workflow when that model is used.
  function buildModelGraph({ image, files, model = "turbo", quality = "standard", seed = 0, prefix }) {
    const q = QUALITY[quality] || QUALITY.standard;
    const n = (class_type, inputs) => ({ class_type, inputs });
    const sample = (model, from, latent, steps, cfg, scheduler = "normal") => n("KSampler", {
      model: [model, 0], positive: [from, 0], negative: [from, 1], latent_image: latent, seed, steps, cfg, sampler_name: "euler", scheduler, denoise: 1,
    });
    const shapeSample = (from, steps, scheduler) => turbo ? sample("model", from, [from, 2], 4, 1, scheduler) : sample("shapeModel", from, [from, 2], steps, 7.5, scheduler);
    const turbo = model === "turbo", pixal = model === "pixal", detailed = q.grid > 512, stage = detailed ? "detailStart" : "shapeStart", latent = [detailed ? "detail" : "shape", 0];
    return {
      image: n("LoadImage", { image }),
      cutter: n("LoadBackgroundRemovalModel", { bg_removal_name: files.background }),
      mask: n("RemoveBackground", { bg_removal_model: ["cutter", 0], image: ["image", 0] }),
      crop: n("ImageCropToMask", { images: ["image", 0], masks: ["mask", 0], width: 1024, height: 1024, pad_factor: pixal ? 1.1 : 1, grow_mask: 0, background: "#000000" }),
      eyes: n("CLIPVisionLoader", { clip_name: files[pixal ? "pixalVision" : "vision"] }),
      // shortcut: Pixal3D gets ComfyUI's default lens angle, add MoGe (one more download) if models look stretched in depth.
      look: n(pixal ? "Pixal3DConditioning" : "Trellis2Conditioning", { clip_vision_model: ["eyes", 0], image: ["crop", 0], ...(pixal && { camera_angle_x: 49.13 }) }),
      model: n("UNETLoader", { unet_name: files[model], weight_dtype: "default" }),
      shapeVae: n("VAELoader", { vae_name: files.shapeVae }),
      colourVae: n("VAELoader", { vae_name: files.colourVae }),
      // 1. A rough block shape
      blockGuide: n("CFGOverride", { model: ["model", 0], cfg: 1, start_percent: 0.667, end_percent: 1 }),
      blockScale: n("RescaleCFG", { model: ["blockGuide", 0], multiplier: 0.7 }),
      blockModel: n("ModelSamplingSD3", { model: ["blockScale", 0], shift: 5 }),
      blockEmpty: n("EmptyTrellis2LatentStructure", { batch_size: 1 }),
      blocks: sample("blockModel", "look", ["blockEmpty", 0], 12, 7.5),
      blocksOut: n("VaeDecodeStructureTrellis2", { samples: ["blocks", 0], vae: ["shapeVae", 0], resolution: "32" }),
      // 2. The surface, first small and then in detail
      ...(!turbo && {
        shapeGuide: n("CFGOverride", { model: ["model", 0], cfg: 1, start_percent: 0.769, end_percent: 1 }),
        shapeModel: n("RescaleCFG", { model: ["shapeGuide", 0], multiplier: 0.5 }),
      }),
      shapeStart: n("Trellis2ShapeStage", { positive: ["look", 0], negative: ["look", 1], voxel: ["blocksOut", 0] }),
      shape: shapeSample("shapeStart", 20),
      ...(detailed && {
        detailStart: n("Trellis2UpsampleStage", { positive: ["shapeStart", 0], negative: ["shapeStart", 1], shape_latent: ["shape", 0], vae: ["shapeVae", 0], target_resolution: q.grid }),
        detail: shapeSample("detailStart", 12, "simple"),
      }),
      surface: n("VaeDecodeShapeTrellis", { samples: latent, vae: ["shapeVae", 0] }),
      // 3. Colours
      colourStart: n("Trellis2TextureStage", { positive: [stage, 0], negative: [stage, 1], shape_latent: latent }),
      colour: sample("model", "colourStart", ["colourStart", 2], 12, 1),
      colours: n("VaeDecodeTextureTrellis", { samples: ["colour", 0], vae: ["colourVae", 0], shape_subdivides: ["surface", 1] }),
      // 4. A clean mesh with textures
      clean: n("RemeshMesh", { mesh: ["surface", 0], resolution: q.remesh, sign_mode: "solid", "sign_mode.fill": 20, "sign_mode.qef": false, band: 1, project_back: 0, fix_poles: false, smooth_iters: 20, drop_small_components: 0.01, precluster_max_verts: 20000000 }),
      small: n("DecimateMesh", { mesh: ["clean", 0], target_face_count: q.faces, placement_mode: "midpoint" }),
      smooth: n("MeshSmoothNormals", { mesh: ["small", 0], crease_angle: 180 }),
      unwrap: n("UnwrapMesh", { mesh: ["smooth", 0], segmenter: "pec", resolution: q.texture, padding: 1, weld_distance: 0.0002 }),
      bake: n("BakeTextureFromVoxel", { mesh: ["unwrap", 0], voxel_colors: ["colours", 0], texture_size: q.texture, reference_mesh: ["surface", 0] }),
      ...(detailed && { bumps: n("BakeNormalMapFromMesh", { low_poly: ["unwrap", 0], high_poly: ["clean", 0], resolution: q.texture, cage_distance: 0.05, ignore_backfaces: true }) }),
      paint: n("ApplyTextureToMesh", { mesh: ["unwrap", 0], base_color: ["bake", 0], metallic: ["bake", 1], roughness: ["bake", 2], ...(detailed && { normal_map: ["bumps", 0] }) }),
      finish: n("MeshSmoothNormals", { mesh: ["paint", 0], crease_angle: 180 }),
      save: n("SaveGLB", { mesh: ["finish", 0], filename_prefix: prefix }),
    };
  }

  // The picture behind a text: one whole subject that is easy to cut out.
  const textPrompt = text => `${text.trim().replace(/[\s,.]+$/, "")}, single subject, entire subject in frame, centered, three-quarter view, plain white background, even lighting, 3d render`;
  const TEXT_NEGATIVE = "cropped, out of frame, multiple views, busy background, text, watermark";

  // A long error from ComfyUI in words that help.
  function explain(message) {
    const text = String(message || "");
    if (/out of memory|OutOfMemory|not enough memory|alloc/i.test(text)) return "Your graphics card ran out of memory. Choose a faster setting, or press Free VRAM and try again.";
    const said = text.match(/exception_message['"]?: ?['"]([^'"]{3,200})/);
    return said ? `ComfyUI stopped: ${said[1].replace(/\\n/g, " ").trim()}` : text || "Something went wrong.";
  }

  // ---------- Files ----------
  const MODEL_TYPES = ["glb", "gltf", "obj", "stl", "ply", "fbx", "3mf"];
  const typeOf = name => String(name || "").toLowerCase().split(".").pop();
  const baseName = path => String(path || "").replace(/[?#].*$/, "").split(/[\\/]/).pop();
  const plainName = path => baseName(path).replace(/\.[^.]+$/, "").replace(/[_\s]+/g, " ").trim() || "Model";
  // The file that a model asks for. Many models name folders that only exist on the PC they were made on.
  function findFile(entries, wanted) {
    let path = String(wanted || "").replace(/\\/g, "/");
    try { path = decodeURIComponent(path); } catch {}
    path = path.toLowerCase().replace(/^\.\//, "");
    const lower = entries.map(e => e.path.toLowerCase());
    let at = lower.findIndex(p => p === path || p.endsWith("/" + path));
    if (at < 0) at = lower.findIndex(p => baseName(p) === baseName(path));
    return entries[at] || null;
  }
  // STL holds no unit and printers read millimetres: models that are already that large keep their size.
  const printLength = longest => longest >= 10 && longest <= 2000 ? Math.round(longest * 10) / 10 : 100;

  const shared = { QUALITY, DOWNLOADS, MODELS, buildModelGraph, textPrompt, missingFiles, explain, typeOf, plainName, findFile, printLength };
  if (typeof document === "undefined") return shared;

  // ---------- Page ----------
  const $ = id => document.getElementById(id);
  const Models = root.SLMultitaskerModels, Comfy = root.SLMultitaskerComfy;
  const helper = Models.helper, base = Models.HELPER;
  const toast = msg => root.SLMultitasker?.toast?.(msg);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const mb = b => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(.1, b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const store = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const visible = () => !$("view-3d").hidden && !document.hidden;
  const JOB = "sl_multitasker_3d_job", PREFS = "sl_multitasker_3d";
  const prefs = { seconds: {}, ...load(PREFS, {}) };
  // Reports from 8 GB cards: Fast and Standard run. High alone needs almost 8 GB to build the surface.
  const smallCard = () => { const v = Models.getHw?.()?.vram; return v > 0 && v < 9 * 2 ** 30; };
  const quality = () => prefs.quality || (smallCard() ? "fast" : "standard");

  let T = null;                 // three.js, loaded the first time the tab opens
  let engineReady = null, renderer, canvas, camera, orbit, gizmo, world, scene, grid, outline;
  let software = false, frame = 0, picked = null;
  let past = [], now = -1, savedAt = null, fileName = "";

  // ---------- Drawing ----------
  function engine() {
    return engineReady ||= startEngine().catch(err => {
      engineReady = null;
      $("t3-hint").hidden = false;
      $("t3-hint").textContent = err.message;
      throw err;
    });
  }

  async function startEngine() {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) throw new Error("This window can't draw 3D. Update your browser, then reload the app.");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    software = /swiftshader|basic render|llvmpipe|software/i.test(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    const three = await import(new URL("vendor/three.min.js?v=0.188.0", document.baseURI).href).catch(() => { throw new Error("The 3D viewer couldn't be loaded. Reload the app to try again."); });
    canvas = $("t3-canvas");
    renderer = new three.WebGLRenderer({ canvas, antialias: true, alpha: true });
    T = three;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    camera = new T.PerspectiveCamera(40, 1, .01, 1000);
    camera.position.set(3, 2.2, 4);
    world = new T.Scene();
    const pmrem = new T.PMREMGenerator(renderer);
    world.environment = pmrem.fromScene(new T.RoomEnvironment(), .04).texture;
    pmrem.dispose();
    const sun = new T.DirectionalLight(0xffffff, 1.4);
    sun.position.set(3, 6, 4);
    scene = newScene();
    grid = new T.GridHelper(20, 20, 0x888888, 0x888888);
    grid.material.transparent = true;
    grid.material.opacity = .28;
    world.add(sun, scene, grid);
    orbit = new T.OrbitControls(camera, canvas);
    orbit.addEventListener("change", draw);
    // Without the graphics card every pixel costs time, so the picture is coarser while it moves.
    orbit.addEventListener("start", () => sharpness(true));
    orbit.addEventListener("end", () => sharpness(false));
    gizmo = new T.TransformControls(camera, canvas);
    gizmo.addEventListener("change", () => { showNumbers(); draw(); });
    gizmo.addEventListener("dragging-changed", e => {
      orbit.enabled = !e.value;
      sharpness(e.value);
      if (!e.value) remember();
    });
    world.add(gizmo.getHelper());
    new ResizeObserver(fit).observe($("t3-stage"));
    sharpness(false);
    past = []; now = -1;
    remember();
    savedAt = past[now];
    showSelection();
  }

  function newScene() {
    const s = new T.Scene();
    s.userData = { slScene: true };   // tells open() that the parts can be moved one by one
    return s;
  }
  function sharpness(moving) {
    renderer.setPixelRatio(software ? (moving ? .6 : 1) : Math.min(devicePixelRatio, 2));
    fit();
  }
  function fit() {
    const { clientWidth: w, clientHeight: h } = $("t3-stage");
    if (!renderer || !w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }
  // Only draws when something changed, so an open tab doesn't slow down a model that is answering.
  function draw() {
    if (frame || !renderer || !visible()) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      outline?.update();
      renderer.render(world, camera);
    });
  }

  const boxOf = o => new T.Box3().setFromObject(o);
  const sceneSize = () => { const s = boxOf(scene).getSize(new T.Vector3()); return Math.max(s.x, s.y, s.z) || 0; };
  function frameView(target = scene) {
    let box = boxOf(target);
    if (box.isEmpty()) box = new T.Box3(new T.Vector3(-1, 0, -1), new T.Vector3(1, 1, 1));
    const ball = box.getBoundingSphere(new T.Sphere()), r = ball.radius || 1;
    const away = camera.position.clone().sub(orbit.target).normalize();
    if (!away.lengthSq()) away.set(.6, .4, .7);
    const half = camera.fov * Math.PI / 360;
    const distance = r / Math.sin(Math.min(half, Math.atan(Math.tan(half) * camera.aspect))) * 1.05;
    camera.position.copy(ball.center).addScaledVector(away, distance);
    camera.near = r / 200;
    camera.far = r * 200;
    camera.updateProjectionMatrix();
    grid.scale.setScalar(10 ** Math.round(Math.log10(r)) / 2);
    orbit.target.copy(ball.center);
    orbit.update();
    draw();
  }

  // A square preview of `what`, without the grid and the handles.
  function thumbnail(what) {
    const stage = new T.Scene(), cam = new T.PerspectiveCamera(30, 1, .01, 1000), home = what.parent;
    stage.environment = world.environment;
    stage.background = new T.Color(0x2b2434);
    const sun = new T.DirectionalLight(0xffffff, 1.4);
    sun.position.set(3, 6, 4);
    stage.add(what, sun);
    const ball = boxOf(what).getBoundingSphere(new T.Sphere()), r = ball.radius || 1;
    cam.position.copy(ball.center).add(new T.Vector3(.6, .4, .75).normalize().multiplyScalar(r / Math.sin(Math.PI / 12)));
    cam.near = r / 100; cam.far = r * 100;
    cam.lookAt(ball.center);
    cam.updateProjectionMatrix();
    renderer.setPixelRatio(1);
    renderer.setSize(320, 320, false);
    renderer.render(stage, cam);
    const out = document.createElement("canvas");
    out.width = out.height = 320;
    out.getContext("2d").drawImage(canvas, 0, 0);
    stage.remove(what);
    if (home) home.add(what);
    sharpness(false);
    return out.toDataURL("image/jpeg", .85);
  }

  // ---------- The scene: selection, changes, undo ----------
  const materialsOf = o => { const all = new Set(); o.traverse(c => [c.material].flat().forEach(m => m && all.add(m))); return [...all]; };
  const onlyMaterial = o => { const all = materialsOf(o); return all.length === 1 && all[0].color ? all[0] : null; };
  const isDirty = () => Boolean(T) && past[now] !== savedAt;

  const restSizes = new WeakMap();   // size of each object at scale 1, not turned
  function restSize(o) {
    if (!restSizes.has(o)) {
      const parent = o.parent, was = [o.position.clone(), o.quaternion.clone(), o.scale.clone()];
      o.removeFromParent();
      o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1);
      restSizes.set(o, boxOf(o).getSize(new T.Vector3()));
      o.position.copy(was[0]); o.quaternion.copy(was[1]); o.scale.copy(was[2]);
      if (parent) parent.add(o);
    }
    return restSizes.get(o);
  }

  function remember() {
    const step = scene.children.map(o => ({ o, name: o.name, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone(), colour: onlyMaterial(o)?.color.getHex() }));
    const same = list => JSON.stringify(list?.map(e => [e.o.uuid, e.name, e.p, [...e.q], e.s, e.colour]));
    if (same(step) !== same(past[now])) {
      past = past.slice(Math.max(0, now - 49), now + 1).concat([step]);
      now = past.length - 1;
    }
    changed();
  }
  function travel(by) {
    if (!past[now + by]) return;
    now += by;
    scene.clear();
    for (const e of past[now]) {
      e.o.name = e.name;
      e.o.position.copy(e.p); e.o.quaternion.copy(e.q); e.o.scale.copy(e.s);
      if (e.colour != null) onlyMaterial(e.o).color.setHex(e.colour);
      scene.add(e.o);
    }
    select(picked?.parent ? picked : null);
    changed();
  }
  function changed() {
    $("t3-undo").disabled = now < 1;
    $("t3-redo").disabled = now >= past.length - 1;
    const empty = !scene.children.length;
    $("t3-hint").hidden = !empty;
    for (const id of ["t3-save", "t3-export", "t3-frame", "t3-new"]) $(id).disabled = empty && !isDirty();
    $("t3-save").textContent = isDirty() || empty ? "Save" : "Saved";
    $("t3-save").disabled = empty || !isDirty();
    draw();
  }

  function select(o) {
    picked = o;
    outline?.removeFromParent();
    outline?.dispose();
    outline = null;
    if (o) {
      const probe = getComputedStyle($("t3-tint")).color.match(/[\d.]+/g) || [];
      outline = new T.BoxHelper(o, new T.Color(probe.length >= 3 && !/srgb/.test(getComputedStyle($("t3-tint")).color) ? `rgb(${probe.slice(0, 3).map(Math.round).join(",")})` : "#85b2ff"));
      world.add(outline);
      gizmo.attach(o);
    } else gizmo.detach();
    showSelection();
    draw();
  }
  function showSelection() {
    const o = picked;
    $("t3-props").hidden = !o;
    for (const id of ["t3-dup", "t3-del"]) $(id).disabled = !o;
    if (!o) return;
    $("t3-name").value = o.name;
    const m = onlyMaterial(o);
    $("t3-colour-row").hidden = !m;
    if (m) $("t3-colour").value = "#" + m.color.getHexString();
    showNumbers();
  }
  const FIELDS = ["px", "py", "pz", "rx", "ry", "rz", "sx", "sy", "sz"];
  function showNumbers() {
    if (!picked) return;
    const size = restSize(picked), tidy = v => String(+v.toFixed(Math.abs(v) < 1 ? 4 : 2));
    for (const f of FIELDS) {
      const el = $("t3-" + f), axis = f[1];
      if (el === document.activeElement) continue;
      el.value = tidy(f[0] === "p" ? picked.position[axis] : f[0] === "r" ? picked.rotation[axis] * 180 / Math.PI : size[axis] * picked.scale[axis]);
    }
  }
  function applyNumber(f) {
    const v = parseFloat($("t3-" + f).value), axis = f[1];
    if (!picked || !Number.isFinite(v)) return showNumbers();
    if (f[0] === "p") picked.position[axis] = v;
    else if (f[0] === "r") picked.rotation[axis] = v * Math.PI / 180;
    else {
      const rest = restSize(picked)[axis];
      if (!(v > 0) || !rest) return showNumbers();
      const by = v / rest / picked.scale[axis];
      if ($("t3-lock").checked) picked.scale.multiplyScalar(by);
      else picked.scale[axis] *= by;
    }
    remember();
    showNumbers();
  }

  function pickAt(x, y) {
    const r = canvas.getBoundingClientRect(), ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2), camera);
    let o = ray.intersectObject(scene, true)[0]?.object || null;
    while (o && o.parent !== scene) o = o.parent;
    select(o);
  }

  function removePicked() {
    if (!picked) return;
    const o = picked;
    select(null);
    o.removeFromParent();
    remember();
  }
  function duplicate() {
    if (!picked) return;
    const copy = T.cloneObject(picked), m = onlyMaterial(copy);
    if (m) { const own = m.clone(); copy.traverse(c => { if (c.material) c.material = own; }); }
    copy.position.x += restSize(picked).x * picked.scale.x * 1.1;
    scene.add(copy);
    select(copy);
    remember();
  }

  function dispose(objects) {
    for (const o of objects) o.traverse(c => {
      c.geometry?.dispose();
      for (const m of [c.material].flat()) if (m) { for (const v of Object.values(m)) if (v?.isTexture) v.dispose(); m.dispose(); }
    });
  }
  const mayReplace = what => !isDirty() || confirm(`${what} Your 3D scene has changes that aren't saved, and they would be lost.`);
  // Shows `items` as a new scene that has nothing to undo.
  function startWith(items, name) {
    select(null);
    const old = new Set(past.flat().map(e => e.o));
    scene.clear();
    dispose(old);
    for (const item of items) scene.add(item);
    past = []; now = -1;
    fileName = name;
    $("t3-file").value = name;
    remember();
    savedAt = past[now];
    changed();
    frameView();
  }

  // Puts a loaded model on the floor, with its handle under its middle.
  function asItem(model, name) {
    if (model.userData?.slScene && model.children.length === 1) return model.children[0];
    const box = boxOf(model), mid = box.getCenter(new T.Vector3()), item = new T.Group();
    model.position.sub(new T.Vector3(mid.x, box.min.y, mid.z));
    item.name = name;
    item.add(model);
    return item;
  }
  function addToScene(item) {
    const there = sceneSize(), box = boxOf(scene);
    if (there) {
      const s = restSize(item), own = Math.max(s.x, s.y, s.z) * item.scale.x;
      if (own && (own > there * 10 || own < there / 10)) item.scale.multiplyScalar(there / own);
      item.position.x += box.max.x - boxOf(item).min.x + there * .1;
    }
    scene.add(item);
    select(item);
    remember();
    frameView();
  }

  const SHAPES = {
    box: () => new T.BoxGeometry(1, 1, 1), ball: () => new T.SphereGeometry(.5, 48, 24), cylinder: () => new T.CylinderGeometry(.5, .5, 1, 48),
    cone: () => new T.ConeGeometry(.5, 1, 48), ring: () => new T.TorusGeometry(.4, .14, 24, 64), plate: () => new T.BoxGeometry(2, .06, 2),
  };
  async function addShape(kind) {
    await engine();
    const geometry = SHAPES[kind](), mesh = new T.Mesh(geometry, new T.MeshStandardMaterial({ color: 0xc9b8dc, roughness: .6 }));
    geometry.computeBoundingBox();
    const s = sceneSize();
    if (s) mesh.scale.setScalar(s / 2);
    mesh.position.y = -geometry.boundingBox.min.y * mesh.scale.y;
    mesh.name = kind[0].toUpperCase() + kind.slice(1);
    addToScene(mesh);
  }

  // ---------- Reading and writing files ----------
  const plainMaterial = m => {
    if (!m.isMeshStandardMaterial && !m.isMeshBasicMaterial) {
      m = new T.MeshStandardMaterial({
        name: m.name, color: m.color || 0xcccccc, map: m.map || null, normalMap: m.normalMap || null, emissive: m.emissive || 0, emissiveMap: m.emissiveMap || null,
        opacity: m.opacity, transparent: m.transparent, alphaTest: m.alphaTest, side: m.side, vertexColors: m.vertexColors, roughness: .7, metalness: 0,
      });
    }
    // A picture that didn't come with the model
    for (const [k, v] of Object.entries(m)) if (v?.isTexture && !v.image?.width) { m[k] = null; m.needsUpdate = true; }
    return m;
  };

  async function read(main, entries) {
    const type = typeOf(main.path), data = await main.blob.arrayBuffer(), text = () => new TextDecoder().decode(data);
    const made = [], manager = new T.LoadingManager();
    let idle = Promise.resolve();
    manager.onStart = () => { idle = new Promise(done => { manager.onLoad = done; }); };
    // Models may only use files that came with them, never something on the internet.
    manager.setURLModifier(url => {
      if (/^(blob|data):/.test(url)) return url;
      const file = findFile(entries, url);
      if (!file) return "data:,";
      made.push(URL.createObjectURL(file.blob));
      return made.at(-1);
    });
    let model;
    try {
      if (type === "glb" || type === "gltf") {
        if (type === "glb" && new TextDecoder().decode(data.slice(0, 4)) !== "glTF") throw new Error("The file is damaged, or it isn't really a GLB.");
        if (type === "gltf") {
          const lost = (JSON.parse(text()).buffers || []).find(b => b.uri && !b.uri.startsWith("data:") && !findFile(entries, b.uri));
          if (lost) throw new Error(`It also needs ${baseName(lost.uri)}. Choose both files together, or a zip that holds them.`);
        }
        const draco = new T.DRACOLoader();
        draco.setDecoderPath({ js: new URL("vendor/draco_wasm_wrapper.js", document.baseURI).href, wasm: new URL("vendor/draco_decoder.wasm", document.baseURI).href });
        try {
          model = (await new T.GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(T.MeshoptDecoder).parseAsync(type === "glb" ? data : text(), "")).scene;
        } finally { draco.dispose(); }
      } else if (type === "obj") {
        const loader = new T.OBJLoader(manager), source = text(), mtl = findFile(entries, source.match(/^mtllib\s+(.+?)\s*$/m)?.[1] || "?");
        if (mtl) {
          const materials = new T.MTLLoader(manager).parse(await mtl.blob.text(), "");
          materials.preload();
          loader.setMaterials(materials);
        }
        model = loader.parse(source);
      } else if (type === "stl" || type === "ply") {
        const geometry = type === "stl" ? new T.STLLoader().parse(data) : new T.PLYLoader().parse(data);
        if (type === "ply" && !geometry.index) throw new Error("It only holds points, not a surface.");
        if (!geometry.attributes.normal) geometry.computeVertexNormals();
        model = new T.Mesh(geometry, new T.MeshStandardMaterial({ color: 0xcccccc, roughness: .7, vertexColors: Boolean(geometry.attributes.color) }));
      } else if (type === "fbx") model = new T.FBXLoader(manager).parse(data, "");
      else model = new T.ThreeMFLoader(manager).parse(data);
      await idle;
    } finally { made.forEach(u => URL.revokeObjectURL(u)); }
    // Files for 3D printing have Z pointing up
    if (type === "stl" || type === "3mf") { const up = new T.Group(); model.rotation.x = -Math.PI / 2; up.add(model); model = up; }
    let surfaces = 0;
    const extra = [];
    model.traverse(c => {
      if (c.isLight || c.isCamera) extra.push(c);
      if (!c.isMesh) return;
      surfaces++;
      c.material = Array.isArray(c.material) ? c.material.map(plainMaterial) : plainMaterial(c.material);
    });
    extra.forEach(c => { if (!c.children.length) c.removeFromParent(); });
    if (!surfaces) throw new Error("It holds no 3D surface.");
    return model;
  }

  const toGlb = async object => new Blob([await new T.GLTFExporter().parseAsync(object, { binary: true })], { type: "model/gltf-binary" });

  async function store3d(name, blob, replace) {
    const r = await fetch(`${base}/3d/save?name=${encodeURIComponent(name)}${replace ? "&replace=1" : ""}`, { method: "POST", headers: { "Content-Type": "model/gltf-binary" }, body: blob });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d.name;
  }
  const storeThumb = (name, object) => helper("/3d/thumb", { name, dataUrl: thumbnail(object) }).catch(() => {});

  async function busy(text, work) {
    $("t3-busy").textContent = text;
    $("t3-busy").hidden = false;
    // Lets the text appear before the page is occupied with a large file. A timer, because frames stop in a hidden window.
    await new Promise(r => setTimeout(r, 30));
    try { return await work(); }
    catch (err) { toast(err.message || "Something went wrong."); }
    finally { $("t3-busy").hidden = true; }
  }

  // Everything in the chosen files, with zips unpacked.
  async function unpack(files) {
    const entries = [];
    for (const f of files) {
      if (typeOf(f.name) !== "zip") { entries.push({ path: f.name, blob: f }); continue; }
      let total = 0;
      const inside = T.unzipSync(new Uint8Array(await f.arrayBuffer()), { filter: e => {
        total += e.originalSize;
        if (total > 1.5e9) throw new Error(`${f.name} is too large to unpack.`);
        return !/(^|\/)(__MACOSX|\.)/.test(e.name) && !e.name.endsWith("/");
      } });
      for (const [path, bytes] of Object.entries(inside)) entries.push({ path, blob: new Blob([bytes]) });
    }
    return entries;
  }

  async function importFiles(files) {
    await engine();
    await busy("Importing…", async () => {
      const entries = await unpack(files), mains = entries.filter(e => MODEL_TYPES.includes(typeOf(e.path)));
      if (!mains.length) throw new Error("No 3D model in there. GLB, glTF, OBJ, STL, PLY, FBX, 3MF and zip files work.");
      const failed = [];
      for (const main of mains) {
        try {
          const model = await read(main, entries);
          const name = await store3d(plainName(main.path), typeOf(main.path) === "glb" ? main.blob : await toGlb(model));
          await storeThumb(name, model);
          if (mains.length === 1) show(model, name);
          else dispose([model]);
        } catch (err) { failed.push(`${baseName(main.path)}: ${err.message}`); }
      }
      await refreshLibrary();
      if (mains.length > 1) openPanel("library");
      const ok = mains.length - failed.length;
      if (failed.length) throw new Error(`${ok ? `${ok} imported. ` : ""}Couldn't import ${failed[0]}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ""}`);
      toast(ok === 1 ? "Imported, and added to your library." : `${ok} models added to your library.`);
    });
  }

  // A model that was just made or fetched: it opens on an empty scene, and joins the one you're working on otherwise.
  function show(model, name) {
    if (scene.children.length) addToScene(asItem(model, name));
    else startWith(partsOf(model, name), name);
  }
  const partsOf = (model, name) => model.userData?.slScene ? [...model.children] : [asItem(model, name)];

  async function fromLibrary(name) {
    const r = await fetch(`${base}/3d/file?name=${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    const model = await read({ path: name + ".glb", blob: await r.blob() }, []);
    if (!library.find(i => i.name === name)?.thumb) { await storeThumb(name, model); refreshLibrary(); }
    return model;
  }

  async function save() {
    const name = $("t3-file").value.trim() || "Scene";
    select(null);
    await busy("Saving…", async () => {
      const step = past[now], blob = await toGlb(scene);
      fileName = await store3d(name, blob, name === fileName && library.some(i => i.name === name));
      $("t3-file").value = fileName;
      savedAt = step;
      const keep = [...scene.children];
      await storeThumb(fileName, scene);
      if (!scene.parent) world.add(scene);
      if (scene.children.length !== keep.length) scene.add(...keep);
      changed();
      await refreshLibrary();
      toast(`Saved ${fileName} to your library.`);
    });
  }

  function download(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  async function exportAs(type) {
    const name = ($("t3-file").value.trim() || "Scene").replace(/[\\/:*?"<>|]+/g, " ");
    select(null);
    await busy("Exporting…", async () => {
      if (type === "glb") return download(await toGlb(scene), `${name}.glb`);
      if (type === "obj") return download(new Blob([new T.OBJExporter().parse(scene)], { type: "text/plain" }), `${name}.obj`);
      const mm = parseFloat($("t3-mm").value);
      if (!(mm > 0)) throw new Error("Enter how long the longest side is, in millimetres.");
      const by = mm / sceneSize();
      scene.rotation.x = Math.PI / 2;
      scene.scale.setScalar(by);
      scene.updateMatrixWorld(true);
      try { download(new Blob([new T.STLExporter().parse(scene, { binary: true })], { type: "model/stl" }), `${name}.stl`); }
      finally { scene.rotation.x = 0; scene.scale.setScalar(1); scene.updateMatrixWorld(true); draw(); }
    });
  }

  // ---------- Library ----------
  let library = [];
  async function refreshLibrary() {
    try {
      library = (await helper("/3d/library")).items;
      $("t3-lib-note").textContent = "";
    } catch (err) { $("t3-lib-note").textContent = `Your library can't be read: ${err.message}`; }
    drawLibrary();
  }
  function drawLibrary() {
    const q = $("t3-lib-q").value.trim().toLowerCase(), items = library.filter(i => i.name.toLowerCase().includes(q));
    $("t3-lib-q").hidden = library.length < 7 && !q;
    $("t3-lib").innerHTML = items.map(i => `<div class="t3-card" data-name="${esc(i.name)}">
      <button type="button" class="t3-card-open" data-do="open" title="Open ${esc(i.name)}">${i.thumb ? `<img src="${esc(`${base}/3d/thumb?name=${encodeURIComponent(i.name)}&v=${i.thumb}`)}" alt="" loading="lazy">` : `<span class="t3-noimg"></span>`}<b>${esc(i.name)}</b><span class="dim">${mb(i.size)}</span></button>
      <div class="t3-card-acts"><button type="button" class="quiet" data-do="add" title="Put it into the open scene">Add</button><button type="button" class="quiet" data-do="rename">Rename</button><button type="button" class="quiet danger" data-do="delete">Delete</button></div>
    </div>`).join("") || `<p class="dim">${library.length ? "No model has that name." : "Models that you import, make or save are kept here."}</p>`;
  }
  async function libraryAction(name, what) {
    if (what === "delete") {
      if (!confirm(`Delete ${name} from your library? The file is removed from this PC.`)) return;
      await helper("/3d/delete", { name });
      if (name === fileName) { savedAt = null; changed(); }   // the scene still shows it, and can be saved again
      return refreshLibrary();
    }
    if (what === "rename") {
      const to = prompt("New name", name)?.trim();
      if (!to || to === name) return;
      const got = (await helper("/3d/rename", { name, to })).name;
      if (name === fileName) { fileName = got; $("t3-file").value = got; }
      return refreshLibrary();
    }
    await engine();
    if (what === "open" && !mayReplace(`Open ${name}?`)) return;
    await busy(`Opening ${name}…`, async () => {
      const model = await fromLibrary(name);
      if (what === "open") startWith(partsOf(model, name), name);
      else addToScene(asItem(model, name));
    });
  }

  // ---------- Find: free models from Poly Haven ----------
  let findPage = 0, findRun = 0;
  async function find(more = false) {
    const run = ++findRun, q = $("t3-find-q").value.trim(), box = $("t3-found");
    findPage = more ? findPage + 1 : 0;
    if (!more) box.innerHTML = `<p class="dim">Searching…</p>`;
    $("t3-find-more").hidden = true;
    try {
      const d = await helper(`/3d/find?q=${encodeURIComponent(q)}&page=${findPage}`);
      if (run !== findRun) return;
      const html = d.items.map(i => `<div class="t3-card"><button type="button" class="t3-card-open" data-get="${esc(i.id)}" title="Download ${esc(i.name)}"><img src="${esc(i.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer"><b>${esc(i.name)}</b><span class="dim">${esc(i.by || "Poly Haven")}</span></button></div>`).join("");
      if (more) box.insertAdjacentHTML("beforeend", html);
      else box.innerHTML = html || `<p class="dim">Nothing found. Try one English word, such as chair, plant or lamp.</p>`;
      $("t3-find-more").hidden = !d.more;
    } catch (err) {
      if (run === findRun) { if (more) findPage--; else box.innerHTML = ""; box.insertAdjacentHTML("beforeend", `<p class="dim">Poly Haven can't be reached: ${esc(err.message)}</p>`); $("t3-find-more").hidden = !more; }
    }
  }
  async function getFound(id, button) {
    await engine();
    button.disabled = true;
    await busy("Downloading from Poly Haven…", async () => {
      const { name } = await helper("/3d/get", { id });
      await refreshLibrary();
      show(await fromLibrary(name), name);
      toast(`${name} is in your library now.`);
    });
    button.disabled = false;
  }

  // ---------- Create: a model from a picture ----------
  let picture = null, drawn = null, status = null, job = null, asking = false;
  const byText = () => prefs.source === "text";
  function setSource(source) { prefs.source = source; store(PREFS, prefs); }
  function imageModel() {
    const { status: st, disc, settings } = Comfy?.getState?.() || {};
    return settings?.checkpoint || st?.checkpoints?.[0] || disc?.offlineModels?.checkpoints?.[0] || "";
  }
  async function toPicture(source, name) {
    const img = await createImageBitmap(source).catch(() => { throw new Error("This picture can't be read. PNG, JPG and WebP work."); });
    const by = Math.min(1, 2048 / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.round(img.width * by); c.height = Math.round(img.height * by);
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return { dataUrl: c.toDataURL("image/png"), name: plainName(name) };
  }
  async function setPicture(source, name) {
    picture = await toPicture(source, name);
    setSource("image");
    openPanel("create");
    drawCreate();
  }
  // Used by the Images tab.
  async function usePicture(url, name) {
    Models.show("3d");
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error("This image isn't there any more.");
      await setPicture(await r.blob(), name);
    } catch (err) { toast(err.message); }
  }

  const model3d = () => MODELS[prefs.model] ? prefs.model : Object.keys(MODELS).find(k => status?.files?.[k]) || "turbo";
  const downloading = () => (Models.getJobs?.() || []).filter(j => j.state === "downloading" && j.names?.some(n => missingFiles(status?.files, model3d()).some(d => d.filename === n)));
  async function refreshStatus() {
    if (asking) return;
    asking = true;
    try { status = await helper("/3d/status"); } catch { status = null; }
    asking = false;
    drawCreate();
  }
  function drawCreate() {
    $("t3-pic").innerHTML = picture ? `<img src="${esc(picture.dataUrl)}" alt="The picture to turn into 3D"><span>Change picture</span>` : `<b>Choose a picture</b><span class="dim">One clear subject, seen whole, works best</span>`;
    document.querySelectorAll("#t3-source button").forEach(b => b.setAttribute("aria-pressed", (b.dataset.source === "text") === byText()));
    $("t3-pic").hidden = $("t3-from-images").hidden = byText();
    $("t3-by-text").hidden = !byText();
    if ($("t3-painter").innerHTML !== $("cm-ckpt").innerHTML) $("t3-painter").innerHTML = $("cm-ckpt").innerHTML;
    $("t3-painter").value = $("cm-ckpt").value;
    $("t3-model").value = model3d();
    $("t3-model-note").textContent = MODELS[model3d()].note + (smallCard() && model3d() === "pixal" ? " That can be tight on your graphics card, so start with Fast." : "");
    $("t3-drawn").hidden = !drawn;
    if (drawn) $("t3-drawn").src = drawn.dataUrl;
    document.querySelectorAll("#t3-quality button").forEach(b => b.setAttribute("aria-pressed", b.dataset.q === quality()));
    const took = prefs.seconds[`${model3d()} ${quality()}`];
    $("t3-quality-note").textContent = { fast: "Less detail in the least time. Good for a first try.", standard: "Good detail for most things.", high: smallCard() ? "The most detail. Your graphics card probably doesn't have enough memory for it." : "The most detail. Needs the most time and graphics memory." }[quality()]
      + (took ? ` Last time it took ${took < 90 ? `${took} seconds` : `${Math.round(took / 60)} minutes`}.` : "");
    const missing = missingFiles(status?.files, model3d()), loading = downloading().length > 0;
    const setup = !status ? "The app's local helper isn't answering, so models can't be made right now."
      : !status.installed && !status.reachable ? "This needs ComfyUI, the program that also makes your images. The app can't find it on this PC yet. Install it, then click Rescan PC in Images."
        : status.supported === false ? "Your ComfyUI is too old for this. Update ComfyUI, restart it, then come back here."
          : missing.length ? (loading ? "Downloading the files. You can keep using the app, and Downloads at the top shows how far it is." : `This needs ${missing.length === 1 ? "one file" : `${missing.length} files`} from Hugging Face, once.`) : "";
    $("t3-setup").hidden = !setup;
    $("t3-setup-text").textContent = setup;
    const get = $("t3-setup-get");
    get.hidden = !status || status.supported === false || !missing.length || loading || !(status.installed || status.reachable);
    get.textContent = `Download (${mb(missing.reduce((n, f) => n + f.bytes, 0))})`;
    $("t3-make").hidden = Boolean(job);
    $("t3-night").disabled = $("t3-make").disabled = !(byText() ? $("t3-text").value.trim() : picture) || Boolean(setup);
    $("t3-job").hidden = !job;
  }

  async function downloadFiles() {
    $("t3-setup-get").disabled = true;
    try {
      for (const f of missingFiles(status?.files, model3d())) {
        const payload = { source: "hf", url: `${HF}${f.repo}/resolve/main/${f.folder || f.subfolder}/${f.filename}`, filename: f.filename, subfolder: f.subfolder, repo: f.repo };
        try { Models.recordDownloadIntent?.(await helper("/download/ext", payload), "ext", payload); }
        catch (err) { if (!/already (installed|downloading)/i.test(err.message || "")) throw err; }
      }
      await Models.pollDownloads?.();
    } catch (err) { toast(err.message || "The download couldn't start."); }
    $("t3-setup-get").disabled = false;
    drawCreate();
  }

  function setJob(text, percent) {
    $("t3-job-text").textContent = text;
    $("t3-job-bar").style.width = `${percent}%`;
    root.SLMultitaskerTasks?.set("3d", { active: true, percent, detail: text });
  }
  async function drawText(text, mine) {
    mine.drawing = true;
    let im;
    try {
      im = await Comfy.runImageJob({
        prompt: textPrompt(text), size: { width: 1024, height: 1024 }, skipAttachments: true,
        paramOverrides: { plain: true, batchSize: 1, negative: TEXT_NEGATIVE },
        onStatus: s => { if (job === mine) setJob(`Drawing the picture. ${s}`, Math.min(25, 5 + (Date.now() - mine.at) / 3000)); },
      });
    } catch (err) { throw err.message === "Cancelled." ? new Error("Stopped.") : err; }
    finally { mine.drawing = false; }
    const r = await fetch(Comfy.viewUrl(im));
    if (!r.ok) throw new Error("The picture couldn't be read from ComfyUI.");
    const made = await toPicture(await r.blob(), mine.name);
    if (job !== mine) throw new Error("Stopped.");
    drawn = made;
    mine.from = 25;
    drawCreate();
    // Both models together need more memory than most PCs have.
    await helper("/comfy/free", { unload_models: true, free_memory: true }).catch(() => {});
    return made;
  }
  async function make() {
    const text = byText() ? $("t3-text").value.trim() : "";
    if (job || !(byText() ? text : picture)) return;
    const mine = job = { name: text ? pictureName({ prompt: text }) : picture.name, model: model3d(), quality: quality(), at: Date.now() };
    const stopped = () => { if (job !== mine) throw new Error("Stopped."); };
    let source = picture;
    if (text) drawn = null;
    drawCreate();
    try {
      setJob("Getting ready…", 1);
      // The image job asks this itself.
      if (!text && root.SLMultitaskerQoL?.guardVramAsync && !await root.SLMultitaskerQoL.guardVramAsync({ target: "comfy", label: "3D model" })) throw new Error("Stopped.");
      stopped();
      const comfy = await Comfy.ensureReady((text, pct) => { if (job === mine) setJob(text, Math.min(8, (pct || 0) / 12)); });
      stopped();
      if (text && !imageModel() && !comfy?.checkpoints?.length) throw new Error("Text to model needs an image model to draw with. Get one in Models, under Hugging Face · Image.");
      await refreshStatus();
      stopped();
      if (!$("t3-setup").hidden) throw new Error($("t3-setup-text").textContent);
      if (text) {
        source = await drawText(text, mine);
        stopped();
      }
      const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
      const image = (await helper("/comfy/upload", { dataUrl: source.dataUrl, filename: `slm3d_${id}.png`, overwrite: true })).name;
      stopped();
      const sent = await helper("/comfy/generate", { prompt: buildModelGraph({ image, files: status.files, model: mine.model, quality: mine.quality, seed: Math.floor(Math.random() * 2 ** 32), prefix: `slm3d_${id}` }) });
      if (!sent.promptId) throw new Error(sent.error || "ComfyUI didn't accept the job.");
      if (job !== mine) { cancel(sent.promptId); throw new Error("Stopped."); }
      mine.promptId = sent.promptId;
      store(JOB, mine);
      await follow(mine);
    } catch (err) { endJob(mine, err); }
  }
  // The same model as Make 3D model would make, as a job for studio-night.js.
  async function nightJob(onStatus) {
    const text = byText() ? $("t3-text").value.trim() : "", source = picture;
    if (!(byText() ? text : source)) throw new Error(byText() ? "Describe a 3D model first." : "Choose a picture first.");
    const comfy = await Comfy.ensureReady(onStatus);
    if (text && !imageModel() && !comfy?.checkpoints?.length) throw new Error("Text to model needs an image model to draw with. Get one in Models, under Hugging Face · Image.");
    status = await helper("/3d/status");
    drawCreate();
    if (!$("t3-setup").hidden) throw new Error($("t3-setup-text").textContent);
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    const image = text ? "@picture" : (await helper("/comfy/upload", { dataUrl: source.dataUrl, filename: `slm3d_${id}.png`, overwrite: true })).name;
    const graph = buildModelGraph({ image, files: status.files, model: model3d(), quality: quality(), seed: Math.floor(Math.random() * 2 ** 31), prefix: `slm3d_${id}` });
    return {
      kind: "3d", title: text ? pictureName({ prompt: text }) : source.name, meta: text ? { prompt: textPrompt(text) } : {},
      steps: text ? [Comfy.plainGraph(textPrompt(text), { width: 1024, height: 1024 }, { negative: TEXT_NEGATIVE }), graph] : [graph],
    };
  }
  // Opens a model that the night shift put into the library.
  async function openModel(name) {
    Models.show("3d");
    await refreshLibrary();
    await libraryAction(name, "open");
  }

  // Also picks up a job that was running when the page closed.
  async function follow(mine) {
    const from = mine.from || 8;
    let quiet = 0, best = from, startedAt = 0;
    while (job === mine) {
      let p = null;
      try { p = await helper(`/comfy/progress?id=${encodeURIComponent(mine.promptId)}`); quiet = 0; }
      catch (err) { if (++quiet > 20) throw new Error(`ComfyUI stopped answering: ${err.message}`); }
      if (job !== mine) return;
      if (p?.error) throw new Error(explain(p.error));
      if (p?.done) break;
      if (p) {
        // ComfyUI forgets its queue when it restarts
        if (p.phase !== "queued" && !p.totalNodes && Date.now() - mine.at > 6e4 && ++mine.lost > 20) throw new Error("ComfyUI was restarted, so this model wasn't finished.");
        mine.phase = p.phase;
        if (p.phase !== "queued") startedAt ||= Date.now();
        const part = p.maxSteps ? p.step / p.maxSteps : 0;
        if (p.totalNodes) best = Math.max(best, from + (98 - from) * (p.completedNodes + part) / p.totalNodes);
        const s = Math.round((Date.now() - mine.at) / 1000);
        setJob(`${p.nodeLabel || "Working"}${p.maxSteps > 1 ? ` (${p.step} of ${p.maxSteps})` : ""} · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`, Math.round(best));
      }
      await new Promise(r => setTimeout(r, 1500));
    }
    if (job !== mine) return;
    setJob("Adding it to your library…", 99);
    const { name } = await helper("/3d/collect", { promptId: mine.promptId, name: mine.name });
    if (startedAt) { prefs.seconds[`${mine.model} ${mine.quality}`] = Math.round((Date.now() - startedAt) / 1000); store(PREFS, prefs); }
    endJob(mine);
    await refreshLibrary();
    try {
      await engine();
      show(await fromLibrary(name), name);
      toast(`${name} is ready, and it's in your library.`);
    } catch (err) { toast(`${name} is in your library, but it couldn't be shown: ${err.message}`); }
  }
  function endJob(mine, err) {
    if (job !== mine) return;
    job = null;
    store(JOB, null);
    root.SLMultitaskerTasks?.set("3d", err ? (err.message === "Stopped." ? {} : { error: true, detail: explain(err.message) }) : { done: true, detail: "Your 3D model is ready" });
    if (err) toast(explain(err.message));
    drawCreate();
  }
  function cancel(id, running) {
    helper("/comfy/queue/delete", { delete: [id] }).catch(() => {});
    if (running) helper("/comfy/interrupt", {}).catch(() => {});
  }
  function stop() {
    if (!job) return;
    const { promptId, phase, drawing } = job;
    endJob(job, new Error("Stopped."));
    if (drawing) Comfy.stopImageJob();
    if (promptId) cancel(promptId, phase && phase !== "queued");   // an image that is being made keeps running
  }

  // The images made in the Images tab
  function chooseImage() {
    const all = (Comfy?.getGallery?.() || []).filter(im => im.filename && !im.localClipId && !/video|animated/.test(im.mediaType || "") && !/\.(mp4|webm|mov|mkv|gif|apng)$/i.test(im.filename));
    if (!all.length) return toast("There are no images yet. Make one in Images first.");
    $("t3-img-list").innerHTML = all.slice(0, 60).map((im, i) => `<button type="button" data-i="${i}" title="${esc((im.prompt || "").slice(0, 120))}"><img src="${esc(Comfy.viewUrl(im))}" alt="${esc((im.prompt || "Image").slice(0, 80))}" loading="lazy"></button>`).join("");
    $("t3-img-list").onclick = e => {
      const b = e.target.closest("button");
      if (!b) return;
      $("t3-img-box").close();
      const im = all[b.dataset.i];
      usePicture(Comfy.viewUrl(im), pictureName(im));
    };
    $("t3-img-box").showModal();
  }
  const pictureName = im => String(im.prompt || "").split(/[,.\n]/)[0].replace(/[<>()[\]{}:"/\\|?*]+/g, " ").trim().slice(0, 40).trim() || "Model from image";

  // ---------- Wiring ----------
  function openPanel(which) {
    document.querySelectorAll("#t3-tabs button").forEach(b => b.setAttribute("aria-pressed", b.dataset.t3 === which));
    for (const p of ["create", "library", "find"]) $("t3-" + p).hidden = p !== which;
    if (which === "find" && !$("t3-found").innerHTML) find();
    if (which === "create") refreshStatus();
  }
  function choose(accept, multiple, use) {
    const i = document.createElement("input");
    i.type = "file"; i.accept = accept; i.multiple = multiple;
    i.onchange = () => { if (i.files.length) use([...i.files]); };
    i.click();
  }
  const isPicture = f => /\.(png|jpe?g|webp)$/i.test(f.name);
  function dropped(files) {
    if (files.length === 1 && isPicture(files[0])) setPicture(files[0], files[0].name).catch(err => toast(err.message));
    else importFiles(files).catch(() => {});
  }
  const mode = m => { gizmo.setMode(m); document.querySelectorAll("#t3-modes button").forEach(b => b.setAttribute("aria-pressed", b.dataset.mode === m)); draw(); };
  const act = fn => () => engine().then(fn).catch(() => {});

  $("t3-tabs").onclick = e => { const b = e.target.closest("[data-t3]"); if (b) openPanel(b.dataset.t3); };
  $("t3-source").onclick = e => { const b = e.target.closest("[data-source]"); if (b) { setSource(b.dataset.source); drawCreate(); } };
  $("t3-text").oninput = drawCreate;
  $("t3-model").innerHTML = Object.entries(MODELS).map(([k, m]) => `<option value="${k}">${esc(m.name)}</option>`).join("");
  $("t3-model").onchange = e => { prefs.model = e.target.value; store(PREFS, prefs); drawCreate(); };
  // Images keeps the choice, with the steps and extra files that belong to it.
  $("t3-painter").onchange = e => { $("cm-ckpt").value = e.target.value; $("cm-ckpt").dispatchEvent(new Event("change")); };
  $("t3-pic").onclick = () => choose("image/png,image/jpeg,image/webp", false, ([f]) => setPicture(f, f.name).catch(err => toast(err.message)));
  $("t3-from-images").onclick = chooseImage;
  $("t3-quality").onclick = e => { const b = e.target.closest("[data-q]"); if (b) { prefs.quality = b.dataset.q; store(PREFS, prefs); drawCreate(); } };
  $("t3-setup-get").onclick = downloadFiles;
  $("t3-make").onclick = make;
  $("t3-stop").onclick = stop;
  $("t3-shapes").onclick = e => { const b = e.target.closest("[data-shape]"); if (b) addShape(b.dataset.shape).catch(() => {}); };
  $("t3-import").onclick = () => choose([...MODEL_TYPES.map(t => "." + t), ".zip", ".bin", ".mtl", ".png", ".jpg", ".jpeg", ".webp"].join(), true, files => importFiles(files).catch(() => {}));
  $("t3-folder").onclick = () => helper("/3d/folder", {}).catch(err => toast(err.message));
  $("t3-lib-q").oninput = drawLibrary;
  $("t3-lib").onclick = e => {
    const b = e.target.closest("[data-do]");
    if (b) libraryAction(b.closest("[data-name]").dataset.name, b.dataset.do).catch(err => toast(err.message));
  };
  $("t3-find-form").onsubmit = e => { e.preventDefault(); find(); };
  $("t3-find-more").onclick = () => find(true);
  $("t3-found").onclick = e => { const b = e.target.closest("[data-get]"); if (b) getFound(b.dataset.get, b).catch(() => {}); };
  $("t3-modes").onclick = e => { const b = e.target.closest("[data-mode]"); if (b) act(() => mode(b.dataset.mode))(); };
  $("t3-undo").onclick = act(() => travel(-1));
  $("t3-redo").onclick = act(() => travel(1));
  $("t3-dup").onclick = act(duplicate);
  $("t3-del").onclick = act(removePicked);
  $("t3-frame").onclick = act(() => frameView(picked || scene));
  $("t3-new").onclick = act(() => { if (mayReplace("Start a new scene?")) startWith([], ""); });
  $("t3-save").onclick = act(save);
  $("t3-export").onclick = act(() => { $("t3-mm").value = printLength(sceneSize()); $("t3-export-box").showModal(); });
  $("t3-export-box").onclick = e => { const b = e.target.closest("[data-as]"); if (b) { $("t3-export-box").close(); exportAs(b.dataset.as); } };
  $("t3-name").onchange = () => { if (picked) { picked.name = $("t3-name").value.trim() || picked.name; remember(); } };
  $("t3-colour").oninput = () => { const m = picked && onlyMaterial(picked); if (m) { m.color.set($("t3-colour").value); draw(); } };
  $("t3-colour").onchange = () => { if (picked) remember(); };
  for (const f of FIELDS) $("t3-" + f).onchange = () => applyNumber(f);

  let down = null;
  $("t3-canvas").addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; });
  $("t3-canvas").addEventListener("pointerup", e => {
    const still = down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5;
    down = null;
    if (still && e.button === 0 && T && !gizmo.axis) pickAt(e.clientX, e.clientY);
  });
  $("view-3d").addEventListener("keydown", e => {
    if (!T || e.target.closest("input, textarea, select, dialog")) return;
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    const todo = ctrl ? { z: () => travel(e.shiftKey ? 1 : -1), y: () => travel(1), d: duplicate, s: () => { if (!$("t3-save").disabled) save(); } }[key]
      : { delete: removePicked, backspace: removePicked, escape: () => select(null), f: () => frameView(picked || scene), w: () => mode("translate"), e: () => mode("rotate"), r: () => mode("scale") }[key];
    if (!todo) return;
    e.preventDefault();
    e.stopPropagation();
    todo();
  });
  root.addEventListener("beforeunload", e => { if (isDirty()) e.preventDefault(); });
  document.addEventListener("visibilitychange", draw);
  root.addEventListener("sl-view", e => {
    if (e.detail !== "3d") return;
    engine().then(fit).catch(() => {});
    refreshStatus();
    if (!Comfy.getState().disc) Comfy.refresh(false).catch(() => {});
    refreshLibrary();
  });
  root.addEventListener("sl-comfy-state", drawCreate);
  let wasLoading = false;
  root.addEventListener("sl-downloads-update", () => {
    const loading = downloading().length > 0;
    if (wasLoading && !loading) refreshStatus();
    else if (wasLoading !== loading) drawCreate();
    wasLoading = loading;
  });

  drawCreate();
  const left = load(JOB, null);
  if (left?.promptId) {
    job = { ...left, lost: 0 };
    drawCreate();
    follow(job).catch(err => endJob(job, err));
  }

  return { ...shared, usePicture, pictureName, dropped, isDirty, nightJob, openModel };
});
