import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { learnCache } from '../src/core/cache-learning.js';
import { cacheEvidence, cacheableTokens, estimateCacheMatch, estimateCacheReads, prefixTokens, type CacheSample, type CacheSession } from '../src/core/cache-evidence.js';
import { contextPlan, summaryRequest } from '../src/core/context-plan.js';
import { cachePlan } from '../src/core/cache-plan.js';
import { assembleRequest } from '../src/core/prompt.js';
import { countText } from '../src/core/tokens.js';
import { cacheOrigin, readCacheEvidence } from '../src/persistence/cache-evidence.js';
import { Store } from '../src/persistence/store.js';
import { defaultContextPreset } from '../src/shared/context.js';
import type { Connection, Message } from '../src/shared/contracts.js';
import { compactPrompt } from './support/compact-prompt.js';
import { seedTranscript } from './support/transcript-fixture.js';

const system = (content: string): Message => ({ role: 'system', content });
const user = (content: string): Message => ({ role: 'user', content });
const messages = [system('You are helpful.'), user('Hello world!')];
const minute = 60_000;
const sample = (minutes: number, cachedInputTokens?: number): CacheSample => ({
  at: minutes * minute, messages, inputTokens: 18, cachedInputTokens, selection: 'current',
});

it('stops at the first changed role, partial summary or changed token boundary', () => {
  expect(prefixTokens(messages, messages)).toBe(18);
  expect(prefixTokens(messages, [...messages, user('Again')])).toBe(15);
  expect(prefixTokens(messages, [messages[0], system('Hello world!')])).toBe(8);
  expect(prefixTokens(messages, [user('You are helpful.'), messages[1]])).toBe(0);
  expect(prefixTokens([system('Hello world!'), messages[1]], [system('Hello world again!'), messages[1]])).toBe(6);
  expect(prefixTokens([system('a')], [system('and')])).toBe(4);
});

it('applies minimum lengths, block rounding and hypothetical prefix loss before estimating reads', () => {
  const rules = { minimum: 8, block: 4 };
  expect(cacheableTokens(7, rules)).toBe(0);
  expect(cacheableTokens(8, rules)).toBe(8);
  const evidence = cacheEvidence([sample(1, 8), sample(0)], [], rules, 2 * minute);
  expect(evidence.observations).toBe(1);
  expect(evidence.reuse).toBe(0.5);
  const estimate = estimateCacheReads(evidence, messages);
  expect(estimate(rules)).toBe(8);
  expect(estimate(rules, 11)).toBe(4);
  expect(estimate(rules, 7)).toBe(0);
});

it('separates missing reports, observed misses, elapsed-time buckets and expiry', () => {
  const samples = [sample(5), sample(4, 0), sample(1, 18), sample(0)];
  const evidence = cacheEvidence(samples, [], {}, 6 * minute);
  expect(evidence.observations).toBe(2);
  expect(evidence.reuse).toBe(1);
  expect(cacheEvidence(samples, [], {}, 8 * minute).reuse).toBe(0);
  expect(cacheEvidence(samples, [], { ttlMinutes: 1 }, 6 * minute).reuse).toBe(0);
  const unknown = cacheEvidence([sample(1), sample(0)], [], {}, 2 * minute);
  expect(unknown.observations).toBe(0);
  expect(unknown.reuse).toBeGreaterThan(0);
  const misses = cacheEvidence([sample(1, 0), sample(0)], [], {}, 2 * minute);
  expect(misses.futureReuse).toBe(0);
  expect(estimateCacheReads(misses, messages)()).toBe(0);
  expect(cacheEvidence([sample(1, 0), sample(0)], [], {}, 4 * minute).reuse).toBe(0);
});

it('considers older compatible prefixes but does not combine separate hits', () => {
  const latest = { ...sample(2), messages: [user('A different opening')] };
  const evidence = cacheEvidence([latest, sample(1), sample(0)], [], {}, 2 * minute);
  expect(estimateCacheReads(evidence, messages)()).toBeGreaterThan(12);
  expect(estimateCacheReads(evidence, messages)()).toBeLessThanOrEqual(18);
  expect(evidence.futureReuse).toBeLessThan(evidence.reuse);
  const pause = cacheEvidence([sample(80), sample(0)], [], {}, 81 * minute);
  expect(pause.continuation).toBeLessThan(evidence.continuation);
});

it('does not teach a short-lived cache that within-window reuse fails from misses outside its lifetime', () => {
  const rules = { ttlMinutes: 0.5 };
  const samples = [sample(1, 0), sample(0)];
  const evidence = cacheEvidence(samples, [], rules, 1.1 * minute);
  expect(evidence.observations).toBe(0);
  expect(estimateCacheReads(evidence, messages)(rules)).toBeGreaterThan(0);
  expect(evidence.futureReuse).toBe(0);
});

