import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { BackupStore } from '../src/persistence/backup-store.js';
import { Store } from '../src/persistence/store.js';
import { databaseSchemaVersion } from '../src/shared/build-info.js';
import { openStoryStore } from './support/story-fixture.js';

const profile = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'mock', contextWindow: 32000, maxOutputTokens: 1000, customParameters: {} };
function observe(store: Store, connection = 'main', chat = 'main') {
  store.sqlite.prepare(`INSERT INTO cache_events(connection_id, chat_id, source, attempt_id, kind, started, finished, facts)
    VALUES (?, ?, 'generation', ?, 'response', 100, 200, '{}')`).run(connection, chat, randomUUID());
}
const observations = (store: Store) => store.sqlite.prepare('SELECT connection_id FROM cache_events ORDER BY sequence').pluck().all();

it('upgrades a populated schema 25 atomically and keeps local observations across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ore-cache-upgrade-'));
  const path = join(dir, 'chat.sqlite');
  let store = openStoryStore(path);
  try {
    store.saveSettings(store.snapshot().revision, profile, store.snapshot().settings, 'synthetic-secret');
    const operation = store.begin(store.snapshot().revision, randomUUID(), 'I knock.');
    const view = store.generationSnapshot(operation.id);
    store.saveRequest(operation.id, assembleRequest(profile, view.settings, view.turns, view.sources));
    store.finish(operation.id, 'succeeded', 'The door opens.', null, { inputTokens: 100, cachedInputTokens: 20, outputTokens: 4, totalTokens: 104 });
    const original = store.snapshot();
    const revision = store.libraryRevision();
    store.sqlite.exec('DROP TABLE cache_events; PRAGMA user_version = 25');
    store.close();

    const migrations = join(dir, 'migrations');
    cpSync('migrations', migrations, { recursive: true });
    appendFileSync(join(migrations, '0026_cache_events.sql'), '\nSELECT * FROM synthetic_failure;');
    expect(() => new Store(path, migrations)).toThrow('synthetic_failure');
    const rolledBack = new Database(path, { readonly: true });
    try {
      expect(rolledBack.pragma('user_version', { simple: true })).toBe(25);
      expect(rolledBack.prepare("SELECT name FROM sqlite_master WHERE name='cache_events'").get()).toBeUndefined();
    } finally { rolledBack.close(); }

    store = new Store(path);
    expect(store.sqlite.pragma('user_version', { simple: true })).toBe(databaseSchemaVersion);
    expect(observations(store)).toEqual([]);
    observe(store);
    store.close();
    store = new Store(path);
    expect(observations(store)).toEqual(['main']);
    expect(store.snapshot()).toEqual(original);
    expect(store.libraryRevision()).toBe(revision);
    expect(store.apiKey()).toBe('synthetic-secret');
    expect(store.sqlite.pragma('foreign_key_check')).toEqual([]);
  } finally {
    if (store.sqlite.open) store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('preserves observations for price and display edits but clears only the changed provider identity', () => {
  const store = openStoryStore(':memory:');
  try {
    store.saveSettings(store.snapshot().revision, profile, store.snapshot().settings, 'synthetic-secret');
    const other = store.saveLibrary(store.libraryRevision(), 'connections', profile);
    observe(store, other);
    observe(store);
    const pricing = { model: profile.model, endpoint: profile.endpoint, input: 4, cached: 0.2, output: 5 };
    store.saveLibrary(store.libraryRevision(), 'connections', { ...profile, name: 'New label', pricing }, 'main', 'synthetic-secret');
    expect(observations(store)).toEqual([other, 'main']);
    store.saveSettings(store.snapshot().revision, profile, store.snapshot().settings, 'changed-secret');
    expect(observations(store)).toEqual([other]);
    observe(store);
    store.saveLibrary(store.libraryRevision(), 'connections', { ...profile, model: 'different' }, 'main');
    expect(observations(store)).toEqual([other]);
    observe(store);
    const changed = { ...profile, model: 'different', endpoint: 'http://localhost:9998/v1' };
    expect(() => store.saveLibrary(store.libraryRevision(), 'connections', changed, 'main')).toThrow();
    expect(observations(store)).toEqual([other, 'main']);
    store.saveLibrary(store.libraryRevision(), 'connections', changed, 'main', 'changed-secret');
    expect(observations(store)).toEqual([other]);
    store.deleteLibrary(store.libraryRevision(), 'connections', other);
    expect(observations(store)).toEqual([]);
    observe(store);
    store.deleteChat(store.snapshot().revision, 'main');
    expect(observations(store)).toEqual([]);
    expect(() => observe(store)).toThrow('FOREIGN KEY');
  } finally { store.close(); }
});

it('clears observations on wipe and restores them on rollback', () => {
  const store = openStoryStore(':memory:');
  try {
    store.saveSettings(store.snapshot().revision, profile, store.snapshot().settings);
    const backups = new BackupStore(store);
    const command = { requestId: randomUUID(), digest: '0'.repeat(64), token: backups.token, overwrite: true };
    observe(store);
    store.sqlite.exec("CREATE TEMP TRIGGER fail_wipe BEFORE INSERT ON data_commands BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;");
    expect(() => backups.commit(command)).toThrow('fixture rollback');
    expect(observations(store)).toEqual(['main']);
    store.sqlite.exec('DROP TRIGGER fail_wipe');
    backups.commit(command);
    expect(observations(store)).toEqual([]);
  } finally { store.close(); }
});
