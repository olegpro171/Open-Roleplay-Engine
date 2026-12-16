import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateContent } from '../src/persistence/backup-validation.js';
import { createApp } from '../src/server/app.js';
import { BackupService } from '../src/server/backups.js';
import { unprotectBytes } from '../src/server/protected-files.js';
import { importConnection } from '../src/server/connection-files.js';
import { chatGPTEndpoint, requestWireBody, type ChatGPTAccounts, type ChatGPTStart } from '../src/shared/chatgpt.js';
import { defaultContextPreset } from '../src/shared/context.js';
import { connectionSchema, type Connection, type RequestPreview } from '../src/shared/contracts.js';
import { ChatGPTLoginMock } from './chatgpt-login.js';
import { createStoryApp } from './support/story-fixture.js';
import { compactPrompt } from './support/compact-prompt.js';
import { seedTranscript } from './support/transcript-fixture.js';

let instance: Awaited<ReturnType<typeof createApp>>;
let directory: string, database: string, cookie: string;
let connection: Connection;
let status: number;
let answer: string;
let mock: ChatGPTLoginMock;
const requests: { url: string; authorization: string | null; body?: unknown }[] = [];

function call(url: string, value?: unknown, remoteAddress = '127.0.0.1') {
  return instance.app.inject({ method: value === undefined ? 'GET' : 'POST', url: '/api/' + url, remoteAddress,
    headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', cookie },
    payload: JSON.stringify(value) });
}

async function accounts() {
  const result = await call('chatgpt/accounts');
  expect(result.statusCode).toBe(200);
  expect(result.body).not.toMatch(/access-token|refresh-token|id_token/);
  return result.json<ChatGPTAccounts>();
}

async function idle() {
  await expect.poll(() => instance.coordinator.hasActiveWork()).toBe(false);
  return instance.store.snapshot();
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ore-plan-'));
  database = join(directory, 'chat.sqlite');
  cookie = '';
  instance = await createStoryApp({ database });
  requests.length = 0;
  status = 200;
  answer = 'The ferry arrives.';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, authorization: new Headers(init.headers).get('authorization'),
      body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (status !== 200) return Response.json({ error: { message: 'private failure' } }, { status });
    if (url === chatGPTEndpoint + '/models') return Response.json({ models: [
      { slug: 'writer', display_name: 'Writer', visibility: 'list', context_window: 90000 },
    ] });
    const events = [
      { type: 'response.output_text.delta', delta: answer },
      { type: 'response.completed', response: { status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }],
        usage: { input_tokens: 30, output_tokens: 5, total_tokens: 35 } } },
    ];
    // The plan endpoint can send SSE without a Content-Type header.
    const wire = events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
    return new Response(new TextEncoder().encode(wire));
  });
  mock = new ChatGPTLoginMock().install();
  const setup = await call('setup', { password: 'test-password-1234' });
  cookie = String(setup.headers['set-cookie']).split(';')[0];
  const start = (await call('chatgpt/start', {})).json<ChatGPTStart>();
  expect((await mock.finish(start.url)).status).toBe(200);
  const result = await accounts();
  expect(result).toMatchObject({ state: 'complete', attemptId: start.attemptId, accounts: [{ signedIn: true }] });
  connection = { name: 'My plan', model: 'writer', endpoint: chatGPTEndpoint, contextWindow: 90000,
    chatgptAccountId: result.accounts[0].id, maxOutputTokens: 0, customParameters: { reasoning_effort: 'medium' } };
  const { store } = instance;
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const state = store.snapshot();
  store.saveSettings(state.revision, connection, state.settings);
});

