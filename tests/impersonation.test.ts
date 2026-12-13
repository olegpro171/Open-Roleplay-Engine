import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import { Store } from '../src/persistence/store.js';
import { StoryReader } from '../src/persistence/story-reader.js';
import { restoreLegacyGenerationSchema } from '../src/persistence/legacy-generation-schema.js';
import { validateContent } from '../src/persistence/backup-validation.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import { defaultContextPreset } from '../src/shared/context.js';
import { defaultImpersonateInstruction } from '../src/shared/default-prompt.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import type { Provider } from '../src/provider/openai.js';
import { seedTranscript } from './support/transcript-fixture.js';

const disposals: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposals.splice(0)) await dispose(); });

function fixture(managed = false) {
  const directory = mkdtempSync(join(tmpdir(), 'ore-impersonate-'));
  const file = join(directory, 'story.sqlite');
  let store = new Store(file);
  const calls: RequestPreview[] = [];
  let result = 'I offer Mira the key.', hold = false;
  const provider: Provider = { async stream(request, key, signal, emit) {
    expect(key).toBe('synthetic-secret');
    calls.push(request);
    if (hold && !signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    emit(request.body.messages.at(-1)?.role === 'system' ? result : 'The keeper waited at the dock.');
    return { finishReason: 'stop', usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } };
  } };
  let coordinator = new GenerationCoordinator(store, provider);
  disposals.push(async () => { await coordinator.shutdown(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  const connectionId = store.saveLibrary(store.libraryRevision(), 'connections', {
    name: 'Mock', endpoint: 'http://localhost:1/v1', model: 'test', contextWindow: 32_000, maxOutputTokens: 256, customParameters: { temperature: 0.8 },
  }, undefined, 'synthetic-secret');
  const characterId = store.saveLibrary(store.libraryRevision(), 'characters', { name: 'Mira', description: 'Keeper of the keys.',
    personality: 'Patient', scenario: 'A locked door.', mes_example: '“Wait here.”', first_mes: '',
    system_prompt: 'Only write NPCs', post_history_instructions: 'Never write the player', depth_prompt: { prompt: 'Card injection', depth: 0, role: 'system' } });
  const personaId = store.saveLibrary(store.libraryRevision(), 'personas', { name: 'Rowan', description: 'A traveler.' });
  const promptId = store.saveLibrary(store.libraryRevision(), 'prompts', { name: 'Opposing instructions',
    impersonateInstruction: 'Draft for {{user}}, facing {{char}}. Guidance: {{DRAFT}}',
    blocks: [{ id: 'rules', name: 'Rules', kind: 'text', role: 'system', enabled: true, text: 'Never write Rowan. '.repeat(500) },
      { id: 'card', name: 'Character', kind: 'marker', marker: 'character', role: 'system', enabled: true },
      { id: 'player', name: 'Player', kind: 'marker', marker: 'persona', role: 'system', enabled: true },
      { id: 'summary', name: 'Memory', kind: 'marker', marker: 'summary', role: 'system', enabled: managed },
      { id: 'pins', name: 'Pins', kind: 'marker', marker: 'pinned_messages', role: 'system', enabled: true },
      { id: 'history', name: 'History', kind: 'marker', marker: 'messages', role: 'system', enabled: true, allowDepthPrompt: true },
      { id: 'voice', name: 'Voice', kind: 'text', role: 'system', enabled: true, impersonate: true, text: 'Keep {{user}} concise.' }] });
  const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts', { ...defaultContextPreset, batchSize: 1, minTail: 1 });
  const lorebookId = store.saveLibrary(store.libraryRevision(), 'lorebooks', { ...newLorebook(),
    entries: [{ ...newLoreEntry('door'), keys: ['knock'], content: 'The door opens inward.' }] });
  const chatId = store.createChat({ title: 'Keys', connectionId, lorebookId, characterId, personaId, promptId, contextPresetId, targetInputTokens: managed ? 250 : 20_000 });
  const state = () => store.snapshot(chatId);
  const session = randomUUID();
  const start = (draft = '', requestId = randomUUID(), revision = state().revision) =>
    coordinator.impersonate(revision, requestId, chatId, session, draft).generationId;
  const settle = async (id: string, status = 'succeeded') => {
    await expect.poll(() => store.generation(id)?.status).toBe(status);
    return store.generation(id);
  };
  return { chatId, promptId, session, state, calls, start, settle, get store() { return store; }, get coordinator() { return coordinator; },
    hold(value: boolean) { hold = value; }, result(value: string) { result = value; },
    async reopen(asVersion20 = false) {
      await coordinator.shutdown(); store.close();
      if (asVersion20) {
        const db = new Database(file);
        try { restoreLegacyGenerationSchema(db); db.pragma('user_version = 20'); } finally { db.close(); }
      }
      store = new Store(file); coordinator = new GenerationCoordinator(store, provider);
    } };
}

test('sends the selected preset blocks in order, the selected reply, and literal guidance without committing a turn', async () => {
  const f = fixture();
  seedTranscript(f.store, f.state().revision, f.chatId, [{ user: 'I knock.', assistant: 'Who is there?', complete: true }]);
  const turn = f.state().turns[0];
  const other = f.store.beginRegeneration(f.state().revision, randomUUID(), turn.id, f.chatId);
  f.store.finish(other.id, 'succeeded', 'Enter now.');
  f.store.saveAuthorNote(f.chatId, { revision: f.state().revision, settings: { role: 'system', depth: 0, prompt: 'The key is warm.' } });
  f.store.setTurnPin(f.chatId, turn.id, f.state().revision, true);
  const before = f.state(), draft = 'Rephrase {{char}} and $&. ![](https://example.com/p.png)';
  const savedDraft = f.store.drafts.save(f.chatId, { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 }, text: draft }).draft;
  const command = randomUUID();
  const id = f.start(draft, command);
  const attempt = await f.settle(id);
  expect(f.start(draft, command, before.revision)).toBe(id);
  expect(f.calls).toHaveLength(1);
  const request = f.calls[0];
  expect(request.body.messages).toEqual([
    { role: 'system', content: 'Character profile: Mira\nKeeper of the keys.\n\nPersonality:\nPatient\n\nScenario:\nA locked door.\n\nExample dialogue:\n“Wait here.”' },
    { role: 'system', content: 'The door opens inward.' }, { role: 'system', content: 'Player persona: Rowan\nA traveler.' },
    { role: 'system', content: expect.stringContaining('[Turn 1]') },
    { role: 'user', content: 'I knock.' }, { role: 'assistant', content: 'Enter now.' },
    { role: 'system', content: 'The key is warm.' },
    { role: 'system', content: 'Keep Rowan concise.' },
    { role: 'system', content: 'Draft for Rowan, facing Mira. Guidance: Rephrase {{char}} and $&. ' },
  ]);
  expect(request.body.temperature).toBe(0.8);
  expect(attempt).toMatchObject({ turnId: null, request, usage: { totalTokens: 25 } });
  expect(JSON.stringify(request)).not.toContain('synthetic-secret');
  expect(f.state().turns).toEqual(before.turns);
  expect(f.state().context).toEqual(before.context);
  expect(f.state().loreState).toEqual(before.loreState);
  expect(f.store.drafts.read(f.chatId)).toEqual(savedDraft);
  validateContent(f.store.sqlite);
  const copy = { requestId: randomUUID(), revision: f.state().revision, name: 'Copy' };
  const source = f.store.forkSource(f.chatId, copy);
  const branch = f.store.commitBranch(f.chatId, copy, source, source.snapshot.context);
  expect(f.store.snapshot(branch).generations[0]).toMatchObject({ kind: 'impersonate', turnId: null, request });
  expect(new StoryReader(f.store).read(branch, { shift: 0, limit: 15 }).suggestion).toBeUndefined();
});

test('selects disabled Main prompt blocks for Impersonate with their own roles and field selections', async () => {
  const f = fixture();
  seedTranscript(f.store, f.state().revision, f.chatId, [{ user: 'I wave.', assistant: 'Come in.', complete: true }]);
  f.store.saveAuthorNote(f.chatId, { revision: f.state().revision, settings: { role: 'assistant', depth: 1, prompt: '{{char}} lowers her voice.' } });
  f.store.setTurnPin(f.chatId, f.state().turns[0].id, f.state().revision, true);
  f.store.saveLibrary(f.store.libraryRevision(), 'prompts', {
    name: 'Player voice', impersonateInstruction: 'Your move.',
    blocks: [
      { id: 'main-history', name: 'Main history', kind: 'marker', marker: 'messages', role: 'system', enabled: true },
      { id: 'card', name: 'Card rule', kind: 'marker', marker: 'card_system_prompt', enabled: false, role: 'system', impersonate: true },
      { id: 'quiet', name: 'Voice', kind: 'text', role: 'assistant', enabled: false, impersonate: true, text: 'Quietly.' },
      { id: 'other', name: 'Voice', kind: 'text', role: 'system', enabled: true, text: 'Speak loudly.' },
      { id: 'pins', name: 'Pins', kind: 'marker', marker: 'pinned_messages', role: 'system', enabled: true, impersonate: false },
      { id: 'persona', name: 'Persona', kind: 'marker', marker: 'persona', role: 'system', enabled: true, impersonate: false },
      { id: 'who', name: 'Who', kind: 'marker', marker: 'character', fields: ['name'], role: 'user', enabled: true },
      { id: 'history', name: 'History', kind: 'marker', marker: 'messages', role: 'system', enabled: false, impersonate: true },
    ],
  }, f.promptId);
  await f.reopen();
  await f.settle(f.start());
  expect(f.calls[0].body.messages).toEqual([
    { role: 'system', content: 'Only write NPCs' }, { role: 'assistant', content: 'Quietly.' },
    { role: 'user', content: 'Character profile: Mira' }, { role: 'user', content: 'I wave.' },
    { role: 'assistant', content: 'Mira lowers her voice.' }, { role: 'assistant', content: 'Come in.' },
    { role: 'system', content: 'Your move.' },
  ]);
  const sent = f.coordinator.start(f.state().revision, randomUUID(), 'My turn.', f.chatId);
  await f.settle(sent.generationId);
  expect(f.calls[1].body.messages).toContainEqual({ role: 'system', content: 'Speak loudly.' });
  expect(f.calls[1].body.messages[0]).toEqual({ role: 'user', content: 'I wave.' });
  expect(f.calls[1].body.messages).not.toContainEqual({ role: 'assistant', content: 'Quietly.' });
  validateContent(f.store.sqlite);
});

test('places a single user period immediately after a greeting and keeps it outside the story', async () => {
  const f = fixture();
  seedTranscript(f.store, f.state().revision, f.chatId, [{ user: '', assistant: 'Welcome.', complete: true }]);
  f.store.saveAuthorNote(f.chatId, { revision: f.state().revision, settings: { role: 'system', depth: 0, prompt: 'A quiet moment.' } });
  const before = f.state();
  const attempt = await f.settle(f.start());
  const messages = f.calls[0].body.messages;
  expect(messages.filter(part => part.role === 'user')).toEqual([{ role: 'user', content: '.' }]);
  const greeting = messages.findIndex(part => part.content === 'Welcome.');
  expect(messages.slice(greeting + 1)).toEqual([
    { role: 'user', content: '.' }, { role: 'system', content: 'A quiet moment.' },
    { role: 'system', content: 'Keep Rowan concise.' }, { role: 'system', content: 'Draft for Rowan, facing Mira. Guidance: ' },
  ]);
  expect(attempt?.request?.body.messages).toEqual(messages);
  expect(f.state().turns).toEqual(before.turns);
  expect(f.state().loreState).toEqual(before.loreState);
});

test('respects disabled instructions and supplies a user role when only the instruction is enabled', async () => {
  const f = fixture();
  f.store.saveAuthorNote(f.chatId, { revision: f.state().revision, settings: { role: 'system', depth: 0, prompt: 'The key is warm.' } });
  const preset = { name: 'Player voice', blocks: [
    { id: 'history', name: 'History', kind: 'marker' as const, marker: 'messages' as const, role: 'system' as const, enabled: true, impersonate: false },
    { id: 'voice', name: 'Voice', kind: 'text' as const, role: 'user' as const, enabled: false, impersonate: true, text: 'I answer softly.' },
  ] };
  f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...preset, includeImpersonateInstruction: false, impersonateInstruction: '' }, f.promptId);
  await f.reopen();
  await f.settle(f.start());
  expect(f.calls[0].body.messages).toEqual([{ role: 'user', content: 'I answer softly.' }]);
  f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...preset, blocks: [], includeImpersonateInstruction: false }, f.promptId);
  const empty = await f.settle(f.start('guidance'), 'failed');
  expect(empty?.errorMessage?.key).toBe('errors.the_resolved_prompt_is_empty_enable_a_block');
  expect(f.calls).toHaveLength(1);
  f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...preset, blocks: [], includeImpersonateInstruction: true }, f.promptId);
  await f.settle(f.start());
  expect(f.calls[1].body.messages).toEqual([{ role: 'user', content: '.' }, { role: 'system',
    content: defaultImpersonateInstruction.replaceAll('{{user}}', 'Rowan').replaceAll('{{draft}}', '') }]);
});

