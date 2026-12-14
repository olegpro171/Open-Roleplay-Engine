import { z } from 'zod';
import { AppError } from '../core/errors.js';
import type { LoreTrigger } from '../core/lorebook.js';
import { withRequestMessageTokens } from '../core/tokens.js';
import { branchRevision } from '../persistence/operator-branch.js';
import { inspectedReasoning, inspectedRequest, inspectedResponse } from '../persistence/request-history.js';
import type { Store } from '../persistence/store.js';
import { generationIdentitySchema as identity, revisionSchema, type RequestPreview } from '../shared/contracts.js';
import { message } from '../shared/localization.js';
import { inspectorSourceSchema } from '../shared/request-history.js';
import { responseUsageSchema } from '../shared/request-response.js';
import type { GenerationCoordinator } from './coordinator.js';
import { loreChanges, memoryChanges, promptChanges, propertyChanges, textChanges } from './operator-diff.js';
import { captureResponse } from './response-inspection.js';
import { previewInput, previewStory } from './story-preview.js';

const detail = z.enum(['compact', 'full']).default('compact');
const savedRequest = z.strictObject({ id: identity.describe('requestId in requests, without the source prefix'),
  source: inspectorSourceSchema.default('generation'), chatId: identity.optional() });
const saved = z.union([identity, savedRequest]);
const current = previewInput.extend({ revision: revisionSchema.optional() });
const target = z.union([saved, z.strictObject({ preview: current, chatId: identity.optional() })]);
const defaults = ['prompt', 'lore', 'memory', 'parameters', 'usage', 'responses'] as const;
export const compareInput = z.strictObject({
  first: saved, second: target, detail,
  sections: z.array(z.enum([...defaults, 'reasoning'])).min(1).default([...defaults]),
}).describe('Use generation IDs, {source,id,chatId?} for any saved requests, or {preview:{text?},chatId?} for the second. Null means unavailable. Reasoning is opt-in.');
const inspection = z.strictObject({
  request: saved.optional(), draft: current.shape.text, revision: revisionSchema.optional(), detail,
});
const valid = (value: z.infer<typeof inspection>) => value.request === undefined || (value.draft === undefined && value.revision === undefined);
export const analysisInput = inspection.refine(valid, 'Use request or a live preview.');
export const loreInput = inspection.extend({
  entryId: identity.optional(), status: z.enum(['admitted', 'excluded']).optional(),
  offset: z.int().nonnegative().default(0), limit: z.int().min(1).max(200).default(50),
}).refine(valid, 'Use request or a live preview.');

type Inspected = { request: RequestPreview; reasoning?: string | null; revision?: number };
function loadSaved(store: Store, chat: string, value: z.infer<typeof saved>, reasoning: boolean): Inspected {
  const { id, source, chatId = chat } = typeof value === 'string' ? savedRequest.parse({ id: value }) : value;
  const record = inspectedRequest(store.sqlite, chatId, source, id);
  if (!record) throw new AppError(404, 'request_not_found', message('errors.saved_response_request_not_found'));
  const { request } = record;
  if (!request.response && source === 'generation') {
    const fallback = inspectedResponse(store.sqlite, chatId, source, id);
    if (fallback?.text) request.response = captureResponse(fallback.text, store.apiKey(chatId));
  }
  if (!request.response?.usage && source !== 'memory') {
    const table = source === 'generation' ? 'generations' : 'guidance_operations';
    const row = store.sqlite.prepare<[string, string], {usage: string | null}>(`SELECT usage FROM ${table} WHERE chat_id=? AND id=?`).get(chatId, id);
    if (row?.usage) request.response = { ...request.response, usage: responseUsageSchema.parse(JSON.parse(row.usage)) };
  }
  return { request, ...(reasoning && { reasoning: inspectedReasoning(store.sqlite, chatId, source, id) || null }) };
}

function parameters(request: RequestPreview) {
  const { messages, ...values } = request.body;
  return values;
}

function usage(request: RequestPreview) {
  return { estimatedInput: request.budget.inputTokens, reported: request.response?.usage ?? null };
}

function compare(first: Inspected, second: Inspected, options: z.infer<typeof compareInput>) {
  const a = first.request, b = second.request;
  const full = options.detail === 'full';
  const sections = new Set(options.sections);
  function compareText(left?: string | null, right?: string | null) {
    return left == null || right == null ? { first: left ?? null, second: right ?? null } : textChanges(left, right, full);
  }
  function compareResponses() {
    const firstTruncated = Boolean(a.response?.truncated), secondTruncated = Boolean(b.response?.truncated);
    const diff = compareText(a.response?.text, b.response?.text);
    // Identical excerpts may have different endings outside retained history.
    if ('changed' in diff && !diff.changed && (firstTruncated || secondTruncated)) {
      return { ...diff, changed: firstTruncated === secondTruncated ? null : true, firstTruncated, secondTruncated };
    }
    return { ...diff, firstTruncated, secondTruncated };
  }
  return {
    revision: second.revision,
    ...(sections.has('prompt') && { prompt: promptChanges(a, b, full) }),
    ...(sections.has('lore') && { lore: loreChanges(a.lore, b.lore, full) }),
    ...(sections.has('memory') && { memory: memoryChanges(a, b, full) }),
    ...(sections.has('parameters') && { parameters: propertyChanges(parameters(a), parameters(b), full),
      ...(full || a.endpoint !== b.endpoint ? { endpoint: { first: a.endpoint, second: b.endpoint } } : {}) }),
    ...(sections.has('usage') && { usage: propertyChanges(usage(a), usage(b), full) }),
    ...(sections.has('responses') && { responses: compareResponses() }),
    ...(sections.has('reasoning') && { reasoning: compareText(first.reasoning, second.reasoning) }),
  };
}

