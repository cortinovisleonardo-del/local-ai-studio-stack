"""SL Scout: a two-canvas denoiser for ComfyUI.

Most of the time spent on an image goes into running the model on every pixel
at every step. Scout runs the same model on a small copy of the canvas (the
"scout" pass) at every step, and on the full canvas only at a few steps. The
difference between the two, the detail residual, is remembered:

    residual  = full(x) - enlarge(small(x))            when a full pass runs
    denoised  = enlarge(small(x)) + residual           on every other step

The small pass is a real measurement of how the image moved since the last
full pass, so the engine corrects the old result instead of just reusing it.
Before the first full pass the residual is zero. The sampler then leaves the
fine frequencies as untouched noise, so the image grows from coarse to fine
without a resize step.

Classifier-free guidance uses the same trick: the full canvas only needs the
positive prompt, and the push away from the negative prompt comes from the
small canvas plus its own remembered residual.

Scout only replaces the denoiser, so it works with any sampler and scheduler.
"""

import logging
import math

import torch

# What a step runs. Cost is in full-canvas model calls, with CFG on.
SMALL = "small"      # small canvas only, no detail known yet
SCOUT = "scout"      # small canvas + remembered residual
DETAIL = "detail"    # full canvas for the positive prompt, guidance from the small canvas
FULL = "full"        # full canvas for both prompts, refreshes every residual

_BASIS = {}


def unpack(x):
    """FLUX.2-style latents (also MOSS Image) store each 2x2 block of pixels as
    four times the channels. Spread them out, or resizing doubles the edges."""
    return torch.nn.functional.pixel_shuffle(x, 2)


def repack(x):
    return torch.nn.functional.pixel_unshuffle(x, 2)


def _dct(n, device):
    k = torch.arange(n, device=device, dtype=torch.float64)[:, None]
    i = torch.arange(n, device=device, dtype=torch.float64)[None, :]
    m = torch.cos(math.pi * (2 * i + 1) * k / (2 * n)) * math.sqrt(2.0 / n)
    m[0] /= math.sqrt(2.0)
    return m


def _shrink_matrix(small, big, device):
    """Orthonormal map that keeps the `small` lowest DCT frequencies of `big` samples."""
    key = (small, big, str(device))
    m = _BASIS.get(key)
    if m is None:
        if len(_BASIS) > 32:
            _BASIS.clear()
        m = (_dct(small, device).T @ _dct(big, device)[:small]).to(torch.float32)
        _BASIS[key] = m
    return m


class Canvas:
    """Moves latents between the full canvas and the small one."""

    def __init__(self, height, width, scale, multiple=2, min_side=0, packed=False):
        scale = max(scale, min(1.0, min_side / max(1, min(height, width))))
        self.big = (height, width)
        self.small = tuple(min(n, max(multiple, round(n * scale / multiple) * multiple)) for n in (height, width))
        self.packed = packed
        self.gain = math.sqrt((height * width) / (self.small[0] * self.small[1]))

    @property
    def area(self):
        return 1.0 / (self.gain * self.gain)

    def _down(self, x):
        k = 2 if self.packed else 1
        a = _shrink_matrix(self.small[0] * k, self.big[0] * k, x.device)
        b = _shrink_matrix(self.small[1] * k, self.big[1] * k, x.device)
        x = unpack(x.float()) if self.packed else x.float()
        x = a @ x @ b.T
        return repack(x) if self.packed else x

    def _up(self, y):
        k = 2 if self.packed else 1
        a = _shrink_matrix(self.small[0] * k, self.big[0] * k, y.device)
        b = _shrink_matrix(self.small[1] * k, self.big[1] * k, y.device)
        y = unpack(y.float()) if self.packed else y.float()
        y = a.T @ y @ b
        return repack(y) if self.packed else y

    def enlarge(self, y):
        return (self._up(y) * self.gain).to(y.dtype)

    def shrink_clean(self, x):
        return (self._down(x) / self.gain).to(x.dtype)

    def shrink_noisy(self, x, sigma, flow):
        """Shrink a noisy latent. Shrinking averages noise away, so the small
        canvas sits at a lower noise level; returns (small latent, its sigma)."""
        y = self._down(x)                            # signal * gain, noise unchanged
        norm = (1.0 - sigma) * self.gain + sigma if flow else self.gain
        return (y / norm).to(x.dtype), sigma / norm


