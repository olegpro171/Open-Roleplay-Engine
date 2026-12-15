import type { CacheForecast } from '../shared/cache-forecast.js';
import { pricingFor } from '../shared/connection-pricing.js';
import type { Connection, EngineSnapshot, Message, RequestPreview } from '../shared/contracts.js';
import type { ContextState, SummaryNode } from '../shared/context.js';
import { hasPromptMarker } from '../shared/library.js';
import { requestInputLimit } from '../shared/memory-mode.js';
import { cacheableTokens, estimateCacheMatch, prefixTokens, scenarios, type CacheEvidence, type Scenarios } from './cache-evidence.js';
import { chooseCacheSchedule, inputCost, type Checkpoint, type FutureBatch, type PaidStep } from './cache-cost.js';
import { requestedSummaryTokens, summaryInstructions, summaryRequest } from './context-plan.js';
import { PreparationReplay, type ReplayFrame } from './context-replay.js';
import { AppError } from './errors.js';
import { minimumVerbatimTurns } from './memory-tail.js';
import { assembleRequest, summaryRangeHeader, summarySeparator } from './prompt.js';
import { countText, messageFramingTokens } from './tokens.js';

function story(snapshot: EngineSnapshot) {
  return assembleRequest(snapshot.connection!, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context,
    { validateLimits: false, lore: snapshot.loreResolution, turnInstruction: snapshot.turnInstruction });
}

// Later batches append at the end of the memory block, unless Messages comes
// first. A pin or note after memory is part of the suffix that must be rebuilt.
function appendBoundary(request: RequestPreview) {
  let tokens = 0;
  for (const entry of request.layout ?? []) {
    if (entry.kind === 'history' || entry.kind === 'draft') return tokens;
    tokens += messageFramingTokens(request.body.messages[entry.messageIndex].role) + entry.tokens;
    if (entry.kind === 'memory') return tokens;
  }
  return tokens;
}

function projectedOutput(evidence: CacheEvidence, connection: Connection, level: number, source: number, target: number) {
  const ratio = level === 1 ? evidence.extractionRatio : evidence.promotionRatio;
  const length = ratio === undefined ? target : Math.round(source * ratio);
  return Math.min(connection.maxOutputTokens || Infinity, Math.max(1, length));
}

type Projection = { kind: PaidStep['kind']; instruction: Message };

// Only the instruction is predictable across hypothetical requests. A real
// previous call may share more when we know the complete next request.
function memoryReads(evidence: CacheEvidence, messages: Message[], kind: PaidStep['kind'], prior: Projection[]) {
  const session = evidence.session;
  if (!session) return scenarios(() => 0);
  const { memory: { recent, model }, memoryDuration } = session;
  const paid = prior.map(step => step.kind);
  const target = prior.length ? messages.slice(0, 1) : messages;
  let best = scenarios(() => 0), longest = 0;
  for (const source of recent) {
    const prefix = prefixTokens(source.messages, target);
    if (prefix <= longest) continue;
    longest = prefix;
    const reuse = model.estimate(source.age + paid.length * memoryDuration, source.kind, kind, source.intervening.concat(paid), prefix);
    best = scenarios(key => Math.max(best[key], cacheableTokens(prefix, model.rules) * reuse[key]));
  }
  for (const [i, step] of prior.entries()) {
    const prefix = prefixTokens([step.instruction], messages);
    const reuse = model.estimate((prior.length - i) * memoryDuration, step.kind, kind, paid.slice(i + 1), prefix);
    best = scenarios(key => Math.max(best[key], cacheableTokens(prefix, model.rules) * reuse[key]));
  }
  return best;
}

