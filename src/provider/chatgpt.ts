import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { chatGPTReasoningEfforts, chatGPTBody, chatGPTEndpoint, chatGPTResponsesUrl } from '../shared/chatgpt.js';
import { connectionSchema, modelDiscoveryLimit, type DiscoveredModel, type RequestPreview, type TokenUsage } from '../shared/contracts.js';
import { message, type MessageKey } from '../shared/localization.js';
import { providerFault, readProviderFault, type ProviderFault, readModelCatalog, streamResponse, type Provider, type ProviderActivity, type ProviderStream, type ProviderUsage } from './stream.js';

const catalog = z.object({
  models: z.array(z.object({
    visibility: z.string(),
    supported_reasoning_levels: z.array(z.object({ effort: z.string() })).optional().catch(undefined),
    slug: connectionSchema.shape.model,
    display_name: connectionSchema.shape.model.optional().catch(undefined),
    context_window: connectionSchema.shape.contextWindow.optional().catch(undefined),
  })).max(modelDiscoveryLimit),
});

// Apply the same recovery to HTTP errors, JSON admission errors and SSE
// failures. Memory retries 502, while 409 leaves the next attempt to the user.
function planFailure(http: number, fault?: ProviderFault) {
  const stop = (key: MessageKey) => ({ diagnostic: message(key), status: 409 });
  const temporary = (key: MessageKey) => ({ diagnostic: message(key), status: 502 });
  switch (fault?.code) {
    case 'authentication_error':
    case 'invalid_api_key':
    case 'subscription_sharing_invalid_user': return stop('chatgpt.access_rejected');
    case 'subscription_sharing_user_not_eligible': return stop('chatgpt.ineligible');
    case 'chatpass_v2_invalid_authorization_context':
    case 'chatpass_v2_scope_not_authorized':
    case 'permission_denied': return stop('chatgpt.permission');
    case 'subscription_sharing_route_not_supported': return stop('chatgpt.route');
    case 'subscription_sharing_usage_limit_exceeded':
    case 'insufficient_quota': return stop('chatgpt.usage_limit');
    case 'rate_limit_exceeded': return stop('chatgpt.rate_limit');
    case 'context_length_exceeded': return stop('chatgpt.context_length');
    case 'model_not_found': return stop('chatgpt.model_unavailable');
    case 'content_policy_violation': return stop('errors.the_model_refused_or_filtered_the_request_no');
    case 'invalid_request_error':
    case 'invalid_value':
    case 'unsupported_value':
    case 'unsupported_parameter':
    case 'subscription_sharing_unsupported_capability':
      return stop(fault.reasoning ? 'chatgpt.reasoning_unsupported' : 'chatgpt.unsupported');
    case 'subscription_sharing_usage_unavailable': return temporary('chatgpt.usage_unavailable');
    case 'subscription_sharing_user_unavailable': return temporary('chatgpt.account_unavailable');
    case 'service_unavailable': return temporary('chatgpt.temporary');
    case 'server_error': return temporary('chatgpt.server_error');
    case 'overloaded_error': return temporary('chatgpt.overloaded');
  }
  if (http === 401) return stop('chatgpt.access_rejected');
  if (http === 403) return stop('chatgpt.permission');
  if (http === 429) return stop('chatgpt.usage_limit');
  if (http === 408 || http === 504) return { diagnostic: message('chatgpt.request_timeout', { status: http }), status: 502 };
  if (http >= 500) return { diagnostic: message('chatgpt.service_http', { status: http }), status: 502 };
  if (http >= 400) return { diagnostic: message('chatgpt.request_http', { status: http }), status: 409 };
  return stop('chatgpt.unavailable');
}

