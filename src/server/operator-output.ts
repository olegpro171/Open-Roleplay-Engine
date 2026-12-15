import { requestWireBody } from '../shared/chatgpt.js';
import type { ConnectionDiagnostic, RequestPreview } from '../shared/contracts.js';
import { z } from 'zod';
import type { Store } from '../persistence/store.js';
import type { ContextInspection, ContextJobDetails, ContextHistory } from '../shared/context.js';
import { libraryKindSchema, type LibrarySnapshot, type UnchangedLibrary } from '../shared/library.js';
import type { InspectorSavedRequest } from '../shared/request-history.js';
import type { PinList } from '../shared/transcript.js';
import { analyzePrompt } from './operator-inspection.js';

const identity = z.string().min(1).max(100);
export const detailInput = z.strictObject({ detail: z.enum(['compact', 'full']).default('compact') });
export const libraryFilter = detailInput.extend({
  kind: libraryKindSchema.or(z.enum(['tags', 'characterTags', 'characterPictures', 'dates', 'builtinPresets', 'lorebookUses'])),
  id: identity.optional(), fields: z.array(identity).min(1).max(100).optional(),
}).describe('Records return identifiers, names and revisions. Specify fields for selected properties or detail full for a complete record before update_record.');

export function libraryResult(snapshot: LibrarySnapshot | UnchangedLibrary, name: string, input: Record<string, unknown>) {
  const { revision } = snapshot;
  if ('unchanged' in snapshot || name === 'list_chats') return { revision, chats: snapshot.chats };
  if (name === 'list_library') {
    return { revision, builtinPresetCatalog: snapshot.builtinPresetCatalog,
      ...Object.fromEntries(libraryKindSchema.options.map(kind => [kind, snapshot[kind].map(({ id, name, revision }) => ({ id, name, revision }))])) };
  }
  const { kind, id, fields, detail } = libraryFilter.parse(input);
  const items = snapshot[kind];
  if (!Array.isArray(items)) return { revision, [kind]: !id ? items : items && Object.hasOwn(items, id) ? items[id] : null };
  const selected = items.filter(item => !id || ('id' in item && item.id === id) || ('characterId' in item && item.characterId === id)
    || ('bookId' in item && item.bookId === id));
  const keys = fields ?? (detail === 'full' || !libraryKindSchema.safeParse(kind).success ? undefined
    : ['name', 'titleComment', 'hasApiKey', 'model', 'lorebookId']);
  return { revision, [kind]: !keys ? selected : selected.map(item =>
    Object.fromEntries(Object.entries(item).filter(([key]) => keys.includes(key) || key === 'id' || key === 'revision'))) };
}

// Internal HTTP responses have already passed the owning handler's validation.
// Only include the information necessary to decide which detail to fetch next.
export function providerResult(action: string, read: <T>() => T) {
  if (action === 'preview') {
    const preview = read<RequestPreview>();
    return preview.chatgptAccountId ? { ...preview, body: requestWireBody(preview) } : preview;
  }
  if (action === 'request' || action === 'diagnose') {
    const result = read<InspectorSavedRequest | ConnectionDiagnostic>();
    const request = result.request;
    if (request?.chatgptAccountId) return { ...result, request: { ...request, body: requestWireBody(request) } };
    return result;
  }
  return read<unknown>();
}

export function compactRead(action: string, read: <T>() => T) {
  if (action === 'request') {
    const { request } = read<InspectorSavedRequest>();
    return { request: { ...analyzePrompt(request), recordedAt: request.recordedAt, responseReceived: request.responseReceived,
      requestError: request.requestError, messageCount: request.body.messages.length } };
  }
  if (action === 'pins') {
    const { turns, ...header } = read<PinList>();
    return { ...header, turns: turns.map(({ id, ordinal, hasModelText }) => ({ id, ordinal, hasModelText })) };
  }
  if (action === 'memory_plan') {
    const { inputTokens, targetInputTokens, effectiveLimit, ready, blocked, repairCount, stale, next,
      verbatimTurnIds, preparation } = read<ContextInspection>();
    return { inputTokens, targetInputTokens, effectiveLimit, ready, blocked, repairCount, staleCount: stale.length,
      next, verbatimTurns: verbatimTurnIds.length, preparation };
  }
  if (action === 'job' || action === 'job_frames') {
    const { job, steps } = read<ContextJobDetails | ContextHistory>();
    const { id, chatId, generationId, status, mode, sourceRevision, error, outcome, working, generatedCount, reusedCount } = job;
    return { job: { id, chatId, generationId, status, mode, sourceRevision, error, outcome, working, generatedCount, reusedCount },
      total: steps.length, steps: steps.slice(-20).map(step => ({
        id: step.id, level: step.operation.level, result: step.result, reused: step.reused,
        inputBefore: step.inputBefore, inputAfter: step.inputAfter,
        ...('status' in step ? { status: step.status, requestAvailable: Boolean(step.request), error: step.error }
          : { requestAvailable: step.requestAvailable }),
      })) };
  }
  return read<unknown>();
}

export type OperatorWrite = { action: string; id?: string; chatId?: string };
// Branch revisions, message revisions, draft revisions and library revisions
// are independent. Keep existing result fields and name each extra explicitly.
export function writeResult(store: Store, args: OperatorWrite, output: unknown, library: boolean) {
  const parsed = z.record(z.string(), z.unknown()).safeParse(output);
  if (!parsed.success) return output;
  const body = parsed.data;
  const { action } = args;
  const id = typeof body.id === 'string' ? body.id : args.id;
  if (library) {
    const recordRevision = id && store.sqlite.prepare<[string, string], { revision: number }>(
      'SELECT revision FROM library WHERE id=? UNION ALL SELECT revision FROM connections WHERE id=?').get(id, id)?.revision;
    return { id, libraryRevision: store.libraryRevision(), recordRevision, ...body };
  }
  const created = ['create_chat', 'import_chat', 'import_branch', 'fork_branch', 'delete_branch'].includes(action);
  const chatId = created ? id : args.chatId;
  if (!chatId || action === 'delete_chat') return body;
  // A manual command may replay a stored receipt after another write. Its
  // revision is the one committed with that response, even on a late retry.
  if (action === 'add_turn' || action === 'add_variant') return { chatId, chatRevision: body.revision, ...body };
  const chat = store.sqlite.prepare<[string], { revision: number }>('SELECT revision FROM chats WHERE id=?').get(chatId);
  if (!chat) return body;
  const header = { chatId, chatRevision: chat.revision };
  if (['save_draft', 'save_regeneration_draft', 'save_author_note'].includes(action)) return { ...header, revision: body.revision };
  if (action === 'edit_summary') return { ...header, ...body, summaryRevision: body.revision };
  if (id && ['select_variant', 'edit_turn', 'pin_turn'].includes(action)) {
    const part = store.sqlite.prepare<[string, string], { userRevision: number; assistantRevision: number; variantId: string | null }>(
      'SELECT user_revision AS userRevision, assistant_revision AS assistantRevision, selected_variant_id AS variantId FROM turns WHERE chat_id=? AND id=?').get(chatId, id);
    return { ...header, turnId: id, ...part, ...body };
  }
  return { ...header, ...body };
}
