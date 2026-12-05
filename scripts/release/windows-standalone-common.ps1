# Shared by the generated external/helper entries and archive builder.
function Initialize-OreCancellation {
    if ('OreCancellation' -as [type]) { return }
    Add-OreType -TypeDefinition @'
using System;
using System.Threading;
using System.Runtime.InteropServices;
public static class OreCancellation {
    static readonly CancellationTokenSource source = new CancellationTokenSource();
    delegate bool Handler(uint type);
    static readonly Handler handler = Handle;
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetConsoleCtrlHandler(Handler callback,bool add);
    public static CancellationToken Token { get { return source.Token; } }
    public static bool IsCancelled { get { return source.IsCancellationRequested; } }
    public static void Cancel() { source.Cancel(); }
    static bool Handle(uint type) {
        if (type != 0 && type != 1) return false;
        source.Cancel();
        return true;
    }
    public static void Attach() {
        // Register after PowerShell's host handler. Console.CancelKeyPress alone
        // can be bypassed by the host's earlier native pipeline-cancel handler.
        if (!SetConsoleCtrlHandler(handler,true)) throw new System.ComponentModel.Win32Exception();
    }
}
'@
    [OreCancellation]::Attach()
}
function Test-OreCancellation {
    return ('OreCancellation' -as [type]) -and [OreCancellation]::IsCancelled
}
function Assert-OreStandaloneHome([string]$Path) {
    $full = Assert-OrePath $Path $Path
    if (![IO.Directory]::Exists($full)) {
        if ([IO.File]::Exists($full)) { throw 'folderCollision' }
        return $full
    }
    $marker = Assert-OrePath $full (Join-Path $full '.ore-installation')
    if (![IO.File]::Exists($marker) -or (New-Object IO.FileInfo $marker).Length -gt 64 -or [IO.File]::ReadAllText($marker).Trim() -cne 'ORE-installation:1') { throw 'folderCollision' }
    foreach ($name in @('cache','cache/npm','logs','app','runtime','recovery','data','languages')) {
        $target = Assert-OrePath $full (Join-Path $full $name)
        if ([IO.File]::Exists($target)) { throw 'folderCollision' }
    }
    foreach ($name in @('current','working','previous','recovery/current','.env','updates-paused')) {
        $target = Assert-OrePath $full (Join-Path $full $name)
        if ([IO.Directory]::Exists($target)) { throw 'folderCollision' }
    }
    return $full
}
function Get-OreFirstInstallStage([string]$Destination) {
    # Resume only a marker-only stage. Even a coincidentally named empty
    # directory is somebody else's until this launcher creates its marker.
    $markerText = "ORE-installation:1`n"
    for ($index=0; ; $index++) {
        $staging = $Destination+'.setup-'+$index
        $marker = Join-Path $staging '.ore-installation'
        try { Assert-OrePath $staging $marker | Out-Null }
        catch { if ($_.Exception.Message -eq 'Reparse point in managed path.') { continue }; throw }
        if ([IO.File]::Exists($staging)) { continue }
        if ([IO.Directory]::Exists($staging)) {
            try {
                $entries = @([IO.Directory]::EnumerateFileSystemEntries($staging) | Select-Object -First 2)
                if ($entries.Count -eq 1 -and $entries[0] -ceq $marker -and
                    (New-Object IO.FileInfo $marker).Length -eq $markerText.Length -and
                    [IO.File]::ReadAllText($marker) -ceq $markerText) { return $staging }
            } catch { } # Missing, unreadable or concurrently moved.
            continue
        }
        try { New-Item -ItemType Directory -Path $staging -ErrorAction Stop | Out-Null }
        catch [IO.IOException] {
            if ([IO.Directory]::Exists($staging) -or [IO.File]::Exists($staging)) { continue }
            throw
        }
        $stream = [IO.File]::Open($marker,[IO.FileMode]::CreateNew)
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes($markerText)
            $stream.Write($bytes,0,$bytes.Length)
        } finally { $stream.Dispose() }
        return $staging
    }
}
function Initialize-OreStandaloneHome([string]$Path) {
    $full = Assert-OreStandaloneHome $Path
    if (![IO.Directory]::Exists($full)) {
        $staging = Get-OreFirstInstallStage $full
        try {
            Set-OrePrivate $staging
            [IO.Directory]::Move($staging,$full)
        } catch {
            if (![IO.Directory]::Exists($full)) { throw }
            # Another first launch may have published while we were staging.
            Assert-OreStandaloneHome $full | Out-Null
        } finally {
            if ([IO.Directory]::Exists($full) -and [IO.Directory]::Exists($staging)) {
                $marker = Assert-OrePath $staging (Join-Path $staging '.ore-installation')
                [IO.File]::Delete($marker)
                [IO.Directory]::Delete($staging)
            }
        }
    } else { Set-OrePrivate $full }
    foreach ($name in @('cache','logs','app','runtime','recovery','data','languages')) { [IO.Directory]::CreateDirectory((Join-Path $full $name)) | Out-Null }
    return $full
}
function Clear-OreInjection {
    foreach ($entry in @(Get-ChildItem Env:)) {
        if ($entry.Name -match '^(NODE_.*|NPM_.*|npm_config_.*|GYP_.*|SHARP_.*|ORE_LAUNCH_.*|ORE_SNAPSHOT_.*|ORE_DATABASE_.*|ORE_WINDOWS_BUILD_EVENTS|ORE_PACKAGE_LEASE_HOME)$') { [Environment]::SetEnvironmentVariable($entry.Name,$null,'Process') }
    }
}
function Import-OreStandaloneEnvironment([string]$Path, [string]$ReadSetting, [hashtable]$SettingLines) {
    $number = 0
    $setting = $null
    foreach ($raw in [IO.File]::ReadAllLines($Path,[Text.Encoding]::UTF8)) {
        $number++
        $line = $raw.Trim()
        if (!$line -or $line.StartsWith('#')) { continue }
        $script:OreEnvLine = $number
        if ($line -cnotmatch '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { throw 'invalidEnv' }
        $key = $Matches[1]; $value = $Matches[2]
        if ($key -match '^(?i:ore_.*|PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|TEMP|TMP|PSMODULEPATH|PSHOME|__PS.*)$' -and $key -notmatch '^(?i:ORE_SKIP_UPDATE|ORE_OPEN_BROWSER|ORE_NO_PAUSE)$') { throw 'invalidEnv' }
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) { $value = $value.Substring(1,$value.Length-2) }
        if ($ReadSetting) {
            if ($key -ieq $ReadSetting -and !$setting) { $setting=$value }
        } elseif (!(Test-Path -LiteralPath ('Env:'+$key))) {
            if ($key -ieq 'ROLEPLAY_DATABASE' -and [string]::IsNullOrWhiteSpace($value)) {
                $script:OreEnvSetting='ROLEPLAY_DATABASE'; $script:OreFailure='invalidFileSetting'
                throw 'ROLEPLAY_DATABASE must name a database file.'
            }
            [Environment]::SetEnvironmentVariable($key,$value,'Process')
            if ($null -ne $SettingLines -and $key -in @('ORE_SKIP_UPDATE','ROLEPLAY_DATABASE','ROLEPLAY_TLS_CERT','ROLEPLAY_TLS_KEY')) {
                $SettingLines[$key]=$number
            }
        }
    }
    if ($ReadSetting) { return $setting }
}
function Get-OreSelection([string]$HomePath, [string]$Pointer = 'current') {
    $path = Assert-OrePath $HomePath (Join-Path $HomePath $Pointer)
    if (![IO.File]::Exists($path)) { return $null }
    if ((New-Object IO.FileInfo $path).Length -gt 512) { throw 'Oversized application/runtime selection.' }
    $lines = [IO.File]::ReadAllLines($path,[Text.Encoding]::UTF8)
    if ($lines.Count -ne 2 -or $lines[0] -cnotmatch '^(release|dev)-[a-z0-9-]+$' -or $lines[1] -cnotmatch '^node-v[0-9.]+-win32-x64$') { throw 'Invalid application/runtime selection.' }
    $application = Assert-OrePath $HomePath (Join-Path $HomePath ('app/'+$lines[0]))
    $node = Assert-OrePath $HomePath (Join-Path $HomePath ('runtime/'+$lines[1]+'/node.exe'))
    return @{Id=$lines[0]; Runtime=$lines[1]; Application=$application; Node=$node}
}
function Get-OreHttps([string]$Url, [string]$Output, [int]$Seconds = 60, [long]$ArchiveBytes = 0) {
    # Metadata has a total deadline. A size-verified archive may take longer
    # while making progress; headers and each body read still have deadlines.
    if ($ArchiveBytes -lt 0 -or $ArchiveBytes -gt 512MB) { throw 'Invalid archive size.' }
    Add-Type -AssemblyName System.Net.Http
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $handler = New-Object Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false
    $client = New-Object Net.Http.HttpClient $handler
    $client.Timeout = [TimeSpan]::FromSeconds($Seconds)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('ORE-launcher/1')
    $cancel = if ('OreCancellation' -as [type]) { [Threading.CancellationTokenSource]::CreateLinkedTokenSource([OreCancellation]::Token) } else { New-Object Threading.CancellationTokenSource }
    if ($script:OreCatalogueStop) {
        $catalogueCancel = [Threading.CancellationTokenSource]::CreateLinkedTokenSource($cancel.Token,$script:OreCatalogueStop.Token)
    }
    $token = if ($catalogueCancel) { $catalogueCancel.Token } else { $cancel.Token }
    $cancel.CancelAfter([TimeSpan]::FromSeconds($Seconds))
    $response = $null
    try {
        $uri = [Uri]$Url
        for ($redirect = 0; $redirect -le 5; $redirect++) {
            if ($uri.Scheme -cne 'https' -or $uri.UserInfo -or $uri.Host -notin @('api.github.com','github.com','nodejs.org','release-assets.githubusercontent.com','objects.githubusercontent.com')) { throw 'Unapproved download redirect.' }
            $response = $client.GetAsync($uri,[Net.Http.HttpCompletionOption]::ResponseHeadersRead,$token).GetAwaiter().GetResult()
            if ([int]$response.StatusCode -in @(301,302,303,307,308)) {
                $uri = New-Object Uri $uri,$response.Headers.Location
                $response.Dispose(); $response = $null
                continue
            }
            $response.EnsureSuccessStatusCode() | Out-Null
            $limit = if ($ArchiveBytes) { $ArchiveBytes } elseif ($uri.Host -eq 'api.github.com') { 1MB } else { 512MB }
            if ($response.Content.Headers.ContentLength -gt $limit) {
                throw ('Download bound exceeded for '+[IO.Path]::GetFileName($Output)+': announced '+$response.Content.Headers.ContentLength+' bytes; limit '+$limit+'.')
            }
            if ($ArchiveBytes -and $null -ne $response.Content.Headers.ContentLength -and $response.Content.Headers.ContentLength -ne $ArchiveBytes) { throw 'Archive length differs from its release descriptor.' }
            $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            $outputStream = [IO.File]::Open($Output,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
            try {
                $buffer = New-Object byte[] 65536
                [long]$total = 0
                if ($ArchiveBytes) {
                    $cancel.CancelAfter([Threading.Timeout]::Infinite)
                    $progress = [Diagnostics.Stopwatch]::StartNew()
                    $lastPercent = -1
                }
                while ($true) {
                    $read = $inputStream.ReadAsync($buffer,0,$buffer.Length,$token)
                    if ($ArchiveBytes -and !$read.Wait([int]($Seconds*1000),$token)) {
                        $cancel.Cancel()
                        throw 'Archive download timed out waiting for more bytes.'
                    }
                    $count = $read.GetAwaiter().GetResult()
                    if (!$count) { break }
                    $total += $count
                    if ($total -gt $limit) {
                        throw ('Download bound exceeded for '+[IO.Path]::GetFileName($Output)+': received at least '+$total+' bytes; limit '+$limit+'.')
                    }
                    $outputStream.Write($buffer,0,$count)
                    if ($ArchiveBytes -and $progress.Elapsed.TotalSeconds -ge 3) {
                        $percent = [int][Math]::Floor(100.0*$total/$ArchiveBytes)
                        if ($percent -lt 100 -and $percent -gt $lastPercent) {
                            Show-OreMessage 'downloadProgress' @{percent=$percent}
                            $lastPercent = $percent
                            $progress.Restart()
                        }
                    }
                }
                if ($null -ne $response.Content.Headers.ContentLength -and $total -ne $response.Content.Headers.ContentLength) { throw 'Truncated download.' }
                if ($ArchiveBytes) {
                    if ($total -ne $ArchiveBytes) { throw 'Archive length differs from its release descriptor.' }
                    Show-OreMessage 'downloadProgress' @{percent=100}
                }
            } finally { $outputStream.Dispose(); $inputStream.Dispose() }
            return
        }
        throw 'Redirect limit exceeded.'
    } finally { if ($response) { $response.Dispose() }; if ($catalogueCancel) { $catalogueCancel.Dispose() }; $cancel.Dispose(); $client.Dispose(); $handler.Dispose() }
}
function ConvertTo-OreArgument([string]$Value) {
    # CommandLineToArgvW quoting; paths are never evaluated as shell source.
    return '"'+[regex]::Replace([regex]::Replace($Value,'(\\*)"','$1$1\"'),'(\\+)$','$1$1')+'"'
}
function Invoke-OreProcess([string]$Executable, [string[]]$Arguments, [string]$Report, [switch]$Console, [scriptblock]$WhileRunning, [scriptblock]$OnOutputLine) {
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $Executable
    $start.Arguments = (($Arguments | ForEach-Object { ConvertTo-OreArgument $_ }) -join ' ')
    $start.UseShellExecute = $false
    $start.CreateNoWindow = !$Console
    $start.RedirectStandardOutput = !$Console -or $null -ne $OnOutputLine
    if ($OnOutputLine) { $start.StandardOutputEncoding = [Text.Encoding]::UTF8 }
    $start.RedirectStandardError = $true
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $start
    $started = $false
    $nextLine = $null
    $outputs = @(); $tasks = @(); $paths = @()
    try {
        if (!$process.Start()) { throw 'Could not start owned process.' }
        $started = $true
        $streams = @($process.StandardError.BaseStream)
        if ($OnOutputLine) { $nextLine = $process.StandardOutput.ReadLineAsync() }
        elseif (!$Console) { $streams += $process.StandardOutput.BaseStream }
        foreach ($stream in $streams) {
            $path = Join-Path ([IO.Path]::GetDirectoryName($Report)) ('tool-'+[guid]::NewGuid()+'.tmp')
            $outputStream = [IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
            $paths += $path; $outputs += $outputStream; $tasks += $stream.CopyToAsync($outputStream)
        }
        do {
            while ($null -ne $nextLine -and $nextLine.IsCompleted) {
                $line = $nextLine.GetAwaiter().GetResult()
                if ($null -eq $line) { $nextLine = $null; break }
                & $OnOutputLine $line
                $nextLine = $process.StandardOutput.ReadLineAsync()
            }
            if (Test-OreCancellation) {
                # The foreground controller also receives Ctrl+C and reports its own shutdown.
                if ($Console -and $process.WaitForExit(5000)) { break }
                throw (New-Object OperationCanceledException 'Launcher cancelled.')
            }
            foreach ($task in $tasks) { if ($task.IsFaulted) { $task.GetAwaiter().GetResult() | Out-Null } }
            if ($WhileRunning -and !$process.HasExited) { & $WhileRunning }
        } while (!$process.WaitForExit(100))
        # A quick failure or Ctrl+C can exit between polls. Deliver the last
        # status before returning its exit code to the launcher.
        while ($null -ne $nextLine) {
            $line = $nextLine.GetAwaiter().GetResult()
            if ($null -eq $line) { break }
            & $OnOutputLine $line
            $nextLine = $process.StandardOutput.ReadLineAsync()
        }
        foreach ($task in $tasks) { $task.GetAwaiter().GetResult() | Out-Null }
        return $process.ExitCode
    } finally {
        # Never leave workers running after presenter/log/phase failure.
        if ($started -and !$process.HasExited) {
            $process.Kill(); $process.WaitForExit()
        }
        foreach ($task in $tasks) { try { $task.GetAwaiter().GetResult() | Out-Null } catch { } }
        foreach ($outputStream in $outputs) { $outputStream.Dispose() }
        foreach ($path in $paths) {
            $log = [IO.File]::Open($Report,[IO.FileMode]::Append,[IO.FileAccess]::Write,[IO.FileShare]::Read)
            $inputStream = [IO.File]::OpenRead($path)
            try { $inputStream.CopyTo($log) } finally { $inputStream.Dispose(); $log.Dispose() }
            [IO.File]::Delete($path)
        }
        $process.Dispose()
    }
}
