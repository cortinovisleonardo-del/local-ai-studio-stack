"""SL Relay Turbo: large pictures, up to 4K, from models with a few-step speed LoRA (DMD2).

Such a model guesses the finished picture in every step, so the picture can grow
between steps. Three steps on a normal canvas settle the layout, where the model
gets bodies and hands right. The picture is then enlarged as pixels, gets some
fresh noise, and one step per size draws the detail that a larger canvas has
room for. At 4K that is a single step.

What makes it fast on a small card:
  * all sizes run inside one sampling call, so the model is set up only once
  * its weights stay pinned until the picture is decoded (see resident.py)
  * at 4K, self-attention looks at every second row and column; each pixel still
    asks, but it asks fewer places
  * a tiny decoder turns the picture into pixels and back between the sizes
"""

import logging
import math
import time

import torch
import torch.nn.functional as F

import comfy.latent_formats
import comfy.model_management as mm
import comfy.sample
import comfy.samplers
import folder_paths
import latent_preview

from .relay import _flow_kind
from .resident import Resident

DRAFT_AREA = 1024 * 1024
MIDDLE_AREA = 2.6 * 1024 * 1024
MAX_AREA = 3840 * 2160 * 1.05

# Timesteps, 999 = pure noise. The speed LoRA was trained on 999, 749, 499 and 249.
DRAFT = (999, 749, 499)
GROW = 374              # first larger canvas
FINISH = 249            # next canvas, and the last step of all
THIN = {2: 2, 4: 2}     # at 4K: width of a token in latent cells -> keep every n-th key


def plan(width, height, cell, change=1.0):
    """[(height, width in latent cells, timesteps, thinned attention)] from the first canvas to the full one.

    change: 1 for a new picture. Below that, how much of an existing picture may turn into something else.
    """
    area, start = width * height, 1000 * change
    snap = 64 // cell

    def size(target):
        f = min(1.0, math.sqrt(target / area))
        if f == 1.0:
            return height // cell, width // cell
        return tuple(max(snap, round(n * f / cell / snap) * snap) for n in (height, width))

    def steps(*times):
        """The steps that still lie ahead. A start between two of them gets its own step."""
        ahead = [t for t in times if t <= start]
        gap = start - (ahead[0] if ahead else 0)
        return tuple(([round(start)] if start < 999 and gap > 90 else []) + ahead)

    drafting = start > (DRAFT[-1] + GROW) / 2
    full = size(area)
    if area <= DRAFT_AREA * 1.2:
        stages = [(full, steps(*DRAFT, FINISH))]
    else:
        stages = [(size(DRAFT_AREA), steps(*DRAFT))] if drafting else []
        if drafting:
            start = 999     # the canvases after the draft run all of their steps
        if area <= MIDDLE_AREA * 1.2:
            stages.append((full, steps(GROW, FINISH)))
        else:
            stages += [(size(MIDDLE_AREA), steps(GROW)), (full, (min(FINISH, round(start)),))]
    return [(*s, t, THIN if s[0] * s[1] * cell * cell > MIDDLE_AREA * 1.5 else None) for s, t in stages if t]


