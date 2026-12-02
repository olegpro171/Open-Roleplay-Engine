import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ORE package recovery-')));
  roots.push(root);
  const home = join(root, 'ORE-internal');
  function run(script: string) {
    const setup = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
foreach ($file in @('windows-common.ps1','windows-snapshot.ps1','windows-standalone-common.ps1','windows-package-lock.ps1','windows-package-session.ps1')) {
 . ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:ORE_TEST_TOOLS $file))))
}
$Installation=$env:ORE_TEST_HOME; $Invoking=$env:ORE_TEST_ROOT
`;
    return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-EncodedCommand', Buffer.from(setup + script, 'utf16le').toString('base64')], {
      encoding: 'utf8', timeout: 25000,
      env: { ...process.env, ORE_TEST_HOME: home, ORE_TEST_ROOT: root, ORE_TEST_TOOLS: resolve('scripts/release') },
    });
  }
  return { root, home, run };
}

describe.skipIf(process.platform !== 'win32')('Windows first installation and download recovery', () => {
  it.each([
    ['guarded recovery helper', "Get-OrePackageHelper $Installation @('recovery/current')"],
    ['minimum launcher version', 'Test-OreVersionedHelper $helper'],
    ['terminal events', "Test-OreHeaderMarker (Join-Path $staged 'portable-launch.mjs') '// ORE terminal events 1' 1"],
  ])('immediately publishes and removes a package after inspecting its %s', (_, probe) => {
    const f = fixture();
    const staged = join(f.home, 'recovery/release-next');
    cpSync(resolve('scripts/release'), staged, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), 'release-next\nnode-v24.19.0-win32-x64\n');
    const outcome = f.run(`. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:ORE_TEST_TOOLS 'windows-package.ps1'))))
$staged=Join-Path $Installation 'recovery/release-next'
$helper=Join-Path $staged 'windows-package-launcher.ps1'
foreach ($attempt in 1..3) { if (!(${probe})) { throw 'Expected package capability' } }
$published=Join-Path $env:ORE_TEST_ROOT 'published'
[IO.Directory]::Move($staged,$published)
[IO.Directory]::Delete($published,$true)`);
    expect(outcome.status, outcome.stdout + outcome.stderr).toBe(0);
    expect(existsSync(staged)).toBe(false);
    expect(existsSync(join(f.root, 'published'))).toBe(false);
  });

  it('identifies a bad setting by its effective source, including with a saved web app shortcut', () => {
    const f = fixture();
    mkdirSync(f.home);
    writeFileSync(join(f.home, '.ore-installation'), 'ORE-installation:1\n');
    writeFileSync(join(f.home, '.env'), 'ORE_SKIP_UPDATE=synthetic-invalid-value\nROLEPLAY_PORT=3993\nORE_OPEN_BROWSER=0');
    const messages = `$script:OreEnvLine=1; $script:OreLanguage='en'; $OreMessages=@{}
$catalog=([IO.File]::ReadAllText((Join-Path $env:ORE_TEST_TOOLS 'launcher-messages.json')) | ConvertFrom-Json)
foreach($entry in $catalog.PSObject.Properties){ $OreMessages[$entry.Name]=@{en=$entry.Value.en; ru=$entry.Value.ru} }
`;
    const check = 'try { Initialize-OrePackageEnvironment } catch { Show-OrePackageFailure $_; exit 1 }';
    const selected = f.run(messages + `$env:ORE_SKIP_UPDATE=$null; $env:ORE_OPEN_BROWSER=$null
$env:ORE_BOOTSTRAP_FILE=(Join-Path $Invoking 'ORE-launcher.bat')
$LauncherVersion=9; $Language='en'; $StartOnly=$true
function New-OreTerminal {}
function Get-OrePackageHelper { { param([switch]$Installed,$Installation,$Invoking,$Language,$LauncherVersion); ${check} } }
function Test-OreVersionedHelper { $true }
function Get-OreBrowserSetting { @{Mode='shortcut';Shortcut=(Join-Path $env:ORE_TEST_ROOT 'app.lnk')} }
function Stop-OreShortcutWatcher { }
. ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $env:ORE_TEST_TOOLS 'windows-bootstrap.ps1'))))
`);
    expect(selected.status).toBe(1);
    expect(selected.stdout, selected.stderr).toMatch(/ORE_SKIP_UPDATE.*\.env.*line 1/u);
    expect(selected.stdout).not.toContain('synthetic-invalid-value');
    for (const [setting, value] of [['ORE_SKIP_UPDATE', 'inherited-wrong'], ['ROLEPLAY_TLS_KEY', '?:inherited-wrong']]) {
      writeFileSync(join(f.home, '.env'), 'ROLEPLAY_PORT=3993');
      const inherited = f.run(messages + `$env:${setting}='${value}'\n` + check);
      expect(inherited.status).toBe(1);
      expect(inherited.stdout).toContain(setting);
      expect(inherited.stdout).not.toMatch(/\.env|inherited-wrong/u);
    }
  });

  it('can retry first installation after termination while setting permissions, preserving unrelated existing folders', () => {
    const f = fixture();
    const unrelatedStage = f.home + '.setup-0';
    mkdirSync(unrelatedStage);
    writeFileSync(join(unrelatedStage, 'keep'), 'retain');
    const interrupted = f.run(`function Set-OrePrivate { [Environment]::Exit(91) }
