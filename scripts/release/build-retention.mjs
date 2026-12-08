import { closeSync, lstatSync, openSync, readSync, realpathSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readSelection } from './selection.mjs';

const buildId = /^(release|dev)-[a-f0-9]{12}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const runtimeId = /^node-v[0-9]+\.[0-9]+\.[0-9]+-(darwin|linux|win32)-(arm64|x64)$/u;
const dependencyId = /^[a-f0-9]{64}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function entry(path) {
  try { return lstatSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function isManagedDirectory(path) {
  const stat = entry(path);
  if (stat && !stat.isDirectory()) throw new Error(`Invalid build directory: ${path}`);
  return Boolean(stat);
}

function selection(home, name) {
  const stat = entry(join(home, name));
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 512) throw new Error(`Invalid build selection: ${name}`);
  return readSelection(home, name);
}

function finderMetadata(path) {
  const descriptor = openSync(path, 'r');
  try {
    const header = Buffer.alloc(8);
    return readSync(descriptor, header, 0, 8, 0) === 8 && header.toString('hex') === '0000000142756431';
  } finally { closeSync(descriptor); }
}

// Legacy relative database overrides can have any filename inside a payload.
export function unexpectedBuildFile(application) {
  const manifest = JSON.parse(readFileSync(join(application, 'manifest.json'), 'utf8'));
  const installed = new Set(manifest.files.map(file => file.path));
  installed.add('manifest.json');
  function check(relative) {
    for (const item of readdirSync(join(application, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${item.name}` : item.name;
      if (item.isDirectory()) {
        const unexpected = check(path);
        if (unexpected) return unexpected;
      } else if (!installed.has(path)) {
        if (item.name === '.DS_Store' && item.isFile() && finderMetadata(join(application, path))) continue;
        if (path === 'node_modules' && item.isSymbolicLink() && manifest.localDevelopmentDependencies &&
            dependencyGeneration(application)) {
          const unexpected = check(path);
          if (unexpected) return unexpected;
          continue;
        }
        return path;
      }
    }
  }
  return check('');
}

function dependencyGeneration(application) {
  const modules = join(application, 'node_modules');
  if (!entry(modules)?.isSymbolicLink()) return null;
  const target = realpathSync(modules);
  const generation = basename(dirname(target));
  const cache = join(dirname(dirname(application)), 'cache/development-dependencies');
  return dependencyId.test(generation) && target === join(realpathSync(cache), generation, 'node_modules') ? generation : null;
}

function prune(directory, pattern, keep, checkApplication = false) {
  if (!isManagedDirectory(directory)) return;
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    if (item.isDirectory() && pattern.test(item.name) && !keep.has(item.name)) {
      const path = join(directory, item.name);
      let unexpected;
      if (checkApplication) {
        try { unexpected = unexpectedBuildFile(path); }
        catch (error) {
          console.warn(`Keeping ${path}: could not check its installed files: ${error.message}`);
          continue;
        }
      }
      if (unexpected) {
        console.warn(`Keeping ${path}: unexpected file ${JSON.stringify(unexpected)}. Check for saved data before removing it.`);
        continue;
      }
      rmSync(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    }
  }
}

function prunePayloads(home, applications, toolkits, checkApplication = false) {
  prune(join(home, 'app'), buildId, new Set(applications.map(build => build.id)), checkApplication);
  prune(join(home, 'recovery'), buildId, new Set(toolkits.map(build => build.id)));
  prune(join(home, 'runtime'), runtimeId, new Set([...applications, ...toolkits].map(build => build.runtime)));
}

// Called by the installed helper under its package lease, after owned readiness.
export function pruneWindowsBuilds(home) {
  const current = selection(home, 'current');
  const working = selection(home, 'working');
  if (!current || current.id !== working?.id || current.runtime !== working.runtime) return;
  const previous = selection(home, 'previous');
  const recovery = isManagedDirectory(join(home, 'recovery')) && selection(home, 'recovery/current');
  const prepared = join(home, 'cache/prepared-update');
  const applications = [current, previous].filter(Boolean);
  if (isManagedDirectory(join(home, 'cache')) && isManagedDirectory(prepared)) {
    const base = selection(prepared, 'base');
    const candidate = selection(prepared, 'current');
    if (!base || !candidate) throw new Error('Incomplete prepared Windows update.');
    if (base.id === current.id && base.runtime === current.runtime) applications.push(candidate);
  }
  prunePayloads(home, applications, [...applications, recovery].filter(Boolean));
}

// Activation may leave three applications until the candidate reaches live readiness.
export function pruneDevelopmentBuilds(home, current) {
  const working = selection(home, 'working');
  const previous = selection(home, 'previous');
  const apps = [current, working, previous].filter(Boolean);
  const recovery = selection(home, 'recovery/current');
  prunePayloads(home, apps, [...apps, recovery].filter(Boolean), true);
  const cache = join(home, 'cache/development-dependencies');
  if (isManagedDirectory(cache)) {
    // Includes preserved builds containing unrecognized user files.
    const generations = new Set();
    for (const item of readdirSync(join(home, 'app'), { withFileTypes: true })) {
      if (item.isDirectory() && buildId.test(item.name)) {
        const generation = dependencyGeneration(join(home, 'app', item.name));
        if (generation) generations.add(generation);
      }
    }
    prune(cache, dependencyId, generations);
  }
}
