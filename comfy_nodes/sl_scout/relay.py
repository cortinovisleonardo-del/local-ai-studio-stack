"""SL Relay sampler: draft on a small canvas, finish on the full one."""

import logging
import time

import torch

import comfy.latent_formats
import comfy.sample
import comfy.samplers
import comfy.utils
import latent_preview
from comfy.patcher_extension import WrappersMP

from .engine import Canvas, GuidanceMemory, grow_noisy, grown_sigma, shrunk_sigma
from .nodes import _flow_kind


def _is_packed(model):
    fmt = model.get_model_object("latent_format")
    return isinstance(fmt, comfy.latent_formats.Flux2) and fmt.latent_channels == 128


def draft_sigmas(sigmas, stop):
    """The part of a schedule above `stop`, ending exactly there."""
    kept = [float(s) for s in sigmas if float(s) > stop * 1.02]
    return torch.tensor((kept or [float(sigmas[0])]) + [stop])


def finish_sigmas(schedule, start, steps):
    """`steps` steps from `start` to zero, spaced the way `schedule` spaces them."""
    for total in range(steps, steps * 40 + 2):
        tail = [float(s) for s in schedule(total) if 0 < float(s) < start * 0.98]
        if len(tail) >= steps - 1:
            break
    return torch.tensor([start] + (tail[-(steps - 1):] if steps > 1 else []) + [0.0])


def _guided_draft(model, memory, gain, flow):
    """The normal CFG draft, while the memory watches how the push changes."""
    model = model.clone()

    def predict(executor, x, timestep, model_options={}, seed=None):
        g = executor.class_obj
        pos, neg = g.conds.get("positive"), g.conds.get("negative")
        if abs(g.cfg - 1.0) < 1e-6:
            return executor(x, timestep, model_options, seed)
        c, u = comfy.samplers.calc_cond_batch(g.inner_model, [pos, neg], x, timestep, model_options)
        memory.store(c - u, grown_sigma(float(timestep[0]), gain, flow), 1.0 / gain)
        return u + g.cfg * (c - u)

    model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, "sl_push", predict)
    return model


def _guided_finish(model, memory, every, learned):
    """CFG that runs the negative prompt only every `every` steps."""
    model = model.clone()
    count = [0]
    if not learned:
        memory.rate = None

    def predict(executor, x, timestep, model_options={}, seed=None):
        g = executor.class_obj
        sigma = float(timestep[0])
        pos, neg = g.conds.get("positive"), g.conds.get("negative")
        due = count[0] % every == 0
        count[0] += 1
        if due:
            c, u = comfy.samplers.calc_cond_batch(g.inner_model, [pos, neg], x, timestep, model_options)
            push = c - u
            memory.store(push, sigma)
            if not learned:
                memory.rate = None
        else:
            c = comfy.samplers.calc_cond_batch(g.inner_model, [pos], x, timestep, model_options)[0]
            if not learned:
                return c
            push = memory.recall(sigma, c.dtype)
        return c + (g.cfg - 1.0) * push

    model.add_wrapper_with_key(WrappersMP.PREDICT_NOISE, "sl_carry", predict)
    return model


