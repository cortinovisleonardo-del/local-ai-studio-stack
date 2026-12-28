"""Lets a model that already sits on the graphics card run without per-step bookkeeping.

ComfyUI's dynamic loading looks up, checks and releases every weight again in
every step, so that a model can be larger than the card. For a model that fits,
that work takes longer than drawing a small picture. `Resident` pins the weights
once and gives each layer its weight directly until `release`.

Before each picture ComfyUI also goes through all weights and their LoRAs to set
them up, which takes most of a second. `keep_setup` skips that when the same
model with the same LoRAs is still set up from the last picture.

It only touches layers whose weights are already in place, and does nothing at
all when this ComfyUI manages memory in another way.
"""

import logging
import weakref

import torch
import torch.nn.functional as F

import comfy.model_management as mm
from comfy.patcher_extension import CallbacksMP

PAGE = 32 << 20     # dynamic loading moves weights in pieces of this size


def _direct(m, w, b):
    """The layer's own maths with its weights filled in, or None for kinds we leave alone."""
    if isinstance(m, torch.nn.Linear):
        return lambda x: F.linear(x, w, b)
    if isinstance(m, torch.nn.Conv2d):
        return lambda x: m._conv_forward(x, w, b)
    if isinstance(m, torch.nn.GroupNorm):
        return lambda x: F.group_norm(x, m.num_groups, w, b, m.eps)
    if isinstance(m, torch.nn.LayerNorm):
        return lambda x: F.layer_norm(x, m.normalized_shape, w, b, m.eps)
    return None


class Resident:
    def __init__(self, model):
        """model: ComfyUI's model patcher"""
        self.base, self.network = model.model, model.model.diffusion_model
        self.layers, self.pins, self.pages, self.levels = [], [], set(), {}
        self.quiet = None
        try:
            import comfy_aimdo.model_vbar as vbar
            self.vbar = vbar if comfy_ready() else None
        except Exception:
            self.vbar = None

    def take(self):
        """Pin what is on the card now. Safe to call again once more weights have arrived."""
        if self.vbar is None:
            return
        try:
            for m in self.network.modules():
                self._take(m)
            # Counting free memory logs a warning for every pinned piece, in every step.
            patcher = getattr(self.base, "current_patcher", None)
            if self.pins and patcher is not None and self.quiet is None:
                patcher.get_free_memory = mm.get_free_memory
                self.quiet = patcher
        except Exception:
            logging.warning("SL Relay: can't keep this model in place, so it runs the normal way.", exc_info=True)
            self.release()
            self.vbar = None

    def _take(self, m):
        place, weight = getattr(m, "_v", None), getattr(m, "_v_weight", None)
        if place is None or weight is None or getattr(m, "_v_signature", None) is None or "forward" in m.__dict__:
            return
        if getattr(m, "weight_function", None) or getattr(m, "bias_function", None) or getattr(m, "_combined_linear", None) is not None:
            return
        direct = _direct(m, weight, getattr(m, "_v_bias", None))
        if direct is None:
            return
        signature = self.vbar.vbar_fault(place)     # also pins it
        if signature is None:
            return
        if not self.vbar.vbar_signature_compare(signature, m._v_signature):
            self.vbar.vbar_unpin(place)
            return
        bar, address, size = place
        start = address - bar.base_addr
        pages = {(id(bar), n) for n in range(start // PAGE, (start + size - 1) // PAGE + 1)}
        if pages <= self.pages:
            self.vbar.vbar_unpin(place)     # other layers already hold these pages
        else:
            self.pages |= pages
            self.pins.append(place)
        self.levels.setdefault(bar, bar.get_watermark())
        usual, dtype = m.forward, weight.dtype
        m.forward = lambda x, *args, **kwargs: usual(x, *args, **kwargs) if args or kwargs or x.dtype != dtype else direct(x)
        self.layers.append(m)

    def release(self):
        for m in self.layers:
            m.__dict__.pop("forward", None)
        if self.quiet is not None:
            self.quiet.__dict__.pop("get_free_memory", None)
            self.quiet = None
        if self.pins:
            torch.cuda.synchronize()
            # Requests for memory lower the line above which weights get thrown out, even while
            # they are pinned. Without putting it back, the whole model leaves the card now.
            for bar, level in self.levels.items():
                bar.set_watermark(level * PAGE)
            for place in self.pins:
                self.vbar.vbar_unpin(place)
        self.layers, self.pins, self.pages, self.levels = [], [], set(), {}


def keep_setup(patcher):
    """patcher: ComfyUI's model patcher for this job only, such as a fresh clone"""
    usual, base = getattr(type(patcher), "load", None), patcher.model
    if usual is None or not comfy_ready() or not hasattr(base, "dynamic_pins") or not hasattr(patcher, "_vbar_get"):
        return
    this = weakref.ref(patcher)     # a patcher that refers to itself would stay in memory

    def state(p):
        """Changes whenever ComfyUI took the setup down or made another one. None if it can't be reused."""
        if p.forced_hooks is not None or p.get_all_callbacks(CallbacksMP.ON_LOAD) or not base.model_loaded_weight_memory:
            return None
        return p.patches_uuid, base.current_weight_patches_uuid, id(p._vbar_get()), base.model_loaded_weight_memory, len(p.backup)

    def load(device_to=None, *args, dirty=False, **kwargs):
        p = this()
        try:
            now = state(p)
            if now is not None and not dirty and getattr(base, "_sl_setup", None) == now:
                base.dynamic_pins[p.load_device].update(failed=False, active=True)
                p._vbar_get().prioritize()
                base.device = device_to
                return
        except Exception:
            logging.warning("SL Relay: can't reuse the model's setup.", exc_info=True)
        usual(p, device_to, *args, dirty=dirty, **kwargs)
        base._sl_setup = state(p)

    patcher.load = load


def comfy_ready():
    import comfy.memory_management
    return bool(getattr(comfy.memory_management, "aimdo_enabled", False)) and mm.get_torch_device().type == "cuda"
