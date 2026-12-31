import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { startMockProvider, syntheticFailedReasoning } from './support/mock-provider.js';
import { cleanup, fixture } from './support/operator-provider.js';
import { seedTranscript } from './support/transcript-fixture.js';

const acceptedGeneration = z.object({ generationId: z.uuid() });
const apiDenied = { isError: true, value: { code: 'permission_denied', missing: ['api'] } };
const wrongGroup = { isError: true, value: { code: 'group_mismatch' } };

test('broader HTTP command fields are rejected before dispatching a paid operation', async () => {
  const { store, mock, connect, revision, idle, connection } = await fixture();
  const { call } = await connect(true);
  const input = { revision: revision(), requestId: randomUUID(), text: 'A light appears.', includeStory: true };
  const send = await call('ore_generate', { action: 'send', chatId: 'main', input });
  const diagnostic = await call('ore_provider', { action: 'diagnose', input: {
    action: 'test', requestId: randomUUID(), connection, connectionId: 'main', apiKey: 'synthetic-undeclared-key',
  } });
  await idle();
  for (const result of [send, diagnostic]) expect(result).toMatchObject({ isError: true, value: { code: 'invalid_input' } });
  expect(JSON.stringify(diagnostic)).not.toContain('synthetic-undeclared-key');
  expect(store.readTurns('main')).toEqual([]);
  expect(mock.requests).toHaveLength(0);
});

test('expectedGroupId checks the saved branch before staging a turn, preparing memory or replaying a generation', async () => {
  const { store, mock, revision, connect, configure, idle } = await fixture(4);
  const { call } = await connect(false);
  const fork = await call('ore_edit', { action: 'fork_branch', chatId: 'main',
    input: { revision: revision(), requestId: randomUUID(), name: 'Copy' } });
  const { id: chatId } = z.object({ id: z.uuid() }).parse(fork.value);
  const other = await call('ore_edit', { action: 'create_chat', input: { title: 'Other', characterId: null, personaId: null, requestId: randomUUID() } });
  const { id: otherBranch } = z.object({ id: z.uuid() }).parse(other.value);
  const otherGroup = store.chatHeader(otherBranch).groupId;
  const before = store.snapshot(chatId);
  expect(store.chatHeader(chatId).groupId).toBe('main');
  const command = { action: 'send', chatId, input: { revision: before.revision, requestId: randomUUID(), text: 'I enter.' } };
  const mismatch = { ...command, expectedGroupId: otherGroup };
  expect(await call('ore_generate', mismatch)).toMatchObject(apiDenied);
  await configure(true);
  expect(await call('ore_generate', { ...mismatch, epoch: 'outdated' })).toMatchObject({ isError: true, value: { code: 'dataset_changed' } });
  expect(await call('ore_generate', mismatch)).toMatchObject(wrongGroup);
  expect(await call('ore_generate', { ...command, expectedGroupId: chatId })).toMatchObject(wrongGroup);
  expect((await call('ore_generate', { ...command, expectedGroupId: '' })).isError).toBe(true);
  expect(await call('ore_generate', { ...command, input: { ...command.input, expectedGroupId: otherGroup } }))
    .toMatchObject({ isError: true, value: { code: 'invalid_input' } });
  expect(await call('ore_generate', { ...command, chatId: randomUUID(), expectedGroupId: 'main' }))
    .toMatchObject({ isError: true, value: { code: 'chat_not_found' } });
  const latest = before.turns[before.turns.length - 1];
  for (const action of ['regenerate', 'continue']) {
    expect(await call('ore_generate', { action, chatId, id: latest.id, expectedGroupId: otherGroup,
      input: { revision: before.revision, requestId: randomUUID() } })).toMatchObject(wrongGroup);
  }
  await idle();
  expect(store.snapshot(chatId)).toEqual(before);
  expect(mock.requests).toHaveLength(0);

  const accepted = await call('ore_generate', { ...command, expectedGroupId: 'main' });
  const { generationId } = acceptedGeneration.parse(accepted.value);
  await idle();
  expect(store.generation(generationId)).toMatchObject({ chatId, status: 'succeeded' });
  expect(store.readTurns(chatId).at(-1)?.user.text).toBe(command.input.text);
  expect(store.readTurns('main')).toHaveLength(4);
  expect(store.readTurns(otherBranch)).toHaveLength(0);
  expect(await call('ore_generate', mismatch)).toMatchObject(wrongGroup);
  expect(await call('ore_generate', command)).toEqual(accepted);
  expect(mock.requests.map(request => request.body.model)).toEqual(['summary', 'story']);
  expect(JSON.stringify(mock.requests)).not.toContain('expectedGroupId');
});