class SLRelaySampler:
    @classmethod
    def INPUT_TYPES(cls):
        f = lambda d, lo, hi, step: ("FLOAT", {"default": d, "min": lo, "max": hi, "step": step})
        return {"required": {
            "model": ("MODEL",), "positive": ("CONDITIONING",), "negative": ("CONDITIONING",), "latent_image": ("LATENT",),
            "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff}),
            "steps": ("INT", {"default": 20, "min": 1, "max": 200}),
            "cfg": f(4.0, 0.0, 30.0, 0.1),
            "sampler_name": (comfy.samplers.KSampler.SAMPLERS,), "scheduler": (comfy.samplers.KSampler.SCHEDULERS,),
            "switch": f(0.75, 0.2, 0.98, 0.01),
            "finish_steps": ("INT", {"default": 5, "min": 1, "max": 100}),
            "finish_cfg": f(1.0, 0.0, 30.0, 0.1),
        }, "optional": {
            "finish_model": ("MODEL",),
            "guide_every": ("INT", {"default": 3, "min": 1, "max": 50}),
            "learned": ("BOOLEAN", {"default": True}),
            "scale": f(0.5, 0.25, 1.0, 0.05),
            "min_side": ("INT", {"default": 512, "min": 128, "max": 2048, "step": 16}),
        }}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "sample"
    CATEGORY = "SL Multitasker"

    def sample(self, model, positive, negative, latent_image, seed, steps, cfg, sampler_name, scheduler, switch,
               finish_steps, finish_cfg, finish_model=None, guide_every=3, learned=True, scale=0.5, min_side=512):
        finish_model = finish_model or model
        latent = comfy.sample.fix_empty_latent_channels(model, latent_image["samples"], latent_image.get("downscale_ratio_spacial"),
                                                        latent_image.get("downscale_ratio_temporal"))
        ms = model.get_model_object("model_sampling")
        flow = _flow_kind(ms)
        ratio = model.get_model_object("latent_format").spacial_downscale_ratio
        canvas = Canvas(latent.shape[-2], latent.shape[-1], scale, min_side=min_side / ratio,
                        packed=_is_packed(model))
        sampler = comfy.samplers.sampler_object(sampler_name)
        quiet = not comfy.utils.PROGRESS_BAR_ENABLED
        t0 = time.perf_counter()

        big = switch if flow else switch / (1 - switch)
        small = latent.new_zeros(latent.shape[:-2] + canvas.small)
        sig = draft_sigmas(comfy.samplers.calculate_sigmas(ms, scheduler, steps), shrunk_sigma(big, canvas.gain, flow))
        memory = GuidanceMemory(canvas.packed)
        drafter = _guided_draft(model, memory, canvas.gain, flow)
        out = comfy.sample.sample_custom(drafter, comfy.sample.prepare_noise(small, seed), cfg, sampler, sig, positive, negative, small,
                                         callback=latent_preview.prepare_callback(model, len(sig) - 1), disable_pbar=quiet, seed=seed)
        t1 = time.perf_counter()

        inner = model.model
        end = float(sig[-1])
        x = inner.process_latent_in(out.float()) * ((1.0 - end) if flow else 1.0)
        x, start = grow_noisy(x, end, canvas, flow, comfy.sample.prepare_noise(latent, seed + 1))
        clean = inner.process_latent_out(x / (1.0 - start) if flow else x)
        memory.forget_push()

        fms = finish_model.get_model_object("model_sampling")
        fsig = finish_sigmas(lambda n: comfy.samplers.calculate_sigmas(fms, scheduler, n), start, finish_steps)
        run_cfg = finish_cfg
        if abs(finish_cfg - 1.0) > 1e-6 and guide_every != 1:
            rate = memory.rate
            finish_model = _guided_finish(finish_model, memory, guide_every, learned)
            if rate is not None:
                logging.info("SL Relay: fade rates from the draft %s", [round(v, 2) for v in rate.tolist()])
        out = comfy.sample.sample_custom(finish_model, torch.zeros_like(clean), run_cfg, sampler, fsig, positive, negative, clean,
                                         callback=latent_preview.prepare_callback(finish_model, finish_steps), disable_pbar=quiet, seed=seed)
        if memory.rate is not None:
            logging.info("SL Relay: fade rates at the end %s", [round(v, 2) for v in memory.rate.tolist()])
        logging.info("SL Relay: draft %d steps at %sx%s in %.1fs, finish %d steps at %sx%s in %.1fs, sigmas %s | %s",
                     len(sig) - 1, *canvas.small, t1 - t0, finish_steps, *canvas.big, time.perf_counter() - t1,
                     [round(float(s), 3) for s in sig], [round(float(s), 3) for s in fsig])
        res = {k: v for k, v in latent_image.items() if not k.startswith("downscale_ratio")}
        res["samples"] = out
        return (res,)