afterEach(async () => {
  await instance.app.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

it('keeps authorization local and never forwards account credentials to a configurable endpoint', async () => {
  for (const [url, input] of [
    ['chatgpt/accounts', undefined], ['chatgpt/start', {}], ['chatgpt/sign-out', { accountId: connection.chatgptAccountId }],
  ] as const) expect((await call(url, input, '192.168.0.5')).statusCode).toBe(403);
  const { endpoint, chatgptAccountId } = connection;
  const input = { connectionId: 'main', endpoint, chatgptAccountId };
  expect((await call('models', { ...input, endpoint: 'https://unrelated.example' })).statusCode).toBe(422);
  expect((await call('connections/diagnose', { action: 'test', connection, apiKey: 'secret' })).statusCode).toBe(422);
  for (const change of [{ endpoint: 'https://unrelated.example' }, { maxOutputTokens: 10 },
    { customParameters: { temperature: 0.3 } }, { chatgptAccountId: undefined }]) {
    expect(connectionSchema.safeParse({ ...connection, ...change }).success).toBe(false);
  }
  expect(requests).toEqual([]);
  expect((await call('models', input)).json()).toEqual({ models: [{ id: 'writer', displayName: 'Writer', contextWindow: 90000 }] });
  const test = await call('connections/diagnose', { action: 'test', connectionId: 'main', connection });
  expect(test.json()).toMatchObject({ response: answer });
  expect(test.body).not.toContain('access-token');
  expect(requests.map(r => r.authorization)).toEqual(['Bearer access-token', 'Bearer access-token']);
  expect(requests[1].body).toEqual({ input: [{ role: 'user', content: 'Hi' }], model: 'writer', store: false, stream: true, reasoning: { effort: 'medium' } });
  const profile = await call('library/connections/main/export', { includeApiKey: true });
  const portable = await importConnection(profile.rawPayload.toString('base64'), '');
  expect(portable.connection).toEqual(connection);
  expect(portable.apiKey).toBeFalsy();
  expect(JSON.stringify(portable)).not.toMatch(/access-token|refresh-token|reader@example/);
});

it('matches previews and retained requests, survives restart and preserves the previous swipe', async () => {
  const input = { revision: instance.store.snapshot().revision, text: 'Where did the ferry go?' };
  const preview = (await call('preview', input)).json<RequestPreview>();
  expect(preview.budget.reservedOutputTokens).toBe(0);
  expect(requests).toHaveLength(0);
  const command = { ...input, requestId: randomUUID() };
  expect((await call('turns', command)).statusCode).toBe(202);
  const first = await idle();
  expect(first.turns[0].assistant.text).toBe(answer);
  expect(first.generations[0].usage?.outputTokens).toBe(5);
  expect((await call('turns', command)).statusCode).toBe(202);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ url: 'https://api.openai.com/v1/responses', body: requestWireBody(preview) });
  expect(requests[0].body).toEqual(requestWireBody(first.generations[0].request!));
  expect(JSON.stringify(first)).not.toMatch(/access-token|refresh-token|max_tokens|max_output_tokens/);
  await instance.app.close();
  instance = await createApp({ database });
  expect((await accounts()).accounts[0].signedIn).toBe(true);
  expect(requests).toHaveLength(1);
  answer = 'A bell rings across the water.';
  instance.coordinator.regenerate(first.revision, randomUUID(), first.turns[0].id, 'main');
  const next = await idle();
  expect(next.turns[0].variants?.map(v => v.text)).toEqual(['The ferry arrives.', answer]);
  expect(next.turns[0].assistant.text).toBe(answer);
  expect(requests).toHaveLength(2);
  validateContent(instance.store.sqlite);
});

it('reports live activity without fabricating reasoning text on a headerless plan stream', async () => {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
  const send = (event: object) => writer.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
  let accept!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { accept = resolve; });
  const stream = new Response(body);
  const fetch = vi.mocked(globalThis.fetch).mockClear().mockReturnValueOnce(response);
  const { generationId } = instance.coordinator.start(instance.store.snapshot().revision, randomUUID(), 'Wait.');
  const story = async () => (await call('chats/main/story')).json().latestGeneration;
  try {
    await expect.poll(() => fetch.mock.calls.length).toBe(1);
    expect(await story()).toMatchObject({ id: generationId, phase: 'connecting' });
    accept(stream);
    send({ type: 'response.created', response: { status: 'in_progress' } });
    send({ type: 'response.in_progress' });
    await expect.poll(story).toMatchObject({ phase: 'processing', partialText: '' });
    const item = { type: 'reasoning', encrypted_content: 'opaque-private-data' };
    send({ type: 'response.output_item.added', output_index: 0, item });
    await expect.poll(story).toMatchObject({ phase: 'reasoning', reasoningLength: 0, reasoningText: '', partialText: '' });
    expect((await call('chat')).json().generations[0]).toMatchObject({ phase: 'reasoning', reasoningText: '' });
    send({ type: 'response.output_item.done', output_index: 0, item });
    await expect.poll(story).toMatchObject({ phase: 'processing' });
    send({ type: 'response.output_text.delta', output_index: 1, delta: answer });
    send({ type: 'response.output_item.added', output_index: 2, item });
    await expect.poll(story).toMatchObject({ phase: 'generating', partialText: answer });
    send({ type: 'response.completed', response: { status: 'completed', output: [
      item, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] },
    ] } });
    const saved = await idle();
    expect(saved.turns[0].assistant.text).toBe(answer);
    expect(JSON.stringify(saved)).not.toContain('opaque-private-data');
    expect((await call(`chats/main/generations/${generationId}/reasoning`)).json()).toEqual({ text: '' });
    expect(await story()).not.toHaveProperty('phase');
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    accept(stream);
    if (writer.desiredSize !== null && writer.desiredSize > 0) writer.close();
  }
});