const connection: Connection = { name: 'Story', endpoint: 'http://localhost:1234/v1', model: 'story',
  contextWindow: 32_000, maxOutputTokens: 1_000, customParameters: { provider: { order: ['first'] } } };

function fixture(filename: string) {
  const store = new Store(filename);
  const connectionId = store.saveLibrary(store.libraryRevision(), 'connections', connection, undefined, 'test-secret');
  const promptId = store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt);
  const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts', {
    ...defaultContextPreset, minTail: 0, batchSize: 1, promotionGroup: 2, retainedPerLevel: 0,
  });
  const chat = store.createChat({ title: 'Memory', connectionId, promptId, characterId: null, personaId: null,
    contextPresetId, memoryMode: 'cache', targetInputTokens: 20_000 });
  return { store, chat, connectionId, contextPresetId };
}

it('uses only compatible retained requests after reopening and excludes branch copies, changed keys and imported attempts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ore-cache-history-'));
  const filename = join(directory, 'db.sqlite');
  const f = fixture(filename);
  let store = f.store;
  try {
    const now = Date.now() + 10_000;
    const state = () => store.engineSnapshot(f.chat);
    const read = (chat: string = f.chat) => readCacheEvidence(store.sqlite, store.engineSnapshot(chat), null, now);
    const send = (stamped: boolean, at: number, cachedInputTokens?: number) => {
      const { id } = store.begin(state().revision, randomUUID(), 'Hello', f.chat);
      const { settings, turns, sources, context } = state();
      const request = assembleRequest(connection, settings, turns, sources, context);
      store.saveRequest(id, { ...request, recordedAt: new Date(at).toISOString(),
        cacheOrigin: stamped ? cacheOrigin(store.sqlite, f.chat, id) : undefined });
      store.finish(id, 'succeeded', 'Hello', null, { inputTokens: 1000, outputTokens: 20, totalTokens: 1020, cachedInputTokens });
      return request.body.messages;
    };
    send(false, now - 3000);
    send(true, now - 2000);
    expect(read().observations).toBe(0);
    const last = send(true, now - 1000, 0);
    expect(read()).toMatchObject({ observations: 1, reuse: 0, growthTokens: 10, storyOutputTokens: 20 });
    expect(estimateCacheReads(read(), last)()).toBe(0);
    const stable = read();
    expect(JSON.stringify(stable)).not.toContain('test-secret');
    expect(stable.recent).toHaveLength(3);
    store.close();
    store = new Store(filename);
    expect(read()).toEqual(stable);
    for (const change of [{ model: 'another' }, { endpoint: 'http://localhost:4321/v1' }, { customParameters: {} }]) {
      const different = { ...state(), connection: { ...connection, ...change } };
      expect(readCacheEvidence(store.sqlite, different, null, now).recent).toHaveLength(0);
    }
    const copy = { name: 'Alternate', requestId: randomUUID(), revision: state().revision };
    const source = store.forkSource(f.chat, copy);
    const destination = store.commitBranch(f.chat, copy, source, source.snapshot.context);
    expect(read(destination).recent).toHaveLength(0);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now - 500);
    store.saveLibrary(store.libraryRevision(), 'connections', connection, f.connectionId, 'another-test-secret');
    expect(read().recent).toHaveLength(0);
    send(true, now);
    expect(read().recent).toHaveLength(1);
    store.sqlite.prepare('UPDATE dataset_state SET epoch = ? WHERE id=1').run(randomUUID());
    expect(read().recent).toHaveLength(0);
  } finally {
    vi.useRealTimers();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('learns successful summary compression and billed output separately for extractions and promotions', () => {
  const { store, chat, contextPresetId } = fixture(':memory:');
  try {
    const state = () => store.engineSnapshot(chat);
    const prose = { user: 'The river is rising. '.repeat(20), assistant: 'The ferryman ties off the boat. '.repeat(10), complete: true };
    seedTranscript(store, state().revision, chat, [prose, prose]);
    const first = 'The river rose. The ferryman tied off his boat.';
    const parent = 'The boat is moored.';
    for (const text of [first, first, parent]) {
      const { job } = store.contexts.begin(chat, state().revision, randomUUID(), 'step');
      const snapshot = state();
      const plan = contextPlan(snapshot);
      if (!plan.next) throw new Error('Test requires an eligible operation');
      const { request, prior } = summaryRequest(snapshot, plan.next, connection);
      const outputTokens = countText(text) * plan.next.level;
      request.response = { usage: { inputTokens: 500, outputTokens, totalTokens: outputTokens + 500 } };
      const step = store.contexts.beginStep(job.id, plan.next, request, plan.inputTokens);
      store.contexts.completeStep(step, text, prior);
      store.contexts.finish(job.id, 'succeeded');
    }
    const evidence = readCacheEvidence(store.sqlite, state(), connection);
    expect(evidence.storyOutputTokens).toBe(countText(prose.assistant));
    expect(evidence.extractionRatio).toBeCloseTo(countText(first) / (countText(prose.user) + countText(prose.assistant)));
    expect(evidence.promotionRatio).toBeCloseTo(countText(parent) / (2 * countText(first)));
    expect(evidence.extractionOutputFactor).toBe(1);
    expect(evidence.promotionOutputFactor).toBe(2);
    expect(readCacheEvidence(store.sqlite, state(), { ...connection, model: 'unrelated' }).extractionRatio).toBeUndefined();
    const preset = store.contextPreset(contextPresetId);
    if (!preset) throw new Error('Missing memory preset');
    store.saveLibrary(store.libraryRevision(), 'contexts', { ...preset, summaryTokens: 200 }, contextPresetId);
    expect(readCacheEvidence(store.sqlite, state(), connection).extractionRatio).toBeUndefined();
  } finally { store.close(); }
});

it('projects disruption and memory reuse on the first preparation after upgrading an active chat', () => {
  const { store, chat, connectionId } = fixture(':memory:');
  try {
    const profile = { ...connection, pricing: { endpoint: connection.endpoint, model: connection.model, input: 2, cached: 0.1, output: 5 } };
    store.saveLibrary(store.libraryRevision(), 'connections', profile, connectionId);
    const state = () => store.engineSnapshot(chat);
    const long = 'The ferryman returns to the village. '.repeat(60);
    seedTranscript(store, state().revision, chat, [{ user: long, assistant: long, complete: true }]);
    const { id } = store.begin(state().revision, randomUUID(), long, chat);
    const { settings, turns, sources, context } = state();
    const request = assembleRequest(profile, settings, turns, sources, context);
    store.saveRequest(id, { ...request, cacheOrigin: cacheOrigin(store.sqlite, chat, id), recordedAt: new Date().toISOString() });
    store.finish(id, 'succeeded', long, null, null);
    const plan = cachePlan(state(), profile, readCacheEvidence(store.sqlite, state(), profile))!;
    expect(plan.candidates[0].cachedTokens).toBeGreaterThan(0);
    expect(plan.candidates[1]).toMatchObject({ sharedConnection: true, memoryCachedTokens: 0 });
    expect(plan.candidates[2].memoryCachedTokens).toBeGreaterThan(0);
    expect(store.sqlite.prepare('SELECT count(*) FROM cache_events').pluck().get()).toBe(0);
  } finally { store.close(); }
});

it('prices the actual prompt variant at its matching length and rechecks eligibility after a replacement', () => {
  const now = 10 * minute;
  const long = [system('A lighthouse. '.repeat(500))];
  const prefix = prefixTokens(long, long);
  const model = learnCache(Array.from({ length: 30 }, (_, index) => ({
    at: now, delayMs: 100, previous: 'story' as const, kind: 'impersonate' as const, intervening: [],
    prefix: index < 20 ? 32 : prefix, reads: index < 20 ? 0 : prefix,
  })), {}, now);
  const session: CacheSession = { kind: 'impersonate', shared: true, memoryDuration: 100,
    story: { model, recent: [{ messages: long, kind: 'story', age: 500, intervening: [] }] },
    memory: { model, recent: [] } };
  const estimate = estimateCacheMatch(cacheEvidence([], [], {}, now, session), long);
  expect(estimate().matchingTokens).toBe(prefix);
  expect(estimate().reads.expected).toBeGreaterThan(0.95 * prefix);
  expect(estimate({}, 32).reads.expected).toBeLessThan(4);
  expect(estimate({}, 32, ['summary']).reads.expected).toBeLessThanOrEqual(estimate({}, 32).reads.expected);
  expect(estimate({}, 0).reads).toEqual({ low: 0, expected: 0, high: 0 });
});

it('uses Send intervals for future growth and the actual preceding task for the first projected Send', () => {
  const now = 4 * minute;
  const model = learnCache(Array.from({ length: 25 }, () => ({
    at: now, delayMs: 3 * minute, previous: 'continue' as const, kind: 'story' as const, intervening: [],
    prefix: 2000, reads: 0,
  })), {}, now);
  const history = { model, recent: [] };
  const session: CacheSession = { kind: 'continue', shared: true, memoryDuration: 500, story: history, memory: history };
  const evidence = cacheEvidence([sample(3), { ...sample(2), kind: 'impersonate', messages: [user('new')], outputTokens: 5000 },
    { ...sample(1), kind: 'regenerate' }, sample(0)], [], {}, now, session);
  expect(evidence.intervalMs).toBe(3 * minute);
  expect(evidence.storyOutputTokens).toBe(0);
  expect(evidence.continuation).toBeCloseTo(20 / 21);
  expect(evidence.futureSuffix).toBe(0);
  expect(evidence.futureAfter!([], 2000, 'story')).toMatchObject({ expected: 0.8 });
  expect(evidence.futureAfter!([], 2000, 'continue')).toMatchObject({ expected: expect.closeTo(0.059, 2) });
});
