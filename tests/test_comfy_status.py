"""Checks that looking for ComfyUI on the PC, which takes seconds, doesn't hold up the page.

Run: python tests/test_comfy_status.py
"""
import threading, time, unittest

from test_unsaved_outputs import load_studio


class ComfyDiscovery(unittest.TestCase):
    def setUp(self):
        self.studio = load_studio()
        self.scans, self.go_on = 0, threading.Event()
        self.go_on.set()

        def slow_scan():
            self.scans += 1
            self.go_on.wait(10)
            return []
        self.studio._candidate_comfy_dirs = slow_scan
        self.studio.discover_comfyui()

    def wait_for_scan(self):
        end = time.monotonic() + 10
        while self.studio.comfy_state["rescanning"] and time.monotonic() < end:
            time.sleep(0.01)

    def test_old_result_is_returned_while_a_new_scan_runs(self):
        self.studio.comfy_state["last_scan_at"] -= 60
        self.go_on.clear()
        started = time.monotonic()
        for _ in range(3):
            self.assertIn("installs", self.studio.discover_comfyui())
        self.assertLess(time.monotonic() - started, 5)
        self.go_on.set()
        self.wait_for_scan()
        self.assertEqual(self.scans, 2)

    def test_a_change_makes_the_next_call_scan(self):
        self.studio.comfy_state["last_scan_at"] = 0.0
        self.studio.discover_comfyui()
        self.assertEqual(self.scans, 2)

    def test_a_change_during_a_scan_is_not_lost(self):
        self.studio.comfy_state["last_scan_at"] -= 60
        self.go_on.clear()
        self.studio.discover_comfyui()
        while self.scans < 2:
            time.sleep(0.01)
        self.studio.comfy_state["last_scan_at"] = 0.0
        self.go_on.set()
        self.wait_for_scan()
        self.studio.discover_comfyui()
        self.assertEqual(self.scans, 3)


if __name__ == "__main__":
    unittest.main()
