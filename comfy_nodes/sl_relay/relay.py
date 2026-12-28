"""SL Relay: draft on a small canvas, then finish on the full one.

The first, noisiest steps only decide the layout, so they run on a canvas with
about a quarter of the pixels. The half-finished picture then moves to the full
canvas, where a few steps draw the detail. Those steps run the negative prompt
only every third time, because by then it changes little.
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

from .canvas import Canvas, draft_sigmas, finish_sigmas

SCALE = 0.5             # side length of the draft canvas
MIN_SIDE = 512          # pixels; models draw badly below this
MAX_AREA = 0.8          # above this the draft saves too little
MIN_STEPS = 10          # fewer means a turbo model, which is already fast
GUIDE_EVERY = 3
FINISH_SHARE = 0.3      # finish steps, as a share of the normal step count

# Share of the normal steps in the draft schedule, noise level where the full
# canvas takes over, and sampler. Picked by comparing images on the same prompts.
TUNING = {
    "plain": (0.5, 0.80, "res_multistep"),      # Anima
    "packed": (0.6, 0.88, "euler"),             # MOSS Image
}

# Conditioning that is tied to the full canvas.
CANVAS_KEYS = ("area", "mask", "control", "hooks", "gligen", "reference_latents", "concat_latent_image")


def _is_flow(ms):
    odd = (comfy.model_sampling.IMG_TO_IMG_FLOW, comfy.model_sampling.IMG_TO_IMG_VELOCITY, comfy.model_sampling.CONST_NOISY_LATENT)
    return isinstance(ms, comfy.model_sampling.CONST) and not isinstance(ms, odd) and getattr(ms, "noise_scale", 1.0) == 1.0


def _why_not(ms, canvas, latent, latent_image, steps, conds):
    """Reason this job has to run the normal way, or None."""
    if not _is_flow(ms):
        return "this model type isn't supported"
    if latent.ndim not in (4, 5) or (latent.ndim == 5 and latent.shape[2] != 1):
        return "only still images are supported"
    if latent_image.get("noise_mask") is not None or torch.count_nonzero(latent) > 0:
        return "it starts from an image"
    if steps < MIN_STEPS:
        return "there are already few steps"
    if canvas.area > MAX_AREA:
        return "the image is already small"
    if any(c[1].get(k) is not None for cond in conds for c in cond for k in CANVAS_KEYS):
        return "the prompt is tied to parts of the image"
    return None


def _guide_sometimes(model):
    """Run the negative prompt only every GUIDE_EVERY steps."""
    model = model.clone()
    count = [0]

    def predict(executor, *args, **kwargs):
        guider = executor.class_obj
        cfg, due = guider.cfg, count[0] % GUIDE_EVERY == 0
        count[0] += 1
        if due:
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
    DESCRIPTION = "Drafts the image on a small canvas and finishes it at full size. Tuned for Anima and MOSS Image."

    def sample(self, model, seed, steps, cfg, sampler_name, scheduler, positive, negative, latent_image):
        latent = comfy.sample.fix_empty_latent_channels(model, latent_image["samples"], latent_image.get("downscale_ratio_spacial"),
                                                        latent_image.get("downscale_ratio_temporal"))
        fmt = model.get_model_object("latent_format")
        packed = isinstance(fmt, comfy.latent_formats.Flux2) and fmt.latent_channels == 128
        canvas = Canvas(latent.shape[-2], latent.shape[-1], SCALE, MIN_SIDE / fmt.spacial_downscale_ratio, packed)
        ms = model.get_model_object("model_sampling")

        reason = _why_not(ms, canvas, latent, latent_image, steps, (positive, negative))
        if reason:
            logging.info("SL Relay: normal sampling, because %s.", reason)
            return nodes.common_ksampler(model, seed, steps, cfg, sampler_name, scheduler, positive, negative, latent_image)

        share, switch, sampler_name = TUNING["packed" if packed else "plain"]
        sampler = comfy.samplers.sampler_object(sampler_name)
        schedule = lambda n: comfy.samplers.calculate_sigmas(ms, scheduler, n)
        first = draft_sigmas(schedule(max(4, round(steps * share))), canvas.shrunk_sigma(switch, True))
        n1, n2 = len(first) - 1, max(4, round(steps * FINISH_SHARE))
        quiet = not comfy.utils.PROGRESS_BAR_ENABLED
        show = latent_preview.prepare_callback(model, n1 + n2)
        noise = comfy.sample.prepare_noise

        t0 = time.perf_counter()
        small = latent.new_zeros(latent.shape[:-2] + canvas.small)
        x = comfy.sample.sample_custom(model, noise(small, seed), cfg, sampler, first, positive, negative, small, disable_pbar=quiet, seed=seed,
                                       callback=lambda step, x0, x, _: show(step, x0, x, n1 + n2))
        t1 = time.perf_counter()

        # The sampler hands back x / (1 - sigma) in the VAE's scaling. Undo both, grow, and redo them.
        end = float(first[-1])
        x = model.model.process_latent_in(x.float()) * (1.0 - end)
        x, start = canvas.grow_noisy(x, end, True, noise(latent, (seed + 1) & 0xffffffffffffffff))
        x = model.model.process_latent_out(x / (1.0 - start))

        finisher = model if math.isclose(cfg, 1.0) else _guide_sometimes(model)
        x = comfy.sample.sample_custom(finisher, torch.zeros_like(x), cfg, sampler, finish_sigmas(schedule, start, n2), positive, negative, x,
                                       disable_pbar=quiet, seed=seed, callback=lambda step, x0, x, _: show(n1 + step, x0, x, n1 + n2))
        logging.info("SL Relay: %d draft steps at %dx%d in %.1fs, %d full steps at %dx%d in %.1fs.",
                     n1, *canvas.small, t1 - t0, n2, *canvas.big, time.perf_counter() - t1)

        out = {k: v for k, v in latent_image.items() if not k.startswith("downscale_ratio")}
        out["samples"] = x
        return (out,)
