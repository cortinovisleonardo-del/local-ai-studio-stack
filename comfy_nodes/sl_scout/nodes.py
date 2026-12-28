"""ComfyUI node for the Scout engine."""

import logging
import time

import torch

import comfy.model_sampling
import comfy.patcher_extension
import comfy.samplers
from comfy.patcher_extension import WrappersMP

from .engine import Canvas, Residual, SMALL, SCOUT, DETAIL, FULL
from .plan import build_plan

KEY = "sl_scout"
# Conditioning that is tied to the full canvas. Scout steps aside for these.
CANVAS_KEYS = ("area", "mask", "control", "hooks", "gligen", "default")
SIZE_FREE_CONDS = ("CONDRegular", "CONDCrossAttn", "CONDConstant")


def _flow_kind(model_sampling):
    """True for flow models, False for models with plain added noise, None if unknown."""
    if isinstance(model_sampling, comfy.model_sampling.CONST):
        plain = not isinstance(model_sampling, (comfy.model_sampling.IMG_TO_IMG_FLOW, comfy.model_sampling.IMG_TO_IMG_VELOCITY,
                                                comfy.model_sampling.CONST_NOISY_LATENT))
        return True if plain and getattr(model_sampling, "noise_scale", 1.0) == 1.0 else None
    if isinstance(model_sampling, comfy.model_sampling.X0) or isinstance(model_sampling, comfy.model_sampling.COSMOS_RFLOW):
        return None
    if isinstance(model_sampling, (comfy.model_sampling.EPS, comfy.model_sampling.V_PREDICTION, comfy.model_sampling.EDM)):
        return False
    return None


def _why_not(guider, noise, latent_image, denoise_mask, model_options):
    """Reason this job has to run the normal way, or None."""
    if type(guider).predict_noise is not comfy.samplers.CFGGuider.predict_noise:
        return "a custom guider is in use"
    if _flow_kind(guider.model_patcher.model.model_sampling) is None:
        return "this model type isn't supported"
    if noise.ndim not in (4, 5) or (noise.ndim == 5 and noise.shape[2] != 1):
        return "only still images are supported"
    if denoise_mask is not None:
        return "inpainting needs the full canvas"
    if any(model_options.get(k) for k in ("sampler_cfg_function", "sampler_pre_cfg_function", "sampler_post_cfg_function",
                                          "sampler_calc_cond_batch_function", "context_handler", "multigpu_clones")):
        return "another node changes how guidance works"
    for conds in guider.conds.values():
        for c in conds or []:
            if any(c.get(k) is not None for k in CANVAS_KEYS):
                return "regional prompts or ControlNet need the full canvas"
            if c.get("reference_latents") or c.get("concat_latent_image") is not None:
                return "reference images need the full canvas"
    return None


class _Run:
    def __init__(self, plan, sigmas, canvas, trend, flow):
        self.plan, self.sigmas, self.canvas, self.flow = plan, sigmas, canvas, flow
        self.detail, self.push = Residual(trend), Residual(trend)
        self.counts = {}
        self.cost = 0.0

    def mode(self, sigma):
        i = min(range(len(self.plan)), key=lambda k: abs(self.sigmas[k] - sigma))
        return self.plan[i]


def _denoise(run, guider, x, timestep, model_options):
    model = guider.inner_model
    pos, neg, cfg = guider.conds.get("positive"), guider.conds.get("negative"), guider.cfg
    guided = neg is not None and abs(cfg - 1.0) > 1e-6
    conds = [pos, neg] if guided else [pos]
    sigma = timestep[0]
    t = float(sigma) if run.flow else float(torch.log(sigma))
    mode = run.mode(float(sigma))
    if mode == SCOUT and not run.detail.points:
        mode = SMALL
    if mode == DETAIL and guided and not run.push.points:
        mode = FULL
    run.counts[mode] = run.counts.get(mode, 0) + 1

    cv = run.canvas
    small_x, small_sigma = cv.shrink_noisy(x, sigma, run.flow)
    low = [cv.enlarge(v) for v in comfy.samplers.calc_cond_batch(
        model, conds, small_x, small_sigma.expand_as(timestep).to(timestep), model_options)]
    run.cost += cv.area * len(conds)
    push = low[0] - low[1] if guided else None

    if mode in (DETAIL, FULL):
        big_conds = conds if mode == FULL else [pos]
        big = comfy.samplers.calc_cond_batch(model, big_conds, x, timestep, model_options)
        run.cost += len(big_conds)
        run.detail.add(t, big[0] - low[0])
        out = big[0]
        if guided:
            if mode == FULL:
                big_push = big[0] - big[1]
                run.push.add(t, big_push - push)
                push = big_push
            else:
                push = push + run.push.at(t)
    else:
        out = low[0]
        if run.detail.points:
            out = out + run.detail.at(t)
            if guided and run.push.points:
                push = push + run.push.at(t)
    return out + (cfg - 1.0) * push if guided else out


