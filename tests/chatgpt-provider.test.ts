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
  it('reports reasoning activity in Memory even without a reasoning summary', async () => {
    const item = { type: 'reasoning', encrypted_content: token };
    const answer = 'The traveler crosses the river.';
    mockStream({ type: 'response.created' }, { type: 'response.in_progress' },
      { type: 'response.output_item.added', item, output_index: 0 },
      { type: 'response.output_item.done', item, output_index: 0 },
      delta(answer), complete(item, message(answer)));
    const phases: string[] = [];
    await expect(generateSummary(provider, request, token, signal, phase => phases.push(phase))).resolves.toBe(answer);
    expect(phases).toEqual(['connecting', 'processing', 'reasoning', 'processing', 'generating']);
  });

  it('does not infer reasoning from model settings, commentary or a terminal reasoning item', async () => {
    const answer = 'The traveler crosses the river.';
    mockStream({ type: 'response.in_progress' },
      { type: 'response.output_item.added', item: { type: 'message', phase: 'commentary' }, output_index: 0 },
      { ...delta('Commentary'), output_index: 0 },
      delta(answer), complete({ type: 'reasoning' }, message(answer)));
    const phases: string[] = [];
    await generateSummary(provider, request, token, signal, phase => phases.push(phase));
    expect(phases).toEqual(['connecting', 'processing', 'generating']);
  });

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

  it('distinguishes a model list timeout from a failed connection', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError(token));
    await expect(discoverChatGPTModels(token, signal)).rejects.toMatchObject({
      status: 502, localized: { key: 'chatgpt.catalog_unavailable' },
    });
    const timeout = AbortSignal.abort(new DOMException(token, 'TimeoutError'));
    await expect(discoverChatGPTModels(token, timeout)).rejects.toMatchObject({
      status: 502, localized: { key: 'chatgpt.catalog_timeout' },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed signed-in catalog without reflecting its content', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ models: [{ slug: null, display_name: token, visibility: 'list' }] }));
    const failure = await discoverChatGPTModels(token, signal).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'model_list_unavailable', localized: { key: 'chatgpt.catalog_invalid' } });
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
    [401, 'chatgpt.access_rejected'], [403, 'chatgpt.permission'], [429, 'chatgpt.usage_limit'],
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

