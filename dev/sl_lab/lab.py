"""Dev only: runs an experimental multi-stage plan and logs what every part costs."""
import contextlib, cProfile, io, json, logging, math, os, pstats, time
import folder_paths
import torch
import comfy.sample, comfy.samplers, comfy.utils, comfy.model_management as mm
import comfy.ldm.modules.diffusionmodules.openaimodel as om
from comfy.patcher_extension import WrappersMP
from custom_nodes.sl_relay.canvas import Canvas, cut_schedule
from custom_nodes.sl_relay.relay import _flow_kind, _model_kind


def sync():
    torch.cuda.synchronize()
    return time.perf_counter()


def pair(big, small, packed):
    c = Canvas(big[0], big[1], 1.0, 0, packed)
    c.small = small
    c.gain = math.sqrt(big[0] * big[1] / (small[0] * small[1]))
    return c


def resize(h, size, method):
    return h if h.shape[-2:] == tuple(size) else comfy.utils.common_upscale(h, size[1], size[0], method, "disabled")


def deep_forward(model, ms, stage, stats):
    model.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_lab", deep_run(ms, stage, stats))


def deep_run(ms, stage, stats):
    """SDXL UNet whose inner layers run on a smaller grid and can be reused.

    shrink  side factor of the grid from input block 3 (or 6 with level=2) on
    down    how features go down: "nearest-exact" keeps their noise level, "area" and "bicubic" average it
    shift   tell the inner layers the noise level that is left after averaging
    reuse   run the inner layers only on every n-th call, and in between take their last result
    """
    f, down, up = stage.get("shrink", 1), stage.get("down", "bicubic"), stage.get("up", "bicubic")
    every, shift = stage.get("reuse", 1), stage.get("shift", 0)
    state = {"n": 0, "deep": {}}
    enter = 3 if stage.get("level", 1) == 1 else 6
    def run(executor, x, timesteps=None, context=None, y=None, control=None, transformer_options={}, **kw):
        net = executor.class_obj
        opt = transformer_options; opt["original_shape"] = list(x.shape); opt["transformer_index"] = 0
        key = tuple(opt.get("cond_or_uncond", [0])) + tuple(x.shape)
        n = state["n"]; state["n"] += 1
        lab = net.label_emb(y)
        mk = lambda t: net.time_embed(om.timestep_embedding(t, net.model_channels, repeat_only=False).to(x.dtype)) + lab
        emb = mk(timesteps); inner = emb
        if shift and f > 1:
            sg = ms.sigma(timesteps.float()) / (f ** shift)
            inner = mk(ms.timestep(sg).to(timesteps))
        fte = lambda mod, h, e, shape=None: om.forward_timestep_embed(mod, h, e, context, opt, shape)
        h, hs = x, []
        for i in range(3):
            opt["block"] = ("input", i); h = fte(net.input_blocks[i], h, emb); hs.append(h)
        if n % every == 0 or key not in state["deep"]:
            stats["full"] = stats.get("full", 0) + 1
            small = lambda h: resize(h, (max(8, round(h.shape[-2] / f)), max(8, round(h.shape[-1] / f))), down) if f > 1 else h
            for i in range(3, 9):
                opt["block"] = ("input", i); h = fte(net.input_blocks[i], h, inner if i > enter else emb); hs.append(h)
                if i == enter: h = small(h)
            opt["block"] = ("middle", 0); h = fte(net.middle_block, h, inner)
            for i in range(0, 6):
                opt["block"] = ("output", i); hsp = hs.pop(); h = resize(h, hsp.shape[-2:], up)
                h = fte(net.output_blocks[i], torch.cat([h, hsp], 1), emb if (enter == 3 and i == 5) or (enter == 6 and i >= 2) else inner, hs[-1].shape)
            state["deep"][key] = h
        else:
            stats["outer"] = stats.get("outer", 0) + 1
            h = state["deep"][key]
        for i in range(6, 9):
            opt["block"] = ("output", i); h = fte(net.output_blocks[i], torch.cat([h, hs.pop()], 1), emb)
        return net.out(h.type(x.dtype))
    return run


