import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/server/app.js';
import { countText } from '../src/core/tokens.js';
import type { ChatSnapshot, RequestPreview } from '../src/shared/contracts.js';
import type { ContextJob } from '../src/shared/context.js';
import { compactPrompt } from './support/compact-prompt.js';
import { defaultChatBehavior } from '../src/shared/chat-behavior.js';
import { startMockProvider, syntheticReasoningStart, syntheticReasoningTail } from './support/mock-provider.js';

let directory: string;
let mock: Awaited<ReturnType<typeof startMockProvider>>;
let instance: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
const password = 'synthetic-owner-password';
const connection = { name: 'Synthetic model', model: 'mock-roleplay', contextWindow: 32_000, maxOutputTokens: 1000, customParameters: { temperature: 0.8, min_p: 0.05, chat_template_kwargs: { enable_thinking: false } } };

async function command(url: string, payload: unknown, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST') {
  return instance.app.inject({ method, url, headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, payload: JSON.stringify(payload) });
}
async function state() {
  const response = await instance.app.inject({ method: 'GET', url: '/api/chat', headers: { host: 'localhost', cookie } });
  expect(response.statusCode).toBe(200);
  return response.json<ChatSnapshot>();
}
async function waitForIdle() {
  await expect.poll(async () => (await state()).generations.some((generation) => generation.status === 'running'), { timeout: 5000 }).toBe(false);
  return state();
}

it('allows editor styles with a fresh per-document nonce while keeping scripts restricted', async () => {
  const staticDirectory = join(directory, 'client'); mkdirSync(staticDirectory);
  writeFileSync(join(staticDirectory, 'index.html'), '<!doctype html><html><head><title>ORE</title></head><body></body></html>');
  writeFileSync(join(staticDirectory, 'app.css'), 'body { color: white; }');
  const staticApp = await createApp({ database: join(directory, 'static.sqlite'), staticDirectory });
  try {
    const first = await staticApp.app.inject({ method: 'GET', url: '/' });
    expect(first.statusCode).toBe(200);
    const nonce = first.body.match(/name="csp-nonce" content="([^"]+)"/)![1];
    expect(first.headers['content-security-policy']).toContain(`style-src 'self' 'nonce-${nonce}'`);
    expect(first.headers['content-security-policy']).toContain("script-src 'self';");
    expect(first.headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(first.headers['cache-control']).toBe('no-store');
    const next = await staticApp.app.inject({ method: 'GET', url: '/index.html' });
    expect(next.body).not.toContain(nonce);
    const fallback = await staticApp.app.inject({ method: 'GET', url: '/memory' });
    expect(fallback.body).toContain('name="csp-nonce"');
    const css = await staticApp.app.inject({ method: 'GET', url: '/app.css' });
    expect(css.body).toContain('color: white');
    expect(css.headers['content-security-policy']).toContain("style-src 'self';");
  } finally { await staticApp.app.close(); }
});
async function submit(text = 'I open the tower door.', requestId = randomUUID()) {
  return command('/api/turns', { revision: (await state()).revision, requestId, text });
}

