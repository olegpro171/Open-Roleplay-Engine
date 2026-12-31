import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const directories: string[] = [];
const knowledgeInputs = ['CONCEPTS.md', 'docs/COMPATIBILITY.md', 'docs/CONTEXT.md', 'docs/DATA.md', 'docs/guide/example.md'];
afterEach(() => { for (const directory of directories.splice(0)) { chmodSync(directory, 0o700); rmSync(directory, { recursive: true, force: true }); } });
function fixture(developmentLauncher = false, runtime = `node-v24.19.0-${process.platform}-${process.arch}`) {
  const root = mkdtempSync(join(tmpdir(), 'ORE bootstrap-история-')); directories.push(root);
  const source = join(root, 'source'), home = developmentLauncher ? join(source, 'ore-development') : join(root, 'installed'), bin = join(root, 'tools');
  mkdirSync(source); mkdirSync(home); mkdirSync(bin);
  cpSync(resolve('ORE-source-launcher.sh'), join(source, 'ORE-source-launcher.sh'));
  cpSync(resolve('scripts/release'), join(source, 'scripts/release'), { recursive: true });
  for (const directory of ['src', 'public', 'migrations', 'docs/guide']) mkdirSync(join(source, directory), { recursive: true });
  cpSync(resolve('tests/support/starter-chat-storage.ts'), join(source, 'tests/support/starter-chat-storage.ts'));
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.server.json', 'vite.config.ts', 'vitest.config.ts', 'playwright.config.ts', 'index.html', 'LICENSE', 'docs/RELEASES.md']) writeFileSync(join(source, file), '{}');
  for (const file of knowledgeInputs) writeFileSync(join(source, file), 'Synthetic topic');
  const git = (args: string[]) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['init', '-b', 'main']); git(['add', '.']); git(['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-m', 'Synthetic release fixture']);
  writeFileSync(join(home, 'current'), 'previous-app\nprevious-runtime\n');
  mkdirSync(join(home, 'data')); writeFileSync(join(home, 'data/sentinel'), 'saved user data');
  mkdirSync(join(home, 'languages')); writeFileSync(join(home, 'languages/sentinel'), 'saved language pack');
  const run = (args = ['--development', home]) => spawnSync('/bin/bash', [join(source, 'scripts/release/build-portable.sh'), ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` }, timeout: 15000 });
  const unchanged = () => {
    expect(readFileSync(join(home, 'current'), 'utf8')).toBe('previous-app\nprevious-runtime\n');
    expect(readFileSync(join(home, 'data/sentinel'), 'utf8')).toBe('saved user data');
    expect(readFileSync(join(home, 'languages/sentinel'), 'utf8')).toBe('saved language pack');
    expect(existsSync(join(home, 'cache/build.lock'))).toBe(false);
  };
  return { root, source, home, bin, git, runtime, run, unchanged };
}

function controlledBuild(f: ReturnType<typeof fixture>, buildStatus = 0) {
  const runtime = join(f.home, 'runtime', f.runtime);
  mkdirSync(join(runtime, 'bin'), { recursive: true });
  mkdirSync(join(runtime, 'lib/node_modules/npm/bin'), { recursive: true });
  writeFileSync(join(runtime, 'bin/node'), `#!/bin/bash\nif [ "$1" = --version ]; then echo v24.19.0; else exec '${process.execPath.replaceAll("'", "'\\''")}' "$@"; fi\n`, { mode: 0o755 });
  writeFileSync(join(runtime, 'lib/node_modules/npm/bin/npm-cli.js'), `
    if (process.argv.includes('build')) {
      for (const file of ${JSON.stringify(knowledgeInputs)}) require('node:fs').accessSync(file);
      process.exit(${buildStatus});
    }
  `);
  writeFileSync(join(f.source, 'scripts/release/native-smoke.mjs'), '');
  writeFileSync(join(f.source, 'scripts/release/installed-entries/start.command.in'), 'exec /bin/bash "$2/ore-development/start.command"\n');
  // Only build/activation are synthetic; the builder's EXIT trap and development
  // launcher's decision to start after the build are exercised unchanged.
  writeFileSync(join(f.source, 'scripts/release/stage.mjs'), `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    if (process.argv[2] === 'install') {
      const home = process.argv[4];
      writeFileSync(join(home, 'current'), 'new-app\\nprivate-runtime\\n');
      writeFileSync(join(home, 'start.command'), '#!/bin/bash\\nprintf started >> "$(dirname -- "$0")/started"\\n');
    }
  `);
  writeFileSync(join(f.bin, 'ps'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
}

function failTemporaryCleanup(f: ReturnType<typeof fixture>, failures: number | 'always') {
  // Reproduce an external writer keeping the temporary directory nonempty,
  // without relying on Finder timing or touching any real application data.
  writeFileSync(join(f.bin, 'rm'), `#!/bin/bash
stage="\${@: -1}"
count=0
[ ! -f "$stage/cleanup-attempts" ] || read -r count < "$stage/cleanup-attempts"
count=$((count + 1))
printf '%s\\n' "$count" > "$stage/cleanup-attempts"
${failures === 'always' ? '' : `if [ "$count" -gt ${failures} ]; then exec /bin/rm "$@"; fi`}
echo "rm: $stage: Directory not empty" >&2
exit 1
`, { mode: 0o755 });
}

describe.skipIf(process.platform === 'win32')('Bash staging failure recovery', () => {
  it.each([['x86_64', 'x64'], ['aarch64', 'arm64']])('starts with the Linux private runtime on %s', (machine, cpu) => {
    const f = fixture(true, `node-v24.19.0-linux-${cpu}`);
    controlledBuild(f);
    writeFileSync(join(f.bin, 'uname'), `#!/bin/bash
case "$1" in
  -s) echo Linux ;;
  -m) echo ${machine} ;;
  -r) echo 4.18.0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(f.bin, 'getconf'), '#!/bin/bash\necho "glibc 2.28"\n', { mode: 0o755 });
    writeFileSync(join(f.bin, 'curl'), '#!/bin/bash\necho "Unexpected runtime download" >&2\nexit 1\n', { mode: 0o755 });
    const result = spawnSync(join(f.source, 'ORE-source-launcher.sh'), {
      encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PATH: `${f.bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readFileSync(join(f.home, 'started'), 'utf8')).toBe('started');
  }, 20_000);

  it('drains an interrupted first build and permits an immediate normal retry', async () => {
    const f = fixture(true);
    controlledBuild(f);
    rmSync(join(f.home, 'current'));
    const progress = join(f.root, 'active-compiler');
    const npm = join(f.home, 'runtime', f.runtime, 'lib/node_modules/npm/bin/npm-cli.js');
    writeFileSync(npm, `
      const fs = require('node:fs');
      if (process.argv.includes('build') && !fs.existsSync(process.env.ORE_FIXTURE_RETRY)) {
        fs.writeFileSync(process.env.ORE_FIXTURE_COMPILER, String(process.pid));
        setInterval(() => {}, 1000);
      }
    `);
    const entry = join(f.source, 'ORE-source-launcher.sh');
    const env = { ...process.env, PATH: `${f.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      ORE_FIXTURE_COMPILER: progress, ORE_FIXTURE_RETRY: join(f.root, 'retry') };
    const child = spawn(entry, [], { env, stdio: 'ignore' });
    const finished = new Promise<void>((accept, reject) => {
      child.once('error', reject); child.once('close', () => accept());
    });
    let compiler = 0;
    try {
      await expect.poll(() => existsSync(progress), { timeout: 10000 }).toBe(true);
      compiler = Number(readFileSync(progress, 'utf8'));
      expect(existsSync(join(f.home, 'current'))).toBe(false);
      child.kill('SIGKILL');
      await finished;
      writeFileSync(env.ORE_FIXTURE_RETRY, '');
      const retry = spawnSync(entry, [], { env, encoding: 'utf8', timeout: 14000 });
      expect(retry.status, retry.stderr + retry.stdout).toBe(0);
      expect(() => process.kill(compiler, 0)).toThrow();
      expect(readdirSync(join(f.home, 'cache')).filter(name => /^build\.[A-Za-z0-9_]{8}$/u.test(name))).toEqual([]);
      expect(readFileSync(join(f.home, 'started'), 'utf8')).toBe('started');
      expect(readFileSync(join(f.home, 'data/sentinel'), 'utf8')).toBe('saved user data');
      expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(false);
      expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (compiler) { try { process.kill(compiler, 'SIGTERM'); } catch { /* compiler exited */ } }
    }
  }, 30000);
  it('starts the activated development app despite persistent temporary cleanup failure and permits another launch', () => {
    const f = fixture(true);
    controlledBuild(f);
    failTemporaryCleanup(f, 'always');
    const launch = () => spawnSync('/bin/bash', [join(f.source, 'ORE-source-launcher.sh')], {
      encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PATH: `${f.bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = launch();
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(readFileSync(join(f.home, 'logs', readdirSync(join(f.home, 'logs')).sort().at(-1)!), 'utf8')).toContain('Directory not empty');
      expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(false);
    }
    expect(readFileSync(join(f.home, 'started'), 'utf8')).toBe('startedstarted');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe('new-app\nprivate-runtime\n');
    expect(readFileSync(join(f.home, 'data/sentinel'), 'utf8')).toBe('saved user data');
    expect(readFileSync(join(f.home, 'languages/sentinel'), 'utf8')).toBe('saved language pack');
  });
  it('rebuilds the local tree with desktop bridges still running for multiple databases', () => {
    const f = fixture(true);
    controlledBuild(f);
    writeFileSync(join(f.home, 'start.command'), '#!/bin/bash\nexit 99\n');
    const home = realpathSync(f.home);
    const node = `${home}/runtime/${f.runtime}/bin/node`;
    writeFileSync(join(f.bin, 'ps'), `#!/bin/bash
cat <<'PROCESSES'
  ${node} ${home}/data/roleplay.sqlite.operator/ore.mjs
${node} /other folder/Архив #2.db.operator/ore.mjs
PROCESSES
`, { mode: 0o755 });
    const result = spawnSync(join(f.source, 'ORE-source-launcher.sh'), {
      encoding: 'utf8', timeout: 15000,
      env: { ...process.env, ORE_SKIP_UPDATE: '0', PATH: `${f.bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
    });
    const logs = join(f.home, 'logs');
    const report = readdirSync(logs).find(name => name.startsWith('source-build.'));
    expect(result.status, result.stdout + result.stderr + (report ? readFileSync(join(logs, report), 'utf8') : '')).toBe(0);
    expect(readFileSync(join(f.home, 'started'), 'utf8')).toBe('started');
  }, 20_000);
  it('leaves a legacy running development snapshot in place even alongside a bridge', () => {
    const f = fixture(true);
    writeFileSync(join(f.home, 'start.command'), '#!/bin/bash\nexit 99\n');
    const home = realpathSync(f.home);
    const command = `${home}/runtime/${f.runtime}/bin/node ${home}/app/dev-example/scripts/release/portable-launch.mjs`;
    const bridge = `${home}/runtime/${f.runtime}/bin/node /data/story.sqlite.operator/ore.mjs`;
    writeFileSync(join(f.bin, 'ps'), `#!/bin/bash\nprintf '%s\\n' '${bridge}' '${command}' '${bridge}'\n`, { mode: 0o755 });
    const result = f.run(['--local-development', f.home]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Stop the running development session before rebuilding.');
    f.unchanged();
  });
  it('holds the build lock during installed development startup and releases it on exit', () => {
    const f = fixture(true);
    cpSync(resolve('scripts/release/installed-entries/start.command.in'), join(f.home, 'start.command'));
    const tools = join(f.home, 'app/dev-working/scripts/release');
    const bin = join(f.home, 'runtime', f.runtime, 'bin');
    mkdirSync(tools, { recursive: true }); mkdirSync(bin, { recursive: true }); mkdirSync(join(f.home, 'cache'));
    cpSync(resolve('scripts/release/source-lease.pl'), join(f.home, 'source-lease.pl'));
    const toolkit = join(f.home, 'recovery/dev-working');
    mkdirSync(toolkit, { recursive: true });
    writeFileSync(join(f.home, 'recovery/current'), `dev-working\n${f.runtime}\n`);
    for (const name of ['load-env.sh', 'source-lease.pl']) cpSync(resolve('scripts/release', name), join(toolkit, name));
    cpSync(resolve('scripts/release/load-env.sh'), join(tools, 'load-env.sh'));
    for (const name of ['application-start.mjs', 'portable-launch.mjs']) writeFileSync(join(tools, name), '');
    writeFileSync(join(f.home, 'current'), `dev-working\n${f.runtime}\n`);
    writeFileSync(join(f.home, 'cache/local-development'), '');
    writeFileSync(join(bin, 'node'), '#!/bin/bash\n[ -d "$2/cache/build.lock" ] || exit 41\nexit 42\n', { mode: 0o755 });
    const launch = () => spawnSync('/bin/bash', [join(f.home, 'start.command')], { encoding: 'utf8' });
    mkdirSync(join(f.home, 'cache/build.lock'));
    expect(launch().status).toBe(75);
    expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(true);
    rmSync(join(f.home, 'cache/build.lock'), { recursive: true });
    expect(launch().status).toBe(42);
    expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(false);
  });
  it('retries transient temporary cleanup failures', () => {
    const f = fixture();
    controlledBuild(f);
    failTemporaryCleanup(f, 1);
    const result = f.run();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readdirSync(join(f.home, 'cache'))).toEqual(['build.lease']);
  });
  it('preserves a build failure and releases its lock even when temporary cleanup also fails', () => {
    const f = fixture();
    controlledBuild(f, 42);
    failTemporaryCleanup(f, 'always');
    const result = f.run();
    expect(result.status).toBe(42);
    expect(result.stderr).toContain('Directory not empty');
    expect(existsSync(join(f.home, 'started'))).toBe(false);
    f.unchanged();
  });
  it('does not start the development app when its build lock cannot be released', () => {
    const f = fixture(true);
    controlledBuild(f);
    // A real unrecognized file prevents removal of the compatibility marker.
    appendFileSync(join(f.source, 'scripts/release/stage.mjs'), `
      if (process.argv[2] === 'install') writeFileSync(join(process.argv[4], 'cache/build.lock/foreign'), 'keep');
    `);
    const result = spawnSync('/bin/bash', [join(f.source, 'ORE-source-launcher.sh')], {
      encoding: 'utf8', timeout: 15000,
      env: { ...process.env, PATH: `${f.bin}:/usr/bin:/bin:/usr/sbin:/sbin` },
    });
    expect(result.status).toBe(75);
    expect(result.stderr).toContain('Build failed');
    const buildLog = readdirSync(join(f.home, 'logs')).find(name => name.startsWith('source-build.'));
    expect(readFileSync(join(f.home, 'logs', buildLog!), 'utf8')).toContain('Cannot clear');
    expect(existsSync(join(f.home, 'started'))).toBe(false);
    expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(true);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe('new-app\nprivate-runtime\n');
  });
  it('rejects dirty release inputs before creating output or fetching a runtime', () => {
    const f = fixture(); writeFileSync(join(f.source, 'private.env'), 'synthetic-only');
    const result = f.run(['--release', f.git(['rev-parse', 'HEAD']), join(f.root, 'new output')]);
    expect(result.status).not.toBe(0); expect(result.stderr).toContain('Release source must be clean');
    expect(existsSync(join(f.root, 'new output'))).toBe(false);
  });
  it('rejects commits outside main and abbreviated commit identities', () => {
    const f = fixture(); f.git(['checkout', '-b', 'candidate']); writeFileSync(join(f.source, 'candidate'), 'future'); f.git(['add', '.']); f.git(['-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-m', 'Candidate']);
    expect(f.run(['--release', f.git(['rev-parse', 'HEAD']), f.home]).stderr).toContain('reachable on local main');
    expect(f.run(['--release', f.git(['rev-parse', '--short', 'HEAD']), f.home]).stderr).toContain('exact full checked-out commit');
  });
  it('explains an unsupported old Linux libc before downloading or changing the installation', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'uname'), '#!/bin/bash\nif [ "$1" = -s ]; then echo Linux; else echo x86_64; fi\n', { mode: 0o755 });
    writeFileSync(join(f.bin, 'getconf'), '#!/bin/bash\necho "glibc 2.17"\n', { mode: 0o755 });
    const result = f.run(); expect(result.status).not.toBe(0); expect(result.stderr).toContain('require glibc 2.28 or newer; detected glibc 2.17');
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe('previous-app\nprevious-runtime\n');
    expect(existsSync(join(f.home, 'cache'))).toBe(false);
  });
  it('rejects an incomplete runtime download and removes temporary work without switching data/app', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'curl'), '#!/bin/bash\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; printf partial > "$1"; break; fi; shift; done\nexit 18\n', { mode: 0o755 });
    const result = f.run();
    expect(result.status).not.toBe(0); expect(result.stderr).toContain('Runtime download failed');
    expect(existsSync(join(f.home, 'cache', `${f.runtime}.tar.gz`))).toBe(false); f.unchanged();
  });
  it('rejects a mismatched cached checksum before executing a runtime', () => {
    const f = fixture(); mkdirSync(join(f.home, 'cache')); writeFileSync(join(f.home, 'cache', `${f.runtime}.tar.gz`), 'incorrect archive');
    const result = f.run(); expect(result.status).not.toBe(0); expect(result.stderr).toContain('Cached runtime checksum mismatch'); f.unchanged();
  });
  it('preserves the installed pointer/data/languages after a staged build command fails', () => {
    const f = fixture();
    controlledBuild(f, 42);
    const result = f.run(); expect(result.status).toBe(42); f.unchanged();
  });
  it('fails an unwritable installation without selecting an alternate database', () => {
    const f = fixture(); chmodSync(f.home, 0o500);
    try { const result = f.run(); expect(result.status).not.toBe(0); expect(result.stderr).toContain('Installation is not writable'); expect(existsSync(join(f.home, 'data/roleplay.sqlite'))).toBe(false); }
    finally { chmodSync(f.home, 0o700); }
  });
});