function preparationCost(connection: Connection, evidence: CacheEvidence, kind: PaidStep['kind'], input: number,
  output: number, reads: Scenarios, instruction: Message, recurringPrefix: number) {
  // Historical billing affects the estimated price only. The input limit and
  // exact prompt comparison always use ORE's uncalibrated token measurement.
  const factor = kind === 'summary' ? evidence.extractionOutputFactor : evidence.promotionOutputFactor;
  const inputFactor = kind === 'summary' ? evidence.extractionInputFactor : evidence.promotionInputFactor;
  const billed = Math.max(1, Math.round(input * (inputFactor ?? 1)));
  const price = pricingFor(connection, billed);
  if (!price) return;
  const { session } = evidence;
  const rates = { ...price, ...session?.memory.model.rules };
  const cost = (cached: number) => inputCost(billed, cached, rates)
    + Math.min(connection.maxOutputTokens, output * (factor ?? 1)) * rates.output / 1e6;
  const cached = scenarios(key => Math.min(cacheableTokens(billed, rates), Math.round(reads[key])));
  const preparation: PaidStep = { kind, cold: cost(0), repeated: cost(0) };
  if (session) {
    const { memory: { model, recent }, memoryDuration, shared } = session;
    const previous = recent.find(source => source.kind === kind);
    const actual = previous ? prefixTokens(previous.messages, [instruction]) : 0;
    const memo = new Map<number, Scenarios>();
    // Gap zero is back-to-back work. When a story separates two batches,
    // age the instruction on either Connection and count only shared calls.
    const deferred = (gap: number, projected: boolean) => {
      const key = projected ? gap : -gap;
      const saved = memo.get(key);
      if (saved) return saved;
      const prefix = Math.min(billed, projected ? recurringPrefix : actual);
      const age = (projected ? memoryDuration : previous?.age ?? 0) + gap * (evidence.intervalMs ?? 60_000);
      const intervening = projected ? [] : previous?.intervening.slice() ?? [];
      if (shared) {
        for (let i = 0; i < gap; i++) intervening.push(!projected && i === 0 ? session.kind : 'story');
      }
      const eligible = cacheableTokens(prefix, rates);
      const reuse = model.estimate(age, kind, kind, intervening, prefix);
      const result = scenarios(scenario => cost(Math.round(eligible * reuse[scenario])));
      memo.set(key, result);
      return result;
    };
    preparation.deferred = deferred;
    preparation.repeatedCosts = deferred(0, true);
    preparation.repeated = preparation.repeatedCosts.expected;
  }
  return { preparation, cached: cached.expected, costs: scenarios(key => cost(cached[key])) };
}

function futureBatch(snapshot: EngineSnapshot, evidence: CacheEvidence, connection: Connection,
  cutoff: number, overhead?: number): FutureBatch | undefined {
  const preset = snapshot.context.preset!;
  const batch = preset.batchSize;
  const completed = snapshot.turns.filter(turn => turn.complete).length;
  let minimum = minimumVerbatimTurns(preset, snapshot.turns, snapshot.turnInstruction);
  if (preset.minTailTokens !== undefined && minimum === completed) {
    minimum = Math.max(minimum, Math.ceil(preset.minTailTokens / evidence.growthTokens), 1);
  }
  const first = batch - (completed - cutoff - minimum);
  if (first <= 0 || first > 72) return;
  const full = batch * evidence.growthTokens;
  const source = Math.max(1, full - batch * (messageFramingTokens('user') + messageFramingTokens('assistant')));
  const target = requestedSummaryTokens(preset, 1, source);
  const output = projectedOutput(evidence, connection, 1, source, target);
  // Estimate framing for as-yet unwritten batches from the last assembled batch.
  const input = source + (overhead ?? countText(preset.extractionPrompt) + 16 * batch);
  if (input + connection.maxOutputTokens > connection.contextWindow) return;
  const instruction: Message = { role: 'system', content: summaryInstructions(snapshot, preset, 1, target) };
  const prefix = messageFramingTokens(instruction.role) + countText(instruction.content);
  const price = preparationCost(connection, evidence, 'summary', input, output, scenarios(() => 0), instruction, prefix);
  if (!price) return;
  const added = output + countText(summaryRangeHeader(1, cutoff + 1, cutoff + batch) + '\n') + countText(summarySeparator);
  return { first, interval: batch, cost: price.costs.expected, preparation: price.preparation, savings: full - added, added };
}

function estimateReplacement(frame: ReplayFrame, connection: Connection, evidence: CacheEvidence, step: number, projected: Projection[]) {
  const operation = frame.next!;
  const { targetTokens, sourceTokens, request, prior } = summaryRequest(frame.snapshot, operation, connection);
  const size = projectedOutput(evidence, connection, operation.level, sourceTokens, targetTokens);
  const input = request.budget.inputTokens;
  // Use a token-length surrogate only in this private, disposable replay so
  // framing, source windows, and promotions use the real assembly rules.
  // Only aggregate numbers leave the projection. No projected node can commit.
  if (size > 16_384) return;
  // IDs longer than the persisted identity limit cannot alias an imported revision.
  const node: SummaryNode = {
    id: 'projection'.padEnd(101, '-') + step, revision: 0, level: operation.level, turns: request.coverage,
    children: operation.children, prior, approved: true, manual: false, createdAt: '', text: ' x'.repeat(size),
  };
  const kind = operation.level === 1 ? 'summary' : 'promotion';
  const messages = request.body.messages;
  const reads = memoryReads(evidence, messages, kind, projected);
  const previous = projected.at(-1);
  const prefix = previous?.kind === kind ? prefixTokens([previous.instruction], messages)
    : messageFramingTokens(messages[0].role) + countText(messages[0].content);
  projected.push({ kind, instruction: messages[0] });
  return { node, price: preparationCost(connection, evidence, kind, input, size, reads, messages[0], prefix), overhead: input - sourceTokens };
}

