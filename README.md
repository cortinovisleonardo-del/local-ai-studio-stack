<img width="1482" height="762" alt="image" src="https://github.com/user-attachments/assets/404df128-cba3-449b-aa7a-9cb0d1269d0e" />﻿# ≡ STRATA // Local AI Studio & Unified LLM Launcher

A lightweight, zero-bloat local + cloud AI workstation for Windows. Run local **GGUF models** (`llama-server`) and **Mistral Cloud Agents** through a single OpenAI-compatible endpoint (`http://localhost:8080`), paired with a **Strata-inspired telemetry WebUI**, **custom Personas**, and **client-side Knowledge Libraries (RAG)**.

---

## ✨ Key Features

- **Unified Terminal Control (`code-llm`)**: Discover, launch, monitor, and delete local Ollama/GGUF models or cloud Mistral Agents from one PowerShell command.
- **Strata Telemetry WebUI**: Real-time `tok/s` speed meter, token counter, `[IDLE]` / `[GENERATING]` status HUD, and automatic clean model naming.
- **Personas & Presets**: Create, edit, and switch custom system prompts, temperatures, and `max_tokens` limits right from the browser.
- **Local Knowledge Libraries (RAG)**: Upload `.txt`, `.md`, `.json`, `.py`, `.cs`, `.ps1`, or `.html` files into searchable libraries. Relevant chunks are automatically scored and injected into your chat context.
- **Mistral Cloud Agents Bridge**: Run local Python Mistral Agents (`mistralai`) seamlessly inside the exact same WebUI and IDE endpoint with zero local RAM overhead.
- **Portable JSON Packs**: Export and import Personas and Knowledge Libraries as single `.json` files via the `presets/` folder.

---

## 📂 Repository Structure

```text
local-ai-studio-stack/
├── start-llama.ps1              # Main CLI launcher, auto-discovery & Mistral bridge generator
├── webui/
│   ├── index.html               # Base Local AI Studio frontend
│   └── studio-extensions.js     # Strata HUD, theme overrides, RAG engine & Personas modal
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
2. Clones the latest Strata WebUI, `start-llama.ps1`, and preset packs.
3. Downloads the latest Windows CPU `llama-server.exe` binary if not already present.
4. Adds `C:\Tools\llama-cpp` to your `PATH` and registers the `code-llm` PowerShell alias.

## 💻 Terminal Usage (`code-llm`)

| Command | Description |
| :--- | :--- |
| `code-llm` | Interactive menu to pick Mode (`CODE` or `CHAT`) and Model/Agent |
| `code-llm -chat` | Launch server and open the **Strata WebUI** at `http://localhost:8080` |
| `code-llm -code` | Launch headless OpenAI API on `http://localhost:8080` for **Zed / VS Code / Continue** |
| `code-llm -moe` | Auto-select the first available `30B` MoE model without prompts |
| `code-llm -status` | Show active server PID, loaded model name, and exact RAM usage |
| `code-llm -stop` | Terminate the active server on port `8080` and immediately free RAM |
| `code-llm -delete` | Interactive menu to permanently delete local Ollama or `.gguf` models |
| `code-llm -verbose` | Stream raw `llama-server` logs instead of the compact progress bar |

---

## 🎛️ Using Personas & Knowledge Libraries

1. Launch the browser UI with `code-llm -chat`.
2. Click **`[CONFIGURE]`** in the top-right corner of the **≡ STRATA** telemetry bar.
3. **Personas Tab**:
   - Create or edit system prompts, `Temperature`, and `Max Tokens`.
   - Click **`SAVE PRESET`** to persist changes locally.
4. **Libraries Tab**:
   - Enter a library name, select one or more text/code files, and click **`ADD`**.
   - Check the box next to any library to enable automatic context retrieval for your current chat.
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
