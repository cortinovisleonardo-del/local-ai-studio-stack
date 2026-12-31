"""Checks the speed test for text models: which add-on it picks, what it writes to models.ini, and that a bad add-on is dropped.

Run: python tests/test_speedup.py
Uses a small stand-in for llama.cpp's router, so it needs no GPU or models.
"""
import json, os, struct, sys, tempfile, threading, time, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
from test_unsaved_outputs import load_studio

studio = load_studio()
speedup = studio.speedup
ALL = {"draft-dflash", "draft-eagle3", "draft-mtp", "draft-simple", "ngram-mod"}


def gguf(arch="qwen35", words=100, width=64, base="", mtp=0, pad=0):
    s = lambda x: struct.pack("<Q", len(x)) + x.encode()
    kv = [s("general.architecture") + struct.pack("<I", 8) + s(arch), s(f"{arch}.embedding_length") + struct.pack("<II", 4, width)]
    if base:
        kv.append(s("general.base_model.0.repo_url") + struct.pack("<I", 8) + s("https://huggingface.co/" + base))
    if mtp:
        kv.append(s(f"{arch}.nextn_predict_layers") + struct.pack("<II", 4, mtp))
    kv += [s("tokenizer.ggml.pre") + struct.pack("<I", 8) + s("qwen"), s("tokenizer.ggml.tokens") + struct.pack("<IIQ", 9, 8, words)]
    return b"GGUF" + struct.pack("<IQQ", 3, 0, len(kv)) + b"".join(kv) + b"\0" * pad