describe('ChatGPT recovery', () => {
  it.each([
    ['chatpass_v2_scope_not_authorized', 403, 409, 'chatgpt.permission'],
    ['subscription_sharing_usage_unavailable', 503, 502, 'chatgpt.usage_unavailable'],
    ['subscription_sharing_user_unavailable', 503, 502, 'chatgpt.account_unavailable'],
    ['subscription_sharing_invalid_user', 401, 409, 'chatgpt.access_rejected'],
    ['subscription_sharing_unsupported_capability', 400, 409, 'chatgpt.unsupported'],
    ['subscription_sharing_user_not_eligible', 403, 409, 'chatgpt.ineligible'],
    ['subscription_sharing_usage_limit_exceeded', 429, 409, 'chatgpt.usage_limit'],
    ['context_length_exceeded', 400, 409, 'chatgpt.context_length'],
    ['rate_limit_exceeded', 429, 409, 'chatgpt.rate_limit'],
    ['server_error', 500, 502, 'chatgpt.server_error'],
    ['service_unavailable', 503, 502, 'chatgpt.temporary'],
    ['overloaded_error', 503, 502, 'chatgpt.overloaded'],
    ['model_not_found', 404, 409, 'chatgpt.model_unavailable'],
  ] as const)('classifies %s consistently across envelopes', async (code, http, status, key) => {
    const error = { code, message: token };
    const json = JSON.stringify({ error });
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'));
    for (const response of [
      Response.json({ error }, { status: http }), Response.json({ error }),
      new Response(new TextEncoder().encode(json), { status: http }),
      new Response(new TextEncoder().encode(json)),
      new Response(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'response.failed', response: { status: 'failed', error } }) + '\n\n')),
    ]) {
      fetch.mockResolvedValueOnce(response);
      const failure = await generateSummary(provider, request, token, signal).catch((e: unknown) => e);
      expect(failure).toMatchObject({ status, localized: { key }, details: { providerCode: code, httpStatus: response.status } });
      expect(JSON.stringify(failure)).not.toContain(token);
    }
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    [400, 409, 'chatgpt.request_http'],
    [408, 502, 'chatgpt.request_timeout'],
    [503, 502, 'chatgpt.service_http'],
    [504, 502, 'chatgpt.request_timeout'],
  ] as const)('keeps HTTP %s when no recognized ChatGPT error code is available', async (http, status, key) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(token, { status: http }));
    for (const run of [() => discoverChatGPTModels(token, signal), () => provider.stream(request, token, signal, vi.fn())]) {
      const failure = await run().catch((error: unknown) => error);
      expect(failure).toMatchObject({ status, localized: { key, params: { status: http } } });
      expect(JSON.stringify(failure)).not.toContain(token);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('recognizes rejected reasoning without reflecting arbitrary error fields', async () => {
    mockStream({ type: 'error', code: 'invalid_value', param: 'reasoning.effort', message: token });
    await expect(provider.stream(request, token, signal, vi.fn())).rejects.toMatchObject({
      status: 409, localized: { key: 'chatgpt.reasoning_unsupported' }, details: { providerCode: 'invalid_value' },
    });
  });

  it('blocks unsupported Sol effort before dispatch and retains the provider default', async () => {
    const fetch = mockStream(delta('OK'), complete(message('OK')));
    const body = { ...request.body, model: 'gpt-6.2-sol' };
    for (const reasoning_effort of ['none', 'minimal'] as const) {
      await expect(provider.stream({ ...request, body: { ...body, reasoning_effort } }, token, signal, vi.fn()))
        .rejects.toMatchObject({ status: 409, localized: { key: 'chatgpt.reasoning_unsupported' } });
    }
    expect(fetch).not.toHaveBeenCalled();
    await provider.stream({ ...request, body: { ...body, reasoning_effort: undefined } }, token, signal, vi.fn());
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).not.toHaveProperty('reasoning');
  });

  it('reads supported efforts from the model list without exposing unrecognized values', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ models: [
      { visibility: 'list', slug: 'new-model', supported_reasoning_levels: [{ effort: 'low' }, { effort: token }, { effort: 'high' }] },
    ] }));
    expect(await discoverChatGPTModels(token, signal)).toEqual([{ id: 'new-model', displayName: 'new-model', reasoningEfforts: ['low', 'high'] }]);
  });
});

it('recognizes a blocked account during model discovery, including HTTP 200 errors', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  for (const status of [200, 403]) {
    fetch.mockResolvedValueOnce(Response.json({ error: { code: 'subscription_sharing_user_not_eligible', message: token } }, { status }));
    await expect(discoverChatGPTModels(token, signal)).rejects.toMatchObject({
      code: 'model_list_unavailable', status: 409, localized: { key: 'chatgpt.ineligible' },
    });
  }
});

it('handles a fragmented JSON failure without a media type and preserves no provider prose', async () => {
  const code = 'subscription_sharing_usage_limit_exceeded';
  const wire = '  \n' + JSON.stringify({ type: 'error', code, message: token });
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of new TextEncoder().encode(wire)) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(body));
  const text = vi.fn();
  const failure = await provider.stream(request, token, signal, text).catch((error: unknown) => error);
  expect(failure).toMatchObject({ status: 409, localized: { key: 'chatgpt.usage_limit' }, details: { providerCode: code } });
  expect(text).not.toHaveBeenCalled();
  expect(JSON.stringify(failure)).not.toContain(token);
});

it('requires the same terminal answer with CR-only framing and mixed-case SSE headers', async () => {
  const wire = [delta('Привет'), complete(message('Привет'))].map(item => 'data: ' + JSON.stringify(item) + '\r\r').join('');
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(wire, { headers: { 'Content-Type': 'TEXT/Event-Stream' } }));
  const text = vi.fn();
  await expect(provider.stream(request, token, signal, text)).resolves.toMatchObject({ finishReason: 'stop' });
  expect(text).toHaveBeenCalledExactlyOnceWith('Привет');
});
