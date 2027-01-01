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
    [switch]$agent,
    [switch]$delete,
    [switch]$noUpdate,
    [switch]$systemBrowser,
    [switch]$app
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
    DotOn = "*"; DotOff = "o"; Mid = "-"; Dash = "-"; Ok = "v"; Bad = "x"
    Logo  = "="; Bar = "="; More = "..."; UpDown = "Up/Down"
    Spin  = @("|", "/", "-", "\")
}

# C holds the text colours, B the same colours as a background. Filled in once the console is known.
$script:C = @{}
$script:B = @{}
$script:ownsScreen = $false
$script:lastFrameRows = 0
$script:lastStatus = $null
$script:live = $null
$script:probe = $null
$script:menuIndex = 0

# The app's own palette: one colour per tab, on warm neutrals. Rose is only for errors and Stop.
$script:Palette = [ordered]@{
    Coral  = @(255, 148, 113)
    Pink   = @(255, 138, 184)
    Gold   = @(243, 192, 78)
    Lime   = @(200, 222, 94)
    Cyan   = @(103, 211, 234)
    Violet = @(187, 166, 255)
    Mint   = @(120, 219, 160)
    Rose   = @(255, 107, 125)
    Bright = @(255, 255, 255)
    Text   = @(228, 220, 234)
    Dim    = @(156, 144, 168)
    Ink    = @(28, 16, 34)
}

$script:FallbackColor = @{
    Coral  = "Yellow"
    Pink   = "Magenta"
    Gold   = "Yellow"
    Lime   = "Green"
    Cyan   = "Cyan"
    Violet = "Magenta"
    Mint   = "Green"
    Rose   = "Red"
    Bright = "White"
    Text   = "Gray"
    Dim    = "DarkGray"
    Ink    = "Black"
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
    $vtOk = $false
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
            if ([SLConVT]::EnableVT()) { $ansiOk = $true; $vtOk = $true }
        } catch {}
    }

    if ($env:NO_COLOR) { $ansiOk = $false }
    $script:useAnsi = $ansiOk
    $script:useTrueColor = $ansiOk -and ($vtOk -or [bool]$env:WT_SESSION -or [bool]$env:COLORTERM -or $PSVersionTable.PSVersion.Major -ge 7)

    $uniOk = -not $isRedir
    try {
        if ([Console]::OutputEncoding.CodePage -ne 65001) { $uniOk = $false }
    } catch { $uniOk = $false }
    $script:useUnicode = $uniOk

    if ($script:useUnicode) {
        $script:G = @{
            DotOn  = [string][char]0x25CF
            DotOff = [string][char]0x25CB
            Mid    = [string][char]0x00B7
            Dash   = [string][char]0x2014
            Ok     = [string][char]0x2713
            Bad    = [string][char]0x00D7
            Logo   = [string][char]0x2261
            Bar    = [string][char]0x2501
            More   = [string][char]0x2026
            UpDown = [string][char]0x2191 + [string][char]0x2193
            Spin   = @(
                [string][char]0x280B, [string][char]0x2819, [string][char]0x2839,
                [string][char]0x2838, [string][char]0x283C, [string][char]0x2834,
                [string][char]0x2826, [string][char]0x2827, [string][char]0x2807,
                [string][char]0x280F
            )
        }
    }

    $ansi16 = @{ Black = 30; DarkGray = 90; Gray = 37; White = 97; Red = 91; Green = 92; Yellow = 93; Magenta = 95; Cyan = 96 }
    foreach ($tone in $script:Palette.Keys) {
        if (-not $script:useAnsi) {
            $script:C[$tone] = ""
            $script:B[$tone] = ""
        } elseif ($script:useTrueColor) {
            $rgb = $script:Palette[$tone] -join ";"
            $script:C[$tone] = "$($script:ESC)[38;2;${rgb}m"
            $script:B[$tone] = "$($script:ESC)[48;2;${rgb}m"
        } else {
            $n = $ansi16[$script:FallbackColor[$tone]]
            $script:C[$tone] = "$($script:ESC)[${n}m"
            $script:B[$tone] = "$($script:ESC)[$($n + 10)m"
        }
    }
}

function Get-UiWidth {
    param([int]$Preferred = 88)
    $w = $Preferred
    try {
        $win = [Console]::WindowWidth
        if ($win -gt 0) { $w = [Math]::Min($Preferred, $win - 1) }
    } catch {}
    return [Math]::Max(30, $w)
}

function Limit-Text {
    param([string]$Text, [int]$MaxLen)
    if (-not $Text -or $MaxLen -le 0) { return "" }
    if ($Text.Length -le $MaxLen) { return $Text }
    if ($MaxLen -le 3) { return $Text.Substring(0, $MaxLen) }
    return $Text.Substring(0, $MaxLen - $script:G.More.Length) + $script:G.More
}

# Splits text into lines of at most $Width characters. Long words (paths) are cut, nothing is dropped.
function Split-TextLines {
    param([string]$Text, [int]$Width)
    $Width = [Math]::Max(8, $Width)
    $lines = New-Object System.Collections.Generic.List[string]
    $cur = ""
    foreach ($word in ($Text -split ' ')) {
        $w = $word
        if ($cur -and ($cur.Length + 1 + $w.Length) -le $Width) { $cur += " $w"; continue }
        if ($cur) { $lines.Add($cur); $cur = "" }
        while ($w.Length -gt $Width) {
            $lines.Add($w.Substring(0, $Width))
            $w = $w.Substring($Width)
        }
        $cur = $w
    }
    if ($cur -or $lines.Count -eq 0) { $lines.Add($cur) }
    return ,$lines.ToArray()
}

# Tone is the text colour, Fill an optional background colour (both are keys of the theme).
function New-Seg {
    param([string]$Text, [string]$Tone = "Text", [switch]$Bold, [string]$Fill = "")
    return @{ Text = [string]$Text; Tone = $Tone; Bold = [bool]$Bold; Fill = $Fill }
}

function Get-SegsLength {
    param([array]$Segments)
    $n = 0
    foreach ($seg in $Segments) { $n += ([string]$seg.Text).Length }
    return $n
}

function Format-SegsAnsi {
    param([array]$Segments)
    $sb = New-Object System.Text.StringBuilder
    foreach ($seg in $Segments) {
        $t = [string]$seg.Text
        if (-not $t) { continue }
        if ($seg.Fill) { [void]$sb.Append($script:B[$seg.Fill]) }
        if ($seg.Bold) { [void]$sb.Append($script:BOLD) }
        [void]$sb.Append($script:C[$seg.Tone])
        [void]$sb.Append($t)
        [void]$sb.Append($script:RESET)
    }
    return $sb.ToString()
}

function Write-BlankLine {
    if ($script:useAnsi) { [Console]::WriteLine("") }
    else { Write-Host "" }
}

function Write-Segs {
    param([array]$Segments, [switch]$NoNewline)
    if ($script:useAnsi) {
        $line = Format-SegsAnsi -Segments $Segments
        if ($NoNewline) { [Console]::Write($line) }
        else { [Console]::WriteLine($line) }
        return
    }
    foreach ($seg in $Segments) {
        $t = [string]$seg.Text
        if (-not $t) { continue }
        $fc = $script:FallbackColor[$seg.Tone]
        if (-not $fc) { $fc = "Gray" }
        if ($seg.Fill) { Write-Host -NoNewline $t -ForegroundColor $fc -BackgroundColor $script:FallbackColor[$seg.Fill] }
        else { Write-Host -NoNewline $t -ForegroundColor $fc }
    }
    if (-not $NoNewline) { Write-Host "" }
}

function Get-StatusMark {
    param([string]$Kind)
    switch ($Kind) {
        "OK"    { return (New-Seg $script:G.Ok "Mint" -Bold) }
        "WARN"  { return (New-Seg "!" "Gold" -Bold) }
        "ERR"   { return (New-Seg $script:G.Bad "Rose" -Bold) }
        default { return (New-Seg $script:G.Mid "Dim" -Bold) }
    }
}

