param(
    [switch]$moe,
    [switch]$chat,
    [switch]$code,
    [switch]$stop,
    [switch]$status,
    [switch]$verbose,
    [switch]$delete
)


[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$existing = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1

if ($status) {
    if (-not $existing) {
        Write-Host "Status: No server running on port 8080." -ForegroundColor Cyan
        exit
    }
    $proc = Get-Process -Id $existing.OwningProcess -ErrorAction SilentlyContinue
    $ramGB = [math]::Round($proc.WorkingSet64 / 1GB, 2)
    $modelId = "Unknown"
    try {
        $resp = Invoke-RestMethod -Uri "http://localhost:8080/v1/models" -TimeoutSec 2
        if ($resp.data -and $resp.data[0].id) {
            $modelId = Split-Path $resp.data[0].id -Leaf
        }
    } catch {}
    Write-Host "`n=== Server Status ===" -ForegroundColor Cyan
    Write-Host "State   : Running (PID $($existing.OwningProcess))" -ForegroundColor Green
    Write-Host "Endpoint: http://localhost:8080"
    Write-Host "Model   : $modelId"
    Write-Host "RAM Used: $ramGB GB`n" -ForegroundColor Yellow
    exit
}

if ($stop) {
    if ($existing) {
        $proc = Get-Process -Id $existing.OwningProcess -ErrorAction SilentlyContinue
        Stop-Process -Id $existing.OwningProcess -Force
        Write-Host "Stopped '$($proc.ProcessName)' (PID $($existing.OwningProcess)) on port 8080. RAM freed." -ForegroundColor Green
    } else {
        Write-Host "No server is currently running on port 8080." -ForegroundColor Cyan
    }
    exit
}

if ($existing) {
    $proc = Get-Process -Id $existing.OwningProcess -ErrorAction SilentlyContinue
    Write-Host "`nClosing previous '$($proc.ProcessName)' (PID $($existing.OwningProcess)) on port 8080..." -ForegroundColor DarkGray
    Stop-Process -Id $existing.OwningProcess -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
}

$mode = $null
if ($chat) {
    $mode = "chat"
} elseif ($code) {
    $mode = "code"
} elseif (-not $delete) {
    Write-Host "`n=== Select Session Mode ===" -ForegroundColor Cyan
    Write-Host "[1] CODE MODE  (VS Code / Zed / Continue backend)"
    Write-Host "[2] CHAT MODE  (Local AI Studio Web UI in browser)"
    $modeChoice = Read-Host "`nEnter mode (1 or 2, default 1)"
    $mode = if ($modeChoice -eq "2") { "chat" } else { "code" }
}

$htmlPath = "C:\Tools\llama-cpp\webui\index.html"
if (Test-Path $htmlPath) {
    $ver = [DateTimeOffset]::Now.ToUnixTimeSeconds()
    (Get-Content $htmlPath -Raw -Encoding UTF8) -replace 'studio-extensions\.js(\?v=\d+)?', "studio-extensions.js?v=$ver" | Set-Content $htmlPath -Encoding UTF8
}



if (-not (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)) {
    Write-Host "Waking Ollama briefly to scan models..." -ForegroundColor DarkGray
    Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
    for ($i = 0; $i -lt 25; $i++) {
        Start-Sleep -Milliseconds 300
        if (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) { break }
    }
}

$lines = @(ollama list) | Select-Object -Skip 1 | Where-Object { $_.Trim() -ne "" }
$models = @(foreach ($line in $lines) {
    $parts = $line -split "\s{2,}"
    $fullName = $parts[0].Trim()
    $fromLine = @(ollama show $fullName --modelfile 2>$null) | Where-Object { $_ -match "^FROM\s+" } | Select-Object -First 1
    if ($fromLine) {
        $blobPath = ($fromLine -replace "^FROM\s+", "").Trim().Trim('"')
        if (Test-Path $blobPath) {
            $sizeGB = [math]::Round((Get-Item $blobPath).Length / 1GB, 2)
            if ($sizeGB -gt 0.5) {
                [PSCustomObject]@{
                    Name   = $fullName
                    SizeGB = $sizeGB
                    Path   = $blobPath
                    Type   = "local"
                }
            }
        }
    }
})

Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

# Auto-discover standalone .gguf files (> 0.5 GB)
$seenPaths = @{}
foreach ($m in $models) { $seenPaths[$m.Path.ToLower()] = $true }
$ggufDirs = @((Get-Location).Path, "$env:USERPROFILE\Desktop", "$env:USERPROFILE\Downloads", "C:\Tools\llama-cpp", "C:\Tools\llama-cpp\models", "$env:USERPROFILE\ollama-hf-models") | Select-Object -Unique
foreach ($dir in $ggufDirs) {
    if (Test-Path $dir) {
        foreach ($file in (Get-ChildItem -Path $dir -Filter *.gguf -File -ErrorAction SilentlyContinue)) {
            $fp = $file.FullName
            if (-not $seenPaths.ContainsKey($fp.ToLower())) {
                $sz = [math]::Round($file.Length / 1GB, 2)
                if ($sz -gt 0.5) {
                    $seenPaths[$fp.ToLower()] = $true
                    $models += [PSCustomObject]@{
                        Name   = "[GGUF] $($file.BaseName)"
                        SizeGB = $sz
                        Path   = $fp
                        Type   = "local"
                    }
                }
            }
        }
    }
}

# Auto-discover Mistral Agents on Desktop (or in Desktop\mistral-agents)
$agentSearchRoots = @("$env:USERPROFILE\Desktop", "$env:USERPROFILE\Desktop\mistral-agents") | Select-Object -Unique
foreach ($searchRoot in $agentSearchRoots) {
    if (Test-Path $searchRoot) {
        foreach ($sub in (Get-ChildItem -Path $searchRoot -Directory -ErrorAction SilentlyContinue)) {
            $mainPy = Join-Path $sub.FullName "main.py"
            if (Test-Path $mainPy) {
                $rawPy = Get-Content $mainPy -Raw -ErrorAction SilentlyContinue
                if ($rawPy -match "mistralai") {
                    $models += [PSCustomObject]@{
                        Name   = "[MISTRAL AGENT] $($sub.Name)"
                        SizeGB = 0.0
                        Path   = $sub.FullName
                        Type   = "mistral"
                    }
                }
            }
        }
    }
}

if ($models.Count -eq 0) {
    Write-Host "[!] No local models or Mistral agents found." -ForegroundColor Red
    exit
}

if ($delete) {
    $deletable = @($models | Where-Object { $_.Type -eq "local" })
    if ($deletable.Count -eq 0) { Write-Host "[!] No local models to delete." -ForegroundColor Red; exit }
    Write-Host "`n=== Select Local Model to DELETE ===" -ForegroundColor Red
    for ($i = 0; $i -lt $deletable.Count; $i++) {
        Write-Host ("[{0}] {1,-48} ({2} GB)" -f ($i + 1), $deletable[$i].Name, $deletable[$i].SizeGB)
    }
    $delIdx = [int](Read-Host "`nEnter number to delete (or 0 to cancel)") - 1
    if ($delIdx -lt 0 -or $delIdx -ge $deletable.Count) { Write-Host "Cancelled."; exit }
    $target = $deletable[$delIdx]
    $confirm = Read-Host "Permanently delete '$($target.Name)' ($($target.SizeGB) GB)? (y/n)"
    if ($confirm -ne "y") { Write-Host "Cancelled."; exit }

    if ($target.Name -notlike "`[GGUF`]*") {
        Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
        Start-Sleep -Milliseconds 1200
        & ollama rm $target.Name
        Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path $target.Path) { Remove-Item $target.Path -Force -ErrorAction SilentlyContinue }
    Write-Host "Deleted '$($target.Name)' and freed $($target.SizeGB) GB." -ForegroundColor Green
    exit
}

$selected = $null
if ($moe) {
    $selected = $models | Where-Object { $_.Name -like "*30b*" } | Select-Object -First 1
}

if (-not $selected) {
    Write-Host "`n=== Select Model / Agent for $($mode.ToUpper()) MODE ===" -ForegroundColor Cyan
    for ($i = 0; $i -lt $models.Count; $i++) {
        $sizeLabel = if ($models[$i].Type -eq "mistral") { "Cloud API" } else { "$($models[$i].SizeGB) GB" }
        Write-Host ("[{0}] {1,-48} ({2})" -f ($i + 1), $models[$i].Name, $sizeLabel)
    }
    $choice = Read-Host "`nSelect number"
    $idx = [int]$choice - 1
    if ($idx -lt 0 -or $idx -ge $models.Count) { Write-Host "Invalid selection."; exit }
    $selected = $models[$idx]
}

# ==============================================================================
# MISTRAL CLOUD AGENT LAUNCHER (OpenAI-Compatible Bridge on Port 8080)
# ==============================================================================
if ($selected.Type -eq "mistral") {
    $agentDir = $selected.Path
    $envFile = Join-Path $agentDir ".env"
    if (-not (Test-Path $envFile)) {
        $fallbackEnv = "$env:USERPROFILE\Desktop\multif-agent\.env"
        if (Test-Path $fallbackEnv) {
            Copy-Item $fallbackEnv $envFile -Force
            Write-Host "Copied MISTRAL_API_KEY from multif-agent\.env" -ForegroundColor DarkGray
        } else {
            Write-Host "[!] Missing .env file with MISTRAL_API_KEY in $agentDir" -ForegroundColor Red
            exit
        }
    }

    $bridgeScript = Join-Path $agentDir "_studio_bridge.py"
    @'
import os, sys, json, asyncio, traceback
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import main

AGENT_NAME = os.path.basename(os.getcwd())
WEBUI_DIR = r"C:\Tools\llama-cpp\webui"

class BridgeHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, data, status=200):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/v1/models"):
            self._send_json({
                "object": "list",
                "data": [{"id": f"mistral-agent/{AGENT_NAME}", "object": "model", "owned_by": "mistral"}]
            })
            return

        rel = self.path.split("?")[0].lstrip("/")
        if not rel:
            rel = "index.html"
        file_path = os.path.join(WEBUI_DIR, rel)
        if os.path.isfile(file_path):
            ext = os.path.splitext(file_path)[1].lower()
            ctype = {
                ".html": "text/html; charset=utf-8",
                ".js": "application/javascript",
                ".css": "text/css",
                ".svg": "image/svg+xml",
                ".png": "image/png",
                ".json": "application/json"
            }.get(ext, "application/octet-stream")
            with open(file_path, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store, must-revalidate")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        if not self.path.startswith("/v1/chat/completions"):
            self.send_response(404)
            self.end_headers()
            return

        length = int(self.headers.get("Content-Length", 0))
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        messages = payload.get("messages", [])
        stream = payload.get("stream", False)

        convo_lines = []
        for m in messages:
            role = m.get("role", "user")
            content = m.get("content", "")
            if isinstance(content, list):
                content = " ".join(p.get("text", "") for p in content if isinstance(p, dict))
            if role == "system":
                convo_lines.append(f"[Additional System Context]: {content}")
            elif role == "assistant":
                convo_lines.append(f"Assistant: {content}")
            else:
                convo_lines.append(f"User: {content}")
        prompt_text = "\n\n".join(convo_lines) if len(convo_lines) > 1 else (messages[-1].get("content", "") if messages else "")

        try:
            print(f"[Mistral] Running {AGENT_NAME}...", flush=True)
            result = asyncio.run(main.agent.run(prompt_text))
            reply = getattr(result, "text", str(result))
        except Exception as e:
            traceback.print_exc()
            self._send_json({"error": {"message": str(e)}}, status=500)
            return

        if stream:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            chunk = {
                "id": "chatcmpl-mistral",
                "object": "chat.completion.chunk",
                "model": f"mistral-agent/{AGENT_NAME}",
                "choices": [{"index": 0, "delta": {"role": "assistant", "content": reply}, "finish_reason": None}]
            }
            done_chunk = {
                "id": "chatcmpl-mistral",
                "object": "chat.completion.chunk",
                "model": f"mistral-agent/{AGENT_NAME}",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]
            }
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode("utf-8"))
            self.wfile.write(f"data: {json.dumps(done_chunk)}\n\n".encode("utf-8"))
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
        else:
            self._send_json({
                "id": "chatcmpl-mistral",
                "object": "chat.completion",
                "model": f"mistral-agent/{AGENT_NAME}",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": reply}, "finish_reason": "stop"}]
            })

