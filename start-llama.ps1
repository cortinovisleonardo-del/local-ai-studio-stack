param(
    [switch]$moe,
    [switch]$chat,
    [switch]$code,
    [switch]$stop,
    [switch]$restart,
    [switch]$status,
    [switch]$doctor,
    [switch]$update,
    [switch]$verbose,
    [switch]$bench,
    [switch]$delete,
    [switch]$noUpdate,
    [switch]$systemBrowser
)

$ErrorActionPreference = "SilentlyContinue"
$llamaDir = "C:\Tools\llama-cpp"
$serverExe = Join-Path $llamaDir "llama-server.exe"
$benchExe = Join-Path $llamaDir "llama-bench.exe"
$webuiDir = Join-Path $llamaDir "webui"
$port = 8080
$helperPort = 8081
$iniPath = Join-Path $llamaDir "models.ini"
$slotCacheDir = Join-Path $llamaDir "cache\slots"
$daemonStatePath = Join-Path $llamaDir "daemon-state.json"
$profilePath = Join-Path $llamaDir "device-profile.json"
$shaPath = Join-Path $llamaDir ".sl-build-sha"

# ============================================================================
# Terminal Theme, Glyphs & UI Helpers (pure 7-bit ASCII source for PS 5.1 safety)
# ============================================================================

$script:useAnsi = $false
$script:useTrueColor = $false
$script:useUnicode = $false
$script:canAnimate = $false
$script:ESC = [string][char]27
$script:RESET = "$($script:ESC)[0m"
$script:BOLD = "$($script:ESC)[1m"

