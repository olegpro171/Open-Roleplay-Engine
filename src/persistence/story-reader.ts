import { z } from 'zod';
import { message } from '../shared/localization.js';
import type { SuggestionChoice } from '../shared/contracts.js';
import { responseUsageSchema } from '../shared/request-response.js';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../core/errors.js';
import { promptDiagnostics } from '../core/prompt-diagnostics.js';
import { staleSummarySources } from '../core/context.js';
import { refKey } from '../shared/context.js';
import { refusalAffected, refusalFindings } from '../core/summary-refusals.js';
import { transcriptQuerySchema, type PinList, type StoryGeneration, type StoryPreparation, type StorySnapshot, type TranscriptQuery } from '../shared/transcript.js';
import { pinnedExcerpts } from '../core/pinned-turns.js';
import { continuationBlock } from '../core/continuation.js';
import { hasPromptMarker, impersonateBlockIds } from '../shared/library.js';
import type { Store } from './store.js';
import * as schema from './schema.js';

// Bounded presentation queries; context reads may cache refusal-check metadata.
// Engine/coordinator callers use Store.engineSnapshot.
export class StoryReader {
  constructor(private readonly store: Store) {}

  sourceText(chatId: string, turnId: string, revision: number) {
    this.store.checkRevision(revision, chatId);
    const row = this.store.db.select({ position: schema.turns.position }).from(schema.turns)
      .where(and(eq(schema.turns.chatId, chatId), eq(schema.turns.id, turnId))).get();
    if (!row) throw new AppError(404, 'turn_not_found', message('errors.turn_not_found'));
    const [turn] = this.store.readTurns(chatId, { first: row.position, last: row.position });
    return { user: turn.user.text, assistant: turn.assistant.text };
  }

  // Transcript positions can have gaps after deletions. Both Story and
  // operator reads use ordinals of surviving turns on this branch.
  window(chatId: string, input: Pick<TranscriptQuery, 'anchor' | 'shift' | 'limit'>) {
    const count = (position?: number) => this.store.db.select({ value: sql<number>`count(*)` }).from(schema.turns)
      .where(and(eq(schema.turns.chatId, chatId), position === undefined ? undefined : sql`${schema.turns.position} < ${position}`)).get()?.value ?? 0;
    const totalTurns = count();
    let start = Math.max(0, totalTurns - input.limit);
    if (input.anchor) {
      const anchor = this.store.db.select({ position: schema.turns.position }).from(schema.turns)
        .where(and(eq(schema.turns.chatId, chatId), eq(schema.turns.id, input.anchor))).get();
      if (!anchor) throw new AppError(409, 'transcript_changed', message("errors.the_displayed_history_changed_reload_the_transcript_to"));
      start = Math.min(Math.max(0, count(anchor.position) + input.shift), Math.max(0, totalTurns - input.limit));
    }
    return { totalTurns, start };
  }

