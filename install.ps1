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

# 2. Auto-download latest Windows CPU llama-server.exe if missing
if (-not (Test-Path "$base\llama-server.exe")) {
    Write-Host "Fetching latest llama-server.exe release..." -ForegroundColor Cyan
    $apiHost = 'api' + '.github.com'
    $apiUrl = 'https:' + $s + $s + $apiHost + $s + 'repos' + $s + 'ggml-org' + $s + 'llama.cpp' + $s + 'releases?per_page=1'
    $rels = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "PowerShell" }
    $asset = $rels[0].assets | Where-Object { $_.name -match "bin-win-cpu-x64\.zip$" } | Select-Object -First 1
    if ($asset) {
        $zip = Join-Path $env:TEMP "llama-win.zip"
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip
        Expand-Archive -Path $zip -DestinationPath $base -Force
        Remove-Item $zip -Force
        Write-Host "Installed llama-server.exe to $base" -ForegroundColor Green
    } else {
        Write-Host "[!] Could not locate win-cpu-x64 zip automatically." -ForegroundColor Yellow
    }
}

# 3. Check if Ollama is installed (for automatic local model discovery)
$ollamaDir = Join-Path $env:LOCALAPPDATA "Programs\Ollama"
$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if ($ollamaCmd) {
    Write-Host "[OK] Ollama detected at $($ollamaCmd.Source)" -ForegroundColor Green
} elseif (Test-Path "$ollamaDir\ollama.exe") {
    $env:Path += ";$ollamaDir"
    Write-Host "[OK] Ollama detected at $ollamaDir\ollama.exe" -ForegroundColor Green
} else {
    Write-Host "[i] Ollama not found. Place .gguf files in $base\models or install Ollama from ollama.com" -ForegroundColor Yellow
}

# 4. Create global code-llm.cmd launcher (works in PS 5.1, PS 7 & CMD)
$cmdWrapper = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"$base\start-llama.ps1`" %*"
Set-Content -Path "$base\code-llm.cmd" -Value $cmdWrapper -Encoding ASCII

# 5. Add C:\Tools\llama-cpp to User PATH
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$base*") {
    [Environment]::SetEnvironmentVariable("Path", "$userPath;$base", "User")
}
if ($env:Path -notlike "*$base*") {
    $env:Path += ";$base"
}

Write-Host "`n[OK] STRATA setup complete! Open a new terminal and run 'code-llm -chat' or 'code-llm -code'." -ForegroundColor Green
