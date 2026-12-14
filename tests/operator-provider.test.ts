import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { z } from 'zod';
import { defaultContextPreset } from '../src/shared/context.js';
import { operatorStatusSchema, standardOperatorPermissions } from '../src/shared/operator.js';
import { compactPrompt } from './support/compact-prompt.js';
import { startMockProvider, syntheticFailedReasoning } from './support/mock-provider.js';
import { connectOperator } from './support/operator.js';
import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const acceptedGeneration = z.object({ generationId: z.uuid() });
const apiDenied = { isError: true, value: { code: 'permission_denied', missing: ['api'] } };

async function fixture(memoryTurns = 0) {
  const folder = mkdtempSync(join(tmpdir(), 'ore-operator-provider-'));
  cleanup.push(async () => rmSync(folder, { recursive: true, force: true }));
  const mock = await startMockProvider();
  cleanup.push(() => mock.close());
  const { app, store, coordinator } = await createStoryApp({ database: join(folder, 'story.sqlite') });
  cleanup.push(() => app.close());
  const host = { host: 'localhost', origin: 'http://localhost' };
  const owner = await app.inject({ method: 'POST', url: '/api/setup', headers: host, payload: { password: 'synthetic-owner-password' } });
  expect(owner.statusCode).toBe(200);
  const headers = { ...host, cookie: String(owner.headers['set-cookie']).split(';')[0] };
  const connection = { name: 'Story', model: 'story', endpoint: mock.url, contextWindow: 32_000, maxOutputTokens: 512, customParameters: {} };
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const revision = () => store.chatHeader('main').revision;
  store.saveSettings(revision(), connection, store.chatHeader('main').settings, 'synthetic-story-key');
  if (memoryTurns) {
    const memoryId = store.saveLibrary(store.libraryRevision(), 'connections',
      { ...connection, name: 'Memory', model: 'summary' }, undefined, 'synthetic-memory-key');
    const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts',
      { ...defaultContextPreset, connectionId: memoryId, minTail: 2, batchSize: 2 });
    store.updateChat(revision(), 'main', {
      title: 'The gate', connectionId: 'main', promptId: 'default', characterId: null, personaId: null,
      contextPresetId, memoryMode: 'maximum', targetInputTokens: 20_000,
    });
    seedTranscript(store, revision(), 'main', Array.from({ length: memoryTurns }, (_, index) => ({
      user: `Visit ${index}. ` + 'I ask about the tower. '.repeat(12), assistant: 'The keeper waits. '.repeat(12), complete: true,
    })));
  }

  let settingsRevision = 0;
  async function configure(api: boolean, enabled = true) {
    const response = await app.inject({
      method: 'PUT', url: '/api/application/operator', headers,
      payload: { revision: settingsRevision, settings: { enabled, permissions: { ...standardOperatorPermissions, api } } },
    });
    expect(response.statusCode, response.body).toBe(200);
    const status = operatorStatusSchema.parse(response.json());
    settingsRevision = status.revision;
    return status;
  }
  async function connect(api: boolean) {
    const { setup } = await configure(api);
    if (!setup) throw new Error('Missing operator setup');
    const client = await connectOperator(setup);
    cleanup.push(() => client.close());
    return client;
  }
  const idle = () => expect.poll(() => coordinator.hasActiveWork()).toBe(false);
  return { store, mock, revision, connection, configure, connect, idle };
}

test('API permission covers automatic memory and the reply once, even when disabled during preparation', async () => {
  const { store, mock, revision, configure, connect, idle } = await fixture(4);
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
  expect((await client.call('ore_generate', command)).value).toEqual(accepted.value);
  expect(await client.call('ore_generate', { ...command, input: { ...command.input, text: 'A different command.' } }))
    .toMatchObject({ isError: true, value: { code: 'request_id_conflict' } });
  await configure(false, false);
  mock.setMode('normal');
  mock.finishAll();
  await idle();
  const saved = store.snapshot();
  expect(saved.generations).toMatchObject([{ status: 'succeeded', id: generationId }]);
  expect(saved.context.archivedTurnIds).toEqual(saved.turns.slice(0, 2).map(turn => turn.id));
  expect(saved.turns.at(-1)).toMatchObject({ complete: true, user: { text: command.input.text }, assistant: { text: 'The lantern flickers. 🕯' } });
  expect(mock.requests[1]).toEqual({ authorization: 'Bearer synthetic-story-key', body: saved.generations[0].request?.body });
  expect(saved.generations[0].request?.body.messages.at(-1)).toEqual({ role: 'user', content: command.input.text });
  const resumed = await connect(true);
  expect((await resumed.call('ore_generate', command)).value).toEqual(accepted.value);
  await idle();
  expect(mock.requests).toHaveLength(2);
  expect(store.readTurns('main')).toHaveLength(5);
});

test('approving a repair can start another model request and requires API permission', async () => {
  const { store, mock, revision, configure, connect, idle } = await fixture(6);
  const client = await connect(true);
  const start = async (mode: 'prepare' | 'repair') => {
    const response = await client.call('ore_generate', {
      action: 'prepare_memory', chatId: 'main', input: { revision: revision(), requestId: randomUUID(), mode },
    });
    const { jobId } = z.object({ jobId: z.uuid() }).parse(response.value);
    await idle();
    return jobId;
  };
  const preparation = await start('prepare');
  expect(store.contexts.job(preparation)).toMatchObject({ status: 'succeeded', generatedCount: 2 });
  const turns = store.readTurns('main');
  for (const index of [0, 2]) store.editPart(revision(), turns[index].id, 'user', `Correction ${index}.`);
  const jobId = await start('repair');
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
  const approve = { action: 'repair_action', id: jobId, input: { action: 'approve', revision: revision(), requestId: randomUUID() } };
  await configure(false);
  expect(await client.call('ore_edit', approve)).toMatchObject(apiDenied);
  await idle();
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
  expect(mock.requests).toHaveLength(3);
  await configure(true);
  expect((await client.call('ore_edit', approve)).isError).not.toBe(true);
  await idle();
  expect(store.contexts.job(jobId).status).toBe('awaiting_review');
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
  expect((await client.call('ore_edit', command)).isError).not.toBe(true);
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
  const reasoning = await client.call('ore_read', { action: 'reasoning', chatId: 'main', source: 'guidance', id: command.input.requestId });
  expect(reasoning.value).toEqual({ text: 'Reviewing the edit.' });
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
  expect((await client.call('ore_generate', retry)).isError).not.toBe(true);
  await idle();
  expect(mock.requests).toHaveLength(2);
  expect(store.readTurns('main')).toMatchObject([{ complete: true, user: { text: 'Light the lantern.' } }]);
});

test('model discovery and connection diagnostics respect API permission and never return the saved key', async () => {
  const { mock, connection, connect, configure } = await fixture();
  const client = await connect(false);
  const models = { action: 'models', input: { endpoint: mock.url, connectionId: 'main' } };
  const testCall = { action: 'diagnose', input: { action: 'test', connection, connectionId: 'main' } };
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