test('prepares over-budget managed history before drafting and reuses it on retry', async () => {
  const f = fixture(true);
  const main = f.state().sources.prompt!;
  const switchSummary = (enabled: boolean, impersonate: boolean) => f.store.saveLibrary(f.store.libraryRevision(), 'prompts', {
    name: main.name, impersonateInstruction: main.impersonateInstruction,
    blocks: main.blocks.map(block => block.kind === 'marker' && block.marker === 'summary' ? { ...block, enabled, impersonate } : block),
  }, f.promptId);
  switchSummary(false, true);
  seedTranscript(f.store, f.state().revision, f.chatId, [
    { user: 'I remember the dock. '.repeat(400), assistant: 'It was empty.', complete: true },
    { user: 'I knock.', assistant: 'Come in.', complete: true },
  ]);
  f.store.setTurnPin(f.chatId, f.state().turns[1].id, f.state().revision, true);
  const note = { role: 'system' as const, depth: 0, prompt: 'The key is warm.' };
  f.store.saveAuthorNote(f.chatId, { revision: f.state().revision, settings: note });
  const before = f.state().turns;
  const saved = await f.settle(f.start('stall'));
  expect(f.calls).toHaveLength(2);
  const request = saved?.request;
  expect(f.calls[0].body.messages.map(message => message.content).join('\n')).not.toContain(note.prompt);
  expect(request?.body.messages).toContainEqual({ role: note.role, content: note.prompt });
  expect(request?.layout?.map(part => part.kind)).toEqual(['character', 'lore', 'persona', 'memory', 'pinned', 'history', 'history', 'prompt', 'prompt', 'prompt']);
  expect(request?.history?.verbatimTurnIds).toEqual([before[1].id]);
  expect(f.state().context.archivedTurnIds).toEqual([before[0].id]);
  expect(f.state().context.jobs).toHaveLength(1);
  expect(f.state().turns).toEqual(before);
  await f.settle(f.start('ask about the ferry'));
  expect(f.calls).toHaveLength(3);
  expect(f.calls[2].body.messages.at(-1)?.content).toContain('ask about the ferry');
  expect(f.state().context.jobs).toHaveLength(1);
  // Admission must use this action's Summary checkbox in either direction.
  f.store.sqlite.prepare("UPDATE summaries SET data = json_set(data, '$.regeneration', 'refusal') WHERE chat_id = ?").run(f.chatId);
  expect(() => f.start()).toThrow(expect.objectContaining({ code: 'summary_refusal_review' }));
  switchSummary(true, false);
  expect(() => f.coordinator.start(f.state().revision, randomUUID(), 'My turn.', f.chatId))
    .toThrow(expect.objectContaining({ code: 'summary_refusal_review' }));
  const selection = f.state().context;
  await f.settle(f.start());
  expect(f.calls).toHaveLength(4);
  expect(f.calls[3].layout?.some(part => part.kind === 'memory')).toBe(false);
  expect(f.state().context).toEqual(selection);
});

