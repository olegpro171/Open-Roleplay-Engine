import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { learnCache } from '../core/cache-learning.js';
import { AppError } from '../core/errors.js';
import type { CacheStatistics } from '../shared/cache-statistics.js';
import { message } from '../shared/localization.js';
import { datasetEpoch } from './backup-store.js';
import { cacheReports, clearConnectionCache, connectionEvents, type CacheEvent } from './cache-events.js';
import type { Store } from './store.js';

// Older branches may seed the first estimate without any indexed attempts.
// Check for potential sources without loading their requests or exposing text.
function hasLegacyHistory(db: Database, id: string) {
  return Boolean(db.prepare(`
    SELECT 1 FROM chat_groups g JOIN chats b ON b.group_id=g.id
    LEFT JOIN library p ON p.id=json_extract(g.settings,'$.contextPresetId')
    WHERE (coalesce(json_extract(g.settings,'$.connectionId'),'main')=@id AND EXISTS (
      SELECT 1 FROM generations WHERE chat_id=b.id AND status='succeeded' AND request IS NOT NULL
    )) OR (coalesce(json_extract(p.data,'$.connectionId'),json_extract(g.settings,'$.connectionId'),'main')=@id AND EXISTS (
      SELECT 1 FROM context_jobs WHERE chat_id=b.id
    )) LIMIT 1
  `).get({ id }));
}

function accuracy(events: CacheEvent[]): CacheStatistics['accuracy'] {
  let count = 0, signed = 0, absolute = 0;
  for (const { source, facts } of events) {
    if (source !== 'generation' || !facts?.observation || facts.predicted == null) continue;
    const error = facts.predicted - facts.observation.reads;
    count++;
    signed += error;
    absolute += Math.abs(error);
  }
  if (count) return { count, meanAbsoluteError: Math.round(absolute / count), bias: Math.round(signed / count) };
}

type Identity = { revision: number; receipt: string | null; resetRevision: number | null };
function snapshot(db: Database, id: string) {
  const identity = db.prepare<[string], Identity>(`
    SELECT c.revision, r.token AS receipt, r.revision AS resetRevision FROM connections c
    LEFT JOIN cache_resets r ON r.connection_id=c.id WHERE c.id=?
  `).get(id);
  if (!identity) throw new AppError(404, 'item_not_found', message('errors.connection_not_found'));
  const events = connectionEvents(db, id);
  const epoch = datasetEpoch(db);
  const canReset = events.length > 0 || (!identity.receipt && epoch === 'initial' && hasLegacyHistory(db, id));
  const token = createHash('sha256').update(JSON.stringify([epoch, id, identity, events, canReset])).digest('hex');
  return { ...identity, events, token, canReset };
}

export function cacheStatistics(store: Store, id: string): CacheStatistics {
  const { revision, events, token, canReset } = snapshot(store.sqlite, id);
  const pricing = store.connection(id).pricing;
  const model = learnCache(cacheReports(events), pricing ?? {}, Date.now());
  return {
    connectionRevision: revision, token, canReset,
    attempts: events.length, observations: model.observations,
    summaries: events.filter(event => event.facts?.summary).length, accuracy: accuracy(events),
    minimum: pricing?.minimum === undefined ? model.rules.minimum : undefined,
    block: pricing?.block === undefined ? model.rules.block : undefined,
  };
}

export function resetCacheStatistics(store: Store, id: string, token: string, hasActiveWork: () => boolean) {
  const db = store.sqlite;
  return db.transaction(() => {
    const state = snapshot(db, id);
    // A lost acknowledgement must never let a retry erase newer observations.
    if (state.receipt === token && state.resetRevision === state.revision) return cacheStatistics(store, id);
    if (state.token !== token) throw new AppError(409, 'revision_conflict', message('errors.cache_statistics_changed'));
    store.ensureIdle();
    if (hasActiveWork()) throw new AppError(409, 'data_management_busy', message('errors.wait_for_other_saves_uploads_responses_and_memory'));
    if (state.canReset) clearConnectionCache(db, id, state.revision, token);
    return cacheStatistics(store, id);
  }).immediate();
}
