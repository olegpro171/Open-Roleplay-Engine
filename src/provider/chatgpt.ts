import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { chatGPTBody, chatGPTEndpoint, chatGPTResponsesUrl } from '../shared/chatgpt.js';
import { connectionSchema, modelDiscoveryLimit, type DiscoveredModel, type RequestPreview, type TokenUsage } from '../shared/contracts.js';
import { message } from '../shared/localization.js';
import { providerCode, readModelCatalog, streamResponse, type Provider, type ProviderStream } from './stream.js';

const catalog = z.object({
  models: z.array(z.object({
    visibility: z.string(),
    slug: connectionSchema.shape.model,
    display_name: connectionSchema.shape.model.optional().catch(undefined),
    context_window: connectionSchema.shape.contextWindow.optional().catch(undefined),
  })).max(modelDiscoveryLimit),
});

// Account restrictions and plan limits require user action. The local 409
// keeps these out of Memory's 502 retry loop and avoids expiring the ORE session.
function httpFailure(status: number) {
  const diagnostic = status === 401 ? message('chatgpt.sign_in_required')
    : status === 429 ? message('chatgpt.usage_limit') : message('chatgpt.unavailable');
  return { diagnostic, status: status >= 400 && status < 500 ? 409 : 502 };
}

export async function discoverChatGPTModels(accessToken: string, signal: AbortSignal): Promise<DiscoveredModel[]> {
  if (!accessToken) throw new AppError(409, 'model_list_unavailable', message('chatgpt.sign_in_required'));
  try {
    signal.throwIfAborted();
    const response = await fetch(chatGPTEndpoint + '/models', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), redirect: 'error',
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + accessToken },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const { status, diagnostic } = httpFailure(response.status);
      throw new AppError(status, 'model_list_unavailable', diagnostic);
    }
    const { models } = catalog.parse(await readModelCatalog(response, 8_000_000));
    const result = new Map<string, DiscoveredModel>();
    // The signed-in catalog's order is meaningful. Keep the slug for inference.
    for (const { visibility, slug, display_name, context_window } of models) {
      if (visibility !== 'list') continue;
      const prior = result.get(slug);
      if (prior) {
        if (prior.contextWindow !== context_window) delete prior.contextWindow;
        continue;
      }
      result.set(slug, { id: slug, displayName: display_name ?? slug, ...(context_window && { contextWindow: context_window }) });
    }
    return [...result.values()];
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, 'model_list_unavailable', message('errors.could_not_read_the_provider_s_model_list'));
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
  error: z.unknown().optional(), item: z.object({ phase: z.string().nullish() }).optional(), output_index: count.optional(),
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

const providerError = z.object({ code: z.string() });
function finishResponse(event: z.infer<typeof eventSchema>, stream: ProviderStream, output: string, refused: boolean) {
  const { type } = event;
  const { details, fail, unexpected } = stream;
  const response = responseSchema.safeParse(event.response).data;
  details.usage = reportedUsage(response?.usage);
  if (type === 'error' || type === 'response.failed' || response?.error) {
    const error = response?.error ?? event.error ?? event;
    details.providerCode = providerCode({ error });
    const code = providerError.safeParse(error).data?.code;
    if (code === 'subscription_sharing_usage_limit_exceeded') throw fail('provider_error', message('chatgpt.usage_limit'), 409);
    if (code === 'subscription_sharing_invalid_user') throw fail('provider_error', message('chatgpt.sign_in_required'), 409);
    if (code?.startsWith('subscription_sharing_')) throw fail('provider_error', message('chatgpt.unavailable'), 409);
    throw unexpected('provider_event_error');
  }
  if (!response) throw unexpected('malformed_event');
  const refusal = () => {
    details.finishReason = 'content_filter';
    return fail('provider_refusal', message('errors.the_model_refused_or_filtered_the_request_no'));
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
  async stream(request: RequestPreview, accessToken: string, signal: AbortSignal, onText: (text: string) => void, onReasoning?: (text: string) => void) {
    if (!accessToken) throw new AppError(409, 'provider_error', message('chatgpt.sign_in_required'));
    if (request.endpoint !== chatGPTResponsesUrl) throw new AppError(409, 'provider_error', message('chatgpt.unavailable'));
    let output = '';
    let refused = false;
    const commentary = new Set<number>();
    return streamResponse({
      endpoint: chatGPTResponsesUrl, body: chatGPTBody(request.body), apiKey: accessToken, signal, onText, onReasoning,
      // Plan inference can omit Content-Type. Still require valid Responses events and a matching terminal answer.
      allowMissingContentType: true, httpFailure, invalidStream: message('chatgpt.invalid_stream'),
    }, (data, stream) => {
      const { unexpected, text, reasoning } = stream;
      let raw: unknown;
      try { raw = JSON.parse(data); } catch { throw unexpected('malformed_event'); }
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) throw unexpected('malformed_event');
      const { type, delta, output_index, item } = parsed.data;
      if (type === 'response.output_item.added' && item?.phase === 'commentary' && output_index !== undefined) {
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
