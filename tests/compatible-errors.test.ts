import { afterEach, expect, it, vi } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { fetchModels, OpenAICompatibleProvider } from '../src/provider/openai.js';
import { generateSummary } from '../src/server/summarizer.js';

const endpoint = 'https://provider.invalid/v1';
const request = assembleRequest(
  { name: 'Test', endpoint, model: 'story', contextWindow: 10_000, maxOutputTokens: 1000, customParameters: {} },
  { title: 'Test', instructions: 'Write a scene.', character: '', persona: '', targetInputTokens: 5000 }, [],
);
const provider = new OpenAICompatibleProvider();
const signal = new AbortController().signal;
const secret = 'private-synthetic-key';
const generate = () => provider.stream(request, secret, signal, vi.fn());
const models = () => fetchModels(endpoint, secret);
const summarize = () => generateSummary(provider, request, secret, signal);
const stream = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
const event = (data: object) => 'data: ' + JSON.stringify(data) + '\n\n';

afterEach(() => vi.restoreAllMocks());

it.each([
  ['context_length_exceeded', 400, 'provider.context_length'],
  ['unsupported_parameter', 400, 'provider.unsupported_parameter'],
  ['model_not_found', 404, 'provider.model_not_found'],
  ['insufficient_quota', 429, 'provider.quota'],
  ['rate_limit_exceeded', 429, 'provider.rate_limit'],
  ['overloaded_error', 503, 'provider.overloaded'],
] as const)('reports %s consistently without leaking a provider message or claiming an HTTP 200 error', async (code, status, key) => {
  const error = { code, message: secret, param: secret };
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'));
  for (const response of [
    Response.json({ error }, { status }), Response.json({ error }), stream(event({ error })),
  ]) {
    fetch.mockResolvedValueOnce(response);
    const failure = await generate().catch((e: unknown) => e);
    expect(failure).toMatchObject({
      status: 502, localized: { key, params: { http: response.ok ? '' : ` (HTTP ${status})` } },
      details: { httpStatus: response.status, providerCode: code },
    });
    expect(JSON.stringify(failure)).not.toContain(secret);
  }
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([
  ['ENOTFOUND', 'provider.dns'],
  ['ECONNRESET', 'provider.reset'],
  ['ECONNREFUSED', 'provider.refused'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'provider.tls'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'provider.tls'],
  ['UND_ERR_CONNECT_TIMEOUT', 'diagnostics.provider_timeout'],
] as const)('keeps a safe %s explanation in chat, model discovery and Memory', async (code, key) => {
  const cause = Object.assign(new Error(secret), { code });
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError(secret, { cause }));
  for (const run of [generate, models, summarize]) {
    const failure = await run().catch((e: unknown) => e);
    expect(failure).toMatchObject({ status: 502, localized: { key } });
    expect(JSON.stringify(failure)).not.toContain(secret);
  }
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('reports the configured deadline only when it fired', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error(secret));
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() =>
    AbortSignal.abort(new DOMException(secret, 'TimeoutError')));
  await expect(generate()).rejects.toMatchObject({ code: 'timeout', localized: { key: 'provider.timeout', params: { seconds: 300 } } });
  expect(timeout).toHaveBeenCalledWith(300_000);
  await expect(models()).rejects.toMatchObject({ localized: { key: 'provider.models_timeout', params: { seconds: 20 } } });
  expect(timeout).toHaveBeenCalledWith(20_000);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('recognizes non-streaming JSON without echoing it or treating malformed data as JSON', async () => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: secret } }] }))
    .mockResolvedValueOnce(new Response(secret, { headers: { 'Content-Type': 'application/json' } }));
  const failure = await generate().catch((e: unknown) => e);
  expect(failure).toMatchObject({ code: 'invalid_stream', localized: { key: 'provider.non_stream_json' } });
  expect(JSON.stringify(failure)).not.toContain(secret);
  await expect(generate()).rejects.toMatchObject({ localized: { key: 'errors.the_endpoint_did_not_return_a_chat_completions' } });
});

it.each([
  [event({ choices: [{ index: 0, delta: { content: 'A key.' }, finish_reason: 'stop' }] }), 'incomplete_summary', 'provider.missing_done'],
  ['data: [DONE]\n\n', 'incomplete_summary', 'provider.missing_finish'],
  [event({ choices: [{ index: 0, delta: { reasoning: secret }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n', 'empty_summary', 'provider.reasoning_only'],
  [event({ error: { code: 'overloaded_error', message: secret } }), 'summary_request_failed', 'provider.overloaded'],
  [event({ error: { code: secret, message: secret } }), 'summary_request_failed', 'diagnostics.provider_event_error'],
  ['data: {\n\n', 'summary_request_failed', 'diagnostics.provider_malformed_event'],
])('retains the cause of a rejected summary (%s)', async (body, code, key) => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(stream(body));
  const failure = await summarize().catch((e: unknown) => e);
  expect(failure).toMatchObject({ code, status: 502, localized: { key } });
  expect(JSON.stringify(failure)).not.toContain(secret);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['length', 'stop', false], ['stop', 'length', false], ['stop', 'length', true],
] as const)('rejects contradictory finishes for the same choice (%s then %s, same event %s)', async (first, last, together) => {
  const a = { index: 0, finish_reason: first, delta: { content: 'A key.' } };
  const b = { index: 0, finish_reason: last };
  const wire = together ? event({ choices: [a, b] }) : event({ choices: [a] }) + event({ choices: [b] });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => stream(wire + 'data: [DONE]\n\n'));
  await expect(generate()).rejects.toMatchObject({ code: 'malformed_event' });
  await expect(summarize()).rejects.toMatchObject({ code: 'summary_request_failed', localized: { key: 'diagnostics.provider_malformed_event' } });
});

it('accepts a consistent repeated finish and ignores other choices', async () => {
  const stop = { index: 0, finish_reason: 'stop' };
  const wire = event({ choices: [{ index: 1, finish_reason: 'length' }, { ...stop, delta: { content: 'A key.' } }] })
    + event({ choices: [stop] }) + 'data: [DONE]\n\n';
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(stream(wire));
  await expect(summarize()).resolves.toBe('A key.');
});

it('uses bounded error fields for model discovery and distinguishes oversized catalogs', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ error: { type: 'insufficient_quota', message: secret } }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'rate_limit_exceeded', message: secret.repeat(2000) } }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ data: [], description: 'x'.repeat(2_000_000) }))
    .mockResolvedValueOnce(Response.json({ data: Array(10_001).fill({ id: 'model' }) }));
  for (const key of ['provider.quota', 'errors.provider_rate_limit', 'provider.models_too_large', 'provider.models_too_large']) {
    const failure = await models().catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'model_list_unavailable', localized: { key } });
    expect(JSON.stringify(failure)).not.toContain(secret);
  }
  expect(fetch).toHaveBeenCalledTimes(4);
});
