import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';

const suffixPattern = /^([1-9]\d*)-(\d{13})-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.sqlite$/u;
const receiptSchema = z.object({
  suffix: z.string().regex(suffixPattern), snapshot: z.string(), database: z.string(),
  owner: z.string(), closedState: z.string().optional(),
});
type Receipt = z.infer<typeof receiptSchema>;

function identity(path: string) {
  const stat = lstatSync(path, { bigint: true });
  const file = `${stat.dev}:${stat.ino}`;
  return { file, content: `${file}:${stat.size}:${stat.mtimeNs}` };
}

function readReceipt(filename: string) {
  const path = filename + '.upgrade-retry.json';
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid upgrade retry record.');
  return receiptSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

function writeReceipt(filename: string, receipt: Receipt) {
  const path = filename + '.upgrade-retry.json';
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
  try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
}

/** Capture before claiming ownership. A killed opener leaves its claim in SQLite.
 * A handled failure can instead prove that the checkpointed database is unchanged.
 * A replacement file, intervening writes or a missing snapshot require a fresh copy. */
export function retrySnapshot(filename: string, previousOwner?: string) {
  const receipt = readReceipt(filename);
  if (!receipt) return;
  const db = identity(realpathSync(filename));
  const path = filename + '.pre-schema-' + receipt.suffix;
  if (db.file !== receipt.database || !existsSync(path) || identity(path).content !== receipt.snapshot) return;
  if (previousOwner === receipt.owner) return receipt;
  if (!previousOwner && db.content === receipt.closedState && !lstatSync(realpathSync(filename) + '-wal', { throwIfNoEntry: false })?.size) {
    return receipt;
  }
}

/** Ownership is held by the caller; migrations start only after this returns. */
export function savePreUpgradeSnapshot(sqlite: Database.Database, filename: string, version: number, owner: string, retry?: Receipt) {
  if (retry) {
    const receipt = { ...retry, owner, closedState: undefined };
    writeReceipt(filename, receipt);
    return receipt;
  }
  const suffix = `${version}-${Date.now()}-${randomUUID()}.sqlite`;
  const destination = filename + '.pre-schema-' + suffix;
  const temporary = `${destination}.part`;
  writeFileSync(temporary, '', { flag: 'wx', mode: 0o600 });
  try {
    sqlite.prepare('VACUUM INTO ?').run(temporary);
    const snapshot = new Database(temporary);
    try { snapshot.prepare('DELETE FROM runtime_owner').run(); }
    finally { snapshot.close(); }
    // Publish the retry record first. If it cannot be saved (e.g. disk full),
    // discard the incomplete attempt before it can accumulate a named backup.
    const receipt = { suffix, database: identity(realpathSync(filename)).file, snapshot: identity(temporary).content, owner };
    writeReceipt(filename, receipt);
    renameSync(temporary, destination);
    return receipt;
  } finally { rmSync(temporary, { force: true }); }
}

// The caller has just released its failed claim. Detect any intervening writer
// before recording the clean main file, under a short writer reservation.
export function recordFailedUpgrade(sqlite: Database.Database, filename: string, receipt: Receipt, dataVersion: unknown) {
  if (sqlite.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) !== 0) return;
  sqlite.transaction(() => {
    if (sqlite.pragma('data_version', { simple: true }) !== dataVersion) return;
    if (sqlite.prepare('SELECT 1 FROM runtime_owner').get()) return;
    writeReceipt(filename, { ...receipt, closedState: identity(realpathSync(filename)).content });
  }).immediate();
}

// A recovery copy selected as a live database may now have a newer schema
// or an active journal. It no longer belongs to automatic snapshot rotation.
function isSnapshot(path: string, version: number) {
  if (['-wal', '-shm', '-journal'].some(extension => existsSync(path + extension))) return false;
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(100);
    return readSync(fd, header, 0, header.length, 0) === header.length &&
      header.toString('ascii', 0, 16) === 'SQLite format 3\0' && header.readUInt32BE(60) === version;
  } finally { closeSync(fd); }
}

export function prunePreUpgradeSnapshots(filename: string) {
  if (filename === ':memory:') return;
  const prefix = basename(filename) + '.pre-schema-';
  const directory = dirname(filename);
  const snapshots = readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    if (!item.isFile() || !item.name.startsWith(prefix)) return [];
    const match = suffixPattern.exec(item.name.slice(prefix.length));
    return match && isSnapshot(join(directory, item.name), Number(match[1]))
      ? [{ name: item.name, time: Number(match[2]), version: Number(match[1]) }] : [];
  }).sort((a, b) => b.time - a.time || b.name.localeCompare(a.name));
  for (const { name, version } of snapshots.slice(2)) {
    const path = join(directory, name);
    if (isSnapshot(path, version)) rmSync(path);
  }
  if (readReceipt(filename)) rmSync(filename + '.upgrade-retry.json');
}
