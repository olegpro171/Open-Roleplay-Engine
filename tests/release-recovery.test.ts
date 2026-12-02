import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/persistence/store.js';
import { createHistoricalStory, releaseServer } from './support/release-server.js';
import { inventory } from '../scripts/release/stage.mjs';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function root() { const path = realpathSync(mkdtempSync(join(tmpdir(), 'ORE recovery-история-'))); roots.push(path); return path; }
const locationModule = JSON.stringify(pathToFileURL(resolve('scripts/release/database-location.mjs')).href);
function pickLocation(home: string, database?: string) {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { selectDatabase } from ${locationModule};
    const [home, file] = process.argv.slice(1);
    selectDatabase(home, file ? {kind:'external',path:file} : {kind:'repository'}, process.cwd(), 22);
  `, home, database ?? '']);
}
function resolveLocation(home: string, database?: string, ready = false) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `import {resolveDatabase,recordDatabaseReady} from ${locationModule}; const home=process.argv[1]; const env={ORE_DATABASE_DEFAULT:'repository',...(process.argv[2]?{ROLEPLAY_DATABASE:process.argv[2]}:{})}; const result=resolveDatabase(home,env); ${ready ? 'recordDatabaseReady(home,result);' : ''} console.log(JSON.stringify({path:result.path,mustExist:result.mustExist}));`, home, database ?? ''], { encoding: 'utf8' });
  return result;
}
function state(home: string) { return JSON.parse(readFileSync(join(home, 'database-location.json'), 'utf8')); }
function startupReports(home: string) { return readdirSync(join(home, 'logs')).map(name => readFileSync(join(home, 'logs', name), 'utf8')).join('\n'); }
function replaceRetainedAsset(app: string, server: string, code: string) {
  writeFileSync(join(app, server), code);
  const manifestFile = join(app, 'manifest.json'), manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  manifest.files.find((file: { path: string }) => file.path === server).sha256 = createHash('sha256').update(code).digest('hex');
  writeFileSync(manifestFile, JSON.stringify(manifest));
}
function recoveryFixture(standalone = false) {
  const directory = root(), home = join(directory, standalone ? 'ORE-internal' : 'ORE');
  mkdirSync(join(home, 'cache'), { recursive: true }); mkdirSync(join(home, 'data'));
  if (process.platform !== 'win32') cpSync(resolve('scripts/release/source-lease.pl'), join(home, 'source-lease.pl'));
  const runtime = `node-v${process.versions.node}-${process.platform}-${process.arch}`;
  mkdirSync(join(home, 'runtime', runtime, 'bin'), { recursive: true });
  if (standalone) cpSync(process.execPath, join(home, 'runtime', runtime, 'node.exe'));
  else if (process.platform === 'win32') linkSync(process.execPath, join(home, 'runtime', runtime, 'node.exe'));
  else symlinkSync(process.execPath, join(home, 'runtime', runtime, 'bin/node'));
  for (const id of ['release-current', 'release-previous']) {
    const app = join(home, 'app', id);
    for (const name of ['dist/client', 'dist/server/server', 'migrations', 'scripts']) mkdirSync(join(app, name), { recursive: true });
    cpSync(resolve('scripts/release'), join(app, 'scripts/release'), { recursive: true });
    // The target uses real native SQLite. Only its HTTP application is controlled.
    if (standalone) cpSync(resolve('node_modules/better-sqlite3'), join(app, 'node_modules/better-sqlite3'), { recursive: true });
    else symlinkSync(resolve('node_modules'), join(app, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(app, 'package.json'), '{"type":"module"}');
    const info = { kind: 'release', version: 'test', commit: 'a'.repeat(40), schema: 13, node: process.versions.node, platform: process.platform, arch: process.arch };
    writeFileSync(join(app, 'build-info.json'), JSON.stringify(info));
    writeFileSync(join(app, 'dist/client/index.html'), '<title>ORE</title>');
    writeFileSync(join(app, 'dist/server/server/main.js'), releaseServer);
    writeFileSync(join(app, 'dist/server/server/picture-worker.js'), '');
    writeFileSync(join(app, 'migrations/0014_library_sorting.sql'), '');
    const files = ['dist/client/index.html', 'dist/server/server/main.js', 'dist/server/server/picture-worker.js', 'migrations/0014_library_sorting.sql', 'build-info.json'].map(path => ({ path, sha256: createHash('sha256').update(readFileSync(join(app, path))).digest('hex') }));
    writeFileSync(join(app, 'manifest.json'), JSON.stringify({ ...info, runtime, files }));
  }
  const current = `release-current\n${runtime}\n`, previous = `release-previous\n${runtime}\n`;
  writeFileSync(join(home, 'current'), current); writeFileSync(join(home, 'previous'), previous);
  const path = join(home, 'data/roleplay.sqlite');
  createHistoricalStory(path, 'preserve this story');
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const environment = { ...process.env, ...env }; delete environment.ROLEPLAY_DATABASE;
    return spawnSync(process.execPath, [resolve('scripts/release/recover.mjs'), home, ...args], { encoding: 'utf8', env: { ...environment, ...env }, timeout: 20000 });
  };
  return { home, path, current, previous, run };
}

describe.skipIf(process.platform === 'win32')('portable launcher output ownership', () => {
  it.each(['reader exit', 'Ctrl+C', 'server failure during stop'] as const)('drains the running server after %s closes the presentation pipe', mode => {
    const f = recoveryFixture(), app = join(f.home, 'app/release-current');
    const controlPid = join(f.home, 'controller.pid'), serverPid = join(f.home, 'server.pid');
    const report = join(f.home, 'terminal.log'), opened = join(f.home, 'browser-opened');
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    writeFileSync(join(f.home, opener), '#!/bin/sh\n: > "$ORE_TEST_OPENED"\n', { mode: 0o700 });
    const server = mode === 'server failure during stop' ? releaseServer.replace('process.exit(0)', 'process.exit(29)') : releaseServer;
    replaceRetainedAsset(app, 'dist/server/server/main.js', `
import {writeFileSync,writeSync} from 'node:fs';
writeFileSync(${JSON.stringify(serverPid)}, String(process.pid));
process.on('exit', () => writeSync(1, 'Server finished cleanup\\n'));
${server}`);
    // Use an OS pipeline. In the first case its reader exits after "starting",
    // making the owned ready event the next failed write. In the second it
    // closes stdin before delivering Ctrl+C, as happens with the TTY presenter.
    const result = spawnSync('/bin/bash', ['-c', `
set -o pipefail
/bin/bash -c 'echo "$$" > "$1"; shift; exec "$@"' controller "$1" "$2" "$3" "$4" "$5" | {
  if [ "$6" = 'reader exit' ]; then IFS= read -r event && [ "$event" = starting ]; exit; fi
  while IFS= read -r event; do
    case "$event" in openUrl\\ *) exec 0<&-; kill -INT "$(cat "$1")"; exit;; esac
  done
  exit 3
}
`, 'fixture', controlPid, process.execPath, join(app, 'scripts/release/portable-launch.mjs'), f.home, app, mode], {
      encoding: 'utf8', timeout: 10000, env: { ...process.env, ROLEPLAY_DATABASE: f.path,
        ROLEPLAY_PORT: '0', ORE_OPEN_BROWSER: mode === 'reader exit' ? '1' : '0', ORE_LAUNCH_REPORT: report,
        ORE_LAUNCH_EVENTS: '1', PATH: f.home+':'+process.env.PATH, ORE_TEST_OPENED: opened },
    });
    const expected = { 'reader exit': 141, 'Ctrl+C': 0, 'server failure during stop': 29 };
    expect(result.status, result.stderr).toBe(expected[mode]);
    expect(existsSync(opened)).toBe(false);
    expect(result.stderr).toBe('');
    expect(readFileSync(report, 'utf8')).toContain('Server finished cleanup');
    const pid = Number(readFileSync(serverPid, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  });
});

describe('database location identity and relocation', () => {
  it('keeps an established installation path protected after selecting a different default', () => {
    const home = root(), original = join(home, 'data/roleplay.sqlite'), other = join(home, 'restored.sqlite');
    mkdirSync(join(home, 'data')); createHistoricalStory(original, 'original'); createHistoricalStory(other, 'restored');
    pickLocation(home, original);
    pickLocation(home, other);
    renameSync(original, original+'.saved');
    expect(resolveLocation(home, original).stderr).toContain('Established database is missing');
    expect(existsSync(original)).toBe(false);
  });
  it.skipIf(process.platform !== 'win32')('recognizes the same missing external Windows file with a different spelling', () => {
    const home = root(), file = join(home, 'Story.sqlite');
    writeFileSync(file, 'original'); expect(resolveLocation(home, file).status).toBe(0);
    renameSync(file, file+'.saved');
    expect(resolveLocation(home, join(home, 'STORY.sqlite')).stderr).toContain('Established database is missing');
  });
  it('keeps the selected installation database with its folder when it is copied or moved', () => {
    const directory = root(), home = join(directory, 'original'), copy = join(directory, 'copy'), moved = join(directory, 'moved');
    const file = join(home, 'data/roleplay.sqlite');
    mkdirSync(join(home, 'data'), { recursive: true }); createHistoricalStory(file, 'original');
    pickLocation(home, file);
    cpSync(home, copy, { recursive: true });
    expect(JSON.parse(resolveLocation(copy).stdout)).toEqual({ path: join(copy, 'data/roleplay.sqlite'), mustExist: true });
    renameSync(home, moved);
    const result = resolveLocation(moved);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ path: join(moved, 'data/roleplay.sqlite'), mustExist: true });
  });
  it('resolves a repository default relative to its new folder and never recreates the old path', () => {
    const directory = root(), repository = join(directory, 'before'), home = join(repository, 'ore-portable');
    mkdirSync(home, { recursive: true }); mkdirSync(join(repository, 'data'));
    const path = join(repository, 'data/roleplay.sqlite'); writeFileSync(path, 'Synthetic existing story');
    expect(resolveLocation(home, undefined, true).status).toBe(0);
    const moved = join(directory, 'after'); renameSync(repository, moved);
    const result = resolveLocation(join(moved, 'ore-portable'));
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ path: join(moved, 'data/roleplay.sqlite'), mustExist: true });
    expect(existsSync(repository)).toBe(false); expect(readFileSync(join(moved, 'data/roleplay.sqlite'), 'utf8')).toBe('Synthetic existing story');
    expect(state(join(moved, 'ore-portable')).default).toEqual({ kind: 'repository' });
  });
  it.skipIf(process.platform === 'win32')('keeps an aliased repository database relative on recovery and protects it after disappearance', () => {
    const directory = root(), repository = join(directory, 'original'), alias = join(directory, 'shortcut');
    const home = join(repository, 'ore-development'), path = join(repository, 'data/roleplay.sqlite');
    mkdirSync(home, { recursive: true }); mkdirSync(join(repository, 'data'));
    symlinkSync(repository, alias, 'dir');
    createHistoricalStory(path, 'original');
    expect(resolveLocation(home, undefined, true).status).toBe(0);
    const aliasedFile = join(alias, 'data/roleplay.sqlite');
    pickLocation(home, aliasedFile);
    expect(state(home).default).toEqual({ kind: 'repository' });
    const copy = join(directory, 'copy'); cpSync(repository, copy, { recursive: true });
    const relocated = resolveLocation(join(copy, 'ore-development'));
    expect(JSON.parse(relocated.stdout).path).toBe(join(copy, 'data/roleplay.sqlite'));
    renameSync(path, path+'.saved');
    const before = readFileSync(join(home, 'database-location.json'));
    expect(resolveLocation(home, aliasedFile).stderr).toContain('Established database is missing');
    expect(readFileSync(join(home, 'database-location.json'))).toEqual(before);
    expect(existsSync(path)).toBe(false);
  });
  it.skipIf(process.platform === 'win32')('respects the volume’s case sensitivity when an established external file is missing', () => {
    const home = root(), original = join(home, 'Adventure.sqlite'), other = join(home, 'adventure.sqlite');
    createHistoricalStory(original, 'saved'); const caseInsensitive = existsSync(other);
    pickLocation(home, original);
    renameSync(original, original+'.saved');
    const result = resolveLocation(home, other);
    if (caseInsensitive) expect(result.stderr).toContain('Established database is missing');
    else expect(JSON.parse(result.stdout).mustExist).toBe(false);
    expect(existsSync(original)).toBe(false);
  });
  it('blocks a disappeared established external database but permits first-time explicit creation', () => {
    const directory = root(), home = join(directory, 'ORE'), external = join(directory, 'external.sqlite'); mkdirSync(home);
    const first = resolveLocation(home, external); expect(first.status).toBe(0); expect(JSON.parse(first.stdout).mustExist).toBe(false); expect(existsSync(external)).toBe(false);
    writeFileSync(external, 'Established synthetic data'); expect(resolveLocation(home, external, true).status).toBe(0);
    renameSync(external, external+'.retained');
    const missing = resolveLocation(home, external); expect(missing.status).not.toBe(0); expect(missing.stderr).toContain('Established database is missing');
    expect(existsSync(external)).toBe(false); expect(readFileSync(external+'.retained', 'utf8')).toBe('Established synthetic data');
  });
  it('stops ambiguous moved legacy metadata and supports explicit selection of the moved existing database', () => {
    const directory = root(), repository = join(directory, 'moved'), home = join(repository, 'ore-portable'); mkdirSync(home, { recursive: true }); mkdirSync(join(repository, 'data'));
    const missing = join(directory, 'original/data/roleplay.sqlite'); writeFileSync(join(home, 'database-path.txt'), missing+'\n');
    createHistoricalStory(join(repository, 'data/roleplay.sqlite'), 'Moved saved story');
    const before = resolveLocation(home); expect(before.status).not.toBe(0); expect(before.stderr).toContain('Legacy database path is ambiguous'); expect(existsSync(missing)).toBe(false);
    pickLocation(home);
    const after = resolveLocation(home); expect(after.status, after.stderr).toBe(0); expect(JSON.parse(after.stdout).path).toBe(join(repository, 'data/roleplay.sqlite'));
  });
  it('does not recreate a disappeared legacy default database', () => {
    const directory = root(), home = join(directory, 'ore-portable'); mkdirSync(home);
    const missing = join(directory, 'data/roleplay.sqlite');
    writeFileSync(join(home, 'database-path.txt'), missing+'\n');
    const result = resolveLocation(home);
    expect(result.status).not.toBe(0); expect(result.stderr).toContain('Established database is missing');
    expect(existsSync(missing)).toBe(false);
  });
  it('uses fileMustExist at the SQLite opening boundary even if an established file disappears after resolution', () => {
    const path = join(root(), 'missing-parent/saved.sqlite');
    expect(() => new Store(path, undefined, { mustExist: true })).toThrow();
    expect(existsSync(path)).toBe(false); expect(existsSync(join(path, '..'))).toBe(false);
  });
  it.skipIf(process.platform === 'win32')('recovers the metadata lease after an abrupt exit without discarding a live writer', () => {
    const home = root(), path = join(home, 'story.sqlite');
    createHistoricalStory(path, 'retain this chat'); pickLocation(home, path);
    const before = readFileSync(join(home, 'database-location.json'));
    const crash = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { resolveDatabase } from ${locationModule};
      const home = process.argv[1];
      resolveDatabase(home, {}, true, () => {
        try { resolveDatabase(home); } catch (error) {
          if (error.message.includes('Another launcher owns database-location.lock')) process.kill(process.pid, 'SIGKILL');
        }
        process.exit(2);
      });
    `, home]);
    expect(crash.signal).toBe('SIGKILL');
    const retried = resolveLocation(home);
    expect(retried.status, retried.stderr).toBe(0);
    expect(JSON.parse(retried.stdout)).toEqual({ path, mustExist: true });
    expect(readFileSync(join(home, 'database-location.json'))).toEqual(before);
  });
  it('rejects a concurrent database metadata writer without removing its lock or replacing known locations', () => {
    const home = root(); expect(resolveLocation(home).status).toBe(0);
    const before = readFileSync(join(home, 'database-location.json'));
    mkdirSync(join(home, 'cache/database-location.lock'));
    const blocked = resolveLocation(home, join(home, 'other.sqlite'));
    expect(blocked.status).not.toBe(0); expect(blocked.stderr).toContain('Another launcher owns database-location.lock');
    expect(readFileSync(join(home, 'database-location.json'))).toEqual(before); expect(existsSync(join(home, 'cache/database-location.lock'))).toBe(true);
  });
});

