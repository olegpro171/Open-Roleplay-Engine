import { afterEach, describe, expect, it } from 'vitest';
import { fork, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createHistoricalStory, releaseServer } from './support/release-server.js';

const directories: string[] = [];
const knowledgeArtifacts = ['dist/guide/index.json', 'dist/server/knowledge/index.json'];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function fixture(homeName = 'home', includeSqlite = false) {
  const root = mkdtempSync(join(tmpdir(), 'ORE artifact-история-')); directories.push(root);
  const work = join(root, 'work'), home = join(root, homeName), notices = join(root, 'notices');
  mkdirSync(home); mkdirSync(join(home, 'cache')); mkdirSync(join(home, 'app')); mkdirSync(notices); writeFileSync(join(notices, 'LICENSE'), 'Synthetic notice');
  for (const directory of ['dist/client/assets', 'dist/server/server', 'dist/server/shared', 'dist/guide', 'dist/server/knowledge', 'migrations', 'node_modules/.bin', 'node_modules/pkg', 'docs/guide', 'scripts']) mkdirSync(join(work, directory), { recursive: true });
  cpSync(resolve('scripts/release'), join(work, 'scripts/release'), { recursive: true });
  writeFileSync(join(work, 'scripts/release/native-smoke.mjs'), '// Native loading is covered by the real packaged smoke; this isolates staging.');
  writeFileSync(join(work, 'package.json'), JSON.stringify({ type: 'module', version: '0.1.0' })); writeFileSync(join(work, 'package-lock.json'), '{}');
  writeFileSync(join(work, 'dist/server/shared/build-info.js'), 'export const databaseSchemaVersion = 13;');
  writeFileSync(join(work, 'dist/server/server/main.js'), releaseServer); writeFileSync(join(work, 'dist/server/server/picture-worker.js'), '');
  writeFileSync(join(work, 'dist/client/index.html'), '<title>ORE</title>'); writeFileSync(join(work, 'dist/client/assets/app.js'), 'Synthetic asset');
  writeFileSync(join(work, 'dist/guide/index.json'), JSON.stringify({ title: 'Lorebooks' }));
  writeFileSync(join(work, 'dist/server/knowledge/index.json'), JSON.stringify({ title: 'Lorebooks', actions: ['inspect_lore'] }));
  writeFileSync(join(work, 'docs/guide/AGENTS.md'), 'Source-only authoring rules');
  writeFileSync(join(work, 'migrations/0014_library_sorting.sql'), '-- Synthetic migration');
  writeFileSync(join(work, 'docs/RELEASES.md'), 'Synthetic current startup and recovery instructions');
  writeFileSync(join(work, 'LICENSE'), 'Synthetic project license');
  writeFileSync(join(work, 'node_modules/pkg/bin.js'), '');
  if (includeSqlite) cpSync(resolve('node_modules/better-sqlite3'), join(work, 'node_modules/better-sqlite3'), { recursive: true });
  if (process.platform !== 'win32') symlinkSync('../pkg/bin.js', join(work, 'node_modules/.bin/example'));
  for (const directory of ['data', 'languages', 'tests']) { mkdirSync(join(work, directory)); writeFileSync(join(work, directory, 'PRIVATE'), 'synthetic private fixture'); }
  writeFileSync(join(work, '.env'), 'synthetic private environment');
  mkdirSync(join(home, 'data')); writeFileSync(join(home, 'data/PRIVATE'), 'synthetic installed private data');
  writeFileSync(join(home, 'database-path.txt'), '/synthetic/private/original-data.sqlite');
  writeFileSync(join(home, 'update-source.txt'), '/synthetic/private/source-checkout');
  const runtime = `node-v24.19.0-${process.platform}-${process.arch}`;
  mkdirSync(join(home, 'runtime', runtime), { recursive: true }); writeFileSync(join(home, 'runtime', runtime, 'LICENSE'), 'Synthetic runtime license');
  const install = (commit = 'a'.repeat(40), mode = '--development') => spawnSync(process.execPath, [resolve('scripts/release/stage.mjs'), 'install', work, home, mode, commit, runtime, 'b'.repeat(64), notices], { encoding: 'utf8' });
  const installed = install(); expect(installed.status, installed.stderr).toBe(0);
  const id = readFileSync(join(home, 'current'), 'utf8').split('\n')[0];
  const application = join(home, 'app', id);
  return { root, work, home, application, install };
}