export async function discoverChatGPTModels(accessToken: string, signal: AbortSignal): Promise<DiscoveredModel[]> {
  if (!accessToken) throw new AppError(409, 'model_list_unavailable', message('chatgpt.sign_in_required'));
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let response: Response | undefined;
  try {
    signal.throwIfAborted();
    response = await fetch(chatGPTEndpoint + '/models', {
      signal: deadline, redirect: 'error',
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + accessToken },
    });
    const raw = response.ok ? await readModelCatalog(response, 8_000_000) : undefined;
    const fault = response.ok ? providerFault(raw) : await readProviderFault(response);
    if (!response.ok || fault) {
      const { status, diagnostic } = planFailure(response.status, fault);
      throw new AppError(status, 'model_list_unavailable', diagnostic);
    }
    const { models } = catalog.parse(raw);
    const result = new Map<string, DiscoveredModel>();
    // The signed-in catalog's order is meaningful. Keep the slug for inference.
    for (const { visibility, slug, display_name, context_window, supported_reasoning_levels } of models) {
      if (visibility !== 'list') continue;
      const reasoningEfforts = supported_reasoning_levels && chatGPTReasoningEfforts(slug, supported_reasoning_levels.map(level => level.effort));
      const prior = result.get(slug);
      if (prior) {
        if (prior.contextWindow !== context_window) delete prior.contextWindow;
        if (JSON.stringify(prior.reasoningEfforts) !== JSON.stringify(reasoningEfforts)) delete prior.reasoningEfforts;
        continue;
      }
      result.set(slug, { id: slug, displayName: display_name ?? slug, ...(context_window && { contextWindow: context_window }),
        ...(reasoningEfforts && { reasoningEfforts }) });
    }
    return [...result.values()];
  } catch (error) {
    if (error instanceof AppError) throw error;
    const key = deadline.reason?.name === 'TimeoutError' ? 'chatgpt.catalog_timeout'
      : response ? 'chatgpt.catalog_invalid' : 'chatgpt.catalog_unavailable';
    throw new AppError(502, 'model_list_unavailable', message(key));
  }
}

const count = z.number().int().nonnegative();
const usageSchema = z.object({
  input_tokens: count, output_tokens: count, total_tokens: count,
  input_tokens_details: z.object({ cached_tokens: count }).optional().catch(undefined),
});

function reportedUsage(raw: unknown): TokenUsage | undefined {
  const parsed = usageSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: totalTokens, input_tokens_details } = parsed.data;
  const cachedInputTokens = input_tokens_details?.cached_tokens;
  return { inputTokens, outputTokens, totalTokens, ...(cachedInputTokens !== undefined && cachedInputTokens <= inputTokens && { cachedInputTokens }) };
}

const eventSchema = z.object({
  type: z.string().min(1), delta: z.unknown().optional(), response: z.unknown().optional(), code: z.unknown().optional(),
  error: z.unknown().optional(), param: z.unknown().optional(),
  item: z.object({ type: z.string().optional(), phase: z.string().nullish() }).optional(), output_index: count.optional(),
});
const responseSchema = z.object({
  status: z.string(), usage: z.unknown().optional(), error: z.unknown().optional(), output: z.unknown().optional(),
  incomplete_details: z.object({ reason: z.string() }).nullish(),
});
const outputSchema = z.array(z.discriminatedUnion('type', [
  z.object({ type: z.literal('reasoning') }),
  z.object({
    type: z.literal('message'), role: z.literal('assistant'), status: z.literal('completed').optional(),
    phase: z.enum(['commentary', 'final_answer']).nullish(),
    content: z.array(z.discriminatedUnion('type', [
      z.object({ type: z.literal('output_text'), text: z.string() }), z.object({ type: z.literal('refusal') }),
    ])),
  }),
]));