if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 8080), BridgeHandler)
    print(f"Mistral Agent '{AGENT_NAME}' ready on http://localhost:8080", flush=True)
    server.serve_forever()
'@ | Set-Content -Path $bridgeScript -Encoding UTF8 -Force

    if ($mode -eq "chat") {
        Write-Host "`nLaunching CHAT MODE with $($selected.Name)... Browser will open automatically.`n" -ForegroundColor Magenta
        Start-Job -ScriptBlock {
            for ($i = 0; $i -lt 40; $i++) {
                Start-Sleep -Milliseconds 300
                if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) {
                    Start-Process "http://localhost:8080"
                    break
                }
            }
        } | Out-Null
    } else {
        Write-Host "`nLaunching CODE MODE with $($selected.Name) on http://localhost:8080 ...`n" -ForegroundColor Yellow
    }

    Push-Location $agentDir
    try {
        uv run --env-file .env python _studio_bridge.py
    } finally {
        Pop-Location
    }
    exit
}

# ==============================================================================
# LOCAL LLAMA-SERVER LAUNCHER (Original Ollama / GGUF Flow)
# ==============================================================================
$os = Get-CimInstance Win32_OperatingSystem
$freeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
$neededGB = [math]::Round($selected.SizeGB + 2.0, 2)
Write-Host "`nFree Physical RAM: $freeGB GB | Estimated Model + Context Need: $neededGB GB" -ForegroundColor Cyan
if ($freeGB -lt $neededGB) {
    Write-Host "[!] WARNING: Low free RAM! Windows may page to SSD and drop speed to ~2 tok/s." -ForegroundColor Red
    $cont = Read-Host "Continue anyway? (y/n)"
    if ($cont -ne "y") { exit }
}

