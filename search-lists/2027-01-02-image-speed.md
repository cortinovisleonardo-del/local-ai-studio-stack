# New Tech Search — Faster Image Generation (2027-01-02)

Target PC: **Windows, NVIDIA GeForce RTX 5050 Laptop GPU (8 GB VRAM, Blackwell `sm_120`)**, ComfyUI backend, 1024×1024 image generation.
Current app already supports: `--use-sage-attention`, `--use-flash-attention`, `TeaCache`, `MagCache`, `EasyCache`, and `taesdxl` (`madebyollin/taesdxl`).

---

## Most Useful First

### 1. Native `ForecastCache` (ComfyUI v0.50.0, PR #18626 by kijai)
- **What it is:** Built-in training-free step-forecasting cache node inspired by LiteCa. Rebuilds skipped steps from low-rank feature caches instead of storing every transformer block.
- **Age:** Merged **Dec 24, 2026** (~9 days old).
- **License:** GPL-3.0 (part of ComfyUI core). *Flag: copyleft if distributing/selling modified ComfyUI code; fine to call via workflow API.*
- **Windows + 8 GB VRAM:** Yes. Specifically designed to avoid the 10–20 GB cache VRAM blowup of older caching nodes.
- **Download size:** 0 MB extra (included in ComfyUI v0.50.0+ update).
- **Replaces / improves in app:** Upgrades `EasyCache` / `TeaCache` / `MagCache` in `studio-comfy.js` with a much lower-VRAM, higher-fidelity native node.
- **Claims vs independent:** Author/ComfyUI notes + Japanese/Chinese community tests (not tested on your PC): ~1.3×–1.7× faster on MiniMax H3/MOSS, and Qwen Image 2.1 25 steps reported dropping from **19.2 s → 9.5 s**.
- **Link:** https://github.com/Comfy-Org/ComfyUI/pull/18626 (verify ComfyUI is updated to v0.50.0+).

### 2. `LiteCa` (`samynhn/LiteCa`, arXiv:2612.06318)
- **What it is:** The ICLR 2027 paper & code behind `ForecastCache`. Compresses AdaLN-modulated DiT caches using low-rank temporal structure + Test-Time Correction (TTC), cutting cache VRAM by **90%–99%** (e.g., 19.5 GB → 0.14–0.39 GB).
- **Age:** December 2026 (~1 month old).
- **License:** Research code — **check repo LICENSE before bundling** (not confirmed in search snippets).
- **Windows + 8 GB VRAM:** Yes (tiny 0.14–0.39 GB cache footprint).
- **Download size:** Small Python code only (no extra weights).
- **Replaces / improves in app:** Reference implementation to tune `ForecastCache` or add a custom fallback for models `ForecastCache` doesn't cover yet.
- **Claims vs independent:** Author paper claims (not tested on your PC): FLUX.1-dev ~16 s → **3.3 s** (~5×), Qwen-Image >3×.
- **Links:** https://github.com/samynhn/LiteCa · https://arxiv.org/abs/2612.06318

### 3. `Comfy-Org/comfy-kitchen` (`--use-ck-attention`)
- **What it is:** Comfy-Org's native multi-backend kernel library (CUDA, Triton, HIP/ROCm) covering fused RoPE, quantized GEMMs, INT8/FP8/NVFP4 ops, and Comfy Kitchen attention.
- **Age:** Active late 2026.
- **License:** Not explicitly verified in search snippets — open Comfy-Org repo, confirm license before bundling.
- **Windows + 8 GB VRAM:** Yes. Built directly into modern ComfyUI.
- **Download size:** Included with ComfyUI core (or tiny Python wheel).
- **Replaces / improves in app:** Adds a **4th attention option (`Comfy Kitchen`)** alongside Default / Sage / Flash in the Images tab bar.
- **Claims vs independent:** Author + community issue reports (not tested on your PC): ~1.3× faster on high-res Qwen-Image/MiniMax H3. **Catch:** aggressive low-level optimization; occasionally hits shape compatibility bugs on experimental models.
- **Link:** https://github.com/Comfy-Org/comfy-kitchen

### 4. Native NVFP4 + PyTorch `cu130` check (for your RTX 5050 `sm_120`)
- **What it is:** Blackwell RTX 50-series GPUs have native FP4 Tensor Cores. NVFP4 weights (`.safetensors`, safe — no pickle) cut model VRAM ~40%–60% and run significantly faster **only** when PyTorch is built with **CUDA 13.0 (`+cu130`)**.
- **Age:** Ongoing 2026–2027 ecosystem rollout.
- **License:** Format is open; individual model licenses vary (check per checkpoint).
- **Windows + 8 GB VRAM:** **Critical for your RTX 5050 Laptop.** On `cu12x`, NVFP4 silently falls back and runs up to **2× slower than FP8** (and can OOM). Also note the "xFormers trap": installing `xformers` can accidentally downgrade PyTorch away from `cu130`.
- **Download size:** Per-model `.safetensors` (smaller than FP8/BF16); PyTorch `cu130` wheel is ~2–3 GB if upgrading.
- **Replaces / improves in app:** Add a startup check/warning in the Images tab showing whether ComfyUI's Python is on `+cu130` and avoid suggesting `xformers` on Blackwell; prefer `_nvfp4.safetensors` models (e.g., Z-Image Turbo NVFP4, FLUX.2 Klein NVFP4).
- **Claims vs independent:** Comfy-Org docs + community benchmarks (not tested on your PC): ~2× faster than FP8 on Blackwell when `+cu130` is active.
- **Catch:** Some NVFP4 multi-run workflows trigger slow/OOM VAE decode unless `EXTRA_RESERVED_VRAM` is raised.

