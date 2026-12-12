import { isDeepStrictEqual } from 'node:util';
import type { Database } from 'better-sqlite3';
import { prefixTokens, type CacheSource } from '../core/cache-evidence.js';
import type { CacheKind, CacheObservation } from '../core/cache-learning.js';
import { modelText } from '../core/model-text.js';
import { countText } from '../core/tokens.js';
import type { RequestPreview, TokenUsage } from '../shared/contracts.js';
import type { InspectorSource } from '../shared/request-history.js';
import { requestSchema } from './backup-validation.js';

export type CacheAttempt = {
  connectionId: string;
  kind: CacheKind;
  request: RequestPreview;
  sourceTokens?: number;
};
type Measurement = {
  preset: string; revision: number; source: number; visible: number;
  estimatedInput: number; billedInput?: number; billedOutput?: number;
};
type Facts = {
  observation?: CacheObservation;
  predicted?: number | null;
  summary?: Measurement;
};
export type CacheEvent = {
  sequence: number; chat: string; source: InspectorSource; id: string; kind: CacheKind;
  started: number; finished: number | null; facts: Facts | null;
};
const historyLimit = 512;

// Bound by the Connection index. Only this local table supplies shared
// statistics. No request text, keys or prompt fingerprints are copied into it.
export function connectionEvents(db: Database, connection: string): CacheEvent[] {
  const rows = db.prepare<[string, number], Omit<CacheEvent, 'facts'> & { facts: string | null }>(`
    SELECT sequence, chat_id AS chat, source, attempt_id AS id, kind, started, finished, facts
    FROM cache_events WHERE connection_id=? ORDER BY sequence DESC LIMIT ?
  `).all(connection, historyLimit);
  return rows.map(row => ({ ...row, facts: row.facts && row.facts.length ? JSON.parse(row.facts) as Facts : null }));
}

export const cacheReports = (events: CacheEvent[]) => events.flatMap(event => event.facts?.observation ?? []);

// Both explicit resets and provider identity changes must invalidate retained
// prefixes from before the change. The caller owns the surrounding transaction.
export function clearConnectionCache(db: Database, id: string, revision: number, token: string) {
  db.prepare('DELETE FROM cache_events WHERE connection_id=?').run(id);
  db.prepare(`INSERT INTO cache_resets(connection_id,token,revision) VALUES(?,?,?)
    ON CONFLICT(connection_id) DO UPDATE SET token=excluded.token,revision=excluded.revision`)
    .run(id, token, revision);
}

type Header = Pick<RequestPreview, 'endpoint' | 'body'>;
export function matchesRequest(a: Header, b: Header) {
  const { messages: _a, ...left } = a.body;
  const { messages: _b, ...right } = b.body;
  return a.endpoint === b.endpoint && isDeepStrictEqual(left, right);
}

const sources = {
  generation: ['generations', 'request', '$', 'chat_id = @chat'],
  guidance: ['guidance_operations', 'request', '$', 'chat_id = @chat'],
  memory: ['context_steps', 'data', '$.request', 'EXISTS (SELECT 1 FROM context_jobs WHERE id=job_id AND chat_id=@chat)'],
} as const;

// Scope both the index and retained body to the current branch. Another chat
// can introduce an intervening call but never supply a matching prefix.
export function branchSources(db: Database, rows: CacheEvent[], chat: string, header: Header,
  source: InspectorSource, now: number): CacheSource[] {
  const [table, field, path, scope] = sources[source];
  const lookup = db.prepare<{ id: string; chat: string; remaining: number }, { endpoint: string; body: string; bytes: number }>(`
    SELECT json_extract(${field}, '${path}.endpoint') AS endpoint, json_extract(${field}, '${path}.body') AS body,
      octet_length(${field}) AS bytes FROM ${table}
    WHERE id=@id AND ${scope} AND octet_length(${field})<=@remaining`);
  const recent: CacheSource[] = [];
  let remaining = 8 * 1024 * 1024, inspected = 0;
  const intervening: CacheKind[] = [];
  for (const row of rows) {
    if (row.chat === chat && row.source === source && row.finished !== null && row.started <= now) {
      if (++inspected > 12 || recent.length >= 6) break;
      const prior = lookup.get({ id: row.id, chat, remaining });
      if (prior?.body) {
        remaining -= prior.bytes;
        const body = requestSchema.shape.body.parse(JSON.parse(prior.body));
        if (matchesRequest(header, { endpoint: prior.endpoint, body })) {
          recent.push({ messages: body.messages, kind: row.kind, age: now - row.started, intervening: [...intervening] });
        }
      }
    }
    intervening.unshift(row.kind);
    if (intervening.length >= 32) break;
  }
  return recent;
}