beforeEach(async () => {
  cookie = '';
  directory = mkdtempSync(join(tmpdir(), 'roleplay-test-'));
  mock = await startMockProvider();
  instance = await createStoryApp({ database: join(directory, 'chat.sqlite') });
  const setup = await command('/api/setup', { password });
  expect(setup.statusCode).toBe(200);
  cookie = setup.headers['set-cookie']!.toString().split(';')[0];
  const snapshot = await state();
  const save = await command('/api/settings', { revision: snapshot.revision, connection: { ...connection, endpoint: mock.url }, settings: snapshot.settings, apiKey: 'synthetic-api-secret' }, 'PUT');
  expect(save.statusCode).toBe(200);
});
afterEach(async () => {
  await instance.app.close();
  await mock.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('persistent chat and generation', () => {
  it('exposes live reasoning on reconnect without saving it as reply text or future context', async () => {
    mock.setMode('reasoning');
    const sent = await submit();
    expect(sent.statusCode).toBe(202);
    await expect.poll(async () => (await state()).generations[0].reasoningText).toBe(syntheticReasoningStart.slice(-2000));
    const current = await state();
    expect(current.generations[0].partialText).toBe('');
    expect(current.turns[0].complete).toBe(false);
    expect(instance.store.generation(current.generations[0].id)?.reasoningText).toBe(syntheticReasoningStart);
    mock.finishAll();
    await expect.poll(async () => (await state()).generations[0].reasoningText).toBe((syntheticReasoningStart + syntheticReasoningTail).slice(-2000));
    mock.finishAll();
    await expect.poll(async () => (await state()).generations[0].partialText).toBe('The lantern ');
    mock.finishAll();
    const saved = await waitForIdle();
    expect(saved.turns[0].assistant.text).toBe('The lantern flickers. 🕯');
    const reasoningUrl = `/api/chats/main/generations/${saved.generations[0].id}/reasoning`;
    const reasoning = await instance.app.inject({ method: 'GET', url: reasoningUrl, headers: { host: 'localhost', cookie } });
    expect(reasoning.json()).toEqual({ text: syntheticReasoningStart + syntheticReasoningTail });
    expect(saved.generations[0].reasoningText).toBe((syntheticReasoningStart + syntheticReasoningTail).slice(-2000));
    const preview = await command('/api/preview', { revision: saved.revision, text: 'I return.' });
    expect(preview.statusCode).toBe(200);
    expect(JSON.stringify(preview.json())).not.toContain('Reasoning line');
    mock.setMode('normal');
    await submit('I return.');
    await waitForIdle();
    expect(JSON.stringify(mock.requests[1].body)).not.toContain('Reasoning line');
    expect(mock.requests[1].body.messages).toEqual(preview.json<RequestPreview>().body.messages);
    const wrongChat = await instance.app.inject({ method: 'GET', url: reasoningUrl.replace('/main/', '/other-chat/'), headers: { host: 'localhost', cookie } });
    expect(wrongChat.statusCode).toBe(404);
    const unauthenticated = await instance.app.inject({ method: 'GET', url: reasoningUrl, headers: { host: 'localhost' } });
    expect(unauthenticated.statusCode).toBe(401);
    expect(JSON.stringify(await state())).not.toContain('synthetic-api-secret');
  });

  it('retains cancelled reasoning per attempt, rejects late chunks and starts retry with no previous reasoning', async () => {
    mock.setMode('reasoning');
    await submit();
    await expect.poll(async () => (await state()).generations[0].reasoningText).toBe(syntheticReasoningStart.slice(-2000));
    const id = (await state()).generations[0].id;
    expect((await command(`/api/generations/${id}/cancel`, {})).statusCode).toBe(200);
    mock.finishAll();
    const cancelled = await waitForIdle();
    expect(cancelled.generations[0]).toMatchObject({ status: 'cancelled', partialText: '' });
    expect(instance.store.generation(id)?.reasoningText).toBe(syntheticReasoningStart);
    mock.setMode('hold-first-token');
    expect((await command('/api/retry', { revision: cancelled.revision, requestId: randomUUID() })).statusCode).toBe(202);
    await expect.poll(() => mock.requests.length).toBe(2);
    const retried = await state();
    expect(retried.generations[0]).toMatchObject({ status: 'running', partialText: '', reasoningText: '' });
    expect(retried.turns).toHaveLength(1);
    expect((await command(`/api/generations/${retried.generations[0].id}/cancel`, {})).statusCode).toBe(200);
  });

  it('keeps reasoning-only failures pending and preserves reasoning after server restart without replaying the request', async () => {
    mock.setMode('reasoning-only');
    await submit();
    await expect.poll(async () => (await state()).generations[0].reasoningText).toBe(syntheticReasoningStart.slice(-2000));
    mock.finishAll();
    await expect.poll(async () => (await state()).generations[0].reasoningText).toContain('The newest thought');
    mock.finishAll(); mock.finishAll();
    const failed = await waitForIdle();
    expect(failed.generations[0]).toMatchObject({ status: 'failed', partialText: '', errorMessage: { key: 'provider.reasoning_only' } });
    expect(instance.store.generation(failed.generations[0].id)?.reasoningText).toBe(syntheticReasoningStart + syntheticReasoningTail);
    expect(failed.turns[0].complete).toBe(false);
    mock.setMode('reasoning');
    await command('/api/retry', { revision: failed.revision, requestId: randomUUID() });
    await expect.poll(async () => (await state()).generations[0].reasoningText).toBe(syntheticReasoningStart.slice(-2000));
    await instance.app.close();
    instance = await createApp({ database: join(directory, 'chat.sqlite') });
    const reopened = await state();
    expect(reopened.generations[0]).toMatchObject({ status: 'interrupted', partialText: '' });
    expect(instance.store.generation(reopened.generations[0].id)?.reasoningText).toBe(syntheticReasoningStart);
    expect(reopened.turns[0].complete).toBe(false);
    expect(mock.requests).toHaveLength(2);
  });

  it('previews and sends the same bounded recent history without creating summary jobs', async () => {
    instance.store.saveLibrary(instance.store.libraries().revision, 'prompts', { ...compactPrompt, blocks: compactPrompt.blocks.filter(block => block.id !== 'summary') }, 'default');
    seedTranscript(instance.store, (await state()).revision, 'main', Array.from({ length: 12 }, (_, i) => ({ user: `Input ${i}. ` + 'A brass key. '.repeat(20), assistant: `Response ${i}. ` + 'The cellar is locked. '.repeat(20), complete: true })));
    const preset = instance.store.libraries().contexts[0];
    instance.store.updateChat((await state()).revision, 'main', { title: 'Recent mode', targetInputTokens: 300, connectionId: 'main', promptId: 'default', characterId: null, personaId: null, contextPresetId: preset.id });
    const current = await state(), text = 'I return the key.';
    const response = await command('/api/preview', { revision: current.revision, text, inspection: true });
    expect(response.statusCode).toBe(200);
    const preview = response.json<RequestPreview>();
    expect(preview.budget.inputTokens).toBeLessThanOrEqual(300);
    expect(preview.history?.verbatimTurnIds.length).toBeLessThan(current.turns.length);
    const prepare = await command('/api/chats/main/context/prepare', { revision: current.revision, requestId: randomUUID(), mode: 'prepare' });
    expect(prepare.statusCode).toBe(422); expect(prepare.json().code).toBe('summaries_disabled');
    expect((await state()).revision).toBe(current.revision);
    expect((await submit(text)).statusCode).toBe(202);
    const saved = await waitForIdle();
    expect(saved.generations[0].status).toBe('succeeded');
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].body).toEqual(preview.body);
    expect(saved.generations[0].request?.body).toEqual(preview.body);
    expect(saved.context.jobs).toEqual([]);
  });

  it('saves an empty preset with advisory warnings and fails sending before a provider request', async () => {
    const result = await command('/api/library/default', { revision: instance.store.libraries().revision, kind: 'prompts', data: { name: 'Empty', blocks: [] } }, 'PUT');
    expect(result.statusCode).toBe(200);
    const preview = await command('/api/preview', { revision: (await state()).revision, inspection: true, text: 'Unsent input' });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().body.messages).toEqual([]);
    expect(preview.json().warnings).toHaveLength(4);
    await submit(); const saved = await waitForIdle();
    expect(saved.generations[0].status).toBe('failed');
    expect(saved.generations[0].error).toContain('prompt is empty');
    expect(mock.requests).toEqual([]);
  });

  it('prepares locally without a summary Connection, validates commands and retries without another job', async () => {
    const snapshot = await state(), preset = instance.store.libraries().contexts[0];
    instance.store.updateChat(snapshot.revision, 'main', { title: snapshot.settings.title, targetInputTokens: 10_000, connectionId: 'main', promptId: 'default', characterId: null, personaId: null, contextPresetId: preset.id });
    const current = await state(), requestId = randomUUID();
    const result = await command('/api/chats/main/context/prepare', { revision: current.revision, requestId, mode: 'prepare' });
    expect(result.statusCode).toBe(202);
    const job = instance.store.contexts.job(result.json().jobId);
    expect(job).toMatchObject({ status: 'succeeded', mode: 'prepare', generatedCount: 0, stepCount: 0, outcome: { verbatimTurns: 0 } });
    expect(job.refresh).toBeUndefined();
    const after = await state();
    expect((await command('/api/chats/main/context/prepare', { revision: current.revision, requestId, mode: 'prepare' })).json()).toEqual(result.json());
    expect(await state()).toEqual(after);
    expect((await command('/api/chats/main/context/prepare', { revision: current.revision, requestId: randomUUID(), mode: 'prepare' })).statusCode).toBe(409);
    expect((await command('/api/chats/main/context/prepare', { revision: after.revision, requestId: 'invalid', mode: 'prepare' })).statusCode).toBe(400);
    const unauthorized = await instance.app.inject({ method: 'POST', url: '/api/chats/main/context/prepare', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { revision: 0, requestId: randomUUID(), mode: 'prepare' } });
    expect(unauthorized.statusCode).toBe(401); expect(mock.requests).toHaveLength(0);
  });

  it('replays saved Refresh receipts while rejecting new reselection commands', async () => {
    const snapshot = await state();
    const preset = instance.store.libraries().contexts[0];
    instance.store.updateChat(snapshot.revision, 'main', { title: snapshot.settings.title, targetInputTokens: 10_000, connectionId: 'main', promptId: 'default', characterId: null, personaId: null, contextPresetId: preset.id });
    const current = await state(), requestId = randomUUID();
    const selection = { selected: [], archivedTurnIds: [] };
    const report = { before: selection, after: selection, inputBefore: 3, inputAfter: 3, verbatimBefore: 0, verbatimAfter: 0, changed: false, protectedSummaries: 0, limited: false };
    const createdAt = new Date().toISOString();
    const legacy: ContextJob = {
      id: randomUUID(), chatId: 'main', mode: 'refresh', status: 'succeeded', generationId: null, sourceRevision: current.revision,
      config: preset, stepCount: 0, error: null, createdAt, updatedAt: createdAt, historyTurnIds: [], refresh: report,
    };
    instance.store.sqlite.prepare('INSERT INTO context_jobs (id, chat_id, request_id, command, data) VALUES (?, ?, ?, ?, ?)')
      .run(legacy.id, 'main', requestId, JSON.stringify({ mode: 'refresh', generationId: null }), JSON.stringify(legacy));
    const before = await state();
    const result = await command('/api/chats/main/context/refresh', { revision: current.revision, requestId });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ jobId: legacy.id, report });
    expect(instance.store.contexts.details(legacy.id)).toEqual({ job: legacy, steps: [] });
    expect((await command('/api/chats/main/context/refresh', { revision: current.revision, requestId: randomUUID() })).statusCode).toBe(410);
    expect((await command('/api/chats/main/context/refresh', { revision: (await state()).revision, requestId: 'invalid' })).statusCode).toBe(400);
    const unauthorized = await instance.app.inject({ method: 'POST', url: '/api/chats/main/context/refresh', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { revision: 0, requestId: randomUUID() } });
    expect(unauthorized.statusCode).toBe(401); expect(mock.requests).toHaveLength(0);
    expect(await state()).toEqual(before);
  });

  it('checks and tests unsaved Connection settings without changing chat history or calibrating the counter', async () => {
    const before = await state();
    const customParameters = { reasoning_effort: 'max', top_k: 42, chat_template_kwargs: { enable_thinking: true } };
    const input = { connection: { ...before.connection, requestUsage: false, maxOutputTokens: 4096, customParameters }, connectionId: before.settings.connectionId };
    expect(mock.requests).toHaveLength(0);
    const check = await command('/api/connections/diagnose', { ...input, action: 'check' });
    expect(check.statusCode).toBe(200);
    expect(check.json().message).toBe('The endpoint accepted the connection check');
    expect(check.json().localized).toMatchObject({ key: 'libraries.connection_check_completed' });
    expect(mock.modelRequests.at(-1)?.authorization).toBe('Bearer synthetic-api-secret');
    const test = await command('/api/connections/diagnose', { ...input, action: 'test' });
    expect(test.statusCode).toBe(200);
    const result = test.json();
    expect(result.localized).toMatchObject({ key: 'libraries.connection_test_completed' });
    expect(result.request.body).toEqual(mock.requests[0].body);
    expect(result.request.body.messages).toEqual([{ role: 'user', content: 'Hi' }]);
    expect(result.request.body.max_tokens).toBe(4096);
    expect(mock.requests[0].body.stream_options).toEqual({ include_usage: true });
    expect(result.request.body).toMatchObject(customParameters);
    const forbidden = await command('/api/connections/diagnose', { ...input, action: 'test', connection: {
      ...input.connection, requestUsage: false, customParameters: { stream_options: { include_usage: true } },
    } });
    expect(forbidden.statusCode).toBe(400);
    expect(forbidden.json().issues).toEqual([expect.objectContaining({ path: 'connection.customParameters.stream_options',
      localized: expect.objectContaining({ key: 'connection_parameters.reserved' }),
    })]);
    expect(mock.requests).toHaveLength(1);
    expect(result.request.budget.reservedOutputTokens).toBe(4096);
    expect(result.usage).toEqual({ inputTokens: 321, outputTokens: 17, totalTokens: 338 });
    expect(result.request.budget.inputTokens).not.toBe(result.usage.inputTokens);
    expect(JSON.stringify(result)).not.toContain('synthetic-api-secret');
    expect(await state()).toEqual(before);
    mock.setMode('no-usage');
    const noUsage = await command('/api/connections/diagnose', { ...input, action: 'test', connection: { ...before.connection, model: 'gpt-4o', maxOutputTokens: 12 }, apiKey: 'entered-test-key' });
    expect(noUsage.json().usage).toBeNull();
    expect(noUsage.json().request.budget.counting.tokenizer).toBe('o200k_base');
    expect(mock.requests[1].body.max_tokens).toBe(12);
    expect(mock.requests[1].authorization).toBe('Bearer entered-test-key');
    expect(await state()).toEqual(before);
    const changedEndpoint = await command('/api/connections/diagnose', { ...input, action: 'test', connection: { ...before.connection, endpoint: 'http://localhost:9/v1' } });
    expect(changedEndpoint.statusCode).toBe(422);
    expect(changedEndpoint.json().code).toBe('saved_key_endpoint_changed');
    mock.setModelMode('error');
    const failedCheck = await command('/api/connections/diagnose', { ...input, action: 'check' });
    expect(failedCheck.statusCode).toBe(502);
    expect(failedCheck.body).not.toContain('upstream-secret');
    const keylessId = instance.store.saveLibrary(instance.store.libraries().revision, 'connections', { ...before.connection!, endpoint: 'http://localhost:9/v1' });
    mock.setModelMode('normal');
    expect((await command('/api/connections/diagnose', { connection: before.connection, connectionId: keylessId, action: 'check' })).statusCode).toBe(200);
    expect(mock.modelRequests.at(-1)?.authorization).toBeUndefined();
  });

  it.each(['empty', 'whitespace', 'broken'] as const)('reports a %s test response without leaving saved work and allows an explicit retry', async mode => {
    const before = await state();
    const libraryBefore = instance.store.libraries();
    const input = { action: 'test', connection: before.connection, connectionId: before.settings.connectionId };
    mock.setMode(mode);
    const failed = await command('/api/connections/diagnose', input);
    expect(failed.statusCode).toBe(502);
    expect(failed.json().code).toBe(mode === 'broken' ? 'incomplete_stream' : 'empty_response');
    expect(failed.json().localized).toMatchObject({
      key: mode === 'broken' ? 'provider.missing_done' : 'errors.connection_test_empty_response',
      fallback: failed.json().message,
    });
    expect(failed.json().localized).not.toHaveProperty('params');
    if (mode === 'broken') expect(failed.json().message).toContain('[DONE]');
    else {
      expect(failed.json().message).toContain('Send test message');
      expect(failed.json().message).toContain('Nothing was saved');
    }
    expect(failed.json().message).not.toMatch(/\bturn\b|pending|delete/i);
    expect(await state()).toEqual(before);
    expect(instance.store.libraries()).toEqual(libraryBefore);

    mock.setMode('normal');
    const retry = await command('/api/connections/diagnose', input);
    expect(retry.statusCode).toBe(200);
    expect(retry.json().response).toBe('The lantern flickers. 🕯');
    expect(mock.requests).toHaveLength(2);
    expect(await state()).toEqual(before);
    expect(instance.store.libraries()).toEqual(libraryBefore);
  });

  it('localizes the safe request error when a Connection test encounters a redirect', async () => {
    const before = await state();
    mock.setMode(302);
    const response = await command('/api/connections/diagnose', { action: 'test', connection: before.connection });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      code: 'request_failed',
      message: 'The connection to the provider failed.',
      localized: { key: 'diagnostics.provider_transport_error', fallback: 'The connection to the provider failed.' },
    });
    expect(mock.requests).toHaveLength(1);
    expect(await state()).toEqual(before);
  });

  it('uses server counting for over-budget inspection and keeps saved estimates unchanged after a model switch', async () => {
    await submit();
    const before = await waitForIdle();
    const savedRequest = before.generations[0].request;
    const save = await command('/api/settings', { revision: before.revision, connection: { ...before.connection, model: 'gpt-4o' }, settings: { ...before.settings, targetInputTokens: 1 } }, 'PUT');
    expect(save.statusCode).toBe(200);
    const after = await state();
    const preview = await command('/api/preview', { revision: after.revision, inspection: true, text: 'Another turn.' });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().budget.counting.tokenizer).toBe('o200k_base');
    expect(preview.json().budget.inputTokens).toBeGreaterThan(1);
    expect((await command('/api/preview', { revision: after.revision })).statusCode).toBe(422);
    expect((await state()).generations[0].request).toEqual(savedRequest);
    expect((await state()).generations[0].usage).toEqual(before.generations[0].usage);
  });

  it('persists provider cache reads from the final empty-choice chunk across reload and later edits', async () => {
    mock.setUsageDetails({ prompt_tokens_details: { cached_tokens: 128, cache_write_tokens: 64 } });
    await submit();
    const saved = await waitForIdle();
    expect(saved.generations[0].usage).toEqual({ inputTokens: 321, outputTokens: 17, totalTokens: 338, cachedInputTokens: 128, cacheWriteTokens: 64 });
    expect(mock.requests[0].body.stream_options).toEqual({ include_usage: true });
    await command(`/api/turns/${saved.turns[0].id}/user`, { revision: saved.revision, text: 'A later edit.' }, 'PATCH');
    expect((await state()).generations[0].usage).toEqual(saved.generations[0].usage);
    await instance.app.close();
    instance = await createApp({ database: join(directory, 'chat.sqlite') });
    expect((await state()).generations[0].usage).toEqual(saved.generations[0].usage);
  });

  it.each([
    { details: { prompt_cache_hit_tokens: 192 }, cached: 192 },
    { details: { prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 128 }, cached: 0 },
    { details: { prompt_tokens_details: { cached_tokens: 322 } }, cached: undefined },
    { details: { prompt_tokens_details: { cached_tokens: '128' }, prompt_cache_hit_tokens: -1 }, cached: undefined },
    { details: { prompt_tokens_details: { cache_write_tokens: 128 } }, cached: undefined, writes: 128 },
    { details: { prompt_tokens_details: { cached_tokens: 200, cache_write_tokens: 122 } }, cached: 200 },
    { details: { prompt_tokens_details: null }, cached: undefined },
  ])('normalizes optional cache reads from $details', async ({ details, cached, writes }) => {
    mock.setUsageDetails(details);
    await submit();
    const saved = await waitForIdle();
    expect(saved.generations[0].status).toBe('succeeded');
    expect(saved.generations[0].usage).toEqual({
      inputTokens: 321, outputTokens: 17, totalTokens: 338,
      ...(cached === undefined ? {} : { cachedInputTokens: cached }),
      ...(writes === undefined ? {} : { cacheWriteTokens: writes }),
    });
  });

  it.each(['no-usage', 'bad-usage'] as const)('accepts a valid response with %s without inventing token counts', async mode => {
    mock.setMode(mode); await submit();
    const saved = await waitForIdle();
    expect(saved.generations[0].status).toBe('succeeded');
    expect(saved.generations[0].usage).toBeNull();
  });

  it('rejects a second server before it can invalidate the first server operation', async () => {
    mock.setMode('hold'); await submit();
    await expect.poll(() => mock.requests.length).toBe(1);
    await expect(createApp({ database: join(directory, 'chat.sqlite') })).rejects.toThrow('already using this database');
    expect((await state()).generations[0].status).toBe('running');
    mock.finishAll(); expect((await waitForIdle()).turns[0].complete).toBe(true);
  });
  it('persists the response and exact request while excluding credentials from public state', async () => {
    const before = await state();
    const preview = await command('/api/preview', { revision: before.revision, text: 'I open the tower door.' });
    expect((await submit()).statusCode).toBe(202);
    const snapshot = await waitForIdle();
    expect(snapshot.turns[0].complete).toBe(true);
    expect(snapshot.turns[0].assistant.text).toBe('The lantern flickers. 🕯');
    expect(snapshot.generations[0].request!.body).toEqual(mock.requests[0].body);
    expect(preview.json().body).toEqual(mock.requests[0].body);
    expect(mock.requests[0].body).toMatchObject(connection.customParameters);
    expect(mock.requests[0].authorization).toBe('Bearer synthetic-api-secret');
    expect(JSON.stringify(snapshot)).not.toContain('synthetic-api-secret');
    const ids = snapshot.turns[0];
    await instance.app.close();
    instance = await createApp({ database: join(directory, 'chat.sqlite') });
    const reloaded = await state();
    expect(reloaded.turns[0]).toEqual(ids);
    expect(reloaded.generations[0].request).toEqual(snapshot.generations[0].request);
    expect(mock.requests).toHaveLength(1);
  });

  it('allows only one simultaneous submission and makes a repeated request id safe', async () => {
    mock.setMode('hold');
    const snapshot = await state();
    const requestId = randomUUID();
    const payload = { revision: snapshot.revision, requestId, text: 'First input' };
    const [first, second] = await Promise.all([command('/api/turns', payload), command('/api/turns', { ...payload, requestId: randomUUID(), text: 'Competing input' })]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([202, 409]);
    expect((await state()).turns).toHaveLength(1);
    const duplicate = await command('/api/turns', payload);
    expect(duplicate.statusCode).toBe(202);
    expect(duplicate.json()).toEqual(first.json());
    expect((await command('/api/turns', { ...payload, text: 'Different input' })).statusCode).toBe(409);
    await expect.poll(() => mock.requests.length).toBe(1);
    expect((await submit('Another input')).statusCode).toBe(409);
    mock.finishAll(); await waitForIdle();
  });

  it('keeps blank edits complete with stable identities and separate part revisions', async () => {
    await submit(); let snapshot = await waitForIdle();
    const original = snapshot.turns[0];
    for (const part of ['user', 'assistant'] as const) {
      const result = await command(`/api/turns/${original.id}/${part}`, { revision: snapshot.revision, text: '' }, 'PATCH');
      expect(result.statusCode).toBe(200); snapshot = result.json();
    }
    expect(snapshot.turns).toHaveLength(1);
    expect(snapshot.turns[0]).toMatchObject({ id: original.id, complete: true, user: { id: original.user.id, revision: 1, text: '' }, assistant: { id: original.assistant.id, revision: 2, text: '' } });
    await submit('Continue'); snapshot = await waitForIdle();
    expect(snapshot.turns).toHaveLength(2);
    const request = snapshot.generations[0].request!;
    expect(request.body.messages.filter((message) => message.role !== 'system')).toEqual([{ role: 'user', content: 'Continue' }]);
    expect(request.coverage).toHaveLength(2);
  });

  it('trims boundary newlines from submissions, previews, completed responses and both edited parts', async () => {
    mock.setMode('padded');
    const text = '\r\n \n  I enter.\n\nI look around.\r\n\r\n ';
    const preview = await command('/api/preview', { revision: (await state()).revision, text });
    await submit(text); let snapshot = await waitForIdle();
    expect(snapshot.turns[0].user.text).toBe('  I enter.\n\nI look around.');
    expect(snapshot.turns[0].assistant.text).toBe('The lantern\n\nflickers. 🕯');
    expect(snapshot.generations[0].partialText).toBe(snapshot.turns[0].assistant.text);
    expect(preview.json().body).toEqual(mock.requests[0].body);
    for (const part of ['user', 'assistant']) {
      const result = await command(`/api/turns/${snapshot.turns[0].id}/${part}`, { revision: snapshot.revision, text: '\n\n  Edited\n\nparagraph\n \n' }, 'PATCH');
      expect(result.statusCode).toBe(200); snapshot = result.json();
    }
    expect(snapshot.turns[0].user.text).toBe('  Edited\n\nparagraph');
    expect(snapshot.turns[0].assistant.text).toBe('  Edited\n\nparagraph');
    expect((await submit('\n \n')).statusCode).toBe(400);
    expect((await state()).turns).toHaveLength(1);
  });

  it('discovers models with saved or entered keys without exposing keys or upstream errors', async () => {
    const before = await state();
    const saved = await command('/api/models', { endpoint: mock.url, connectionId: 'main' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ models: [{ id: 'another-model', contextWindow: 16_384 }, { id: 'synthetic-roleplay' }] });
    expect(mock.modelRequests.at(-1)?.authorization).toBe('Bearer synthetic-api-secret');
    await command('/api/models', { endpoint: mock.url, connectionId: 'main', apiKey: 'new-key' });
    expect(mock.modelRequests.at(-1)?.authorization).toBe('Bearer new-key');
    await command('/api/models', { endpoint: mock.url, connectionId: 'main', apiKey: '' });
    expect(mock.modelRequests.at(-1)?.authorization).toBeUndefined();
    const lastRequestCount = mock.modelRequests.length;
    const changedEndpoint = await command('/api/models', { endpoint: mock.url + '/changed', connectionId: 'main' });
    expect(changedEndpoint.statusCode).toBe(422);
    expect(changedEndpoint.json().code).toBe('saved_key_endpoint_changed');
    expect(mock.modelRequests).toHaveLength(lastRequestCount);
    for (const mode of ['invalid', 'redirect'] as const) {
      mock.setModelMode(mode);
      const response = await command('/api/models', { endpoint: mock.url, connectionId: 'main' });
      expect(response.statusCode).toBe(502);
      expect(response.body).not.toContain('upstream-secret');
      expect(response.body).not.toContain('synthetic-api-secret');
      expect(response.json().localized.key).toBe(mode === 'invalid' ? 'provider.models_invalid' : 'provider.models_connection');
      if (mode === 'invalid') expect(response.json().message).toContain('model identifier manually');
    }
    expect((await command('/api/models', { endpoint: mock.url + '?key=secret' })).statusCode).toBe(400);
    expect((await instance.app.inject({ method: 'POST', url: '/api/models', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { endpoint: mock.url } })).statusCode).toBe(401);
    expect(await state()).toEqual(before);
  });

  it.each(['library', 'settings'] as const)('binds saved credentials to their API base URL on %s edits', async route => {
    const before = await state();
    const save = async (endpoint: string, apiKey?: string) => route === 'library'
      ? command('/api/library/main', { kind: 'connections', revision: instance.store.libraryRevision(),
        data: { ...connection, endpoint }, apiKey }, 'PUT')
      : command('/api/settings', { revision: (await state()).revision, settings: before.settings,
        connection: { ...connection, endpoint }, apiKey }, 'PUT');
    const other = await startMockProvider();
    try {
      const revision = instance.store.libraryRevision();
      for (const endpoint of [mock.url + '/other', other.url]) {
        const refused = await save(endpoint);
        expect(refused.statusCode).toBe(422);
        expect(refused.json().code).toBe('saved_key_endpoint_changed');
      }
      expect(instance.store.libraryRevision()).toBe(revision);
      expect(await state()).toEqual(before);
      expect((await save(mock.url + '/')).statusCode).toBe(200);
      const models = (endpoint: string) => command('/api/models', { endpoint, connectionId: 'main' });
      expect((await models(mock.url)).statusCode).toBe(200);
      expect(mock.modelRequests.at(-1)?.authorization).toBe('Bearer synthetic-api-secret');

      expect((await save(other.url, 'synthetic-replacement')).statusCode).toBe(200);
      expect((await models(mock.url)).statusCode).toBe(422);
      // A completion prepared before the edit cannot acquire the replacement credential.
      expect(() => instance.store.keyForProviderRequest('main', mock.url + '/chat/completions', 'chat/completions'))
        .toThrow(expect.objectContaining({ code: 'saved_key_endpoint_changed' }));
      expect((await submit()).statusCode).toBe(202);
      await waitForIdle();
      expect(other.requests.map(request => request.authorization)).toEqual(['Bearer synthetic-replacement']);
      expect(mock.requests).toHaveLength(0);
      expect((await models(other.url)).statusCode).toBe(200);
      expect(other.modelRequests.at(-1)?.authorization).toBe('Bearer synthetic-replacement');
      expect((await save(mock.url, '')).statusCode).toBe(200);
      expect((await models(mock.url)).statusCode).toBe(200);
      expect(mock.modelRequests.at(-1)?.authorization).toBeUndefined();
      expect((await save(other.url)).statusCode).toBe(200);
    } finally { await other.close(); }
  });

  it('keeps a saved window report through legacy settings edits for the same model and endpoint', async () => {
    const modelWindowReport = { endpoint: mock.url, model: connection.model, tokens: 16_384 };
    const saved = await command('/api/library/main', {
      kind: 'connections', revision: instance.store.libraryRevision(), data: { ...connection, endpoint: mock.url, modelWindowReport },
    }, 'PUT');
    expect(saved.statusCode).toBe(200);
    const current = await state();
    expect(current.connection).toMatchObject({ contextWindow: 32_000 });
    expect(current.connection).not.toHaveProperty('modelWindowReport');

    const rename = await command('/api/settings', {
      revision: current.revision, settings: current.settings, connection: { ...connection, endpoint: mock.url, name: 'Renamed' },
    }, 'PUT');
    expect(rename.statusCode).toBe(200);
    expect(instance.store.libraries().connections).toMatchObject([{ id: 'main', name: 'Renamed', modelWindowReport }]);

    const renamed = await state();
    const switchModel = await command('/api/settings', {
      revision: renamed.revision, settings: renamed.settings, connection: { ...connection, endpoint: mock.url, model: 'different-model' },
    }, 'PUT');
    expect(switchModel.statusCode).toBe(200);
    expect(instance.store.libraries().connections[0].modelWindowReport).toBeUndefined();
  });

  it.each(['models', 'check', 'test'] as const)('explains missing and rejected API keys for %s without saving editor settings', async action => {
    const before = await state();
    mock.setModelMode('error');
    mock.setMode('error');
    const input = action === 'models' ? { endpoint: mock.url } : { action, connection: before.connection };
    for (const apiKey of ['', 'entered-test-secret']) {
      const response = await command(action === 'models' ? '/api/models' : '/api/connections/diagnose', { ...input, apiKey });
      expect(response.statusCode).toBe(502);
      expect(response.json().message).toContain(apiKey ? 'rejected the API key' : 'Enter your provider’s API key');
      const purpose = action === 'test' ? 'generation' : 'models';
      const problem = apiKey ? 'key_rejected' : 'key_required';
      expect(response.json().localized).toEqual({ key: `errors.provider_${purpose}_${problem}`, fallback: response.json().message });
      expect(response.json().message).toContain('401');
      expect(response.body).not.toContain('entered-test-secret');
      expect(response.body).not.toContain('upstream-secret');
      expect(await state()).toEqual(before);
    }
  });

  it.each([
    [403, 'list models', 'use this model', 'errors.provider_models_forbidden', 'errors.provider_generation_forbidden'],
    [404, 'enter the model identifier manually', 'request parameters', 'provider.models_missing', 'errors.provider_generation_http_failure'],
    [429, 'limits and balance', 'limits and balance', 'errors.provider_rate_limit', 'errors.provider_rate_limit'],
    [500, 'internal server error', 'internal server error', 'provider.internal_error', 'provider.internal_error'],
    [502, 'invalid response', 'invalid response', 'provider.bad_gateway', 'provider.bad_gateway'],
    [503, 'service is unavailable', 'service is unavailable', 'provider.unavailable', 'provider.unavailable'],
    [504, 'timed out', 'timed out', 'provider.gateway_timeout', 'provider.gateway_timeout'],
  ] as const)('localizes recovery guidance for provider HTTP %s without exposing the provider response', async (status, modelsGuidance, testGuidance, modelsKey, testKey) => {
    const before = await state();
    mock.setModelMode(status);
    mock.setMode(status);
    for (const [url, payload, code, guidance, key] of [
      ['/api/models', { endpoint: mock.url, connectionId: 'main' }, 'model_list_unavailable', modelsGuidance, modelsKey],
      ['/api/connections/diagnose', { action: 'test', connection: before.connection, connectionId: 'main' }, 'provider_error', testGuidance, testKey],
    ] as const) {
      const response = await command(url, payload);
      expect(response.statusCode).toBe(502);
      const error = response.json();
      expect(error.code).toBe(code);
      expect(error.message).toContain(`HTTP ${status}`);
      expect(error.message).toContain(guidance);
      const params = status === 500 || status === 503 ? { http: ` (HTTP ${status})` }
        : status === 403 || status === 429 ? undefined : { status };
      expect(error.localized).toEqual({ key, fallback: error.message, ...(params && { params }) });
      expect(response.body).not.toContain('upstream-secret');
      expect(response.body).not.toContain('synthetic-api-secret');
    }
    expect(await state()).toEqual(before);
  });

  it('distinguishes insufficient quota on the pending turn and allows an explicit retry', async () => {
    mock.setMode('http-json-error');
    expect((await submit()).statusCode).toBe(202);
    const failed = await waitForIdle();
    expect(failed.turns).toHaveLength(1);
    expect(failed.turns[0]).toMatchObject({ complete: false, assistant: { text: '' } });
    expect(failed.generations[0]).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('HTTP 429'),
      errorMessage: { key: 'provider.quota', fallback: failed.generations[0].error },
    });
    expect(JSON.stringify(failed)).not.toMatch(/upstream-secret|upstream-header-secret|synthetic-api-secret/);
    const inspection = { httpStatus: 429, failure: 'provider_error', providerCode: 'insufficient_quota' };
    expect(failed.generations[0].request?.response).toEqual(inspection);
    expect(mock.requests).toHaveLength(1);

    mock.setMode('normal');
    expect((await command('/api/retry', { revision: failed.revision, requestId: randomUUID() })).statusCode).toBe(202);
    const retried = await waitForIdle();
    expect(retried.turns).toHaveLength(1);
    expect(retried.turns[0]).toMatchObject({ id: failed.turns[0].id, complete: true });
    expect(retried.generations.find(generation => generation.id === failed.generations[0].id)).toMatchObject({
      status: 'failed', errorMessage: failed.generations[0].errorMessage, request: { response: inspection },
    });
    expect(mock.requests).toHaveLength(2);
  });

  it('reports the test deadline separately from the generation deadline', async () => {
    const before = await state();
    const timeout = AbortSignal.timeout;
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
      ms === 30_000 ? AbortSignal.abort(new DOMException('private detail', 'TimeoutError')) : timeout(ms));
    try {
      const result = await command('/api/connections/diagnose', { action: 'test', connection: before.connection });
      expect(result.json()).toMatchObject({ code: 'request_failed', localized: { key: 'provider.test_timeout', params: { seconds: 30 } } });
      expect(result.body).not.toContain('private detail');
      expect(mock.requests).toHaveLength(0);
    } finally { spy.mockRestore(); }
  });

  it('reports a recognized stream failure in a Connection test without exposing private data', async () => {
    const before = await state();
    mock.setMode('stream-error');
    const result = await command('/api/connections/diagnose', { action: 'test', connection: before.connection, connectionId: 'main' });
    expect(result.json()).toMatchObject({ localized: { key: 'provider.overloaded' } });
    expect(result.body).not.toMatch(/upstream-secret|synthetic-api-secret|The lantern/);
    expect(mock.requests).toHaveLength(1);
    expect(await state()).toEqual(before);
  });

  it('retains the partial stream response, provider error and usage across restart without dispatching', async () => {
    mock.setMode('stream-error');
    await submit();
    const failed = await waitForIdle();
    const generation = failed.generations[0];
    expect(generation).toMatchObject({
      status: 'failed', partialText: 'The lantern ', usage: { inputTokens: 321, outputTokens: 17 },
      errorMessage: { key: 'provider.overloaded' },
      request: { response: { failure: 'provider_event_error', httpStatus: 200, streamDone: false,
        providerCode: 'overloaded_error', text: 'The lantern ', usage: { totalTokens: 338 } } },
    });
    expect(failed.turns[0]).toMatchObject({ complete: false, assistant: { text: '' } });
    await instance.app.close();
    instance = await createApp({ database: join(directory, 'chat.sqlite') });
    const path = `/api/chats/main/generations/${generation.id}/response`;
    const read = (url: string, session?: string) => instance.app.inject({ url, headers: { host: 'localhost', ...(session && { cookie: session }) } });
    expect((await read(path, cookie)).json()).toEqual({ ...generation.request!.response, reasoningAvailable: true });
    expect((await read(path.replace('/main/', '/another-branch/'), cookie)).statusCode).toBe(404);
    expect((await read(path)).statusCode).toBe(401);
    const history = await read('/api/chats/main/requests?page=1', cookie);
    expect(history.json().items).toMatchObject([{ status: 'failed', requestAvailable: true }]);
    expect(history.body).not.toMatch(/overloaded_error|The lantern|upstream-secret/);
    expect(mock.requests).toHaveLength(1);
  });

  it('counts only the requested saved summary revision in its own branch', async () => {
    instance.store.saveLibrary(instance.store.libraries().revision, 'prompts', compactPrompt, 'default');
    seedTranscript(instance.store, (await state()).revision, 'main', Array.from({ length: 12 }, (_, i) => ({
      user: `Turn ${i + 1}. ` + 'The brass key was hidden in the cellar. '.repeat(20),
      assistant: 'I look under the stone. '.repeat(20),
      complete: true,
    })));
    const preset = instance.store.libraries().contexts[0];
    instance.store.updateChat((await state()).revision, 'main', {
      title: 'Summary counts', targetInputTokens: 300, connectionId: 'main', promptId: 'default',
      characterId: null, personaId: null, contextPresetId: preset.id,
    });
    const started = await command('/api/chats/main/context/prepare', {
      revision: (await state()).revision, requestId: randomUUID(), mode: 'step',
    });
    expect(started.statusCode).toBe(202);
    const { jobId } = started.json<{ jobId: string }>();
    await expect.poll(() => instance.store.contexts.job(jobId).status).toBe('succeeded');
    const prepared = await state();
    const [original] = prepared.context.summaries;
    const editedText = 'Мира нашла ключ. 🗝️ The cellar door is still locked.';
    const edited = await command(`/api/chats/main/context/summaries/${original.id}`, {
      revision: prepared.revision, summaryRevision: original.revision, text: editedText,
    }, 'PATCH');
    expect(edited.statusCode).toBe(200);
    const { revision: current } = edited.json<{ revision: number }>();
    const url = (revision: number | string, branch = 'main') =>
      `/api/chats/${branch}/context/summaries/${original.id}/versions/${revision}/token-count`;
    const read = (path: string, session?: string) =>
      instance.app.inject({ method: 'GET', url: path, headers: { host: 'localhost', ...(session ? { cookie: session } : {}) } });
    const before = await state();
    const originalCount = countText(original.text);
    const currentCount = countText(editedText);
    expect(currentCount).not.toBe(originalCount);
    const historical = await read(url(original.revision), cookie);
    expect(historical.statusCode).toBe(200);
    expect(historical.json()).toEqual({ tokens: originalCount });
    expect((await read(url(current), cookie)).json()).toEqual({ tokens: currentCount });
    expect((await read(url(current + 1), cookie)).statusCode).toBe(404);
    const other = instance.store.createChat({
      title: 'Other branch', targetInputTokens: 300, connectionId: 'main', promptId: 'default', characterId: null, personaId: null,
    });
    expect((await read(url(current, other), cookie)).statusCode).toBe(404);
    expect((await read(url('-1'), cookie)).statusCode).toBe(400);
    expect((await read(url(current))).statusCode).toBe(401);
    expect((await state()).context).toEqual(before.context);
    expect(mock.requests).toHaveLength(1);
  });

  it('retains a localized provider failure on the memory job and step without archiving sources', async () => {
    instance.store.saveLibrary(instance.store.libraries().revision, 'prompts', compactPrompt, 'default');
    seedTranscript(instance.store, (await state()).revision, 'main', Array.from({ length: 12 }, (_, i) => ({
      user: `Turn ${i + 1}. ` + 'The brass key was hidden in the cellar. '.repeat(20),
      assistant: 'I look under the stone. '.repeat(20),
      complete: true,
    })));
    const preset = instance.store.libraries().contexts[0];
    instance.store.updateChat((await state()).revision, 'main', {
      title: 'Memory localization', targetInputTokens: 300, connectionId: 'main', promptId: 'default',
      characterId: null, personaId: null, contextPresetId: preset.id,
    });
    const before = await state();
    mock.setMode(503);
    const started = await command('/api/chats/main/context/prepare', { revision: before.revision, requestId: randomUUID(), mode: 'step' });
    expect(started.statusCode).toBe(202);
    const url = `/api/context/jobs/${started.json().jobId}`;
    const details = async () => {
      const response = await instance.app.inject({ method: 'GET', url, headers: { host: 'localhost', cookie } });
      expect(response.statusCode).toBe(200);
      return response.json();
    };
    await expect.poll(async () => (await details()).job.status).toBe('failed');
    const saved = await details();
    const error = {
      status: 'failed',
      error: expect.stringContaining('HTTP 503'),
      errorMessage: { key: 'provider.unavailable', params: { http: ' (HTTP 503)' }, fallback: saved.job.error },
    };
    expect(saved.job).toMatchObject(error);
    expect(saved.steps).toMatchObject([error]);
    expect(JSON.stringify(saved)).not.toMatch(/upstream-secret|synthetic-api-secret/);

    const step = saved.steps[0];
    const recorded: RequestPreview = step.request;
    expect(recorded.response).toEqual({ httpStatus: 503, failure: 'provider_error' });
    const messageTokens = recorded.body.messages.map(message => countText(message.content));
    expect(recorded.messageTokens).toEqual(messageTokens);
    expect(mock.requests[0].body).toEqual(recorded.body);
    // Simulate older history in this temporary database; inspection must not backfill it.
    instance.store.sqlite.prepare("UPDATE context_steps SET data=json_remove(data, '$.request.messageTokens') WHERE id=?").run(step.id);
    const requestUrl = `/api/chats/main/requests/memory/${step.id}`;
    const inspected = await instance.app.inject({ method: 'GET', url: requestUrl, headers: { host: 'localhost', cookie } });
    expect(inspected.statusCode).toBe(200);
    expect(inspected.json().request).toEqual(recorded);
    expect((await details()).steps[0].request).not.toHaveProperty('messageTokens');

    const after = await state();
    expect(after.context.selected).toEqual(before.context.selected);
    expect(after.context.archivedTurnIds).toEqual(before.context.archivedTurnIds);
    expect(after.context.summaries).toEqual(before.context.summaries);
    expect(after.turns).toEqual(before.turns);
    expect(mock.requests).toHaveLength(1);
  });

  it('continues generation after an observer disconnects and reconciles both clients', async () => {
    mock.setMode('hold');
    const address = await instance.app.listen({ host: '127.0.0.1', port: 0 });
    const observer = new AbortController();
    const response = await fetch(`${address}/api/events`, { headers: { cookie }, signal: observer.signal });
    const reader = response.body!.getReader();
    await reader.read();
    await submit();
    await expect.poll(() => mock.requests.length).toBe(1);
    observer.abort();
    await reader.cancel().catch(() => {});
    expect((await state()).generations[0].status).toBe('running');
    mock.finishAll(); const saved = await waitForIdle();
    const reconnected = await fetch(`${address}/api/chat`, { headers: { cookie } }).then((result) => result.json());
    expect(reconnected.turns).toEqual(saved.turns);
    expect(saved.turns[0].complete).toBe(true);
  });

  it('cancels safely, ignores late results, blocks new turns, and retries the existing pending turn', async () => {
    mock.setMode('hold'); await submit();
    await expect.poll(async () => (await state()).generations[0].partialText).toBe('The lantern ');
    let snapshot = await state(); const turnId = snapshot.turns[0].id;
    const cancel = await command(`/api/generations/${snapshot.generations[0].id}/cancel`, {});
    expect(cancel.statusCode).toBe(200);
    mock.finishAll(); snapshot = await state();
    expect(snapshot.generations[0].status).toBe('cancelled');
    expect(snapshot.turns[0]).toMatchObject({ complete: false, assistant: { text: '' } });
    expect((await submit()).statusCode).toBe(409);
    expect((await command(`/api/turns/${turnId}/assistant`, { revision: snapshot.revision, text: '' }, 'PATCH')).statusCode).toBe(409);
    mock.setMode('normal');
    expect((await command('/api/retry', { revision: snapshot.revision, requestId: randomUUID() })).statusCode).toBe(202);
    snapshot = await waitForIdle();
    expect(snapshot.turns).toHaveLength(1);
    expect(snapshot.turns[0]).toMatchObject({ id: turnId, complete: true });
    expect(mock.requests).toHaveLength(2);
  });

  it('recovers interrupted operations without issuing another model request on restart', async () => {
    mock.setMode('hold'); await submit();
    await expect.poll(async () => (await state()).generations[0].partialText).toBe('The lantern ');
    const turnId = (await state()).turns[0].id;
    await instance.app.close();
    instance = await createApp({ database: join(directory, 'chat.sqlite') });
    let snapshot = await state();
    expect(snapshot.generations[0]).toMatchObject({ status: 'interrupted', partialText: 'The lantern ' });
    expect(snapshot.turns[0]).toMatchObject({ id: turnId, complete: false });
    expect(mock.requests).toHaveLength(1);
    mock.setMode('normal');
    await command('/api/retry', { revision: snapshot.revision, requestId: randomUUID() });
    snapshot = await waitForIdle(); expect(snapshot.turns[0].complete).toBe(true);
  });

  it.each(['broken', 'empty', 'error', 'whitespace'] as const)('leaves %s responses pending and saves only safe errors', async (mode) => {
    mock.setMode(mode); await submit(); const snapshot = await waitForIdle();
    expect(snapshot.turns[0].complete).toBe(false);
    expect(snapshot.generations[0].status).toBe('failed');
    expect(JSON.stringify(snapshot)).not.toContain('upstream-secret-do-not-save');
    expect((await submit()).statusCode).toBe(409);
  });

  it('rejects over-budget input with overshoot disabled before calling the provider and preserves the pending input', async () => {
    expect((await command('/api/application/chat-behavior', { revision: 0, settings: { ...defaultChatBehavior, allowInputOvershoot: false } }, 'PUT')).statusCode).toBe(200);
    let snapshot = await state();
    await command('/api/settings', { revision: snapshot.revision, connection: snapshot.connection, settings: { ...snapshot.settings, targetInputTokens: 1 } }, 'PUT');
    await submit(); snapshot = await waitForIdle();
    expect(snapshot.generations[0].status).toBe('failed');
    expect(snapshot.generations[0].request).toBeNull();
    expect(snapshot.turns[0].user.text).toBe('I open the tower door.');
    expect(mock.requests).toHaveLength(0);
  });

  it('rejects edits during generation and stale writes from another device', async () => {
    mock.setMode('hold'); const before = await state(); await submit();
    const current = await state(); const id = current.turns[0].id;
    expect((await command(`/api/turns/${id}/user`, { revision: current.revision, text: 'Edited' }, 'PATCH')).statusCode).toBe(409);
    expect((await command(`/api/turns/${id}`, { revision: current.revision }, 'DELETE')).statusCode).toBe(409);
    await expect.poll(() => mock.requests.length).toBe(1); mock.finishAll(); await waitForIdle();
    expect((await command('/api/settings', { revision: before.revision, connection: before.connection, settings: before.settings }, 'PUT')).statusCode).toBe(409);
  });
});

