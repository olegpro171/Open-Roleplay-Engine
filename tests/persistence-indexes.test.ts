import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { restoreSchema28Indexes } from '../src/persistence/legacy-indexes.js';
import { databaseSchemaVersion } from '../src/shared/build-info.js';
import { openStoryStore } from './support/story-fixture.js';
import { Store } from '../src/persistence/store.js';

test('every foreign key can locate its child rows without a full scan', () => {
  const store = new Store(':memory:');
  try {
    // A missing child index can cost a full table scan per deleted parent row.
    const db = store.sqlite;
    const keys = db.prepare<[], { child: string; predicate: string }>(`
      SELECT t.name AS child, group_concat('"' || f."from" || '" = :parent', ' AND ') AS predicate
      FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f
      WHERE t.type = 'table' GROUP BY t.name, f.id
    `).all();
    expect(keys.length).toBeGreaterThan(0);
    const scans = keys.filter(({ child, predicate }) => {
      const plan = db.prepare<{ parent: string }, { detail: string }>(
        `EXPLAIN QUERY PLAN SELECT 1 FROM "${child}" WHERE ${predicate}`);
      return plan.all({ parent: 'parent' }).some(row => row.detail.startsWith('SCAN '));
    });
    expect(scans).toEqual([]);
  } finally { store.close(); }
});

function indexes(db: Database.Database) {
  return db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'index' ORDER BY name").all();
}

test('upgrades a populated schema 28 atomically and deletes only the chosen branch after reopening', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ore-history-indexes-'));
  const path = join(directory, 'story.sqlite');
  let store = openStoryStore(path);
  try {
    const profile = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'mock',
      contextWindow: 32_000, maxOutputTokens: 256, customParameters: {} };
    store.saveSettings(0, profile, store.chatHeader().settings);
    const { id } = store.begin(store.chatHeader().revision, randomUUID(), 'I knock.');
    const view = store.generationSnapshot(id);
    store.saveRequest(id, assembleRequest(profile, view.settings, view.turns, view.sources));
    store.finish(id, 'succeeded', 'The door opens.');
    const copy = { requestId: randomUUID(), name: 'Duplicate', revision: store.chatHeader().revision };
    const source = store.forkSource('main', copy);
    const sibling = store.commitBranch('main', copy, source, source.snapshot.context);
    const suggestion = store.beginImpersonation(copy.revision, randomUUID(), 'main', randomUUID(), '');
    store.finish(suggestion.id, 'succeeded', 'I step inside.');
    const original = store.snapshot();
    const duplicate = store.snapshot(sibling);
    const history = store.requestHistory('main', { page: 1, limit: 20 });
    const events = () => store.sqlite.prepare('SELECT chat_id FROM cache_events ORDER BY sequence').pluck().all();
    for (const chat of ['main', sibling]) {
      store.sqlite.prepare(`INSERT INTO cache_events (connection_id,chat_id,source,attempt_id,kind,started)
        SELECT 'main', chat_id, 'generation', id, 'story', 1 FROM generations WHERE chat_id=? AND turn_id IS NOT NULL`).run(chat);
    }
    const fresh = indexes(store.sqlite);
    restoreSchema28Indexes(store.sqlite);
    store.sqlite.pragma('user_version = 28');
    const previous = indexes(store.sqlite);
    store.close();

    const migrations = join(directory, 'migrations');
    cpSync('migrations', migrations, { recursive: true });
    appendFileSync(join(migrations, '0029_history_indexes.sql'), '\nSELECT * FROM failed_index_upgrade;');
    expect(() => new Store(path, migrations)).toThrow('failed_index_upgrade');
    const rolledBack = new Database(path, { readonly: true });
    try {
      expect(rolledBack.pragma('user_version', { simple: true })).toBe(28);
      expect(indexes(rolledBack)).toEqual(previous);
    } finally { rolledBack.close(); }

    store = new Store(path);
    expect(store.sqlite.pragma('user_version', { simple: true })).toBe(databaseSchemaVersion);
    expect(indexes(store.sqlite)).toEqual(fresh);
    expect(store.snapshot()).toEqual(original);
    expect(store.requestHistory('main', { page: 1, limit: 20 })).toEqual(history);
    expect(events()).toEqual(['main', sibling]);
    expect(store.sqlite.prepare('SELECT generation_id FROM composer_suggestion_sessions').pluck().all()).toEqual([suggestion.id]);
    expect(() => store.deleteBranch('main', original.revision - 1)).toThrow(expect.objectContaining({ code: 'revision_conflict' }));
    expect(store.deleteBranch('main', original.revision)).toBe(sibling);
    store.close();
    store = new Store(path);
    expect(store.snapshot(sibling)).toEqual(duplicate);
    expect(events()).toEqual([sibling]);
    expect(store.generation(id)).toBeUndefined();
    expect(store.generation(suggestion.id)).toBeUndefined();
    expect(store.sqlite.prepare('SELECT * FROM composer_suggestion_sessions').all()).toEqual([]);
    expect(store.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(store.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
  } finally {
    if (store.sqlite.open) store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
