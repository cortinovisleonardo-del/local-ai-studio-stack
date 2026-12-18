# Local AI Studio — Strata UI & Unified LLM Launcher

Unified PowerShell launcher and Strata-inspired WebUI for local GGUF models (llama-server) and Mistral Cloud Agents.

## Setup
1. Place `llama-server.exe` and these files inside `C:\Tools\llama-cpp\`.
2. Add `Set-Alias code-llm C:\Tools\llama-cpp\start-llama.ps1` to your PowerShell `C:\Users\LeonardoCortinovis\Documents\WindowsPowerShell\Microsoft.PowerShell_profile.ps1`.
3. Run `code-llm -chat` for the browser UI or `code-llm -code` for IDE integration (Zed / VS Code / Continue).
