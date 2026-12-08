import { message, type LocalizedMessage } from '../shared/localization.js';
import { AppError } from '../core/errors.js';
import { z } from 'zod';
import { connectionSchema, modelDiscoveryLimit, type DiscoveredModel, type RequestPreview, type TokenUsage } from '../shared/contracts.js';

export interface ProviderCompletion {
  finishReason: 'stop' | 'length';
  usage?: TokenUsage;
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
  prompt_tokens_details: z.object({ cached_tokens: optionalTokenCount }).optional().catch(undefined),
  prompt_cache_hit_tokens: optionalTokenCount,
});

function reportedUsage(raw: unknown): TokenUsage | undefined {
  const parsed = reportedUsageSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: totalTokens,
    prompt_tokens_details, prompt_cache_hit_tokens } = parsed.data;
  const cachedInputTokens = [prompt_tokens_details?.cached_tokens, prompt_cache_hit_tokens]
    .find(count => count !== undefined && count <= inputTokens);
  return { inputTokens, outputTokens, totalTokens, ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }) };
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
  })).max(modelDiscoveryLimit),
});
const nanoGptCatalogs = new Set(['/api/v1/models', '/api/subscription/v1/models', '/api/paid/v1/models']);

export async function fetchModels(endpoint: string, apiKey: string): Promise<DiscoveredModel[]> {
  try {
    const url = new URL(`${endpoint.replace(/\/+$/, '')}/models`);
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
        if (size > 2_000_000) throw new Error('Model list too large.');
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    const { data } = listedModelsSchema.parse(JSON.parse(body));
    const windows = new Map<string, number | null | undefined>();
    for (const { id, context_length: window, available } of data) {
      if (nanoGpt && available === false) continue;
      const prior = windows.get(id);
      // Conflicting totals for the same ID leave its capacity unknown.
      if (prior !== undefined && window !== undefined && prior !== window) windows.set(id, null);
      else if (prior === undefined) windows.set(id, window);
    }
    return [...windows.keys()].sort().map(id => {
      const contextWindow = windows.get(id);
      return contextWindow == null ? { id } : { id, contextWindow };
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'model_list_unavailable', message("errors.could_not_read_the_provider_s_model_list"));
  }
}

export class OpenAICompatibleProvider implements Provider {
  async stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void, onReasoning?: (text: string) => void) {
    const response = await fetch(request.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(request.body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new AppError(502, 'provider_error', httpFailureMessage(response.status, Boolean(apiKey), 'generation'));
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel();
      throw new AppError(502, 'invalid_stream', message("errors.the_endpoint_did_not_return_a_chat_completions"));
    }
    let buffer = '';
    let finishReason: ProviderCompletion['finishReason'] | undefined;
    let usage: TokenUsage | undefined;
    let done = false;
    let outputLength = 0;
    let reasoningLength = 0;
    const consume = (event: string) => {
      const data = event.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!data) return;
      if (data === '[DONE]') { done = true; return; }
      const chunk: unknown = JSON.parse(data);
      if (!chunk || typeof chunk !== 'object' || 'error' in chunk) throw new Error('Invalid provider event.');
      if ('usage' in chunk && chunk.usage != null) usage = reportedUsage(chunk.usage) ?? usage;
      const rawChoices = (chunk as { choices?: unknown }).choices;
      if (rawChoices == null) return;
      const choice = choicesSchema.parse(rawChoices).find(item => item.index === 0);
      if (!choice) return;
      if (choice.delta?.refusal || choice.finish_reason === 'content_filter') {
        throw new AppError(502, 'provider_refusal', message("errors.the_model_refused_or_filtered_the_request_no"));
      }
      if (choice.finish_reason != null) {
        if (!['stop', 'length'].includes(choice.finish_reason)) throw new Error('Unsupported completion outcome.');
        finishReason = choice.finish_reason === 'stop' ? 'stop' : 'length';
      }
      const delta = choice.delta;
      // Some gateways repeat the same text in both the legacy and details fields.
      // Display one representation, and never expose encrypted data or signatures.
      const reasoning = delta?.reasoning || delta?.reasoning_content || delta?.reasoning_details?.map(detail =>
        detail.type === 'reasoning.text' ? detail.text ?? '' : detail.type === 'reasoning.summary' ? detail.summary ?? '' : '',
      ).join('');
      if (reasoning) {
        reasoningLength += reasoning.length;
        if (reasoningLength > 4_000_000) throw new Error('Reasoning too large.');
        onReasoning?.(reasoning);
      }
      const content = choice.delta?.content;
      if (content) {
        outputLength += content.length;
        if (outputLength > 4_000_000) throw new Error('Response too large.');
        onText(content);
      }
    };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (!done) {
        const item = await reader.read();
        if (item.done) break;
        buffer += decoder.decode(item.value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        if (buffer.length > 1_000_000) throw new Error('Provider event too large.');
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const event = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          consume(event);
          if (done) break;
        }
      }
      if (!done || !finishReason) throw new AppError(502, 'incomplete_stream', message("errors.the_model_stream_ended_without_a_completed_response"));
      if (outputLength === 0) throw new AppError(502, 'empty_response', message("errors.the_model_returned_no_text_the_turn_remains"));
      return { finishReason, ...(usage ? { usage } : {}) };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
