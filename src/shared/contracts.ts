import { chatGPTEndpoint } from './chatgpt.js';
import { memoryModeSchema, type MemoryMode } from './memory-mode.js';
import { connectionPricingSchema, pricingRatesSchema, supportsPriceLookup } from './connection-pricing.js';
import { z } from 'zod';
import { authorNoteSchema } from './author-note.js';
import { composerDraftReferenceSchema } from './composer-draft.js';

import { customParametersSchema, reasoningEffortSchema, type builtInParametersSchema } from './connection-parameters.js';

export const connectionSchema = z.object({
  name: z.string().trim().min(1).max(100),
  endpoint: z.string().url().max(2000).refine((value) => {
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    } catch { return false; }
  }, 'Use an HTTP(S) API base URL without credentials, query parameters, or a fragment.'),
  model: z.string().trim().min(1).max(200),
  contextWindow: z.number().int().positive().max(10_000_000),
  // Zero is exclusive to ChatGPT. Its plan endpoint has no output cap.
  maxOutputTokens: z.number().int().nonnegative().max(1_000_000).default(0),
  chatgptAccountId: z.uuid().optional(),
  customParameters: customParametersSchema,
  pricing: connectionPricingSchema.optional(),
  // Older records, drafts and version 1 profiles may carry this retired flag.
  requestUsage: z.boolean().optional().overwrite(() => undefined),
}).strict().refine(value => value.chatgptAccountId
  ? value.endpoint === chatGPTEndpoint && value.maxOutputTokens === 0 && !value.pricing
    && Object.keys(value.customParameters).every(key => key === 'reasoning_effort')
  : value.maxOutputTokens > 0, { message: 'Invalid settings for this Connection type.' })
.refine(outputFitsContextWindow, {
  message: 'Reserved output must be smaller than the context window.', path: ['maxOutputTokens'],
}).refine(({ pricing, endpoint, model }) => !pricing || (pricing.endpoint === endpoint && pricing.model === model
  && (!pricing.fetchedAt || supportsPriceLookup(endpoint))), {
  message: 'Pricing must match the Connection endpoint and model.', path: ['pricing'],
});

export function outputFitsContextWindow({ contextWindow, maxOutputTokens }: { contextWindow: number; maxOutputTokens: number }): boolean {
  return maxOutputTokens < contextWindow;
}

const reasoningEffortsSchema = z.array(reasoningEffortSchema).max(reasoningEffortSchema.options.length);
export const connectionRecordSchema = connectionSchema.safeExtend({
  reasoningReport: z.strictObject({
    accountId: z.uuid(), model: connectionSchema.shape.model, efforts: reasoningEffortsSchema,
  }).optional(),
  modelWindowReport: z.strictObject({
    endpoint: connectionSchema.shape.endpoint,
    model: connectionSchema.shape.model,
    tokens: connectionSchema.shape.contextWindow,
  }).optional(),
}).refine(({ chatgptAccountId, model, reasoningReport }) =>
  !reasoningReport || (reasoningReport.accountId === chatgptAccountId && reasoningReport.model === model),
  { message: 'Invalid settings for this Connection type.', path: ['reasoningReport'] })
.refine(({ endpoint, model, modelWindowReport }) =>
  !modelWindowReport || (modelWindowReport.endpoint === endpoint && modelWindowReport.model === model), {
  message: 'The reported window must match the Connection endpoint and model.', path: ['modelWindowReport'],
});

export type ConnectionRecord = z.infer<typeof connectionRecordSchema>;

export function connectionSettings({ modelWindowReport: _report, reasoningReport: _efforts, requestUsage: _legacyUsage, ...settings }: ConnectionRecord): Connection {
  return settings;
}

export const modelDiscoveryLimit = 10_000;
export const discoveredModelSchema = z.object({
  id: connectionSchema.shape.model,
  reasoningEfforts: reasoningEffortsSchema.optional(),
  displayName: z.string().trim().min(1).max(200).optional(),
  contextWindow: connectionSchema.shape.contextWindow.optional(),
  pricing: pricingRatesSchema.optional(),
});
export const modelDiscoverySchema = z.object({ models: z.array(discoveredModelSchema).max(modelDiscoveryLimit) });
export type DiscoveredModel = z.infer<typeof discoveredModelSchema>;

export const chatSettingsSchema = z.object({
  title: z.string().trim().min(1).max(100),
  instructions: z.string().max(100_000),
  character: z.string().max(100_000),
  persona: z.string().max(100_000),
  memoryMode: memoryModeSchema.optional(),
  cacheInputLimit: z.number().int().positive().max(10_000_000).optional(),
  targetInputTokens: z.number().int().positive().max(10_000_000),
  authorNote: authorNoteSchema.optional(),
  connectionId: z.string().nullable().optional(), promptId: z.string().optional(),
  characterId: z.string().nullable().optional(), personaId: z.string().nullable().optional(),
  contextPresetId: z.string().nullable().optional(),
  lorebookId: z.string().min(1).max(100).nullable().optional(),
}).strict();