  read(chatId: string, query: TranscriptQuery): StorySnapshot {
    const input = transcriptQuerySchema.parse(query);
    return this.store.sqlite.transaction(() => {
      const header = this.store.chatHeader(chatId);
      if (input.revision !== undefined) this.store.checkRevision(input.revision, chatId);
      const { totalTurns, start } = this.window(chatId, input);
      const pinCount = this.store.pinCount(chatId);
      const positions = this.store.db.select({ position: schema.turns.position }).from(schema.turns)
        .where(eq(schema.turns.chatId, chatId)).orderBy(asc(schema.turns.position)).limit(input.limit).offset(start).all();
      const first = positions[0], last = positions.at(-1);
      const turns = first && last ? this.store.readTurns(chatId, { first: first.position, last: last.position }) : [];
      // The composer can keep editing a turn outside the displayed window.
      const editTarget = input.editingTurnId && this.store.db.select({ id: schema.turns.id }).from(schema.turns)
        .where(and(eq(schema.turns.chatId, chatId), eq(schema.turns.id, input.editingTurnId))).get();
      const latest = this.store.db.select({ id: schema.turns.id, complete: schema.turns.complete, reply: schema.turns.assistantText }).from(schema.turns)
        .where(eq(schema.turns.chatId, chatId)).orderBy(desc(schema.turns.position)).limit(1).get() ?? null;
      const latestGeneration = this.generations(chatId, undefined)[0] ?? null;
      const g = schema.generations, sessions = schema.composerSuggestionSessions;
      const suggestion = this.store.db.select({ id: g.id, status: g.status, sourceRevision: g.sourceRevision,
        error: g.error, errorMessage: g.errorMessage, sessionId: g.suggestionSession, requestId: g.requestId,
        completedCount: sql<number>`(SELECT COUNT(*) FROM generations AS choices WHERE choices.chat_id = ${g.chatId}
          AND choices.suggestion_session = ${g.suggestionSession} AND choices.status = 'succeeded')` })
        .from(sessions).innerJoin(g, and(eq(sessions.generationId, g.id), eq(sessions.chatId, g.chatId)))
        .where(eq(sessions.chatId, chatId)).get();
      const context = this.store.contexts.snapshot(chatId, header.settings.contextPresetId ?? null);
      const archived = new Set(context.archivedTurnIds);
      const latestTurn = latest && { id: latest.id, complete: latest.complete, ...(latest.complete ? {
        continuationBlocked: continuationBlock(latest.reply, hasPromptMarker(header.sources.prompt, 'messages'),
          hasPromptMarker(header.sources.prompt, 'summary') && archived.has(latest.id)),
      } : {}) };
      // Freshness needs provenance for all turns, never their prose or variants.
      const sources = archived.size || context.selected.length ? this.store.readTurnSources(chatId) : [];
      const stale = context.selected.length ? staleSummarySources(sources, context) : new Set<string>();
      const refused = refusalAffected(context);
      const activePreparation = context.jobs.find(job => job.status === 'running');
      const latestPreparation = activePreparation ?? context.jobs[0];
      let preparation: StoryPreparation | null = null;
      if (latestPreparation && (activePreparation || latestPreparation.sourceRevision === header.revision)) {
        const { id, generationId, automatic, mode, status, error, errorMessage, working } = latestPreparation;
        preparation = {
          id, generationId, automatic, mode, status, error, errorMessage,
          completedSteps: (latestPreparation.reusedCount ?? 0) + (latestPreparation.generatedCount ?? 0),
          ...(working ? { working: { inputTokens: working.inputTokens, targetInputTokens: working.targetInputTokens, level: working.operation?.level ?? null } } : {}),
        };
      }
      const { connection, sources: promptSources, ...storyHeader } = header;
      const { prompt, character, persona } = promptSources;
      const impersonateBlocks = impersonateBlockIds(prompt?.blocks ?? []);
      const composerDraft = input.knownDraftRevision === undefined ? undefined : this.store.drafts.readIfChanged(chatId, input.knownDraftRevision);
      return {
        ...(composerDraft && { composerDraft }),
        ...storyHeader, connection: connection && { name: connection.name, model: connection.model },
        sources: {
          prompt: prompt && { blocks: prompt.blocks.flatMap(block => block.kind === 'marker'
            ? [{ kind: block.kind, enabled: block.enabled, marker: block.marker, impersonate: impersonateBlocks.has(block.id) }] : []) },
          character: character && { name: character.name }, persona: persona && { name: persona.name },
        },
        promptDiagnostics: promptDiagnostics(promptSources, header.settings, pinCount > 0),
        totalTurns, pinCount, latestTurn, latestGeneration, guidance: this.store.guidance.outcome(chatId),
        ...(editTarget && { existingEditTurnId: editTarget.id }),
        // Older databases can retain a pointer to a cancelled session with no saved suggestion.
        ...(suggestion?.sessionId && (suggestion.status !== 'cancelled' || suggestion.completedCount > 0)
          ? { suggestion: { ...suggestion, sessionId: suggestion.sessionId } } : {}),
        preparing: Boolean(activePreparation), preparation,
        memory: { revision: context.revision, selectedCount: context.selected.length, awaitingReview: context.jobs.some(job => job.status === 'awaiting_review'), refusalCount: refusalFindings(context).length, refusalBlocked: context.selected.some(ref => refused.has(refKey(ref))),
          archivedCount: sources.filter(source => archived.has(source.turnId)).length, stale: context.selected.some(ref => stale.has(refKey(ref))) },
        page: { turns: turns.map(({ variants, ...turn }, index) => ({
          ...turn, variants: variants?.map(({ id, generationId }) => ({ id, generationId })),
          ordinal: start + index + 1, archived: archived.has(turn.id),
        })),
          generations: turns.length ? this.generations(chatId, turns.map(turn => turn.id)) : [],
          hasOlder: start > 0, hasNewer: start + turns.length < totalTurns },
      };
    })();
  }

