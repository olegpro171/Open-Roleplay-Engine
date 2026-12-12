import { cacheableTokens, scenarios, type CacheEvidence, type Scenarios } from './cache-evidence.js';
import type { CacheKind } from './cache-learning.js';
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
  immediate?: Scenarios;
  preparation?: PaidStep;
  // Prefix retained when moving here from the preceding checkpoint.
  prefix: number;
  // End of the existing summaries, or first changed history message.
  appendAt: number;
};
export type PaidStep = {
  kind: 'summary' | 'promotion';
  cold: number;
  repeated: number;
  repeatedCosts?: Scenarios;
  deferred?: (gap: number, projected: boolean) => Scenarios;
};
export type FutureBatch = {
  first: number; interval: number; cost: number; savings: number; added: number;
  preparation?: PaidStep;
};

type State = {
  parent: number;
  lastPaid?: PaidStep['kind'];
  available: number;
  base: number;
  cost: number;
  prefix: number;
  checkpoint: number;
  added: number;
};

type Transition = {
  first?: PaidStep;
  rest: Scenarios;
  reuse: (prefix: number, previous: CacheKind) => Scenarios;
};

// Grouped operations interrupt the next story once per paid call. A saved
// selection neither warms the memory instructions nor displaces story input.
function transitions(points: Checkpoint[], evidence: CacheEvidence, extractions: number, batch?: FutureBatch) {
  const memo = new Map<number, Transition>();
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
    const paid = steps.map(step => step.kind);
    const ordinary = new Map<number, Scenarios>();
    const afterVariant = new Map<number, Scenarios>();
    const result: Transition = {
      first: steps[0],
      rest: scenarios(scenario => steps.length ? steps.slice(1).reduce((sum, step, i) => sum + (
        steps[i].kind === step.kind ? step.repeatedCosts?.[scenario] ?? step.repeated : step.cold), 0)
        : to.cost - from.cost),
      reuse(prefix, previous) {
        // Only the first future Send can follow the current variant.
        const rates = previous === 'story' ? ordinary : afterVariant;
        const band = evidence.session?.story.model.band(prefix) ?? 0;
        let rate = rates.get(band);
        if (!rate) {
          const estimate = evidence.futureAfter?.(paid, prefix, previous) ?? evidence.futureReuse;
          rate = typeof estimate === 'number' ? scenarios(() => estimate) : estimate;
          rates.set(band, rate);
        }
        return rate;
      },
    };
    memo.set(key, result);
    return result;
  };
}

