"""SL Relay: draft on a small canvas, then finish on the full one.

The first, noisiest steps only decide the layout, so they run on a canvas with
about a quarter of the pixels. The half-finished picture then moves to the full
canvas, where a few steps draw the detail. Only the first of those run the
negative prompt, because later on it changes little.

A job that starts from an image skips the noisiest steps. When it starts below
the point where the full canvas takes over, only the finish runs, with the
negative prompt in every step.
"""

import logging
import math
import time
import weakref

import torch

import comfy.latent_formats
import comfy.model_management as mm
import comfy.model_sampling
import comfy.sample
import comfy.samplers
import comfy.utils
import latent_preview
import nodes
from comfy.patcher_extension import WrappersMP

from .canvas import Canvas, cut_schedule, schedule_share
from .resident import Resident, keep_setup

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
CANVAS_KEYS = ("area", "mask", "hooks", "gligen", "reference_latents", "concat_latent_image")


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


def _why_not(kind, latent, steps, turbo, conds):
    """Reason this job has to run the normal way, or None."""
    if kind is None:
        return "this model type isn't supported"
    if latent.ndim not in (4, 5) or (latent.ndim == 5 and latent.shape[2] != 1):
        return "only still images are supported"
    if steps < (MIN_TURBO_STEPS if turbo else MIN_STEPS):
        return "there are already few steps"
    if any(c[1].get(k) is not None for cond in conds for c in cond for k in CANVAS_KEYS):
        return "the prompt is tied to parts of the image"
    return None


_SIGMA_CACHE = weakref.WeakKeyDictionary()


def _cached_dense_sigmas(ms, scheduler):
    """Cache the 1000-step sigma schedule per model_sampling object to avoid recomputing it each job."""
    def _scalar(name):
        v = getattr(ms, name, None)
        return v if v is None or isinstance(v, (int, float, str, bool)) else ...

    vals = (_scalar("shift"), _scalar("multiplier"), _scalar("sigma_min"), _scalar("sigma_max"))
    if ... in vals:
        return comfy.samplers.calculate_sigmas(ms, scheduler, 1000)

    sigmas = getattr(ms, "sigmas", None)
    sig_ver = getattr(sigmas, "_version", None) if isinstance(sigmas, torch.Tensor) else None
    key = (vals, sig_ver)
    try:
        bucket = _SIGMA_CACHE.get(ms)
        if bucket is not None:
            hit = bucket.get(scheduler)
            if hit is not None and hit[0] == key and hit[1] is sigmas:
                return hit[2]
        dense = comfy.samplers.calculate_sigmas(ms, scheduler, 1000)
        if bucket is None:
            bucket = _SIGMA_CACHE[ms] = {}
        elif len(bucket) > 16:
            bucket.clear()
        bucket[scheduler] = (key, sigmas, dense)
        return dense
    except TypeError:
        return comfy.samplers.calculate_sigmas(ms, scheduler, 1000)


