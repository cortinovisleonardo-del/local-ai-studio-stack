"""Ready-made video models. Run: python tests/test_video.py"""
import io, os, re, shutil, subprocess, sys, tempfile, unittest
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(__file__))
from test_unsaved_outputs import load_studio

ROOT = os.path.join(os.path.dirname(__file__), "..")


class Video(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.studio = load_studio("--base", self.tmp.name)

    def test_every_download_is_found_again(self):
        with open(os.path.join(ROOT, "webui", "studio-comfy-animate.js"), encoding="utf-8") as f:
            wanted = {m[0]: (m[1], m[2]) for m in re.findall(r'^    (\w+): \{ repo: .*subfolder: "(\w+)", filename: "([^"]+)"', f.read(), re.M)}
        self.assertEqual(set(wanted), set(self.studio._VIDEO_FILES))
        for folder, name in wanted.values():
            os.makedirs(os.path.join(self.tmp.name, folder), exist_ok=True)
            open(os.path.join(self.tmp.name, folder, name), "w").close()
        found = self.studio._find_model_files({"modelsDir": self.tmp.name}, self.studio._VIDEO_FILES)
        self.assertEqual(found, {key: name for key, (_, name) in wanted.items()})

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg")
    def test_joined_scenes_keep_their_sound(self):
        clips = {}
        for i in range(2):
            path = os.path.join(self.tmp.name, f"{i}.mp4")
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=24:duration=1", "-f", "lavfi", "-i", "sine=duration=1", "-pix_fmt", "yuv420p", path], check=True)
            with open(path, "rb") as f:
                clips[f"{i}.mp4"] = f.read()
        self.studio.SLM_STITCH_DIR = self.tmp.name
        self.studio.urlopen = lambda req, timeout=0: io.BytesIO(clips[parse_qs(urlparse(req.full_url).query)["filename"][0]])
        for sound, streams in ((True, ["audio", "video"]), (False, ["video"])):
            res = self.studio.comfy_stitch_videos({"segments": [{"filename": n} for n in clips], "fps": 24, "sound": sound})
            self.assertTrue(res["ok"], res)
            out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "csv=p=0", os.path.join(self.tmp.name, res["item"]["filename"])], capture_output=True, text=True, check=True).stdout.split()
            self.assertEqual(sorted(out[:-1]), streams)
            self.assertAlmostEqual(float(out[-1]), 2, delta=0.15)


if __name__ == "__main__":
    unittest.main()