export type Connection = z.infer<typeof connectionSchema>;
export type ChatSettings = z.infer<typeof chatSettingsSchema>;
export type Message = { role: 'system' | 'user' | 'assistant'; content: string };
export type TurnPart = { id: string; revision: number; text: string };
export type ResponseVariant = { id: string; text: string; sourceRevision: number; generationId: string | null; createdAt: string };
export type Turn = {
  id: string; position: number; complete: boolean; pinned?: boolean; user: TurnPart;
  // Selection/edit revisions advance; sourceRevision identifies saved content.
  assistant: TurnPart & { variantId?: string; sourceRevision?: number };
  variants?: ResponseVariant[];
};
export type RequestBody = {
  model: string; messages: Message[]; stream: true; max_tokens?: number;
  stream_options?: { include_usage: true };
} & z.infer<typeof builtInParametersSchema> & Record<string, unknown>;
export const pinnedSourceSchema = z.object({ turnId: z.string().min(1).max(100), ordinal: z.number().int().positive().safe() }).strict();
export type PinnedSource = z.infer<typeof pinnedSourceSchema>;
export const promptEntryKinds = ['prompt', 'character', 'persona', 'memory', 'history', 'draft', 'lore', 'pinned', 'continuation', 'opening'] as const;
export type PromptEntry = { messageIndex: number; kind: (typeof promptEntryKinds)[number]; pinnedSources?: PinnedSource[]; label: string; labelMessage?: import('./localization.js').LocalizedMessage; tokens: number; group?: { id: string; label: string } };
export type TokenUsage = { inputTokens: number; outputTokens: number; totalTokens: number; cachedInputTokens?: number; cacheWriteTokens?: number };
export type ConnectionDiagnostic = { message: string; localized?: import('./localization.js').LocalizedMessage; request?: RequestPreview; usage?: TokenUsage | null; response?: string };
export type TokenCounting = {
  kind: 'reference' | 'model' | 'fallback'; tokenizer: string | null;
  implementation?: string; tokenizerRevision?: string;
  framing: 'estimated-recipe' | 'fallback'; fallbackReason: string | null; limitations: string;
};
export type RequestPreview = {
  cacheForecast?: import('./cache-forecast.js').CacheForecast;
  cacheOrigin?: string;
  /** Time when the assembled request was retained for dispatch. Never sent to a provider. */
  recordedAt?: string;
  /** Whether the provider stream completed, recorded independently of applying its output. */
  responseReceived?: boolean;
  /** Local-only request diagnostic; never sent to a provider. */
  requestError?: import('./localization.js').LocalizedMessage;
  /** Local-only response inspection for a retained attempt. */
  response?: import('./request-response.js').SavedResponse;
  layout?: PromptEntry[];
  /** Per-message content estimates in body order when there is no source layout. */
  messageTokens?: number[];
  warnings?: string[];
  warningMessages?: import('./localization.js').LocalizedMessage[];
  endpoint: string;
  /** Opaque local registration, never an OAuth token or a provider parameter. */
  chatgptAccountId?: string;
  body: RequestBody;
  coverage: { turnId: string; userRevision: number; assistantRevision: number; complete: boolean }[];
  context?: { selected: import('./context.js').SummaryRef[]; archivedTurnIds: string[] };
  history?: { mode: 'managed' | 'recent'; verbatimTurnIds: string[] };
  lore?: import('./lorebook.js').LoreResolution | null;
  // Repair baseline for later edits; stored locally, never added to the provider body.
  summarySources?: { turnId: string; user: string; assistant: string }[];
  budget: {
    memoryMode?: MemoryMode; cacheInputLimit?: number;
    inputTokens: number; targetInputTokens: number; reservedOutputTokens: number;
    contextWindow: number; method: string; verified: false;
    counting?: TokenCounting; // Absent on immutable requests saved before model-aware counting.
  };
};
// The sidebar needs category totals, never prose or one record per message.
export type RequestEstimate = Pick<RequestPreview, 'budget' | 'warnings' | 'warningMessages'> & {
  allocations: Partial<Record<PromptEntry['kind'], number>>;
  history?: { mode: 'managed' | 'recent'; verbatimTurns: number };
};
export function requestEstimate(request: RequestPreview): RequestEstimate {
  const allocations: RequestEstimate['allocations'] = {};
  for (const entry of request.layout ?? []) allocations[entry.kind] = (allocations[entry.kind] ?? 0) + entry.tokens;
  return { budget: request.budget, allocations, warnings: request.warnings, warningMessages: request.warningMessages,
    ...(request.history ? { history: { mode: request.history.mode, verbatimTurns: request.history.verbatimTurnIds.filter(id => id !== 'draft').length } } : {}) };
}
export type GenerationStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export type StreamPhase = 'connecting' | 'processing' | 'reasoning' | 'generating';
export type Generation = {
  phase?: StreamPhase; // Live only. A reasoning item need not contain readable text.
  errorMessage?: import('./localization.js').LocalizedMessage | null;
  id: string; turnId: string | null; status: GenerationStatus; sourceRevision: number;
  kind?: 'response' | 'regeneration' | 'continuation' | 'impersonate';
  request: RequestPreview | null; partialText: string; error: string | null; usage: TokenUsage | null;
  // Bounded preview of separate per-attempt output; full text is fetched on demand.
  reasoningText?: string;
  reasoningLength?: number; // Live stream cursor; reply-only updates do not refetch reasoning.
  createdAt: string; updatedAt: string;
};
export type ChatSnapshot = {
  promptDiagnostics?: import('./prompt-diagnostics.js').PromptDiagnostic[];
  id: string; sources: import('./library.js').PromptSources;
  revision: number; settings: ChatSettings; connection: Connection | null; hasApiKey: boolean;
  turns: Turn[]; generations: Generation[];
  context: import('./context.js').ContextSnapshot;
  loreState?: import('./lorebook.js').LoreState;
  loreResolution?: import('./lorebook.js').LoreResolution | null;
};
export type RegenerationInstruction = { kind: 'regeneration'; opening: boolean; alternatives?: string[]; guidance: string };
export type TurnInstruction = RegenerationInstruction | { kind: 'impersonate'; draft: string } | { kind: 'opening' } | { kind: 'continuation'; turnId: string };
export type EngineSnapshot = Omit<ChatSnapshot, 'generations'> & { turnInstruction?: TurnInstruction };
export type ChatToolsSnapshot = EngineSnapshot & { generating: boolean };
export type MemorySnapshot = Pick<ChatToolsSnapshot, 'id' | 'revision' | 'settings' | 'context' | 'generating'> & {
  summariesEnabled: boolean;
  turnSources: import('./context.js').TurnSource[];
};
export type GenerationDescriptor = Omit<Generation, 'request' | 'partialText' | 'reasoningText' | 'reasoningLength' | 'phase'> & { requestAvailable: boolean; turnOrdinal: number | null };
export type GenerationPage = { items: GenerationDescriptor[]; nextBefore: string | null; selected?: GenerationDescriptor | null };
export type NumberedGenerationPage = GenerationPage & { page: number; totalPages: number };
// Portable backups preserve bounded opaque record identities, including older
// imported identities that are not UUIDs. Read cursors follow that contract.
export const generationIdentitySchema = z.string().min(1).max(100);
export const generationPageSchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  before: generationIdentitySchema.optional(),
  selected: generationIdentitySchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict().refine(input => input.page === undefined || input.before === undefined);

