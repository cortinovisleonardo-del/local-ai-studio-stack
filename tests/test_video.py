"""Ready-made video models. Run: python tests/test_video.py"""
import io, os, re, shutil, subprocess, sys, tempfile, unittest
from unittest import mock
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.dirname(__file__))
from test_unsaved_outputs import load_studio

ROOT = os.path.join(os.path.dirname(__file__), "..")


class Video(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.studio = load_studio("--base", self.tmp.name)

    def test_search_finds_videos_in_a_style(self):
        asked = []

        def civitai(path, timeout=12):
            asked.append(path)
            return {"ActiveBaseModel": ["Pony", "Wan Video 9", "LTXV 2.5"], "BaseModel": ["MiniMax H3", "MiniMax H3 Image"]} if path.endswith("/enums") else {"items": []}, "civitai.red"

        def search(**more):
            self.studio._sources_search({k: [v] for k, v in {"source": "civitai", "animation": "true", "tag": "2.5d", **more}.items()})
            return parse_qs(urlparse(asked[-1]).query)
        with mock.patch.object(self.studio, "_civitai_fetch", civitai):
            got = search()
            self.assertEqual((got["baseModels"], got["tag"]), (["LTXV 2.5", "MiniMax H3", "Wan Video 9"], ["2.5d"]))
            self.assertEqual(search(baseModel="LTXV 2.5")["baseModels"], ["LTXV 2.5"])
            self.assertNotIn("baseModels", search(type="MotionModule"))

    def test_every_download_is_found_again(self):
        with open(os.path.join(ROOT, "webui", "studio-comfy-animate.js"), encoding="utf-8") as f:
            wanted = {m[0]: (m[1], m[2]) for m in re.findall(r'^    (\w+): \{ repo: .*subfolder: "(\w+)", filename: "([^"]+)"', f.read(), re.M)}
        self.assertEqual(set(wanted), set(self.studio._VIDEO_FILES))
        for folder, name in wanted.values():
            os.makedirs(os.path.join(self.tmp.name, folder), exist_ok=True)
            open(os.path.join(self.tmp.name, folder, name), "w").close()
        found = self.studio._find_model_files({"modelsDir": self.tmp.name}, self.studio._VIDEO_FILES)
        self.assertEqual(found, {key: name for key, (_, name) in wanted.items()})

    def test_an_nvidia_card_and_the_files_are_seen(self):
        name = "ltx-2.5-video-vae-conv-bf16.safetensors"
        os.makedirs(os.path.join(self.tmp.name, "vae"))
        open(os.path.join(self.tmp.name, "vae", name), "w").close()
        self.studio.subprocess = mock.Mock(wraps=subprocess, run=lambda *a, **k: mock.Mock(stdout="RTX, 1, 1024, 8192, 50, 20\n"))
        self.studio.memory = lambda: (16 * 2**30, 0)
        self.studio.discover_comfyui = lambda force=False: {"modelsDir": self.tmp.name}
        caps = self.studio.comfy_video_capabilities()
        self.assertEqual((caps["vramGB"], caps["vramFree"], caps["videoFiles"]["ltxVae"]), (8.0, 7 * 2**30, name))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg")
    def test_joined_scenes_keep_their_sound(self):
        clips = {}
        for i in range(2):
            path = os.path.join(self.tmp.name, f"{i}.mp4")
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x64:rate=24:duration=1", "-f", "lavfi", "-i", "sine=duration=1", "-pix_fmt", "yuv420p", path], check=True)
            with open(path, "rb") as f:
                clips[f"{i}.mp4"] = f.read()
        self.studio.SLM_STITCH_DIR = self.tmp.name
        self.studio._LOCAL_OPENER = mock.Mock(open=lambda req, timeout=0: io.BytesIO(clips[parse_qs(urlparse(req.full_url).query)["filename"][0]]))
        for sound, streams in ((True, ["audio", "video"]), (False, ["video"])):
            res = self.studio.comfy_stitch_videos({"segments": [{"filename": n} for n in clips], "fps": 24, "sound": sound})
            self.assertTrue(res["ok"], res)
            out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "csv=p=0", os.path.join(self.tmp.name, res["item"]["filename"])], capture_output=True, text=True, check=True).stdout.split()
            self.assertEqual(sorted(out[:-1]), streams)
            self.assertAlmostEqual(float(out[-1]), 2, delta=0.15)

    def test_video_capabilities_filters_and_classifies_checkpoint_meta(self):
        for sub, fn in (
            ("diffusion_models", "krea2_turbo_fp8_scaled.safetensors"),
            ("diffusion_models", "ltx-2.5-22b-distilled-transformer-w4a8_convrot.safetensors"),
            ("diffusion_models", "trellis_2_turbo_int8_convrot.safetensors"),
            ("diffusion_models", "wan2.2_ti2v_5B_fp16.safetensors"),
            ("checkpoints", "SnatchKiss High v11.safetensors"),
            ("checkpoints", "illustrious_xl_v2.safetensors"),
            ("vae", "wan_2.1_vae.safetensors"),
            ("text_encoders", "umt5_xxl_fp8_e4m3fn.safetensors"),
        ):
            os.makedirs(os.path.join(self.tmp.name, sub), exist_ok=True)
            open(os.path.join(self.tmp.name, sub, fn), "w").close()

        self.studio.gpu = lambda: None
        self.studio.video_controllers = lambda: []
        self.studio.memory = lambda: (32 * 2**30, 0)
        self.studio.discover_comfyui = lambda force=False: {
            "modelsDir": self.tmp.name,
            "offlineModels": {
                "diffusion_models": [
                    "krea2_turbo_fp8_scaled.safetensors",
                    "ltx-2.5-22b-distilled-transformer-w4a8_convrot.safetensors",
                    "trellis_2_turbo_int8_convrot.safetensors",
                    "wan2.2_ti2v_5B_fp16.safetensors",
                ],
                "checkpoints": ["SnatchKiss High v11.safetensors", "illustrious_xl_v2.safetensors"],
                "vae": ["wan_2.1_vae.safetensors"],
                "text_encoders": ["umt5_xxl_fp8_e4m3fn.safetensors"],
            },
            "modelMeta": {
                "checkpoints:SnatchKiss High v11.safetensors": {
                    "civitaiBase": "Wan Video 2.2 I2V-A14B",
                    "modelName": "DaSiWa WAN 2.2 I2V 14B | Lightspeed | Safetensors",
                    "versionName": "SnatchKiss High v11",
                },
            },
        }
        caps = self.studio.comfy_video_capabilities()
        assets = caps["localAssets"]
        self.assertEqual(assets["wanI2vModels"], ["SnatchKiss High v11.safetensors"])
        self.assertEqual(assets["wanT2vModels"], [])
        self.assertEqual(assets["ltxvModels"], ["ltx-2.5-22b-distilled-transformer-w4a8_convrot.safetensors"])
        self.assertEqual(assets["svdModels"], [])

    def test_comfy_http_error_formats_validation_details(self):
        import json
        from urllib.error import HTTPError
        payload = json.dumps({
            "error": {"message": "Prompt outputs failed validation", "details": "Invalid input"},
            "node_errors": {
                "7": {
                    "class_type": "SaveVideo",
                    "errors": [{"message": "Value not in list", "details": "format: 'webm' not in ['auto', 'mp4']"}],
                }
            },
        }).encode("utf-8")
        err = HTTPError("http://127.0.0.1:8188/prompt", 400, "Bad Request", {}, io.BytesIO(payload))
        msg = self.studio._format_comfy_http_error(err)
        self.assertIn("ComfyUI rejected workflow:", msg)
        self.assertIn("SaveVideo", msg)
        self.assertIn("webm", msg)

        err2 = HTTPError("http://127.0.0.1:8188/prompt", 400, "Bad Request", {}, io.BytesIO(payload))
        fake_opener = mock.Mock()
        fake_opener.open.side_effect = err2
        with mock.patch.object(self.studio, "_LOCAL_OPENER", fake_opener):
            with self.assertRaises(ValueError) as ctx:
                self.studio._comfy_json("POST", "/prompt", {"prompt": {}})
        self.assertIn("SaveVideo", str(ctx.exception))

    def test_video_capabilities_save_formats_and_gguf_readiness(self):
        self.studio.gpu = lambda: None
        self.studio.video_controllers = lambda: []
        self.studio.memory = lambda: (32 * 2**30, 0)
        self.studio.discover_comfyui = lambda force=False: {
            "modelsDir": self.tmp.name,
            "offlineModels": {
                "diffusion_models": ["Wan2_2-I2V-A14B-HIGH_Q8.gguf"],
                "vae": ["wan_2.1_vae.safetensors"],
                "text_encoders": ["umt5_xxl_fp8_e4m3fn.safetensors"],
            },
            "modelMeta": {},
        }
        object_info = {
            "UNETLoader": {"input": {"required": {"unet_name": [["Wan2_2-I2V-A14B-HIGH_Q8.gguf"]]}}},
            "WanImageToVideo": {"input": {"required": {}}},
            "CLIPLoader": {"input": {"required": {"clip_name": [["umt5_xxl_fp8_e4m3fn.safetensors"]]}}},
            "VAELoader": {"input": {"required": {"vae_name": [["wan_2.1_vae.safetensors"]]}}},
            "CreateVideo": {"input": {"required": {}}},
            "SaveVideo": {"input": {"required": {"format": [["auto", "mp4"]]}}},
        }
        def fake_comfy(method, path, payload=None, timeout=10):
            if path == "/system_stats":
                return {"devices": [{"name": "NVIDIA RTX", "vram_free": 8 * 2**30, "vram_total": 8 * 2**30}]}
            if path == "/object_info":
                return object_info
            raise AssertionError(path)

        with mock.patch.object(self.studio, "_comfy_json", fake_comfy):
            caps = self.studio.comfy_video_capabilities()
        self.assertEqual(caps["saveVideoFormats"], ["auto", "mp4"])
        wan = next(e for e in caps["engines"] if e["id"] == "wan")
        self.assertFalse(wan["ready"])
        self.assertFalse(wan["i2vReady"])
        self.assertTrue(any("ComfyUI-GGUF" in m for m in wan["missing"]))
        self.assertEqual(self.studio._classify_video_model("my_wan2.1_1.3b.safetensors"), {"engine": "wan", "tasks": ["t2v", "i2v"]})
        self.assertEqual(self.studio._classify_video_model("wan2.2_t2v_low_noise.safetensors"), {"engine": "wan", "tasks": ["t2v"]})

    def test_gguf_unlisted_and_move_to_unet(self):
        gguf_name = "Wan2_2-I2V-A14B-HIGH_Q8.gguf"
        diff_dir = os.path.join(self.tmp.name, "diffusion_models")
        os.makedirs(diff_dir, exist_ok=True)
        src_path = os.path.join(diff_dir, gguf_name)
        open(src_path, "wb").close()

        self.studio.gpu = lambda: None
        self.studio.video_controllers = lambda: []
        self.studio.memory = lambda: (32 * 2**30, 0)
        self.studio.discover_comfyui = lambda force=False: {
            "modelsDir": self.tmp.name,
            "extraModelDirs": {},
            "offlineModels": {
                "diffusion_models": [gguf_name],
                "vae": ["wan_2.1_vae.safetensors"],
                "text_encoders": ["umt5_xxl_fp8_e4m3fn.safetensors"],
            },
            "modelMeta": {},
        }
        object_info = {
            "UNETLoader": {"input": {"required": {"unet_name": [[]]}}},
            "UnetLoaderGGUF": {"input": {"required": {"unet_name": [[]]}}},
            "WanImageToVideo": {"input": {"required": {}}},
            "CLIPLoader": {"input": {"required": {"clip_name": [["umt5_xxl_fp8_e4m3fn.safetensors"]]}}},
            "VAELoader": {"input": {"required": {"vae_name": [["wan_2.1_vae.safetensors"]]}}},
            "CreateVideo": {"input": {"required": {}}},
            "SaveVideo": {"input": {"required": {"format": [["auto", "mp4"]]}}},
        }
        def fake_comfy(method, path, payload=None, timeout=10):
            if path == "/system_stats":
                return {"devices": [{"name": "NVIDIA RTX", "vram_free": 8 * 2**30, "vram_total": 8 * 2**30}]}
            if path == "/object_info":
                return object_info
            if path == "/object_info/UnetLoaderGGUF":
                return {"UnetLoaderGGUF": {"input": {"required": {"unet_name": [[gguf_name]]}}}}
            raise AssertionError(path)

        with mock.patch.object(self.studio, "_comfy_json", fake_comfy):
            caps = self.studio.comfy_video_capabilities()
            self.assertEqual(caps["loaderLists"]["UnetLoaderGGUF"], [])
            self.assertEqual(caps["ggufLocations"][gguf_name], "diffusion_models")
            wan = next(e for e in caps["engines"] if e["id"] == "wan")
            self.assertFalse(wan["ready"])
            self.assertFalse(wan["i2vReady"])
            self.assertTrue(any("models/unet/" in m for m in wan["missing"]))

            with self.assertRaises(ValueError):
                self.studio.move_comfy_gguf_model("not_a_gguf.safetensors", "unet")
            with self.assertRaises(ValueError):
                self.studio.move_comfy_gguf_model("../escape.gguf", "unet")

            res = self.studio.move_comfy_gguf_model(gguf_name, "unet")
            self.assertTrue(res["ok"])
            self.assertEqual(res["from"], "diffusion_models")
            self.assertEqual(res["to"], "unet")
            self.assertTrue(res["visibleInComfy"])
            self.assertFalse(os.path.exists(src_path))
            self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "unet", gguf_name)))


if __name__ == "__main__":
    unittest.main()
