import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import type { RequestPreview, TokenUsage } from '../shared/contracts.js';
import { providerErrorCodeSchema, type ResponseDetails, type ResponseFailure } from '../shared/request-response.js';
import { compatibleFault, networkFailure } from './compatible-errors.js';

export interface ProviderCompletion {
  finishReason: 'stop' | 'length';
  usage?: TokenUsage;
  details?: ResponseDetails;
}

const unexpectedDiagnostics = {
  provider_event_error: 'diagnostics.provider_event_error',
  malformed_event: 'diagnostics.provider_malformed_event',
  response_limit: 'diagnostics.provider_response_limit',
  unsupported_finish: 'diagnostics.provider_unsupported_finish',
  transport_error: 'diagnostics.provider_transport_error',
  timeout: 'diagnostics.provider_timeout',
} as const satisfies Partial<Record<ResponseFailure, import('../shared/localization.js').MessageKey>>;

export class ProviderResponseError extends AppError {
  constructor(code: ResponseFailure, diagnostic: LocalizedMessage, readonly details: ResponseDetails,
    private readonly protocol: Exchange['protocol'], readonly unexpected = false, status = 502) {
    super(status, code, diagnostic);
  }

  // Keep the caller's test, summary or suggestion wording for a plain
  // empty reply. A more specific Chat Completions diagnosis takes priority.
  get compatibleDiagnostic() {
    if (this.protocol !== 'chat-completions' || this.localized?.key === 'errors.the_model_returned_no_text_the_turn_remains') return;
    return this.localized;
  }
}

export type ProviderActivity = (phase: 'processing' | 'reasoning') => void;
export type ProviderUsage = (usage: TokenUsage) => void;

export interface Provider {
  stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void,
    onReasoning?: (text: string) => void, onActivity?: ProviderActivity, onUsage?: ProviderUsage): Promise<ProviderCompletion | void>;
}

const faultFields = z.object({ code: z.unknown().optional(), type: z.unknown().optional(), param: z.unknown().optional() });
const providerErrorEnvelope = z.union([
  z.object({ error: faultFields }).transform(value => value.error),
  z.object({ type: z.literal('response.failed'), response: z.object({ error: faultFields }) }).transform(value => value.response.error),
  faultFields.extend({ type: z.literal('error') }),
]);

export type ProviderFault = { code?: ResponseDetails['providerCode']; reasoning: boolean };

export function providerFault(raw: unknown): ProviderFault | undefined {
  const parsed = providerErrorEnvelope.safeParse(raw);
  if (!parsed.success) return;
  const { code, type, param } = parsed.data;
  return {
    code: providerErrorCodeSchema.safeParse(code).data ?? providerErrorCodeSchema.safeParse(type).data,
    reasoning: param === 'reasoning.effort' || param === 'reasoning_effort' || param === 'reasoning',
  };
}

function parseFault(text: string) {
  // Distinguish a valid JSON reply with no error code from unreadable data.
  try { return { fault: providerFault(JSON.parse(text)) }; } catch { return undefined; }
}

const errorByteLimit = 16_384;

async function readFault(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: TextDecoder, text = '', bytes = 0) {
  if (bytes > errorByteLimit) return undefined;
  const deadline = AbortSignal.timeout(1000);
  const cancel = () => { void reader.cancel().catch(() => {}); };
  deadline.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > errorByteLimit) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    return deadline.aborted ? undefined : parseFault(text + decoder.decode());
  } catch {
    return undefined;
  } finally {
    deadline.removeEventListener('abort', cancel);
  }
}

