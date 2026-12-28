"""SL Relay: draft on a small canvas, then finish on the full one.

The first, noisiest steps only decide the layout, so they run on a canvas with
about a quarter of the pixels. The half-finished picture then moves to the full
canvas, where a few steps draw the detail. Only the first of those run the
negative prompt, because later on it changes little.
"""

import logging
import math
import time

import torch

import comfy.latent_formats
import comfy.model_sampling
import comfy.sample
import comfy.samplers
import comfy.utils
import latent_preview
import nodes
from comfy.patcher_extension import WrappersMP

from .canvas import Canvas, cut_schedule

MAX_AREA = 0.8          # above this the draft saves too little
MIN_STEPS = 10
MIN_TURBO_STEPS = 6     # for turbo models, which run without a negative prompt

# Shares of the normal step count: drafting, finishing, and for turbo models both.
DRAFT, FINISH = 0.36, 0.3
TURBO_DRAFT, TURBO_FINISH = 0.6, 0.4
LEAD = 0.4              # share of the finish steps that still run the negative prompt

# Settings per kind of model, picked by comparing images on the same prompts.
#   switch          share of noise left when the full canvas takes over
#   scale           side length of the draft, as a share of the full canvas
#   side            shortest side of the draft in pixels; models draw badly below it
#   native          side of the square the model was trained on; drafting above it repeats things
TUNING = {
    "plain": dict(switch=0.80, sampler="res_multistep", scale=0.5, side=512, native=1024),    # Anima, Krea 2
    "packed": dict(switch=0.88, sampler="euler", scale=0.5, side=512, native=1024),           # MOSS Image
    "sdxl": dict(switch=0.80, sampler="dpmpp_2m", scale=0.67, side=768, native=1024),         # Illustrious, Pony, NoobAI, SDXL
    "sd15": dict(switch=0.75, sampler="dpmpp_2m", scale=0.5, side=512, native=768),
}

# Conditioning that is tied to the full canvas.
CANVAS_KEYS = ("area", "mask", "control", "hooks", "gligen", "reference_latents", "concat_latent_image")


def _flow_kind(ms):
    """True for flow models, False for models with plain added noise, None if unknown."""
    if isinstance(ms, (comfy.model_sampling.X0, comfy.model_sampling.COSMOS_RFLOW)):
        return None
    if isinstance(ms, (comfy.model_sampling.EPS, comfy.model_sampling.V_PREDICTION)):
        return False
    odd = (comfy.model_sampling.IMG_TO_IMG_FLOW, comfy.model_sampling.IMG_TO_IMG_VELOCITY, comfy.model_sampling.CONST_NOISY_LATENT)
    if isinstance(ms, comfy.model_sampling.CONST) and not isinstance(ms, odd) and getattr(ms, "noise_scale", 1.0) == 1.0:
        return True
    return None


def _model_kind(fmt, flow):
    """Which row of TUNING a model uses, or None."""
    if flow:
        return "packed" if isinstance(fmt, comfy.latent_formats.Flux2) and fmt.latent_channels == 128 else "plain"
    if flow is False:
        return {comfy.latent_formats.SDXL: "sdxl", comfy.latent_formats.SD15: "sd15"}.get(type(fmt))
    return None


def _why_not(kind, canvas, latent, latent_image, steps, turbo, conds):
    """Reason this job has to run the normal way, or None."""
    if kind is None:
        return "this model type isn't supported"
    if latent.ndim not in (4, 5) or (latent.ndim == 5 and latent.shape[2] != 1):
        return "only still images are supported"
    if latent_image.get("noise_mask") is not None or torch.count_nonzero(latent) > 0:
        return "it starts from an image"
    if steps < (MIN_TURBO_STEPS if turbo else MIN_STEPS):
        return "there are already few steps"
    if canvas.area > MAX_AREA:
        return "the image is already small"
    if any(c[1].get(k) is not None for cond in conds for c in cond for k in CANVAS_KEYS):
        return "the prompt is tied to parts of the image"
    return None


def _guide_early(model, steps):
    """Run the negative prompt only in the first `steps` steps. The rest draw fine
    detail, where it changes little. One change-over instead of several also keeps
    multistep samplers from mixing guided and unguided results."""
    model = model.clone()
    count = [0]

    def predict(executor, *args, **kwargs):
        guider = executor.class_obj
        cfg = guider.cfg
        count[0] += 1
        if count[0] <= steps:
            return executor(*args, **kwargs)
        guider.cfg = 1.0        # ComfyUI skips the negative prompt at 1.0
        try:
            return executor(*args, **kwargs)
        finally:
            guider.cfg = cfg

    model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, "sl_relay", predict)
    return model


