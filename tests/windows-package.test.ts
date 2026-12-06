import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, existsSync, cpSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { inventory, omitDependencyDeclarations } from '../scripts/release/stage.mjs';
import { activatePreparedWindowsPackage, installWindowsPackage, prepareWindowsPackage, verifyWindowsPackage } from '../scripts/release/windows-package-install.mjs';
import { launcherVersion } from '../scripts/release/windows-launcher-version.mjs';
import { pruneDevelopmentBuilds, pruneWindowsBuilds } from '../scripts/release/build-retention.mjs';

const roots: string[] = [];
const commit = 'a'.repeat(40), nextCommit = 'b'.repeat(40);
const runtime = 'node-v24.19.0-win32-x64';
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
 const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ORE-package-publication-'))); roots.push(root);
 const home = join(root, 'home'); mkdirSync(home);
 for (const directory of ['data', 'languages']) { mkdirSync(join(home, directory)); writeFileSync(join(home, directory, 'retained'), 'synthetic private content'); }
 for (const file of ['.env', 'database-location.json', 'launcher-settings.json', 'updates-paused']) writeFileSync(join(home, file), 'retained '+file);
 function packageFor(sha = commit, node = runtime) {
  const payload = join(root, 'payload-'+sha), id = `release-${sha.slice(0, 12)}-12345678-abcd-abcd-abcd-123456789abc`;
  for (const directory of ['data', 'languages', 'cache', 'logs', `app/${id}/scripts/release`, `runtime/${node}`, `recovery/${id}`]) mkdirSync(join(payload, directory), { recursive: true });
  const selection = `${id}\n${node}\n`;
  writeFileSync(join(payload, 'current'), selection); writeFileSync(join(payload, 'recovery/current'), selection);
  for (const file of ['start.command', 'recover.command', 'recover-app.bat', 'start-windows.ps1', 'recover-windows.ps1', 'windows-common.ps1', 'windows-snapshot.ps1', 'windows-package-lock.ps1', 'windows-package.ps1', 'windows-standalone-common.ps1', 'README.md', 'LICENSE']) writeFileSync(join(payload, file), 'synthetic '+file);
  writeFileSync(join(payload, 'app', id, 'build-info.json'), JSON.stringify({ commit: sha, platform: 'win32', arch: 'x64', kind: 'release' }));
  writeFileSync(join(payload, 'runtime', node, 'node.exe'), 'synthetic runtime');
  for (const tools of [join(payload, 'app', id, 'scripts/release'), join(payload, 'recovery', id)]) {
   writeFileSync(join(tools, 'windows-package-protocol'), '2\n'); writeFileSync(join(tools, 'windows-package-launcher.ps1'), 'synthetic helper');
  }
  const seal = () => writeFileSync(join(payload, 'checksums.json'), JSON.stringify(inventory(payload).filter(file => file.path !== 'checksums.json')));
  seal(); return { payload, id, selection, seal };
 }
 return { root, home, packageFor };
}

