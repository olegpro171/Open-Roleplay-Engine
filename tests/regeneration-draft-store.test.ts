import { restoreSchema28Indexes } from '../src/persistence/legacy-indexes.js';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { Store } from '../src/persistence/store.js';
import { openStoryStore } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

function story(filename = ':memory:') {
  const store = openStoryStore(filename);
  store.saveSettings(store.snapshot().revision, {
    name: 'Synthetic draft model', endpoint: 'http://localhost:1/v1', model: 'mock',
    contextWindow: 16_000, maxOutputTokens: 256, customParameters: {},
  }, store.snapshot().settings);
  seedTranscript(store, store.snapshot().revision, 'main', [
    { user: 'I knock.', assistant: 'A light appears.', complete: true },
    { user: 'Who is there?', assistant: 'Silence.', complete: true },
  ]);
  return store;
}

test('a turn retains its independent guidance across variants, edits and earlier deletion, without copying to another branch', () => {
  const store = story();
  try {
    const before = store.snapshot();
    const [first, target] = before.turns;
    const read = () => store.regenerationDrafts.read('main');
    const input = { turnId: target.id, baseRevision: read().revision, text: '  Keep the light.\n' };
    const saved = store.regenerationDrafts.save('main', input).draft;
    expect(saved.text).toBe(input.text);
    expect(store.regenerationDrafts.save('main', input)).toEqual({ draft: saved, changed: false });
    expect(() => store.regenerationDrafts.save('main', { ...input, text: 'Stale edit' })).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => store.regenerationDrafts.save('main', { ...input, turnId: first.id, baseRevision: saved.revision })).toThrow(expect.objectContaining({ status: 409 }));
    expect(store.snapshot()).toEqual(before);

    const { id } = store.beginRegeneration(before.revision, randomUUID(), target.id, 'main', { guidance: saved.text });
    store.finish(id, 'succeeded', 'A voice answers.', null);
    const revision = () => store.snapshot().revision;
    if (!target.assistant.variantId) throw new Error('Expected a selected original response');
    store.selectVariant(revision(), target.id, target.assistant.variantId, 'main');
    store.editPart(revision(), target.id, 'user', 'Who are you?');
    const copy = { revision: revision(), requestId: randomUUID(), name: 'Elsewhere' };
    const source = store.forkSource('main', copy);
    const sibling = store.commitBranch('main', copy, source, source.snapshot.context);
    const empty = store.regenerationDrafts.read(sibling);
    expect(empty.text).toBe('');
    store.regenerationDrafts.save(sibling, { turnId: store.snapshot(sibling).turns[1].id, baseRevision: empty.revision, text: 'Different.' });
    const branchRevision = store.snapshot(sibling).revision;
    expect(() => store.deleteBranch(sibling, branchRevision)).toThrow(expect.objectContaining({ code: 'deletion_review_changed' }));
    store.deleteBranch(sibling, branchRevision, store.reviewBranchDeletion(sibling, branchRevision).token);
    expect(store.sqlite.prepare('SELECT chat_id FROM regeneration_drafts').all()).toEqual([{ chat_id: 'main' }]);
    store.deleteTurn(revision(), first.id);
    expect(read()).toEqual(saved);
    const cleared = store.regenerationDrafts.save('main', { ...input, baseRevision: saved.revision, text: '' }).draft;
    expect(cleared).toMatchObject({ text: '', targetRevision: saved.targetRevision });
    expect(() => store.regenerationDrafts.save('main', input)).toThrow(expect.objectContaining({ status: 409 }));
    store.deleteTurn(revision(), target.id);
    expect(read()).toMatchObject({ turnId: null, text: '' });
  } finally { store.close(); }
});

