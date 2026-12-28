"""Checks that results reach ComfyUI's output folder only when the user saves them.

Run: python tests/test_unsaved_outputs.py
Uses a small stand-in for ComfyUI, so it needs no GPU, models or running ComfyUI.
"""
import ctypes, json, os, re, sys, tempfile, threading, time, types, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_studio(*argv):
    """Import studio.py, standing in for the Windows-only modules when run elsewhere."""
    if os.name != "nt":
        ctypes.WinDLL = lambda *a, **k: mock.MagicMock()
        sys.modules.setdefault("winreg", mock.MagicMock())
    mod = types.ModuleType("studio")
    mod.__file__ = os.path.join(ROOT, "studio.py")
    with open(mod.__file__, encoding="utf-8") as f, mock.patch.object(sys, "argv", ["studio.py", *argv]):
        exec(compile(f.read(), mod.__file__, "exec"), mod.__dict__)
    return mod


class FakeComfy(ThreadingHTTPServer):
    """Writes files the way ComfyUI's own nodes do (folder, name counter and reported type)."""
    daemon_threads = True

    def __init__(self, root, media=lambda ext: b"media", argv=("ComfyUI\\main.py",)):
        super().__init__(("127.0.0.1", 0), _FakeComfyHandler)
        self.root, self.media, self.argv = root, media, list(argv)
        self.history, self.graphs = {}, []
        for sub in ("output", "temp", "input", "models"):
            os.makedirs(os.path.join(root, sub), exist_ok=True)
        for name in ("main.py", "nodes.py"):
            open(os.path.join(root, name), "w").close()
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def write(self, kind, prefix, ext):
        folder = os.path.join(self.root, kind)
        used = [int(m[1]) for m in (re.match(re.escape(prefix) + r"_(\d+)_", n) for n in os.listdir(folder)) if m]
        name = f"{prefix}_{max(used, default=0) + 1:05}_{ext}"
        with open(os.path.join(folder, name), "wb") as f:
            f.write(self.media(ext))
        return {"filename": name, "subfolder": "", "type": kind}

    def run(self, graph):
        outputs = {}
        for nid, node in graph.items():
            cls, inp = node["class_type"], node["inputs"]
            if cls == "PreviewImage":
                outputs[nid] = {"images": [self.write("temp", "ComfyUI_temp_abcde", ".png")]}
            elif cls == "SaveImage":
                outputs[nid] = {"images": [self.write("output", inp["filename_prefix"], ".png")]}
            elif cls == "SaveVideo":
                outputs[nid] = {"images": [self.write("output", inp["filename_prefix"], "." + inp["format"])], "animated": [True]}
            elif cls == "SaveAnimatedWEBP":
                outputs[nid] = {"images": [self.write("output", inp["filename_prefix"], ".webp")], "animated": [True]}
            elif cls == "VHS_VideoCombine":
                outputs[nid] = {"gifs": [self.write("output" if inp["save_output"] else "temp", inp["filename_prefix"], ".mp4")]}
        return outputs


class _FakeComfyHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, body, ctype="application/json"):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        url, srv = urlparse(self.path), self.server
        qs = {k: v[0] for k, v in parse_qs(url.query).items()}
        if url.path == "/system_stats":
            return self.send({"system": {"argv": srv.argv}, "devices": []})
        if url.path.startswith("/history/"):
            pid = url.path.rsplit("/", 1)[1]
            return self.send({pid: srv.history[pid]} if pid in srv.history else {})
        if url.path == "/queue":
            return self.send({"queue_running": [], "queue_pending": []})
        if url.path == "/view":
            path = os.path.join(srv.root, qs.get("type", "output"), qs["filename"])
            if os.path.isfile(path):
                with open(path, "rb") as f:
                    return self.send(f.read(), "application/octet-stream")
        self.send_error(404)

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/prompt":
            graph = json.loads(raw)["prompt"]
            pid = f"prompt-{len(self.server.graphs):04}"
            self.server.graphs.append(graph)
            self.server.history[pid] = {"outputs": self.server.run(graph), "status": {"completed": True}}
            return self.send({"prompt_id": pid, "number": 1})
        if self.path == "/upload/image":
            return self.send({"name": "init.png", "subfolder": "", "type": "input"})
        self.send({})


