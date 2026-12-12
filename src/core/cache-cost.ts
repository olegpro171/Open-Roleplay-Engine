import { cacheableTokens, type CacheEvidence } from './cache-evidence.js';
import { pricingFor, type ConnectionPricing } from '../shared/connection-pricing.js';
import type { Connection } from '../shared/contracts.js';
import type { CacheCandidate, CacheForecast } from '../shared/cache-forecast.js';

/** The write rate, when present, replaces ordinary input pricing for new cache blocks. */
export function inputCost(input: number, reads: number, rates: ConnectionPricing): number {
  const writes = rates.write === undefined ? 0 : Math.max(0, cacheableTokens(input, rates) - reads);
  return ((input - reads - writes) * rates.input + reads * rates.cached + writes * (rates.write ?? 0)) / 1e6;
}

// Identical output cost cancels. Keep the difference if a prompt length
// threshold also changes the output rate, including billed reasoning.
function tierPremium(connection: Connection, evidence: CacheEvidence) {
  const rates = connection.pricing!;
  const floor = Math.min(rates.output, ...(rates.tiers ?? []).map(tier => tier.output));
  const output = Math.min(connection.maxOutputTokens, evidence.storyOutputTokens);
  return (price: ConnectionPricing) => (price.output - floor) * output / 1e6;
}

export type Checkpoint = {
  candidate: CacheCandidate;
  preparation?: PaidStep;
  // Prefix retained when moving here from the preceding checkpoint.
  prefix: number;
  // End of the existing summaries, or first changed history message.
  appendAt: number;
};
export type PaidStep = { kind: 'summary' | 'promotion'; cold: number; repeated: number };
export type FutureBatch = {
  first: number; interval: number; cost: number; savings: number; added: number;
  preparation?: PaidStep;
};

type State = {
  parent: number;
  available: number;
  base: number;
  cost: number;
  prefix: number;
  checkpoint: number;
  added: number;
};

// Waiting across a story request can lose a warm summary prompt. Reprice
// the first paid step of a future group cold, then allow its successors
// to reuse matching instructions. Free selections never interrupt a cache.
function transitions(points: Checkpoint[], evidence: CacheEvidence, extractions: number, batch?: FutureBatch) {
  const memo = new Map<number, { cost: number; reuse: number }>();
  return (from: State, to: State) => {
    const count = to.added - from.added;
    const key = (count * points.length + from.checkpoint) * points.length + to.checkpoint;
    const saved = memo.get(key);
    if (saved) return saved;
    const steps: PaidStep[] = [];
    const add = (start: number, end: number) => {
      for (let i = start; i <= end; i++) {
        const step = points[i].preparation;
        if (step) steps.push(step);
      }
    };
    add(from.checkpoint + 1, Math.min(extractions, to.checkpoint));
    if (batch?.preparation) for (let i = 0; i < count; i++) steps.push(batch.preparation);
    add(Math.max(from.checkpoint, extractions) + 1, to.checkpoint);
    const result = {
      cost: steps.length ? steps.reduce((sum, step, i) => sum + (steps[i - 1]?.kind === step.kind ? step.repeated : step.cold), 0)
        : to.cost - from.cost,
      reuse: steps.length && evidence.futureAfter ? evidence.futureAfter(steps.map(step => step.kind)) : evidence.futureReuse,
    };
    memo.set(key, result);
    return result;
  };
}

// Work backwards from the last projected request. Every edge charges the story
// once, even if several memory operations are performed before dispatch. A
// subsequent request is weighted by the chance the session will continue.
function futureCosts(states: State[], connection: Connection, evidence: CacheEvidence, limit: number,
  growth: number, horizon: number, points: Checkpoint[], extractions: number, batch?: FutureBatch) {
  const premium = tierPremium(connection, evidence);
  const transition = transitions(points, evidence, extractions, batch);
  // Each checkpoint has a chain of states with zero or more later L1 batches.
  const chains: number[][] = [];
  for (const [index, state] of states.entries()) (chains[state.checkpoint] ??= []).push(index);
  let later = states.map(() => 0);
  let nextIn: (number | undefined)[] = [];
  for (let t = horizon - 1; t > 0; t--) {
    const values = states.map(() => Infinity);
    const next: (number | undefined)[] = [];
    for (const [to, state] of states.entries()) {
      if (state.available > t || !Number.isFinite(later[to])) continue;
      const total = state.base + t * growth;
      if (total > limit) continue;
      const rates = { ...pricingFor(connection, total)!, ...evidence.session?.story.model.rules };
      const fixed = premium(rates) + evidence.continuation * later[to];
      const consider = (from: number, shared: number) => {
        const before = states[from];
        if (before.available >= t) return;
        const { cost, reuse } = transition(before, state);
        const reads = reuse * cacheableTokens(Math.max(0, shared), rates);
        const price = inputCost(total, reads, rates) + cost + fixed;
        if (price < values[from]) {
          values[from] = price;
          next[from] = from === to ? nextIn[to] : t;
        }
      };
      let shared = total - growth;
      for (let from = to; from >= 0; from = states[from].parent) {
        const before = states[from];
        consider(from, shared);
        // Once another extraction is available, promotion cannot jump ahead of it.
        if (before.available === 0 && before.checkpoint > extractions && batch && t >= batch.first) break;
        shared = Math.min(shared, before.prefix);
      }
      // With all eligible batches taken, an earlier promotion may still be
      // performed now. Cross from any less-promoted chain and pay only for
      // outstanding batches and promotions, losing the earliest changed prefix.
      if (batch && state.checkpoint > extractions && state.available > 0 && t < state.available + batch.interval) {
        let retained = total - growth;
        for (let root = state.checkpoint - 1; root >= 0; root--) {
          retained = Math.min(retained, states[root + 1].prefix);
          const chain = chains[root];
          for (const [i, from] of chain.entries()) {
            if (states[from].available >= t) break;
            const following = states[chain[i + 1]];
            const boundary = following && following.available <= t ? Math.min(retained, following.prefix) : retained;
            consider(from, boundary);
          }
        }
      }
    }
    // No extrapolated state can fit. End all comparisons at the same point
    // instead of charging any candidate for an impossible future request.
    if (values.every(value => !Number.isFinite(value))) {
      horizon = t;
      later.fill(0);
      nextIn = [];
    } else {
      later = values;
      nextIn = next;
    }
  }
  return { later, nextIn, horizon };
}

