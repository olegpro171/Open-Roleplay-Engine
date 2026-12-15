import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import { responseTextLimit } from '../src/shared/request-response.js';
import { fixture } from './support/operator-provider.js';

async function setup(memoryTurns = 0) {
  const runtime = await fixture(memoryTurns);
  const { store, revision, connect, idle } = runtime;
  const client = await connect(false);
  const read = async (action: string, input: object) => {
    const response = await client.call('ore_read', { action, chatId: 'main', input });
    expect(response.isError, JSON.stringify(response.value)).toBe(false);
    expect(JSON.stringify(response.value)).not.toMatch(/synthetic-(story|memory)-key|Bearer |upstream-secret/);
    return response.value;
  };
  async function send(text: string, chatId = 'main') {
    const response = await client.call('ore_generate', { action: 'send', chatId, input: {
      text, requestId: randomUUID(), revision: store.chatHeader(chatId).revision,
    } });
    const { generationId } = z.object({ generationId: z.uuid() }).parse(response.value);
    await idle();
    expect(store.generation(generationId)?.status).toBe('succeeded');
    return generationId;
  }
  function selectLore() {
    const lorebookId = store.saveLibrary(store.libraryRevision(), 'lorebooks', {
      ...newLorebook(), name: 'Letters', scanDepth: 1, recursiveScanning: true, entries: [
        { ...newLoreEntry('seal'), name: 'Seal', keys: ['envelope'], placement: 'history', content: 'A hidden wax seal.' },
        { ...newLoreEntry('wax'), name: 'Wax', keys: ['wax'], placement: 'history', content: 'Blue wax means danger.' },
        { ...newLoreEntry('lock'), name: 'Lock', keys: ['envelope'], placement: 'history', content: 'Not open.', enabled: false },
      ],
    });
    store.updateChat(revision(), 'main', {
      title: 'Letter', connectionId: 'main', promptId: 'default', characterId: null, personaId: null,
      contextPresetId: null, lorebookId, targetInputTokens: 20_000,
    });
    return store.chatHeader('main').sources.lorebook!;
  }
  return { ...runtime, read, send, selectLore, client };
}

const draft = 'I open the envelope.';
const breakdown = z.object({
  estimatedInput: z.number(), allocations: z.array(z.object({ kind: z.string(), tokens: z.number(), percent: z.number() })),
});

test('live inspection explains activation, recursion, exclusions and estimated input without calling a provider or saving the draft', async () => {
  const { store, mock, read, selectLore, revision, client } = await setup();
  const book = selectLore();
  const before = store.engineSnapshot();
  const state = store.loreState('main', book.id);
  const lore = await read('inspect_lore', { revision: revision(), draft, limit: 1 });
  expect(lore).toMatchObject({ available: true, total: 3, nextOffset: 1, admitted: 2, book: { id: book.id }, outcomes: [{
    id: book.entries[0].id, status: 'admitted', reason: 'keyword', destination: { placement: 'history' },
    trigger: { key: 'envelope', turnId: 'draft', role: 'user' },
  }] });
  expect(JSON.stringify(lore)).not.toContain('A hidden wax seal.');
  expect(await read('inspect_lore', { draft, entryId: book.entries[1].id, detail: 'full' })).toMatchObject({
    total: 1, outcomes: [{ status: 'admitted', reason: 'recursive_keyword', text: 'Blue wax means danger.',
      trigger: { key: 'wax', entryId: book.entries[0].id } }],
  });
  expect(await read('inspect_lore', { draft, status: 'excluded' })).toMatchObject({ total: 1, outcomes: [{ name: 'Lock', reason: 'disabled' }] });
  expect(await read('inspect_lore', { draft: 'I wait.' })).toMatchObject({ admitted: 0 });
  const analysis = await read('analyze_prompt', { draft });
  const { allocations, estimatedInput } = breakdown.parse(analysis);
  expect(allocations.reduce((total, item) => total + item.tokens, 0)).toBe(estimatedInput);
  expect(allocations.find(row => row.kind === 'lore')?.tokens).toBeGreaterThan(0);
  expect(allocations.find(row => row.kind === 'framing')?.tokens).toBeGreaterThan(0);
  expect(JSON.stringify(analysis)).not.toContain(draft);
  expect(await read('analyze_prompt', { draft, detail: 'full' })).toMatchObject({ budget: { inputTokens: estimatedInput } });
  expect(await client.call('ore_read', { action: 'inspect_lore', chatId: 'main', input: { revision: revision() - 1, draft } }))
    .toMatchObject({ isError: true, value: { code: 'revision_conflict' } });
  expect(store.engineSnapshot()).toEqual(before);
  expect(store.loreState('main', book.id)).toEqual(state);
  expect(store.drafts.read('main').text).toBe('');
  expect(mock.requests).toHaveLength(0);
});

