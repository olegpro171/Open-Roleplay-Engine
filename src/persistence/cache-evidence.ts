import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import { cacheEvidence, prefixTokens, storyKind, type CacheEvidence, type CacheSample, type CacheSource } from '../core/cache-evidence.js';
import { learnCache, type CacheObservation } from '../core/cache-learning.js';
import { branchSources, cacheReports, connectionEvents, matchesRequest, type CacheEvent } from './cache-events.js';
import { chatCompletionRequest } from '../core/chat-completion.js';
import { summarySourceSize } from '../core/context-plan.js';
import { countText } from '../core/tokens.js';
import { modelText } from '../core/model-text.js';
import type { Connection, EngineSnapshot } from '../shared/contracts.js';
import { refKey } from '../shared/context.js';
import { requestSchema } from './backup-validation.js';
import { datasetEpoch } from './backup-store.js';

// Neither keys nor their digests belong in retained requests. A Connection edit
// (including a key change) advances the revision. A branch copy has fresh IDs
// and a portable import advances the dataset epoch.
function cacheScope(db: Database, chatId: string, connectionId?: string) {
  const epoch = datasetEpoch(db);
  const identity = db.prepare<[string | null, string], { id: string; revision: number; changed: string | null; reset: string | null }>(`
    SELECT c.id, c.revision, coalesce(c.updated_at, c.created_at) AS changed, r.token AS reset
      FROM chats b JOIN chat_groups g ON b.group_id=g.id
      JOIN connections c ON c.id=coalesce(?,json_extract(g.settings,'$.connectionId'),'main')
      LEFT JOIN cache_resets r ON r.connection_id=c.id WHERE b.id=?
  `).get(connectionId ?? null, chatId);
  const stamp = (operationId: string) => {
    const scope = [epoch, chatId, operationId, identity?.id, identity?.revision];
    // Preserve pre-reset stamps on untouched Connections. Future dispatches
    // get a new scope even when the Connection revision itself didn't change.
    if (identity?.reset) scope.push(identity.reset);
    return createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  };
  return { stamp, epoch, reset: identity?.reset, changed: Date.parse(identity?.changed ?? '') };
}

export function cacheOrigin(db: Database, chatId: string, operationId: string, connectionId?: string): string {
  return cacheScope(db, chatId, connectionId).stamp(operationId);
}

function compatible(connection: Connection | null) {
  if (!connection) return () => false;
  const request = chatCompletionRequest(connection, []);
  return (endpoint: string, body: z.infer<typeof requestSchema.shape.body>) => matchesRequest(request, { endpoint, body });
}

type GenerationRow = {
  id: string; turnId: string | null; lastId: string | null; origin: string | null;
  endpoint: string; at: string; body: string; selection: string | null;
  inputTokens: number; reads: number | null; outputTokens: number | null;
};

function storySamples(db: Database, snapshot: EngineSnapshot, now: number, events: CacheEvent[]) {
  const scope = cacheScope(db, snapshot.id);
  const matches = compatible(snapshot.connection);
  // Read by indexed branch/rowid, bounding both history depth and resident data.
  // Exclude the current pending generation, failures and advice calls.
  const latest = db.prepare<[string], { id: string; status: string; bytes: number | null }>(`
    SELECT id, status, octet_length(request) AS bytes FROM generations
    WHERE chat_id=? ORDER BY rowid DESC LIMIT 18
  `).all(snapshot.id);
  const details = db.prepare<[string], GenerationRow>(`
    SELECT id, turn_id AS turnId, json_extract(request,'$.coverage[#-1].turnId') AS lastId,
      json_extract(request,'$.cacheOrigin') AS origin, json_extract(request,'$.endpoint') AS endpoint,
      json_extract(request,'$.recordedAt') AS at, json_extract(request,'$.body') AS body,
      json_extract(request,'$.context.selected') AS selection, json_extract(request,'$.budget.inputTokens') AS inputTokens,
      coalesce(json_extract(usage,'$.outputTokens'),json_extract(request,'$.response.usage.outputTokens')) AS outputTokens,
      coalesce(json_extract(usage,'$.cachedInputTokens'),json_extract(request,'$.response.usage.cachedInputTokens')) AS reads
    FROM generations WHERE id=?
  `);
  const samples: CacheSample[] = [];
  const recent: CacheSource[] = [];
  let remaining = 16 * 1024 * 1024;
  for (const { id, status, bytes } of latest) {
    if (status !== 'succeeded' || !bytes) continue;
    remaining -= bytes;
    if (remaining < 0) break;
    const row = details.get(id);
    if (!row?.at) continue;
    const at = Date.parse(row.at);
    if (!Number.isFinite(at) || at > now) continue;
    const index = events.findIndex(event => event.source === 'generation' && event.id === id && event.chat === snapshot.id);
    const event = events[index];
    if (event) {
      if (event.finished === null) continue;
    } else if (row.origin !== null) {
      if (row.origin !== scope.stamp(row.id)) continue;
    } else {
      // Pre-mode history has no stamp. Copied generation bodies retain their
      // original coverage IDs. Imported requests may have kept those IDs too.
      if (scope.reset || scope.epoch !== 'initial' || !row.turnId || row.lastId !== row.turnId || !(at >= scope.changed)) continue;
    }
    const body = requestSchema.shape.body.parse(JSON.parse(row.body));
    if (!matches(row.endpoint, body)) continue;
    const since = index >= 0 ? events.slice(0, index) : events.filter(event => event.started >= at);
    if (since.length < 32) recent.push({ age: now - (event?.started ?? at), kind: event?.kind ?? 'story',
      intervening: since.reverse().map(event => event.kind), messages: body.messages });
    samples.push({ at, kind: event?.kind, messages: body.messages, inputTokens: row.inputTokens,
      outputTokens: row.turnId ? row.outputTokens ?? undefined : undefined,
      cachedInputTokens: row.reads ?? undefined, selection: row.selection ?? '' });
  }
  return { samples, recent };
}