test('API permission covers automatic memory and the reply once, even when disabled during preparation', async () => {
  const { store, coordinator, mock, revision, configure, connect, idle } = await fixture(4);
  const client = await connect(false);
  const command = { action: 'send', chatId: 'main', input: { revision: revision(), requestId: randomUUID(), text: 'I open the gate.' } };
  expect(await client.call('ore_generate', command)).toMatchObject(apiDenied);
  expect(await client.call('ore_generate', {
    action: 'prepare_memory', chatId: 'main', input: { revision: revision(), requestId: randomUUID(), mode: 'prepare' },
  })).toMatchObject(apiDenied);
  expect(store.snapshot()).toMatchObject({ revision: command.input.revision, generations: [], context: { jobs: [] } });
  expect(mock.requests).toHaveLength(0);

  await configure(true);
  mock.setMode('hold');
  const accepted = await client.call('ore_generate', command);
  const { generationId } = acceptedGeneration.parse(accepted.value);
  await expect.poll(() => mock.requests.length).toBe(1);
  expect(mock.requests[0]).toMatchObject({ authorization: 'Bearer synthetic-memory-key', body: { model: 'summary' } });
  const lookup = () => client.call('ore_read', { action: 'request_status', input: { requestId: command.input.requestId } });
  expect((await lookup()).value).toMatchObject({ matches: [{ kind: 'generation', chatId: 'main', generationId, status: 'running' }] });
  expect((await client.call('ore_generate', command)).value).toEqual(accepted.value);
  expect(await client.call('ore_generate', { ...command, input: { ...command.input, text: 'A different command.' } }))
    .toMatchObject({ isError: true, value: { code: 'request_id_conflict' } });
  const listeners = () => coordinator.events.listenerCount('changed');
  const before = listeners();
  const observer = client.call('ore_read', { action: 'wait_for_operation', input: { operationId: generationId, timeoutSeconds: 60 } });
  const disconnected = expect(observer).rejects.toThrow(/Outcome unknown/);
  await expect.poll(listeners).toBe(before + 1);
  await configure(false, false);
  await disconnected;
  await expect.poll(listeners).toBe(before);
  mock.setMode('normal');
  mock.finishAll();
  await idle();
  const saved = store.snapshot();
  expect(saved.generations).toMatchObject([{ status: 'succeeded', id: generationId }]);
  expect(saved.context.archivedTurnIds).toEqual(saved.turns.slice(0, 2).map(turn => turn.id));
  expect(saved.turns.at(-1)).toMatchObject({ complete: true, user: { text: command.input.text }, assistant: { text: 'The lantern flickers. 🕯' } });
  expect(mock.requests[1]).toEqual({ authorization: 'Bearer synthetic-story-key', body: saved.generations[0].request?.body });
  expect(saved.generations[0].request?.body.messages.at(-1)).toEqual({ role: 'user', content: command.input.text });
  await configure(true);
  expect((await lookup()).value).toMatchObject({ matches: [{ kind: 'generation', chatId: 'main', generationId, status: 'succeeded' }] });
  const history = await client.call('ore_read', { action: 'requests', chatId: 'main', input: { page: 1 } });
  expect(history.value).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ source: 'memory', summaryRange: { level: 1, first: 1, last: 2 }, resultStatus: 'saved' }),
  ]) });
  expect(JSON.stringify(history)).not.toContain('synthetic-memory-key');
  expect((await client.call('ore_read', { action: 'wait_for_operation', input: { operationId: generationId } })).value)
    .toMatchObject({ status: 'succeeded' });
  expect((await client.call('ore_generate', command)).value).toEqual(accepted.value);
  await idle();
  expect(mock.requests).toHaveLength(2);
  expect(store.readTurns('main')).toHaveLength(5);
});