test('historical diagnostics and comparisons follow retained prompts, model parameters, usage, responses and opt-in reasoning', async () => {
  const { store, mock, read, selectLore, revision, configure, connection, send, client } = await setup();
  const book = selectLore();
  await configure(true);
  mock.setMode('summary-reasoning');
  const first = await send(draft);
  const retained = store.generation(first)?.request;
  expect(mock.requests[0].body).toEqual(retained?.body);
  mock.setMode('no-usage');
  store.saveSettings(revision(), { ...connection, model: 'another-model' }, store.chatHeader().settings);
  const second = await send('I close the door.');
  await configure(false);
  store.editPart(revision(), store.readTurns('main')[0].id, 'user', 'Retrospective edit');
  const historical = await read('inspect_lore', { request: first, entryId: book.entries[0].id });
  expect(historical).toMatchObject({ total: 1, outcomes: [{ status: 'admitted', name: 'Seal' }] });
  expect(historical).not.toHaveProperty('outcomes.0.trigger');
  const report = await read('analyze_prompt', { request: first });
  expect(report).toMatchObject({ model: 'story', estimatedInput: retained?.budget.inputTokens, reported: { inputTokens: 321, outputTokens: 17 } });
  expect(await read('analyze_prompt', { request: second })).toMatchObject({ model: 'another-model', reported: null });
  const comparison = await read('compare_generations', { first, second });
  expect(comparison).toMatchObject({
    parameters: { model: { first: 'story', second: 'another-model' } },
    usage: { reported: { first: { totalTokens: 338 }, second: null } },
    lore: { removed: expect.arrayContaining([expect.objectContaining({ name: 'Seal' })]) },
    responses: { changed: false, firstTruncated: false, secondTruncated: false },
  });
  expect(JSON.stringify(comparison)).not.toMatch(/Retrospective edit|Reviewing the source turns/);
  expect(comparison).not.toHaveProperty('reasoning');
  const reasoning = await read('compare_generations', { first, second, sections: ['reasoning'] });
  expect(reasoning).toEqual({ reasoning: { first: 'Reviewing the source turns.', second: null } });
  const live = await read('compare_generations', { first, second: { preview: { text: 'A new draft.' } }, detail: 'full', sections: ['prompt'] });
  expect(live).toMatchObject({ revision: revision(), prompt: { first: retained?.body.messages,
    second: expect.arrayContaining([{ role: 'user', content: 'Retrospective edit' }, { role: 'user', content: 'A new draft.' }]) } });
  expect(await client.call('ore_read', { action: 'compare_generations', chatId: 'main', input: { first, second: randomUUID() } }))
    .toMatchObject({ isError: true, value: { code: 'request_not_found' } });
  expect(mock.requests).toHaveLength(2);
});

