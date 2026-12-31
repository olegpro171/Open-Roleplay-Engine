import type { LocalizedMessage } from './localization.js';
import { z } from 'zod';

export const responseTextLimit = 16_384;

// Keep diagnostics within a fixed vocabulary. Provider error fields can contain
// arbitrary text, even when the field is named "code" or "type".
export const providerErrorCodeSchema = z.enum([
  'authentication_error', 'invalid_api_key', 'permission_denied', 'insufficient_quota', 'rate_limit_exceeded',
  'invalid_request_error', 'context_length_exceeded', 'model_not_found', 'unsupported_parameter',
  'invalid_value', 'content_policy_violation', 'overloaded_error', 'server_error', 'service_unavailable',
  'subscription_sharing_usage_limit_exceeded', 'subscription_sharing_usage_unavailable',
  'subscription_sharing_user_not_eligible', 'subscription_sharing_user_unavailable', 'subscription_sharing_invalid_user',
  'subscription_sharing_unsupported_capability', 'subscription_sharing_route_not_supported',
  'chatpass_v2_scope_not_authorized', 'chatpass_v2_invalid_authorization_context', 'unsupported_value',
]);

export const responseFailureSchema = z.enum([
  'provider_error', 'invalid_stream', 'provider_event_error', 'malformed_event', 'provider_refusal',
  'incomplete_stream', 'empty_response', 'response_limit', 'unsupported_finish', 'transport_error', 'timeout',
]);
export const responseUsageSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(), cachedInputTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
}).refine(usage => (usage.cachedInputTokens ?? 0) + (usage.cacheWriteTokens ?? 0) <= usage.inputTokens, { path: ['cachedInputTokens'] });

export const responseDetailsSchema = z.strictObject({
  httpStatus: z.number().int().min(100).max(599).optional(),
  providerCode: providerErrorCodeSchema.optional(),
  finishReason: z.enum(['stop', 'length', 'content_filter', 'other']).optional(),
  streamDone: z.boolean().optional(),
  failure: responseFailureSchema.optional(),
  usage: responseUsageSchema.optional(),
});

export const savedResponseSchema = responseDetailsSchema.extend({
  text: z.string().max(responseTextLimit).optional(),
  truncated: z.literal(true).optional(),
});

export type ResponseFailure = z.infer<typeof responseFailureSchema>;
export type ResponseDetails = z.infer<typeof responseDetailsSchema>;
export type SavedResponse = z.infer<typeof savedResponseSchema>;

/** The transcript owner also needs the full output when committing a story checkpoint. */
export type ResponseCheckpoint = { response: SavedResponse; reasoning: string; text: string; completed: boolean; diagnostic?: LocalizedMessage };