$script:G = @{
    TL    = "+"; TR = "+"; BL = "+"; BR = "+"; H = "-"; V = "|"; ML = "+"; MR = "+"
    DotOn = "*"; DotOff = "o"; Arrow = ">"; Mid = "|"; Dash = "-"; Ok = "v"; Bad = "x"
    Spin  = @("|", "/", "-", "\")
}

$script:C = @{
    Mint    = ""; Cyan    = ""; Amber  = ""; Rose = ""; Violet = ""
    Dim     = ""; Text    = ""; Bright = ""; BgSel = ""; Reset = ""
}

$script:FallbackColor = @{
    Mint   = "Green"
    Cyan   = "Cyan"
    Amber  = "Yellow"
    Rose   = "Red"
    Violet = "Magenta"
    Dim    = "DarkGray"
    Text   = "Gray"
    Bright = "White"
}

function Initialize-ConsoleTheme {
    $isRedir = $false
    try { $isRedir = [Console]::IsOutputRedirected } catch { $isRedir = $true }
    $script:canAnimate = -not $isRedir

    try {
        [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
        $OutputEncoding = [Console]::OutputEncoding
    } catch {}

    $ansiOk = $false
    if (-not $isRedir) {
        if ($env:WT_SESSION -or $env:TERM_PROGRAM -or $env:ANSICON -or $PSVersionTable.PSVersion.Major -ge 7) {
            $ansiOk = $true
        }
        try {
            if (-not ("SLConVT" -as [type])) {
                Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SLConVT {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetConsoleMode(IntPtr hConsoleHandle, out uint lpMode);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetConsoleMode(IntPtr hConsoleHandle, uint dwMode);
    public static bool EnableVT() {
        IntPtr h = GetStdHandle(-11);
        if (h == IntPtr.Zero || h == new IntPtr(-1)) return false;
        uint mode;
        if (!GetConsoleMode(h, out mode)) return false;
        return SetConsoleMode(h, mode | 0x0004);
    }
}
"@ -ErrorAction SilentlyContinue | Out-Null
            }
            if ([SLConVT]::EnableVT()) { $ansiOk = $true }
        } catch {}
    }

    if ($env:NO_COLOR) { $ansiOk = $false }
    $script:useAnsi = $ansiOk
    $script:useTrueColor = $ansiOk -and ([bool]$env:WT_SESSION -or [bool]$env:COLORTERM -or $PSVersionTable.PSVersion.Major -ge 7)

    $uniOk = -not $isRedir
    try {
        if ([Console]::OutputEncoding.CodePage -ne 65001) { $uniOk = $false }
    } catch { $uniOk = $false }
    $script:useUnicode = $uniOk

    if ($script:useUnicode) {
        $script:G = @{
            TL     = [string][char]0x256D
            TR     = [string][char]0x256E
            BL     = [string][char]0x2570
            BR     = [string][char]0x256F
            H      = [string][char]0x2500
            V      = [string][char]0x2502
            ML     = [string][char]0x251C
            MR     = [string][char]0x2524
            DotOn  = [string][char]0x25CF
            DotOff = [string][char]0x25CB
            Arrow  = [string][char]0x25B8
            Mid    = [string][char]0x00B7
            Dash   = [string][char]0x2014
            Ok     = [string][char]0x2713
            Bad    = [string][char]0x00D7
            Spin   = @(
                [string][char]0x280B, [string][char]0x2819, [string][char]0x2839,
                [string][char]0x2838, [string][char]0x283C, [string][char]0x2834,
                [string][char]0x2826, [string][char]0x2827, [string][char]0x2807,
                [string][char]0x280F
            )
        }
    }

    if ($script:useAnsi) {
        $e = $script:ESC
        if ($script:useTrueColor) {
            $script:C = @{
                Mint   = "$e[38;2;46;229;157m"
                Cyan   = "$e[38;2;56;189;248m"
                Amber  = "$e[38;2;251;191;36m"
                Rose   = "$e[38;2;251;113;133m"
                Violet = "$e[38;2;167;139;250m"
                Dim    = "$e[38;2;100;116;139m"
                Text   = "$e[38;2;203;213;225m"
                Bright = "$e[38;2;248;250;252m"
                BgSel  = "$e[48;2;22;36;48m"
                Reset  = "$e[0m"
            }
        } else {
            $script:C = @{
                Mint   = "$e[92m"
                Cyan   = "$e[96m"
                Amber  = "$e[93m"
                Rose   = "$e[91m"
                Violet = "$e[95m"
                Dim    = "$e[90m"
                Text   = "$e[37m"
                Bright = "$e[97m"
                BgSel  = "$e[44m"
                Reset  = "$e[0m"
            }
        }
    }
}

function Get-BoxWidth {
    param([int]$Preferred = 74)
    $w = $Preferred
    try {
        $win = [Console]::WindowWidth
        if ($win -gt 0) { $w = [Math]::Min($Preferred, $win - 2) }
    } catch {}
    return [Math]::Max(52, $w)
}

function Remove-Ansi {
    param([string]$Text)
    if (-not $Text) { return "" }
    return [regex]::Replace($Text, "$([char]27)\[[0-9;]*[A-Za-z]", "")
}

function Limit-Text {
    param([string]$Text, [int]$MaxLen)
    if (-not $Text) { return "" }
    if ($MaxLen -le 0) { return "" }
    if ($Text.Length -le $MaxLen) { return $Text }
    if ($MaxLen -le 3) { return $Text.Substring(0, $MaxLen) }
    return $Text.Substring(0, $MaxLen - 1) + "~"
}

function New-Seg {
    param([string]$Text, [string]$Tone = "Text", [switch]$Bold)
    return @{ Text = [string]$Text; Tone = $Tone; Bold = [bool]$Bold }
}

function Format-SegsAnsi {
    param([array]$Segments, [string]$Bg = "")
    $sb = New-Object System.Text.StringBuilder
    if ($Bg) { [void]$sb.Append($Bg) }
    foreach ($seg in $Segments) {
        $t = [string]$seg.Text
        if (-not $t) { continue }
        $tone = if ($seg.Tone) { $seg.Tone } else { "Text" }
        $col = $script:C[$tone]
        if ($seg.Bold) { [void]$sb.Append($script:BOLD) }
        if ($col) { [void]$sb.Append($col) }
        [void]$sb.Append($t)
        if ($seg.Bold -or $col) {
            [void]$sb.Append($script:RESET)
            if ($Bg) { [void]$sb.Append($Bg) }
        }
    }
    if ($Bg) { [void]$sb.Append($script:RESET) }
    return $sb.ToString()
}

function Write-BlankLine {
    if ($script:useAnsi) { [Console]::WriteLine("") }
    else { Write-Host "" }
}

function Write-Segs {
    param([array]$Segments, [switch]$NoNewline, [string]$Bg = "")
    if ($script:useAnsi) {
        $line = Format-SegsAnsi -Segments $Segments -Bg $Bg
        if ($NoNewline) { [Console]::Write($line) }
        else { [Console]::WriteLine($line) }
    } else {
        foreach ($seg in $Segments) {
            $t = [string]$seg.Text
            if (-not $t) { continue }
            $fc = $script:FallbackColor[$seg.Tone]
            if (-not $fc) { $fc = "Gray" }
            Write-Host -NoNewline $t -ForegroundColor $fc
        }
        if (-not $NoNewline) { Write-Host "" }
    }
}

function Write-StatusLine {
    param(
        [ValidateSet("OK", "INFO", "WARN", "ERR")]
        [string]$Kind,
        [string]$Message
    )
    $badge = "[i]"; $tone = "Cyan"
    switch ($Kind) {
        "OK"   { $badge = "[$($script:G.Ok)]"; $tone = "Mint" }
        "INFO" { $badge = "[i]"; $tone = "Cyan" }
        "WARN" { $badge = "[!]"; $tone = "Amber" }
        "ERR"  { $badge = "[$($script:G.Bad)]"; $tone = "Rose" }
    }
    Write-Segs @(
        (New-Seg "  $badge " $tone -Bold),
        (New-Seg $Message "Text")
    )
}

function Write-BoxLine {
    param(
        [array]$Segments,
        [int]$Width,
        [string]$BorderTone = "Cyan",
        [int]$PadLeft = 2
    )
    $inner = $Width - 2
    $plainLen = $PadLeft
    $clipped = New-Object System.Collections.Generic.List[object]
    $remaining = $inner - $PadLeft - 1
    foreach ($seg in $Segments) {
        $txt = [string]$seg.Text
        if (-not $txt) { continue }
        if ($remaining -le 0) { break }
        if ($txt.Length -gt $remaining) {
            $txt = Limit-Text $txt $remaining
        }
        $clipped.Add((New-Seg $txt $seg.Tone -Bold:$seg.Bold))
        $plainLen += $txt.Length
        $remaining -= $txt.Length
    }
    $padRight = [Math]::Max(0, $inner - $plainLen)
    $out = New-Object System.Collections.Generic.List[object]
    $out.Add((New-Seg $script:G.V $BorderTone))
    if ($PadLeft -gt 0) { $out.Add((New-Seg (" " * $PadLeft) "Text")) }
    foreach ($c in $clipped) { $out.Add($c) }
    if ($padRight -gt 0) { $out.Add((New-Seg (" " * $padRight) "Text")) }
    $out.Add((New-Seg $script:G.V $BorderTone))
    Write-Segs $out.ToArray()
}

function Write-BoxTop {
    param([int]$Width, [string]$BorderTone = "Cyan", [string]$Title = "")
    $inner = $Width - 2
    if ($Title) {
        $t = " $Title "
        $rest = [Math]::Max(0, $inner - 2 - $t.Length)
        Write-Segs @(
            (New-Seg ($script:G.TL + $script:G.H + $script:G.H) $BorderTone),
            (New-Seg $t "Bright" -Bold),
            (New-Seg (($script:G.H * $rest) + $script:G.TR) $BorderTone)
        )
    } else {
        Write-Segs @((New-Seg ($script:G.TL + ($script:G.H * $inner) + $script:G.TR) $BorderTone))
    }
}

function Write-BoxDivider {
    param([int]$Width, [string]$BorderTone = "Cyan")
    $inner = $Width - 2
    Write-Segs @((New-Seg ($script:G.ML + ($script:G.H * $inner) + $script:G.MR) $BorderTone))
}

function Write-BoxBottom {
    param([int]$Width, [string]$BorderTone = "Cyan")
    $inner = $Width - 2
    Write-Segs @((New-Seg ($script:G.BL + ($script:G.H * $inner) + $script:G.BR) $BorderTone))
}

function Write-SpinnerFrame {
    param([string]$Message, [int]$Tick)
    if (-not $script:canAnimate) { return }
    $frames = $script:G.Spin
    $f = $frames[$Tick % $frames.Count]
    $maxLen = (Get-BoxWidth 90) - 6
    $msg = Limit-Text $Message $maxLen
    if ($script:useAnsi) {
        [Console]::Write("`r$($script:ESC)[2K  $($script:C.Cyan)$f$($script:RESET) $($script:C.Text)$msg$($script:RESET)")
    } else {
        $pad = " " * [Math]::Max(0, $maxLen - $msg.Length)
        [Console]::Write("`r  $f $msg$pad")
    }
}

function Clear-SpinnerLine {
    if (-not $script:canAnimate) { return }
    if ($script:useAnsi) {
        [Console]::Write("`r$($script:ESC)[2K")
    } else {
        $w = Get-BoxWidth 90
        [Console]::Write("`r" + (" " * $w) + "`r")
    }
}

function Invoke-WithSpinner {
    param(
        [string]$Message,
        [scriptblock]$ScriptBlock,
        [object[]]$ArgumentList = @()
    )
    if (-not $script:canAnimate) {
        return (& $ScriptBlock @ArgumentList)
    }
    $ps = $null
    $handle = $null
    $prevVis = $true
    try {
        try { $prevVis = [Console]::CursorVisible; [Console]::CursorVisible = $false } catch {}
        $ps = [powershell]::Create()
        [void]$ps.AddScript($ScriptBlock.ToString())
        foreach ($arg in $ArgumentList) { [void]$ps.AddArgument($arg) }
        $handle = $ps.BeginInvoke()
        $tick = 0
        while (-not $handle.IsCompleted) {
            Write-SpinnerFrame -Message $Message -Tick $tick
            $tick++
            Start-Sleep -Milliseconds 85
        }
        $result = $ps.EndInvoke($handle)
        Clear-SpinnerLine
        return $result
    } catch {
        Clear-SpinnerLine
        return $null
    } finally {
        if ($ps) { $ps.Dispose() }
        try { [Console]::CursorVisible = $prevVis } catch {}
    }
}

function Read-InteractiveMenu {
    param(
        [string]$Title,
        [array]$Items,
        [string]$Subtitle = "",
        [string]$Footer = "",
        [int]$DefaultIndex = 0,
        [switch]$AllowEscape,
        [switch]$TableMode
    )
    if (-not $Items -or $Items.Count -eq 0) { return $null }

    $isInteractive = $true
    try {
        if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { $isInteractive = $false }
    } catch { $isInteractive = $false }

    if (-not $isInteractive) {
        Write-Host ""
        if ($Title) { Write-Host "=== $Title ===" -ForegroundColor Cyan }
        if ($Subtitle) { Write-Host $Subtitle -ForegroundColor DarkGray }
        for ($i = 0; $i -lt $Items.Count; $i++) {
            $it = $Items[$i]
            $idx = $i + 1
            if ($TableMode) {
                $src = if ($it.Badge) { "[$($it.Badge)] " } else { "" }
                $sz = if ($it.Size) { " ($($it.Size))" } else { "" }
                Write-Host ("  [{0}] {1}{2}{3}" -f $idx, $src, $it.Label, $sz)
            } else {
                $hint = if ($it.Hint) { " - $($it.Hint)" } else { "" }
                Write-Host ("  [{0}] {1}{2}" -f $idx, $it.Label, $hint)
            }
        }
        $prompt = if ($AllowEscape) { "Select number (Enter for $($DefaultIndex + 1), q to cancel)" } else { "Select number (Enter for $($DefaultIndex + 1))" }
        $raw = "$(Read-Host $prompt)".Trim()
        if ($raw -match '^[qQ]$' -and $AllowEscape) { return $null }
        if (-not $raw) { return $Items[$DefaultIndex].Value }
        $n = 0
        if ([int]::TryParse($raw, [ref]$n) -and $n -ge 1 -and $n -le $Items.Count) {
            return $Items[$n - 1].Value
        }
        return $null
    }

    $winHeight = 28
    try {
        $wh = [Console]::WindowHeight
        if ($wh -gt 0) { $winHeight = $wh }
    } catch {}
    $maxVisible = [Math]::Max(5, $winHeight - 10)
    $viewCount = [Math]::Min($Items.Count, $maxVisible)
    $hasScroll = ($Items.Count -gt $viewCount)
    $sel = [Math]::Max(0, [Math]::Min($DefaultIndex, $Items.Count - 1))
    $offset = 0
    if ($sel -ge $viewCount) { $offset = $sel - $viewCount + 1 }

    $width = Get-BoxWidth 78
    $rowMax = $width - 2

    # Build column widths for clean aligned display
    $labelCol = 28
    $badgeCol = 0
    $sizeCol = 0
    if ($TableMode) {
        foreach ($it in $Items) {
            if ($it.Badge -and $it.Badge.Length -gt $badgeCol) { $badgeCol = $it.Badge.Length }
            if ($it.Size -and $it.Size.Length -gt $sizeCol) { $sizeCol = $it.Size.Length }
        }
        $badgeCol = if ($badgeCol -gt 0) { $badgeCol + 2 } else { 0 }
        $sizeCol = if ($sizeCol -gt 0) { $sizeCol + 1 } else { 0 }
        $labelCol = [Math]::Max(20, $rowMax - 8 - $badgeCol - $sizeCol)
    } else {
        foreach ($it in $Items) {
            if ($it.Label -and $it.Label.Length -gt $labelCol) { $labelCol = $it.Label.Length }
        }
        $labelCol = [Math]::Min($labelCol + 2, [Math]::Max(24, [int]($rowMax * 0.48)))
    }

    $buildRowSegs = {
        param([int]$Idx, [bool]$IsSel)
        $it = $Items[$Idx]
        $keyTxt = if ($it.Key) { [string]$it.Key } elseif ($Idx -lt 9) { [string]($Idx + 1) } else { " " }
        $ptr = if ($IsSel) { $script:G.Arrow } else { " " }
        $ptrTone = if ($IsSel) { "Mint" } else { "Dim" }
        $keyTone = if ($IsSel) { "Mint" } else { "Cyan" }
        $lblTone = if ($IsSel) { "Bright" } else { "Text" }
        $segs = New-Object System.Collections.Generic.List[object]
        $used = 0

        if ($TableMode) {
            $prefix = "  $ptr "
            $segs.Add((New-Seg $prefix $ptrTone -Bold:$IsSel)); $used += $prefix.Length
            $kPart = "{0,-2} " -f $keyTxt
            $segs.Add((New-Seg $kPart $keyTone -Bold:$IsSel)); $used += $kPart.Length

            if ($it.Badge) {
                $bRaw = "[$($it.Badge)]"
                $bTone = if ($it.BadgeTone) { $it.BadgeTone } else { "Cyan" }
                $segs.Add((New-Seg ("{0,-$badgeCol} " -f $bRaw) $bTone -Bold:$IsSel))
                $used += $badgeCol + 1
            } elseif ($badgeCol -gt 0) {
                $segs.Add((New-Seg (" " * ($badgeCol + 1)) "Dim"))
                $used += $badgeCol + 1
            }

            $tagStr = ""
            if ($it.Tags -and $it.Tags.Count -gt 0) {
                $tagStr = "  " + ($it.Tags -join " ")
            }
            $sizeStr = if ($it.Size) { [string]$it.Size } else { "" }
            $availForName = [Math]::Max(12, $rowMax - $used - $sizeCol - 2)
            $lblTxt = [string]$it.Label
            if ($lblTxt.Length + $tagStr.Length -gt $availForName) {
                if ($tagStr.Length -gt 0 -and ($availForName - $tagStr.Length) -ge 12) {
                    $lblTxt = Limit-Text $lblTxt ($availForName - $tagStr.Length)
                } else {
                    $tagStr = ""
                    $lblTxt = Limit-Text $lblTxt $availForName
                }
            }
            $segs.Add((New-Seg $lblTxt $lblTone -Bold:$IsSel)); $used += $lblTxt.Length
            if ($tagStr) {
                $tTone = if ($it.TagTone) { $it.TagTone } else { "Violet" }
                $segs.Add((New-Seg $tagStr $tTone)); $used += $tagStr.Length
            }
            if ($sizeStr) {
                $gap = [Math]::Max(1, $rowMax - $used - $sizeStr.Length - 1)
                $segs.Add((New-Seg (" " * $gap) "Dim")); $used += $gap
                $szTone = if ($IsSel) { "Mint" } else { "Cyan" }
                $segs.Add((New-Seg "$sizeStr " $szTone -Bold:$IsSel)); $used += $sizeStr.Length + 1
            }
        } else {
            $prefix = "  $ptr "
            $segs.Add((New-Seg $prefix $ptrTone -Bold:$IsSel)); $used += $prefix.Length
            $kPart = "$keyTxt  "
            $segs.Add((New-Seg $kPart $keyTone -Bold:$IsSel)); $used += $kPart.Length
            $lbl = Limit-Text ([string]$it.Label) ($labelCol - 1)
            $lblPadded = $lbl.PadRight($labelCol)
            $segs.Add((New-Seg $lblPadded $lblTone -Bold:$IsSel)); $used += $lblPadded.Length
            if ($it.Hint) {
                $hintMax = [Math]::Max(0, $rowMax - $used - 1)
                if ($hintMax -gt 4) {
                    $hintTxt = Limit-Text ([string]$it.Hint) $hintMax
                    $hintTone = if ($IsSel) { "Cyan" } else { "Dim" }
                    $segs.Add((New-Seg $hintTxt $hintTone)); $used += $hintTxt.Length
                }
            }
        }

        $tailPad = [Math]::Max(0, $rowMax - $used)
        if ($tailPad -gt 0) { $segs.Add((New-Seg (" " * $tailPad) "Dim")) }
        return $segs.ToArray()
    }

    $writeMenuRow = {
        param([int]$Idx, [bool]$IsSel)
        $bg = if ($IsSel -and $script:useAnsi) { $script:C.BgSel } else { "" }
        Write-Segs (& $buildRowSegs $Idx $IsSel) -Bg $bg
    }

    $getScrollSegs = {
        param([int]$Off, [int]$Cnt, [int]$Tot)
        $from = $Off + 1
        $to = [Math]::Min($Tot, $Off + $Cnt)
        return @((New-Seg "  Showing $from-$to of $Tot  (Up/Down or PgUp/PgDn to scroll)" "Dim"))
    }

    Write-BlankLine
    if ($Title) {
        Write-Segs @(
            (New-Seg "  $($script:G.H)$($script:G.H) " "Cyan"),
            (New-Seg $Title "Bright" -Bold),
            (New-Seg (" " + ($script:G.H * [Math]::Max(2, $width - $Title.Length - 6))) "Dim")
        )
    }
    if ($Subtitle) {
        Write-Segs @((New-Seg "  $(Limit-Text $Subtitle ($width - 4))" "Dim"))
    }

    $prevVis = $true
    $result = $null
    $extraScrollLine = if ($hasScroll) { 1 } else { 0 }
    $footerLines = if ($Footer) { 2 } else { 0 }
    $jumpBack = $viewCount + $extraScrollLine + $footerLines

    try {
        try { $prevVis = [Console]::CursorVisible; [Console]::CursorVisible = $false } catch {}
        for ($v = 0; $v -lt $viewCount; $v++) {
            $idx = $offset + $v
            & $writeMenuRow $idx ($idx -eq $sel)
        }
        if ($hasScroll) {
            Write-Segs (& $getScrollSegs $offset $viewCount $Items.Count)
        }
        if ($Footer) {
            Write-BlankLine
            Write-Segs @((New-Seg "  $(Limit-Text $Footer ($width - 4))" "Dim"))
        }

        $legacyEndTop = 0
        $legacyStartTop = 0
        if (-not $script:useAnsi) {
            try {
                $legacyEndTop = [Console]::CursorTop
                $legacyStartTop = [Math]::Max(0, $legacyEndTop - $jumpBack)
            } catch {}
        }

        $redrawAll = {
            if ($script:useAnsi) {
                $e = $script:ESC
                $buf = New-Object System.Text.StringBuilder
                [void]$buf.Append("$e[${jumpBack}A`r")
                for ($v = 0; $v -lt $viewCount; $v++) {
                    $idx = $offset + $v
                    $isSel = ($idx -eq $sel)
                    $bg = if ($isSel) { $script:C.BgSel } else { "" }
                    [void]$buf.Append("$e[2K")
                    [void]$buf.Append((Format-SegsAnsi -Segments (& $buildRowSegs $idx $isSel) -Bg $bg))
                    [void]$buf.Append("`r`n")
                }
                if ($hasScroll) {
                    [void]$buf.Append("$e[2K")
                    [void]$buf.Append((Format-SegsAnsi -Segments (& $getScrollSegs $offset $viewCount $Items.Count)))
                    [void]$buf.Append("`r`n")
                }
                if ($footerLines -gt 0) {
                    [void]$buf.Append("$e[${footerLines}B`r")
                }
                [Console]::Write($buf.ToString())
            } else {
                try {
                    for ($v = 0; $v -lt $viewCount; $v++) {
                        $idx = $offset + $v
                        [Console]::SetCursorPosition(0, $legacyStartTop + $v)
                        & $writeMenuRow $idx ($idx -eq $sel)
                    }
                    if ($hasScroll) {
                        [Console]::SetCursorPosition(0, $legacyStartTop + $viewCount)
                        Write-Segs (& $getScrollSegs $offset $viewCount $Items.Count)
                    }
                    [Console]::SetCursorPosition(0, $legacyEndTop)
                } catch {}
            }
        }

        while ($true) {
            $key = [Console]::ReadKey($true)
            $moved = $false
            if ($key.Key -eq [ConsoleKey]::UpArrow -or $key.KeyChar -eq 'k' -or $key.KeyChar -eq 'K') {
                $sel = ($sel - 1 + $Items.Count) % $Items.Count
                $moved = $true
            } elseif ($key.Key -eq [ConsoleKey]::DownArrow -or $key.KeyChar -eq 'j' -or $key.KeyChar -eq 'J') {
                $sel = ($sel + 1) % $Items.Count
                $moved = $true
            } elseif ($key.Key -eq [ConsoleKey]::PageUp) {
                $sel = [Math]::Max(0, $sel - $viewCount)
                $moved = $true
            } elseif ($key.Key -eq [ConsoleKey]::PageDown) {
                $sel = [Math]::Min($Items.Count - 1, $sel + $viewCount)
                $moved = $true
            } elseif ($key.Key -eq [ConsoleKey]::Home) {
                $sel = 0
                $moved = $true
            } elseif ($key.Key -eq [ConsoleKey]::End) {
                $sel = $Items.Count - 1
                $moved = $true
            } elseif ($key.Key -eq [ConsoleKey]::Enter) {
                $result = $Items[$sel].Value
                break
            } elseif ($AllowEscape -and ($key.Key -eq [ConsoleKey]::Escape -or $key.KeyChar -eq 'q' -or $key.KeyChar -eq 'Q')) {
                $result = $null
                break
            } else {
                $ch = [string]$key.KeyChar
                if ($ch -match '^[1-9]$') {
                    $idx = [int]$ch - 1
                    if ($idx -lt $Items.Count) {
                        $sel = $idx
                        if ($sel -lt $offset) { $offset = $sel }
                        elseif ($sel -ge $offset + $viewCount) { $offset = $sel - $viewCount + 1 }
                        & $redrawAll
                        $result = $Items[$sel].Value
                        break
                    }
                }
            }
            if ($moved) {
                if ($sel -lt $offset) { $offset = $sel }
                elseif ($sel -ge $offset + $viewCount) { $offset = $sel - $viewCount + 1 }
                & $redrawAll
            }
        }
    } finally {
        try { [Console]::CursorVisible = $prevVis } catch {}
    }
    return $result
}

function Wait-KeyReturn {
    param([string]$Message = "Press any key to return to the menu...")
    $isRedir = $false
    try { $isRedir = [Console]::IsInputRedirected } catch { $isRedir = $true }
    if ($isRedir) { return }
    Write-BlankLine
    Write-Segs @((New-Seg "  $Message" "Dim")) -NoNewline
    try { [void][Console]::ReadKey($true) } catch {}
    Write-BlankLine
}

# ============================================================================
# Core Process, Discovery & Hardware Helpers
# ============================================================================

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
$script:comfyChecked = $false

function Find-ComfyUI {
    $script:comfyChecked = $true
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

function Get-BuildShortSha {
    if (Test-Path $shaPath) {
        $raw = ([string](Get-Content $shaPath -Raw -ErrorAction SilentlyContinue)).Trim().ToLower()
        if ($raw.Length -ge 7) { return $raw.Substring(0, 7) }
        if ($raw) { return $raw }
    }
    return "dev"
}

function Get-BackendLabel {
    $gpuDll = Get-ChildItem $llamaDir -Filter "ggml-*.dll" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "cuda|vulkan|sycl|hip|rocm|opencl" } | Select-Object -First 1
    if ($gpuDll) {
        return ($gpuDll.BaseName -replace '^ggml-', '').ToUpper()
    }
    return "CPU"
}

function Get-TotalRamGB {
    if ($script:cachedRamGB) { return $script:cachedRamGB }
    try {
        $script:cachedRamGB = [Math]::Round((Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).TotalPhysicalMemory / 1GB)
    } catch { $script:cachedRamGB = 0 }
    return $script:cachedRamGB
}

function Get-ModelTags {
    param([string]$Name, [string]$Path = "")
    $tags = New-Object System.Collections.Generic.List[string]
    $n = [string]$Name
    if ($n -match '(?i)\bmoe\b|a\d+(?:\.\d+)?b|mixtral|\b\d+x\d+b\b|deepseek[-_]?v[23]') { $tags.Add("MoE") }
    if ($n -match '(?i)abliterated|obliterated|heretic') { $tags.Add("Abliterated") }
    elseif ($n -match '(?i)uncensored|unfiltered|lorablated') { $tags.Add("Uncensored") }
    $hasVisionName = $n -match '(?i)(?:^|[-_.\s])(vl|vision|llava|pixtral|multimodal|minicpm[-_]?v)(?:$|[-_.\s])'
    $hasMmproj = $false
    if ($Path -and (Test-Path $Path)) {
        try {
            $dir = Split-Path -Parent $Path
            $stem = [System.IO.Path]::GetFileNameWithoutExtension($Path)
            $shortStem = ($stem -split '[-_.]')[0]
            if ($shortStem -and $shortStem.Length -ge 4) {
                $mm = Get-ChildItem -Path $dir -Filter "mmproj*.gguf" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match [regex]::Escape($shortStem) } | Select-Object -First 1
                if ($mm) { $hasMmproj = $true }
            }
        } catch {}
    }
    if ($hasVisionName -or $hasMmproj) { $tags.Add("Vision") }
    return $tags.ToArray()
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
    Write-StatusLine -Kind WARN -Message "Python not found: model downloads, fit tags, slot cache and PC usage will be off."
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

function Test-ComfyOnline {
    return [bool](Get-NetTCPConnection -LocalPort $script:discoveredComfyPort -State Listen -ErrorAction SilentlyContinue)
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

function Find-ChromiumAppBrowser {
    $candidates = New-Object System.Collections.Generic.List[object]
    $pf86 = ${env:ProgramFiles(x86)}
    $pf   = $env:ProgramFiles
    $lad  = $env:LOCALAPPDATA

    $specs = @(
        @{ Name = "Edge";   Exe = "msedge.exe"; Paths = @(
            $(if ($pf86) { Join-Path $pf86 "Microsoft\Edge\Application\msedge.exe" }),
            $(if ($pf)   { Join-Path $pf   "Microsoft\Edge\Application\msedge.exe" }),
            $(if ($lad)  { Join-Path $lad  "Microsoft\Edge\Application\msedge.exe" })
        )},
        @{ Name = "Chrome"; Exe = "chrome.exe"; Paths = @(
            $(if ($pf)   { Join-Path $pf   "Google\Chrome\Application\chrome.exe" }),
            $(if ($pf86) { Join-Path $pf86 "Google\Chrome\Application\chrome.exe" }),
            $(if ($lad)  { Join-Path $lad  "Google\Chrome\Application\chrome.exe" })
        )},
        @{ Name = "Brave";  Exe = "brave.exe";  Paths = @(
            $(if ($pf)   { Join-Path $pf   "BraveSoftware\Brave-Browser\Application\brave.exe" }),
            $(if ($pf86) { Join-Path $pf86 "BraveSoftware\Brave-Browser\Application\brave.exe" }),
            $(if ($lad)  { Join-Path $lad  "BraveSoftware\Brave-Browser\Application\brave.exe" })
        )}
    )

    foreach ($sp in $specs) {
        foreach ($p in $sp.Paths) {
            if ($p -and (Test-Path $p)) {
                return @{ Name = $sp.Name; Path = $p }
            }
        }
        foreach ($regRoot in @(
            "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$($sp.Exe)",
            "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\$($sp.Exe)",
            "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$($sp.Exe)"
        )) {
            try {
                $val = (Get-ItemProperty -Path $regRoot -ErrorAction SilentlyContinue).'(default)'
                if ($val) {
                    $clean = $val.Trim('"')
                    if (Test-Path $clean) {
                        return @{ Name = $sp.Name; Path = $clean }
                    }
                }
            } catch {}
        }
        $cmd = (Get-Command $sp.Exe -ErrorAction SilentlyContinue).Source
        if ($cmd -and (Test-Path $cmd)) {
            return @{ Name = $sp.Name; Path = $cmd }
        }
    }
    return $null
}

function Open-StudioAppWindow {
    param([string]$Url)
    if ($systemBrowser) {
        Start-Process $Url
        Write-StatusLine -Kind INFO -Message "Opened SL Multitasker in system default browser."
        return
    }
    $browser = Find-ChromiumAppBrowser
    if ($browser -and $browser.Path) {
        $baseLocal = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { $llamaDir }
        $appProfile = Join-Path $baseLocal "SLMultitasker\AppProfile"
        $isFirstRun = -not (Test-Path $appProfile)
        New-Item -ItemType Directory -Force -Path $appProfile | Out-Null
        $bArgs = @(
            "--app=`"$Url`"",
            "--user-data-dir=`"$appProfile`"",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-sync",
            "--disable-background-networking",
            "--disable-gpu",
            "--disable-gpu-compositing",
            "--disable-gpu-shader-disk-cache"
        )
        if ($isFirstRun) {
            $bArgs += "--window-size=1400,900"
        }
        try {
            Start-Process -FilePath $browser.Path -ArgumentList ($bArgs -join " ")
            Write-StatusLine -Kind OK -Message "Opened dedicated $($browser.Name) App window (isolated profile, GPU compositing disabled to save VRAM)."
            return
        } catch {}
    }
    Start-Process $Url
    Write-StatusLine -Kind WARN -Message "Edge/Chrome/Brave not found; opened in default browser."
}

# ============================================================================
# Framed Banner, Status Card, Summary Card & Doctor Diagnostics
# ============================================================================

function Show-Banner {
    param([string]$UpdateNote = "")
    $w = Get-BoxWidth 78
    $online = Test-ServerOnline
    $sha = Get-BuildShortSha
    $backend = Get-BackendLabel
    $ramGB = Get-TotalRamGB
    $hwTxt = if ($ramGB -gt 0) { "$backend $($script:G.Mid) $ramGB GB RAM" } else { $backend }

    if (-not $script:comfyChecked) { Find-ComfyUI | Out-Null }
    $comfyUp = Test-ComfyOnline
    $comfySeg = if ($comfyUp) {
        New-Seg "ComfyUI :$($script:discoveredComfyPort)" "Mint" -Bold
    } elseif ($script:discoveredComfyDir) {
        New-Seg "ComfyUI ready" "Cyan"
    } else {
        New-Seg "No ComfyUI" "Dim"
    }

    $stateSeg = if ($online) {
        New-Seg "$($script:G.DotOn) ONLINE" "Mint" -Bold
    } else {
        New-Seg "$($script:G.DotOff) OFFLINE" "Amber" -Bold
    }

    $sep = New-Seg "  $($script:G.V)  " "Dim"

    Write-Host ""
    Write-BoxTop -Width $w -BorderTone "Cyan"
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "SL MULTITASKER" "Mint" -Bold),
        (New-Seg "  $($script:G.Mid)  " "Dim"),
        (New-Seg "Local AI Studio & API Hub" "Bright")
    )
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        $stateSeg, $sep,
        (New-Seg "Build $sha" "Cyan"), $sep,
        (New-Seg $hwTxt "Text"), $sep,
        $comfySeg
    )
    if ($UpdateNote) {
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg $UpdateNote "Dim")
        )
    }
    Write-BoxBottom -Width $w -BorderTone "Cyan"
}

