"""The library of the 3D tab. Run: python tests/test_models_3d.py"""
import json, os, struct, sys, tempfile, unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import models_3d as m


def glb(size=0):
    return m.pack_glb({"asset": {"version": "2.0"}, "extras": "x" * size}, {})


class Library(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        m.configure(self.tmp.name)

    def names(self):
        return sorted(i["name"] for i in m.library()["items"])

    def test_names_never_leave_the_folder(self):
        for raw, safe in [("../../a", "a"), ("C:\\x\\y.glb", "C x y"), ("con", "_con"), ("NUL.x", "_NUL.x"), ("..", "Model"), ("", "Model"), ("Sedia è bella", "Sedia è bella")]:
            self.assertEqual(m.clean_name(raw), safe)
        for bad in ("../secret", "a/b", "..", "", None, "gone"):
            with self.assertRaises(ValueError):
                m.path_of(bad)

    def test_save_keeps_what_is_there(self):
        self.assertEqual(m.save_bytes("Chair", glb())["name"], "Chair")
        self.assertEqual(m.save_bytes("Chair", glb(50))["name"], "Chair 2")
        data = glb(90)
        self.assertEqual(m.save("Chair", lambda n, left=[data]: left.pop(), len(data), replace=True)["name"], "Chair")
        self.assertEqual(self.names(), ["Chair", "Chair 2"])
        self.assertEqual(os.path.getsize(m.path_of("Chair")), len(data))

    def test_a_bad_or_cut_file_leaves_nothing(self):
        for data in (b"not a model at all", glb()[:-4]):
            with self.assertRaises(ValueError):
                m.save_bytes("x", data)
        with self.assertRaises(ValueError):
            m.save("x", lambda n: b"", 100)
        self.assertEqual([f for f in os.listdir(m.folder)], [])

    def test_rename_and_delete_take_the_preview_along(self):
        m.save_bytes("a", glb())
        m.save_bytes("b", glb())
        m.save_thumb("a", "data:image/jpeg;base64,/9j/")
        with self.assertRaises(ValueError):
            m.rename("a", "b")
        self.assertEqual(m.rename("a", "A")["name"], "A")
        m.rename("A", "c")
        self.assertTrue(os.path.isfile(m.thumb_of("c")))
        m.delete("c")
        self.assertFalse(os.path.isfile(m.thumb_of("c")))
        self.assertEqual(self.names(), ["b"])


class PolyHaven(unittest.TestCase):
    def test_pack(self):
        gltf = {"buffers": [{"uri": "a%20b.bin", "byteLength": 5}], "bufferViews": [{"buffer": 0, "byteOffset": 1, "byteLength": 4}], "images": [{"uri": "t/x.jpg", "mimeType": "image/png"}]}
        out = m.pack_glb(gltf, {"a b.bin": b"12345", "t/x.jpg": b"\xff\xd8pic"})
        size = struct.unpack("<I", out[12:16])[0]
        doc, blob = json.loads(out[20:20 + size]), out[28 + size:]
        self.assertEqual(struct.unpack("<I", out[8:12])[0], len(out))
        views = [blob[v["byteOffset"]:v["byteOffset"] + v["byteLength"]] for v in doc["bufferViews"]]
        self.assertEqual(views, [b"2345", b"\xff\xd8pic"])
        self.assertEqual(doc["images"], [{"mimeType": "image/jpeg", "bufferView": 1}])

    def test_only_poly_haven(self):
        for url in ("http://dl.polyhaven.org/x", "https://dl.polyhaven.org.evil.com/x", "https://localhost/x", "file:///c:/x"):
            with self.assertRaises(ValueError):
                m.fetch(url)

    def test_find_and_get(self):
        parts = {"https://api.polyhaven.com/assets?type=models": json.dumps({"Old_Chair": {"name": "Old Chair", "tags": ["wood"], "authors": {"Ann": "All"}, "download_count": 1}, "lamp": {"name": "Lamp", "download_count": 9}}).encode(),
                 "https://api.polyhaven.com/files/Old_Chair": json.dumps({"gltf": {"1k": {"gltf": {"url": "https://dl.polyhaven.org/c.gltf", "size": 9, "include": {"c.bin": {"url": "https://dl.polyhaven.org/c.bin", "size": 4}}}}}}).encode(),
                 "https://dl.polyhaven.org/c.gltf": b'{"asset":{"version":"2.0"},"buffers":[{"uri":"c.bin","byteLength":4}]}', "https://dl.polyhaven.org/c.bin": b"1234"}
        real, m.fetch, m._catalog = m.fetch, lambda url, limit=0: parts[url], (0.0, [])
        try:
            self.assertEqual([i["id"] for i in m.find()["items"]], ["lamp", "Old_Chair"])
            self.assertEqual([i["by"] for i in m.find("wood chair")["items"]], ["Ann"])
            with tempfile.TemporaryDirectory() as d:
                m.configure(d)
                self.assertEqual(m.get("Old_Chair")["name"], "Old Chair")
                with self.assertRaises(ValueError):
                    m.get("../x")
        finally:
            m.fetch, m._catalog = real, (0.0, [])


if __name__ == "__main__":
    unittest.main()