function Get-StatusLines {
    param([string]$Kind, [string]$Message)
    $out = New-Object System.Collections.Generic.List[object]
    $first = $true
    foreach ($t in (Split-TextLines $Message ((Get-UiWidth) - 5))) {
        if ($first) { $out.Add(@((New-Seg "  "), (Get-StatusMark $Kind), (New-Seg " $t"))) }
        else { $out.Add(@((New-Seg "    $t"))) }
        $first = $false
    }
    return ,$out.ToArray()
}

# -app: the Windows app (desktop\) runs this script without a window and shows these lines on its start screen.
function Write-AppLine {
    param([string]$Kind, [string]$Message)
    if ($app) { [Console]::Out.WriteLine("@@$Kind $Message") }
}

function Write-StatusLine {
    param(
        [ValidateSet("OK", "INFO", "WARN", "ERR")]
        [string]$Kind,
        [string]$Message
    )
    if ($app) { Write-AppLine $Kind $Message; return }
    # The hub redraws the whole window, so it repeats the last message under its menu.
    $script:lastStatus = @{ Kind = $Kind; Message = $Message }
    foreach ($line in (Get-StatusLines $Kind $Message)) { Write-Segs $line }
}

# A coloured tag in the colour of the menu row that opens the screen, then one plain sentence.
function Write-ScreenTitle {
    param([string]$Text, [string]$Tone = "Coral", [string]$Note = "", [string]$NoteTone = "Text")
    Write-BlankLine
    $segs = @((New-Seg "  "), (New-Seg " $Text " "Ink" -Bold -Fill $Tone))
    $room = (Get-UiWidth) - $Text.Length - 6
    if ($Note -and $Note.Length -le $room) {
        Write-Segs ($segs + @((New-Seg "  $Note" $NoteTone)))
    } else {
        Write-Segs $segs
        if ($Note) { foreach ($t in (Split-TextLines $Note ((Get-UiWidth) - 2))) { Write-Segs @((New-Seg "  $t" $NoteTone)) } }
    }
    Write-BlankLine
}

# One "Label  value" row. The value wraps under itself, so long values are never cut off.
function Write-Field {
    param(
        [string]$Label,
        [string]$Value,
        [string]$Tone = "Text",
        [switch]$Bold,
        [string]$Note = "",
        [string]$Kind = "",
        [int]$LabelWidth = 12
    )
    $lead = @(if ($Kind) { (New-Seg "  "); (Get-StatusMark $Kind); (New-Seg " ") } else { New-Seg "  " })
    $indent = (Get-SegsLength $lead) + $LabelWidth
    $room = (Get-UiWidth) - $indent
    $parts = Split-TextLines $Value $room
    for ($i = 0; $i -lt $parts.Count; $i++) {
        $segs = @(if ($i -eq 0) { $lead; (New-Seg $Label.PadRight($LabelWidth) "Dim") } else { New-Seg (" " * $indent) })
        $segs += (New-Seg $parts[$i] $Tone -Bold:$Bold)
        if ($Note -and $i -eq $parts.Count - 1 -and ($parts[$i].Length + 2 + $Note.Length) -le $room) {
            $segs += (New-Seg "  $Note" "Dim")
            $Note = ""
        }
        Write-Segs $segs
    }
    if ($Note) {
        foreach ($t in (Split-TextLines $Note $room)) { Write-Segs @((New-Seg (" " * $indent)), (New-Seg $t "Dim")) }
    }
}

function Write-CommandsField {
    param([string[]]$Flags, [int]$LabelWidth = 12)
    $segs = @((New-Seg "  "), (New-Seg "Commands".PadRight($LabelWidth) "Dim"), (New-Seg "code-llm " "Dim"))
    for ($i = 0; $i -lt $Flags.Count; $i++) {
        if ($i -gt 0) { $segs += (New-Seg "  $($script:G.Mid)  " "Dim") }
        $segs += (New-Seg $Flags[$i] "Text")
    }
    Write-BlankLine
    Write-Segs $segs
}

function Write-SpinnerFrame {
    param([string]$Message, [int]$Tick)
    if (-not $script:canAnimate) { return }
    $frames = $script:G.Spin
    $f = $frames[$Tick % $frames.Count]
    $maxLen = (Get-UiWidth) - 6
    $msg = Limit-Text $Message $maxLen
    if ($script:useAnsi) {
        [Console]::Write("`r$($script:ESC)[2K" + (Format-SegsAnsi @((New-Seg "  "), (New-Seg $f "Coral" -Bold), (New-Seg " $msg"))))
    } else {
        [Console]::Write("`r  $f " + $msg.PadRight($maxLen))
    }
}

function Clear-SpinnerLine {
    if (-not $script:canAnimate) { return }
    if ($script:useAnsi) {
        [Console]::Write("`r$($script:ESC)[2K")
    } else {
        [Console]::Write("`r" + (" " * ((Get-UiWidth) - 1)) + "`r")
    }
}

function Invoke-WithSpinner {
    param(
        [string]$Message,
        [scriptblock]$ScriptBlock,
        [object[]]$ArgumentList = @()
    )
    Write-AppLine "STEP" $Message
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

# ============================================================================
# Full-window drawing: the hub and the pickers redraw in place, so nothing stale stays on screen
# ============================================================================

function Reset-Screen {
    if (-not $script:canAnimate) { return }
    if ($script:useAnsi) {
        # The first clear scrolls what was there into the history; later ones wipe only our own drawing.
        if ($script:ownsScreen) { [Console]::Write("$($script:ESC)[H$($script:ESC)[J") }
        else { [Console]::Write("$($script:ESC)[2J$($script:ESC)[H") }
    } else {
        Clear-Host
    }
    $script:ownsScreen = $true
    $script:lastFrameRows = 0
}

function Write-Frame {
    param([object[]]$Lines)
    if ($script:useAnsi) {
        $e = $script:ESC
        $buf = New-Object System.Text.StringBuilder
        [void]$buf.Append("$e[H")
        for ($i = 0; $i -lt $Lines.Count; $i++) {
            [void]$buf.Append((Format-SegsAnsi $Lines[$i]))
            [void]$buf.Append("$e[K")
            if ($i -lt $Lines.Count - 1) { [void]$buf.Append("`r`n") }
        }
        [void]$buf.Append("$e[J")
        [Console]::Write($buf.ToString())
        return
    }
    try {
        $top = [Console]::WindowTop
        $w = [Console]::WindowWidth - 1
        $rows = [Math]::Max($Lines.Count, $script:lastFrameRows)
        for ($i = 0; $i -lt $rows; $i++) {
            [Console]::SetCursorPosition(0, $top + $i)
            $line = @(if ($i -lt $Lines.Count) { $Lines[$i] })
            $pad = [Math]::Max(0, $w - (Get-SegsLength $line))
            Write-Segs ($line + @((New-Seg (" " * $pad)))) -NoNewline
        }
        $script:lastFrameRows = $Lines.Count
    } catch {}
}

# Checks the ports and the loaded model in the background, so the menu never waits for it.
function Start-LiveProbe {
    if (-not $script:probe) {
        $ps = [powershell]::Create()
        [void]$ps.AddScript({
            param($serverPort, $helperPort, $comfyPort)
            $open = @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object { $_.Port })
            $state = @{ Server = "off"; Model = ""; Helper = ($open -contains $helperPort); Comfy = ($open -contains $comfyPort) }
            if ($open -contains $serverPort) {
                $state.Server = "starting"
                try {
                    $info = Invoke-RestMethod -Uri "http://127.0.0.1:$serverPort/v1/models" -TimeoutSec 3 -ErrorAction Stop
                    $state.Server = "on"
                    $loaded = @($info.data | Where-Object { -not $_.status -or $_.status.value -eq "loaded" })
                    if ($loaded.Count) { $state.Model = [string]$loaded[0].id }
                } catch {}
            }
            $state
        }.ToString())
        [void]$ps.AddArgument($port).AddArgument($helperPort).AddArgument($script:discoveredComfyPort)
        $script:probe = @{ Shell = $ps; Handle = $null; NextAt = [DateTime]::MinValue }
    }
    if (-not $script:probe.Handle -and [DateTime]::UtcNow -ge $script:probe.NextAt) {
        try { $script:probe.Handle = $script:probe.Shell.BeginInvoke() } catch {}
    }
}