describe('Windows package verification and atomic code publication', () => {
 it.skipIf(process.platform !== 'win32').each(['latest','fixed'] as const)('repairs the same published selection after a failed attempt in %s mode while preserving saved files', (mode) => {
  const f = fixture(), pkg = f.packageFor(), stage = join(f.home, 'cache/repair-test');
  const app = join(f.home, 'app', pkg.id), node = join(f.home, 'runtime',runtime,'node.exe');
  const helper = join(app, 'scripts/release/windows-package-launcher.ps1');
  const recovery = join(f.home,'recovery',pkg.id,'windows-package-launcher.ps1');
  const metadata=join(pkg.payload,'app',pkg.id,'build-info.json');
  const info=JSON.parse(readFileSync(metadata,'utf8'));
  writeFileSync(metadata,JSON.stringify({...info,node:'24.19.0'}));
  pkg.seal();
  mkdirSync(stage, { recursive: true });
  const archive = join(f.root,'original-payload');
  cpSync(pkg.payload,archive,{recursive:true});
  cpSync(archive,join(stage,'payload'),{recursive:true});
  installWindowsPackage(pkg.payload, f.home, commit);
  if (mode === 'latest') rmSync(join(app,'build-info.json'));
  rmSync(helper);
  writeFileSync(node,'damaged shared runtime');
  writeFileSync(recovery,'damaged recovery helper');
  if (mode === 'latest') rmSync(join(f.home,'updates-paused'));
  writeFileSync(join(f.home,'working'),pkg.selection);
  const probe = join(f.root,'repair.ps1');
  writeFileSync(probe, `$ErrorActionPreference='Stop'
$batch=[IO.File]::ReadAllText((Resolve-Path ORE-launcher.bat),[Text.Encoding]::UTF8)
$marker='# ORE_POWERSHELL_PAYLOAD'
$start=$batch.LastIndexOf($marker)+$marker.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$Installation=$env:ORE_TEST_HOME; $LauncherVersion=100
function Show-OreMessage { }
function Get-OreMessage($id) { return $id }
function Write-OreDiagnostic { }
function New-OrePackageStage { return $env:ORE_TEST_STAGE }
function Remove-OrePackageStage { }
function Read-OreChoice($title,$primary,$options) {
    if ($options[0].Action -eq 'menuAvailable') { return $options[0] }
    $repair=$options | Where-Object Action -eq 'repair'
    if (!$repair) { throw 'No repair action for the damaged selected release.' }
    return $repair
}
function Expand-OreRelease($release,$stage) {
    $payload=Join-Path $stage 'payload'
    Test-OrePackageFiles $payload
    return Get-OreSelection $payload
}
$worker=[PowerShell]::Create()
$null=$worker.AddScript({param($commit) @{Name='Published build';Date='2026-01-01';Status='menuAvailable';Release=@{Commit=$commit;MinimumLauncherVersion=1}}}).AddArgument($env:ORE_TEST_COMMIT)
$request=@{Worker=$worker;Async=$worker.BeginInvoke();Stop=(New-Object Threading.CancellationTokenSource); NamesReady=(New-Object Threading.ManualResetEventSlim); Stage=$env:ORE_TEST_STAGE}
$held=$null
try {
    if ($env:ORE_TEST_HOLD) { $held=[IO.File]::Open($env:ORE_TEST_HOLD,'Open','Read','Read') }
    Select-OrePublishedVersion @(Get-OreLocalVersions) $request
} finally { if ($held) { $held.Dispose() }; $worker.Dispose() }
`);
  const run = (hold = '') => spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',probe],{
   encoding:'utf8',timeout:30000,
   env:{...process.env, ORE_TEST_HOME:f.home, ORE_TEST_STAGE:stage, ORE_TEST_COMMIT:commit, ORE_TEST_HOLD:hold},
  });
  const result = run(node);
  expect(result.status).not.toBe(0);
  expect(existsSync(helper),result.stdout+result.stderr).toBe(true);
  expect(readFileSync(helper,'utf8')).toBe('synthetic helper');
  expect(readFileSync(node,'utf8')).toBe('damaged shared runtime');
  expect(readFileSync(join(f.home,'current'),'utf8')).toBe(pkg.selection);
  // A retry receives a fresh verified copy even after an earlier file was repaired.
  cpSync(archive,join(stage,'payload'),{recursive:true});
  const complete = run();
  expect(complete.status,complete.stderr).toBe(0);
  expect(readFileSync(node,'utf8')).toBe('synthetic runtime');
  expect(readFileSync(helper,'utf8')).toBe('synthetic helper');
  expect(readFileSync(recovery,'utf8')).toBe('synthetic helper');
  for (const pointer of ['current','working','recovery/current']) expect(readFileSync(join(f.home,pointer),'utf8')).toBe(pkg.selection);
  expect(existsSync(join(f.home,'updates-paused'))).toBe(mode === 'fixed');
  expect(readFileSync(join(f.home,'data/retained'),'utf8')).toBe('synthetic private content');
  expect(readFileSync(join(f.home,'recover-app.bat'),'utf8')).toBe('synthetic recover-app.bat');
  expect(readFileSync(join(f.home,'.env'),'utf8')).toBe('retained .env');
 },65000);
 it.skipIf(process.platform !== 'win32').each(['matching','newer toolkit','other runtime','damaged pointer'] as const)('repairs Windows root recovery commands only for the owning build and runtime (%s)', (owner) => {
  const f=fixture(), installed=f.packageFor();
  const stage=join(f.home,'cache','repair'), payload=join(stage,'payload');
  cpSync(installed.payload,payload,{recursive:true});
  installWindowsPackage(installed.payload,f.home,commit);
  const wrapper=join(f.home,'recover-app.bat'), helper=join(f.home,'windows-common.ps1');
  if (owner === 'matching') {
   rmSync(wrapper);
   writeFileSync(helper,'damaged root helper');
  } else if (owner === 'newer toolkit') {
   const newer=f.packageFor(nextCommit);
   writeFileSync(join(newer.payload,'recover-app.bat'),'newer recovery entry');
   writeFileSync(join(newer.payload,'windows-common.ps1'),'newer recovery helper');
   newer.seal();
   installWindowsPackage(newer.payload,f.home,nextCommit);
   // A guarded pin selects the older application and retains the newer toolkit.
   writeFileSync(join(f.home,'current'),installed.selection);
  } else {
   const selection=owner === 'other runtime' ? installed.selection.replace(runtime,'node-v24.20.0-win32-x64') : 'incomplete';
   writeFileSync(join(f.home,'recovery','current'),selection);
   writeFileSync(wrapper,'retained recovery entry');
   writeFileSync(helper,'retained recovery helper');
  }
  const recoveryPointer=readFileSync(join(f.home,'recovery/current'),'utf8');
  const retained=['recover.command','README.md','personal.ps1'];
  for (const file of retained) writeFileSync(join(f.home,file),'retained '+file);
  const run=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','RemoteSigned','-Command',`
$ErrorActionPreference='Stop'
$batch=[IO.File]::ReadAllText((Resolve-Path ORE-launcher.bat),[Text.Encoding]::UTF8)
$marker='# ORE_POWERSHELL_PAYLOAD'
$start=$batch.LastIndexOf($marker)+$marker.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$Installation=$env:ORE_TEST_HOME
function Show-OreMessage { }
function Expand-OreRelease($release,$stage) {
    $payload=Join-Path $stage 'payload'
    Test-OrePackageFiles $payload
    return Get-OreSelection $payload
}
Restore-OrePublishedVersion (Get-OreSelection $Installation) @{Commit=$env:ORE_TEST_COMMIT} $env:ORE_TEST_STAGE
`],{env:{...process.env,ORE_TEST_HOME:f.home,ORE_TEST_STAGE:stage,ORE_TEST_COMMIT:commit},encoding:'utf8',timeout:20000});
  expect(run.status,run.stdout+run.stderr).toBe(0);
  if (owner === 'matching') {
   expect(existsSync(wrapper),'missing recovery entry after repair').toBe(true);
   expect(readFileSync(wrapper,'utf8')).toBe('synthetic recover-app.bat');
   expect(readFileSync(helper,'utf8')).toBe('synthetic windows-common.ps1');
  } else {
   const prefix=owner === 'newer toolkit' ? 'newer' : 'retained';
   expect(readFileSync(wrapper,'utf8')).toBe(prefix+' recovery entry');
   expect(readFileSync(helper,'utf8')).toBe(prefix+' recovery helper');
  }
  for (const file of retained) expect(readFileSync(join(f.home,file),'utf8')).toBe('retained '+file);
  expect(readFileSync(join(f.home,'current'),'utf8')).toBe(installed.selection);
  expect(readFileSync(join(f.home,'recovery/current'),'utf8')).toBe(recoveryPointer);
 },25000);
 it.skipIf(process.platform !== 'win32').each(['latest','fixed'] as const)('blocks an installed selection below its launcher minimum before live startup in %s mode', (mode) => {
  const f = fixture(), installed = f.packageFor();
  installWindowsPackage(installed.payload, f.home, commit);
  const tools=join(f.home,'app',installed.id,'scripts/release');
  writeFileSync(join(tools,'windows-launcher-version.mjs'),'export const minimumLauncherVersion = 6;\n');
  writeFileSync(join(f.home,'.ore-installation'),'ORE-installation:1\n');
  writeFileSync(join(f.home,'.env'),'');
  if (mode === 'latest') rmSync(join(f.home,'updates-paused'));
  const started=join(f.root,'started');
  const helper=join(tools,'windows-package-launcher.ps1');
  const source=readFileSync(resolve('scripts/release/windows-package-launcher.ps1'),'utf8');
  const output=source.replace('# The installed helper owns the lease',`function Test-OreInstalled { }
function Invoke-OreProcess { [IO.File]::WriteAllText($env:ORE_TEST_STARTED,''); return 0 }
# The installed helper owns the lease`);
  writeFileSync(helper,output);
  const result=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',helper,'-Installed','-Installation',f.home,'-Invoking',f.root,'-Language','en','-LauncherVersion','5'],{
   encoding:'utf8', timeout:20000,env:{...process.env,ORE_TEST_STARTED:started,ORE_SKIP_UPDATE:'0',ORE_NO_PAUSE:'1'},
  });
  expect(existsSync(started),result.stdout+result.stderr).toBe(false);
  expect(result.status).toBe(1);
  expect(result.stdout).toMatch(/launcher.*6/iu);
  expect(readFileSync(join(f.home,'current'),'utf8')).toBe(installed.selection);
 },25000);
 it.skipIf(process.platform !== 'win32').each([
  { name: 'a clean shutdown', status: 0, message: 'ORE stopped.' },
  { name: 'startup cancellation', status: 1, message: 'Cancelled. Run the launcher again to retry.' },
  { name: 'a shutdown failure', status: 42, message: 'Synthetic server shutdown failed.' },
 ])('preserves the foreground process result for $name when the helper observes Ctrl+C first', ({ status, message }) => {
  const f = fixture(), installed = f.packageFor();
  installWindowsPackage(installed.payload, f.home, commit);
  writeFileSync(join(f.home, '.ore-installation'), 'ORE-installation:1\n');
  writeFileSync(join(f.home, '.env'), '');
  const app = join(f.home, 'app', installed.id), tools = join(app, 'scripts/release');
  const helper = join(tools, 'windows-package-launcher.ps1');
  const interrupt = join(f.root, 'interrupt'), observed = join(f.root, 'observed');
  writeFileSync(join(tools,'windows-launcher-version.mjs'),'export const minimumLauncherVersion = 1;\n');
  for (const name of ['windows-install-verify.mjs', 'application-assets.mjs']) cpSync(resolve('scripts/release', name), join(tools, name));
  cpSync(process.execPath, join(f.home, 'runtime', runtime, 'node.exe'));
  writeFileSync(join(app, 'build-info.json'), JSON.stringify({ kind: 'release', commit, schema: 1, node: process.versions.node, platform: process.platform, arch: process.arch }));
  for (const path of ['dist/server/server/main.js', 'dist/server/server/picture-worker.js', 'dist/client/index.html', 'migrations/0014_library_sorting.sql']) {
   mkdirSync(join(app, path, '..'), { recursive: true });
   writeFileSync(join(app, path), '');
  }
  writeFileSync(join(app, 'manifest.json'), JSON.stringify({ files: inventory(app) }));
  writeFileSync(join(tools, 'portable-launch.mjs'), `
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
writeFileSync(${JSON.stringify(interrupt)}, '');
while (!existsSync(${JSON.stringify(observed)})) await delay(10);
console.log(${JSON.stringify(message)});
process.exitCode = ${status};
`);
  // Supply cancellation to the helper before letting the foreground process exit.
  const body = '# The installed helper owns the lease';
  const code = readFileSync(resolve('scripts/release/windows-package-launcher.ps1'), 'utf8');
  writeFileSync(helper, code.replace(body, `function Test-OreCancellation {
    if (![OreCancellation]::IsCancelled -and [IO.File]::Exists($env:ORE_TEST_WINDOW_INTERRUPT)) {
        [OreCancellation]::Cancel()
        [IO.File]::WriteAllText($env:ORE_TEST_WINDOW_OBSERVED,'')
    }
    return [OreCancellation]::IsCancelled
}\n${body}`));
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', helper, '-Installed', '-Installation', f.home, '-Invoking', f.root, '-Language', 'en','-LauncherVersion','1'], {
   encoding: 'utf8', timeout: 20000,
   env: { ...process.env, ORE_NO_PAUSE: '1', ORE_TEST_WINDOW_INTERRUPT: interrupt, ORE_TEST_WINDOW_OBSERVED: observed },
  });
  const logs = join(f.home, 'logs');
  const report = existsSync(logs) ? readdirSync(logs).map(name => readFileSync(join(logs, name), 'utf8')).join('\n') : '';
  expect(existsSync(observed), result.stdout+result.stderr+report).toBe(true);
  expect(result.status, result.stdout+result.stderr).toBe(status);
  expect(result.stdout.trimEnd().split(/\r?\n/u).at(-1)).toBe(message);
  expect(result.stderr).toBe('');
  expect(readdirSync(logs)).toHaveLength(1);
  expect(report).not.toContain('OperationCanceledException');
 }, 25000);
 it.skipIf(process.platform !== 'win32')('an older batch declines a new installation before requesting package bytes', () => {
  const f = fixture(), entry = join(f.root, 'ORE-launcher.bat'), requests = join(f.root, 'requests.txt');
  const min = launcherVersion + 1;
  const tag = 'build-'+commit;
  const archive = 'ORE-windows-x64.zip';
  const assets = [archive, archive+'.sha256', 'ORE-windows-x64.json'].map(name => ({
   name, state: 'uploaded', browser_download_url: `https://github.com/olegpro171/Open-Roleplay-Engine/releases/download/${tag}/${name}`,
  }));
  writeFileSync(join(f.root,'latest.json'), JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets }));
  writeFileSync(join(f.root,'descriptor.json'), JSON.stringify({
   formatVersion: 2, platform: 'win32', arch: 'x64', launcherProtocol: 2, commit, archive,
   sha256: 'a'.repeat(64), bytes: 1, minimumLauncherVersion: min,
  }));
  const override = `function Get-OreHttps([string]$Url,[string]$Output,[int]$Seconds) {
    [IO.File]::AppendAllText($env:ORE_TEST_VERSION_REQUESTS,$Url+[Environment]::NewLine)
    $name = if ($Url.EndsWith('/releases/latest')) { 'latest.json' }
    elseif ($Url.EndsWith('/ORE-windows-x64.json')) { 'descriptor.json' }
    else { throw 'Unexpected download in the version gate test.' }
    [IO.File]::Copy((Join-Path $env:ORE_TEST_VERSION_ROOT $name),$Output)
}`;
  const batch = readFileSync(resolve('ORE-launcher.bat'), 'utf8');
  writeFileSync(entry, batch.replace('# Bootstrap contract 2.', override+'\n# Bootstrap contract 2.').replaceAll(/\r?\n/gu, '\r\n'));
  const result = spawnSync('cmd.exe', ['/d', '/s', '/c', '""%ORE_TEST_VERSION_BATCH%""'], {
   cwd: f.root, windowsVerbatimArguments: true, encoding: 'utf8', timeout: 20000,
   env: { ...process.env, ORE_TEST_VERSION_ROOT: f.root, ORE_TEST_VERSION_BATCH: entry, ORE_TEST_VERSION_REQUESTS: requests, ORE_NO_PAUSE: '1', ORE_SKIP_UPDATE: '0' },
  });
  expect(result.status, result.stdout+result.stderr).toBe(1);
  expect(result.stdout).toMatch(new RegExp(`(?:version|версии) ${min}\\b`, 'u'));
  expect(result.stdout).toContain('https://github.com/olegpro171/Open-Roleplay-Engine/releases/latest');
  expect(readFileSync(requests, 'utf8').trim().split(/\r?\n/u)).toEqual([
   'https://api.github.com/repos/olegpro171/Open-Roleplay-Engine/releases/latest',
   assets[2].browser_download_url,
  ]);
  expect(existsSync(join(f.root, 'ORE-internal/current'))).toBe(false);
 }, 25000);
 it('omits dependency declarations while retaining JavaScript, maps and notices', () => {
  const f = fixture(), modules = join(f.root, 'node_modules/package'), nested = join(modules,'lib');
  mkdirSync(nested, { recursive: true });
  for (const file of ['index.js', 'index.d.ts', 'LICENSE', 'lib/index.cjs', 'lib/index.cjs.map', 'lib/index.d.cts', 'lib/index.d.mts']) writeFileSync(join(modules, file), file);
  omitDependencyDeclarations(modules);
  expect(inventory(modules).map(file => file.path)).toEqual(['LICENSE', 'index.js', 'lib/index.cjs', 'lib/index.cjs.map']);
 });
 it.skipIf(process.platform !== 'win32')('walks long ordinary paths and rejects nested junctions without following them', () => {
  const f = fixture(), directory = join(f.root, 'tree'), nested = join(directory, 'nested'), outside = join(f.root, 'outside');
  const longPath = join(nested, 'a'.repeat(110), 'b'.repeat(110), 'story.txt');
  mkdirSync(join(longPath, '..'), { recursive: true });
  mkdirSync(outside); writeFileSync(longPath, 'Synthetic story');
  const run = () => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-Command', "$ErrorActionPreference='Stop'; . $env:ORE_ZIP_TOOLS; Get-OreLongFiles $env:ORE_PACKAGE_DIRECTORY"], {
   encoding: 'utf8', timeout: 15000, env: { ...process.env, ORE_ZIP_TOOLS: resolve('scripts/release/windows-snapshot.ps1'), ORE_PACKAGE_DIRECTORY: directory },
  });
  const ordinary = run(); expect(ordinary.status, ordinary.stderr).toBe(0);
  expect(ordinary.stdout.trim()).toBe(longPath);
  const link = join(nested, 'junction');
  symlinkSync(outside, link, 'junction');
  try {
   const escaped = run(); expect(escaped.status).not.toBe(0);
   expect(escaped.stderr).toMatch(/Reparse point/u);
  } finally { rmSync(link, { force: true }); }
 });
 it.skipIf(process.platform !== 'win32').each([1, 2])('validates a native inventory with %i files and rejects corruption and malformed inventories', count => {
  const f = fixture(), directory = join(f.root, 'inventory'); mkdirSync(directory);
  for (let index = 0; index < count; index++) writeFileSync(join(directory, `story-${index}.txt`), 'Synthetic saved story');
  const records = inventory(directory), checksumFile = join(directory, 'checksums.json');
  const save = (value: unknown) => writeFileSync(checksumFile, JSON.stringify(value));
  const run = () => {
   const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-Command', "$ErrorActionPreference='Stop'; . $env:ORE_ZIP_TOOLS; . $env:ORE_PACKAGE_TOOLS; Test-OrePackageFiles $env:ORE_PACKAGE_DIRECTORY"], {
    encoding: 'utf8', timeout: 10000, env: { ...process.env, ORE_ZIP_TOOLS: resolve('scripts/release/windows-snapshot.ps1'), ORE_PACKAGE_TOOLS: resolve('scripts/release/windows-package.ps1'), ORE_PACKAGE_DIRECTORY: directory },
   });
   expect(result.error, result.stdout+result.stderr).toBeUndefined();
   return result;
  };
  save(records);
  const valid = run(); expect(valid.status, valid.stdout+valid.stderr).toBe(0);
  writeFileSync(join(directory, 'story-0.txt'), 'Changed content');
  const changed = run(); expect(changed.status).not.toBe(0); expect(changed.stderr).toContain('Package file checksum mismatch');
  writeFileSync(join(directory, 'story-0.txt'), 'Synthetic saved story');
  writeFileSync(join(directory, 'unlisted.txt'), 'Unexpected content');
  const unlisted = run(); expect(unlisted.status).not.toBe(0); expect(unlisted.stderr).toContain('Unlisted package files');
  rmSync(join(directory, 'unlisted.txt'));
  for (const invalid of [records[0], [], [records], [...records, records[0]], records.map(record => ({ ...record, bytes: '21' }))]) {
   save(invalid);
   const rejected = run(); expect(rejected.status, JSON.stringify(invalid)+'\n'+rejected.stderr).not.toBe(0); expect(rejected.stderr).toMatch(/Invalid package file (inventory|record)/u);
  }
  expect(readFileSync(join(directory, 'story-0.txt'), 'utf8')).toBe('Synthetic saved story');
 }, 30000);
 it.skipIf(process.platform !== 'win32')('exports a ZIP that the strict native extractor accepts, preserving Unicode files and empty mutable directories', () => {
  const f = fixture(), p = f.packageFor(), app = join(p.payload, 'app', p.id);
  mkdirSync(join(app, 'nested'));
  writeFileSync(join(app, 'nested/story 漢.txt'), 'Synthetic Unicode story');
  writeFileSync(join(app, 'README.md'), 'Synthetic instructions'); writeFileSync(join(app, 'LICENSE'), 'Synthetic license');
  writeFileSync(join(app, 'manifest.json'), JSON.stringify({ commit, kind: 'release', platform: 'win32', arch: 'x64', files: inventory(app) }));
  writeFileSync(join(p.payload, 'data/saved.sqlite'), 'private synthetic data');
  writeFileSync(join(p.payload, '.env'), 'private synthetic configuration');
  writeFileSync(join(p.payload, 'start-app.bat'), 'leftover from an earlier build');
  const output = join(f.root, 'output');
  const packed = spawnSync(process.execPath, [resolve('scripts/release/package-portable.mjs'), p.payload, output], { encoding: 'utf8' });
  expect(packed.status, packed.stdout+packed.stderr).toBe(0);
  const name = `ORE-${commit.slice(0, 12)}-release-win32-x64`, extracted = join(f.root, 'extracted');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-Command', "$ErrorActionPreference='Stop'; . $env:ORE_ZIP_TOOLS; Expand-OreZip $env:ORE_ZIP_ARCHIVE $env:ORE_ZIP_ROOT $env:ORE_ZIP_DESTINATION -LongPaths"], {
   encoding: 'utf8', env: { ...process.env, ORE_ZIP_TOOLS: resolve('scripts/release/windows-snapshot.ps1'), ORE_ZIP_ARCHIVE: join(output, name+'.zip'), ORE_ZIP_ROOT: name, ORE_ZIP_DESTINATION: extracted },
  });
  expect(result.status, result.stdout+result.stderr).toBe(0);
  expect(readFileSync(join(extracted, 'app', p.id, 'nested/story 漢.txt'), 'utf8')).toBe('Synthetic Unicode story');
  expect(inventory(extracted).filter(file => file.path !== 'checksums.json')).toEqual(JSON.parse(readFileSync(join(extracted, 'checksums.json'), 'utf8')));
  for (const directory of ['data', 'cache', 'logs', 'languages']) expect(inventory(join(extracted, directory))).toEqual([]);
  expect(existsSync(join(extracted, '.env'))).toBe(false);
  expect(existsSync(join(extracted, 'start-app.bat'))).toBe(false);
  expect(verifyWindowsPackage(extracted, commit).id).toBe(p.id);
 });
 it('installs immutable code while preserving all mutable installation state', () => {
  const f = fixture(), p = f.packageFor();
  installWindowsPackage(p.payload, f.home, commit);
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(p.selection);
  for (const file of ['.env', 'database-location.json', 'launcher-settings.json', 'updates-paused']) expect(readFileSync(join(f.home, file), 'utf8')).toBe('retained '+file);
  for (const directory of ['data', 'languages']) expect(readFileSync(join(f.home, directory, 'retained'), 'utf8')).toBe('synthetic private content');
  expect(readFileSync(join(f.home, 'recovery/current'), 'utf8')).toBe(p.selection);
 });
 it('retains the actually working selection across a forward update and reuses the identical runtime', () => {
  const f = fixture(), first = f.packageFor(); installWindowsPackage(first.payload, f.home, commit);
  writeFileSync(join(f.home, 'working'), first.selection);
  writeFileSync(join(f.home, 'start-app.bat'), 'personal script');
  const next = f.packageFor(nextCommit); installWindowsPackage(next.payload, f.home, nextCommit);
  expect(readFileSync(join(f.home, 'start-app.bat'), 'utf8')).toBe('personal script');
  expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, 'working'), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(next.selection);
  expect(existsSync(join(f.home, 'app', first.id))).toBe(true);
 });
 it('keeps dependency generations needed by working source builds and prunes superseded ones', () => {
  const { home } = fixture();
  const build = (letter: string) => {
    const suffix = '12345678-abcd-4123-8bcd-123456789abc';
    const id = `dev-${letter.repeat(12)}-${suffix}`;
    const generation = `${letter.repeat(64)}-${suffix}`;
    const modules = join(home, 'cache/development-dependencies', generation, 'node_modules');
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(modules, 'package.json'), '{}');
    const app = join(home, 'app', id);
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, 'manifest.json'), JSON.stringify({ localDevelopmentDependencies: true, files: [{ path: 'node_modules/package.json' }] }));
    symlinkSync(modules, join(app, 'node_modules'), 'junction');
    return { id, runtime, modules, pointer: `${id}\n${runtime}\n` };
  };
  const old = build('a'), previous = build('b'), current = build('c'), personal = build('d');
  writeFileSync(join(personal.modules, 'my story.sqlite'), 'synthetic saved content');
  writeFileSync(join(home, 'previous'), previous.pointer);
  writeFileSync(join(home, 'working'), current.pointer);
  pruneDevelopmentBuilds(home, current);
  expect(existsSync(old.modules)).toBe(false);
  expect(readdirSync(join(home, 'app')).sort()).toEqual([previous.id, current.id, personal.id]);
  for (const kept of [previous, current]) expect(readFileSync(join(home, 'app', kept.id, 'node_modules/package.json'), 'utf8')).toBe('{}');
  expect(readFileSync(join(personal.modules, 'my story.sqlite'), 'utf8')).toBe('synthetic saved content');
 });
 it('prunes old builds after readiness and protects rollback, a prepared update and their runtimes', () => {
  const f = fixture();
  const oldestRuntime = 'node-v24.18.0-win32-x64', candidateRuntime = 'node-v24.20.0-win32-x64';
  const oldest = f.packageFor(commit, oldestRuntime), previous = f.packageFor(nextCommit);
  const currentCommit = 'c'.repeat(40), candidateCommit = 'd'.repeat(40);
  const current = f.packageFor(currentCommit), candidate = f.packageFor(candidateCommit, candidateRuntime);
  for (const [sha, build] of [[commit, oldest], [nextCommit, previous]] as const) {
   installWindowsPackage(build.payload, f.home, sha);
   writeFileSync(join(f.home, 'working'), build.selection);
  }
  installWindowsPackage(current.payload, f.home, currentCommit);
  pruneWindowsBuilds(f.home);
  expect(readdirSync(join(f.home, 'app')).sort()).toEqual([oldest.id, previous.id, current.id]);
  expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(previous.selection);

  writeFileSync(join(f.home, 'working'), current.selection);
  const prepared = prepareWindowsPackage(candidate.payload, f.home, candidateCommit, 2);
  const unmanaged = join(f.home, 'app/personal-files'); mkdirSync(unmanaged);
  writeFileSync(join(unmanaged, 'keep'), 'unmanaged');
  symlinkSync(unmanaged, join(f.home, 'app', oldest.id, 'linked-folder'), 'junction');
  pruneWindowsBuilds(f.home);
  expect(readdirSync(join(f.home, 'app')).sort()).toEqual(['personal-files', previous.id, current.id, candidate.id]);
  expect(readdirSync(join(f.home, 'recovery')).sort()).toEqual(['current', previous.id, current.id, candidate.id]);
  expect(readdirSync(join(f.home, 'runtime')).sort()).toEqual([runtime, candidateRuntime]);
  expect(readFileSync(join(f.home, 'data/retained'), 'utf8')).toBe('synthetic private content');
  expect(readFileSync(join(unmanaged, 'keep'), 'utf8')).toBe('unmanaged');

  activatePreparedWindowsPackage(f.home, prepared, 2);
  rmSync(join(f.home, 'cache/prepared-update'), { recursive: true });
  writeFileSync(join(f.home, 'working'), candidate.selection);
  pruneWindowsBuilds(f.home);
  pruneWindowsBuilds(f.home);
  expect(readdirSync(join(f.home, 'app')).sort()).toEqual(['personal-files', current.id, candidate.id]);
  expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(current.selection);

  const newerCommit = 'e'.repeat(40);
  const newer = f.packageFor(newerCommit);
  prepareWindowsPackage(newer.payload, f.home, newerCommit, 2);
  writeFileSync(join(f.home, 'current'), current.selection);
  writeFileSync(join(f.home, 'working'), current.selection);
  pruneWindowsBuilds(f.home);
  expect(readdirSync(join(f.home, 'app')).sort()).toEqual(['personal-files', current.id]);
  expect(existsSync(join(f.home, 'recovery', candidate.id))).toBe(true);
 });
 it('prepares an update without changing any active pointers or root tools until activation', () => {
  const f = fixture(), first = f.packageFor(); installWindowsPackage(first.payload, f.home, commit);
  writeFileSync(join(f.home, 'working'), first.selection);
  // A previously distributed wrapper in an installation upgraded in place.
  const retired = join(f.home, 'start-app.bat');
  const oldBatch = ['@echo off', 'setlocal DisableDelayedExpansion',
   'powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0start-windows.ps1" %*',
   'set "ore_status=%errorlevel%"', 'if not "%ore_status%"=="0" if not defined ORE_NO_PAUSE pause',
   'exit /b %ore_status%', ''].join('\r\n');
  writeFileSync(retired, oldBatch);
  const next = f.packageFor(nextCommit), tool = 'recover-app.bat';
  writeFileSync(join(next.payload, tool), 'next tool'); next.seal();
  const prepared = prepareWindowsPackage(next.payload, f.home, nextCommit, 2);
  for (const ptr of ['current', 'recovery/current', 'working']) expect(readFileSync(join(f.home, ptr), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, tool), 'utf8')).toBe('synthetic '+tool);
  expect(existsSync(join(f.home, 'previous'))).toBe(false);
  expect(existsSync(join(f.home, 'app', next.id))).toBe(true);
  expect(() => activatePreparedWindowsPackage(f.home, prepared, 1)).toThrow('requires a newer Windows launcher');
  for (const ptr of ['current', 'recovery/current', 'working']) expect(readFileSync(join(f.home, ptr), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, tool), 'utf8')).toBe('synthetic '+tool);
  expect(readFileSync(retired, 'utf8')).toBe(oldBatch);
  activatePreparedWindowsPackage(f.home, prepared, 2);
  expect(existsSync(retired)).toBe(false);
  for (const ptr of ['current', 'recovery/current']) expect(readFileSync(join(f.home, ptr), 'utf8')).toBe(next.selection);
  for (const ptr of ['working', 'previous']) expect(readFileSync(join(f.home, ptr), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, tool), 'utf8')).toBe('next tool');
 });
 it.skipIf(process.platform !== 'win32')('keeps a prepared update for a compatible batch when launching offline with an older one', () => {
  const f = fixture(), first = f.packageFor(); installWindowsPackage(first.payload, f.home, commit);
  const next = f.packageFor(nextCommit);
  prepareWindowsPackage(next.payload, f.home, nextCommit, 2);
  const prepared = join(f.home, 'cache/prepared-update');
  const receipt = inventory(prepared);
  const check = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-Command', `
$ErrorActionPreference = 'Stop'
foreach ($script in @('windows-common.ps1','windows-snapshot.ps1','windows-standalone-common.ps1','windows-package.ps1','windows-package-session.ps1','windows-package-update.ps1')) {
 . (Join-Path $env:ORE_TEST_VERSION_TOOLS $script)
}
function Show-OreMessage($Id,$Parameters) { [Console]::WriteLine("$Id "+$Parameters.required) }
function Invoke-OreProcess { throw 'Old launcher reached activation.' }
$Installation = $env:ORE_TEST_VERSION_HOME
$script:OreReport = Join-Path $Installation 'version-test.log'
$result = Use-OrePreparedUpdate (Get-OreSelection $Installation) (Join-Path $Installation 'cache/prepared-update') 1
if ($result) { throw 'Old launcher activated a prepared update.' }
`], {
   encoding: 'utf8', timeout: 15000,
   env: { ...process.env, ORE_TEST_VERSION_HOME: f.home, ORE_TEST_VERSION_TOOLS: resolve('scripts/release') },
  });
  expect(check.status, check.stdout+check.stderr).toBe(0);
  expect(check.stdout.trim()).toBe('launcherUpdateRequired 2');
  expect(inventory(prepared)).toEqual(receipt);
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, 'recovery/current'), 'utf8')).toBe(first.selection);
 });
 it.each(['receipt corruption', 'requirement corruption', 'different base'])('leaves the selected version intact after %s', kind => {
  const f = fixture(), first = f.packageFor(); installWindowsPackage(first.payload, f.home, commit);
  const next = f.packageFor(nextCommit), prepared = prepareWindowsPackage(next.payload, f.home, nextCommit, 2);
  if (kind === 'receipt corruption') writeFileSync(join(f.home, 'cache/prepared-update/recover-app.bat'), 'changed tool');
  else if (kind === 'requirement corruption') writeFileSync(join(f.home, 'cache/prepared-update/minimum-launcher-version'), '1');
  else writeFileSync(join(f.home, 'current'), 'release-other\n'+runtime+'\n');
  const selected = readFileSync(join(f.home, 'current'), 'utf8');
  expect(() => activatePreparedWindowsPackage(f.home, prepared, 2)).toThrow(/inventory|no longer matches/u);
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selected);
  expect(readFileSync(join(f.home, 'recovery/current'), 'utf8')).toBe(first.selection);
  expect(readFileSync(join(f.home, 'recover-app.bat'), 'utf8')).toBe('synthetic recover-app.bat');
 });
 it.skipIf(process.platform !== 'win32')('finishes package publication when a short Windows sharing violation clears', () => {
  const f=fixture(), pkg=f.packageFor();
  const toolkit=join(pkg.payload,'recovery',pkg.id), denied=join(f.root,'rename-denied');
  const runner=join(f.root,'publish.mjs');
  const installer=pathToFileURL(resolve('scripts/release/windows-package-install.mjs')).href;
  // Observe the actual OS failure before releasing the Windows handle. Timing
  // a sleep against package verification would not establish a rename collision.
  writeFileSync(runner,`import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {installWindowsPackage} from ${JSON.stringify(installer)};
const nativeRename=fs.renameSync;
fs.renameSync=(source,destination)=>{
  try { return nativeRename(source,destination); }
  catch(error) {
    if(source===${JSON.stringify(toolkit)}) fs.writeFileSync(${JSON.stringify(denied)},error.code);
    throw error;
  }
};
syncBuiltinESMExports();
installWindowsPackage(${JSON.stringify(pkg.payload)},${JSON.stringify(f.home)},${JSON.stringify(commit)});
`);
  const run=spawnSync('powershell.exe',['-NoProfile','-Command',`
$ErrorActionPreference='Stop'
$handle=[IO.File]::Open($env:ORE_TEST_HELD,'Open','Read','Read')
try {
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName=$env:ORE_TEST_NODE
    $start.Arguments='"'+$env:ORE_TEST_PUBLISH+'"'
    $start.UseShellExecute=$false
    $child=[Diagnostics.Process]::Start($start)
    $deadline=[Diagnostics.Stopwatch]::StartNew()
    while (![IO.File]::Exists($env:ORE_TEST_DENIED) -and !$child.HasExited -and $deadline.Elapsed.TotalSeconds -lt 7) { $null=$child.WaitForExit(5) }
} finally { $handle.Dispose() }
try {
    if (!$child.WaitForExit(3000)) { $child.Kill(); throw 'Publisher did not stop.' }
    exit $child.ExitCode
} finally { $child.Dispose() }
`],{env:{...process.env,ORE_TEST_HELD:join(toolkit,'windows-package-launcher.ps1'),ORE_TEST_NODE:process.execPath,ORE_TEST_PUBLISH:runner,ORE_TEST_DENIED:denied},encoding:'utf8',timeout:15000});
  expect(existsSync(denied),run.stdout+run.stderr).toBe(true);
  expect(readFileSync(denied,'utf8')).toMatch(/^(EPERM|EACCES|EBUSY)$/u);
  expect(run.status,run.stdout+run.stderr).toBe(0);
  expect(readFileSync(join(f.home,'current'),'utf8')).toBe(pkg.selection);
  expect(readFileSync(join(f.home,'recovery/current'),'utf8')).toBe(pkg.selection);
  expect(readFileSync(join(f.home,'data/retained'),'utf8')).toBe('synthetic private content');
 },20000);
 it('retries an interrupted publication with complete immutable orphan directories', () => {
  const f = fixture(), p = f.packageFor();
  mkdirSync(join(f.home, 'app')); cpSync(join(p.payload, 'app', p.id), join(f.home, 'app', p.id), { recursive: true });
  installWindowsPackage(p.payload, f.home, commit);
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(p.selection);
 });
 it('preserves selection and differing existing runtime on failed publication', () => {
  const f = fixture(), p = f.packageFor(); writeFileSync(join(f.home, 'current'), 'release-retained\n'+runtime+'\n');
  mkdirSync(join(f.home, 'runtime', runtime), { recursive: true }); writeFileSync(join(f.home, 'runtime', runtime, 'node.exe'), 'different runtime');
  expect(() => installWindowsPackage(p.payload, f.home, commit)).toThrow('immutable payload differs');
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe('release-retained\n'+runtime+'\n');
  expect(readFileSync(join(f.home, 'runtime', runtime, 'node.exe'), 'utf8')).toBe('different runtime');
 });
 it('rejects changed or unlisted files before publishing any payload', () => {
  const f = fixture(), p = f.packageFor(); writeFileSync(join(p.payload, 'runtime', runtime, 'node.exe'), 'changed');
  expect(() => installWindowsPackage(p.payload, f.home, commit)).toThrow('checksums'); expect(existsSync(join(f.home, 'app'))).toBe(false);
 });
 it.each(['data/story.sqlite', '.env'])('refuses user data even with a matching package inventory: %s', file => {
  const f = fixture(), p = f.packageFor(); writeFileSync(join(p.payload, file), 'private data'); p.seal();
  expect(() => verifyWindowsPackage(p.payload, commit)).toThrow(); expect(existsSync(join(f.home, 'current'))).toBe(false);
 });
 it('rejects the retired entry and still requires the recovery batch even with matching checksums', () => {
  const f = fixture(), p = f.packageFor();
  writeFileSync(join(p.payload, 'start-app.bat'), 'retired');
  p.seal();
  expect(() => installWindowsPackage(p.payload, f.home, commit)).toThrow('Unexpected package root entry');
  rmSync(join(p.payload, 'start-app.bat'));
  rmSync(join(p.payload, 'recover-app.bat'));
  p.seal();
  expect(() => installWindowsPackage(p.payload, f.home, commit)).toThrow(/recover-app\.bat|Missing package entry/u);
  expect(existsSync(join(f.home, 'current'))).toBe(false);
 });
 it('rejects another commit and unsupported helper protocol', () => {
  const f = fixture(), p = f.packageFor();
  expect(() => verifyWindowsPackage(p.payload, nextCommit)).toThrow('identity');
  writeFileSync(join(p.payload, 'recovery', p.id, 'windows-package-protocol'), '99'); p.seal();
  expect(() => verifyWindowsPackage(p.payload, commit)).toThrow('Unsupported');
 });
});