type Move = { to: number; cost: number };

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
  let later = states.map(() => scenarios(() => 0));
  const paths: Move[][] = [];
  let nextIn: (number | undefined)[] = [];
  for (let t = horizon - 1; t > 0; t--) {
    const values = states.map(() => scenarios(() => Infinity));
    const moves: Move[] = [];
    const next: (number | undefined)[] = [];
    for (const [to, state] of states.entries()) {
      if (state.available > t || !Number.isFinite(later[to].expected)) continue;
      const total = state.base + t * growth;
      if (total > limit) continue;
      const rates = { ...pricingFor(connection, total)!, ...evidence.session?.story.model.rules };
      const fixed = premium(rates);
      const consider = (from: number, shared: number) => {
        const before = states[from];
        if (before.available >= t) return;
        const { first, rest, reuse } = transition(before, state);
        // The earliest possible previous batch gives a conservative age
        // without adding a separate state for every possible dispatch time.
        const deferred = first?.deferred?.(t - before.available, before.lastPaid === first.kind);
        const previous = before.base + (t - 1) * growth - (evidence.futureSuffix ?? 0);
        const prefix = Math.max(0, Math.min(shared, previous));
        const eligible = cacheableTokens(prefix, rates);
        const rate = reuse(prefix, t === 1 ? evidence.session?.kind ?? 'story' : 'story');
        for (const scenario of ['expected', 'low', 'high'] as const) {
          const memory = (deferred?.[scenario] ?? first?.cold ?? 0) + rest[scenario];
          const cost = inputCost(total, rate[scenario] * eligible, rates) + memory + fixed;
          const price = cost + evidence.continuation * later[to][scenario];
          if (price >= values[from][scenario]) continue;
          values[from][scenario] = price;
          if (scenario === 'expected') {
            moves[from] = { to, cost };
            next[from] = from === to ? nextIn[to] : t;
          }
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
    if (values.every(value => !Number.isFinite(value.expected))) {
      horizon = t;
      later.fill(scenarios(() => 0));
      nextIn = [];
    } else {
      paths[t] = moves;
      later = values;
      nextIn = next;
    }
  }
  // Compare the two optimal expected paths, including any paid work done
  // after waiting. Report the first durable crossover, not a temporary dip.
  function breakEven(index: number, difference: number) {
    let waiting = 0, weight = 1, start = 0;
    for (let t = 1; t < horizon; t++) {
      if (difference > 1e-12) start = t;
      const keep = paths[t][waiting], prepare = paths[t][index];
      weight *= evidence.continuation;
      difference += weight * (prepare.cost - keep.cost);
      waiting = keep.to;
      index = prepare.to;
    }
    return difference <= 1e-12 ? start : undefined;
  }
  return { later, nextIn, horizon, breakEven };
}

/** Each current checkpoint can wait, take further steps, or start accumulating
 * new batches after exhausting eligible extractions. Future turns affect cost
 * only. They never enter a real replay or become eligible for dispatch. */
export function chooseCacheSchedule(connection: Connection, evidence: CacheEvidence, limit: number,
  points: Checkpoint[], extractions: number, growth: number, batch?: FutureBatch): CacheForecast {
  const candidates = points.map(point => ({ ...point.candidate }));
  const rules = evidence.session?.story.model.rules;
  const info = { candidates, reuse: candidates[0].reuse ?? evidence.reuse, observations: evidence.observations,
    ...(rules && { learned: true, minimum: rules.minimum, block: rules.block }) };
  const required = !candidates[0].fits;
  const fit = candidates.findIndex(c => c.fits);
  const fallback = fit === -1 ? candidates.length - 1 : fit;
  const known = candidates.filter(c => c.inputCost !== undefined && c.memoryCost !== undefined).length;
  if (!known || fit === -1 || fallback >= known) {
    return { ...info, reason: required ? 'limit' : 'pricing', chosen: fallback, horizon: 1 };
  }
  const states: State[] = [];
  for (const [index, { candidate, prefix, preparation }] of points.slice(0, known).entries()) {
    states.push({ parent: index - 1, available: 0, base: candidate.inputTokens, cost: candidate.memoryCost!,
      prefix, checkpoint: index, added: 0, lastPaid: preparation?.kind ?? states[index - 1]?.lastPaid });
  }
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
        states.push({ parent, base, prefix, lastPaid: batch.preparation?.kind,
          available: t, cost: from.cost + batch.cost, checkpoint: root, added: from.added + 1 });
        parent = states.length - 1;
      }
    }
  }
  const { later, nextIn, horizon, breakEven } = futureCosts(states, connection, evidence, limit, growth, requested, points, extractions, batch);
  const premium = tierPremium(connection, evidence);
  let chosen = fallback, uncertain = false;
  const now = (index: number, scenario: keyof Scenarios) => {
    const row = candidates[index];
    return (points[index].immediate?.[scenario] ?? row.inputCost! + row.memoryCost!)
      + premium(pricingFor(connection, row.inputTokens)!);
  };
  for (let index = 0; index < known; index++) {
    const row = candidates[index];
    if (!row.fits || !Number.isFinite(later[index].expected)) continue;
    const total = (scenario: keyof Scenarios) => now(index, scenario) + evidence.continuation * later[index][scenario];
    row.forecastCost = total('expected');
    row.lowReuseCost = total('low');
    row.highReuseCost = total('high');
    if (index && candidates[0].forecastCost !== undefined) {
      row.breakEvenIn = breakEven(index, now(index, 'expected') - now(0, 'expected'));
    }
    const best = candidates[chosen];
    if (best.forecastCost === undefined) { chosen = index; continue; }
    // Ignore common fixed prompt costs. Where plausible reuse reverses the
    // decision, require a saving of at least a tenth of the adverse swing.
    const margin = 0.02 * (Math.abs(row.inputCost! - best.inputCost!) + Math.abs(row.memoryCost! - best.memoryCost!));
    const saving = best.forecastCost - row.forecastCost;
    if (saving <= margin) continue;
    const risk = Math.max(row.lowReuseCost - best.lowReuseCost!, row.highReuseCost - best.highReuseCost!);
    if (saving < 0.1 * risk) {
      uncertain = true;
      continue;
    }
    chosen = index;
    uncertain = false;
  }
  const reason = required ? 'limit' : chosen ? 'prepare' : known < candidates.length ? 'pricing'
    : candidates.length > 1 ? 'wait' : 'none';
  return { ...info, reason, chosen, horizon, nextIn: nextIn[chosen], ...(uncertain && { uncertain }) };
}
