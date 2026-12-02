# The foreground presenter alone moves the cursor. Redirected callers keep the
# line-oriented transcript, including the original ready URL and log messages.
function Initialize-OreConsoleCells {
    try {
        if (!('OreConsoleCells' -as [type])) {
            # ConsoleHost can occupy two cells for characters that PowerShell's
            # RawUI reports as one. Measure with the same console/font without
            # moving the visible cursor or changing its text or colors.
            Add-OreType -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class OreConsoleCells {
    struct Coord { public short X,Y; }
    struct Info { public Coord Size,Cursor; public short Attributes,Left,Top,Right,Bottom; public Coord Maximum; }
    [DllImport("kernel32.dll")] static extern SafeFileHandle CreateConsoleScreenBuffer(uint access,uint share,IntPtr security,uint flags,IntPtr data);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCursorPosition(SafeFileHandle h,Coord pos);
    [DllImport("kernel32.dll")] static extern bool GetConsoleScreenBufferInfo(SafeFileHandle h,out Info info);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool WriteConsoleW(SafeFileHandle h,string text,int chars,out int written,IntPtr reserved);
    static readonly SafeFileHandle buffer=CreateConsoleScreenBuffer(0xc0000000,3,IntPtr.Zero,1,IntPtr.Zero);
    static readonly Dictionary<string,int> widths=new Dictionary<string,int>();
    public static bool Available { get { return !buffer.IsInvalid; } }
    public static int Measure(string text) {
        int total=0;
        var elements=StringInfo.GetTextElementEnumerator(text);
        while (elements.MoveNext()) {
            string glyph=elements.GetTextElement();
            if (glyph.Length==1 && glyph[0]>=' ' && glyph[0]<='~') { total++; continue; }
            int width;
            if (!widths.TryGetValue(glyph,out width)) {
                Info info; int written;
                if (!SetConsoleCursorPosition(buffer,new Coord()) ||
                    !WriteConsoleW(buffer,glyph,glyph.Length,out written,IntPtr.Zero) || written!=glyph.Length ||
                    !GetConsoleScreenBufferInfo(buffer,out info) || info.Cursor.Y>=info.Size.Y-1) return -1;
                width=info.Cursor.Y*info.Size.X+info.Cursor.X;
                if (widths.Count>=2048) widths.Clear();
                widths.Add(glyph,width);
            }
            total+=width;
        }
        return total;
    }
}
'@
        }
        return [OreConsoleCells]::Available
    } catch { return $false }
}
function Get-OreCellWidth([string]$Text) {
    if ($script:OreTerminal.MeasureCells) {
        $width = [OreConsoleCells]::Measure($Text)
        if ($width -ge 0) { return $width }
    }
    return $Host.UI.RawUI.LengthInBufferCells($Text)
}
function New-OreTerminal {
    $vt = $Host.UI.SupportsVirtualTerminal -and $env:TERM -ne 'dumb'
    if ([Console]::IsOutputRedirected -or [Console]::IsInputRedirected) { return }
    try { if ([Console]::WindowWidth -lt 1) { return } } catch { return }
    $light = [Console]::BackgroundColor -in @('White','Gray','Yellow','Cyan','Green','Magenta')
    # ORE Dark and Light text roles, against the terminal's own background.
    $colors = if ($light) {
        @{accent='127;96;71'; muted='89;97;110'; success='57;70;71'; danger='173;53;51'}
    } else {
        @{accent='228;170;127'; muted='159;168;182'; success='142;182;152'; danger='212;124;122'}
    }
    return @{Colors=$colors; Color=($vt -and $null -eq $env:NO_COLOR); PlainConsole=!$vt; MeasureCells=(Initialize-OreConsoleCells); Start=-1; End=-1; Width=0;
        Title='launching'; Role='accent'; Symbol='◐'; Primary=''; Update=''; Notice=''; Log=''; Footer=''}
}

function Format-OreTerminalText([string]$Text, [string]$Role) {
    if (!$script:OreTerminal.Color) { return $Text }
    $escape = [char]27
    return "${escape}[38;2;$($script:OreTerminal.Colors[$Role])m$Text${escape}[39m"
}

