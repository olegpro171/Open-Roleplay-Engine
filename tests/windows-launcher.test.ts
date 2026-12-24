import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import messages from '../scripts/release/launcher-messages.json';
import { releaseServer } from './support/release-server.js';

const roots: string[] = [];
const children = new Set<ChildProcess>();
const ps = process.platform === 'win32'
  ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  : 'pwsh';
const a = 'a'.repeat(40), b = 'b'.repeat(40);
afterEach(async () => {
  for (const child of children) {
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await new Promise<void>(accept => child.once('exit', () => accept()));
  }
  children.clear();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
function powershell(code: string, env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(ps, ['-NoProfile','-ExecutionPolicy','RemoteSigned','-Command',code], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30000 });
  return result;
}
function zip(source: string, output: string) {
  const result = powershell(`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; Add-Type -AssemblyName System.IO.Compression
$z=[IO.Compression.ZipFile]::Open($env:ORE_ZIP_TARGET,[IO.Compression.ZipArchiveMode]::Create)
try { foreach($p in Get-ChildItem -LiteralPath $env:ORE_ZIP_SOURCE -Recurse -Force){
 $n=$p.FullName.Substring($env:ORE_ZIP_SOURCE.Length+1).Replace('\\','/')
 if($p.PSIsContainer){$z.CreateEntry($n+'/')|Out-Null}else{[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,$p.FullName,$n)|Out-Null}
}}finally{$z.Dispose()}`, { ORE_ZIP_SOURCE: source, ORE_ZIP_TARGET: output });
  expect(result.status, result.stdout+result.stderr).toBe(0);
}
function observe(child: ChildProcess) {
  children.add(child);
  const done = new Promise<number | null>((accept, reject) => {
    child.once('error', reject);
    child.once('exit', code => { children.delete(child); accept(code); });
  });
  return { done };
}
function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ORE-builder-'))); roots.push(root);
  const home = join(root, 'installation');
  const runtimeRoot = join(root,'toolkit',`node-v${process.versions.node}-win-x64`);
  mkdirSync(join(runtimeRoot,'node_modules/npm/bin'),{recursive:true});
  cpSync(process.execPath,join(runtimeRoot,'node.exe')); writeFileSync(join(runtimeRoot,'LICENSE'),'synthetic runtime; native qualification uses official archive');
  const server = `import {createRequire} from 'node:module';const Database=createRequire(import.meta.url)(${JSON.stringify(resolve('node_modules/better-sqlite3'))});
import {mkdirSync,existsSync,appendFileSync} from 'node:fs';import {dirname} from 'node:path';
mkdirSync(dirname(process.env.ROLEPLAY_DATABASE),{recursive:true});const db=new Database(process.env.ROLEPLAY_DATABASE);
if(!db.pragma('user_version',{simple:true})){db.exec(${JSON.stringify(readFileSync('migrations/0001_initial.sql','utf8'))});db.pragma('user_version=1');}db.close();
appendFileSync(${JSON.stringify(join(root,'server-calls'))},process.env.ROLEPLAY_PORT+'\\n');
if(existsSync(${JSON.stringify(join(root,'fail-live'))})&&process.env.ROLEPLAY_PORT==='0')throw Error('SYNTHETIC LIVE FAILURE');
console.error('SYNTHETIC SERVER WARNING');${releaseServer}
server.once('listening',()=>{if(process.env.ROLEPLAY_PORT==='0')appendFileSync(${JSON.stringify(join(root,'live-ready'))},String(process.pid));});`;
  const knowledgeInputs = ['CONCEPTS.md', 'docs/COMPATIBILITY.md', 'docs/CONTEXT.md', 'docs/DATA.md', 'docs/guide/example.md'];
  writeFileSync(join(runtimeRoot,'node_modules/npm/bin/npm-cli.js'),`
const {mkdirSync,writeFileSync,appendFileSync,existsSync}=require('node:fs');
appendFileSync(${JSON.stringify(join(root,'build-calls'))},process.argv.slice(2).join(' ')+'\\n');
console.error('SYNTHETIC NPM WARNING');
if(process.argv.includes('ci')||process.argv.includes('build')){
 if(process.argv.includes('build')&&existsSync(${JSON.stringify(join(root,'hold-build'))})){writeFileSync(${JSON.stringify(join(root,'build-entered'))},String(process.pid));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);}
 if(process.argv.includes('build')&&existsSync(${JSON.stringify(join(root,'fail-build'))}))process.exit(42);
 for(const path of ['dist/client','dist/server/server','dist/server/shared','node_modules/better-sqlite3'])mkdirSync(path,{recursive:true});
 if(!existsSync('node_modules/better-sqlite3/package.json')){
  writeFileSync('node_modules/better-sqlite3/package.json','{"name":"better-sqlite3","version":"fixture","main":"index.cjs"}');
  writeFileSync('node_modules/better-sqlite3/index.cjs',${JSON.stringify(`module.exports=require(${JSON.stringify(resolve('node_modules/better-sqlite3'))});`)});
 }
 writeFileSync('dist/server/server/main.js',${JSON.stringify(server)});writeFileSync('dist/server/server/picture-worker.js','');
 writeFileSync('dist/server/shared/build-info.js','export const databaseSchemaVersion=15;');writeFileSync('dist/client/index.html','<title>ORE</title>');
 if (process.argv.includes('build')) {
  for (const file of ${JSON.stringify(knowledgeInputs)}) require('node:fs').accessSync(file);
  for (const directory of ['dist/guide', 'dist/server/knowledge']) {
   mkdirSync(directory, {recursive:true});
   writeFileSync(directory+'/index.json','{}');
  }
 }
}`);
  zip(join(root,'toolkit'),join(root,'toolkit.zip'));
  const digest = createHash('sha256').update(readFileSync(join(root,'toolkit.zip'))).digest('hex');
  function copySource(commit = a, edit?: (path: string) => void) {
    const source = join(root,`sources-${commit}`,`Open-Roleplay-Engine-${commit}`); mkdirSync(source,{recursive:true});
    cpSync('scripts/release',join(source,'scripts/release'),{recursive:true});
    writeFileSync(join(source,'scripts/release/native-smoke.mjs'),'// Exact native checks run separately.');
    writeFileSync(join(source,'scripts/release/build-windows.mjs'),`import {createRequire} from 'node:module';process.argv.push('build');createRequire(import.meta.url)(${JSON.stringify(join(runtimeRoot,'node_modules/npm/bin/npm-cli.js'))});`);
    writeFileSync(join(source,'scripts/release/runtime.conf'),`ORE_NODE_VERSION=${process.versions.node}\n`);
    writeFileSync(join(source,'scripts/release/node-SHASUMS256.txt'),`${digest}  node-v${process.versions.node}-win-x64.zip\n`);
    for(const path of ['src','public','migrations','docs/guide'])mkdirSync(join(source,path),{recursive:true});
    for(const path of knowledgeInputs)writeFileSync(join(source,path),'Synthetic topic');
    cpSync(resolve('tests/support/starter-chat-storage.ts'), join(source, 'tests/support/starter-chat-storage.ts'));
    for(const path of ['tsconfig.json','tsconfig.server.json','vite.config.ts','vitest.config.ts','playwright.config.ts','index.html','LICENSE','docs/RELEASES.md','package-lock.json','migrations/0014_library_sorting.sql'])writeFileSync(join(source,path),'');
    writeFileSync(join(source,'package.json'),'{"type":"module"}');
    edit?.(source);
  }
  const logs = () => existsSync(join(home,'logs')) ? readdirSync(join(home,'logs')).map(name=>readFileSync(join(home,'logs',name),'utf8')).join('\n') : '';
  return { root, home, copySource, logs };
}

it('reproduces the generated launchers and keeps external compatibility baselines byte-exact', () => {
  const generated = spawnSync(process.execPath, ['scripts/release/generate-windows-launcher.mjs', '--check'], { encoding: 'utf8' });
  expect(generated.status, generated.stdout + generated.stderr).toBe(0);
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  expect(hash('tests/fixtures/windows-launcher/f553710121c8.bat')).toBe('36da2eba41f560881797eaf4cd042ec3f11769b60b2e6fbbdcc98a3dc2f357ef');
  expect(hash('tests/fixtures/windows-launcher/b6387180d351.bat')).toBe('000184cb43b98b3fcdf26cfbbc556d2bd699a7f86b9d1b951705a4fd2cdde5af');
  expect(hash('tests/fixtures/windows-launcher/db000ce0cc1c.bat')).toBe('f6614f6fb6739f68f298c1dc86941f4b57a74b3673169c40bccc8b0bb567b3d8');
  expect(hash('ORE-launcher.bat')).toBe('af6b7fa0df6d4b946e038faa5924db769de05e78a24a4e45b5eddba2f9d45fae');
});

