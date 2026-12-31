"""Checks the night shift: one job at a time, room on the card, and nothing lost when it stops, fails or restarts.

Run: python tests/test_night_shift.py
Uses the stand-in for ComfyUI from test_unsaved_outputs.py, so it needs no GPU or models.
"""
import json, os, sys, tempfile, time, unittest
from unittest import mock

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
from test_unsaved_outputs import FakeComfy, load_studio

studio = load_studio()
night, app = studio.night_shift, studio.night_shift.app


def graph(model="a.safetensors", seed=5, **more):
    return {"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": model}},
            "2": {"class_type": "KSampler", "inputs": {"seed": seed, "model": ["1", 0], **more}},
            "3": {"class_type": "SaveImage", "inputs": {"filename_prefix": "x", "images": ["2", 0]}}}


class NightShift(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.comfy = FakeComfy(tempfile.mkdtemp(dir=tmp.name))
        self.addCleanup(self.comfy.server_close)
        self.addCleanup(self.comfy.shutdown)
        app.A.base = studio.A.base = tmp.name
        app.SLM_STITCH_DIR = os.path.join(tmp.name, "stitched")
        studio._save_config({"comfyInstallDir": self.comfy.root, "comfyPort": self.comfy.server_port})
        night.state.update(running=False, stopping=False, started=0, ended=0, jobs=[])
        self.log = []
        real = app._comfy_json

        def comfy_json(method, path, *a, **k):
            if path in ("/free", "/interrupt"):
                self.log.append(path)
            return real(method, path, *a, **k)
        for p in (mock.patch.object(app, "_comfy_json", comfy_json), mock.patch.object(app.speedup, "unload_all", lambda: self.log.append("unload")),
                  mock.patch.object(app.speedup, "sections", lambda: {"big": []})):
            p.start()
            self.addCleanup(p.stop)

    def add(self, **body):
        return night.act("add", {"kind": "picture", "title": "cat", "steps": [graph()], **body})["jobs"][-1]["id"]

    def wait(self, until=lambda: not night.state["running"]):
        end = time.monotonic() + 30
        while not until():
            self.assertLess(time.monotonic(), end, "took too long")
            time.sleep(0.02)

    def job(self, i=0):
        return night.status()["jobs"][i]

    def test_pictures_get_new_seeds_and_survive_comfyui(self):
        self.add(count=3, meta={"prompt": "cat", "seed": 5})
        night.act("start", {})
        self.wait()
        job = self.job()
        self.assertEqual((job["state"], job["made"], len(job["results"])), ("done", 3, 3))
        seeds = [g["2"]["inputs"]["seed"] for g in self.comfy.graphs]
        self.assertEqual((seeds[0], len(set(seeds))), (5, 3))
        self.assertEqual([r["seed"] for r in job["results"]], seeds)
        self.assertEqual(sorted(os.listdir(app.SLM_STITCH_DIR)), sorted(r["filename"] for r in job["results"]))
        self.assertEqual(os.listdir(os.path.join(self.comfy.root, "output")), [], "nothing is saved without a click")
        self.assertEqual(self.log.count("/free"), 2, "the same model stays in memory between pictures")
        self.assertNotIn("steps", job)

        night.act("saved", {"filename": job["results"][0]["filename"], "item": {"filename": "S.png", "subfolder": "", "type": "output"}})
        self.assertEqual(self.job()["results"][0]["saved"]["filename"], "S.png")
        night.act("clear", {})
        self.assertEqual((night.state["jobs"], os.listdir(app.SLM_STITCH_DIR)), ([], []))

    def test_a_second_step_gets_the_picture(self):
        self.add(steps=[graph(), graph("b.safetensors", image=night.PICTURE)])
        night.act("start", {})
        self.wait()
        self.assertEqual(self.comfy.graphs[1]["2"]["inputs"]["image"], "ComfyUI_temp_abcde_00001_.png [temp]")
        self.assertEqual(len(self.job()["results"]), 1, "only the last picture counts")

    def test_a_3d_model_goes_to_the_library(self):
        self.add(kind="3d", title="chair", steps=[graph(), graph("b.safetensors", image=night.PICTURE)])
        with mock.patch.object(app, "model3d_collect", lambda b: {"name": b["name"] + " 2"}):
            night.act("start", {})
            self.wait()
        picture, model = self.job()["results"]
        self.assertTrue(picture["filename"].startswith("night_"))
        self.assertEqual(model, {"model": "chair 2"})

    def test_a_failure_does_not_end_the_night(self):
        self.add()
        self.add(kind="speed", model="big")
        self.add(title="dog")
        real = app.comfy_generate
        with mock.patch.object(app, "comfy_generate", mock.Mock()) as m:
            m.side_effect = lambda body, n=[]: n.append(1) or (real(body) if len(n) > 1 else (_ for _ in ()).throw(RuntimeError("out of memory")))

            def speed(models):
                self.log.append("speed")
                app.speedup._stop.clear()
                app.speedup.state.update(running=False, error="")
            with mock.patch.object(app.speedup, "start", speed), mock.patch.object(app.speedup, "results", lambda: {"big": {"way": "DFlash", "before": 30, "after": 60}}):
                night.act("start", {})
                self.wait()
        self.assertEqual([(self.job(i)["state"], self.job(i)["error"]) for i in range(3)], [("failed", "out of memory"), ("done", ""), ("done", "")])
        self.assertEqual(self.job(1)["results"], [{"speed": {"way": "DFlash", "before": 30, "after": 60}}])
        self.assertEqual(self.log[self.log.index("speed") - 1], "/free", "ComfyUI makes room for the speed test")
        night.act("retry", {"id": self.job(0)["id"]})
        self.assertEqual(self.job(0)["state"], "waiting")

    def test_stop_keeps_what_is_made(self):
        self.add(count=5)
        real = app.comfy_progress
        with mock.patch.object(app, "comfy_progress", lambda pid: real(pid) if pid == "prompt-0000" else {**real(pid), "done": False}), \
                mock.patch.object(night, "_queue", lambda: (["prompt-0001"], ["prompt-0001"]) if len(self.comfy.graphs) > 1 else ([], [])):
            night.act("start", {})
            self.wait(lambda: len(self.comfy.graphs) == 2)
            with self.assertRaises(ValueError):
                night.act("remove", {"id": self.job()["id"]})
            night.act("stop", {})
            self.wait()
        self.assertIn("/interrupt", self.log)
        self.assertEqual((self.job()["state"], self.job()["made"], len(self.job()["results"])), ("waiting", 1, 1))
        night.act("start", {})
        self.wait()
        self.assertEqual((self.job()["state"], self.job()["made"]), ("done", 5))

    def test_the_list_survives_a_crash(self):
        self.add(count=2)
        night.state["jobs"][0]["state"] = "running"
        night.state.update(started=1, ended=0)
        night._save()
        night.state["jobs"] = []
        night.configure(app)
        self.assertEqual((self.job()["state"], night.state["running"], night.state["ended"]), ("waiting", False, 0))
        with open(night._path(), "w") as f:
            f.write("{broken")
        night.configure(app)

    def test_bad_jobs_are_refused(self):
        for body in ({"kind": "x"}, {"steps": []}, {"steps": [{}]}, {"steps": "abc"}, {"kind": "speed", "model": "gone"}, {"kind": "speed", "model": "*"}):
            with self.assertRaises(ValueError):
                self.add(**body)
        self.add(kind="speed", model="big")
        with self.assertRaises(ValueError):
            self.add(kind="speed", model="big")
        for what in ("remove", "nonsense"):
            with self.assertRaises(ValueError):
                night.act(what, {"id": "gone"})


if __name__ == "__main__":
    unittest.main()
