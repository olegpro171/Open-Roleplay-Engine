function Test-OreSameSelection($Left, $Right) {
    return $Left -and $Right -and $Left.Id -ceq $Right.Id -and $Left.Runtime -ceq $Right.Runtime
}

function Install-OreInitialSelection([string]$Installation, [int]$LauncherVersion) {
    # An interrupted first install can leave a recovery toolkit before the
    # current pointer is committed. That toolkit can finish initial setup.
    $stage = New-OrePackageStage
    try {
        $script:OreFailure = 'downloadFailed'
        Show-OreMessage 'firstInstall'
        Show-OreMessage 'checkingUpdates'
        $release = Get-OreRelease $stage $LauncherVersion
        if ($release.Blocked) { return }
        Install-OreRelease $release $stage $Installation
        $selection = Get-OreSelection $Installation
        if (!$selection) { throw 'Initial package activation did not publish a selection.' }
        return $selection
    } finally { Remove-OrePackageStage $stage }
}

function Use-OrePreparedUpdate([hashtable]$Current, [string]$Prepared, [int]$LauncherVersion) {
    if (![IO.Directory]::Exists($Prepared) -and ![IO.File]::Exists($Prepared)) { return }
    $retain = $false
    try {
        Assert-OreLongTree $Prepared
        $base = Get-OreSelection $Installation 'cache/prepared-update/base'
        $candidate = Get-OreSelection $Installation 'cache/prepared-update/current'
        if (!(Test-OreSameSelection $Current $base) -or !$candidate -or $candidate.Id -ceq $Current.Id) {
            throw 'Prepared update no longer applies to this selection.'
        }
        $minimum = Read-OrePreparedMinimumLauncherVersion $Prepared
        $minimum = [Math]::Max($minimum,(Read-OreInstalledMinimum $Installation $candidate.Application))
        if (!(Test-OreLauncherAllowsUpdate $LauncherVersion $minimum)) { $retain = $true; return }
        $helper = Get-OrePackageHelper $Installation @('cache/prepared-update/current')
        if (!$helper) { throw 'Prepared update is missing its startup helper.' }
        $tools = [IO.Path]::GetDirectoryName($helper)
        Assert-OreLongTree (Join-Path $Installation ('recovery/'+$candidate.Id))
        Test-OreInstalled $candidate $tools
        $installer = Assert-OrePath $Installation (Join-Path $tools 'windows-package-install.mjs')
        Show-OreMessage 'activatingVersion'
        if ((Invoke-OreProcess $candidate.Node @($installer,'--activate-prepared',$Installation,$candidate.Id,$candidate.Runtime,[string]$LauncherVersion) $script:OreReport) -ne 0) {
            throw 'Prepared update activation failed.'
        }
        return @{Selection=$candidate; Tools=$tools}
    } catch {
        # Selection is the last activation write. Never fall back after an
        # unexpected commit or a user cancellation.
        if ((Test-OreCancellation) -or !(Test-OreSameSelection $Current (Get-OreSelection $Installation))) { throw }
        Write-OreDiagnostic ($_.Exception.ToString())
        Show-OreMessage 'preparedUpdateFailed'
    } finally { if (!$retain) { Remove-OrePackageStage $Prepared } }
}

function Set-OreUpdateStatus([string]$Installation, [string]$Path, [string]$Phase) {
    if (!$Path) { return }
    try {
        $path = Assert-OrePath $Installation $Path
        if (!$Phase) { [IO.File]::Delete($path); return }
        # A check can finish before a download stage exists.
        $temp = Assert-OrePath $Installation ($path+'.tmp')
        [IO.File]::WriteAllText($temp,$Phase,[Text.Encoding]::ASCII)
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($temp,$path,[NullString]::Value) }
        else { [IO.File]::Move($temp,$path) }
    } catch {
        Write-Verbose ('Cannot publish update status: '+$_.Exception.Message)
        if ($Phase -in @('ready','finished')) { Set-OreUpdateStatus $Installation $Path }
    }
}

function Remove-OreAbandonedUpdateStatuses([string]$Installation) {
    # Called under the lease before this session checks for a new release.
    try {
        $cache = Assert-OrePath $Installation (Join-Path $Installation 'cache')
        foreach ($path in [IO.Directory]::EnumerateFiles($cache,'update-*.status*')) {
            if ([IO.Path]::GetFileName($path) -cmatch '^update-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.status(?:\.tmp)?\z') {
                Set-OreUpdateStatus $Installation $path
            }
        }
    } catch { Write-Verbose ('Cannot clean up old update status files: '+$_.Exception.Message) }
}

