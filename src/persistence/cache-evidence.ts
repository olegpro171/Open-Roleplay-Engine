import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import { cacheEvidence, type CacheEvidence, type CacheSample } from '../core/cache-evidence.js';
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
function cacheScope(db: Database, chatId: string) {
  const epoch = datasetEpoch(db);
  const identity = db.prepare<[string], { id: string; revision: number; changed: string | null }>(`
    SELECT c.id, c.revision, coalesce(c.updated_at, c.created_at) AS changed
      FROM chats b JOIN chat_groups g ON b.group_id=g.id
      JOIN connections c ON c.id=coalesce(json_extract(g.settings,'$.connectionId'),'main') WHERE b.id=?
  `).get(chatId);
  const stamp = (generationId: string) => createHash('sha256')
    .update(JSON.stringify([epoch, chatId, generationId, identity?.id, identity?.revision])).digest('hex');
  return { stamp, epoch, changed: Date.parse(identity?.changed ?? '') };
}

export function cacheOrigin(db: Database, chatId: string, generationId: string): string {
  return cacheScope(db, chatId).stamp(generationId);
}

function compatible(connection: Connection | null) {
  if (!connection) return () => false;
  const request = chatCompletionRequest(connection, []);
  const { messages: _messages, ...options } = request.body;
  return (endpoint: string, body: z.infer<typeof requestSchema.shape.body>) => {
    const { messages: _history, ...previous } = body;
    return endpoint === request.endpoint && isDeepStrictEqual(previous, options);
  };
}

type GenerationRow = {
  id: string; turnId: string | null; lastId: string | null; origin: string | null;
  endpoint: string; at: string; body: string; selection: string | null;
  inputTokens: number; reads: number | null; outputTokens: number | null;
};

function storySamples(db: Database, snapshot: EngineSnapshot, now: number) {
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
  let remaining = 16 * 1024 * 1024;
  for (const { id, status, bytes } of latest) {
    if (status !== 'succeeded' || !bytes) continue;
    remaining -= bytes;
    if (remaining < 0) break;
    const row = details.get(id);
    if (!row?.at) continue;
    const at = Date.parse(row.at);
    if (!Number.isFinite(at) || at > now) continue;
    if (row.origin !== null) {
      if (row.origin !== scope.stamp(row.id)) continue;
    } else {
      // Pre-mode history has no stamp. Copied generation bodies retain their
      // original coverage IDs. Imported requests may have kept those IDs too.
      if (scope.epoch !== 'initial' || !row.turnId || row.lastId !== row.turnId || !(at >= scope.changed)) continue;
    }
    const body = requestSchema.shape.body.parse(JSON.parse(row.body));
    if (!matches(row.endpoint, body)) continue;
    samples.push({ at, messages: body.messages, inputTokens: row.inputTokens,
      outputTokens: row.turnId ? row.outputTokens ?? undefined : undefined,
      cachedInputTokens: row.reads ?? undefined, selection: row.selection ?? '' });
  }
  return samples;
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

function memoryStatistics(db: Database, { context }: EngineSnapshot, connection: Connection | null) {
  if (!connection || !context.preset || !context.summaries.length) return {};
  const matches = compatible(connection);
  const results = new Map(context.summaries.map(node => [refKey(node), node]));
  const attempts = db.prepare<[string, number], MemoryRow>(`
    SELECT json_extract(data,'$.result.id') AS id, json_extract(data,'$.result.revision') AS revision,
      json_extract(data,'$.request.endpoint') AS endpoint, json_extract(data,'$.request.body') AS body,
      json_extract(data,'$.request.response.usage.outputTokens') AS billed
    FROM (SELECT data FROM context_steps WHERE job_id=? ORDER BY rowid DESC LIMIT ?)
    WHERE json_extract(data,'$.status')='saved' AND json_extract(data,'$.operation.repair') IS NULL
  `);
  const extraction = { source: 0, visible: 0, measured: 0, billed: 0 };
  const promotion = { ...extraction };
  let remaining = 16;
  // Also bound lookups when recent jobs only reused saved work or failed.
  for (const job of context.jobs.slice(0, 32)) {
    if (!remaining) break;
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

export function readCacheEvidence(db: Database, snapshot: EngineSnapshot, memoryConnection: Connection | null, now = Date.now()): CacheEvidence {
  const samples = storySamples(db, snapshot, now);
  return { ...cacheEvidence(samples, snapshot.turns, snapshot.connection?.pricing ?? {}, now),
    ...memoryStatistics(db, snapshot, memoryConnection) };
}