function Show-StatusCard {
    $w = Get-BoxWidth 78
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    $helperUp = [bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)
    $sha = Get-BuildShortSha
    if (-not $script:discoveredComfyDir) { Find-ComfyUI | Out-Null }
    $comfyUp = Test-ComfyOnline
    $comfyTxt = if ($comfyUp) { "Running on port $($script:discoveredComfyPort)" }
                elseif ($script:discoveredComfyDir) { "Ready ($($script:discoveredComfyDir))" }
                else { "Not detected" }

    Write-Host ""
    Write-BoxTop -Width $w -BorderTone "Cyan" -Title "Status & Health"
    if (-not $conns) {
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "State    : " "Dim"),
            (New-Seg "$($script:G.DotOff) OFFLINE" "Amber" -Bold),
            (New-Seg "  (port $port is free)" "Dim")
        )
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "Build    : " "Dim"), (New-Seg $sha "Cyan"),
            (New-Seg "   Backend: " "Dim"), (New-Seg (Get-BackendLabel) "Text")
        )
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "Helper   : " "Dim"),
            (New-Seg ($(if ($helperUp) { "Online (:$helperPort)" } else { "Stopped" })) ($(if ($helperUp) { "Mint" } else { "Dim" })))
        )
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "ComfyUI  : " "Dim"), (New-Seg (Limit-Text $comfyTxt ($w - 16)) ($(if ($comfyUp) { "Mint" } else { "Text" })))
        )
        Write-BoxDivider -Width $w -BorderTone "Cyan"
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "Run " "Dim"), (New-Seg "code-llm" "Mint" -Bold), (New-Seg " to launch the unified studio (Web UI + /v1 API)." "Dim")
        )
        Write-BoxBottom -Width $w -BorderTone "Cyan"
        return
    }

    $pidVal = ($conns | Select-Object -First 1).OwningProcess
    $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
    $ramGB = [math]::Round(((@($proc) + @(Get-Process llama-server -ErrorAction SilentlyContinue)) | Sort-Object Id -Unique | Measure-Object WorkingSet64 -Sum).Sum / 1GB, 2)
    $st = Read-DaemonState
    $mName = "(none loaded)"
    try {
        $mInfo = Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2
        $active = @($mInfo.data | Where-Object { -not $_.status -or $_.status.value -eq "loaded" })
        if ($active.Count) { $mName = $active[0].id }
    } catch { $mName = "Unknown / Starting" }
    $slotInfo = "off"
    try {
        $sc = Invoke-RestMethod -Uri "http://127.0.0.1:$helperPort/slot-cache" -TimeoutSec 2
        $slotInfo = "$($sc.count) slot(s), $([math]::Round($sc.totalBytes / 1MB, 1)) MB / $([math]::Round($sc.capBytes / 1GB, 1)) GB"
    } catch {}

    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "State    : " "Dim"),
        (New-Seg "$($script:G.DotOn) ONLINE" "Mint" -Bold),
        (New-Seg "  $($script:G.Mid)  Build $sha  $($script:G.Mid)  PID $pidVal ($($proc.ProcessName))" "Dim")
    )
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "Web UI   : " "Dim"), (New-Seg "http://localhost:$port" "Cyan" -Bold)
    )
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "API /v1  : " "Dim"), (New-Seg "http://localhost:$port/v1" "Violet" -Bold)
    )
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "Model    : " "Dim"), (New-Seg (Limit-Text $mName ($w - 16)) "Bright" -Bold)
    )
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "Memory   : " "Dim"), (New-Seg "$ramGB GB process RAM" "Text"),
        (New-Seg "   Slots: " "Dim"), (New-Seg $slotInfo "Text")
    )
    if ($st -and $st.backend) {
        $flagTxt = if ($st.flags) { $st.flags } else { "default" }
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "Engine   : " "Dim"), (New-Seg "$($st.backend)  $($script:G.Mid)  $flagTxt" "Text")
        )
    }
    if ($st -and $st.startedAt) {
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "Started  : " "Dim"), (New-Seg "$($st.startedAt)" "Text")
        )
    }
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "Helper   : " "Dim"),
        (New-Seg ($(if ($helperUp) { "Online (:$helperPort)" } else { "Stopped" })) ($(if ($helperUp) { "Mint" } else { "Amber" }))),
        (New-Seg "   ComfyUI: " "Dim"),
        (New-Seg (Limit-Text $comfyTxt ($w - 40)) ($(if ($comfyUp) { "Mint" } else { "Text" })))
    )
    Write-BoxDivider -Width $w -BorderTone "Cyan"
    Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
        (New-Seg "code-llm " "Dim"), (New-Seg "-doctor" "Cyan"),
        (New-Seg "  $($script:G.Mid)  " "Dim"), (New-Seg "-restart" "Cyan"),
        (New-Seg "  $($script:G.Mid)  " "Dim"), (New-Seg "-bench" "Cyan"),
        (New-Seg "  $($script:G.Mid)  " "Dim"), (New-Seg "-stop" "Rose")
    )
    Write-BoxBottom -Width $w -BorderTone "Cyan"
}

