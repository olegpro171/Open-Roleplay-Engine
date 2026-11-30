import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ORE-dev-'));
  roots.push(root);
  const source = join(root, "local edits & ' папка");
  const scripts = join(source, 'scripts/release');
  mkdirSync(scripts, { recursive: true });
  for (const file of ['start-dev-windows.ps1', 'windows-common.ps1', 'windows-snapshot.ps1', 'windows-package-lock.ps1']) {
    cpSync(join('scripts/release', file), join(scripts, file));
  }
  cpSync('start-dev.bat', join(source, 'start-dev.bat'));
  cpSync('scripts/start-development.mjs', join(source, 'scripts/start-development.mjs'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({name:'fixture', scripts:{build:'node build.mjs'}}));
  writeFileSync(join(source, 'package-lock.json'), '{"name":"fixture","lockfileVersion":3,"packages":{"":{}}}');
  writeFileSync(join(source, 'build.mjs'), `
    import {writeFileSync} from 'node:fs';
    writeFileSync('built','local edits');
    if (process.env.ORE_TEST_FAIL_BUILD === '1') process.exit(42);
  `);
  writeFileSync(join(scripts, 'portable-launch.mjs'), `
    import {writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    if (process.env.ORE_DATABASE_DEFAULT !== 'repository') process.exit(43);
    writeFileSync(join(process.argv[3], 'started'), process.env.ROLEPLAY_DATABASE ?? '');
  `);
  const run = (extra: NodeJS.ProcessEnv = {}, args = '') => spawnSync('cmd.exe',
    ['/d', '/s', '/c', `""%ORE_TEST_ENTRY%"${args}"`], {
      windowsVerbatimArguments: true, cwd: root, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, ORE_TEST_ENTRY: join(source, 'start-dev.bat'), ORE_NO_PAUSE: '1',
        ROLEPLAY_DATABASE: undefined, ORE_SKIP_UPDATE: '0', ...extra },
    });
  return { source, root, run };
}

describe.skipIf(process.platform !== 'win32')('Windows working-tree startup', () => {
  it('uses the first Node on PATH to build and start, resolving source .env relative to the caller', () => {
    const f = fixture();
    writeFileSync(join(f.source, '.env'), 'ROLEPLAY_DATABASE=synthetic.sqlite\n');
    const otherNodeDirectory = join(f.root, 'other Node');
    mkdirSync(otherNodeDirectory);
    writeFileSync(join(otherNodeDirectory, 'node.exe'), 'This later PATH entry must never run.');
    const result = f.run({ PATH: [dirname(process.execPath), otherNodeDirectory, process.env.PATH].join(';') });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const databasePath = readFileSync(join(f.source, 'started'), 'utf8');
    expect(isAbsolute(databasePath)).toBe(true);
    // Windows can spell the caller's directory with either long or 8.3 names.
    expect(realpathSync.native(dirname(databasePath))).toBe(realpathSync.native(f.root));
    expect(basename(databasePath)).toBe('synthetic.sqlite');
  });

  it('does not launch a retained installation after build failure', () => {
    const f = fixture();
    mkdirSync(join(f.source, 'ore-development'));
    writeFileSync(join(f.source, 'ore-development/current'), 'retained selection');
    const result = f.run({ ORE_TEST_FAIL_BUILD: '1' });
    expect(result.status, result.stdout + result.stderr).not.toBe(0);
    expect(existsSync(join(f.source, 'built'))).toBe(true);
    expect(existsSync(join(f.source, 'started'))).toBe(false);
    expect(readFileSync(join(f.source, 'ore-development/current'), 'utf8')).toBe('retained selection');
  });

  it('rejects arguments before building or starting', () => {
    const f = fixture();
    const result = f.run({}, ' unexpected');
    expect(result.status, result.stdout + result.stderr).not.toBe(0);
    expect(existsSync(join(f.source, 'built'))).toBe(false);
    expect(existsSync(join(f.source, 'started'))).toBe(false);
  });
});