function Invoke-OreUpdateCheck([string]$Installation, [string]$Commit, [int]$LauncherVersion) {
    $stage = $null
    $terminalPhase = 'finished'
    $failureMessage = 'updateCheckFailed'
    try {
        Assert-OrePath $Installation (Join-Path $Installation 'cache/prepared-update') | Out-Null
        if (Test-OreCancellation) { return }
        $stage = New-OrePackageStage
        Show-OreMessage 'checkingUpdates'
        $release = Get-OreRelease $stage $LauncherVersion $Commit
        if (!$release) { Show-OreMessage 'upToDate'; return }
        if ($release.Blocked) { return }
        $failureMessage = 'backgroundUpdateFailed'
        Write-OreDiagnostic ('Resolved package release '+$release.Commit)
        Assert-OreForwardRelease $Commit $release.Commit $stage
        Set-OreUpdateStatus $Installation $env:ORE_LAUNCH_UPDATE_STATUS 'preparing'
        Install-OreRelease $release $stage $Installation -Prepare
        $terminalPhase = 'ready'
        Show-OreMessage 'updateReadyOnRestart'
    } catch {
        if (!(Test-OreCancellation)) {
            if ($script:OreReport) {
                try { Write-OreDiagnostic ($_.Exception.ToString()) } catch { $script:OreReport = $null }
            }
            Show-OreMessage $failureMessage
            if ($script:OreReport) { Show-OreMessage 'logFile' @{absolutePath=$script:OreReport} }
        }
    } finally {
        Set-OreUpdateStatus $Installation $env:ORE_LAUNCH_UPDATE_STATUS $terminalPhase
        Remove-OrePackageStage $stage
    }
}

function Invoke-OreBuildCleanup([string]$Installation, [hashtable]$Selection) {
    try {
        if (Test-OreCancellation) { return }
        $node = $Selection.Node
        $installer = Assert-OrePath $Installation (Join-Path $Selection.Application 'scripts/release/windows-package-install.mjs')
        $recovery = Get-OreSelection $Installation 'recovery/current'
        if ($recovery) {
            # Recent toolkits carry their own installer and runtime after a manual pin.
            $retained = Assert-OrePath $Installation (Join-Path $Installation ('recovery/'+$recovery.Id+'/windows-package-install.mjs'))
            if ([IO.File]::Exists($retained)) { $installer = $retained; $node = $recovery.Node }
        }
        if ((Invoke-OreProcess $node @($installer,'--prune',$Installation) $script:OreReport) -ne 0) {
            throw 'Old build cleanup did not complete.'
        }
    } catch {
        if (!(Test-OreCancellation)) { Write-OreDiagnostic ($_.Exception.ToString()) }
    }
}

function Start-OrePackageMaintenance([string]$Installation, [hashtable]$Selection, [int]$LauncherVersion, [bool]$CheckForUpdate) {
    # A separate runspace keeps the console controller responsive. It shares
    # the controller's OS lease, job and cancellation token, and cannot commit
    # an active selection. All spawned workers stay in the same Windows job.
    $state = [Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
    foreach ($function in @(Get-Command -Name '*-Ore*' -CommandType Function)) {
        $state.Commands.Add((New-Object Management.Automation.Runspaces.SessionStateFunctionEntry($function.Name,$function.Definition)))
    }
    $state.Variables.Add((New-Object Management.Automation.Runspaces.SessionStateVariableEntry('OreMessages',$OreMessages,'')))
    $state.Variables.Add((New-Object Management.Automation.Runspaces.SessionStateVariableEntry('OreLanguage',$script:OreLanguage,'')))
    if ($null -ne $script:OrePendingUpdates) {
        $state.Variables.Add((New-Object Management.Automation.Runspaces.SessionStateVariableEntry('OreUpdateEvents',$script:OrePendingUpdates,'')))
    }
    $worker = [PowerShell]::Create($state)
    try {
        $null = $worker.AddScript(@'
param($installation, $selection, $launcherVersion, $checkForUpdate)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:OreReport = $null
try {
    Open-OrePackageReport -Quiet -Prefix 'update'
    Remove-OreAbandonedUpdateStatuses $installation
    # Sweep under the same lease, before preparing another payload in this runspace.
    Invoke-OreBuildCleanup $installation $selection
    if ($checkForUpdate -and !(Test-OreCancellation)) {
        $info = Read-OreJson (Join-Path $selection.Application 'build-info.json')
        Invoke-OreUpdateCheck $installation $info.commit $launcherVersion
    }
} catch {
    if ($checkForUpdate -and !(Test-OreCancellation)) {
        Set-OreUpdateStatus $installation $env:ORE_LAUNCH_UPDATE_STATUS 'finished'
        Show-OreMessage 'backgroundUpdateFailed'
    }
    throw
}
'@).AddArgument($Installation).AddArgument($Selection).AddArgument($LauncherVersion).AddArgument($CheckForUpdate)
        return @{Worker=$worker; Async=$worker.BeginInvoke()}
    } catch { $worker.Dispose(); throw }
}

function Stop-OrePackageMaintenance([hashtable]$Maintenance) {
    if (!$Maintenance) { return }
    try {
        if (!$Maintenance.Async.IsCompleted) {
            [OreCancellation]::Cancel()
            $Maintenance.Worker.Stop()
        }
        try { $null = $Maintenance.Worker.EndInvoke($Maintenance.Async) }
        catch [Management.Automation.PipelineStoppedException] { }
    } finally { $Maintenance.Worker.Dispose() }
}