test('approving a repair can start another model request and requires API permission', async () => {
  const { store, mock, revision, configure, connect, idle } = await fixture(6);
  const client = await connect(true);
  const start = async (mode: 'prepare' | 'repair') => {
    const requestId = randomUUID();
    const response = await client.call('ore_generate', {
      action: 'prepare_memory', chatId: 'main', input: { revision: revision(), requestId, mode },
    });
    const { jobId } = z.object({ jobId: z.uuid() }).parse(response.value);
    await idle();
    expect((await client.call('ore_read', { action: 'request_status', input: { requestId } })).value)
      .toMatchObject({ matches: [{ kind: 'job', jobId, chatId: 'main', status: mode === 'repair' ? 'awaiting_review' : 'succeeded' }] });
    return jobId;
  };
  const preparation = await start('prepare');
  expect(store.contexts.job(preparation)).toMatchObject({ status: 'succeeded', generatedCount: 2 });
  const turns = store.readTurns('main');
  for (const index of [0, 2]) store.editPart(revision(), turns[index].id, 'user', `Correction ${index}.`);
  const jobId = await start('repair');
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
  expect(await client.call('ore_read', { action: 'wait_for_operation', input: { operationId: jobId } }))
    .toMatchObject({ value: { status: 'awaiting_review', needsInput: 'repair_action', timedOut: false } });
  const compactJob = await client.call('ore_read', { action: 'job', id: jobId });
  expect(compactJob.value).toMatchObject({ job: { id: jobId, status: 'awaiting_review' } });
  expect(JSON.stringify(compactJob)).not.toContain('repairPrompt');
  const impact = await client.call('ore_read', { action: 'clear_memory_impact', chatId: 'main', input: { revision: revision() } });
  expect(impact.value).toMatchObject({ candidateCount: 1, versionCount: 3, preparation: { jobs: 2, steps: 3, requests: 3 } });
  const first = store.contexts.savedState('main').selected[0];
  expect(await client.call('ore_read', { action: 'summary_deletion_impact', chatId: 'main', id: first.id,
    input: { revision: revision(), summaryRevision: first.revision } })).toMatchObject({ isError: true, value: { code: 'context_review_pending' } });
  const approve = { action: 'repair_action', id: jobId, input: { action: 'approve', revision: revision(), requestId: randomUUID() } };
  await configure(false);
  expect(await client.call('ore_edit', approve)).toMatchObject(apiDenied);
  await idle();
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
  expect(mock.requests).toHaveLength(3);
  await configure(true);
  const other = await client.call('ore_edit', { action: 'create_chat', input: { title: 'Other', characterId: null, personaId: null, requestId: randomUUID() } });
  const { id: unrelated } = z.object({ id: z.uuid() }).parse(other.value);
  // Only the saved job can identify the branch. A second target is ambiguous.
  expect(await client.call('ore_edit', { ...approve, expectedGroupId: store.chatHeader(unrelated).groupId }))
    .toMatchObject(wrongGroup);
  expect(await client.call('ore_edit', { ...approve, chatId: unrelated, expectedGroupId: 'main' }))
    .toMatchObject({ isError: true, value: { code: 'invalid_input', argument: 'chatId' } });
  await idle();
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
  expect(mock.requests).toHaveLength(3);
  const accepted = await client.call('ore_edit', { ...approve, expectedGroupId: 'main' });
  expect(accepted).toEqual({ isError: false, value: { jobId } });
  await idle();
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
  expect(mock.requests).toHaveLength(4);
  await configure(false);
  const check = (jobId: string) => client.call('ore_read', { action: 'request_status', input: { requestId: approve.input.requestId, jobId } });
  expect((await check(jobId)).value).toMatchObject({ matches: [{ kind: 'repair_action', jobId, status: 'awaiting_review' }] });
  expect((await check(preparation)).value).toMatchObject({ matches: [] });
  const close = { action: 'repair_action', id: jobId, input: { action: 'close', revision: revision(), requestId: randomUUID() } };
  expect((await client.call('ore_edit', close)).isError).toBe(false);
  await idle();
  expect(mock.requests).toHaveLength(4);
});

