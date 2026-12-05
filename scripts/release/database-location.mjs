import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, opendirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectDatabase } from './check-database.mjs';

const filename = home => resolve(home, 'database-location.json');
function location(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid database location.');
  if (value.kind === 'repository' || value.kind === 'installation') {
    if (Object.keys(value).length !== 1) throw new Error('Invalid relative database location.');
    return { kind: value.kind };
  }
  if (value.kind === 'external' && Object.keys(value).length === 2 && typeof value.path === 'string' && isAbsolute(value.path) && !/[\r\n\0]/u.test(value.path)) return { kind: 'external', path: resolve(value.path) };
  throw new Error('Invalid database location; external paths must be absolute.');
}
export function databasePath(home, selected) {
  if (selected.kind === 'repository') return resolve(home, '../data/roleplay.sqlite');
  if (selected.kind === 'installation') return resolve(home, 'data/roleplay.sqlite');
  return selected.path;
}
// Resolve as far as the filesystem can identify the path. Keeping the missing
// tail lets the established-file guard work after a rename, including when a
// different directory symlink or volume spelling is used on the next launch.
function physicalPath(path) {
  const missing = [];
  let current = path;
  for (;;) {
    try { return { existing: realpathSync.native(current), missing: missing.reverse() }; }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null;
      const parent = dirname(current);
      if (parent === current) return null;
      missing.push(basename(current)); current = parent;
    }
  }
}

function sameMissingSpelling(directory, left, right) {
  if (left === right) return true;
  if (left.normalize('NFC').toLowerCase() !== right.normalize('NFC').toLowerCase()) return false;
  // On POSIX, case sensitivity is determined by the filesystem, not the OS.
  // Inspect an existing name on this volume without creating a probe file in
  // a tester's data directory. A missing file cannot supply its own spelling.
  try {
    const entries = opendirSync(directory);
    try {
      for (let inspected = 0; inspected < 32; inspected++) {
        const entry = entries.readSync();
        if (!entry) break;
        const alternate = entry.name.replace(/[a-z]/i, c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase());
        if (alternate === entry.name) continue;
        const stat = lstatSync(resolve(directory, entry.name), { bigint: true });
        const other = lstatSync(resolve(directory, alternate), { bigint: true, throwIfNoEntry: false });
        return other?.dev === stat.dev && other.ino === stat.ino;
      }
    } finally { entries.closeSync(); }
  } catch { /* No trustworthy evidence that these are distinct files. */ }
  return true;
}

