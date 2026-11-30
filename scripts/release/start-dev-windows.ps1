# Build local edits with system Node; never check for source updates.
param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Arguments)
$ErrorActionPreference = 'Stop'
$lease = $null
try {
    . (Join-Path $PSScriptRoot 'windows-common.ps1')
    if ($Arguments.Count) { throw 'Usage: start-dev.bat (no arguments).' }
    $source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $installation = Join-Path $source 'ore-development'
    if ((Test-Path -LiteralPath $installation) -and ((Get-Item -LiteralPath $installation -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'ore-development must be a real directory, not a link or junction.'
    }
    Import-OreEnvironment (Join-Path $source '.env')
    Import-OreEnvironment (Join-Path $installation '.env')
    if (Test-Path Env:ROLEPLAY_DATABASE) {
        if ([string]::IsNullOrWhiteSpace($env:ROLEPLAY_DATABASE)) { throw 'ROLEPLAY_DATABASE must name a database file.' }
        $env:ROLEPLAY_DATABASE = [IO.Path]::GetFullPath($env:ROLEPLAY_DATABASE)
    }
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$node -or !(Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue)) {
        throw 'ORE development requires system Node 22.14+ (22.x) or 24.x and npm.'
    }
    . (Join-Path $PSScriptRoot 'windows-snapshot.ps1')
    . (Join-Path $PSScriptRoot 'windows-package-lock.ps1')
    $installation = Initialize-OreHome $installation
    $lease = Acquire-OrePackageLease $installation
    Assert-OreLegacyQuiescent $installation
    $env:ORE_PACKAGE_LEASE_HOME = $installation
    Invoke-Native $node.Source @((Join-Path $source 'scripts/start-development.mjs'))
    $env:ORE_DATABASE_DEFAULT = 'repository'
    Invoke-Native $node.Source @((Join-Path $PSScriptRoot 'portable-launch.mjs'),$installation,$source,'--working-tree')
    exit 0
} catch { [Console]::Error.WriteLine('ORE: ' + $_.Exception.Message); exit 1 }
finally { if ($lease) { $lease.Dispose() } }
