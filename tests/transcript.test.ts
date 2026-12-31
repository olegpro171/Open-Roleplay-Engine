import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { StoryReader } from '../src/persistence/story-reader.js';
import { generations } from '../src/persistence/schema.js';
import { transcriptQuerySchema, type StorySnapshot } from '../src/shared/transcript.js';
import { sourceOf } from '../src/core/context.js';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import type { MemorySnapshot, RequestPreview } from '../src/shared/contracts.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const dispose of cleanup.splice(0)) await dispose(); });
async function fixture(length = 438) {
  const calls: RequestPreview[] = [];
  const f = await createStoryApp({ database: ':memory:', provider: { async stream(request, _key, _signal, text) {
    calls.push(structuredClone(request)); text('A synthetic continuation.'); return { finishReason: 'stop' };
  } } });
  cleanup.push(() => f.app.close());
  const setup = await f.app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { password: 'synthetic-transcript-password' } });
  const headers = { host: 'localhost', origin: 'http://localhost', cookie: String(setup.headers['set-cookie']).split(';')[0] };
  seedTranscript(f.store, 0, 'main', Array.from({ length }, (_, index) => ({ user: `Input ${index + 1}`, assistant: `Reply ${index + 1}`, complete: true })));
  const reader = new StoryReader(f.store);
  const read = (query: Parameters<typeof transcriptQuerySchema.parse>[0] = {}) => reader.read('main', transcriptQuerySchema.parse(query));
  return { ...f, headers, calls, read };
}

it('reads bounded whole-turn windows without loading a full engine snapshot or changing saved state', async () => {
  const f = await fixture();
  const before = f.store.snapshot();
  const fullRead = vi.spyOn(f.store, 'snapshot').mockImplementation(() => { throw new Error('Paged reading must not load full history.'); });
  const engineRead = vi.spyOn(f.store, 'engineSnapshot').mockImplementation(() => { throw new Error('Paged reading must not load full engine history.'); });
  let page = f.read();
  expect(page.totalTurns).toBe(438);
  expect(page.page.turns.map(turn => turn.ordinal)).toEqual(Array.from({ length: 15 }, (_, i) => 424 + i));
  expect(page.page).toMatchObject({ hasOlder: true, hasNewer: false });
  const all = new Set(page.page.turns.map(turn => turn.id));
  for (let step = 0; page.page.hasOlder; step++) {
    const first = page.page.turns[0];
    if (!first || step > 20) throw new Error('Paging did not reach the beginning.');
    const previous = page;
    page = f.read({ anchor: first.id, shift: -40, limit: Math.min(120, page.page.turns.length + 40), revision: page.revision });
    expect(page.page.turns.length).toBeLessThanOrEqual(120);
    expect(page.page.turns.some(turn => turn.id === first.id)).toBe(true);
    expect(page.page.turns[0]?.ordinal).toBeLessThan(previous.page.turns[0]?.ordinal ?? 0);
    page.page.turns.forEach(turn => all.add(turn.id));
  }
  expect(page.page.turns[0]?.ordinal).toBe(1);
  expect(all.size).toBe(438);
  while (page.page.hasNewer) {
    const first = page.page.turns[0];
    if (!first) throw new Error('Missing forward anchor.');
    page = f.read({ anchor: first.id, shift: 40, limit: 120, revision: page.revision });
  }
  expect(page.page.turns.at(-1)?.ordinal).toBe(438);
  expect(f.calls).toEqual([]);
  fullRead.mockRestore();
  engineRead.mockRestore();
  expect(f.store.snapshot()).toEqual(before);
});