function samePath(left, right) {
  const sameSpelling = relative(left, right) === '';
  if (sameSpelling || process.platform === 'win32') return sameSpelling;
  const a = physicalPath(left), b = physicalPath(right);
  if (!a || !b || a.missing.length !== b.missing.length) return false;
  if (a.existing !== b.existing) {
    const first = statSync(a.existing, { bigint: true, throwIfNoEntry: false });
    const second = statSync(b.existing, { bigint: true, throwIfNoEntry: false });
    if (!first || !second || first.ino === 0n || first.dev !== second.dev || first.ino !== second.ino) return false;
  }
  return a.missing.every((name, i) => sameMissingSpelling(a.existing, name, b.missing[i]));
}
function isSourceHome(home) {
  return process.platform !== 'win32' && basename(home) === 'ore-development' && existsSync(resolve(home, '../ORE-source-launcher.sh'));
}
function knownLocation(home, selected, state) {
  if (selected.kind !== 'external') return selected;
  const candidates = [state.default, { kind: 'installation' }, ...state.established];
  if (isSourceHome(home)) candidates.push({ kind: 'repository' });
  return candidates.find(candidate => candidate.kind !== 'external' && samePath(selected.path, databasePath(home, candidate))) ?? selected;
}
function isEstablished(home, selected, state) {
  const path = databasePath(home, selected);
  return state.established.some(value => samePath(path, databasePath(home, value)));
}
export function loadDatabaseState(home, hint = 'installation') {
  const file = filename(home);
  if (existsSync(file)) {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (!state || state.version !== 1 || !Array.isArray(state.established) || Object.keys(state).sort().join(',') !== 'default,established,version') throw new Error('Invalid database-location.json; restore its metadata before starting.');
    const saved = { version: 1, default: location(state.default), established: state.established.map(location) };
    saved.default = knownLocation(home, saved.default, saved);
    saved.established = saved.established.map(value => knownLocation(home, value, saved));
    return saved;
  }
  const legacy = resolve(home, 'database-path.txt');
  if (existsSync(legacy)) {
    const previous = readFileSync(legacy, 'utf8').trim();
    if (!isAbsolute(previous) || /[\r\n\0]/u.test(previous)) throw new Error('Invalid legacy database path. Use recover.command --database repository or recover.command --database external ABSOLUTE_PATH.');
    if (!samePath(previous, databasePath(home, { kind: 'repository' }))) throw new Error('Legacy database path is ambiguous after relocation or an external selection. No replacement database was created. Choose recover.command --database repository for the moved repository database, or recover.command --database external ABSOLUTE_PATH for an existing external database.');
    return { version: 1, default: { kind: 'repository' }, established: [{ kind: 'repository' }] };
  }
  if (!['repository', 'installation'].includes(hint)) throw new Error('Invalid default database location.');
  return { version: 1, default: { kind: hint }, established: [] };
}
function saveDatabaseState(home, state) {
  const temporary = `${filename(home)}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2)+'\n', { flag: 'wx', mode: 0o600 });
  renameSync(temporary, filename(home));
}
function resolveDatabaseState(home, env, persist, inspect) {
  const state = loadDatabaseState(home, env.ORE_DATABASE_DEFAULT ?? (isSourceHome(home) ? 'repository' : 'installation'));
  let selected = state.default;
  if (env.ROLEPLAY_DATABASE !== undefined) {
    if (!env.ROLEPLAY_DATABASE.trim() || /[\r\n\0]/u.test(env.ROLEPLAY_DATABASE)) throw new Error('ROLEPLAY_DATABASE must name a database file.');
    selected = knownLocation(home, { kind: 'external', path: resolve(env.ROLEPLAY_DATABASE) }, state);
  }
  const path = databasePath(home, selected);
  const established = isEstablished(home, selected, state);
  const present = existsSync(path);
  if (!present && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The selected database is a broken symbolic link. Restore its target before starting.');
  if (present && !statSync(path).isFile()) throw new Error('The selected database path is not a file.');
  if (established && !present) throw new Error(`Established database is missing: ${path}. Restore it, or explicitly select its existing new location with recover.command --database external ABSOLUTE_PATH (recover.command --database repository for a moved source database). No empty replacement was created.`);
  if (present && inspect) inspect(path);
  if (present && !established) state.established.push(selected);
  if (persist) saveDatabaseState(home, state);
  return { path, mustExist: established || present, selected, state };
}
function recordReady(home, selection) {
  const state = loadDatabaseState(home);
  if (!isEstablished(home, selection.selected, state)) state.established.push(selection.selected);
  saveDatabaseState(home, state);
}
function chooseDatabase(home, selected, application, maximumSchema, runtime) {
  selected = location(selected);
  const path = databasePath(home, selected);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`Recovery requires an existing database at ${path}. Restore it first; this command never creates a database.`);
  if (samePath(runtime, process.execPath)) inspectDatabase(application, path, maximumSchema, true);
  else {
    const checker = fileURLToPath(new URL('./check-database.mjs', import.meta.url));
    const result = spawnSync(runtime, [checker, application, path, String(maximumSchema)], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Database check failed.');
  }
  // Explicit selection also resolves an ambiguous legacy absolute path.
  const state = existsSync(filename(home)) ? loadDatabaseState(home) : { version: 1, default: selected, established: [] };
  state.default = knownLocation(home, selected, state);
  if (!isEstablished(home, state.default, state)) state.established.push(state.default);
  saveDatabaseState(home, state);
  return path;
}

function locationBusy() {
  return new Error('Another launcher owns database-location.lock. Retry after it finishes; remove a stale legacy lock only after confirming its process stopped.');
}
function withLegacyLocationLock(lock, action) {
  try { mkdirSync(lock); }
  catch (error) { if (error.code === 'EEXIST') throw locationBusy(); throw error; }
  try { return action(); } finally { rmdirSync(lock); }
}

function withLocationLock(home, action) {
  if (ownsWindowsPackageLease(home)) return action();
  const cache = resolve(home, 'cache'), lock = resolve(cache, 'database-location.lock');
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  if (process.platform !== 'darwin' && process.platform !== 'linux') return withLegacyLocationLock(lock, action);

  const lease = 'database-location.lease';
  const descriptor = openSync(resolve(cache, lease), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (!fstatSync(descriptor).isFile()) throw new Error('Invalid database-location.lease.');
    // flock is attached to the shared open file description. Perl takes the
    // lock on inherited fd 3; Node holds it until close, including on SIGKILL.
    const acquired = spawnSync('/usr/bin/perl', ['-MFcntl=:flock', '-e',
      'open(my $fd, "+<&=3") or die $!; flock($fd, LOCK_EX|LOCK_NB) or exit(($!{EWOULDBLOCK} || $!{EAGAIN}) ? 75 : 74);'],
    { env: {}, stdio: ['ignore', 'ignore', 'pipe', descriptor], encoding: 'utf8' });
    // Raw development callers can retain the legacy lock without system Perl.
    if (acquired.error?.code === 'ENOENT') return withLegacyLocationLock(lock, action);
    if (acquired.status === 75) throw locationBusy();
    if (acquired.status !== 0) throw new Error('Could not lock database-location.lease.');
    // Older launchers expect mkdir(lock) to fail while metadata is owned.
    // The exact symlink identifies our stale marker atomically. An unknown
    // directory may belong to a live legacy writer and must remain intact.
    if (lstatSync(lock, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(lock) === lease) unlinkSync(lock);
    try { symlinkSync(lease, lock); }
    catch (error) { if (error.code === 'EEXIST') throw locationBusy(); throw error; }
    try { return action(); } finally { unlinkSync(lock); }
  } finally { closeSync(descriptor); }
}
export function ownsWindowsPackageLease(home) {
  const leasedHome = process.env.ORE_PACKAGE_LEASE_HOME;
  if (process.platform !== 'win32' || typeof leasedHome !== 'string' || !isAbsolute(leasedHome)) return false;
  return resolve(leasedHome).toLowerCase() === resolve(home).toLowerCase();
}
export function resolveDatabase(home, env = process.env, persist = true, inspect) {
  return persist ? withLocationLock(home, () => resolveDatabaseState(home, env, true, inspect)) : resolveDatabaseState(home, env, false, inspect);
}
export function recordDatabaseReady(home, selection) {
  return withLocationLock(home, () => recordReady(home, selection));
}
export function selectDatabase(home, selected, application, maximumSchema, runtime = process.execPath) {
  return withLocationLock(home, () => chooseDatabase(home, selected, application, maximumSchema, runtime));
}
