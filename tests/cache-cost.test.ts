import { expect, it } from 'vitest';
import { emptyCacheEvidence } from '../src/core/cache-evidence.js';
import { chooseCacheSchedule, inputCost, type Checkpoint } from '../src/core/cache-cost.js';
import type { Connection } from '../src/shared/contracts.js';
import { cacheForecastSchema } from '../src/shared/cache-forecast.js';
import { requestInputLimit } from '../src/shared/memory-mode.js';

const endpoint = 'https://example.invalid/v1', model = 'story';
const pricing = { endpoint, model, input: 2, cached: 0.2, output: 8 };
const story: Connection = { endpoint, model, pricing, name: 'Example', customParameters: {}, contextWindow: 65_000, maxOutputTokens: 1_000 };
const evidence = { ...emptyCacheEvidence(), growthTokens: 1000, reuse: 1, futureReuse: 1, continuation: 1 };
function checkpoint(inputTokens: number, cachedTokens: number, steps: number, memoryCost: number, prefix = 16_000): Checkpoint {
  return { prefix, appendAt: prefix + steps * 1000,
    candidate: { inputTokens, cachedTokens, steps, paid: steps, memoryCost, inputCost: inputCost(inputTokens, cachedTokens, pricing), fits: true } };
}
it('charges reads, writes, and ordinary tokens exactly once including incomplete blocks', () => {
  expect(inputCost(32_000, 31_000, pricing)).toBeCloseTo(0.0082, 10);
  expect(inputCost(30_000, 16_000, pricing)).toBeCloseTo(0.0312, 10);
  expect(inputCost(2500, 1000, { ...pricing, block: 1000, write: 2.5 })).toBeCloseTo(0.0037, 10);
  expect(inputCost(500, 0, { ...pricing, minimum: 1000, write: 2.5 })).toBe(0.001);
  expect(inputCost(9000, 9000, { ...pricing, cached: 0 })).toBe(0);
});

it('reproduces the least-cost 36-request schedule with a known end and a mandatory capacity constraint', () => {
  // 29k warm, 1k new per request. Every third request makes 3k replaceable
  // with 1k at $0.001. Exhaustive reference over 4,096 schedules gives
  // five batches together on request 15 and no further updates.
  const forecast = chooseCacheSchedule(story, evidence, 64_000, [checkpoint(30_000, 29_000, 0, 0)], 0, 1000,
    { first: 2, interval: 3, savings: 2000, added: 1000, cost: 0.001 });
  expect(forecast.horizon).toBe(36);
  expect(forecast.nextIn).toBe(14);
  expect(forecast.candidates[0].forecastCost).toBeCloseTo(0.3984, 8);
  expect(cacheForecastSchema.safeParse(forecast).success).toBe(true);
});

it('cannot erase fixed input when recent growth overestimates a nearly complete batch of short turns', () => {
  const forecast = chooseCacheSchedule(story, evidence, 64_000, [checkpoint(18_000, 0, 0, 0)], 0, 1000,
    { first: 1, interval: 40, savings: 39_000, added: 1000, cost: 0 });
  expect(cacheForecastSchema.safeParse(forecast).success).toBe(true);
  // Every request must pay for at least the unchanging 16k prefix.
  expect(forecast.candidates[0].forecastCost).toBeGreaterThanOrEqual(0.036 + (forecast.horizon - 1) * 0.0032);
});

it('reprices a deferred group with its own memory discount and the learned survival of the story prefix', () => {
  const points = [checkpoint(30_000, 29_000, 0, 0), checkpoint(29_000, 16_000, 1, 0.001), checkpoint(28_000, 16_000, 2, 0.002)];
  for (const point of points.slice(1)) point.preparation = { kind: 'summary', cold: 0.005, repeated: 0.001 };
  // Waiting requires both extractions on the next send. The first memory
  // request is cold and the second can reuse its instruction prefix.
  const forecast = (survival: number) => chooseCacheSchedule(story, {
    ...evidence, futureAfter: calls => calls.join('/') === 'summary/summary' ? survival : 1,
  }, 30_000, points, 2, 2000);
  expect(forecast(0).horizon).toBe(2);
  expect(forecast(0).candidates[0].forecastCost).toBeCloseTo(0.0078 + 0.006 + 0.0600, 10);
  expect(forecast(1).candidates[0].forecastCost).toBeCloseTo(0.0078 + 0.006 + 0.0312, 10);
});

it('defers a warm replacement, compresses after prefix loss, and accounts for the cost of an unavoidable update', () => {
  const keep = checkpoint(32_000, 31_000, 0, 0);
  const shrink = checkpoint(30_000, 16_000, 1, 0.001);
  const last = { ...evidence, continuation: 0 };
  const warm = chooseCacheSchedule(story, last, 64_000, [keep, shrink], 1, 0);
  expect(warm.chosen).toBe(0);
  expect(warm.candidates[1].forecastCost).toBeCloseTo(0.0322, 10);
  const cold = chooseCacheSchedule(story, last, 64_000, [checkpoint(32_000, 0, 0, 0), checkpoint(30_000, 0, 1, 0.001)], 1, 0);
  expect(cold.chosen).toBe(1);
  expect(cold.candidates[1].forecastCost).toBeCloseTo(0.061, 10);
  const full = chooseCacheSchedule(story, evidence, 32_000, [keep, shrink], 1, 1_000);
  expect(full.horizon).toBe(3);
  expect(full.chosen).toBe(1);
});

