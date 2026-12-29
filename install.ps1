param(
    [ValidateSet("auto", "cuda", "rocm", "sycl", "vulkan", "opencl", "cpu")]
    [string]$Backend = "auto",
    [switch]$ForceReinstall
)

$ErrorActionPreference = "Stop"
$base = "C:\Tools\llama-cpp"
New-Item -ItemType Directory -Force -Path "$base\webui", "$base\presets", "$base\models" | Out-Null

function Get-InstalledBackend {
    param([string]$Dir)
    if (-not (Test-Path (Join-Path $Dir "llama-server.exe"))) { return $null }
    foreach ($pair in @(
        @{ Name = "cuda";   Pattern = "ggml-cuda*.dll" },
        @{ Name = "rocm";   Pattern = "ggml-hip*.dll" },
        @{ Name = "rocm";   Pattern = "ggml-rocm*.dll" },
        @{ Name = "sycl";   Pattern = "ggml-sycl*.dll" },
        @{ Name = "vulkan"; Pattern = "ggml-vulkan*.dll" },
        @{ Name = "opencl"; Pattern = "ggml-opencl*.dll" }
    )) {
        if (Get-ChildItem -Path $Dir -Filter $pair.Pattern -File -ErrorAction SilentlyContinue) {
            return $pair.Name
        }
    }
    return "cpu"
}