it('retains a nested plan error from an untyped HTTP 200 stream for the inspector', async () => {
  const code = 'subscription_sharing_usage_limit_exceeded';
  const error = { code, message: 'private failure' };
  const events = [
    { type: 'response.created' }, { type: 'response.in_progress' }, { type: 'response.metadata' },
    { type: 'error', error }, { type: 'response.failed', response: { status: 'failed', error } },
  ];
  const wire = events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join('');
  const fetch = vi.mocked(globalThis.fetch).mockClear().mockResolvedValueOnce(new Response(new TextEncoder().encode(wire)));
  instance.coordinator.start(instance.store.snapshot().revision, randomUUID(), 'Wait.');
  const limited = await idle();
  expect(limited.turns[0]).toMatchObject({ complete: false, user: { text: 'Wait.' } });
  expect(limited.generations[0]).toMatchObject({
    status: 'failed', request: {
      requestError: { key: 'chatgpt.usage_limit' },
      response: { httpStatus: 200, failure: 'provider_error', providerCode: code, streamDone: false },
    },
  });
  expect(JSON.stringify(limited)).not.toContain('private failure');
  expect(fetch).toHaveBeenCalledExactlyOnceWith(chatGPTEndpoint + '/responses', expect.objectContaining({ method: 'POST' }));
  validateContent(instance.store.sqlite);
});

it('preserves pending input on plan limits, blocks revoked credentials and only retries explicitly', async () => {
  const { coordinator, store } = instance;
  status = 429;
  coordinator.start(store.snapshot().revision, randomUUID(), 'Wait.');
  const limited = await idle();
  expect(limited.turns[0]).toMatchObject({ complete: false, user: { text: 'Wait.' } });
  expect(limited.generations[0].request?.requestError?.key).toBe('chatgpt.usage_limit');
  expect(requests).toHaveLength(1);
  status = 200;
  coordinator.start(limited.revision, randomUUID());
  const retried = await idle();
  expect(retried.turns[0].assistant.text).toBe(answer);
  status = 401;
  coordinator.start(retried.revision, randomUUID(), 'And then?');
  expect((await idle()).generations[0].status).toBe('failed');
  expect((await accounts()).accounts[0].signedIn).toBe(true);
  expect(requests).toHaveLength(3);
  mock.refresh = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  const result = await call('connections/diagnose', { action: 'test', connection });
  expect(result.json().localized.key).toBe('chatgpt.sign_in_required');
  expect((await accounts()).accounts[0].signedIn).toBe(false);
  expect(requests).toHaveLength(3);
});

it('prepares memory with the plan and restores a portable backup without transferring the session', async () => {
  const { store, coordinator } = instance;
  const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts', { ...defaultContextPreset, batchSize: 3, minTail: 1 });
  const state = store.snapshot();
  store.saveSettings(state.revision, connection, { ...state.settings, contextPresetId, targetInputTokens: 110 });
  seedTranscript(store, store.snapshot().revision, 'main', Array.from({ length: 5 }, (_, i) => ({
    user: 'The traveler has a secret. '.repeat(10), assistant: 'At the pier. '.repeat(20) + i, complete: true,
  })));
  const { jobId } = coordinator.context.start('main', store.snapshot().revision, randomUUID(), 'step');
  await idle();
  expect(store.contexts.job(jobId).status).toBe('succeeded');
  const [step] = store.contexts.steps(jobId);
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toEqual(requestWireBody(step.request!));
  expect(requests[0].body).toMatchObject({ input: [{ role: 'developer' }, { role: 'user' }] });
  const backups = new BackupService(store, database);
  const otherPath = join(directory, 'other.sqlite');
  const other = await createApp({ database: otherPath });
  const restore = new BackupService(other.store, otherPath);
  try {
    const file = await backups.export();
    const raw = await unprotectBytes(readFileSync(file.path), 'backup', '', Number.MAX_SAFE_INTEGER);
    file.cleanup();
    expect(raw.toString('latin1')).not.toMatch(/access-token|refresh-token|reader@example/);
    const review = await restore.inspect(Readable.from([raw]), 'session');
    restore.commit(review.stageId, 'session', { requestId: randomUUID(), digest: review.digest, token: review.token, overwrite: true });
    expect(other.store.connection('main')).toEqual(connection);
    expect(requestWireBody(other.store.contexts.steps(jobId)[0].request!)).toEqual(requests[0].body);
    const setup = await other.app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'localhost', origin: 'http://localhost' },
      payload: { password: 'different-owner-1234' } });
    const result = await other.app.inject({ method: 'GET', url: '/api/chatgpt/accounts', headers: { cookie: String(setup.headers['set-cookie']).split(';')[0] } });
    expect(result.json().accounts).toEqual([]);
  } finally {
    await backups.close();
    await restore.close();
    await other.app.close();
  }
});

