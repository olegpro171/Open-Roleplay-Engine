import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { standardPresets } from '../shared/standard-presets.js';

type Entry = typeof standardPresets[number];
const metadataSchema = z.object({
  id: z.string(), installed_version: z.number().int().nonnegative().nullable(),
  baseline: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});

// These fingerprints describe the last pre-catalog RU payloads. Updating the
// shipped catalog must never change the evidence used to identify those copies.
const legacyBaseline: Record<string, string> = {
  default: '68cdfb71934820fe434a846ef33ec65aaa6cc0f6f8bce685e4cadb65cca7d9d0',
  'default-context': 'ca456c95aa424681ddd5cbd8eae7bfcf540067bf8f824d803b4c1479739c5236',
};

export function presetDigest(data: unknown) {
  // Object field order can change when a JSON file is imported or an editor saves.
  return createHash('sha256').update(JSON.stringify(data, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value)).digest('hex');
}
export const builtinCatalogToken = presetDigest(standardPresets.map(({ id, version }) => [id, version]));
export function markInstalled(db: Database.Database, entry: Entry) {
  db.prepare('INSERT OR REPLACE INTO builtin_presets (id, installed_version, baseline) VALUES (?, ?, ?)')
    .run(entry.id, entry.version, presetDigest(entry.data));
}
export function insertBuiltin(db: Database.Database, entry: Entry) {
  db.prepare('INSERT INTO library (id, kind, revision, created_at, data) VALUES (?, ?, 0, ?, ?)')
    .run(entry.id, entry.kind, new Date().toISOString(), JSON.stringify(entry.data));
  markInstalled(db, entry);
}

// Legacy backup import is additive: only classify records that actually arrived.
// Local upgrade additionally records missing RU ids and introduces the EN pair.
export function initializeBuiltinPresets(db: Database.Database, mode: 'upgrade' | 'fresh' | 'legacy-backup') {
  const libraryRow = db.prepare('SELECT kind, data FROM library WHERE id = ?');
  const connection = db.prepare('SELECT 1 FROM connections WHERE id = ?');
  const mark = db.prepare('INSERT INTO builtin_presets (id, installed_version, baseline) VALUES (?, ?, ?)');
  let inserted = 0;
  for (const entry of standardPresets) {
    const row = z.object({ kind: z.string(), data: z.string() }).optional().parse(libraryRow.get(entry.id));
    if (connection.get(entry.id) || row && row.kind !== entry.kind) continue;
    if (row && mode === 'fresh') {
      // Earlier schema steps seed the historical RU identities. For a brand new
      // database the catalog owns their actual bytes as well as their version.
      db.prepare('UPDATE library SET data = ? WHERE id = ?').run(JSON.stringify(entry.data), entry.id);
      markInstalled(db, entry);
      continue;
    }
    if (row && legacyBaseline[entry.id]) {
      const digest = presetDigest(JSON.parse(row.data));
      const known = legacyBaseline[entry.id] === digest;
      mark.run(entry.id, known ? 1 : 0, known ? digest : null);
    } else if (!row && mode !== 'legacy-backup') {
      if (mode === 'upgrade' && legacyBaseline[entry.id]) mark.run(entry.id, null, null);
      else { insertBuiltin(db, entry); inserted++; }
    }
  }
  return inserted;
}
export function builtinMetadata(db: Database.Database, id: string) {
  return metadataSchema.optional().parse(db.prepare('SELECT * FROM builtin_presets WHERE id = ?').get(id));
}
export function builtinStatuses(db: Database.Database, rows: { id: string; data: unknown }[]) {
  const states: Record<string, { modified: boolean; updateAvailable: boolean }> = {};
  for (const entry of standardPresets) {
    const row = rows.find(row => row.id === entry.id);
    const meta = builtinMetadata(db, entry.id);
    if (!row || meta?.installed_version == null) continue;
    states[entry.id] = { modified: meta.baseline !== presetDigest(row.data), updateAvailable: meta.installed_version < entry.version };
  }
  return states;
}

export function validBuiltinRecords(db: Database.Database) {
  const library = db.prepare('SELECT kind FROM library WHERE id = ?').pluck();
  const connection = db.prepare('SELECT 1 FROM connections WHERE id = ?');
  // Bound allocation even for a malformed upload claiming thousands of catalog slots.
  const records = db.prepare('SELECT * FROM builtin_presets LIMIT ?').all(standardPresets.length + 1);
  return records.length <= standardPresets.length && records.every(raw => {
    const parsed = metadataSchema.safeParse(raw);
    if (!parsed.success) return false;
    const { id, installed_version, baseline } = parsed.data;
    const entry = standardPresets.find(entry => entry.id === id);
    if (!entry || connection.get(id)) return false;
    return installed_version === null ? baseline === null && library.get(id) === undefined : library.get(id) === entry.kind;
  });
}
