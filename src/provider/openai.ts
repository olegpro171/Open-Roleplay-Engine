import { providerUrl } from '../shared/provider-endpoint.js';
import { supportsPriceLookup, type PricingRates } from '../shared/connection-pricing.js';
import { openRouterPricing } from './openrouter-pricing.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import { AppError } from '../core/errors.js';
import { z } from 'zod';
import { connectionSchema, modelDiscoveryLimit, type DiscoveredModel, type RequestPreview, type TokenUsage } from '../shared/contracts.js';
import { providerCode, readModelCatalog, streamResponse, type Provider, type ProviderActivity } from './stream.js';

export { ProviderResponseError, type Provider, type ProviderCompletion } from './stream.js';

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
    const { data } = listedModelsSchema.parse(await readModelCatalog(response, catalogByteLimit));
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
  async stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void,
    onReasoning?: (text: string) => void, onActivity?: ProviderActivity) {
    return streamResponse({
      endpoint: request.endpoint, body: request.body, apiKey, signal, onText, onReasoning, onActivity,
      httpFailure: status => ({ diagnostic: httpFailureMessage(status, Boolean(apiKey), 'generation') }),
      invalidStream: message('errors.the_endpoint_did_not_return_a_chat_completions'),
    }, (data, { details, fail, unexpected, text, reasoning }) => {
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
      if (reason != null && reason !== 'stop' && reason !== 'length') throw unexpected('unsupported_finish');
      const delta = choice.delta;
      // Some gateways repeat the same text in both the legacy and details fields.
      // Display one representation, and never expose encrypted data or signatures.
      const thought = delta?.reasoning || delta?.reasoning_content || delta?.reasoning_details?.map(detail =>
        detail.type === 'reasoning.text' ? detail.text ?? '' : detail.type === 'reasoning.summary' ? detail.summary ?? '' : '',
      ).join('');
      if (thought) reasoning(thought);
      else if (delta?.reasoning_details?.some(detail => detail.type === 'reasoning.encrypted')) onActivity?.('reasoning');
      if (delta?.content) text(delta.content);
    });
  }
}
