# Protocol 2 release packages. Resolve one release, then pin every download to it.
function Read-OreJson([string]$Path, [long]$Limit = 1MB) {
    if ((New-Object IO.FileInfo $Path).Length -gt $Limit) { throw 'Oversized release metadata.' }
    return [IO.File]::ReadAllText($Path,[Text.Encoding]::UTF8) | ConvertFrom-Json
}
function Get-OreReleaseAsset([object]$Release, [string]$Name) {
    $assets = @($Release.assets | Where-Object { $_.name -ceq $Name })
    if ($assets.Count -ne 1 -or $assets[0].state -cne 'uploaded' -or $assets[0].browser_download_url -cne ('https://github.com/olegpro171/Open-Roleplay-Engine/releases/download/'+$Release.tag_name+'/'+$Name)) { throw 'Missing or invalid release asset.' }
    return $assets[0].browser_download_url
}
function Get-OreReleaseName($Release) {
    $name = if ($Release.name -is [string]) { ($Release.name -replace '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]',' ').Trim() }
    if (!$name -or $name.Length -gt 1024) { $name = [string]$Release.tag_name -replace '[^\w.-]','' }
    return $name
}
function Save-OreReleaseName([string]$Installation, $Release, [string]$Stage) {
    if (!$Installation -or $Release.draft -ne $false -or $Release.tag_name -cnotmatch '^build-([a-f0-9]{40})\z') { return }
    $commit = $Matches[1]
    try {
        $name = Get-OreReleaseName $Release
        if ($name.Length -gt 1024) { return }
        $path = Assert-OrePath $Installation (Join-Path $Installation ('cache/release-name-'+$commit))
        $temp = Assert-OrePath $Installation (Join-Path $Stage 'release-name.tmp')
        [IO.File]::WriteAllText($temp,$name)
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($temp,$path,[NullString]::Value) }
        else { [IO.File]::Move($temp,$path) }
    } catch { Write-Verbose ('Cannot cache release title: '+$_.Exception.Message) }
}
function Test-OreLauncherAllowsUpdate([int]$LauncherVersion, [int]$MinimumVersion) {
    if ($LauncherVersion -ge $MinimumVersion) { return $true }
    Show-OreMessage 'launcherUpdateRequired' @{required=$MinimumVersion;url='https://github.com/olegpro171/Open-Roleplay-Engine/releases/latest'}
    return $false
}
function Read-OreInstalledMinimum([string]$Installation, [string]$Application) {
    $tools = Join-Path $Application 'scripts/release'
    $path = Assert-OrePath $Installation (Join-Path $tools 'windows-launcher-version.mjs')
    if (![IO.File]::Exists($path)) {
        $id = [IO.Path]::GetFileName($Application)
        foreach ($directory in @($tools,(Join-Path $Installation ('recovery/'+$id)))) {
            $helper = Assert-OrePath $Installation (Join-Path $directory 'windows-package-launcher.ps1')
            if ([IO.File]::Exists($helper) -and (New-Object IO.FileInfo $helper).Length -le 1MB -and (Test-OreVersionedHelper $helper)) {
                throw 'The versioned installation is missing its launcher requirement.'
            }
        }
        return 0 # Releases predating launcher versioning.
    }
    if ((New-Object IO.FileInfo $path).Length -gt 16KB -or [IO.File]::ReadAllText($path) -cnotmatch '(?m)^export const minimumLauncherVersion = (0|[1-9][0-9]*);\r?$') {
        throw 'Invalid installed launcher requirement.'
    }
    return [int]$Matches[1]
}
function Read-OrePreparedMinimumLauncherVersion([string]$Prepared) {
    $filename = 'minimum-launcher-version'
    $path = Join-Path $Prepared $filename
    if ((New-Object IO.FileInfo $path).Length -gt 10) { throw 'Invalid prepared launcher requirement.' }
    $value = [IO.File]::ReadAllText($path)
    [int]$minimum = 0
    if ($value -cnotmatch '^(0|[1-9][0-9]*)\z' -or ![int]::TryParse($value,[ref]$minimum)) { throw 'Invalid prepared launcher requirement.' }
    $records = Read-OreJson (Join-Path $Prepared 'checksums.json') 16KB
    $match = @($records | Where-Object { $_.path -ceq $filename })
    if ($match.Count -ne 1 -or $match[0].sha256 -cne (Get-OreHash $path)) { throw 'Prepared launcher requirement differs from its inventory.' }
    return $minimum
}
function Get-OreSelectionMinimum([string]$Installation, $Selection, $PreparedCandidate) {
    $minimum = Read-OreInstalledMinimum $Installation $Selection.Application
    # Explicit recovery can select an already prepared candidate before its
    # receipt is consumed. The published requirement also applies when pinned.
    if ($PreparedCandidate -and $Selection.Id -and $PreparedCandidate.Id -ceq $Selection.Id -and $PreparedCandidate.Runtime -ceq $Selection.Runtime) {
        $receipt = Assert-OrePath $Installation (Join-Path $Installation 'cache/prepared-update')
        Assert-OreLongTree $receipt
        $minimum = [Math]::Max($minimum,(Read-OrePreparedMinimumLauncherVersion $receipt))
    }
    return $minimum
}

