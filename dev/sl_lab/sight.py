"""Dev only: the Turbo node with ways to stop the 4K step from inventing hands and eyes on a large face.

On a 4K canvas the network sees too little of a face at once to know what it is looking at.
"global" runs its inner layers a second time on a canvas of half the size, where a face has the size it was
trained on, and takes the coarse half of the inner features from there.
"""
import contextlib, cProfile, io, json, logging, pstats, time
import numpy as np
import torch
import comfy.ldm.modules.diffusionmodules.openaimodel as om
from comfy.patcher_extension import WrappersMP
from custom_nodes.sl_relay import turbo as T

F = torch.nn.functional


def resize(h, size, method):
    size = tuple(size)
    if h.shape[-2:] == size: return h
    if method == "area": return F.interpolate(h, size, mode="area")
    if method in ("nearest", "nearest-exact"): return F.interpolate(h, size, mode="nearest-exact")
    return F.interpolate(h, size, mode=method, align_corners=False)


def sight(ms, o):
    f, points = o.get("f", 2), set(o.get("points", ["mid", "o2", "o5"]))
    src, only, share = o.get("src", "own-area"), o.get("only", False), o.get("share", 1.0)

    def coarse(h, g):
        """h with its coarse half taken from g."""
        g = g.to(h)
        return h + share * (resize(g, h.shape[-2:], "bilinear") - resize(resize(h, g.shape[-2:], "area"), h.shape[-2:], "bilinear"))

    def run(executor, x, timesteps=None, context=None, y=None, control=None, transformer_options={}, **kw):
        H, W = x.shape[-2:]
        if H * W < o.get("above", 60000):
            return executor(x, timesteps, context, y, control, transformer_options, **kw)
        net = executor.class_obj; opt = transformer_options; opt["transformer_index"] = 0
        lab = net.label_emb(y)
        mk = lambda t: net.time_embed(om.timestep_embedding(t, net.model_channels, repeat_only=False).to(x.dtype)) + lab
        fte = lambda mod, h, e, shape=None: om.forward_timestep_embed(mod, h, e, context, opt, shape)
        small = (round(H / f / 4) * 4, round(W / f / 4) * 4)
        sigma = ms.sigma(timesteps.float())

        def outer(x, e):
            h, hs = x, []
            for i in range(4):
                opt["block"] = ("input", i); h = fte(net.input_blocks[i], h, e); hs.append(h)
            return h, hs

        def inner(h, hs, e, other=None):
            keep = {}
            def note(k, h):
                keep[k] = h
                return coarse(h, other[k]) if other and k in points else h
            for i in range(4, 9):
                opt["block"] = ("input", i); h = fte(net.input_blocks[i], h, e); hs.append(h)
            opt["block"] = ("middle", 0); h = note("mid", fte(net.middle_block, h, e))
            for i in range(6):
                opt["block"] = ("output", i); h = torch.cat([h, hs.pop()], 1)
                h = note(f"o{i}", fte(net.output_blocks[i], h, e, hs[-1].shape))
            return h, keep

        emb = mk(timesteps)
        opt["original_shape"] = [x.shape[0], x.shape[1], 1, 1]      # no thinning on the small canvas
        if src.startswith("own"):
            if src == "own-area":
                s2 = sigma / f
                xs = resize(x, small, "area") * ((1 + sigma ** 2) / (1 + s2 ** 2)).sqrt().to(x)[:, None, None, None]
                e = mk(ms.timestep(s2).to(timesteps))
            else: xs, e = resize(x, small, "nearest"), emb
            h, hs = outer(xs, e); g_out, glob = inner(h, hs, e)
            opt["original_shape"] = list(x.shape); h, hs = outer(x, emb)
        else:
            h, hs = outer(x, emb)
            hx = resize(h, [n // 2 for n in small], src.split("-")[1])
            e = mk(ms.timestep(sigma / f).to(timesteps)) if src == "in-area" else emb
            g_out, glob = inner(hx, [torch.empty(1, 1, *small), hx], e)
            opt["original_shape"] = list(x.shape)
        if only:
            h = resize(g_out, x.shape[-2:], "bicubic").to(x); del hs[3:]
        else:
            h, _ = inner(h, hs, emb, glob)
        for i in range(6, 9):
            opt["block"] = ("output", i); h = fte(net.output_blocks[i], torch.cat([h, hs.pop()], 1), emb)
        return net.out(h.type(x.dtype))
    return run


def anchor(state, o):
    """Coarse shapes and colours come from the smaller picture, detail from the 4K step."""
    k, share, gate = o.get("k", 4), o.get("share", 1.0), o.get("gate", 0)
    def post(a):
        d, base = a["denoised"], state.get("base")
        if base is None or d.shape[-1] * d.shape[-2] < o.get("above", 60000): return d
        base = base.to(d); size = [n // k for n in d.shape[-2:]]
        low = lambda v: resize(resize(v, size, "area"), v.shape[-2:], "bicubic")
        lb, ld = low(base), low(d); diff = lb - ld
        if gate:
            off = (diff.square().mean(1, keepdim=True) / base.var()).sqrt()     # how far the shapes moved
            m = ((off / gate - 1)).clamp(0, 1); m = F.avg_pool2d(F.max_pool2d(m, 4 * k + 1, 1, 2 * k), 4 * k + 1, 1, 2 * k, count_include_pad=False)
            logging.info("SLGATE mean %.4f p50 %.4f p99 %.4f held %.3f", off.mean(), off.flatten()[::97].quantile(.5), off.flatten()[::97].quantile(.99), m.mean())
            return d + m * (base - d)
        return d + share * diff
    return post


def wide(net, o):
    """Inner convolutions that look at every second cell, so a large face has the size they were trained on."""
    blocks = {"in1": net.input_blocks[4:6], "in2": net.input_blocks[7:9], "mid": [net.middle_block], "out2": net.output_blocks[0:3], "out1": net.output_blocks[3:6]}
    convs = [m for k in o.get("blocks", ["in2", "mid", "out2"]) for b in blocks[k] for r in b.modules() if isinstance(r, om.ResBlock)
             for m in r.modules() if isinstance(m, torch.nn.Conv2d) and m.kernel_size == (3, 3)]
    def switch(on):
        for m in convs: m.dilation = m.padding = (2, 2) if on else (1, 1)
    return switch


def half_deep(net, o):
    """The transformers of the inner level work on a grid of half the size, and only what they change is enlarged."""
    from comfy.ldm.modules.attention import SpatialTransformer
    blocks = {"in2": net.input_blocks[7:9], "mid": [net.middle_block], "out2": net.output_blocks[0:3], "in1": net.input_blocks[4:6], "out1": net.output_blocks[3:6]}
    layers = [m for k in o.get("blocks", ["in2", "mid", "out2"]) for b in blocks[k] for m in b.modules() if isinstance(m, SpatialTransformer)]
    down, up, f, skip = o.get("down", "area"), o.get("up", "bilinear"), o.get("f", 2), o.get("skip", 0)
    def wrap(m):
        full = m.forward
        def run(x, context=None, transformer_options={}):
            if x.shape[-1] * x.shape[-2] < o.get("cells", 5000): return full(x, context, transformer_options)
            small = resize(x, [round(n / f) for n in x.shape[-2:]], down)
            return x + resize(full(small, context, transformer_options) - small, x.shape[-2:], up)
        return run
    def switch(on):
        for m in layers:
            if on: m.forward = wrap(m)
            else: m.__dict__.pop("forward", None)
    return switch


class SharedLook(T.SecondLook):
    """The second look runs first, and what its transformers change is used for the full canvas too (enlarged)."""
    o = {}
    def __init__(s, model, current):
        from comfy.ldm.modules.attention import SpatialTransformer
        super().__init__(model, current)
        net = s.network; s.layers = [m for b in (*net.input_blocks[7:9], net.middle_block) for m in b.modules() if isinstance(m, SpatialTransformer)]
        model.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_shared", s.run)
    def run(s, executor, x, timesteps=None, context=None, y=None, control=None, transformer_options={}, **k):
        s.args = dict(timesteps=timesteps, context=context, y=y, transformer_options=transformer_options)
        try: return executor(x, timesteps, context, y, control, transformer_options, **k)
        finally: s.back()
    def back(s):
        for m in s.layers: m.__dict__.pop("forward", None)
    def remember(s, h, options):
        if not (s.current["look"] and options["block"] == ("input", 3)): return h
        gain, change = s.o.get("gain", 1.0), {}
        def note(m):
            full = m.forward
            def run(x, *a, **k): out = full(x, *a, **k); change[m] = out - x; return out
            return run
        for m in s.layers: m.forward = note(m)
        try: s.coarse = s.look(F.interpolate(h, [max(2, round(n / 4) * 2) for n in h.shape[-2:]], mode="area"), s.args)
        finally: s.back()
        for m in s.layers: m.forward = lambda x, *a, d=change[m], **k: x + gain * resize(d, x.shape[-2:], s.o.get("up", "bilinear"))
        return h
    def steady(s, args):
        if not s.current["look"]: return args
        s.back(); h, c = args["h"], s.coarse; s.coarse = None; fine = h.shape[-2:]
        args["h"] = h - resize(resize(h, c.shape[-2:], "area"), fine, "bilinear") + resize(c, fine, "bilinear")
        return args


def alternate(net, o):
    """Every other transformer block of the inner output layers works on a grid of half the size."""
    from comfy.ldm.modules.attention import BasicTransformerBlock
    layers = []
    for b in net.output_blocks[0:o.get("outs", 3)]:
        blocks = [m for m in b.modules() if isinstance(m, BasicTransformerBlock)]
        layers += [m for i, m in enumerate(blocks) if i % o.get("every", 2) == o.get("at", 1)]
    def wrap(m):
        full = m.forward
        def run(x, context=None, transformer_options={}):
            h, w = transformer_options["activations_shape"][-2:]; g = x.movedim(1, 2).reshape(len(x), -1, h, w)
            small = resize(g, (round(h / 2), round(w / 2)), "area"); t = small.flatten(2).movedim(1, 2)
            d = (full(t, context, transformer_options) - t).movedim(1, 2).reshape(small.shape)
            return x + resize(d, (h, w), o.get("up", "bilinear")).flatten(2).movedim(1, 2)
        return run
    def switch(on):
        for m in layers:
            if on: m.forward = wrap(m)
            else: m.__dict__.pop("forward", None)
    return switch


def prepared(patcher):
    """Skips ComfyUI's setup of every weight when nothing changed since the last picture."""
    import comfy.model_patcher as mp
    usual, base = patcher.load, patcher.model
    def mark(): return (patcher.patches_uuid, id(patcher._vbar_get()), base.model_loaded_weight_memory, len(patcher.backup))
    def load(device_to=None, *a, dirty=False, **k):
        if not dirty and base.model_loaded_weight_memory and base.__dict__.get("_sl_prepared") == mark():
            state = base.dynamic_pins[patcher.load_device]; state["failed"], state["active"] = False, True; patcher._vbar_get().prioritize(); base.device = device_to
            logging.info("SLPREP kept"); return
        usual(device_to, *a, dirty=dirty, **k); base._sl_prepared = mark(); logging.info("SLPREP %s", base._sl_prepared)
    patcher.load = load


def pngtest(image):
    """Where the time goes when a large picture is written."""
    import os, zlib, folder_paths; from concurrent.futures import ThreadPoolExecutor; from custom_nodes.sl_relay import png as P
    say = []; t = time.perf_counter()
    def lap(name):
        nonlocal t; n = time.perf_counter(); say.append("%s %.3f" % (name, n - t)); t = time.perf_counter()
    px = (image[..., :3].clamp(0, 1) * 255).round().to(torch.uint8).cpu().contiguous().numpy(); lap("bytes on the processor")
    px = (image.cuda()[..., :3].clamp(0, 1) * 255).round().to(torch.uint8).cpu().contiguous().numpy(); lap("bytes on the card, there and back")
    path = os.path.join(folder_paths.get_temp_directory(), "sl_pngtest.png")
    P.write_png(path, px, {}); lap("write_png"); P.write_png(path, px, {}); lap("again")
    H, W, _ = px.shape; rows = px.reshape(H, -1); cut = [H * i // 16 for i in range(17)]
    def filt(i): raw = np.empty((cut[i + 1] - cut[i], W * 3 + 1), np.uint8); raw[:, 0] = 2; raw[1:, 1:] = rows[cut[i] + 1:cut[i + 1]] - rows[cut[i]:cut[i + 1] - 1]; raw[0, 1:] = rows[cut[i]] - rows[cut[i] - 1] if i else rows[0]; return raw.tobytes()
    with ThreadPoolExecutor(16) as ex:
        raws = list(ex.map(filt, range(16))); lap("filter")
        for level, strat in ((1, 0), (1, 3), (1, 2)):
            def pack(r): z = zlib.compressobj(level, zlib.DEFLATED, -15, 9, strat); return z.compress(r) + z.flush()
            out = list(ex.map(pack, raws)); lap("deflate %d/%d %.1f MB" % (level, strat, sum(map(len, out)) / 1e6))
    c = 1
    for r in raws: c = zlib.adler32(r, c)
    lap("adler"); data = b"".join(out); zlib.crc32(data); lap("crc")
    with open(path, "wb") as f: f.write(data)
    lap("file"); logging.info("SLPNG %d cores, zlib %s: %s", os.cpu_count(), zlib.ZLIB_RUNTIME_VERSION, ", ".join(say))


class Ops:
    """How long each kind of layer maths takes on the card, waiting for the card after every call."""
    names = ("conv2d", "linear", "group_norm", "layer_norm", "scaled_dot_product_attention", "silu", "gelu", "interpolate")
    def __enter__(s):
        s.sum, s.old = {}, {}
        for k in s.names: s.wrap(F, k)
        s.wrap(torch, "cat"); s.wrap(torch._C._nn, "gelu"); torch.cuda.synchronize(); s.t0 = time.perf_counter(); return s
    def wrap(s, o, k):
        fn = getattr(o, k); s.old[(o, k)] = fn
        def run(*a, **kw):
            torch.cuda.synchronize(); t = time.perf_counter(); out = fn(*a, **kw); torch.cuda.synchronize(); t = time.perf_counter() - t
            x = a[0] if isinstance(a[0], torch.Tensor) else a[0][0]; w = a[1] if len(a) > 1 and isinstance(a[1], torch.Tensor) else None
            key = (k, tuple(x.shape), tuple(w.shape) if w is not None else ()); n, v = s.sum.get(key, (0, 0.0)); s.sum[key] = (n + 1, v + t); return out
        setattr(o, k, run)
    def __exit__(s, *a):
        torch.cuda.synchronize(); total = time.perf_counter() - s.t0
        for (o, k), fn in s.old.items(): setattr(o, k, fn)
        kinds = {}
        for key, (n, v) in s.sum.items(): c = kinds.setdefault(key[0], [0, 0.0]); c[0] += n; c[1] += v
        logging.info("SLOPS %.2f s, in ops %.2f s\n%s\n%s", total, sum(v[1] for v in kinds.values()), "\n".join("  %-30s %4d %.3f" % (k, *v) for k, v in sorted(kinds.items(), key=lambda i: -i[1][1])),
                     "\n".join("  %.3f  %3dx %s %s %s" % (v, n, *key) for key, (n, v) in sorted(s.sum.items(), key=lambda i: -i[1][1])[:28]))


def last_step(ms, net, o, state):
    """Changes only the 4K step: wide convolutions, and the picture size the model is told."""
    switches = [f(net, o[k]) for k, f in (("wide", wide), ("half", half_deep), ("alt", alternate)) if k in o]
    def switch(on):
        for f in switches: f(on)
    told = o.get("told"); hp = o.get("hp")
    def run(executor, x, timesteps=None, context=None, y=None, *a, **k):
        if x.shape[-1] * x.shape[-2] < o.get("above", 60000): return executor(x, timesteps, context, y, *a, **k)
        if told:
            H, W = (n * 8 for n in x.shape[-2:]); f = told
            v = torch.tensor([H * f, W * f, 0, 0, H * f, W * f], device=y.device)
            y = torch.cat([y[:, :-1536], om.timestep_embedding(v, 256).flatten()[None].to(y).expand(len(y), -1)], 1)
        if hp:      # noise without its coarse part, so the coarse shapes stay visible
            sg = ms.sigma(timesteps.float()).to(x)[:, None, None, None]; c = 1 / (1 + sg ** 2).sqrt(); base = state["base"].to(x)
            n = (x / c - base) / sg; n = n - o.get("hp_share", 1.0) * resize(resize(n, [v // hp for v in n.shape[-2:]], "area"), n.shape[-2:], "bicubic")
            x = (base + sg * n / (n.std() if o.get("hp_norm") else 1)) * c
        try:
            switch(True)
            with (Ops() if o.get("ops") else contextlib.nullcontext()):
                return executor(x, timesteps, context, y, *a, **k)
        finally:
            switch(False)
    return run


class Trace:
    """When every part of a run starts and ends, with the card's work finished in between."""
    def __enter__(s):
        import comfy.model_management as mm, comfy.sample, comfy.samplers, comfy.model_patcher as mp
        from custom_nodes.sl_relay.resident import Resident
        s.t0 = time.perf_counter(); s.log, s.depth, s.old = [], 0, []
        for o, k in ((comfy.sample, "sample_custom"), (mm, "load_models_gpu"), (mm, "soft_empty_cache"), (mm, "free_memory"), (comfy.samplers.CFGGuider, "outer_sample"), (comfy.samplers.CFGGuider, "inner_sample"),
                     (mp.ModelPatcherDynamic, "load"), (mp.ModelPatcher, "cleanup"), (mp.ModelPatcher, "clone"), (T.TinyPixels, "encode"), (T.TinyPixels, "decode"), (T.TinyPixels, "__enter__"), (T.TinyPixels, "__exit__"),
                     (Resident, "take"), (Resident, "release"), (comfy.samplers.CFGGuider, "predict_noise"), (torch, "cat")):
            if hasattr(o, k): s.wrap(o, k)
        return s
    def wrap(s, o, k):
        fn = getattr(o, k); s.old.append((o, k, fn))
        def run(*a, **kw):
            if k == "cat" and s.depth: return fn(*a, **kw)
            torch.cuda.synchronize(); t = time.perf_counter(); s.depth += 1
            try: return fn(*a, **kw)
            finally:
                torch.cuda.synchronize(); s.depth -= 1; e = time.perf_counter(); s.log.append((t - s.t0, "%s%6.2f to %6.2f  %5.2f  %s" % ("  " * s.depth, t - s.t0, e - s.t0, e - t, k)))
        setattr(o, k, run)
    def __exit__(s, *a):
        for o, k, fn in s.old: setattr(o, k, fn)
        logging.info("SLTRACE %.2f s\n%s", time.perf_counter() - s.t0, "\n".join(x[1] for x in sorted(s.log)))


class SLSight(T.SLRelayTurbo):
    @classmethod
    def INPUT_TYPES(cls):
        t = T.SLRelayTurbo.INPUT_TYPES(); t["required"]["options"] = ("STRING", {"multiline": True, "default": "{}"}); return t
    CATEGORY = "SL Lab"

    def make(self, model, options="{}", **kw):
        o = json.loads(options); state = {}; m = model.clone(); ms = m.get_model_object("model_sampling")
        if o.get("prep"):       # the node clones the model once more
            clone = m.clone
            def twin(*a, **k): c = clone(*a, **k); prepared(c); return c
            m.clone = twin
        if "global" in o: m.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_sight", sight(ms, o["global"]))
        if o.get("sharp"):       # attention that picks fewer places, as on a small canvas
            def focus(n, c, v, opt): return (n * o["sharp"] if opt["original_shape"][-1] * opt["original_shape"][-2] >= o.get("above", 60000) else n), c, v
            m.set_model_attn1_patch(focus)
        if "wide" in o or "half" in o or "alt" in o or o.get("told") or o.get("hp") or o.get("ops"): m.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_last", last_step(ms, m.model.diffusion_model, o, state))
        if o.get("anchor"): m.set_model_sampler_post_cfg_function(anchor(state, o["anchor"]))
        T.LOOK_AREA = o.get("look_area", 1.5 * 1024 * 1024)     # a run of an older lab file may have left it changed
        old = dict(FINISH=T.FINISH, GROW=T.GROW, THIN=T.THIN, enc=T.TinyPixels.encode, dec=T.TinyPixels.decode, plan=T.plan); seen = []
        def decode(s, z): seen.append(old["dec"](s, z)); return seen[-1]
        def plan(w, h, cell, change=1.0):
            """o["plan"]: [[megapixels, [timesteps]], ...] in place of the usual sizes and steps"""
            if not o.get("plan"): return old["plan"](w, h, cell, change)
            out = []
            for mp, ts in o["plan"]:
                f = min(1, (mp * 1048576 / (w * h)) ** .5); q = 64 // cell
                H, W = (h // cell, w // cell) if f == 1 else (round(n * f / cell / q) * q for n in (h, w))
                out.append((H, W, tuple(ts), T.THIN if H * W * cell * cell > T.MIDDLE_AREA * 1.5 else None))
            return out
        T.TinyPixels.decode, T.plan = decode, plan; look, area = T.SecondLook, 1.5 * 1024 * 1024
        if o.get("nolook"): T.LOOK_AREA = 1e12
        if "shared" in o: SharedLook.o = o["shared"]; T.SecondLook = SharedLook
        def encode(s, px): state["base"] = old["enc"](s, px); return state["base"]
        T.TinyPixels.encode = encode
        T.FINISH, T.GROW = o.get("finish", T.FINISH), o.get("grow", T.GROW)
        if "thin" in o: T.THIN = {int(a): b for a, b in o["thin"].items()}
        try:
            with (Trace() if o.get("trace") else contextlib.nullcontext()):
              out = (profiled(super().make, m, lines=50, **kw) if o.get("prof") else super().make(m, **kw))[0]
            if o.get("png"): pngtest(out[0])
            if o.get("stages"):     # the picture after every size, enlarged to the last one
                out = torch.cat([out] + [resize(v, out.shape[1:3], "bicubic").movedim(1, -1).div(2).add(.5).clamp(0, 1).to(out) for v in seen[:-1]])
            return (out,)
        finally: T.SecondLook, T.LOOK_AREA = look, area; T.TinyPixels.encode, T.TinyPixels.decode, T.plan = old["enc"], old["dec"], old["plan"]; T.FINISH, T.GROW, T.THIN = old["FINISH"], old["GROW"], old["THIN"]


class FlatText:
    """The text encoders' weights as one block in RAM. They reach the card in one copy, are used once and leave again."""
    def __init__(s, clip):
        s.net = clip.cond_stage_model; s.items, size = [], 0
        for m in s.net.modules():
            if not isinstance(m, (torch.nn.Linear, torch.nn.LayerNorm, torch.nn.Embedding)): continue
            for k in ("weight", "bias"):
                p = getattr(m, k, None)
                if p is None: continue
                n = p.numel() * p.element_size(); s.items.append((m, k, p.dtype, p.shape, size, n)); size += -(-n // 64) * 64
        s.ram = torch.empty(size, dtype=torch.uint8)
        for m, k, d, shape, at, n in s.items: s.ram[at:at + n].view(d).view(shape).copy_(getattr(m, k))
        logging.info("SLFLAT %d MB in %d pieces, types %s", size >> 20, len(s.items), {str(i[2]) for i in s.items})

    def encode(s, clip, text):
        dev = clip.patcher.load_device; t = [time.perf_counter()]
        tokens = clip.tokenize(text); t.append(time.perf_counter())
        block = s.ram.to(dev); torch.cuda.synchronize(); t.append(time.perf_counter())
        have = {}
        for m, k, d, shape, at, n in s.items: have.setdefault(m, {})[k] = (block if not isinstance(m, torch.nn.Embedding) else s.ram)[at:at + n].view(d).view(shape)
        def linear(w, b): return lambda x: F.linear(x, w.to(x.dtype), None if b is None else b.to(x.dtype))
        def norm(m, w, b): return lambda x: F.layer_norm(x, m.normalized_shape, w.to(x.dtype), None if b is None else b.to(x.dtype), m.eps)
        def table(w): return lambda i, out_dtype=None: F.embedding(i.cpu(), w).to(i.device, out_dtype or w.dtype)
        try:
            for m, p in have.items():
                w, b = p["weight"], p.get("bias")
                m.forward = table(w) if isinstance(m, torch.nn.Embedding) else norm(m, w, b) if isinstance(m, torch.nn.LayerNorm) else linear(w, b)
            clip.load_model = lambda *a, **k: clip.patcher
            out = clip.encode_from_tokens_scheduled(tokens); torch.cuda.synchronize(); t.append(time.perf_counter())
        finally:
            clip.__dict__.pop("load_model", None)
            for m in have: m.__dict__.pop("forward", None)
        del block, have
        logging.info("SLFLAT tokens %.3f copy %.3f encode %.3f", *[b - a for a, b in zip(t, t[1:])])
        return out


def profiled(fn, *a, lines=40, **k):
    prof = cProfile.Profile(); t = time.perf_counter(); out = prof.runcall(fn, *a, **k); t = time.perf_counter() - t
    b = io.StringIO(); st = pstats.Stats(prof, stream=b); st.sort_stats("cumtime").print_stats(lines); st.sort_stats("tottime").print_stats(lines // 2)
    logging.info("SLPROF %.2f s\n%s", t, b.getvalue()); return out


def bench(clip, text, options):
    o = json.loads(options); store = __import__("comfy").__dict__.setdefault("_sl_lab_store", {})
    if not o.get("flat"): return profiled(lambda: clip.encode_from_tokens_scheduled(clip.tokenize(text)))
    key = ("flat", id(clip.cond_stage_model))
    if key not in store: t = time.perf_counter(); store.clear(); store[key] = FlatText(clip); logging.info("SLFLAT built in %.2f s", time.perf_counter() - t)
    out = store[key].encode(clip, text)
    if o.get("check"):
        ref = clip.encode_from_tokens_scheduled(clip.tokenize(text))
        logging.info("SLFLAT difference %.6f of %.3f, pooled %.6f", (ref[0][0] - out[0][0]).abs().max(), ref[0][0].abs().max(), (ref[0][1]["pooled_output"] - out[0][1]["pooled_output"]).abs().max())
    return out