test('retains alternatives across blank output, cancellation and restart and rejects late completions', async () => {
  const f = fixture();
  const initial = await f.settle(f.start());
  f.result('I wait.');
  const next = await f.settle(f.start());
  f.result('  ');
  await f.settle(f.start(), 'failed');
  f.hold(true);
  const cancelled = f.start();
  await expect.poll(() => f.calls.length).toBe(4);
  expect(() => f.store.begin(f.state().revision, randomUUID(), 'New input.', f.chatId)).toThrow();
  f.coordinator.cancel(cancelled);
  expect(f.store.finish(cancelled, 'succeeded', 'Late suggestion')).toBe(false);
  const interrupted = f.start();
  await expect.poll(() => f.calls.length).toBe(5);
  await f.reopen();
  expect(f.store.generation(interrupted)?.status).toBe('interrupted');
  expect(f.calls).toHaveLength(5);
  const reader = new StoryReader(f.store);
  expect(reader.suggestion(f.chatId, f.session)).toMatchObject({ id: next?.id, text: 'I wait.', number: 2, previous: initial?.id, next: null });
  expect(reader.suggestion(f.chatId, f.session, initial?.id)).toMatchObject({ next: next?.id, previous: null });
  expect(reader.suggestion(f.chatId, f.session, 1)).toMatchObject({
    id: initial?.id, number: 1, usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
  });
  expect(reader.suggestion(f.chatId, f.session, 3)).toBeNull();
  expect(reader.read(f.chatId, { shift: 0, limit: 15 }).suggestion?.completedCount).toBe(2);
  expect(reader.suggestion('another-branch', f.session)).toBeNull();
  expect(f.state().turns).toEqual([]);
  f.store.begin(f.state().revision, randomUUID(), 'My real move', f.chatId);
  expect(() => f.start()).toThrow();
  expect(f.calls).toHaveLength(5);
});