class Residual:
    """A remembered correction, extended along its last measured trend."""

    def __init__(self, trend=0.0):
        self.trend = trend
        self.points = []

    def add(self, t, value):
        self.points = (self.points + [(t, value)])[-2:]

    def at(self, t):
        if not self.points:
            return None
        t1, v1 = self.points[-1]
        if self.trend <= 0 or len(self.points) < 2:
            return v1
        t0, v0 = self.points[0]
        k = (t - t1) / (t1 - t0) if abs(t1 - t0) > 1e-6 else 0.0
        return v1 + (v1 - v0) * (self.trend * min(max(k, 0.0), 1.5))


def grow_noisy(x, sigma, canvas, flow, noise):
    """Move a half-finished latent from the small canvas to the full one.

    The picture so far fills the low frequencies and fresh noise at the matching
    level fills the rest. Returns (full-size latent, its sigma)."""
    r = canvas.gain
    big_sigma = grown_sigma(sigma, r, flow)
    norm = (1.0 - big_sigma) * r + big_sigma if flow else r
    noise = noise.to(x).float()
    low = canvas._up(canvas._down(noise))
    return (canvas._up(x.float() * norm) + big_sigma * (noise - low)).to(x.dtype), big_sigma


def grown_sigma(sigma, gain, flow):
    return gain * sigma / (1.0 + (gain - 1.0) * sigma) if flow else gain * sigma


def shrunk_sigma(sigma, gain, flow):
    return sigma / ((1.0 - sigma) * gain + sigma) if flow else sigma / gain


class GuidanceMemory:
    """Remembers the push away from the negative prompt between refreshes.

    An old push is still right for big shapes long after it is wrong for fine
    detail, and reusing it whole burns edges and colours. So each frequency band
    fades at its own rate. The rates are measured, not guessed: the draft runs
    the negative prompt at every step, which shows how fast each band goes out of
    date, and every refresh on the full canvas corrects them.
    """

    BANDS = 12

    def __init__(self, packed=False):
        self.packed = packed
        self.rate = None        # fade per unit of noise level, one per band
        self.coef = None        # last push, as DCT coefficients
        self.sigma = None

    def _dct(self, x):
        x = unpack(x.float()) if self.packed else x.float()
        return _dct_matrix(x.shape[-2], x.device) @ x @ _dct_matrix(x.shape[-1], x.device).T

    def _undct(self, c, dtype):
        x = _dct_matrix(c.shape[-2], c.device).T @ c @ _dct_matrix(c.shape[-1], c.device)
        return (repack(x) if self.packed else x).to(dtype)

    def _bands(self, c, scale):
        """Band number of every coefficient. `scale` is this canvas over the full one."""
        h, w = c.shape[-2:]
        fy = torch.arange(h, device=c.device)[:, None] / h * scale
        fx = torch.arange(w, device=c.device)[None, :] / w * scale
        f = torch.sqrt(fy * fy + fx * fx) / math.sqrt(2.0)
        return (f * self.BANDS).long().clamp(max=self.BANDS - 1)

    def store(self, push, sigma, scale=1.0):
        """Keep a fresh push and learn from how far the last one had drifted."""
        coef = self._dct(push)
        if self.coef is not None and self.coef.shape == coef.shape and self.sigma - sigma > 1e-4:
            idx = self._bands(coef, scale).flatten()
            total = lambda v: torch.zeros(self.BANDS, device=coef.device).index_add_(0, idx, v.sum(dim=tuple(range(v.ndim - 2))).flatten())
            power = total(self.coef * self.coef)
            keep = total(self.coef * coef) / power.clamp(min=1e-12)
            rate = -torch.log(keep.clamp(0.02, 1.0)) / (self.sigma - sigma)
            seen = torch.bincount(idx, minlength=self.BANDS) > 0
            if not seen.all():      # bands the small canvas can't show act like its finest one
                rate[~seen] = rate[seen][-1]
            self.rate = rate if self.rate is None else 0.5 * self.rate + 0.5 * rate
        self.coef, self.sigma = coef, sigma

    def forget_push(self):
        self.coef = self.sigma = None

    def recall(self, sigma, dtype):
        coef = self.coef
        if self.rate is not None:
            keep = torch.exp(-self.rate * max(0.0, self.sigma - sigma))
            coef = coef * keep[self._bands(coef, 1.0)]
        return self._undct(coef, dtype)


_FULL = {}


def _dct_matrix(n, device):
    m = _FULL.get((n, str(device)))
    if m is None:
        if len(_FULL) > 16:
            _FULL.clear()
        m = _FULL[(n, str(device))] = _dct(n, device).to(torch.float32)
    return m