def thin_attention(current):
    def patch(n, context, value, options):
        thin = current["thin"]
        if not thin:
            return n, context, value
        height, width = options["original_shape"][-2:]
        for side, keep in thin.items():
            h, w = math.ceil(height / side), math.ceil(width / side)
            if h * w == n.shape[1]:
                k = options.get("block_index", 0)       # other rows and columns in every layer
                top, left = k % keep, (k // keep) % keep
                context = context.reshape(context.shape[0], h, w, -1)[:, top::keep, left::keep].flatten(1, 2)
                return n, context, context
        return n, context, value
    return patch


class TinyPixels:
    """The small preview decoder. It keeps to itself on the card, next to the model."""

    DECODE_AREA = 136 * 240         # latent cells per tile
    ENCODE_AREA = 1088 * 1920       # pixels per tile

    loaded = {}

    def __init__(self, fmt, device):
        name = fmt.taesd_decoder_name
        if name not in self.loaded:
            self.loaded[name] = self.load(fmt)
        self.net = self.loaded[name]
        self.fmt, self.device = fmt, device

    @staticmethod
    def load(fmt):
        import nodes
        name = fmt.taesd_decoder_name.replace("_decoder", "")
        if not any(f.startswith(name + "_encoder.") for f in folder_paths.get_filename_list("vae_approx")):
            raise FileNotFoundError("SL Relay Turbo needs taesdxl_decoder and taesdxl_encoder in ComfyUI/models/vae_approx.")
        return nodes.VAELoader().load_vae(name)[0].first_stage_model.eval()

    def __enter__(self):
        self.net.to(self.device, torch.float16)
        return self

    def __exit__(self, *_):
        self.net.to("cpu")

    def _tiles(self, run, x, area, margin, up):
        """Exact tiles: a network only sees less than `margin` cells around each one."""
        height, width = x.shape[-2:]
        ny = nx = 1
        while math.ceil(height / ny) * math.ceil(width / nx) > area:
            if height / ny > width / nx:
                ny += 1
            else:
                nx += 1
        whole = max(1, round(1 / up))
        th, tw = (math.ceil(math.ceil(n / parts) / whole) * whole for n, parts in ((height, ny), (width, nx)))
        out = None
        for y in range(0, height, th):
            for x0 in range(0, width, tw):
                top, left = max(0, y - margin), max(0, x0 - margin)
                part = run(x[..., top:y + th + margin, left:x0 + tw + margin].to(self.device, torch.float16))
                if out is None:
                    out = torch.empty((*part.shape[:2], round(height * up), round(width * up)), device=part.device, dtype=part.dtype)
                h, w = round(min(th, height - y) * up), round(min(tw, width - x0) * up)
                a, b, t, l = (round(n * up) for n in (y, x0, y - top, x0 - left))
                out[..., a:a + h, b:b + w] = part[..., t:t + h, l:l + w]
        return out

    def decode(self, x):
        """Picture in the model's scaling -> pixels from -1 to 1."""
        return self._tiles(self.net.decode, self.fmt.process_out(x), self.DECODE_AREA, 16, self.fmt.spacial_downscale_ratio).float()

    def encode(self, pixels):
        return self.fmt.process_in(self._tiles(self.net.encode, pixels, self.ENCODE_AREA, 96, 1 / self.fmt.spacial_downscale_ratio).float())


def _enlarge(pixels, height, width):
    return F.interpolate(pixels, (height, width), mode="bicubic", antialias=pixels.shape[-1] > width).clamp(-1, 1)


class SLRelayTurbo:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL", {"tooltip": "An SDXL-type model with the DMD2 speed LoRA applied."}),
            "positive": ("CONDITIONING",),
            "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff, "control_after_generate": True}),
            "width": ("INT", {"default": 3840, "min": 512, "max": 8192, "step": 8}),
            "height": ("INT", {"default": 2160, "min": 512, "max": 8192, "step": 8}),
            "batch_size": ("INT", {"default": 1, "min": 1, "max": 16}),
        }, "optional": {
            "image": ("IMAGE", {"tooltip": "Redraws this picture at the new size instead of making a new one."}),
            "change": ("FLOAT", {"default": GROW / 1000, "min": 0.1, "max": 1.0, "step": 0.01, "tooltip": "How much of that picture may change."}),
        }}

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "make"
    CATEGORY = "SL Multitasker"
    DESCRIPTION = "Makes pictures up to 4K in a few steps with an SDXL-type model and the DMD2 speed LoRA. Doesn't use a negative prompt."

    def make(self, model, positive, seed, width, height, batch_size=1, image=None, change=GROW / 1000):
        fmt = model.get_model_object("latent_format")
        ms = model.get_model_object("model_sampling")
        if not isinstance(fmt, comfy.latent_formats.SDXL) or _flow_kind(ms) is not False:
            raise ValueError("SL Relay Turbo only works with SDXL-type models, such as Illustrious, Pony and NoobAI.")
        cell = fmt.spacial_downscale_ratio
        shrink = min(1.0, math.sqrt(MAX_AREA / (width * height)))
        width, height = (round(n * shrink / cell) * cell for n in (width, height))
        stages = plan(width, height, cell, change if image is not None else 1.0)
        started = [image[i:i + 1] for i in range(len(image))] if image is not None else [None] * batch_size

        # Tell the model a picture size it was trained on, whatever the canvas is.
        first = plan(width, height, cell)[0]
        told = {"height": first[0] * cell, "width": first[1] * cell}
        told.update(target_height=told["height"], target_width=told["width"])
        positive = [[c, {**extra, **told}] for c, extra in positive]

        current = {"thin": None}
        model = model.clone()
        if any(s[3] for s in stages):
            model.set_model_attn1_patch(thin_attention(current))
        device = mm.get_torch_device()
        show = latent_preview.prepare_callback(model, len(started) * sum(len(s[2]) for s in stages))
        done, results = 0, []
        with TinyPixels(fmt, device) as tiny:
            for i, start in enumerate(started):
                pixels, done = self._one(model, positive, (seed + i) & 0xffffffffffffffff, stages, tiny, start, current, show, done)
                results.append(pixels)
        return (torch.cat(results),)

    def _one(self, model, positive, seed, stages, tiny, start, current, show, done):
        ms = model.get_model_object("model_sampling")
        cell = tiny.fmt.spacial_downscale_ratio
        resident = Resident(model.model.diffusion_model)
        random = torch.Generator("cpu").manual_seed(seed)
        times = []

        def sampler(net, x, sigmas, extra_args=None, callback=None, disable=None):
            nonlocal done
            guess = None
            for n, (height, width, steps, thin) in enumerate(stages):
                t0 = time.perf_counter()
                current["thin"] = thin
                if n:
                    mm.soft_empty_cache()       # room for the next size, so no weights have to leave
                    guess = tiny.encode(_enlarge(tiny.decode(guess), height * cell, width * cell)).to(x)
                elif start is not None:
                    pixels = start[..., :3].movedim(-1, 1).to(x.device, torch.float32) * 2 - 1
                    guess = tiny.encode(_enlarge(pixels, height * cell, width * cell)).to(x)
                for k, step in enumerate(steps):
                    mm.throw_exception_if_processing_interrupted()
                    if n == 0 and k < 2:
                        resident.take()         # the first step brings in what was missing
                    sigma = float(ms.sigma(torch.tensor([float(step)])))
                    noise = torch.randn((1, x.shape[1], height, width), generator=random).to(x)
                    noisy = noise * math.sqrt(1 + sigma * sigma) if guess is None else guess + noise * sigma
                    at = torch.full((1,), sigma, device=x.device, dtype=x.dtype)
                    try:
                        guess = net(noisy, at, **extra_args)
                    except torch.OutOfMemoryError:
                        if not resident.layers:
                            raise
                        resident.release()
                        mm.soft_empty_cache()
                        guess = net(noisy, at, **extra_args)
                    preview = guess if max(height, width) <= 256 else F.interpolate(guess, scale_factor=0.5, mode="area")
                    show(done, preview, preview, None)
                    done += 1
                times.append("%dx%d in %.1fs" % (width * cell, height * cell, time.perf_counter() - t0))
            return guess

        # ComfyUI makes room for the size passed here. The larger sizes fit in what stays free.
        empty = torch.zeros((1, tiny.fmt.latent_channels, *stages[0][:2]))
        try:
            picture = comfy.sample.sample_custom(model, empty, 1.0, comfy.samplers.KSAMPLER(sampler), torch.tensor([float(ms.sigma_max), 0.0]),
                                                 positive, positive, empty, seed=seed, disable_pbar=True)
            t0 = time.perf_counter()
            mm.soft_empty_cache()
            pixels = tiny.decode(tiny.fmt.process_in(picture)).movedim(1, -1).div(2).add(0.5).clamp(0, 1).to(mm.intermediate_device())
            mm.soft_empty_cache()
        finally:
            resident.release()
            current["thin"] = None
        logging.info("SL Relay Turbo: %s, decoded in %.1fs.", ", ".join(times), time.perf_counter() - t0)
        return pixels, done
