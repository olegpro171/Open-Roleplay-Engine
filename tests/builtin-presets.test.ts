import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Store } from '../src/persistence/store.js';
import { builtinCatalogToken } from '../src/persistence/builtin-presets.js';
import { defaultPrompt } from '../src/shared/library.js';
import { defaultContextPreset, type SummaryNode } from '../src/shared/context.js';
import { sourceOf } from '../src/core/context.js';
import { assembleRequest } from '../src/core/prompt.js';
import { seedTranscript } from './support/transcript-fixture.js';

let temporary: string;
beforeEach(() => { temporary = mkdtempSync(join(tmpdir(), 'ore-builtin-presets-')); });
const stores: Store[] = [];
function open(path: string) {
  const store = new Store(path);
  stores.push(store);
  return store;
}
afterEach(() => {
  for (const store of stores.splice(0)) if (store.sqlite.open) store.close();
  rmSync(temporary, { recursive: true, force: true });
});

const choices = { title: 'The tower', characterId: null, personaId: null, targetInputTokens: 64000, promptId: 'default' };
const connection = { name: 'Synthetic', model: 'mock', endpoint: 'http://localhost/v1', contextWindow: 100000, maxOutputTokens: 256, customParameters: {} };
const status = (store: Store) => store.libraries().builtinPresets;

it('upgrades a populated schema 22, preserving linked edited RU content, a deletion and historical requests', () => {
  const path = join(temporary, 'schema22.sqlite');
  let store = open(path);
  store.saveLibrary(store.libraryRevision(), 'prompts', { ...defaultPrompt, name: 'Personal RU' }, 'default');
  const copy = store.saveLibrary(store.libraryRevision(), 'prompts', defaultPrompt);
  const connectionId = store.saveLibrary(store.libraryRevision(), 'connections', connection);
  const chat = store.createChat({ ...choices, connectionId, contextPresetId: null });
  const operation = store.begin(store.chatHeader(chat).revision, randomUUID(), 'Open the door.', chat);
  const input = store.generationSnapshot(operation.id);
  store.saveRequest(operation.id, assembleRequest(connection, input.settings, input.turns, input.sources));
  store.finish(operation.id, 'succeeded', 'An empty room.');
  const branch = store.importBranch(chat, { name: 'Fork', requestId: randomUUID(), turns: [{ user: 'Wait', assistant: 'Silence', complete: true }] }).id;
  const before = [store.snapshot(chat), store.snapshot(branch)];
  const prompt = store.libraries().prompts.find(preset => preset.id === 'default');
  store.sqlite.exec("DROP TABLE builtin_presets; DELETE FROM library WHERE id IN ('default-context', 'default-context-en', 'default-en'); PRAGMA user_version=22");
  store.close();

  store = open(path);
  expect(store.libraries().prompts.find(preset => preset.id === 'default')).toEqual(prompt);
  expect([store.snapshot(chat), store.snapshot(branch)]).toEqual(before);
  expect(status(store)).toEqual({
    default: { modified: true, updateAvailable: true },
    'default-en': { modified: false, updateAvailable: false },
    'default-context-en': { modified: false, updateAvailable: false },
  });
  const rev = store.libraryRevision();
  const update = (confirmModified: boolean, revision = rev, catalog = builtinCatalogToken) =>
    store.applyBuiltinPresets(revision, catalog, { id: 'default', confirmModified });
  expect(() => update(false)).toThrow('Confirm');
  expect(() => update(true, rev, '0'.repeat(64))).toThrow('changed');
  expect(store.libraryRevision()).toBe(rev);
  const gen = store.begin(store.chatHeader(branch).revision, randomUUID(), 'Test', branch);
  expect(() => update(true)).toThrow('current response');
  store.finish(gen.id, 'cancelled', '');
  const profile = store.libraries().prompts.find(preset => preset.id === copy);
  update(true);
  expect(() => update(true)).toThrow('changed');
  expect(status(store)?.default).toEqual({ modified: false, updateAvailable: false });
  expect(store.generation(operation.id)?.request).toEqual(before[0].generations[0].request);
  expect(store.libraries().prompts.find(preset => preset.id === copy)).toEqual(profile);
  expect(store.chatHeader(chat).settings.promptId).toBe('default');
  expect(store.chatHeader(branch).settings.promptId).toBe('default');
  expect(store.libraries().contexts.some(item => item.id === 'default-context')).toBe(false);
  store.deleteLibrary(store.libraryRevision(), 'contexts', 'default-context-en');
  const saved = store.libraries();
  store.close();
  store = open(path);
  expect(store.libraries()).toEqual(saved);
  store.applyBuiltinPresets(store.libraryRevision(), builtinCatalogToken);
  expect(store.libraries().contexts.map(c => c.id).sort()).toEqual(['default-context', 'default-context-en']);
  expect(store.libraries().prompts.find(preset => preset.id === copy)).toEqual(profile);
  expect(store.generation(operation.id)?.request).toEqual(before[0].generations[0].request);
});