const memoryPayload = z.object({ sources: z.array(z.union([
  z.object({ user: z.string(), assistant: z.string() }), z.object({ text: z.string() }),
])) });

function sourceSize(payload: string): number {
  // Older or imported attempts may predate structured source payloads.
  let decoded: unknown;
  try { decoded = JSON.parse(payload); } catch { return 0; }
  const parsed = memoryPayload.safeParse(decoded);
  if (!parsed.success) return 0;
  return summarySourceSize(parsed.data.sources);
}

type MemoryRow = { id: string; revision: number; endpoint: string | null; body: string | null; billed: number | null };

function legacyMemoryStatistics(db: Database, { context }: EngineSnapshot, connection: Connection | null, id: string) {
  if (!connection || !context.preset || !context.summaries.length) return {};
  // Unindexed, pre-upgrade jobs lack a durable credential scope. Never
  // reconstruct cleared observations from an old job or portable import.
  if (datasetEpoch(db) !== 'initial') return {};
  const identity = db.prepare<[string], { changed: string | null }>(
    `SELECT updated_at AS changed FROM connections WHERE id=?
      AND NOT EXISTS (SELECT 1 FROM cache_resets WHERE connection_id=connections.id)`).get(id);
  if (!identity) return {};
  const matches = compatible(connection);
  const results = new Map(context.summaries.map(node => [refKey(node), node]));
  const attempts = db.prepare<[string, number], MemoryRow>(`
    SELECT json_extract(data,'$.result.id') AS id, json_extract(data,'$.result.revision') AS revision,
      json_extract(data,'$.request.endpoint') AS endpoint, json_extract(data,'$.request.body') AS body,
      json_extract(data,'$.request.response.usage.outputTokens') AS billed
    FROM (SELECT data FROM context_steps WHERE job_id=? ORDER BY rowid DESC LIMIT ?)
    WHERE json_extract(data,'$.status')='saved' AND json_extract(data,'$.operation.repair') IS NULL
      AND json_type(data,'$.request.cacheOrigin') IS NULL
  `);
  const extraction = { source: 0, visible: 0, measured: 0, billed: 0 };
  const promotion = { ...extraction };
  let remaining = 16;
  // Also bound lookups when recent jobs only reused saved work or failed.
  for (const job of context.jobs.slice(0, 32)) {
    if (!remaining) break;
    if (identity.changed && job.createdAt <= identity.changed) continue;
    if (job.config.id !== context.preset.id || job.config.revision !== context.preset.revision) continue;
    for (const row of attempts.iterate(job.id, remaining)) {
      remaining--;
      const node = results.get(refKey(row));
      if (!node?.approved || node.manual || !row.endpoint || !row.body) continue;
      const body = requestSchema.shape.body.parse(JSON.parse(row.body));
      if (!matches(row.endpoint, body)) continue;
      const source = sourceSize(body.messages.at(-1)?.content ?? '');
      const visible = countText(modelText(node.text));
      if (!source || !visible) continue;
      const stats = node.level === 1 ? extraction : promotion;
      stats.source += source;
      stats.visible += visible;
      if (row.billed) {
        stats.measured += visible;
        stats.billed += row.billed;
      }
    }
  }
  return {
    extractionRatio: extraction.source ? extraction.visible / extraction.source : undefined,
    promotionRatio: promotion.source ? promotion.visible / promotion.source : undefined,
    extractionOutputFactor: extraction.measured ? extraction.billed / extraction.measured : undefined,
    promotionOutputFactor: promotion.measured ? promotion.billed / promotion.measured : undefined,
  };
}

