<div align="center">

# ≡ STRATA

**A local AI studio for Windows.**
Find models that fit your PC, chat with them in the browser, and use them in your code editor.

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-38bdf8?style=flat-square)
![Engine](https://img.shields.io/badge/engine-llama.cpp-2ee59d?style=flat-square)
![GPU](https://img.shields.io/badge/GPU-NVIDIA%20CUDA-2ee59d?style=flat-square)
![API](https://img.shields.io/badge/API-OpenAI%20compatible-a78bfa?style=flat-square)
[![License](https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square)](LICENSE)

[Install](#install) · [Quick start](#quick-start) · [Fit tags](#fit-tags) · [Commands](#commands) · [Editor setup](#use-it-in-your-editor) · [Troubleshooting](#troubleshooting)

<img src="docs/strata-guide.gif" alt="STRATA 43-second walkthrough: what it is, how to install, and how it works" width="850">

<p><a href="docs/strata-guide.mp4?raw=true">Download HD MP4 (1.5 MB)</a> · <a href="docs/screenshot.jpg">View static screenshot</a></p>

</div>

---

STRATA puts a browser interface and a simple launcher on top of [llama.cpp](https://github.com/ggml-org/llama.cpp). Local models run on your own PC, and your chats stay in your browser.

## Features

| | |
| :--- | :--- |
| **Model search** | Search Hugging Face from the page. Every version is tagged by how well it fits *your* PC. |
| **One-click downloads** | Fast, resumable downloads with progress and integrity checks. |
| **Model switching** | Load and unload models from the chat, without going back to the terminal. |
| **GPU acceleration** | Uses your NVIDIA GPU. Models too big for it are split with RAM automatically. |
| **PC usage** | Live CPU, RAM, GPU, temperature, power and speed, plus a history of your last replies. |
| **Characters** | Chat with the included characters, create your own, or import character cards. |
| **Knowledge libraries** | Add text and code files as context for your chats. |
| **Editor support** | One OpenAI-compatible address for Zed, Continue and other tools. |
| **Cloud agents** | Use your own Mistral agents in the same interface. |

## Install

**You need:** Windows 10 or 11, [Git](https://git-scm.com/download/win), and [Python 3](https://www.python.org/downloads/) for the Models and PC usage tabs.

Run this in PowerShell or Command Prompt:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/cortinovisleonardo-del/local-ai-studio-stack/main/install.ps1 | iex"
```

Then **open a new terminal** so Windows finds the new commands.

<details>
<summary>What the installer does</summary>

1. Creates `C:\Tools\llama-cpp` and copies this project into it.
2. Scans your device (architecture, CPU, RAM, free disk, GPUs, and installed runtimes) and downloads the best llama.cpp build automatically: **CUDA** for NVIDIA, **ROCm/HIP** or **Vulkan** for AMD, **SYCL** or **Vulkan** for Intel, **OpenCL**/**Vulkan** for Windows on ARM64, or **CPU** as fallback. Re-running the installer automatically switches if your installed build doesn’t match your hardware.
3. Saves your hardware profile to `device-profile.json` so STRATA picks a fitting default context window and shows your active backend in the Models tab.
4. Downloads `aria2c` for fast downloads, if it is missing.
5. Creates the `code-llm` and `hf-get` commands and adds the folder to your user `PATH`.

Run it again to update STRATA (or pass `-Backend vulkan` / `-ForceReinstall` to override). It replaces the project files, so back up any you have edited. Your models and `models.ini` are kept.

</details>

## Quick start

1. Start the studio:

   ```powershell
   code-llm -chat
   ```

2. Pick a model by number, or press **Enter** to choose one in the browser.
3. No models yet? Open the **Models** tab, search, and download one tagged `FULL GPU`.
4. Choose it in the menu at the top of the page and start chatting.

STRATA also finds models you already have in Ollama, in your Downloads folder, and in `C:\Tools\llama-cpp\models`.

## Fit tags

| Tag | What it means |
| :--- | :--- |
| `FULL GPU` | Fits entirely in graphics memory. The fastest option. |
| `GPU + RAM` | Split between graphics memory and RAM. Works, but slower. |
| `CPU ONLY` | Fits in RAM and runs on the CPU. |
| `TIGHT FIT` | Barely fits. Close other apps first. |
| `TOO BIG` | Does not fit in this PC's memory. |
| `CPU NOW · GPU-READY` | Runs on the CPU today, and would fit on your GPU with a GPU build of llama.cpp. |
| `NEEDS GPU BUILD` | Too big for RAM alone. A GPU build could split it. |
| `SIZE UNKNOWN` | No usable file size was found. |

You may also see `INSTALLED`, `DOWNLOADING`, `NO DISK SPACE`, `LOGIN NEEDED`, `VISION MODEL` and `MoE`.

> [!NOTE]
> Tags are estimates based on file size and an 8k context. Longer contexts need more memory.

## Performance

Measured on a laptop with an RTX 5050 (8 GB), Core 7 240H and 16 GB of RAM, plugged in, with a 12B model (6.2 GB, IQ4_XS):

| Engine | Writing replies | Reading prompts |
| :--- | ---: | ---: |
| **CUDA** | **about 30 tok/s** | **about 985 tok/s** |
| Vulkan | about 20 tok/s | about 145 tok/s |
| CPU only | about 5.6 tok/s | about 27 tok/s |

Test your own PC with `code-llm -bench`. On a laptop, plug in the charger first: on battery, the same GPU ran at about half speed.

## Commands

| Command | What it does |
| :--- | :--- |
| `code-llm` | Asks for a mode and a model |
| `code-llm -chat` | Starts the background service (or reattaches instantly) and opens the browser |
| `code-llm -code` | Starts only the background API, for code editors |
| `code-llm -restart` | Cleanly restarts the background server and helper |
| `code-llm -bench` | Compares GPU and CPU speed for one model |
| `code-llm -status` | Shows the running model, backend, fast flags, RAM, and KV slot cache |
| `code-llm -stop` | Saves the active KV cache slot and stops the background server |
| `code-llm -delete` | Permanently deletes a local model, after asking |
| `code-llm -moe` | Picks the first model with `30b` or `moe` in its name |
| `code-llm -verbose` | Shows the server window with its logs |
| `hf-get <url> [name]` | Downloads a `.gguf` file and adds it to Ollama, if installed |

Switches can be combined, for example `code-llm -chat -verbose`.

`hf-get` needs a direct link to a `.gguf` file:

```powershell
hf-get https://huggingface.co/<user>/<repo>/resolve/main/<model>.gguf
```

Prefer a menu? Double-click `OLLAMA-HF-IMPORTER.bat`.

## Use it in your editor

Start a model with `code-llm -code`, then use these settings in any OpenAI-compatible tool:

| Setting | Value |
| :--- | :--- |
| Base URL | `http://localhost:8080/v1` |
| API key | Any text, such as `not-needed` |
| Model | The name shown by `code-llm -status` |

## Characters and libraries

Open **Characters** and pick a card to start chatting. Six original characters and three assistants are included.

- **Create a character** by hand, or describe an idea and let your local model draft it with **Write it for me**. Each character has a portrait, greeting, instructions, starter messages, creativity and reply length.
- **Import** character cards (`.png` or `.json`, in the V1, V2 or V3 format used by SillyTavern and similar apps). A card's built-in lorebook is not used.
- **Back up** saves every character and library to one file. Importing it adds what is missing and never overwrites anything.
- In a chat you can try a reply again and switch between its versions, or edit your own message and send it again.
- **Show thinking**, at the top, shows or hides what reasoning models think before they answer. Hiding it does not stop the thinking.

**Libraries** hold text files that characters can look things up in. Attach one to a character, or turn on **Use in every chat**.

Libraries also accept images, but the launcher does not load the extra vision file (`mmproj`) that local models need to see them.

## Mistral cloud agents

STRATA looks on your Desktop, and in `Desktop\mistral-agents`, for folders with a `main.py` that uses `mistralai`:

```text
my-agent/
├── main.py     # defines  agent = agents.Agent(...)
└── .env        # MISTRAL_API_KEY=...
```

They appear in the `code-llm` list next to your local models. You need [uv](https://docs.astral.sh/uv/) to run them, and messages to these agents are sent to Mistral. Never commit your `.env` file.

## Troubleshooting

<details>
<summary><b>The GPU is not being used</b></summary>

Check that `ggml-cuda.dll` is in `C:\Tools\llama-cpp`. If it is missing, you have the CPU build. Run `code-llm -stop`, delete `llama-server.exe` from that folder, and run the installer again to get the GPU build.

</details>

<details>
<summary><b>Fit tags, downloads or PC usage are off</b></summary>

These need Python 3. Install it, then restart with `code-llm -chat`.

</details>

<details>
<summary><b>A model does not load</b></summary>

It may need more free memory. Close other apps or pick a smaller version. Start with `code-llm -chat -verbose` to see the full error.

</details>

<details>
<summary><b>A download asks for a login</b></summary>

Accept the model's terms on Hugging Face, set your token as the `HF_TOKEN` environment variable, then open a new terminal and restart the studio.

</details>

## Privacy

- The servers listen only on your own PC (`127.0.0.1`).
- Chats, characters and libraries are stored in your browser.
- Model search and downloads connect to Hugging Face. Cloud agents connect to Mistral.

## Project files

```text
├── install.ps1               Installer and updater
├── start-llama.ps1           The code-llm launcher
├── studio.py                 Local helper: PC usage and downloads
├── OLLAMA-HF-IMPORTER.bat    Menu-based model downloader
├── webui/
│   ├── index.html            The page and the chat
│   ├── studio-models.js      Model search, fit tags, switching and PC usage
│   └── studio-extensions.js  Characters, libraries and the top bar
├── docs/
│   ├── screenshot.jpg        Characters gallery screenshot
│   ├── strata-guide.gif      Animated walkthrough shown above
│   └── strata-guide.mp4      HD 720p MP4 version
└── tests/                    Run with: node tests/fit.test.js and node tests/characters.test.js
```

## Built with

[llama.cpp](https://github.com/ggml-org/llama.cpp) · [aria2](https://aria2.github.io/) · [Hugging Face](https://huggingface.co/) · [Ollama](https://ollama.com/) (optional)

## License

[MIT](LICENSE). llama.cpp, aria2 and the models you download have their own licenses.