class UnsavedOutputs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.studio = load_studio("--base", os.path.join(cls.tmp.name, "base"))
        os.makedirs(cls.studio.A.base)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        self.comfy = FakeComfy(tempfile.mkdtemp(dir=self.tmp.name))
        self.addCleanup(self.comfy.server_close)
        self.addCleanup(self.comfy.shutdown)
        self.studio._save_config({"comfyInstallDir": self.comfy.root, "comfyPort": self.comfy.server_port})

    def files(self, kind):
        return sorted(os.listdir(os.path.join(self.comfy.root, kind)))

    def generate(self, graph):
        pid = self.studio.comfy_generate({"prompt": graph})["promptId"]
        return self.studio.comfy_history(pid)["images"]

    def test_images_are_temporary_until_saved(self):
        graph = {
            "1": {"class_type": "SaveImage", "inputs": {"filename_prefix": "SLMultitasker_base", "images": ["8", 0]}},
            "2": {"class_type": "SaveImage", "inputs": {"filename_prefix": "SLMultitasker", "images": ["9", 0]}},
        }
        images = self.generate(graph)
        self.assertEqual([im["type"] for im in images], ["temp", "temp"])
        self.assertEqual(self.files("output"), [])
        self.assertEqual(graph["1"]["class_type"], "SaveImage", "the caller's graph is not changed")

        names = [self.studio.comfy_save_output(images[0])["item"]["filename"] for _ in range(2)]
        self.assertEqual(names, ["SLMultitasker_00001_.png", "SLMultitasker_00002_.png"])
        self.assertEqual(self.files("output"), names)

    def test_videos_move_out_of_output(self):
        for cls, extra, ext in (("SaveVideo", {"format": "mp4"}, ".mp4"), ("SaveAnimatedWEBP", {}, ".webp"),
                                ("VHS_VideoCombine", {"save_output": True}, ".mp4")):
            with self.subTest(cls):
                node = {"class_type": cls, "inputs": {"filename_prefix": "SLM_Wan", "images": ["1", 0], **extra}}
                (item,) = self.generate({"5": node})
                self.assertEqual((item["type"], os.path.splitext(item["filename"])[1]), ("temp", ext))
                self.assertIn(item["filename"], self.files("temp"))
                self.assertEqual(self.files("output"), [])
        saved = self.studio.comfy_save_output(self.generate({"5": {"class_type": "SaveVideo", "inputs": {"filename_prefix": "x", "format": "mp4"}}})[0])
        self.assertEqual(self.files("output"), [saved["item"]["filename"]])

    def test_history_can_be_read_twice(self):
        pid = self.studio.comfy_generate({"prompt": {"5": {"class_type": "SaveVideo", "inputs": {"filename_prefix": "x", "format": "mp4"}}}})["promptId"]
        self.assertEqual(self.studio.comfy_history(pid), self.studio.comfy_history(pid))

    def test_video_moves_without_a_browser_polling(self):
        pid = self.studio.comfy_generate({"prompt": {"5": {"class_type": "SaveVideo", "inputs": {"filename_prefix": "x", "format": "mp4"}}}})["promptId"]
        self.assertEqual(len(self.files("output")), 1)
        self.studio._handle_comfy_ws_event({"type": "executing", "data": {"node": None, "prompt_id": pid}})
        deadline = time.monotonic() + 5
        while self.files("output") and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(self.files("output"), [])

    def test_sweep_only_touches_our_old_files(self):
        out = os.path.join(self.comfy.root, "output")
        held = "slm_unsaved_0123456789ab_00001_.mp4"
        for name in (held, "slm_unsaved_mine.png", "SLMultitasker_00001_.png"):
            open(os.path.join(out, name), "w").close()
        self.studio._sweep_held_files()
        self.assertIn(held, self.files("output"), "a recent file may still be in use")
        self.studio._sweep_held_files(min_age=0)
        self.assertEqual(self.files("output"), ["SLMultitasker_00001_.png", "slm_unsaved_mine.png"])

    def test_custom_and_unrelated_nodes(self):
        graph, held = self.studio._make_outputs_temporary({
            "1": {"class_type": "Image Saver", "inputs": {"images": ["8", 0], "path": "x"}},
            "2": {"class_type": "SaveImageWebsocket", "inputs": {"images": ["8", 0]}},
            "3": {"class_type": "CheckpointSave", "inputs": {"filename_prefix": "checkpoints/mix", "model": ["4", 0]}},
            "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "a.safetensors"}},
        })
        self.assertEqual([graph[k]["class_type"] for k in "1234"],
                         ["PreviewImage", "SaveImageWebsocket", "CheckpointSave", "CheckpointLoaderSimple"])
        self.assertEqual(graph["3"]["inputs"]["filename_prefix"], "checkpoints/mix")
        self.assertFalse(held)

    def test_quick_preview_node(self):
        graph, held = self.studio._make_outputs_temporary(
            {"1": {"class_type": "SaveImage", "inputs": {"filename_prefix": "x", "images": ["8", 0]}}}, "SLQuickPreview")
        self.assertEqual(graph, {"1": {"class_type": "SLQuickPreview", "inputs": {"images": ["8", 0]}}})
        self.assertFalse(held)

    def test_save_stays_inside_the_temp_folder(self):
        secret = os.path.join(self.comfy.root, "secret.png")
        open(secret, "w").close()
        for bad in ({"filename": "../secret.png"}, {"filename": "secret.png", "subfolder": ".."},
                    {"filename": "secret.png", "type": "input"}, {"filename": "gone.png"}):
            with self.subTest(bad), self.assertRaises(ValueError):
                self.studio.comfy_save_output(bad)
        self.assertEqual(self.files("output"), [])

    def test_comfy_directory_flags(self):
        alt = os.path.join(self.comfy.root, "alt")
        self.comfy.argv += [f"--output-directory={alt}", "--temp-directory", alt]
        self.assertEqual(self.studio._comfy_media_dirs(), (alt, os.path.join(alt, "temp")))


if __name__ == "__main__":
    unittest.main()