test('schema 21 preserves populated turns, variants, generation bodies and a shared draft', async () => {
  const f = fixture();
  const sent = f.coordinator.start(f.state().revision, randomUUID(), 'I knock.', f.chatId);
  await f.settle(sent.generationId);
  const draft = f.store.drafts.save(f.chatId, { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 0 }, text: 'Next turn.' }).draft;
  const before = f.state();
  await f.reopen(true);
  expect(f.state()).toEqual(before);
  expect(f.store.drafts.read(f.chatId)).toEqual(draft);
  expect(f.store.sqlite.pragma('foreign_key_check')).toEqual([]);
  await f.settle(f.start(draft.text));
  expect(f.state().turns).toEqual(before.turns);
});

test('keeps earlier choices after oversized output and can extend the session after a story revision', async () => {
  const f = fixture();
  const good = await f.settle(f.start('First idea.'));
  f.result('x'.repeat(100_001));
  const failed = await f.settle(f.start('Second idea.'), 'failed');
  expect(failed).toMatchObject({ errorMessage: { key: 'impersonate.too_long' }, usage: { totalTokens: 25 } });
  const reader = new StoryReader(f.store);
  expect(reader.suggestion(f.chatId, f.session)?.id).toBe(good?.id);
  const previousRevision = f.state().revision;
  f.store.saveAuthorNote(f.chatId, { revision: previousRevision, settings: { role: 'system', depth: 0, prompt: 'A new scene note.' } });
  expect(() => f.start('An out-of-date command.', randomUUID(), previousRevision)).toThrow(expect.objectContaining({ code: 'revision_conflict' }));
  f.result('I wait by the dock.');
  const newChoice = await f.settle(f.start('A new retry.'));
  expect(reader.suggestion(f.chatId, f.session, 1)?.id).toBe(good?.id);
  expect(reader.suggestion(f.chatId, f.session, 2)?.id).toBe(newChoice?.id);
  expect(f.calls).toHaveLength(3);
  expect(f.state().turns).toEqual([]);
});

