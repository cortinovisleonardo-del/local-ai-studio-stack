$ErrorActionPreference = "Stop"
$base = "C:\Tools\llama-cpp"
New-Item -ItemType Directory -Force -Path "$base\webui", "$base\presets", "$base\models" | Out-Null

# 1. Clone repo files into C:\Tools\llama-cpp
$s = [char]47
$repoUrl = "https:" + $s + $s + "github.com" + $s + "cortinovisleonardo-del" + $s + "local-ai-studio-stack.git"
$tmp = Join-Path $env:TEMP ("strata-setup-" + (Get-Random))
git clone --depth 1 $repoUrl $tmp
Copy-Item "$tmp\*" "$base\" -Recurse -Force
Remove-Item $tmp -Recurse -Force

# 2. Auto-download the latest llama-server.exe if missing: the CUDA build for NVIDIA GPUs, otherwise the CPU build
if (-not (Test-Path "$base\llama-server.exe")) {
    Write-Host "Fetching latest llama-server.exe release..." -ForegroundColor Cyan
    $apiHost = 'api' + '.github.com'
    $apiUrl = 'https:' + $s + $s + $apiHost + $s + 'repos' + $s + 'ggml-org' + $s + 'llama.cpp' + $s + 'releases?per_page=1'
    $rels = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "PowerShell" }
    $assets = @()
    $cuda = $null
    if ((Get-Command nvidia-smi -ErrorAction SilentlyContinue) -and ((nvidia-smi | Out-String) -match 'CUDA[^:|]*Version:\s*(\d+\.\d+)')) {
        # Newest CUDA build this driver supports
        $driverCuda = [version]$Matches[1]
        $cuda = $rels[0].assets | Where-Object { $_.name -match '^llama-.*-bin-win-cuda-(\d+\.\d+)-x64\.zip$' -and [version]$Matches[1] -le $driverCuda } |
            Sort-Object { [version]($_.name -replace '^.*-cuda-(\d+\.\d+)-x64\.zip$', '$1') } | Select-Object -Last 1
    }
    if ($cuda) {
        $cudaVer = $cuda.name -replace '^.*-cuda-(\d+\.\d+)-x64\.zip$', '$1'
        $assets = @($cuda) + @($rels[0].assets | Where-Object { $_.name -eq "cudart-llama-bin-win-cuda-$cudaVer-x64.zip" })
    } else {
        $assets = @($rels[0].assets | Where-Object { $_.name -match "bin-win-cpu-x64\.zip$" } | Select-Object -First 1)
    }
    if ($assets.Count) {
        foreach ($asset in $assets) {
            Write-Host "Downloading $($asset.name) ($([math]::Round($asset.size / 1MB)) MB)..." -ForegroundColor Cyan
            $zip = Join-Path $env:TEMP $asset.name
            Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip
            Expand-Archive -Path $zip -DestinationPath $base -Force
            Remove-Item $zip -Force
        }
        Write-Host "Installed llama-server.exe to $base" -ForegroundColor Green
    } else {
        Write-Host "[!] Could not find a llama.cpp Windows build automatically." -ForegroundColor Yellow
    }
}

# 3. Auto-download portable aria2c.exe if missing (for fast Hugging Face downloads)
if (-not (Test-Path "$base\aria2c.exe") -and -not (Get-Command aria2c -ErrorAction SilentlyContinue)) {
    Write-Host "Fetching portable aria2c.exe..." -ForegroundColor Cyan
    try {
        $ariaHost = 'api' + '.github.com'
        $ariaApi = 'https:' + $s + $s + $ariaHost + $s + 'repos' + $s + 'aria2' + $s + 'aria2' + $s + 'releases' + $s + 'latest'
        $ariaRel = Invoke-RestMethod -Uri $ariaApi -Headers @{ "User-Agent" = "PowerShell" } -TimeoutSec 10
        $ariaAsset = $ariaRel.assets | Where-Object { $_.name -match "win-64bit-build1\.zip$" } | Select-Object -First 1
        if ($ariaAsset) {
            $azip = Join-Path $env:TEMP "aria2.zip"
            $aext = Join-Path $env:TEMP "aria2-ext"
            Invoke-WebRequest -Uri $ariaAsset.browser_download_url -OutFile $azip
            Expand-Archive -Path $azip -DestinationPath $aext -Force
            $aexe = Get-ChildItem -Path $aext -Filter "aria2c.exe" -Recurse | Select-Object -First 1
            Copy-Item $aexe.FullName "$base\aria2c.exe" -Force
            Remove-Item $azip, $aext -Recurse -Force -ErrorAction SilentlyContinue
            Write-Host "Installed aria2c.exe to $base" -ForegroundColor Green
        }
    } catch {
        Write-Host "[!] Could not auto-download aria2c.exe." -ForegroundColor Yellow
    }
}

