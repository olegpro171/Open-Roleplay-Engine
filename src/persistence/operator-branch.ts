import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import { roleplayConnectionId } from '../shared/chat-defaults.js';
import { isManualVariant } from '../shared/manual-turns.js';
import { hasPromptMarker } from '../shared/library.js';
import type { TranscriptQuery } from '../shared/transcript.js';
import { checkSelectedReply, type Store } from './store.js';
import { StoryReader } from './story-reader.js';
import { chats, connections, generations, generationKind, responseVariants, turns } from './schema.js';

function branchIdentity(store: Store, chatId: string) {
  const chat = store.db.select({ groupId: chats.groupId, revision: chats.revision }).from(chats).where(eq(chats.id, chatId)).get();
  if (!chat) throw new AppError(404, 'chat_not_found', message('errors.chat_not_found'));
  return chat;
}

export function checkBranchGroup(store: Store, chatId: string, expectedGroupId: string) {
  if (branchIdentity(store, chatId).groupId !== expectedGroupId) {
    throw new AppError(409, 'group_mismatch', message('errors.branch_group_mismatch'));
  }
}

export function branchRevision(store: Store, chatId: string, expected?: number) {
  const chat = branchIdentity(store, chatId);
  if (expected !== undefined) store.checkRevision(expected, chatId);
  return chat.revision;
}

function latest(store: Store, chatId: string) {
  const latestTurn = store.db.select({ id: turns.id, complete: turns.complete })
    .from(turns).where(eq(turns.chatId, chatId)).orderBy(desc(turns.position)).limit(1).get() ?? null;
  const latestGeneration = store.db.select({ id: generations.id, status: generations.status, kind: generationKind, turnId: generations.turnId })
    .from(generations).where(eq(generations.chatId, chatId)).orderBy(desc(sql`rowid`)).limit(1).get() ?? null;
  return { latestTurn, latestGeneration };
}

function alternatives(store: Store, ids: string[]) {
  type Variant = Pick<typeof responseVariants.$inferSelect, 'id' | 'text' | 'generationId' | 'sourceRevision'> & { manual: boolean };
  const result = new Map<string, Variant[]>();
  const v = responseVariants;
  const rows = store.db.select({ turnId: v.turnId, id: v.id, text: v.text, generationId: v.generationId, sourceRevision: v.sourceRevision })
    .from(v).where(inArray(v.turnId, ids)).orderBy(asc(sql`rowid`)).all();
  for (const { turnId, ...variant } of rows) {
    const group = result.get(turnId) ?? [];
    group.push({ ...variant, manual: isManualVariant(variant.id) });
    result.set(turnId, group);
  }
  return result;
}

export function storyRows(store: Store, chatId: string, start: number, limit: number) {
  const rows = store.db.select({
    id: turns.id, pinned: turns.pinned, complete: turns.complete, user: turns.userText, assistant: turns.assistantText,
    userRevision: turns.userRevision, assistantRevision: turns.assistantRevision, variantId: turns.selectedVariantId,
    selected: responseVariants.text, generationId: responseVariants.generationId,
  }).from(turns).leftJoin(responseVariants, and(eq(turns.selectedVariantId, responseVariants.id), eq(turns.id, responseVariants.turnId)))
    .where(eq(turns.chatId, chatId)).orderBy(asc(turns.position)).limit(limit).offset(start).all();
  for (const row of rows) checkSelectedReply(row.complete, row.assistant, row.selected);
  return rows;
}

