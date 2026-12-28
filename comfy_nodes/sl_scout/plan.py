"""Decides which steps run on the full canvas."""

from .engine import SMALL, SCOUT, DETAIL, FULL

LETTERS = {"s": SMALL, "o": SCOUT, "d": DETAIL, "f": FULL}


def build_plan(sigmas, plan="auto", quality=0.5, flow=True, gain=2.0):
    n = len(sigmas)
    if plan != "auto":
        letters = [LETTERS[c] for c in plan.lower() if c in LETTERS]
        return (letters + [letters[-1] if letters else FULL] * n)[:n]
    # noise share of each step, 1 = pure noise
    noise = [s if flow else s / (1 + s) for s in sigmas]
    start = 0.85 - 0.3 * (1 - quality)
    gap = 2 if quality >= 0.5 else 3
    out, since, seen = [], 0, 0
    for i, t in enumerate(noise):
        if t > start and i < n - 1:
            out.append(SMALL)
            continue
        if not seen or since >= gap or i == n - 1:
            out.append(FULL if seen % 2 == 0 and i < n - 1 else DETAIL)
            seen, since = seen + 1, 1
        else:
            out.append(SCOUT)
            since += 1
    return out