export function analyzePrompt(raw: RequestPreview, full = false) {
  const request = withRequestMessageTokens(raw);
  const { budget, layout, history } = request;
  const byIndex = new Map(layout?.map(entry => [entry.messageIndex, entry]));
  const groups = new Map<string, number>();
  const blocks = new Map<string, { name: string; tokens: number }>();
  let content = 0;
  const messages = request.body.messages.map(({ role }, index) => {
    const item = byIndex.get(index);
    const tokens = item?.tokens ?? request.messageTokens?.[index] ?? 0;
    content += tokens;
    const kind = item?.kind ?? role;
    groups.set(kind, (groups.get(kind) ?? 0) + tokens);
    if (item && kind !== 'history') {
      const id = item.group?.id ?? item.label;
      const block = blocks.get(id) ?? { name: item.group?.label ?? item.label, tokens: 0 };
      block.tokens += tokens;
      blocks.set(id, block);
    }
    return { index, role, kind, label: item?.label, tokens };
  });
  const framing = budget.inputTokens - content;
  if (framing >= 0) groups.set('framing', framing);
  return {
    model: request.body.model, ...usage(request), target: budget.targetInputTokens, contextWindow: budget.contextWindow,
    reservedOutput: budget.reservedOutputTokens, counting: budget.counting?.kind ?? budget.method, warnings: request.warnings,
    allocations: [...groups].map(([kind, tokens]) => ({ kind, tokens, percent: budget.inputTokens
      ? Math.round(10000 * tokens / budget.inputTokens) / 100 : null })),
    largestBlocks: [...blocks.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 10),
    verbatimTurns: history?.verbatimTurnIds.filter(id => id !== 'draft').length,
    summaries: request.context?.selected.length, ...(full && { messages, budget }),
  };
}

export async function inspectOperator(store: Store, coordinator: GenerationCoordinator, chatId: string,
  action: string, input: unknown, signal: AbortSignal) {
  async function live(id: string, options: z.infer<typeof current>, trace?: Map<string, LoreTrigger>): Promise<Inspected> {
    const revision = branchRevision(store, id, options.revision);
    const request = await previewStory(store, coordinator, id, { inspection: true, ...options, revision }, signal, false, trace);
    return { request, revision };
  }
  if (action === 'compare_generations') {
    const query = compareInput.parse(input);
    const reasoning = query.sections.includes('reasoning');
    const first = loadSaved(store, chatId, query.first, reasoning);
    const second = typeof query.second === 'object' && 'preview' in query.second
      ? await live(query.second.chatId ?? chatId, query.second.preview)
      : loadSaved(store, chatId, query.second, reasoning);
    return compare(first, second, query);
  }
  const loreQuery = action === 'inspect_lore' ? loreInput.parse(input) : undefined;
  const query = loreQuery ?? analysisInput.parse(input);
  const trace = loreQuery && !query.request ? new Map<string, LoreTrigger>() : undefined;
  const { request, revision } = query.request ? loadSaved(store, chatId, query.request, false)
    : await live(chatId, { text: query.draft, revision: query.revision }, trace);
  const full = query.detail === 'full';
  if (!loreQuery) return { revision, ...analyzePrompt(request, full) };
  const { lore } = request;
  if (!lore) return { revision, available: lore === null, book: null, outcomes: [] };
  const { offset, limit, status, entryId } = loreQuery;
  const matched = lore.outcomes.filter(item => (!entryId || item.id === entryId) && (!status || item.status === status));
  const outcomes = matched.slice(offset, offset + limit).map(({ text, fingerprint, ...entry }) =>
    ({ ...entry, trigger: trace?.get(entry.id), ...(full && { text, fingerprint }) }));
  const displayed = new Set(outcomes.map(item => item.id));
  return { revision, available: true, book: lore.book, settings: lore.settings, tokens: lore.tokens, pressure: lore.pressure,
    total: matched.length, admitted: lore.outcomes.filter(item => item.status === 'admitted').length,
    offset, nextOffset: offset + limit < matched.length ? offset + limit : null, outcomes,
    diagnostics: lore.diagnostics.filter(item => item.entryId ? displayed.has(item.entryId) : !entryId && !offset),
    ...(full && { scan: lore.scan }) };
}