function Get-DeviceProfile {
    param([string]$TargetDir)

    # Detect native OS architecture even when running under x64/x86 emulation on ARM64
    $rawArch = "$env:PROCESSOR_ARCHITEW6432 $env:PROCESSOR_ARCHITECTURE"
    try {
        $rawArch += " $([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture)"
    } catch {}
    $arch = if ($rawArch -match "ARM64|AArch64") { "arm64" } else { "x64" }

    $osCaption = "Windows"
    try {
        $osInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
        $osCaption = "$($osInfo.Caption) (build $($osInfo.BuildNumber))"
    } catch {}

    $cpuName = "Unknown CPU"
    $cores = [Environment]::ProcessorCount
    $threads = [Environment]::ProcessorCount
    try {
        $cpu = Get-CimInstance Win32_Processor -ErrorAction Stop | Select-Object -First 1
        if ($cpu) {
            $cpuName = "$($cpu.Name)".Trim()
            if ($cpu.NumberOfCores) { $cores = [int]$cpu.NumberOfCores }
            if ($cpu.NumberOfLogicalProcessors) { $threads = [int]$cpu.NumberOfLogicalProcessors }
        }
    } catch {}

    $ramGB = 0
    try {
        $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop
        $ramGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
    } catch {}

    $diskFreeGB = 0
    try {
        $driveRoot = [System.IO.Path]::GetPathRoot($TargetDir)
        $drive = New-Object System.IO.DriveInfo($driveRoot)
        $diskFreeGB = [math]::Round($drive.AvailableFreeSpace / 1GB, 1)
    } catch {}

    # Detect GPUs via nvidia-smi (accurate VRAM + CUDA driver version) and Win32_VideoController (all vendors)
    $gpus = @()
    $cudaVersion = $null
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        try {
            $smiText = (nvidia-smi 2>$null | Out-String)
            if ($smiText -match 'CUDA[^:|]*Version:\s*(\d+\.\d+)') {
                $cudaVersion = $Matches[1]
            }
            $nvRows = nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>$null
            foreach ($row in $nvRows) {
                $parts = $row -split ","
                if ($parts.Count -ge 2) {
                    $gName = $parts[0].Trim()
                    $gVramMB = 0
                    [void][double]::TryParse($parts[1].Trim(), [ref]$gVramMB)
                    $gpus += [PSCustomObject]@{
                        Vendor      = "nvidia"
                        Name        = $gName
                        VramMB      = [int]$gVramMB
                        CudaVersion = $cudaVersion
                    }
                }
            }
        } catch {}
    }

    $skipVirtual = 'microsoft basic|remote desktop|parsec|virtual desktop|vmware|virtualbox|citrix|mirror driver|idd sample|meta virtual'
    try {
        $vcs = Get-CimInstance Win32_VideoController -ErrorAction Stop
        foreach ($vc in $vcs) {
            $vcName = "$($vc.Name)".Trim()
            if (-not $vcName -or $vcName -match $skipVirtual) { continue }
            $vendor = if ($vcName -match 'nvidia|geforce|rtx|gtx|quadro|tesla') { "nvidia" }
                      elseif ($vcName -match 'amd|radeon|ryzen|instinct|firepro') { "amd" }
                      elseif ($vcName -match 'intel|arc|iris|uhd') { "intel" }
                      elseif ($vcName -match 'qualcomm|adreno|snapdragon') { "qualcomm" }
                      else { "other" }
            if ($gpus | Where-Object { $_.Name -eq $vcName }) { continue }
            $vramMB = if ($vc.AdapterRAM -and $vc.AdapterRAM -gt 0) { [int][math]::Round([double]$vc.AdapterRAM / 1MB) } else { 0 }
            $gpus += [PSCustomObject]@{
                Vendor      = $vendor
                Name        = $vcName
                VramMB      = $vramMB
                CudaVersion = if ($vendor -eq "nvidia") { $cudaVersion } else { $null }
            }
        }
    } catch {}

    $hasVulkan = Test-Path "$env:SystemRoot\System32\vulkan-1.dll"
    $hasRocm = [bool](
        $env:HIP_PATH -or
        (Get-Command hipconfig -ErrorAction SilentlyContinue) -or
        (Get-ChildItem -Path "$env:SystemRoot\System32" -Filter "amdhip64*.dll" -ErrorAction SilentlyContinue) -or
        (Test-Path "C:\Program Files\AMD\ROCm")
    )
    $hasSycl = [bool](
        $env:ONEAPI_ROOT -or
        (Get-Command sycl-ls -ErrorAction SilentlyContinue) -or
        (Test-Path "C:\Program Files (x86)\Intel\oneAPI") -or
        (Test-Path "C:\Program Files\Intel\oneAPI")
    )

    # Order GPUs by preference: dedicated NVIDIA -> AMD -> Intel -> Qualcomm -> other, highest VRAM first
    $orderedGpus = @($gpus | Sort-Object @{ Expression = {
        switch ($_.Vendor) {
            "nvidia"   { 0 }
            "amd"      { 1 }
            "intel"    { 2 }
            "qualcomm" { 3 }
            default    { 4 }
        }
    }}, @{ Expression = { -$_.VramMB } })
    $primaryGpu = if ($orderedGpus.Count) { $orderedGpus[0] } else { $null }
    $nvGpu = $orderedGpus | Where-Object { $_.Vendor -eq "nvidia" } | Select-Object -First 1
    $amdGpu = $orderedGpus | Where-Object { $_.Vendor -eq "amd" } | Select-Object -First 1
    $intelGpu = $orderedGpus | Where-Object { $_.Vendor -eq "intel" } | Select-Object -First 1
    $qcomGpu = $orderedGpus | Where-Object { $_.Vendor -eq "qualcomm" } | Select-Object -First 1

    $lowDiskBig = $diskFreeGB -gt 0 -and $diskFreeGB -lt 2.5
    $selected = "cpu"
    $reason = "No supported GPU detected"

    if ($arch -eq "arm64") {
        if ($qcomGpu) {
            $selected = "opencl"
            $reason = "Qualcomm Adreno GPU detected ($($qcomGpu.Name))"
        } elseif ($primaryGpu -and $hasVulkan) {
            $selected = "vulkan"
            $reason = "ARM64 GPU detected ($($primaryGpu.Name)) with Vulkan runtime"
        } else {
            $selected = "cpu"
            $reason = "Windows on ARM64 without supported GPU runtime"
        }
    } elseif ($nvGpu) {
        if ($nvGpu.CudaVersion -and -not $lowDiskBig) {
            $selected = "cuda"
            $reason = "NVIDIA GPU detected ($($nvGpu.Name)) with CUDA $($nvGpu.CudaVersion) driver"
        } elseif ($hasVulkan) {
            $selected = "vulkan"
            $reason = if ($lowDiskBig) {
                "Low disk space ($diskFreeGB GB free); choosing smaller Vulkan build instead of CUDA"
            } else {
                "NVIDIA GPU ($($nvGpu.Name)) found, but nvidia-smi/CUDA driver was unavailable"
            }
        } else {
            $selected = "cpu"
            $reason = "NVIDIA GPU ($($nvGpu.Name)) found, but neither CUDA nor Vulkan runtime was detected"
        }
    } elseif ($amdGpu) {
        if ($hasRocm -and -not $lowDiskBig) {
            $selected = "rocm"
            $reason = "AMD GPU ($($amdGpu.Name)) with ROCm/HIP runtime detected"
        } elseif ($hasVulkan) {
            $selected = "vulkan"
            $reason = "AMD GPU ($($amdGpu.Name)) detected - Vulkan works out of the box with no extra SDK"
        } else {
            $selected = "cpu"
            $reason = "AMD GPU ($($amdGpu.Name)) found, but Vulkan/ROCm runtime was missing"
        }
    } elseif ($intelGpu) {
        if ($hasSycl -and -not $lowDiskBig) {
            $selected = "sycl"
            $reason = "Intel GPU ($($intelGpu.Name)) with oneAPI/SYCL runtime detected"
        } elseif ($hasVulkan) {
            $selected = "vulkan"
            $reason = "Intel GPU ($($intelGpu.Name)) detected - Vulkan works out of the box"
        } else {
            $selected = "cpu"
            $reason = "Intel GPU ($($intelGpu.Name)) found, but Vulkan/oneAPI runtime was missing"
        }
    } elseif ($primaryGpu -and $hasVulkan) {
        $selected = "vulkan"
        $reason = "GPU detected ($($primaryGpu.Name)) with Vulkan runtime"
    }

    $vramGB = if ($primaryGpu -and $primaryGpu.VramMB -gt 0) { $primaryGpu.VramMB / 1024 } else { 0 }
    $useGpu = $selected -ne "cpu"
    $recCtx = if ($useGpu -and $vramGB -ge 16) { 32768 }
              elseif ($useGpu -and $vramGB -ge 11) { 16384 }
              elseif ($ramGB -gt 36) { 32768 }
              elseif ($ramGB -gt 20) { 16384 }
              elseif ($ramGB -ge 12 -or ($useGpu -and $vramGB -ge 6)) { 8192 }
              else { 4096 }

    return [PSCustomObject]@{
        arch            = $arch
        os              = $osCaption
        cpu             = $cpuName
        cores           = $cores
        threads         = $threads
        ramGB           = $ramGB
        diskFreeGB      = $diskFreeGB
        gpus            = $orderedGpus
        primaryGpu      = if ($primaryGpu) { $primaryGpu.Name } else { $null }
        primaryVramMB   = if ($primaryGpu) { $primaryGpu.VramMB } else { 0 }
        cudaVersion     = $cudaVersion
        hasVulkan       = $hasVulkan
        hasRocm         = $hasRocm
        hasSycl         = $hasSycl
        selectedBackend = $selected
        reason          = $reason
        recommendedCtx  = $recCtx
    }
}