# Returns $true when the state on screen changed.
function Update-LiveState {
    if (-not $script:probe -or -not $script:probe.Handle) { Start-LiveProbe; return $false }
    if (-not $script:probe.Handle.IsCompleted) { return $false }
    $new = $null
    try { $new = @($script:probe.Shell.EndInvoke($script:probe.Handle))[0] } catch {}
    $script:probe.Handle = $null
    $script:probe.NextAt = [DateTime]::UtcNow.AddSeconds(2)
    if (-not $new) { return $false }
    $old = $script:live
    $script:live = $new
    return (-not $old -or $old.Server -ne $new.Server -or $old.Model -ne $new.Model -or $old.Comfy -ne $new.Comfy)
}

# An answer that was on its way while an action ran is out of date, so throw it away.
function Reset-LiveState {
    $script:live = $null
    if ($script:probe) {
        try { [void]$script:probe.Shell.BeginStop($null, $null) } catch {}
        $script:probe = $null
    }
}

function Get-HeaderLines {
    param([switch]$ShowState)
    $w = Get-UiWidth
    $lines = New-Object System.Collections.Generic.List[object]
    $lines.Add(@())

    $name = @((New-Seg "  $($script:G.Logo) " "Coral" -Bold), (New-Seg "SL Multitasker" "Bright" -Bold))
    $state = @()
    if ($ShowState) {
        $s = $script:live
        $room = $w - (Get-SegsLength $name) - 6
        if (-not $s) { $state = @((New-Seg "Checking$($script:G.More)" "Dim")) }
        elseif ($s.Server -eq "on") {
            $what = if ($s.Model) { "Running $($script:G.Mid) $($s.Model)" } else { "Running" }
            $state = @((New-Seg "$($script:G.DotOn) " "Mint"), (New-Seg (Limit-Text $what $room) "Mint" -Bold))
        }
        elseif ($s.Server -eq "starting") { $state = @((New-Seg "$($script:G.DotOn) Starting" "Gold" -Bold)) }
        else { $state = @((New-Seg "$($script:G.DotOff) Not running" "Dim")) }
    }
    $gap = [Math]::Max(2, $w - (Get-SegsLength $name) - (Get-SegsLength $state))
    if ($state.Count) { $name += @((New-Seg (" " * $gap))) + $state }
    $lines.Add($name)

    $facts = New-Object System.Collections.Generic.List[string]
    $facts.Add((Get-BackendLabel))
    $ramGB = Get-TotalRamGB
    if ($ramGB -gt 0) { $facts.Add("$ramGB GB RAM") }
    if ($ShowState -and $script:live -and $script:live.Comfy) { $facts.Add("ComfyUI running") }
    elseif ($script:discoveredComfyDir) { $facts.Add("ComfyUI found") }
    elseif ($script:comfyChecked) { $facts.Add("no ComfyUI") }
    $facts.Add("build $(Get-BuildShortSha)")
    $lines.Add(@((New-Seg "  $(Limit-Text ($facts -join "  $($script:G.Mid)  ") ($w - 2))" "Dim")))

    # The seven tab colours of the app, in sidebar order.
    $tabs = @("Coral", "Pink", "Gold", "Lime", "Cyan", "Violet", "Mint")
    $bar = @((New-Seg "  "))
    $left = $w - 2
    for ($i = 0; $i -lt $tabs.Count; $i++) {
        $n = [int][Math]::Floor($left / ($tabs.Count - $i))
        $bar += (New-Seg ($script:G.Bar * $n) $tabs[$i])
        $left -= $n
    }
    $lines.Add($bar)
    return ,$lines.ToArray()
}

function Show-Banner {
    foreach ($line in (Get-HeaderLines)) { Write-Segs $line }
}

function Get-MenuRowSegs {
    param([hashtable]$Item, [int]$Index, [bool]$IsSel, [int]$Width, [hashtable]$Cols, [string]$Tone, [switch]$TableMode)
    if ($Item.Tone) { $Tone = $Item.Tone }
    $fill = if ($IsSel) { $Tone } else { "" }
    $keyTxt = if ($Index -lt 9) { [string]($Index + 1) } else { " " }
    $keyTone = if ($IsSel) { "Ink" } else { $Tone }
    $lblTone = if ($IsSel) { "Ink" } elseif ($Item.Quiet) { "Dim" } else { "Text" }
    $dimTone = if ($IsSel) { "Ink" } else { "Dim" }

    $segs = @((New-Seg "  "), (New-Seg " $keyTxt  " $keyTone -Bold -Fill $fill))
    $room = $Width - 6

    if ($TableMode) {
        $size = ([string]$Item.Size).PadLeft($Cols.Size) + " "
        $badge = ([string]$Item.Badge).PadRight($Cols.Badge)
        $nameRoom = $room - $size.Length - $badge.Length - 2
        $tags = if ($Item.Tags -and $Item.Tags.Count -gt 0) { "  " + ($Item.Tags -join ", ") } else { "" }
        if ($tags -and ($nameRoom - $tags.Length) -lt [Math]::Min(24, ([string]$Item.Label).Length)) { $tags = "" }
        $name = Limit-Text ([string]$Item.Label) ($nameRoom - $tags.Length)
        $pad = " " * [Math]::Max(0, $nameRoom - $name.Length - $tags.Length)
        $segs += (New-Seg $name $lblTone -Bold:$IsSel -Fill $fill)
        $segs += (New-Seg "$tags$pad  " $dimTone -Fill $fill)
        $segs += (New-Seg $badge $dimTone -Fill $fill)
        $segs += (New-Seg $size $lblTone -Fill $fill)
        return $segs
    }

    $label = (Limit-Text ([string]$Item.Label) ([Math]::Min($Cols.Label, $room))).PadRight([Math]::Min($Cols.Label, $room))
    $segs += (New-Seg $label $lblTone -Bold:$IsSel -Fill $fill)
    $room -= $label.Length
    $flag = ""
    if ($Cols.Flag -gt 0) { $flag = ([string]$Item.Flag).PadLeft($Cols.Flag) + " " }
    $hintRoom = $room - $flag.Length
    if ($hintRoom -lt $Cols.Hint) { $flag = ""; $hintRoom = $room }
    $hint = if ($hintRoom -ge 12) { Limit-Text ([string]$Item.Hint) ($hintRoom - 1) } else { "" }
    $segs += (New-Seg ($hint.PadRight([Math]::Max(0, $hintRoom)) + $flag) $dimTone -Fill $fill)
    return $segs
}