it.each(knowledgeArtifacts)('keeps the selected build if a new release lacks %s', path => {
  const f = fixture(), previous = readFileSync(join(f.home, 'current'), 'utf8');
  rmSync(join(f.work, path));
  const result = f.install('c'.repeat(40), '--release');
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(path);
  expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(previous);
  expect(readFileSync(join(f.application, path), 'utf8')).toContain('Lorebooks');
});

it('lists the staged build through the installed recovery command', () => {
  const windows = process.platform === 'win32';
  const { root, home } = fixture(windows ? 'ORE-internal' : 'home');
  const [id, runtime] = readFileSync(join(home, 'current'), 'utf8').trim().split('\n');
  if (windows) {
    expect(existsSync(join(home, 'start-app.bat'))).toBe(false);
    writeFileSync(join(home, '.ore-installation'), 'ORE-installation:1\n');
  }
  const bin = join(home, 'runtime', runtime, windows ? '' : 'bin');
  mkdirSync(bin, { recursive: true });
  cpSync(process.execPath, join(bin, windows ? 'node.exe' : 'node'));
  const result = spawnSync(windows ? 'cmd.exe' : './recover.command',
    windows ? ['/d', '/c', '.\\ORE-internal\\recover-app.bat', '--list'] : ['--list'],
    { cwd: windows ? root : home, encoding: 'utf8', env: { ...process.env, ORE_NO_PAUSE: '1' }, timeout: 30000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain(`${id}  schema 13  current`);
});

describe.skipIf(process.platform === 'win32')('portable artifact boundaries', () => {
  it('rejects server and launcher startup failures after a successful native smoke without activating or touching saved data', () => {
    const f = fixture(), previous = readFileSync(join(f.home, 'current'), 'utf8');
    writeFileSync(join(f.work, 'dist/server/server/main.js'), 'throw new Error("Synthetic server startup failure");');
    const server = f.install('c'.repeat(40));
    expect(server.status).not.toBe(0); expect(server.stderr).toContain('Application startup check failed');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(previous);
    writeFileSync(join(f.work, 'dist/server/server/main.js'), releaseServer);
    writeFileSync(join(f.work, 'scripts/release/portable-launch.mjs'), 'process.exit(0);');
    const launcher = f.install('d'.repeat(40));
    expect(launcher.status).not.toBe(0); expect(launcher.stderr).toContain('Application startup check failed');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(previous);
    expect(readdirSync(join(f.home, 'data'))).toEqual(['PRIVATE']);
    expect(readFileSync(join(f.home, 'data/PRIVATE'), 'utf8')).toBe('synthetic installed private data');
    expect(readdirSync(join(f.home, 'cache')).filter(name => name.startsWith('startup-check-'))).toEqual([]);
  });
  it('retains an explicit previous working selection when activating a startup-verified replacement', () => {
    const f = fixture(), previous = readFileSync(join(f.home, 'current'), 'utf8');
    writeFileSync(join(f.home, 'working'), previous);
    const next = f.install('c'.repeat(40)); expect(next.status, next.stderr).toBe(0);
    expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(previous);
    expect(readFileSync(join(f.home, 'working'), 'utf8')).toBe(previous);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).not.toBe(previous);
    expect(existsSync(join(f.home, 'recover.command'))).toBe(true);
  });
  it('keeps the last live working build through replacement and removes superseded untried builds', () => {
    const f = fixture(), first = readFileSync(join(f.home, 'current'), 'utf8');
    writeFileSync(join(f.home, 'working'), first);
    expect(f.install('b'.repeat(40)).status).toBe(0);
    expect(readdirSync(join(f.home, 'app'))).toHaveLength(2);

    const result = f.install('c'.repeat(40), '--local-development');
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const selected = readFileSync(join(f.home, 'current'), 'utf8');
    const id = selected.split('\n')[0];
    const firstId = first.split('\n')[0];
    expect(readdirSync(join(f.home, 'app')).sort()).toEqual([firstId, id].sort());
    expect(readdirSync(join(f.home, 'recovery')).sort()).toEqual(['current', firstId, id].sort());
    expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(first);
    expect(readFileSync(join(f.home, 'working'), 'utf8')).toBe(first);
    expect(readFileSync(join(f.home, 'data/PRIVATE'), 'utf8')).toBe('synthetic installed private data');

    writeFileSync(join(f.work, 'dist/server/server/main.js'), 'throw new Error("Synthetic dev startup failure");');
    const failed = f.install('d'.repeat(40), '--local-development');
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('Synthetic dev startup failure');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selected);
    expect(readdirSync(join(f.home, 'app')).sort()).toEqual([firstId, id].sort());
  });
  it('removes an obsolete macOS build containing only extra Finder metadata', () => {
    const f = fixture();
    for (const dir of [f.application, join(f.application, 'node_modules')]) {
      writeFileSync(join(dir, '.DS_Store'), Buffer.from('0000000142756431', 'hex'));
    }
    const next = f.install('d'.repeat(40), '--local-development');
    expect(next.status, next.stderr).toBe(0);
    expect(existsSync(f.application)).toBe(false);
  });
  it('preserves databases created inside old application directories by earlier installed launchers', () => {
    const f = fixture();
    const unexpected = join(f.application, 'external', '.DS_Store');
    mkdirSync(join(f.application, 'external'));
    createHistoricalStory(unexpected, 'Chat stored inside legacy payload');
    const before = readFileSync(unexpected);
    const result = f.install('d'.repeat(40), '--local-development');
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(unexpected)).toBe(true);
    expect(readFileSync(unexpected).equals(before)).toBe(true);
    const list = spawnSync(process.execPath, [resolve('scripts/release/recover.mjs'), f.home, '--list'], { encoding: 'utf8' });
    expect(list.stdout).toContain('retained-file "external/.DS_Store"');
  });
  it('can explicitly return to the last working build after a staged replacement fails only on live startup', async () => {
    const f = fixture('home', true), saved = join(f.home, 'data/roleplay.sqlite');
    createHistoricalStory(saved, 'Keep this chat after the failed update');
    const before = readFileSync(saved);
    const first = readFileSync(join(f.home, 'current'), 'utf8');
    const location = { version: 1, default: { kind: 'installation' }, established: [{ kind: 'installation' }] };
    writeFileSync(join(f.home, 'database-location.json'), JSON.stringify(location, null, 2)+'\n');
    const runtimeBin = join(f.home, 'runtime', first.trim().split('\n')[1], 'bin');
    mkdirSync(runtimeBin); symlinkSync(process.execPath, join(runtimeBin, 'node'));
    const env = { ...process.env, ROLEPLAY_DATABASE: saved, ORE_OPEN_BROWSER: '0', ROLEPLAY_PORT: '0' };
    async function startWorkingBuild() {
      const child = spawn(join(f.home, 'start.command'), [], { env, timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] });
      const stopped = once(child, 'close');
      let errors = '';
      child.stderr.on('data', chunk => { errors += chunk; });
      try {
        for await (const line of createInterface({ input: child.stdout })) {
          const url = /http:\/\/127\.0\.0\.1:(\d+)/u.exec(line);
          if (url) {
            const response = await fetch(url[0] + '/api/session');
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ desktop: true, authenticated: false });
            return url[1];
          }
        }
        throw new Error('Installed app exited before readiness. ' + errors);
      } finally {
        child.kill('SIGTERM');
        await stopped;
      }
    }
    env.ROLEPLAY_PORT = await startWorkingBuild();
    expect(readFileSync(join(f.home, 'working'), 'utf8')).toBe(first);
    const good = f.install('b'.repeat(40), '--local-development');
    expect(good.status, good.stderr).toBe(0);
    const second = readFileSync(join(f.home, 'current'), 'utf8');
    expect(await startWorkingBuild()).toBe(env.ROLEPLAY_PORT);
    expect(readFileSync(join(f.home, 'working'), 'utf8')).toBe(second);
    expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(first);
    writeFileSync(join(f.work, 'dist/server/server/main.js'), `import { existsSync } from 'node:fs';\nif (existsSync(process.env.ROLEPLAY_DATABASE)) throw new Error('Failure against established story');\n${releaseServer}`);
    const update = f.install('c'.repeat(40), '--local-development');
    expect(update.status, update.stderr).toBe(0);
    const candidate = readFileSync(join(f.home, 'current'), 'utf8');
    expect(candidate).not.toBe(first);
    const start = spawnSync(join(f.home, 'start.command'), [], { env, encoding: 'utf8', timeout: 10000 });
    expect(start.status, start.stderr + start.stdout).toBe(1);
    const reports = readdirSync(join(f.home, 'logs')).map(name => readFileSync(join(f.home, 'logs', name), 'utf8')).join('\n');
    expect(reports).toContain('Failure against established story');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(candidate);
    expect(readFileSync(join(f.home, 'working'), 'utf8')).toBe(second);
    expect(readFileSync(join(f.home, 'previous'), 'utf8')).toBe(first);
    expect(readdirSync(join(f.home, 'app'))).toHaveLength(3);
    const recover = spawnSync(join(f.home, 'recover.command'), ['--previous'], { env, encoding: 'utf8', timeout: 10000 });
    expect(recover.status, recover.stdout + recover.stderr).toBe(0);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(second);
    expect(existsSync(join(f.home, 'updates-paused'))).toBe(true);
    expect(await startWorkingBuild()).toBe(env.ROLEPLAY_PORT);
    expect(readdirSync(join(f.home, 'app')).sort()).toEqual([first, second].map(pointer => pointer.split('\n')[0]).sort());
    expect(existsSync(join(f.home, 'recovery', candidate.split('\n')[0], 'recover.mjs'))).toBe(true);
    expect(readFileSync(saved).equals(before)).toBe(true);
  }, 20000);
  it('moves disposable dependencies into a verified replacement and retains the selected app on a later failure', () => {
    const f = fixture();
    const previous = readFileSync(join(f.home, 'current'), 'utf8');
    const disposable = join(f.home, 'cache/build-test/source');
    cpSync(f.work, disposable, { recursive: true, verbatimSymlinks: true });
    const install = () => spawnSync(process.execPath, [resolve('scripts/release/stage.mjs'), 'install', disposable, f.home, '--development', 'c'.repeat(40), `node-v24.19.0-${process.platform}-${process.arch}`, 'b'.repeat(64), join(f.root, 'notices'), 'move-dependencies'], { encoding: 'utf8' });
    const inode = statSync(join(disposable, 'node_modules/pkg/bin.js')).ino;
    const success = install(); expect(success.status, success.stdout + success.stderr).toBe(0);
    const selected = readFileSync(join(f.home, 'current'), 'utf8');
    expect(selected).not.toBe(previous);
    expect(existsSync(join(disposable, 'node_modules'))).toBe(false);
    const application = join(f.home, 'app', selected.split('\n')[0]);
    expect(statSync(join(application, 'node_modules/pkg/bin.js')).ino).toBe(inode);
    expect(readFileSync(join(application, 'node_modules/.bin/example'), 'utf8')).toBe('');
    cpSync(join(f.work, 'node_modules'), join(disposable, 'node_modules'), { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(disposable, 'dist/server/server/main.js'), 'throw new Error("Synthetic moved-payload failure");');
    const failed = install(); expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('Synthetic moved-payload failure');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selected);
    expect(readFileSync(join(application, 'node_modules/pkg/bin.js'), 'utf8')).toBe('');
    expect(readFileSync(join(f.home, 'data/PRIVATE'), 'utf8')).toBe('synthetic installed private data');
    expect(readdirSync(join(f.home, 'cache'))).toEqual(['build-test']);
  });
  it('refuses to consume dependencies from source outside disposable installation work', () => {
    const f = fixture();
    const selected = readFileSync(join(f.home, 'current'), 'utf8');
    const result = spawnSync(process.execPath, [resolve('scripts/release/stage.mjs'), 'install', f.work, f.home, '--development', 'c'.repeat(40), `node-v24.19.0-${process.platform}-${process.arch}`, 'b'.repeat(64), join(f.root, 'notices'), 'move-dependencies'], { encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('disposable build work');
    expect(existsSync(join(f.work, 'node_modules/pkg/bin.js'))).toBe(true);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selected);
  });
  it('preserves internal npm symlinks and ships only app/runtime files with empty mutable directories', () => {
    const f = fixture(), output = join(f.root, 'output');
    for (const file of ['build-info.json', 'manifest.json']) {
      const metadata = JSON.parse(readFileSync(join(f.application, file), 'utf8'));
      expect(metadata.commit).toBe('a'.repeat(40));
      expect(metadata).not.toHaveProperty('version');
    }
    const packaged = spawnSync(process.execPath, [resolve('scripts/release/package-portable.mjs'), f.home, output], { encoding: 'utf8' }); expect(packaged.status, packaged.stderr).toBe(0);
    const archive = readdirSync(output).find(file => file.endsWith('.tar.gz')); expect(archive).toBeDefined();
    if (!archive) throw new Error('Missing test artifact');
    expect(archive).toBe(`ORE-${'a'.repeat(12)}-development-${process.platform}-${process.arch}.tar.gz`);
    const listing = spawnSync('tar', ['-tzf', join(output, archive)], { encoding: 'utf8' }); expect(listing.status).toBe(0);
    expect(listing.stdout).not.toContain('PRIVATE'); expect(listing.stdout).not.toContain('.env'); expect(listing.stdout).not.toContain('/tests/');
    expect(listing.stdout).not.toContain('/database-path.txt'); expect(listing.stdout).not.toContain('/update-source.txt');
    expect(listing.stdout).toContain('/checksums.json'); expect(listing.stdout).toContain('/notices/LICENSE');
    const extracted = join(f.root, 'extracted'); mkdirSync(extracted);
    expect(spawnSync('tar', ['-xzf', join(output, archive), '-C', extracted]).status).toBe(0);
    const payload = join(extracted, readdirSync(extracted)[0]);
    const app = join(payload, 'app', readFileSync(join(payload, 'current'), 'utf8').split('\n')[0]);
    for (const file of knowledgeArtifacts) {
      expect(readFileSync(join(app, file))).toEqual(readFileSync(join(f.work, file)));
    }
    expect(existsSync(join(app, 'docs/guide'))).toBe(false);
    expect(readFileSync(join(payload, 'README.md'), 'utf8')).toBe('Synthetic current startup and recovery instructions');
    expect(readFileSync(join(payload, 'LICENSE'), 'utf8')).toBe('Synthetic project license');
    expect(readFileSync(join(f.application, 'LICENSE'), 'utf8')).toBe('Synthetic project license');
    expect(readdirSync(payload).filter(name => name.endsWith('.md'))).toEqual(['README.md']);
    for (const directory of ['data', 'cache', 'logs', 'languages']) {
      expect(readdirSync(join(payload, directory))).toEqual([]);
      expect(statSync(join(payload, directory)).mode & 0o777).toBe(0o700);
    }
    expect(readFileSync(join(f.application, 'node_modules/.bin/example'), 'utf8')).toBe('');
    expect(readFileSync(join(app, 'node_modules/.bin/example'), 'utf8')).toBe('');
  });
  it('packages an installation without a root supervisor and recovers using its exported toolkit', () => {
    const f = fixture();
    // Historical exporters carried both root entries and the active recovery
    // toolkit. They didn't know about the independent lease helper at the root.
    rmSync(join(f.home, 'source-lease.pl'));
    const output = join(f.root, 'legacy-layout-output');
    const packaged = spawnSync(process.execPath, [resolve('scripts/release/package-portable.mjs'), f.home, output], { encoding: 'utf8' });
    expect(packaged.status, packaged.stderr).toBe(0);
    const archive = readdirSync(output).find(name => name.endsWith('.tar.gz'))!;
    const extracted = join(f.root, 'legacy-layout');
    mkdirSync(extracted);
    expect(spawnSync('tar', ['-xzf', join(output, archive), '-C', extracted]).status).toBe(0);
    const payload = join(extracted, readdirSync(extracted)[0]);
    const runtime = readFileSync(join(payload, 'current'), 'utf8').trim().split('\n')[1];
    const bin = join(payload, 'runtime', runtime, 'bin');
    mkdirSync(bin, { recursive: true });
    symlinkSync(process.execPath, join(bin, 'node'));
    writeFileSync(join(payload, 'updates-paused'), 'recovery pin');
    const result = spawnSync(join(payload, 'recover.command'), ['--resume-updates'], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(payload, 'updates-paused'))).toBe(false);
    expect(existsSync(join(payload, 'cache/build.lock'))).toBe(false);
  });
  it('prints the selected installed commit at launch without npm package identity', async () => {
    const f = fixture();
    writeFileSync(join(f.home, 'database-location.json'), JSON.stringify({ version: 1, default: { kind: 'installation' }, established: [] }));
    const child = fork(join(f.application, 'scripts/release/portable-launch.mjs'), [f.home, f.application], {
      execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, ROLEPLAY_DATABASE: join(f.root, 'synthetic.sqlite'), ROLEPLAY_PORT: '0', ORE_OPEN_BROWSER: '0' },
    });
    let output = '';
    child.stdout?.on('data', bytes => { output += String(bytes); });
    child.stderr?.on('data', bytes => { output += String(bytes); });
    child.on('message', message => {
      if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'ready') child.disconnect();
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Launcher failed to stop: ${output}`)); }, 5000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); resolve(code); });
    });
    expect(code, output).toBe(0);
    expect(output).toContain(`Starting ORE (commit ${'a'.repeat(40)})`);
    expect(output).not.toContain('roleplay-engine@');
  });
  it.each(['dist/client/assets/app.js', ...knowledgeArtifacts])('refuses modified %s during startup and artifact export, before starting a database', path => {
    const f = fixture(); writeFileSync(join(f.application, path), 'unexpected modification');
    const start = spawnSync(process.execPath, [join(f.application, 'scripts/release/portable-launch.mjs'), f.home], { encoding: 'utf8' });
    expect(start.status).toBe(1); expect(start.stderr).toContain('Application asset differs from its manifest');
    expect(readdirSync(join(f.home, 'data'))).toEqual(['PRIVATE']);
    const packaged = spawnSync(process.execPath, [resolve('scripts/release/package-portable.mjs'), f.home, join(f.root, 'output')], { encoding: 'utf8' });
    expect(packaged.status).not.toBe(0); expect(packaged.stderr).toContain('differs from its manifest');
  });
  it('rejects dependency symlinks pointing outside the staged application and preserves the selected version', () => {
    const f = fixture(), previous = readFileSync(join(f.home, 'current'), 'utf8');
    symlinkSync(f.root, join(f.work, 'node_modules/external'));
    const result = spawnSync(process.execPath, [resolve('scripts/release/stage.mjs'), 'install', f.work, f.home, '--development', 'c'.repeat(40), `node-v24.19.0-${process.platform}-${process.arch}`, 'b'.repeat(64), join(f.root, 'notices')], { encoding: 'utf8' });
    expect(result.status).not.toBe(0); expect(result.stderr).toContain('External symlink forbidden');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(previous);
  });
});