# Not Expand-Archive: started from PowerShell 7, Windows PowerShell can load the wrong version of it, which extracts nothing.
function Expand-Zip {
    param([string]$Path, [string]$Destination)
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($Path, $Destination)
}

function Select-BestLlamaAssets {
    param(
        [array]$Releases,
        [string]$WantBackend,
        [object]$Profile
    )

    $arch = $Profile.arch
    $candidates = switch ($WantBackend) {
        "cuda"   { @("cuda", "vulkan", "cpu") }
        "rocm"   { @("rocm", "vulkan", "cpu") }
        "sycl"   { @("sycl", "vulkan", "cpu") }
        "opencl" { @("opencl", "vulkan", "cpu") }
        "vulkan" { @("vulkan", "cpu") }
        default  { @("cpu") }
    }

    # Best backend first, then newest release: the newest one can still be uploading and lack some builds.
    foreach ($cand in $candidates) {
        foreach ($rel in $Releases) {
            if (-not $rel.assets) { continue }
            $picked = @()
            if ($cand -eq "cuda" -and $arch -eq "x64") {
                $maxCuda = if ($Profile.cudaVersion) { [version]$Profile.cudaVersion } else { [version]"999.0" }
                $cudaAsset = $rel.assets |
                    Where-Object { $_.name -match '^llama-.*-bin-win-cuda-(\d+\.\d+)-x64\.zip$' -and [version]$Matches[1] -le $maxCuda } |
                    Sort-Object { [version]($_.name -replace '^.*-cuda-(\d+\.\d+)-x64\.zip$', '$1') } |
                    Select-Object -Last 1
                if ($cudaAsset) {
                    $cudaVer = $cudaAsset.name -replace '^.*-cuda-(\d+\.\d+)-x64\.zip$', '$1'
                    $rtAsset = $rel.assets | Where-Object { $_.name -eq "cudart-llama-bin-win-cuda-$cudaVer-x64.zip" } | Select-Object -First 1
                    $picked = @($cudaAsset)
                    if ($rtAsset) { $picked += $rtAsset }
                }
            } elseif ($cand -eq "rocm" -and $arch -eq "x64") {
                $rocmAsset = $rel.assets |
                    Where-Object { $_.name -match '^llama-.*-bin-win-(?:hip-radeon|hip|rocm-[\d.]+)-x64\.zip$' } |
                    Sort-Object name |
                    Select-Object -Last 1
                if ($rocmAsset) { $picked = @($rocmAsset) }
            } elseif ($cand -eq "sycl" -and $arch -eq "x64") {
                $syclAsset = $rel.assets | Where-Object { $_.name -match '^llama-.*-bin-win-sycl-x64\.zip$' } | Select-Object -First 1
                if ($syclAsset) { $picked = @($syclAsset) }
            } elseif ($cand -eq "opencl" -and $arch -eq "arm64") {
                $oclAsset = $rel.assets | Where-Object { $_.name -match '^llama-.*-bin-win-(?:opencl-adreno-arm64|arm64-opencl)\.zip$' } | Select-Object -First 1
                if ($oclAsset) { $picked = @($oclAsset) }
            } elseif ($cand -eq "vulkan") {
                $vkAsset = $rel.assets | Where-Object { $_.name -match "^llama-.*-bin-win-vulkan-$arch\.zip$" } | Select-Object -First 1
                if ($vkAsset) { $picked = @($vkAsset) }
            } elseif ($cand -eq "cpu") {
                $cpuAsset = $rel.assets | Where-Object { $_.name -match "^llama-.*-bin-win-cpu-$arch\.zip$" } | Select-Object -First 1
                if ($cpuAsset) { $picked = @($cpuAsset) }
            }
            if ($picked.Count -gt 0) {
                return [PSCustomObject]@{
                    Tag     = $rel.tag_name
                    Backend = $cand
                    Assets  = $picked
                }
            }
        }
    }
    return $null
}