it.skipIf(process.platform !== 'win32')('returns the worker exit status after real Ctrl+C without another console keystroke', () => {
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),"ORE console ' &() ! % история-"))); roots.push(root);
  const batch=join(root,'ORE-launcher.bat'), stopped=join(root,'stopped'), failure=join(root,'worker-error.txt');
  const marker='# ORE_POWERSHELL_PAYLOAD';
  const generated=readFileSync(resolve('ORE-launcher.bat'),'utf8');
  const envelope=generated.slice(0,generated.indexOf('\r\n'+marker+'\r\n')+2+marker.length);
  const payload=`
$ErrorActionPreference='Stop'
trap { [IO.File]::WriteAllText($env:ORE_TEST_FAILURE, ($_ | Out-String)); exit 1 }
if ($env:ORE_TEST_CTRL -ne 'off') {
 Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class IsolatedConsole {
 delegate bool Handler(uint kind);
 static readonly ManualResetEvent handled=new ManualResetEvent(false);
 static readonly Handler handler=delegate(uint kind) { handled.Set(); return true; };
 [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(Handler h,bool add);
 [DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint kind,uint group);
 [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList([Out] uint[] ids,uint length);
 [StructLayout(LayoutKind.Explicit,Size=20)] struct InputRecord {
   [FieldOffset(0)] public ushort type;
   [FieldOffset(4)] public int pressed;
   [FieldOffset(8)] public ushort repeat;
   [FieldOffset(10)] public ushort key;
   [FieldOffset(14)] public ushort character;
 }
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern bool WriteConsoleInputW(IntPtr input,InputRecord[] records,uint length,out uint written);
 public static void CheckKeyboard() {
   if(Console.IsInputRedirected || Console.IsOutputRedirected || Console.IsErrorRedirected) throw new Exception("Worker lost the console.");
   var key=new InputRecord {type=1,pressed=1,repeat=1,key=75,character=75};
   var records=new InputRecord[]{key,key}; records[1].pressed=0;
   uint written;
   if(!WriteConsoleInputW(GetStdHandle(-10),records,2,out written) || written!=2 || Console.ReadKey(true).Key!=ConsoleKey.K)
     throw new Exception("Worker could not read the user's keyboard.");
 }
 public static void Interrupt(uint driver) {
   var ids=new uint[32]; uint count=GetConsoleProcessList(ids,32);
   if(count<2 || count>32 || Array.IndexOf(ids,driver)>=0) throw new Exception("Test requires a separate console.");
   if(!SetConsoleCtrlHandler(handler,true) || !GenerateConsoleCtrlEvent(0,0) || !handled.WaitOne(3000))
     throw new Exception("The test console did not deliver Ctrl+C.");
 }
}
'@
 if ($env:ORE_TEST_CTRL -eq 'interactive') { [IsolatedConsole]::CheckKeyboard() }
 [IsolatedConsole]::Interrupt([uint32]$env:ORE_TEST_DRIVER)
} else {
 if ([Console]::ReadLine() -cne 'original redirected input') { throw 'Worker lost redirected stdin.' }
}
[Console]::WriteLine('ORE stopped.')
[Console]::Error.WriteLine('Worker diagnostic.')
[IO.File]::WriteAllText($env:ORE_TEST_STOPPED,'worker exited')
exit ([int]$env:ORE_TEST_STATUS)
`;
  writeFileSync(batch,(envelope+'\n'+payload).replaceAll(/\r?\n/gu,'\r\n'));
  const env={...process.env,ORE_TEST_BATCH:batch,ORE_TEST_STOPPED:stopped,ORE_TEST_FAILURE:failure};
  for (const [mode,status] of [['interactive',0], ['captured',42]] as const) {
    const stdout=join(root,'stdout.txt'), stderr=join(root,'stderr.txt');
    const result=spawnSync(ps,['-NoProfile','-Command',`
$ErrorActionPreference='Stop'
Add-Type -Name ConsoleControl -Namespace OreTest -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);
'@
# A detached test runner can pass down a Ctrl+C ignore flag. Clear it before
# spawning cmd so both cmd and its PowerShell child receive the real event.
if (![OreTest.ConsoleControl]::SetConsoleCtrlHandler([IntPtr]::Zero, $false)) {
 throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
}
$env:ORE_TEST_DRIVER=[string]$PID
$streams=@{}
if ($env:ORE_TEST_CTRL -eq 'captured') { $streams=@{RedirectStandardOutput=$env:ORE_TEST_STDOUT;RedirectStandardError=$env:ORE_TEST_STDERR} }
$child=Start-Process $env:ComSpec -WindowStyle Hidden -PassThru @streams -ArgumentList '/d /s /c ""%ORE_TEST_BATCH%""'
try {
 # Keep the process handle alive even if the worker exits between polls.
 $null=$child.Handle
 $deadline=[Diagnostics.Stopwatch]::StartNew()
 while (!$child.HasExited -and ![IO.File]::Exists($env:ORE_TEST_STOPPED) -and $deadline.Elapsed.TotalSeconds -lt 12) { $null=$child.WaitForExit(60) }
 if (!$child.WaitForExit(3000)) { throw 'Batch still waiting after Ctrl+C.' }
 [Console]::WriteLine("Batch exit code: "+$child.ExitCode)
 exit $child.ExitCode
} finally { if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() } }
`],{env:{...env,ORE_TEST_CTRL:mode,ORE_TEST_STATUS:String(status),ORE_TEST_STDOUT:stdout,ORE_TEST_STDERR:stderr},encoding:'utf8',timeout:20000});
    const diagnostic = existsSync(failure) ? readFileSync(failure,'utf8') : result.stderr || result.stdout;
    expect(existsSync(stopped),`${mode}: ${diagnostic}`).toBe(true);
    expect(result.status,result.stdout+result.stderr).toBe(status);
    expect(result.stdout.trim()).toBe('Batch exit code: '+status);
    if (mode === 'captured') {
      expect(readFileSync(stdout,'utf8').trim()).toBe('ORE stopped.');
      expect(readFileSync(stderr,'utf8').trim()).toBe('Worker diagnostic.');
    }
    rmSync(stopped);
  }
  const redirected=spawnSync('cmd.exe',['/d','/s','/c','""%ORE_TEST_BATCH%""'],{
    env:{...env,ORE_TEST_CTRL:'off',ORE_TEST_STATUS:'130'},input:'original redirected input\r\n',encoding:'utf8',timeout:8000,windowsVerbatimArguments:true,
  });
  expect(redirected.status,redirected.stderr).toBe(130);
  expect(redirected.stdout.trim()).toBe('ORE stopped.');
  expect(redirected.stderr.trim()).toBe('Worker diagnostic.');
},50000);

