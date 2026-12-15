import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatCompletionRequest } from '../src/core/chat-completion.js';
import { ChatGPTProvider, discoverChatGPTModels } from '../src/provider/chatgpt.js';
import { type RequestPreview } from '../src/shared/contracts.js';
import { generateSummary } from '../src/server/summarizer.js';

const endpoint = 'https://api.openai.com/v1';
const token = 'synthetic-private-token';
const signal = new AbortController().signal;
const provider = new ChatGPTProvider();
const request: RequestPreview = {
  ...chatCompletionRequest({
    name: 'Signed in', endpoint, model: 'model-slug', chatgptAccountId: 'f1ce5a9e-53de-4b33-90a9-b1ea7d95d47a',
    contextWindow: 32_000, maxOutputTokens: 0, customParameters: { reasoning_effort: 'medium' },
  }, [
    { role: 'system', content: 'Preset' }, { role: 'user', content: 'Draft' },
    { role: 'assistant', content: 'Greeting' }, { role: 'system', content: 'Note' },
  ]),
  coverage: [], budget: { contextWindow: 32_000, inputTokens: 20, targetInputTokens: 20_000, reservedOutputTokens: 0, method: 'test', verified: false },
};

function delta(text: string) { return { type: 'response.output_text.delta', delta: text, output_index: 1 }; }
const usage = { input_tokens: 11, output_tokens: 14, total_tokens: 25, input_tokens_details: { cached_tokens: 5 } };
const stored = { inputTokens: 11, outputTokens: 14, totalTokens: 25, cachedInputTokens: 5 };
function message(text: string) {
  return { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
}
function complete(...output: unknown[]) {
  return { type: 'response.completed', response: { status: 'completed', usage, output } };
}
function mockStream(...events: unknown[]) {
  const wire = events.map(event => 'data: ' + (typeof event === 'string' ? event : JSON.stringify(event)) + '\r\n\r\n').join('');
  const bytes = new TextEncoder().encode(wire);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    },
  });
  return vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
}

afterEach(() => vi.restoreAllMocks());

