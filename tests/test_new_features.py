import base64
import io
import os
import struct
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

TESTS_DIR = Path(__file__).resolve().parent
ROOT = TESTS_DIR.parent
for p in (str(ROOT), str(TESTS_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import documents  # noqa: E402
import voice_chat  # noqa: E402
from test_unsaved_outputs import load_studio  # noqa: E402

studio = load_studio()


def _make_wav(seconds: float = 0.25, rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = int(seconds * rate)
        w.writeframes(b"\x00\x00" * frames)
    return buf.getvalue()


class NewFeaturesTests(unittest.TestCase):
    def test_voice_clone_validation_save_list_delete(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_folder, old_profiles = voice_chat.folder, voice_chat.profiles_dir
            try:
                voice_chat.configure(tmp)
                wav_b64 = base64.b64encode(_make_wav(0.3)).decode("ascii")
                meta = voice_chat.save_clone("Warm Narrator", wav_b64)
                self.assertEqual(meta["id"], "Warm_Narrator")
                self.assertAlmostEqual(meta["duration"], 0.3, places=1)
                listed = voice_chat.list_clones()
                self.assertEqual(len(listed), 1)
                self.assertEqual(listed[0]["id"], meta["id"])

                # Invalid non-WAV base64 rejected
                with self.assertRaises(ValueError):
                    voice_chat.save_clone("bad", base64.b64encode(b"not a wav file at all").decode("ascii"))

                # Too long (>60s) rejected
                long_b64 = base64.b64encode(_make_wav(62.0, rate=4000)).decode("ascii")
                with self.assertRaises(ValueError):
                    voice_chat.save_clone("too-long", long_b64)

                # Path traversal rejection on delete
                with self.assertRaises(ValueError):
                    voice_chat.delete_clone("../evil")

                self.assertTrue(voice_chat.delete_clone(meta["id"]))
                self.assertEqual(voice_chat.list_clones(), [])
            finally:
                voice_chat.folder = old_folder
                voice_chat.profiles_dir = old_profiles

    def test_documents_ocr_image_and_scanned_pdf(self):
        png_bytes = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        )
        # Image OCR via local vision model fallback
        with mock.patch.object(documents, "_ocr_via_vision", return_value="Invoice Total: $42.00"):
            doc = documents.read("receipt.png", png_bytes, use_ocr=True)
            self.assertTrue(doc["ocr"])
            self.assertEqual(doc["engine"], "vision")
            self.assertIn("Invoice Total: $42.00", doc["text"])

        # Disabled OCR on image raises clean ValueError
        with self.assertRaises(ValueError):
            documents.read("receipt.png", png_bytes, use_ocr=False)

        # Scanned PDF falls back to kreuzberg OCR when plain extract returns empty, and keeps "scan" error if both empty
        fake_pdf = b"%PDF-1.4\n%%EOF"
        with mock.patch.object(documents, "status", return_value={"ready": True}):
            with mock.patch.object(documents, "_extract_with_kreuzberg", side_effect=["", "Scanned text page 1"]):
                scanned = documents.read("scan_ok.pdf", fake_pdf, use_ocr=True)
                self.assertTrue(scanned["ocr"])
                self.assertEqual(scanned["engine"], "kreuzberg")
                self.assertIn("Scanned text page 1", scanned["text"])

            with mock.patch.object(documents, "_extract_with_kreuzberg", return_value=""):
                with self.assertRaisesRegex(ValueError, "scan"):
                    documents.read("scan.pdf", fake_pdf, use_ocr=True)

    def test_studio_kv_cache_and_mcp_sanitization(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_path = os.path.join(tmp, "studio-config.json")
            with mock.patch.object(studio, "CONFIG_PATH", cfg_path):
                # Reject invalid KV cache value
                with self.assertRaises(ValueError):
                    studio.set_llm_kv_cache("invalid_type")

                saved = studio.set_llm_kv_cache("f8_e4m3")
                self.assertEqual(saved["kvType"], "f8_e4m3")
                self.assertTrue(saved["ok"])
                self.assertEqual(studio.get_llm_kv_cache()["kvType"], "f8_e4m3")

                # Valid local stdio & loopback HTTP servers pass
                cleaned = studio._sanitize_mcp_servers([
                    {"id": "docling-mcp", "name": "Docling PDF", "transport": "stdio", "command": "uvx", "args": ["docling-mcp"]},
                    {"id": "local-sse", "transport": "http", "url": "http://127.0.0.1:8931/mcp"},
                ])
                self.assertEqual([s["id"] for s in cleaned], ["docling-mcp", "local-sse"])

                # Blocked shell runners & non-loopback SSRF URLs raise ValueError
                for bad_entry in (
                    {"id": "bad", "transport": "stdio", "command": "cmd.exe", "args": ["/c", "whoami"]},
                    {"id": "bad-shell-path", "transport": "stdio", "command": "/bin/sh", "args": ["-c", "ls"]},
                    {"id": "ssrf", "transport": "http", "url": "https://example.org/mcp"},
                ):
                    with self.assertRaises(ValueError):
                        studio._sanitize_mcp_servers([bad_entry])

    def test_classify_new_comfy_families(self):
        self.assertEqual(studio._classify_model_filename("flux-2-klein-9b.safetensors")["family"], "flux2klein")
        self.assertEqual(studio._classify_model_filename("z-image-turbo.safetensors")["family"], "zimage")
        self.assertEqual(studio._classify_model_filename("qwen-image-edit-2509.safetensors")["family"], "qwenimage")


if __name__ == "__main__":
    unittest.main()
