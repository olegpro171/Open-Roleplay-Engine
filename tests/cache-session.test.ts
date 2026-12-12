import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { estimateCacheReads, prefixTokens } from '../src/core/cache-evidence.js';
import { cachePlan } from '../src/core/cache-plan.js';
import { countText } from '../src/core/tokens.js';
import { readCacheEvidence } from '../src/persistence/cache-evidence.js';
import { connectionEvents } from '../src/persistence/cache-events.js';
import { Store } from '../src/persistence/store.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import { defaultContextPreset } from '../src/shared/context.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import { compactPrompt } from './support/compact-prompt.js';
import { seedTranscript } from './support/transcript-fixture.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const finish of cleanup.splice(0)) await finish(); });
const summary = 'Lina kept the map.';
const story = { name: 'Story', endpoint: 'http://localhost:1234/v1', model: 'test',
  contextWindow: 32_000, maxOutputTokens: 1000, customParameters: {} };
const prices = { model: story.model, endpoint: story.endpoint, input: 2, output: 4, cached: 0.1 };
function fixture(separate = false) {
  const directory = mkdtempSync(join(tmpdir(), 'ore-session-'));
  const file = join(directory, 'test.sqlite');
  let store = new Store(file);
  const connectionId = store.saveLibrary(store.libraryRevision(), 'connections', story, undefined, 'synthetic-key');
  const memoryId = separate ? store.saveLibrary(store.libraryRevision(), 'connections', { ...story, name: 'Memory' }) : connectionId;
  const promptId = store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt);
  const config = { ...defaultContextPreset, minTail: 1, batchSize: 2, promotionGroup: 2, retainedPerLevel: 0,
    connectionId: separate ? memoryId : null };
  const preset = store.saveLibrary(store.libraryRevision(), 'contexts', config);
  const create = (contextPresetId = preset, id = connectionId) => {
    const chat = store.createChat({ title: 'Map', connectionId: id, promptId, contextPresetId,
      characterId: null, personaId: null, targetInputTokens: 20_000, memoryMode: 'cache' });
    seedTranscript(store, store.snapshot(chat).revision, chat, Array.from({ length: 5 }, (_, i) => ({
      user: 'Show me the map. '.repeat(25), assistant: 'The river runs west. '.repeat(25) + i, complete: true,
    })));
    return chat;
  };
  const chat = create();
  const calls: RequestPreview[] = [];
  let reads: number | undefined;
  const start = () => new GenerationCoordinator(store, { async stream(request, _key, _signal, send) {
    calls.push(request);
    const text = request.body.messages.at(-1)?.content.includes('"sources":') ? summary : 'The river runs west.';
    send(text);
    const inputTokens = request.budget.inputTokens, outputTokens = countText(text) * 2;
    return { finishReason: 'stop', usage: { inputTokens, outputTokens, cachedInputTokens: reads, totalTokens: inputTokens + outputTokens } };
  } });
  let coordinator = start();
  const idle = () => expect.poll(() => coordinator.hasActiveWork(), { interval: 10 }).toBe(false);
  const snapshot = (id = chat) => store.engineSnapshot(id);
  const evidence = (id = chat) => readCacheEvidence(store.sqlite, snapshot(id), store.connection(memoryId));
  cleanup.push(async () => { await coordinator.shutdown(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { create, chat, connectionId, memoryId, calls, evidence, snapshot, config, preset,
    get store() { return store; },
    async restart() { await coordinator.shutdown(); store.close(); store = new Store(file); coordinator = start(); },
    async send(id = chat, cached?: number) {
      reads = cached;
      const { generationId } = coordinator.start(snapshot(id).revision, randomUUID(), 'A private story message.', id);
      await idle();
      expect(store.generation(generationId)?.status).toBe('succeeded');
    },
    async step(cached?: number) {
      reads = cached;
      coordinator.context.start(chat, snapshot().revision, randomUUID(), 'step');
      await idle();
      expect(snapshot().context.jobs[0].status).toBe('succeeded');
    },
    events(id = connectionId) { return connectionEvents(store.sqlite, id); },
    price() {
      for (const id of new Set([connectionId, memoryId])) {
        store.saveLibrary(store.libraryRevision(), 'connections', { ...store.connection(id), pricing: prices }, id);
      }
    },
  };
}

it('shares numeric learning across chats after restart while keeping matching prompts, growth and pacing branch-local', async () => {
  const f = fixture();
  await f.send();
  await f.step();
  await f.send(f.chat, 0);
  await f.step(500);
  expect(f.events().map(event => event.kind)).toEqual(['summary', 'story', 'summary', 'story']);
  expect(f.events()[1].facts?.observation).toMatchObject({ kind: 'story', previous: 'story', reads: 0, intervening: ['summary'] });
  expect(f.events()[0].facts?.observation).toMatchObject({ kind: 'summary', previous: 'summary', reads: 500, intervening: ['story'] });
  expect(JSON.stringify(f.events())).not.toMatch(/synthetic-key|private story message|kept the map|river runs west/);
  const other = f.create();
  await f.restart();
  const a = f.evidence(), b = f.evidence(other);
  expect(a.observations).toBe(2);
  expect(b.observations).toBe(2);
  expect(b.extractionRatio).toBeGreaterThan(0);
  expect(b.extractionRatio).toBeCloseTo(a.extractionRatio!, 14);
  expect(b.extractionOutputFactor).toBeCloseTo(2);
  expect(b.extractionInputFactor).toBeCloseTo(1);
  expect(b.growthTokens).toBeGreaterThan(a.growthTokens);
  expect(b.continuation).toBeLessThan(a.continuation);
  expect(b.recent).toEqual([]);
  expect(b.session?.memory.recent).toEqual([]);
  const messages = f.calls[2].body.messages;
  expect(estimateCacheReads(a, messages)()).toBeGreaterThan(0);
  expect(estimateCacheReads(b, messages)()).toBe(0);
  const model = b.session!.story.model;
  expect(model.reuse(100, 'story', 'story', ['summary'])).toBeLessThan(model.reuse(100, 'story', 'story', []));
  const otherPreset = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...f.config, name: 'Other preset' });
  const changed = f.evidence(f.create(otherPreset));
  expect(changed.observations).toBe(2);
  expect(changed.extractionRatio).toBeUndefined();
  await f.send(other, 0);
  expect(f.events()[0].facts?.observation).toBeUndefined();
  expect(f.evidence().session?.story.recent[0].intervening).toEqual(['summary', 'story']);
  expect(f.calls).toHaveLength(5);
});