describe('ChatGPT plan transport', () => {
  it('uses the signed-in catalog order, display labels and slugs and ignores hidden models', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ models: [
      { slug: 'z', visibility: 'list', display_name: 'Writer', context_window: 32_000, extra: token },
      { slug: 'hide', visibility: 'hide', display_name: 'Hidden' },
      { slug: 'a', visibility: 'list', display_name: 'Small', context_window: -1 },
    ] }));
    expect(await discoverChatGPTModels(token, signal)).toEqual([
      { id: 'z', displayName: 'Writer', contextWindow: 32_000 }, { id: 'a', displayName: 'Small' },
    ]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint + '/models', expect.objectContaining({
      redirect: 'error', headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    }));
  });

  it('streams only assistant prose, retains reasoning summaries separately and checks the full answer', async () => {
    const fetch = mockStream(
      { type: 'response.created', response: { status: 'in_progress' } },
      { type: 'response.reasoning_summary_text.delta', delta: 'Plot' },
      { type: 'response.output_item.added', item: { type: 'message', phase: 'commentary' }, output_index: 0 },
      { ...delta('Progress'), output_index: 0 },
      delta('Он '), delta('ушёл.'),
      complete({ ...message('Progress'), phase: 'commentary' }, message('Он ушёл.'), { type: 'reasoning', encrypted_content: token }),
    );
    const text = vi.fn(), reasoning = vi.fn();
    const completion = await provider.stream(request, token, signal, text, reasoning);
    expect(text.mock.calls).toEqual([['Он '], ['ушёл.']]);
    expect(reasoning).toHaveBeenCalledExactlyOnceWith('Plot');
    expect(completion).toMatchObject({ finishReason: 'stop', usage: stored, details: { httpStatus: 200, streamDone: true, usage: stored } });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(endpoint + '/responses', expect.objectContaining({
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    }));
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      model: 'model-slug', stream: true, store: false, reasoning: { effort: 'medium' },
      input: [{ role: 'developer', content: 'Preset' }, { role: 'user', content: 'Draft' },
        { role: 'assistant', content: 'Greeting' }, { role: 'developer', content: 'Note' }],
    });
  });

  it('never dispatches credentials to a changed endpoint or without a sign-in', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not dispatch'));
    await expect(provider.stream({ ...request, endpoint: 'https://third-party.invalid' }, token, signal, vi.fn()))
      .rejects.toMatchObject({ status: 409 });
    await expect(provider.stream(request, '', signal, vi.fn())).rejects.toMatchObject({ status: 409 });
    await expect(discoverChatGPTModels('', signal)).rejects.toMatchObject({ status: 409 });
    await expect(provider.stream(request, token, AbortSignal.abort(), vi.fn())).rejects.toMatchObject({ code: 'transport_error' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a malformed signed-in catalog without reflecting its content', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ models: [{ slug: null, display_name: token, visibility: 'list' }] }));
    const failure = await discoverChatGPTModels(token, signal).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'model_list_unavailable' });
    expect(JSON.stringify(failure)).not.toContain(token);
  });

  it('validates the terminal answer even when ChatGPT omits Content-Type', async () => {
    const wire = [delta('Partial'), complete(message('Partial reply'))].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(new TextEncoder().encode(wire)));
    const text = vi.fn();
    await expect(provider.stream(request, token, signal, text)).rejects.toMatchObject({
      code: 'malformed_event', details: { httpStatus: 200, streamDone: false },
    });
    expect(text).toHaveBeenCalledExactlyOnceWith('Partial');
  });

  it('requires an event stream even on HTTP success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ error: { code: token } }));
    const failure = await provider.stream(request, token, signal, vi.fn()).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'invalid_stream', localized: { key: 'chatgpt.invalid_stream' } });
    expect(JSON.stringify(failure)).not.toContain(token);
  });

  it.each([
    { type: 'error', error: { code: 'subscription_sharing_usage_limit_exceeded', message: token } },
    { type: 'error', code: 'subscription_sharing_usage_limit_exceeded', message: token },
    { type: 'response.failed', response: { status: 'failed', error: { code: 'subscription_sharing_usage_limit_exceeded', message: token } } },
  ])('records a streamed usage limit without retrying or exposing diagnostics ($type)', async event => {
    const fetch = mockStream({ type: 'response.created' }, { type: 'response.in_progress' }, { type: 'response.metadata' }, event);
    const checkpoints = vi.fn();
    const error = await generateSummary(provider, request, token, signal, undefined, checkpoints).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'provider_error', status: 409, localized: { key: 'chatgpt.usage_limit' } });
    expect(checkpoints).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      completed: false, response: expect.objectContaining({
        httpStatus: 200, streamDone: false, failure: 'provider_error', providerCode: 'subscription_sharing_usage_limit_exceeded',
      }),
    }));
    expect(JSON.stringify([error, checkpoints.mock.calls])).not.toContain(token);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'chatgpt.sign_in_required'], [403, 'chatgpt.unavailable'], [429, 'chatgpt.usage_limit'],
  ])('keeps HTTP %i out of automatic memory retries and redacts upstream diagnostics', async (status, key) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ error: { code: token, message: token } }, { status }));
    const error = await generateSummary(provider, request, token, signal).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ status: 409, localized: { key }, details: { httpStatus: status } });
    expect(JSON.stringify(error)).not.toContain(token);
    await expect(discoverChatGPTModels(token, signal)).rejects.toMatchObject({ status: 409, localized: { key } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['missing terminal', [], 'incomplete_stream'],
    ['invalid JSON', ['{'], 'malformed_event'],
    ['invalid delta', [{ type: 'response.output_text.delta', delta: 123 }], 'malformed_event'],
    ['truncated delta', [complete(message('Different'))], 'malformed_event'],
    ['broken terminal', [{ type: 'response.completed', response: { status: 'completed', output: null } }], 'malformed_event'],
    ['refusal', [complete({ ...message(''), content: [{ type: 'refusal', refusal: token }] })], 'provider_refusal'],
    ['filter', [{ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' } } }], 'provider_refusal'],
    ['error', [{ type: 'error', code: token, message: token }], 'provider_event_error'],
    ['failed', [{ type: 'response.failed', response: { status: 'failed', error: { code: token, message: token } } }], 'provider_event_error'],
    ['plan limit', [{ type: 'error', code: 'subscription_sharing_usage_limit_exceeded' }], 'provider_error'],
  ] as const)('rejects a partial reply on %s', async (_case, events, code) => {
    mockStream(delta('Partial'), ...events);
    const text = vi.fn();
    const failure = await provider.stream(request, token, signal, text).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code, details: { failure: code, streamDone: false } });
    expect(text).toHaveBeenCalledExactlyOnceWith('Partial');
    expect(JSON.stringify(failure)).not.toContain(token);
  });

  it('keeps usage from incomplete attempts, without treating them as successful summaries', async () => {
    const partial = { type: 'response.incomplete', response: { status: 'incomplete', usage, incomplete_details: { reason: 'max_output_tokens' } } };
    mockStream(delta('The knight took the key.'), partial);
    const checkpoints = vi.fn();
    await expect(generateSummary(provider, request, token, signal, undefined, checkpoints)).rejects.toMatchObject({ code: 'incomplete_summary' });
    expect(checkpoints).toHaveBeenLastCalledWith(expect.objectContaining({
      completed: false, response: expect.objectContaining({ text: 'The knight took the key.', usage: stored, failure: 'incomplete_stream' }),
    }));
  });

  it('does not publish later events after cancellation', async () => {
    const controller = new AbortController();
    mockStream(delta('First'), delta('Second'), complete(message('FirstSecond')));
    const text = vi.fn(() => controller.abort());
    await expect(provider.stream(request, token, controller.signal, text)).rejects.toMatchObject({ code: 'transport_error' });
    expect(text).toHaveBeenCalledExactlyOnceWith('First');
  });
});