function Show-OreGreeting([int]$Version) {
    $versionLine = Get-OreMessage 'launcherVersion' @{version=$Version}
    if (!$script:OreTerminal) { [Console]::WriteLine("Open Roleplay Engine  ·  $versionLine"); return }
    $mark = @('█▀▀█ █▀▀█ █▀▀','█  █ █▄▄▀ █▀▀','▀▀▀▀ ▀  ▀ ▀▀▀')
    $labels = @('Open Roleplay Engine',(Format-OreTerminalText $versionLine 'muted'),'')
    $lines = if ([Console]::WindowWidth -lt 40) {
        foreach ($row in $mark) { '  '+(Format-OreTerminalText $row 'accent') }
        '  '+$labels[0]
        '  '+$labels[1]
    } else {
        for ($i=0; $i -lt $mark.Count; $i++) {
            '  '+(Format-OreTerminalText $mark[$i] 'accent')+'   '+$labels[$i]
        }
    }
    $script:OreTerminal.GreetingLines = $lines
    [Console]::WriteLine()
    foreach ($line in $lines) { [Console]::WriteLine($line) }
    [Console]::WriteLine()
}

function Restore-OreGreeting {
    $t = $script:OreTerminal
    if (!$t.Color -or !$t.GreetingLines -or [Console]::CursorLeft -ne 0) { return }
    # A successful submenu returns to its first panel row. Earlier failed
    # workers can leave diagnostics between that row and the greeting. Only
    # recolor visible greeting text, even after scrolling or a layout change.
    $menuTop = [Console]::CursorTop
    $top = [Console]::WindowTop
    if ($menuTop -le $top) { return }
    $lines = [Collections.Hashtable]::new([StringComparer]::Ordinal)
    $width = 0
    foreach ($line in $t.GreetingLines) {
        if (!$line.Contains([string][char]27)) { continue }
        $plain = ($line -replace '\x1b\[[0-9;]+m','').TrimEnd()
        $lines[$plain] = $line.TrimEnd()
        $width = [Math]::Max($width,(Get-OreCellWidth $plain))
    }
    $width = [Math]::Min($width,[Console]::BufferWidth)
    $moved = $false
    try {
        $area = [Management.Automation.Host.Rectangle]::new(0,$top,$width-1,$menuTop-1)
        $cells = $Host.UI.RawUI.GetBufferContents($area)
        for ($y=$menuTop-1; $y -ge $top -and $lines.Count; $y--) {
            $chars = for ($x=0; $x -lt $width; $x++) {
                $cell = $cells[($y-$top),$x]
                if ($cell.BufferCellType -ne 'Trailing') { $cell.Character }
            }
            $text = (-join $chars).TrimEnd()
            if (!$lines.ContainsKey($text)) { continue }
            [Console]::SetCursorPosition(0,$y)
            $moved = $true
            [Console]::Write($lines[$text])
            $lines.Remove($text)
        }
    } catch [Management.Automation.Host.HostException] { } # Screen reads can be unavailable.
    catch [ArgumentOutOfRangeException] { } # Resized during repaint.
    finally { if ($moved) { [Console]::SetCursorPosition(0,[Math]::Min($menuTop,[Console]::BufferHeight-1)) } }
}