it('can defer a promotion until after future extractions even when it is eventually needed to fit', () => {
  const points = [checkpoint(28_000, 27_000, 0, 0), checkpoint(20_000, 8000, 1, 0.5, 8000)];
  const waiting = chooseCacheSchedule(story, { ...evidence, continuation: 0.8 }, 34_000, points, 0, 1000,
    { first: 1, interval: 3, savings: 2000, added: 1000, cost: 0.001 });
  expect(waiting.horizon).toBe(36);
  expect(waiting.chosen).toBe(0);
  expect(waiting.candidates[0].forecastCost).toBeLessThan(0.5);
});

it('includes a changed output price above the exact tier boundary and retains detail on equal costs', () => {
  const high = { ...pricing, tiers: [{ above: 30_000, input: 2, cached: 0.2, output: 48 }] };
  const points = [checkpoint(32_000, 31_000, 0, 0), checkpoint(30_000, 16_000, 1, 0.001)];
  const plan = chooseCacheSchedule({ ...story, pricing: high }, { ...evidence, continuation: 0, storyOutputTokens: 1000 }, 64_000, points, 1, 0);
  expect(plan.chosen).toBe(1);
  expect(plan.candidates[0].forecastCost).toBeCloseTo(0.0482, 10);
  expect(plan.candidates[1].forecastCost).toBeCloseTo(0.0322, 10);
  const tie = chooseCacheSchedule(story, { ...evidence, continuation: 0 }, 64_000,
    [checkpoint(32_000, 0, 0, 0), checkpoint(30_000, 0, 1, 0.004)], 1, 0);
  expect(tie.chosen).toBe(0);
});

it('clamps only active cache ceilings and preserves limits of historical requests', () => {
  const budget = { targetInputTokens: 9000, contextWindow: 65_000, reservedOutputTokens: 1000, cacheInputLimit: 40_000 };
  expect(requestInputLimit({ ...budget, memoryMode: 'cache' })).toEqual({ limit: 40_000, kind: 'target' });
  expect(requestInputLimit({ ...budget, cacheInputLimit: 70_000, memoryMode: 'cache' })).toEqual({ limit: 64_000, kind: 'capacity' });
  expect(requestInputLimit({ ...budget, memoryMode: 'maximum' }).limit).toBe(64_000);
  expect(requestInputLimit(budget).limit).toBe(9000);
});

it('keeps detail when a small expected saving reverses under plausible cache reuse but always respects capacity', () => {
  const keep = { ...checkpoint(32_000, 10_000, 0, 0), immediate: { low: 0.064, expected: 0.046, high: 0.028 } };
  const prepare = checkpoint(20_000, 0, 1, 0.005);
  const decide = () => chooseCacheSchedule(story, { ...evidence, continuation: 0 }, 64_000, [keep, prepare], 1, 0);
  const close = decide();
  expect(close.candidates[1].forecastCost).toBeLessThan(close.candidates[0].forecastCost!);
  expect(close).toMatchObject({ reason: 'wait', chosen: 0, uncertain: true });
  expect(close.candidates[0]).toMatchObject({ lowReuseCost: 0.064, highReuseCost: 0.028 });
  expect(cacheForecastSchema.parse(close)).toEqual(close);
  keep.candidate.fits = false;
  expect(decide()).toMatchObject({ reason: 'limit', chosen: 1 });
  keep.candidate.fits = true;
  keep.immediate.high = 0.0455;
  expect(decide()).toMatchObject({ reason: 'prepare', chosen: 1 });
});

it('compares cumulative payback against the best waiting schedule, including its later paid work', () => {
  const keep = checkpoint(30_000, 0, 0, 0);
  const prepare = checkpoint(28_000, 0, 1, 0.009);
  const result = chooseCacheSchedule(story, { ...evidence, futureReuse: 0 }, 64_000, [keep, prepare], 1, 0);
  expect(result.chosen).toBe(1);
  expect(result.candidates[1].breakEvenIn).toBe(1);
  expect(result.candidates[0].forecastCost! - result.candidates[1].forecastCost!).toBeCloseTo(0.004, 10);
  expect(chooseCacheSchedule(story, { ...evidence, continuation: 0 }, 64_000, [keep, prepare], 1, 0)
    .candidates[1].breakEvenIn).toBeUndefined();
});

it('prices a deferred first step using the surviving instruction prefix and charges subsequent requests only once', () => {
  const keep = checkpoint(30_000, 29_000, 0, 0);
  const prepare = { ...checkpoint(28_000, 16_000, 1, 0.005), preparation: {
    kind: 'summary' as const, cold: 0.005, repeated: 0.001,
    deferred: (gap: number) => ({ low: 0.005, expected: gap === 1 ? 0.002 : 0.005, high: 0.001 }),
  } };
  const plan = chooseCacheSchedule(story, evidence, 30_000, [keep, prepare], 1, 2000);
  expect(plan.horizon).toBe(2);
  expect(plan.candidates[0].forecastCost).toBeCloseTo(0.0078 + 0.002 + 0.0312, 10);
  expect(plan.candidates[0].highReuseCost).toBeCloseTo(0.0078 + 0.001 + 0.0312, 10);
});