describe.skipIf(process.platform !== 'win32' && spawnSync(ps, ['-Version']).status !== 0)('Windows launcher failure display', () => {
  it.each(['en', 'ru'] as const)('fits the full error and a single support path inside the window (%s)', language => {
    const report = String.raw`C:\Users\Admin\Мои  проекты\ORE-internal\logs\launcher-20261130-134627-a6bbd0aa-ce70-4c67-8d93-0e7bffec1c38.txt`;
    const result = powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$helper=[IO.File]::ReadAllText($env:ORE_TEST_HELPER)
. ([scriptblock]::Create($helper.Substring(0,$helper.IndexOf('# The installed helper owns the lease'))))
$script:OreLanguage=$env:ORE_TEST_LANGUAGE
$script:OreReport=$env:ORE_TEST_REPORT
$script:OreTerminal=@{Title='launching'; Color=$false}
function Write-OreTerminalPanel {
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @(Get-OreTerminalLines $width)))
}
foreach ($width in @(36,80,120)) { Show-OreTerminalFailure installationLocked }
Show-OreTerminalFailure logFailed`, {
      ORE_TEST_HELPER: resolve('scripts/release/windows-package-launcher.ps1'), ORE_TEST_LANGUAGE: language, ORE_TEST_REPORT: report,
    });
    expect(result.status, result.stderr).toBe(0);
    const frames: string[][] = result.stdout.trimEnd().split(/\r?\n/u).map(line => JSON.parse(line));
    expect(frames).toHaveLength(4);
    for (const [i, width] of [36, 80, 120, 120].entries()) {
      const rows = frames[i].filter(line => line !== '');
      expect(rows[0]).toMatch(/^  ┌─+┐$/u);
      expect(rows.at(-1)).toMatch(/^  └─+┘$/u);
      expect(rows[0].length).toBeLessThan(width);
      const content = rows.slice(1, -1).map(line => {
        expect(line).toMatch(/^  │ .* │$/u);
        expect(line.length).toBe(rows[0].length);
        return line.slice(4, -2).trimEnd();
      });
      expect(content.join(' ')).toContain(messages.launchStopped[language]);
      if (i < 3) {
        expect(content.join(' ')).toContain(messages.installationLocked[language]);
        expect(content.join(' ')).toContain(messages.assistance[language]);
        expect(content.join('').split(report)).toHaveLength(2);
      } else {
        expect(content.join(' ')).toContain(messages.logFailed[language]);
        expect(content.join('')).not.toContain(report);
        expect(content.join(' ')).not.toContain(messages.assistance[language]);
      }
    }
  });
});

describe.skipIf(process.platform !== 'win32')('Windows PowerShell 5.1 builder and ZIP policy', () => {
  it.each(['en','ru'] as const)('keeps the home language in the version worker and waits on return (%s)', language => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(),'ORE menu language-'))); roots.push(root);
    const entry = join(root,'ORE-launcher.bat');
    const input = `function Read-OreChoice($Title,$Primary,$Choices,$Notice,$Focus,$Seconds) {
 [Console]::WriteLine((Get-OreMessage $Title)+'|'+$Seconds+'|'+$Focus+'|'+$Notice)
 if ($Title -eq 'menuHome' -and $Seconds -eq 3) { return $Choices[1] }
 if ($Title -eq 'menuHome' -and !$Seconds -and !$script:visitedSettings) { $script:visitedSettings=$true; return $Choices[2] }
 if ($Title -eq 'menuHome' -and $Seconds -eq 0 -and $Focus -eq 0) { return $Choices[0] }
 return (New-OreChoice '' 'back')
}
function Get-OreHttps { throw 'Offline fixture' }
`;
    const parent = language === 'ru' ? 'ru-RU' : 'en-US';
    const worker = language === 'ru' ? 'en-US' : 'ru-RU';
    const batch = readFileSync('ORE-launcher.bat','utf8')
      .replace('# Bootstrap contract 2.', () => input+'# Bootstrap contract 2.')
      .replace('$script:OreLanguage = if', () => `[Threading.Thread]::CurrentThread.CurrentUICulture = if ($ManageOnly -or $SettingsOnly -or $StartOnly -or $InstallOnly) { '${worker}' } else { '${parent}' }\n$script:OreLanguage = if`)
      .replace('$interactive = ![Console]::IsInputRedirected -and ![Console]::IsOutputRedirected','$interactive = $true');
    writeFileSync(entry,batch.replace(/\r?\n/gu,'\r\n'));
    const run = spawnSync('cmd.exe',['/d','/s','/c','""%ORE_MENU_ENTRY%""'],{
      cwd:root,windowsVerbatimArguments:true,encoding:'utf8',timeout:20000,env:{...process.env,ORE_MENU_ENTRY:entry},
    });
    expect(run.status,run.stderr+run.stdout).toBe(0);
    expect(run.stdout).toContain(messages.menuHome[language]+'|3');
    expect(run.stdout).toContain(messages.menuManage[language]+'|');
    expect(run.stdout).toContain(messages.menuSettings[language]+'|');
    expect(run.stdout).toContain(messages.menuHome[language]+'|0|0|');
    expect(run.stdout).toContain(messages.menuHome[language]+'|0|1|'+messages.menuRecoveryHint[language]);
    expect(run.stdout).not.toContain(messages.menuCloseHint[language]);
  });
  it('keeps the attempted home action selected while another controller holds the installation lease', () => {
    const root=realpathSync.native(mkdtempSync(join(tmpdir(),'ORE busy launcher-'))); roots.push(root);
    const home=join(root,'ORE-internal'),entry=join(root,'ORE-launcher.bat');
    mkdirSync(join(home,'cache'),{recursive:true});
    writeFileSync(join(home,'.ore-installation'),'ORE-installation:1\n');
    const input=`function Read-OreChoice($Title,$Primary,$Choices,$Notice,$Focus,$Seconds) {
  [Console]::WriteLine("focus="+$Choices[$Focus].Action+"|"+$Notice)
  if ($Title -ne 'menuHome') { throw 'Entered a locked action' }
  if ($script:step -eq 3) { return (New-OreChoice '' 'back') }
  return $Choices[@(0,1,2)[$script:step++]]
}
$script:step=0
`;
    const batch=readFileSync('ORE-launcher.bat','utf8')
      .replace('# Bootstrap contract 2.',()=>input+'# Bootstrap contract 2.')
      .replace('$interactive = ![Console]::IsInputRedirected -and ![Console]::IsOutputRedirected','$interactive = $true');
    writeFileSync(entry,batch);
    const run=powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$lease=[IO.File]::Open($env:ORE_TEST_LEASE,'CreateNew','ReadWrite','None')
try {
  $s=[IO.File]::ReadAllText($env:ORE_BOOTSTRAP_FILE)
  $m='# ORE_POWER'+'SHELL_PAYLOAD'
  & ([scriptblock]::Create($s.Substring($s.LastIndexOf($m)+$m.Length))) -Language en
  exit $LASTEXITCODE
} finally { $lease.Dispose() }`,{ORE_BOOTSTRAP_FILE:entry,ORE_TEST_LEASE:join(home,'cache/launcher.lease')});
    expect(run.status,run.stderr+run.stdout).toBe(0);
    const lines=run.stdout.trim().split(/\r?\n/u);
    expect(lines.filter(line=>line.startsWith('focus='))).toEqual(['focus=start|','focus=start|','focus=manage|','focus=settings|']);
    expect(lines.filter(line=>line===messages.installationLocked.en)).toHaveLength(3);
    expect(run.stdout).not.toContain(messages.menuRecoveryHint.en);
    expect(run.stdout).not.toMatch(/log file/iu);
    expect(existsSync(join(home,'logs'))).toBe(false);
  });
  it.each(['en','ru'] as const)('reports the effective update setting without importing configuration into the menu (%s)', language => {
    const root=realpathSync.native(mkdtempSync(join(tmpdir(),'ORE update summary-'))); roots.push(root);
    writeFileSync(join(root,'current'),'release-test\nnode-v24.19.0-win32-x64\n');
    const result=powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$script:OreLanguage=$env:ORE_TEST_LANGUAGE
$Installation=$env:ORE_TEST_HOME
$env:ORE_SKIP_UPDATE=$null
$config=Join-Path $Installation '.env'
Get-OreVersionSummary
$env:ORE_SKIP_UPDATE='1'
Get-OreVersionSummary
$env:ORE_SKIP_UPDATE=$null
[IO.File]::WriteAllLines($config,@('# skip for this installation','ore_skip_update="1"','MENU_TEST_SENTINEL=private'))
Get-OreVersionSummary
if ($env:ORE_SKIP_UPDATE -or $env:MENU_TEST_SENTINEL) { throw 'Menu changed the worker environment' }
$env:ORE_SKIP_UPDATE='0'
Get-OreVersionSummary
[IO.File]::WriteAllText((Join-Path $Installation 'updates-paused'),'')
Get-OreVersionSummary`,{ORE_TEST_BATCH:resolve('ORE-launcher.bat'),ORE_TEST_LANGUAGE:language,ORE_TEST_HOME:root});
    expect(result.status,result.stderr).toBe(0);
    const [ordinary,processOverride,fileOverride,processWins,pinned]=result.stdout.trim().split(/\r?\n/u);
    expect(ordinary).toContain(messages.menuLatest[language]);
    expect(processWins).toBe(ordinary);
    expect(processOverride).not.toBe(ordinary);
    expect(fileOverride).toBe(processOverride);
    expect(fileOverride).toContain('ORE_SKIP_UPDATE=1');
    expect(pinned).toContain(messages.menuFixed[language]);
  });
  it('returns to the database and catalogue actions with separate diagnostic paths', () => {
    const root=realpathSync.native(mkdtempSync(join(tmpdir(),'ORE manager errors-'))); roots.push(root);
    mkdirSync(join(root,'cache'));
    mkdirSync(join(root,'recovery'));
    writeFileSync(join(root,'recovery/current'),'release-test\nnode-v24.19.0-win32-x64\n');
    const report=join(root,'report.txt');
    const run=powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$script:OreLanguage='en'
$Installation=$env:ORE_TEST_HOME
$script:OreReport=Join-Path $Installation 'report.txt'
$script:OreTerminal=@{Color=$false;Start=-1}
function Write-OreTerminalPanel { [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @(Get-OreTerminalLines 100))) }
function Get-OreHttps { throw 'Offline catalogue fixture' }
function Read-OreChoice($Title,$Primary,$Choices,$Notice,$Focus) {
  [Console]::WriteLine('focus '+$Choices[$Focus].Action)
  $action=@('database','github','back')[$script:step++]
  return ($Choices | Where-Object Action -eq $action)
}
$script:step=0
Show-OreVersionManager`,{ORE_TEST_BATCH:resolve('ORE-launcher.bat'),ORE_TEST_HOME:root,ROLEPLAY_DATABASE:join(root,'fixture.sqlite')});
    expect(run.status,run.stderr).toBe(0);
    const lines=run.stdout.trim().split(/\r?\n/u);
    expect(lines.filter(line=>line.startsWith('focus '))).toEqual(['focus latest','focus database','focus github']);
    const boxes=lines.filter(line=>line.startsWith('[')).map(line=>JSON.parse(line) as string[]).filter(rows=>rows[0].includes('┌'));
    expect(boxes).toHaveLength(2);
    for (const [i,box] of boxes.entries()) {
      const content=box.filter(line=>line.startsWith('  │ ')).map(line=>line.slice(4,-2).trimEnd());
      expect(content.join(' ')).toContain([messages.menuDatabaseOverride.en,messages.menuCatalogueFailed.en][i]);
      const pathStart=content.indexOf(messages.assistance.en)+1;
      expect(pathStart).toBeGreaterThan(0);
      expect(content.slice(pathStart).join('')).toBe(report);
    }
    expect(readFileSync(report,'utf8')).toContain('Offline catalogue fixture');
  });
  it('starts after three idle seconds and cancels the timer on a non-navigation key', () => {
    const run = powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$script:OreLanguage='ru'
$script:OreTerminal=@{Color=$false;Start=-1}
function Write-OreTerminalPanel { [Console]::WriteLine($script:OreTerminal.Choices[0]) }
function Test-OreMenuKey { return $script:inputReady }
$script:inputReady=$false
$choices=@((New-OreChoice (Get-OreMessage menuStart) start),(New-OreChoice (Get-OreMessage menuManage) manage))
$elapsed=[Diagnostics.Stopwatch]::StartNew()
$result=Read-OreChoice menuHome '' $choices -AutoStartSeconds 3
[Console]::WriteLine($result.Action+' '+$elapsed.ElapsedMilliseconds)
$script:inputReady=$true
$script:keys=New-Object Collections.Queue
foreach ($key in @('Spacebar','DownArrow','Enter')) { $script:keys.Enqueue($key) }
function Read-OreMenuKey { return $script:keys.Dequeue() }
$result=Read-OreChoice menuHome '' $choices -AutoStartSeconds 3
[Console]::WriteLine($result.Action)`,{ORE_TEST_BATCH:resolve('ORE-launcher.bat')});
    expect(run.status,run.stderr).toBe(0);
    const lines=run.stdout.trim().split(/\r?\n/u);
    const countdown=[3,2,1].map(n=>messages.menuStartCountdown.ru.replace('{seconds}',String(n)));
    expect(lines.slice(0,3)).toEqual(countdown);
    expect(lines[3]).toMatch(/^start \d+$/u);
    expect(Number(lines[3].split(' ')[1])).toBeGreaterThanOrEqual(3000);
    expect(lines.slice(4)).toEqual([countdown[0],messages.menuStart.ru,messages.menuStart.ru,'manage']);
  });
  it('remembers browser choices, honours cancellation and opens the selected Windows shortcut once after readiness', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(),'ORE browser settings-'))); roots.push(root);
    const home = join(root,'ORE-internal'), cache = join(home,'cache');
    mkdirSync(cache,{recursive:true});
    writeFileSync(join(home,'.ore-installation'),'ORE-installation:1\n');
    const entry = join(root,'ORE-launcher.bat'), helper = join(root,'session.ps1');
    const link = join(root,'ORE & app.lnk'), opened = join(root,'opened');
    const env = {...process.env, ORE_TEST_BATCH:entry,ORE_TEST_HELPER:helper,ORE_TEST_HOME:home,ORE_TEST_SHORTCUT:link,
      ORE_TEST_OPENED:opened,ORE_OPEN_BROWSER:undefined};
    writeFileSync(link,'desktop shell boundary fixture');
    writeFileSync(entry,readFileSync('ORE-launcher.bat','utf8').replace('# Bootstrap contract 2.',
      `function Get-OrePackageHelper { return $env:ORE_TEST_HELPER }
function Open-OreWebAppShortcut($path) { [IO.File]::AppendAllText($env:ORE_TEST_OPENED,$path+[Environment]::NewLine) }
# Bootstrap contract 2.`.replaceAll('\n','\r\n')));
    writeFileSync(helper,`param([switch]$Installed,$Installation,$Invoking,$Language,$LauncherVersion)
# ORE capability: minimum-launcher-version
Write-Output ('browser='+$env:ORE_OPEN_BROWSER)
$env:ORE_LAUNCH_READY_RECEIPT=Join-Path $Installation ('cache/ready-'+[guid]::NewGuid()+'.tmp')
[IO.File]::WriteAllText((Join-Path $Installation ('cache/ready-'+[guid]::NewGuid()+'.tmp')),'')
if ($env:ORE_TEST_READY -eq '1') {
 [IO.File]::WriteAllText($env:ORE_LAUNCH_READY_RECEIPT,'')
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while ($subscription -and [IO.File]::Exists($env:ORE_TEST_SHORTCUT) -and ![IO.File]::Exists($env:ORE_TEST_OPENED) -and $clock.ElapsedMilliseconds -lt 5000) { Start-Sleep -Milliseconds 40 }
 [IO.File]::Delete($env:ORE_LAUNCH_READY_RECEIPT)
 [IO.File]::WriteAllText($env:ORE_LAUNCH_READY_RECEIPT,'')
}
exit 0`);
    function start(ready = false) {
      const result=spawnSync('cmd.exe',['/d','/s','/c','""%ORE_TEST_BATCH%""'],{env:{...env,ORE_TEST_READY:ready?'1':'0'},
        cwd:root,windowsVerbatimArguments:true,encoding:'utf8',timeout:20000});
      expect(result.status,result.stderr+result.stdout).toBe(0);
      return result.stdout;
    }
    expect(start()).toMatch(/browser=\r?\n/u);
    const settings = (actions:string) => powershell(`$ErrorActionPreference='Stop'
$batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$Installation=$env:ORE_TEST_HOME
$script:OreLanguage='en'
$keys=New-Object Collections.Queue
foreach ($id in $env:ORE_TEST_ACTIONS.Split(',')) { $keys.Enqueue($id) }
function Read-OreWebAppShortcut { if ($env:ORE_TEST_ACTIONS -ne 'shortcut,back') { return $env:ORE_TEST_SHORTCUT } }
function Read-OreChoice($Title,$Primary,$Choices) {
 $action=$keys.Dequeue()
 return ($Choices | Where-Object { $_.Action -eq $action } | Select-Object -First 1)
}
Show-OreLauncherSettings
[Console]::WriteLine((Get-OreBrowserSetting).Mode)`,{...env,ORE_TEST_ACTIONS:actions});
    for (const [actions,mode] of [['none,back','none'],['shortcut,back','none'],['none,shortcut,back','shortcut']]) {
      const r=settings(actions); expect(r.status,r.stderr).toBe(0); expect(r.stdout.trim()).toBe(mode);
      expect(start()).toContain('browser=0');
      expect(existsSync(opened)).toBe(false);
    }
    writeFileSync(join(home,'.env'),'ORE_OPEN_BROWSER=0\n');
    expect(start(true)).toContain('browser=0');
    expect(existsSync(opened)).toBe(false);
    writeFileSync(join(home,'.env'),'');
    expect(start(true)).toContain('browser=0');
    expect(readFileSync(opened,'utf8').trim().split(/\r?\n/u)).toEqual([link]);
    rmSync(link);
    expect(start(true)).toContain('browser=0');
    expect(readFileSync(opened,'utf8').trim().split(/\r?\n/u)).toEqual([link]);
    const restored=settings('default,back');
    expect(restored.status,restored.stderr).toBe(0);
    expect(start()).toMatch(/browser=\r?\n/u);
  },60000);
  it('compares published requirements with the running launcher in the background catalogue', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ORE-catalogue-'))); roots.push(root);
    mkdirSync(join(root,'cache'));
    const batch = readFileSync('ORE-launcher.bat', 'utf8');
    const version = Number(/^\$LauncherVersion = (\d+)$/mu.exec(batch)?.[1]);
    const records = [a,b].map((commit,index) => {
      const tag = 'build-'+commit, archive = 'ORE-windows-x64.zip';
      const assets = [archive,archive+'.sha256','ORE-windows-x64.json'].map(name => ({
        name, state: 'uploaded', browser_download_url: 'https://github.com/olegpro171/Open-Roleplay-Engine/releases/download/'+tag+'/'+name,
      }));
      writeFileSync(join(root,tag+'.json'),JSON.stringify({formatVersion:2, platform:'win32', arch:'x64', launcherProtocol:2,
        minimumLauncherVersion:version+index, commit, archive, sha256:'a'.repeat(64), bytes:1}));
      return {name:index ? 'ORE 2.0 Spring Edition' : 'ORE 1.9',tag_name:tag,published_at:'2026-11-28T10:00:00Z',draft:false,prerelease:false,assets};
    });
    writeFileSync(join(root,'page.json'),JSON.stringify(records));
    const result = powershell(`$ErrorActionPreference='Stop'
$batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$Installation=$env:ORE_TEST_CATALOGUE
$script:OreReport=Join-Path $Installation 'report.txt'
$script:OreLanguage='en'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
function Get-OreHttps($Url,$Output,$Seconds) {
 $name = if ($Url -match '/releases/download/(build-[a-f0-9]+)/') { $Matches[1]+'.json' } else { 'page.json' }
 [IO.File]::Copy((Join-Path $env:ORE_TEST_CATALOGUE $name),$Output)
}
function Read-OreChoice($Title,$Primary,$Choices) {
 [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @($Choices | ForEach-Object { @{action=$_.Action;label=$_.Label;disabled=$_.Disabled} })))
 return (New-OreChoice '' 'back')
}
$null=Select-OrePublishedVersion @(@{Commit='${a}'},@{Commit='${b}'}) $null`, {ORE_TEST_BATCH:resolve('ORE-launcher.bat'),ORE_TEST_CATALOGUE:root});
    expect(result.status,result.stderr).toBe(0);
    const [first,second,back] = JSON.parse(result.stdout.trim().split(/\r?\n/u).at(-1)!);
    expect(first).toMatchObject({action:'menuAvailable',disabled:false});
    expect(second).toMatchObject({action:'menuNewer',disabled:true});
    expect(first.label.trimStart()).toMatch(/^ORE 1\.9 /u);
    expect(second.label).toContain('ORE 2.0 Spring Edition');
    expect(second.label).toContain('Requires launcher '+(version+1));
    for (const field of ['2026-11-28','Installed']) {
      expect(first.label.indexOf(field)).toBeGreaterThan(0);
      expect(second.label.indexOf(field)).toBe(first.label.indexOf(field));
    }
    expect(back.label).toBe('Back');
  });
  it('refreshes installed and selected titles after a GitHub rename, including older tags, and keeps them offline', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(),'ORE retained names-'))); roots.push(root);
    mkdirSync(join(root,'cache'));
    const builds = [a,b].map(commit => {
      const id = 'release-'+commit.slice(0,12)+'-test';
      const app = join(root,'app',id);
      mkdirSync(app,{recursive:true});
      writeFileSync(join(app,'build-info.json'),JSON.stringify({kind:'release',platform:'win32',arch:'x64',node:'24.19.0',commit}));
      return id;
    });
    writeFileSync(join(root,'current'),builds[0]+'\nnode-v24.19.0-win32-x64\n');
    const release = (commit:string,name:string) => ({tag_name:'build-'+commit,name,draft:false,prerelease:false});
    const page = join(root,'page.json');
    writeFileSync(page,JSON.stringify([release(a,'First public title')]));
    writeFileSync(join(root,'older.json'),JSON.stringify(release(b,'Older release with its own title')));
    const inspect = () => {
      const result = powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
$batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
. ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
$Installation=$env:ORE_TEST_CATALOGUE
$script:OreLanguage='en'
$script:OreReport=Join-Path $Installation 'report.txt'
function Get-OreHttps($Url,$Output,$Seconds) {
 if ($Url -like '*/releases?per_page=*') { $file='page.json' }
 elseif ($Url -ceq 'https://api.github.com/repos/olegpro171/Open-Roleplay-Engine/releases/tags/build-${b}') { $file='older.json' }
 else { throw 'Unexpected URL' }
 [IO.File]::Copy((Join-Path $env:ORE_TEST_CATALOGUE $file),$Output)
}
function Read-OreChoice($Title,$Primary,$Choices,$Notice,$Focus,$Seconds,$Refresh) {
 if ($Refresh) {
    if (!$Refresh.Wait(5000)) { throw 'Title refresh timed out' }
    return (New-OreChoice '' 'refresh' 1)
 }
 [Console]::WriteLine((ConvertTo-Json -Compress @{summary=$Primary;titles=@($Choices | Where-Object Action -eq 'local' | ForEach-Object { $_.Columns[0] });focus=$Focus}))
 return (New-OreChoice '' 'back')
}
Show-OreVersionManager`,{ORE_TEST_BATCH:resolve('ORE-launcher.bat'),ORE_TEST_CATALOGUE:root});
      expect(result.status,result.stderr).toBe(0);
      return JSON.parse(result.stdout.trim());
    };
    expect(inspect().titles).toEqual(['First public title','Older release with its own title']);
    writeFileSync(page,JSON.stringify([release(a,'Лунный свет 2.1')]));
    const renamed = inspect();
    expect(renamed.titles).toEqual(['Лунный свет 2.1','Older release with its own title']);
    expect(renamed.summary).toContain('Лунный свет 2.1');
    expect(renamed.focus).toBe(1);
    rmSync(page);
    expect(inspect()).toEqual(renamed);
  });
  it.each(['en', 'ru'] as const)('keeps the focused action visible with room for only one choice (%s)', language => {
    const result = powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$batch = [IO.File]::ReadAllText($env:ORE_TEST_BATCH)
$start = $batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
# Redirected tests supply the console dimensions as well as the keystrokes.
$screen = $batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start).Replace('[Console]::WindowHeight','11').Replace('[Console]::WindowWidth','38')
. ([scriptblock]::Create($screen))
$script:OreLanguage=$env:ORE_TEST_LANGUAGE
$script:OreTerminal=@{Color=$false;Start=-1}
$script:keys = New-Object Collections.Queue
$script:keys.Enqueue('DownArrow'); $script:keys.Enqueue('Enter')
function Read-OreMenuKey { return $script:keys.Dequeue() }
function Write-OreTerminalPanel { [Console]::WriteLine((ConvertTo-Json -Compress -InputObject (@(Get-OreTerminalLines 38) -join [Environment]::NewLine))) }
$choice = Read-OreChoice 'menuHome' (Get-OreMessage 'menuLatest') @(
 (New-OreChoice (Get-OreMessage 'menuStart') 'start')
 (New-OreChoice (Get-OreMessage 'menuManage') 'manage')
)
[Console]::WriteLine($choice.Action)`, { ORE_TEST_BATCH: resolve('ORE-launcher.bat'), ORE_TEST_LANGUAGE: language });
    expect(result.status, result.stderr).toBe(0);
    const [initial, moved, action] = result.stdout.trimEnd().split(/\r?\n/u);
    expect(JSON.parse(initial)).toContain('› '+messages.menuStart[language]);
    expect(JSON.parse(moved)).toContain('› '+messages.menuManage[language]);
    expect(JSON.parse(moved).replace(/\s+/gu,' ')).toContain(messages.menuKeys[language].replace(/\s+/gu,' '));
    expect(action).toBe('manage');
  });
  it.each([[78,'en','Black'],[36,'ru','White']] as const)('restores the greeting on submenu return and leaves it alone on arrows (%i, %s, %s)', (width, language, background) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ORE greeting-'))); roots.push(root);
    const entry = join(root, 'ORE-launcher.bat'), frames = join(root, 'frames.txt');
    const driver = `function Get-OreHttps { throw 'Offline fixture' }
function Test-OreMenuKey { return $true }
function Read-OreMenuKey {
  # The host writes back the same glyph using a legacy attribute. Use a
  # distinctive color since RawUI reads RGB colors back as palette indices.
  $raw = $Host.UI.RawUI
  $logo = [Management.Automation.Host.Rectangle]::new(2,2,2,2)
  $label = if ([int]$env:ORE_TEST_WIDTH -lt 40) { [Management.Automation.Host.Rectangle]::new(2,6,2,6) }
           else { [Management.Automation.Host.Rectangle]::new(18,3,18,3) }
  $cell = $raw.GetBufferContents($logo)
  $version = $raw.GetBufferContents($label)
  if (!$ManageOnly -and !$SettingsOnly -and $script:greetingStep -eq 5) {
    $y = [Console]::CursorTop-1
    $above = $raw.GetBufferContents([Management.Automation.Host.Rectangle]::new(0,$y,12,$y))
    if ((-join ($above | ForEach-Object Character)) -cne 'Worker output') { throw 'Header repaint overwrote earlier output' }
  }
  [IO.File]::AppendAllText($env:ORE_TEST_FRAMES, "$($cell[0,0].Character)$($version[0,0].Character)|$($cell[0,0].ForegroundColor)/$($version[0,0].ForegroundColor)|$([Console]::CursorTop)"+[Environment]::NewLine)
  if ($ManageOnly -or $SettingsOnly -or $script:greetingStep -eq 0) {
    $item = $cell[0,0]; $item.ForegroundColor = 'Magenta'; $cell[0,0] = $item
    $raw.SetBufferContents([Management.Automation.Host.Coordinates]::new(2,2),$cell)
    $item = $version[0,0]; $item.ForegroundColor = 'Magenta'; $version[0,0] = $item
    $raw.SetBufferContents([Management.Automation.Host.Coordinates]::new($label.Left,$label.Top),$version)
  }
  if ($SettingsOnly -and [int]$env:ORE_TEST_WIDTH -lt 40) { [Console]::SetWindowSize(78,20) }
  if ($ManageOnly -or $SettingsOnly) { return 'Escape' }
  return @('DownArrow','Enter','DownArrow','DownArrow','Enter','Escape')[$script:greetingStep++]
}
$script:greetingStep = 0
if ($SettingsOnly) { [Console]::WriteLine('Worker output') }
`;
    writeFileSync(entry, readFileSync('ORE-launcher.bat','utf8').replace('# Bootstrap contract 2.', () => driver+'# Bootstrap contract 2.')
      .replace('$script:OreLanguage = if ($Language)', '$script:OreLanguage = if ($env:ORE_TEST_LANG) { $env:ORE_TEST_LANG } elseif ($Language)'));
    const script = `$ErrorActionPreference='Stop'
[Console]::BackgroundColor=$env:ORE_TEST_BG
[Console]::SetWindowSize([int]$env:ORE_TEST_WIDTH,20)
[Console]::Clear()
[Console]::WriteLine('Earlier terminal output')
& $env:ORE_TEST_ENTRY
exit $LASTEXITCODE`;
    const run = powershell(`$p=Start-Process (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile','-EncodedCommand',$env:ORE_TEST_SCRIPT)
exit $p.ExitCode`, { ORE_TEST_SCRIPT:Buffer.from(script,'utf16le').toString('base64'), ORE_TEST_FRAMES:frames, ORE_TEST_ENTRY:entry,
      ORE_TEST_LANG:language, ORE_TEST_WIDTH:String(width), ORE_TEST_BG:background, NO_COLOR:undefined, TERM:'xterm', ORE_NO_PAUSE:'1' });
    expect(run.status,run.stderr).toBe(0);
    const rows = readFileSync(frames,'utf8').trim().split(/\r?\n/u).map(line => line.split('|'));
    expect(rows.map(row=>row[0])).toEqual(Array(8).fill(language === 'ru' ? '█Л' : '█L'));
    const original = rows[0][1];
    expect(original).not.toContain('Magenta');
    expect(rows.map(row=>row[1])).toEqual([original,'Magenta/Magenta','Magenta/Magenta',original,original,original,original,original]);
    const menuTop = Number(rows[0][2]);
    expect(rows.map(row=>Number(row[2]))).toEqual([menuTop,menuTop,menuTop,menuTop,menuTop,menuTop,menuTop+1,menuTop+1]);
  });
  it('preserves untouched menu rows on keypress and replaces the menu on resize in a real Windows console', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(),'ORE console resize-'))); roots.push(root);
    const output = join(root,'frames.json');
    const script = `$ErrorActionPreference='Stop'
try {
  [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
  $batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
  $start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
  . ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
  $script:OreLanguage='ru'
  $frames=New-Object Collections.ArrayList
  Add-Type -Name Screen -Namespace ResizeTest -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int id);
[DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
public static extern bool ReadConsoleOutputCharacter(IntPtr handle, [Out] char[] text, int length, int origin, out int read);
'@
  function Read-Screen {
    $size=[Console]::BufferWidth*[Console]::BufferHeight
    $screen=New-Object 'char[]' $size
    $read=0
    if (![ResizeTest.Screen]::ReadConsoleOutputCharacter([ResizeTest.Screen]::GetStdHandle(-11),$screen,$size,0,[ref]$read)) {
      throw (New-Object ComponentModel.Win32Exception)
    }
    $null=$frames.Add([string]::new($screen,0,$read).TrimEnd())
  }
  function Test-OreMenuKey { return $true }
  function Read-OreMenuKey {
    Read-Screen
    switch ($script:step++) {
      0 {
        # Mark the heading's leading margin. A clear or a rewrite of the
        # unchanged heading between keystrokes will remove the marker.
        $anchor=[Console]::CursorTop
        [Console]::Write('##')
        [Console]::SetCursorPosition(0,$anchor)
        return 'Spacebar'
      }
      1 { return 'DownArrow' }
      2 { return 'Spacebar' }
      3 { return 'DownArrow' } # The database choice adds a multi-line hint.
      4 { return 'UpArrow' }
      5 { [Console]::SetWindowSize(36,16); [Console]::SetBufferSize(36,100); return 'UpArrow' }
      6 { [Console]::SetBufferSize(80,100); [Console]::SetWindowSize(80,20); return 'DownArrow' }
      default { [Console]::SetWindowSize(48,16); [Console]::SetBufferSize(48,100); return 'Escape' }
    }
  }
  foreach ($plain in @($true,$false)) {
    if ($plain) { [Console]::BackgroundColor='Black'; [Console]::ForegroundColor='Gray' }
    else { [Console]::BackgroundColor='Gray'; [Console]::ForegroundColor='Black' }
    [Console]::SetWindowSize(76,20); [Console]::SetBufferSize(76,100); [Console]::Clear()
    [Console]::WriteLine('Earlier terminal output')
    $env:TERM=if ($plain) { 'dumb' } else { 'xterm' }
    $script:OreTerminal=New-OreTerminal
    $script:OreTerminal.PlainConsole=$plain
    $script:step=0
    Show-OreGreeting $LauncherVersion
    $script:OreReport='C:\\ORE\\logs\\launcher.txt'
    Show-OreTerminalFailure installationLocked
    # The home menu resumes in its own presenter after the startup worker exits.
    $script:OreTerminal=New-OreTerminal
    $script:OreTerminal.PlainConsole=$plain
    $null=Read-OreChoice menuHome (Get-OreMessage menuLatest) @(
      (New-OreChoice (Get-OreMessage menuStart) start)
      (New-OreChoice (Get-OreMessage menuManage) manage)
      (New-OreChoice (Get-OreMessage menuLocate) database)
    ) -AutoStartSeconds 3
    Read-Screen
  }
  [IO.File]::WriteAllText($env:ORE_TEST_SCREEN,(ConvertTo-Json -InputObject $frames))
} catch { [IO.File]::WriteAllText($env:ORE_TEST_SCREEN,$_.Exception.ToString()); exit 1 }`;
    const run=powershell(`$child=Start-Process (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -PassThru -Wait -ArgumentList @('-NoProfile','-EncodedCommand',$env:ORE_TEST_SCRIPT)
exit $child.ExitCode`,{ORE_TEST_BATCH:resolve('ORE-launcher.bat'),ORE_TEST_SCRIPT:Buffer.from(script,'utf16le').toString('base64'),ORE_TEST_SCREEN:output});
    const contents=existsSync(output) ? readFileSync(output,'utf8') : '';
    expect(run.status,run.stderr+contents).toBe(0);
    const frames: string[]=JSON.parse(contents);
    const focusByStep = [messages.menuStart.ru, messages.menuStart.ru, messages.menuManage.ru, messages.menuManage.ru,
      messages.menuLocate.ru, messages.menuManage.ru, messages.menuStart.ru, messages.menuManage.ru];
    const framesPerConsole = focusByStep.length + 1; // Escape removes the menu.
    expect(frames).toHaveLength(2 * framesPerConsole);
    for (const [index,frame] of frames.entries()) {
      expect(frame).toContain('Earlier terminal output');
      expect(frame).toContain('Open Roleplay Engine');
      const step=index % framesPerConsole;
      expect(frame.includes('##'), `untouched heading in frame ${index}`).toBe(step>=1 && step<=5);
      expect(frame.includes(messages.menuStartCountdown.ru.replace('{seconds}','3'))).toBe(step===0);
      expect(frame.replace(/\s+/gu,' ').includes(messages.menuDatabaseHint.ru)).toBe(step===4);
      if (step<=5) expect(frame.split(messages.menuKeys.ru)).toHaveLength(2);
      if (step===0) {
        expect(frame).toContain('┌─');
        expect(frame).toContain(messages.launchStopped.ru);
        expect(frame.split('launcher.txt')).toHaveLength(2);
        expect(frame).toContain('└─');
        expect(frame.indexOf('└─')).toBeLessThan(frame.indexOf(messages.menuHome.ru));
      }
      for (const label of [messages.menuHome.ru,messages.menuStart.ru,messages.menuManage.ru]) {
        expect(frame.split(label).length-1,`frame ${index}, ${label}\n${frame.trimEnd()}`).toBe(step===focusByStep.length ? 0 : 1);
      }
      if (step<focusByStep.length) expect(frame).toContain('› '+focusByStep[step]);
    }
  });
  it('keeps Next page and the focused release inside the visible console rectangle after resizing', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(),'ORE release viewport-'))); roots.push(root);
    const output = join(root,'viewport.json');
    const script = `$ErrorActionPreference='Stop'
try {
  [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false
  $batch=[IO.File]::ReadAllText($env:ORE_TEST_BATCH)
  $start=$batch.LastIndexOf('# ORE_POWERSHELL_PAYLOAD')+'# ORE_POWERSHELL_PAYLOAD'.Length
  . ([scriptblock]::Create($batch.Substring($start,$batch.IndexOf('# Bootstrap contract 2.')-$start)))
  $script:OreLanguage='ru'
  [Console]::SetWindowSize(38,16); [Console]::SetBufferSize(38,100)
  $script:OreTerminal=New-OreTerminal
  Show-OreGreeting $LauncherVersion
  $options=@(foreach ($name in @('Весна','Лето','Длинное русское название выпуска с полным описанием изменений','Осень','Зима')) {
    New-OreChoice $name local -Columns @($name,'2026-11-30','Совместима')
  })
  Format-OreVersionRows $options
  $options+=New-OreChoice (Get-OreMessage menuNext) next
  $options+=New-OreChoice (Get-OreMessage menuBack) back
  $frames=New-Object Collections.ArrayList
  $script:step=0
  Add-Type -Name Viewport -Namespace ReleaseMenu -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int id);
[DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
public static extern bool ReadConsoleOutputCharacter(IntPtr handle, [Out] char[] text, int length, int origin, out int read);
'@
  function Read-Viewport {
    $top=[Console]::WindowTop; $left=[Console]::WindowLeft
    $width=[Console]::WindowWidth
    $rows=for ($y=$top;$y -lt $top+[Console]::WindowHeight;$y++) {
      $line=New-Object 'char[]' $width
      $read=0
      if (![ReleaseMenu.Viewport]::ReadConsoleOutputCharacter([ReleaseMenu.Viewport]::GetStdHandle(-11),$line,$width,(($y -shl 16)+$left),[ref]$read)) {
        throw (New-Object ComponentModel.Win32Exception)
      }
      [string]::new($line,0,$read)
    }
    return $rows -join ' '
  }
  $idle=New-Object Collections.ArrayList
  function Test-OreMenuKey {
    if ($script:step -eq 5 -and $idle.Count -lt 2) {
      $null=$idle.Add(@{width=[Console]::WindowWidth;view=(Read-Viewport)})
      if ($idle.Count -eq 1) { [Console]::SetBufferSize(90,100); [Console]::SetWindowSize(90,23) }
      else { [Console]::SetWindowSize(38,16); [Console]::SetBufferSize(38,100) }
      return $false
    }
    return $true
  }
  function Read-OreMenuKey {
    $null=$frames.Add((Read-Viewport))
    switch ($script:step++) {
      5 { [Console]::SetBufferSize(90,100); [Console]::SetWindowSize(90,23); return 'UpArrow' }
      6 { [Console]::SetWindowSize(38,16); [Console]::SetBufferSize(38,100); return 'DownArrow' }
      7 { return 'Enter' }
      default { return 'DownArrow' }
    }
  }
  $choice=Read-OreChoice menuGithub (Get-OreMessage menuPage @{page=1}) $options
  $words=1..80 | ForEach-Object { 'глава'+$_.ToString('00') }
  $details=New-Object Collections.ArrayList
  function Read-OreMenuKey {
    $null=$details.Add((Read-Viewport))
    if ($details.Count -eq 1) { return 'RightArrow' }
    if ($details.Count -eq 2) { return 'LeftArrow' }
    if ($details.Count -lt 12 -and $details[$details.Count-1] -notlike '*глава80*') { return 'RightArrow' }
    return 'Enter'
  }
  $longChoice=Read-OreChoice menuGithub '' @((New-OreChoice ('Заголовок '+($words -join ' ')) local))
  [IO.File]::WriteAllText($env:ORE_TEST_SCREEN,(ConvertTo-Json -Depth 4 @{frames=$frames;idle=$idle;action=$choice.Action;details=$details;longAction=$longChoice.Action}))
} catch { [IO.File]::WriteAllText($env:ORE_TEST_SCREEN,$_.Exception.ToString()); exit 1 }`;
    const run=powershell(`$child=Start-Process (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -PassThru -Wait -ArgumentList @('-NoProfile','-EncodedCommand',$env:ORE_TEST_SCRIPT)
exit $child.ExitCode`,{ORE_TEST_BATCH:resolve('ORE-launcher.bat'),ORE_TEST_SCRIPT:Buffer.from(script,'utf16le').toString('base64'),ORE_TEST_SCREEN:output});
    const contents=existsSync(output) ? readFileSync(output,'utf8') : '';
    expect(run.status,run.stderr+contents).toBe(0);
    const {frames,idle,action,details,longAction}=JSON.parse(contents) as {
      frames:string[];idle:{width:number;view:string}[];action:string;details:string[];longAction:string;
    };
    expect(action).toBe('next');
    expect(frames[5], 'Next page in the 38-column, 16-row viewport').toContain('› '+messages.menuNext.ru);
    expect(idle.map(frame=>frame.width)).toEqual([38,90]);
    for (const frame of idle) expect(frame.view).toContain('› '+messages.menuNext.ru);
    const labels=['Весна','Лето','Длинное','Осень','Зима',messages.menuNext.ru,'Зима',messages.menuNext.ru];
    expect(frames).toHaveLength(labels.length);
    labels.forEach((label,i)=>expect(frames[i], `viewport ${i}`).toContain('› '+label));
    expect(frames[2].replace(/\s+/gu,' ')).toContain('Длинное русское название выпуска с полным описанием изменений');
    expect(longAction).toBe('local');
    expect(details[0]).toBe(details[2]);
    expect(details[1]).not.toBe(details[0]);
    for (const page of details) expect(page).toContain('› Заголовок');
    const allPages=details.join(' ');
    for (let i=1;i<=80;i++) expect(allPages).toContain('глава'+String(i).padStart(2,'0'));
  });
  it.each(['en', 'ru'] as const)('keeps the ready address during updates and replaces it on shutdown or failure (%s)', language => {
    const result = powershell(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$helper = [IO.File]::ReadAllText($env:ORE_TEST_HELPER)
. ([scriptblock]::Create($helper.Substring(0,$helper.IndexOf('# The installed helper owns the lease'))))
$script:OreLanguage=$env:ORE_TEST_LANGUAGE
$script:OreTerminal=@{Title='launching'; Role='accent'; Symbol=''; Color=$false}
$script:OreReport='C:\\ORE\\logs\\startup.txt'
# Capture complete user-visible frames in place of cursor movement.
function Write-OreTerminalPanel { [Console]::WriteLine((ConvertTo-Json -Compress -InputObject (@(Get-OreTerminalLines 80) -join [Environment]::NewLine))) }
Show-OreMessage firstInstall
Show-OreMessage downloadingVersion
Receive-OreTerminalEvent starting
Receive-OreTerminalEvent 'openUrl https://user:password@localhost/'
Receive-OreTerminalEvent 'openUrl http://127.0.0.1:39172'
Show-OreMessage upToDate
Show-OreMessage updateCheckFailed
Show-OreMessage logFile @{absolutePath='C:\\ORE\\logs\\update.txt'}
Show-OreMessage updateReadyOnRestart
Receive-OreTerminalEvent browserFailed
Receive-OreTerminalEvent stopped
Show-OreMessage checkingUpdates
$script:OreTerminal=@{Title='launching'; Role='accent'; Symbol=''; Color=$false}
Receive-OreTerminalEvent starting
Receive-OreTerminalEvent portConflict
Show-OreMessage upToDate`, {
      ORE_TEST_HELPER: resolve('scripts/release/windows-package-launcher.ps1'), ORE_TEST_LANGUAGE: language,
    });
    expect(result.status, result.stderr).toBe(0);
    const frames: string[] = result.stdout.trim().split(/\r?\n/u).map(line => JSON.parse(line));
    const url = 'http://127.0.0.1:39172';
    expect(frames).toHaveLength(12);
    expect(frames[1]).toContain(messages.verifyNext[language]);
    expect(frames[2]).not.toContain(messages.verifyNext[language]);
    expect(frames.slice(0, 3).join('')).not.toContain(url);
    expect(frames.join('')).not.toContain('password');
    for (const frame of frames.slice(3, 9)) {
      expect(frame).toContain(url);
      expect(frame).toContain(messages.running[language]);
      expect(frame).toContain('Ctrl+C');
    }
    expect(frames[4]).toContain(messages.upToDate[language]);
    expect(frames[5]).toContain(messages.updateCheckFailed[language]);
    expect(frames[6]).toContain('update.txt');
    expect(frames[7]).toContain(messages.updateReadyOnRestart[language]);
    expect(frames[8]).toContain(messages.browserFailed[language]);
    expect(frames[9]).toContain(messages.stopped[language]);
    expect(frames[11]).toContain(messages.portConflict[language]);
    expect(frames[11]).toContain('startup.txt');
    expect(frames.slice(9).join('')).not.toContain(url);
    expect(frames.slice(9).join('')).not.toContain('update.txt');
  });
  it.each([
    ['en', 'prepared at shutdown', 'Update ready. Start ORE again to use the new version.'],
    ['ru', 'prepared at shutdown', 'Обновление готово. Запустите ORE снова, чтобы перейти на новую версию.'],
    ['en', 'prepared while running', 'Update ready. Start ORE again to use the new version.'],
    ['en', 'interrupted', ''],
    ['en', 'paused', ''],
  ] as const)('shows the shutdown notice for the right update state (%s, %s)', (language, update, notice) => {
    const root = mkdtempSync(join(tmpdir(), 'ORE-shutdown-update-')); roots.push(root);
    mkdirSync(join(root, 'cache', 'staging'), { recursive: true });
    writeFileSync(join(root, 'portable-launch.mjs'), '// ORE terminal events 1\n');
    if (update === 'paused') {
      mkdirSync(join(root, 'cache', 'prepared-update'));
      writeFileSync(join(root, 'updates-paused'), '');
    }
    const helper = join(root, 'windows-package-launcher.ps1');
    const source = readFileSync(resolve('scripts/release/windows-package-launcher.ps1'), 'utf8');
    const body = '# The installed helper owns the lease';
    const overrides = `function New-OreTerminal { return @{Title='launching'; Role='accent'; Symbol=''; Color=$false} }
function Write-OreTerminalPanel {
    $frames = @(@(Get-OreTerminalLines 42) -join "\`n"; @(Get-OreTerminalLines 80) -join "\`n")
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $frames))
}
function Assert-OreWindows { }
function Initialize-OreStandaloneHome($HomePath) { return $HomePath }
function Open-OrePackageReport { }
function Acquire-OrePackageLease($HomePath) { return [IO.File]::Create((Join-Path $HomePath 'cache/launcher.lease')) }
function Initialize-OreCancellation { }
function Assert-OreLegacyQuiescent { }
function Initialize-OrePackageEnvironment { }
function Test-OreInstalled { }
function Get-OreSelection { return @{Application=$Installation; Node='synthetic-node'} }
function Write-OreDiagnostic { }
function Invoke-OreProcess($Executable, $Arguments, $Report, [switch]$Console, $WhileRunning, $OnOutputLine) {
    & $OnOutputLine 'openUrl http://127.0.0.1:39172'
    [IO.File]::WriteAllText($env:ORE_LAUNCH_READY_RECEIPT, '')
    & $WhileRunning
    & $WhileRunning
    & $OnOutputLine 'stopping'
    & $OnOutputLine 'stopped'
    return 0
}
function Start-OrePackageMaintenance($Installation, $Selection, $LauncherVersion, $CheckForUpdate) {
    if (!$CheckForUpdate) { return }
    $cache = Join-Path $Installation 'cache'
    if ($env:ORE_TEST_UPDATE -eq 'prepared while running') {
        [IO.Directory]::Move((Join-Path $cache 'staging'), (Join-Path $cache 'prepared-update'))
        $script:OrePendingUpdates.Enqueue(@{Id='updateReadyOnRestart'; Parameters=@{}})
    }
    return @{Cache=$cache}
}
function Stop-OrePackageMaintenance($Maintenance) {
    if ($Maintenance -and $env:ORE_TEST_UPDATE -eq 'prepared at shutdown') {
        # The installer can publish its atomic receipt after the last foreground poll.
        [IO.Directory]::Move((Join-Path $Maintenance.Cache 'staging'), (Join-Path $Maintenance.Cache 'prepared-update'))
    }
}`;
    writeFileSync(helper, source.replace(body, () => overrides+'\n'+body));
    const result = powershell(`$ErrorActionPreference='Stop'
& $env:ORE_TEST_HELPER -Installed -Installation $env:ORE_TEST_ROOT -Invoking $env:ORE_TEST_ROOT -Language $env:ORE_TEST_LANGUAGE
exit $LASTEXITCODE`, {
      ORE_TEST_HELPER: helper, ORE_TEST_ROOT: root,
      ORE_TEST_LANGUAGE: language, ORE_TEST_UPDATE: update, ORE_SKIP_UPDATE: '0',
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(join(root, 'cache', 'prepared-update'))).toBe(update !== 'interrupted');
    const screens: string[][] = result.stdout.trim().split(/\r?\n/u).map(line => JSON.parse(line));
    if (update === 'prepared while running') expect(screens.flat().join('\n')).toContain(messages.updateReadyOnRestart[language]);
    const shutdown = screens.at(-1) ?? [];
    expect(shutdown).toHaveLength(2);
    for (const frame of shutdown) {
      expect(frame).toContain(messages.sessionEnded[language]);
      expect(frame).toContain(messages.stopped[language]);
      expect(frame).not.toContain('127.0.0.1');
      expect(frame).not.toContain(messages.updateReadyOnRestart[language]);
      if (notice) expect(frame).toContain(notice);
      else expect(frame).not.toContain('Update ready');
    }
  });
  it('runs the real Release builder with Git outside its sanitized PATH and retains clean-source guards',()=>{
    const f=fixture();f.copySource(a,source=>{
      for(const directory of ['src','public'])writeFileSync(join(source,directory,'sentinel.txt'),'tracked build input');
    });
    const source=join(f.root,`sources-${a}`,`Open-Roleplay-Engine-${a}`);
    const gitPath=powershell('(Get-Command git.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source').stdout.trim();
    const git=(...args:string[])=>{
      const result=spawnSync(gitPath,['-C',source,...args],{encoding:'utf8'});
      expect(result.status,result.stdout+result.stderr).toBe(0);return result.stdout.trim();
    };
    git('init','-q','-b','main');git('config','core.autocrlf','false');git('add','.');
    git('-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-qm','Synthetic release');
    const commit=git('rev-parse','HEAD');mkdirSync(join(f.home,'cache'),{recursive:true});
    cpSync(join(f.root,'toolkit.zip'),join(f.home,`cache/node-v${process.versions.node}-win-x64.zip`));
    const run=(sha=commit,branch='main')=>spawnSync(ps,['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',join(source,'scripts/release/build-portable.ps1'),'-Mode','Release','-ReleaseBranch',branch,'-Commit',sha,'-Destination',f.home],{
      encoding:'utf8',timeout:40000,env:{...process.env,PATH:`${join(gitPath,'..')};${process.env.SystemRoot}\\System32`},
    });
    const built=run();expect(built.status,built.stdout+built.stderr+'\n'+f.logs()).toBe(0);
    // A staging candidate keeps its actual SHA even before it belongs to main.
    const mainCommit=commit;
    writeFileSync(join(source,'src/sentinel.txt'),'staging candidate');git('add','.');
    git('-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-qm','Synthetic staging candidate');
    const stagedCommit=git('rev-parse','HEAD');
    git('checkout','--detach',stagedCommit);
    git('update-ref','refs/heads/main',mainCommit);
    git('update-ref','refs/remotes/origin/staging',stagedCommit);
    const notMain=run(stagedCommit);expect(notMain.status).not.toBe(0);
    const staged=run(stagedCommit,'staging');expect(staged.status,staged.stdout+staged.stderr+'\n'+f.logs()).toBe(0);
    const pointer=readFileSync(join(f.home,'current'),'utf8');const id=pointer.split('\n')[0];
    expect(JSON.parse(readFileSync(join(f.home,'app',id,'build-info.json'),'utf8'))).toMatchObject({kind:'release',commit:stagedCommit});
    expect(existsSync(join(f.home,'cache/build.lock'))).toBe(false);
    const wrong=run('0'.repeat(40),'staging');expect(wrong.status).not.toBe(0);expect(wrong.stderr).toContain('exact full checked-out commit');
    writeFileSync(join(source,'src/sentinel.txt'),'dirty');const dirty=run(stagedCommit,'staging');expect(dirty.status).not.toBe(0);expect(dirty.stderr).toContain('Release source must be clean');
    expect(readFileSync(join(f.home,'current'),'utf8')).toBe(pointer);
  },60000);
  it('rebuilds after a killed development builder without clearing locks or changing retained state',async()=>{
    const f=fixture();f.copySource();
    const source=join(f.root,`sources-${a}`,`Open-Roleplay-Engine-${a}`);
    const gitPath=powershell('(Get-Command git.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source').stdout.trim();
    const git=(...args:string[])=>{
      const result=spawnSync(gitPath,['-C',source,...args],{encoding:'utf8'});
      expect(result.status,result.stdout+result.stderr).toBe(0);
    };
    git('init','-q','-b','main');git('add','.');
    git('-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-qm','Synthetic development source');
    mkdirSync(join(f.home,'cache'),{recursive:true});
    cpSync(join(f.root,'toolkit.zip'),join(f.home,`cache/node-v${process.versions.node}-win-x64.zip`));
    const args=['-NoProfile','-ExecutionPolicy','RemoteSigned','-File',join(source,'scripts/release/build-portable.ps1'),'-Mode','Development','-ReuseDevelopmentDependencies','-Destination',f.home];
    const env={...process.env,PATH:`${join(gitPath,'..')};${process.env.SystemRoot}\\System32`};
    const build=()=>spawnSync(ps,args,{encoding:'utf8',timeout:40000,env});
    const first=build();expect(first.status,first.stdout+first.stderr+'\n'+f.logs()).toBe(0);
    const pointer=readFileSync(join(f.home,'current'),'utf8');
    const database=join(f.home,'data/retained.sqlite');writeFileSync(database,'synthetic retained data');
    writeFileSync(join(f.home,'.env'),'SYNTHETIC_SETTING=preserved\n');
    writeFileSync(join(f.root,'hold-build'),'');
    // Exercise two consecutive controller losses, including dirty working-tree
    // input. Killing the real builder bypasses PowerShell finally cleanup.
    for(const edit of ['first local edit','different local edit']){
      writeFileSync(join(source,'src/local-edit.txt'),edit);
      rmSync(join(f.root,'build-entered'),{force:true});
      const child=spawn(ps,args,{env,stdio:'ignore'});
      const running=observe(child);
      await expect.poll(()=>existsSync(join(f.root,'build-entered')),{timeout:30000}).toBe(true);
      const blocked=build();expect(blocked.status,blocked.stdout+blocked.stderr).not.toBe(0);
      expect(readFileSync(join(f.home,'current'),'utf8')).toBe(pointer);
      expect(readFileSync(database,'utf8')).toBe('synthetic retained data');
      child.kill();await running.done;
      expect(existsSync(join(f.home,'cache/build.lock'))).toBe(false);
    }
    rmSync(join(f.root,'hold-build'));
    const restarted=build();expect(restarted.status,restarted.stdout+restarted.stderr+'\n'+f.logs()).toBe(0);
    expect(readFileSync(join(f.home,'current'),'utf8')).not.toBe(pointer);
    expect(readFileSync(database,'utf8')).toBe('synthetic retained data');
    expect(readFileSync(join(f.home,'.env'),'utf8')).toBe('SYNTHETIC_SETTING=preserved\n');
    expect(existsSync(join(f.home,'cache/build.lock'))).toBe(false);
    const installs=()=>readFileSync(join(f.root,'build-calls'),'utf8').match(/ci --include=dev/gu)?.length ?? 0;
    expect(installs()).toBe(1);
    const packaged=spawnSync(process.execPath,[join(source,'scripts/release/package-portable.mjs'),f.home,join(f.root,'artifacts')],{encoding:'utf8'});
    expect(packaged.status).not.toBe(0);
    expect(packaged.stderr).toContain('Create a normal portable build before packaging');
    expect(existsSync(join(f.root,'artifacts'))).toBe(false);
    // Source edits reused dependencies above; either package input must instead
    // invalidate the cache, even when the other file remains byte-for-byte equal.
    writeFileSync(join(source,'package.json'),'{"type":"module","private":true}');
    const manifestChanged=build();expect(manifestChanged.status,manifestChanged.stdout+manifestChanged.stderr).toBe(0);
    expect(installs()).toBe(2);
    writeFileSync(join(source,'package-lock.json'),'changed synthetic lockfile');
    const lockChanged=build();expect(lockChanged.status,lockChanged.stdout+lockChanged.stderr).toBe(0);
    expect(installs()).toBe(3);
    const retained=readFileSync(join(f.home,'current'),'utf8');
    expect(readdirSync(join(f.home,'app'))).toEqual([retained.split('\n')[0]]);
    expect(readdirSync(join(f.home,'cache/development-dependencies'),{withFileTypes:true}).filter(entry=>entry.isDirectory())).toHaveLength(1);
    writeFileSync(join(source,'scripts/release/native-smoke.mjs'),'throw Error("SYNTHETIC native verification failed");');
    const nativeFailed=build();expect(nativeFailed.status).not.toBe(0);
    expect(nativeFailed.stdout+nativeFailed.stderr).toContain('SYNTHETIC native verification failed');
    expect(installs()).toBe(3);
    expect(readFileSync(join(f.home,'current'),'utf8')).toBe(retained);
    writeFileSync(join(source,'scripts/release/native-smoke.mjs'),'// Native verification restored.');
    const retry=build();expect(retry.status,retry.stdout+retry.stderr).toBe(0);
    expect(installs()).toBe(4);
    const ready=readFileSync(join(f.home,'current'),'utf8');
    const dependency=join(f.home,'app',ready.split('\n')[0],'node_modules/better-sqlite3/index.cjs');
    chmodSync(dependency,0o644);
    writeFileSync(dependency,readFileSync(dependency,'utf8')+'\n// Simulated changed cache bytes.');
    chmodSync(dependency,0o444);
    const damaged=build();expect(damaged.status).not.toBe(0);
    expect(damaged.stdout+damaged.stderr).toContain('Development dependency cache changed');
    expect(readFileSync(join(f.home,'current'),'utf8')).toBe(ready);
    const repaired=build();expect(repaired.status,repaired.stdout+repaired.stderr).toBe(0);
    expect(installs()).toBe(5);
    expect(readFileSync(database,'utf8')).toBe('synthetic retained data');
  },120000);
  it('preserves the native spawn failure when no child was created',()=>{
    const root=mkdtempSync(join(tmpdir(),'ORE-process-failure-'));roots.push(root);
    const result=powershell(`$ErrorActionPreference='Stop';. $env:ORE_PROCESS_TOOLS
try { Invoke-OreProcess $env:ORE_MISSING_PROGRAM @() $env:ORE_PROCESS_REPORT;exit 2 }
catch { $cause=$_.Exception;while($cause.InnerException){$cause=$cause.InnerException};[Console]::WriteLine($cause.GetType().FullName);exit 0 }`,{ORE_PROCESS_TOOLS:resolve('scripts/release/windows-standalone-common.ps1'),ORE_MISSING_PROGRAM:join(root,'absent.exe'),ORE_PROCESS_REPORT:join(root,'report.txt')});
    expect(result.status,result.stdout+result.stderr).toBe(0);expect(result.stdout.trim()).toBe('System.ComponentModel.Win32Exception');
  });
  it('delivers interactive output while the child runs and drains the final status on cancellation', () => {
    const root = mkdtempSync(join(tmpdir(), 'ORE-terminal-events-')); roots.push(root);
    const child = join(root, 'foreground.mjs');
    writeFileSync(child, `
      import { existsSync } from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      console.log('openUrl http://127.0.0.1:39172');
      const deadline = Date.now() + 8000;
      while (!existsSync(process.env.ORE_TEST_ACK)) {
        if (Date.now() >= deadline) throw new Error('Presenter did not acknowledge readiness');
        await delay(10);
      }
      console.error('private diagnostic');
      console.log('stopped');
      process.exitCode = 42;
    `);
    const report = join(root, 'launcher.txt');
    const result = powershell(`$ErrorActionPreference='Stop'; . $env:ORE_PROCESS_TOOLS
function Test-OreCancellation { return [IO.File]::Exists($env:ORE_TEST_ACK) }
$present = { param($line)
    [Console]::WriteLine($line)
    if ($line.StartsWith('openUrl ')) { [IO.File]::WriteAllText($env:ORE_TEST_ACK,'') }
}
exit (Invoke-OreProcess $env:ORE_TEST_NODE @($env:ORE_TEST_CHILD) $env:ORE_TEST_REPORT -Console -OnOutputLine $present)`, {
      ORE_TEST_NODE: process.execPath, ORE_PROCESS_TOOLS: resolve('scripts/release/windows-standalone-common.ps1'),
      ORE_TEST_CHILD: child, ORE_TEST_ACK: join(root, 'ack'), ORE_TEST_REPORT: report,
    });
    expect(result.status, result.stdout + result.stderr).toBe(42);
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual(['openUrl http://127.0.0.1:39172', 'stopped']);
    expect(readFileSync(report, 'utf8')).toContain('private diagnostic');
  });
  it('validates every ZIP name/type/collision before writing any extracted content',()=>{
    const root=mkdtempSync(join(tmpdir(),'ORE-zip-policy-'));roots.push(root);
    const cases=[['Open-Roleplay-Engine-'+a+'/src/a','Open-Roleplay-Engine-'+a+'/../escape'],['X/src/a'],['Open-Roleplay-Engine-'+a+'/src/CON.txt'],['Open-Roleplay-Engine-'+a+'/src/a:stream'],['Open-Roleplay-Engine-'+a+'/src/A','Open-Roleplay-Engine-'+a+'/src/a'],['Open-Roleplay-Engine-'+a+'/src/name.'],['Open-Roleplay-Engine-'+a+'/src/file','Open-Roleplay-Engine-'+a+'/src/file/nested'],['Open-Roleplay-Engine-'+a+'/C:/x'],['Open-Roleplay-Engine-'+a+'/src/link']];
    cases.push(['Roleplay-Engine-'+a+'/src/a'], ['Open-Roleplay-Engine-'+b+'/src/a']);
    for(let index=0;index<cases.length;index++){
      const archive=join(root,`bad-${index}.zip`),destination=join(root,`out-${index}`);
      const result=powershell(`$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression;Add-Type -AssemblyName System.IO.Compression.FileSystem
$z=[IO.Compression.ZipFile]::Open($env:ORE_BAD_ARCHIVE,[IO.Compression.ZipArchiveMode]::Create)
foreach($name in ($env:ORE_BAD_NAMES|ConvertFrom-Json)){$entry=$z.CreateEntry($name);if($name.EndsWith('/link')){$entry.ExternalAttributes=-1610612736}}
$z.Dispose();. $env:ORE_ZIP_POLICY
try{Expand-OreZip $env:ORE_BAD_ARCHIVE ('Open-Roleplay-Engine-'+$env:ORE_BAD_COMMIT) $env:ORE_BAD_OUTPUT;exit 2}catch{if([IO.Directory]::Exists($env:ORE_BAD_OUTPUT)){exit 3};exit 0}`,{ORE_BAD_ARCHIVE:archive,ORE_BAD_NAMES:JSON.stringify(cases[index]),ORE_ZIP_POLICY:resolve('scripts/release/windows-snapshot.ps1'),ORE_BAD_COMMIT:a,ORE_BAD_OUTPUT:destination});
      expect(result.status,`${index}: ${result.stdout+result.stderr}`).toBe(0);expect(existsSync(destination)).toBe(false);
    }
  },30000);
});
