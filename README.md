<div align="center">

# SL Multitasker

**A local AI studio for Windows.**  
Chat with language models, make images and video with ComfyUI, and work on code, all in one window on your own PC.

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-38bdf8?style=flat-square)
![Engine](https://img.shields.io/badge/engine-llama.cpp-2ee59d?style=flat-square)
![Images](https://img.shields.io/badge/images-ComfyUI-2ee59d?style=flat-square)
![API](https://img.shields.io/badge/API-OpenAI%20compatible-a78bfa?style=flat-square)
[![License](https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square)](LICENSE)

[Features](#features) · [Install](#install) · [Quick start](#quick-start) · [Images](#images) · [3D](#3d) · [Coding](#coding) · [Commands](#commands) · [Privacy](#privacy-and-data) · [Troubleshooting](#troubleshooting)

<br>

<img src="docs/sl-multitasker-hero.jpg" alt="Illustration of the SL Multitasker workspace" width="880">

</div>

---

SL Multitasker is a launcher and a browser interface for [llama.cpp](https://github.com/ggml-org/llama.cpp), which runs language models, and [ComfyUI](https://github.com/comfyanonymous/ComfyUI), which makes images. It finds the models you already have, tells you which new ones fit your PC, and runs them locally.

<div align="center">
  <img src="docs/screenshot.jpg" alt="The Images tab of SL Multitasker, with tabs for Chat, Characters, Libraries, Coding, Models and PC usage" width="840">
</div>

## Features

| Tab | What you can do |
| :--- | :--- |
| **Chat** | Stream replies, set how much the model thinks, regenerate and switch between versions, compare two setups side by side in the **Arena**, and let your model [search the web](#web-search-in-chat). |
| **Characters** | Use the built-in characters or write your own. Import SillyTavern cards (`.png` or `.json`) and share character packs. |
| **Libraries** | Attach PDF, Office, text and code files to one character or to every chat. The app [looks up the relevant parts](#documents-and-memory) for each message. |
| **Images** | Generate, edit and enlarge images with ComfyUI, up to 4K, and animate them. See [Images](#images). |
| **3D** | Make 3D models from an image, a text or shapes, import them, find free ones, and export for Blender or 3D printing. See [3D](#3d). |
| **Coding** | Open a project folder with an editor, AI chat, terminal, preview and Git. See [Coding](#coding). |
| **Models** | Search Hugging Face, Civitai and GitHub. Chat, image and video results show whether they [fit your PC](#fit-tags), and the best fits come first. **Animation / Video** shows only video models, and a style such as Anime, Realistic or 2.5D narrows them down. Downloads can resume and are checked. |
| **PC usage** | Watch CPU, RAM, GPU, VRAM, temperature, power, disk and tokens per second live. |

Across all tabs you also get a command palette (`Ctrl+K`), prompt templates, drag and drop, 12 visual styles, a **Free VRAM** button, and progress for downloads and running jobs in the top bar. A tour lets new users try each tab, Tabby the cat gives tips on what you are doing, and **What's new** lists the changes after each update. Every tab has its own colour, and a tab that is working fills up in the sidebar, so you can see what is running from anywhere. Prefer one colour for everything? Pick it in **Prefs**.

## Install

**Requirements:** Windows 10 or 11, and [Python 3](https://www.python.org/downloads/) (for Models, Images, 3D, Coding and PC usage). [Git](https://git-scm.com/download/win) is optional and makes updates quicker.

**For images:** a ComfyUI installation, such as the portable Windows version. The app finds it but doesn't install it. A graphics card isn't required for chat, but it makes everything much faster.

There are two ways to use SL Multitasker. Both run the same studio with the same models, and you can have both.

| | Windows app | `code-llm` command |
| :--- | :--- | :--- |
| **Get it** | [Download the installer](https://github.com/cortinovisleonardo-del/local-ai-studio-stack/releases/latest/download/SL-Multitasker-setup.exe) and open it | Run the command below |
| **Start it** | From the Start menu | `code-llm` in a terminal |
| **Window** | Its own window, and an icon next to the clock | A window of Edge, Chrome or Brave |
| **Update it** | Checks when it starts. Later: **Install update** in the top bar, or right-click the icon | Checks when it starts, or `code-llm -update` |
| **Remove it** | Windows **Settings > Apps** | Delete `C:\Tools\llama-cpp`. Your downloaded models are in its `models` folder, and your 3D models in `3d-models` |

### Windows app

The installer isn't signed, so Windows may warn about an unknown publisher. Click **More info**, then **Run anyway**. If the engine isn't on your PC yet, the app offers to set it up when it first opens.

- **Closing the window** keeps models, downloads and images running. Click the cat next to the clock to open it again, or right-click it to restart, update or quit. Quitting stops everything.
- **Already using `code-llm`?** The app copies your chats, characters, libraries and settings the first time it opens. From then on, `code-llm` opens the app instead of a browser window, so there is one set of chats.
- **Uninstalling** the app leaves `C:\Tools\llama-cpp` and `code-llm` in place. `code-llm` then opens its browser window again, with the chats from before the app. To keep newer ones, export a snapshot in **Prefs** first.

### `code-llm` command

Run this in PowerShell or Command Prompt:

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

1. Open **SL Multitasker** from the Start menu, or run `code-llm -chat`.
2. Pick one of your models at the top of **Chat**.
3. No models yet? Open **Models**, search, and download one tagged `FULL GPU`.
4. For images, open **Images**. The app looks for ComfyUI on your PC and lists the image models it finds. If it finds nothing, click **Rescan PC**.

`code-llm` opens the Windows app if you installed it, and otherwise a window of Edge, Chrome or Brave. Add `-systemBrowser` to use your default browser instead.

The first time you open the app, a tour shows you around. You do each step yourself or skip it, and the advice fits your graphics card, memory and models. After an update, **What's new** opens once instead. To see either one again, click **What's new** in the top bar. In **Prefs** you can keep both from opening by themselves, until the next update or until you turn them back on. Tabby, the cat in the sidebar, gives tips: click it for another one, or turn it off there or in **Prefs**.

GGUF models in Ollama, your Downloads folder and `C:\Tools\llama-cpp\models` are found automatically.

## Web search in Chat

Click **Web** under the message box. Your model then decides when to search and which pages to read, and the reply lists its searches and sources. It is off until you turn it on.

- The first time, it downloads [ddgs](https://github.com/deedy5/ddgs) (about 10 MB, into the `web-search` folder), which asks several public search engines and needs no account. It needs Python 3.10 or newer.
- Search engines sometimes block automatic searches for a while. The reply then says so, and trying again later usually helps.
- The model has to support tools, as most recent ones do. Small models can still misread a page, so check the sources when it matters.
- Up to about half of the context is kept free for web pages and the reply, so long chats are shortened sooner while **Web** is on.
- Your model can only open pages from the search results or links you wrote yourself.

## Voice in Chat

Click the microphone next to **Send** and talk. The reply is read aloud while your model still writes it, and everything you both say stays in the chat as text.

- **Interrupt it by talking.** The reply stops, and your model is told how much of it you heard. Short sounds such as "yeah" or "mhm" don't stop it, and saying "stop" just makes it quiet. If you were only pausing, the two halves of your sentence become one message.
- **Languages:** 24 European languages, including English and Italian. There is nothing to set, and you can switch in the middle of a chat.
- **Voices:** ten built-in voices, plus optional zero-shot `.wav` voice cloning via **Pocket TTS** or **Chatterbox Turbo** when installed. Each character remembers its voice and engine.
- Speech runs on the processor with Supertonic 3 so the graphics memory stays free for the chat model. Your voice never leaves the PC.
- The first time, it downloads about 650 MB into the `voice` folder: [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache 2.0), [Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) for listening (CC BY 4.0) and [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) for speaking (OpenRAIL-M). It needs Python 3.10 or newer.
- Thinking is off during a voice chat, because it would be a long silence. If the app interrupts itself, use headphones.

## Documents and memory

**Documents.** In Chat, click **+** and **Add documents**, or drop files on the chat. Only that chat reads them. To use them elsewhere, open **Libraries**, where they are kept.

- PDF, Word, Excel, PowerPoint, OpenDocument, RTF, EPUB and email files work, as well as text, code, and images (`.png`, `.jpg`, `.webp`, etc.). Scanned PDFs and images extract text via Kreuzberg OCR or your loaded local vision model (can be toggled in **Libraries**).
- A short document is read whole. From a long one, the model gets up to 10 fitting passages for each message, so it can miss things when you ask for a summary of a whole book. A larger context helps.
- Numbers in a reply, such as [1], open the passage it used. Small models sometimes leave them out. **Looked in your files** under the reply then lists everything the model was given.
- The first PDF or Office file asks for one download of about 180 MB, into the `documents` folder: [Kreuzberg](https://pypi.org/project/kreuzberg/) to read files, and [Bekko](https://huggingface.co/hotchpotch/bekko-embedding-v1-a25m), a small model that finds passages by meaning in over 100 languages. Bekko runs on the processor and leaves memory after 10 idle minutes. It needs Python 3.10 or newer.

**Memory.** A few seconds after a reply, the loaded model notes lasting facts you mentioned about yourself, and later chats can use them. New ones show under the reply with **Undo**. **+ > Memory** lists them all, to change, delete, or turn off. Characters in the Roleplay, Companions and Adventure categories each keep their own.

## Images

There are four workflow tabs plus a toggleable **ComfyUI Mirror** canvas (`G`): **Studio** (a normal form), **Animate / Video**, **Music**, and **Workflow JSON**.

- **ComfyUI Mirror (`G`):** toggle between any form mode (**Studio**, **Animate / Video**, or **Music**) and a full dark LiteGraph node canvas. Every change stays synced live in both directions, and the canvas supports dragging bezier wires to add compatible nodes, double-click quick node search, bypass (`Ctrl+B`) / mute (`Ctrl+M`), box marquee selection, a live minimap, live green execution progress highlights, and a corner output peek.
- **Create and edit:** text to image, image to image, inpainting with a mask brush, **Qwen-Image Edit** reference editing, LoRAs, ControlNet, upscaling (including 1-step **SeedVR2** restoration with BlockSwap), ADetailer passes for faces and hands, and **ACE-Step 1.5** local music generation (**Music** mode). ADetailer needs the ComfyUI Impact Pack and Impact Subpack.
- **Help with prompts:** tag autocomplete once you add a tag list, a prompting guide and recommended settings for each model type, and **Enhance prompt**, which rewrites a short idea with your local language model.
- **Compare and reuse:** a searchable gallery (images, videos and audio), a side-by-side slider, X/Y plots, and settings read back from ComfyUI images. Drop a PNG on the tab to load its settings, or hold **Shift** to use it as the starting image.
- **Animate / Video:** simple camera motion in the browser, which needs no video model, AI video from a picture or text with sound, optional **TeaCache**/**MagCache**/**EasyCache** step caching, and optional **SeedVR2** video upscaling. See [Video models](#video-models).

The app recognises Illustrious, NoobAI, Pony, SDXL, Anima, MOSS Image, Krea 2, **FLUX.2 Klein**, **Z-Image-Turbo**, **Qwen-Image**, Flux, SD 3.5 and SD 1.5 models. Anima, MOSS Image, Krea 2, FLUX.2 Klein, Z-Image-Turbo and Qwen-Image each pick their matching text encoder automatically. You can also toggle **SageAttention** in Models → Sources → Config when launching ComfyUI.

> [!IMPORTANT]
> New images and videos are temporary until you click **Save**. ComfyUI deletes unsaved ones when it restarts. Saved files go to ComfyUI's `output` folder. To save several at once, use **Select**.

### Video models

Choose one under **Video engine** in **Animate / Video**. Its files are one download, offered there. The video follows the shape of your picture, and longer videos are made as scenes of up to 5 seconds that are joined.

| Video model | What it does | Download |
| --- | --- | --- |
| [LTX-2.5](https://huggingface.co/Lightricks/LTX-2.5) | Makes the picture and the sound together | 26 GB |
| [Wan 2.2 5B](https://huggingface.co/Comfy-Org/Wan-2.2) Turbo | 4 steps, no sound | 17 GB |
| Wan 2.2 5B | The original, 20 steps, no sound | The same files, without the small Turbo one |

They need a recent ComfyUI (tried with 0.50). These settings haven't been timed on a home PC yet. After your first video, the app shows about how long the next one takes. On cards with 8 GB, start with **Small**, and with 16 GB of memory, close other apps before you use LTX-2.5.

**Styles:** **Find styles** opens Models with the style add-ons (LoRAs) made for your video model. Download one, then choose it under **Style**. Most need their trigger word in the prompt, which you can add with one click below it.

You can still use your own files for LTX-Video, Wan, Stable Video Diffusion and AnimateDiff, under **With your own model files**.

### Engines

The Images tab shows what most pictures need: prompt, checkpoint, shape, final size and engine. Steps, CFG, seed, sampler and VAE are under **Fine-tuning**, and recommended settings are under **Tips and settings for this model**. Starting, stopping and scanning ComfyUI is in the **ComfyUI** menu, and loading or exporting workflows is in **Files**.

**Engine** decides how an image is drawn.

| Engine | Best for | Works with |
| :--- | :--- | :--- |
| **Turbo (4K)** | Large, detailed images in seconds | Illustrious, NoobAI, Pony and other SDXL models |
| **Fast** (default) | Everyday use, image to image and inpainting | The same models, plus Anima, MOSS Image and Krea 2 |
| **Classic** | Everything else, including ControlNet | Every supported model |

If an engine can't handle a job, the app uses the next one down and says so under **Engine**. Flux, SD 3.5, SD 1.5 and ControlNet are untested with Fast, so they use Classic. You can try Fast on them with **Fast, also on untested models and ControlNet**.

The engines are a small ComfyUI node that the app copies into `custom_nodes` when it starts ComfyUI. If the app asks for a restart of ComfyUI, do it once.

### Turbo, Make 4K and Fix hands

**Turbo** settles the picture in three steps at normal size, then enlarges it twice and adds detail with one step each time. It ignores the negative prompt, steps, CFG and sampler, and it can't inpaint or use ControlNet.

It needs one download of about 400 MB, offered under **Engine**: the [DMD2](https://github.com/tianweiy/DMD2) speed LoRA and the small [TAESDXL](https://github.com/madebyollin/taesd) decoder. **DMD2 is licensed for non-commercial use only (CC BY-NC 4.0).**

**Make 4K**, under a finished image, enlarges it and adds fine detail while keeping the picture. It works on images from any model, but an SDXL-type model has to do the 4K pass. Choosing Turbo with a model such as Anima does both in one go: Fast draws the image, then the SDXL-type model takes it to 4K.

**Fix hands** is off by default. It finds hands in the 4K picture and redraws them, which can repair fingers that the 4K step split in two. It has limits:

- It misses some hands and can't remove a sixth finger.
- It can draw knuckles on a palm, so check the result.
- It only appears when ComfyUI has the Impact Subpack and a hand detector, such as `hand_yolov8s.pt`.

### Image speed

All times are from one laptop with an RTX 5050 (8 GB). Other cards haven't been measured.

**Turbo**, 3488×2384, from click to finished:

| Situation | Time |
| :--- | ---: |
| Normal use, also with a new prompt | 8 to 10 s |
| First image after a restart | about 39 s |
| After adding a LoRA | about 28 s |
| Fix hands, for one or two hands | adds 2 to 7 s |

**Fast** compared with Classic, with the model already loaded:

| Job | Model | Classic | Fast |
| :--- | :--- | ---: | ---: |
| New image, 1248×1888, 28 steps | Illustrious | 57 s | **23 s** |
| | Anima | 140 s | **39 s** |
| | MOSS Image | 131 s | **37 s** |
| Image to image, 1024×1024 | Illustrious | 25 s | **11 s** |
| | Anima | 59 s | **19 s** |
| | Krea 2 Turbo | 37 s | **17 s** |

<details>
<summary>How the engines work</summary>

**Fast** drafts the image on a small canvas, where the first steps are cheap, and finishes it at full size in a few steps. That is why a small width and height can still give a large picture (**Final size**). Inpainting keeps the size of your image and leaves everything outside the mask as it was.

**Turbo** draws on a normal canvas first, then at about 2.6 megapixels, then at 4K. On the large canvases, the inner layers look at the picture at half size first. This keeps faces, hands and legs right, and reusing that result saves time.

The few-step sampling comes from DMD2. Thinning the attention at large sizes is known from HiDiffusion and ToDo, and taking coarse shapes from a smaller version of the picture is related to FreeScale and FAM Diffusion. This app adds the growing between steps, the second look inside a single step, and keeping the model's weights on the card while it draws.

The code is in [`comfy_nodes/sl_relay`](comfy_nodes/sl_relay): `relay.py` is Fast, `turbo.py` and `resident.py` are Turbo.

</details>

## 3D

- **Build:** add shapes and models to a scene, then move, turn, resize and color them. Undo works for all of it.
- **Import:** GLB, glTF, OBJ, STL, PLY, FBX, 3MF, or a zip with the textures. Drop the files on the tab or click **Import a file**.
- **Library:** everything you import, make or save is kept as a GLB file in the `3d-models` folder.
- **Find:** search free CC0 models from [Poly Haven](https://polyhaven.com).
- **Export:** GLB with colors and textures, STL with a size in millimetres, or OBJ with the shape only.
- **Image to model:** choose a picture, or click **Make 3D** under an image in Images.
- **Text to model:** describe one thing. The image model you choose draws it first, and that picture becomes the 3D model.

Image to model and Text to model need a recent ComfyUI (0.45.5 or newer is recommended) and a download of about 9 GB, offered in the tab. Another 3D model adds 5 to 7 GB, because they share some files.

| 3D model | What it does |
| --- | --- |
| [TRELLIS.2 Turbo](https://huggingface.co/voyager-so/TRELLIS.2-Turbo) | The quickest: 4 steps for each pass of the shape. The default |
| [TRELLIS.2](https://huggingface.co/Comfy-Org/TRELLIS.2) | The original, with up to 20 steps for each pass |
| [Pixal3D](https://huggingface.co/Comfy-Org/Pixal3D) | Made to follow the picture closely. Needs the most memory |

| Detail | What it does |
| --- | --- |
| **Fast** | Skips the detail pass. The default on cards with 8 GB or less |
| **Standard** | Adds the detail pass. The default on larger cards |
| **High** | Uses a finer grid. It probably needs more than 8 GB of graphics memory |

These settings haven't been timed on a home PC yet. After your first model, the tab shows how long yours took. The sides that the picture doesn't show are guessed.

## Coding

Open a project folder to get a file tree, a tabbed editor, text search, a live HTML/CSS/JS preview, Git (stage, commit, branch, discard), and an AI chat whose changes you can apply with one click. **Test**, **Lint**, **Build** and **Dev** buttons appear when your project has npm scripts with those names, and the terminal offers its other scripts and `pytest` as one-click commands.

You see a diff before a file is saved, and terminal commands ask before they run. The editor can only reach files inside the folder you opened. Terminal commands start in that folder but run with your normal Windows permissions, so read them before you confirm.

### Coding agent

With a folder open, the AI chat uses [Pi](https://pi.dev), a free coding agent, on the model you have loaded. Say what you want changed. Pi looks through the folder by itself and lists its steps in a progress map, one per file. Then it works on one file at a time, and the editor opens the one it is on. The chat shows each file change and command before it happens. Nothing is saved or run until you click **Save** or **Run**. The first time, the app offers to install Pi. To chat without the agent, pick **Local model, chat only** above the chat.

In a terminal, `code-llm -agent` opens Pi for the current folder.

> [!WARNING]
> In a terminal, Pi changes files and runs commands without asking each time. In both places, commands run with your normal Windows permissions. Commit your work to Git first.

What makes a local agent quick:

- **A model that fits your graphics card completely.** On an 8 GB card, try [Ornith 1.5 9B](https://huggingface.co/ornith-ai/Ornith-1.5-9B-GGUF) (Q4_K_M, 5.8 GB), or a Sparse MoE like **Qwen3-Coder-Next** / **DeepSeek V3.2** on larger RAM/VRAM setups.
- **MTP & KV cache.** The app turns on MTP and `--jinja` tool-calling support when supported by your `llama-server` build. Under **Context** in Chat you can also switch KV cache precision (`f8_e4m3`, `q8_0`, `q4_0`, or `turbo4`) to fit larger context windows in VRAM.
- **MCP tools.** Click **MCP** above the Coding chat to connect local stdio tools (like `docling-mcp` or `context7`) or loopback HTTP MCP servers; Pi asks before every MCP tool execution.
- **Less thinking.** Open **Reply settings** at the top and set **Thinking** to Off or Compact. In a terminal, press `Shift+Tab`.

The agent needs a 48k context, so the app raises it for the model you use. If that makes a larger model slow, lower it again in Chat or use a smaller model.

### Cloud AIs in the coding chat

The chat uses your local model unless you pick another AI above it. Click **Link AIs** to add one:

| AI | How to link it |
| :--- | :--- |
| ChatGPT plan | Sign in with ChatGPT. Uses your plan's own limits, with no API bill. |
| OpenAI, Anthropic (Claude), Google Gemini, xAI Grok, Mistral, DeepSeek, Groq | Your own API key from that company. |
| OpenRouter | Sign in, or an API key. One account for models from most companies. |
| Other | The address of any OpenAI-compatible service, and its key if it needs one. |

API keys are billed by each company, separately from subscriptions such as Claude Pro or Google AI Pro, which can't be used in other apps this way. The model list comes from the company itself, so new models show up without an app update.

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
> Fit tags are estimates based on file size and an 8k context window. Larger contexts use more memory. For image and video models they count the main model only. An add-on (LoRA) goes by the usual 4-bit version of the model it needs.

## Chat speed

Measured on a laptop with an RTX 5050 (8 GB), Core 7 240H and 16 GB RAM, plugged in, with a 12B model (6.2 GB, IQ4_XS):

| Engine | Writing replies | Reading prompts |
| :--- | ---: | ---: |
| **CUDA** | **~30 tok/s** | **~985 tok/s** |
| Vulkan | ~20 tok/s | ~145 tok/s |
| CPU only | ~5.6 tok/s | ~27 tok/s |

Run `code-llm -bench` to measure your own PC.

### Speed up a model

In **Models**, click **Speed up** on a model, or **Speed up all**. The app tries each way to write several words ahead, times it on your PC, and keeps the fastest. Your model still checks every word, so the quality stays the same. You can stop the test at any time, and nothing changes for the model being tested.

| Way to write ahead | Which models | What to expect |
| :--- | :--- | :--- |
| **DFlash, DSpark or Eagle3 add-on** | Models that have one on Hugging Face. A finetune can use its original's add-on, with a smaller gain. | The largest gain, if the add-on also fits on your graphics card |
| **MTP** | Models with it built in | A good gain, with no download |
| **A small model** | Large models, when you also have a much smaller one with the same word list | Varies |
| **Repeated text** | Every model | Helps only when a reply repeats earlier text, such as code being edited |

If nothing is faster, the model keeps its normal settings. Add-ons are saved in `models/speed-ups` and are deleted when no model uses them.

## Commands

| Command | Description |
| :--- | :--- |
| `code-llm` | Opens the launcher menu. It shows live whether the app is running and which model is loaded. Use the arrow keys and Enter, or press a row's number |
| `code-llm -chat` | Starts the app, or reconnects to it, and opens its window |
| `code-llm -code` | Does the same without opening a window |
| `code-llm -restart` | Cleanly restarts the background server and local helper |
| `code-llm -agent` | Opens the coding agent Pi in the current folder, on your local model |
| `code-llm -bench` | Benchmarks GPU vs. CPU speed on a local model |
| `code-llm -status` | Shows the current status (model, engine, flags, RAM, chat cache, helper, ComfyUI) |
| `code-llm -doctor` | Runs environment diagnostics (Git, GitHub, Python, GPU DLLs, disk, ports, profile) |
| `code-llm -update` | Forces an immediate GitHub build check and update |
| `code-llm -stop` | Saves KV slot cache and shuts down background services |
| `code-llm -delete` | Deletes a local model after confirmation |
| `code-llm -moe` | Selects the first local `30b` or `moe` model |
| `code-llm -systemBrowser` | Opens the app in your default browser |
| `code-llm -verbose` | Opens server window with full console output |
| `code-llm -noUpdate` | Skips the automatic GitHub build check on launch |
| `hf-get <url> [name]` | Downloads a direct `.gguf` link (and adds to Ollama if installed) |

`code-llm` automatically checks for the latest SL Multitasker build on launch (skipping `-stop`, `-status`, `-doctor`, `-delete`, and `-noUpdate`, or when `SL_NO_UPDATE=1` is set). Updates preserve your models, `models.ini`, `device-profile.json`, `studio-config.json`, cache, and presets.

## Keyboard shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` | Open **Command Palette** (tabs, scripts, templates, characters, image history, themes) |
| `Ctrl+P` | Open a file or symbol in Coding |
| `Ctrl+Shift+F` | Open **Search in files** in Coding |
| `Ctrl+Shift+T` | Open **Prompt Templates** |
| `Ctrl+Shift+A` | Open the **Arena** to compare two chat setups |
| `Ctrl+Shift+X` | Open the **X/Y plot** for images |
| `Ctrl+Z` | Undo the last deleted or cleared item |
| `Ctrl+Enter` | Generate image in Images tab |
| `Ctrl+S` | Save active file in Coding (opens diff preview) |
| `?` | Show the in-app shortcuts sheet |

Most of these can be changed in the app: press `?`.

## Use it in your editor

Start a model with `code-llm -code` and configure any OpenAI-compatible tool (Zed, Continue, Cursor, etc.):

| Setting | Value |
| :--- | :--- |
| Base URL | `http://localhost:8080/v1` |
| API key | Any text (e.g. `not-needed`) |
| Model | The name shown by `code-llm -status` |

## Privacy and data

- The app, its helper and ComfyUI (when the app starts it) only accept connections from your own PC (`127.0.0.1`).
- Chats, memories, characters, libraries and preferences are stored on your PC, in the browser profile of the app's window (`%LOCALAPPDATA%\io.github.slmultitasker` for the Windows app, `%LOCALAPPDATA%\SLMultitasker` for `code-llm`). Your default browser has its own separate data.
- Keys and sign-ins for Hugging Face, Civitai and GitHub are optional. They are stored unencrypted in `studio-config.json` on your PC.
- Keys and sign-ins for the cloud AIs in Coding are stored in the same file, encrypted by Windows so that only your Windows account on this PC can read them.
- The app goes online to check for updates when it starts, and to search, look up and download models. **Find** in 3D loads its results and preview pictures from Poly Haven. With **Web** on in Chat, the search words your model writes go to search engines such as DuckDuckGo, Yahoo and Startpage, and the sites it reads see your IP address. Chats and prompts stay on your PC unless you connect the app to a cloud agent or to a server elsewhere, or pick a cloud AI in Coding. A cloud AI gets your question, that coding chat, the open file and any pinned files (and the Git diff for **Review diff**).

## Development

The interface is plain JavaScript with no build step. With Node.js 22 or newer:

```bash
npm install
npm run lint
npm test
```

`npm start` serves the interface on port 3000 without the Windows launcher, for working on its look. Unlike the app itself, this server is reachable from other devices on your network.

The Python tests need no graphics card or ComfyUI, but `test_relay_canvas.py` needs PyTorch. Run one with, for example, `python tests/test_unsaved_outputs.py`.

The Windows app is in [`desktop`](desktop), made with [Tauri](https://tauri.app/). On Windows with Rust, `npx @tauri-apps/cli build` in that folder makes the installer. GitHub builds and tries it on a clean machine after each change, and publishes it when the version in `desktop/Cargo.toml` goes up.

Every update that people will notice gets an entry at the top of `webui/studio-changelog.js`; the steps are at the top of that file. `npm test` fails when the interface version has no entry.

<details>
<summary>Project structure</summary>

```text
├── install.ps1                    Installer and updater
├── start-llama.ps1                The code-llm launcher
├── desktop/                       The Windows app: window, tray icon, installer
├── studio.py                      Local helper: models, ComfyUI, coding, PC usage
├── coding_ai.py                   Cloud AI links for the Coding chat
├── pi-agent.js                    Tells the coding agent Pi about your models
├── speedup.py                     Speed test that finds the fastest settings for a model
├── models_3d.py                   3D library and Poly Haven
├── web_search.py                  Web search for Chat
├── documents.py                   Reads documents and finds passages by meaning
├── voice_chat.py                  Listening and speaking for voice conversations
├── server.js                      Development server for the interface
├── OLLAMA-HF-IMPORTER.bat         Menu for importing models
├── comfy_nodes/sl_relay/          Fast and Turbo engines, a node for ComfyUI
├── webui/
│   ├── index.html                 App shell and chat
│   ├── fonts/                     Gabarito, the heading typeface (SIL Open Font License)
│   ├── studio-styles.css          Visual styles
│   ├── studio-markdown.js         Formats replies and colours code
│   ├── studio-extensions.js       Characters, packs, libraries and memory
│   ├── studio-models.js           Models, fit tags, downloads and PC usage
│   ├── studio-picks.js            Recommended models
│   ├── studio-safety.js           Labels for censored and uncensored models
│   ├── studio-sources.js          Civitai, Hugging Face and GitHub search
│   ├── studio-comfy.js            Images tab and gallery
│   ├── studio-3d.js               3D tab
│   ├── studio-web.js              Web search in Chat
│   ├── studio-voice.js            Voice conversations in Chat
│   ├── vendor/                    three.js, the 3D viewer (MIT), and its Draco decoder (Apache 2.0)
│   ├── studio-comfy-families.js   Model types and prompting guides
│   ├── studio-comfy-tools.js      Builds the ComfyUI workflows, reads PNG data
│   ├── studio-comfy-graph.js      Node Graph editor
│   ├── studio-comfy-animate.js    Animate / Video
│   ├── studio-coding.js           Coding tab
│   ├── studio-qol.js              Command palette, styles, templates, shortcuts
│   ├── studio-changelog.js        What each update brings, shown in What's new
│   ├── studio-buddy.js            Tabby the cat and its tips
│   ├── studio-guide.js            What's new window and the tour
│   └── studio-app.js              What the page does differently in the Windows app
├── docs/                          Pictures for this README
└── tests/                         JavaScript and Python tests
```

</details>

## Troubleshooting

<details>
<summary><b>GPU is not being used</b></summary>

Check that `ggml-cuda.dll` exists in `C:\Tools\llama-cpp` (for NVIDIA). If missing, run `code-llm -stop`, remove `llama-server.exe`, and re-run the installer.

</details>

<details>
<summary><b>ComfyUI models don't show up or won't start</b></summary>

Open **Images** → click **Rescan PC** to locate your `ComfyUI_windows_portable` folder and verify the selected launcher (`run_nvidia_gpu.bat` by default). If startup fails, open **Startup Log**.

</details>

<details>
<summary><b>Turbo or Fast isn't used</b></summary>

The line under **Engine** says why. The usual reasons are a model type the engine doesn't support, the missing Turbo download, or a ComfyUI that was started before the engine was installed. For the last one, restart ComfyUI once.

</details>

<details>
<summary><b>An image has disappeared</b></summary>

Images are temporary until you click **Save**, and ComfyUI deletes unsaved ones when it restarts. They can't be brought back, but you can generate them again with the same settings and seed.

</details>

<details>
<summary><b>UI looks stale after an update</b></summary>

Click **Hard reload** in the top-right HUD bar to clear cached UI assets without touching your chats, characters, libraries, or preferences.

</details>

## Built with

[llama.cpp](https://github.com/ggml-org/llama.cpp) · [ComfyUI](https://github.com/comfyanonymous/ComfyUI) · [Tauri](https://tauri.app/) · [aria2](https://aria2.github.io/) · [DMD2](https://github.com/tianweiy/DMD2) · [TAESDXL](https://github.com/madebyollin/taesd) · [three.js](https://threejs.org/) · [TRELLIS.2](https://github.com/microsoft/TRELLIS.2) · [Poly Haven](https://polyhaven.com) · [ddgs](https://github.com/deedy5/ddgs) · [Hugging Face](https://huggingface.co/) · [Ollama](https://ollama.com/) (optional)

## License

[MIT](LICENSE). llama.cpp, ComfyUI, aria2, DMD2 and downloaded models have their own licenses. DMD2, which Turbo uses, is for non-commercial use only. LTX-2.5 is under Lightricks' own license, which asks companies with a yearly revenue of $10 million or more for a paid one. Wan 2.2 is under Apache 2.0. The part of TRELLIS.2 that reads pictures, DINOv3, is under Meta's [DINOv3 License](https://ai.meta.com/resources/models-and-libraries/dinov3-license/).
