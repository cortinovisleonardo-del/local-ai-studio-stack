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

    def test_steps_follow_the_schedule(self):
        dense = torch.linspace(1, 0, 1001) ** 2
        s = relay.cut_schedule(dense, 0.81, 0.0, 6)
        want = torch.linspace(0.9, 0, 7) ** 2
        self.assertLess((s - want).abs().max().item(), 1e-3)
        self.assertEqual(float(relay.cut_schedule(dense, 1.0, 0.3, 5)[-1]), torch.tensor(0.3).item())

    def test_share_of_the_schedule(self):
        dense = torch.linspace(1, 0, 1001)
        self.assertAlmostEqual(relay.schedule_share(dense, 1.0, 0.6), 1.0, places=5)
        self.assertAlmostEqual(relay.schedule_share(dense, 0.8, 0.6), 0.5, places=5)


if __name__ == "__main__":
    unittest.main()
