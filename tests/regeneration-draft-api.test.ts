import { randomUUID } from 'node:crypto';
import { afterEach, expect, test } from 'vitest';
import type { Change } from '../src/shared/changes.js';
import { regenerationDraftSchema, type RegenerationDraft } from '../src/shared/regeneration-draft.js';
import { startMockProvider } from './support/mock-provider.js';
import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture() {
  const mock = await startMockProvider();
  cleanup.push(() => mock.close());
  const { app, store, coordinator } = await createStoryApp({ database: ':memory:' });
  cleanup.push(() => app.close());
  const host = { host: 'localhost', origin: 'http://localhost' };
  const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: host, payload: { password: 'synthetic-draft-password' } });
  expect(setup.statusCode).toBe(200);
  const headers = { ...host, cookie: String(setup.headers['set-cookie']).split(';')[0] };
  const state = () => store.snapshot();
  store.saveLibrary(store.libraryRevision(), 'prompts', {
    name: 'Only messages', regenerationInstructions: { guidance: 'Direction: {{guidance}}' },
    blocks: [{ id: 'history', name: 'Messages', kind: 'marker', marker: 'messages', role: 'system', enabled: true }],
  }, 'default');
  store.saveSettings(state().revision, {
    name: 'Draft test', endpoint: mock.url, model: 'story', contextWindow: 20_000, maxOutputTokens: 200, customParameters: {},
  }, state().settings);
  seedTranscript(store, state().revision, 'main', [{ user: 'I wait.', assistant: 'A bell rings.', complete: true }]);
  const turnId = state().turns[0].id;
  const url = '/api/chats/main/regeneration-draft';
  const read = async () => {
    const result = await app.inject({ url, headers });
    expect(result.statusCode, result.body).toBe(200);
    return regenerationDraftSchema.parse(result.json());
  };
  const put = (payload: object, auth: Record<string, string> = headers) => app.inject({ method: 'PUT', url, headers: auth, payload });
  return { app, coordinator, mock, state, turnId, url, host, headers, read, put };
}

test('regeneration draft writes require authentication, a valid payload, the current dataset, turn and draft revision', async () => {
  const { app, coordinator, mock, state, turnId, url, host, headers, read, put } = await fixture();
  const changes: Change[] = [];
  coordinator.events.on('changed', (change: Change) => changes.push(change));
  const before = state();
  expect((await app.inject({ url, headers: host })).statusCode).toBe(401);
  const initial = await read();
  expect(initial).toMatchObject({ turnId, text: '' });
  const edit = { turnId, baseRevision: initial.revision, text: '\n  The bell 🛎\n' };
  expect((await put(edit, host)).statusCode).toBe(401);
  expect((await put(edit, { ...headers, 'x-ore-epoch': randomUUID() })).statusCode).toBe(409);
  expect((await put({ ...edit, text: 'x'.repeat(100_001) })).statusCode).toBe(400);
  expect((await put({ ...edit, baseRevision: -1 })).statusCode).toBe(400);
  expect((await put({ ...edit, turnId: randomUUID() })).statusCode).toBe(409);
  expect(await read()).toEqual(initial);
  const accepted = await put(edit);
  expect(accepted.statusCode).toBe(200);
  const saved = await read();
  expect(saved).toEqual(accepted.json());
  expect(saved.text).toEqual(edit.text);
  expect(saved.revision).toBeGreaterThan(initial.revision);
  expect((await put(edit)).json()).toEqual(saved);
  expect((await put({ ...edit, text: 'A stale edit.' })).statusCode).toBe(409);
  expect(await read()).toEqual(saved);
  expect(changes).toEqual([{ kind: 'regeneration-draft', chatId: 'main', revision: saved.revision }]);
  expect(state()).toEqual(before);
  expect(mock.requests).toHaveLength(0);
});

test('only explicitly submitted guidance enters a request, and attempts leave the shared draft intact', async () => {
  const { app, coordinator, mock, state, turnId, headers, read, put } = await fixture();
  const guidance = 'Keep the bell.';
  const save = await put({ turnId, baseRevision: (await read()).revision, text: guidance });
  expect(save.statusCode).toBe(200);
  const draft = save.json<RegenerationDraft>();
  const regenerate = async (mode: 'hold' | 'broken' | 'normal', instruction?: string) => {
    mock.setMode(mode);
    const result = await app.inject({
      method: 'POST', url: `/api/chats/main/turns/${turnId}/regenerate`, headers,
      payload: { revision: state().revision, requestId: randomUUID(), includePreviousSwipes: false, guidance: instruction },
    });
    expect(result.statusCode, result.body).toBe(202);
    if (mode === 'hold') {
      const { generationId } = result.json<{ generationId: string }>();
      await expect.poll(() => coordinator.partialText(generationId)).toBe('The lantern ');
      const cancel = await app.inject({ method: 'POST', url: `/api/generations/${generationId}/cancel`, headers, payload: {} });
      expect(cancel.statusCode).toBe(200);
      mock.finishAll();
    }
    await expect.poll(() => coordinator.hasActiveWork()).toBe(false);
    expect(await read()).toEqual(draft);
    return state().generations[0].status;
  };
  expect(await regenerate('hold', guidance)).toBe('cancelled');
  expect(await regenerate('broken', guidance)).toBe('failed');
  expect(await regenerate('normal')).toBe('succeeded');
  expect(await regenerate('normal', guidance)).toBe('succeeded');
  const input = { role: 'user', content: 'I wait.' };
  const guided = [input, { role: 'user', content: 'Direction: Keep the bell.' }];
  expect(mock.requests.map(request => request.body.messages)).toEqual([guided, guided, [input], guided]);
  expect((await put({ turnId, baseRevision: draft.revision, text: '' })).statusCode).toBe(200);
  expect((await read()).text).toBe('');
  expect(state().generations[0].request?.body.messages).toEqual(guided);
  expect(mock.requests).toHaveLength(4);
});