// Register once at dispatch. Interrupted or cancelled calls can disrupt reuse
// but never become warm sources, hits or measured misses.
export function beginCacheEvent(db: Database, chat: string, source: InspectorSource, id: string, attempt: CacheAttempt) {
  const { connectionId, kind, request } = attempt;
  const started = Date.now();
  const sequence = db.transaction(() => {
    const result = db.prepare(`INSERT INTO cache_events(connection_id,chat_id,source,attempt_id,kind,started)
      VALUES(?,?,?,?,?,?)`).run(connectionId, chat, source, id, kind, started);
    db.prepare(`DELETE FROM cache_events WHERE connection_id=? AND sequence <=
      (SELECT sequence FROM cache_events WHERE connection_id=? ORDER BY sequence DESC LIMIT 1 OFFSET ?)`)
      .run(connectionId, connectionId, historyLimit);
    return Number(result.lastInsertRowid);
  })();
  return (usage?: TokenUsage) => {
    // One observation per usage report. Older matching variants can win over
    // a recent divergent prompt. Prefer a same-kind source on equal lengths.
    const facts: Facts = {};
    if (usage?.cachedInputTokens !== undefined) {
      const rows = connectionEvents(db, connectionId).filter(row => row.sequence < sequence);
      const recent = branchSources(db, rows, chat, request, source, started);
      for (const prior of recent) {
        const prefix = prefixTokens(prior.messages, request.body.messages);
        const best = facts.observation;
        if (!prefix || best && (best.prefix > prefix || best.prefix === prefix && (best.previous === kind || prior.kind !== kind))) continue;
        facts.observation = { at: started, delayMs: prior.age, prefix, reads: usage.cachedInputTokens,
          kind, previous: prior.kind, intervening: prior.intervening };
      }
      // Compare with the actual dispatch's original decision. A non-fitting
      // candidate required further work outside the forecast.
      if (source === 'generation' && facts.observation && request.cacheForecast) {
        const chosen = request.cacheForecast.candidates[request.cacheForecast.chosen];
        if (chosen.fits) facts.predicted = chosen.cachedTokens;
      }
    }
    // Source lengths become quality observations only on a committed result.
    const pending = attempt.sourceTokens ? {
      source: attempt.sourceTokens, estimatedInput: request.budget.inputTokens,
      billedInput: usage?.inputTokens, billedOutput: usage?.outputTokens,
    } : undefined;
    db.prepare(`UPDATE cache_events SET finished=?, facts=? WHERE sequence=? AND attempt_id=? AND source=?
      AND chat_id=? AND connection_id=? AND finished IS NULL`)
      .run(Date.now(), JSON.stringify({ ...facts, pending }), sequence, id, source, chat, connectionId);
  };
}

// Inside the same transaction as approving and saving the generated node.
// A rejected candidate, repair, reuse or rolled-back write contributes no ratio.
export function acceptCacheSummary(db: Database, chat: string, connection: string, id: string,
  preset: { id: string; revision: number }, text: string) {
  db.prepare(`UPDATE cache_events SET facts=json_remove(json_set(facts,'$.summary',
    json_set(json_extract(facts,'$.pending'),'$.preset',?,'$.revision',?,'$.visible',?)), '$.pending')
    WHERE connection_id=? AND chat_id=? AND source='memory' AND attempt_id=? AND json_type(facts,'$.pending')='object'`)
    .run(preset.id, preset.revision, countText(modelText(text)), connection, chat, id);
}