it('looks up generations by visible turns while keeping the latest attempt branch-wide', async () => {
  const f = await fixture(32);
  const turns = f.store.readTurns('main');
  const attempt = (id: string, turnId: string, chatId = 'main') => f.store.db.insert(generations).values({
    id, chatId, turnId, requestId: randomUUID(), command: '{}', sourceRevision: 0, status: 'failed',
    partialText: id, createdAt: '', updatedAt: '',
  }).run();
  attempt('first', turns[0].id);
  attempt('retry', turns[0].id);
  attempt('second', turns[1].id);
  attempt('latest', turns.at(-1)!.id);
  const other = f.store.createChat({ title: 'Other story', targetInputTokens: 32_000,
    connectionId: null, promptId: 'default', characterId: null, personaId: null });
  // SQLite enforces both foreign keys independently. Keep the branch guard on a mismatched record.
  attempt('other', turns[0].id, other);

  const prepared = vi.spyOn(f.store.sqlite, 'prepare');
  const story = f.read({ anchor: turns[0].id });
  const queries = prepared.mock.calls.map(([query]) => query);
  prepared.mockRestore();
  expect(story.page.generations.map(g => g.id)).toEqual(['second', 'retry', 'first']);
  expect(story.latestGeneration?.id).toBe('latest');
  expect(f.read().page.generations.map(g => g.id)).toEqual(['latest']);

  // The right page can still be produced by visiting every generation on the branch.
  const plans = queries.filter(query => /from "generations"/i.test(query)).flatMap(query =>
    f.store.sqlite.prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
      .all(...Array(query.split('?').length - 1).fill(null)).map(row => row.detail));
  expect(plans).toContainEqual(expect.stringMatching(/SEARCH generations .*\bturn_id=\?/));
});

it('includes the branch draft in a requested Story window only when its saved revision differs', async () => {
  const f = await fixture(1);
  expect(f.read({ knownDraftRevision: -1 }).composerDraft).toEqual({ revision: 0, sentRevision: 0, text: '', edit: null });
  expect(f.read({ knownDraftRevision: 0 })).not.toHaveProperty('composerDraft');
  const saved = f.store.drafts.save('main', { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 }, text: 'Across devices.' }).draft;
  expect(f.read({ knownDraftRevision: 0 }).composerDraft).toEqual(saved);
  expect(f.read({ knownDraftRevision: saved.revision })).not.toHaveProperty('composerDraft');
  expect(f.read()).not.toHaveProperty('composerDraft');
  expect(f.calls).toEqual([]);
});

it('validates the requested edit window before saving and confirms the edit if its anchor is gone', async () => {
  const f = await fixture(30);
  const { revision, page } = f.read();
  const turn = page.turns.at(-1)!;
  const patch = (storyWindow: object) => f.app.inject({ method: 'PATCH', url: `/api/chats/main/turns/${turn.id}/assistant`,
    headers: f.headers, payload: { revision, requestId: randomUUID(), text: 'I can see the ferry.', storyWindow } });
  expect((await patch({ limit: 121 })).statusCode).toBe(400);
  expect(f.read().revision).toBe(revision);
  const response = await patch({ anchor: 'no-longer-present', knownDraftRevision: -1 });
  expect(response.statusCode).toBe(200);
  const story = response.json<StorySnapshot>();
  expect(story.page.turns).toHaveLength(15);
  expect(story.page.turns.at(-1)?.assistant.text).toBe('I can see the ferry.');
  expect(story.composerDraft?.text).toBe('');
  expect(story.revision).toBe(f.read().revision);
  expect(f.calls).toEqual([]);
});

it('validates cursors, bounds, authentication and stale revisions without returning other chats', async () => {
  const f = await fixture(80);
  expect((await f.app.inject('/api/chats/main/story')).statusCode).toBe(401);
  for (const query of ['limit=121', 'limit=-1', 'shift=-41', 'shift=-40', 'revision=NaN', 'knownDraftRevision=-2', 'extra=1']) {
    expect((await f.app.inject({ url: `/api/chats/main/story?${query}`, headers: f.headers })).statusCode).toBe(400);
  }
  const initial = f.read();
  const turn = initial.page.turns[0];
  if (!turn) throw new Error('Missing turn.');
  f.store.deleteTurn(initial.revision, turn.id);
  expect((await f.app.inject({ url: `/api/chats/main/story?anchor=${turn.id}&revision=${initial.revision}`, headers: f.headers })).statusCode).toBe(409);
  expect((await f.app.inject({ url: `/api/chats/main/story?anchor=${turn.id}`, headers: f.headers })).statusCode).toBe(409);
  expect((await f.app.inject({ url: '/api/chats/missing/story', headers: f.headers })).statusCode).toBe(404);
  const fresh = f.read();
  expect(fresh.totalTurns).toBe(79);
  expect(fresh.page.turns[0]?.ordinal).toBe(65);
  expect(fresh.page.turns.at(-1)?.ordinal).toBe(79);
});

