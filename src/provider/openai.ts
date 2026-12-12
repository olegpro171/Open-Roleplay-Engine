import { providerUrl } from '../shared/provider-endpoint.js';
import { supportsPriceLookup, type PricingRates } from '../shared/connection-pricing.js';
import { openRouterPricing } from './openrouter-pricing.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import { AppError } from '../core/errors.js';
import { z } from 'zod';
import { connectionSchema, modelDiscoveryLimit, type DiscoveredModel, type RequestPreview, type TokenUsage } from '../shared/contracts.js';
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
  constructor(code: ResponseFailure, diagnostic: LocalizedMessage, readonly details: ResponseDetails, readonly unexpected = false) {
    super(502, code, diagnostic);
  }
}

export interface Provider {
  stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void, onReasoning?: (text: string) => void): Promise<ProviderCompletion | void>;
}

const choicesSchema = z.array(z.object({
  index: z.number().int(),
  finish_reason: z.string().nullish(),
  delta: z.object({
    content: z.string().nullish(), refusal: z.string().nullish(),
    reasoning: z.string().nullish(), reasoning_content: z.string().nullish(),
    reasoning_details: z.array(z.object({
      type: z.string(), text: z.string().nullish(), summary: z.string().nullish(),
    })).nullish(),
  }).nullish(),
}));

const tokenCount = z.number().int().nonnegative();
const optionalTokenCount = tokenCount.optional().catch(undefined);
const reportedUsageSchema = z.object({
  prompt_tokens: tokenCount,
  completion_tokens: tokenCount,
  total_tokens: tokenCount,
  prompt_tokens_details: z.object({ cached_tokens: optionalTokenCount, cache_write_tokens: optionalTokenCount }).optional().catch(undefined),
  prompt_cache_hit_tokens: optionalTokenCount,
});

const providerErrorEnvelope = z.object({ error: z.object({ code: z.unknown().optional(), type: z.unknown().optional() }) });

function providerCode(raw: unknown) {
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

function reportedUsage(raw: unknown): TokenUsage | undefined {
  const parsed = reportedUsageSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: totalTokens,
    prompt_tokens_details, prompt_cache_hit_tokens } = parsed.data;
  const cachedInputTokens = [prompt_tokens_details?.cached_tokens, prompt_cache_hit_tokens]
    .find(count => count !== undefined && count <= inputTokens);
  const writes = prompt_tokens_details?.cache_write_tokens;
  return { inputTokens, outputTokens, totalTokens, ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(writes !== undefined && writes <= inputTokens - (cachedInputTokens ?? 0) ? { cacheWriteTokens: writes } : {}) };
}

function httpFailureMessage(status: number, hasApiKey: boolean, action: 'models' | 'generation'): LocalizedMessage {
  if (status === 401) {
    if (action === 'models') {
      return message(hasApiKey ? 'errors.provider_models_key_rejected' : 'errors.provider_models_key_required');
    }
    return message(hasApiKey ? 'errors.provider_generation_key_rejected' : 'errors.provider_generation_key_required');
  }
  if (status === 403) {
    return message(action === 'models' ? 'errors.provider_models_forbidden' : 'errors.provider_generation_forbidden');
  }
  if (status === 429) {
    return message('errors.provider_rate_limit');
  }
  if (status >= 500 && status <= 599) {
    return message('errors.provider_service_failure', { status });
  }
  return message(action === 'models' ? 'errors.provider_models_http_failure' : 'errors.provider_generation_http_failure', { status });
}

const listedModelsSchema = z.object({
  data: z.array(z.object({
    id: connectionSchema.shape.model,
    context_length: connectionSchema.shape.contextWindow.optional().catch(undefined),
    available: z.unknown().optional(),
    pricing: z.unknown().optional(),
  })).max(modelDiscoveryLimit),
});
const nanoGptCatalogs = new Set(['/api/v1/models', '/api/subscription/v1/models', '/api/paid/v1/models']);

