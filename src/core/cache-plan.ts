import type { CacheForecast } from '../shared/cache-forecast.js';
import { pricingFor } from '../shared/connection-pricing.js';
import type { Connection, EngineSnapshot, Message, RequestPreview } from '../shared/contracts.js';
import type { ContextState, SummaryNode } from '../shared/context.js';
import { hasPromptMarker } from '../shared/library.js';
import { requestInputLimit } from '../shared/memory-mode.js';
import { cacheableTokens, estimateCacheReads, prefixTokens, type CacheEvidence } from './cache-evidence.js';
import { chooseCacheSchedule, inputCost, type Checkpoint, type FutureBatch, type PaidStep } from './cache-cost.js';
import { requestedSummaryTokens, summaryRequest } from './context-plan.js';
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
  return Math.min(connection.maxOutputTokens, Math.max(1, length));
}

type Projection = { kind: PaidStep['kind']; instruction: Message };

function preparationCost(connection: Connection, evidence: CacheEvidence, kind: PaidStep['kind'], input: number,
  output: number, reads: number, recurringPrefix: number) {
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
  const recurring = session ? session.memory.model.reuse(session.memoryDuration, kind, kind, []) : 0;
  const repeated = Math.round(cacheableTokens(Math.min(billed, recurringPrefix), rates) * recurring);
  const preparation: PaidStep = { kind, cold: cost(0), repeated: cost(repeated) };
  const cached = Math.min(cacheableTokens(billed, rates), Math.round(reads));
  return { preparation, cached, cost: cost(cached) };
}

function memoryReads(evidence: CacheEvidence, messages: Message[], kind: PaidStep['kind'], prior: Projection[]) {
  const session = evidence.session;
  if (!session) return 0;
  const { memory: { recent, model }, memoryDuration } = session;
  let best = 0;
  const paid = prior.map(step => step.kind);
  // No projected earlier-memory prose may masquerade as a real cache match.
  const header = messageFramingTokens(messages[0].role) + countText(messages[0].content);
  for (const source of recent) {
    const prefix = Math.min(prior.length ? header : Infinity, prefixTokens(source.messages, messages));
    const reuse = model.reuse(source.age + prior.length * memoryDuration, source.kind, kind, source.intervening.concat(paid));
    best = Math.max(best, cacheableTokens(prefix, model.rules) * reuse);
  }
  for (const [i, step] of prior.entries()) {
    const prefix = prefixTokens([step.instruction], messages);
    const reuse = model.reuse((prior.length - i) * memoryDuration, step.kind, kind, paid.slice(i + 1));
    best = Math.max(best, cacheableTokens(prefix, model.rules) * reuse);
  }
  return best;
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
  const prefix = countText(preset.extractionPrompt.split('{{')[0]);
  const price = preparationCost(connection, evidence, 'summary', input, output, 0, prefix);
  if (!price) return;
  const added = output + countText(summaryRangeHeader(1, cutoff + 1, cutoff + batch) + '\n') + countText(summarySeparator);
  return { first, interval: batch, cost: price.cost, preparation: price.preparation, savings: full - added, added };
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
    : countText(messages[0].content);
  projected.push({ kind, instruction: messages[0] });
  return { node, price: preparationCost(connection, evidence, kind, input, size, reads, prefix), overhead: input - sourceTokens };
}

export function cachePlan(snapshot: EngineSnapshot, memory: Connection | null, evidence: CacheEvidence,
  layout: ContextState = snapshot.context): CacheForecast | undefined {
  const { connection, context } = snapshot;
  if (!connection || !context.preset) return;
  const replay = new PreparationReplay(snapshot, layout, 'committed', Infinity);
  let frame = replay.next();
  if (frame.blocked) return;
  let request = story(snapshot);
  let estimateReads = estimateCacheReads(evidence, request.body.messages);
  const limit = requestInputLimit(request.budget).limit;
  const projected: Projection[] = [];
  let memoryCachedTokens = 0, extractions = 0, cutoff = context.archivedTurnIds.length;
  let preparation: PaidStep | undefined;
  let memoryCost: number | undefined = 0, overhead: number | undefined;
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
    const cachedTokens = Math.min(inputTokens, estimateReads(rates, cap, projected.map(step => step.kind)));
    points.push({ candidate: { steps, paid, inputTokens, cachedTokens, memoryCost, fits: inputTokens <= limit,
      ...(paid && evidence.session ? { memoryCachedTokens, sharedConnection: evidence.session.shared } : {}),
      inputCost: rates && inputCost(inputTokens, cachedTokens, rates) }, prefix, preparation, appendAt: appendBoundary(request) });
    preparation = undefined;
    if (!frame.next || steps >= maxSteps || memoryCost === undefined || !rates) break;
    const operation = frame.next;
    if (frame.saved) replay.advance(frame, frame.saved);
    else {
      if (!memory) break;
      try {
        const estimate = estimateReplacement(frame, memory, evidence, steps, projected);
        if (!estimate) break;
        if (operation.level === 1) overhead = estimate.overhead;
        preparation = estimate.price?.preparation;
        memoryCost = estimate.price ? memoryCost + estimate.price.cost : undefined;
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
    else estimateReads = estimateCacheReads(evidence, after.body.messages);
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
