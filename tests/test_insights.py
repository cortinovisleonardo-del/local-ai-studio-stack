"""Unit tests for model insights helpers (benchmarks & approval ratio)."""
import os, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(__file__))
from test_unsaved_outputs import load_studio


class InsightsHelpersTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.studio = load_studio("--base", self.tmp.name)

    def test_safe_approval_pct(self):
        self.assertIsNone(self.studio._safe_approval_pct(0, 0))
        self.assertEqual(self.studio._safe_approval_pct(90, 10), 90.0)
        self.assertEqual(self.studio._safe_approval_pct(1, 2), 33.3)

    def test_extract_hf_benchmarks_model_index(self):
        card = {
            "model-index": [
                {
                    "name": "ExampleVideo",
                    "results": [
                        {
                            "dataset": {"name": "VBench"},
                            "metrics": [
                                {"name": "Total Score", "value": 84.2},
                                {"type": "motion_smoothness", "value": 98.1},
                            ],
                        }
                    ],
                }
            ]
        }
        out = self.studio._extract_hf_benchmarks(card, "")
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["metric"], "Total Score")
        self.assertEqual(out[0]["value"], "84.2")
        self.assertEqual(out[0]["dataset"], "VBench")
        self.assertEqual(out[0]["source"], "model-index")

    def test_extract_hf_benchmarks_readme_table(self):
        readme = "\n".join([
            "# Model Card",
            "| Variant | VBench Score | VRAM | Steps |",
            "| --- | :---: | :---: | :---: |",
            "| **Base 14B** | 83.4 | 16 GB | 30 |",
            "| Fast 4-step | 81.9 | 8 GB | 4 |",
        ])
        out = self.studio._extract_hf_benchmarks({}, readme)
        self.assertTrue(any(r["metric"] == "VBench Score" and r["value"] == "83.4" and r["source"] == "README table" for r in out))
        self.assertTrue(any(r["metric"] == "VRAM" and r["value"] == "8 GB" for r in out))


if __name__ == "__main__":
    unittest.main()
