"""Moving a half-finished latent from a small canvas to the full one.

Only needs torch, so it can be tested without ComfyUI.
"""

import math

import torch

_MATRICES = {}


def _dct(n):
    k = torch.arange(n, dtype=torch.float64)[:, None]
    i = torch.arange(n, dtype=torch.float64)[None, :]
    m = torch.cos(math.pi * (2 * i + 1) * k / (2 * n)) * math.sqrt(2.0 / n)
    m[0] /= math.sqrt(2.0)
    return m


def _shrink_matrix(small, big, device):
    """Orthonormal map that keeps the `small` lowest DCT frequencies of `big` samples."""
    key = (small, big, str(device))
    m = _MATRICES.get(key)
    if m is None:
        if len(_MATRICES) > 32:
            _MATRICES.clear()
        m = _MATRICES[key] = (_dct(small).T @ _dct(big)[:small]).to(device, torch.float32)
    return m


class Canvas:
    """The full canvas and its small copy.

    `packed` is for FLUX.2-style latents (also MOSS Image), which store each 2x2
    block as four times the channels. They are spread out before resizing, or
    every edge comes out doubled.
    """

    def __init__(self, height, width, scale, min_side=0, packed=False):
        scale = max(scale, min(1.0, min_side / max(1, min(height, width))))
        self.big = (height, width)
        self.small = tuple(min(n, max(2, round(n * scale / 2) * 2)) for n in (height, width))
        self.packed = packed
        self.gain = math.sqrt((height * width) / (self.small[0] * self.small[1]))

    @property
    def area(self):
        return 1.0 / (self.gain * self.gain)

    def _resize(self, x, up):
        x = x.float()
        k = 2 if self.packed else 1
        if self.packed:
            x = torch.nn.functional.pixel_shuffle(x, 2)
        a, b = (_shrink_matrix(s * k, n * k, x.device) for s, n in zip(self.small, self.big))
        x = a.T @ x @ b if up else a @ x @ b.T
        return torch.nn.functional.pixel_unshuffle(x, 2) if self.packed else x

    def shrink(self, x):
        return self._resize(x, up=False)

    def enlarge(self, x):
        return self._resize(x, up=True)

    def grown_sigma(self, sigma, flow):
        """Noise level on the full canvas that matches `sigma` on the small one."""
        return self.gain * sigma / (1.0 + (self.gain - 1.0) * sigma) if flow else self.gain * sigma

    def shrunk_sigma(self, sigma, flow):
        return sigma / ((1.0 - sigma) * self.gain + sigma) if flow else sigma / self.gain

    def grow_noisy(self, x, sigma, flow, noise):
        """The picture so far fills the low frequencies, and fresh noise at the
        matching level fills the rest. Returns (full-size latent, its sigma)."""
        big = self.grown_sigma(sigma, flow)
        norm = (1.0 - big) * self.gain + big if flow else self.gain
        noise = noise.to(x).float()
        fine = noise - self.enlarge(self.shrink(noise))
        return (self.enlarge(x.float() * norm) + big * fine).to(x.dtype), big


def _interp(x, xs, ys):
    k = torch.searchsorted(xs, x).clamp(1, len(xs) - 1)
    w = ((x - xs[k - 1]) / (xs[k] - xs[k - 1])).clamp(0, 1)
    return ys[k - 1] + w * (ys[k] - ys[k - 1])


def _rising(dense):
    """The schedule as (noise level, step number), lowest noise first."""
    level = dense.double().flip(0)
    index = torch.arange(len(dense), dtype=torch.float64).flip(0)
    keep = torch.ones_like(level, dtype=torch.bool)
    keep[1:] = level[1:] > level[:-1]
    return level[keep], index[keep]


def schedule_share(dense, start, stop):
    """How much of the way from the top of the schedule to `stop` lies after `start`."""
    level, index = _rising(dense)
    a, b = _interp(torch.tensor([start, stop], dtype=torch.float64), level, index)
    return float((b - a) / b)


def cut_schedule(dense, start, stop, steps):
    """`steps` steps from `start` to `stop`, spaced the way the finely sampled
    schedule `dense` spaces them.

    Cutting a coarse schedule instead would leave one tiny step next to a normal
    one, and multistep samplers then overshoot and burn the picture."""
    level, index = _rising(dense)
    ends = _interp(torch.tensor([start, stop], dtype=torch.float64), level, index)
    at = torch.linspace(float(ends[0]), float(ends[1]), steps + 1, dtype=torch.float64)
    out = _interp(at, index.flip(0), level.flip(0)).float()
    out[0], out[-1] = start, stop
    return out
