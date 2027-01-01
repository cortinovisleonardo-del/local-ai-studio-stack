"""Unit tests for smart ComfyUI / LLM auto-folder classification."""
import os, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(__file__))
from test_unsaved_outputs import load_studio


class SubfolderRoutingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.studio = load_studio("--base", self.tmp.name)

    def _cls(self, model_type="", filename="", **kwargs):
        return self.studio._classify_comfy_subfolder(model_type, filename, **kwargs)

    def test_diffusion_and_video_ggufs_route_to_unet(self):
        cases = [
            ("", "Wan2_2-I2V-A14B-NSFW_fast_move-HIGH_Q8(lightning_edition)V2.gguf", {}),
            ("", "ltx-2.3-22b-dev-Q4_K_M.gguf", {}),
            ("", "flux1-dev-Q4_K_S.gguf", {}),
            ("Checkpoint", "minimax_h3_Q4_K_M.gguf", {"source": "civitai", "title": "MiniMax H3"}),
            ("", "high_noise_Q8_0.gguf", {"title": "Wan 2.2 T2V 14B"}),
            ("", "model_Q4_K_M.gguf", {"path": "split_files/diffusion_models/model_Q4_K_M.gguf"}),
        ]
        for mt, fn, kw in cases:
            folder, reason = self._cls(mt, fn, **kw)
            self.assertEqual(folder, "unet", (mt, fn, kw, folder, reason))
            self.assertTrue(reason)

    def test_llm_and_mmproj_ggufs_route_to_strata(self):
        folder, _ = self._cls("LLM", "Qwen3-8B-Q4_K_M.gguf")
        self.assertEqual(folder, "strata")
        folder, _ = self._cls("", "Qwen2.5-VL-7B-mmproj-f16.gguf", title="Qwen Image VL")
        self.assertEqual(folder, "strata")

    def test_text_encoders_gguf_vs_safetensors(self):
        folder, _ = self._cls("", "umt5-xxl-encoder-Q5_K_M.gguf")
        self.assertEqual(folder, "clip")
        folder, _ = self._cls("", "umt5_xxl_fp8_e4m3fn_scaled.safetensors")
        self.assertEqual(folder, "text_encoders")
        folder, _ = self._cls("", "model.safetensors", path="split_files/text_encoders/model.safetensors")
        self.assertEqual(folder, "text_encoders")

    def test_standalone_video_vs_classic_checkpoints(self):
        folder, _ = self._cls("Checkpoint", "wan2.2_ti2v_5B_fp16.safetensors", base_model="Wan Video 2.2 TI2V-5B")
        self.assertEqual(folder, "diffusion_models")
        folder, _ = self._cls("Checkpoint", "wan2.2_aio_baked_vae.safetensors", title="Wan 2.2 All-in-One")
        self.assertEqual(folder, "checkpoints")
        folder, _ = self._cls("Checkpoint", "sdxl_turbo_baked_vae.safetensors", base_model="SDXL 1.0")
        self.assertEqual(folder, "checkpoints")
        folder, _ = self._cls("Checkpoint", "pony_v6_xl.safetensors", base_model="Pony")
        self.assertEqual(folder, "checkpoints")
        folder, _ = self._cls("Checkpoint", "illustrious_v1.safetensors", base_model="Illustrious")
        self.assertEqual(folder, "checkpoints")

    def test_helpers_and_extra_subfolders(self):
        self.assertEqual(self._cls("", "Wan2.2_T2V_Lightning_4steps_LoRA_fp16.safetensors")[0], "loras")
        self.assertEqual(self._cls("motion_lora", "v2_lora_PanLeft.ckpt")[0], "animatediff_motion_lora")
        self.assertEqual(self._cls("", "BiRefNet-general.safetensors")[0], "background_removal")
        self.assertEqual(self._cls("", "ltxv-spatial-upscaler-0.9.8.safetensors", title="LTX Latent Spatial Upscaler")[0], "latent_upscale_models")
        self.assertEqual(self._cls("", "taehv.safetensors")[0], "vae_approx")
        self.assertEqual(self._cls("", "dinov3_vitl16.safetensors")[0], "clip_vision")
        self.assertEqual(self._cls("", "flux_ae.safetensors", path="vae/flux_ae.safetensors")[0], "vae")
        self.assertEqual(self._cls("VAE", "ae.safetensors")[0], "vae")
        self.assertEqual(self._cls("", "model.safetensors", path="loras/style/model.safetensors")[0], "loras")


if __name__ == "__main__":
    unittest.main()
