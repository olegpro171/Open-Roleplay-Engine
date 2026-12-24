import { providerUrl } from '../shared/provider-endpoint.js';
import { supportsPriceLookup, type PricingRates } from '../shared/connection-pricing.js';
import { openRouterPricing } from './openrouter-pricing.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import { AppError } from '../core/errors.js';
import { z } from 'zod';
import { connectionSchema, discoveredModelSchema, modelDiscoveryLimit, type DiscoveredModel, type RequestPreview, type TokenUsage } from '../shared/contracts.js';
import { compatibleFault, httpFailureMessage, networkFailure } from './compatible-errors.js';
import { ModelCatalogTooLarge, providerFault, readModelCatalog, readProviderFault, streamResponse, type Provider, type ProviderActivity, type ProviderUsage } from './stream.js';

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

const modelListError = (diagnostic: LocalizedMessage) => new AppError(502, 'model_list_unavailable', diagnostic);
const listedModelsSchema = z.object({
  data: z.array(z.object({
    id: connectionSchema.shape.model,
    name: discoveredModelSchema.shape.displayName.catch(undefined),
    context_length: connectionSchema.shape.contextWindow.optional().catch(undefined),
    available: z.unknown().optional(),
    pricing: z.unknown().optional(),
  })).max(modelDiscoveryLimit),
});
const nanoGptCatalogs = new Set(['/api/v1/models', '/api/subscription/v1/models', '/api/paid/v1/models']);

// A missing report can be filled by a duplicate row. A conflict stays unknown.
function mergeReport<T extends string | number>(previous: T | null | undefined, next: T | undefined) {
  if (next === undefined) return previous;
  return previous === undefined || previous === next ? next : null;
}

export async function fetchModels(endpoint: string, apiKey: string): Promise<DiscoveredModel[]> {
  const timeoutSeconds = 20;
  const deadline = AbortSignal.timeout(timeoutSeconds * 1000);
  let response: Response | undefined;
  try {
    const url = new URL(providerUrl(endpoint, 'models'));
    const openRouter = supportsPriceLookup(endpoint);
    // OpenRouter embeds model descriptions, benchmarks and conditional rates.
    const catalogByteLimit = openRouter ? 8_000_000 : 2_000_000;
    const nanoGpt = (url.origin === 'https://api.nano-gpt.com' || url.origin === 'https://nano-gpt.com') && nanoGptCatalogs.has(url.pathname);
    if (nanoGpt) url.searchParams.set('detailed', 'true');
    response = await fetch(url.href, {
      redirect: 'error', signal: deadline,
      headers: { Accept: 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    });
    if (!response.ok) {
      const fault = await readProviderFault(response);
      throw modelListError(httpFailureMessage(response.status, Boolean(apiKey), 'models', fault?.code));
    }
    const raw = await readModelCatalog(response, catalogByteLimit);
    const list = listedModelsSchema.safeParse(raw);
    if (!list.success) {
      if (list.error.issues.some(issue => issue.code === 'too_big' && issue.origin === 'array')) throw new ModelCatalogTooLarge();
      throw modelListError(compatibleFault(providerFault(raw)?.code) ?? message('provider.models_invalid'));
    }
    const { data } = list.data;
    const credential = apiKey.trim();
    const windows = new Map<string, number | null | undefined>();
    const names = new Map<string, string | null>();
    const prices = new Map<string, PricingRates>();
    for (const { id, name, context_length: window, available, pricing } of data) {
      if (nanoGpt && available === false) continue;
      if (openRouter) {
        // Duplicate rows must agree, including whether all three prices are available.
        const parsed = openRouterPricing(pricing);
        if (!windows.has(id) && parsed) prices.set(id, parsed);
        else if (JSON.stringify(prices.get(id)) !== JSON.stringify(parsed)) prices.delete(id);
      }
      windows.set(id, mergeReport(windows.get(id), window));
      if (name && name !== id && !(credential && name.includes(credential))) {
        names.set(id, mergeReport(names.get(id), name) ?? null);
      }
    }
    return [...windows.keys()].sort().map(id => {
      const displayName = names.get(id);
      const contextWindow = windows.get(id);
      const pricing = prices.get(id);
      return { id, ...(displayName && { displayName }), ...(contextWindow != null && { contextWindow }), ...(pricing && { pricing }) };
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (deadline.aborted) throw modelListError(message('provider.models_timeout', { seconds: timeoutSeconds }));
    if (error instanceof ModelCatalogTooLarge) throw modelListError(message('provider.models_too_large'));
    if (error instanceof SyntaxError || (response && !response.body)) throw modelListError(message('provider.models_invalid'));
    const network = networkFailure(error);
    if (network) throw modelListError(network);
    throw modelListError(message(response ? 'errors.could_not_read_the_provider_s_model_list' : 'provider.models_connection'));
  }
}

export class OpenAICompatibleProvider implements Provider {
  async stream(request: RequestPreview, apiKey: string, signal: AbortSignal, onText: (text: string) => void,
    onReasoning?: (text: string) => void, onActivity?: ProviderActivity, onUsage?: ProviderUsage) {
    return streamResponse({
      endpoint: request.endpoint, body: request.body, apiKey, signal, onText, onReasoning, onActivity, onUsage,
      protocol: 'chat-completions',
      httpFailure: (status, fault) => ({ diagnostic: httpFailureMessage(status, Boolean(apiKey), 'generation', fault?.code) }),
      invalidStream: message('errors.the_endpoint_did_not_return_a_chat_completions'),
    }, (data, { details, fail, unexpected, text, reasoning, encryptedReasoning, reportUsage }) => {
      if (data === '[DONE]') { details.streamDone = true; return; }
      let chunk: unknown;
      try { chunk = JSON.parse(data); } catch { throw unexpected('malformed_event'); }
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw unexpected('malformed_event');
      if ('error' in chunk) {
        details.providerCode = providerFault(chunk)?.code;
        throw unexpected('provider_event_error', compatibleFault(details.providerCode));
      }
      if ('usage' in chunk && chunk.usage != null) reportUsage(reportedUsage(chunk.usage));
      const rawChoices = (chunk as { choices?: unknown }).choices;
      if (rawChoices == null) return;
      const choices = choicesSchema.safeParse(rawChoices);
      if (!choices.success) throw unexpected('malformed_event');
      const selected = choices.data.filter(item => item.index === 0);
      if (selected.length > 1) throw unexpected('malformed_event');
      const [choice] = selected;
      if (!choice) return;
      const reason = choice.finish_reason;
      // Usage can follow a finish, but a later event cannot revise that choice's outcome.
      if (reason != null && details.finishReason !== undefined && details.finishReason !== reason) throw unexpected('malformed_event');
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
      else if (delta?.reasoning_details?.some(detail => detail.type === 'reasoning.encrypted')) encryptedReasoning();
      if (delta?.content) text(delta.content);
    });
  }
}
