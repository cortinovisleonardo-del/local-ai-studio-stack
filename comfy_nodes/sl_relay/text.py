"""Prompt encoding for SDXL-type models that doesn't hold up a small card.

ComfyUI brings the two text encoders to the graphics card layer by layer and
moves part of the image model out of the way for them. With 8 GB that takes
several seconds for every new prompt. `SLQuickText` keeps the encoders' weights
as one block in memory, copies it to the card in one go, uses it once and lets
it go again. The maths and the result stay the same.

Where that isn't possible (other kinds of models, too little free memory, no
NVIDIA card), the prompt is encoded the normal way.
"""

import logging
import time
import weakref

import psutil
import torch
import torch.nn.functional as F

import comfy.lora
import comfy.model_management as mm
from comfy.sdxl_clip import SDXLClipModel

SPARE = 1 << 30     # memory that has to stay free next to the block


class WeightBlock:
    """All weights of a model's text encoders, one after the other in memory."""

    current = None      # only the model in use keeps its block

    def __init__(self, network):
        self.pieces, size = [], 0
        for name, m in network.named_modules():
            if isinstance(m, (torch.nn.Linear, torch.nn.LayerNorm, torch.nn.Embedding)):
                for kind in ("weight", "bias"):
                    p = getattr(m, kind, None)
                    if p is not None:
                        length = p.numel() * p.element_size()
                        self.pieces.append((name, kind, p.dtype, p.shape, size, length))
                        size += -(-length // 64) * 64
        self.size = size
        if psutil.virtual_memory().available < size + SPARE:
            raise MemoryError("not enough free memory")
        self.data = torch.empty(size, dtype=torch.uint8)
        layers = dict(network.named_modules())
        for name, kind, dtype, shape, at, length in self.pieces:
            self.data[at:at + length].view(dtype).view(shape).copy_(getattr(layers[name], kind))
        self.network = weakref.ref(network, self.forget)

    @classmethod
    def forget(cls, network=None):
        if cls.current is not None and (network is None or cls.current.network is network):
            cls.current = None

    @classmethod
    def of(cls, network):
        if cls.current is None or cls.current.network() is not network:
            cls.current = None      # frees the other model's block first
            cls.current = cls(network)
        return cls.current

    def weights(self, device):
        """{layer name: {"weight": ..., "bias": ...}} on the card. Token tables stay in memory, only a few rows are needed."""
        layers = dict(self.network().named_modules())
        block, out = self.data.to(device), {}
        for name, kind, dtype, shape, at, length in self.pieces:
            source = self.data if isinstance(layers[name], torch.nn.Embedding) else block
            out.setdefault(name, {})[kind] = source[at:at + length].view(dtype).view(shape)
        return out


def _direct(m, name, weights, patches):
    """The layer's own maths with these weights and the LoRAs on them."""
    def ready(kind, x):
        w, key = weights.get(kind), f"{name}.{kind}"
        if w is None:
            return None
        if key in patches:
            w = comfy.lora.calculate_weight(patches[key], w.to(x.device, torch.float32, copy=True), key)
        return w.to(x.dtype)

    if isinstance(m, torch.nn.Embedding):
        table = weights["weight"]
        return lambda ids, out_dtype=None: F.embedding(ids.cpu(), table).to(ids.device, out_dtype or table.dtype)
    if isinstance(m, torch.nn.LayerNorm):
        return lambda x: F.layer_norm(x, m.normalized_shape, ready("weight", x), ready("bias", x), m.eps)
    return lambda x: F.linear(x, ready("weight", x), ready("bias", x))


def _why_not(clip):
    """Reason this prompt has to be encoded the normal way, or None."""
    patcher, network = clip.patcher, clip.cond_stage_model
    if type(network) is not SDXLClipModel:
        return "this isn't an SDXL-type model"
    if patcher.load_device.type != "cuda" or not getattr(patcher, "is_dynamic", lambda: False)():
        return "ComfyUI manages memory in another way here"
    if patcher.forced_hooks is not None or patcher.object_patches or patcher.weight_wrapper_patches or patcher.injections:
        return "something else changes the text encoders"
    tables = {f"{n}.weight" for n, m in network.named_modules() if isinstance(m, torch.nn.Embedding)}
    if tables & set(patcher.patches):
        return "a LoRA changes the token table"
    return None


def encode(clip, text):
    t0 = time.perf_counter()
    tokens = clip.tokenize(text)
    network, device = clip.cond_stage_model, clip.patcher.load_device
    layers = dict(network.named_modules())
    weights = WeightBlock.of(network).weights(device)
    try:
        for name, w in weights.items():
            layers[name].forward = _direct(layers[name], name, w, clip.patcher.patches)
        clip.load_model = lambda *args, **kwargs: clip.patcher      # nothing left to load
        out = clip.encode_from_tokens_scheduled(tokens)
    finally:
        clip.__dict__.pop("load_model", None)
        for name in weights:
            layers[name].__dict__.pop("forward", None)
    logging.info("SL Quick Text: prompt encoded in %.1fs.", time.perf_counter() - t0)
    return out


class SLQuickText:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"text": ("STRING", {"multiline": True, "dynamicPrompts": True}), "clip": ("CLIP",)}}

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "encode"
    CATEGORY = "SL Multitasker"
    DESCRIPTION = "Like CLIP Text Encode, but several times faster for SDXL-type models on a card with little memory."

    def encode(self, clip, text):
        if clip is None:
            raise RuntimeError("This model file has no text encoder.")
        reason = _why_not(clip)
        if reason is None:
            try:
                out = encode(clip, text)
                mm.soft_empty_cache()
                return (out,)
            except Exception as e:
                WeightBlock.forget()
                mm.soft_empty_cache()
                reason = str(e).split("\n")[0]
        logging.info("SL Quick Text: encoding the normal way, because %s.", reason)
        return (clip.encode_from_tokens_scheduled(clip.tokenize(text)),)