describe('owner access', () => {
  it('requires login, rejects cross-origin commands and DNS rebinding, and never returns saved API keys', async () => {
    expect((await instance.app.inject({ method: 'GET', url: '/api/chat', headers: { host: 'localhost' } })).statusCode).toBe(401);
    expect((await instance.app.inject({ method: 'POST', url: '/api/logout', headers: { host: 'localhost', origin: 'https://other.example', cookie }, payload: {} })).statusCode).toBe(403);
    expect((await instance.app.inject({ method: 'GET', url: '/api/session', headers: { host: 'attacker.example' } })).statusCode).toBe(403);
    expect(JSON.stringify(await state())).not.toContain('synthetic-api-secret');
    const login = await command('/api/login', { password });
    expect(login.statusCode).toBe(200);
    expect(login.headers['set-cookie']).toContain('HttpOnly');
    expect(login.headers['set-cookie']).toContain('SameSite=Strict');
    await command('/api/logout', {});
    expect((await instance.app.inject({ method: 'GET', url: '/api/chat', headers: { host: 'localhost', cookie } })).statusCode).toBe(401);
  });
});

it('authenticates regeneration and variant selection, deduplicates commands, and keeps exact per-variant requests', async () => {
  await submit(); await waitForIdle();
  const before = await state(), turn = before.turns[0], originalId = turn.assistant.variantId;
  const requestId = randomUUID();
  const regenerate = () => command(`/api/turns/${turn.id}/regenerate`, { revision: before.revision, requestId });
  expect((await regenerate()).statusCode).toBe(202);
  const duplicate = await regenerate(); expect(duplicate.statusCode).toBe(202);
  const after = await waitForIdle();
  expect(after.turns[0].variants).toHaveLength(2);
  expect(mock.requests).toHaveLength(2);
  expect(after.generations[0].kind).toBe('regeneration');
  expect(after.generations[0].request?.body.messages.filter(message => message.role === 'assistant')).toEqual([]);
  const chosen = await command(`/api/turns/${turn.id}/variants/${originalId}/select`, { revision: after.revision });
  expect(chosen.statusCode).toBe(200);
  expect((await state()).turns[0].assistant.variantId).toBe(originalId);
  expect((await command(`/api/turns/${turn.id}/variants/${originalId}/select`, { revision: 0 })).statusCode).toBe(409);
  expect((await command(`/api/turns/${turn.id}/variants/unknown/select`, { revision: (await state()).revision })).statusCode).toBe(404);
  expect((await command(`/api/turns/not-a-turn/regenerate`, { revision: (await state()).revision, requestId: randomUUID() })).statusCode).toBe(400);
  await submit('Later input'); await waitForIdle();
  expect((await command(`/api/turns/${turn.id}/regenerate`, { revision: (await state()).revision, requestId: randomUUID() })).statusCode).toBe(409);
  const unauthenticated = await instance.app.inject({ method: 'POST', url: `/api/turns/${turn.id}/variants/${originalId}/select`, headers: { host: 'localhost', origin: 'http://localhost' }, payload: { revision: (await state()).revision } });
  expect(unauthenticated.statusCode).toBe(401);
  expect(JSON.stringify(await state())).not.toContain('synthetic-api-secret');
});