function Show-LaunchSummary {
    param(
        [string]$ModelLabel,
        [string]$BackendLabel,
        [string]$ContextSize,
        [string]$FlagsText,
        [bool]$HelperOnline,
        [double]$LoadSecs = 0
    )
    $w = Get-BoxWidth 78
    $sha = Get-BuildShortSha
    $comfyUp = Test-ComfyOnline
    $comfyLabel = if ($comfyUp) { "Running (:$($script:discoveredComfyPort))" }
                  elseif ($script:discoveredComfyDir) { "Ready to launch from Web UI" }
                  else { "Not detected" }

    Write-Host ""
    Write-BoxTop -Width $w -BorderTone "Mint" -Title "SL Multitasker Ready"
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "Status   : " "Dim"),
        (New-Seg "$($script:G.DotOn) ONLINE" "Mint" -Bold),
        (New-Seg "  (runs in background after closing this window)" "Dim")
    )
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "Web UI   : " "Dim"), (New-Seg "http://localhost:$port" "Cyan" -Bold)
    )
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "API /v1  : " "Dim"), (New-Seg "http://localhost:$port/v1" "Violet" -Bold),
        (New-Seg "  (OpenAI-compatible)" "Dim")
    )
    $mExtra = if ($LoadSecs -gt 0) { "  (loaded in ${LoadSecs}s)" } else { "" }
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "Model    : " "Dim"),
        (New-Seg (Limit-Text $ModelLabel ($w - 28)) "Bright" -Bold),
        (New-Seg $mExtra "Mint")
    )
    $engLine = if ($ContextSize) { "$BackendLabel $($script:G.Mid) $ContextSize ctx" } else { $BackendLabel }
    if ($FlagsText) { $engLine += " $($script:G.Mid) $FlagsText" }
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "Engine   : " "Dim"), (New-Seg (Limit-Text $engLine ($w - 16)) "Text")
    )
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "Helper   : " "Dim"),
        (New-Seg ($(if ($HelperOnline) { "Online (:$helperPort)" } else { "Off (Python missing)" })) ($(if ($HelperOnline) { "Mint" } else { "Amber" }))),
        (New-Seg "   Build: " "Dim"),
        (New-Seg $sha "Cyan")
    )
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "ComfyUI  : " "Dim"),
        (New-Seg $comfyLabel ($(if ($comfyUp) { "Mint" } elseif ($script:discoveredComfyDir) { "Cyan" } else { "Dim" })))
    )
    Write-BoxDivider -Width $w -BorderTone "Mint"
    Write-BoxLine -Width $w -BorderTone "Mint" -Segments @(
        (New-Seg "Quick    : " "Dim"),
        (New-Seg "-status" "Cyan"), (New-Seg "  $($script:G.Mid)  " "Dim"),
        (New-Seg "-doctor" "Cyan"), (New-Seg "  $($script:G.Mid)  " "Dim"),
        (New-Seg "-restart" "Cyan"), (New-Seg "  $($script:G.Mid)  " "Dim"),
        (New-Seg "-stop" "Rose")
    )
    Write-BoxBottom -Width $w -BorderTone "Mint"
    if ($LoadSecs -ge 20) {
        Write-StatusLine -Kind WARN -Message "Slow cold load (${LoadSecs}s). Add $llamaDir\models to Windows Security exclusions to skip antivirus re-scans."
    }
}

