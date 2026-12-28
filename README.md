<div align="center">

# SL Multitasker

**Your unified local AI studio for Windows.**  
Chat with local LLMs, generate images with ComfyUI (Studio UI + visual node graph), code inside local project folders, discover models across Hugging Face, Civitai, and GitHub, and monitor your GPU live — all in one zero-build browser workspace.

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-38bdf8?style=flat-square)
![Engine](https://img.shields.io/badge/engine-llama.cpp-2ee59d?style=flat-square)
![Images](https://img.shields.io/badge/images-ComfyUI-2ee59d?style=flat-square)
![API](https://img.shields.io/badge/API-OpenAI%20compatible-a78bfa?style=flat-square)
[![License](https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square)](LICENSE)

[Features](#features) · [Install](#install) · [Quick start](#quick-start) · [Images & ComfyUI](#images--comfyui-studio) · [Coding](#coding-workspace) · [Fit tags](#fit-tags) · [Commands](#commands) · [Shortcuts](#keyboard-shortcuts)

<br>

<img src="docs/sl-multitasker-hero.jpg" alt="SL Multitasker — unified local AI studio workspace" width="880">

</div>

---

SL Multitasker puts a fast, dark utilitarian browser interface and Windows launcher on top of [llama.cpp](https://github.com/ggml-org/llama.cpp) and [ComfyUI](https://github.com/comfyanonymous/ComfyUI). Everything listens locally on `127.0.0.1`, and your chats, characters, libraries, preferences, and templates stay in your browser.

<div align="center">
  <img src="docs/sl-multitasker-pipeline.jpg" alt="SL Multitasker local pipeline: LLM engine, ComfyUI node workflow, coding workspace, and live hardware telemetry" width="840">
</div>

## Features

| Area | What you get |
| :--- | :--- |
| **Chat & Characters** | Fast streaming chat, reasoning/thinking mode toggle, reply regeneration, version switching, built-in & custom characters, SillyTavern V1/V2/V3 card import (`.png`/`.json`), and shareable **character packs**. |
| **Knowledge Libraries** | Attach text and code files per character or globally across every chat, with automatic relevance lookup and token counts. |
| **Images (ComfyUI)** | **Studio UI**, interactive **visual Node Graph**, and raw **Workflow JSON** mode. Offline disk model scanning, launcher picker (`run_nvidia_gpu.bat` default), LoRA stack, VAE, CLIP skip, batch count, img2img & inpaint mask brush, ControlNet, upscale, Danbooru tag autocomplete, PNG metadata reload, **prompt enhancer** (via local LLM), **masonry gallery** with search/favorites/filters, **A/B compare wipe slider**, and **workflow bundle export/import**. |
| **Base-Model Intelligence** | Automatic 3-layer classification (**Illustrious XL**, **NoobAI XL** ε/V-Pred, **Pony XL**, **SDXL**, **Flux** Dev/Schnell, **SD 3.5**, **SD 1.5**) via filename rules, safetensors headers, and optional Civitai hash lookup — with grouped dropdowns, base-model filter chips, prompting guide cards, one-click recommended settings & tag presets, and live prompt-style mismatch warnings. |
| **Coding Workspace** | Pick a local folder via the helper proxy with file tree, editor, unified diff view, **AI coding chat** with apply-patch buttons, **confirm-first terminal** with output log, live sandboxed HTML/CSS/JS preview, **Git** status/diff/stage/commit/branch tools, **workspace text search**, and one-click quick actions (`Test`, `Lint`, `Build`, `Dev`). |
| **Models & Multi-Source Search** | Search **Hugging Face** (LLMs & Image), **civitai.red**, and **GitHub** with PC-fit tags, resumable downloads, integrity verification, and instant model switching. |
| **Live Progress Everywhere** | Background tab progress bars and clickable top-bar HUD status track downloads (exact bytes), ComfyUI generation (step-estimated %), Coding runs (elapsed seconds/tokens), and Chat replies when you switch tabs. |
| **PC Usage Sparklines** | Live CPU, RAM, GPU, VRAM, GPU temperature, power, disk read, and `tok/s` SVG area sparklines with peak indicators, hover inspection, and generation history. |
| **QoL & Customization** | **`Ctrl+K` Command Palette**, accent themes (**Mint**, **Sky**, **Amber**, **Violet**), **Comfortable / Compact** density toggle, **desktop notifications** & synthesized **Web Audio completion chime**, **drag-and-drop** routing across tabs, reusable **prompt templates**, **Free VRAM** button, and **idle LLM auto-unload**. |

## Install

**Requirements:** Windows 10 or 11, [Git](https://git-scm.com/download/win), and [Python 3](https://www.python.org/downloads/) (used by the local helper for Models, ComfyUI, Coding, and PC usage).

Run in PowerShell or Command Prompt:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/cortinovisleonardo-del/local-ai-studio-stack/main/install.ps1 | iex"
```

Open a **new terminal** afterward so Windows picks up the `code-llm` and `hf-get` commands.

<details>
<summary>What the installer does</summary>

1. Creates `C:\Tools\llama-cpp` and copies this project into it.
2. Scans your hardware (CPU, RAM, disk, GPUs, runtimes) and installs the best llama.cpp build automatically: **CUDA** (NVIDIA), **ROCm/HIP** or **Vulkan** (AMD), **SYCL** or **Vulkan** (Intel), **OpenCL/Vulkan** (ARM64), or **CPU** fallback.
3. Saves your profile to `device-profile.json` so SL Multitasker recommends sensible defaults and displays your active backend.
4. Installs `aria2c` for fast resumable downloads if missing.
5. Creates `code-llm` and `hf-get` commands and adds them to your user `PATH`.

Re-run the installer anytime to update (or pass `-Backend vulkan` / `-ForceReinstall`). Your models and `models.ini` are preserved.

</details>

## Quick start

1. Launch the studio:

   ```powershell
   code-llm -chat
   ```

2. Pick a local model, or press **Enter** to choose one in the browser.
3. No models yet? Open **Models**, search, and download one tagged `FULL GPU`.
4. Press **`Ctrl+K`** anytime to jump between tabs, run scripts, insert prompt templates, switch themes, or free VRAM.

SL Multitasker automatically detects GGUF models in Ollama, your Downloads folder, and `C:\Tools\llama-cpp\models`.

## Images & ComfyUI Studio

- **Offline discovery & quick launch**: Detects `ComfyUI_windows_portable` installations (including `python_embedded` and OneDrive/localized Desktop paths), scans checkpoints, LoRAs, VAEs, ControlNets, and upscalers **before starting ComfyUI**, and lets you pick your launcher script (defaulting to `run_nvidia_gpu.bat`) with a live startup log drawer.
- **Three workflow modes**: Switch seamlessly between **Studio UI**, an interactive **Node Graph** editor, and raw **Workflow JSON** (with `{{prompt}}`, `{{seed}}`, `{{width}}`, `{{height}}`, `{{steps}}`, `{{cfg}}` placeholders).
- **Base-model prompting intelligence**: Checkpoints and LoRAs are grouped and filterable by base family (**Illustrious XL**, **NoobAI XL**, **Pony XL**, **SDXL**, **Flux**, **SD 3.5**, **SD 1.5**), with a prompting guide card, one-click recommended CFG/steps/size/CLIP skip, quality & negative tag presets, and LoRA compatibility warnings.
- **Local LLM prompt enhancement & compare**: Click **Enhance prompt** to refine a short idea using your loaded local model in the exact style expected by the selected checkpoint (with one-click **Undo**). Use **Compare A/B** in the masonry gallery to inspect any two images with a draggable wipe slider.
- **Turbo engine: 4K images in 8 to 10 seconds on 8 GB**: For SDXL-type models (Illustrious, NoobAI, Pony and others). Three steps on a normal canvas settle the picture, then it grows to about 2.6 megapixels and to 4K with one step each, which draws the fine detail. On those large canvases the inner layers look at the picture at half the size first, which keeps faces, hands and legs right, and that result is reused at full size, which saves time. On a laptop RTX 5050 with 8 GB, 3488×2384 images took 8 to 10 s from click to finished, also with a new prompt, about 39 s for the first one after a restart, and about 28 s after adding a LoRA. **Make 4K** under a finished image does the same for pictures from any model, such as Anima, MOSS Image or Krea 2: it keeps the picture and adds detail (choose the SDXL-type model for this under **Engine**). **Fix hands** (off by default) finds each hand in the finished 4K picture and redraws it at a size the model knows. In tests this repaired fingers that the 4K step had split in two and added about 2 to 7 s for one or two hands; it can't remove a sixth finger, and it misses some hands. The switch appears when ComfyUI has the Impact Subpack and a hand detector, such as `hand_yolov8s.pt`. Turbo doesn't use the negative prompt, steps, CFG or sampler, and it can't inpaint or use ControlNet. It needs a one-time download of about 400 MB, offered under **Engine**: the [DMD2](https://github.com/tianweiy/DMD2) speed LoRA, which is licensed for non-commercial use only (CC BY-NC 4.0), and the small [TAESDXL](https://github.com/madebyollin/taesd) decoder. The few-step sampling comes from DMD2; thinning the attention at large sizes is known from HiDiffusion and ToDo; taking coarse shapes from a smaller version of the picture is related to FreeScale and FAM Diffusion. What this app adds is growing the picture between those steps, the second look inside a single step, and keeping the model's weights in place on the card while it draws (`comfy_nodes/sl_relay/turbo.py` and `resident.py`).
- **Fast engine for low-VRAM cards**: Images are drafted on a small canvas and finished at full size, so a small width and height still gives a large picture (**Final size**). Img2img, inpainting and hires passes use it too: they need few steps, and inpainting keeps the size of your image. On a laptop RTX card with 8 GB, a 1248×1888 image took 23 s instead of 57 s with an Illustrious model, 39 s instead of 140 s with Anima, and 37 s instead of 131 s with MOSS Image (28 steps, model loaded). Img2img at 1024×1024 took about 11 s instead of 25 s with Illustrious, 19 s instead of 59 s with Anima, and 17 s instead of 37 s with Krea 2 Turbo. Tested with Illustrious and other SDXL models, Anima, MOSS Image and Krea 2, but not with ControlNet; **Engine** can also turn it on for untested model types and ControlNet, or back to **Classic**. The app copies its node (`comfy_nodes/sl_relay`) into ComfyUI's `custom_nodes` when it starts ComfyUI.
- **Nothing saved until you say so**: New images and videos stay in ComfyUI's temporary folder and show a **Save** button. Click it (or **Select** → **Save** for several) to keep them in ComfyUI's `output` folder. ComfyUI clears unsaved results when it restarts.
- **PNG metadata & bundles**: Drop any ComfyUI PNG onto the Images tab to inspect and reload its prompt, parameters, or workflow (hold **Shift** while dropping to load directly into img2img). Export/import full workflow bundles as JSON.

## Coding Workspace

- **Local folder access**: Open any project folder through the local helper proxy. File reads, writes, Git commands, and terminal runs stay scoped inside that folder.
- **Safety first**: Edits show a unified diff confirmation modal before writing, and terminal commands always prompt before running (with extra warnings for risky commands).
- **Built-in tools**: File tree with filter & Git status badges, **workspace text search** (`Ctrl+Shift+F`), tabbed editor with line gutter, live **HTML/CSS/JS preview sandbox** (desktop/mobile toggle), **Git** stage/unstage/discard/branch/commit controls, **AI coding chat** with one-click patch apply, and auto-detected quick actions (`Test`, `Lint`, `Build`, `Dev`).

## Fit tags

| Tag | What it means |
| :--- | :--- |
| `FULL GPU` | Fits entirely in GPU memory (fastest). |
| `GPU + RAM` | Splits between VRAM and system RAM. |
| `CPU ONLY` | Fits in system RAM on CPU. |
| `TIGHT FIT` | Barely fits — close other heavy apps first. |
| `TOO BIG` | Exceeds available PC memory. |
| `CPU NOW · GPU-READY` | Runs on CPU today; fits VRAM with a GPU build. |
| `NEEDS GPU BUILD` | Too big for RAM alone; a GPU build can split it. |
| `SIZE UNKNOWN` | File size could not be determined. |

Additional status labels: `INSTALLED`, `DOWNLOADING`, `NO DISK SPACE`, `LOGIN NEEDED`, `VISION MODEL`, `MoE`.

> [!NOTE]
> Fit tags are estimates based on file size and an 8k context window. Larger contexts use more memory.

## Performance

Measured on a laptop with an RTX 5050 (8 GB), Core 7 240H, and 16 GB RAM (plugged in, 12B model, 6.2 GB IQ4_XS):

| Engine | Writing replies | Reading prompts |
| :--- | ---: | ---: |
| **CUDA** | **~30 tok/s** | **~985 tok/s** |
| Vulkan | ~20 tok/s | ~145 tok/s |
| CPU only | ~5.6 tok/s | ~27 tok/s |

Run `code-llm -bench` to measure your own PC.

## Commands

| Command | Description |
| :--- | :--- |
| `code-llm` | Interactive hub launcher (unified Web UI + `/v1` API, model picker, diagnostics, updates) |
| `code-llm -chat` | Starts/reattaches the unified background studio and opens the browser |
| `code-llm -code` | Starts/reattaches the same unified server headlessly (no browser tab) |
| `code-llm -restart` | Cleanly restarts the background server and local helper |
| `code-llm -bench` | Benchmarks GPU vs. CPU speed on a local model |
| `code-llm -status` | Shows framed live status card (model, backend, flags, RAM, KV cache, ComfyUI) |
| `code-llm -doctor` | Runs environment diagnostics (Git, GitHub, Python, GPU DLLs, disk, ports, profile) |
| `code-llm -update` | Forces an immediate GitHub build check and update |
| `code-llm -stop` | Saves KV slot cache and shuts down background services |
| `code-llm -delete` | Deletes a local model after confirmation |
| `code-llm -moe` | Selects the first local `30b` or `moe` model |
| `code-llm -verbose` | Opens server window with full console output |
| `code-llm -noUpdate` | Skips the automatic GitHub build check on launch |
| `hf-get <url> [name]` | Downloads a direct `.gguf` link (and adds to Ollama if installed) |

`code-llm` automatically checks for the latest SL Multitasker build on launch (skipping `-stop`, `-status`, `-doctor`, `-delete`, and `-noUpdate`, or when `SL_NO_UPDATE=1` is set). Updates preserve your models, `models.ini`, `device-profile.json`, `studio-config.json`, cache, and presets.

## Keyboard shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` | Open **Command Palette** (tabs, scripts, templates, characters, image history, themes) |
| `Ctrl+Shift+F` | Open **Search in files** in Coding |
| `Ctrl+Shift+T` | Open **Prompt Templates** |
| `Ctrl+Enter` | Generate image in Images tab |
| `Ctrl+S` | Save active file in Coding (opens diff preview) |
| `?` | Show the in-app shortcuts sheet |

## Use it in your editor

Start a model with `code-llm -code` and configure any OpenAI-compatible tool (Zed, Continue, Cursor, etc.):

| Setting | Value |
| :--- | :--- |
| Base URL | `http://localhost:8080/v1` |
| API key | Any text (e.g. `not-needed`) |
| Model | The name shown by `code-llm -status` |

## Privacy & Data

- All local servers bind strictly to `127.0.0.1` (localhost only).
- Chats, characters, libraries, gallery favorites, prompt templates, and preferences stay in your browser (`sl_multitasker_*` keys; legacy `strata_*` browser data migrates automatically on first load).
- Optional API keys (Hugging Face, Civitai, GitHub) are stored locally in `studio-config.json` and never echoed back to the browser.
- Online model search/identification connects only when you search or click Identify.

## Project structure

```text
├── install.ps1                    Installer and updater
├── start-llama.ps1                code-llm launcher
├── studio.py                      Local Python helper (models, ComfyUI, coding, stats)
├── server.js                      Preview/static server & optional LLM proxy
├── comfy_nodes/sl_relay/          Fast image engine, a node for ComfyUI
├── OLLAMA-HF-IMPORTER.bat         Menu-based model importer
├── webui/
│   ├── index.html                 App shell, themes, task progress HUD, modals
│   ├── studio-extensions.js       Characters, packs, libraries, telemetry & SVG logo
│   ├── studio-models.js           HF/local models, fit tags, downloads & PC sparklines
│   ├── studio-comfy-families.js   Base-model families & prompting guides
│   ├── studio-comfy-tools.js      LoRA/ControlNet/inpaint compiler & PNG metadata
│   ├── studio-comfy-graph.js      Interactive SVG node graph editor
│   ├── studio-comfy.js            ComfyUI studio, gallery, enhance & A/B compare
│   ├── studio-sources.js          Civitai, HF Image & GitHub search UI
│   ├── studio-coding.js           Coding IDE, diff, terminal, Git & quick actions
│   └── studio-qol.js              Command palette, themes, audio, templates & DnD
├── docs/
│   ├── sl-multitasker-hero.jpg    Hero illustration
│   ├── sl-multitasker-pipeline.jpg Pipeline overview graphic
│   └── screenshot.jpg             Legacy interface screenshot
└── tests/                         Unit tests (npm test)
```

## Development & Tests

```bash
npm run lint
npm test
```

## Troubleshooting

<details>
<summary><b>GPU is not being used</b></summary>

Check that `ggml-cuda.dll` exists in `C:\Tools\llama-cpp` (for NVIDIA). If missing, run `code-llm -stop`, remove `llama-server.exe`, and re-run the installer.

</details>

<details>
<summary><b>ComfyUI models don't show up or won't start</b></summary>

Open **Images** → click **Rescan PC** to locate your `ComfyUI_windows_portable` folder and verify the selected launcher (`run_nvidia_gpu.bat` by default). Check the **Console log** drawer if startup fails.

</details>

<details>
<summary><b>UI looks stale after an update</b></summary>

Click **Hard reload** in the top-right HUD bar to clear cached UI assets without touching your chats, characters, libraries, or preferences.

</details>

## Built with

[llama.cpp](https://github.com/ggml-org/llama.cpp) · [ComfyUI](https://github.com/comfyanonymous/ComfyUI) · [aria2](https://aria2.github.io/) · [Hugging Face](https://huggingface.co/) · [Ollama](https://ollama.com/) (optional)

## License

[MIT](LICENSE). llama.cpp, ComfyUI, aria2, and downloaded models have their own licenses.
