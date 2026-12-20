# ≡ STRATA // Local AI Studio & Unified LLM Launcher

A lightweight, zero-bloat local + cloud AI workstation for Windows. Run local **GGUF models** (`llama-server`) and **Mistral Cloud Agents** through a single OpenAI-compatible endpoint (`http://localhost:8080`), paired with a **Strata-inspired telemetry WebUI**, **custom Personas**, **IndexedDB Multimodal Knowledge Libraries (RAG)**, and an **accelerated Hugging Face GGUF downloader (`hf-get`)**.

---

## ✨ Key Features

- **Unified Terminal Control (`code-llm`)**: Discover, launch, monitor, and delete local Ollama/GGUF models or cloud Mistral Agents from any CMD or PowerShell window.
- **Fast Hugging Face Downloader (`hf-get`)**: Download `.gguf` models directly from Hugging Face using 16 parallel `aria2c` connections into `C:\Tools\llama-cpp\models\` and auto-register them in Ollama (if installed).
- **Strata Telemetry WebUI**: Real-time `tok/s` speed meter, token counter, `[IDLE]` / `[GENERATING]` status HUD, and automatic clean model naming.
- **Online Model Search**: The **Models** tab searches Hugging Face and tags every version for *your* PC, with downloads and progress in the page.
- **Model Switcher**: Load and unload local models from the chat, one at a time, without going back to the terminal.
- **PC Usage**: Live CPU, RAM, GPU, VRAM, temperature, power, disk and speed, plus a history of your last replies.
- **GPU Acceleration**: NVIDIA GPUs use the CUDA build of llama.cpp; models too big for VRAM are split with RAM automatically.
- **Personas & Presets**: Create, edit, and switch custom system prompts, temperatures, and `max_tokens` limits right from the browser.
- **Multimodal Knowledge Libraries (IndexedDB RAG)**:
  - Upload text/code files (`.txt`, `.md`, `.json`, `.py`, `.cs`, `.ps1`, `.html`) and reference screenshots (`.png`, `.jpg`, `.webp` — auto-scaled to 1024px).
  - Backed by browser **IndexedDB** (`StrataStudioDB`) for hundreds of megabytes of local storage without hitting `localStorage` caps.
  - Persistent open library folders (`EDIT`), inline text & image thumbnail previews, and multi-select batch deletion.
- **Mistral Cloud Agents Bridge**: Run local Python Mistral Agents (`mistralai`) seamlessly inside the exact same WebUI and IDE endpoint with zero local RAM overhead.
- **Portable JSON Packs**: Export and import Personas and Knowledge Libraries as single `.json` files via the `presets/` folder.

---

## 📂 Repository Structure

```text
local-ai-studio-stack/
├── install.ps1                  # One-command bootstrap installer (llama-server, aria2c, code-llm & hf-get)
├── start-llama.ps1              # Main CLI launcher, auto-discovery & Mistral bridge generator
├── OLLAMA-HF-IMPORTER.bat       # Standalone interactive Hugging Face downloader & Ollama importer
├── studio.py                    # Local helper: PC usage stats & model downloads (standard library only)
├── tests/fit.test.js            # Checks the fit tags (node tests/fit.test.js)
├── webui/
│   ├── index.html               # Zero-cache Local AI Studio frontend
│   ├── studio-models.js         # Model search, fit tags, model switcher & PC usage
│   └── studio-extensions.js     # Strata HUD, IndexedDB RAG, multimodal injector & Personas modal
├── presets/                     # Shareable .json bundles for Personas & Knowledge Libraries
└── README.md
```

---

## 🚀 One-Command Install (Windows CMD or PowerShell)

Open **Command Prompt** or **PowerShell** and run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[char]47; $h='raw'+'.githubusercontent.com'; irm ('https:'+$s+$s+$h+$s+'cortinovisleonardo-del'+$s+'local-ai-studio-stack'+$s+'main'+$s+'install.ps1') | iex"
```

