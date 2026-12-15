import { restoreSchema28Indexes } from '../src/persistence/legacy-indexes.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { BackupStore } from '../src/persistence/backup-store.js';
import { cacheStatistics } from '../src/persistence/cache-statistics.js';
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
    restoreSchema28Indexes(store.sqlite);
    store.sqlite.exec('DROP TABLE regeneration_drafts; DROP TABLE cache_resets; DROP TABLE cache_events; PRAGMA user_version = 25');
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

it('migrates the chosen forecasts for comparable schema 26 reports without changing retained requests', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ore-cache-upgrade-'));
  const path = join(dir, 'chat.sqlite');
  let store = openStoryStore(path);
  try {
    store.saveSettings(store.snapshot().revision, profile, store.snapshot().settings, 'synthetic-secret');
    for (const predicted of [140, 20, -1, undefined]) {
      const { id } = store.begin(store.snapshot().revision, randomUUID(), 'I knock.');
      const view = store.generationSnapshot(id);
      const request = assembleRequest(profile, view.settings, view.turns, view.sources);
      if (predicted !== undefined) request.cacheForecast = {
        reason: 'limit', chosen: 1, observations: 2, horizon: 1, reuse: 0.5,
        candidates: [
          { steps: 0, paid: 0, inputTokens: 1000, cachedTokens: 400, fits: false },
          { steps: 1, paid: 1, inputTokens: 500, cachedTokens: Math.max(0, predicted), fits: predicted >= 0 },
        ],
      };
      store.saveRequest(id, request);
      store.finish(id, 'succeeded', 'The door opens.', null, { inputTokens: 500, cachedInputTokens: 100, outputTokens: 4, totalTokens: 504 });
      const observation = { prefix: 200, reads: 100, at: Date.now(), delayMs: 1000, kind: 'story', previous: 'story', intervening: [] };
      store.sqlite.prepare(`INSERT INTO cache_events(connection_id,chat_id,source,attempt_id,kind,started,finished,facts)
        VALUES ('main','main','generation',?,'story',100,200,?)`).run(id, JSON.stringify({ observation }));
    }
    const history = () => store.sqlite.prepare('SELECT id, request, usage FROM generations ORDER BY rowid').all();
    const original = history();
    restoreSchema28Indexes(store.sqlite);
    store.sqlite.exec('DROP TABLE regeneration_drafts; DROP TABLE cache_resets; PRAGMA user_version = 26');
    store.close();
    const migrations = join(dir, 'migrations');
    cpSync('migrations', migrations, { recursive: true });
    appendFileSync(join(migrations, '0027_cache_resets.sql'), '\nSELECT * FROM synthetic_failure;');
    expect(() => new Store(path, migrations)).toThrow('synthetic_failure');
    const db = new Database(path, { readonly: true });
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(26);
      expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='cache_resets'").get()).toBeUndefined();
      expect(db.prepare("SELECT count(*) FROM cache_events WHERE json_type(facts,'$.predicted') IS NULL").pluck().get()).toBe(4);
    } finally { db.close(); }
    store = new Store(path);
    expect(history()).toEqual(original);
    expect(cacheStatistics(store, 'main')).toMatchObject({ attempts: 4, observations: 4,
      accuracy: { count: 2, meanAbsoluteError: 60, bias: -20 } });
    expect(store.sqlite.pragma('foreign_key_check')).toEqual([]);
  } finally {
    if (store.sqlite.open) store.close();
    rmSync(dir, { recursive: true, force: true });
  }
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
