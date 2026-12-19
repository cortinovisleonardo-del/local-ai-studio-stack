$ErrorActionPreference = "Stop"
$base = "C:\Tools\llama-cpp"
New-Item -ItemType Directory -Force -Path "$base\webui", "$base\presets", "$base\models" | Out-Null

$s = [char]47
$repoUrl = "https:" + $s + $s + "github.com" + $s + "cortinovisleonardo-del" + $s + "local-ai-studio-stack.git"
$tmp = Join-Path $env:TEMP ("strata-setup-" + (Get-Random))
git clone --depth 1 $repoUrl $tmp
Copy-Item "$tmp\*" "$base\" -Recurse -Force
Remove-Item $tmp -Recurse -Force

if (-not (Test-Path "$base\llama-server.exe")) {
    Write-Host "Fetching latest llama-server.exe release..." -ForegroundColor Cyan
    $apiHost = 'api' + '.github.com'
    $apiUrl = 'https:' + $s + $s + $apiHost + $s + 'repos' + $s + 'ggml-org' + $s + 'llama.cpp' + $s + 'releases' + $s + 'latest'
    $rel = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "PowerShell" }
    $asset = $rel.assets | Where-Object { $_.name -match "bin-win-cpu-x64\.zip$" } | Select-Object -First 1
    if ($asset) {
        $zip = Join-Path $env:TEMP "llama-win.zip"
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip
        Expand-Archive -Path $zip -DestinationPath $base -Force
        Remove-Item $zip -Force
        Write-Host "Installed llama-server.exe to $base" -ForegroundColor Green
    }
}

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$base*") {
    [Environment]::SetEnvironmentVariable("Path", "$userPath;$base", "User")
    $env:Path += ";$base"
}

if (-not (Test-Path $PROFILE)) { New-Item -ItemType File -Path $PROFILE -Force | Out-Null }
$profRaw = Get-Content $PROFILE -Raw -ErrorAction SilentlyContinue
if ($profRaw -notmatch "code-llm") {
    Add-Content -Path $PROFILE -Value "`r`nSet-Alias code-llm $base\start-llama.ps1"
}
Set-Alias -Name code-llm -Value "$base\start-llama.ps1" -Scope Global

Write-Host "`n[OK] STRATA setup complete! Run 'code-llm -chat' or 'code-llm -code' now." -ForegroundColor Gree
