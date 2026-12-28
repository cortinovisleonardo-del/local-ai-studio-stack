"""Checks the maths that moves a half-finished picture to the full canvas.

Run: python tests/test_relay_canvas.py  (needs torch)
"""
import importlib.util, os, unittest

import torch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("canvas", os.path.join(ROOT, "comfy_nodes", "sl_relay", "canvas.py"))
relay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(relay)


class CanvasTest(unittest.TestCase):
    def grow(self, packed, channels, size):
        torch.manual_seed(1)
        c = relay.Canvas(*size, 0.5, packed=packed)
        low = torch.randn(1, channels, *c.small)
        clean = c.enlarge(low) * c.gain                      # a picture with only coarse detail
        noise, sigma = torch.randn(1, channels, *size), 0.6
        x = (1 - sigma) * low + sigma * c.shrink(noise)      # the same picture and noise, on the small canvas
        big, start = c.grow_noisy(x, sigma, True, noise)
        want = (1 - start) * clean + start * noise
        self.assertLess((big - want).abs().max().item(), 1e-4)
        self.assertAlmostEqual(c.shrunk_sigma(start, True), sigma, places=6)

    def test_grown_latent_is_picture_plus_matching_noise(self):
        self.grow(False, 16, (128, 96))

    def test_packed_latents(self):
        self.grow(True, 128, (64, 48))

    def test_small_side_is_kept(self):
        c = relay.Canvas(104, 152, 0.5, min_side=64)
        self.assertEqual(min(c.small), 64)
        self.assertEqual(relay.Canvas(64, 64, 0.5, min_side=64).area, 1.0)

    def test_schedules(self):
        flat = lambda n: torch.linspace(1, 0, n + 1)
        first = relay.draft_sigmas(flat(10), 0.62)
        self.assertAlmostEqual(float(first[-1]), 0.62, places=5)
        self.assertTrue((first[1:] < first[:-1]).all())
        last = relay.finish_sigmas(flat, 0.8, 6)
        self.assertEqual(len(last), 7)
        self.assertEqual(float(last[-1]), 0.0)
        self.assertTrue((last[1:] < last[:-1]).all())


if __name__ == "__main__":
    unittest.main()
