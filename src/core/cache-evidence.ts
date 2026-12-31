import type { ConnectionPricing } from '../shared/connection-pricing.js';
import type { Message, Turn, TurnInstruction } from '../shared/contracts.js';
import { cacheableTokens, cachePrior as prior, cacheAgeBucket as bucket, type CacheEstimate, type CacheKind, type CacheModel } from './cache-learning.js';
export { cacheableTokens } from './cache-learning.js';
import { modelText } from './model-text.js';
import { countText, countTextPrefix, inputFramingTokens, messageFramingTokens } from './tokens.js';

type CacheRules = Pick<ConnectionPricing, 'minimum' | 'block' | 'ttlMinutes'>;
export type CacheSource = { messages: Message[]; age: number; kind: CacheKind; intervening: CacheKind[] };
export type CacheHistory = {
  model: CacheModel; recent: CacheSource[];
};
export type CacheSession = {
  kind: CacheKind; shared: boolean; story: CacheHistory; memory: CacheHistory;
  memoryDuration: number;
};

export function storyKind(instruction?: TurnInstruction): CacheKind {
  switch (instruction?.kind) {
    case 'impersonate': return 'impersonate';
    case 'regeneration': return 'regenerate';
    case 'continuation': return 'continue';
    default: return 'story';
  }
}
export type CacheSample = {
  kind?: CacheKind;
  at: number;
  messages: Message[];
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  selection: string;
};

export type Scenarios = Pick<CacheEstimate, 'low' | 'expected' | 'high'>;
export function scenarios(value: (scenario: keyof Scenarios) => number): Scenarios {
  return { low: value('low'), expected: value('expected'), high: value('high') };
}

/** Server-only observations. Only aggregate estimates belong in a forecast. */
export type CacheEvidence = {
  growthTokens: number;
  storyOutputTokens: number;
  continuation: number;
  futureReuse: number;
  reuse: number;
  observations: number;
  recent: { messages: Message[]; reuse: number; source?: CacheSource }[];
  session?: CacheSession;
  futureAfter?: (intervening: CacheKind[], prefix: number, previous: CacheKind) => number | Scenarios;
  intervalMs?: number;
  futureSuffix?: number;
  extractionInputFactor?: number;
  promotionInputFactor?: number;
  extractionRatio?: number;
  promotionRatio?: number;
  extractionOutputFactor?: number;
  promotionOutputFactor?: number;
};

const defaultGrowth = 512;
export function emptyCacheEvidence(): CacheEvidence {
  return { growthTokens: defaultGrowth, storyOutputTokens: 0, continuation: 0.95, futureReuse: 0.9, reuse: 0, observations: 0, recent: [] };
}

/** A matching suffix after a changed role or token is never another cache hit.
 * The final reply framing is shared only for two identical complete prompts. */
export function prefixTokens(left: Message[], right: Message[]): number {
  let tokens = 0;
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const a = left[i], b = right[i];
    if (a.role !== b.role) return tokens;
    tokens += messageFramingTokens(a.role) + countTextPrefix(a.content, b.content);
    if (a.content !== b.content) return tokens;
  }
  return tokens + (left.length && left.length === right.length ? inputFramingTokens : 0);
}

export function estimateCacheMatch(evidence: CacheEvidence, messages: Message[]) {
  const matches = evidence.recent.map(sample => ({
    prefix: prefixTokens(sample.messages, messages), reuse: sample.reuse, source: sample.source,
  }));
  const session = evidence.session;
  return (pricing: CacheRules = {}, prefixCap = Infinity, paid: CacheKind[] = []) => {
    let matchingTokens = 0, reuse = 0, longest = 0;
    let confidence: CacheEstimate['confidence'] | undefined;
    let reads = scenarios(() => 0);
    for (const sample of matches) {
      const prefix = Math.min(prefixCap, sample.prefix);
      // An older request can contribute a longer matching prefix, but cannot
      // replace a newer measurement of the same prefix with a fallback prior.
      if (prefix <= longest) continue;
      longest = prefix;
      const { source } = sample;
      const estimate = source && session ? session.story.model.estimate(
        source.age + paid.length * session.memoryDuration, source.kind, session.kind,
        session.shared ? source.intervening.concat(paid) : source.intervening, prefix) : undefined;
      const eligible = cacheableTokens(prefix, session?.story.model.rules ?? pricing);
      const rate = estimate?.expected ?? sample.reuse;
      if (Math.round(eligible * rate) >= reads.expected) {
        matchingTokens = prefix;
        reuse = rate;
        confidence = estimate?.confidence;
      }
      reads = scenarios(key => Math.max(reads[key], Math.round(eligible * (estimate?.[key] ?? rate))));
    }
    return { matchingTokens, reuse, confidence, reads };
  };
}

export function estimateCacheReads(evidence: CacheEvidence, messages: Message[]) {
  const match = estimateCacheMatch(evidence, messages);
  return (pricing?: CacheRules, prefixCap?: number, paid?: CacheKind[]) => match(pricing, prefixCap, paid).reads.expected;
}