test('edits leave automatic guidance configured and only request it while API permission is enabled', async () => {
  const { store, mock, revision, connect, configure, idle } = await fixture();
  seedTranscript(store, revision(), 'main', [{ user: 'I wait.', assistant: 'A bell rings.', complete: true }]);
  const note = store.authorNote('main');
  store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  const client = await connect(false);
  const id = store.readTurns('main')[0].id;
  const edit = (part: string, text: string) => ({
    action: 'edit_turn', chatId: 'main', part, id, input: { revision: revision(), requestId: randomUUID(), text },
  });
  for (const [part, text] of [['user', 'I look up.'], ['assistant', 'The bell rings twice.']]) {
    expect((await client.call('ore_edit', edit(part, text))).isError).not.toBe(true);
  }
  await idle();
  expect(store.readTurns('main')[0]).toMatchObject({ user: { text: 'I look up.' }, assistant: { text: 'The bell rings twice.' } });
  expect(store.authorNote('main').settings.automaticGuidanceEnabled).toBe(true);
  expect(mock.requests).toHaveLength(0);

  await configure(true);
  mock.setMode('guidance-change');
  const command = edit('assistant', 'Two chimes.');
  expect(await client.call('ore_edit', { ...command, expectedGroupId: randomUUID() })).toMatchObject(wrongGroup);
  await idle();
  expect(store.readTurns('main')[0].assistant.text).toBe('The bell rings twice.');
  expect(mock.requests).toHaveLength(0);
  expect((await client.call('ore_edit', { ...command, expectedGroupId: 'main' })).isError).toBe(false);
  await idle();
  expect(store.guidance.text('main')).toBe('Use shorter sentences.');
  expect(mock.requests[0].body.messages).toMatchObject([
    { role: 'system' }, { role: 'user', content: JSON.stringify({ before: 'The bell rings twice.', after: 'Two chimes.', guide: '' }) },
  ]);
  await configure(false);
  expect((await client.call('ore_edit', edit('user', 'I listen.'))).isError).not.toBe(true);
  await idle();
  expect(store.readTurns('main')[0].user.text).toBe('I listen.');
  expect(mock.requests).toHaveLength(1);
  const observed = await client.call('ore_read', { action: 'wait_for_operation', input: { operationId: command.input.requestId, kind: 'guidance' } });
  expect(observed.value).toMatchObject({ kind: 'guidance', status: 'updated', timedOut: false });
  const reasoning = await client.call('ore_read', { action: 'reasoning', chatId: 'main', source: 'guidance', id: command.input.requestId });
  expect(reasoning.value).toEqual({ text: 'Reviewing the edit.' });
});

test.each([false, true])('replaying a turn edit after changing API permission preserves the accepted guidance choice (initially %s)', async enabled => {
  const { store, mock, revision, configure, connect, idle } = await fixture();
  seedTranscript(store, revision(), 'main', [{ user: 'I wait.', assistant: 'A bell rings.', complete: true }]);
  const note = store.authorNote('main');
  store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  const { call } = await connect(enabled);
  mock.setMode('guidance-change');
  const turn = store.readTurns('main')[0];
  const requestId = randomUUID();
  const command = { action: 'edit_turn', chatId: 'main', id: turn.id, part: 'assistant',
    input: { revision: revision(), requestId, text: 'Two chimes.' } };
  const original = await call('ore_edit', command);
  await idle();
  const saved = store.snapshot();
  await configure(!enabled);
  const replay = await call('ore_edit', command);
  await idle();
  expect(replay.isError).toBe(false);
  for (const result of [original, replay]) expect(result.value).toMatchObject({
    acceptedRevision: command.input.revision + 1, guidanceStarted: enabled, guidanceId: enabled ? requestId : null,
  });
  const lookup = await call('ore_read', { action: 'request_status', input: { requestId } });
  expect(lookup.value).toMatchObject({ matches: [{ kind: 'edit_turn', chatId: 'main', acceptedRevision: command.input.revision + 1,
    guidanceStarted: enabled, guidanceId: enabled ? requestId : null }] });
  expect(JSON.stringify(lookup)).not.toContain(command.input.text);
  for (const changes of [{ text: 'Three chimes.' }, { skipGuidance: true }]) {
    expect(await call('ore_edit', { ...command, input: { ...command.input, ...changes } }))
      .toMatchObject({ isError: true, value: { code: 'request_id_conflict' } });
  }
  expect(store.snapshot()).toEqual(saved);
  expect(mock.requests).toHaveLength(enabled ? 1 : 0);
});

