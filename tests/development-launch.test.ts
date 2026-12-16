import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// These cases each launch multiple Node and npm subprocesses in sequence.
const launcherSequenceTimeout = 20_000;
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ORE dev-история-')); roots.push(root);
  cpSync(resolve('start-dev.sh'), join(root, 'start-dev.sh'));
  mkdirSync(join(root, 'scripts/release'), { recursive: true });
  for (const file of ['scripts/release/load-env.sh', 'scripts/start-development.mjs']) cpSync(resolve(file), join(root, file));
  writeFileSync(join(root, 'local-edit'), 'Uncommitted working tree');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { build: 'node build.mjs' } }));
  writeFileSync(join(root, 'package-lock.json'), '{"name":"fixture","lockfileVersion":3,"packages":{"":{}}}');
  writeFileSync(join(root, 'build.mjs'), `
    import { existsSync, copyFileSync, mkdirSync } from 'node:fs';
    if (existsSync('fail-build')) process.exit(42);
    mkdirSync('ore-development', {recursive:true});
    copyFileSync('local-edit','ore-development/built-edit');
  `);
  writeFileSync(join(root, 'scripts/release/portable-launch.mjs'), `
    import { writeFileSync } from 'node:fs';
    const home = process.argv[2];
    writeFileSync(home+'/launched', [process.env.ORE_DATABASE_DEFAULT,process.env.ROLEPLAY_DATABASE ?? 'unset',''].join('\\n'));
    writeFileSync(home+'/browser-setting',(process.env.ORE_OPEN_BROWSER ?? '')+'\\n');
  `);
  const run = (args: string[] = [], overrides: NodeJS.ProcessEnv = {}) => spawnSync(join(root, 'start-dev.sh'), args, {
    cwd: '/', encoding: 'utf8',
    env: {
      ...process.env,
      ROLEPLAY_DATABASE: undefined,
      npm_config_cache: join(root, 'cache'),
      npm_config_offline: 'true',
      npm_config_update_notifier: 'false',
      ...overrides,
    },
  });
  return { root, home: join(root, 'ore-development'), run };
}