export async function fetchModels(endpoint: string, apiKey: string): Promise<DiscoveredModel[]> {
  try {
    const url = new URL(providerUrl(endpoint, 'models'));
    const openRouter = supportsPriceLookup(endpoint);
    // OpenRouter embeds model descriptions, benchmarks and conditional rates.
    const catalogByteLimit = openRouter ? 8_000_000 : 2_000_000;
    const nanoGpt = (url.origin === 'https://api.nano-gpt.com' || url.origin === 'https://nano-gpt.com') && nanoGptCatalogs.has(url.pathname);
    if (nanoGpt) url.searchParams.set('detailed', 'true');
    const response = await fetch(url.href, {
      redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError(502, 'model_list_unavailable', httpFailureMessage(response.status, Boolean(apiKey), 'models'));
    }
    if (!response.body) throw new Error('Missing model list.');
    const reader = response.body.getReader();
    let size = 0, body = '';
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > catalogByteLimit) throw new Error('Model list too large.');
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const { data } = listedModelsSchema.parse(JSON.parse(body));
    const windows = new Map<string, number | null | undefined>();
    const prices = new Map<string, PricingRates>();
    for (const { id, context_length: window, available, pricing } of data) {
      if (nanoGpt && available === false) continue;
      if (openRouter) {
        // Duplicate rows must agree, including whether all three prices are available.
        const parsed = openRouterPricing(pricing);
        if (!windows.has(id) && parsed) prices.set(id, parsed);
        else if (JSON.stringify(prices.get(id)) !== JSON.stringify(parsed)) prices.delete(id);
      }
      const prior = windows.get(id);
      // Conflicting totals for the same ID leave its capacity unknown.
      if (prior !== undefined && window !== undefined && prior !== window) windows.set(id, null);
      else if (prior === undefined) windows.set(id, window);
    }
    return [...windows.keys()].sort().map(id => {
      const contextWindow = windows.get(id);
      const pricing = prices.get(id);
      return { id, ...(contextWindow != null && { contextWindow }), ...(pricing && { pricing }) };
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'model_list_unavailable', message("errors.could_not_read_the_provider_s_model_list"));
  }
}

export class OpenAICompatibleProvider implements Provider {
  async stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void, onReasoning?: (text: string) => void) {
    const details: ResponseDetails = {};
    const fail = (code: ResponseFailure, diagnostic: LocalizedMessage) => new ProviderResponseError(code, diagnostic, { ...details, failure: code });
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
      response = await fetch(request.endpoint, {
        method: 'POST', redirect: 'error', signal: dispatchSignal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify(request.body),
      });
    } catch { throw transportFailure(); }
    details.httpStatus = response.status;
    if (!response.ok) {
      details.providerCode = await readProviderErrorCode(response);
      throw fail('provider_error', httpFailureMessage(response.status, Boolean(apiKey), 'generation'));
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      details.providerCode = await readProviderErrorCode(response);
      throw fail('invalid_stream', message("errors.the_endpoint_did_not_return_a_chat_completions"));
    }
    let buffer = '';
    let finishReason: ProviderCompletion['finishReason'] | undefined;
    details.streamDone = false;
    let outputLength = 0;
    let reasoningLength = 0;
    const consume = (event: string) => {
      const data = event.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) return;
      if (data === '[DONE]') { details.streamDone = true; return; }
      let chunk: unknown;
      try { chunk = JSON.parse(data); } catch { throw unexpected('malformed_event'); }
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw unexpected('malformed_event');
      if ('error' in chunk) {
        details.providerCode = providerCode(chunk);
        throw unexpected('provider_event_error');
      }
      if ('usage' in chunk && chunk.usage != null) details.usage = reportedUsage(chunk.usage) ?? details.usage;
      const rawChoices = (chunk as { choices?: unknown }).choices;
      if (rawChoices == null) return;
      const choices = choicesSchema.safeParse(rawChoices);
      if (!choices.success) throw unexpected('malformed_event');
      const choice = choices.data.find(item => item.index === 0);
      if (!choice) return;
      const reason = choice.finish_reason;
      if (reason != null) details.finishReason = reason === 'stop' || reason === 'length' || reason === 'content_filter' ? reason : 'other';
      if (choice.delta?.refusal || choice.finish_reason === 'content_filter') {
        throw fail('provider_refusal', message("errors.the_model_refused_or_filtered_the_request_no"));
      }
      if (reason != null) {
        if (reason !== 'stop' && reason !== 'length') throw unexpected('unsupported_finish');
        finishReason = reason;
      }
      const delta = choice.delta;
      // Some gateways repeat the same text in both the legacy and details fields.
      // Display one representation, and never expose encrypted data or signatures.
      const reasoning = delta?.reasoning || delta?.reasoning_content || delta?.reasoning_details?.map(detail =>
        detail.type === 'reasoning.text' ? detail.text ?? '' : detail.type === 'reasoning.summary' ? detail.summary ?? '' : '',
      ).join('');
      if (reasoning) {
        reasoningLength += reasoning.length;
        if (reasoningLength > 4_000_000) throw unexpected('response_limit');
        onReasoning?.(reasoning);
      }
      const content = choice.delta?.content;
      if (content) {
        outputLength += content.length;
        if (outputLength > 4_000_000) throw unexpected('response_limit');
        onText(content);
      }
    };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (!details.streamDone) {
        const item = await reader.read().catch(() => { throw transportFailure(); });
        if (item.done) break;
        buffer += decoder.decode(item.value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        if (buffer.length > 1_000_000) throw unexpected('response_limit');
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          consume(event);
          if (details.streamDone) break;
        }
      }
      if (!details.streamDone || !finishReason) throw fail('incomplete_stream', message("errors.the_model_stream_ended_without_a_completed_response"));
      if (outputLength === 0) throw fail('empty_response', message("errors.the_model_returned_no_text_the_turn_remains"));
      return { finishReason, usage: details.usage, details };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
