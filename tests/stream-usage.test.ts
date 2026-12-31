import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createApp } from '../src/server/app.js';
import { createStoryApp } from './support/story-fixture.js';

test.each(['cancel', 'shutdown', 'continue', 'impersonate'])('keeps usage received before [DONE] on %s', async action => {
  const directory = mkdtempSync(join(tmpdir(), 'ore-stream-usage-'));
  const database = join(directory, 'chat.sqlite');
  const text = 'The lantern flickers.';
  let calls = 0;
  const endpoint = createServer((request, response) => {
    request.resume();
    calls++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const usage = { prompt_tokens: 100, completion_tokens: 6, total_tokens: 106, prompt_tokens_details: { cached_tokens: 0 } };
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', delta: { content: text } }], usage }) + '\n\n');
  });
  try {
    await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
    const address = endpoint.address();
    if (!address || typeof address === 'string') throw new Error('Missing mock endpoint.');
    const { app, store, coordinator } = await createStoryApp({ database });
    try {
      store.saveSettings(0, { name: 'Synthetic', endpoint: 'http://127.0.0.1:' + address.port + '/v1',
        model: 'story', contextWindow: 32_000, maxOutputTokens: 512, customParameters: {} }, store.snapshot().settings);
      const { turnId, revision } = store.writeManual('main', { revision: store.snapshot().revision,
        requestId: randomUUID(), user: 'I look around.', assistant: 'The room is empty.' });
      const { generationId } = action === 'continue' ? coordinator.continueResponse(revision, randomUUID(), turnId, 'main')
        : action === 'impersonate' ? coordinator.impersonate(revision, randomUUID(), 'main', randomUUID(), '')
        : coordinator.start(revision, randomUUID(), 'I wait.');
      // Seeing the last delta proves that its event, including the usage, has arrived.
      await expect.poll(() => coordinator.partialText(generationId)).toBe(text);
      if (action !== 'shutdown') coordinator.cancel(generationId);
    } finally { await app.close(); }
    const reopened = await createApp({ database });
    try {
      const history = reopened.store.requestHistory('main', { page: 1, limit: 10 });
      expect(history.items).toMatchObject([{ status: action === 'shutdown' ? 'interrupted' : 'cancelled',
        usage: { inputTokens: 100, outputTokens: 6, totalTokens: 106, cachedInputTokens: 0 } }]);
      const generation = reopened.store.snapshot().generations[0];
      expect(generation.usage).toEqual(history.items[0].usage);
      expect(generation.partialText).toBe(action === 'continue' || action === 'impersonate' ? '' : text);
      expect(calls).toBe(1);
    } finally { await reopened.app.close(); }
  } finally {
    endpoint.closeAllConnections();
    await new Promise<void>(resolve => endpoint.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('flushes a usage-only report on guidance cancellation and ignores late reports', async () => {
  const usage = { inputTokens: 49, outputTokens: 3, totalTokens: 52 };
  const { app, store, coordinator } = await createStoryApp({ database: ':memory:', provider: {
    async stream(_request, _key, signal, onText, _reasoning, _activity, onUsage) {
      onText('{"change":false}');
      onUsage?.(usage);
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      onUsage?.({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
      return { finishReason: 'stop' };
    },
  } });
  try {
    store.saveSettings(0, { name: 'Synthetic', endpoint: 'http://localhost/v1',
      model: 'story', contextWindow: 32_000, maxOutputTokens: 512, customParameters: {} }, store.snapshot().settings);
    const { turnId } = store.writeManual('main', { revision: store.snapshot().revision, requestId: randomUUID(), assistant: 'Rain falls.' });
    const note = store.authorNote('main');
    store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
    const requestId = randomUUID();
    coordinator.guidance.editTurn('main', turnId, 'assistant', { revision: store.snapshot().revision, requestId, text: 'It rains.' });
    coordinator.guidance.cancel('main', requestId);
    await expect.poll(() => coordinator.hasActiveWork()).toBe(false);
    expect(store.requestHistory('main', { page: 1, limit: 10 }).items).toMatchObject([{ status: 'cancelled', usage }]);
    expect(store.readTurns('main')[0].assistant.text).toBe('It rains.');
  } finally { await app.close(); }
});