def _attach_relay_wrapper(model, resident, state):
    """Pin resident weights after the first step, recover on OOM, and optionally stop CFG
    after the first `state['limit']` steps so the finish pass only guides early detail."""
    def predict(executor, *args, **kwargs):
        state["calls"] += 1
        if state["calls"] <= 2:
            # First step brings in any missing pages; pin them for the rest of the job.
            resident.take()
        limit = state["limit"]
        if limit is None:
            use_unguided = False
        else:
            use_unguided = state["finish_steps"] >= limit
            state["finish_steps"] += 1
        guider = executor.class_obj if use_unguided else None
        saved_cfg = guider.cfg if use_unguided else None
        if use_unguided:
            guider.cfg = 1.0        # ComfyUI skips the negative prompt at 1.0
        try:
            try:
                return executor(*args, **kwargs)
            except torch.OutOfMemoryError:
                if not resident.layers:
                    raise
                resident.release()
                mm.soft_empty_cache()
                return executor(*args, **kwargs)
        finally:
            if use_unguided:
                guider.cfg = saved_cfg

    model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, "sl_relay", predict)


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
        }, "optional": {
            "denoise": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.01}),
        }}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "sample"
    CATEGORY = "SL Multitasker"
    DESCRIPTION = "Drafts the image on a small canvas and finishes it at full size. Tuned for Illustrious, Pony, NoobAI, SDXL, Anima, MOSS Image and Krea 2."

    def sample(self, model, seed, steps, cfg, sampler_name, scheduler, positive, negative, latent_image, denoise=1.0):
        latent = comfy.sample.fix_empty_latent_channels(model, latent_image["samples"], latent_image.get("downscale_ratio_spacial"),
                                                        latent_image.get("downscale_ratio_temporal"))
        mask = latent_image.get("noise_mask")
        fmt = model.get_model_object("latent_format")
        ms = model.get_model_object("model_sampling")
        flow = _flow_kind(ms)
        kind = _model_kind(fmt, flow)
        t = TUNING[kind or "plain"]
        turbo = math.isclose(cfg, 1.0) and steps < MIN_STEPS

        def normal(reason):
            logging.info("SL Relay: normal sampling, because %s.", reason)
            return nodes.common_ksampler(model, seed, steps, cfg, sampler_name, scheduler, positive, negative, latent_image, denoise=denoise)

        reason = "nothing has to change" if denoise <= 0.0 else _why_not(kind, latent, steps, turbo, (positive, negative))
        if reason:
            return normal(reason)

        height, width = latent.shape[-2:]
        scale = min(t["scale"], t["native"] / fmt.spacial_downscale_ratio / math.sqrt(height * width))
        canvas = Canvas(height, width, scale, t["side"] / fmt.spacial_downscale_ratio, kind == "packed")
        dense = _cached_dense_sigmas(ms, scheduler)
        start = float(dense[round((1.0 - min(denoise, 1.0)) * (len(dense) - 1))])
        switch = t["switch"] if flow else t["switch"] / (1.0 - t["switch"])
        drafting = start > switch * 1.05
        if drafting and canvas.area > MAX_AREA:
            return normal("the image is already small")

        n1 = 0
        if drafting:
            low = canvas.shrunk_sigma(switch, flow)
            top = start if denoise > 0.9999 else canvas.shrunk_sigma(start, flow)
            n1 = max(3, round(steps * (TURBO_DRAFT if turbo else DRAFT) * schedule_share(dense, top, low)))
        n2 = max(4, round(steps * (TURBO_FINISH if turbo else FINISH)))

        # Clone once and reuse both the model setup and pinned weights across draft and finish.
        work_model = model.clone()
        keep_setup(work_model)
        resident = Resident(work_model)
        wrapper_state = {"calls": 0, "limit": None, "finish_steps": 0}
        _attach_relay_wrapper(work_model, resident, wrapper_state)

        noise = comfy.sample.prepare_noise
        show = latent_preview.prepare_callback(work_model, n1 + n2)
        sampler = comfy.samplers.sampler_object(t["sampler"])

        def run(eps, base, sigmas, done):
            return comfy.sample.sample_custom(work_model, eps, cfg, sampler, sigmas, positive, negative, base, noise_mask=mask, seed=seed,
                                              disable_pbar=not comfy.utils.PROGRESS_BAR_ENABLED,
                                              callback=lambda step, x0, x, _: show(done + step, x0, x, n1 + n2))

        t0 = time.perf_counter()
        t1 = t0
        try:
            if drafting:
                has_image = bool(torch.any(latent))
                if has_image:
                    clean = work_model.model.process_latent_in(latent.float())
                    small = canvas.shrink(clean) / canvas.gain
                    base_small = work_model.model.process_latent_out(small)
                else:
                    clean = None
                    base_small = latent.new_zeros((*latent.shape[:-2], *canvas.small), dtype=torch.float32)
                x = run(noise(base_small, seed), base_small, cut_schedule(dense, top, low, n1), 0)

                # Samplers work in the model's own scaling, and flow models also hand back
                # x / (1 - sigma). Undo that before growing.
                x = work_model.model.process_latent_in(x.float()) * (1.0 - low if flow else 1.0)
                fresh = noise(latent, (seed + 1) & 0xffffffffffffffff)
                x, start = canvas.grow_noisy(x, low, flow, fresh)
                # The finish starts from this noisy picture: pass it as the noise that turns `clean` into it.
                if has_image:
                    kept = (1.0 - start) * clean if flow else clean
                    eps = (x - kept) / start
                else:
                    eps = x / start
                if mask is not None:    # outside the mask the noise has to stay plain noise
                    m = comfy.utils.reshape_mask(mask, latent.shape).to(eps)
                    eps = eps * m + fresh.to(eps) * (1.0 - m)
            else:
                eps = noise(latent, seed)
            t1 = time.perf_counter()

            # Without a draft the finish also has to turn the old image into the prompt, so it stays guided.
            wrapper_state["limit"] = None if (math.isclose(cfg, 1.0) or not drafting) else max(1, round(n2 * LEAD))
            wrapper_state["finish_steps"] = 0
            x = run(eps, latent, cut_schedule(dense, start, 0.0, n2), n1)
        finally:
            resident.release()
        logging.info("SL Relay: %d draft steps at %dx%d in %.1fs, %d full steps at %dx%d in %.1fs.",
                     n1, *canvas.small, t1 - t0, n2, *canvas.big, time.perf_counter() - t1)

        out = {k: v for k, v in latent_image.items() if not k.startswith("downscale_ratio")}
        out["samples"] = x
        return (out,)