it('routes opening, continuation, edit guidance and player suggestions through the selected plan', async () => {
  const { store, coordinator } = instance;
  coordinator.generateOpening(store.snapshot().revision, randomUUID(), 'main');
  const opened = await idle();
  const turn = opened.turns[0];
  expect(turn.assistant.text).toBe('The ferry arrives.');
  answer = 'The keeper waves.';
  coordinator.continueResponse(opened.revision, randomUUID(), turn.id, 'main');
  const extended = await idle();
  expect(extended.turns[0].assistant.text).toContain(answer);
  expect(extended.turns[0].variants?.[0].text).toBe('The ferry arrives.');
  expect(requests[1].body).toMatchObject({ input: expect.arrayContaining([{ role: 'assistant', content: 'The ferry arrives.' }]) });

  const note = store.authorNote('main');
  store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  answer = '{"change":true,"guide":"Use short sentences."}';
  coordinator.guidance.editTurn('main', turn.id, 'assistant', { revision: store.snapshot().revision, requestId: randomUUID(), text: 'Fog rises.' });
  const edited = await idle();
  expect(store.guidance.text('main')).toBe('Use short sentences.');
  expect(requests[2].body).toMatchObject({ input: [{ role: 'developer' }, { role: 'user', content: expect.stringContaining('Fog rises.') }] });

  answer = 'I board the ferry.';
  const suggestion = coordinator.impersonate(edited.revision, randomUUID(), 'main', randomUUID(), '');
  const suggested = await idle();
  expect(store.generation(suggestion.generationId)).toMatchObject({ status: 'succeeded' });
  expect(suggested.turns).toEqual(edited.turns);
  expect(requests).toHaveLength(4);
  for (const request of requests) {
    expect(request.url).toBe('https://api.openai.com/v1/responses');
    expect(request.authorization).toBe('Bearer access-token');
    expect(request.body).not.toHaveProperty('max_output_tokens');
  }
  validateContent(store.sqlite);
});

it('rejects changing a saved Connection to use an API key and detects incomplete stored settings', () => {
  const { store } = instance;
  const revision = store.libraryRevision();
  const { chatgptAccountId, ...api } = connection;
  expect(() => store.saveLibrary(revision, 'connections', { ...api, maxOutputTokens: 512 }, 'main', 'api-secret')).toThrow();
  expect(store.libraryRevision()).toBe(revision);
  expect(store.connection('main').chatgptAccountId).toBe(chatgptAccountId);
  expect(store.connectionApiKey('main')).toBe('');
  store.sqlite.exec("UPDATE connections SET settings = json_remove(settings, '$.maxOutputTokens') WHERE id='main'");
  expect(() => validateContent(store.sqlite)).toThrow();
});