function Read-InteractiveMenu {
    param(
        [string]$Title = "",
        [array]$Items,
        [string]$Subtitle = "",
        [string]$Tone = "Coral",
        [string]$EnterWord = "choose",
        [string]$EscapeWord = "back",
        [int]$DefaultIndex = 0,
        [scriptblock]$LiveItems = $null,
        [hashtable]$Notice = $null,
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

    $sel = [Math]::Max(0, [Math]::Min($DefaultIndex, $Items.Count - 1))
    $offset = 0
    $page = $Items.Count
    $result = $null
    $interrupted = $false
    $winW = 0
    $winH = 0
    $dirty = $true
    $prevVis = $true
    $prevCtrlC = $false

    Reset-Screen
    try {
        try { $prevVis = [Console]::CursorVisible } catch {}
        try { [Console]::CursorVisible = $false } catch {}
        # Ctrl+C arrives as a key here, so the cursor and the window are always put back.
        try { $prevCtrlC = [Console]::TreatControlCAsInput; [Console]::TreatControlCAsInput = $true } catch {}

        while ($true) {
            if ($LiveItems) {
                if (Update-LiveState) { $Items = @(& $LiveItems $script:live); $dirty = $true }
            }
            if ([Console]::WindowWidth -ne $winW -or [Console]::WindowHeight -ne $winH) {
                $winW = [Console]::WindowWidth
                $winH = [Console]::WindowHeight
                $dirty = $true
            }

            if ($dirty) {
                $dirty = $false
                $w = Get-UiWidth
                $cols = @{ Label = 0; Hint = 0; Flag = 0; Badge = 0; Size = 0 }
                foreach ($it in $Items) {
                    foreach ($c in @("Label", "Hint", "Flag", "Badge", "Size")) {
                        $len = ([string]$it[$c]).Length
                        if ($len -gt $cols[$c]) { $cols[$c] = $len }
                    }
                }
                $cols.Label += 3
                $cols.Hint += 2
                $cols.Badge += 2

                $head = New-Object System.Collections.Generic.List[object]
                foreach ($l in (Get-HeaderLines -ShowState:([bool]$LiveItems))) { $head.Add($l) }
                $head.Add(@())
                $short = New-Object System.Collections.Generic.List[object]
                if ($Title) {
                    $t = @((New-Seg "  "), (New-Seg " $Title " "Ink" -Bold -Fill $Tone))
                    if ($Subtitle) { $t += (New-Seg ("  " + (Limit-Text $Subtitle ($w - $Title.Length - 6)))) }
                    $head.Add($t)
                    $short.Add($t)
                    $head.Add(@())
                }
                $foot = New-Object System.Collections.Generic.List[object]
                if ($Notice) {
                    $foot.Add(@())
                    foreach ($l in (Get-StatusLines $Notice.Kind $Notice.Message)) { $foot.Add($l) }
                }
                $foot.Add(@())
                $maxKey = [Math]::Min(9, $Items.Count)
                $keys = @((New-Seg "  "), (New-Seg $script:G.UpDown "Text"), (New-Seg " move    " "Dim"), (New-Seg "Enter" "Text"), (New-Seg " $EnterWord    " "Dim"))
                if ($w -ge 56) { $keys += @((New-Seg "1-$maxKey" "Text"), (New-Seg " shortcut    " "Dim")) }
                if ($AllowEscape) { $keys += @((New-Seg "Esc" "Text"), (New-Seg " $EscapeWord" "Dim")) }
                $foot.Add($keys)

                # Short windows keep only the title of the header, then the list scrolls.
                $room = $winH - $head.Count - $foot.Count
                if ($room -lt [Math]::Min(6, $Items.Count)) { $head = $short; $room = $winH - $head.Count - $foot.Count }
                $gaps = @($Items | Where-Object { $_.Gap }).Count
                $showGaps = ($room -ge $Items.Count + $gaps)
                $page = $Items.Count
                if ($page -gt $room) { $page = [Math]::Max(1, $room - 1) }
                if ($sel -lt $offset) { $offset = $sel }
                if ($sel -ge $offset + $page) { $offset = $sel - $page + 1 }
                $offset = [Math]::Max(0, [Math]::Min($offset, $Items.Count - $page))

                $lines = New-Object System.Collections.Generic.List[object]
                foreach ($l in $head) { $lines.Add($l) }
                for ($i = $offset; $i -lt $offset + $page; $i++) {
                    if ($showGaps -and $Items[$i].Gap) { $lines.Add(@()) }
                    $lines.Add(@(Get-MenuRowSegs -Item $Items[$i] -Index $i -IsSel ($i -eq $sel) -Width $w -Cols $cols -Tone $Tone -TableMode:$TableMode))
                }
                if ($page -lt $Items.Count) {
                    $lines.Add(@((New-Seg "      $($offset + 1) to $($offset + $page) of $($Items.Count)" "Dim")))
                }
                foreach ($l in $foot) { $lines.Add($l) }
                Write-Frame $lines.ToArray()
            }

            if (-not [Console]::KeyAvailable) { Start-Sleep -Milliseconds 25; continue }
            $key = [Console]::ReadKey($true)
            $ch = [string]$key.KeyChar
            $isCtrl = [bool]($key.Modifiers -band [ConsoleModifiers]::Control)
            if ($isCtrl -and $key.Key -eq [ConsoleKey]::C) { $interrupted = $true; break }
            $dirty = $true
            if ($key.Key -eq [ConsoleKey]::UpArrow -or $ch -eq 'k') { $sel = ($sel - 1 + $Items.Count) % $Items.Count }
            elseif ($key.Key -eq [ConsoleKey]::DownArrow -or $ch -eq 'j') { $sel = ($sel + 1) % $Items.Count }
            elseif ($key.Key -eq [ConsoleKey]::PageUp) { $sel = [Math]::Max(0, $sel - $page) }
            elseif ($key.Key -eq [ConsoleKey]::PageDown) { $sel = [Math]::Min($Items.Count - 1, $sel + $page) }
            elseif ($key.Key -eq [ConsoleKey]::Home) { $sel = 0 }
            elseif ($key.Key -eq [ConsoleKey]::End) { $sel = $Items.Count - 1 }
            elseif ($key.Key -eq [ConsoleKey]::Enter) { $result = $Items[$sel].Value; break }
            elseif ($AllowEscape -and ($key.Key -eq [ConsoleKey]::Escape -or $ch -eq 'q')) { break }
            elseif ($ch -match '^[1-9]$' -and [int]$ch -le $Items.Count) {
                $sel = [int]$ch - 1
                $result = $Items[$sel].Value
                break
            }
            else { $dirty = $false }
        }
    } finally {
        try { [Console]::TreatControlCAsInput = $prevCtrlC } catch {}
        try { [Console]::CursorVisible = $prevVis } catch {}
        Reset-Screen
    }
    if ($interrupted) { exit 130 }
    $script:menuIndex = $sel
    return $result
}

function Wait-KeyReturn {
    $isRedir = $false
    try { $isRedir = [Console]::IsInputRedirected } catch { $isRedir = $true }
    if ($isRedir) { return }
    Write-BlankLine
    Write-Segs @((New-Seg "  Any key" "Text"), (New-Seg " back to the menu" "Dim")) -NoNewline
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
    $caps = @{ noWarmup = $false; flashAttn = $false; slotSave = $false; specType = $false; ngramMod = $false; ngramSimple = $false; mtp = $false; threadsBatch = $false; jinja = $false; turboQuant = $false; kvCacheTypes = @("f16", "q8_0", "q4_0"); specNames = @() }
    try {
        $helpText = (& $ExePath --help 2>&1 | Out-String)
        $caps.noWarmup     = $helpText -match '--no-warmup'
        $caps.flashAttn    = $helpText -match '--flash-attn|-fa\b'
        $caps.slotSave     = $helpText -match '--slot-save-path'
        $caps.specType     = $helpText -match '--spec-type'
        $caps.ngramMod     = $helpText -match 'ngram-mod'
        $caps.ngramSimple  = $helpText -match 'ngram-simple'
        $caps.mtp          = $helpText -match 'draft-mtp'
        $caps.specNames    = @([regex]::Matches($helpText, '\b(draft|ngram)-[a-z0-9-]+') | ForEach-Object { $_.Value }) + 'none'
        $caps.threadsBatch = $helpText -match '--threads-batch|-tb\b'
        $caps.jinja        = $helpText -match '--jinja\b'
        $caps.turboQuant   = $helpText -match 'turbo\d*|turboquant'
        $kvTypes = New-Object System.Collections.Generic.List[string]
        foreach ($kt in @("f16", "f8_e4m3", "q8_0", "q4_0", "turbo4", "turbo3")) {
            if ($kt -in @("f16", "q8_0", "q4_0") -or ($helpText -match [regex]::Escape($kt))) {
                $kvTypes.Add($kt)
            }
        }
        $caps.kvCacheTypes = $kvTypes.ToArray()
    } catch {}
    return $caps
}

# Models with an MTP head can guess their own next words, which makes them write faster. Others fail to load with it.
function Test-MtpModel {
    param([string]$Path)
    try {
        $fs = [System.IO.File]::Open($Path, "Open", "Read", "ReadWrite")
        try {
            $buf = New-Object byte[] 65536
            $n = $fs.Read($buf, 0, $buf.Length)
        } finally { $fs.Dispose() }
        # GGUF: the key, its type (4 = uint32), then the number of MTP layers
        $head = [System.Text.Encoding]::GetEncoding(28591).GetString($buf, 0, $n)
        return $head -cmatch '\.nextn_predict_layers\x04\x00\x00\x00[^\x00]'
    } catch { return $false }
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

function Invoke-StopFlow {
    $stopped = @(Stop-Studio)
    if ($stopped.Count) { Write-StatusLine -Kind OK -Message "Stopped SL Multitasker. The chat cache was saved if there was one." }
    else { Write-StatusLine -Kind INFO -Message "SL Multitasker was not running." }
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

# The installed Windows app, if there is one. Its installer registers it for this Windows user.
function Find-DesktopApp {
    $entry = Get-ItemProperty -Path "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\SL Multitasker" -ErrorAction SilentlyContinue
    if (-not $entry.InstallLocation) { return "" }
    $exe = Join-Path $entry.InstallLocation.Trim('"') "sl-multitasker.exe"
    if (Test-Path $exe) { return $exe }
    return ""
}

function Open-StudioAppWindow {
    param([string]$Url)
    if ($systemBrowser) {
        Start-Process $Url
        Write-StatusLine -Kind INFO -Message "Opened in your default browser."
        return
    }
    # One window for both ways to start, so there is only one set of chats and settings.
    $desktopApp = Find-DesktopApp
    if ($desktopApp) {
        try {
            Start-Process -FilePath $desktopApp -ErrorAction Stop
            Write-StatusLine -Kind OK -Message "Opened in the SL Multitasker app."
            return
        } catch {}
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
            Write-StatusLine -Kind OK -Message "Opened in its own $($browser.Name) window."
            return
        } catch {}
    }
    Start-Process $Url
    Write-StatusLine -Kind WARN -Message "Edge, Chrome and Brave were not found, so it opened in your default browser."
}

# ============================================================================
# Status, Ready & Doctor screens
# ============================================================================

function Get-LoadedModelName {
    try {
        $info = Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2
        $active = @($info.data | Where-Object { -not $_.status -or $_.status.value -eq "loaded" })
        if ($active.Count) { return [string]$active[0].id }
        return ""
    } catch { return $null }
}

function Write-ComfyField {
    if (Test-ComfyOnline) { Write-Field "ComfyUI" "Running on port $($script:discoveredComfyPort)" "Mint" }
    elseif ($script:discoveredComfyDir) { Write-Field "ComfyUI" "Found, not running" -Note "start it from the Images tab" }
    else { Write-Field "ComfyUI" "Not found" "Dim" -Note "only the Images tab needs it" }
}

function Show-StatusCard {
    param([switch]$InHub)
    $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    $helperUp = [bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)
    if (-not $script:discoveredComfyDir) { Find-ComfyUI | Out-Null }

    if (-not $InHub) { Show-Banner }
    if (-not $conns) {
        Write-ScreenTitle "Status" "Mint" "Not running. Port $port is free." "Text"
        Write-Field "Helper" ($(if ($helperUp) { "Running on port $helperPort" } else { "Not running" })) ($(if ($helperUp) { "Mint" } else { "Text" }))
        Write-ComfyField
        if (-not $InHub) { Write-CommandsField @("-chat to start the app") }
        return
    }

    $pidVal = ($conns | Select-Object -First 1).OwningProcess
    $proc = Get-Process -Id $pidVal -ErrorAction SilentlyContinue
    $ramGB = [math]::Round(((@($proc) + @(Get-Process llama-server -ErrorAction SilentlyContinue)) | Sort-Object Id -Unique | Measure-Object WorkingSet64 -Sum).Sum / 1GB, 2)
    $st = Read-DaemonState
    $mName = Get-LoadedModelName
    $slots = ""
    try {
        $sc = Invoke-RestMethod -Uri "http://127.0.0.1:$helperPort/slot-cache" -TimeoutSec 2
        $noun = if ($sc.count -eq 1) { "chat" } else { "chats" }
        $slots = "$($sc.count) saved $noun, $([math]::Round($sc.totalBytes / 1MB, 1)) MB of $([math]::Round($sc.capBytes / 1GB, 1)) GB"
    } catch {}

    if ($null -eq $mName) { Write-ScreenTitle "Status" "Mint" "Starting. The server is not answering yet." "Gold" }
    else { Write-ScreenTitle "Status" "Mint" "$($script:G.DotOn) Running" "Mint" }
    Write-Field "App" "http://localhost:$port" "Bright" -Bold
    Write-Field "API" "http://localhost:$port/v1" "Bright" -Bold
    if ($null -eq $mName) { Write-Field "Model" "Unknown until the server answers" "Dim" }
    elseif ($mName) { Write-Field "Model" $mName "Bright" -Bold }
    else { Write-Field "Model" "None loaded" -Note "pick one in the app" }
    Write-Field "Memory" "$ramGB GB of RAM"
    if ($slots) { Write-Field "Chat cache" $slots }
    if ($st -and $st.backend) { Write-Field "Engine" "$($st.backend)" }
    if ($st -and $st.flags) { Write-FlagsField $st.flags }
    if ($helperUp) { Write-Field "Helper" "Running on port $helperPort" "Mint" }
    else { Write-Field "Helper" "Not running" "Gold" -Note "code-llm -restart brings it back" }
    Write-ComfyField
    if ($st -and $st.startedAt) { Write-Field "Started" "$($st.startedAt)" -Note "$($proc.ProcessName), PID $pidVal" }
    else { Write-Field "Process" "$($proc.ProcessName), PID $pidVal" }
    if (-not $InHub) { Write-CommandsField @("-doctor", "-restart", "-bench", "-stop") }
}

# Keeps each flag and its value ("-tb 15") on one line when the list wraps.
function Write-FlagsField {
    param([string]$FlagsText)
    $nb = [string][char]0x00A0
    $joined = (($FlagsText -split ',\s*') | ForEach-Object { $_ -replace ' ', $nb }) -join ", "
    $label = "Flags"
    foreach ($line in (Split-TextLines $joined ((Get-UiWidth) - 14))) {
        Write-Field $label ($line -replace $nb, ' ')
        $label = ""
    }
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
    Write-ScreenTitle "Ready" "Mint" "Runs in the background. You can close this window."
    Write-Field "App" "http://localhost:$port" "Bright" -Bold
    Write-Field "API" "http://localhost:$port/v1" "Bright" -Bold -Note "for Zed, Cursor and similar tools"
    if ($ModelLabel) { Write-Field "Model" $ModelLabel "Bright" -Bold -Note ($(if ($LoadSecs -gt 0) { "loaded in $LoadSecs seconds" } else { "" })) }
    else { Write-Field "Model" "Choose one in the app" }
    if ($BackendLabel) { Write-Field "Engine" ($(if ($ContextSize) { "$BackendLabel, $ContextSize tokens of context" } else { $BackendLabel })) }
    if ($FlagsText) { Write-FlagsField $FlagsText }
    if ($HelperOnline) { Write-Field "Helper" "Running on port $helperPort" "Mint" }
    else { Write-Field "Helper" "Not running" "Gold" -Note "downloads, fit tags and PC usage are off" }
    Write-ComfyField
    Write-CommandsField @("-status", "-doctor", "-restart", "-stop")
    Write-BlankLine
    if ($LoadSecs -ge 20) {
        Write-StatusLine -Kind WARN -Message "That model took $LoadSecs seconds to load. Adding $llamaDir\models to the Windows Security exclusions skips the antivirus scan."
    }
}

function Invoke-Doctor {
    param([switch]$InHub)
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
        $tips.Add("Tip: models load faster when $llamaDir\models is in the Windows Security exclusions.")
    }

    $bad = @($checks | Where-Object { $_.Level -eq "ERR" -or $_.Level -eq "WARN" }).Count
    $note = if ($bad -eq 0) { "Everything works." } elseif ($bad -eq 1) { "1 thing needs a look." } else { "$bad things need a look." }
    if (-not $InHub) { Show-Banner }
    Write-ScreenTitle "Doctor" "Cyan" $note ($(if ($bad) { "Gold" } else { "Mint" }))
    foreach ($c in $checks) {
        $tone = switch ($c.Level) { "WARN" { "Gold" } "ERR" { "Rose" } default { "Text" } }
        Write-Field $c.Name $c.Detail $tone -Kind $c.Level -LabelWidth 14
    }
    if ($tips.Count -gt 0) {
        Write-BlankLine
        foreach ($tip in ($tips | Select-Object -Unique)) {
            foreach ($t in (Split-TextLines $tip ((Get-UiWidth) - 2))) { Write-Segs @((New-Seg "  $t" "Dim")) }
        }
    }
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
        Write-StatusLine -Kind WARN -Message "Could not reach GitHub to check for updates$curNote."
        return $false
    }
    $shortSha = $remoteSha.Substring(0, [Math]::Min(7, $remoteSha.Length))
    if ($localSha -and ($localSha -eq $remoteSha)) {
        Write-StatusLine -Kind OK -Message "You have the latest build ($shortSha)."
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
                Invoke-WebRequest -Uri $zipUrlArg -Headers @{ "User-Agent" = "SL-Multitasker"; "Cache-Control" = "no-cache" } -OutFile $zip -UseBasicParsing -TimeoutSec 20 -ErrorAction Stop
                # Not Expand-Archive: started from PowerShell 7, Windows PowerShell can load the wrong version of it.
                if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction Stop }
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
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
            # Get-FileHash is missing when Windows PowerShell is started from PowerShell 7, so compare the bytes.
            foreach ($rel in @("start-llama.ps1", "studio.py", "webui\index.html")) {
                $from = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes((Join-Path $srcDir $rel)))
                $to = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes((Join-Path $targetDir $rel)))
                if ($from -cne $to) { return "FAILED:" }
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
        Write-StatusLine -Kind OK -Message "You have the latest build ($sShort)."
        return $false
    }
    if ($dlStr -like "UPDATED:*") {
        $aShort = ($dlStr -replace '^UPDATED:', '')
        if ($aShort.Length -ge 7) { $aShort = $aShort.Substring(0, 7) }
        Write-StatusLine -Kind OK -Message "Updated SL Multitasker to build $aShort. Your models and settings are untouched."
        return $true
    }
    Write-StatusLine -Kind WARN -Message "Could not download the new build, so this one stays."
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
        # No try/finally here: inside a try, any small error in the new run would end it.
        & (Join-Path $llamaDir "start-llama.ps1") @reexecArgs
        Remove-Item Env:\SL_UPDATED_REEXEC -ErrorAction SilentlyContinue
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
        [string]$Title = "Start with a model",
        [string]$Tone = "Violet",
        [switch]$AllowBrowserDefault,
        [switch]$ForDelete
    )
    $items = New-Object System.Collections.Generic.List[object]
    if ($AllowBrowserDefault) {
        $items.Add(@{
            Label     = "Choose in the app"
            Badge     = ""
            Size      = ""
            Tags      = @()
            Value     = "__BROWSER__"
        })
    }
    foreach ($m in $Models) {
        $sz = if ($m.Type -eq "agent") { "cloud" } else { "{0:0.00} GB" -f [double]$m.SizeGB }
        $items.Add(@{
            Label     = $m.Label
            Badge     = $m.Source
            Size      = $sz
            Tags      = $m.Tags
            Value     = $m
        })
    }
    $sub = if ($ForDelete) { "Pick the one to delete. It asks before deleting." } else { "" }
    $word = if ($ForDelete) { "delete" } else { "choose" }
    $picked = Read-InteractiveMenu -Title $Title -Subtitle $sub -Tone $Tone -Items $items.ToArray() -EnterWord $word -AllowEscape -TableMode
    if ($null -ne $picked -and $script:ownsScreen) { Show-Banner }
    return $picked
}