async function readErrorBody(response: Response) {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  try {
    return await readFault(reader, new TextDecoder());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readProviderFault(response: Response) {
  return (await readErrorBody(response))?.fault;
}

export class ModelCatalogTooLarge extends Error {}

export async function readModelCatalog(response: Response, byteLimit: number): Promise<unknown> {
  if (!response.body) throw new Error('Missing model list.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, body = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > byteLimit) throw new ModelCatalogTooLarge();
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

type Exchange = {
  endpoint: string;
  body: object;
  apiKey: string;
  signal: AbortSignal;
  onText: (text: string) => void;
  onReasoning?: (text: string) => void;
  onActivity?: ProviderActivity;
  onUsage?: ProviderUsage;
  httpFailure: (status: number, fault?: ProviderFault) => { diagnostic: LocalizedMessage; status?: number };
  invalidStream: LocalizedMessage;
  protocol: 'chat-completions' | 'responses';
};

export type ProviderStream = {
  details: ResponseDetails;
  reportUsage: (usage: TokenUsage | undefined) => void;
  fail: (code: ResponseFailure, diagnostic: LocalizedMessage, status?: number) => ProviderResponseError;
  unexpected: (code: keyof typeof unexpectedDiagnostics, diagnostic?: LocalizedMessage) => ProviderResponseError;
  text: (delta: string) => void;
  reasoning: (delta: string) => void;
  encryptedReasoning: () => void;
};

/** Protocol decoders own the terminal marker, finish reason, and output selection. */
export async function streamResponse(exchange: Exchange, consume: (data: string, stream: ProviderStream) => void): Promise<ProviderCompletion> {
  const { endpoint, body, apiKey, signal, onText, onReasoning } = exchange;
  const compatible = exchange.protocol === 'chat-completions';
  const details: ResponseDetails = {};
  const fail = (code: ResponseFailure, diagnostic: LocalizedMessage, status?: number) =>
    new ProviderResponseError(code, diagnostic, { ...details, failure: code }, exchange.protocol, false, status);
  const unexpected = (code: keyof typeof unexpectedDiagnostics, diagnostic?: LocalizedMessage) =>
    new ProviderResponseError(code, diagnostic ?? message(unexpectedDiagnostics[code]), { ...details, failure: code }, exchange.protocol, true);
  const timeoutSeconds = 300;
  const deadline = AbortSignal.timeout(timeoutSeconds * 1000);
  const dispatchSignal = AbortSignal.any([signal, deadline]);
  const transportFailure = (error?: unknown) => {
    const reason: unknown = dispatchSignal.reason;
    if (reason instanceof DOMException && reason.name === 'TimeoutError') {
      if (compatible && reason === deadline.reason) {
        return unexpected('timeout', message('provider.timeout', { seconds: timeoutSeconds }));
      }
      return unexpected('timeout');
    }
    const diagnostic = compatible && !dispatchSignal.aborted ? networkFailure(error) : undefined;
    return unexpected('transport_error', diagnostic);
  };
  let response: Response;
  try {
    dispatchSignal.throwIfAborted();
    response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: dispatchSignal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch (error) { throw transportFailure(error); }
  details.httpStatus = response.status;
  const rejectResponse = (parsed: ReturnType<typeof parseFault>) => {
    const fault = parsed?.fault;
    details.providerCode = fault?.code;
    if (response.ok && compatible) {
      const diagnostic = compatibleFault(fault?.code) ?? (parsed ? message('provider.non_stream_json') : exchange.invalidStream);
      return fail('invalid_stream', diagnostic);
    }
    if (response.ok && !fault?.code) return fail('invalid_stream', exchange.invalidStream, fault ? 409 : 502);
    const failure = exchange.httpFailure(response.status, fault);
    return fail('provider_error', failure.diagnostic, failure.status);
  };
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const eventStream = mediaType === undefined ? !compatible : mediaType === 'text/event-stream';
  if (!response.ok || !response.body || !eventStream) {
    throw rejectResponse(await readErrorBody(response));
  }
  details.streamDone = false;
  let buffer = '';
  let previousCR = false;
  let detectJson = !compatible;
  let outputLength = 0;
  let hasReplyText = false;
  let reasoningLength = 0;
  let encryptedReasoning = false;
  const stream: ProviderStream = {
    details, fail, unexpected,
    reportUsage(usage) {
      if (!usage) return;
      details.usage = usage;
      exchange.onUsage?.(usage);
    },
    text(delta) {
      outputLength += delta.length;
      if (outputLength > 4_000_000) throw unexpected('response_limit');
      hasReplyText ||= /\S/.test(delta);
      if (delta) onText(delta);
    },
    reasoning(delta) {
      reasoningLength += delta.length;
      if (reasoningLength > 4_000_000) throw unexpected('response_limit');
      if (delta) onReasoning?.(delta);
    },
    encryptedReasoning() {
      encryptedReasoning = true;
      exchange.onActivity?.('reasoning');
    },
  };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    exchange.onActivity?.('processing');
    while (!details.streamDone) {
      const item = await reader.read().catch(error => { throw transportFailure(error); });
      if (dispatchSignal.aborted) throw transportFailure();
      if (item.done) break;
      let chunk = decoder.decode(item.value, { stream: true });
      if (!chunk) continue;
      // A plan admission error can arrive as plain JSON even on HTTP 200.
      // This path can only report a failure, never accept non-streamed output.
      if (detectJson && chunk.trimStart()) {
        if (chunk.trimStart().startsWith('{')) {
          const fault = await readFault(reader, decoder, chunk, item.value.byteLength);
          if (dispatchSignal.aborted) throw transportFailure();
          throw rejectResponse(fault);
        }
        detectJson = false;
      }
      // SSE accepts CR, LF and CRLF. Consume a CR immediately, then skip
      // the paired LF even if it arrives in a later network chunk.
      if (previousCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
      previousCR = chunk.endsWith('\r');
      buffer += chunk.replace(/\r\n?/g, '\n');
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        if (boundary > 1_000_000) throw unexpected('response_limit');
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data) consume(data, stream);
        if (dispatchSignal.aborted) throw transportFailure();
        if (details.streamDone) break;
      }
      if (buffer.length > 1_000_000 && !details.streamDone) throw unexpected('response_limit');
    }
    const { finishReason } = details;
    if (!details.streamDone || (finishReason !== 'stop' && finishReason !== 'length')) {
      if (compatible) throw fail('incomplete_stream', message(details.streamDone ? 'provider.missing_finish' : 'provider.missing_done'));
      throw fail('incomplete_stream', message('errors.the_model_stream_ended_without_a_completed_response'));
    }
    if (compatible && !hasReplyText && (reasoningLength || encryptedReasoning)) {
      throw fail('empty_response', message('provider.reasoning_only'));
    }
    if (outputLength === 0) throw fail('empty_response', message('errors.the_model_returned_no_text_the_turn_remains'));
    return { finishReason, usage: details.usage, details };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
