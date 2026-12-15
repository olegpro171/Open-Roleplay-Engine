import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import type { RequestPreview, TokenUsage } from '../shared/contracts.js';
import { providerErrorCodeSchema, type ResponseDetails, type ResponseFailure } from '../shared/request-response.js';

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
  constructor(code: ResponseFailure, diagnostic: LocalizedMessage, readonly details: ResponseDetails, readonly unexpected = false, status = 502) {
    super(status, code, diagnostic);
  }
}

export interface Provider {
  stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void, onReasoning?: (text: string) => void): Promise<ProviderCompletion | void>;
}

const providerErrorEnvelope = z.object({ error: z.object({ code: z.unknown().optional(), type: z.unknown().optional() }) });

export function providerCode(raw: unknown) {
  const parsed = providerErrorEnvelope.safeParse(raw);
  if (!parsed.success) return undefined;
  for (const candidate of [parsed.data.error.code, parsed.data.error.type]) {
    const code = providerErrorCodeSchema.safeParse(candidate);
    if (code.success) return code.data;
  }
}

async function readProviderErrorCode(response: Response) {
  if (!response.body) return undefined;
  if (!response.headers.get('content-type')?.includes('json')) {
    await response.body.cancel().catch(() => {});
    return undefined;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const deadline = AbortSignal.timeout(1000);
  const cancel = () => { void reader.cancel().catch(() => {}); };
  deadline.addEventListener('abort', cancel, { once: true });
  let bytes = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16_384) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    return deadline.aborted ? undefined : providerCode(JSON.parse(text + decoder.decode()));
  } catch {
    return undefined;
  } finally {
    deadline.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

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
      if (size > byteLimit) throw new Error('Model list too large.');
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
  httpFailure: (status: number) => { diagnostic: LocalizedMessage; status?: number };
  invalidStream: LocalizedMessage;
  allowMissingContentType?: boolean;
};

export type ProviderStream = {
  details: ResponseDetails;
  fail: (code: ResponseFailure, diagnostic: LocalizedMessage, status?: number) => ProviderResponseError;
  unexpected: (code: keyof typeof unexpectedDiagnostics) => ProviderResponseError;
  text: (delta: string) => void;
  reasoning: (delta: string) => void;
};

/** Protocol decoders own the terminal marker, finish reason, and output selection. */
export async function streamResponse(exchange: Exchange, consume: (data: string, stream: ProviderStream) => void): Promise<ProviderCompletion> {
  const { endpoint, body, apiKey, signal, onText, onReasoning } = exchange;
  const details: ResponseDetails = {};
  const fail = (code: ResponseFailure, diagnostic: LocalizedMessage, status?: number) =>
    new ProviderResponseError(code, diagnostic, { ...details, failure: code }, false, status);
  const unexpected = (code: keyof typeof unexpectedDiagnostics) =>
    new ProviderResponseError(code, message(unexpectedDiagnostics[code]), { ...details, failure: code }, true);
  const deadline = AbortSignal.timeout(300_000);
  const dispatchSignal = AbortSignal.any([signal, deadline]);
  const transportFailure = () => {
    const reason: unknown = dispatchSignal.reason;
    return unexpected(reason instanceof DOMException && reason.name === 'TimeoutError' ? 'timeout' : 'transport_error');
  };
  let response: Response;
  try {
    dispatchSignal.throwIfAborted();
    response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: dispatchSignal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch { throw transportFailure(); }
  details.httpStatus = response.status;
  if (!response.ok) {
    details.providerCode = await readProviderErrorCode(response);
    const failure = exchange.httpFailure(response.status);
    throw fail('provider_error', failure.diagnostic, failure.status);
  }
  const contentType = response.headers.get('content-type');
  const eventStream = contentType === null ? exchange.allowMissingContentType : contentType.includes('text/event-stream');
  if (!response.body || !eventStream) {
    details.providerCode = await readProviderErrorCode(response);
    throw fail('invalid_stream', exchange.invalidStream);
  }
  details.streamDone = false;
  let buffer = '';
  let outputLength = 0;
  let reasoningLength = 0;
  const stream: ProviderStream = {
    details, fail, unexpected,
    text(delta) {
      outputLength += delta.length;
      if (outputLength > 4_000_000) throw unexpected('response_limit');
      if (delta) onText(delta);
    },
    reasoning(delta) {
      reasoningLength += delta.length;
      if (reasoningLength > 4_000_000) throw unexpected('response_limit');
      if (delta) onReasoning?.(delta);
    },
  };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (!details.streamDone) {
      const item = await reader.read().catch(() => { throw transportFailure(); });
      if (dispatchSignal.aborted) throw transportFailure();
      if (item.done) break;
      buffer += decoder.decode(item.value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');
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
      throw fail('incomplete_stream', message('errors.the_model_stream_ended_without_a_completed_response'));
    }
    if (outputLength === 0) throw fail('empty_response', message('errors.the_model_returned_no_text_the_turn_remains'));
    return { finishReason, usage: details.usage, details };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