it('distinguishes an off-page edit target from a deleted turn or a turn in another branch', async () => {
  const f = await fixture(30);
  const turn = f.store.snapshot().turns[0]!;
  const query = { editingTurnId: turn.id };
  const latest = f.read(query);
  expect(latest.page.turns).toHaveLength(15);
  expect(latest.page.turns.some(visible => visible.id === turn.id)).toBe(false);
  expect(latest.existingEditTurnId).toBe(turn.id);
  const other = f.store.createChat({ title: 'Other story', targetInputTokens: 32_000,
    connectionId: null, promptId: 'default', characterId: null, personaId: null });
  expect(new StoryReader(f.store).read(other, transcriptQuerySchema.parse(query)).existingEditTurnId).toBeUndefined();
  f.store.deleteTurn(latest.revision, turn.id);
  expect(f.read(query).existingEditTurnId).toBeUndefined();
});

it('derives archived/stale status from all source revisions even when those turns are outside the page', async () => {
  const f = await fixture(100);
  const full = f.store.snapshot();
  const sources = full.turns.slice(0, 3).map(sourceOf);
  const node = { id: 'saved-memory', revision: 0, level: 1, text: 'Private memory text', turns: sources, children: [], prior: [], approved: true, manual: false, createdAt: '' };
  f.store.sqlite.prepare('INSERT INTO summaries (id,revision,chat_id,data) VALUES (?,?,?,?)').run(node.id, 0, 'main', JSON.stringify(node));
  f.store.sqlite.prepare('INSERT INTO context_states (chat_id,revision,data) VALUES (?,?,?)').run('main', 1, JSON.stringify({ selected: [{ id: node.id, revision: 0 }], archivedTurnIds: sources.map(source => source.turnId) }));
  expect(f.read().memory).toEqual({ revision: 1, archivedCount: 3, selectedCount: 1, stale: false, awaitingReview: false, refusalCount: 0, refusalBlocked: false });
  f.store.sqlite.prepare('UPDATE turns SET user_revision = user_revision + 1 WHERE id = ?').run(sources[0]?.turnId);
  const result = f.read();
  expect(result.memory.stale).toBe(true);
  expect(JSON.stringify(result)).not.toContain('Private memory text');
  expect(result.page.turns.every(turn => !turn.archived)).toBe(true);
  const oldest = f.read({ anchor: full.turns[0]?.id, limit: 40 });
  expect(oldest.page.turns.filter(turn => turn.archived)).toHaveLength(3);
});

