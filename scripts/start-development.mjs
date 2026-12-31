// The platform entry owns the checkout build/session lock and imports its .env.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major !== 24 && !(major === 22 && minor >= 14)) {
  console.error(`ORE development requires Node 22.14+ (22.x) or 24.x. Found ${process.version}.`);
  process.exit(1);
}
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function npm(cwd, args) {
  // Windows npm.cmd needs cmd.exe. Only fixed script-owned arguments enter it.
  const result = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const modules = join(source, 'node_modules');
const cache = join(source, 'ore-development/cache');
const previous = join(cache, 'development-previous-node_modules');
const receipt = '.ore-development-install';
const manifests = ['package.json', 'package-lock.json'];

function fingerprint(directory) {
  const key = createHash('sha256').update([process.versions.node, process.platform, process.arch].join('/'));
  for (const name of manifests) key.update(readFileSync(join(directory, name)));
  return key.digest('hex');
}

function hasDirectory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`Expected a real directory at ${path}`);
  return Boolean(stat);
}

function replaceDependencies(candidate) {
  if (!hasDirectory(modules)) return renameSync(candidate, modules);
  if (hasDirectory(previous)) {
    // Cleanup may have been interrupted. Preserve the unverified copy
    // separately before reusing the rollback slot.
    const saved = mkdtempSync(join(cache, 'development-preserved-'));
    renameSync(previous, join(saved, 'node_modules'));
    console.warn(`Preserved an earlier dependency backup in ${saved}`);
  }
  renameSync(modules, previous);
  try {
    renameSync(candidate, modules);
  } catch (error) {
    renameSync(previous, modules);
    throw error;
  }
  rmSync(previous, { recursive: true, maxRetries: 3 });
}

function ensureDependencies() {
  // The launcher lock excludes other builds. Recover a stop between the two
  // renames before deciding whether the checkout needs another install.
  if (!hasDirectory(modules) && hasDirectory(previous)) renameSync(previous, modules);
  const expected = fingerprint(source);
  const installed = join(modules, receipt);
  if (existsSync(installed) && readFileSync(installed, 'utf8') === expected) return 0;

  // npm ci clears its target before fetching missing packages. Only expose
  // the completed install, including its matching receipt, to the checkout.
  const stage = mkdtempSync(join(cache, 'development-install-'));
  try {
    for (const name of manifests) copyFileSync(join(source, name), join(stage, name));
    if (existsSync(join(source, '.npmrc'))) copyFileSync(join(source, '.npmrc'), join(stage, '.npmrc'));
    const status = npm(stage, ['ci', '--include=dev', '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline']);
    if (status !== 0) return status;
    if (fingerprint(stage) !== expected || fingerprint(source) !== expected) {
      throw new Error('Dependency inputs changed during installation. Retry startup.');
    }
    const candidate = join(stage, 'node_modules');
    // npm can report success without installing anything (e.g. dry-run).
    const manifest = JSON.parse(readFileSync(join(stage, 'package.json'), 'utf8'));
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      if (!existsSync(join(candidate, name, 'package.json'))) throw new Error(`npm did not install ${name}.`);
    }
    mkdirSync(candidate, { recursive: true });
    writeFileSync(join(candidate, receipt), expected);
    replaceDependencies(candidate);
    return 0;
  } finally {
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}

const installStatus = ensureDependencies();
process.exitCode = installStatus === 0 ? npm(source, ['run', 'build']) : installStatus;