def cuts(n, tile, off):
    """Cut points 0..n every `tile`, moved by `off`, without slivers at the ends."""
    c = [v for v in range(off, n, tile) if tile // 2 <= v <= n - tile // 2]
    return [0] + c + [n]


def window_forward(model, tile, stats):
    model.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_win", window_run(tile, stats))


def window_run(tile, stats):
    """The whole network on tiles without overlap. The cuts move between steps, so no seam stays."""
    state = {"t": None, "k": -1}
    def run(executor, x, timesteps=None, *a, **kw):
        t = float(timesteps[0])
        if t != state["t"]: state["t"] = t; state["k"] += 1
        k = state["k"]; H, W = x.shape[-2:]
        off = [(tile * j // 4) // 2 * 2 for j in (0, 2, 1, 3)][k % 4]
        ys, xs = cuts(H, tile, off or tile), cuts(W, tile, off or tile)
        out = torch.empty_like(x)
        for y0, y1 in zip(ys, ys[1:]):
            for x0, x1 in zip(xs, xs[1:]):
                stats["tiles"] = stats.get("tiles", 0) + 1
                out[..., y0:y1, x0:x1] = executor(x[..., y0:y1, x0:x1], timesteps, *a, **kw)
        return out
    return run


def guide_first(model, steps):
    count = [0]
    def predict(executor, *a, **k):
        g = executor.class_obj; cfg = g.cfg; count[0] += 1
        if count[0] <= steps:
            return executor(*a, **k)
        g.cfg = 1.0
        try: return executor(*a, **k)
        finally: g.cfg = cfg
    model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, "sl_lab", predict)


def detail_sampler(name, amount):
    base = comfy.samplers.sampler_object(name)
    if not amount:
        return base
    fn = base.sampler_function
    class M:
        def __init__(s, m): s.m = m
        def __getattr__(s, k): return getattr(s.m, k)
        def __call__(s, x, sigma, **k): return s.m(x, sigma * (1.0 - amount), **k)
    def run(model, x, sigmas, extra_args=None, callback=None, disable=None, **k):
        return fn(M(model), x, sigmas, extra_args=extra_args, callback=callback, disable=disable, **k)
    return comfy.samplers.KSAMPLER(run, base.extra_options, base.inpaint_options)


def blend_run(tile, lap, stats):
    """The network on overlapping tiles with feathered edges: for stages with a single step, where cuts cannot move."""
    def run(executor, x, timesteps=None, *a, **kw):
        H, W = x.shape[-2:]
        _, ny, nx = layout(H, W, tile * tile, lap)
        out = torch.zeros_like(x); weight = torch.zeros((H, W), device=x.device, dtype=x.dtype)
        ramp = lambda n, a, b, full: torch.minimum(((torch.arange(n, device=x.device) + 1 + (0 if a else lap)) / (lap + 1)).clamp(max=1),
                                                   ((n - torch.arange(n, device=x.device) + (0 if b < full else lap)) / (lap + 1)).clamp(max=1)).to(x.dtype)
        for y0, y1 in split(H, ny, lap):
            for x0, x1 in split(W, nx, lap):
                y0, x0 = y0 // 2 * 2, x0 // 2 * 2; y1, x1 = min(H, y1 + y1 % 2), min(W, x1 + x1 % 2)
                stats["tiles"] = stats.get("tiles", 0) + 1
                w = ramp(y1 - y0, y0, y1, H)[:, None] * ramp(x1 - x0, x0, x1, W)[None]
                out[..., y0:y1, x0:x1] += executor(x[..., y0:y1, x0:x1], timesteps, *a, **kw) * w; weight[y0:y1, x0:x1] += w
        return out / weight
    return run


def split(n, k, lap):
    """k equal spans of n with `lap` shared between neighbours."""
    size = math.ceil((n + (k - 1) * lap) / k)
    return [(round(i * (n - size) / max(1, k - 1)), round(i * (n - size) / max(1, k - 1)) + size) for i in range(k)]


def layout(H, W, area, lap):
    """Fewest latent cells to decode, with every tile at most `area` cells."""
    best = None
    for ny in range(1, 17):
        for nx in range(1, 17):
            th, tw = math.ceil((H + (ny - 1) * lap) / ny), math.ceil((W + (nx - 1) * lap) / nx)
            if th * tw <= area and max(th, tw) <= 3 * min(th, tw):
                cost = th * tw * nx * ny
                if best is None or cost < best[0]: best = (cost, ny, nx)
    return best


def decode_once(vae, z, tile, lap, cl=False, log=None):
    """One pass of large feathered tiles."""
    H, W = z.shape[-2:]
    if cl: vae.first_stage_model.to(memory_format=torch.channels_last)
    if tile <= 0 or H * W <= tile * tile:
        return vae.decode(z.contiguous(memory_format=torch.channels_last) if cl and z.ndim == 4 else z)
    _, ny, nx = layout(H, W, tile * tile, lap)
    ys, xs = split(H, ny, lap), split(W, nx, lap)
    if log is not None: log["tiles"] = [ny, nx, ys[0][1], xs[0][1]]
    out = weight = None
    for y0, y1 in ys:
        for x0, x1 in xs:
            c = z[..., y0:y1, x0:x1]
            d = vae.decode(c.contiguous(memory_format=torch.channels_last) if cl and c.ndim == 4 else c)
            if d.ndim == 5: d = d[:, 0]
            r = d.shape[1] // (y1 - y0)
            if out is None:
                out = torch.zeros((d.shape[0], H * r, W * r, 3)); weight = torch.zeros((1, H * r, W * r, 1))
            def ramp(n, a, b, full):
                w = torch.ones(n); l = lap * r
                if a > 0: w[:l] = torch.linspace(0, 1, l + 2)[1:-1]
                if b < full: w[-l:] = torch.minimum(w[-l:], torch.linspace(1, 0, l + 2)[1:-1])
                return w
            w = (ramp(d.shape[1], y0, y1, H)[:, None] * ramp(d.shape[2], x0, x1, W)[None])[None, ..., None]
            out[:, y0 * r:y1 * r, x0 * r:x1 * r] += d.cpu() * w; weight[:, y0 * r:y1 * r, x0 * r:x1 * r] += w
    return out / weight


def kv_patch(cur):
    """Self-attention keys and values from a thinned token grid. Every pixel still asks, but it asks fewer places."""
    def run(n, c, v, opt):
        want = cur.get("kv") or {}; H, W = opt["original_shape"][-2:]; N = n.shape[1]
        for side, f in want.items():
            h, w = -(-H // int(side)), -(-W // int(side))
            if h * w == N:
                k = opt.get("block_index", 0); a, b = k % f, (k // f) % f
                thin = lambda t: t.reshape(t.shape[0], h, w, -1)[:, a::f, b::f].flatten(1, 2)
                c = thin(c); return n, c, c
        return n, c, v
    return run


PAGE = 32 << 20         # size of the pieces in which ComfyUI's dynamic loading moves weights


class Hold:
    """Pins the weights that are already on the card and lets every layer use them directly.

    ComfyUI's dynamic loading looks up, checks and releases every weight again in every step. On a small canvas
    that costs more time than the picture itself.
    """
    def __init__(s): s.held, s.pins, s.pages, s.level = [], [], set(), {}

    def take(s, net):
        import comfy_aimdo.model_vbar as vb
        F = torch.nn.functional; n = 0
        for m in net.modules():
            v, w = getattr(m, "_v", None), getattr(m, "_v_weight", None)
            if v is None or w is None or m._v_signature is None or "forward" in m.__dict__: continue
            if getattr(m, "weight_function", []) or getattr(m, "bias_function", []) or getattr(m, "_combined_linear", None) is not None: continue
            b = m._v_bias
            if isinstance(m, torch.nn.Linear): fn = lambda x, w=w, b=b: F.linear(x, w, b)
            elif isinstance(m, torch.nn.Conv2d): fn = lambda x, m=m, w=w, b=b: m._conv_forward(x, w, b)
            elif isinstance(m, torch.nn.GroupNorm): fn = lambda x, m=m, w=w, b=b: F.group_norm(x, m.num_groups, w, b, m.eps)
            elif isinstance(m, torch.nn.LayerNorm): fn = lambda x, m=m, w=w, b=b: F.layer_norm(x, m.normalized_shape, w, b, m.eps)
            else: continue
            sig = vb.vbar_fault(v)
            if sig is None: continue
            if not vb.vbar_signature_compare(sig, m._v_signature): vb.vbar_unpin(v); continue
            bar, at, size = v; at -= bar.base_addr
            pages = {(id(bar), k) for k in range(at // PAGE, (at + size - 1) // PAGE + 1)}
            if pages <= s.pages: vb.vbar_unpin(v)       # another layer already holds these pages
            else: s.pages |= pages; s.pins.append(v)
            if bar not in s.level: s.level[bar] = bar.get_watermark()
            slow = m.forward
            m.forward = lambda x, *a, fn=fn, slow=slow, t=w.dtype, **k: fn(x) if x.dtype == t and not a and not k else slow(x, *a, **k)
            s.held.append(m); n += 1
        return n

    def drop(s):
        import comfy_aimdo.model_vbar as vb
        if s.held: mm.synchronize() if hasattr(mm, "synchronize") else torch.cuda.synchronize()
        # A request for memory lowers the line above which weights are thrown out, even while they are pinned.
        # Put it back first, or the whole model leaves the card the moment the pins go.
        note = {}
        for bar, level in s.level.items(): note = dict(level=[level, bar.get_watermark()]); bar.set_watermark(level * PAGE)
        for m in s.held: del m.forward
        for v in s.pins: vb.vbar_unpin(v)
        for bar in s.level: note["loaded"] = bar.loaded_size() >> 20
        note["pins"] = len(s.pins); s.__init__(); return note


class Probe:
    """Counts the weights that had to be fetched from RAM in every step."""
    def __enter__(s):
        import comfy.ops as ops
        s.ops, s.old, s.n = ops, ops.resolve_cast_module_with_vbar, [0, 0, 0]
        def run(m, *a, **k):
            f = getattr(m, "_prefetch", None)
            if f and not f["resident"]: s.n[0] += 1; s.n[1] += sum(q.numel() * q.element_size() for q in m.parameters(False)); s.n[2] += f["signature"] is None
            return s.old(m, *a, **k)
        ops.resolve_cast_module_with_vbar = run; return s
    def __exit__(s, *a): s.ops.resolve_cast_module_with_vbar = s.old
    def take(s): r = [s.n[0], s.n[1] >> 20, s.n[2]]; s.n[:] = [0, 0, 0]; return r + [mm.get_free_memory(mm.get_torch_device()) >> 20]


def write_png(path, img, text=None, level=1, parts=16):
    """PNG with its strips packed in parallel. img: H x W x 3 uint8."""
    import struct, zlib, numpy as np
    from concurrent.futures import ThreadPoolExecutor
    H, W, C = img.shape
    cut = [H * i // parts for i in range(parts + 1)]
    def pack(i):
        a = img[cut[i]:cut[i + 1]]; raw = np.empty((a.shape[0], W * C + 1), np.uint8); raw[:, 0] = 2
        above = img[max(0, cut[i] - 1):cut[i + 1] - 1] if i else np.concatenate([np.zeros_like(img[:1]), img[:cut[1] - 1]])
        np.subtract(a.reshape(a.shape[0], -1), above.reshape(a.shape[0], -1), out=raw[:, 1:])
        z = zlib.compressobj(level, zlib.DEFLATED, -15); b = raw.tobytes()
        return z.compress(b) + z.flush(zlib.Z_FINISH if i == parts - 1 else zlib.Z_SYNC_FLUSH), b
    with ThreadPoolExecutor(parts) as ex: got = list(ex.map(pack, range(parts)))
    adler = 1
    for _, b in got: adler = zlib.adler32(b, adler)
    chunk = lambda k, d: struct.pack(">I", len(d)) + k + d + struct.pack(">I", zlib.crc32(d, zlib.crc32(k)))
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0)))
        for k, v in (text or {}).items(): f.write(chunk(b"tEXt", k.encode() + b"\0" + v.encode("latin-1", "replace")))
        f.write(chunk(b"IDAT", b"\x78\x01" + b"".join(d for d, _ in got) + struct.pack(">I", adler)) + chunk(b"IEND", b""))


class Tiny:
    """The small preview decoder, kept on the card next to the model."""
    def __init__(s, name, dev, log):
        import nodes
        s.net = nodes.VAELoader().load_vae(name)[0].first_stage_model.to(dev, torch.float16); s.dev = dev; s.log = log

    def tiles(s, fn, x, area, lap, up):
        """Exact tiles: the network sees less than `lap` cells around each one. Cuts the long side first."""
        H, W = x.shape[-2:]; out = None; ny = nx = 1; q = max(1, round(1 / up))
        while (th := -(-H // ny)) * (tw := -(-W // nx)) > area:
            if th > tw: ny += 1
            else: nx += 1
        th, tw = -(-th // q) * q, -(-tw // q) * q
        for y in range(0, H, th):
            for w in range(0, W, tw):
                y0, x0 = max(0, y - lap), max(0, w - lap)
                d = fn(x[..., y0:min(H, y + th + lap), x0:min(W, w + tw + lap)])
                if out is None: out = torch.empty((d.shape[0], d.shape[1], round(H * up), round(W * up)), device=d.device, dtype=d.dtype)
                a, b, h, v = round(y * up), round(w * up), round(min(th, H - y) * up), round(min(tw, W - w) * up)
                t, l = round((y - y0) * up), round((w - x0) * up)
                out[..., a:a + h, b:b + v] = d[..., t:t + h, l:l + v]
        return out

    def decode(s, z): return s.tiles(s.net.decode, z.to(s.dev, torch.float16), 136 * 240, 16, 8)
    def encode(s, px): return s.tiles(s.net.encode, px.to(s.dev, torch.float16), 1088 * 1920, 96, 1 / 8)


def turbo(self, model, positive, negative, vae, p):
    """Few-step plan for distilled models, all sizes inside one sampling call so the model is moved only once.

    stage: mp, ts (timesteps), cfg (first steps, list or number), grow "latent" or "pixel", sharp (unsharp share in pixels),
           noise 0..1 (share of fresh noise, the rest keeps the old one), shrink/shift/down, window or blend + lap
    """
    ms = model.get_model_object("model_sampling"); fmt = model.get_model_object("latent_format"); r = fmt.spacial_downscale_ratio
    W, H, seed, q = p["w"], p["h"], p.get("seed", 1), p.get("snap", 64) // r
    log, sizes, cur = [], [], {}
    for s in p["stages"]:
        f = min(1.0, math.sqrt(s["mp"] * 1048576 / (W * H)))
        sizes.append((max(q, round(H * f / r / q) * q), max(q, round(W * f / r / q) * q)) if f < 1 else (H // r, W // r))
    dev = mm.get_torch_device(); grow = {s.get("grow", "latent") for s in p["stages"][1:]}
    tiny = Tiny(p.get("tiny", "taesdxl"), dev, log) if "pixel" in grow or p.get("src") or p.get("out") == "tiny" else None
    t_all = sync(); torch.cuda.reset_peak_memory_stats()

    def grow_x0(x0, size, s):
        if s.get("grow", "latent") == "latent":
            return resize(x0, size, s.get("up", "bicubic"))
        return grow_px(tiny.decode(fmt.process_out(x0)).float(), size, s)

    def grow_px(px, size, s):
        big = torch.nn.functional.interpolate(px, (size[0] * r, size[1] * r), mode="bicubic", antialias=False)
        if s.get("sharp"):
            k = max(1, round(size[0] * r / px.shape[-2] * s.get("radius", 1.0))) * 2 + 1
            soft = torch.nn.functional.avg_pool2d(torch.nn.functional.pad(big, (k // 2,) * 4, mode="replicate"), k, 1)
            big = big + s["sharp"] * (big - soft)
        return fmt.process_in(tiny.encode(big.clamp(-1, 1)).float())

    def sampler(net, x, sigmas, extra_args=None, callback=None, disable=None):
        guider = net.inner_model; base = guider.cfg; x0 = None; gen = torch.Generator("cpu").manual_seed(seed)
        for i, (s, size) in enumerate(zip(p["stages"], sizes)):
            if i and p.get("lean"): mm.soft_empty_cache()
            stats, marks = {}, [sync()]; cur["kv"] = s.get("kv"); seen = []
            cur["run"] = deep_run(ms, s, stats) if s.get("shrink", 1) > 1 or s.get("reuse", 1) > 1 else None
            cur["tiles"] = blend_run(s["blend"], s.get("lap", 16), stats) if s.get("blend") else window_run(s["window"], stats) if s.get("window") else None
            if hold and hold.held and s is p["stages"][-1] and p["hold"] == "mid": notes["drop"] = hold.drop()
            if i == 0 and p.get("src"):         # start from a finished picture of any model
                from PIL import Image; import numpy as np
                a = np.asarray(Image.open(os.path.join(folder_paths.get_output_directory(), "sl_scout_dev", p["src"] + "_00001_.png")).convert("RGB"))
                x0 = grow_px(torch.from_numpy(a.copy()).to(dev).permute(2, 0, 1)[None].float() / 127.5 - 1, size, s); marks.append(sync())
            elif x0 is not None: x0 = grow_x0(x0.float(), size, s); marks.append(sync())
            cf = s.get("cfg", 1.0); cf = cf if isinstance(cf, list) else [cf] * len(s["ts"])
            for n, t in enumerate(s["ts"]):
                sg = float(ms.sigma(torch.tensor([float(t)])))
                e = torch.randn((1, fmt.latent_channels) + tuple(size), generator=gen).to(x)
                if x0 is None: xt = e * math.sqrt(1 + sg * sg)
                else:
                    keep = s.get("keep", 0.0)       # part of the noise the model predicted itself, as in DDIM
                    if keep and n: e = math.sqrt(1 - keep * keep) * e + keep * (xt - x0) / last
                    xt = x0.to(x) + e * sg
                guider.cfg = cf[min(n, len(cf) - 1)]
                mm.throw_exception_if_processing_interrupted()
                if hold and i == 0 and n < 2: t = sync(); notes["held"] = notes.get("held", 0) + hold.take(m.model.diffusion_model); notes["hold_s"] = round(notes.get("hold_s", 0) + sync() - t, 3)
                ask = lambda: net(xt, torch.full((1,), sg, device=x.device, dtype=x.dtype), **extra_args)
                prof = cProfile.Profile() if p.get("prof") == [i, n] else None
                try: x0 = prof.runcall(ask) if prof else ask()
                except torch.OutOfMemoryError:
                    if not hold or not hold.held: raise
                    hold.drop(); mm.soft_empty_cache(); notes["oom"] = [i, n]; x0 = ask()
                last = sg; marks.append(sync())
                if prof:
                    o = io.StringIO(); pstats.Stats(prof, stream=o).sort_stats("tottime").print_stats(30); logging.info("SLPROF %s", o.getvalue())
                if probe: seen.append(probe.take())
            log.append(dict(size=[size[1] * r, size[0] * r], total=round(marks[-1] - marks[0], 2), steps=[round(b - a, 2) for a, b in zip(marks, marks[1:])], unet=stats, fetched=seen, peak=torch.cuda.max_memory_allocated() >> 20))
        guider.cfg = base
        return x0

    m = model.clone()
    def dispatch(executor, *a, **k):
        inner, tiles = cur.get("run"), cur.get("tiles")
        if not inner: return tiles(executor, *a, **k) if tiles else executor(*a, **k)
        class Net:
            class_obj = executor.class_obj
            def __call__(s, *b, **c): return inner(executor, *b, **c)
        return tiles(Net(), *a, **k) if tiles else inner(executor, *a, **k)
    m.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_turbo", dispatch)
    if any(s.get("kv") for s in p["stages"]): m.set_model_attn1_patch(kv_patch(cur))
    if p.get("free"):       # only the image model stays on the card
        for l in list(mm.current_loaded_models):
            if l.model is not None and l.model.model is not m.model: l.model_unload(); mm.current_loaded_models.remove(l)
        mm.soft_empty_cache()
    probe = Probe() if p.get("probe") else None; hold = Hold() if p.get("hold") else None; notes = {}
    told = p.get("told", [sizes[0][1] * r, sizes[0][0] * r])        # picture size the model is told, a size it was trained on
    say = lambda c: [[a, {**b, "width": told[0], "height": told[1], "target_width": told[0], "target_height": told[1]}] for a, b in c]
    full = torch.zeros((1, fmt.latent_channels) + tuple(sizes[-1]))
    t0 = 0; info = {}
    first = torch.zeros((1, fmt.latent_channels) + tuple(sizes[0])) if p.get("lean") else full     # size ComfyUI makes room for
    try:
        with probe or contextlib.nullcontext():
            x = comfy.sample.sample_custom(m, first, 1.0, comfy.samplers.KSAMPLER(sampler), torch.tensor([float(ms.sigma_max), 0.0]), say(positive), say(negative), first, seed=seed, disable_pbar=True)
        if p.get("lean"): mm.soft_empty_cache()
        t0 = sync()
        if p.get("out") == "tiny":
            img = (tiny.decode(x).movedim(1, -1).float() / 2 + 0.5).clamp(0, 1)
        else: img = decode_once(vae, x.float(), p.get("tile", 128), p.get("lap", 10), p.get("cl"), info)
        if p.get("lean"): img = img.cpu() if not p.get("png") else (img[0] * 255).round().to(torch.uint8).cpu()[None]; mm.soft_empty_cache()
    finally:
        if hold and hold.held: notes["drop"] = hold.drop()
    t1 = sync()
    if p.get("png"):
        folder = os.path.join(folder_paths.get_output_directory(), "sl_scout_dev"); os.makedirs(folder, exist_ok=True)
        write_png(os.path.join(folder, p["name"] + "_00001_.png"), (img[0] if img.dtype == torch.uint8 else (img[0] * 255).round().to(torch.uint8).cpu()).numpy()); info["png"] = round(sync() - t1, 2)
        img = img[:, :64, :64].float()
    logging.info("SLLAB %s", json.dumps(dict(name=p.get("name"), total=round(t1 - t_all, 2), decode=round(t1 - t0, 2), **info, **notes, vae=p.get("out", str(vae.vae_dtype)), stages=log, peak=torch.cuda.max_memory_allocated() >> 20)))
    return (img.cpu(),)


class SLLab:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",), "positive": ("CONDITIONING",), "negative": ("CONDITIONING",), "vae": ("VAE",),
                             "plan": ("STRING", {"multiline": True})}}
    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "go"
    CATEGORY = "SL Lab"

    def go(self, model, positive, negative, vae, plan):
        p = json.loads(plan); log = []
        if p.get("turbo"): return turbo(self, model, positive, negative, vae, p)
        ms = model.get_model_object("model_sampling"); fmt = model.get_model_object("latent_format")
        flow = _flow_kind(ms); packed = _model_kind(fmt, flow) == "packed"
        r = fmt.spacial_downscale_ratio; q = p.get("snap", 64) // r
        dense = comfy.samplers.calculate_sigmas(ms, p.get("sched", "karras"), 1000)
        W, H = p["w"], p["h"]; seed = p.get("seed", 1)
        shape = lambda h, w: (1, fmt.latent_channels) + ((1,) if fmt.latent_dimensions == 3 else ()) + (h, w)
        lv = lambda t: t if flow else t / (1.0 - t)          # share of noise -> sigma
        sizes = []
        for s in p["stages"]:
            f = min(1.0, math.sqrt(s["mp"] * 1048576 / (W * H)))
            sizes.append((max(q, round(H * f / r / q) * q), max(q, round(W * f / r / q) * q)) if f < 1 else (H // r, W // r))
        x = None; start = float(dense[0]); t_all = sync(); torch.cuda.reset_peak_memory_stats()
        store = comfy.__dict__.setdefault("_sl_lab_store", {})      # finished stages, so variants of the last one start there
        ident = json.dumps([W, H, seed, p.get("cfg"), p.get("sched"), str(type(model.model)), model.cached_patcher_init[1] if getattr(model, "cached_patcher_init", None) else 0], default=str) + "%.6f" % float(positive[0][0].float().abs().sum())
        for i, s in enumerate(p["stages"]):
            nxt = p["stages"][i + 1]["from"] if i + 1 < len(p["stages"]) else 0
            ident += json.dumps([s, nxt], sort_keys=True)
            if nxt and ident in store and not p.get("fresh"):
                x, low = store[ident]; log.append("stored"); continue
            size = sizes[i]; last = i == len(p["stages"]) - 1
            noise = comfy.sample.prepare_noise(torch.zeros(shape(*size)), (seed + i) & 0xffffffffffffffff)
            if x is None:
                eps = noise
            else:
                c = pair(size, sizes[i - 1], packed)
                x, start = c.grow_noisy(x, low, flow, noise)
                eps = x / start
            if last: end = 0.0
            else:
                end = low = pair(sizes[i + 1], size, packed).shrunk_sigma(lv(p["stages"][i + 1]["from"]), flow)
            m = model.clone(); stats = {}
            if s.get("shrink", 1) > 1 or s.get("reuse", 1) > 1: deep_forward(m, ms, s, stats)
            if s.get("window"): window_forward(m, s["window"], stats)
            if s.get("pag"):
                import comfy_extras.nodes_pag as pag
                m = pag.PerturbedAttentionGuidance.execute(m, s["pag"])[0]
            cfg = s.get("cfg", p.get("cfg", 5.5)); g = s.get("guide", s["steps"])
            if g == 0: cfg = 1.0
            elif g < s["steps"]: guide_first(m, g)
            sig = cut_schedule(dense, start, end, s["steps"])
            marks = [sync()]
            zero = torch.zeros(shape(*size))
            x = comfy.sample.sample_custom(m, eps, cfg, detail_sampler(s.get("sampler", "dpmpp_2m"), s.get("detail", 0)), sig, positive, negative, zero,
                                           seed=seed, disable_pbar=True, callback=lambda *a: marks.append(sync()))
            x = m.model.process_latent_in(x.float()) * (1.0 - end if flow and not last else 1.0)
            if not last: store.clear() if len(store) > 8 else None; store[ident] = (x, low)
            t1 = sync(); d = [round(b - a, 2) for a, b in zip(marks, marks[1:])]
            log.append(dict(size=[size[1] * r, size[0] * r], sig=[round(float(v), 2) for v in sig], total=round(t1 - marks[0], 2), steps=d, unet=stats, peak=torch.cuda.max_memory_allocated() >> 20))
        z = model.model.process_latent_out(x.float())
        torch.save(z, os.path.join(folder_paths.get_temp_directory(), "sl_lab_last.pt")) if p.get("keep") else None
        t0 = sync()
        info = {}; img = decode_once(vae, z, p.get("tile", 0), p.get("lap", 10), p.get("cl"), info)
        if img.ndim == 5: img = img[:, 0]
        t1 = sync()
        logging.info("SLLAB %s", json.dumps(dict(name=p.get("name"), total=round(t1 - t_all, 2), decode=round(t1 - t0, 2), **info, vae=str(vae.vae_dtype), stages=log, peak=torch.cuda.max_memory_allocated() >> 20)))
        return (img.cpu(),)
