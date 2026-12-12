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
export const cachePrior = [0.9, 0.8, 0.5, 0.15, 0.15, 0];
export const cacheAgeBucket = (minutes: number) => minutes < 2 ? 0 : minutes < 5 ? 1 : minutes < 15 ? 2 : minutes < 30 ? 3 : minutes < 60 ? 4 : 5;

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

export type CacheEstimate = {
  expected: number;
  low: number;
  high: number;
  confidence: 'low' | 'medium' | 'high';
};

type Reading = { weight: number; fraction: number };
type Bin = { weight: number; hits: number; squares: number };

function moments(rows: Reading[]): Bin {
  const result = { weight: 0, hits: 0, squares: 0 };
  for (const { weight, fraction } of rows) {
    result.weight += weight;
    result.hits += weight * fraction;
    result.squares += weight * fraction * fraction;
  }
  return result;
}

function variance(bin: Bin) {
  return Math.max(0, bin.squares / bin.weight - (bin.hits / bin.weight) ** 2);
}

// Keep the whole history at full age-adjusted weight unless the latest few
// comparable reports disagree by more than their ordinary sampling noise.
// Discount older samples continuously. Even a large history must be able to
// adapt to a sustained routing change within one writing session.
function adapt(rows: Reading[]): Bin {
  const recent = moments(rows.slice(0, 8));
  const older = moments(rows.slice(8));
  let discount = 1;
  if (recent.weight >= 4 && older.weight >= 4) {
    const shift = recent.hits / recent.weight - older.hits / older.weight;
    const noise = variance(recent) / recent.weight + variance(older) / older.weight;
    // Reserve one report's worth of uncertainty even on uniform samples.
    const signal = Math.max(0, shift ** 2 - 2 * noise - 1 / recent.weight ** 2);
    discount = 1 / (1 + older.weight * signal);
  }
  return {
    weight: recent.weight + discount * older.weight,
    hits: recent.hits + discount * older.hits,
    squares: recent.squares + discount * older.squares,
  };
}

// A stable partial read and alternating misses/full reads can have the same
// mean but very different risks. The scenario spread includes both variation
// from request to request and uncertainty from sparse or stale evidence.
function range(expected: number, bin?: Bin): CacheEstimate {
  const spread = bin?.weight
    ? Math.sqrt(variance(bin) + (bin.hits / bin.weight - expected) ** 2 + 1 / (1 + bin.weight)) : 1;
  return {
    expected, low: Math.max(0, expected - spread), high: Math.min(1, expected + spread),
    confidence: spread <= 0.25 ? 'high' : spread <= 0.4 ? 'medium' : 'low',
  };
}

// Pool adjacent intervals whenever a longer delay looks more reliable.
// This also permits sustained late hits to extend the estimated lifetime.
function rates(prior: number[], evidence: Bin[], strength: number) {
  const groups: (Pick<Bin, 'weight' | 'hits'> & { first: number; last: number })[] = [];
  for (const [index, bin] of evidence.entries()) {
    // Unobserved intervals must not outvote actual reports.
    if (!bin.weight) continue;
    const current = { weight: bin.weight + strength, hits: bin.hits + strength * prior[index], first: index, last: index };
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
  // Waiting alone cannot restore the cache. Keep both scenarios ordered,
  // including unobserved intervals whose initial range is deliberately wide.
  const estimates = result.map((value, i) => range(Math.max(0, Math.min(1, value)), evidence[i]));
  for (let i = 1; i < estimates.length; i++) {
    estimates[i].high = Math.min(estimates[i].high, estimates[i - 1].high);
  }
  for (let i = estimates.length - 2; i >= 0; i--) {
    estimates[i].low = Math.max(estimates[i].low, estimates[i + 1].low);
  }
  return estimates;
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
  // Unknown eligibility is local to the scale of the matching prefix. Use
  // overlapping size bands until a minimum is established. Two bands per
  // doubling and including immediate neighbors keep close prefixes together
  // without mixing lengths that differ by a factor of two or more.
  // Band zero also serves callers with no concrete prefix to compare.
  function band(prefix?: number) {
    if (prefix === undefined) return 0;
    const size = cacheableTokens(prefix, rules);
    if (!size) return -1;
    return rules.minimum !== undefined ? 0 : 1 + Math.floor(2 * Math.log2(size));
  }
  const reports = valid.sort((a, b) => b.at - a.at).flatMap(sample => {
    const eligible = cacheableTokens(sample.prefix, rules);
    if (!eligible) return [];
    const reading = {
      weight: 2 ** ((sample.at - now) / week),
      fraction: Math.min(sample.reads / eligible, 1),
    };
    return [{ sample, band: band(sample.prefix), reading, index: bucket(sample.delayMs) }];
  });

  const fallback = prior.map(value => range(value));
  const tables = new Map<number, Map<string, CacheEstimate[]>>();
  // Use the longest known path. An unobserved second summary cannot
  // restore a prefix that the first summary repeatedly displaced.
  function lookup(table: Map<string, CacheEstimate[]>, index: number, previous: CacheKind, kind: CacheKind, intervening: CacheKind[]) {
    let key = `${previous}/${kind}`;
    let rate = (table.get(key) ?? fallback)[index];
    for (const task of intervening) {
      key += '/' + task;
      rate = table.get(key)?.[index] ?? {
        expected: rate.expected * survival(task), low: 0, high: rate.high, confidence: 'low',
      };
    }
    return rate;
  }
  function learnBand(size: number) {
    const transitions = new Map<string, { sample: CacheObservation; bins: Reading[][] }>();
    for (const { sample, band, reading, index } of reports) {
      if (size && Math.abs(band - size) > 1) continue;
      const key = [sample.previous, sample.kind, ...sample.intervening].join('/');
      let entry = transitions.get(key);
      if (!entry) {
        entry = { sample, bins: prior.map(() => []) };
        transitions.set(key, entry);
      }
      entry.bins[index].push(reading);
    }
    const table = new Map<string, CacheEstimate[]>();
    const byLength = [...transitions].sort(([, a], [, b]) => a.sample.intervening.length - b.sample.intervening.length);
    for (const [key, { sample, bins }] of byLength) {
      const baseline = prior.map((_, index) => lookup(table, index, sample.previous, sample.kind, sample.intervening).expected);
      // An interrupted path inherits a guess from a different sequence.
      // Give it half the weight of the two-report direct-request prior.
      table.set(key, rates(baseline, bins.map(adapt), sample.intervening.length ? 1 : 2));
    }
    tables.set(size, table);
    return table;
  }

  function estimate(delayMs: number, previous: CacheKind, kind: CacheKind, intervening: CacheKind[], prefix?: number): CacheEstimate {
    const size = band(prefix);
    if (size < 0 || !(delayMs >= 0 && delayMs < lifetime)) {
      return { expected: 0, low: 0, high: 0, confidence: 'high' };
    }
    const index = bucket(delayMs);
    const rate = lookup(tables.get(size) ?? learnBand(size), Math.min(index, prior.length - 1), previous, kind, intervening);
    return index < prior.length ? rate : { expected: 0, low: 0, high: rate.high, confidence: 'low' };
  }
  function reuse(delayMs: number, previous: CacheKind, kind: CacheKind, intervening: CacheKind[], prefix?: number) {
    return estimate(delayMs, previous, kind, intervening, prefix).expected;
  }
  return { rules, reuse, observations: reports.length, estimate, band };
}