  suggestion(chatId: string, sessionId: string, selected?: string | number): SuggestionChoice | null {
    const rows = this.store.sqlite;
    const filter = "chat_id = ? AND suggestion_session = ? AND status = 'succeeded'";
    return rows.transaction(() => {
      // Resolve a numbered jump through the session index before reading the chosen text.
      const byNumber = typeof selected === 'number';
      const selection = byNumber ? 'ORDER BY rowid LIMIT 1 OFFSET ?'
        : selected ? 'AND id = ?' : 'ORDER BY rowid DESC LIMIT 1';
      const args = byNumber ? [selected - 1] : selected ? [selected] : [];
      const choice = z.object({ id: z.string(), ordinal: z.number(), text: z.string(), usage: z.string().nullable() }).optional().parse(
        rows.prepare(`SELECT rowid AS ordinal, id, partial_text AS text, usage FROM generations WHERE ${filter} ${selection}`)
          .get(chatId, sessionId, ...args));
      if (!choice) return null;
      const neighbor = (previous: boolean) => z.string().optional().parse(rows.prepare(
        `SELECT id FROM generations WHERE ${filter} AND rowid ${previous ? '<' : '>'} ? ORDER BY rowid ${previous ? 'DESC' : 'ASC'} LIMIT 1`
      ).pluck().get(chatId, sessionId, choice.ordinal)) ?? null;
      const number = byNumber ? selected : z.number().parse(rows.prepare(
        `SELECT count(*) FROM generations WHERE ${filter} AND rowid <= ?`
      ).pluck().get(chatId, sessionId, choice.ordinal));
      const usage = choice.usage === null ? null : responseUsageSchema.strip().parse(JSON.parse(choice.usage));
      return { id: choice.id, text: choice.text, usage, number, previous: neighbor(true), next: neighbor(false) };
    })();
  }

  pins(chatId: string): PinList {
    const view = this.store.sqlite.transaction(() => {
      const { revision, sources, connection } = this.store.chatHeader(chatId);
      // Number surviving turns in Story order, then read prose only for pins.
      const ordinals = this.store.db.$with('ordinals').as(this.store.db.select({
        id: schema.turns.id,
        ordinal: sql<number>`row_number() OVER (ORDER BY ${schema.turns.position})`.as('ordinal'),
      }).from(schema.turns).where(eq(schema.turns.chatId, chatId)));
      const turns = this.store.db.with(ordinals).select({
        id: schema.turns.id, ordinal: ordinals.ordinal, user: schema.turns.userText, assistant: schema.turns.assistantText,
      }).from(schema.turns).innerJoin(ordinals, eq(ordinals.id, schema.turns.id))
        .where(and(eq(schema.turns.chatId, chatId), sql`${schema.turns.pinned} = 1`))
        .orderBy(asc(schema.turns.position)).all();
      return {
        revision, markerEnabled: Boolean(sources.prompt && hasPromptMarker(sources.prompt, 'pinned_messages')),
        hasConnection: Boolean(connection), turns,
      };
    })();
    return { ...view, turns: view.turns.map(turn => {
      const excerpts = pinnedExcerpts(turn.user, turn.assistant);
      return { ...turn, hasModelText: Boolean(excerpts.user || excerpts.assistant) };
    }) };
  }

  private generations(chatId: string, turnIds: string[] | undefined): StoryGeneration[] {
    // Combining the turn filter with the branch and ORDER BY lets SQLite walk
    // the entire branch in rowid order. Resolve the visible rowids by turn first.
    const visible = turnIds && this.store.db.select({ rowid: sql<number>`rowid` }).from(schema.generations)
      .where(inArray(schema.generations.turnId, turnIds));
    const selection = this.store.db.select({
      id: schema.generations.id, turnId: schema.generations.turnId, status: schema.generations.status,
      sourceRevision: schema.generations.sourceRevision, kind: schema.generationKind,
      requestAvailable: sql<number>`${schema.generations.request} IS NOT NULL`, usage: schema.generations.usage,
      partialText: sql<string>`CASE WHEN ${schema.generations.status} = 'succeeded' OR ${schema.generations.suggestionSession} IS NOT NULL THEN '' ELSE ${schema.generations.partialText} END`,
      reasoningText: sql<string>`substr(${schema.generations.reasoningText}, -2000)`,
      error: schema.generations.error, errorMessage: schema.generations.errorMessage, createdAt: schema.generations.createdAt, updatedAt: schema.generations.updatedAt,
    }).from(schema.generations).where(and(eq(schema.generations.chatId, chatId), visible && inArray(sql<number>`rowid`, visible)))
      .orderBy(desc(sql`${schema.generations}.rowid`));
    const rows = turnIds ? selection.all() : selection.limit(1).all();
    return rows.map(row => ({ ...row, requestAvailable: Boolean(row.requestAvailable) }));
  }
}
