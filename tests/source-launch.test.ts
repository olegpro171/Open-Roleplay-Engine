import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const official = 'https://github.com/olegpro171/Open-Roleplay-Engine.git';

function fixture(branch = 'main', url = official) {
  const root = mkdtempSync(join(tmpdir(), 'ORE источник ')); roots.push(root);
  const source = join(root, 'checkout'), upstream = join(root, 'upstream'), bin = join(root, 'bin');
  const home = join(source, 'ore-development');
  const gitBin = execFileSync('which', ['git'], {encoding:'utf8'}).trim();
  const git = (directory: string, ...args: string[]) => execFileSync(gitBin, [
    '-C', directory, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  mkdirSync(join(upstream, 'scripts/release'), { recursive:true }); mkdirSync(bin);
  for (const file of ['ORE-source-launcher.sh', 'ORE-source-launcher.command', 'scripts/release/source-launch.sh', 'scripts/release/source-terminal.sh', 'scripts/release/source-channels.sh', 'scripts/release/source-messages.sh', 'scripts/release/source-lease.pl', 'scripts/release/load-env.sh']) {
    cpSync(file, join(upstream, file));
  }
  // The fake builder publishes small stand-ins for the installed application.
  // Route the checkout entry contracts to those controlled start/recovery tools.
  const entries = join(upstream, 'scripts/release/installed-entries');
  mkdirSync(entries);
  for (const name of ['start.command', 'recover.command']) {
    writeFileSync(join(entries, name+'.in'), `target="$2/ore-development/${name}"; shift 2; exec /bin/bash "$target" "$@"\n`);
  }
  writeFileSync(join(upstream, '.gitignore'), 'ore-development/\n');
  writeFileSync(join(upstream, 'example'), 'initial');
  // Stand in for compilation and external transport. Git status, ancestry,
  // upstream selection, fast-forward and the launch decision all run for real.
  writeFileSync(join(upstream, 'scripts/release/build-portable.sh'), `#!/bin/bash
set -eu
echo "$1" >> "$2/builds"
[ ! -f "$2/fail-build" ] || exit 42
app=dev-$(git rev-parse --short HEAD)
mkdir -p "$2/app/$app" "$2/runtime/node-v24.0.0-darwin-arm64/bin"
ln -sf "$FIXTURE_NODE" "$2/runtime/node-v24.0.0-darwin-arm64/bin/node"
rm -f "$2/app/$app/source-commit"
if [ "$1" = --source-clean ]; then git rev-parse HEAD > "$2/app/$app/source-commit"; fi
printf '%s\\n' "$app" node-v24.0.0-darwin-arm64 > "$2/current"
cp example "$2/built"
printf '%s\\n' '#!/bin/bash' 'cat "$(dirname "$0")/built" >> "$(dirname "$0")/starts"' > "$2/start.command"
`, { mode:0o755 });
  writeFileSync(join(upstream, 'scripts/release/application-assets.mjs'), `
    import { readFileSync } from 'node:fs';
    export const verifyApplication = path => ({ commit:readFileSync(path+'/source-commit','utf8').trim() });
  `);
  git(upstream, 'init', '-b', branch); git(upstream,'add','.'); git(upstream,'commit','-m','base');
  git(root,'clone','--origin','release-server',upstream,source);
  git(source,'remote','set-url','release-server',url);
  writeFileSync(join(bin,'git'), `#!/bin/bash
for arg in "$@"; do
  if [ "$arg" = fetch ]; then
    echo fetch >> "$FIXTURE_FETCHES"
    [ -d "$FIXTURE_UPSTREAM" ] || exit 128
    args=()
    for item in "$@"; do
      if [ "$item" = release-server ]; then args+=("$FIXTURE_UPSTREAM"); else args+=("$item"); fi
    done
    exec "$FIXTURE_GIT" "\${args[@]}"
  fi
done
exec "$FIXTURE_GIT" "$@"
`, {mode:0o755});
  const fetches = join(root, 'fetches');
  const env = { ...process.env, LC_ALL:'C', ORE_SKIP_UPDATE:'0', PATH: bin+':'+process.env.PATH,
    FIXTURE_NODE:process.execPath, FIXTURE_GIT:gitBin, FIXTURE_FETCHES:fetches, FIXTURE_UPSTREAM:upstream };
  const run = (args: string[] = [], offline = false) => spawnSync(join(source, 'ORE-source-launcher.command'), args, {
    cwd: root, encoding:'utf8', env:{ ...env, FIXTURE_UPSTREAM:offline?'':upstream },
  });
  const launch = () => { const result = run(); expect(result.status, result.stdout + result.stderr).toBe(0); return result.stdout; };
  const advance = () => {
    writeFileSync(join(upstream, 'example'), 'updated');
    git(upstream,'commit','-am','update');
    return git(upstream,'rev-parse','HEAD');
  };
  return {root, source, upstream, home, git, bin, env, launch, run, advance, fetches, builds:() => readFileSync(join(home,'builds'),'utf8').trim().split('\n')};
}

describe.skipIf(process.platform === 'win32')('source launcher checkout policy', () => {
  it('explains a missing system Perl module before taking any installation lock', () => {
    const f = fixture();
    writeFileSync(join(f.bin, 'perl'), '#!/bin/sh\necho "Cannot locate File/Temp.pm in this Perl installation" >&2\nexit 2\n', { mode: 0o755 });
    const result = f.run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('File/Temp.pm');
    expect(result.stderr).toContain('Perl 5');
    expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
  });
  it.each(['ORE-source-launcher.sh', 'ORE-source-launcher.command', 'scripts/release/load-env.sh',
    'scripts/release/source-launch.sh', 'scripts/release/source-terminal.sh', 'scripts/release/source-messages.sh',
    'scripts/release/source-channels.sh', 'scripts/release/source-lease.pl',
    'scripts/release/installed-entries/start.command.in', 'scripts/release/installed-entries/recover.command.in'])('requests a relaunch once after updating %s', file => {
    const f = fixture();
    f.launch();
    const selection = readFileSync(join(f.home, 'current'), 'utf8');
    appendFileSync(join(f.upstream, file), '\n# Launcher revision\n');
    const target = f.advance();
    const stopped = f.run();
    expect(stopped.status).toBe(75);
    expect(stopped.stdout).toContain('Open the launcher again to start ORE.');
    expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(target);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selection);
    expect(f.builds()).toEqual(['--source-clean']);
    expect(readFileSync(join(f.home, 'starts'), 'utf8')).toBe('initial');
    expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
    f.launch();
    expect(f.builds()).toEqual(['--source-clean', '--source-clean']);
    expect(readFileSync(join(f.home, 'starts'), 'utf8')).toBe('initialupdated');
  });
  it.each(['missing', 'invalid shell'])('refuses a %s helper before changing branches or reporting success', problem => {
    const f = fixture();
    f.launch();
    const before = f.git(f.source, 'rev-parse', 'HEAD');
    const selected = readFileSync(join(f.home, 'current'), 'utf8');
    const file = 'scripts/release/source-messages.sh';
    if (problem === 'missing') f.git(f.upstream, 'rm', file);
    else appendFileSync(join(f.upstream, file), '\nif then\n');
    f.git(f.upstream, 'commit', '-am', 'Incomplete launcher');
    const refused = f.run();
    expect(refused.status).not.toBe(0);
    expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selected);
    expect(refused.stdout + refused.stderr).toContain(file);
    if (problem === 'missing') rmSync(join(f.source, file));
    else appendFileSync(join(f.source, file), '\nif then\n');
    const local = f.run(['--installed']);
    expect(local.status).not.toBe(0);
    expect(local.stderr).toContain(file);
    expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
  });

  it.each(['invalid Perl supervisor', 'missing builder', 'non-executable builder'])('preserves the working checkout on an update with %s', damage => {
    const f = fixture();
    f.launch();
    const before = f.git(f.source, 'rev-parse', 'HEAD');
    const selected = readFileSync(join(f.home, 'current'), 'utf8');
    const file = damage === 'invalid Perl supervisor' ? 'scripts/release/source-lease.pl' : 'scripts/release/build-portable.sh';
    if (damage === 'invalid Perl supervisor') appendFileSync(join(f.upstream, file), '\nmy $broken = ;\n');
    else if (damage === 'missing builder') f.git(f.upstream, 'rm', file);
    else chmodSync(join(f.upstream, file), 0o644);
    f.git(f.upstream, 'commit', '-am', 'Incomplete source release');
    const result = f.run();
    expect(result.status).not.toBe(0);
    expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(before);
    expect(readFileSync(join(f.home, 'current'), 'utf8')).toBe(selected);
    expect(result.stderr).toContain(file);
    expect(f.run(['--installed']).status).toBe(0);
  });

  it('returns a failure status when an incomplete message pack aborts an unattended session', () => {
    const f = fixture();
    appendFileSync(join(f.source, 'scripts/release/source-messages.sh'), '\nunset ore_msg_firstInstall\n');
    const result = f.run(['--installed']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('ore_msg_firstInstall');
    expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
  });

  it('runs the updated builder immediately when only the builder changes', () => {
    const f = fixture();
    appendFileSync(join(f.upstream, 'scripts/release/build-portable.sh'), '\nprintf builder > "$2/built"\n');
    f.git(f.upstream, 'commit', '-am', 'new builder');
    f.launch();
    expect(readFileSync(join(f.home, 'starts'), 'utf8')).toBe('builder');
  });
  it.each([['main', official], ['develop', 'git@github.com:olegpro171/Open-Roleplay-Engine.git']])('fast-forwards %s, reuses the matching build offline and ignores a changed push URL', (branch, url) => {
    const f = fixture(branch, url);
    f.git(f.source, 'remote', 'set-url', '--push', 'release-server', 'https://example.invalid/fork');
    f.launch();
    f.launch();
    expect(f.builds()).toEqual(['--source-clean']);
    const updated = f.advance();
    f.launch();
    expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(updated);
    expect(readFileSync(join(f.home, 'built'), 'utf8')).toBe('updated');
    const offline = f.run([], true);
    expect(offline.status).toBe(0);
    expect(offline.stdout).toContain('unavailable');
    expect(f.builds()).toEqual(['--source-clean', '--source-clean']);
  });
  it('preserves staged, unstaged and new files, rebuilding after edits are undone', () => {
    const f = fixture();
    f.advance();
    writeFileSync(join(f.source, 'example'), 'staged');
    f.git(f.source, 'add', 'example');
    writeFileSync(join(f.source, 'example'), 'unstaged');
    writeFileSync(join(f.source, 'new-file'), 'new');
    const status = f.git(f.source, 'status', '--porcelain');
    f.launch();
    f.launch();
    expect(f.git(f.source, 'status', '--porcelain')).toBe(status);
    expect(f.git(f.source, 'show', ':example')).toBe('staged');
    expect(readFileSync(join(f.home, 'built'), 'utf8')).toBe('unstaged');
    expect(existsSync(f.fetches)).toBe(false);
    f.git(f.source, 'restore', '--staged', '--worktree', 'example');
    rmSync(join(f.source, 'new-file'));
    // The clean commit is the same as the dirty build's base.
    expect(f.run([], true).status).toBe(0);
    expect(readFileSync(join(f.home, 'built'), 'utf8')).toBe('initial');
    expect(f.builds()).toEqual(['--source-local', '--source-local', '--source-clean']);
  });
  it.each(['fork', 'rewrite', 'wrong branch', 'feature', 'detached'])('runs locally without fetching for %s', scenario => {
    const f = fixture();
    const head = f.git(f.source, 'rev-parse', 'HEAD');
    f.advance();
    if (scenario === 'fork') f.git(f.source, 'remote', 'set-url', 'release-server', official + '-fork');
    if (scenario === 'rewrite') f.git(f.source, 'config', 'url.https://example.invalid/.insteadOf', 'https://github.com/');
    if (scenario === 'wrong branch') f.git(f.source, 'config', 'branch.main.merge', 'refs/heads/develop');
    if (scenario === 'feature') f.git(f.source, 'switch', '-c', 'feature');
    if (scenario === 'detached') f.git(f.source, 'switch', '--detach');
    f.launch();
    expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(head);
    expect(existsSync(f.fetches)).toBe(false);
  });
  it('reuses a healthy clean build and rebuilds when an installed dependency disappears', () => {
    const f = fixture();
    cpSync('scripts/release/application-assets.mjs', join(f.upstream, 'scripts/release/application-assets.mjs'));
    f.git(f.upstream, 'commit', '-am', 'Use production verification');
    f.launch();
    const id = readFileSync(join(f.home, 'current'), 'utf8').split('\n')[0];
    const payload = join(f.home, 'app', id);
    const files = ['dist/server/server/main.js', 'dist/server/server/picture-worker.js', 'dist/client/index.html',
      'migrations/0014_library_sorting.sql', 'node_modules/fastify/fastify.js'];
    const manifest = files.map(path => {
      const file = join(payload, path);
      mkdirSync(dirname(file), { recursive:true });
      writeFileSync(file, path);
      return { path, sha256:createHash('sha256').update(path).digest('hex') };
    });
    writeFileSync(join(payload, 'build-info.json'), JSON.stringify({ commit:f.git(f.source, 'rev-parse', 'HEAD'),
      schema:22, node:process.versions.node, platform:process.platform, arch:process.arch }));
    writeFileSync(join(payload, 'manifest.json'), JSON.stringify({ files:manifest }));
    f.launch();
    expect(f.builds()).toEqual(['--source-clean']);
    rmSync(join(payload, 'node_modules/fastify/fastify.js'));
    f.launch();
    expect(f.builds()).toEqual(['--source-clean', '--source-clean']);
  }, 15000);

  it('rebuilds when the selected snapshot loses its clean build record', () => {
    const f = fixture();
    f.launch();
    const id = readFileSync(join(f.home, 'current'), 'utf8').split('\n')[0];
    rmSync(join(f.home, 'app', id, 'source-commit'));
    f.launch();
    expect(f.builds()).toEqual(['--source-clean', '--source-clean']);
  });
  it('keeps ahead and diverged commits and never starts a failed build implicitly', () => {
    const f = fixture();
    f.git(f.source, 'commit', '--allow-empty', '-m', 'local');
    const head = f.git(f.source, 'rev-parse', 'HEAD');
    f.launch();
    f.advance();
    f.launch();
    expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(head);
    expect(f.builds()).toEqual(['--source-clean']);
    writeFileSync(join(f.home, 'fail-build'), '');
    writeFileSync(join(f.source, 'example'), 'broken');
    const failed = f.run();
    expect(failed.status).toBe(42);
    expect(failed.stderr).toContain('--installed');
    expect(readFileSync(join(f.home, 'starts'), 'utf8')).toBe('initialinitial');
    expect(f.run(['--installed']).status).toBe(0);
    expect(readFileSync(join(f.home, 'starts'), 'utf8')).toBe('initialinitialinitial');
  });
  it('respects recovery selection, active ownership and linked homes', () => {
    const f = fixture();
    f.launch();
    const fetches = readFileSync(f.fetches, 'utf8');
    f.advance();
    writeFileSync(join(f.home, 'updates-paused'), '');
    f.launch();
    expect(readFileSync(f.fetches, 'utf8')).toBe(fetches);
    mkdirSync(join(f.home, 'cache/build.lock'));
    expect(f.run().status).toBe(75);
    const linked = fixture();
    symlinkSync(f.home, linked.home);
    expect(linked.run().status).not.toBe(0);
    expect(readFileSync(join(f.home, 'starts'), 'utf8')).toBe('initialinitial');
  });
});

// script(1) supplies a real terminal on both supported platforms. Send the next
// key only after the corresponding screen appears, as a person using it would.
async function terminal(f: ReturnType<typeof fixture>, steps: { screen: string; keys?: string; onScreen?: () => void }[], env = {}) {
  // BSD script accepts a pipe but rejects Node's socket-backed stdin.
  const entry = process.platform === 'darwin' ? './ORE-source-launcher.command' : './ORE-source-launcher.sh';
  const launch = `tty > "$FIXTURE_TERMINAL_DEVICE"; exec ${entry}`;
  const args = process.platform === 'darwin'
    ? ['-c', `exec script -q /dev/null /bin/bash -c '${launch}' < <(cat 2>/dev/null)`]
    : ['-c', `exec script -qec '${launch}' /dev/null`];
  const child = spawn('/bin/bash', args, { cwd: f.source, env: { ...f.env, NO_COLOR:'1', TERM:'xterm', FIXTURE_TERMINAL_DEVICE:join(f.root, 'tty'), ...env } });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const closed = new Promise<number | null>((accept, reject) => {
    child.once('error', reject); child.once('close', accept);
  });
  try {
    let offset = 0;
    for (const step of steps) {
      await expect.poll(() => output.slice(offset), { timeout: 7000 }).toContain(step.screen);
      offset = output.indexOf(step.screen, offset) + step.screen.length;
      step.onScreen?.();
      if (step.keys) child.stdin.write(step.keys);
    }
    await expect.poll(() => child.exitCode, { timeout: 7000 }).not.toBeNull();
    expect(await closed, output).toBe(0);
    return output;
  } finally {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
    await closed;
  }
}

describe.skipIf(process.platform === 'win32')('source launcher terminal', () => {
  const down = '\x1b[B', up = '\x1b[A', enter = '\r', back = '\x1b';
  it('changes the highlighted rows without clearing the menu or repainting its header', async () => {
    const f = fixture();
    const output = await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down},
      {screen:'› Manage versions', keys:down},
      {screen:'› Launcher settings', keys:back},
    ]);
    const changes = output.slice(output.indexOf('Start ORE (3 s)'));
    expect(changes).not.toContain('Open Roleplay Engine');
    expect(changes).not.toMatch(/\x1b\[(?:2?J|H)/u);
  }, 15000);

  it.each([
    { locale:'en_US.UTF-8', start:'Start ORE', manage:'Manage versions', settings:'Launcher settings',
      stable:'Stable (main)', early:'Early access (develop)' },
    { locale:'ru_RU.UTF-8', start:'Запустить ORE', manage:'Управление версиями', settings:'Настройки лаунчера',
      stable:'Стабильный канал (main)', early:'Ранний доступ (develop)' },
  ])('reflows an idle menu at 28 columns and keeps the selected item on return in $locale', async text => {
    const f = fixture();
    const resize = () => {
      const tty = readFileSync(join(f.root, 'tty'), 'utf8').trim();
      execFileSync('stty', [process.platform === 'darwin' ? '-f' : '-F', tty, 'cols', '28', 'rows', '24']);
    };
    const output = await terminal(f, [
      {screen:text.start+' (3', keys:down},
      {screen:'› '+text.manage, onScreen:resize},
      {screen:'Open Roleplay Engine'},
      {screen:'› '+text.manage, keys:enter},
      {screen:'› '+text.stable, keys:down},
      {screen:'› '+text.early, keys:back},
      {screen:'› '+text.start, keys:up},
      {screen:'› '+text.settings, keys:back},
    ], { LC_ALL:text.locale });
    const moved = output.slice(output.lastIndexOf('› '+text.stable), output.lastIndexOf('› '+text.early));
    expect(moved).not.toContain('Open Roleplay Engine');
  }, 20000);

  it('shows the restart notice after leaving the alternate screen on an automatic update', async () => {
    const f = fixture();
    appendFileSync(join(f.upstream, 'scripts/release/source-messages.sh'), '\n# Updated messages\n');
    const target = f.advance();
    const output = await terminal(f, [
      {screen:'Запустить ORE (3 с)', keys:enter},
      {screen:'Чтобы запустить ORE, откройте лаунчер снова.'},
      {screen:'Нажмите Enter для выхода.', keys:enter, onScreen:() => {
        expect(f.git(f.source, 'rev-parse', 'HEAD')).toBe(target);
        expect(existsSync(join(f.home, 'cache/checkout.lock'))).toBe(false);
        expect(existsSync(join(f.home, 'builds'))).toBe(false);
        expect(existsSync(join(f.home, 'starts'))).toBe(false);
      }},
    ], { LC_ALL:'ru_RU.UTF-8' });
    expect(output.indexOf('\x1b[?1049l')).toBeGreaterThan(-1);
    expect(output.indexOf('Лаунчер обновлён.')).toBeGreaterThan(output.indexOf('\x1b[?1049l'));
  }, 15000);

  it.each(['success', 'resume failure', 'post-checkout hook failure'])('requires a fresh launcher after a channel switch with %s', async outcome => {
    const f = fixture();
    f.launch();
    const resume = outcome === 'success';
    f.git(f.upstream, 'switch', '-c', 'develop');
    appendFileSync(join(f.upstream, 'scripts/release/source-terminal.sh'), '\n# New channel menu\n');
    const target = f.advance();
    writeFileSync(join(f.home, 'updates-paused'), 'pinned');
    writeFileSync(join(f.home, 'recover.command'), 'case "$1" in --list) exit 0;; --resume-updates) ' +
      (resume ? 'rm "$(dirname "$0")/updates-paused"' : 'exit 1') + ';; esac');
    if (outcome === 'post-checkout hook failure') {
      writeFileSync(join(f.source, '.git/hooks/post-checkout'), '#!/bin/sh\nexit 1\n', {mode:0o755});
    }
    const output = await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down + enter},
      {screen:'Early access (develop)', keys:down + enter},
      {screen:'Open the launcher again to start ORE.'},
      {screen:'Press Enter to exit.', keys:enter, onScreen:() => {
        expect(f.git(f.source,'branch','--show-current')).toBe('develop');
        expect(f.git(f.source,'rev-parse','HEAD')).toBe(target);
        expect(existsSync(join(f.home,'cache/build.lock'))).toBe(false);
        expect(existsSync(join(f.home,'cache/checkout.lock'))).toBe(false);
        expect(existsSync(join(f.home,'updates-paused'))).toBe(!resume);
        expect(f.builds()).toEqual(['--source-clean']);
        expect(readFileSync(join(f.home,'starts'),'utf8')).toBe('initial');
      }},
    ]);
    if (outcome === 'resume failure') expect(output).toContain('Updates are still paused.');
    if (outcome === 'post-checkout hook failure') expect(output).toContain('Git reported an error switching to develop.');
    f.launch();
    expect(readFileSync(join(f.home,'starts'),'utf8')).toBe(resume ? 'initialupdated' : 'initialinitial');
  }, 20000);
  it('persists browser settings and returns from settings without restarting the countdown', async () => {
    const f = fixture();
    const output = await terminal(f, [
      {screen:'Start ORE (3 s)', keys:up + enter},
      {screen:'When ORE is ready', keys:down + down + enter},
      {screen:'Open nothing  ✓', keys:back},
      {screen:'› Start ORE\r\n', keys:back},
    ]);
    expect(output).not.toContain('\x1b[38;2;');
    expect(existsSync(f.fetches)).toBe(false);
    expect(readFileSync(join(f.home,'source-browser'),'utf8').trim()).toBe('none');
    writeFileSync(join(f.home,'start.command'), 'printf %s "$ORE_OPEN_BROWSER"');
    expect(f.run(['--installed']).stdout).toBe('0');
    expect(existsSync(join(f.home,'cache/checkout.lock'))).toBe(false);
  }, 20000);

  it('starts on idle and shows the address from its running session', async () => {
    const f = fixture();
    mkdirSync(f.home);
    writeFileSync(join(f.home,'start.command'), 'echo starting; echo "openUrl http://127.0.0.1:4321"; echo stopped');
    const output = await terminal(f, [{screen:'Запустить ORE (3 с)'}, {screen:'● ORE ЗАПУЩЕН'}, {screen:'http://127.0.0.1:4321'}],
      { LC_ALL:'ru_RU.UTF-8', ORE_SKIP_UPDATE:'1' });
    expect(output).toContain('СЕАНС ЗАВЕРШЁН');
    expect(existsSync(f.fetches)).toBe(false);
  }, 15000);

  it.each([
    { form: 'single-quoted paste', quote: "'", edit: false },
    { form: 'double-quoted paste with cursor edits', quote: '"', edit: true },
    { form: 'unquoted path with cursor edits', quote: '', edit: true },
  ])('saves the exact shortcut from a $form', async ({ quote, edit }) => {
    const f = fixture();
    const mac = process.platform === 'darwin';
    const parent = join(f.root, "O'Brien $(literal) Apps.localized");
    mkdirSync(parent);
    const shortcut = join(parent, mac ? 'ORE.app' : 'ORE.desktop');
    if (mac) mkdirSync(shortcut); else writeFileSync(shortcut, '');
    // Start with "OE", move left and right to place the cursor before E, then insert R.
    const tail = (mac ? 'E.app' : 'E.desktop') + quote;
    const input = edit
      ? quote + join(parent, 'O') + tail + '\x1b[D'.repeat(tail.length + 1) + '\x1b[C' + 'R'
      : quote + shortcut + quote;
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:up + enter},
      {screen:'When ORE is ready', keys:down + enter},
      {screen:'Leave blank to cancel.', keys:input + enter},
      {screen:'Open a web app shortcut…  ✓', keys:back},
      {screen:'› Start ORE\r\n', keys:back},
    ], { LC_ALL: mac ? 'en_US.UTF-8' : 'C.UTF-8' });
    expect(readFileSync(join(f.home, 'source-browser'), 'utf8')).toBe('shortcut\n' + shortcut + '\n');
  }, 20000);

  it('returns to recovery after failure and requires confirmation to pin a retained build', async () => {
    const f = fixture();
    mkdirSync(f.home);
    const id = 'dev-aaaaaaaaaaaa-12345678-aaaa';
    writeFileSync(join(f.home,'start.command'), 'echo startupFailed; exit 1');
    writeFileSync(join(f.home,'recover.command'), [
      'if [ "$1" = --list ]; then echo "dev-aaaaaaaaaaaa-12345678-aaaa  schema 21  current"; exit; fi',
      'printf "%s\\n" "$@" > "$(dirname "$0")/chosen"',
      'touch "$(dirname "$0")/updates-paused"',
    ].join('\n'));
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:enter},
      {screen:'› Manage versions', keys:enter},
      {screen:'aaaaaaaaaaaa · 12345678  ·  Selected', keys:down.repeat(2) + enter},
      {screen:'› Back', keys:enter},
      {screen:'› aaaaaaaaaaaa · 12345678', keys:enter},
      {screen:'› Back', keys:up + enter},
      {screen:'Fixed version', keys:back},
    ], {ORE_SKIP_UPDATE:'1'});
    expect(readFileSync(join(f.home,'chosen'),'utf8')).toBe('--select\n'+id+'\n');
    expect(existsSync(f.fetches)).toBe(false);
  }, 20000);

  it('opts into early access, resumes a pin and returns to updated stable using the menu', async () => {
    const f = fixture();
    f.launch();
    f.git(f.source, 'config', 'remote.release-server.fetch', '+refs/heads/main:refs/remotes/release-server/main');
    f.git(f.upstream, 'switch', '-c', 'develop');
    writeFileSync(join(f.upstream, 'example'), 'early access');
    f.git(f.upstream, 'commit', '-am', 'early access');
    writeFileSync(join(f.home, 'updates-paused'), 'pinned');
    writeFileSync(join(f.home, 'recover.command'), 'case "$1" in --resume-updates) rm "$(dirname "$0")/updates-paused";; --list) exit 0;; *) exit 1;; esac');
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down + enter},
      {screen:'Early access (develop)', keys:down + enter},
      {screen:'Early access (develop)  ·  dev-', keys:enter},
    ]);
    expect(f.git(f.source,'rev-parse','--abbrev-ref','@{u}')).toBe('release-server/develop');
    expect(existsSync(join(f.home,'updates-paused'))).toBe(false);
    expect(readFileSync(join(f.home,'built'),'utf8')).toBe('early access');
    f.git(f.upstream, 'switch', 'main');
    const stable = f.advance();
    await terminal(f, [
      {screen:'Запустить ORE (3 с)', keys:down + enter},
      {screen:'› Стабильный канал (main)', keys:enter},
      {screen:'Стабильный канал (main)  ·  dev-', keys:enter},
    ], {LC_ALL:'ru_RU.UTF-8'});
    expect(f.git(f.source,'rev-parse','HEAD')).toBe(stable);
    expect(readFileSync(join(f.home,'built'),'utf8')).toBe('updated');
  }, 25000);

  it('shows a fork of main as local and starts it without fetching', async () => {
    const f = fixture('main', 'https://example.invalid/fork');
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down + enter},
      {screen:'› Stable (main)\r\n', keys:back},
      {screen:'Local checkout  ·  main', keys:enter},
    ]);
    expect(existsSync(f.fetches)).toBe(false);
    expect(readFileSync(join(f.home,'starts'),'utf8')).toBe('initial');
  }, 15000);

  it('resumes the current channel offline and explains why a dirty checkout rebuilds', async () => {
    const f = fixture();
    f.launch();
    const fetches = readFileSync(f.fetches,'utf8');
    writeFileSync(join(f.home, 'updates-paused'), 'pinned');
    writeFileSync(join(f.home, 'recover.command'), 'case "$1" in --resume-updates) rm "$(dirname "$0")/updates-paused";; --list) exit 0;; *) exit 1;; esac');
    writeFileSync(join(f.source, 'example'), 'local edit');
    const builder = join(f.source,'scripts/release/build-portable.sh');
    writeFileSync(builder, readFileSync(builder,'utf8').replace('set -eu', 'set -eu\necho "[Build 3/6]"'));
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down + enter},
      {screen:'› Stable (main)', keys:enter},
      {screen:'Stable (main)  ·  dev-', keys:enter},
      {screen:'Compiling ORE…'},
      {screen:'Uncommitted changes. Updates are paused and ORE rebuilds on every launch.'},
    ], {FIXTURE_UPSTREAM:''});
    expect(readFileSync(f.fetches,'utf8')).toBe(fetches);
    expect(existsSync(join(f.home,'updates-paused'))).toBe(false);
    expect(readFileSync(join(f.home,'built'),'utf8')).toBe('local edit');
    expect(f.builds()).toEqual(['--source-clean','--source-local']);
  }, 20000);

  it('can select a channel before first install and shows a refusal when files change during fetch', async () => {
    const f = fixture();
    f.git(f.upstream, 'branch', 'develop');
    const injected = 'edit made while fetching';
    const gitWrapper = join(f.bin, 'git');
    const transport = readFileSync(gitWrapper,'utf8');
    writeFileSync(gitWrapper, transport.replace('echo fetch', 'echo "$DURING_FETCH" > example\n    echo fetch'));
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down + enter},
      {screen:'Early access (develop)', keys:down + enter},
      {screen:'The checkout changed during the fetch.', keys:back},
      {screen:'› Start ORE\r\n', keys:back},
    ], {DURING_FETCH:injected});
    expect(f.git(f.source,'branch','--show-current')).toBe('main');
    expect(readFileSync(join(f.source,'example'),'utf8').trim()).toBe(injected);
    expect(existsSync(join(f.home,'cache/build.lock'))).toBe(false);
    expect(existsSync(join(f.home,'current'))).toBe(false);
    f.git(f.source, 'restore', 'example');
    writeFileSync(gitWrapper, transport);
    await terminal(f, [
      {screen:'Start ORE (3 s)', keys:down + enter},
      {screen:'Early access (develop)', keys:down + enter},
      {screen:'Early access (develop)  ·  First installation', keys:back},
    ]);
    expect(f.git(f.source,'rev-parse','--abbrev-ref','@{u}')).toBe('release-server/develop');
    expect(existsSync(join(f.home,'current'))).toBe(false);
  }, 20000);

  it('opens the saved web app once after readiness, including with a retained text-mode controller', () => {
    const f = fixture();
    mkdirSync(f.home);
    const mac = process.platform === 'darwin';
    const shortcut = join(f.root, mac ? 'ORE test.app' : 'ORE test.desktop');
    if (mac) mkdirSync(shortcut); else writeFileSync(shortcut, '');
    writeFileSync(join(f.home,'source-browser'), 'shortcut\n'+shortcut+'\n');
    const calls = join(f.root,'opened');
    writeFileSync(join(f.bin,mac?'open':'gio'), '#!/bin/bash\nprintf "%s\\n" "$@" >> "$CALLS"\n', { mode:0o755 });
    writeFileSync(join(f.home,'start.command'), [
      '[ "$ORE_OPEN_BROWSER" = 0 ] || exit 1',
      'echo "Open: http://127.0.0.1:4000"; [ ! -e "$CALLS" ] || exit 1',
      'echo "ORE is ready."; echo "Open: http://127.0.0.1:4200"; echo "Open: http://127.0.0.1:4200"',
    ].join('\n'));
    const run = (browser: string) => spawnSync(join(f.source,'ORE-source-launcher.sh'), ['--installed'], {
      env:{ ...f.env, ORE_OPEN_BROWSER:browser, CALLS:calls }, encoding:'utf8',
    });
    expect(run('1').status).toBe(0);
    expect(readFileSync(calls,'utf8').trim().split('\n')).toEqual(mac?[shortcut]:['launch',shortcut]);
    rmSync(calls);
    expect(run('0').status).toBe(0);
    expect(existsSync(calls)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('source channel switch refusals', () => {
  it.each(['unstaged', 'staged', 'untracked', 'busy', 'fork', 'detached', 'custom branch', 'offline', 'skip updates',
    'incompatible launcher', 'old launcher names', 'local commits', 'different tracking', 'another worktree', 'ignored collision'])('preserves the checkout and selection for %s', scenario => {
    const f = fixture();
    f.launch();
    const selected = readFileSync(join(f.home,'current'),'utf8');
    writeFileSync(join(f.home,'updates-paused'),'pinned');
    f.git(f.upstream, 'switch', '-c', 'develop');
    writeFileSync(join(f.upstream,'channel-file'),'remote contents');
    if (scenario === 'incompatible launcher') f.git(f.upstream, 'rm', 'scripts/release/source-channels.sh');
    if (scenario === 'old launcher names') {
      f.git(f.upstream, 'mv', 'ORE-source-launcher.command', 'ORE-launcher.command');
      f.git(f.upstream, 'mv', 'ORE-source-launcher.sh', 'ORE-launcher.sh');
    }
    f.git(f.upstream, 'add', '.'); f.git(f.upstream, 'commit', '-m', 'develop');

    if (['unstaged','staged'].includes(scenario)) writeFileSync(join(f.source,'example'),'user edit');
    if (scenario === 'staged') f.git(f.source, 'add', 'example');
    if (scenario === 'untracked') writeFileSync(join(f.source,'channel-file'),'user contents');
    if (scenario === 'ignored collision') {
      writeFileSync(join(f.source,'.git/info/exclude'),'channel-file\n');
      writeFileSync(join(f.source,'channel-file'),'ignored contents');
    }
    if (scenario === 'busy') writeFileSync(join(f.source,'.git/MERGE_HEAD'),f.git(f.source,'rev-parse','HEAD'));
    if (scenario === 'fork') f.git(f.source,'remote','set-url','release-server','https://example.invalid/fork');
    if (scenario === 'detached') f.git(f.source,'switch','--detach');
    if (scenario === 'custom branch') f.git(f.source,'switch','-c','feature');
    if (['local commits','different tracking','another worktree'].includes(scenario)) {
      f.git(f.source, 'switch', '-c', 'develop');
      if (scenario === 'local commits') f.git(f.source,'commit','--allow-empty','-m','user commit');
      f.git(f.source, 'config','branch.develop.remote','release-server');
      f.git(f.source, 'config','branch.develop.merge',scenario === 'different tracking'?'refs/heads/main':'refs/heads/develop');
      f.git(f.source, 'switch','main');
      if (scenario === 'another worktree') f.git(f.source,'worktree','add',join(f.root,'other'),'develop');
    }
    const before = () => [f.git(f.source,'rev-parse','HEAD'), f.git(f.source,'branch','--show-current'),
      f.git(f.source,'status','--porcelain'), f.git(f.source,'for-each-ref','--format=%(refname) %(objectname)','refs/heads'),
      f.git(f.source,'diff'), f.git(f.source,'diff','--cached')];
    const original = before();
    const result = spawnSync('/bin/bash', ['-c', [
      'set -eu', 'source_root=$PWD', 'ore_home="$PWD/ore-development"', 'ORE_LAUNCH_LANGUAGE=en',
      '. scripts/release/source-launch.sh', '. scripts/release/source-channels.sh', 'ore_switch_channel develop',
    ].join('\n')], {cwd:f.source, encoding:'utf8', env:{...f.env,
      FIXTURE_UPSTREAM:scenario === 'offline'?'':f.upstream, ORE_SKIP_UPDATE:scenario === 'skip updates'?'1':'0'}});
    expect(result.status, result.stdout + result.stderr).not.toBe(0);
    expect(before()).toEqual(original);
    expect(readFileSync(join(f.home,'current'),'utf8')).toBe(selected);
    expect(readFileSync(join(f.home,'updates-paused'),'utf8')).toBe('pinned');
    if (scenario === 'ignored collision') expect(readFileSync(join(f.source,'channel-file'),'utf8')).toBe('ignored contents');
    if (scenario === 'untracked') expect(readFileSync(join(f.source,'channel-file'),'utf8')).toBe('user contents');
  });
});