it.each([false, true])('projects disruption and repeated memory discounts only on the correct Connection (separate=%s)', async separate => {
  const f = fixture(separate);
  await f.send();
  f.price();
  const before = f.events();
  const forecast = () => cachePlan(f.snapshot(), f.store.connection(f.memoryId), f.evidence())!;
  const plan = forecast();
  expect(plan.learned).toBe(true);
  const [keep, first, second] = plan.candidates;
  expect(keep.cachedTokens).toBeGreaterThan(first.cachedTokens);
  expect(first).toMatchObject({ sharedConnection: !separate, memoryCachedTokens: 0 });
  expect(second.memoryCachedTokens).toBeGreaterThan(100);
  const review = { ...f.snapshot(), connection: { ...story, pricing: { ...prices, cached: prices.input } } };
  const noDiscount = cachePlan(review, review.connection, f.evidence())!;
  expect(first.memoryCost).toBeCloseTo(noDiscount.candidates[1].memoryCost!, 8);
  expect(second.memoryCost).toBeLessThan(noDiscount.candidates[2].memoryCost!);
  expect(f.events()).toEqual(before);
  expect(f.calls).toHaveLength(1);
  await f.step();
  const previous = f.calls[0].body.messages;
  const evidence = f.evidence();
  const retained = estimateCacheReads(evidence, previous)();
  const prefix = prefixTokens(previous, previous);
  expect(retained).toBe(Math.round(prefix * 0.9 * (separate ? 1 : 0.75)));
  expect(evidence.session?.story.recent[0].intervening).toEqual(separate ? [] : ['summary']);
  const next = forecast();
  expect(next.candidates[1].memoryCachedTokens).toBeGreaterThan(100);
  expect(f.calls).toHaveLength(2);
});

it('isolates measurements by Connection even for identical models and learns distinct promotion billing', async () => {
  const f = fixture(true);
  await f.step();
  await f.step(200);
  await f.step(0);
  expect(f.events()).toEqual([]);
  const recorded = f.events(f.memoryId);
  expect(recorded.map(event => event.kind)).toEqual(['promotion', 'summary', 'summary']);
  expect(recorded[1].facts?.observation).toMatchObject({ previous: 'summary', kind: 'summary', intervening: [], reads: 200 });
  const second = f.create();
  const evidence = f.evidence(second);
  expect(evidence.observations).toBe(0);
  expect(evidence.session?.memory.model.observations).toBeGreaterThan(0);
  expect(evidence.promotionRatio).toBeGreaterThan(evidence.extractionRatio!);
  expect(evidence.promotionOutputFactor).toBeCloseTo(2);
  f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...f.config, summaryTokens: 150 }, f.preset);
  expect(f.evidence(second).extractionRatio).toBeUndefined();
});

it('does not revive previous memory measurements after replacing the key or model', async () => {
  const f = fixture(true);
  await f.step();
  expect(f.evidence().extractionRatio).toBeGreaterThan(0);
  const profile = f.store.connection(f.memoryId);
  f.store.saveLibrary(f.store.libraryRevision(), 'connections', profile, f.memoryId, 'replacement');
  expect(f.events(f.memoryId)).toEqual([]);
  expect(f.evidence().extractionRatio).toBeUndefined();
  await f.step();
  expect(f.evidence().extractionRatio).toBeGreaterThan(0);
  f.store.saveLibrary(f.store.libraryRevision(), 'connections', { ...profile, model: 'different' }, f.memoryId);
  f.store.saveLibrary(f.store.libraryRevision(), 'connections', profile, f.memoryId);
  expect(f.evidence().extractionRatio).toBeUndefined();
});

it('keeps an inherited memory Connection scoped to its identity even when the chat switches to an identical profile', async () => {
  const f = fixture();
  const replacement = f.store.saveLibrary(f.store.libraryRevision(), 'connections', story, undefined, 'alternate-key');
  await f.send();
  await f.step();
  expect(f.evidence().extractionRatio).toBeGreaterThan(0);
  const previous = f.snapshot();
  f.store.updateChat(previous.revision, f.chat, { ...previous.settings, promptId: previous.settings.promptId!,
    characterId: null, personaId: null, contextPresetId: f.preset, connectionId: replacement });
  const switched = readCacheEvidence(f.store.sqlite, f.snapshot(), f.store.connection(replacement));
  expect(switched.recent).toEqual([]);
  expect(switched.extractionRatio).toBeUndefined();
});