function Get-OreRelease([string]$StagePath, [int]$LauncherVersion, [string]$InstalledCommit) {
    $metadata = Join-Path $StagePath 'release.json'
    Get-OreHttps 'https://api.github.com/repos/olegpro171/Open-Roleplay-Engine/releases/latest' $metadata 30
    $release = Read-OreJson $metadata
    Save-OreReleaseName $Installation $release $StagePath
    if ($InstalledCommit -and $release.tag_name -ceq ('build-'+$InstalledCommit) -and $release.draft -eq $false -and $release.prerelease -eq $false) { return }
    $descriptor = Read-OreReleaseDescriptor $StagePath $release
    if (!(Test-OreLauncherAllowsUpdate $LauncherVersion $descriptor.MinimumLauncherVersion)) { return @{Blocked=$true} }
    return $descriptor
}
function Read-OreReleaseDescriptor([string]$StagePath, $Release) {
    if ($release.draft -ne $false -or $release.prerelease -ne $false -or $release.tag_name -cnotmatch '^build-[a-f0-9]{40}$') { throw 'Invalid published release identity.' }
    $descriptorPath = Join-Path $StagePath ($release.tag_name+'.json')
    Get-OreHttps (Get-OreReleaseAsset $release 'ORE-windows-x64.json') $descriptorPath 30
    $package = Read-OreJson $descriptorPath
    if (($package.formatVersion -isnot [int] -and $package.formatVersion -isnot [long]) -or
        $package.formatVersion -notin @(1,2) -or $package.platform -cne 'win32' -or $package.arch -cne 'x64' -or $package.launcherProtocol -ne 2) {
        throw 'Unsupported Windows release package protocol/platform.'
    }
    $minimum = 0
    if ($package.formatVersion -eq 2) {
        $minimum = $package.minimumLauncherVersion
        if (($minimum -isnot [int] -and $minimum -isnot [long]) -or $minimum -lt 1 -or $minimum -gt [int]::MaxValue) {
            throw 'Invalid minimum launcher version.'
        }
    } elseif ($package.PSObject.Properties['minimumLauncherVersion']) {
        throw 'A minimum launcher version requires descriptor format 2.'
    }
    if ($package.commit -isnot [string] -or $package.commit -cnotmatch '^[a-f0-9]{40}$' -or $release.tag_name -cne ('build-'+$package.commit)) { throw 'Package commit differs from release tag.' }
    if ($package.archive -cne 'ORE-windows-x64.zip' -or $package.sha256 -isnot [string] -or $package.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid package archive identity.' }
    $integerSize = $package.bytes -is [long] -or $package.bytes -is [int]
    if (!$integerSize -or $package.bytes -lt 1 -or $package.bytes -gt 512MB) { throw 'Package size is outside supported download bounds.' }
    return @{Commit=$package.commit; Sha256=$package.sha256; Bytes=$package.bytes; MinimumLauncherVersion=$minimum; Archive=(Get-OreReleaseAsset $release 'ORE-windows-x64.zip'); Checksum=(Get-OreReleaseAsset $release 'ORE-windows-x64.zip.sha256')}
}
function Test-OrePackageFiles([string]$Directory) {
    $files = @(Get-OreLongFiles $Directory)
    # Desktop ConvertFrom-Json emits a top-level array as one pipeline object.
    # Capture that array directly; @() would wrap it in a second array.
    $records = Read-OreJson (Join-Path $Directory 'checksums.json') 16MB
    if ($records -isnot [array] -or !$records.Count -or $records.Count -gt 100000) { throw 'Invalid package file inventory.' }
    $seen = New-Object 'Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($file in $records) {
        if ($file -isnot [Management.Automation.PSCustomObject]) { throw 'Invalid package file record.' }
        $integerSize = $file.bytes -is [long] -or $file.bytes -is [int]
        if ($file.path -isnot [string] -or $file.path -match '(^/|\\|:|(^|/)\.\.?(/|$))' -or $file.path -ceq 'checksums.json' -or $file.sha256 -isnot [string] -or $file.sha256 -cnotmatch '^[a-f0-9]{64}$' -or !$seen.Add($file.path) -or $file.link -or !$integerSize -or $file.bytes -lt 0) { throw 'Invalid package file record.' }
        $path = $Directory.TrimEnd('\')+'\'+$file.path.Replace('/','\')
        if (![OreLongPaths]::Matches($Directory,$path,$file.bytes,$file.sha256)) { throw 'Package file checksum mismatch.' }
    }
    if ($files.Count -ne $records.Count+1) { throw 'Unlisted package files.' }
}
function Test-OreHeaderMarker([string]$Path, [string]$Marker, [int]$Lines) {
    # Package publication can move the inspected directory immediately after discovery.
    $reader = [IO.File]::OpenText($Path)
    try {
        for ($i = 0; $i -lt $Lines; $i++) {
            $line = $reader.ReadLine()
            if ($null -eq $line) { break }
            if ($line -ceq $Marker) { return $true }
        }
        return $false
    } finally { $reader.Dispose() }
}
function Test-OreGuardedHelper([string]$Helper) {
    return Test-OreHeaderMarker $Helper '# ORE capability: guarded-database-start' 4
}
function Get-OrePackageHelper([string]$HomePath, [string[]]$Pointers = @('current','recovery/current'), [hashtable]$Candidate) {
    # Protocol-1 source updaters never regain control of a package installation.
    $startup = !$PSBoundParameters.ContainsKey('Pointers') -and !$Candidate
    $historical = $null
    $sawGuarded = $false
    foreach ($pointer in $Pointers) {
        $selection = if ($Candidate) { $Candidate } else { Get-OreSelection $HomePath $pointer }
        if (!$selection) { continue }
        $tools = if ($pointer -eq 'recovery/current') { Join-Path $HomePath ('recovery/'+$selection.Id) } else { Join-Path $selection.Application 'scripts/release' }
        $protocol = Assert-OrePath $HomePath (Join-Path $tools 'windows-package-protocol')
        if (![IO.File]::Exists($protocol)) { continue }
        if ((New-Object IO.FileInfo $protocol).Length -gt 16 -or [IO.File]::ReadAllText($protocol).Trim() -cne '2') { throw 'Unsupported installed package protocol.' }
        $helper = Assert-OrePath $HomePath (Join-Path $tools 'windows-package-launcher.ps1')
        if (![IO.File]::Exists($helper)) { continue }
        $length = (New-Object IO.FileInfo $helper).Length
        if (!$length -or $length -gt 1MB) { continue }
        try { $guarded = Test-OreGuardedHelper $helper }
        catch [IO.IOException] { continue } catch [UnauthorizedAccessException] { continue }
        if ($guarded) { $sawGuarded = $true }
        $complete = $true
        $required = @('portable-launch.mjs','application-start.mjs','database-location.mjs','check-database.mjs','selection.mjs','application-assets.mjs','launcher-lock.mjs','launcher-messages.mjs','launcher-messages.json','windows-install-verify.mjs')
        if ($guarded) { $required += @('database-identity.sql','database-owner.cjs') }
        foreach ($name in $required) {
            $path = Assert-OrePath $HomePath (Join-Path $tools $name)
            try {
                if (![IO.File]::Exists($path) -or !(New-Object IO.FileInfo $path).Length) { $complete = $false; break }
                $readable = [IO.File]::OpenRead($path); $readable.Dispose()
            } catch [IO.IOException] { $complete = $false; break } catch [UnauthorizedAccessException] { $complete = $false; break }
        }
        if (!$complete) { continue }
        $tokens = $null; $errors = $null
        try { [Management.Automation.Language.Parser]::ParseFile($helper,[ref]$tokens,[ref]$errors) | Out-Null }
        catch [IO.IOException] { continue } catch [UnauthorizedAccessException] { continue }
        if ($errors.Count) { continue }
        if (!$startup -or $guarded) { return $helper }
        if (!$historical) { $historical = $helper }
    }
    if (!$sawGuarded) { return $historical }
}

function Assert-OreForwardRelease([string]$Commit, [string]$Target, [string]$Stage) {
    if ($Commit -cnotmatch '^[a-f0-9]{40}$') { throw 'Invalid installed release identity.' }
    if ($Commit -ceq $Target) { return }
    $comparePath = Join-Path $Stage 'compare.json'
    # GitHub includes the full changed-file list on page one, even with per_page=1.
    Get-OreHttps ('https://api.github.com/repos/olegpro171/Open-Roleplay-Engine/compare/'+$Commit+'...'+$Target+'?per_page=1&page=2') $comparePath 30
    $compare = Read-OreJson $comparePath
    if ($compare.status -cne 'ahead' -or $compare.base_commit.sha -cne $Commit -or $compare.merge_base_commit.sha -cne $Commit) { throw 'Release is not a proven forward continuation.' }
}
function Test-OreVersionedHelper([string]$Helper) {
    # Discovery has already validated the helper and bounded its size.
    return Test-OreHeaderMarker $Helper '# ORE capability: minimum-launcher-version' 3
}
function Expand-OreRelease([hashtable]$Release, [string]$Stage) {
    Show-OreMessage 'downloadingVersion'
    $checksum = Join-Path $stage 'package.sha256'
    Get-OreHttps $release.Checksum $checksum 30
    if ((New-Object IO.FileInfo $checksum).Length -gt 1KB -or [IO.File]::ReadAllText($checksum).Trim() -cne ($release.Sha256+'  ORE-windows-x64.zip')) { throw 'Release checksums disagree.' }
    $archive = Join-Path $stage 'package.zip'
    Get-OreHttps $release.Archive $archive 120 $release.Bytes
    $script:OreFailure = 'verificationFailed'
    if ((New-Object IO.FileInfo $archive).Length -ne $release.Bytes -or (Get-OreHash $archive) -cne $release.Sha256) { throw 'Package checksum/size mismatch.' }
    Show-OreMessage 'preparingVersion'
    $unpacked = Join-Path $stage 'payload'
    Expand-OreZip $archive ('ORE-'+$release.Commit.Substring(0,12)+'-release-win32-x64') $unpacked -LongPaths
    Test-OrePackageFiles $unpacked
    $candidate = Get-OreSelection $unpacked
    if (!$candidate) { throw 'Package selection is missing.' }
    $info = Read-OreJson (Join-Path $candidate.Application 'build-info.json')
    if ($info.commit -cne $release.Commit -or $info.platform -cne 'win32' -or $info.arch -cne 'x64' -or $info.kind -cne 'release') { throw 'Package identity differs from release.' }
    foreach ($pointer in @('current','recovery/current')) {
        if (!(Get-OrePackageHelper $unpacked $pointer)) { throw 'Package is missing a compatible startup or recovery helper.' }
    }
    return $candidate
}
function Install-OreRelease([hashtable]$Release, [string]$Stage, [string]$Installation, [switch]$Prepare) {
    $candidate = Expand-OreRelease $Release $Stage
    Publish-OreRelease $candidate $Release $Stage $Installation -Prepare:$Prepare
}
function Publish-OreRelease($Candidate, $Release, [string]$Stage, [string]$Installation, [switch]$Prepare) {
    $unpacked = Join-Path $Stage 'payload'
    $candidateTools = Join-Path $candidate.Application 'scripts/release'
    $script:OreFailure = 'activationFailed'
    $installer = Join-Path $candidateTools 'windows-package-install.mjs'
    $arguments = @($unpacked,$Installation,$release.Commit)
    if ($Prepare) { $arguments = @('--prepare') + $arguments + @([string]$release.MinimumLauncherVersion) }
    else { Show-OreMessage 'activatingVersion' }
    if ((Invoke-OreProcess $candidate.Node (@($installer) + $arguments) $script:OreReport) -ne 0) { throw 'Package preparation or activation failed.' }
}
