import type { ConnectionPricing } from '../shared/connection-pricing.js';

type CacheRules = Pick<ConnectionPricing, 'minimum' | 'block' | 'ttlMinutes'>;
export type CacheKind = 'story' | 'continue' | 'regenerate' | 'impersonate' | 'summary' | 'promotion' | 'repair' | 'guidance';
export type CacheObservation = {
  at: number;
  delayMs: number;
  prefix: number;
  reads: number;
  kind: CacheKind;
  previous: CacheKind;
  intervening: CacheKind[];
};
export type CacheModel = ReturnType<typeof learnCache>;

export function cacheableTokens(prefix: number, { minimum = 0, block = 1 }: CacheRules = {}): number {
  const full = Math.floor(prefix / block) * block;
  return full >= minimum ? full : 0;
}

const minute = 60_000;
const week = 7 * 24 * 60 * minute;
export const cachePrior = [0.9, 0.8, 0.5, 0.15, 0];
export const cacheAgeBucket = (minutes: number) => minutes < 2 ? 0 : minutes < 5 ? 1 : minutes < 15 ? 2 : minutes < 60 ? 3 : 4;

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

// A recurring instruction prefix alone cannot establish a block size.
// Require several distinct reads and evidence of actual rounding. Tokenizer
// differences or partial hits that contradict the candidate leave it unset.
function inferBlock(hits: CacheObservation[]) {
  if (hits.length < 5 || new Set(hits.map(hit => hit.reads)).size < 3) return;
  const block = hits.reduce((value, hit) => gcd(value, hit.reads), 0);
  if (block < 8 || hits.some(hit => cacheableTokens(hit.prefix, { block }) !== hit.reads)) return;
  const rounded = hits.filter(hit => hit.prefix !== hit.reads);
  if (new Set(rounded.map(hit => hit.reads)).size >= 3) return block;
}

function inferRules(samples: CacheObservation[], configured: CacheRules, now: number): CacheRules {
  // Copy eligibility fields only. Callers may pass the full pricing record.
  const { block, minimum, ttlMinutes } = configured;
  const rules: CacheRules = { block, minimum, ttlMinutes };
  const recent = samples.filter(row => now - row.at <= week);
  const hits = recent.filter(row => row.reads > 0);
  rules.block ??= inferBlock(hits);
  if (minimum !== undefined || !rules.block || !hits.length) return rules;
  // Infer a threshold only when both sides of the boundary are repeatedly
  // observed on quick, uninterrupted requests. Expiry and evictions are
  // poor evidence that shorter prefixes are intrinsically uncacheable.
  const first = hits.reduce((min, hit) => Math.min(min, hit.reads), Infinity);
  if (first <= rules.block || first % rules.block || hits.some(hit => hit.prefix < first)) return rules;
  let above = 0, below = 0;
  for (const row of recent) {
    if (row.delayMs >= 2 * minute || row.intervening.length) continue;
    const size = cacheableTokens(row.prefix, rules);
    if (size === first && row.reads === first) above++;
    if (size === first - rules.block && row.reads === 0) below++;
  }
  if (above >= 3 && below >= 4) rules.minimum = first;
  return rules;
}

type Bin = { weight: number; hits: number };
// Start each interval with two observations' worth of prior confidence.
// Pool adjacent intervals whenever a longer delay looks more reliable.
// This also permits sustained late hits to extend the estimated lifetime.
function rates(prior: number[], evidence: Bin[]) {
  const groups: (Bin & { first: number; last: number })[] = [];
  for (const [index, bin] of evidence.entries()) {
    // Unobserved intervals must not outvote actual reports.
    if (!bin.weight) continue;
    const current = { weight: bin.weight + 2, hits: bin.hits + 2 * prior[index], first: index, last: index };
    while (groups.length) {
      const last = groups[groups.length - 1];
      if (last.hits / last.weight >= current.hits / current.weight) break;
      groups.pop();
      current.hits += last.hits;
      current.weight += last.weight;
      current.first = last.first;
    }
    groups.push(current);
  }
  const result = [...prior];
  for (const { weight, hits, first, last } of groups) result.fill(hits / weight, first, last + 1);
  // Fill gaps with the prior, constrained by any measurements on either side.
  for (let i = 1; i < result.length; i++) {
    if (!evidence[i].weight) result[i] = Math.min(result[i - 1], result[i]);
  }
  for (let i = result.length - 2; i >= 0; i--) {
    if (!evidence[i].weight) result[i] = Math.max(result[i + 1], result[i]);
  }
  return result;
}