$draftArgs = @("--spec-type", "ngram-cache", "--spec-draft-n-max", "8")
if ($selected.Name -like "*qwen2.5-coder*7b*" -or $selected.Name -like "*qwen2.5-coder*14b*") {
    $draftObj = $models | Where-Object { $_.Name -eq "qwen2.5-coder:1.5b" } | Select-Object -First 1
    if ($draftObj) {
        Write-Host "Auto-pairing speculative draft model: qwen2.5-coder:1.5b" -ForegroundColor Green
        $draftArgs = @("-md", $draftObj.Path, "--spec-draft-n-max", "6")
    }
}

$uiArgs = @()
if ($mode -eq "chat") {
    if (Test-Path "C:\Tools\llama-cpp\webui\index.html") {
        $uiArgs = @("--path", "C:\Tools\llama-cpp\webui")
    }
    Write-Host "Launching CHAT MODE with $($selected.Name)... Browser will open automatically.`n" -ForegroundColor Magenta
    Start-Job -ScriptBlock {
        for ($i = 0; $i -lt 60; $i++) {
            Start-Sleep -Milliseconds 500
            if (Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) {
                Start-Process "http://localhost:8080"
                break
            }
        }
    } | Out-Null
} else {
    Write-Host "Launching CODE MODE with $($selected.Name) on http://localhost:8080 ...`n" -ForegroundColor Yellow
}

