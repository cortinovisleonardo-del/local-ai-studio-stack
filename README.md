# ≡ STRATA // Local AI Studio & Unified LLM Launcher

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

## 🚀 Quick Start & Installation

### 1. Prerequisites
- **Windows 10/11** with PowerShell 5.1+ or PowerShell 7+
- [`llama-server.exe`](https://github.com) placed in `C:\Tools\llama-cpp\`
- *(Optional)* [Ollama](https://ollama.com) for automatic blob discovery
- *(Optional)* [`uv`](https://astral.sh) + `mistralai` SDK if running Mistral Cloud Agents

### 2. Install Files
Clone this repository (or copy its contents) into `C:\Tools\llama-cpp\`:

```powershell
git clone https://github.com C:\Tools\llama-cpp\repo-temp
Copy-Item "C:\Tools\llama-cpp\repo-temp\*" "C:\Tools\llama-cpp\" -Recurse -Force
Remove-Item "C:\Tools\llama-cpp\repo-temp" -Recurse -Force
```

### 3. Add the `code-llm` Terminal Alias
Open your PowerShell profile (`notepad $PROFILE`) and add:

```powershell
Set-Alias code-llm C:\Tools\llama-cpp\start-llama.ps1
```
Restart your terminal to activate the command.

---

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
