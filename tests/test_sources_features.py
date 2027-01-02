"""Unit tests for multi-booru tag lookup, Civitai auth fallback, cross-site deep filtering, and safe ZIP model fetching.

Run: python3 tests/test_sources_features.py
"""
import io
import os
import sys
import tempfile
import unittest
import zipfile
from unittest import mock
from urllib.error import HTTPError

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_unsaved_outputs import load_studio


class SourcesFeaturesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.studio = load_studio("--base", self.tmp.name)

    def test_explain_prompt_tag_multi_booru(self):
        dan = {
            "found": True,
            "source": "Danbooru",
            "cat": 5,
            "count": 120000,
            "summary": "Official artwork produced for the source series.",
            "wikiUrl": "https://danbooru.donmai.us/wiki_pages/official_art",
        }
        gel = {"found": True, "source": "Gelbooru", "cat": 5, "count": 95000}
        e6 = {"found": False, "source": "e621"}
        with mock.patch.object(self.studio, "_lookup_danbooru_tag", return_value=dan), \
             mock.patch.object(self.studio, "_lookup_gelbooru_tag", return_value=gel), \
             mock.patch.object(self.studio, "_lookup_e621_tag", return_value=e6), \
             mock.patch.object(self.studio, "_load_combined_tag_index", return_value=([], {}, 0)):
            res = self.studio.explain_prompt_tag("(official art:1.2)")
        self.assertTrue(res["ok"])
        self.assertEqual(res["tag"], "official_art")
        self.assertEqual(res["source"], "Danbooru")
        self.assertIn("Gelbooru", res["sourcesFound"])
        self.assertIn("Official artwork", res["summary"])

        # When no booru returns a wiki entry, summary must stay empty (never fabricated)
        with mock.patch.object(self.studio, "_lookup_danbooru_tag", return_value={"found": False, "source": "Danbooru"}), \
             mock.patch.object(self.studio, "_lookup_gelbooru_tag", return_value={"found": False, "source": "Gelbooru"}), \
             mock.patch.object(self.studio, "_lookup_e621_tag", return_value={"found": False, "source": "e621"}), \
             mock.patch.object(self.studio, "_lookup_other_booru_tag", return_value={"found": False}), \
             mock.patch.object(self.studio, "_load_combined_tag_index", return_value=([], {}, 0)):
            res_miss = self.studio.explain_prompt_tag("zz_unknown_custom_tag_99")
        self.assertTrue(res_miss["ok"])
        self.assertEqual(res_miss["summary"], "")
        self.assertFalse(res_miss["found"])

    def test_normalize_api_token_and_civitai_fallback_on_401(self):
        self.assertEqual(self.studio._normalize_api_token('  "Bearer abc_123456" '), "abc_123456")
        self.assertEqual(self.studio._normalize_api_token("tok\r\ninjection"), "")

        calls = []

        def fake_get_json(url, timeout=12, send_auth=False, auth_headers=None):
            calls.append((url, dict(auth_headers or {})))
            # Reject authorized attempts (simulating revoked token on .red/.com)
            if auth_headers or "token=" in url:
                raise HTTPError(url, 401, "Unauthorized", {}, io.BytesIO(b"{}"))
            return {"items": [{"id": 1}]}, {}

        with mock.patch.object(self.studio, "_get_provider_tokens", return_value=["stale_key_9999"]), \
             mock.patch.object(self.studio, "_ext_get_json", side_effect=fake_get_json):
            data, dom = self.studio._civitai_fetch("/api/v1/models?limit=1")
        self.assertEqual(data["items"][0]["id"], 1)
        self.assertIn(dom, ("civitai.red", "civitai.com"))
        self.assertGreaterEqual(len(calls), 3)

    def test_cross_site_deep_filtering_and_balanced_sort(self):
        q = self.studio._build_cross_site_query("portrait", mtype="LORA", base_m="Flux.1 D", custom_tag="anime")
        self.assertIn("portrait", q)
        self.assertIn("flux", q.lower())
        self.assertIn("lora", q.lower())
        self.assertIn("anime", q.lower())

        flt = {
            "type": "LORA",
            "baseModel": "Illustrious",
            "username": "alice",
            "nsfw": False,
            "allowCommercialUse": "RentCivit",
        }
        good = {
            "source": "hf",
            "id": "alice/illustrious-anime-lora",
            "title": "Illustrious Anime LoRA",
            "author": "alice",
            "subfolder": "loras",
            "tags": ["illustrious", "lora", "license:apache-2.0"],
            "nsfw": False,
            "likes": 50,
            "downloads": 900,
        }
        nsfw_bad = dict(good, nsfw=True)
        nc_bad = dict(good, tags=["illustrious", "lora", "cc-by-nc"])
        wrong_user = dict(good, author="bob", id="bob/illustrious-anime-lora")

        self.assertTrue(self.studio._matches_global_filters(good, flt))
        self.assertFalse(self.studio._matches_global_filters(nsfw_bad, flt))
        self.assertFalse(self.studio._matches_global_filters(nc_bad, flt))
        self.assertFalse(self.studio._matches_global_filters(wrong_user, flt))

        buckets = {
            "civitai": [{"id": "c1", "likes": 10}, {"id": "c2", "likes": 5}],
            "hf": [{"id": "h1", "likes": 80}],
        }
        balanced = self.studio._sort_global_results(buckets, ["civitai", "hf"], "Balanced")
        self.assertEqual([x["id"] for x in balanced], ["c1", "h1", "c2"])
        by_likes = self.studio._sort_global_results(buckets, ["civitai", "hf"], "Most Liked")
        self.assertEqual([x["id"] for x in by_likes], ["h1", "c1", "c2"])

    def test_civitai_zip_optional_file_and_safe_extraction(self):
        version = {
            "id": 555,
            "name": "v2 - Paired",
            "baseModel": "Other",
            "files": [
                {
                    "name": "Eyeful_v2-Paired.zip",
                    "type": "Archive",
                    "sizeKB": 20840,
                    "downloadUrl": "https://civitai.com/api/download/models/555?type=Archive&format=Other",
                }
            ],
        }
        norm = self.studio._normalize_civitai_version(
            version, model_type="Detection", include_files=True, model_title="Eyeful Eye Detection"
        )
        self.assertEqual(len(norm["files"]), 1)
        self.assertEqual(norm["files"][0]["name"], "Eyeful_v2-Paired.zip")
        self.assertEqual(norm["files"][0]["subfolder"], "ultralytics")
        self.assertIn("type=Archive", norm["files"][0]["url"])

        # Create a test ZIP with a wrapper directory, a valid weight, a blocked .py, and a Zip-Slip ../ entry
        zip_path = os.path.join(self.tmp.name, "Eyeful_v2-Paired.zip")
        with zipfile.ZipFile(zip_path, "w") as zf:
            zf.writestr("Eyeful_v2-Paired/Eyeful_v2-Paired.pt", b"WEIGHTS_OK")
            zf.writestr("Eyeful_v2-Paired/helper.yaml", b"nc: 2")
            zf.writestr("Eyeful_v2-Paired/malicious.py", b"print('evil')")
            zf.writestr("../../escape.safetensors", b"ESCAPE")
            zf.writestr("__MACOSX/._Eyeful_v2-Paired.pt", b"JUNK")

        out_dir = os.path.join(self.tmp.name, "ultralytics")
        extracted = self.studio._extract_safe_model_zip(zip_path, out_dir, sf="ultralytics")
        rel_extracted = sorted(os.path.relpath(p, out_dir).replace("\\", "/") for p in extracted)
        self.assertEqual(rel_extracted, ["Eyeful_v2-Paired.pt", "helper.yaml"])
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "escape.safetensors")))
        self.assertFalse(os.path.exists(os.path.join(out_dir, "malicious.py")))

        # Archive with only blocked files returns empty list
        bad_zip = os.path.join(self.tmp.name, "bad.zip")
        with zipfile.ZipFile(bad_zip, "w") as zf:
            zf.writestr("payload.exe", b"MZ")
        self.assertEqual(self.studio._extract_safe_model_zip(bad_zip, out_dir, sf="checkpoints"), [])


if __name__ == "__main__":
    unittest.main()
