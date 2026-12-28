"""Dev only: runs an experimental multi-stage plan and logs what every part costs."""
import json, logging, math, time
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


def shrink_patch(model, factor, block, method="bicubic"):
    def down(h, opt):
        if opt["block"][1] == block:
            h = comfy.utils.common_upscale(h, max(8, round(h.shape[-1] / factor)), max(8, round(h.shape[-2] / factor)), method, "disabled")
        return h
    def up(h, hsp, opt):
        if h.shape[2:] != hsp.shape[2:]:
            h = comfy.utils.common_upscale(h, hsp.shape[-1], hsp.shape[-2], method, "disabled")
        return h, hsp
    model.set_model_input_block_patch_after_skip(down)
    model.set_model_output_block_patch(up)


def reuse_wrapper(model, every, stats):
    """Every `every`-th call runs the whole UNet, the others only its outer layers."""
    state = {"n": 0, "deep": {}}
    def run(executor, x, timesteps=None, context=None, y=None, control=None, transformer_options={}, **kw):
        net = executor.class_obj
        key = tuple(transformer_options.get("cond_or_uncond", [0]))
        n = state["n"]; state["n"] += 1
        if n % every == 0 or key not in state["deep"]:
            opts = dict(transformer_options); patches = dict(opts.get("patches", {}))
            def grab(h, hsp, opt):
                if opt["block"][1] == 6:
                    state["deep"][key] = h
                return h, hsp
            patches["output_block_patch"] = list(patches.get("output_block_patch", [])) + [grab]
            opts["patches"] = patches
            stats["full"] = stats.get("full", 0) + 1
            return executor(x, timesteps, context, y, control, opts, **kw)
        stats["outer"] = stats.get("outer", 0) + 1
        emb = net.time_embed(om.timestep_embedding(timesteps, net.model_channels, repeat_only=False).to(x.dtype)) + net.label_emb(y)
        h, hs = x, []
        for i in range(3):
            h = om.forward_timestep_embed(net.input_blocks[i], h, emb, context, transformer_options); hs.append(h)
        h = state["deep"][key].to(h)
        for i in range(6, 9):
            h = om.forward_timestep_embed(net.output_blocks[i], torch.cat([h, hs.pop()], 1), emb, context, transformer_options)
        return net.out(h.type(x.dtype))
    model.add_wrapper_with_key(WrappersMP.DIFFUSION_MODEL, "sl_lab", run)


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


def tiles(n, size, lap):
    if n <= size: return [(0, n)]
    k = math.ceil((n - lap) / (size - lap)); step = (n - size) / (k - 1)
    return [(round(i * step), round(i * step) + size) for i in range(k)]


def decode_once(vae, z, tile, lap):
    """One pass of large feathered tiles."""
    H, W = z.shape[-2:]
    if tile <= 0 or (H <= tile and W <= tile):
        return vae.decode(z)
    out = weight = None
    for y0, y1 in tiles(H, tile, lap):
        for x0, x1 in tiles(W, tile, lap):
            d = vae.decode(z[..., y0:y1, x0:x1])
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
        for i, s in enumerate(p["stages"]):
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
            if s.get("shrink", 1) > 1: shrink_patch(m, s["shrink"], s.get("block", 3))
            if s.get("reuse", 1) > 1: reuse_wrapper(m, s["reuse"], stats)
            if s.get("pag"):
                import comfy_extras.nodes_pag as pag
                m = pag.PerturbedAttentionGuidance.execute(m, s["pag"])[0]
            cfg = p.get("cfg", 5.5); g = s.get("guide", s["steps"])
            if g == 0: cfg = 1.0
            elif g < s["steps"]: guide_first(m, g)
            sig = cut_schedule(dense, start, end, s["steps"])
            marks = [sync()]
            zero = torch.zeros(shape(*size))
            x = comfy.sample.sample_custom(m, eps, cfg, detail_sampler(s.get("sampler", "dpmpp_2m"), s.get("detail", 0)), sig, positive, negative, zero,
                                           seed=seed, disable_pbar=True, callback=lambda *a: marks.append(sync()))
            x = m.model.process_latent_in(x.float()) * (1.0 - end if flow and not last else 1.0)
            t1 = sync(); d = [round(b - a, 2) for a, b in zip(marks, marks[1:])]
            log.append(dict(size=[size[1] * r, size[0] * r], sig=[round(float(v), 2) for v in sig], total=round(t1 - marks[0], 2), steps=d, unet=stats, peak=torch.cuda.max_memory_allocated() >> 20))
        z = model.model.process_latent_out(x.float())
        t0 = sync()
        img = decode_once(vae, z, p.get("tile", 0), p.get("lap", 16))
        if img.ndim == 5: img = img[:, 0]
        t1 = sync()
        logging.info("SLLAB %s", json.dumps(dict(name=p.get("name"), total=round(t1 - t_all, 2), decode=round(t1 - t0, 2), stages=log, peak=torch.cuda.max_memory_allocated() >> 20)))
        return (img.cpu(),)