# 4. Check if Ollama is installed
$ollamaDir = Join-Path $env:LOCALAPPDATA "Programs\Ollama"
$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if ($ollamaCmd) {
    Write-Host "[OK] Ollama detected at $($ollamaCmd.Source)" -ForegroundColor Green
} elseif (Test-Path "$ollamaDir\ollama.exe") {
    $env:Path += ";$ollamaDir"
    Write-Host "[OK] Ollama detected at $ollamaDir\ollama.exe" -ForegroundColor Green
} else {
    Write-Host "[i] Ollama not found. 'hf-get' will save .gguf files directly to $base\models for 'code-llm'." -ForegroundColor Yellow
}

# 5. Create global code-llm.cmd launcher
$cmdWrapper = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"$base\start-llama.ps1`" %*"
Set-Content -Path "$base\code-llm.cmd" -Value $cmdWrapper -Encoding ASCII

# 6. Generate standalone hf-get.ps1 & global hf-get.cmd wrapper
$hfScriptPath = "$base\hf-get.ps1"
$hfGetCode = @'
param(
    [Parameter(Mandatory=$true, Position=0)]
    [string]$Url,

    [Parameter(Mandatory=$false, Position=1)]
    [string]$ModelName,

    [Parameter(Mandatory=$false, Position=2)]
    [string]$Token = $env:HF_TOKEN
)

$DestDir = "C:\Tools\llama-cpp\models"
New-Item -ItemType Directory -Force -Path $DestDir | Out-Null

$CleanUrl = $Url.Trim('"') -replace '/blob/', '/resolve/'
$BaseUrlNoQuery = ($CleanUrl -split '\?')[0]
$FileName = ($BaseUrlNoQuery -split '/') | Select-Object -Last 1

if ($FileName -notmatch '\.gguf$') {
    Write-Host "Errore: Il link deve puntare direttamente a un file .gguf (es. .../blob/main/modello.gguf)." -ForegroundColor Red
    exit 1
}

$TargetFile = Join-Path $DestDir $FileName
Write-Host "1/2 - Download accelerato (16 connessioni) in $DestDir\$FileName ..." -ForegroundColor Cyan

$ariaArgs = @("-x", "16", "-s", "16", "-k", "1M", "-c", "--summary-interval=1", "--user-agent=Mozilla/5.0", "-d", $DestDir, "-o", $FileName)
if (-not [string]::IsNullOrWhiteSpace($Token)) {
    $ariaArgs += "--header=Authorization: Bearer $($Token.Trim())"
}
$ariaArgs += $CleanUrl

& aria2c @ariaArgs

if ($LASTEXITCODE -eq 24) {
    $manualToken = Read-Host "Autorizzazione richiesta da Hugging Face. Incolla il tuo HF Token (hf_...)"
    if (-not [string]::IsNullOrWhiteSpace($manualToken)) {
        $retryArgs = @("-x", "16", "-s", "16", "-k", "1M", "-c", "--summary-interval=1", "--user-agent=Mozilla/5.0", "--header=Authorization: Bearer $($manualToken.Trim())", "-d", $DestDir, "-o", $FileName, $CleanUrl)
        & aria2c @retryArgs
    }
}

if ($LASTEXITCODE -ne 0 -or !(Test-Path -Path $TargetFile)) {
    Write-Host "Errore durante il download." -ForegroundColor Red
    exit 1
}

if ([string]::IsNullOrWhiteSpace($ModelName)) {
    $ModelName = [System.IO.Path]::GetFileNameWithoutExtension($FileName)
}

$FullPath = (Resolve-Path -Path $TargetFile).Path
$SafeModelName = ($ModelName -replace '\s+', '-').ToLower()

if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
    Write-Host "2/2 - Ollama non installato: modello GGUF salvato in $FullPath (pronto per 'code-llm')!" -ForegroundColor Green
    exit 0
}

if (-not (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)) {
    Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
    for ($i = 0; $i -lt 25; $i++) {
        Start-Sleep -Milliseconds 300
        if (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) { break }
    }
}

$TempModelfile = [System.IO.Path]::GetTempFileName()
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText($TempModelfile, "FROM `"$FullPath`"`n", $utf8NoBom)

Write-Host "2/2 - Registrazione di '$SafeModelName' in Ollama..." -ForegroundColor Green
ollama create $SafeModelName -f $TempModelfile
$exitCode = $LASTEXITCODE
Remove-Item -Path $TempModelfile -Force -ErrorAction SilentlyContinue

if ($exitCode -eq 0) {
    Write-Host "Fatto! Modello '$SafeModelName' pronto con: ollama run $SafeModelName (o 'code-llm')" -ForegroundColor Green
} else {
    Write-Host "Errore durante l'importazione in Ollama (codice $exitCode)." -ForegroundColor Red
}
'@
Set-Content -Path $hfScriptPath -Value $hfGetCode -Encoding UTF8
Set-Content -Path "$base\hf-get.cmd" -Value "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"$hfScriptPath`" %*" -Encoding ASCII

# 7. Add C:\Tools\llama-cpp to User PATH
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$base*") {
    [Environment]::SetEnvironmentVariable("Path", "$userPath;$base", "User")
}
if ($env:Path -notlike "*$base*") {
    $env:Path += ";$base"
}

Write-Host "`n[OK] STRATA setup complete! Open a new terminal and run 'hf-get <url>' or 'code-llm -chat'." -ForegroundColor Green

