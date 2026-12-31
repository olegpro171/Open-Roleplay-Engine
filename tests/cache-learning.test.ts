import { expect, it } from 'vitest';
import { cacheableTokens, learnCache, type CacheKind, type CacheObservation } from '../src/core/cache-learning.js';

const minute = 60_000;
const week = 7 * 24 * 60 * minute;
const now = 100 * week;
function report(reads: number, options: Partial<CacheObservation> = {}): CacheObservation {
  return { at: now, previous: 'story', kind: 'story', intervening: [], delayMs: minute, prefix: 4096, reads, ...options };
}
function copies(count: number, sample: CacheObservation) {
  return Array.from({ length: count }, () => ({ ...sample }));
}

it.each(['impersonate', 'continue'] as const)('isolates short-prefix misses before a minimum is known for %s', kind => {
  const successes = copies(3, report(1800, { prefix: 2000, kind }));
  const misses = [32, 35, 37, 34].map(prefix => report(0, { prefix, kind }));
  const mixed = learnCache([...successes, ...misses], {}, now);
  expect(mixed.rules.minimum).toBeUndefined();
  expect(mixed.reuse(minute, 'story', kind, [], 1980)).toBeGreaterThan(0.85);
  expect(mixed.reuse(minute, 'story', kind, [], 33)).toBeLessThan(0.4);
});

it('keeps adjacent lengths comparable while separating much shorter matches and applying explicit rules', () => {
  const misses = copies(18, report(0, { prefix: 950 }));
  const hits = copies(25, report(1900, { prefix: 2010 }));
  const learned = learnCache([...misses, ...hits], {}, now);
  const predict = (prefix: number) => learned.estimate(minute, 'story', 'story', [], prefix);
  expect(predict(955).expected).toBeLessThan(0.15);
  expect(predict(1990).expected).toBeGreaterThan(0.9);
  expect(predict(2090).expected).toBeCloseTo(predict(1990).expected);
  expect(learned.band(1980)).toBe(learned.band(1990));
  expect(learned.band(950)).not.toBe(learned.band(1990));
  expect(predict(2090).confidence).toBe('high');
  expect(predict(33).confidence).toBe('low');

  const manual = learnCache([...misses, ...hits], { minimum: 1000, block: 128, ttlMinutes: 3 }, now);
  expect(manual.observations).toBe(25);
  expect(manual.estimate(minute, 'story', 'story', [], 1023)).toMatchObject({ low: 0, expected: 0, high: 0 });
  expect(manual.estimate(minute, 'story', 'story', [], 1024).expected).toBeGreaterThan(0.9);
  expect(manual.estimate(3 * minute, 'story', 'story', [], 4096)).toMatchObject({ low: 0, expected: 0, high: 0 });
});

it('gives persistent recent changes more weight than single outliers in either direction', () => {
  function after(oldReads: number, recentReads: number, count: number) {
    const older = copies(100, report(oldReads, { at: now - minute }));
    const recent = copies(count, report(recentReads));
    const score = (rows: CacheObservation[]) => learnCache(rows, {}, now).reuse(minute, 'story', 'story', [], 4096);
    const rate = score([...older, ...recent]);
    expect(rate).toBeCloseTo(score([...recent, ...older]));
    return rate;
  }
  expect(after(4096, 0, 1)).toBeGreaterThan(0.95);
  expect(after(4096, 0, 8)).toBeLessThan(0.3);
  expect(after(0, 4096, 1)).toBeLessThan(0.05);
  expect(after(0, 4096, 8)).toBeGreaterThan(0.8);
});

it('distinguishes stable partial coverage from intermittent full reads with the same average', () => {
  const estimate = (rows: CacheObservation[]) => learnCache(rows, {}, now).estimate(minute, 'story', 'story', [], 4096);
  const partial = estimate(copies(40, report(2048)));
  const intermittent = estimate(Array.from({ length: 40 }, (_, i) => report(i % 2 ? 4096 : 0)));
  expect(intermittent.expected).toBeCloseTo(partial.expected);
  expect(partial.expected).toBeCloseTo(0.5, 1);
  expect(partial.confidence).toBe('high');
  expect(intermittent.confidence).toBe('low');
  expect(intermittent.low).toBeLessThan(partial.low);
  expect(intermittent.high).toBeGreaterThan(partial.high);
  for (const result of [partial, intermittent, estimate([])]) {
    expect(result.low).toBeGreaterThanOrEqual(0);
    expect(result.low).toBeLessThanOrEqual(result.expected);
    expect(result.high).toBeGreaterThanOrEqual(result.expected);
    expect(result.high).toBeLessThanOrEqual(1);
  }
  const stable = learnCache(copies(40, report(2048)), {}, now);
  expect(stable.estimate(20 * minute, 'story', 'story', [], 4096).confidence).toBe('low');
  expect(stable.estimate(minute, 'story', 'story', ['summary'], 4096).confidence).toBe('low');
});