function Clear-OreTerminalPanel {
    $t = $script:OreTerminal
    if (!$t -or $t.Start -lt 0) { return }
    try {
        $width = [Console]::BufferWidth
        $start = $t.Start
        $rows = $t.End-$start
        if ($t.MenuAnchor) {
            # ReadKey does not echo. Windows keeps this cursor on the menu's
            # first cell when a resize reflows the greeting or earlier output.
            $start = [Math]::Max(0,[Console]::CursorTop-$t.MenuAnchorOffset)
            if ($t.PlainConsole -and $width -ne $t.Width) {
                $reflowed = 0
                foreach ($length in $t.MenuLineWidths) { $reflowed += 1+[Math]::Floor($length/$width) }
                $rows = [Math]::Max($rows,$reflowed)
            }
        }
        # Status panels can share the console with process output. Only clear
        # one if the cursor still marks its recorded end.
        if ($t.MenuAnchor -or ($t.Width -eq $width -and $t.End -eq [Console]::CursorTop -and [Console]::CursorLeft -eq 0)) {
            [Console]::SetCursorPosition(0,$start)
            if ($t.PlainConsole) {
                $bottom = [Math]::Min([Console]::BufferHeight-1,$start+$rows-1)
                if ($bottom -ge $start) {
                    $area = [Management.Automation.Host.Rectangle]::new(0,$start,$width-1,$bottom)
                    $blank = [Management.Automation.Host.BufferCell]::new(' ',[Console]::ForegroundColor,[Console]::BackgroundColor,'Complete')
                    $Host.UI.RawUI.SetBufferContents($area,$blank)
                }
            } else { [Console]::Write(([string][char]27)+'[J') }
        }
    } catch [ArgumentOutOfRangeException] { } # Resized between measurement and write.
    $t.Start = -1
    $t.MenuAnchor = $false
    $t.MenuLines = $null
}