it.each(['permission', 'limit', 'context', 'temporary'])('applies Memory retry policy to %s errors', async kind => {
  const { store, coordinator } = instance;
  const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts', { ...defaultContextPreset, batchSize: 3, minTail: 1 });
  const state = store.snapshot();
  store.saveSettings(state.revision, connection, { ...state.settings, contextPresetId, targetInputTokens: 110 });
  seedTranscript(store, store.snapshot().revision, 'main', Array.from({ length: 5 }, (_, i) => ({
    user: 'A traveler. '.repeat(25), assistant: 'At the pier. '.repeat(20) + i, complete: true,
  })));
  const code = kind === 'permission' ? 'chatpass_v2_scope_not_authorized' : kind === 'limit' ? 'subscription_sharing_usage_limit_exceeded'
    : kind === 'context' ? 'context_length_exceeded' : 'subscription_sharing_usage_unavailable';
  const error = { code, message: 'private failure' };
  const wire = kind === 'limit' ? JSON.stringify({ error }) : 'data: ' + JSON.stringify({ type: 'error', error }) + '\n\n';
  const fetch = vi.mocked(globalThis.fetch).mockClear().mockResolvedValueOnce(new Response(new TextEncoder().encode(wire)));
  const { jobId } = coordinator.context.start('main', store.snapshot().revision, randomUUID(), 'step', undefined, { maxRetries: 1 });
  // Retry waits one second, longer than the default expect.poll deadline.
  await expect.poll(() => coordinator.hasActiveWork(), { timeout: 4000 }).toBe(false);
  const transient = kind === 'temporary';
  expect(fetch).toHaveBeenCalledTimes(transient ? 2 : 1);
  expect(store.contexts.job(jobId).status).toBe(transient ? 'succeeded' : 'failed');
  const steps = store.contexts.steps(jobId);
  expect(steps[0].request?.response).toMatchObject({ providerCode: code, httpStatus: 200 });
  expect(JSON.stringify(steps)).not.toContain('private failure');
  validateContent(store.sqlite);
});

it('records a safe renewal failure in chat without dispatching the pending turn until explicit retry', async () => {
  const { coordinator, store } = instance;
  status = 401;
  coordinator.start(store.snapshot().revision, randomUUID(), 'Wait.');
  const pending = await idle();
  const renew = mock.refresh;
  mock.refresh = async () => new Response('private failure refresh-token', { status: 503 });
  status = 200;
  coordinator.start(pending.revision, randomUUID());
  const failed = await idle();
  const diagnostic = { key: 'chatgpt.refresh_service', params: { status: 503 } };
  expect(failed.generations[0]).toMatchObject({
    status: 'failed', errorMessage: diagnostic, request: { requestError: diagnostic },
  });
  expect(JSON.stringify(failed)).not.toMatch(/private failure|refresh-token/);
  expect(failed.turns[0]).toMatchObject({ complete: false, user: { text: 'Wait.' } });
  expect(requests).toHaveLength(1);
  expect((await accounts()).accounts[0].signedIn).toBe(true);
  validateContent(store.sqlite);
  mock.refresh = renew;
  coordinator.start(failed.revision, randomUUID());
  expect((await idle()).turns[0].assistant.text).toBe(answer);
  expect(requests.map(r => r.authorization)).toEqual(['Bearer access-token', 'Bearer new-access']);
});

it('renews a rejected session on explicit retry after restart without replaying the generation', async () => {
  status = 401;
  instance.coordinator.start(instance.store.snapshot().revision, randomUUID(), 'Wait.');
  const pending = await idle();
  expect(pending.generations[0].request?.requestError?.key).toBe('chatgpt.access_rejected');
  expect(requests).toHaveLength(1);
  expect(mock.exchanges).toHaveLength(1);
  await instance.app.close();
  instance = await createApp({ database });
  status = 200;
  expect((await accounts()).accounts[0].signedIn).toBe(true);
  instance.coordinator.start(pending.revision, randomUUID());
  expect((await idle()).turns[0].assistant.text).toBe(answer);
  expect(requests.map(r => r.authorization)).toEqual(['Bearer access-token', 'Bearer new-access']);
  expect(mock.exchanges).toHaveLength(2);
});

it('respects saved catalog restrictions across restart without changing the historical request', async () => {
  const { store } = instance;
  const reasoningReport = { accountId: connection.chatgptAccountId!, model: connection.model, efforts: ['high' as const] };
  store.saveLibrary(store.libraryRevision(), 'connections', { ...connection, reasoningReport }, 'main');
  const before = store.snapshot();
  store.saveSettings(before.revision, connection, before.settings);
  validateContent(store.sqlite);
  await instance.app.close();
  instance = await createApp({ database });
  instance.coordinator.start(instance.store.snapshot().revision, randomUUID(), 'Wait.');
  const failed = await idle();
  expect(requests).toHaveLength(0);
  expect(failed.generations[0].status).toBe('failed');
  expect(failed.generations[0].request?.body.reasoning_effort).toBe('medium');
  instance.store.saveLibrary(instance.store.libraryRevision(), 'connections',
    { ...connection, reasoningReport, customParameters: { reasoning_effort: 'high' } }, 'main');
  instance.coordinator.start(instance.store.snapshot().revision, randomUUID());
  expect((await idle()).turns[0].assistant.text).toBe(answer);
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toMatchObject({ reasoning: { effort: 'high' } });
  validateContent(instance.store.sqlite);
});