### 5. `taef1`, `taef2`, and `taeq` (Tiny AutoEncoders by `madebyollin`)
- **What it is:** Ultra-light distilled decoders for FLUX.1 / Z-Image (`taef1`), FLUX.2 (`taef2`), and Qwen-Image (`taeq`). Cuts VAE decode time and prevents OOM spikes at 1024×1024+.
- **Age:** Maintained through 2026–2027.
- **License:** MIT (verify per HF repo).
- **Windows + 8 GB VRAM:** Yes — `.safetensors` format (safe, no pickle).
- **Download size:** ~10–25 MB each.
- **Replaces / improves in app:** Your app already auto-fetches `taesdxl` for SDXL (`studio-comfy.js:2025`), so extending the same pattern to `taef1` / `taef2` / `taeq` gives instant decode speedup for newer models too.
- **Claims vs independent:** Community-verified (not tested on your PC). **Catch:** Slight approximation vs full VAE (fine for previews and fast drafts; optional toggle for final renders).
- **Links:** https://github.com/madebyollin/taesd

### 6. `D-Ogi/ComfyUI-Attention-Optimizer`
- **What it is:** Auto-benchmarks available attention backends (SDPA, SageAttention, FlashAttention, xFormers) for *your exact GPU and model* and caches the winner.
- **Age:** Active 2026.
- **License:** **MIT** (safe for sharing/commercial).
- **Windows + 8 GB VRAM:** Yes.
- **Download size:** Tiny custom node (<1 MB).
- **Replaces / improves in app:** Gives the Images tab an **"Auto-pick fastest"** attention button — the image equivalent of your app's `speedup.py` for text models!
- **Claims vs independent:** Author claims 1.5×–2×+ on RTX 4090 (not independently verified for RTX 5050).
- **Link:** https://github.com/D-Ogi/ComfyUI-Attention-Optimizer