function recentGrowth(turns: Turn[], samples: CacheSample[]) {
  let tokens = 0, count = 0, replies = 0;
  for (let i = turns.length - 1; i >= 0 && count < 12; i--) {
    const turn = turns[i];
    if (!turn.complete) continue;
    count++;
    for (const role of ['user', 'assistant'] as const) {
      const text = modelText(turn[role].text);
      if (!text.trim()) continue;
      const size = countText(text);
      tokens += messageFramingTokens(role) + size;
      if (role === 'assistant') replies += size;
    }
  }
  const billed = samples.flatMap(sample => sample.outputTokens ?? []);
  const output = billed.length ? billed.reduce((a, b) => a + b, 0) / billed.length : replies / Math.max(count, 1);
  return { growthTokens: count ? Math.max(1, Math.round(tokens / count)) : defaultGrowth, storyOutputTokens: Math.round(output) };
}

/** Newest first. Measure provider reliability against comparable prefixes,
 * separately from the prefix changes caused by the user's own prompt. */
export function cacheEvidence(samples: CacheSample[], turns: Turn[], rules: CacheRules, now: number, session?: CacheSession): CacheEvidence {
  // Impersonation, retries and continuations affect the live prefix but do
  // not represent additional full turns or independent session extensions.
  const sends = samples.filter(row => !row.kind || row.kind === 'story');
  const evidence: CacheEvidence = { ...emptyCacheEvidence(), ...recentGrowth(turns, sends) };
  const totals = prior.map(() => ({ reads: 0, eligible: 0 }));
  const lifetime = rules.ttlMinutes ?? Infinity;
  const delays: number[] = [];
  let shared = 0, available = 0, stablePairs = 0;
  for (let i = 1; i < sends.length; i++) {
    const next = sends[i - 1], previous = sends[i];
    const delay = (next.at - previous.at) / 60_000;
    if (delay < 0) continue;
    delays.push(delay);
    const prefix = prefixTokens(previous.messages, next.messages);
    // Don't penalize a future stable prompt for an earlier compaction.
    if (previous.selection === next.selection) {
      stablePairs++;
      shared += Math.min(previous.inputTokens, prefix);
      available += previous.inputTokens;
    }
    const eligible = cacheableTokens(prefix, rules);
    if (next.cachedInputTokens === undefined || !eligible || delay >= lifetime) continue;
    const total = totals[bucket(delay)];
    total.reads += Math.min(eligible, next.cachedInputTokens);
    total.eligible += eligible;
    evidence.observations++;
  }

  const intervals = delays.filter(minutes => minutes < 60);
  evidence.continuation = (19 + intervals.length) / (20 + delays.length);
  const stability = available ? shared / available : 1;
  if (session) {
    evidence.session = session;
    evidence.observations = session.story.model.observations;
    const { model } = session.story;
    evidence.recent = session.story.recent.map(source => ({ messages: source.messages, source,
      reuse: model.reuse(source.age, source.kind, session.kind, source.intervening) }));
    evidence.reuse = evidence.recent[0]?.reuse ?? 0;
    // Subtract a typical changing suffix from the previous request before
    // intersecting it with a summary boundary. Never discount that loss twice.
    evidence.futureSuffix = stablePairs ? Math.round((available - shared) / stablePairs) : 0;
    const gaps = intervals.length ? intervals.map(delay => delay * 60_000) : [60_000];
    evidence.intervalMs = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
    const forecast = (paid: CacheKind[], prefix?: number, previous: CacheKind = 'story') => {
      const estimates = gaps.map(gap => model.estimate(
        gap + paid.length * session.memoryDuration, previous, 'story', session.shared ? paid : [], prefix));
      return scenarios(key => estimates.reduce((sum, estimate) => sum + estimate[key], 0) / gaps.length);
    };
    evidence.futureAfter = forecast;
    evidence.futureReuse = forecast([]).expected;
    return evidence;
  }
  // Pre-tracking branch history has no record of intervening operations.
  let measured = 1;
  const rates = totals.map((total, index) => {
    if (total.eligible) {
      measured = total.reads / total.eligible;
      return measured;
    }
    return Math.min(measured, rules.ttlMinutes !== undefined ? prior[0] : prior[index]);
  });
  const reliability = (minutes: number) => minutes < 0 || minutes >= lifetime ? 0 : rates[bucket(minutes)];
  // Older sources may match a longer prefix (e.g. returning to a previous
  // variant). Never let an older time bucket's optimistic prior override a
  // measured miss for that same prefix on a more recent request.
  let reuse = 1;
  for (const sample of samples) {
    reuse = Math.min(reuse, reliability((now - sample.at) / 60_000));
    evidence.recent.push({ messages: sample.messages, reuse });
  }
  evidence.reuse = evidence.recent[0]?.reuse ?? 0;
  if (intervals.length) {
    const meanReuse = intervals.reduce((sum, delay) => sum + reliability(delay), 0) / intervals.length;
    evidence.futureReuse = meanReuse * stability;
  }
  return evidence;
}
