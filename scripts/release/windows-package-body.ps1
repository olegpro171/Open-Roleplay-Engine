# The installed helper owns the lease, workers, recurring updates and startup.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$OutputEncoding = [Console]::OutputEncoding
$script:OreLanguage = if ($Language -eq 'ru') { 'ru' } else { 'en' }
$script:OreReport = $null
$script:OreEnvLine = 1
$lockStream = $null
$script:OreMaintenance = $null
$script:OreMaintenanceStarted = $false
$readyReceipt = $null
$updateStatus = $null
$preparedOnShutdown = $false
$result = 1
$failureDetails = @{}
$script:OreTerminal = New-OreTerminal
$script:OrePendingUpdates = $null
try {
    if ($script:OreTerminal) { Show-OreMessage 'starting' }
    Assert-OreWindows
    $script:OreFailure = 'folderCollision'
    if (!$Installed -or ![IO.Directory]::Exists($Installation) -or ![IO.Path]::IsPathRooted($Invoking)) { throw 'Invalid installed helper invocation.' }
    $Installation = Initialize-OreStandaloneHome $Installation
    Open-OrePackageReport
    $script:OreFailure = 'installationLocked'
    $lockStream = Acquire-OrePackageLease $Installation
    Initialize-OreCancellation
    $script:OreFailure = 'legacyRestart'
    Assert-OreLegacyQuiescent $Installation
    Initialize-OrePackageEnvironment
    $startup = [Diagnostics.Stopwatch]::StartNew()
    $selection = Get-OreSelection $Installation
    $tools = $PSScriptRoot
    $script:OreFailure = 'startupFailed'
    $updates = $env:ORE_SKIP_UPDATE -ne '1' -and ![IO.File]::Exists((Join-Path $Installation 'updates-paused'))
    if (!$selection) {
        if (!$updates) { throw 'First package activation requires updates to be enabled.' }
        $selection = Install-OreInitialSelection $Installation $LauncherVersion
        if (!$selection) { Wait-OreFailure 1; exit 1 }
        $tools = Join-Path $selection.Application 'scripts/release'
        $script:OreFailure = 'startupFailed'
    }
    $prepared = Join-Path $Installation 'cache/prepared-update'
    $preparedCandidate = try { Get-OreSelection $Installation 'cache/prepared-update/current' }
        catch { Write-OreDiagnostic $_.Exception.Message } # Stale unrelated work is handled by prepared activation.
    $minimum = Get-OreSelectionMinimum $Installation $selection $preparedCandidate
    if ($LauncherVersion -lt $minimum) {
        $script:OreFailure = 'selectedLauncherTooOld'
        $failureDetails = @{required=$minimum;url='https://github.com/olegpro171/Open-Roleplay-Engine/releases/latest'}
        throw "Selected build $($selection.Id) requires launcher $minimum; invoked by launcher $LauncherVersion."
    }
    $activation = if ($updates) { Use-OrePreparedUpdate $selection $prepared $LauncherVersion }
    if ($activation) {
        $selection = $activation.Selection
        $tools = $activation.Tools
    } else { Test-OreInstalled $selection $tools }
    if (!$updates) { Show-OreMessage 'updatesPaused' }
    $checkForUpdate = $updates -and ![IO.Directory]::Exists($prepared) -and ![IO.File]::Exists($prepared)
    $launchId = [guid]::NewGuid()
    $readyReceipt = Join-Path $Installation ('cache/ready-'+$launchId+'.tmp')
    $env:ORE_LAUNCH_READY_RECEIPT = $readyReceipt
    if ($LauncherVersion -gt 0 -and $checkForUpdate) {
        $updateStatus = [IO.Path]::Combine($Installation,'cache',('update-'+$launchId+'.status'))
    }
    $env:ORE_LAUNCH_UPDATE_STATUS = $updateStatus
    $controller = Join-Path $tools 'portable-launch.mjs'
    $arguments = @($controller,$Installation,$selection.Application)
    $onOutput = $null
    # The selected toolkit can predate this presenter, including after recovery.
    if ($script:OreTerminal -and (Test-OreHeaderMarker $controller '// ORE terminal events 1' 1)) {
        $arguments += '--terminal-events'
        $onOutput = { param($line) Receive-OreTerminalEvent $line }
        $script:OrePendingUpdates = New-Object 'Collections.Concurrent.ConcurrentQueue[object]'
    } else { $script:OreTerminal = $null }
    $whileRunning = {
        # A receipt can arrive before its stdout event. Hold only the display
        # messages until the address is visible; the receipt owns maintenance.
        if ($null -ne $script:OrePendingUpdates -and $script:OreTerminal.Title -eq 'running') {
            $updateEvent = $null
            while ($script:OrePendingUpdates.TryDequeue([ref]$updateEvent)) { Show-OreMessage $updateEvent.Id $updateEvent.Parameters }
        }
        if (!$script:OreMaintenanceStarted -and [IO.File]::Exists($readyReceipt)) {
            $script:OreMaintenanceStarted = $true
            try { $script:OreMaintenance = Start-OrePackageMaintenance $Installation $selection $LauncherVersion $checkForUpdate }
            catch {
                Set-OreUpdateStatus $Installation $updateStatus 'finished'
                Write-OreDiagnostic ($_.Exception.ToString())
                if ($checkForUpdate) {
                    if ($null -ne $script:OrePendingUpdates) { $script:OrePendingUpdates.Enqueue(@{Id='backgroundUpdateFailed'; Parameters=@{}}) }
                    else { Show-OreMessage 'backgroundUpdateFailed' }
                }
            }
        }
    }
    # Saved-data startup retains its own compatibility/recovery boundary.
    $env:ORE_LAUNCH_REPORT = $script:OreReport
    $env:ORE_LAUNCH_LANGUAGE = $script:OreLanguage
    Write-OreDiagnostic ('Installed startup preflight: '+$startup.ElapsedMilliseconds+' ms.')
    Write-OreDiagnostic ('Starting selected '+$selection.Id+'; automatic fallback ends here.')
    $result = Invoke-OreProcess $selection.Node $arguments $script:OreReport -Console -WhileRunning $whileRunning -OnOutputLine $onOutput
    if ($result -ne 0 -and $script:OreTerminal -and !$script:OreTerminal.Failed) { Show-OreTerminalFailure 'startupFailed' }
} catch {
    if (Test-OreCancellation) {
        $script:OreFailure = 'cancelled'
        $result = 130
    }
    Show-OrePackageFailure $_ -Details $failureDetails
} finally {
    try {
        Stop-OrePackageMaintenance $script:OreMaintenance
        if ($readyReceipt) { [IO.File]::Delete($readyReceipt) }
    } catch { if ($script:OreReport) { Write-OreDiagnostic ($_.Exception.ToString()) } }
    finally {
        if ($lockStream) {
            if ($updateStatus) {
                Set-OreUpdateStatus $Installation $updateStatus
                Set-OreUpdateStatus $Installation ($updateStatus+'.tmp')
            }
            # The installer publishes this directory atomically after preparation.
            # Check under the lease after the worker stops, even if its last message was never displayed.
            $preparedOnShutdown = $result -eq 0 -and $checkForUpdate -and [IO.Directory]::Exists($prepared)
            $lockStream.Dispose()
        }
    }
}
if ($preparedOnShutdown) {
    if ($script:OreTerminal.Title -eq 'sessionEnded') {
        $script:OreTerminal.Notice = Get-OreMessage 'updateReadyOnShutdown'
        Write-OreTerminalPanel
    } elseif (!$script:OreTerminal -and ![Console]::IsOutputRedirected) {
        Show-OreMessage 'updateReadyOnShutdown'
    }
}
Wait-OreFailure $result
exit $result
