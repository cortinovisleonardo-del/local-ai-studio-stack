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

    def __init__(self, height, width, scale, multiple=2, min_side=0):
        scale = max(scale, min(1.0, min_side / max(1, min(height, width))))
        self.big = (height, width)
        self.small = tuple(min(n, max(multiple, round(n * scale / multiple) * multiple)) for n in (height, width))
        self.gain = math.sqrt((height * width) / (self.small[0] * self.small[1]))

    @property
    def area(self):
        return 1.0 / (self.gain * self.gain)

    def _mats(self, x):
        return (_shrink_matrix(self.small[0], self.big[0], x.device),
                _shrink_matrix(self.small[1], self.big[1], x.device))

    def enlarge(self, y):
        a, b = self._mats(y)
        return ((a.T @ y.float() @ b) * self.gain).to(y.dtype)

    def shrink_clean(self, x):
        a, b = self._mats(x)
        return ((a @ x.float() @ b.T) / self.gain).to(x.dtype)

    def shrink_noisy(self, x, sigma, flow):
        """Shrink a noisy latent. Shrinking averages noise away, so the small
        canvas sits at a lower noise level; returns (small latent, its sigma)."""
        a, b = self._mats(x)
        y = a @ x.float() @ b.T                      # signal * gain, noise unchanged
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
    a, b = canvas._mats(x)
    r = canvas.gain
    big_sigma = grown_sigma(sigma, r, flow)
    norm = (1.0 - big_sigma) * r + big_sigma if flow else r
    noise = noise.to(x).float()
    low = a.T @ (a @ noise @ b.T) @ b
    return ((a.T @ (x.float() * norm) @ b) + big_sigma * (noise - low)).to(x.dtype), big_sigma


def grown_sigma(sigma, gain, flow):
    return gain * sigma / (1.0 + (gain - 1.0) * sigma) if flow else gain * sigma


def shrunk_sigma(sigma, gain, flow):
    return sigma / ((1.0 - sigma) * gain + sigma) if flow else sigma / gain