it('learns different survival after fifteen and thirty minutes', () => {
  const rows = [
    ...copies(20, report(4096, { delayMs: 15 * minute })),
    ...copies(20, report(0, { delayMs: 30 * minute })),
  ];
  const model = learnCache(rows, {}, now);
  const score = (minutes: number) => model.reuse(minutes * minute, 'story', 'story', [], 4096);
  expect(score(15)).toBeGreaterThan(0.8);
  expect(score(30)).toBeLessThan(0.2);
  expect(score(5)).toBeGreaterThanOrEqual(score(15));
});

it('does not restore optimistic reuse after waiting longer or adding an unmeasured disruption', () => {
  const model = learnCache(copies(50, report(0)), {}, now);
  const immediate = model.estimate(minute, 'story', 'story', []);
  expect(immediate.high).toBeLessThan(0.25);
  expect(model.estimate(5 * minute, 'story', 'story', []).high).toBeLessThanOrEqual(immediate.high);
  expect(model.estimate(minute, 'story', 'story', ['summary']).high).toBeLessThanOrEqual(immediate.high);
});

it('learns survival separately after memory, guidance and story variations, independent of summary reuse', () => {
  const samples = [
    ...copies(20, report(4096)),
    ...copies(20, report(0, { intervening: ['summary'] })),
    ...copies(20, report(4096, { intervening: ['impersonate'] })),
    ...copies(20, report(2048, { intervening: ['guidance'] })),
    ...copies(20, report(3072, { previous: 'summary', kind: 'summary' })),
  ];
  const { reuse, observations } = learnCache(samples, {}, now);
  const story = (...intervening: CacheKind[]) => reuse(minute, 'story', 'story', intervening);
  expect(observations).toBe(100);
  expect(story()).toBeGreaterThan(0.95);
  expect(story('summary')).toBeLessThan(0.1);
  expect(story('summary', 'summary')).toBeLessThan(story('summary'));
  expect(story('summary', 'promotion')).toBeLessThan(story('summary'));
  expect(story('impersonate')).toBeGreaterThan(0.95);
  expect(story('guidance')).toBeCloseTo(0.5, 1);
  expect(reuse(minute, 'summary', 'summary', [])).toBeCloseTo(0.75, 1);
  expect(reuse(minute, 'story', 'continue', [])).toBe(0.9);
});

it('allows older prompts to survive interruptions before the first report and learns full survival too', () => {
  const unknown = learnCache([], {}, now);
  const interrupted = unknown.reuse(minute, 'story', 'story', ['promotion']);
  expect(interrupted).toBeGreaterThan(0);
  expect(interrupted).toBeLessThan(unknown.reuse(minute, 'story', 'story', []));
  expect(unknown.reuse(minute, 'story', 'story', ['promotion', 'repair'])).toBeLessThan(interrupted);
  const preserved = learnCache(copies(30, report(4096, { intervening: ['promotion'] })), {}, now);
  expect(preserved.reuse(minute, 'story', 'story', ['promotion'])).toBeGreaterThan(0.95);
});

it('limits sparse evidence, weighs recent changes more, and never lets one large prompt dominate', () => {
  const score = (rows: CacheObservation[]) => learnCache(rows, {}, now).reuse(minute, 'story', 'story', []);
  expect(score([report(0)])).toBeGreaterThan(0.5);
  expect(score([report(0)])).toBeLessThan(score([]));
  expect(score(copies(30, report(0)))).toBeLessThan(0.2);
  const oldFailures = copies(40, report(0, { at: now - 6 * week }));
  expect(score([...oldFailures, ...copies(5, report(4096))])).toBeGreaterThan(0.8);
  expect(score([report(0, { prefix: 1_000_000 }), ...copies(12, report(4096))])).toBeGreaterThan(0.9);
});

