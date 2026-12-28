// SL Multitasker: Interactive visual Node Graph editor for ComfyUI API-format workflows.
// Zero-dependency SVG bezier wires + draggable HTML node cards + pan/zoom + offline model dropdowns.
(() => {
  const SOCKET_COLORS = {
    MODEL: "#a78bfa",
    CLIP: "#fbbf24",
    VAE: "#f87171",
    CONDITIONING: "#fb923c",
    LATENT: "#f472b6",
    IMAGE: "#38bdf8",
    MASK: "#2ee59d",
    CONTROL_NET: "#34d399",
    UPSCALE_MODEL: "#60a5fa",
  };

  // Core node catalog with typed inputs/outputs and default widget values
  const NODE_DEFS = {
    CheckpointLoaderSimple: {
      title: "Load Checkpoint",
      category: "Loaders",
      inputs: { ckpt_name: { type: "COMBO", modelKey: "checkpoints", default: "" } },
      outputs: [{ name: "MODEL", type: "MODEL" }, { name: "CLIP", type: "CLIP" }, { name: "VAE", type: "VAE" }],
    },
    LoraLoader: {
      title: "Load LoRA",
      category: "Loaders",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        clip: { type: "CLIP", linkOnly: true },
        lora_name: { type: "COMBO", modelKey: "loras", default: "" },
        strength_model: { type: "FLOAT", default: 0.8, min: -4, max: 4, step: 0.05 },
        strength_clip: { type: "FLOAT", default: 0.8, min: -4, max: 4, step: 0.05 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }, { name: "CLIP", type: "CLIP" }],
    },
    VAELoader: {
      title: "Load VAE",
      category: "Loaders",
      inputs: { vae_name: { type: "COMBO", modelKey: "vaes", default: "" } },
      outputs: [{ name: "VAE", type: "VAE" }],
    },
    CLIPSetLastLayer: {
      title: "CLIP Set Last Layer",
      category: "Conditioning",
      inputs: {
        clip: { type: "CLIP", linkOnly: true },
        stop_at_clip_layer: { type: "INT", default: -2, min: -24, max: -1, step: 1 },
      },
      outputs: [{ name: "CLIP", type: "CLIP" }],
    },
    CLIPTextEncode: {
      title: "CLIP Text Encode",
      category: "Conditioning",
      inputs: {
        clip: { type: "CLIP", linkOnly: true },
        text: { type: "TEXT", default: "" },
      },
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING" }],
    },
    EmptyLatentImage: {
      title: "Empty Latent Image",
      category: "Latent",
      inputs: {
        width: { type: "INT", default: 1024, min: 64, max: 4096, step: 64 },
        height: { type: "INT", default: 1024, min: 64, max: 4096, step: 64 },
        batch_size: { type: "INT", default: 1, min: 1, max: 16, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    LoadImage: {
      title: "Load Image",
      category: "Image",
      inputs: { image: { type: "STRING", default: "" } },
      outputs: [{ name: "IMAGE", type: "IMAGE" }, { name: "MASK", type: "MASK" }],
    },
    VAEEncode: {
      title: "VAE Encode",
      category: "Latent",
      inputs: {
        pixels: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    VAEEncodeForInpaint: {
      title: "VAE Encode (Inpaint)",
      category: "Latent",
      inputs: {
        pixels: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        mask: { type: "MASK", linkOnly: true },
        grow_mask_by: { type: "INT", default: 6, min: 0, max: 64, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    ControlNetLoader: {
      title: "Load ControlNet",
      category: "Loaders",
      inputs: { control_net_name: { type: "COMBO", modelKey: "controlnets", default: "" } },
      outputs: [{ name: "CONTROL_NET", type: "CONTROL_NET" }],
    },
    ControlNetApplyAdvanced: {
      title: "Apply ControlNet",
      category: "Conditioning",
      inputs: {
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        control_net: { type: "CONTROL_NET", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        strength: { type: "FLOAT", default: 0.8, min: 0, max: 2, step: 0.05 },
        start_percent: { type: "FLOAT", default: 0, min: 0, max: 1, step: 0.05 },
        end_percent: { type: "FLOAT", default: 1, min: 0, max: 1, step: 0.05 },
      },
      outputs: [{ name: "POSITIVE", type: "CONDITIONING" }, { name: "NEGATIVE", type: "CONDITIONING" }],
    },
    KSampler: {
      title: "KSampler",
      category: "Sampling",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        latent_image: { type: "LATENT", linkOnly: true },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        steps: { type: "INT", default: 24, min: 1, max: 150, step: 1 },
        cfg: { type: "FLOAT", default: 7, min: 0.1, max: 30, step: 0.5 },
        sampler_name: { type: "COMBO", modelKey: "samplers", default: "euler" },
        scheduler: { type: "COMBO", modelKey: "schedulers", default: "normal" },
        denoise: { type: "FLOAT", default: 1, min: 0.01, max: 1, step: 0.05 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    SLRelaySampler: {
      title: "Fast Sampler",
      category: "Sampling",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        latent_image: { type: "LATENT", linkOnly: true },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        steps: { type: "INT", default: 24, min: 1, max: 150, step: 1 },
        cfg: { type: "FLOAT", default: 4, min: 0.1, max: 30, step: 0.5 },
        sampler_name: { type: "COMBO", modelKey: "samplers", default: "euler" },
        scheduler: { type: "COMBO", modelKey: "schedulers", default: "simple" },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    VAEDecode: {
      title: "VAE Decode",
      category: "Latent",
      inputs: {
        samples: { type: "LATENT", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    UpscaleModelLoader: {
      title: "Load Upscaler",
      category: "Loaders",
      inputs: { model_name: { type: "COMBO", modelKey: "upscaleModels", default: "" } },
      outputs: [{ name: "UPSCALE_MODEL", type: "UPSCALE_MODEL" }],
    },
    ImageUpscaleWithModel: {
      title: "Upscale Image",
      category: "Image",
      inputs: {
        upscale_model: { type: "UPSCALE_MODEL", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    ImageScale: {
      title: "Scale Image",
      category: "Image",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        upscale_method: { type: "COMBO", options: ["lanczos", "bicubic", "bilinear", "area", "nearest-exact"], default: "lanczos" },
        width: { type: "INT", default: 1024, min: 64, max: 8192, step: 8 },
        height: { type: "INT", default: 1024, min: 64, max: 8192, step: 8 },
        crop: { type: "COMBO", options: ["disabled", "center"], default: "disabled" },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    ImageScaleBy: {
      title: "Scale Image By",
      category: "Image",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        upscale_method: { type: "COMBO", options: ["lanczos", "bicubic", "bilinear", "area", "nearest-exact"], default: "lanczos" },
        scale_by: { type: "FLOAT", default: 0.5, min: 0.05, max: 8, step: 0.05 },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    LatentUpscaleBy: {
      title: "Latent Upscale By",
      category: "Latent",
      inputs: {
        samples: { type: "LATENT", linkOnly: true },
        upscale_method: { type: "COMBO", options: ["bislerp", "bicubic", "bilinear", "area", "nearest-exact"], default: "bislerp" },
        scale_by: { type: "FLOAT", default: 1.5, min: 1.05, max: 4, step: 0.05 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    UltralyticsDetectorProvider: {
      title: "Ultralytics Detector",
      category: "ADetailer",
      inputs: { model_name: { type: "COMBO", modelKey: "adetailerAll", default: "" } },
      outputs: [
        { name: "BBOX_DETECTOR", type: "BBOX_DETECTOR" },
        { name: "SEGM_DETECTOR", type: "SEGM_DETECTOR" },
      ],
    },
    SAMLoader: {
      title: "Load SAM",
      category: "ADetailer",
      inputs: {
        model_name: { type: "COMBO", modelKey: "samModels", default: "" },
        device_mode: { type: "COMBO", options: ["AUTO", "Prefer GPU", "CPU"], default: "AUTO" },
      },
      outputs: [{ name: "SAM_MODEL", type: "SAM_MODEL" }],
    },
    FaceDetailer: {
      title: "ADetailer (FaceDetailer)",
      category: "ADetailer",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        model: { type: "MODEL", linkOnly: true },
        clip: { type: "CLIP", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        bbox_detector: { type: "BBOX_DETECTOR", linkOnly: true },
        segm_detector_opt: { type: "SEGM_DETECTOR", linkOnly: true },
        sam_model_opt: { type: "SAM_MODEL", linkOnly: true },
        guide_size: { type: "FLOAT", default: 512, min: 64, max: 4096, step: 16 },
        guide_size_for: { type: "BOOLEAN", default: true },
        max_size: { type: "FLOAT", default: 1024, min: 256, max: 4096, step: 16 },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        steps: { type: "INT", default: 20, min: 1, max: 150, step: 1 },
        cfg: { type: "FLOAT", default: 7, min: 0.1, max: 30, step: 0.5 },
        sampler_name: { type: "COMBO", modelKey: "samplers", default: "euler" },
        scheduler: { type: "COMBO", modelKey: "schedulers", default: "normal" },
        denoise: { type: "FLOAT", default: 0.4, min: 0.01, max: 1, step: 0.05 },
        feather: { type: "INT", default: 5, min: 0, max: 100, step: 1 },
        noise_mask: { type: "BOOLEAN", default: true },
        force_inpaint: { type: "BOOLEAN", default: true },
        bbox_threshold: { type: "FLOAT", default: 0.5, min: 0.05, max: 1, step: 0.05 },
        bbox_dilation: { type: "INT", default: 10, min: -512, max: 512, step: 1 },
        bbox_crop_factor: { type: "FLOAT", default: 3.0, min: 1, max: 10, step: 0.1 },
        sam_detection_hint: { type: "COMBO", options: ["center-1", "horizontal-2", "vertical-2", "rect-4", "diamond-4", "mask-area", "mask-points", "mask-point-bbox", "none"], default: "center-1" },
        sam_dilation: { type: "INT", default: 0, min: -512, max: 512, step: 1 },
        sam_threshold: { type: "FLOAT", default: 0.93, min: 0, max: 1, step: 0.01 },
        sam_bbox_expansion: { type: "INT", default: 0, min: 0, max: 1000, step: 1 },
        sam_mask_hint_threshold: { type: "FLOAT", default: 0.7, min: 0, max: 1, step: 0.05 },
        sam_mask_hint_use_negative: { type: "COMBO", options: ["False", "Small", "Outter"], default: "False" },
        drop_size: { type: "INT", default: 10, min: 1, max: 8192, step: 1 },
        wildcard: { type: "STRING", default: "" },
        cycle: { type: "INT", default: 1, min: 1, max: 10, step: 1 },
      },
      outputs: [
        { name: "IMAGE", type: "IMAGE" },
        { name: "CROPPED_REFINED", type: "IMAGE" },
        { name: "CROPPED_ENHANCED", type: "IMAGE" },
        { name: "MASK", type: "MASK" },
        { name: "DETAILER_PIPE", type: "DETAILER_PIPE" },
        { name: "CNET_IMAGES", type: "IMAGE" },
      ],
    },
    SaveImage: {
      title: "Save Image",
      category: "Output",
      inputs: {
        images: { type: "IMAGE", linkOnly: true },
        filename_prefix: { type: "STRING", default: "SLMultitasker" },
      },
      outputs: [],
    },
    PreviewImage: {
      title: "Preview Image",
      category: "Output",
      inputs: { images: { type: "IMAGE", linkOnly: true } },
      outputs: [],
    },
  };

  function isLink(val) {
    return Array.isArray(val) && val.length === 2 && (typeof val[0] === "string" || typeof val[0] === "number") && Number.isInteger(val[1]);
  }

  function validateLink(outType, inType) {
    if (!outType || !inType) return true;
    return outType === inType;
  }

  function autoLayoutGraph(nodesMap) {
    const ids = Object.keys(nodesMap);
    const depth = {};
    const getDepth = (id, seen = new Set()) => {
      if (depth[id] != null) return depth[id];
      if (seen.has(id)) return 0;
      seen.add(id);
      const node = nodesMap[id];
      let d = 0;
      for (const v of Object.values(node?.inputs || {})) {
        if (isLink(v) && nodesMap[String(v[0])]) {
          d = Math.max(d, getDepth(String(v[0]), seen) + 1);
        }
      }
      depth[id] = d;
      return d;
    };
    ids.forEach(id => getDepth(id));
    const cols = {};
    for (const id of ids) {
      const c = depth[id] || 0;
      (cols[c] = cols[c] || []).push(id);
    }
    for (const [cStr, list] of Object.entries(cols)) {
      const c = Number(cStr);
      list.forEach((id, r) => {
        nodesMap[id].x = 40 + c * 290;
        nodesMap[id].y = 40 + r * 240;
      });
    }
    return nodesMap;
  }

  function workflowToGraph(apiJson = {}) {
    const nodes = {};
    for (const [id, raw] of Object.entries(apiJson || {})) {
      if (!raw || typeof raw !== "object" || !raw.class_type) continue;
      const def = NODE_DEFS[raw.class_type];
      nodes[String(id)] = {
        id: String(id),
        class_type: raw.class_type,
        title: raw._meta?.title || def?.title || raw.class_type,
        inputs: JSON.parse(JSON.stringify(raw.inputs || {})),
        x: 0,
        y: 0,
      };
    }
    autoLayoutGraph(nodes);
    return { nodes, panX: 0, panY: 0, zoom: 1 };
  }

  function graphToWorkflow(graphState) {
    const out = {};
    for (const [id, n] of Object.entries(graphState?.nodes || {})) {
      out[String(id)] = {
        class_type: n.class_type,
        inputs: JSON.parse(JSON.stringify(n.inputs || {})),
      };
      if (n.title) out[String(id)]._meta = { title: n.title };
    }
    return out;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { NODE_DEFS, isLink, validateLink, autoLayoutGraph, workflowToGraph, graphToWorkflow };
  }
  if (typeof document === "undefined") return;

  // ---------- browser interactive canvas ----------
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

  function createGraphEditor({ stageEl, onChange, getModelLists }) {
    if (!stageEl) return null;
    stageEl.innerHTML = `
      <div class="ng-viewport">
        <div class="ng-world">
          <svg class="ng-wires" width="4000" height="3000"></svg>
          <div class="ng-nodes"></div>
        </div>
      </div>`;
    const viewport = stageEl.querySelector(".ng-viewport");
    const world = stageEl.querySelector(".ng-world");
    const wiresSvg = stageEl.querySelector(".ng-wires");
    const nodesEl = stageEl.querySelector(".ng-nodes");

    let state = { nodes: {}, panX: 0, panY: 0, zoom: 0.92 };
    let pendingLink = null; // { fromId, fromIdx, type }
    let dragState = null;

    const applyTransform = () => {
      world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    };

    const socketPos = (el) => {
      const wr = world.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      return {
        x: (er.left + er.width / 2 - wr.left) / state.zoom,
        y: (er.top + er.height / 2 - wr.top) / state.zoom,
      };
    };

    const drawWires = () => {
      const paths = [];
      for (const [id, node] of Object.entries(state.nodes)) {
        const def = NODE_DEFS[node.class_type];
        for (const [k, v] of Object.entries(node.inputs || {})) {
          if (!isLink(v)) continue;
          const fromId = String(v[0]);
          const fromIdx = Number(v[1]);
          const outEl = nodesEl.querySelector(`[data-out="${CSS.escape(fromId)}:${fromIdx}"]`);
          const inEl = nodesEl.querySelector(`[data-in="${CSS.escape(id)}:${CSS.escape(k)}"]`);
          if (!outEl || !inEl) continue;
          const a = socketPos(outEl);
          const b = socketPos(inEl);
          const dx = Math.max(50, Math.abs(b.x - a.x) * 0.45);
          const sockType = NODE_DEFS[state.nodes[fromId]?.class_type]?.outputs?.[fromIdx]?.type || def?.inputs?.[k]?.type || "IMAGE";
          const col = SOCKET_COLORS[sockType] || "#94a3b8";
          paths.push(`<path class="ng-wire" data-unlink-node="${esc(id)}" data-unlink-key="${esc(k)}" d="M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}" stroke="${col}" />`);
        }
      }
      wiresSvg.innerHTML = paths.join("");
    };

    const renderNodes = () => {
      const lists = getModelLists?.() || {};
      nodesEl.innerHTML = Object.values(state.nodes).map(node => {
        const def = NODE_DEFS[node.class_type] || { title: node.class_type, inputs: {}, outputs: [] };
        const outs = (def.outputs || []).map((o, idx) => `
          <div class="ng-out-row">
            <span>${esc(o.name)}</span>
            <button type="button" class="ng-sock" data-out="${esc(node.id)}:${idx}" data-type="${esc(o.type)}" style="--sc:${SOCKET_COLORS[o.type] || "#94a3b8"}" title="Drag or click to connect ${esc(o.type)}"></button>
          </div>`).join("");

        const keys = [...new Set([...Object.keys(def.inputs || {}), ...Object.keys(node.inputs || {})])];
        const ins = keys.map(k => {
          const spec = def.inputs?.[k] || {};
          const val = node.inputs[k];
          const linked = isLink(val);
          const isSock = Boolean(spec.linkOnly || linked);
          const sockCol = SOCKET_COLORS[spec.type] || "#94a3b8";
          let widget = "";
          if (!linked && !spec.linkOnly) {
            if (spec.type === "COMBO") {
              const opts = lists[spec.modelKey] || [];
              const cur = String(val ?? spec.default ?? "");
              const merged = cur && !opts.includes(cur) ? [cur, ...opts] : opts;
              widget = `<select class="ng-w" data-node="${esc(node.id)}" data-key="${esc(k)}">${merged.map(o => `<option value="${esc(o)}" ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("") || `<option value="">(none found)</option>`}</select>`;
            } else if (spec.type === "TEXT") {
              widget = `<textarea class="ng-w" rows="2" data-node="${esc(node.id)}" data-key="${esc(k)}">${esc(val ?? "")}</textarea>`;
            } else if (spec.type === "INT" || spec.type === "FLOAT") {
              widget = `<input class="ng-w" type="number" data-num="1" data-node="${esc(node.id)}" data-key="${esc(k)}" value="${esc(val ?? spec.default ?? 0)}" step="${spec.step ?? (spec.type === "FLOAT" ? 0.1 : 1)}">`;
            } else {
              widget = `<input class="ng-w" type="text" data-node="${esc(node.id)}" data-key="${esc(k)}" value="${esc(val ?? "")}">`;
            }
          }
          return `
            <div class="ng-in-row">
              ${isSock ? `<button type="button" class="ng-sock ${pendingLink && validateLink(pendingLink.type, spec.type) ? "ready" : ""}" data-in="${esc(node.id)}:${esc(k)}" data-type="${esc(spec.type || "")}" style="--sc:${sockCol}" title="${esc(k)} (${esc(spec.type || "link")})"></button>` : ""}
              <label class="ng-lbl">${esc(k)}</label>
              ${widget}
            </div>`;
        }).join("");

        return `
          <div class="ng-node" data-id="${esc(node.id)}" style="left:${node.x}px;top:${node.y}px">
            <div class="ng-head" data-drag="${esc(node.id)}">
              <span class="ng-title">${esc(node.title || def.title)}</span>
              <span class="ng-id">#${esc(node.id)}</span>
              <button type="button" class="ng-del" data-del="${esc(node.id)}" title="Delete node">×</button>
            </div>
            <div class="ng-body">
              ${outs ? `<div class="ng-outs">${outs}</div>` : ""}
              <div class="ng-ins">${ins}</div>
            </div>
          </div>`;
      }).join("");
      applyTransform();
      requestAnimationFrame(drawWires);
    };

    const emitChange = () => onChange?.(graphToWorkflow(state));

    nodesEl.addEventListener("input", e => {
      const w = e.target.closest(".ng-w"); if (!w) return;
      const n = state.nodes[w.dataset.node]; if (!n) return;
      n.inputs[w.dataset.key] = w.dataset.num ? Number(w.value) : w.value;
      emitChange();
    });
    nodesEl.addEventListener("change", e => {
      const w = e.target.closest(".ng-w"); if (!w) return;
      const n = state.nodes[w.dataset.node]; if (!n) return;
      n.inputs[w.dataset.key] = w.dataset.num ? Number(w.value) : w.value;
      emitChange();
    });

    nodesEl.addEventListener("click", e => {
      const del = e.target.closest("[data-del]");
      if (del) {
        const id = del.dataset.del;
        delete state.nodes[id];
        // Clean dangling links
        for (const n of Object.values(state.nodes)) {
          for (const [k, v] of Object.entries(n.inputs || {})) {
            if (isLink(v) && String(v[0]) === id) delete n.inputs[k];
          }
        }
        renderNodes(); emitChange();
        return;
      }
      const outSock = e.target.closest("[data-out]");
      if (outSock) {
        const [fromId, fromIdx] = outSock.dataset.out.split(":");
        pendingLink = { fromId, fromIdx: Number(fromIdx), type: outSock.dataset.type || "" };
        renderNodes();
        return;
      }
      const inSock = e.target.closest("[data-in]");
      if (inSock && pendingLink) {
        const [toId, toKey] = inSock.dataset.in.split(":");
        if (toId !== pendingLink.fromId && validateLink(pendingLink.type, inSock.dataset.type)) {
          state.nodes[toId].inputs[toKey] = [pendingLink.fromId, pendingLink.fromIdx];
          emitChange();
        }
        pendingLink = null;
        renderNodes();
      }
    });

    wiresSvg.addEventListener("click", e => {
      const wire = e.target.closest("[data-unlink-node]");
      if (!wire) return;
      const id = wire.dataset.unlinkNode, key = wire.dataset.unlinkKey;
      if (state.nodes[id] && isLink(state.nodes[id].inputs[key])) {
        delete state.nodes[id].inputs[key];
        renderNodes(); emitChange();
      }
    });

    nodesEl.addEventListener("pointerdown", e => {
      const head = e.target.closest("[data-drag]");
      if (!head || e.target.closest("button")) return;
      const id = head.dataset.drag;
      const n = state.nodes[id]; if (!n) return;
      dragState = { kind: "node", id, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y };
      head.setPointerCapture(e.pointerId);
    });

    viewport.addEventListener("pointerdown", e => {
      if (e.target.closest(".ng-node") || e.target.closest(".ng-wire")) return;
      pendingLink = null;
      dragState = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: state.panX, oy: state.panY };
      viewport.setPointerCapture(e.pointerId);
    });

    window.addEventListener("pointermove", e => {
      if (!dragState) return;
      if (dragState.kind === "node") {
        const n = state.nodes[dragState.id];
        if (!n) return;
        n.x = Math.round(dragState.ox + (e.clientX - dragState.sx) / state.zoom);
        n.y = Math.round(dragState.oy + (e.clientY - dragState.sy) / state.zoom);
        const el = nodesEl.querySelector(`.ng-node[data-id="${CSS.escape(dragState.id)}"]`);
        if (el) { el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; }
        drawWires();
      } else if (dragState.kind === "pan") {
        state.panX = dragState.ox + (e.clientX - dragState.sx);
        state.panY = dragState.oy + (e.clientY - dragState.sy);
        applyTransform();
      }
    });
    window.addEventListener("pointerup", () => { dragState = null; });

    viewport.addEventListener("wheel", e => {
      if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.08 : 0.92;
      state.zoom = Math.max(0.35, Math.min(1.6, state.zoom * factor));
      applyTransform();
    }, { passive: false });

    return {
      loadWorkflow(apiJson) {
        state = workflowToGraph(apiJson);
        state.zoom = 0.9;
        renderNodes();
      },
      getWorkflow: () => graphToWorkflow(state),
      addNode(classType) {
        const def = NODE_DEFS[classType];
        if (!def) return;
        const maxId = Math.max(0, ...Object.keys(state.nodes).map(x => Number(x) || 0));
        const id = String(maxId + 1);
        const lists = getModelLists?.() || {};
        const inputs = {};
        for (const [k, s] of Object.entries(def.inputs || {})) {
          if (s.linkOnly) continue;
          if (s.type === "COMBO" && lists[s.modelKey]?.length) inputs[k] = lists[s.modelKey][0];
          else inputs[k] = s.default ?? "";
        }
        state.nodes[id] = {
          id,
          class_type: classType,
          title: def.title,
          inputs,
          x: Math.round((-state.panX + 140) / state.zoom),
          y: Math.round((-state.panY + 100) / state.zoom),
        };
        renderNodes();
        emitChange();
      },
      refreshDropdowns: renderNodes,
      resetView() { state.panX = 0; state.panY = 0; state.zoom = 0.9; applyTransform(); drawWires(); },
      zoomBy(mult) { state.zoom = Math.max(0.35, Math.min(1.6, state.zoom * mult)); applyTransform(); drawWires(); },
      autoLayout() { autoLayoutGraph(state.nodes); renderNodes(); },
    };
  }

  window.SLMultitaskerComfyGraph = { NODE_DEFS, workflowToGraph, graphToWorkflow, autoLayoutGraph, validateLink, createGraphEditor };
})();
