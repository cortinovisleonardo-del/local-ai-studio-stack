param(
    [switch]$moe,
    [switch]$chat,
    [switch]$code,
    [switch]$stop,
    [switch]$restart,
    [switch]$status,
    [switch]$verbose,
    [switch]$bench,
    [switch]$delete,
    [switch]$noUpdate
)

$ErrorActionPreference = "SilentlyContinue"
$llamaDir = "C:\Tools\llama-cpp"
$serverExe = Join-Path $llamaDir "llama-server.exe"
$webuiDir = Join-Path $llamaDir "webui"
$port = 8080
$helperPort = 8081
$iniPath = Join-Path $llamaDir "models.ini"
$slotCacheDir = Join-Path $llamaDir "cache\slots"
$daemonStatePath = Join-Path $llamaDir "daemon-state.json"

function Start-DetachedProcess {
    param(
        [string]$FilePath,
        [string]$Arguments,
        [string]$WorkingDirectory,
        [switch]$ShowWindow
    )
    if ($ShowWindow) {
        $p = Start-Process -FilePath $FilePath -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -WindowStyle Normal -PassThru
        return $p.Id
    }
    # Win32_Process.Create spawns completely outside the terminal's console & Job Object so closing PowerShell/Terminal never kills it.
    $cmdLine = "`"$FilePath`" $Arguments"
    try {
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
        $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = $cmdLine
            CurrentDirectory = $WorkingDirectory
            ProcessStartupInformation = $startup
        }
        if ($res -and $res.ReturnValue -eq 0 -and $res.ProcessId) {
            return [int]$res.ProcessId
        }
    } catch {}
    $p = Start-Process -FilePath $FilePath -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru
    return $p.Id
}

$script:discoveredComfyDir = ""
$script:discoveredComfyPort = 8188

function Find-ComfyUI {
    $candidates = New-Object System.Collections.Generic.List[string]
    try {
        Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'ComfyUI' } | ForEach-Object {
            $cl = [string]$_.CommandLine
            if ($cl -match '--port(?:=|\s+)(\d{2,5})') { $script:discoveredComfyPort = [int]$Matches[1] }
            if ($cl -match '(["'']?)([A-Za-z]:\\[^"'']*?ComfyUI)\\main\.py\1') { $candidates.Add($Matches[2]) }
            elseif ($_.ExecutablePath -and $_.ExecutablePath -match 'comfy') { $candidates.Add((Split-Path -Parent $_.ExecutablePath)) }
        }
    } catch {}
    $known = New-Object System.Collections.Generic.List[string]
    try {
        $d = [Environment]::GetFolderPath("Desktop"); if ($d) { $known.Add($d) }
        $doc = [Environment]::GetFolderPath("MyDocuments"); if ($doc) { $known.Add($doc) }
    } catch {}
    foreach ($odEnv in @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial)) {
        if ($odEnv) {
            foreach ($s in @("Desktop", "Documents", "Documenti", "Downloads", "Download")) {
                $p = Join-Path $odEnv $s
                if (Test-Path $p) { $known.Add($p) }
            }
        }
    }
    foreach ($s in @("Desktop", "Documents", "Documenti", "Downloads", "Download")) {
        $p = Join-Path $env:USERPROFILE $s
        if (Test-Path $p) { $known.Add($p) }
    }
    foreach ($kf in ($known | Select-Object -Unique)) {
        $candidates.Add((Join-Path $kf "ComfyUI"))
        $candidates.Add((Join-Path $kf "ComfyUI_windows_portable"))
        $candidates.Add((Join-Path $kf "ComfyUI_windows_portable\ComfyUI"))
        Get-ChildItem -Path $kf -Directory -Filter "*comfy*" -ErrorAction SilentlyContinue | ForEach-Object {
            $candidates.Add($_.FullName)
            $candidates.Add((Join-Path $_.FullName "ComfyUI"))
        }
    }
    $direct = @(
        (Join-Path $env:USERPROFILE "ComfyUI"),
        (Join-Path $env:USERPROFILE "ComfyUI_windows_portable"),
        (Join-Path $env:USERPROFILE "ComfyUI_windows_portable\ComfyUI"),
        (Join-Path $env:USERPROFILE "pinokio\api\comfyui.git\app"),
        (Join-Path $env:LOCALAPPDATA "Programs\@comfyorgcomfyui-electron"),
        (Join-Path $env:APPDATA "StabilityMatrix\Packages\ComfyUI"),
        (Join-Path $env:APPDATA "StabilityMatrix\Data\Packages\ComfyUI")
    )
    foreach ($p in $direct) { if ($p) { $candidates.Add($p) } }
    Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | ForEach-Object {
        $root = $_.Root
        $candidates.Add((Join-Path $root "ComfyUI"))
        $candidates.Add((Join-Path $root "ComfyUI_windows_portable"))
        $candidates.Add((Join-Path $root "ComfyUI_windows_portable\ComfyUI"))
        foreach ($parent in @("AI", "Apps", "Tools", "Dev", "Models", "StabilityMatrix", "Pinokio")) {
            $sub = Join-Path $root $parent
            if (Test-Path $sub) {
                $candidates.Add((Join-Path $sub "ComfyUI"))
                $candidates.Add((Join-Path $sub "ComfyUI_windows_portable"))
                $candidates.Add((Join-Path $sub "ComfyUI_windows_portable\ComfyUI"))
                $candidates.Add((Join-Path $sub "Data\Packages\ComfyUI"))
                $candidates.Add((Join-Path $sub "Packages\ComfyUI"))
            }
        }
    }
    foreach ($c in $candidates) {
        if (-not $c -or -not (Test-Path $c)) { continue }
        $real = $c
        if ((Test-Path (Join-Path $c "resources\ComfyUI\main.py")) -and -not (Test-Path (Join-Path $c "main.py"))) {
            $real = Join-Path $c "resources\ComfyUI"
        } elseif ((Test-Path (Join-Path $c "ComfyUI\main.py")) -and -not (Test-Path (Join-Path $c "main.py"))) {
            $real = Join-Path $c "ComfyUI"
        }
        if ((Test-Path (Join-Path $real "main.py")) -and (Test-Path (Join-Path $real "nodes.py"))) {
            $parentDir = Split-Path -Parent $real
            $gpuBat = Join-Path $parentDir "run_nvidia_gpu.bat"
            if (Test-Path $gpuBat) {
                $batTxt = Get-Content $gpuBat -Raw -ErrorAction SilentlyContinue
                if ($batTxt -match '--port(?:=|\s+)(\d{2,5})') { $script:discoveredComfyPort = [int]$Matches[1] }
            }
            $script:discoveredComfyDir = $real
            return $real
        }
    }
    return ""
}

function Start-HelperDaemon {
    $py = (Get-Command python -ErrorAction SilentlyContinue).Source
    if ($py -and $py -notlike "*\WindowsApps\*") {
        $args = "`"$llamaDir\studio.py`" --port $helperPort --ui-port $port"
        if ($script:discoveredComfyDir) {
            $args += " --comfy-dir `"$($script:discoveredComfyDir)`" --comfy-port $($script:discoveredComfyPort)"
        }
        return Start-DetachedProcess -FilePath $py -Arguments $args -WorkingDirectory $llamaDir
    }
    Write-Host "[!] Python not found: model downloads, fit tags, slot cache and PC usage will be off." -ForegroundColor Yellow
    return $null
}

function Get-LlamaCaps {
    param([string]$ExePath)
    $caps = @{ noWarmup = $false; flashAttn = $false; slotSave = $false; specType = $false; ngramMod = $false; ngramSimple = $false; threadsBatch = $false }
    try {
        $helpText = (& $ExePath --help 2>&1 | Out-String)
        $caps.noWarmup     = $helpText -match '--no-warmup'
        $caps.flashAttn    = $helpText -match '--flash-attn|-fa\b'
        $caps.slotSave     = $helpText -match '--slot-save-path'
        $caps.specType     = $helpText -match '--spec-type'
        $caps.ngramMod     = $helpText -match 'ngram-mod'
        $caps.ngramSimple  = $helpText -match 'ngram-simple'
        $caps.threadsBatch = $helpText -match '--threads-batch|-tb\b'
    } catch {}
    return $caps
}

function Save-DaemonState {
    param([hashtable]$State)
    try {
        $utf8 = New-Object System.Text.UTF8Encoding $false
        [System.IO.File]::WriteAllText($daemonStatePath, ($State | ConvertTo-Json -Depth 4), $utf8)
    } catch {}
}

function Read-DaemonState {
    if (Test-Path $daemonStatePath) {
        try { return Get-Content $daemonStatePath -Raw | ConvertFrom-Json } catch {}
    }
    return $null
}

function Test-ServerOnline {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) { return $false }
    try {
        Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2 | Out-Null
        return $true
    } catch { return $false }
}

function Stop-Studio {
    # Best-effort save of active KV-cache slot before shutting down (short timeout so stop never hangs)
    try {
        Invoke-RestMethod -Uri "http://127.0.0.1:$helperPort/slot-cache/save-active" -Method Post -TimeoutSec 3 | Out-Null
    } catch {}
    $found = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    foreach ($p in $found) { & taskkill.exe /f /t /pid $p 2>&1 | Out-Null }
    $helperPids = @(Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    foreach ($p in $helperPids) { & taskkill.exe /f /t /pid $p 2>&1 | Out-Null }
    Get-CimInstance Win32_Process -Filter "Name LIKE 'python%'" | Where-Object { $_.CommandLine -like "*$llamaDir\studio.py*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Remove-Item -Path $daemonStatePath -Force -ErrorAction SilentlyContinue
    return $found
}

# --- -stop: Kill any server listening on port 8080 & helper ---
if ($stop) {
    $stopped = @(Stop-Studio)
    if ($stopped.Count) {
        Write-Host "Saved active cache (if any) and stopped SL Multitasker (PID $($stopped -join ', ')) on port $port." -ForegroundColor Green
    } else {
        Write-Host "No active server found on port $port." -ForegroundColor Yellow
    }
    exit
}

# --- -status: Inspect detached daemon, model, backend, RAM & slot cache ---
if ($status) {
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        Write-Host "Status: OFFLINE (Port $port is free)" -ForegroundColor Yellow
        exit
    }
    $pidVal = ($conns | Select-Object -First 1).OwningProcess
    $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
    $ramGB = [math]::Round(((@($proc) + @(Get-Process llama-server -ErrorAction SilentlyContinue)) | Sort-Object Id -Unique | Measure-Object WorkingSet64 -Sum).Sum / 1GB, 2)
    $st = Read-DaemonState
    try {
        $mInfo = Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2
        $active = @($mInfo.data | Where-Object { -not $_.status -or $_.status.value -eq "loaded" })
        $mName = if ($active.Count) { $active[0].id } else { "(none loaded)" }
    } catch { $mName = "Unknown / Starting" }
    $slotInfo = "off"
    try {
        $sc = Invoke-RestMethod -Uri "http://127.0.0.1:$helperPort/slot-cache" -TimeoutSec 2
        $slotInfo = "$($sc.count) slot(s), $([math]::Round($sc.totalBytes / 1MB, 1)) MB / $([math]::Round($sc.capBytes / 1GB, 1)) GB"
    } catch {}
    Write-Host "Status : ONLINE (http://localhost:$port) [detached background service]" -ForegroundColor Green
    Write-Host "Process: $($proc.ProcessName) (PID $pidVal) | RAM: $ramGB GB"
    if ($st -and $st.backend) { Write-Host "Backend: $($st.backend) | Flags: $($st.flags)" }
    if ($st -and $st.startedAt) { Write-Host "Started: $($st.startedAt)" }
    Write-Host "Model  : $mName"
    Write-Host "Slots  : $slotInfo"
    exit
}

function Sync-LatestBuild {
    if ($env:SL_UPDATED_REEXEC -eq "1") { return $false }
    if ($noUpdate -or $env:SL_NO_UPDATE -eq "1") {
        $reason = if ($noUpdate) { "-noUpdate" } else { "SL_NO_UPDATE=1" }
        Write-Host "[i] Update check skipped ($reason)." -ForegroundColor DarkGray
        return $false
    }
    $s = [char]47
    $repoSlug = "cortinovisleonardo-del" + $s + "local-ai-studio-stack"
    $repoUrl = "https:" + $s + $s + "github.com" + $s + $repoSlug + ".git"
    $shaPath = Join-Path $llamaDir ".sl-build-sha"
    $localSha = if (Test-Path $shaPath) { ([string](Get-Content $shaPath -Raw -ErrorAction SilentlyContinue)).Trim().ToLower() } else { "" }
    $localShort = if ($localSha.Length -ge 7) { $localSha.Substring(0, 7) } else { "" }
    $remoteSha = ""
    $hasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
    $prevPrompt = $env:GIT_TERMINAL_PROMPT
    $env:GIT_TERMINAL_PROMPT = "0"
    Write-Host "Checking GitHub for SL Multitasker updates..." -ForegroundColor DarkGray
    try {
        # Prefer git ls-remote (hits Git directly — avoids stale/ping-ponging GitHub REST API CDN cache).
        if ($hasGit) {
            try {
                $lsOut = (& git ls-remote --exit-code $repoUrl HEAD 2>$null | Select-Object -First 1)
                if ($lsOut -and $lsOut -match '^([0-9a-fA-F]{40})\s+') { $remoteSha = $Matches[1].ToLower() }
            } catch {}
        }
        # Fallback to GitHub REST API only when git is unavailable or ls-remote failed.
        if (-not $remoteSha) {
            try {
                $apiUrl = "https:" + $s + $s + "api.github.com" + $s + "repos" + $s + $repoSlug + $s + "commits" + $s + "HEAD"
                $hdrs = @{ "User-Agent" = "SL-Multitasker"; "Cache-Control" = "no-cache, no-store"; "Pragma" = "no-cache" }
                $meta = Invoke-RestMethod -Uri $apiUrl -Headers $hdrs -TimeoutSec 4 -ErrorAction Stop
                if ($meta -and $meta.sha) { $remoteSha = ([string]$meta.sha).ToLower() }
            } catch {}
        }
        if (-not $remoteSha) {
            $curNote = if ($localShort) { " (current: $localShort)" } else { "" }
            Write-Host "[!] Update check could not reach GitHub$curNote. Continuing offline." -ForegroundColor Yellow
            return $false
        }
        $shortSha = $remoteSha.Substring(0, [Math]::Min(7, $remoteSha.Length))
        if ($localSha -and ($localSha -eq $remoteSha)) {
            Write-Host "[OK] SL Multitasker is up to date ($shortSha)." -ForegroundColor Green
            return $false
        }

        $verLabel = if ($localShort) { "$localShort -> $shortSha" } else { $shortSha }
        Write-Host "[i] New SL Multitasker build found ($verLabel). Updating..." -ForegroundColor Cyan

        $tmp = Join-Path $env:TEMP ("sl-multitasker-update-" + (Get-Random))
        $zip = "$tmp.zip"
        $srcDir = ""
        $appliedSha = $remoteSha
        try {
            if ($hasGit) {
                & git clone --depth 1 $repoUrl $tmp 2>$null | Out-Null
                if ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $tmp "start-llama.ps1"))) {
                    $srcDir = $tmp
                    $clonedSha = (& git -C $tmp rev-parse HEAD 2>$null | Select-Object -First 1)
                    if ($clonedSha -and $clonedSha.Trim() -match '^[0-9a-fA-F]{40}$') {
                        $appliedSha = $clonedSha.Trim().ToLower()
                    }
                    if ($localSha -and ($appliedSha -eq $localSha)) {
                        Write-Host "[OK] SL Multitasker is up to date ($localShort)." -ForegroundColor Green
                        return $false
                    }
                }
            }
            if (-not $srcDir) {
                $zipUrl = "https:" + $s + $s + "github.com" + $s + $repoSlug + $s + "archive" + $s + "HEAD.zip"
                Invoke-WebRequest -Uri $zipUrl -Headers @{ "User-Agent" = "SL-Multitasker"; "Cache-Control" = "no-cache" } -OutFile $zip -TimeoutSec 20 -ErrorAction Stop
                Expand-Archive -Path $zip -DestinationPath $tmp -Force -ErrorAction Stop
                $nested = Get-ChildItem -Path $tmp -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($nested -and (Test-Path (Join-Path $nested.FullName "start-llama.ps1"))) {
                    $srcDir = $nested.FullName
                }
            }
            if (-not $srcDir) {
                Write-Host "[!] Could not download latest build. Continuing with current version." -ForegroundColor Yellow
                return $false
            }
            $exclude = @(".git", ".github", "models", "models.ini", "cache", "daemon-state.json", "presets", ".sl-build-sha", "code-llm.cmd", "hf-get.cmd", "hf-get.ps1")
            Get-ChildItem -Path $srcDir -Force -ErrorAction SilentlyContinue | Where-Object { $exclude -notcontains $_.Name } | ForEach-Object {
                Copy-Item -Path $_.FullName -Destination $llamaDir -Recurse -Force -ErrorAction SilentlyContinue
            }
            $utf8 = New-Object System.Text.UTF8Encoding $false
            [System.IO.File]::WriteAllText($shaPath, $appliedSha, $utf8)
            $appliedShort = $appliedSha.Substring(0, [Math]::Min(7, $appliedSha.Length))
            Write-Host "[OK] Updated SL Multitasker to $appliedShort (models & settings preserved)." -ForegroundColor Green
            return $true
        } finally {
            if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
            if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
        }
    } finally {
        $env:GIT_TERMINAL_PROMPT = $prevPrompt
    }
}

# --- Auto-update SL Multitasker to the latest GitHub build (skip for -stop, -status, -delete, -noUpdate) ---
if (-not $delete) {
    $didUpdate = Sync-LatestBuild
    if ($didUpdate) {
        # Reload local helper (studio.py) if it is running without disturbing the loaded LLM.
        $helperPids = @(Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
        if ($helperPids.Count -gt 0) {
            foreach ($hp in $helperPids) { & taskkill.exe /f /t /pid $hp 2>&1 | Out-Null }
            Start-Sleep -Milliseconds 300
            Find-ComfyUI | Out-Null
            Start-HelperDaemon | Out-Null
        }
        $reexecArgs = @{}
        foreach ($kv in $PSBoundParameters.GetEnumerator()) { $reexecArgs[$kv.Key] = $kv.Value }
        $env:SL_UPDATED_REEXEC = "1"
        try {
            & (Join-Path $llamaDir "start-llama.ps1") @reexecArgs
        } finally {
            Remove-Item Env:\SL_UPDATED_REEXEC -ErrorAction SilentlyContinue
        }
        exit $LASTEXITCODE
    }
}

# --- Fast reattach if the detached background daemon is already online ---
if (-not $restart -and -not $bench -and -not $delete -and ($chat -or $code -or (-not $moe))) {
    if (($chat -or $code) -and (Test-ServerOnline)) {
        if (-not (Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)) {
            Start-HelperDaemon | Out-Null
        }
        Write-Host "[OK] SL Multitasker is already running in the background at http://localhost:$port (use -restart to reload, -stop to shut down)." -ForegroundColor Green
        if ($chat) {
            $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            Start-Process "http://localhost:$port/?v=$uiBust"
        }
        exit
    }
}

# --- Session Mode Selection ---
$mode = $null
if ($bench) {
    $mode = "bench"
} elseif ($chat) {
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
if ($mode -eq "chat" -and -not $restart -and (Test-ServerOnline)) {
    if (-not (Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)) {
        Start-HelperDaemon | Out-Null
    }
    Write-Host "[OK] Reattached to running SL Multitasker daemon at http://localhost:$port." -ForegroundColor Green
    $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Start-Process "http://localhost:$port/?v=$uiBust"
    exit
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
            if ($_.Name -notlike "mmproj*" -and ($_.Name -notmatch "-(\d{5})-of-\d{5}\.gguf$" -or $Matches[1] -eq "00001")) {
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

# 4. Discover ComfyUI (optional - does not wake it automatically at startup)
$comfyPath = Find-ComfyUI
if ($comfyPath) {
    $comfyUp = [bool](Get-NetTCPConnection -LocalPort $script:discoveredComfyPort -State Listen -ErrorAction SilentlyContinue)
    $comfyStatus = if ($comfyUp) { "running on port $($script:discoveredComfyPort)" } else { "ready to start from SL Multitasker" }
    Write-Host "[OK] Found ComfyUI at $comfyPath ($comfyStatus)" -ForegroundColor DarkCyan
}

if ($models.Count -eq 0 -and $mode -ne "chat") {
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
if (-not $selected -and $models.Count) {
    Write-Host "`n=== Available Models & Agents ===" -ForegroundColor Cyan
    for ($i = 0; $i -lt $models.Count; $i++) {
        $tag = if ($models[$i].Type -eq "agent") { "CLOUD AGENT" } else { "$($models[$i].SizeGB) GB" }
        Write-Host ("[{0}] {1,-50} ({2})" -f ($i + 1), $models[$i].Name, $tag)
    }
    $hint = if ($mode -eq "chat") { "Select number (or press Enter to choose in the browser)" } else { "Select number" }
    $answer = "$(Read-Host "`n$hint")".Trim()
    if ($answer -or $mode -ne "chat") {
        $choice = ($answer -as [int]) - 1
        if ($choice -lt 0 -or $choice -ge $models.Count) { Write-Host "Invalid selection."; exit }
        $selected = $models[$choice]
    }
}

# Stop any previous server on port 8080
Stop-Studio | Out-Null
Start-Sleep -Milliseconds 300
# --- -bench: compare GPU and CPU speed on this PC ---
if ($bench) {
    if ($selected.Type -ne "local") { Write-Host "Only local models can be benchmarked."; exit }
    Add-Type -AssemblyName System.Windows.Forms
    if ([System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -eq "Offline") {
        Write-Host "[!] On battery: the GPU and CPU run slower. Plug in the charger for real results." -ForegroundColor Yellow
    }
    Write-Host "`nBenchmarking, this takes a few minutes. Close other apps first. Higher t/s is faster; pp = reading the prompt, tg = writing the reply." -ForegroundColor Cyan
    $benchExe = Join-Path $llamaDir "llama-bench.exe"
    Write-Host "`nGPU (what code-llm uses):" -ForegroundColor Green
    & $benchExe -m $selected.Path -fitt 256 -ctk q8_0 -ctv q8_0 -p 512 -n 64 -r 3
    Write-Host "`nCPU only:" -ForegroundColor Green
    & $benchExe -m $selected.Path -dev none -ngl 0 -p 128 -n 32 -r 2
    exit
}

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

print(f"SL Multitasker Bridge ready on http://127.0.0.1:$port ({MODEL_ID})", flush=True)
ThreadingHTTPServer(("127.0.0.1", $port), Handler).serve_forever()
"@
    Set-Content -Path $bridgePy -Value $pyCode -Encoding UTF8
    Write-Host "`nStarting Mistral Cloud Agent [$agentName] on http://localhost:$port ..." -ForegroundColor Cyan
    Start-Process "uv" -ArgumentList "run", "python", $bridgePy -WorkingDirectory $agentDir -WindowStyle Hidden
} else {
    if (-not (Test-Path $serverExe)) {
        Write-Host "[!] llama-server.exe not found in $llamaDir" -ForegroundColor Red; exit
    }
    $cleanName = "$($selected.Name)" -replace '^\[GGUF\]\s*', ''
    $logicalThreads = [Environment]::ProcessorCount
    $physicalCores = $logicalThreads
    try {
        $cpuObj = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cpuObj -and $cpuObj.NumberOfCores) { $physicalCores = [int]$cpuObj.NumberOfCores }
    } catch {}
    $threads = [Math]::Max(2, [Math]::Min($physicalCores, $logicalThreads - 1))
    $batchThreads = [Math]::Max($threads, $logicalThreads - 1)
    $totalRamGB = [Math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
    $profilePath = Join-Path $llamaDir "device-profile.json"
    $deviceProfile = $null
    if (Test-Path $profilePath) {
        try { $deviceProfile = Get-Content $profilePath -Raw | ConvertFrom-Json } catch {}
    }
    $ctxSize = if ($deviceProfile -and $deviceProfile.recommendedCtx -ge 1024) { "$($deviceProfile.recommendedCtx)" }
               elseif ($totalRamGB -le 20) { "8192" } else { "32768" }
    New-Item -ItemType Directory -Force -Path $slotCacheDir | Out-Null
    $caps = Get-LlamaCaps -ExePath $serverExe
    $activeFlags = @()
    $serverArgs = @(
        "--host", "127.0.0.1",
        "--port", "$port",
        "--path", "`"$webuiDir`"",
        "-t", "$threads",
        "--cache-reuse", "256"
    )
    if ($caps.threadsBatch) { $serverArgs += "-tb", "$batchThreads"; $activeFlags += "-tb $batchThreads" }
    if ($caps.noWarmup)     { $serverArgs += "--no-warmup"; $activeFlags += "--no-warmup" }
    if ($caps.flashAttn)    { $serverArgs += "-fa", "auto"; $activeFlags += "-fa auto" }
    if ($caps.slotSave)     { $serverArgs += "--slot-save-path", "`"$slotCacheDir`""; $activeFlags += "slot-cache" }
    if ($caps.specType) {
        $specKind = if ($caps.ngramMod) { "ngram-mod" } elseif ($caps.ngramSimple) { "ngram-simple" } else { $null }
        if ($specKind) { $serverArgs += "--spec-type", $specKind; $activeFlags += $specKind }
    }
    $gpuDll = Get-ChildItem $llamaDir -Filter "ggml-*.dll" | Where-Object { $_.Name -match "cuda|vulkan|sycl|hip|rocm|opencl" } | Select-Object -First 1
    $backendName = "CPU"
    if ($gpuDll) {
        $backendName = ($gpuDll.BaseName -replace '^ggml-', '').ToUpper()
        Write-Host "Backend: $backendName | Default context: $ctxSize | Fast flags: $($activeFlags -join ', ')" -ForegroundColor DarkGray
        # Measured on an RTX 5050 8 GB: these nearly double the speed of llama.cpp's defaults, which leave part of the model on the CPU.
        # It still picks the GPU layers itself, so bigger models are split with RAM. One slot = one reply at a time.
        # ponytail: the compressed cache needs flash attention; if a rare model refuses to load, remove the -ctk/-ctv pair.
        $serverArgs += "--fit-target", "256", "-np", "1", "-ctk", "q8_0", "-ctv", "q8_0"
    } else {
        Write-Host "Backend: CPU | Default context: $ctxSize | Fast flags: $($activeFlags -join ', ')" -ForegroundColor DarkGray
        $serverArgs += "-ngl", "0"
    }

    if ($mode -eq "chat") {
        # Router mode: put the default ctx-size in [*] so per-model ctx-size overrides take effect on reload
        $savedCtx = @{}
        if (Test-Path $iniPath) {
            $curSec = ""
            foreach ($line in Get-Content $iniPath) {
                if ($line -match '^\[(.+)\]$') { $curSec = $Matches[1] }
                elseif ($curSec -and $curSec -ne "*" -and $line -match '^\s*ctx-size\s*=\s*(\d+)\s*$') { $savedCtx[$curSec] = $Matches[1] }
            }
        }
        $ini = "version = 1`n`n[*]`nctx-size = $ctxSize`n"
        $used = @{}
        foreach ($m in @($models | Where-Object { $_.Type -eq "local" })) {
            $id = ($m.Name -replace '^\[GGUF\]\s*', '') -replace '[^A-Za-z0-9._ -]', '-'
            while ($used[$id]) { $id += "-2" }
            $used[$id] = $true
            if ($selected -and $m.Path -eq $selected.Path) { $cleanName = $id }
            $ini += "`n[$id]`nmodel = $($m.Path)`n"
            if ($savedCtx.ContainsKey($id)) { $ini += "ctx-size = $($savedCtx[$id])`n" }
        }
        [System.IO.File]::WriteAllText($iniPath, $ini, (New-Object System.Text.UTF8Encoding $false))
        $serverArgs += "--models-preset", "`"$iniPath`"", "--models-max", "1", "--cors-origins", "localhost"
        Write-Host "`nStarting detached SL Multitasker service on http://localhost:$port ..." -ForegroundColor Cyan
    } else {
        $serverArgs += "-c", $ctxSize, "-m", "`"$($selected.Path)`"", "--alias", "`"$cleanName`""
        Write-Host "`nStarting detached Local Model [$cleanName] on http://localhost:$port ..." -ForegroundColor Cyan
    }
    $llamaPid = Start-DetachedProcess -FilePath $serverExe -Arguments ($serverArgs -join " ") -WorkingDirectory $llamaDir -ShowWindow:$verbose
}

$online = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 350
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        $online = $true; break
    }
}

