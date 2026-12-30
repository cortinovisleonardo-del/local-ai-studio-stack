"""New downloads: MTP is turned on only for models that have it, and only when the engine can do it."""
import os
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_coding_files import load_studio  # noqa: E402

studio = load_studio()


def gguf(layers):
    key = b"qwen35.nextn_predict_layers"
    return b"GGUF" + b"\0" * 40 + struct.pack("<Q", len(key)) + key + struct.pack("<II", 4, layers) + b"\0" * 40


class Mtp(unittest.TestCase):
    def add(self, data, engine="spec-draft-n-max = 2\n"):
        with tempfile.TemporaryDirectory() as tmp:
            studio.INI = os.path.join(tmp, "models.ini")
            with open(studio.INI, "w") as f:
                f.write("version = 1\n\n[*]\nctx-size = 8192\n" + engine)
            path = os.path.join(tmp, "m.gguf")
            with open(path, "wb") as f:
                f.write(data)
            studio.register(path)
            with open(studio.INI) as f:
                return f.read()

    def test_only_where_it_works(self):
        self.assertIn("[m]\nmodel = ", self.add(gguf(1)))
        self.assertTrue(self.add(gguf(1)).endswith("spec-type = draft-mtp,ngram-mod\n"))
        self.assertNotIn("draft-mtp", self.add(gguf(0)))
        self.assertNotIn("draft-mtp", self.add(b"GGUF" + b"\0" * 100))
        self.assertNotIn("draft-mtp", self.add(gguf(1), engine=""))


if __name__ == "__main__":
    unittest.main()