test('closes a cancelled suggestion session with no saved choices and keeps its history', async () => {
  const f = fixture();
  f.hold(true);
  const requestId = randomUUID();
  const attempt = f.start('', requestId);
  await expect.poll(() => f.calls.length).toBe(1);
  f.coordinator.cancel(attempt);
  expect(f.store.generation(attempt)).toMatchObject({ status: 'cancelled', partialText: '', request: expect.any(Object) });
  const open = () => new StoryReader(f.store).read(f.chatId, { shift: 0, limit: 15 }).suggestion;
  const pointer = () => f.store.sqlite.prepare('SELECT generation_id FROM composer_suggestion_sessions WHERE chat_id = ?').get(f.chatId);
  expect(pointer()).toBeUndefined();
  expect(open()).toBeUndefined();
  await f.reopen();
  expect(open()).toBeUndefined();
  expect(f.start('', requestId)).toBe(attempt);
  expect(pointer()).toBeUndefined();

  // A pre-upgrade database can still have a live pointer to this cancelled attempt.
  f.store.sqlite.prepare('INSERT INTO composer_suggestion_sessions (chat_id, generation_id) VALUES (?, ?)').run(f.chatId, attempt);
  expect(open()).toBeUndefined();
  expect(() => f.start()).toThrow(expect.objectContaining({ code: 'suggestion_closed' }));
  expect(f.calls).toHaveLength(1);
});