function finishResponse(event: z.infer<typeof eventSchema>, stream: ProviderStream, output: string, refused: boolean) {
  const { type } = event;
  const { details, fail, unexpected } = stream;
  const response = responseSchema.safeParse(event.response).data;
  stream.reportUsage(reportedUsage(response?.usage));
  if (type === 'error' || type === 'response.failed' || response?.error) {
    const fault = response?.error ? providerFault(response) : providerFault(event);
    details.providerCode = fault?.code;
    const { diagnostic, status } = planFailure(details.httpStatus ?? 200, fault);
    throw fail(fault?.code ? 'provider_error' : 'provider_event_error', diagnostic, status);
  }
  if (!response) throw unexpected('malformed_event');
  const refusal = () => {
    details.finishReason = 'content_filter';
    return fail('provider_refusal', message('errors.the_model_refused_or_filtered_the_request_no'), 409);
  };
  if (response.incomplete_details?.reason === 'content_filter' || refused) throw refusal();
  if (type !== 'response.completed' || response.status !== 'completed' || response.incomplete_details) {
    throw fail('incomplete_stream', message('errors.the_model_stream_ended_without_a_completed_response'));
  }
  // The terminal event repeats the whole answer. Require agreement with
  // the streamed text so a lost delta cannot silently shorten a turn.
  const items = outputSchema.safeParse(response.output);
  if (!items.success) throw unexpected('malformed_event');
  let answer = '';
  for (const entry of items.data) {
    if (entry.type !== 'message' || entry.phase === 'commentary') continue;
    for (const part of entry.content) {
      if (part.type === 'refusal') throw refusal();
      answer += part.text;
    }
  }
  if (output !== answer) throw unexpected('malformed_event');
  details.finishReason = 'stop';
  details.streamDone = true;
}

export class ChatGPTProvider implements Provider {
  async stream(request: RequestPreview, accessToken: string, signal: AbortSignal, onText: (text: string) => void,
    onReasoning?: (text: string) => void, onActivity?: ProviderActivity, onUsage?: ProviderUsage) {
    if (!accessToken) throw new AppError(409, 'provider_error', message('chatgpt.sign_in_required'));
    if (request.endpoint !== chatGPTResponsesUrl) throw new AppError(409, 'provider_error', message('chatgpt.invalid_settings'));
    const { model, reasoning_effort } = request.body;
    if (reasoning_effort && !chatGPTReasoningEfforts(model).includes(reasoning_effort)) {
      throw new AppError(409, 'invalid_connection', message('chatgpt.reasoning_unsupported'));
    }
    let output = '';
    let refused = false;
    const commentary = new Set<number>();
    return streamResponse({
      endpoint: chatGPTResponsesUrl, body: chatGPTBody(request.body), apiKey: accessToken, signal, onText, onReasoning, onActivity, onUsage,
      // Plan inference can omit Content-Type. Still require valid Responses events and a matching terminal answer.
      protocol: 'responses', httpFailure: planFailure, invalidStream: message('chatgpt.invalid_stream'),
    }, (data, stream) => {
      const { unexpected, text, reasoning } = stream;
      let raw: unknown;
      try { raw = JSON.parse(data); } catch { throw unexpected('malformed_event'); }
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) throw unexpected('malformed_event');
      const { type, delta, output_index, item } = parsed.data;
      if ((type === 'response.output_item.added' && item?.type === 'reasoning') || type === 'response.reasoning_summary_part.added') {
        onActivity?.('reasoning');
      } else if (type === 'response.output_item.done' && item?.type === 'reasoning') {
        onActivity?.('processing');
      } else if (type === 'response.output_item.added' && item?.phase === 'commentary' && output_index !== undefined) {
        commentary.add(output_index);
      } else if (type === 'response.output_text.delta') {
        if (typeof delta !== 'string') throw unexpected('malformed_event');
        if (output_index !== undefined && commentary.has(output_index)) return;
        text(delta);
        output += delta;
      } else if (type === 'response.reasoning_summary_text.delta') {
        if (typeof delta !== 'string') throw unexpected('malformed_event');
        reasoning(delta);
      } else if (type === 'response.refusal.delta' || type === 'response.refusal.done') {
        refused = true;
      } else if (type === 'error' || type === 'response.failed' || type === 'response.incomplete' || type === 'response.completed') {
        finishResponse(parsed.data, stream, output, refused);
      }
    });
  }
}