class SLRelaySampler:
    """Takes the same settings as KSampler, and falls back to it when a job doesn't fit."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL",),
            "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff, "control_after_generate": True}),
            "steps": ("INT", {"default": 20, "min": 1, "max": 10000, "tooltip": "Steps of a normal run. The draft and the finish get their share of them."}),
            "cfg": ("FLOAT", {"default": 4.0, "min": 0.0, "max": 100.0, "step": 0.1, "round": 0.01}),
            "sampler_name": (comfy.samplers.KSampler.SAMPLERS, {"tooltip": "Used only when the job has to run the normal way."}),
            "scheduler": (comfy.samplers.KSampler.SCHEDULERS,),
            "positive": ("CONDITIONING",),
            "negative": ("CONDITIONING",),
            "latent_image": ("LATENT",),
        }}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "sample"
    CATEGORY = "SL Multitasker"
    DESCRIPTION = "Drafts the image on a small canvas and finishes it at full size. Tuned for Illustrious, Pony, NoobAI, SDXL, Anima and MOSS Image."

    def sample(self, model, seed, steps, cfg, sampler_name, scheduler, positive, negative, latent_image):
        latent = comfy.sample.fix_empty_latent_channels(model, latent_image["samples"], latent_image.get("downscale_ratio_spacial"),
                                                        latent_image.get("downscale_ratio_temporal"))
        fmt = model.get_model_object("latent_format")
        ms = model.get_model_object("model_sampling")
        flow = _flow_kind(ms)
        kind = _model_kind(fmt, flow)
        t = TUNING[kind or "plain"]
        turbo = math.isclose(cfg, 1.0) and steps < MIN_STEPS
        height, width = latent.shape[-2:]
        scale = min(t["scale"], t["native"] / fmt.spacial_downscale_ratio / math.sqrt(height * width))
        canvas = Canvas(height, width, scale, t["side"] / fmt.spacial_downscale_ratio, kind == "packed")

        reason = _why_not(kind, canvas, latent, latent_image, steps, turbo, (positive, negative))
        if reason:
            logging.info("SL Relay: normal sampling, because %s.", reason)
            return nodes.common_ksampler(model, seed, steps, cfg, sampler_name, scheduler, positive, negative, latent_image)

        sampler = comfy.samplers.sampler_object(t["sampler"])
        switch = t["switch"] if flow else t["switch"] / (1.0 - t["switch"])
        dense = comfy.samplers.calculate_sigmas(ms, scheduler, 1000)
        n1 = max(4, round(steps * (TURBO_DRAFT if turbo else DRAFT)))
        n2 = max(4, round(steps * (TURBO_FINISH if turbo else FINISH)))
        first = cut_schedule(dense, float(dense[0]), canvas.shrunk_sigma(switch, flow), n1)
        quiet = not comfy.utils.PROGRESS_BAR_ENABLED
        show = latent_preview.prepare_callback(model, n1 + n2)
        noise = comfy.sample.prepare_noise

        t0 = time.perf_counter()
        small = latent.new_zeros(latent.shape[:-2] + canvas.small)
        x = comfy.sample.sample_custom(model, noise(small, seed), cfg, sampler, first, positive, negative, small, disable_pbar=quiet, seed=seed,
                                       callback=lambda step, x0, x, _: show(step, x0, x, n1 + n2))
        t1 = time.perf_counter()

        # Samplers work in the model's own scaling, and flow models also hand back
        # x / (1 - sigma). Undo that, grow, and redo it.
        end = float(first[-1])
        x = model.model.process_latent_in(x.float()) * (1.0 - end if flow else 1.0)
        x, start = canvas.grow_noisy(x, end, flow, noise(latent, (seed + 1) & 0xffffffffffffffff))
        x = model.model.process_latent_out(x / (1.0 - start) if flow else x)

        second = cut_schedule(dense, start, 0.0, n2)
        finisher = model if math.isclose(cfg, 1.0) else _guide_early(model, max(1, round(n2 * LEAD)))
        x = comfy.sample.sample_custom(finisher, torch.zeros_like(x), cfg, sampler, second, positive, negative, x,
                                       disable_pbar=quiet, seed=seed, callback=lambda step, x0, x, _: show(n1 + step, x0, x, n1 + n2))
        logging.info("SL Relay: %d draft steps at %dx%d in %.1fs, %d full steps at %dx%d in %.1fs.",
                     n1, *canvas.small, t1 - t0, n2, *canvas.big, time.perf_counter() - t1)

        out = {k: v for k, v in latent_image.items() if not k.startswith("downscale_ratio")}
        out["samples"] = x
        return (out,)
