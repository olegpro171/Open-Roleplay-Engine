import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

const identity = z.object({ version: z.literal(1), id: z.string().regex(/^[0-9a-f]{12}$/) }).strict();
const privateFile = { flag: 'wx', mode: 0o600, flush: true } as const;

function readLabel(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 256) throw new Error('Invalid LAN bookmark file.');
  return `ore-${identity.parse(JSON.parse(readFileSync(file, 'utf8'))).id}`;
}

/** Publish only after the identity has been flushed. Never overwrite another installation's label. */
export function lanBookmarkLabel(file: string): string {
  const existing = readLabel(file);
  if (existing) return existing;
  const id = randomBytes(6).toString('hex');
  const contents = JSON.stringify({ version: 1, id }) + '\n';
  const temporary = `${file}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, 'wx', privateFile.mode);
  try {
    try { writeFileSync(descriptor, contents); fsyncSync(descriptor); }
    finally { closeSync(descriptor); }
    try { linkSync(temporary, file); }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error)) throw error;
      if (error.code === 'EEXIST') {
        const winner = readLabel(file);
        if (winner) return winner;
        throw error;
      }
      // Some portable filesystems lack hard links. Exclusive creation still prevents
      // replacement, and publication waits for the entire write and flush to finish.
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL'].includes(String(error.code))) throw error;
      writeFileSync(file, contents, privateFile);
    }
    return `ore-${id}`;
  } finally {
    unlinkSync(temporary);
  }
}