function Invoke-Doctor {
    $w = Get-BoxWidth 78
    $checks = New-Object System.Collections.Generic.List[object]
    $tips = New-Object System.Collections.Generic.List[string]

    $addCheck = {
        param([string]$Level, [string]$Name, [string]$Detail, [string]$Tip = "")
        $checks.Add(@{ Level = $Level; Name = $Name; Detail = $Detail })
        if ($Tip) { $tips.Add($Tip) }
    }

    # Run network/git probe with spinner
    $s = [char]47
    $repoUrl = "https:" + $s + $s + "github.com" + $s + "cortinovisleonardo-del" + $s + "local-ai-studio-stack.git"
    $hasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
    $ghOk = $false
    $ghSha = ""
    if ($hasGit) {
        $probe = Invoke-WithSpinner -Message "Running Doctor diagnostics..." -ScriptBlock {
            param($url)
            $prev = $env:GIT_TERMINAL_PROMPT
            $env:GIT_TERMINAL_PROMPT = "0"
            try {
                $out = (& git ls-remote --exit-code $url HEAD 2>$null | Select-Object -First 1)
                if ($out -and $out -match '^([0-9a-fA-F]{40})\s+') { return $Matches[1].ToLower() }
            } catch {} finally { $env:GIT_TERMINAL_PROMPT = $prev }
            return ""
        } -ArgumentList @($repoUrl)
        if ($probe) { $ghOk = $true; $ghSha = ([string]$probe).Substring(0, 7) }
        & $addCheck "OK" "Git" "Installed ($((Get-Command git).Source))"
    } else {
        & $addCheck "WARN" "Git" "Not found (auto-update falls back to ZIP)" "Install Git for Windows for faster updates."
    }

    $localSha = Get-BuildShortSha
    if ($ghOk) {
        $syncNote = if ($localSha -eq $ghSha) { "Reachable (up to date: $ghSha)" } else { "Reachable (latest: $ghSha, local: $localSha)" }
        & $addCheck "OK" "GitHub" $syncNote
    } else {
        & $addCheck "WARN" "GitHub" "Could not reach remote HEAD (local: $localSha)" "Check internet connection or firewall if updates fail."
    }

    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pyCmd -and $pyCmd.Source -notlike "*\WindowsApps\*") {
        $pyVer = (& $pyCmd.Source --version 2>&1 | Select-Object -First 1)
        & $addCheck "OK" "Python" "$pyVer"
    } else {
        & $addCheck "WARN" "Python" "Missing or Windows Store stub" "Install Python 3 to enable Downloads, Fit Tags, Slot Cache & PC Usage."
    }

    if (Test-Path $serverExe) {
        & $addCheck "OK" "llama-server" "Present in $llamaDir"
    } else {
        & $addCheck "ERR" "llama-server" "Missing ($serverExe)" "Re-run install.ps1 to download llama.cpp binaries."
    }

    if (Test-Path $benchExe) {
        & $addCheck "OK" "llama-bench" "Present (benchmarking ready)"
    } else {
        & $addCheck "WARN" "llama-bench" "Not found in $llamaDir" "Re-run install.ps1 if you want to use -bench."
    }

    $gpuDll = Get-ChildItem $llamaDir -Filter "ggml-*.dll" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match "cuda|vulkan|sycl|hip|rocm|opencl" } | Select-Object -First 1
    if ($gpuDll) {
        $bName = ($gpuDll.BaseName -replace '^ggml-', '').ToUpper()
        & $addCheck "OK" "GPU Engine" "$bName ($($gpuDll.Name))"
    } else {
        & $addCheck "WARN" "GPU Engine" "No GPU DLL found (CPU mode)" "Re-run install.ps1 -Backend cuda|vulkan if you have a supported GPU."
    }

    try {
        $driveLetter = (Split-Path -Qualifier $llamaDir).TrimEnd(':')
        $drv = Get-PSDrive -Name $driveLetter -ErrorAction SilentlyContinue
        if ($drv -and $null -ne $drv.Free) {
            $freeGB = [Math]::Round($drv.Free / 1GB, 1)
            $lvl = if ($freeGB -lt 5) { "ERR" } elseif ($freeGB -lt 15) { "WARN" } else { "OK" }
            $tip = if ($lvl -ne "OK") { "Free up disk space on ${driveLetter}: before downloading large models." } else { "" }
            & $addCheck $lvl "Disk Free" "${freeGB} GB free on ${driveLetter}:" $tip
        }
    } catch {}

    # Count local .gguf files quickly without waking Ollama
    $ggufCount = 0
    foreach ($dir in @($llamaDir, (Join-Path $llamaDir "models"), (Join-Path $env:USERPROFILE "Downloads"))) {
        if (Test-Path $dir) {
            $ggufCount += @(Get-ChildItem -Path $dir -Filter "*.gguf" -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike "mmproj*" -and ($_.Name -notmatch "-(\d{5})-of-\d{5}\.gguf$" -or $Matches[1] -eq "00001") }).Count
        }
    }
    $ollamaNote = if (Get-Command ollama -ErrorAction SilentlyContinue) { " + Ollama installed" } else { "" }
    $mLvl = if ($ggufCount -gt 0 -or $ollamaNote) { "OK" } else { "WARN" }
    & $addCheck $mLvl "Models" "$ggufCount standalone GGUF file(s)$ollamaNote"

    if (-not $script:discoveredComfyDir) { Find-ComfyUI | Out-Null }
    if ($script:discoveredComfyDir) {
        $cState = if (Test-ComfyOnline) { "running :$($script:discoveredComfyPort)" } else { "ready :$($script:discoveredComfyPort)" }
        & $addCheck "OK" "ComfyUI" "Detected ($cState)"
    } else {
        & $addCheck "INFO" "ComfyUI" "Not detected (optional for Images tab)"
    }

    $p8080 = [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    $p8081 = [bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)
    & $addCheck "INFO" "Port $port" ($(if ($p8080) { "In use (SL Multitasker running)" } else { "Free" }))
    & $addCheck "INFO" "Port $helperPort" ($(if ($p8081) { "In use (helper daemon running)" } else { "Free" }))

    if (Test-Path $profilePath) {
        try {
            $dp = Get-Content $profilePath -Raw | ConvertFrom-Json
            $rec = if ($dp.recommendedCtx) { "ctx $($dp.recommendedCtx)" } else { "saved" }
            & $addCheck "OK" "Profile" "device-profile.json ($rec)"
        } catch {
            & $addCheck "WARN" "Profile" "device-profile.json could not be parsed"
        }
    } else {
        & $addCheck "INFO" "Profile" "device-profile.json not created yet (using auto RAM defaults)"
    }

    if ($ggufCount -gt 0) {
        $tips.Add("Tip: Add $llamaDir\models to Windows Security exclusions to speed up cold loads.")
    }

    Write-Host ""
    Write-BoxTop -Width $w -BorderTone "Cyan" -Title "Doctor Diagnostics"
    foreach ($c in $checks) {
        $badge = "[i]"; $tone = "Cyan"
        switch ($c.Level) {
            "OK"   { $badge = "[$($script:G.Ok)]"; $tone = "Mint" }
            "WARN" { $badge = "[!]"; $tone = "Amber" }
            "ERR"  { $badge = "[$($script:G.Bad)]"; $tone = "Rose" }
            "INFO" { $badge = "[i]"; $tone = "Dim" }
        }
        Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
            (New-Seg "$badge " $tone -Bold),
            (New-Seg ($c.Name.PadRight(14)) "Bright"),
            (New-Seg (Limit-Text $c.Detail ($w - 25)) "Text")
        )
    }
    if ($tips.Count -gt 0) {
        Write-BoxDivider -Width $w -BorderTone "Cyan"
        foreach ($tip in ($tips | Select-Object -Unique)) {
            Write-BoxLine -Width $w -BorderTone "Cyan" -Segments @(
                (New-Seg (Limit-Text $tip ($w - 5)) "Dim")
            )
        }
    }
    Write-BoxBottom -Width $w -BorderTone "Cyan"
}