test('accepting Send clears only once, rolls back on failure and never restores old guidance when deleting the new turn', () => {
  const store = story();
  try {
    const before = store.snapshot();
    const turnId = before.turns[1].id;
    const drafts = store.regenerationDrafts;
    const input = { turnId, baseRevision: drafts.read('main').revision, text: 'Keep the light.' };
    const saved = drafts.save('main', input).draft;
    const command = randomUUID();
    const send = () => store.begin(before.revision, command, 'I open the door.');
    store.sqlite.exec("CREATE TEMP TRIGGER reject_clear BEFORE UPDATE ON regeneration_drafts BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    expect(send).toThrow('fixture failure');
    expect(store.snapshot()).toEqual(before);
    expect(drafts.read('main')).toEqual(saved);
    store.sqlite.exec('DROP TRIGGER reject_clear');
    const accepted = send();
    expect(drafts.read('main')).toMatchObject({ turnId: null, text: '' });
    expect(() => drafts.save('main', input)).toThrow(expect.objectContaining({ status: 409 }));
    store.finish(accepted.id, 'succeeded', 'Come in.', null);
    const next = store.snapshot().turns[2].id;
    const current = drafts.save('main', { turnId: next, baseRevision: drafts.read('main').revision, text: 'Describe the room.' }).draft;
    expect(send()).toEqual({ id: accepted.id, fresh: false });
    expect(drafts.read('main')).toEqual(current);
    store.deleteTurn(store.snapshot().revision, next);
    const revealed = drafts.read('main');
    expect(revealed).toMatchObject({ turnId, text: '' });
    expect(revealed.targetRevision).toBeGreaterThan(current.revision);
    expect(() => drafts.save('main', { ...input, baseRevision: saved.revision })).toThrow(expect.objectContaining({ status: 409 }));
  } finally { store.close(); }
});

test('a late first save cannot land after Send then deletion of the failed pending turn', () => {
  const store = story();
  try {
    const before = store.regenerationDrafts.read('main');
    const accepted = store.begin(store.snapshot().revision, randomUUID(), 'I enter.');
    store.finish(accepted.id, 'cancelled', '', null);
    const pending = store.snapshot();
    store.deleteTurn(pending.revision, pending.turns[2].id);
    const after = store.regenerationDrafts.read('main');
    expect(after.turnId).toBe(before.turnId);
    expect(after.targetRevision).toBeGreaterThan(before.revision);
    for (const text of ['Late edit', '']) {
      expect(() => store.regenerationDrafts.save('main', {
        turnId: pending.turns[1].id, baseRevision: before.revision, text,
      })).toThrow(expect.objectContaining({ status: 409 }));
    }
  } finally { store.close(); }
});

test('schema 28 preserves a populated schema 27 story and keeps saved guidance after reopening', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ore-regeneration-drafts-'));
  const path = join(directory, 'story.sqlite');
  let store = story(path);
  try {
    const initial = store.snapshot();
    const turnId = initial.turns[1].id;
    const operation = store.beginRegeneration(initial.revision, randomUUID(), turnId, 'main', { guidance: 'Retained direction.' });
    const view = store.generationSnapshot(operation.id);
    const request = assembleRequest(store.connection('main'), view.settings, view.turns, view.sources, view.context, { turnInstruction: view.turnInstruction });
    expect(JSON.stringify(request.body)).toContain('Retained direction.');
    store.saveRequest(operation.id, request);
    store.finish(operation.id, 'succeeded', 'A voice answers.');
    const before = store.snapshot();
    restoreSchema28Indexes(store.sqlite);
    store.sqlite.exec('DROP TABLE regeneration_drafts; PRAGMA user_version = 27');
    store.close();
    store = new Store(path);
    expect(store.snapshot()).toEqual(before);
    expect(store.regenerationDrafts.read('main')).toEqual({ turnId, revision: 0, targetRevision: 0, text: '' });
    const saved = store.regenerationDrafts.save('main', { turnId, baseRevision: 0, text: 'Keep the light.' }).draft;
    store.close();
    store = new Store(path);
    expect(store.regenerationDrafts.read('main')).toEqual(saved);
    expect(store.snapshot()).toEqual(before);
    expect(store.sqlite.pragma('foreign_key_check')).toEqual([]);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