test('a reused guidance ID requires an unambiguous branch when waiting', async () => {
  const { store, mock, revision, connect, idle } = await fixture();
  seedTranscript(store, revision(), 'main', [{ user: 'I wait.', assistant: 'A bell rings.', complete: true }]);
  const note = store.authorNote('main');
  store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  const { call } = await connect(true);
  const fork = await call('ore_edit', { action: 'fork_branch', chatId: 'main',
    input: { revision: revision(), requestId: randomUUID(), name: 'Second ending' } });
  const { id } = z.object({ id: z.uuid() }).parse(fork.value);
  const requestId = randomUUID();
  mock.setMode('guidance-change');
  for (const chatId of ['main', id]) {
    const input = { revision: store.chatHeader(chatId).revision, requestId, text: 'Two chimes.' };
    const edit = await call('ore_edit', { action: 'edit_turn', chatId, id: store.readTurns(chatId)[0].id, part: 'assistant', input });
    expect(edit.value).toMatchObject({ guidanceStarted: true, guidanceId: requestId });
    await idle();
  }
  const matches = (await call('ore_read', { action: 'request_status', input: { requestId } })).value;
  expect(matches).toMatchObject({ matches: expect.arrayContaining([expect.objectContaining({ chatId: 'main' }), expect.objectContaining({ chatId: id })]) });
  const wait = (chatId?: string) => call('ore_read', { action: 'wait_for_operation', input: { operationId: requestId, kind: 'guidance', chatId } });
  expect(await wait()).toMatchObject({ isError: true, value: { code: 'ambiguous_operation' } });
  expect((await wait(id)).value).toMatchObject({ chatId: id, kind: 'guidance', status: 'updated' });
  expect(await wait(randomUUID())).toMatchObject({ isError: true, value: { code: 'operation_not_found' } });
  expect(mock.requests).toHaveLength(2);
});

test('a successful generation identifies the separate automatic memory job and delayed draft saves cannot restore sent text', async () => {
  const { store, mock, revision, connect, idle } = await fixture(3);
  const { call } = await connect(true);
  const chatId = 'main';
  const edit = { editorId: randomUUID(), sequence: 1 };
  const text = 'I open the door.';
  const draft = { action: 'save_draft', chatId, input: { text, edit, baseRevision: 0 } };
  expect((await call('ore_edit', draft)).value).toMatchObject({ outcome: 'applied' });
  mock.setMode('hold');
  try {
    const sent = await call('ore_generate', { action: 'send', chatId,
      input: { requestId: randomUUID(), revision: revision(), text, draft: { baseRevision: 1, edit } } });
    const { generationId } = acceptedGeneration.parse(sent.value);
    await expect.poll(() => mock.requests.length).toBe(1);
    expect(mock.requests[0].body.model).toBe('story');
    expect(await call('ore_edit', draft)).toMatchObject({ isError: true, value: { code: 'draft_changed' } });
    expect(store.drafts.read(chatId).text).toBe('');
    const wait = (operationId: string) => call('ore_read', { action: 'wait_for_operation', input: { operationId, timeoutSeconds: 3 } });
    const reply = wait(generationId);
    mock.finishAll();
    await expect.poll(() => mock.requests.length).toBe(2);
    const jobId = store.snapshot().context.jobs[0].id;
    expect((await reply).value).toMatchObject({ status: 'succeeded', timedOut: false, followUp: { jobId, status: 'running' } });
    mock.setMode('normal');
    mock.finishAll();
    await idle();
    expect((await wait(jobId)).value).toMatchObject({ status: 'succeeded' });
    expect((await wait(generationId)).value).toMatchObject({ status: 'succeeded', followUp: { jobId, status: 'succeeded' } });
    expect(mock.requests.map(r => r.body.model)).toEqual(['story', 'summary']);
  } finally {
    mock.setMode('normal');
    mock.finishAll();
    await idle();
  }
});

test('a failed provider stream stays inspectable and requires an authorized explicit retry', async () => {
  const { store, mock, revision, connect, configure, idle } = await fixture();
  const client = await connect(true);
  mock.setMode('stream-error');
  const sent = await client.call('ore_generate', {
    action: 'send', chatId: 'main', input: { revision: revision(), requestId: randomUUID(), text: 'Light the lantern.' },
  });
  const { generationId } = acceptedGeneration.parse(sent.value);
  await idle();
  await configure(false);
  const story = await client.call('ore_read', { action: 'story', chatId: 'main' });
  expect(story.value).toMatchObject({ latestGeneration: { status: 'failed' }, latestTurn: { complete: false } });
  const history = await client.call('ore_read', { action: 'requests', chatId: 'main', input: { page: 1 } });
  expect(history.value).toMatchObject({ items: [{ status: 'failed', source: 'generation' }] });
  const reasoning = await client.call('ore_read', { action: 'reasoning', chatId: 'main', id: generationId, source: 'generation' });
  expect(reasoning.value).toEqual({ text: syntheticFailedReasoning });
  expect(JSON.stringify([story, history, reasoning])).not.toMatch(/synthetic-story-key|upstream-secret-do-not-save/);
  const retry = { action: 'retry', chatId: 'main', input: { revision: revision(), requestId: randomUUID() } };
  expect(await client.call('ore_generate', retry)).toMatchObject(apiDenied);
  expect(mock.requests).toHaveLength(1);
  await configure(true);
  mock.setMode('normal');
  expect(await client.call('ore_generate', { ...retry, expectedGroupId: randomUUID() })).toMatchObject(wrongGroup);
  expect(store.readTurns('main')[0].complete).toBe(false);
  expect(mock.requests).toHaveLength(1);
  expect((await client.call('ore_generate', retry)).isError).not.toBe(true);
  await idle();
  expect(mock.requests).toHaveLength(2);
  expect(store.readTurns('main')).toMatchObject([{ complete: true, user: { text: 'Light the lantern.' } }]);
});

