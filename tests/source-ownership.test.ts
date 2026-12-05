import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Worker = { pid: number; address: string };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ORE lease '));
  roots.push(root);
  cpSync(resolve('ORE-source-launcher.sh'), join(root, 'ORE-source-launcher.sh'));
  cpSync(resolve('scripts/release'), join(root, 'scripts/release'), { recursive: true });
  const home = join(root, 'ore-development');
  const runtime = `node-v24.19.0-${process.platform}-${process.arch}`;
  const tools = join(home, 'recovery/dev-test');
  const bin = join(home, 'runtime', runtime, 'bin');
  mkdirSync(tools, { recursive: true });
  mkdirSync(join(home, 'cache'));
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, 'cache/local-development'), '');
  for (const name of ['load-env.sh', 'source-lease.pl']) cpSync(resolve('scripts/release', name), join(tools, name));
  for (const path of ['current', 'recovery/current']) writeFileSync(join(home, path), `dev-test\n${runtime}\n`);
  for (const name of ['start.command', 'recover.command']) {
    cpSync(resolve('scripts/release/installed-entries', name + '.in'), join(home, name));
  }
  cpSync(resolve('scripts/release/source-lease.pl'), join(home, 'source-lease.pl'));
  // The actual source and installed wrappers own a controllable HTTP worker in
  // the selected runtime slot. The fixture takes no locks and reaps no workers.
  writeFileSync(join(bin, 'node'), '#!/bin/bash\nexec "$FIXTURE_NODE" "$FIXTURE_WORKER"\n', { mode: 0o700 });
  writeFileSync(join(root, 'worker.mjs'), `
    import { createServer } from 'node:http';
    import { existsSync, writeFileSync } from 'node:fs';
    const root = process.env.FIXTURE_ROOT;
    if (existsSync(root + '/exit')) process.exit(0);
    writeFileSync(root + '/starting', String(process.pid));
    console.log('starting');
    const server = createServer((_, response) => response.end('owned worker'));
    if (process.env.FIXTURE_SLOW) setInterval(() => {}, 1000);
    else server.listen(0, '127.0.0.1', () => {
      const address = 'http://127.0.0.1:' + server.address().port;
      writeFileSync(root + '/ready', JSON.stringify({ pid: process.pid, address }));
      console.log('openUrl ' + address);
    });
    const stop = () => server.listening ? server.close() : process.exit(0);
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  `);
  const env = {
    ...process.env, ORE_SKIP_UPDATE: '1', ORE_OPEN_BROWSER: '0', FIXTURE_WORKER: join(root, 'worker.mjs'),
    FIXTURE_ROOT: root, FIXTURE_NODE: process.execPath, TERM: 'xterm', LC_ALL: 'C',
  };
  const entry = join(root, 'ORE-source-launcher.sh');
  async function ready() {
    await expect.poll(() => existsSync(join(root, 'ready')), { timeout: 8000 }).toBe(true);
    const worker: Worker = JSON.parse(readFileSync(join(root, 'ready'), 'utf8'));
    expect(await (await fetch(worker.address)).text()).toBe('owned worker');
    return worker;
  }
  function retry() {
    writeFileSync(join(root, 'exit'), '');
    const result = spawnSync(entry, [], { env, encoding: 'utf8', timeout: 8500 });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(existsSync(join(home, 'cache/checkout.lock'))).toBe(false);
    expect(existsSync(join(home, 'cache/build.lock'))).toBe(false);
  }
  return { root, home, env, entry, ready, retry };
}
function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function closed(child: ChildProcess) {
  return new Promise<number | null>((accept, reject) => {
    child.once('error', reject);
    child.once('close', accept);
  });
}

describe.skipIf(process.platform === 'win32')('POSIX launcher ownership', () => {
  it.each(['SIGTERM', 'SIGKILL'] as const)('drains a redirected source launch after %s to the public PID alone', async signal => {
    const f = fixture();
    // Supervisors and services may begin with signals ignored by their caller.
    // A migrated checkout can predate the optional local-development marker.
    rmSync(join(f.home, 'cache/local-development'));
    const child = spawn('/bin/bash', ['-c', 'trap "" HUP INT TERM; exec "$1"', 'ore-test', f.entry], {
      cwd: f.root, env: f.env, stdio: 'ignore',
    });
    const ended = closed(child);
    let worker: Worker | undefined;
    try {
      worker = await f.ready();
      const duplicate = spawnSync(f.entry, [], { env: f.env, encoding: 'utf8' });
      expect(duplicate.status, duplicate.stderr).toBe(75);
      const recovery = spawnSync('/bin/bash', [join(f.home, 'recover.command'), '--resume-updates'], { env: f.env, encoding: 'utf8' });
      expect(recovery.status, recovery.stderr).toBe(75);
      expect(await (await fetch(worker.address)).text()).toBe('owned worker');
      child.kill(signal);
      await expect.poll(() => child.exitCode !== null || child.signalCode !== null, { timeout: 7000 }).toBe(true);
      expect(await ended).toBe(signal === 'SIGTERM' ? 143 : null);
      f.retry();
      expect(alive(worker.pid)).toBe(false);
    } finally {
      if (worker && alive(worker.pid)) process.kill(worker.pid, 'SIGKILL');
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, 20000);

  it.each(['close after readiness', 'interrupt before readiness'] as const)('handles real terminal loss or cancellation: %s', async mode => {
    const f = fixture();
    writeFileSync(join(f.root, 'bashrc'), "PS1='ORE-test> '\n");
    const shell = '/bin/bash --noprofile --rcfile ./bashrc -i';
    const recorder = process.platform === 'darwin'
      ? `exec script -q /dev/null ${shell} < <(cat)`
      : `exec script -qec '${shell}' /dev/null`;
    const child = spawn('/bin/bash', ['-c', recorder], {
      cwd: f.root, detached: true, env: { ...f.env, FIXTURE_SLOW: mode === 'interrupt before readiness' ? '1' : '' },
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
    const ended = closed(child);
    function closeMaster() {
      // All of script(1)'s master-side processes have this isolated group. The
      // interactive shell and launcher belong to the separate slave session.
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* recorder exited */ }
    }
    let pid = 0;
    try {
      await expect.poll(() => output, { timeout: 7000 }).toContain('ORE-test> ');
      child.stdin.write('./ORE-source-launcher.sh --installed\r');
      await expect.poll(() => existsSync(join(f.root, 'starting')), { timeout: 7000 }).toBe(true);
      pid = Number(readFileSync(join(f.root, 'starting'), 'utf8'));
      if (mode === 'close after readiness') {
        await f.ready();
        closeMaster();
      } else {
        expect(existsSync(join(f.root, 'ready'))).toBe(false);
        child.stdin.write('\x03');
        await expect.poll(() => output, { timeout: 7000 }).toContain('ORE launcher stopped.');
        child.stdin.write('echo ORE-EXIT=$?\r');
        await expect.poll(() => output, { timeout: 7000 }).toContain('ORE-EXIT=130');
      }
      await expect.poll(() => alive(pid), { timeout: 7000 }).toBe(false);
      await expect.poll(() => existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
      expect(existsSync(join(f.home, 'cache/build.lock'))).toBe(false);
      f.retry();
    } finally {
      closeMaster();
      child.stdin.destroy();
      await ended;
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }, 25000);

  it('distinguishes an unusable lease path from a running launcher', () => {
    const f = fixture();
    mkdirSync(join(f.home, 'cache/checkout.lease'));
    const result = spawnSync(f.entry, [], { env: f.env, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('checkout.lease');
    expect(existsSync(join(f.root, 'starting'))).toBe(false);
    expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
  });
});
