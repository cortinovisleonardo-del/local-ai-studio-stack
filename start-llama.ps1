param(
    [switch]$moe,
    [switch]$chat,
    [switch]$code,
    [switch]$stop,
    [switch]$status,
    [switch]$verbose,
    [switch]$delete
)

$ErrorActionPreference = "SilentlyContinue"
$llamaDir = "C:\Tools\llama-cpp"
$serverExe = Join-Path $llamaDir "llama-server.exe"
$webuiDir = Join-Path $llamaDir "webui"
$port = 8080

# --- -stop: Kill any server listening on port 8080 ---
if ($stop) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($conns) {
        $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($p in $pids) {
            Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
            Write-Host "Stopped server process (PID $p) on port $port." -ForegroundColor Green
        }
    } else {
        Write-Host "No active server found on port $port." -ForegroundColor Yellow
    }
    exit
}

# --- -status: Inspect port 8080 & RAM usage ---
if ($status) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        Write-Host "Status: OFFLINE (Port $port is free)" -ForegroundColor Yellow
        exit
    }
    $pidVal = ($conns | Select-Object -First 1).OwningProcess
    $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
    $ramGB = [math]::Round($proc.WorkingSet64 / 1GB, 2)
    try {
        $mInfo = Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2
        $mName = $mInfo.data[0].id
    } catch { $mName = "Unknown / Starting" }
    Write-Host "Status : ONLINE (http://localhost:$port)" -ForegroundColor Green
    Write-Host "Process: $($proc.ProcessName) (PID $pidVal) | RAM: $ramGB GB"
    Write-Host "Model  : $mName"
    exit
}

# --- Session Mode Selection ---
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

# --- Auto Cache-Bust WebUI ---
$htmlPath = Join-Path $webuiDir "index.html"
if (Test-Path $htmlPath) {
    $ver = [DateTimeOffset]::Now.ToUnixTimeSeconds()
    (Get-Content $htmlPath -Raw -Encoding UTF8) -replace 'studio-extensions\.js(\?v=\d+)?', "studio-extensions.js?v=$ver" | Set-Content $htmlPath -Encoding UTF8
}

$models = @()

# 1. Discover Ollama Models (only if Ollama is installed)
if (Get-Command ollama -ErrorAction SilentlyContinue) {
    $ollamaWasRunning = $false
    if (-not (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)) {
        Write-Host "Waking Ollama briefly to scan models..." -ForegroundColor DarkGray
        Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
        for ($i = 0; $i -lt 15; $i++) {
            Start-Sleep -Milliseconds 300
            if (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) { break }
        }
    } else {
        $ollamaWasRunning = $true
    }

    try {
        $ollamaBase = "http://127.0.0.1" + ":11434"
        $tags = Invoke-RestMethod -Uri "$ollamaBase/api/tags" -TimeoutSec 3
        foreach ($m in $tags.models) {
            $detail = Invoke-RestMethod -Uri "$ollamaBase/api/show" -Method Post -Body (@{ name = $m.name } | ConvertTo-Json) -ContentType "application/json" -TimeoutSec 3
            $blobLine = ($detail.modelfile -split "`n" | Where-Object { $_ -match "^FROM\s+" } | Select-Object -First 1)
            if ($blobLine) {
                $blobPath = ($blobLine -replace "^FROM\s+", "").Trim().Trim('"')
                if (Test-Path $blobPath) {
                    $sizeGB = [math]::Round((Get-Item $blobPath).Length / 1GB, 2)
                    $models += [PSCustomObject]@{ Name = $m.name; Path = $blobPath; SizeGB = $sizeGB; Type = "local" }
                }
            }
        }
    } catch {}

    if (-not $ollamaWasRunning) {
        Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    }
}

