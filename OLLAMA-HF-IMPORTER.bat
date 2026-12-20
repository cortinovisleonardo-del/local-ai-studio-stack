<# :
@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-Expression ([System.IO.File]::ReadAllText('%~f0', [System.Text.Encoding]::UTF8))"
exit /b
#>

try {
    $pol = Get-ExecutionPolicy -Scope CurrentUser
    if ($pol -eq 'Undefined' -or $pol -eq 'Restricted') {
        Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction SilentlyContinue
    }
} catch { }

function Ensure-Aria2 {
    if (Get-Command aria2c -ErrorAction SilentlyContinue) { return $true }
    $toolsDir = "C:\Tools\llama-cpp"
    New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
    Write-Host "Download rapido di aria2c.exe portatile in $toolsDir ..." -ForegroundColor Cyan
    try {
        $s = [char]47
        $apiHost = 'api' + '.github.com'
        $api = "https:" + $s + $s + $apiHost + $s + "repos" + $s + "aria2" + $s + "aria2" + $s + "releases" + $s + "latest"
        $rel = Invoke-RestMethod -Uri $api -Headers @{ "User-Agent" = "PowerShell" } -TimeoutSec 10
        $asset = $rel.assets | Where-Object { $_.name -match "win-64bit-build1\.zip$" } | Select-Object -First 1
        $zip = Join-Path $env:TEMP "aria2.zip"
        $ext = Join-Path $env:TEMP "aria2-ext"
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -TimeoutSec 30
        Expand-Archive -Path $zip -DestinationPath $ext -Force
        $exe = Get-ChildItem -Path $ext -Filter "aria2c.exe" -Recurse | Select-Object -First 1
        Copy-Item $exe.FullName (Join-Path $toolsDir "aria2c.exe") -Force
        Remove-Item $zip, $ext -Recurse -Force -ErrorAction SilentlyContinue
        $env:Path += ";$toolsDir"
        return $true
    } catch {
        Write-Host "Errore download aria2c: $_" -ForegroundColor Red
        return $false
    }
}

$HasAria = [bool](Get-Command aria2c -ErrorAction SilentlyContinue)
$ModelsDir = "C:\Tools\llama-cpp\models"
New-Item -ItemType Directory -Force -Path $ModelsDir | Out-Null

Clear-Host
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "   HF GGUF Downloader & Ollama Importer   " -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "Cartella modelli: $ModelsDir" -ForegroundColor DarkGray
Write-Host "1. Installa/aggiorna il comando globale 'hf-get' + auto-install aria2"

if ($HasAria) {
    Write-Host "2. Modalita Interattiva Rapida (inserisci link e nome GGUF ora)" -ForegroundColor Green
} else {
    Write-Host "2. [NON DISPONIBILE] Modalita Interattiva Rapida (usa prima Opzione 1)" -ForegroundColor DarkGray
}
Write-Host ""

function Import-GgufToOllama {
    param(
        [string]$Url,
        [string]$ModelName,
        [string]$Token = $env:HF_TOKEN
    )

    if (-not (Ensure-Aria2)) { return }

    $DestDir = "C:\Tools\llama-cpp\models"
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null

    $CleanUrl = $Url.Trim('"') -replace '/blob/', '/resolve/'
    $BaseUrlNoQuery = ($CleanUrl -split '\?')[0]
    $FileName = ($BaseUrlNoQuery -split '/') | Select-Object -Last 1

    if ($FileName -notmatch '\.gguf$') {
        Write-Host "Errore: Il link deve puntare direttamente a un file .gguf (es. .../blob/main/modello.gguf), non a una cartella (/tree/main)." -ForegroundColor Red
        return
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
        Write-Host "`n[!] Autorizzazione richiesta da Hugging Face (repo gated/privato o token mancante)." -ForegroundColor Yellow
        $manualToken = Read-Host "Incolla il tuo Hugging Face Token (hf_...) oppure premi INVIO per annullare"
        if (-not [string]::IsNullOrWhiteSpace($manualToken)) {
            $retryArgs = @("-x", "16", "-s", "16", "-k", "1M", "-c", "--summary-interval=1", "--user-agent=Mozilla/5.0", "--header=Authorization: Bearer $($manualToken.Trim())", "-d", $DestDir, "-o", $FileName, $CleanUrl)
            & aria2c @retryArgs
        }
    }

    if ($LASTEXITCODE -ne 0 -or !(Test-Path -Path $TargetFile)) {
        Write-Host "Errore durante il download (codice $LASTEXITCODE). Verifica che il link sia pubblico o che tu abbia accettato i termini del modello su Hugging Face." -ForegroundColor Red
        return
    }

    if ([string]::IsNullOrWhiteSpace($ModelName)) {
        $ModelName = [System.IO.Path]::GetFileNameWithoutExtension($FileName)
    }

    $FullPath = (Resolve-Path -Path $TargetFile).Path
    $SafeModelName = ($ModelName -replace '\s+', '-').ToLower()

    if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
        Write-Host "2/2 - Ollama non installato: modello GGUF salvato in $FullPath (pronto per 'code-llm')!" -ForegroundColor Green
        return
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
}

$Scelta = Read-Host "Scegli un'opzione (1 o 2)"

switch ($Scelta) {
    "1" {
        if (-not (Ensure-Aria2)) {
            Read-Host "Premi INVIO per chiudere"
            break
        }

        $hfScriptPath = "C:\Tools\llama-cpp\hf-get.ps1"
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
        Set-Content -Path "C:\Tools\llama-cpp\hf-get.cmd" -Value "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"$hfScriptPath`" %*" -Encoding ASCII

        Write-Host "`nInstallazione completata! Usa 'hf-get <link_gguf>' da qualsiasi terminale. Modelli salvati in $ModelsDir" -ForegroundColor Green
        Read-Host "`nPremi INVIO per uscire"
    }
    "2" {
        if (-not $HasAria) {
            Write-Host "`nOpzione 2 bloccata: 'aria2c' non e stato trovato sul sistema. Usa prima l'Opzione 1." -ForegroundColor Red
            Read-Host "Premi INVIO per uscire"
            break
        }
        Write-Host "`n--- GUIDA RAPIDA ---" -ForegroundColor Yellow
        Write-Host "Incolla il link diretto al SINGOLO FILE .gguf (deve finire con .gguf, NON con /tree/main)." -ForegroundColor Gray
        $Url = Read-Host "Incolla il link Hugging Face del file GGUF"
        if ([string]::IsNullOrWhiteSpace($Url)) {
            Write-Host "Nessun link inserito. Operazione annullata." -ForegroundColor Red
            Read-Host "Premi INVIO per uscire"
            break
        }
        $ModelName = Read-Host "Inserisci il nome del modello per Ollama (oppure premi INVIO per usare il nome del file)"
        Import-GgufToOllama -Url $Url -ModelName $ModelName
        Read-Host "Premi INVIO per uscire"
    }
    default {
        Write-Host "Scelta non valida. Inserisci 1 o 2." -ForegroundColor Yellow
        Read-Host "Premi INVIO per uscire"
    }
}