def attach(model, scale=0.5, plan="auto", quality=0.5, trend=0.0, min_side=512):
    """Return a copy of `model` that samples with Scout."""
    model = model.clone()
    state = {}

    def outer(executor, noise, latent_image, sampler, sigmas, denoise_mask=None, callback=None, disable_pbar=False, seed=None, **kw):
        guider = executor.class_obj
        why = _why_not(guider, noise, latent_image, denoise_mask, guider.model_options)
        h, w = noise.shape[-2:]
        ratio = getattr(guider.model_patcher.model.latent_format, "spacial_downscale_ratio", 8) or 8
        canvas = Canvas(h, w, scale, min_side=min_side / ratio)
        if why is None and canvas.area > 0.8:
            why = "the image is already small"
        steps = [float(s) for s in sigmas[:-1]]
        state["run"] = None
        if why is None:
            flow = _flow_kind(guider.model_patcher.model.model_sampling)
            state["run"] = _Run(build_plan(steps, plan, quality, flow, canvas.gain), steps, canvas, trend, flow)
        else:
            logging.info("SL Scout: running this one the normal way (%s).", why)
        start = time.perf_counter()
        try:
            return executor(noise, latent_image, sampler, sigmas, denoise_mask, callback, disable_pbar, seed, **kw)
        finally:
            run = state.pop("run", None)
            if run is not None:
                each = 2 if abs(guider.cfg - 1.0) > 1e-6 else 1
                normal = sum(run.counts.values()) * each
                logging.info("SL Scout: %s | small canvas %sx%s of %sx%s | %.1f model calls instead of %d | %.1fs",
                             ", ".join(f"{v} {k}" for k, v in run.counts.items()), *canvas.small, *canvas.big,
                             run.cost, normal, time.perf_counter() - start)

    def predict(executor, x, timestep, model_options={}, seed=None):
        run = state.get("run")
        if run is None:
            return executor(x, timestep, model_options, seed)
        return _denoise(run, executor.class_obj, x, timestep, model_options)

    model.add_wrapper_with_key(WrappersMP.OUTER_SAMPLE, KEY, outer)
    model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, KEY, predict)
    return model


class SLScoutEngine:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL",),
            "quality": ("FLOAT", {"default": 0.5, "min": 0.0, "max": 1.0, "step": 0.05,
                                  "tooltip": "Higher runs more steps on the full canvas. Lower is faster."}),
        }, "optional": {
            "scale": ("FLOAT", {"default": 0.5, "min": 0.25, "max": 0.9, "step": 0.05,
                                "tooltip": "Size of the small canvas compared with the image."}),
            "min_side": ("INT", {"default": 512, "min": 128, "max": 2048, "step": 16,
                                 "tooltip": "The small canvas never gets shorter than this many pixels."}),
            "trend": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.05}),
            "plan": ("STRING", {"default": "auto",
                                "tooltip": "auto, or one letter per step: s small, o scout, d detail, f full."}),
        }}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "apply"
    CATEGORY = "SL Multitasker"
    DESCRIPTION = "Runs most steps on a small canvas and corrects them with remembered full-canvas detail."

    def apply(self, model, quality, scale=0.5, min_side=512, trend=0.0, plan="auto"):
        return (attach(model, scale, plan, quality, trend, min_side),)