# ============================================================================
# Auto-Update (Authoritative git ls-remote primary + no-cache API fallback)
# ============================================================================

function Sync-LatestBuild {
    param([switch]$Force)
    if ($env:SL_UPDATED_REEXEC -eq "1") { return $false }
    if ($noUpdate -or (-not $Force -and $env:SL_NO_UPDATE -eq "1")) {
        $reason = if ($noUpdate) { "-noUpdate" } else { "SL_NO_UPDATE=1" }
        Write-StatusLine -Kind INFO -Message "Update check skipped ($reason)."
        return $false
    }
    $s = [char]47
    $repoSlug = "cortinovisleonardo-del" + $s + "local-ai-studio-stack"
    $repoUrl = "https:" + $s + $s + "github.com" + $s + $repoSlug + ".git"
    $apiUrl = "https:" + $s + $s + "api.github.com" + $s + "repos" + $s + $repoSlug + $s + "commits" + $s + "HEAD"
    $localSha = if (Test-Path $shaPath) { ([string](Get-Content $shaPath -Raw -ErrorAction SilentlyContinue)).Trim().ToLower() } else { "" }
    $localShort = if ($localSha.Length -ge 7) { $localSha.Substring(0, 7) } else { "" }
    $hasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)

    $remoteSha = Invoke-WithSpinner -Message "Checking GitHub for SL Multitasker updates..." -ScriptBlock {
        param($repoUrlArg, $apiUrlArg, $useGit)
        $sha = ""
        $prevPrompt = $env:GIT_TERMINAL_PROMPT
        $env:GIT_TERMINAL_PROMPT = "0"
        try {
            # Prefer git ls-remote (hits Git directly - avoids stale/ping-ponging GitHub REST API CDN cache).
            if ($useGit) {
                try {
                    $lsOut = (& git ls-remote --exit-code $repoUrlArg HEAD 2>$null | Select-Object -First 1)
                    if ($lsOut -and $lsOut -match '^([0-9a-fA-F]{40})\s+') { $sha = $Matches[1].ToLower() }
                } catch {}
            }
            # Fallback to GitHub REST API only when git is unavailable or ls-remote failed.
            if (-not $sha) {
                try {
                    $hdrs = @{ "User-Agent" = "SL-Multitasker"; "Cache-Control" = "no-cache, no-store"; "Pragma" = "no-cache" }
                    $meta = Invoke-RestMethod -Uri $apiUrlArg -Headers $hdrs -TimeoutSec 4 -ErrorAction Stop
                    if ($meta -and $meta.sha) { $sha = ([string]$meta.sha).ToLower() }
                } catch {}
            }
        } finally {
            $env:GIT_TERMINAL_PROMPT = $prevPrompt
        }
        return $sha
    } -ArgumentList @($repoUrl, $apiUrl, $hasGit)
    $remoteSha = ([string]$remoteSha).Trim().ToLower()

    if (-not $remoteSha) {
        $curNote = if ($localShort) { " (current: $localShort)" } else { "" }
        Write-StatusLine -Kind WARN -Message "Update check could not reach GitHub$curNote. Continuing offline."
        return $false
    }
    $shortSha = $remoteSha.Substring(0, [Math]::Min(7, $remoteSha.Length))
    if ($localSha -and ($localSha -eq $remoteSha)) {
        Write-StatusLine -Kind OK -Message "SL Multitasker is up to date ($shortSha)."
        return $false
    }

    $verLabel = if ($localShort) { "$localShort -> $shortSha" } else { $shortSha }
    $zipUrl = "https:" + $s + $s + "github.com" + $s + $repoSlug + $s + "archive" + $s + "HEAD.zip"

    $dlResult = Invoke-WithSpinner -Message "Updating SL Multitasker ($verLabel)..." -ScriptBlock {
        param($repoUrlArg, $zipUrlArg, $useGit, $targetDir, $prevSha, $fallbackSha)
        $tmp = Join-Path $env:TEMP ("sl-multitasker-update-" + (Get-Random))
        $zip = "$tmp.zip"
        $srcDir = ""
        $appliedSha = $fallbackSha
        $prevPrompt = $env:GIT_TERMINAL_PROMPT
        $env:GIT_TERMINAL_PROMPT = "0"
        try {
            if ($useGit) {
                & git clone --depth 1 $repoUrlArg $tmp 2>$null | Out-Null
                if ($LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $tmp "start-llama.ps1"))) {
                    $srcDir = $tmp
                    $clonedSha = (& git -C $tmp rev-parse HEAD 2>$null | Select-Object -First 1)
                    if ($clonedSha -and $clonedSha.Trim() -match '^[0-9a-fA-F]{40}$') {
                        $appliedSha = $clonedSha.Trim().ToLower()
                    }
                    if ($prevSha -and ($appliedSha -eq $prevSha)) {
                        return "UPTODATE:$appliedSha"
                    }
                }
            }
            if (-not $srcDir) {
                Invoke-WebRequest -Uri $zipUrlArg -Headers @{ "User-Agent" = "SL-Multitasker"; "Cache-Control" = "no-cache" } -OutFile $zip -TimeoutSec 20 -ErrorAction Stop
                Expand-Archive -Path $zip -DestinationPath $tmp -Force -ErrorAction Stop
                $nested = Get-ChildItem -Path $tmp -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($nested -and (Test-Path (Join-Path $nested.FullName "start-llama.ps1"))) {
                    $srcDir = $nested.FullName
                }
            }
            if (-not $srcDir) { return "FAILED:" }
            $exclude = @(".git", ".github", "models", "models.ini", "cache", "daemon-state.json", "presets", ".sl-build-sha", "code-llm.cmd", "hf-get.cmd", "hf-get.ps1", "studio-config.json", "device-profile.json")
            Get-ChildItem -Path $srcDir -Force -ErrorAction SilentlyContinue | Where-Object { $exclude -notcontains $_.Name } | ForEach-Object {
                Copy-Item -Path $_.FullName -Destination $targetDir -Recurse -Force -ErrorAction SilentlyContinue
            }
            # Record the new version only if its files really arrived (a locked file keeps its old copy).
            foreach ($rel in @("start-llama.ps1", "studio.py", "webui\index.html")) {
                $from = Get-FileHash -Path (Join-Path $srcDir $rel) -ErrorAction Stop
                $to = Get-FileHash -Path (Join-Path $targetDir $rel) -ErrorAction Stop
                if ($from.Hash -ne $to.Hash) { return "FAILED:" }
            }
            $utf8 = New-Object System.Text.UTF8Encoding $false
            [System.IO.File]::WriteAllText((Join-Path $targetDir ".sl-build-sha"), $appliedSha, $utf8)
            return "UPDATED:$appliedSha"
        } catch {
            return "FAILED:"
        } finally {
            $env:GIT_TERMINAL_PROMPT = $prevPrompt
            if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
            if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
        }
    } -ArgumentList @($repoUrl, $zipUrl, $hasGit, $llamaDir, $localSha, $remoteSha)

    $dlStr = [string]$dlResult
    if ($dlStr -like "UPTODATE:*") {
        $sShort = ($dlStr -replace '^UPTODATE:', '')
        if ($sShort.Length -ge 7) { $sShort = $sShort.Substring(0, 7) }
        Write-StatusLine -Kind OK -Message "SL Multitasker is up to date ($sShort)."
        return $false
    }
    if ($dlStr -like "UPDATED:*") {
        $aShort = ($dlStr -replace '^UPDATED:', '')
        if ($aShort.Length -ge 7) { $aShort = $aShort.Substring(0, 7) }
        Write-StatusLine -Kind OK -Message "Updated SL Multitasker to $aShort (models & settings preserved)."
        return $true
    }
    Write-StatusLine -Kind WARN -Message "Could not download latest build. Continuing with current version."
    return $false
}

function Invoke-SelfReloadAfterUpdate {
    param(
        [switch]$PassThrough,
        [hashtable]$BoundParams = @{}
    )
    $helperPids = @(Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($helperPids.Count -gt 0) {
        foreach ($hp in $helperPids) { & taskkill.exe /f /t /pid $hp 2>&1 | Out-Null }
        Start-Sleep -Milliseconds 300
        Find-ComfyUI | Out-Null
        Start-HelperDaemon | Out-Null
    }
    if ($PassThrough) {
        $reexecArgs = @{}
        foreach ($kv in $BoundParams.GetEnumerator()) { $reexecArgs[$kv.Key] = $kv.Value }
        $env:SL_UPDATED_REEXEC = "1"
        try {
            & (Join-Path $llamaDir "start-llama.ps1") @reexecArgs
        } finally {
            Remove-Item Env:\SL_UPDATED_REEXEC -ErrorAction SilentlyContinue
        }
        exit $LASTEXITCODE
    }
}

# ============================================================================
# Model Discovery, Selection & Deletion
# ============================================================================

function Get-DiscoveredModels {
    $list = New-Object System.Collections.Generic.List[object]
    $seenPaths = @{}

    $hasOllama = [bool](Get-Command ollama -ErrorAction SilentlyContinue)
    $ollamaWasRunning = $false
    if ($hasOllama) {
        $ollamaWasRunning = [bool](Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)
        if (-not $ollamaWasRunning) {
            Write-SpinnerFrame -Message "Waking Ollama briefly to scan models..." -Tick 0
            Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
            for ($i = 0; $i -lt 15; $i++) {
                Write-SpinnerFrame -Message "Waking Ollama briefly to scan models..." -Tick $i
                Start-Sleep -Milliseconds 280
                if (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue) { break }
            }
            Clear-SpinnerLine
        }

        try {
            $ollamaBase = "http://127.0.0.1" + ":11434"
            $tags = Invoke-RestMethod -Uri "$ollamaBase/api/tags" -TimeoutSec 3
            $ti = 0
            foreach ($m in $tags.models) {
                Write-SpinnerFrame -Message "Scanning Ollama model $($m.name)..." -Tick $ti
                $ti++
                $detail = Invoke-RestMethod -Uri "$ollamaBase/api/show" -Method Post -Body (@{ name = $m.name } | ConvertTo-Json) -ContentType "application/json" -TimeoutSec 3
                $blobLine = ($detail.modelfile -split "`n" | Where-Object { $_ -match "^FROM\s+" } | Select-Object -First 1)
                if ($blobLine) {
                    $blobPath = ($blobLine -replace "^FROM\s+", "").Trim().Trim('"')
                    if ((Test-Path $blobPath) -and -not $seenPaths.ContainsKey($blobPath.ToLower())) {
                        $seenPaths[$blobPath.ToLower()] = $true
                        $sizeGB = [math]::Round((Get-Item $blobPath).Length / 1GB, 2)
                        $list.Add([PSCustomObject]@{
                            Name   = $m.name
                            Label  = $m.name
                            Source = "OLLAMA"
                            Path   = $blobPath
                            SizeGB = $sizeGB
                            Type   = "local"
                            Tags   = (Get-ModelTags -Name $m.name -Path $blobPath)
                        })
                    }
                }
            }
            Clear-SpinnerLine
        } catch { Clear-SpinnerLine }

        if (-not $ollamaWasRunning) {
            Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        }
    }

    Write-SpinnerFrame -Message "Scanning local GGUF models, agents & ComfyUI..." -Tick 2
    $searchDirs = @($llamaDir, (Join-Path $llamaDir "models"), (Join-Path $env:USERPROFILE "Downloads"))
    foreach ($dir in $searchDirs) {
        if (Test-Path $dir) {
            Get-ChildItem -Path $dir -Filter "*.gguf" -File -ErrorAction SilentlyContinue | ForEach-Object {
                if ($_.Name -notlike "mmproj*" -and ($_.Name -notmatch "-(\d{5})-of-\d{5}\.gguf$" -or $Matches[1] -eq "00001")) {
                    $pKey = $_.FullName.ToLower()
                    if (-not $seenPaths.ContainsKey($pKey)) {
                        $seenPaths[$pKey] = $true
                        $sizeGB = [math]::Round($_.Length / 1GB, 2)
                        $list.Add([PSCustomObject]@{
                            Name   = "[GGUF] $($_.BaseName)"
                            Label  = $_.BaseName
                            Source = "GGUF"
                            Path   = $_.FullName
                            SizeGB = $sizeGB
                            Type   = "local"
                            Tags   = (Get-ModelTags -Name $_.BaseName -Path $_.FullName)
                        })
                    }
                }
            }
        }
    }

    $desktop = [Environment]::GetFolderPath("Desktop")
    $agentRoots = @($desktop, (Join-Path $desktop "mistral-agents"))
    foreach ($root in $agentRoots) {
        if (Test-Path $root) {
            Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                $mainPy = Join-Path $_.FullName "main.py"
                if ((Test-Path $mainPy) -and ((Get-Content $mainPy -Raw -ErrorAction SilentlyContinue) -match "mistralai")) {
                    $pKey = $_.FullName.ToLower()
                    if (-not $seenPaths.ContainsKey($pKey)) {
                        $seenPaths[$pKey] = $true
                        $list.Add([PSCustomObject]@{
                            Name   = "[AGENT] $($_.Name)"
                            Label  = $_.Name
                            Source = "AGENT"
                            Path   = $_.FullName
                            SizeGB = 0
                            Type   = "agent"
                            Tags   = @()
                        })
                    }
                }
            }
        }
    }

    if (-not $script:discoveredComfyDir) { Find-ComfyUI | Out-Null }
    Clear-SpinnerLine
    return $list.ToArray()
}