describe.skipIf(process.platform === 'win32')('system Node development launcher', () => {
  it('keeps the working install on an offline cache miss and retries changed inputs safely', () => {
    const f = fixture();
    const first = f.run();
    expect(first.status, first.stderr).toBe(0);
    const modules = join(f.root, 'node_modules');
    const receipt = join(modules, '.ore-development-install');
    const original = readFileSync(receipt, 'utf8');
    const sentinel = join(modules, 'working-package');
    writeFileSync(sentinel, 'installed');
    rmSync(join(f.home, 'launched'));
    writeFileSync(join(f.root, 'local-edit'), 'Needs a new package');
    const manifest = join(f.root, 'package.json'), lock = join(f.root, 'package-lock.json');
    const previousManifest = readFileSync(manifest, 'utf8'), previousLock = readFileSync(lock, 'utf8');
    const dependencies = { uncached: '1.0.0' };
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(previousManifest), dependencies }));
    writeFileSync(lock, JSON.stringify({ lockfileVersion: 3, packages: {
      '': { dependencies },
      'node_modules/uncached': { version: '1.0.0', resolved: 'https://registry.invalid/uncached-1.0.0.tgz' },
    } }));
    const failed = f.run();
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('ENOTCACHED');
    expect(existsSync(join(f.home, 'launched'))).toBe(false);
    expect(readFileSync(join(f.home, 'built-edit'), 'utf8')).toBe('Uncommitted working tree');
    expect(existsSync(sentinel)).toBe(true);
    expect(readFileSync(receipt, 'utf8')).toBe(original);
    expect(readdirSync(join(f.home, 'cache'))).toEqual([]);

    // A successful npm dry run creates no usable dependency tree.
    const dryRun = f.run([], { npm_config_dry_run: 'true' });
    expect(dryRun.status).not.toBe(0);
    expect(existsSync(sentinel)).toBe(true);
    expect(readFileSync(receipt, 'utf8')).toBe(original);

    writeFileSync(manifest, previousManifest);
    writeFileSync(lock, previousLock);
    expect(f.run().status).toBe(0);
    expect(existsSync(sentinel)).toBe(true);
    writeFileSync(lock, previousLock + '\n');
    const retry = f.run();
    expect(retry.status, retry.stderr).toBe(0);
    expect(existsSync(sentinel)).toBe(false);
    expect(readFileSync(receipt, 'utf8')).not.toBe(original);
  }, launcherSequenceTimeout);

  it('recovers an interrupted dependency swap and preserves an ambiguous backup on the next refresh', () => {
    const f = fixture();
    expect(f.run().status).toBe(0);
    const modules = join(f.root, 'node_modules');
    const cache = join(f.home, 'cache');
    const previous = join(cache, 'development-previous-node_modules');
    writeFileSync(join(modules, 'working-package'), 'installed');
    renameSync(modules, previous);
    expect(f.run().status).toBe(0);
    expect(readFileSync(join(modules, 'working-package'), 'utf8')).toBe('installed');
    expect(existsSync(previous)).toBe(false);

    mkdirSync(previous);
    writeFileSync(join(previous, 'sentinel'), 'preserve');
    rmSync(join(modules, '.ore-development-install'));
    const refresh = f.run();
    expect(refresh.status, refresh.stderr).toBe(0);
    expect(existsSync(join(modules, 'working-package'))).toBe(false);
    const saved = readdirSync(cache).find(name => name.startsWith('development-preserved-'));
    expect(saved).toBeDefined();
    expect(readFileSync(join(cache, saved!, 'node_modules/sentinel'), 'utf8')).toBe('preserve');
  }, launcherSequenceTimeout);

  it('rebuilds each edit, reuses locked dependencies and never starts a failed build', () => {
    const f = fixture();
    const first = f.run(); expect(first.status, first.stderr).toBe(0);
    expect(readFileSync(join(f.home, 'built-edit'), 'utf8')).toBe('Uncommitted working tree');
    expect(readFileSync(join(f.home, 'launched'), 'utf8')).toBe('repository\nunset\n');
    writeFileSync(join(f.root, 'node_modules/reuse'), '');
    writeFileSync(join(f.root, 'local-edit'), 'Next edit');
    expect(f.run().status).toBe(0);
    expect(existsSync(join(f.root, 'node_modules/reuse'))).toBe(true);
    expect(readFileSync(join(f.home, 'built-edit'), 'utf8')).toBe('Next edit');
    rmSync(join(f.home, 'launched')); writeFileSync(join(f.root, 'fail-build'), '');
    expect(f.run().status).toBe(42);
    expect(existsSync(join(f.home, 'launched'))).toBe(false);
    expect(readFileSync(join(f.home, 'built-edit'), 'utf8')).toBe('Next edit');
  }, launcherSequenceTimeout);
  it('loads repository and installation settings with caller overrides', () => {
    const f = fixture(); mkdirSync(f.home);
    writeFileSync(join(f.root, '.env'), 'ROLEPLAY_DATABASE="/synthetic/from file.sqlite"\n');
    writeFileSync(join(f.home, '.env'), 'ORE_OPEN_BROWSER=0\n');
    expect(f.run().status).toBe(0);
    expect(readFileSync(join(f.home, 'launched'), 'utf8')).toContain('/synthetic/from file.sqlite');
    expect(readFileSync(join(f.home, 'browser-setting'), 'utf8')).toBe('0\n');
    expect(f.run([], { ROLEPLAY_DATABASE: '/synthetic/override.sqlite', ORE_OPEN_BROWSER: '1' }).status).toBe(0);
    expect(readFileSync(join(f.home, 'launched'), 'utf8')).toContain('/synthetic/override.sqlite');
    expect(readFileSync(join(f.home, 'browser-setting'), 'utf8')).toBe('1\n');
  }, launcherSequenceTimeout);
  it('reports missing system tools and rejects arguments and a linked installation', () => {
    const f = fixture();
    const bin = join(f.root, 'bin'); mkdirSync(bin); symlinkSync('/usr/bin/dirname', join(bin, 'dirname'));
    expect(f.run([], { ROLEPLAY_DATABASE: '   ' }).stderr).toContain('must name a database file');
    expect(f.run([], { PATH: bin }).stderr).toContain('requires system Node');
    expect(f.run(['somewhere']).status).toBe(1); expect(existsSync(f.home)).toBe(false);
    symlinkSync(dirname(bin), f.home);
    expect(f.run().stderr).toContain('not a symbolic link');
  });
});
