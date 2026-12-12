import type { ConnectionPricing } from '../shared/connection-pricing.js';
import type { Message, Turn } from '../shared/contracts.js';
import { modelText } from './model-text.js';
import { countText, countTextPrefix, inputFramingTokens, messageFramingTokens } from './tokens.js';

type CacheRules = Pick<ConnectionPricing, 'minimum' | 'block' | 'ttlMinutes'>;
export type CacheSample = {
  at: number;
  messages: Message[];
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  selection: string;
};

/** Server-only observations. Only aggregate estimates belong in a forecast. */
export type CacheEvidence = {
  growthTokens: number;
  storyOutputTokens: number;
  continuation: number;
  futureReuse: number;
  reuse: number;
  observations: number;
  recent: { messages: Message[]; reuse: number }[];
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

export function cacheableTokens(prefix: number, { minimum = 0, block = 1 }: CacheRules = {}): number {
  const full = Math.floor(prefix / block) * block;
  return full >= minimum ? full : 0;
}

export function estimateCacheReads(evidence: CacheEvidence, messages: Message[]) {
  const matches = evidence.recent.filter(sample => sample.reuse > 0).map(sample => ({
    prefix: prefixTokens(sample.messages, messages), reuse: sample.reuse,
  }));
  return (pricing: CacheRules = {}, prefixCap = Infinity) => {
    let best = 0;
    for (const { prefix, reuse } of matches) {
      best = Math.max(best, cacheableTokens(Math.min(prefixCap, prefix), pricing) * reuse);
    }
    return Math.round(best);
  };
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

// Priors only for intervals where this branch has no usable reports.
// An explicit lifetime replaces the age decay and cuts off reuse at expiry.
const prior = [0.9, 0.8, 0.5, 0.15, 0];
const bucket = (minutes: number) => minutes < 2 ? 0 : minutes < 5 ? 1 : minutes < 15 ? 2 : minutes < 60 ? 3 : 4;

/** Newest first. Measure provider reliability against comparable prefixes,
 * separately from the prefix changes caused by the user's own prompt. */
export function cacheEvidence(samples: CacheSample[], turns: Turn[], rules: CacheRules, now: number): CacheEvidence {
  const evidence = { ...emptyCacheEvidence(), ...recentGrowth(turns, samples) };
  const totals = prior.map(() => ({ reads: 0, eligible: 0 }));
  const lifetime = rules.ttlMinutes ?? Infinity;
  const delays: number[] = [];
  let shared = 0, available = 0;
  for (let i = 1; i < samples.length; i++) {
    const next = samples[i - 1], previous = samples[i];
    const delay = (next.at - previous.at) / 60_000;
    if (delay < 0) continue;
    delays.push(delay);
    const prefix = prefixTokens(previous.messages, next.messages);
    // Don't penalize a future stable prompt for an earlier compaction.
    if (previous.selection === next.selection) {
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

  // Missing data at a longer delay is not evidence of improved reuse.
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
  if (delays.length) {
    const intervals = delays.filter(minutes => minutes < 60);
    // A one-hour pause ends the current forecast. A short history retains a
    // prior of 19 follow-ups per 20 requests to avoid projecting forever.
    evidence.continuation = (19 + intervals.length) / (20 + delays.length);
    if (intervals.length) {
      const meanReuse = intervals.reduce((sum, delay) => sum + reliability(delay), 0) / intervals.length;
      evidence.futureReuse = meanReuse * (available ? shared / available : 1);
    }
  }
  return evidence;
}