class Engine(ThreadingHTTPServer):
    """Loads what models.ini says. `speed` gives the tokens per second for a section, or 0 when it can't load."""
    daemon_threads = True

    def __init__(self, speed):
        super().__init__(("127.0.0.1", 0), Handler)
        self.speed, self.now, self.failed, self.known, self.seen = speed, "big", "", set(), []
        threading.Thread(target=self.serve_forever, daemon=True).start()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def answer(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        e = self.server
        if "reload" in self.path or not e.known:
            e.known = set(speedup.sections()) - {"*"}
        self.answer({"data": [{"id": n, "status": {"value": "loaded" if n == e.now else "unloaded", "failed": n == e.failed}} for n in e.known]})

    def do_POST(self):
        e, body = self.server, json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/models/unload":
            e.now = ""
        elif self.path == "/models/load":
            lines = speedup.sections()[body["model"]]
            e.seen.append(lines)
            e.now, e.failed = (body["model"], "") if e.speed(lines) else ("", body["model"])
        else:
            return self.answer({"timings": {"predicted_n": 100, "predicted_ms": 100000 / e.speed(speedup.sections()[e.now])}})
        self.answer({"success": True})


class Speedup(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        app = speedup.app
        app.A.base, app.MODELS, app.INI = tmp.name, tmp.name, os.path.join(tmp.name, "models.ini")
        app.MODEL_META_CACHE_PATH = os.path.join(tmp.name, "meta.json")
        speedup.folder = os.path.join(tmp.name, "speed-ups")
        speedup._stop.clear()

    def file(self, name, data):
        path = os.path.join(self.dir, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return path

    def ini(self, **models):
        with open(speedup.app.INI, "w") as f:
            f.write("version = 1\n\n[*]\nctx-size = 8192\nspec-type = ngram-mod\n" + "".join(f"\n[{n}]\nmodel = {p}\nctx-size = 4096\n" for n, p in models.items()))

    def run_test(self, speed, addon="", models=("big",)):
        engine = Engine(speed)
        self.addCleanup(engine.server_close)
        self.addCleanup(engine.shutdown)
        speedup.app.A.ui_port = engine.server_port
        with mock.patch.object(speedup, "engine_types", lambda: ALL), mock.patch.object(speedup, "find_addon", lambda *a: addon or None), mock.patch.object(speedup, "fetch", lambda a: a):
            speedup.start(list(models))
            end = time.monotonic() + 20
            while speedup.state["running"] and time.monotonic() < end:
                time.sleep(0.02)
        self.assertFalse(speedup.state["running"])
        self.assertEqual(speedup.state["error"], "")
        self.assertNotIn(speedup.TRIAL, speedup.sections())
        return engine

    def test_names(self):
        self.assertEqual(speedup.base_name("Ornith-1.5-9B-Q4_K_M.gguf"), "Ornith-1.5-9B")
        self.assertEqual(speedup.base_name("Qwen3-1.7B-GGUF"), "Qwen3-1.7B")
        self.assertEqual(speedup.base_name("M-UD-Q4_K_XL-00001-of-00002.gguf"), "M")
        self.assertTrue(speedup.is_addon_for("oneiron-dev/Ornith-1.5-9B-DFlash2-GGUF", "Ornith-1.5-9B"))
        self.assertFalse(speedup.is_addon_for("jzinno/Ornith-1.5-35B-A3B-DFlash2", "Ornith-1.5-9B"))
        self.assertFalse(speedup.is_addon_for("x/Ornith-1.5-9B-Coder-DFlash", "Ornith-1.5-9B"))

    def test_a_finetune_gets_the_add_on_of_its_original(self):
        path = self.file("My-Tune-Q4_K_M.gguf", gguf(base="ornith-ai/Ornith-1.5-9B", pad=10000))
        repos = [{"id": "a/Ornith-1.5-9B-DFlash-GGUF", "downloads": 900, "gguf": {"architecture": "dflash"}},
                 {"id": "b/Ornith-1.5-9B-DFlash2-GGUF", "downloads": 5, "gguf": {"architecture": "dflash"}},
                 {"id": "c/Ornith-1.5-9B-DFlash2-Merged", "downloads": 9999, "gguf": {"architecture": "qwen35"}}]  # a whole model

        def web(url, timeout=0):
            if "/tree/" in url:
                return [{"path": p, "size": n, "lfs": {"oid": "0" * 64}} for p, n in (("d-BF16.gguf", 9000), ("d-Q4_K_M.gguf", 900), ("d-Q8_0.gguf", 1500), ("mmproj.gguf", 100))], {}
            return (repos if "Ornith-1.5-9B-DFlash" in url else []), {}
        with mock.patch.object(speedup.app, "_ext_get_json", web):
            found = speedup.find_addon(path, "")
        self.assertEqual((found["repo"], found["path"]), ("b/Ornith-1.5-9B-DFlash2-GGUF", "d-Q4_K_M.gguf"))

    def test_the_fastest_way_is_kept(self):
        addon = self.file("speed-ups/d.gguf", gguf("dflash"))
        self.ini(big=self.file("big.gguf", gguf(mtp=1, pad=9000)), tiny=self.file("tiny.gguf", gguf()))
        engine = self.run_test(lambda x: 80 if any("draft-dflash" in l for l in x) else 50 if any("draft-mtp" in l for l in x) else 36, addon)
        self.assertEqual(speedup.sections()["big"], [f"model = {self.dir}/big.gguf".replace("/", os.sep) if os.name == "nt" else f"model = {self.dir}/big.gguf",
                                                     "ctx-size = 4096", "spec-type = draft-dflash,ngram-mod", "spec-draft-n-max = 5", f"spec-draft-model = {addon}"])
        self.assertEqual({k: speedup.results()["big"][k] for k in ("way", "before", "after")}, {"way": "DFlash", "before": 36, "after": 80})
        self.assertTrue(any("draft-simple" in l for x in engine.seen for l in x))  # tiny was tried too
        self.assertEqual(engine.now, "big")  # the model that was loaded is loaded again

    def test_an_add_on_that_does_not_load_or_help_is_dropped(self):
        for speed in (0, 20, 37):
            addon = self.file("speed-ups/d.gguf", gguf("dflash"))
            self.ini(big=self.file("big.gguf", gguf(pad=9000)))
            self.run_test(lambda x: speed if any("draft-dflash" in l for l in x) else 36, addon)
            self.assertIn("spec-type = ngram-mod", speedup.sections()["big"])
            self.assertFalse(os.path.exists(addon))
            self.assertEqual(speedup.results()["big"]["way"], "")

    def test_a_model_that_fails_keeps_its_settings_and_the_next_one_is_tested(self):
        self.ini(bad=self.file("bad.gguf", gguf()), big=self.file("big.gguf", gguf()))
        self.run_test(lambda x: 0 if any("bad.gguf" in l for l in x) else 36, models=("bad", "big"))
        self.assertNotIn("spec-type", " ".join(speedup.sections()["bad"]))
        self.assertIn("could not be loaded", speedup.results()["bad"]["error"])
        self.assertEqual(speedup.results()["big"]["before"], 36)

    def test_a_deleted_helper_model_does_not_stop_the_large_one_from_loading(self):
        tiny = self.file("tiny.gguf", gguf())
        self.ini(big=self.file("big.gguf", gguf()))
        speedup.write_section("big", speedup.sections()["big"] + ["spec-type = draft-simple", f"spec-draft-model = {tiny}"])
        speedup.tidy()
        self.assertIn("spec-type = draft-simple", speedup.sections()["big"])
        os.remove(tiny)
        speedup.tidy()
        self.assertNotIn("spec-", " ".join(speedup.sections()["big"]))

    def test_only_known_models(self):
        self.ini(big="big.gguf")
        for models in (None, [], ["*"], ["other"], [3]):
            self.assertRaises(ValueError, speedup.start, models)


if __name__ == "__main__":
    unittest.main()