it('learns duration without letting reuse increase with delay or exceeding an explicit lifetime', () => {
  const rows = copies(30, report(4096, { delayMs: 90 * minute }));
  const model = learnCache(rows, {}, now);
  const rates = [1, 3, 6, 20, 90].map(minutes => model.reuse(minutes * minute, 'story', 'story', []));
  expect(rates).toEqual([...rates].sort((a, b) => b - a));
  expect(rates.at(-1)).toBeGreaterThan(0.7);
  expect(model.reuse(24 * 60 * minute, 'story', 'story', [])).toBe(0);
  const bounded = learnCache(rows, { ttlMinutes: 90 }, now);
  expect(bounded.observations).toBe(0);
  expect(bounded.reuse(89 * minute, 'story', 'story', [])).toBe(0.9);
  expect(bounded.reuse(90 * minute, 'story', 'story', [])).toBe(0);
  expect(bounded.reuse(-1, 'story', 'story', [])).toBe(0);
  expect(bounded.reuse(0, 'story', 'story', [])).toBe(0.9);
});

const rounded = [1024, 1024, 1024, 1152, 1280, 1408].map((reads, i) => report(reads, { prefix: reads + 3 + i }));
const short = copies(4, report(0, { prefix: 980 }));
it('infers a block and minimum only from repeated boundary evidence and respects manual rules', () => {
  const history = [...rounded, ...short];
  const inferred = learnCache(history, {}, now);
  expect(inferred.rules).toMatchObject({ minimum: 1024, block: 128 });
  expect(cacheableTokens(1023, inferred.rules)).toBe(0);
  expect(cacheableTokens(1151, inferred.rules)).toBe(1024);
  expect(inferred.observations).toBe(rounded.length);
  expect(learnCache(history, { minimum: 0, block: 1 }, now).rules).toMatchObject({ minimum: 0, block: 1 });
  expect(learnCache(history, { minimum: 0 }, now).rules).toMatchObject({ minimum: 0, block: 128 });
  expect(learnCache(history, { block: 64 }, now).rules.block).toBe(64);
  const interrupted = copies(6, report(0, { prefix: 975, intervening: ['repair'] }));
  expect(learnCache([...rounded, ...interrupted], {}, now).rules.minimum).toBeUndefined();
  const delayed = copies(6, report(0, { prefix: 975, delayMs: 15 * minute }));
  expect(learnCache([...rounded, ...delayed], {}, now).rules.minimum).toBeUndefined();
});

it('rejects ambiguous, incompatible, obsolete and incomplete measurements', () => {
  expect(learnCache(copies(15, rounded[0]), {}, now).rules.block).toBeUndefined();
  expect(learnCache(rounded.slice(0, 4), {}, now).rules.block).toBeUndefined();
  expect(learnCache(rounded.map(row => ({ ...row, prefix: row.reads })), {}, now).rules.block).toBeUndefined();
  expect(learnCache(rounded.map(row => ({ ...row, at: now - 2 * week })), {}, now).rules.block).toBeUndefined();
  expect(learnCache([...rounded, report(1050)], {}, now).rules.block).toBeUndefined();
  const invalid = [report(-1), report(0, { at: now + 1 }), report(0, { delayMs: -1 }), report(0, { prefix: 0 })];
  expect(learnCache(invalid, {}, now).observations).toBe(0);
  expect(learnCache([report(5000)], {}, now).reuse(minute, 'story', 'story', [])).toBeLessThanOrEqual(1);
});

it('trusts direct evidence over an inherited discount when memory calls are separated by story requests', () => {
  const direct = report(4096, { kind: 'summary', previous: 'summary' });
  const separated = report(0, { kind: 'summary', previous: 'summary', intervening: ['story', 'story'] });
  const model = learnCache([...copies(20, direct), ...copies(3, separated)], {}, now);
  expect(model.reuse(minute, 'summary', 'summary', [], 4096)).toBeGreaterThan(0.95);
  expect(model.reuse(minute, 'summary', 'summary', ['story', 'story'], 4096)).toBeLessThan(0.25);
  expect(model.reuse(minute, 'summary', 'summary', ['story', 'story', 'story'], 4096)).toBeLessThan(0.25);
});