it('sends memory provenance and Story variant choices without transferring unused transcript prose', async () => {
  const f = await fixture(500);
  const before = f.store.snapshot();
  const first = before.turns[0]!, last = before.turns.at(-1)!;
  f.store.sqlite.prepare('INSERT INTO response_variants (id,turn_id,text,source_revision,created_at) VALUES (?,?,?,?,?)')
    .run('alternate', last.id, 'An unselected alternative.', 4, '');
  vi.spyOn(f.store, 'engineSnapshot').mockImplementation(() => { throw new Error('This read needs only a projection.'); });
  const get = (path: string) => f.app.inject({ url: `/api/chats/main/${path}`, headers: f.headers });
  const story = await get('story');
  expect(story.statusCode).toBe(200);
  const choices = story.json<StorySnapshot>().page.turns.at(-1)?.variants;
  expect(choices).toEqual([{ id: last.assistant.variantId, generationId: null }, { id: 'alternate', generationId: null }]);
  expect(story.body).not.toContain('An unselected alternative.');
  const readMemory = async () => {
    const response = await get('tools?detail=memory');
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toMatch(/Input 500|Reply 1"|An unselected alternative/);
    return response.json<MemorySnapshot>();
  };
  const memory = await readMemory();
  expect(memory.turnSources).toEqual(before.turns.map(sourceOf));
  const source = (turnId: string, revision: number) => get(`turns/${turnId}/source?revision=${revision}`);
  expect((await f.app.inject(`/api/chats/main/turns/${first.id}/source?revision=${memory.revision}`)).statusCode).toBe(401);
  expect((await source(first.id, memory.revision)).json()).toEqual({ user: first.user.text, assistant: first.assistant.text });
  expect((await source(randomUUID(), memory.revision)).statusCode).toBe(404);
  f.store.selectVariant(memory.revision, last.id, 'alternate', 'main');
  expect((await source(last.id, memory.revision)).statusCode).toBe(409);
  const updated = await readMemory();
  expect(updated.turnSources.at(-1)).toMatchObject({ turnId: last.id, assistantRevision: 4 });
  expect((await source(last.id, updated.revision)).json()).toEqual({ user: last.user.text, assistant: 'An unselected alternative.' });
  expect(f.calls).toEqual([]);
});

it('keeps preview and actual provider input complete regardless of paging and omits saved request bodies from Story', async () => {
  const f = await fixture();
  const current = f.store.snapshot();
  f.store.saveSettings(current.revision, { name: 'Synthetic', endpoint: 'http://localhost:1234/v1', model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 100, customParameters: {} }, { ...current.settings, targetInputTokens: 90_000 }, 'synthetic-transcript-secret');
  const snapshot = f.store.snapshot();
  f.read({ anchor: snapshot.turns[0]?.id, limit: 120 });
  const preview = await f.app.inject({ method: 'POST', url: '/api/chats/main/preview', headers: f.headers, payload: { revision: snapshot.revision, text: 'Next input' } });
  expect(preview.statusCode).toBe(200);
  const request = preview.json<RequestPreview>();
  expect(request.coverage).toHaveLength(439);
  expect(request.body.messages.some(message => message.content === 'Input 1')).toBe(true);
  expect(request.body.messages.some(message => message.content === 'Reply 200')).toBe(true);
  const accepted = await f.app.inject({ method: 'POST', url: '/api/chats/main/turns', headers: f.headers, payload: { revision: snapshot.revision, text: 'Next input', requestId: randomUUID() } });
  expect(accepted.statusCode).toBe(202);
  await vi.waitFor(() => expect(f.store.snapshot().generations[0]?.status).toBe('succeeded'));
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0]?.body).toEqual(request.body);
  const response = await f.app.inject({ url: '/api/chats/main/story', headers: f.headers });
  expect(response.statusCode).toBe(200);
  const story = response.json<StorySnapshot>();
  expect(story.latestGeneration?.requestAvailable).toBe(true);
  expect(story.page.turns).toHaveLength(15);
  expect(response.body).not.toContain('synthetic-transcript-secret');
  expect(response.body).not.toContain('"request":');
  expect(response.body).not.toContain('Input 1"');
  expect(f.store.snapshot().turns).toHaveLength(439);
});

it('preserves complete prompt diagnostics before removing private lorebook details from the Story projection', async () => {
  const f = await fixture(50);
  const bookId = f.store.saveLibrary(f.store.libraries().revision, 'lorebooks', {
    ...newLorebook(), name: 'Warning parity',
    entries: [{ ...newLoreEntry('missing-anchor'), name: 'Unavailable personality', content: 'Private lore text', constant: true, placement: 'personality' }],
  });
  const current = f.store.snapshot();
  const selected = await f.app.inject({ method: 'PUT', url: '/api/chats/main/selections', headers: f.headers, payload: {
    revision: current.revision, settings: { title: current.settings.title, targetInputTokens: 32_000, connectionId: null, promptId: 'default', characterId: null, personaId: null, contextPresetId: null, lorebookId: bookId },
  } });
  expect(selected.statusCode).toBe(200);
  const story = await f.app.inject({ url: '/api/chats/main/story', headers: f.headers });
  const complete = await f.app.inject({ url: '/api/chats/main', headers: f.headers });
  const expected = complete.json<{ promptDiagnostics: unknown[] }>().promptDiagnostics;
  expect(expected).toEqual([expect.objectContaining({ code: 'unavailable_lore_destinations', message: expect.stringContaining('Unavailable personality') })]);
  expect(story.json<StorySnapshot>().promptDiagnostics).toEqual(expected);
  expect(story.body).not.toContain('Private lore text');
});