function Select-ModelInteractive {
    param(
        [array]$Models,
        [string]$Title = "Available Models & Agents",
        [switch]$AllowBrowserDefault,
        [switch]$ForDelete
    )
    $items = New-Object System.Collections.Generic.List[object]
    if ($AllowBrowserDefault) {
        $items.Add(@{
            Label     = "Choose in browser (no preload)"
            Badge     = "WEB"
            BadgeTone = "Mint"
            Size      = "DEFAULT"
            Tags      = @()
            Value     = "__BROWSER__"
        })
    }
    foreach ($m in $Models) {
        $bTone = switch ($m.Source) {
            "GGUF"   { "Cyan" }
            "OLLAMA" { "Amber" }
            "AGENT"  { "Violet" }
            default  { "Cyan" }
        }
        $sz = if ($m.Type -eq "agent") { "CLOUD" } else { "{0:0.00} GB" -f [double]$m.SizeGB }
        $items.Add(@{
            Label     = $m.Label
            Badge     = $m.Source
            BadgeTone = $bTone
            Size      = $sz
            Tags      = $m.Tags
            TagTone   = if ($ForDelete) { "Rose" } else { "Violet" }
            Value     = $m
        })
    }
    $footer = "Up/Down: Move  |  Enter or 1-9: Select  |  Esc / Q: Back"
    $sub = if ($ForDelete) { "Select a local model to delete permanently." } else { "Unified router serves both Web UI and /v1 API." }
    return Read-InteractiveMenu -Title $Title -Subtitle $sub -Items $items.ToArray() -Footer $footer -AllowEscape -TableMode
}

function Invoke-DeleteModelFlow {
    param([array]$Models)
    $deletable = @($Models | Where-Object { $_.Type -eq "local" })
    if ($deletable.Count -eq 0) {
        Write-StatusLine -Kind WARN -Message "No local models available to delete."
        return
    }
    $target = Select-ModelInteractive -Models $deletable -Title "Delete Local Model" -ForDelete
    if (-not $target) {
        Write-StatusLine -Kind INFO -Message "Deletion cancelled."
        return
    }
    Write-Host ""
    $confirm = Read-Host "  Permanently delete '$($target.Label)' ($($target.SizeGB) GB)? (y/N)"
    if ($confirm -notmatch '^[yY]') {
        Write-StatusLine -Kind INFO -Message "Deletion cancelled."
        return
    }
    if ($target.Source -eq "OLLAMA") {
        if (Get-Command ollama -ErrorAction SilentlyContinue) {
            Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden
            Start-Sleep -Milliseconds 1200
            & ollama rm $target.Name
            Get-Process -Name "ollama", "ollama app" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        }
    }
    if (Test-Path $target.Path) { Remove-Item $target.Path -Force -ErrorAction SilentlyContinue }
    Write-StatusLine -Kind OK -Message "Deleted '$($target.Label)' and freed $($target.SizeGB) GB."
}

function Invoke-BenchFlow {
    param([object]$Target)
    if (-not $Target -or $Target.Type -ne "local") {
        Write-StatusLine -Kind WARN -Message "Only local GGUF / Ollama models can be benchmarked."
        return
    }
    if (-not (Test-Path $benchExe)) {
        Write-StatusLine -Kind ERR -Message "llama-bench.exe not found in $llamaDir."
        return
    }
    Stop-Studio | Out-Null
    Start-Sleep -Milliseconds 300
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        if ([System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -eq "Offline") {
            Write-StatusLine -Kind WARN -Message "On battery: GPU and CPU run slower. Plug in the charger for real results."
        }
    } catch {}
    Write-Host ""
    Write-StatusLine -Kind INFO -Message "Benchmarking [$($Target.Label)] $($script:G.Dash) close other heavy apps first (pp = prompt, tg = generation t/s)."
    Write-Segs @((New-Seg "`n  GPU (what code-llm uses):" "Mint" -Bold))
    & $benchExe -m $Target.Path -fitt 256 -ctk q8_0 -ctv q8_0 -p 512 -n 64 -r 3
    Write-Segs @((New-Seg "`n  CPU only:" "Cyan" -Bold))
    & $benchExe -m $Target.Path -dev none -ngl 0 -p 128 -n 32 -r 2
}

# ============================================================================
# Unified Server Launcher (Always serves Web UI + OpenAI /v1 API together)
# ============================================================================