// Only read alternate prose on explicit request. Never materialize a complete
// branch, prompt, memory graph or request history to read a transcript page.
export function operatorStory(store: Store, chatId: string, query: Pick<TranscriptQuery, 'anchor' | 'shift' | 'limit'> & {
  fromTurn?: number; toTurn?: number; includeVariants: boolean; fields?: string[];
}) {
  const { fields, limit, fromTurn, toTurn } = query;
  const { totalTurns, start: anchorStart } = new StoryReader(store).window(chatId, query);
  const end = Math.min(toTurn ?? totalTurns, totalTurns);
  const start = fromTurn ? Math.min(fromTurn - 1, totalTurns) : toTurn ? Math.max(0, end - limit) : anchorStart;
  const rows = storyRows(store, chatId, start, Math.min(limit, end - start));
  const variants = query.includeVariants || fields?.includes('variants') ? alternatives(store, rows.map(row => row.id)) : undefined;
  const archived = fields && !fields.includes('archived') ? undefined : new Set(store.contexts.savedSelection(chatId).archivedTurnIds);
  const page = rows.map((row, index) => {
    const { id, user, assistant, userRevision, assistantRevision, complete, pinned, variantId, generationId } = row;
    const ordinal = start + index + 1;
    const manual = isManualVariant(variantId);
    const replies = variants?.get(id)?.map(reply => ({ ...reply, selected: reply.id === variantId })) ?? [];
    if (fields) {
      const available = {
        ordinal, id, complete, pinned, archived: archived?.has(id), user, assistant, userRevision, assistantRevision,
        variantId, generationId, manual,
      };
      return {
        ...Object.fromEntries(Object.entries(available).filter(([key]) => fields.includes(key))),
        ...(variants && { variants: replies }),
      };
    }
    return {
      ordinal, id, complete, ...(pinned && { pinned }), ...(archived?.has(id) && { archived: true }),
      user: { text: user, revision: userRevision }, assistant: { text: assistant, revision: assistantRevision, variantId,
        ...(generationId && { generationId }), ...(manual && { manual }) },
      ...(variants && { variants: replies }),
    };
  });
  return { ...latest(store, chatId), totalTurns, page: { turns: page, hasOlder: start > 0, hasNewer: start + rows.length < totalTurns } };
}

export function branchOverview(store: Store, chatId: string) {
  const { sources, settings, groupId, branchName, connection } = store.chatHeader(chatId);
  const brief = (record: { id: string; name: string; revision: number } | null) =>
    record && { id: record.id, name: record.name, revision: record.revision };
  const connectionId = roleplayConnectionId(settings.connectionId);
  const selected = connectionId && store.db.select({ id: connections.id, revision: connections.revision })
    .from(connections).where(eq(connections.id, connectionId)).get();
  const variantCount = store.db.select({ total: sql<number>`count(*)` }).from(responseVariants)
    .innerJoin(turns, eq(responseVariants.turnId, turns.id)).where(eq(turns.chatId, chatId)).get()!.total;
  const draft = store.drafts.read(chatId);
  const last = latest(store, chatId);
  const guidance = store.guidance.outcome(chatId);
  const job = store.sqlite.prepare<[string], { id: string; status: string; mode: string }>(`
    SELECT id, json_extract(data, '$.status') AS status, json_extract(data, '$.mode') AS mode FROM context_jobs
    WHERE chat_id = ? AND json_extract(data, '$.status') IN ('running','awaiting_review')
    ORDER BY status = 'running' DESC, rowid DESC LIMIT 1`).get(chatId);
  return {
    title: settings.title, groupId, branchName, libraryRevision: store.libraryRevision(),
    character: brief(sources.character), persona: brief(sources.persona), lorebook: brief(sources.lorebook),
    prompt: brief(sources.prompt), memoryPreset: brief(store.contextPreset(settings.contextPresetId)),
    connection: selected && connection ? { ...selected, name: connection.name, model: connection.model } : null,
    summariesEnabled: hasPromptMarker(sources.prompt, 'summary'), memoryMode: settings.memoryMode, targetInputTokens: settings.targetInputTokens,
    pinCount: store.pinCount(chatId), variantCount, ...last,
    authorNote: { present: Boolean(settings.authorNote?.prompt), automaticGuidanceEnabled: Boolean(settings.authorNote?.automaticGuidanceEnabled) },
    draft: { present: Boolean(draft.text), revision: draft.revision },
    running: Boolean(job?.status === 'running' || last.latestGeneration?.status === 'running' || guidance?.status === 'running'),
    memoryJob: job ?? null, guidance: guidance ?? null,
  };
}