/** Each current checkpoint can wait, take further steps, or start accumulating
 * new batches after exhausting eligible extractions. Future turns affect cost
 * only. They never enter a real replay or become eligible for dispatch. */
export function chooseCacheSchedule(connection: Connection, evidence: CacheEvidence, limit: number,
  points: Checkpoint[], extractions: number, growth: number, batch?: FutureBatch): CacheForecast {
  const candidates = points.map(point => ({ ...point.candidate }));
  const rules = evidence.session?.story.model.rules;
  const info = { candidates, reuse: evidence.reuse, observations: evidence.observations,
    ...(rules && { learned: true, minimum: rules.minimum, block: rules.block }) };
  const required = !candidates[0].fits;
  const fit = candidates.findIndex(c => c.fits);
  const fallback = fit === -1 ? candidates.length - 1 : fit;
  const known = candidates.filter(c => c.inputCost !== undefined && c.memoryCost !== undefined).length;
  if (!known || fit === -1 || fallback >= known) {
    return { ...info, reason: required ? 'limit' : 'pricing', chosen: fallback, horizon: 1 };
  }
  const states: State[] = points.slice(0, known).map(({ candidate, prefix }, index) => ({
    parent: index - 1, available: 0, base: candidate.inputTokens, cost: candidate.memoryCost!,
    prefix, checkpoint: index, added: 0,
  }));
  // Cover multiple upcoming batch opportunities, with a fixed work bound
  // independent of the configured context window and the length of the chat.
  const requested = Math.min(72, Math.max(36, (batch?.interval ?? 0) * 4));
  if (batch && batch.savings > 0) {
    for (let root = extractions; root < known; root++) {
      let parent = root;
      for (let t = batch.first; t < requested; t += batch.interval) {
        const from = states[parent];
        const prefix = points[root].appendAt + (t - batch.first) / batch.interval * batch.added;
        // Recent growth may greatly exceed the size of the older turns still
        // waiting for a complete batch. Never "save" the prefix or the new summary.
        const base = Math.max(from.base - batch.savings, prefix + batch.added - t * growth);
        if (base >= from.base) break;
        states.push({ parent, base, prefix,
          available: t, cost: from.cost + batch.cost, checkpoint: root, added: from.added + 1 });
        parent = states.length - 1;
      }
    }
  }
  const { later, nextIn, horizon } = futureCosts(states, connection, evidence, limit, growth, requested, points, extractions, batch);
  const premium = tierPremium(connection, evidence);
  let chosen = fallback;
  for (let index = 0; index < known; index++) {
    const row = candidates[index];
    if (!row.fits || !Number.isFinite(later[index])) continue;
    row.forecastCost = row.inputCost! + row.memoryCost! + premium(pricingFor(connection, row.inputTokens)!) + evidence.continuation * later[index];
    const best = candidates[chosen];
    // Near ties retain detail. Compare against the cost affected by changing
    // memory, not the cost of unrelated static prompt blocks.
    const margin = 0.02 * (Math.abs(row.inputCost! - best.inputCost!) + Math.abs(row.memoryCost! - best.memoryCost!));
    if (best.forecastCost === undefined || row.forecastCost + margin < best.forecastCost) chosen = index;
  }
  const reason = required ? 'limit' : chosen ? 'prepare' : known < candidates.length ? 'pricing'
    : candidates.length > 1 ? 'wait' : 'none';
  return { ...info, reason, chosen, horizon, nextIn: nextIn[chosen] };
}