# 1. Clone/update repo files into C:\Tools\llama-cpp
$s = [char]47
$repoUrl = "https:" + $s + $s + "github.com" + $s + "cortinovisleonardo-del" + $s + "local-ai-studio-stack.git"
$tmp = Join-Path $env:TEMP ("sl-multitasker-setup-" + (Get-Random))
$noDownload = "Could not download SL Multitasker from GitHub. Check your internet connection and run this again."
$initSha = ""
try {
    if (Get-Command git -ErrorAction SilentlyContinue) {
        # git reports its progress as errors, which would stop this script when nobody is watching the console.
        $ErrorActionPreference = "Continue"
        git clone --quiet --depth 1 $repoUrl $tmp
        $cloned = $LASTEXITCODE -eq 0
        $initSha = (& git -C $tmp rev-parse HEAD 2>$null | Select-Object -First 1)
        $ErrorActionPreference = "Stop"
        if (-not $cloned) { throw $noDownload }
        Copy-Item "$tmp\*" "$base\" -Recurse -Force
    } else {
        # Without Git: the same files as a zip, and the build number from GitHub's API.
        try {
            $headUrl = "https:" + $s + $s + "api.github.com" + $s + "repos" + $s + "cortinovisleonardo-del" + $s + "local-ai-studio-stack" + $s + "commits" + $s + "HEAD"
            $initSha = [string](Invoke-RestMethod -Uri $headUrl -Headers @{ "User-Agent" = "SL-Multitasker" } -TimeoutSec 10).sha
        } catch {}
        $ref = if ($initSha) { $initSha } else { "HEAD" }
        New-Item -ItemType Directory -Force -Path $tmp | Out-Null
        try {
            Invoke-WebRequest -Uri ($repoUrl -replace '\.git$', "/archive/$ref.zip") -Headers @{ "User-Agent" = "SL-Multitasker" } -OutFile "$tmp\repo.zip" -UseBasicParsing
            Expand-Zip "$tmp\repo.zip" "$tmp\repo"
        } catch { throw $noDownload }
        $src = Get-ChildItem -Path "$tmp\repo" -Directory | Select-Object -First 1
        Copy-Item "$($src.FullName)\*" "$base\" -Recurse -Force
    }
    try {
        if ($initSha -and $initSha.Trim() -match '^[0-9a-fA-F]{40}$') {
            $utf8NoBom = New-Object System.Text.UTF8Encoding $false
            [System.IO.File]::WriteAllText((Join-Path $base ".sl-build-sha"), $initSha.Trim(), $utf8NoBom)
        }
    } catch {}
} finally {
    if (Test-Path $tmp) {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# 2. Scan this device and choose the best llama.cpp installation
Write-Host "`n=== Scanning device ===" -ForegroundColor Cyan
$profile = Get-DeviceProfile -TargetDir $base
$targetBackend = if ($Backend -eq "auto") { $profile.selectedBackend } else { $Backend }
$reason = if ($Backend -eq "auto") { $profile.reason } else { "Manually selected via -Backend $Backend" }
$installedBackend = Get-InstalledBackend -Dir $base

Write-Host ("OS      : {0} [{1}]" -f $profile.os, $profile.arch.ToUpper())
Write-Host ("CPU     : {0} ({1} cores / {2} threads)" -f $profile.cpu, $profile.cores, $profile.threads)
Write-Host ("RAM     : {0} GB | Disk free: {1} GB" -f $profile.ramGB, $profile.diskFreeGB)
if ($profile.gpus.Count) {
    foreach ($g in $profile.gpus) {
        $vStr = if ($g.VramMB -gt 0) { "$([math]::Round($g.VramMB / 1024, 1)) GB VRAM" } else { "shared memory" }
        $cStr = if ($g.CudaVersion) { " | CUDA $($g.CudaVersion)" } else { "" }
        Write-Host ("GPU     : {0} ({1}{2})" -f $g.Name, $vStr, $cStr)
    }
} else {
    Write-Host "GPU     : None detected (CPU mode)"
}
$runtimes = @()
if ($profile.cudaVersion) { $runtimes += "CUDA $($profile.cudaVersion)" }
if ($profile.hasRocm) { $runtimes += "ROCm/HIP" }
if ($profile.hasSycl) { $runtimes += "SYCL/oneAPI" }
if ($profile.hasVulkan) { $runtimes += "Vulkan" }
Write-Host ("Runtimes: {0}" -f $(if ($runtimes.Count) { $runtimes -join ", " } else { "CPU only" }))
Write-Host ("Chosen  : {0} ({1}) | Default context: {2}" -f $targetBackend.ToUpper(), $reason, $profile.recommendedCtx) -ForegroundColor Green

$needsInstall = $ForceReinstall -or (-not $installedBackend) -or ($installedBackend -ne $targetBackend)
$installedTag = $null
$installedAssets = @()

if (-not $needsInstall) {
    Write-Host "[OK] Installed llama.cpp ($($installedBackend.ToUpper())) already matches this device." -ForegroundColor Green
} else {
    if ($installedBackend -and $installedBackend -ne $targetBackend) {
        Write-Host "[i] Switching llama.cpp backend from $($installedBackend.ToUpper()) to $($targetBackend.ToUpper())..." -ForegroundColor Yellow
        # Stop any active server using port 8080 so DLLs aren't locked
        $conns = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($p in $conns) { & taskkill.exe /f /t /pid $p 2>&1 | Out-Null }
        Start-Sleep -Milliseconds 400
    }
    Write-Host "Fetching best llama.cpp Windows ($($profile.arch)) release for $($targetBackend.ToUpper())..." -ForegroundColor Cyan
    $apiHost = 'api' + '.github.com'
    $apiUrl = 'https:' + $s + $s + $apiHost + $s + 'repos' + $s + 'ggml-org' + $s + 'llama.cpp' + $s + 'releases?per_page=5'
    # Windows PowerShell hands over the whole list as one item, so take it apart to look at one release at a time.
    $rels = @(Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "PowerShell" } | ForEach-Object { $_ })
    $choice = Select-BestLlamaAssets -Releases $rels -WantBackend $targetBackend -Profile $profile
    if ($choice -and $choice.Assets.Count) {
        if ($choice.Backend -ne $targetBackend) {
            Write-Host "[i] $($targetBackend.ToUpper()) build unavailable in release $($choice.Tag); using $($choice.Backend.ToUpper()) instead." -ForegroundColor Yellow
            $targetBackend = $choice.Backend
        }
        # Remove old backend DLLs cleanly (never touch models\, webui\, presets\, or models.ini)
        Get-ChildItem -Path $base -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^(ggml-(cuda|hip|rocm|sycl|vulkan|opencl).*|cudart64_.*|cublas(Lt)?64_.*)\.dll$' } |
            Remove-Item -Force -ErrorAction SilentlyContinue

        $installedTag = $choice.Tag
        foreach ($asset in $choice.Assets) {
            $installedAssets += $asset.name
            Write-Host "Downloading $($asset.name) ($([math]::Round($asset.size / 1MB)) MB)..." -ForegroundColor Cyan
            $zip = Join-Path $env:TEMP $asset.name
            $stage = Join-Path $env:TEMP ("sl-multitasker-llama-" + (Get-Random))
            Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing
            Expand-Zip $zip $stage
            $nestedExe = Get-ChildItem -Path $stage -Filter "llama-server.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
            $srcDir = if ($nestedExe) { $nestedExe.DirectoryName } else { $stage }
            Copy-Item "$srcDir\*" "$base\" -Recurse -Force
            Remove-Item $zip, $stage -Recurse -Force -ErrorAction SilentlyContinue
        }
        if (-not (Test-Path "$base\llama-server.exe")) { throw "The llama.cpp download was incomplete. Run this again." }
        Write-Host "[OK] Installed llama.cpp $($choice.Tag) ($($targetBackend.ToUpper())) to $base" -ForegroundColor Green
    } else {
        Write-Host "[!] Could not find a matching llama.cpp Windows ($($profile.arch)) build automatically." -ForegroundColor Yellow
    }
}

# Save device profile so start-llama.ps1, studio.py, and the Models tab reuse the scan
$savedProfile = [ordered]@{
    arch            = $profile.arch
    os              = $profile.os
    cpu             = $profile.cpu
    cores           = $profile.cores
    threads         = $profile.threads
    ramGB           = $profile.ramGB
    diskFreeGB      = $profile.diskFreeGB
    primaryGpu      = $profile.primaryGpu
    primaryVramMB   = $profile.primaryVramMB
    cudaVersion     = $profile.cudaVersion
    hasVulkan       = $profile.hasVulkan
    hasRocm         = $profile.hasRocm
    hasSycl         = $profile.hasSycl
    selectedBackend = $targetBackend
    reason          = $reason
    recommendedCtx  = $profile.recommendedCtx
    llamaTag        = $installedTag
    assets          = $installedAssets
    scannedAt       = (Get-Date).ToUniversalTime().ToString("o")
}
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText("$base\device-profile.json", ($savedProfile | ConvertTo-Json -Depth 4), $utf8NoBom)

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
            Invoke-WebRequest -Uri $ariaAsset.browser_download_url -OutFile $azip -UseBasicParsing
            Remove-Item $aext -Recurse -Force -ErrorAction SilentlyContinue
            Expand-Zip $azip $aext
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
$userParts = @($userPath -split ';' | Where-Object { $_.Trim() -ne '' })
if ($userParts -notcontains $base) {
    $newUserPath = ($userParts + $base) -join ';'
    [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
}
$envParts = @($env:Path -split ';' | Where-Object { $_.Trim() -ne '' })
if ($envParts -notcontains $base) {
    $env:Path = ($envParts + $base) -join ';'
}

Write-Host "`n[OK] SL Multitasker setup complete ($($targetBackend.ToUpper()) build)! Open a new terminal and run 'hf-get <url>' or 'code-llm -chat'." -ForegroundColor Green