function Start-UnifiedStudio {
    param(
        [array]$Models,
        [object]$Selected = $null,
        [switch]$NoBrowser,
        [switch]$ForceRestart
    )
    if (-not $ForceRestart -and -not $Selected -and (Test-ServerOnline)) {
        if (-not (Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)) {
            Start-HelperDaemon | Out-Null
        }
        $st = Read-DaemonState
        Show-LaunchSummary -ModelLabel "(already running)" -BackendLabel ($(if ($st -and $st.backend) { $st.backend } else { Get-BackendLabel })) -ContextSize "" -FlagsText ($(if ($st -and $st.flags) { $st.flags } else { "" })) -HelperOnline ([bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue))
        if (-not $NoBrowser) {
            $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            Open-StudioAppWindow -Url "http://localhost:$port/?v=$uiBust"
        }
        return
    }

    Stop-Studio | Out-Null
    Start-Sleep -Milliseconds 300

    $llamaPid = $null
    $backendName = ""
    $ctxSize = ""
    $activeFlags = @()
    $cleanName = "Choose in browser"

    if ($Selected -and $Selected.Type -eq "agent") {
        $agentDir = $Selected.Path
        $agentName = $Selected.Label
        $cleanName = "$agentName (Cloud Agent)"
        $backendName = "AGENT"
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
        Start-Process "uv" -ArgumentList "run", "python", $bridgePy -WorkingDirectory $agentDir -WindowStyle Hidden
    } else {
        if (-not (Test-Path $serverExe)) {
            Write-StatusLine -Kind ERR -Message "llama-server.exe not found in $llamaDir."
            exit 1
        }
        $logicalThreads = [Environment]::ProcessorCount
        $physicalCores = $logicalThreads
        try {
            $cpuObj = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($cpuObj -and $cpuObj.NumberOfCores) { $physicalCores = [int]$cpuObj.NumberOfCores }
        } catch {}
        $threads = [Math]::Max(2, [Math]::Min($physicalCores, $logicalThreads - 1))
        $batchThreads = [Math]::Max($threads, $logicalThreads - 1)
        $totalRamGB = Get-TotalRamGB
        $deviceProfile = $null
        if (Test-Path $profilePath) {
            try { $deviceProfile = Get-Content $profilePath -Raw | ConvertFrom-Json } catch {}
        }
        $ctxSize = if ($deviceProfile -and $deviceProfile.recommendedCtx -ge 1024) { "$($deviceProfile.recommendedCtx)" }
                   elseif ($totalRamGB -le 20) { "8192" } else { "32768" }
        New-Item -ItemType Directory -Force -Path $slotCacheDir | Out-Null
        $caps = Get-LlamaCaps -ExePath $serverExe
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
        if ($gpuDll) {
            $backendName = ($gpuDll.BaseName -replace '^ggml-', '').ToUpper()
            $serverArgs += "--fit-target", "256", "-np", "1", "-ctk", "q8_0", "-ctv", "q8_0"
        } else {
            $backendName = "CPU"
            $serverArgs += "-ngl", "0"
        }

        # Unified router mode: serves both the Web UI and OpenAI-compatible /v1 API simultaneously.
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
        foreach ($m in @($Models | Where-Object { $_.Type -eq "local" })) {
            $id = ($m.Name -replace '^\[GGUF\]\s*', '') -replace '[^A-Za-z0-9._ -]', '-'
            while ($used[$id]) { $id += "-2" }
            $used[$id] = $true
            if ($Selected -and $m.Path -eq $Selected.Path) { $cleanName = $id }
            $ini += "`n[$id]`nmodel = $($m.Path)`n"
            if ($savedCtx.ContainsKey($id)) { $ini += "ctx-size = $($savedCtx[$id])`n" }
        }
        [System.IO.File]::WriteAllText($iniPath, $ini, (New-Object System.Text.UTF8Encoding $false))
        $serverArgs += "--models-preset", "`"$iniPath`"", "--models-max", "1", "--cors-origins", "localhost"
        $llamaPid = Start-DetachedProcess -FilePath $serverExe -Arguments ($serverArgs -join " ") -WorkingDirectory $llamaDir -ShowWindow:$verbose
    }

    $online = $false
    for ($i = 0; $i -lt 45; $i++) {
        Write-SpinnerFrame -Message "Starting detached SL Multitasker service on port $port..." -Tick $i
        Start-Sleep -Milliseconds 320
        if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
            $online = $true; break
        }
    }
    Clear-SpinnerLine

    if (-not $online) {
        Write-StatusLine -Kind ERR -Message "Server failed to start on port $port. Re-run with 'code-llm -restart -verbose' to inspect the error."
        exit 1
    }

    $helperPid = Start-HelperDaemon
    $helperOnline = $false
    for ($i = 0; $i -lt 10; $i++) {
        if (Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue) {
            $helperOnline = $true; break
        }
        Start-Sleep -Milliseconds 150
    }

    $loadSecs = 0
    if ($Selected -and $Selected.Type -eq "local") {
        $loadT0 = Get-Date
        $loadRes = Invoke-WithSpinner -Message "Loading [$cleanName] into memory..." -ScriptBlock {
            param($p, $mId)
            try {
                Invoke-RestMethod -Uri "http://127.0.0.1:$p/models/load" -Method Post -ContentType "application/json" -Body (@{ model = $mId } | ConvertTo-Json) -TimeoutSec 90 | Out-Null
                return "OK"
            } catch {
                return "ERR:$($_.Exception.Message)"
            }
        } -ArgumentList @($port, $cleanName)
        $loadSecs = [math]::Round(((Get-Date) - $loadT0).TotalSeconds, 1)
        if ("$loadRes" -like "ERR:*") {
            Write-StatusLine -Kind WARN -Message "Could not preload [$cleanName] automatically. You can pick it inside the browser."
            $loadSecs = 0
        }
    }

    Save-DaemonState @{
        llamaPid  = $llamaPid
        helperPid = $helperPid
        mode      = "unified"
        backend   = if ($backendName) { $backendName } else { "AGENT" }
        flags     = ($activeFlags -join ", ")
        startedAt = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        slotPath  = $slotCacheDir
    }

    Show-LaunchSummary -ModelLabel $cleanName -BackendLabel $backendName -ContextSize $ctxSize -FlagsText ($activeFlags -join ", ") -HelperOnline $helperOnline -LoadSecs $loadSecs

    if (-not $NoBrowser) {
        $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        Open-StudioAppWindow -Url "http://localhost:$port/?v=$uiBust"
    }
}

# ============================================================================
# Entry Point & Routing
# ============================================================================

Initialize-ConsoleTheme

# --- Direct Utility Flags (no auto-update needed for quick local queries) ---
if ($stop) {
    $stopped = @(Stop-Studio)
    if ($stopped.Count) {
        Write-StatusLine -Kind OK -Message "Saved active cache (if any) and stopped SL Multitasker (PID $($stopped -join ', ')) on port $port."
    } else {
        Write-StatusLine -Kind WARN -Message "No active server found on port $port."
    }
    exit
}

if ($status) {
    Show-StatusCard
    exit
}

if ($doctor) {
    Show-Banner
    Invoke-Doctor
    exit
}

# --- Auto-update check (skip for -delete and -noUpdate) ---
if (-not $delete) {
    $didUpdate = Sync-LatestBuild -Force:$update
    if ($didUpdate) {
        Invoke-SelfReloadAfterUpdate -PassThrough -BoundParams $PSBoundParameters
    }
    if ($update) {
        exit
    }
}

# --- Direct Launch / Utility CLI Flags ---
if ($delete) {
    Show-Banner
    $models = Get-DiscoveredModels
    Invoke-DeleteModelFlow -Models $models
    exit
}

if ($bench) {
    Show-Banner
    $models = Get-DiscoveredModels
    $target = if ($moe) { $models | Where-Object { $_.Name -match "30b|moe" -and $_.Type -eq "local" } | Select-Object -First 1 } else { $null }
    if (-not $target) {
        $localOnly = @($models | Where-Object { $_.Type -eq "local" })
        if ($localOnly.Count -eq 0) {
            Write-StatusLine -Kind ERR -Message "No local models found to benchmark."
            exit 1
        }
        $target = Select-ModelInteractive -Models $localOnly -Title "Select Model to Benchmark"
    }
    if ($target) { Invoke-BenchFlow -Target $target }
    exit
}

if ($chat -or $code -or $restart -or $moe) {
    $headless = [bool]$code -and (-not $chat)
    if (-not $restart -and -not $moe -and (Test-ServerOnline)) {
        if (-not (Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)) {
            Find-ComfyUI | Out-Null
            Start-HelperDaemon | Out-Null
        }
        Show-Banner
        $st = Read-DaemonState
        Show-LaunchSummary -ModelLabel "(already running)" -BackendLabel ($(if ($st -and $st.backend) { $st.backend } else { Get-BackendLabel })) -ContextSize "" -FlagsText ($(if ($st -and $st.flags) { $st.flags } else { "" })) -HelperOnline ([bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue))
        if (-not $headless) {
            $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            Open-StudioAppWindow -Url "http://localhost:$port/?v=$uiBust"
        }
        exit
    }

    Show-Banner
    $models = Get-DiscoveredModels
    $selected = $null
    if ($moe) {
        $selected = $models | Where-Object { $_.Name -match "30b|moe" } | Select-Object -First 1
    } elseif ($models.Count -gt 0 -and -not $chat) {
        $picked = Select-ModelInteractive -Models $models -Title "Available Models & Agents" -AllowBrowserDefault
        if ($null -eq $picked) { exit }
        if ($picked -ne "__BROWSER__") { $selected = $picked }
    }
    Start-UnifiedStudio -Models $models -Selected $selected -NoBrowser:$headless -ForceRestart:$restart
    exit
}

# ============================================================================
# Interactive Hub Menu (default when running `code-llm` with no flags)
# ============================================================================

Find-ComfyUI | Out-Null
$cachedModels = $null

$keepLooping = $true
while ($keepLooping) {
    Show-Banner
    $isOnline = Test-ServerOnline
    $launchLabel = if ($isOnline) { "Open SL Multitasker (running)" } else { "Launch SL Multitasker" }
    $launchHint  = if ($isOnline) { "Reattach & open App window" } else { "Open App window + /v1 API (default)" }

    $hubItems = @(
        @{ Label = $launchLabel;               Hint = $launchHint;                              Value = "launch" },
        @{ Label = "Choose model & launch";    Hint = "Pick from aligned GGUF / Ollama list";     Value = "pick" },
        @{ Label = "Status & health";          Hint = "Live server, model, RAM & slot cache";     Value = "status" },
        @{ Label = "Doctor diagnostics";       Hint = "Check Git, Python, GPU, ports & files";    Value = "doctor" },
        @{ Label = "Benchmark GPU vs CPU";     Hint = "Measure prompt & generation t/s";          Value = "bench" },
        @{ Label = "Check for updates";        Hint = "Verify latest build on GitHub";            Value = "update" },
        @{ Label = "Delete a local model";     Hint = "Remove GGUF or Ollama weights safely";     Value = "delete" },
        @{ Label = "Stop background services"; Hint = "Save KV cache & shut down ports";          Value = "stop" }
    )

    $action = Read-InteractiveMenu -Title "SL Multitasker Hub" -Items $hubItems -Footer "Up/Down: Move  |  Enter or 1-8: Run  |  Q / Esc: Quit" -AllowEscape
    if ($null -eq $action) { break }

    switch ($action) {
        "launch" {
            if ($isOnline) {
                Start-UnifiedStudio -Models @() -Selected $null
            } else {
                $cachedModels = Get-DiscoveredModels
                Start-UnifiedStudio -Models $cachedModels -Selected $null
            }
            $keepLooping = $false
        }
        "pick" {
            $cachedModels = Get-DiscoveredModels
            if ($cachedModels.Count -eq 0) {
                Write-StatusLine -Kind WARN -Message "No local models found yet. Launching Web UI so you can download one in Models."
                Start-UnifiedStudio -Models @() -Selected $null
                $keepLooping = $false
            } else {
                $picked = Select-ModelInteractive -Models $cachedModels -Title "Available Models & Agents" -AllowBrowserDefault
                if ($null -ne $picked) {
                    $selModel = if ($picked -eq "__BROWSER__") { $null } else { $picked }
                    Start-UnifiedStudio -Models $cachedModels -Selected $selModel -ForceRestart:$isOnline
                    $keepLooping = $false
                }
            }
        }
        "status" {
            Show-StatusCard
            Wait-KeyReturn
        }
        "doctor" {
            Invoke-Doctor
            Wait-KeyReturn
        }
        "bench" {
            $cachedModels = Get-DiscoveredModels
            $localOnly = @($cachedModels | Where-Object { $_.Type -eq "local" })
            if ($localOnly.Count -eq 0) {
                Write-StatusLine -Kind WARN -Message "No local models found to benchmark."
            } else {
                $target = Select-ModelInteractive -Models $localOnly -Title "Select Model to Benchmark"
                if ($target) { Invoke-BenchFlow -Target $target }
            }
            Wait-KeyReturn
        }
        "update" {
            $didUpd = Sync-LatestBuild -Force
            if ($didUpd) {
                Invoke-SelfReloadAfterUpdate
                Write-StatusLine -Kind INFO -Message "Restarting hub with the updated build..."
                Start-Sleep -Milliseconds 600
                $env:SL_UPDATED_REEXEC = "1"
                try { & (Join-Path $llamaDir "start-llama.ps1") } finally { Remove-Item Env:\SL_UPDATED_REEXEC -ErrorAction SilentlyContinue }
                exit $LASTEXITCODE
            }
            Wait-KeyReturn
        }
        "delete" {
            $cachedModels = Get-DiscoveredModels
            Invoke-DeleteModelFlow -Models $cachedModels
            Wait-KeyReturn
        }
        "stop" {
            $stopped = @(Stop-Studio)
            if ($stopped.Count) {
                Write-StatusLine -Kind OK -Message "Saved active cache (if any) and stopped SL Multitasker (PID $($stopped -join ', ')) on port $port."
            } else {
                Write-StatusLine -Kind INFO -Message "No active server found on port $port."
            }
            Wait-KeyReturn
        }
    }
}