test('model discovery and connection diagnostics respect API permission and never return the saved key', async () => {
  const { mock, connection, connect, configure } = await fixture();
  const client = await connect(false);
  const models = { action: 'models', input: { endpoint: mock.url, connectionId: 'main' } };
  const testCall = { action: 'diagnose', input: { action: 'test', requestId: randomUUID(), connection, connectionId: 'main' } };
  for (const command of [models, testCall]) expect(await client.call('ore_provider', command)).toMatchObject(apiDenied);
  expect(mock.modelRequests).toHaveLength(0);
  expect(mock.requests).toHaveLength(0);
  await configure(true);
  const discovered = await client.call('ore_provider', models);
  const diagnostic = await client.call('ore_provider', testCall);
  expect(discovered.value).toMatchObject({ models: expect.arrayContaining([expect.objectContaining({ id: 'synthetic-roleplay' })]) });
  expect(diagnostic.value).toMatchObject({ response: 'The lantern flickers. 🕯' });
  expect(mock.modelRequests).toEqual([{ authorization: 'Bearer synthetic-story-key' }]);
  expect(mock.requests).toMatchObject([{ authorization: 'Bearer synthetic-story-key', body: { messages: [{ role: 'user', content: 'Hi' }] } }]);
  const other = await startMockProvider();
  cleanup.push(() => other.close());
  const moved = await client.call('ore_provider', { action: 'models', input: { endpoint: other.url, connectionId: 'main' } });
  expect(moved).toMatchObject({ isError: true, value: { code: 'saved_key_endpoint_changed' } });
  expect(other.modelRequests).toHaveLength(0);
  expect(JSON.stringify([discovered, diagnostic, moved])).not.toContain('synthetic-story-key');
});

test('a bounded wait releases the observer, preserves the running call and reports the final state', async () => {
  const { mock, connect, revision, idle } = await fixture();
  mock.setMode('hold');
  const client = await connect(true);
  const sent = await client.call('ore_generate', {
    action: 'send', chatId: 'main', input: { requestId: randomUUID(), text: 'Light the candle.', revision: revision() },
  });
  const { generationId } = acceptedGeneration.parse(sent.value);
  const wait = (timeoutSeconds: number) => client.call('ore_read', {
    action: 'wait_for_operation', input: { operationId: generationId, timeoutSeconds },
  });
  await expect.poll(() => mock.requests.length).toBe(1);
  expect(await client.call('ore_edit', { action: 'cancel_generation', id: generationId, expectedGroupId: randomUUID() }))
    .toMatchObject(wrongGroup);
  expect(await wait(0.025)).toMatchObject({ isError: false, value: { timedOut: true, status: 'running' } });
  const observation = wait(5);
  expect(await wait(0)).toMatchObject({ value: { timedOut: true } });
  mock.setMode('normal');
  mock.finishAll();
  expect(await observation).toMatchObject({ value: { timedOut: false, status: 'succeeded', kind: 'generation' } });
  await idle();
  expect(await wait(0)).toMatchObject({ value: { timedOut: false, status: 'succeeded', revision: revision() } });
  expect(mock.requests).toHaveLength(1);
  const request = { action: 'request', chatId: 'main', source: 'generation', id: generationId };
  const compact = await client.call('ore_read', request);
  expect(compact.value).toHaveProperty('request.estimatedInput');
  expect(JSON.stringify(compact)).not.toContain('Light the candle.');
  const full = await client.call('ore_read', { ...request, input: { detail: 'full' } });
  expect(full.value).toHaveProperty('request.body', mock.requests[0].body);
  const preview = await client.call('ore_read', { action: 'preview', chatId: 'main', input: { revision: revision() } });
  expect(preview.value).toHaveProperty('allocations');
  expect(preview.value).not.toHaveProperty('body');
  expect(mock.requests).toHaveLength(1);
});