export const revisionSchema = z.number().int().nonnegative();
export const saveSettingsSchema = z.object({
  revision: revisionSchema, connection: connectionSchema, settings: chatSettingsSchema,
  apiKey: z.string().max(10_000).refine((value) => !/[\r\n]/.test(value), 'API keys cannot contain line breaks.').optional(),
}).strict();
export const submissionSchema = z.object({
  revision: revisionSchema, requestId: z.string().uuid(), text: z.string().min(1).max(100_000),
  draft: composerDraftReferenceSchema.optional(),
  dismissSuggestionId: z.string().uuid().optional(),
}).strict();
export const retrySchema = z.object({ revision: revisionSchema, requestId: z.string().uuid() }).strict();
const regenerationOptionsSchema = z.strictObject({ guidance: z.string().max(100_000).optional(), includePreviousSwipes: z.boolean().optional() });
export type RegenerationOptions = z.infer<typeof regenerationOptionsSchema>;
export const regenerateSchema = retrySchema.extend(regenerationOptionsSchema.shape);
export const savedRegenerateCommandSchema = regenerationOptionsSchema.extend({ kind: z.literal('regenerate'), turnId: z.string() });
export const impersonateSchema = retrySchema.extend({ draft: z.string().max(100_000), sessionId: z.string().uuid() });
export const savedImpersonateCommandSchema = impersonateSchema.pick({ draft: true, sessionId: true }).extend({ kind: z.literal('impersonate') });
export type SuggestionChoice = { id: string; text: string; usage: TokenUsage | null; number: number; previous: string | null; next: string | null };
export const editSchema = z.object({ revision: revisionSchema, text: z.string().max(100_000) }).strict();
export const ownerPasswordMinLength = 8;
export const ownerPasswordMaxLength = 256;
export const passwordSchema = z.object({ password: z.string().min(ownerPasswordMinLength).max(ownerPasswordMaxLength) }).strict();