export function cachePlan(snapshot: EngineSnapshot, memory: Connection | null, evidence: CacheEvidence,
  layout: ContextState = snapshot.context): CacheForecast | undefined {
  const { connection, context } = snapshot;
  if (!connection || !context.preset) return;
  const replay = new PreparationReplay(snapshot, layout, 'committed', Infinity);
  let frame = replay.next();
  if (frame.blocked) return;
  let request = story(snapshot);
  let estimateMatch = estimateCacheMatch(evidence, request.body.messages);
  const limit = requestInputLimit(request.budget).limit;
  const projected: Projection[] = [];
  let memoryCachedTokens = 0, extractions = 0, cutoff = context.archivedTurnIds.length;
  let preparation: PaidStep | undefined;
  let memoryCosts: Scenarios | undefined = scenarios(() => 0);
  let overhead: number | undefined;
  let prefix = Infinity, cap = Infinity;
  const points: Checkpoint[] = [];
  // Bound synchronous work for long imports. A compulsory run continues
  // beyond the forecast, using the real replay until the first legal fit.
  const maxSteps = Math.min(24, Math.max(1, Math.floor(1_000_000 / Math.max(1, request.budget.inputTokens))));
  for (let steps = 0; ; steps++) {
    const inputTokens = request.budget.inputTokens;
    const price = pricingFor(connection, inputTokens);
    const rates = price && { ...price, ...evidence.session?.story.model.rules };
    const paid = projected.length;
    const match = estimateMatch(rates, Math.min(cap, inputTokens), projected.map(step => step.kind));
    const cachedTokens = match.reads.expected;
    const costs: Scenarios | undefined = memoryCosts;
    const immediate = rates && costs && scenarios(key => costs[key] + inputCost(inputTokens, match.reads[key], rates));
    points.push({ candidate: { steps, paid, inputTokens, cachedTokens, memoryCost: costs?.expected, fits: inputTokens <= limit,
      matchingTokens: match.matchingTokens, confidence: match.confidence, reuse: match.reuse,
      ...(paid && evidence.session ? { memoryCachedTokens, sharedConnection: evidence.session.shared } : {}),
      inputCost: rates && inputCost(inputTokens, cachedTokens, rates) }, immediate, prefix, preparation, appendAt: appendBoundary(request) });
    preparation = undefined;
    if (!frame.next || steps >= maxSteps || costs === undefined || !rates) break;
    const operation = frame.next;
    if (frame.saved) replay.advance(frame, frame.saved);
    else {
      if (!memory) break;
      try {
        const estimate = estimateReplacement(frame, memory, evidence, steps, projected);
        if (!estimate) break;
        if (operation.level === 1) overhead = estimate.overhead;
        preparation = estimate.price?.preparation;
        const price = estimate.price;
        memoryCosts = price ? scenarios(key => costs[key] + price.costs[key]) : undefined;
        memoryCachedTokens += estimate.price?.cached ?? 0;
        replay.advance(frame, estimate.node);
      } catch (error) {
        // An optional forecast must not prevent dispatch of a fitting story.
        // Actual preparation still enforces the complete summarizer window.
        if (error instanceof AppError && error.code === 'summary_window_exceeded') break;
        throw error;
      }
    }
    frame = replay.next();
    if (frame.plan.inputTokens >= inputTokens) break;
    const after = story(frame.snapshot);
    prefix = prefixTokens(request.body.messages, after.body.messages);
    // A projected summary cannot extend any prior match. Intersect the
    // already measured matches with each new boundary. Actual saved text
    // can restore an earlier prefix, so compare that representation afresh.
    if (projected.length) cap = Math.min(cap, prefix);
    else estimateMatch = estimateCacheMatch(evidence, after.body.messages);
    if (operation.level === 1) {
      extractions++;
      cutoff += operation.turnIds.length;
    }
    request = after;
  }
  const messages = hasPromptMarker(snapshot.sources.prompt, 'messages');
  const batch = memory && messages ? futureBatch(snapshot, evidence, memory, cutoff, overhead) : undefined;
  return chooseCacheSchedule(connection, evidence, limit, points, extractions, messages ? evidence.growthTokens : 0, batch);
}