test('matching truncated response excerpts cannot establish that the complete replies were equal', async () => {
  const { store, read, configure, send } = await setup();
  await configure(true);
  const first = await send('I open the gate.');
  const second = await send('I wait.');
  const prefix = 'A'.repeat(responseTextLimit);
  const update = store.sqlite.prepare("UPDATE generations SET request=json_set(request,'$.response',json(?)),partial_text=? WHERE id=?");
  for (const id of [first, second]) update.run(JSON.stringify({ text: prefix, truncated: true }), prefix + id, id);
  expect(await read('compare_generations', { first, second, sections: ['responses'] })).toEqual({
    responses: { changed: null, firstTruncated: true, secondTruncated: true },
  });
});

test('comparisons span chats, memory and automatic guidance attempts while preserving usage and memory provenance', async () => {
  const { store, mock, read, configure, send, client, revision, idle } = await setup(4);
  await configure(true);
  const first = await send('I open the gate.');
  const memory = store.requestHistory('main', { page: 1, limit: 10 }).items.find(item => item.source === 'memory');
  if (!memory) throw new Error('Missing saved memory generation');
  const chatId = store.createChat({ title: 'New place', targetInputTokens: 20_000, connectionId: 'main', promptId: 'default',
    contextPresetId: null, characterId: null, personaId: null });
  const other = await send('At the river.', chatId);
  const note = store.authorNote('main');
  store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  mock.setMode('guidance-change');
  const guidance = randomUUID();
  const edit = await client.call('ore_edit', { action: 'edit_turn', chatId: 'main', id: store.readTurns('main').at(-1)!.id, part: 'assistant',
    input: { revision: revision(), requestId: guidance, text: 'A quiet lantern.' } });
  expect(edit.isError).toBe(false);
  await idle();
  await configure(false);
  const comparison = await read('compare_generations', { first, second: { id: other, chatId }, sections: ['memory', 'prompt'] });
  expect(comparison).toMatchObject({ memory: { selected: { removed: store.generation(first)?.request?.context?.selected } } });
  expect(JSON.stringify(comparison)).toContain('At the river.');
  const otherRequests = await read('compare_generations', {
    first: { id: memory.requestId, source: 'memory' }, second: { id: guidance, source: 'guidance' }, detail: 'full',
    sections: ['parameters', 'responses', 'usage', 'reasoning'],
  });
  expect(otherRequests).toMatchObject({
    parameters: { model: { first: 'summary', second: 'story' } },
    responses: { first: 'The lantern flickers. 🕯', second: expect.stringContaining('Use shorter sentences.') },
    reasoning: { first: null, second: 'Reviewing the edit.' },
    usage: { reported: { first: { inputTokens: 321 }, second: { inputTokens: 321 } } },
  });
  expect(mock.requests).toHaveLength(4);
});

test('shows plan input roles to the operator while keeping generation behind the existing API permission', async () => {
  const { store, revision, read, client, mock } = await setup();
  const connectionId = store.saveLibrary(store.libraryRevision(), 'connections', {
    name: 'Writer', endpoint: 'https://api.openai.com/v1', model: 'mock-plan', chatgptAccountId: randomUUID(),
    maxOutputTokens: 0, contextWindow: 64000, customParameters: {},
  });
  store.updateChat(revision(), 'main', { title: 'Story', connectionId, promptId: 'default', characterId: null,
    personaId: null, contextPresetId: null, targetInputTokens: 20000 });
  const preview = await read('preview', { detail: 'full', revision: revision(), text: draft });
  expect(preview).toMatchObject({ body: { model: 'mock-plan', input: [
    { role: 'developer' }, { role: 'user', content: draft },
  ], stream: true, store: false } });
  expect(preview).not.toHaveProperty('body.max_tokens');
  expect(await client.call('ore_generate', { action: 'send', chatId: 'main', input: {
    text: draft, revision: revision(), requestId: randomUUID(),
  } })).toMatchObject({ isError: true, value: { code: 'permission_denied', missing: ['api'] } });
  expect(store.readTurns('main')).toEqual([]);
  expect(mock.requests).toHaveLength(0);
});