describe('explicit application recovery', () => {
  it.skipIf(process.platform !== 'win32')('selects a database with the installed recovery command after its matching application has been pruned', () => {
    const f = recoveryFixture(true), restored = join(f.home, 'data/restored.sqlite'), wrong = join(f.home, 'notes.db');
    const retained = join(f.home, 'recovery/release-previous');
    mkdirSync(retained, { recursive: true }); cpSync(resolve('scripts/release'), retained, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), f.previous);
    writeFileSync(join(f.home, '.ore-installation'), 'ORE-installation:1\n');
    cpSync(resolve('scripts/release/installed-entries/recover-app.bat.in'), join(f.home, 'recover-app.bat'));
    for (const file of ['recover-windows.ps1','windows-common.ps1','windows-snapshot.ps1','windows-package-lock.ps1','windows-standalone-common.ps1']) {
      cpSync(resolve('scripts/release', file), join(f.home, file));
    }
    createHistoricalStory(restored, 'restored story');
    const notes = new Database(wrong); notes.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY)'); notes.close();
    const before = readFileSync(wrong);
    const run = (file: string) => spawnSync('cmd.exe', ['/d','/s','/c','""%ORE_TEST_RECOVER%" --database external "%ORE_TEST_DATABASE%""'], {
      windowsVerbatimArguments: true, cwd: f.home, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, ORE_NO_PAUSE: '1', ORE_TEST_RECOVER: join(f.home, 'recover-app.bat'), ORE_TEST_DATABASE: file },
    });
    const toolkitInfo = join(f.home, 'app/release-previous/build-info.json');
    writeFileSync(toolkitInfo, JSON.stringify({ ...JSON.parse(readFileSync(toolkitInfo, 'utf8')), schema: 22 }));
    const newer = join(f.home, 'newer.sqlite'); new Store(newer).close();
    const incompatible = run(newer);
    expect(incompatible.status, incompatible.stdout+incompatible.stderr).not.toBe(0);
    expect(incompatible.stdout+incompatible.stderr).toContain('maximum 13');
    expect(existsSync(join(f.home, 'database-location.json'))).toBe(false);
    rmSync(join(f.home, 'app/release-previous'), { recursive: true });
    const picked = run(restored); expect(picked.status, picked.stdout+picked.stderr).toBe(0);
    const saved = readFileSync(join(f.home, 'database-location.json'));
    const rejected = run(wrong); expect(rejected.status, rejected.stdout+rejected.stderr).not.toBe(0);
    expect(rejected.stdout+rejected.stderr).toContain('not a recognized ORE database');
    expect(readFileSync(join(f.home, 'database-location.json'))).toEqual(saved);
    expect(readFileSync(wrong)).toEqual(before);
  }, 45000);
  it.skipIf(process.platform !== 'win32')('pins a historical archive while keeping the guarded toolkit for its next live startup', () => {
    const f = recoveryFixture(true), runtime = f.current.trim().split('\n')[1];
    const root = resolve(f.home, '..'), stage = join(f.home, 'cache/staging'), payload = join(stage, 'payload');
    const retained = join(f.home, 'recovery/release-current');
    mkdirSync(retained, { recursive: true }); cpSync(resolve('scripts/release'), retained, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), f.current);
    writeFileSync(join(f.home, 'working'), f.current);
    writeFileSync(join(f.home, '.ore-installation'), 'ORE-installation:1\n');
    writeFileSync(join(f.home, 'recover-app.bat'), 'preserve current recovery entry');
    for (const name of ['app', 'recovery', 'data', 'cache', 'logs', 'languages']) mkdirSync(join(payload, name), { recursive: true });
    cpSync(join(f.home, 'runtime'), join(payload, 'runtime'), { recursive: true });
    const app = join(payload, 'app/release-previous');
    renameSync(join(f.home, 'app/release-previous'), app);
    const tools = join(app, 'scripts/release');
    // The historical package verifier required its then-public start-app.bat.
    const files = join(tools, 'windows-package-files.mjs');
    writeFileSync(files, readFileSync(files, 'utf8').replace("['recover-app.bat']", "['start-app.bat', 'recover-app.bat']"));
    writeFileSync(join(tools, 'windows-package-launcher.ps1'), "throw 'Unprotected historical helper was invoked'");
    cpSync(tools, join(payload, 'recovery/release-previous'), { recursive: true });
    for (const file of ['start-app.bat','recover-app.bat','start.command','recover.command','start-windows.ps1','recover-windows.ps1','windows-common.ps1','windows-snapshot.ps1','windows-package-lock.ps1','windows-package.ps1','windows-standalone-common.ps1','README.md','LICENSE']) {
      writeFileSync(join(payload, file), 'historical '+file);
    }
    writeFileSync(join(payload, 'current'), f.previous); writeFileSync(join(payload, 'recovery/current'), f.previous);
    writeFileSync(join(payload, 'checksums.json'), JSON.stringify(inventory(payload)));
    const entry = join(root, 'ORE-launcher.bat');
    const overrides = `function Get-OreHttps { throw 'Offline fixture' }
function Read-OreChoice($title,$primary,$options) {
    if ($title -eq 'menuGithub') { return $options | Where-Object Action -eq 'menuAvailable' }
    return $options | Where-Object Action -eq 'pin'
}
function Start-OreCataloguePage {
    $worker=[PowerShell]::Create()
    $null=$worker.AddScript({@{Name='Older';Date='';Status='menuAvailable';Release=@{Commit='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';MinimumLauncherVersion=0}}})
    return @{Worker=$worker;Async=$worker.BeginInvoke();Stop=(New-Object Threading.CancellationTokenSource); NamesReady=(New-Object Threading.ManualResetEventSlim)}
}
function New-OrePackageStage { return $env:ORE_TEST_STAGE }
function Remove-OrePackageStage { }
function Expand-OreRelease {
    $payload=Join-Path $env:ORE_TEST_STAGE 'payload'
    Test-OrePackageFiles $payload
    return Get-OreSelection $payload
}
`;
    const batch = readFileSync('ORE-launcher.bat','utf8');
    const before = batch.lastIndexOf('# ORE_POWERSHELL_PAYLOAD') + '# ORE_POWERSHELL_PAYLOAD'.length;
    const fixture = join(root, 'pin.ps1');
    writeFileSync(fixture, '\uFEFF'+batch.slice(before,batch.indexOf('# Bootstrap contract 2.'))+overrides+`
$ErrorActionPreference='Stop'; $script:OreLanguage='en'; $Installation=$env:ORE_TEST_HOME; $script:OreReport=Join-Path $Installation 'report.txt'
$Installation=Initialize-OreStandaloneHome $Installation
$lease=Acquire-OrePackageLease $Installation
try { $env:ORE_PACKAGE_LEASE_HOME=$Installation; Select-OrePublishedVersion @() } finally { $lease.Dispose() }`);
    const pin = spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',fixture], {
      encoding:'utf8',timeout:45000,env:{...process.env,ORE_TEST_STAGE:stage,ORE_TEST_HOME:f.home},
    });
    expect(pin.status, pin.stdout+pin.stderr).toBe(0);
    expect(readFileSync(join(f.home, 'current'),'utf8')).toBe(f.previous);
    expect(readFileSync(join(f.home, 'recovery/current'),'utf8')).toBe(f.current);
    expect(readFileSync(join(f.home, 'recover-app.bat'),'utf8')).toBe('preserve current recovery entry');
    expect(existsSync(join(f.home, 'start-app.bat'))).toBe(false);
    const unrelated = join(root, 'notes.db'), notes = new Database(unrelated);
    notes.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY)'); notes.close();
    const original = readFileSync(unrelated);
    writeFileSync(entry,batch);
    const launch = spawnSync('cmd.exe',['/d','/s','/c','""%ORE_TEST_ENTRY%""'],{
      windowsVerbatimArguments:true,encoding:'utf8',timeout:20000,cwd:root,
      env:{...process.env,ORE_TEST_ENTRY:entry,ROLEPLAY_DATABASE:unrelated,ORE_NO_PAUSE:'1',ORE_OPEN_BROWSER:'0'},
    });
    expect(launch.status,launch.stdout+launch.stderr).toBe(1);
    expect(startupReports(f.home)).toContain('not a recognized ORE database');
    expect(readFileSync(unrelated)).toEqual(original);
    expect(existsSync(join(f.home, 'database-location.json'))).toBe(false);
  }, 75000);
  it.each([0, 13])('preserves the current location and an unrelated SQLite file at schema %i', version => {
    const f = recoveryFixture(true), other = join(f.home, 'notes.db');
    const db = new Database(other);
    db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO notes VALUES (1, 'personal note')");
    db.pragma(`user_version=${version}`); db.close();
    const before = readFileSync(other), location = join(f.home, 'database-location.json');
    const result = f.run(['--database', 'external', other]);
    expect(result.status, result.stderr).not.toBe(0);
    expect(existsSync(location)).toBe(false);
    expect(() => new Store(other)).toThrow(/ORE database/);
    expect(readFileSync(other)).toEqual(before);
    expect(readdirSync(f.home).filter(file => file.startsWith('notes.db'))).toEqual(['notes.db']);
  });
  it.skipIf(process.platform !== 'win32')('pins a retained version from the launcher and refuses an incompatible database without changing mode', () => {
    const f = recoveryFixture(true), managed = f.home, entry = join(managed, '..', 'ORE-launcher.bat');
    writeFileSync(join(managed, '.ore-installation'), 'ORE-installation:1\n');
    writeFileSync(join(managed, 'working'), f.current);
    mkdirSync(join(managed, 'recovery'), { recursive: true });
    cpSync(resolve('scripts/release'), join(managed, 'recovery/release-current'), { recursive: true });
    writeFileSync(join(managed, 'recovery/current'), f.current);
    const keys = join(managed, '..', 'input');
    const input = `function Read-OreChoice($Title,$Primary,$Choices,$Notice,$Focus) {
 [Console]::WriteLine("$Title $Notice")
 $queue = [IO.File]::ReadAllLines($env:ORE_MENU_TEST_KEYS)
 if (!$queue.Count) { throw 'Unexpected screen' }
 [IO.File]::WriteAllLines($env:ORE_MENU_TEST_KEYS,[string[]]@($queue | Select-Object -Skip 1))
 if ($queue[0] -eq 'back') { return (New-OreChoice '' 'back') }
 if ($queue[0] -eq 'local') { return $Choices | Where-Object { $_.Value.Id -ceq 'release-previous' } }
 return $Choices | Where-Object { $_.Action -ceq $queue[0] }
}
function Get-OreHttps { throw 'Offline fixture' }
function Read-OreDatabaseFile { return $env:ORE_MENU_TEST_DATABASE }
`;
    const batch = readFileSync('ORE-launcher.bat', 'utf8')
      .replace('# Bootstrap contract 2.', () => input+'# Bootstrap contract 2.')
      .replace('$interactive = ![Console]::IsInputRedirected -and ![Console]::IsOutputRedirected', '$interactive = $true');
    writeFileSync(entry, batch.replaceAll(/\r?\n/gu, '\r\n'));
    const database = join(managed, 'data/roleplay.sqlite'), moved = database+'.moved';
    const run = (...actions: string[]) => {
      writeFileSync(keys, actions.join('\n'));
      const result = spawnSync('cmd.exe', ['/d','/s','/c','""%ORE_MENU_TEST_ENTRY%""'], {
        windowsVerbatimArguments: true, cwd: resolve(managed, '..'), encoding: 'utf8', timeout: 30000,
        env: { ...process.env, ORE_MENU_TEST_ENTRY: entry, ORE_MENU_TEST_KEYS: keys, ORE_MENU_TEST_DATABASE: moved,
          ORE_NO_PAUSE: '1', ORE_OPEN_BROWSER: '0', ROLEPLAY_DATABASE: undefined },
      });
      expect(result.status, result.stdout+result.stderr).toBe(0);
      expect(readFileSync(keys,'utf8'), result.stdout).toBe('');
      return result.stdout;
    };
    const db = new Database(database); db.pragma('user_version=14'); db.close();
    const dbBytes = readFileSync(database);
    expect(run('manage','local','pin','back','back')).toContain("Couldn't use this database");
    expect(readFileSync(database)).toEqual(dbBytes);
    expect(readFileSync(join(managed,'current'),'utf8')).toBe(f.current);
    expect(existsSync(join(managed,'updates-paused'))).toBe(false);
    createHistoricalStory(moved, 'restored story');
    run('manage','database','back');
    expect(state(managed).default.path).toBe(moved);
    run('manage','local','pin','back');
    expect(readFileSync(join(managed,'current'),'utf8')).toBe(f.previous);
    expect(readFileSync(join(managed,'previous'),'utf8')).toBe(f.current);
    expect(existsSync(join(managed,'updates-paused'))).toBe(true);
    run('manage','latest','back');
    expect(existsSync(join(managed,'updates-paused'))).toBe(false);
    writeFileSync(join(managed,'current'), 'x'.repeat(513));
    run('manage','local','pin','back');
    expect(readFileSync(join(managed,'current'),'utf8')).toBe(f.previous);
    expect(existsSync(join(managed,'updates-paused'))).toBe(true);
  }, 90000);
  it('selects the previous startup-verified version without changing saved data and pauses automatic updates', () => {
    const f = recoveryFixture(), before = readFileSync(f.path);
    const result = f.run(['--previous']); expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(f.previous); expect(readFileSync(f.path)).toEqual(before);
    expect(existsSync(join(f.home, 'updates-paused'))).toBe(true);
    expect(f.run(['--resume-updates']).status).toBe(0); expect(existsSync(join(f.home, 'updates-paused'))).toBe(false);
  });
  it('refuses older code against a newer schema, but permits an explicitly chosen compatible restored copy', () => {
    const f = recoveryFixture(); const database = new Database(f.path); database.pragma('user_version=14'); database.close(); const before = readFileSync(f.path);
    const result = f.run(['--previous']); expect(result.status).not.toBe(0); expect(result.stderr).toContain('Database schema 14');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(f.current); expect(readFileSync(f.path)).toEqual(before); expect(existsSync(join(f.home, 'updates-paused'))).toBe(false);
    const launch = spawnSync(process.execPath, [join(f.home, 'app/release-current/scripts/release/portable-launch.mjs'), f.home], { encoding: 'utf8', env: { ...process.env, ORE_DATABASE_DEFAULT: 'installation', ROLEPLAY_DATABASE: f.path, ORE_OPEN_BROWSER: '0' } });
    expect(launch.status).toBe(1); expect(startupReports(f.home)).toContain('Database schema 14'); expect(launch.stdout).not.toContain('Local:'); expect(readFileSync(f.path)).toEqual(before);
    const restored = join(f.home, 'data/restored-copy.sqlite');
    createHistoricalStory(restored, 'older snapshot');
    const recovered = f.run(['--previous'], { ROLEPLAY_DATABASE: restored }); expect(recovered.status, recovered.stderr).toBe(0);
    expect(readFileSync(f.path)).toEqual(before); expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(f.previous);
  });
  it.skipIf(process.platform === 'win32')('refuses an occupied port before a historical server can migrate a populated file or change its location metadata', async () => {
    const f = recoveryFixture(), app = join(f.home, 'app/release-previous');
    const toolkit = join(f.home, 'recovery/release-current');
    cpSync(resolve('scripts/release'), toolkit, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), f.current);
    writeFileSync(join(f.home, 'current'), f.previous);
    const entry = join(f.home, 'start.command');
    cpSync(resolve('scripts/release/installed-entries/start.command.in'), entry);
    rmSync(join(app, 'scripts/release/application-start.mjs'));
    // A pre-bind server would enter its migration code as soon as it starts.
    const server = 'dist/server/server/main.js';
    const code = "import Database from 'better-sqlite3'; const db = new Database(process.env.ROLEPLAY_DATABASE); db.pragma('user_version = 13'); db.close(); process.exit(19);";
    replaceRetainedAsset(app, server, code);
    const path = join(root(), 'older-story.sqlite'); createHistoricalStory(path, 'survive the occupied port');
    const before = readFileSync(path); pickLocation(f.home, f.path);
    const selected = readFileSync(join(f.home, 'database-location.json'));
    const occupied = createServer();
    await new Promise<void>((ready, reject) => occupied.once('error', reject).listen(0, '127.0.0.1', ready));
    try {
      const address = occupied.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture port');
      const result = spawnSync('/bin/bash', [entry], { encoding: 'utf8', env: { ...process.env, ROLEPLAY_HOST: '127.0.0.1',
        ROLEPLAY_PORT: String(address.port), ORE_OPEN_BROWSER: '0', ROLEPLAY_DATABASE: path }, timeout: 10000 });
      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(readFileSync(path)).toEqual(before);
      expect(readFileSync(join(f.home, 'database-location.json'))).toEqual(selected);
      expect(startupReports(f.home)).toContain('occupied');
    } finally { await new Promise<void>(done => occupied.close(() => done())); }
  });
  it.skipIf(process.platform === 'win32')('applies the guarded toolkit to a complete historical payload and to caller-relative installed overrides', () => {
    const f = recoveryFixture(), app = join(f.home, 'app/release-previous');
    const toolkit = join(f.home, 'recovery/release-current');
    cpSync(resolve('scripts/release'), toolkit, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), f.current);
    const entry = join(f.home, 'start.command');
    cpSync(resolve('scripts/release/installed-entries/start.command.in'), entry);
    const oldTools = join(app, 'scripts/release');
    // Older builds had all three startup helpers but accepted arbitrary SQLite.
    rmSync(join(oldTools, 'database-identity.sql'));
    writeFileSync(join(oldTools, 'portable-launch.mjs'), 'process.exit(42);');
    const pinned = f.run(['--previous']); expect(pinned.status, pinned.stderr).toBe(0);
    const directory = root(), name = 'not my ORE.sqlite', wrong = join(directory, name);
    const db = new Database(wrong); db.exec('CREATE TABLE notes (story TEXT)'); db.close();
    pickLocation(f.home, f.path);
    const before = readFileSync(wrong), selection = readFileSync(join(f.home, 'database-location.json'));
    const env: NodeJS.ProcessEnv = { ...process.env, ROLEPLAY_PORT: 'invalid', ORE_OPEN_BROWSER: '0' };
    delete env.ROLEPLAY_DATABASE;
    for (const configFile of [false, true]) {
      if (configFile) writeFileSync(join(f.home, '.env'), 'ROLEPLAY_DATABASE='+name+'\n');
      const logs = join(f.home, 'logs'), previousLogs = new Set(existsSync(logs) ? readdirSync(logs) : []);
      const result = spawnSync('/bin/bash', [entry], { cwd: directory, encoding: 'utf8',
        env: configFile ? env : { ...env, ROLEPLAY_DATABASE: name }, timeout: 10000 });
      expect(result.status, result.stdout + result.stderr).toBe(1);
      const newLogs = readdirSync(logs).filter(file => !previousLogs.has(file));
      expect(newLogs.map(file => readFileSync(join(logs, file), 'utf8')).join('\n')).toContain('not a recognized ORE database');
      expect(readFileSync(wrong)).toEqual(before);
      expect(readFileSync(join(f.home, 'database-location.json'))).toEqual(selection);
      expect(existsSync(join(app, name))).toBe(false);
    }
  });
  it('keeps current schema guards after selecting an older payload without its own startup boundary', () => {
    const f = recoveryFixture();
    const previousApp = join(f.home, 'app/release-previous');
    rmSync(join(previousApp, 'scripts/release/application-start.mjs'));
    writeFileSync(join(previousApp, 'scripts/release/portable-launch.mjs'), 'process.exit(42);');
    const toolkit = join(f.home, 'recovery/release-current');
    cpSync(resolve('scripts/release'), toolkit, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), f.current);
    cpSync(resolve('scripts/release/installed-entries/start.command.in'), join(f.home, 'start.command'));
    if (process.platform === 'win32') {
      for (const name of ['start-windows.ps1', 'windows-common.ps1', 'windows-snapshot.ps1', 'windows-standalone-common.ps1', 'windows-package-lock.ps1']) cpSync(resolve('scripts/release', name), join(f.home, name));
    }
    const recovered = f.run(['--previous']); expect(recovered.status, recovered.stderr).toBe(0);
    const database = new Database(f.path); database.pragma('user_version=14'); database.close();
    const launched = spawnSync(process.platform === 'win32' ? 'powershell.exe' : '/bin/bash', process.platform === 'win32' ? ['-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', join(f.home, 'start-windows.ps1')] : [join(f.home, 'start.command')], { encoding: 'utf8', env: { ...process.env, ORE_SKIP_UPDATE: '1', ORE_OPEN_BROWSER: '0', ROLEPLAY_DATABASE: f.path }, timeout: 20000 });
    expect(launched.status, launched.stdout + launched.stderr).toBe(1); expect(startupReports(f.home)).toContain('Database schema 14');
    expect(launched.stdout).not.toContain('Local:'); expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(f.previous);
  });
  it('rejects an active database owner and a retained app whose server fails without changing selection', () => {
    const f = recoveryFixture(), db = new Database(f.path);
    db.prepare('INSERT INTO runtime_owner(id, process_id, token) VALUES (1, ?, ?)').run(process.pid, 'fixture-owner'); db.close();
    const owned = f.run(['--previous']); expect(owned.status).not.toBe(0); expect(owned.stderr).toContain('live owner'); expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(f.current);
    const stopped = new Database(f.path); stopped.exec('DELETE FROM runtime_owner'); stopped.close();
    const app = join(f.home, 'app/release-previous');
    const server = 'dist/server/server/main.js', code = 'process.exit(42);';
    replaceRetainedAsset(app, server, code);
    const broken = f.run(['--previous']); expect(broken.status).not.toBe(0); expect(broken.stderr).toContain('Application startup check failed'); expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(f.current);
    expect(existsSync(join(f.home, 'cache/update.lock'))).toBe(false); expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(false);
  });
});