$cleanName = $selected.Name -replace '^\[GGUF\]\s*', ''
$serverArgs = @(
    "-m", $selected.Path,
    "--alias", $cleanName
) + $draftArgs + $uiArgs + @(
    "--port", "8080",
    "-t", "6",
    "-tb", "14",
    "-b", "1024",
    "-ub", "256",
    "-c", "32768",
    "-n", "2048",
    "-np", "1",
    "-ngl", "0",
    "--jinja",
    "--reasoning-budget", "128",
    "--context-shift",
    "--cache-reuse", "256"
)

if ($verbose) {
    Write-Host "Server ready at http://localhost:8080 (VERBOSE RAW LOGS) - waiting for requests...`n" -ForegroundColor Yellow
    & llama-server @serverArgs
} else {
    $logFile = "$env:TEMP\llama-server.log"
    if (Test-Path $logFile) { Remove-Item $logFile -Force -ErrorAction SilentlyContinue }
    $proc = Start-Process -FilePath "llama-server" -ArgumentList ($serverArgs + @("--log-file", $logFile)) -NoNewWindow -PassThru
    Write-Host "Server ready at http://localhost:8080 - waiting for Zed / VS Code / Chat requests...`n" -ForegroundColor Green

    $spinChars = @('|', '/', '-', '\')
    $spinIdx = 0
    $readCount = 0

    try {
        while (-not $proc.HasExited) {
            Start-Sleep -Milliseconds 150
            if (-not (Test-Path $logFile)) { continue }
            $allLines = @(Get-Content $logFile -ErrorAction SilentlyContinue)
            if ($allLines.Count -le $readCount) { continue }
            $newLines = $allLines[$readCount..($allLines.Count - 1)]
            $readCount = $allLines.Count

            foreach ($line in $newLines) {
                $spin = $spinChars[$spinIdx % $spinChars.Length]
                $spinIdx++
                if ($line -match 'prompt processing, n_tokens =\s*(\d+), progress =\s*([\d.]+), t =\s*([\d.]+) s / ([\d.]+) tokens') {
                    $pct = [math]::Min(100, [math]::Max(0, [math]::Round([double]$matches[2] * 100)))
                    $filled = [math]::Round($pct / 5)
                    $bar = ('#' * $filled) + ('-' * (20 - $filled))
                    Write-Host ("`r[{0}] READING [{1}] {2,3}% | {3} tok | {4}s | {5} tok/s      " -f $spin, $bar, $pct, $matches[1], $matches[3], $matches[4]) -NoNewline -ForegroundColor Cyan
                } elseif ($line -match 'n_gen =\s*(\d+),\s*tg =\s*([\d.]+)') {
                    $gen = [int]$matches[1]
                    $pulse = [math]::Min(20, [math]::Round(($gen % 200) / 10))
                    $bar = ('=' * $pulse) + ('-' * (20 - $pulse))
                    Write-Host ("`r[{0}] WRITING [{1}] {2} tokens | Speed: {3} tok/s              " -f $spin, $bar, $gen, $matches[2]) -NoNewline -ForegroundColor Green
                } elseif ($line -match 'total time =\s*([\d.]+) ms / (\d+) tokens') {
                    $sec = [math]::Round([double]$matches[1] / 1000, 1)
                    Write-Host ("`r[OK] DONE   [{0}] 100% | {1} total tokens in {2}s`n" -f ('#' * 20), $matches[2], $sec) -ForegroundColor DarkGray
                } elseif ($line -match 'error|failed|exceeds|unknown model architecture|exiting due to' -and $line -notmatch 'ggml_vulkan') {
                    Write-Host "`n[ERR] $line" -ForegroundColor Red
                }
            }
        }
        if ($proc.ExitCode -ne 0 -and (Test-Path $logFile)) {
            Write-Host "`n[ERR] llama-server exited with code $($proc.ExitCode):" -ForegroundColor Red
            Get-Content $logFile -Tail 15 | ForEach-Object { Write-Host $_ -ForegroundColor Red }
        }
    } finally {
        if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    }
}
