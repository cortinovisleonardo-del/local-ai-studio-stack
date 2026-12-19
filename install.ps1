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

# 2. Auto-download latest Windows llama.cpp server binary if missing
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

# 3. Allow local PowerShell scripts & add C:\Tools\llama-cpp to User PATH
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$base*") {
    [Environment]::SetEnvironmentVariable("Path", "$userPath;$base", "User")
    $env:Path += ";$base"
}

# 4. Register 'code-llm' alias in both PS 5.1 and PS 7+ profiles
$docs = [Environment]::GetFolderPath("MyDocuments")
$profiles = @(
    "$docs\WindowsPowerShell\Microsoft.PowerShell_profile.ps1",
    "$docs\PowerShell\Microsoft.PowerShell_profile.ps1"
)
foreach ($p in $profiles) {
    if (-not (Test-Path $p)) { New-Item -ItemType File -Path $p -Force | Out-Null }
    $raw = Get-Content $p -Raw -ErrorAction SilentlyContinue
    if ($raw -notmatch "code-llm") {
        Add-Content -Path $p -Value "`r`nSet-Alias code-llm $base\start-llama.ps1"
    }
}
Set-Alias -Name code-llm -Value "$base\start-llama.ps1" -Scope Global

Write-Host "`n[OK] STRATA setup complete! Open a new PowerShell window and run 'code-llm -chat'." -ForegroundColor Green