Initialize-OreStandaloneHome $Installation`);
    expect(interrupted.status, interrupted.stderr).toBe(91);
    expect(existsSync(f.home)).toBe(false);
    const retry = f.run('Initialize-OreStandaloneHome $Installation');
    expect(retry.status, retry.stderr).toBe(0);
    expect(readFileSync(join(f.home, '.ore-installation'), 'utf8').trim()).toBe('ORE-installation:1');
    expect(readFileSync(join(unrelatedStage, 'keep'), 'utf8')).toBe('retain');
    expect(readdirSync(f.root).sort()).toEqual(['ORE-internal', 'ORE-internal.setup-0']);
    const other = join(f.root, 'unrelated');
    mkdirSync(other);
    writeFileSync(join(other, 'keep.txt'), 'owner data');
    const refused = f.run("Initialize-OreStandaloneHome (Join-Path $Invoking 'unrelated')");
    expect(refused.status).not.toBe(0);
    expect(readdirSync(other)).toEqual(['keep.txt']);
  });

  it('reclaims interrupted archive work on the next leased startup while preserving unmarked cache, prepared updates and saved data', () => {
    const f = fixture();
    const setup = `Initialize-OreStandaloneHome $Installation | Out-Null
$lease=Acquire-OrePackageLease $Installation
Initialize-OrePackageEnvironment
`;
    const interrupted = f.run(setup + `$stage=New-OrePackageStage
[IO.File]::WriteAllText((Join-Path $stage 'package.zip'),'partial archive')
[IO.File]::WriteAllText((Join-Path $Invoking 'previous-stage'),$stage)
[Environment]::Exit(91)`);
    expect(interrupted.status, interrupted.stderr).toBe(91);
    const stage = readFileSync(join(f.root, 'previous-stage'), 'utf8');
    expect(readFileSync(join(stage, 'package.zip'), 'utf8')).toBe('partial archive');
    const cache = join(f.home, 'cache');
    const unowned = basename(stage) === 'p01234567' ? 'p01234568' : 'p01234567';
    for (const name of [unowned, 'prepared-update']) {
      mkdirSync(join(cache, name));
      writeFileSync(join(cache, name, 'keep'), 'retain');
    }
    writeFileSync(join(f.home, 'data', 'roleplay.sqlite'), 'saved');
    const retry = f.run(setup + '$lease.Dispose()');
    expect(retry.status, retry.stderr).toBe(0);
    expect(existsSync(stage)).toBe(false);
    for (const name of [unowned, 'prepared-update']) expect(readFileSync(join(cache, name, 'keep'), 'utf8')).toBe('retain');
    expect(readFileSync(join(f.home, 'data', 'roleplay.sqlite'), 'utf8')).toBe('saved');
  });

  it('allows a progressing archive past the metadata deadline, and rejects stalled, oversized and truncated transfers', () => {
    const f = fixture();
    // Replace only HttpClientHandler. The launcher owns the real read, cancellation, progress and byte-limit logic.
    const result = f.run(`Add-Type -AssemblyName System.Net.Http
Add-Type -ReferencedAssemblies System.Net.Http -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
public class FixtureStream : MemoryStream {
    readonly int delay;
    public FixtureStream(int size,int delay) : base(new byte[size]) { this.delay=delay; }
    public override bool CanSeek { get { return false; } }
    public override async Task<int> ReadAsync(byte[] bytes,int offset,int count,CancellationToken cancel) {
        await Task.Delay(delay,cancel).ConfigureAwait(false);
        return base.Read(bytes,offset,Math.Min(1,count));
    }
}
public class FixtureHandler : HttpClientHandler {
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req,CancellationToken token) {
        string mode=req.RequestUri.AbsolutePath;
        var stream=new FixtureStream(mode=="/slow" ? 12 : mode=="/short" ? 2 : 5,
            mode=="/stalled" ? 2500 : mode=="/slow" ? 300 : 0);
        var response=new HttpResponseMessage(HttpStatusCode.OK);
        response.Content=new StreamContent(stream);
        return Task.FromResult(response);
    }
}
'@
$body=(Get-Command Get-OreHttps).Definition.Replace('New-Object Net.Http.HttpClientHandler','[FixtureHandler]::new()')
Set-Item Function:Get-OreHttps ([scriptblock]::Create($body))
function Show-OreMessage($Id,$Parameters) { if($Id -eq 'downloadProgress') { Write-Host ('progress='+$Parameters.percent) } }
$uri='https://github.com/'
Get-OreHttps ($uri+'slow') (Join-Path $Invoking 'good.zip') 1 12
foreach ($mode in @('stalled','excess','short','metadata')) {
 $failed=$false
 try {
  if($mode -eq 'metadata') { Get-OreHttps ($uri+'slow') (Join-Path $Invoking $mode) 1 }
  else { $size=if($mode -eq 'excess'){3}else{5}; Get-OreHttps ($uri+$mode) (Join-Path $Invoking $mode) 1 $size }
 } catch {
   if($mode -eq 'stalled' -and $_.Exception.Message -notlike '*timed out waiting for more bytes*'){ throw }
   $failed=$true
 }
 if(!$failed){ throw ('Unexpectedly accepted '+$mode) }
}
`);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toMatch(/progress=[1-9][0-9]?\b[\s\S]*progress=100/u);
    expect(readFileSync(join(f.root, 'good.zip'))).toHaveLength(12);
  }, 30000);
});