function Invoke-DeleteModelFlow {
    param([array]$Models)
    $deletable = @($Models | Where-Object { $_.Type -eq "local" })
    if ($deletable.Count -eq 0) {
        Write-StatusLine -Kind WARN -Message "No models on this PC to delete."
        return
    }
    $target = Select-ModelInteractive -Models $deletable -Title "Delete a model" -Tone "Pink" -ForDelete
    if (-not $target) {
        Write-StatusLine -Kind INFO -Message "Nothing was deleted."
        return
    }
    Write-Host ""
    $confirm = Read-Host "  Delete $($target.Label) ($($target.SizeGB) GB) for good? (y/N)"
    if ($confirm -notmatch '^[yY]') {
        Write-StatusLine -Kind INFO -Message "Nothing was deleted."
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
    if (Test-Path $target.Path) {
        Write-StatusLine -Kind ERR -Message "Could not delete $($target.Label). It may be loaded: stop the app and try again."
        return
    }
    Write-StatusLine -Kind OK -Message "Deleted $($target.Label), $($target.SizeGB) GB freed."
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
    Write-StatusLine -Kind INFO -Message "Testing $($Target.Label). Close other heavy apps first. In the tables, pp is reading the prompt and tg is writing the answer."
    Write-Segs @((New-Seg "`n  GPU (what the app uses)" "Mint" -Bold))
    & $benchExe -m $Target.Path -fitt 256 -ctk q8_0 -ctv q8_0 -p 512 -n 64 -r 3
    Write-Segs @((New-Seg "`n  CPU only" "Cyan" -Bold))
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
        Show-LaunchSummary -ModelLabel (Get-LoadedModelName) -BackendLabel ($(if ($st -and $st.backend) { $st.backend } else { Get-BackendLabel })) -ContextSize "" -FlagsText ($(if ($st -and $st.flags) { $st.flags } else { "" })) -HelperOnline ([bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue))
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
    $cleanName = ""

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
        if ($caps.jinja)        { $serverArgs += "--jinja"; $activeFlags += "--jinja" }
        if ($caps.slotSave)     { $serverArgs += "--slot-save-path", "`"$slotCacheDir`""; $activeFlags += "slot-cache" }
        if ($caps.specType) {
            $specKind = if ($caps.ngramMod) { "ngram-mod" } elseif ($caps.ngramSimple) { "ngram-simple" } else { $null }
            if ($specKind) { $activeFlags += $specKind }
        }
        $cfgKvType = "auto"
        $studioCfgPath = Join-Path $llamaDir "studio-config.json"
        if (Test-Path $studioCfgPath) {
            try {
                $studioCfg = Get-Content $studioCfgPath -Raw | ConvertFrom-Json
                if ($studioCfg.llmKvCache) { $cfgKvType = [string]$studioCfg.llmKvCache }
            } catch {}
        }
        $gpuDll = Get-ChildItem $llamaDir -Filter "ggml-*.dll" | Where-Object { $_.Name -match "cuda|vulkan|sycl|hip|rocm|opencl" } | Select-Object -First 1
        if ($gpuDll) {
            $backendName = ($gpuDll.BaseName -replace '^ggml-', '').ToUpper()
            $kvType = if ($cfgKvType -ne "auto" -and ($caps.kvCacheTypes -contains $cfgKvType)) { $cfgKvType } else { "q8_0" }
            $serverArgs += "--fit-target", "256", "-np", "1", "-ctk", $kvType, "-ctv", $kvType
            $activeFlags += "kv:$kvType"
        } else {
            $backendName = "CPU"
            $kvType = if ($cfgKvType -ne "auto" -and ($caps.kvCacheTypes -contains $cfgKvType)) { $cfgKvType } else { $null }
            $serverArgs += "-ngl", "0"
            if ($kvType) { $serverArgs += "-ctk", $kvType, "-ctv", $kvType; $activeFlags += "kv:$kvType" }
        }

        # Unified router mode: serves both the Web UI and OpenAI-compatible /v1 API simultaneously.
        $savedCtx = @{}
        $savedSpec = @{}  # what the speed test in the Models tab chose (speedup.py)
        if (Test-Path $iniPath) {
            $curSec = ""
            foreach ($line in Get-Content $iniPath) {
                if ($line -match '^\[(.+)\]$') { $curSec = $Matches[1] }
                elseif ($curSec -and $curSec -ne "*" -and $line -match '^\s*ctx-size\s*=\s*(\d+)\s*$') { $savedCtx[$curSec] = $Matches[1] }
                elseif ($curSec -and $curSec -ne "*" -and $line -match '^\s*(spec-type|spec-draft-n-max|spec-draft-model)\s*=\s*(.+?)\s*$') {
                    if (-not $savedSpec[$curSec]) { $savedSpec[$curSec] = @{} }
                    $savedSpec[$curSec][$Matches[1]] = $Matches[2]
                }
            }
        }
        # In the file, not on the command line, which would win over a model's own setting.
        $ini = "version = 1`n`n[*]`nctx-size = $ctxSize`n"
        if ($specKind) { $ini += "spec-type = $specKind`n" }
        if ($caps.mtp) { $ini += "spec-draft-n-max = 2`n" }  # studio.py also reads this line as "the engine can do MTP"
        $mtpSpec = (@("draft-mtp", $specKind) | Where-Object { $_ }) -join ","
        $used = @{}
        foreach ($m in @($Models | Where-Object { $_.Type -eq "local" })) {
            $id = ($m.Name -replace '^\[GGUF\]\s*', '') -replace '[^A-Za-z0-9._ -]', '-'
            while ($used[$id]) { $id += "-2" }
            $used[$id] = $true
            if ($Selected -and $m.Path -eq $Selected.Path) { $cleanName = $id }
            $ini += "`n[$id]`nmodel = $($m.Path)`n"
            if ($savedCtx.ContainsKey($id)) { $ini += "ctx-size = $($savedCtx[$id])`n" }
            # A model doesn't load with a kind the engine doesn't know, or with an add-on that is gone.
            $spec = $savedSpec[$id]
            $usable = $spec -and $spec["spec-type"] -and -not @($spec["spec-type"] -split "," | Where-Object { $caps.specNames -notcontains $_ }).Count
            if ($usable -and $spec["spec-draft-model"]) { $usable = Test-Path -LiteralPath $spec["spec-draft-model"] }
            if ($usable) { foreach ($k in $spec.Keys) { $ini += "$k = $($spec[$k])`n" } }
            elseif ($caps.mtp -and (Test-MtpModel $m.Path)) { $ini += "spec-type = $mtpSpec`n" }
        }
        [System.IO.File]::WriteAllText($iniPath, $ini, (New-Object System.Text.UTF8Encoding $false))
        $serverArgs += "--models-preset", "`"$iniPath`"", "--models-max", "1", "--cors-origins", "localhost"
        $llamaPid = Start-DetachedProcess -FilePath $serverExe -Arguments ($serverArgs -join " ") -WorkingDirectory $llamaDir -ShowWindow:$verbose
    }

    $online = $false
    Write-AppLine "STEP" "Starting the background services..."
    for ($i = 0; $i -lt 45; $i++) {
        Write-SpinnerFrame -Message "Starting SL Multitasker on port $port..." -Tick $i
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
            Write-StatusLine -Kind WARN -Message "Could not preload [$cleanName] automatically. You can pick it in the app."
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

# Opens the coding agent Pi in the current folder, on the loaded model.
function Start-CodingAgent {
    if (-not (Get-Command pi -ErrorAction SilentlyContinue)) {
        Write-StatusLine -Kind INFO -Message "This uses Pi, a free coding agent from pi.dev. It can read and change files and run commands in this folder."
        if ((Read-Host "  Install Pi now? (y/N)") -notmatch '^[yY]') { return }
        powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://pi.dev/install.ps1 | iex"
        $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
        if (-not (Get-Command pi -ErrorAction SilentlyContinue)) {
            Write-StatusLine -Kind WARN -Message "Pi isn't ready yet. Open a new terminal in this folder and run: code-llm -agent"
            return
        }
    }
    if (-not (Test-ServerOnline)) { Start-UnifiedStudio -Models (Get-DiscoveredModels) -NoBrowser }

    $api = "http://127.0.0.1:$port"
    $list = @((Invoke-RestMethod -Uri "$api/v1/models" -TimeoutSec 5).data)
    $model = $list | Where-Object { $_.status.value -eq "loaded" } | Select-Object -First 1
    if (-not $model) {
        $model = Read-InteractiveMenu -Title "Model for the agent" -Tone "Violet" -AllowEscape -Items @($list | ForEach-Object { @{ Label = $_.id; Value = $_ } })
    }
    if (-not $model) {
        Write-StatusLine -Kind WARN -Message "No model chosen. You can download one in the Models tab."
        return
    }

    # Pi shortens the chat once less than 16k is free and keeps the last 20k, so it needs more than 36k.
    $need = 49152
    $at = [array]::IndexOf(@($model.status.args), "--ctx-size")
    if ($at -ge 0 -and [int]$model.status.args[$at + 1] -lt $need) {
        $json = @{ model = $model.id; ctx = $need } | ConvertTo-Json
        $saved = Invoke-RestMethod -Uri "http://127.0.0.1:$helperPort/context" -Method Post -ContentType "application/json" -Headers @{ Origin = "http://localhost:$port" } -Body $json -TimeoutSec 10
        if (-not $saved) {
            Write-StatusLine -Kind ERR -Message "Could not give $($model.id) more context. Run code-llm -restart and try again."
            return
        }
        Invoke-RestMethod -Uri "$api/models/unload" -Method Post -ContentType "application/json" -Body (@{ model = $model.id } | ConvertTo-Json) -TimeoutSec 30 | Out-Null
        for ($i = 0; $i -lt 60 -and (Get-LoadedModelName); $i++) { Start-Sleep -Milliseconds 250 }
        Invoke-RestMethod -Uri "$api/models?reload=1" -TimeoutSec 30 | Out-Null
        Write-StatusLine -Kind INFO -Message "$($model.id) now has 48k context, which the agent needs. You can change it in Chat."
    }

    $piArgs = @("-e", (Join-Path $llamaDir "pi-agent.js"), "--model", "sl-multitasker/$($model.id)")
    # Pi's normal shell is Git Bash
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { $piArgs += "--tools", "read,powershell,edit,write" }
    & pi @piArgs
}

# ============================================================================
# Entry Point & Routing
# ============================================================================

Initialize-ConsoleTheme

# --- Direct Utility Flags (no auto-update needed for quick local queries) ---
if ($stop) {
    Invoke-StopFlow
    exit
}

if ($status) {
    Show-StatusCard
    exit
}

if ($doctor) {
    Invoke-Doctor
    exit
}

if ($agent) {
    Start-CodingAgent
    exit
}

# With no action flag the hub takes the whole window, starting with the update check.
$hubMode = -not ($app -or $chat -or $code -or $restart -or $moe -or $bench -or $delete -or $update)
if ($hubMode) {
    Reset-Screen
    Show-Banner
    Write-BlankLine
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
            Write-StatusLine -Kind ERR -Message "No models on this PC to test."
            exit 1
        }
        $target = Select-ModelInteractive -Models $localOnly -Title "Speed test" -Tone "Gold"
    }
    if ($target) { Invoke-BenchFlow -Target $target }
    exit
}

if ($app -or $chat -or $code -or $restart -or $moe) {
    $headless = $app -or ([bool]$code -and (-not $chat))
    if (-not $restart -and -not $moe -and (Test-ServerOnline)) {
        if (-not (Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue)) {
            Find-ComfyUI | Out-Null
            Start-HelperDaemon | Out-Null
        }
        Show-Banner
        $st = Read-DaemonState
        Show-LaunchSummary -ModelLabel (Get-LoadedModelName) -BackendLabel ($(if ($st -and $st.backend) { $st.backend } else { Get-BackendLabel })) -ContextSize "" -FlagsText ($(if ($st -and $st.flags) { $st.flags } else { "" })) -HelperOnline ([bool](Get-NetTCPConnection -LocalPort $helperPort -State Listen -ErrorAction SilentlyContinue))
        if (-not $headless) {
            $uiBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            Open-StudioAppWindow -Url "http://localhost:$port/?v=$uiBust"
        }
        exit
    }

    Show-Banner
    Write-AppLine "STEP" "Looking for your models..."
    $models = Get-DiscoveredModels
    $selected = $null
    if ($moe) {
        $selected = $models | Where-Object { $_.Name -match "30b|moe" } | Select-Object -First 1
    } elseif ($models.Count -gt 0 -and -not $chat -and -not $app) {
        $picked = Select-ModelInteractive -Models $models -AllowBrowserDefault
        if ($null -eq $picked) { exit }
        if ($picked -ne "__BROWSER__") { $selected = $picked }
    }
    Start-UnifiedStudio -Models $models -Selected $selected -NoBrowser:$headless -ForceRestart:$restart
    exit
}

# ============================================================================
# Interactive Hub Menu (default when running `code-llm` with no flags)
# ============================================================================

# Each row keeps its colour; the screen it opens uses the same one.
$hubItemsFor = {
    param($state)
    $running = $state -and $state.Server -ne "off"
    $open = if ($running) { @{ Label = "Open the app"; Hint = "It is running, this opens its window" } }
            elseif ($state) { @{ Label = "Start the app"; Hint = "Opens its window and the /v1 API" } }
            else { @{ Label = "Open the app"; Hint = "Starts it first if needed" } }
    @{ Label = $open.Label;          Hint = $open.Hint;                               Flag = "-chat";   Tone = "Coral";  Value = "launch" }
    @{ Label = "Start with a model"; Hint = "Pick one of your models and load it";    Flag = "";        Tone = "Violet"; Value = "pick" }
    @{ Label = "Status";             Hint = "Model, memory, ports and flags";         Flag = "-status"; Tone = "Mint";   Value = "status"; Gap = $true }
    @{ Label = "Doctor";             Hint = "Finds what is missing or broken";        Flag = "-doctor"; Tone = "Cyan";   Value = "doctor" }
    @{ Label = "Speed test";         Hint = "GPU against CPU, in tokens per second";  Flag = "-bench";  Tone = "Gold";   Value = "bench" }
    @{ Label = "Update";             Hint = "Gets the latest build from GitHub";      Flag = "-update"; Tone = "Lime";   Value = "update"; Gap = $true }
    @{ Label = "Delete a model";     Hint = "Frees disk space, asks first";           Flag = "-delete"; Tone = "Pink";   Value = "delete" }
    @{ Label = "Stop the app";       Hint = ($(if ($running -or -not $state) { "Saves the chat cache, then shuts down" } else { "Nothing is running" })); Flag = "-stop"; Tone = "Rose"; Value = "stop"; Quiet = [bool]($state -and -not $running) }
}

function Open-HubScreen {
    Reset-Screen
    Show-Banner
}

if (-not $script:comfyChecked) {
    Write-SpinnerFrame -Message "Looking for ComfyUI..." -Tick 0
    Find-ComfyUI | Out-Null
    Clear-SpinnerLine
}

$prevTitle = $null
try { $prevTitle = [Console]::Title; [Console]::Title = "SL Multitasker" } catch {}

# Not wrapped in try/finally on purpose: inside a try, any small error in a scan would close the hub.
$keepLooping = $true
while ($keepLooping) {
    $notice = $script:lastStatus
    $script:lastStatus = $null
    $action = Read-InteractiveMenu -Items @(& $hubItemsFor $script:live) -LiveItems $hubItemsFor -Notice $notice -DefaultIndex $script:menuIndex -EnterWord "open" -EscapeWord "quit" -AllowEscape
    if ($null -eq $action) {
        if ($script:live -and $script:live.Server -ne "off") {
            Write-StatusLine -Kind INFO -Message "SL Multitasker keeps running in the background. To stop it: code-llm -stop"
        }
        break
    }
    Open-HubScreen

    switch ($action) {
        "launch" {
            $models = if (Test-ServerOnline) { @() } else { Get-DiscoveredModels }
            Start-UnifiedStudio -Models $models -Selected $null
            $keepLooping = $false
        }
        "pick" {
            $models = Get-DiscoveredModels
            if ($models.Count -eq 0) {
                Write-StatusLine -Kind WARN -Message "No models on this PC yet. You can download one in the Models tab."
                Start-UnifiedStudio -Models @() -Selected $null
                $keepLooping = $false
            } else {
                $picked = Select-ModelInteractive -Models $models -AllowBrowserDefault
                if ($null -ne $picked) {
                    $selModel = if ($picked -is [string]) { $null } else { $picked }
                    Start-UnifiedStudio -Models $models -Selected $selModel -ForceRestart:(Test-ServerOnline)
                    $keepLooping = $false
                }
            }
        }
        "status" {
            Show-StatusCard -InHub
            Wait-KeyReturn
        }
        "doctor" {
            Invoke-Doctor -InHub
            Wait-KeyReturn
        }
        "bench" {
            $localOnly = @(Get-DiscoveredModels | Where-Object { $_.Type -eq "local" })
            if ($localOnly.Count -eq 0) {
                Write-StatusLine -Kind WARN -Message "No models on this PC to test."
            } else {
                $target = Select-ModelInteractive -Models $localOnly -Title "Speed test" -Tone "Gold"
                if ($target) {
                    Invoke-BenchFlow -Target $target
                    $script:lastStatus = $null
                    Wait-KeyReturn
                }
            }
        }
        "update" {
            Write-BlankLine
            $didUpd = Sync-LatestBuild -Force
            if ($didUpd) {
                Invoke-SelfReloadAfterUpdate
                Write-StatusLine -Kind INFO -Message "Reopening the menu with the new build..."
                Start-Sleep -Milliseconds 600
                $env:SL_UPDATED_REEXEC = "1"
                & (Join-Path $llamaDir "start-llama.ps1")
                Remove-Item Env:\SL_UPDATED_REEXEC -ErrorAction SilentlyContinue
                exit $LASTEXITCODE
            }
        }
        "delete" {
            $models = Get-DiscoveredModels
            Invoke-DeleteModelFlow -Models $models
        }
        "stop" {
            Invoke-StopFlow
        }
    }
    Reset-LiveState
}
if ($null -ne $prevTitle) { try { [Console]::Title = $prevTitle } catch {} }