function Split-OreBoxText([string]$Text, [int]$Width, [switch]$Path) {
    if ((Get-OreCellWidth $Text) -le $Width) { return $Text }
    $line = ''
    $cells = 0
    $elements = [Globalization.StringInfo]::GetTextElementEnumerator($Text)
    while ($elements.MoveNext()) {
        $element = $elements.GetTextElement()
        $size = Get-OreCellWidth $element
        if ($cells+$size -gt $Width -and $line) {
            if (!$Path -and $element -eq ' ') {
                $line
                $line = ''; $cells = 0
                continue
            }
            # Prefer a word or directory boundary. Long filenames and URLs
            # may need to break inside a component to keep every cell visible.
            $split = if ($Path) { $line.LastIndexOf('\') } else { $line.LastIndexOf(' ') }
            $tail = $line.Substring($split+1)
            if ($split -ge 0 -and (Get-OreCellWidth $tail)+$size -le $Width) {
                $head = $line.Substring(0,$split+1)
                if ($Path) { $head } else { $head.TrimEnd() }
                $line = $tail
            } else {
                $line
                $line = ''
            }
            $cells = Get-OreCellWidth $line
        }
        $line += $element
        $cells += $size
    }
    $line
}

function Get-OreFailureBox([int]$Width) {
    $t = $script:OreTerminal
    $heading = $t.Symbol+' '+(Get-OreMessage $t.Title)
    $parts = @($heading, '', $t.Primary)
    if ($t.Log) { $parts += @('', (Get-OreMessage 'assistance'), ($t.Log -replace '\p{Cc}','�')) }
    # Two leading spaces, two padded sides, and a spare cell to avoid autowrap.
    $inner = [Math]::Min(76,$Width-7)
    if ($inner -lt 2) { return $parts }
    $rule = '─' * ($inner+2)
    $rail = Format-OreTerminalText '│' $t.Role
    '  '+(Format-OreTerminalText ('┌'+$rule+'┐') $t.Role)
    for ($i=0; $i -lt $parts.Count; $i++) {
        $isPath = $t.Log -and $i -eq $parts.Count-1
        foreach ($line in (Split-OreBoxText $parts[$i] $inner -Path:$isPath)) {
            $padding = ' ' * [Math]::Max(0,$inner-(Get-OreCellWidth $line))
            if ($i -eq 0) { $line = Format-OreTerminalText $line $t.Role }
            '  '+$rail+' '+$line+$padding+' '+$rail
        }
    }
    '  '+(Format-OreTerminalText ('└'+$rule+'┘') $t.Role)
    ''
}

function Get-OreTerminalLines([int]$Width) {
    $t = $script:OreTerminal
    if ($t.Failed) { return (Get-OreFailureBox $Width) }
    if ($t.Choices) { return (Get-OreTerminalMenuLines $Width) }
    $title = Get-OreMessage $t.Title
    $rail = Format-OreTerminalText '│' $t.Role
    $lines = @('  '+$rail+'  '+(Format-OreTerminalText ($t.Symbol+' '+$title) $t.Role))
    if ($t.Primary) { $lines += '  '+$rail+'  '+$t.Primary }
    if ($t.Notice) { $lines += ''; $lines += '  '+$t.Notice }
    if ($t.Update) {
        $label = if ($t.Title -eq 'firstInstall') { 'nextLabel' } else { 'updatesLabel' }
        $label = Format-OreTerminalText (Get-OreMessage $label) 'muted'
        $lines += ''
        if ($Width -lt 52) { $lines += '  '+$label; $lines += '  '+$t.Update }
        else { $lines += '  '+$label+'   '+$t.Update }
    }
    if ($t.Log) { $lines += ''; $lines += '  '+(Get-OreMessage 'logFile' @{absolutePath=$t.Log}) }
    if ($t.Footer) {
        $lines += ''; $lines += '  '+(Format-OreTerminalText ('─' * [Math]::Max(1,[Math]::Min(58,$Width-5))) 'muted')
        $lines += '  '+(Format-OreTerminalText $t.Footer 'muted')
    }
    return $lines
}

function Get-OreTerminalMenuLines([int]$Width) {
    $t = $script:OreTerminal
    $width = [Math]::Max(7,$Width)
    $rail = Format-OreTerminalText '│' 'accent'
    $header = @(foreach ($line in (Split-OreBoxText ($t.Symbol+' '+(Get-OreMessage $t.Title)) ($width-6))) {
        '  '+$rail+'  '+(Format-OreTerminalText $line 'accent')
    })
    if ($t.Primary) {
        $header += @(foreach ($line in (Split-OreBoxText $t.Primary ($width-6))) { '  '+$rail+'  '+$line })
    }
    if ($t.Notice) {
        $header += ''
        $header += @(foreach ($line in (Split-OreBoxText $t.Notice ($width-3))) { '  '+$line })
    }
    $header += ''
    $footer = @('', ('  '+(Format-OreTerminalText ('─' * [Math]::Min(58,$width-5)) 'muted')))
    $footer += @(foreach ($line in (Split-OreBoxText $t.Footer ($width-3))) { '  '+(Format-OreTerminalText $line 'muted') })
    # Keep one spare row for the cursor following the last WriteLine. Start
    # with the selected choice so wrapping can never evict it from the window.
    $room = $t.MenuHeight-1-$header.Count-$footer.Count
    $selected = @(Split-OreBoxText $t.Choices[$t.Focus] ($width-5))
    if ($selected.Count -gt $room) {
        # A single choice (or the installed release name in the header) can
        # exceed a whole viewport. Keep the focused line on every detail page.
        $details = @($selected | Select-Object -Skip 1 | ForEach-Object { '    '+$_ })
        if ($room -lt 3) {
            $details += @($header | Select-Object -Skip 1)
            $header = @($header[0])
        }
        $pageSize = [Math]::Max(1,$t.MenuHeight-$header.Count-$footer.Count-3)
        $pages = [Math]::Max(1,[Math]::Ceiling($details.Count/$pageSize))
        $t.DetailPage = [Math]::Min([int]$t.DetailPage,$pages-1)
        $t.DetailPages = $pages
        $header
        $t.MenuFocusRow = $header.Count
        '  '+(Format-OreTerminalText ('› '+$selected[0]) 'accent')
        $details | Select-Object -Skip ($t.DetailPage*$pageSize) -First $pageSize
        if ($pages -gt 1) { '  '+(Format-OreTerminalText ('← →  '+($t.DetailPage+1)+'/'+$pages) 'muted') }
        $footer
        return
    }
    $t.DetailPage = 0
    $t.DetailPages = 1
    $groups = @{}
    $first = $last = $t.Focus
    $groups[$first] = $selected
    $room -= $selected.Count
    for ($i=$first-1; $i -ge 0; $i--) {
        $group = @(Split-OreBoxText $t.Choices[$i] ($width-5))
        if ($group.Count -gt $room) { break }
        $groups[$i]=$group; $first=$i; $room-=$group.Count
    }
    for ($i=$t.Focus+1; $room -gt 0 -and $i -lt $t.Choices.Count; $i++) {
        $group = @(Split-OreBoxText $t.Choices[$i] ($width-5))
        if ($group.Count -gt $room) { break }
        $groups[$i]=$group; $last=$i; $room-=$group.Count
    }
    $header
    $offset = $header.Count
    for ($i=$first; $i -le $last; $i++) {
        $group=$groups[$i]
        if ($i -eq $t.Focus) { $t.MenuFocusRow=$offset }
        for ($j=0; $j -lt $group.Count; $j++) {
            if ($i -eq $t.Focus -and $j -eq 0) { '  '+(Format-OreTerminalText ('› '+$group[$j]) 'accent') }
            else { '    '+$group[$j] }
        }
        $offset += $group.Count
    }
    $footer
}

function Update-OreMenuRows($t, [array]$Lines, [array]$Widths) {
    for ($i=0; $i -lt $t.MenuLines.Count; $i++) {
        $line = ''
        $length = 0
        if ($i -lt $Lines.Count) {
            $line = $Lines[$i]
            if ([string]::Equals($line,$t.MenuLines[$i],[StringComparison]::Ordinal)) { continue }
            $length = $Widths[$i]
        }
        $padding = ' ' * [Math]::Max(0,$t.MenuLineWidths[$i]-$length)
        [Console]::SetCursorPosition(0,$t.Start+$i)
        [Console]::Write($line+$padding)
    }
    if ($Lines.Count -gt $t.MenuLines.Count) {
        # Appending normally lets Windows scroll the buffer at its bottom.
        [Console]::SetCursorPosition(0,$t.End)
        for ($i=$t.MenuLines.Count; $i -lt $Lines.Count; $i++) { [Console]::WriteLine($Lines[$i]) }
        $t.End = [Console]::CursorTop
        $t.Start = $t.End-$Lines.Count
    } else {
        $t.End = $t.Start+$Lines.Count
    }
}

function Write-OreTerminalPanel {
    $t = $script:OreTerminal
    $windowWidth = [Console]::WindowWidth
    $height = [Console]::WindowHeight
    $width = [Math]::Max(1,[Console]::BufferWidth)
    $bufferHeight = [Console]::BufferHeight
    $lines = @(Get-OreTerminalLines $windowWidth)
    $rows = 0
    $widths = @(foreach ($line in $lines) {
        $visible = $line -replace '\x1b\[[0-9;]+m',''
        $length = Get-OreCellWidth $visible
        $rows += 1 + [Math]::Floor($length / $width)
        $length
    })
    # Only an anchored menu owns these rows. Resizing can reflow earlier
    # output, and a logical line that autowrapped has no single row to patch.
    if ($t.Choices -and $t.MenuAnchor -and $t.Width -eq $width -and
        $t.MenuWindowWidth -eq $windowWidth -and $t.MenuWindowHeight -eq $height -and
        $t.End-$t.Start -eq $t.MenuLines.Count -and $rows -eq $lines.Count -and
        $t.End -lt $bufferHeight -and $rows -lt $bufferHeight -and
        [Console]::CursorTop -eq $t.Start+$t.MenuAnchorOffset) {
        Update-OreMenuRows $t $lines $widths
    } else {
        Clear-OreTerminalPanel
        $start = [Console]::CursorTop
        foreach ($line in $lines) { [Console]::WriteLine([string]$line) }
        $t.End = [Console]::CursorTop
        $t.Start = if ($t.End -lt [Console]::BufferHeight-1) { $start } else { [Math]::Max(0,[Math]::Min($start,$t.End-$rows)) }
    }
    $t.Width = $width
    $t.MenuLineWidths = $widths
    if ($t.Choices) {
        $t.MenuLines = $lines
        $t.MenuWindowWidth = $windowWidth
        $t.MenuWindowHeight = $height
        $t.MenuAnchorOffset = if ($rows -ge $height) { $t.MenuFocusRow } else { 0 }
        $anchor = [Math]::Min($t.End,$t.Start+$t.MenuAnchorOffset)
        if ([Console]::CursorTop -ne $anchor -or [Console]::CursorLeft -ne 0) {
            [Console]::SetCursorPosition(0,$anchor)
        }
        $t.MenuAnchor = $true
    }
}

function Show-OreTerminalFailure([string]$Id, [hashtable]$Parameters = @{}, [string]$Heading) {
    $t = $script:OreTerminal
    $t.Failed = $true
    $wasRunning = $t.Title -in @('running','sessionEnded')
    $t.Title = if ($Heading) { $Heading } elseif ($wasRunning) { 'sessionEnded' } else { 'launchStopped' }
    $t.Role = if ($Id -eq 'cancelled') { 'muted' } else { 'danger' }
    $t.Symbol = '×'
    $t.Primary = if ($wasRunning -and $Id -eq 'startupFailed') { Get-OreMessage 'sessionFailed' } else { Get-OreMessage $Id $Parameters }
    $t.Update = ''; $t.Notice = ''; $t.Footer = ''
    $t.Log = if ($Id -ne 'logFailed') { $script:OreReport }
    Write-OreTerminalPanel
    if ($Heading) {
        # An action can be retried. Leave its box in scrollback when the menu redraws.
        $t.Failed = $false
        $t.Start = -1
    }
}

# Only the controller's identifiers and validated ready URL enter this screen.
function Receive-OreTerminalEvent([string]$Line) {
    $t = $script:OreTerminal
    if ($t.Failed) { return }
    if ($Line.StartsWith('openUrl ')) {
        if ($t.Title -eq 'running') { return } # The browser fallback repeats the ready address.
        $address = $Line.Substring(8)
        $uri = $null
        if ($address -match '[\s\p{Cc}]' -or ![Uri]::TryCreate($address,[UriKind]::Absolute,[ref]$uri) -or
            $uri.Scheme -notin @('http','https') -or $uri.UserInfo) { return }
        $t.Title = 'running'; $t.Symbol = '●'; $t.Role = 'success'; $t.Primary = $address
        $t.Footer = Get-OreMessage 'sessionHint'
    } elseif ($Line -eq 'starting') {
        if ($t.Title -eq 'firstInstall') { $t.Update = ''; $t.Footer = '' }
        $t.Title = 'launching'; $t.Primary = Get-OreMessage 'starting'
    } elseif ($Line -eq 'browserFailed') { $t.Footer = (Get-OreMessage $Line)+'  '+(Get-OreMessage 'sessionHint') }
    elseif ($Line -in @('stopping','stopped')) {
        $t.Title = 'sessionEnded'; $t.Role = 'muted'; $t.Symbol = '○'; $t.Primary = Get-OreMessage $Line
        $t.Update = ''; $t.Notice = ''; $t.Footer = ''; $t.Log = ''
    } elseif ($Line -in @('portConflict','alreadyRunning','startupFailed','logFailed','cancelled')) {
        Show-OreTerminalFailure $Line
        return
    } else { return }
    Write-OreTerminalPanel
}

function Show-OreTerminalUpdate([string]$Id, [string]$Text, [hashtable]$Parameters) {
    $t = $script:OreTerminal
    if ($t.Title -in @('sessionEnded','launchStopped')) { return }
    if ($Id -eq 'logFile') { $t.Log = $Parameters.absolutePath }
    elseif ($Id -eq 'launcherUpdateRequired' -and $t.Title -eq 'firstInstall') { Show-OreTerminalFailure $Id $Parameters; return }
    elseif ($Id -in @('launcherUpdateRequired','preparedUpdateFailed')) { $t.Notice = $Text; $t.Update = '' }
    elseif ($Id -eq 'firstInstall') {
        $t.Title = $Id
        if ($env:ORE_OPEN_BROWSER -ne '0') { $t.Footer = Get-OreMessage 'browserWhenReady' }
    }
    elseif ($t.Title -eq 'running' -or $Id -eq 'updatesPaused') { $t.Update = $Text }
    else {
        $t.Primary = $Text
        $t.Update = if ($t.Title -eq 'firstInstall' -and $Id -eq 'downloadingVersion') { Get-OreMessage 'verifyNext' }
    }
    Write-OreTerminalPanel
}