if (-not $online) {
    Write-Host "[!] Server failed to start on port $port. Re-run with 'code-llm -restart -verbose' to see the error." -ForegroundColor Red
    exit 1
}

$helperPid = $null
Write-Host "[OK] Server online at http://localhost:$port ($($mode.ToUpper()) MODE) - stays running after you close this window or tab." -ForegroundColor Green
Write-Host "     Stop anytime with: code-llm -stop | Status: code-llm -status | Restart: code-llm -restart" -ForegroundColor DarkGray
if ($mode -eq "chat") {
    $helperPid = Start-HelperDaemon
    if ($selected -and $selected.Type -eq "local") {
        Write-Host "Loading [$cleanName]..." -ForegroundColor Cyan
        $loadT0 = Get-Date
        Invoke-RestMethod -Uri "http://127.0.0.1:$port/models/load" -Method Post -ContentType "application/json" -Body (@{ model = $cleanName } | ConvertTo-Json) -TimeoutSec 60 | Out-Null
        $loadSecs = [math]::Round(((Get-Date) - $loadT0).TotalSeconds, 1)
        Write-Host "[OK] Loaded [$cleanName] in ${loadSecs}s." -ForegroundColor Green
        if ($loadSecs -ge 20) {
            Write-Host "[i] Tip: If cold loading feels slow, adding $llamaDir\models to Windows Security exclusions prevents antivirus from re-scanning large .gguf files on every load." -ForegroundColor Yellow
        }
    }
    $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Start-Process "http://localhost:$port/?v=$uiBust"
}
Save-DaemonState @{
    llamaPid  = $llamaPid
    helperPid = $helperPid
    mode      = $mode
    backend   = if ($backendName) { $backendName } else { "AGENT" }
    flags     = ($activeFlags -join ", ")
    startedAt = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    slotPath  = $slotCacheDir
}