### 7. `Nunchaku` / `Nunchaku Lite` (SVDQuant W4A4 / NVFP4)
- **What it is:** Fused CUDA kernels for SVDQuant 4-bit weights + 4-bit activations with low-rank outlier compensation. `Nunchaku Lite` integrates into Diffusers without separate custom CUDA compilation.
- **Age:** Updated through 2026 (new HF checkpoints like `catplusplus/nunchaku-qwen-image-2.1-turbo` and `rootonchair/ERNIE-Image-Turbo-nunchaku-lite-nvfp4`).
- **License:** **Apache-2.0** (safe for sharing/commercial; check each model's license separately).
- **Windows + 8 GB VRAM:** Yes — slashes VRAM by up to ~3.6× so large DiTs stay resident instead of offloading to RAM.
- **Download size:** Engine wheel ~50–150 MB; quantized models ~3–7 GB (`.safetensors`).
- **Replaces / improves in app:** Major upgrade for FLUX / Qwen-Image / Z-Image Turbo on 8 GB VRAM (compatible with LoRAs).
- **Claims vs independent:** Author + wide community testing (not tested on your PC): 2×–3× faster than standard weight-only quants. **Catch:** Requires matching Python/CUDA/Torch wheel for full `ComfyUI-nunchaku`.
- **Links:** https://github.com/nunchaku-ai/nunchaku · https://huggingface.co/nunchaku-ai/nunchaku-z-image-turbo

### 8. `SparknightLLC/ComfyUI-QuantizationToolkit` (formerly INT8-Toolkit)
- **What it is:** Convert and run models in native `int8_convrot`, `w6a8_convrot`, `w4a8`, `w4a4`, and quantization-aware LoRAs directly inside ComfyUI.
- **Age:** Active 2026.
- **License:** **GPL-3.0** (flag: copyleft).
- **Windows + 8 GB VRAM:** Yes. `w6a8`/`int8_convrot` often hits the best speed/quality balance when NVFP4 isn't available.
- **Download size:** Tiny custom node; converted models are ~40%–60% smaller on disk.
- **Replaces / improves in app:** Better native quantized model support than slower legacy GGUF loaders.
- **Claims vs independent:** Author claims (not tested on your PC).
- **Link:** https://github.com/SparknightLLC/ComfyUI-QuantizationToolkit

### 9. `Jasonzzt/ComfyUI-CacheDiT` / `vipshop/cache-dit`
- **What it is:** Unified plugin wrapping DBCache (Dual Block Cache) + TaylorSeer forecasting + step computation masking for Flux.2 Klein, LTX-2, Wan 2.2, MiniMax H3.
- **Age:** Active late 2026.
- **License:** **Apache-2.0** (safe for sharing/commercial).
- **Windows + 8 GB VRAM:** Yes.
- **Download size:** Small Python package (<5 MB).
- **Replaces / improves in app:** Complementary DiT caching backend if `ForecastCache` isn't available on an older ComfyUI install.
- **Claims vs independent:** Author claims 1.4×–2× speedup (not tested on your PC).
- **Links:** https://github.com/Jasonzzt/ComfyUI-CacheDiT · https://github.com/vipshop/cache-dit

### 10. `WaveSpeedAI/wavespeed-comfyui` (`Comfy-WaveSpeed`)
- **What it is:** First-block caching + LoRA-compatible `torch.compile` wrapper for ComfyUI.
- **Age:** Active 2026.
- **License:** **MIT** (safe for sharing/commercial).
- **Windows + 8 GB VRAM:** Yes, though `torch.compile` has a slow first-run warm-up and needs Triton working cleanly on Windows.
- **Download size:** Small custom node (<2 MB).
- **Replaces / improves in app:** Pairs with your existing Triton toggle for faster repeat 1024×1024 generations on the same model/resolution.
- **Claims vs independent:** Author + community reports (not tested on your PC).
- **Link:** https://github.com/WaveSpeedAI/wavespeed-comfyui

---

## Brand New or Unusual

- **`ruwwww/ComfyUI-SPEED`** — Unofficial ComfyUI port of *Spectral Progressive Diffusion*. Starts denoising at a lower latent resolution and progressively expands it during sampling, slashing early-step compute. *Upstream SPEED is BSD-3-Clause; verify wrapper license.* Great fit for 1024×1024 on 8 GB VRAM. **Catch:** Experimental; may slightly shift composition. https://github.com/ruwwww/ComfyUI-SPEED
- **`ruwwww/ComfyUI-Spectrum-sdxl` / `hanjq17/Spectrum`** — Uses Chebyshev polynomials + ridge regression to forecast DiT/SDXL features across timesteps without training. Popular in Korean (Arca.live) SDXL/Anima speed workflows. **Catch:** Per-architecture tuning needed; verify repo license. https://github.com/ruwwww/ComfyUI-Spectrum-sdxl · https://github.com/hanjq17/Spectrum
- **`Archerkattri/ComfyUI-HiCache`** — **MIT**, late 2026. Skips DiT steps by forecasting flow-matching velocity via Hermite polynomials or DMD bases. Author claims ~2.7× speedup. **Catch:** Currently targeted at Hunyuan3D — useful concept/code to borrow for image DiTs. https://github.com/Archerkattri/ComfyUI-HiCache
- **`Scottcjn/ComfyUI-TurboQuant`** — **MIT**, late 2026. Experimental 3-bit Lloyd-Max attention KV-cache compression (`TQ3`) to shrink attention memory so huge models (like LTX-2.3 22B) fit on smaller GPUs. **Catch:** Built mainly for video KV caches, experimental. https://github.com/Scottcjn/ComfyUI-TurboQuant
- **`BobJohnson24/ComfyUI-INT8-Fast`** — Late 2026. Claims 1.5×–2× via INT8 conversion + optimized runtime layouts + compilation. **⚠️ License flag: AGPL-3.0** (restricts distributing/hosting modified versions without releasing source). https://github.com/BobJohnson24/ComfyUI-INT8-Fast
- **`Qualcomm-AI-Research/PixelRush`** — Tuning-free progressive patch-refinement framework; author claims ~35× faster for 4K upscaling (<20 s). **Catch:** Check license and ComfyUI port (`ComfyUI-DyPE` has a related patch-refinement node) before integrating. https://qualcomm-ai-research.github.io/PixelRush/ (note: confirm exact repo URL before installing).
- **`catplusplus/nunchaku-qwen-image-2.1-turbo`** & **`rootonchair/ERNIE-Image-Turbo-nunchaku-lite-nvfp4`** — Brand-new community SVDQuant NVFP4 checkpoints (~8-step 1024×1024). **Catch:** Check model card licenses and confirm `.safetensors` only (avoid `.ckpt`/`.pt`).

---

## Safety & Pickle Notes
- All model recommendations above (`_nvfp4`, `int8_convrot`, `taef1`/`taef2`/`taeq`, Nunchaku) use `.safetensors` — **do not** download `.ckpt` or `.pt` pickle weights.
- No unknown code or model files were executed during this search.

## What Couldn't Be Opened / Was Not Searched
- Individual GitHub repo `LICENSE` files, exact star counts, exact commit timestamps (e.g. `samynhn/LiteCa`, `Comfy-Org/comfy-kitchen`, `ruwwww/ComfyUI-SPEED`, `ruwwww/ComfyUI-Spectrum-sdxl`), and exact Hugging Face file sizes were only visible via search summaries — direct page fetches aren't available in this environment.
- **Not directly browsed:** X/Twitter, Bilibili videos, YouTube videos, Civitai live pages, ModelScope, Gitee, GitLab, Zhihu/CSDN/Qiita/note/Arca.live threads beyond indexed search snippets.
- **Because these sites could not be opened directly, treat this search as a broad sweep rather than exhaustive.**
