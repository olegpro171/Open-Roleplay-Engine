import { afterEach, describe, expect, it, vi } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { OpenAICompatibleProvider } from '../src/provider/openai.js';

const request = assembleRequest(
  { name: 'Reasoning test', endpoint: 'https://example.invalid/v1', model: 'synthetic', contextWindow: 10_000, maxOutputTokens: 1000, customParameters: {} },
  { title: 'Synthetic', instructions: 'Continue the scene.', character: '', persona: '', targetInputTokens: 5000 }, [],
);
const event = (delta: object, finishReason: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
function stream(deltas: object[], reply = 'The lantern flickers.') {
  const chunks = [...deltas.map(delta => event(delta)), event({ content: reply }, 'stop'), 'data: [DONE]\n\n'];
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
    controller.close();
  } });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
}
afterEach(() => vi.restoreAllMocks());

describe('provider reasoning stream', () => {
  it('keeps reasoning and reply separate, preserving chunk order and avoiding duplicate representations', async () => {
    stream([
      { reasoning: 'First thought. ', reasoning_content: 'First thought. ', reasoning_details: [{ type: 'reasoning.text', text: 'First thought. ' }] },
      { reasoning: null, reasoning_content: 'Second thought. ' },
      { reasoning_details: [{ type: 'reasoning.text', text: 'Third thought. ' }, { type: 'reasoning.encrypted', data: 'private-encrypted-data' }, { type: 'reasoning.summary', summary: 'Conclusion.' }] },
    ]);
    const reply: string[] = [], reasoning: string[] = [];
    await expect(new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, text => reply.push(text), text => reasoning.push(text))).resolves.toMatchObject({
      finishReason: 'stop',
      details: { finishReason: 'stop', httpStatus: 200, streamDone: true },
    });
    expect(reply).toEqual(['The lantern flickers.']);
    expect(reasoning).toEqual(['First thought. ', 'Second thought. ', 'Third thought. Conclusion.']);
  });

  it('supports callers that do not consume reasoning, including summary generation', async () => {
    stream([{ reasoning: 'Private thought.' }]);
    const reply: string[] = [];
    await new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, text => reply.push(text));
    expect(reply.join('')).toBe('The lantern flickers.');
  });

  it.each([
    [{ reasoning: 'Only reasoning, with no reply.' }, ''],
    [{ reasoning_content: 'Only reasoning.' }, ' \n '],
    [{ reasoning_details: [{ type: 'reasoning.encrypted', data: 'private' }] }, ''],
  ] as const)('reports reasoning without a usable reply for %j', async (delta, reply) => {
    stream([delta], reply);
    await expect(new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, vi.fn(), vi.fn()))
      .rejects.toMatchObject({ code: 'empty_response', localized: { key: 'provider.reasoning_only' } });
  });

  it('reports encrypted reasoning as activity without forwarding the data or signatures', async () => {
    stream([{ reasoning_details: [{ type: 'reasoning.encrypted', data: 'private-data', signature: 'private-signature' }] }]);
    const reasoning = vi.fn(), activity = vi.fn();
    await new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, vi.fn(), reasoning, activity);
    expect(activity.mock.calls).toEqual([['processing'], ['reasoning']]);
    expect(reasoning).not.toHaveBeenCalled();
  });

  it.each([{ reasoning: { text: 'invalid' } }, { reasoning_content: ['invalid'] }, { reasoning_details: [{ type: 'reasoning.text', text: 42 }] }])('rejects malformed reasoning fields: %j', async delta => {
    stream([delta]);
    await expect(new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, vi.fn(), vi.fn())).rejects.toThrow();
  });

  it('bounds total reasoning independently of reply length', async () => {
    const chunk = 'x'.repeat(600_000);
    stream(Array.from({ length: 7 }, () => ({ reasoning: chunk })));
    const reply = vi.fn(), reasoning = vi.fn();
    await expect(new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, reply, reasoning)).rejects.toMatchObject({
      code: 'response_limit',
      localized: { key: 'diagnostics.provider_response_limit' },
      details: { httpStatus: 200, streamDone: false, failure: 'response_limit' },
    });
    expect(reasoning.mock.calls).toEqual(Array.from({ length: 6 }, () => [chunk]));
    expect(reply).not.toHaveBeenCalled();
  });
});

it.each(['\r', '\n', '\r\n'])('reads mixed-case SSE with split byte and line boundaries %j', async newline => {
  const wire = (event({ content: 'Тест' }, 'stop') + 'data: [DONE]\n\n').replaceAll('\n', newline);
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of new TextEncoder().encode(wire)) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'Text/Event-Stream; charset=utf-8' } }));
  const reply = vi.fn();
  await expect(new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, reply)).resolves.toMatchObject({ finishReason: 'stop' });
  expect(reply).toHaveBeenCalledExactlyOnceWith('Тест');
});

it('rejects a non-SSE media type containing the SSE name', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(event({ content: 'text' }, 'stop') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-streaming' } }));
  await expect(new OpenAICompatibleProvider().stream(request, '', new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: 'invalid_stream' });
});