# 2. Discover Standalone .gguf Files
$searchDirs = @($llamaDir, (Join-Path $llamaDir "models"), (Join-Path $env:USERPROFILE "Downloads"))
foreach ($dir in $searchDirs) {
    if (Test-Path $dir) {
        Get-ChildItem -Path $dir -Filter "*.gguf" -File -ErrorAction SilentlyContinue | ForEach-Object {
            if ($_.Name -notlike "mmproj*") {
                $sizeGB = [math]::Round($_.Length / 1GB, 2)
                $models += [PSCustomObject]@{ Name = "[GGUF] $($_.BaseName)"; Path = $_.FullName; SizeGB = $sizeGB; Type = "local" }
            }
        }
    }
}

# 3. Discover Mistral Cloud Agents
$desktop = [Environment]::GetFolderPath("Desktop")
$agentRoots = @($desktop, (Join-Path $desktop "mistral-agents"))
foreach ($root in $agentRoots) {
    if (Test-Path $root) {
        Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            $mainPy = Join-Path $_.FullName "main.py"
            if ((Test-Path $mainPy) -and ((Get-Content $mainPy -Raw -ErrorAction SilentlyContinue) -match "mistralai")) {
                $models += [PSCustomObject]@{ Name = "[AGENT] $($_.Name)"; Path = $_.FullName; SizeGB = 0; Type = "agent" }
            }
        }
    }
}

if ($models.Count -eq 0) {
    Write-Host "[!] No local models (.gguf / Ollama) or Mistral Agents found." -ForegroundColor Red
    Write-Host "    Place .gguf files in $llamaDir\models or add a Mistral agent folder to Desktop." -ForegroundColor Yellow
    exit
}

# --- -delete: Interactive Model Deletion ---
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
        if (Get-Command ollama -ErrorAction SilentlyContinue) {
            Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
            Start-Sleep -Milliseconds 1200
            & ollama rm $target.Name
            Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        }
    }
    if (Test-Path $target.Path) { Remove-Item $target.Path -Force -ErrorAction SilentlyContinue }
    Write-Host "Deleted '$($target.Name)' and freed $($target.SizeGB) GB." -ForegroundColor Green
    exit
}

# --- Select Model / Agent ---
$selected = $null
if ($moe) {
    $selected = $models | Where-Object { $_.Name -match "30b|moe" } | Select-Object -First 1
}
if (-not $selected) {
    Write-Host "`n=== Available Models & Agents ===" -ForegroundColor Cyan
    for ($i = 0; $i -lt $models.Count; $i++) {
        $tag = if ($models[$i].Type -eq "agent") { "CLOUD AGENT" } else { "$($models[$i].SizeGB) GB" }
        Write-Host ("[{0}] {1,-50} ({2})" -f ($i + 1), $models[$i].Name, $tag)
    }
    $choice = [int](Read-Host "`nSelect number") - 1
    if ($choice -lt 0 -or $choice -ge $models.Count) { Write-Host "Invalid selection."; exit }
    $selected = $models[$choice]
}