it('recognizes the exact historical RU payload, offers updates only for retained stock and preserves a colliding user record', () => {
  const path = join(temporary, 'legacy-collision.sqlite');
  let store = open(path);
  const ownPrompt = { ...defaultPrompt, name: 'Owner’s imported prompt' };
  const id = store.saveLibrary(store.libraryRevision(), 'prompts', ownPrompt);
  store.sqlite.exec("DROP TABLE builtin_presets; DELETE FROM library WHERE id IN ('default-en', 'default-context-en'); PRAGMA user_version=22");
  store.sqlite.prepare("UPDATE library SET id='default-en' WHERE id=?").run(id);
  store.close();

  store = open(path);
  expect(status(store)?.default).toEqual({ modified: false, updateAvailable: false });
  expect(status(store)?.['default-context']).toEqual({ modified: false, updateAvailable: false });
  expect(status(store)).not.toHaveProperty('default-en');
  const current = store.libraries();
  expect(() => store.applyBuiltinPresets(current.revision, builtinCatalogToken)).toThrow('different library record');
  expect(store.libraries()).toEqual(current);

  // Simulate a later delivery: the same retained bytes still match the old
  // installed baseline while the bundle has a higher version.
  store.sqlite.exec("UPDATE builtin_presets SET installed_version=0 WHERE id IN ('default', 'default-context-en')");
  store.deleteLibrary(store.libraryRevision(), 'contexts', 'default-context-en');
  expect(status(store)?.default).toEqual({ modified: false, updateAvailable: true });
  expect(status(store)).not.toHaveProperty('default-context-en');
  store.applyBuiltinPresets(store.libraryRevision(), builtinCatalogToken, { id: 'default', confirmModified: false });
  expect(status(store)?.default).toEqual({ modified: false, updateAvailable: false });
  expect(store.libraries().prompts.find(row => row.id === 'default-en')).toMatchObject(ownPrompt);
});

it('restores all four presets atomically and preserves previously incompatible inactive summaries and manual copies', () => {
  const store = open(join(temporary, 'layout.sqlite'));
  const all = status(store);
  expect(Object.keys(all ?? {}).sort()).toEqual(['default', 'default-context', 'default-context-en', 'default-en']);
  const memory = { ...defaultContextPreset, batchSize: 1, name: 'Edited context' };
  const chat = store.createChat({ ...choices, contextPresetId: 'default-context', connectionId: null });
  store.saveLibrary(store.libraryRevision(), 'contexts', memory, 'default-context');
  const copy = store.importContextPreset(store.libraryRevision(), memory).id;
  store.saveLibrary(store.libraryRevision(), 'prompts', { ...defaultPrompt, name: 'Edited prompt' }, 'default');
  store.deleteLibrary(store.libraryRevision(), 'contexts', 'default-context-en');
  seedTranscript(store, store.chatHeader(chat).revision, chat, [{ user: 'A tower.', assistant: 'It is quiet.', complete: true }]);
  const summary: SummaryNode = { id: randomUUID(), revision: 0, level: 1, text: 'My manually edited summary', turns: [sourceOf(store.readTurns(chat)[0])],
    children: [], prior: [], approved: true, manual: true, createdAt: new Date().toISOString() };
  store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(summary.id, 0, chat, JSON.stringify(summary));
  const before = store.libraries();
  const history = store.contexts.savedState(chat);
  expect(store.contextPresetMemoryImpact(before.revision, 'default-context', defaultContextPreset)?.branches[0].corrections[0].text).toBe(summary.text);
  const restore = () => store.applyBuiltinPresets(before.revision, builtinCatalogToken);
  store.sqlite.exec("CREATE TRIGGER reject_restore BEFORE INSERT ON library WHEN NEW.id='default-context-en' BEGIN SELECT RAISE(ABORT,'rollback fixture'); END");
  expect(restore).toThrow('rollback fixture');
  expect(store.libraries()).toEqual(before);
  store.sqlite.exec('DROP TRIGGER reject_restore');
  restore();
  expect(status(store)).toEqual(all);
  expect(store.contextPreset(copy)).toMatchObject(memory);
  expect(store.contexts.savedState(chat)).toEqual(history);
  expect(store.chatHeader(chat).settings).toMatchObject({ promptId: 'default', contextPresetId: 'default-context' });
  expect(store.generationPage(chat, { limit: 1 }).items).toEqual([]);
  const after = store.libraries();
  store.applyBuiltinPresets(after.revision, builtinCatalogToken);
  expect(store.libraries()).toEqual(after);
});
