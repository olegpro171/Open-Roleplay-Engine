import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