This automatically:
1. Creates `C:\Tools\llama-cpp\`, `webui\`, `presets\`, and `models\`.
2. Clones the latest Strata WebUI, `start-llama.ps1`, `OLLAMA-HF-IMPORTER.bat`, and preset packs.
3. Downloads the latest `llama-server.exe` if not already present: the CUDA build (about 640 MB) if you have an NVIDIA GPU, otherwise the CPU build.
4. Downloads portable `aria2c.exe` for multi-connection Hugging Face downloads.
5. Checks for an existing **Ollama** installation.
6. Generates global `code-llm.cmd` and `hf-get.cmd` launchers and adds `C:\Tools\llama-cpp` to your User `PATH`.

*(Note: After installation, open a new terminal window—or close and reopen Windows Terminal—so Windows loads the updated `PATH`.)*

---

## 💻 Terminal Usage (`code-llm` & `hf-get`)

| Command | Description |
| :--- | :--- |
| `hf-get <url> [name]` | Download a `.gguf` file from Hugging Face (16 connections via `aria2c`) into `models/` & register in Ollama |
| `code-llm` | Interactive menu to pick Mode (`CODE` or `CHAT`) and Model/Agent |
| `code-llm -chat` | Launch server and open the **Strata WebUI** at `http://localhost:8080` |
| `code-llm -code` | Launch headless OpenAI API on `http://localhost:8080` for **Zed / VS Code / Continue** |
| `code-llm -moe` | Auto-select the first available `30B` MoE model without prompts |
| `code-llm -bench` | Compare GPU and CPU speed for one model (plug in the charger first) |
| `code-llm -status` | Show active server PID, loaded model name, and exact RAM usage |
| `code-llm -stop` | Terminate the active server on port `8080` and immediately free RAM |
| `code-llm -delete` | Interactive menu to permanently delete local Ollama or `.gguf` models |
| `code-llm -verbose` | Stream raw `llama-server` logs instead of the compact progress bar |

### Example: Downloading & Running Your First Model
1. Copy the direct `.gguf` file link from Hugging Face (e.g. `.../resolve/main/model-q4_k_m.gguf`).
2. Run:
   ```powershell
   hf-get https://huggingface.co
   ```
   or double click `OLLAMA-HF-IMPORTER.bat` and paste the link there.
   
4. Launch the Strata WebUI:
   ```powershell
   code-llm -chat
   ```

---

## 🔎 Model Fit Tags

| Tag | Meaning |
| :--- | :--- |
| `FULL GPU` | Fits entirely in graphics memory. Fastest |
| `GPU + RAM` | Split between graphics memory and RAM. Slower |
| `CPU NOW · GPU-READY` | Runs on the CPU today; would fit on your GPU with a GPU build |
| `CPU ONLY` | Fits in RAM and runs on the CPU |
| `TIGHT FIT` | Barely fits. Close other apps first |
| `NEEDS GPU BUILD` | Too big for RAM alone; needs a GPU build to split it |
| `TOO BIG` | Does not fit in this PC's memory |
| `SIZE UNKNOWN` | No usable GGUF size was found |

Extra labels: `INSTALLED`, `DOWNLOADING`, `NO DISK SPACE`, `LOGIN NEEDED` (accept the model's terms on Hugging Face, then set `HF_TOKEN`), `VISION MODEL` and `MoE`. The tags are estimates for an 8k context.

The Models and PC usage tabs need Python 3 for the local helper (`studio.py`, port 8081, reachable only from this PC).

---

## 🎛️ Using Personas & Knowledge Libraries

1. Launch the browser UI with `code-llm -chat`.
2. Click **`[CONFIGURE]`** in the top-right corner of the **≡ STRATA** telemetry bar.
3. **Personas Tab**:
   - Create or edit system prompts, `Temperature`, and `Max Tokens`.
   - Click **`SAVE PRESET`** to persist changes locally.
4. **Libraries Tab**:
   - Enter a library name, select text/code files or reference screenshots, and click **`ADD`**.
   - Check the box next to any library to enable automatic text RAG and image attachment for your chat.
   - Click **`EDIT`** on a library to rename it, append new files, click any filename to preview its text/image inline, or check multiple files and click **`DELETE SELECTED`**.
5. **Share & Backup**:
   - Use **`EXPORT JSON`** / **`IMPORT JSON`** in the modal header to share presets or load packs from the `presets/` folder.

---

## ☁️ Adding Mistral Cloud Agents (Optional)

`start-llama.ps1` automatically scans `Desktop\` and `Desktop\mistral-agents\` for subfolders containing a `main.py` that imports `mistralai`:

```text
Desktop/
└── my-custom-agent/
    ├── main.py        # Defines `agent = agents.Agent(...)`
    └── .env           # Contains `MISTRAL_API_KEY=...` (never committed to Git)
```

When selected in `code-llm`, the launcher generates a local OpenAI-compatible bridge (`_studio_bridge.py`) on port `8080` so your agent works seamlessly inside both the Strata WebUI and your IDE.

---

## 🛠️ IDE Integration (Zed / Continue / VS Code)

Point any OpenAI-compatible extension to:
- **Base URL**: `http://localhost:8080/v1`
- **API Key**: `not-needed` (or any dummy string)
- **Model**: Leave blank or match the active model ID shown in `code-llm -status`