function measuredSummaries(events: CacheEvent[], { context }: EngineSnapshot, now: number) {
  const totals = () => ({ source: 0, visible: 0, input: 0, billedInput: 0, output: 0, billedOutput: 0 });
  const extraction = totals(), promotion = totals();
  for (const event of events) {
    const row = event.facts?.summary;
    if (!row || row.preset !== context.preset?.id || row.revision !== context.preset.revision) continue;
    const stats = event.kind === 'summary' ? extraction : promotion;
    const weight = 2 ** (-Math.max(0, now - event.started) / 604_800_000);
    stats.source += weight * row.source;
    stats.visible += weight * row.visible;
    if (row.billedInput) {
      stats.input += weight * row.estimatedInput;
      stats.billedInput += weight * row.billedInput;
    }
    if (row.billedOutput) {
      stats.output += weight * row.visible;
      stats.billedOutput += weight * row.billedOutput;
    }
  }
  if (!extraction.source && !promotion.source) return;
  return {
    extractionRatio: extraction.source ? extraction.visible / extraction.source : undefined,
    promotionRatio: promotion.source ? promotion.visible / promotion.source : undefined,
    extractionOutputFactor: extraction.output ? extraction.billedOutput / extraction.output : undefined,
    promotionOutputFactor: promotion.output ? promotion.billedOutput / promotion.output : undefined,
    extractionInputFactor: extraction.input ? extraction.billedInput / extraction.input : undefined,
    promotionInputFactor: promotion.input ? promotion.billedInput / promotion.input : undefined,
  };
}

// The first forecast after an upgrade can use earlier branch reports as a
// starting estimate. No fabricated cross-request history is saved or shared.
function priorReports(samples: CacheSample[]): CacheObservation[] {
  const result: CacheObservation[] = [];
  for (let i = 1; i < samples.length; i++) {
    const next = samples[i - 1], previous = samples[i];
    if (next.cachedInputTokens === undefined) continue;
    result.push({ at: next.at, delayMs: next.at - previous.at, reads: next.cachedInputTokens,
      prefix: prefixTokens(previous.messages, next.messages), kind: next.kind ?? 'story',
      previous: previous.kind ?? 'story', intervening: [] });
  }
  return result;
}

export function readCacheEvidence(db: Database, snapshot: EngineSnapshot, memoryConnection: Connection | null, now = Date.now()): CacheEvidence {
  const storyId = snapshot.settings.connectionId ?? 'main';
  const memoryId = snapshot.context.preset?.connectionId ?? storyId;
  const shared = memoryId === storyId;
  const events = connectionEvents(db, storyId);
  const memoryEvents = shared ? events : connectionEvents(db, memoryId);
  const { samples, recent } = storySamples(db, snapshot, now, events);
  const rules = snapshot.connection?.pricing ?? {};
  const storyModel = learnCache(events.length ? cacheReports(events) : priorReports(samples), rules, now);
  const durations = memoryEvents.flatMap(event => event.source === 'memory' && event.finished !== null
    ? [Math.max(0, event.finished - event.started)] : []).slice(0, 24).sort((a, b) => a - b);
  const session = {
    kind: storyKind(snapshot.turnInstruction), shared,
    story: { recent, model: storyModel },
    memory: { model: shared ? storyModel : learnCache(cacheReports(memoryEvents), memoryConnection?.pricing ?? {}, now),
      recent: memoryConnection ? branchSources(db, memoryEvents, snapshot.id, chatCompletionRequest(memoryConnection, []), 'memory', now) : [] },
    memoryDuration: durations[Math.floor(durations.length / 2)] ?? 0,
  };
  const haveSession = memoryConnection || events.length || memoryEvents.length;
  return { ...cacheEvidence(samples, snapshot.turns, rules, now, haveSession ? session : undefined),
    ...(measuredSummaries(memoryEvents, snapshot, now) ?? legacyMemoryStatistics(db, snapshot, memoryConnection, memoryId)) };
}