test('persists dismissal through reopen without reviving the session on replay or hiding a newer attempt', async () => {
  const f = fixture();
  const first = f.start();
  await f.settle(first);
  const requestId = randomUUID();
  const second = f.start('', requestId);
  expect(f.store.dismissSuggestion(f.chatId, second)).toBe(false);
  await f.settle(second);
  const current = () => new StoryReader(f.store).read(f.chatId, { shift: 0, limit: 15 }).suggestion;
  const revision = f.state().revision;
  expect(f.store.dismissSuggestion(f.chatId, first)).toBe(false);
  expect(current()?.id).toBe(second);
  expect(f.store.dismissSuggestion(f.chatId, second)).toBe(true);
  expect(f.store.dismissSuggestion(f.chatId, second)).toBe(false);
  expect(f.state().revision).toBe(revision);
  expect(f.start('', requestId)).toBe(second);
  expect(() => f.start()).toThrow(expect.objectContaining({ code: 'suggestion_closed' }));
  expect(f.calls).toHaveLength(2);

  await f.reopen();
  expect(current()).toBeUndefined();
  expect(new StoryReader(f.store).suggestion(f.chatId, f.session)?.id).toBe(second);
  expect(f.store.generation(second)?.request).toBeTruthy();
  const fresh = f.coordinator.impersonate(revision, randomUUID(), f.chatId, randomUUID(), '').generationId;
  await f.settle(fresh);
  expect(f.store.dismissSuggestion(f.chatId, second)).toBe(false);
  expect(current()?.id).toBe(fresh);
  expect(f.calls).toHaveLength(3);
});

test('closes a suggestion atomically with applying or sending and keeps the panel after a rejected save', async () => {
  const f = fixture();
  const attempt = f.start();
  await f.settle(attempt);
  const open = () => new StoryReader(f.store).read(f.chatId, { shift: 0, limit: 15 }).suggestion;
  const revision = f.state().revision;
  f.store.saveAuthorNote(f.chatId, { revision, settings: { role: 'system', depth: 0, prompt: 'The scene has moved on.' } });
  const editorId = randomUUID();
  f.store.drafts.save(f.chatId, { text: 'Other device draft.', edit: { editorId, sequence: 1 }, baseRevision: 0 });
  const apply = { text: 'I offer Mira the key.', edit: { editorId, sequence: 2 }, baseRevision: 0, dismissSuggestionId: attempt };
  expect(() => f.store.saveComposerDraft(f.chatId, apply)).toThrow(expect.objectContaining({ code: 'draft_changed' }));
  expect(f.store.drafts.read(f.chatId).text).toBe('Other device draft.');
  expect(open()?.id).toBe(attempt);

  apply.baseRevision = 1;
  expect(f.store.saveComposerDraft(f.chatId, apply)).toMatchObject({ changed: true, suggestionDismissed: true });
  expect(open()).toBeUndefined();
  const next = f.coordinator.impersonate(f.state().revision, randomUUID(), f.chatId, randomUUID(), '').generationId;
  await f.settle(next);
  expect(f.store.saveComposerDraft(f.chatId, apply)).toMatchObject({ changed: false, suggestionDismissed: false });
  expect(open()?.id).toBe(next);

  const sendRevision = f.state().revision;
  const requestId = randomUUID();
  const draft = { baseRevision: 2, edit: apply.edit };
  expect(() => f.store.begin(sendRevision - 1, requestId, apply.text, f.chatId, draft, next)).toThrow();
  expect(open()?.id).toBe(next);
  const sent = f.coordinator.start(sendRevision, requestId, apply.text, f.chatId, draft, next);
  expect(open()).toBeUndefined();
  expect(f.store.drafts.read(f.chatId).text).toBe('');
  await f.settle(sent.generationId);
  expect(f.coordinator.start(sendRevision, requestId, apply.text, f.chatId, draft, next).generationId).toBe(sent.generationId);
  expect(f.state().turns).toHaveLength(1);
  expect(f.calls).toHaveLength(3);
});