// A story variation often shares a long prefix. A different task on the
// same Connection can be more disruptive. These are initial assumptions
// only, replaced by measured survival for this sequence as reports arrive.
function survival(kind: CacheKind) {
  return kind === 'story' || kind === 'continue' || kind === 'regenerate' || kind === 'impersonate' ? 0.95 : 0.75;
}

/** Learn from one Connection's measurements. Matching actual prompt text
 * remains local to the branch. Missing reads are excluded by the caller. */
export function learnCache(samples: CacheObservation[], configured: CacheRules, now: number) {
  const lifetime = (configured.ttlMinutes ?? Infinity) * minute;
  const valid = samples.filter(row => row.at <= now && row.delayMs >= 0 && row.delayMs < lifetime
    && Number.isSafeInteger(row.prefix) && row.prefix > 0 && Number.isSafeInteger(row.reads) && row.reads >= 0);
  const rules = inferRules(valid, configured, now);
  // Past an hour, separate 1–2 h, 2–4 h, etc. A hit at 90 minutes
  // cannot establish that the prefix will still be present tomorrow.
  const bucket = (delayMs: number) => configured.ttlMinutes === undefined && delayMs >= 60 * minute
    ? cachePrior.length - 1 + Math.floor(Math.log2(delayMs / (60 * minute)))
    : cacheAgeBucket(delayMs / minute);
  const prior = configured.ttlMinutes === undefined ? [...cachePrior] : cachePrior.map(() => cachePrior[0]);
  const last = valid.reduce((index, row) => Math.max(index, bucket(row.delayMs)), 0);
  while (prior.length <= last) prior.push(0);
  const transitions = new Map<string, { sample: CacheObservation; bins: Bin[] }>();
  let observations = 0;
  for (const row of valid) {
    const eligible = cacheableTokens(row.prefix, rules);
    if (!eligible) continue;
    const key = [row.previous, row.kind, ...row.intervening].join('/');
    let entry = transitions.get(key);
    if (!entry) {
      entry = { sample: row, bins: prior.map(() => ({ hits: 0, weight: 0 })) };
      transitions.set(key, entry);
    }
    // A single huge prompt should not overwhelm many shorter measurements.
    const weight = 2 ** ((row.at - now) / week);
    const bin = entry.bins[bucket(row.delayMs)];
    bin.weight += weight;
    bin.hits += weight * Math.min(row.reads / eligible, 1);
    observations++;
  }
  const learned = new Map<string, number[]>();
  // Use the longest known path. An unobserved second summary cannot
  // restore a prefix that the first summary repeatedly displaced.
  function estimate(index: number, previous: CacheKind, kind: CacheKind, intervening: CacheKind[]) {
    let key = `${previous}/${kind}`;
    let rate = (learned.get(key) ?? prior)[index];
    for (const task of intervening) {
      key += '/' + task;
      rate = learned.get(key)?.[index] ?? rate * survival(task);
    }
    return rate;
  }
  const byLength = [...transitions].sort(([, a], [, b]) => a.sample.intervening.length - b.sample.intervening.length);
  for (const [key, { sample, bins }] of byLength) {
    const baseline = prior.map((_, index) => estimate(index, sample.previous, sample.kind, sample.intervening));
    learned.set(key, rates(baseline, bins));
  }
  function reuse(delayMs: number, previous: CacheKind, kind: CacheKind, intervening: CacheKind[]) {
    if (!(delayMs >= 0 && delayMs < lifetime)) return 0;
    const index = bucket(delayMs);
    return index < prior.length ? estimate(index, previous, kind, intervening) : 0;
  }
  return { rules, reuse, observations };
}