# Stop any previous server on port 8080
Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 300
# --- Launch Backend ---
if ($selected.Type -eq "agent") {
    $agentDir = $selected.Path
    $agentName = $selected.Name -replace '^\[AGENT\]\s*', ''
    $bridgePy = Join-Path $agentDir "_studio_bridge.py"

    $pyCode = @"
import os, sys, json, time, mimetypes
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
sys.path.insert(0, r"$agentDir")
os.chdir(r"$agentDir")
import main

WEBUI_DIR = r"$webuiDir"
MODEL_ID = "$agentName"

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def do_GET(self):
        if self.path.startswith("/v1/models"):
            body = json.dumps({"object": "list", "data": [{"id": MODEL_ID, "object": "model"}]}).encode()
            self.send_response(200); self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body); return

        rel = self.path.split("?")[0].lstrip("/") or "index.html"
        fpath = os.path.join(WEBUI_DIR, rel)
        if not os.path.isfile(fpath):
            self.send_response(404); self.end_headers(); return
        data = open(fpath, "rb").read()
        ctype = mimetypes.guess_type(fpath)[0] or "application/octet-stream"
        self.send_response(200); self._cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers(); self.wfile.write(data)

    def do_POST(self):
        if not self.path.startswith("/v1/chat/completions"):
            self.send_response(404); self.end_headers(); return
        length = int(self.headers.get("Content-Length", 0))
        req = json.loads(self.rfile.read(length) or "{}")
        lines = []
        for m in req.get("messages", []):
            role = m.get("role", "user")
            c = m.get("content", "")
            if isinstance(c, list):
                c = " ".join(p.get("text", "") for p in c if p.get("type") == "text")
            if role == "system":
                lines.append(f"[System Context]: {c}")
            else:
                lines.append(f"{role.upper()}: {c}")
        prompt = "\n".join(lines)
        try:
            res = main.agent.run(prompt)
            reply = getattr(res, "output_text", None) or getattr(res, "content", None) or str(res)
        except Exception as e:
            reply = f"[Agent Error]: {e}"

        if req.get("stream"):
            self.send_response(200); self._cors()
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            chunk = {"id": "chatcmpl-agent", "object": "chat.completion.chunk", "created": int(time.time()),
                     "model": MODEL_ID, "choices": [{"index": 0, "delta": {"content": reply}, "finish_reason": None}]}
            done = {"id": "chatcmpl-agent", "object": "chat.completion.chunk", "created": int(time.time()),
                    "model": MODEL_ID, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.write(f"data: {json.dumps(done)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()
        else:
            out = json.dumps({"id": "chatcmpl-agent", "object": "chat.completion", "created": int(time.time()),
                              "model": MODEL_ID, "choices": [{"index": 0, "message": {"role": "assistant", "content": reply}, "finish_reason": "stop"}]}).encode()
            self.send_response(200); self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers(); self.wfile.write(out)

print(f"STRATA Bridge ready on http://127.0.0.1:$port ({MODEL_ID})", flush=True)
ThreadingHTTPServer(("127.0.0.1", $port), Handler).serve_forever()
"@
    Set-Content -Path $bridgePy -Value $pyCode -Encoding UTF8
    Write-Host "`nStarting Mistral Cloud Agent [$agentName] on http://localhost:$port ..." -ForegroundColor Cyan
    Start-Process "uv" -ArgumentList "run", "python", $bridgePy -WorkingDirectory $agentDir -WindowStyle Hidden
} else {
    if (-not (Test-Path $serverExe)) {
        Write-Host "[!] llama-server.exe not found in $llamaDir" -ForegroundColor Red; exit
    }
    $cleanName = $selected.Name -replace '^\[GGUF\]\s*', ''
    $threads = [Math]::Max(4, [Environment]::ProcessorCount - 2)
    $totalRamGB = [Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
    $ctxSize = if ($totalRamGB -le 20) { "8192" } else { "32768" }
    $serverArgs = @(
        "-m", $selected.Path,
        "--alias", $cleanName,
        "--host", "127.0.0.1",
        "--port", "$port",
        "--path", $webuiDir,
        "-c", $ctxSize,
        "-ngl", "0",
        "-t", "$threads",
        "--cache-reuse", "256"
    )

    Write-Host "`nStarting Local Model [$cleanName] on http://localhost:$port ..." -ForegroundColor Cyan
    $winStyle = if ($verbose) { "Normal" } else { "Hidden" }
    Start-Process $serverExe -ArgumentList $serverArgs -WorkingDirectory $llamaDir -WindowStyle $winStyle
}

$online = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 400
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        $online = $true; break
    }
}

if (-not $online) {
    Write-Host "[!] Server failed to start on port $port. Re-run with 'code-llm -verbose' to see the error." -ForegroundColor Red
    exit 1
}

Write-Host "[OK] Server online at http://localhost:$port ($($mode.ToUpper()) MODE)" -ForegroundColor Green
if ($mode -eq "chat") { Start-Process "http://localhost:$port" }

