import { requestInputLimit, type InputLimit as MemoryInputBudget } from '../shared/memory-mode.js';
import { PreparationReplay } from './context-replay.js';
import { chatCompletionRequest } from './chat-completion.js';
import { blockedText, type LocalizedMessage } from '../shared/localization.js';
import { message } from '../shared/localization.js';
import { requestEstimate, type EngineSnapshot, type Message, type Turn, type RequestPreview } from '../shared/contracts.js';
import { emptyContextState, refKey, type ContextOperation, type ContextPlan, type ContextPreset, type ContextState, type SummaryRef } from '../shared/context.js';
import { AppError } from './errors.js';
import { belowMinimumTail, memoryBudgetWarning, minimumTailDiagnostic, selectedContext, nodeFor, rankedPromotions, repairQueue, sourceOf, staleSummaries } from './context.js';
import { hasPromptMarker } from '../shared/library.js';
import { assembleRequest, estimateInputTokens, summarySeparator, summaryText } from './prompt.js';
import { countInput, countText } from './tokens.js';
import { savedReplacement } from './context-reuse.js';
import { latestApproved } from './context-corrections.js';
import { repairInputs } from './context-repair.js';
import { modelText } from './model-text.js';
import { assertCleanSummaryInput, refusalAffected } from './summary-refusals.js';
import { minimumVerbatimTurns } from './memory-tail.js';

export const earlierMemoryPrefix = 'Earlier memory for reference only; do not repeat or extend its coverage:\n';

/** Budget-driven state transition; callers measure and commit the actual replacement. */
export function nextCompaction(turns: Turn[], state: ContextState, config: ContextPreset, input: number, budget: MemoryInputBudget, required: number, summarySizes: Map<string, number>, pinnedFloor?: number, minimum = minimumVerbatimTurns(config, turns)): { next: ContextOperation | null; blocked: string | null; blockedMessage?: LocalizedMessage } {
  const { limit } = budget;
  const { summaries, verbatim } = selectedContext(turns, state);
  const completed = verbatim.filter(turn => turn.complete);
  if (belowMinimumTail(turns, state, minimum)) return { next: null, ...blockedText(minimumTailDiagnostic) };
  if (input <= limit) return { next: null, blocked: null };
  if (pinnedFloor !== undefined && pinnedFloor >= limit) return { next: null, ...blockedText(message('pins.required_budget')) };
  if (completed.length >= minimum + config.batchSize) {
    return { next: { level: 1, turnIds: completed.slice(0, config.batchSize).map(turn => turn.id), children: [] }, blocked: null };
  }
  if (required > limit) return { next: null, ...blockedText(memoryBudgetWarning(budget, 'diagnostics.the_required_verbatim_tail_pending_input_and_prompt')) };
  if (required === limit) return { next: null, ...blockedText(memoryBudgetWarning(budget, 'diagnostics.no_input_capacity_remains_for_summaries_covering_archived')) };
  const best = rankedPromotions(summaries, config, summarySizes)[0];
  if (!best) return { next: null, ...blockedText(memoryBudgetWarning(budget, 'diagnostics.no_complete_promotion_group_satisfies_the_retained_summary')) };
  return { next: best, blocked: null };
}

export function contextPlan(snapshot: EngineSnapshot): ContextPlan {
  if (!snapshot.connection) throw new AppError(422, 'connection_required', message("errors.select_a_roleplay_connection_to_measure_the_complete"));
  const state = snapshot.context;
  const options = { validateLimits: false, lore: snapshot.loreResolution, turnInstruction: snapshot.turnInstruction };
  const request = assembleRequest(snapshot.connection, snapshot.settings, snapshot.turns, snapshot.sources, state, { ...options, allowStale: true });
  const hasPinnedBlock = request.layout?.some(entry => entry.kind === 'pinned');
  const budget = requestInputLimit(request.budget);
  if ((request.budget.memoryMode === 'maximum' || request.budget.memoryMode === 'cache') && state.preset) {
    const { plan } = new PreparationReplay(snapshot, state, 'committed', 1).next();
    return { ...plan, inputTokens: request.budget.inputTokens, verbatimTurnIds: request.history!.verbatimTurnIds,
      ...(plan.blockedMessage?.key === 'memory.compact_over_capacity' ? { overflowEstimate: requestEstimate(request) } : {}),
      repairCount: repairQueue(snapshot.turns, state).length };
  }
  const effectiveLimit = budget.limit;
  if (!hasPromptMarker(snapshot.sources.prompt, 'summary')) {
    const blockedMessage = request.budget.inputTokens > effectiveLimit ? message(hasPinnedBlock ? 'pins.required_budget' : 'diagnostics.requiredInputTooLarge') : undefined;
    const blocked = blockedMessage?.fallback ?? null;
    return { inputTokens: request.budget.inputTokens, method: request.budget.method, counting: request.budget.counting, targetInputTokens: snapshot.settings.targetInputTokens, effectiveLimit, limitKind: budget.kind,
      verbatimTurnIds: request.history!.verbatimTurnIds, next: null, ready: !blocked, blocked, blockedMessage, stale: [] };
  }
  const staleKeys = staleSummaries(snapshot.turns, state);
  const refused = refusalAffected(state);
  const stale = state.selected.filter(ref => staleKeys.has(refKey(ref)));
  const archived = new Set(state.archivedTurnIds);
  const verbatim = snapshot.turns.filter(turn => !archived.has(turn.id));
  const connection = snapshot.connection;
  const measureWithoutMemory = (tail: typeof verbatim) => assembleRequest(connection, snapshot.settings, snapshot.turns,
    snapshot.sources, emptyContextState(), { ...options, measureVerbatim: tail }).budget.inputTokens;
  const required = measureWithoutMemory(verbatim);
  const pinBudgetMessage = message('pins.required_budget');
  // Rank with the shared reference tokenizer, including labels and separator.
  // Only the complete assembled request determines whether the limit is met.
  const positions = new Map(snapshot.turns.map((turn, index) => [turn.id, index + 1]));
  const sizes = new Map(state.summaries.map(node => [refKey(node), countText(summaryText(node, positions) + summarySeparator)]));
  const changedMembership = JSON.stringify(snapshot.turns.slice(0, archived.size).map(turn => turn.id)) !== JSON.stringify(state.archivedTurnIds);
  let blockedMessage: LocalizedMessage | undefined;
  let next: ContextOperation | null = null, blocked: string | null = null;
  if (state.selected.some(ref => refused.has(refKey(ref)))) ({ blocked, blockedMessage } = blockedText(message('refusals.resolve_before_using_memory')));
  else if (stale.length || changedMembership) ({ blocked, blockedMessage } = blockedText(message("diagnostics.selected_memory_is_out_of_date_generate_a")));
  else if (state.preset && !hasPromptMarker(snapshot.sources.prompt, 'messages')) {
    if (request.budget.inputTokens > effectiveLimit) {
      next = required <= effectiveLimit ? rankedPromotions(state.selected.map(ref => nodeFor(state, ref)!), state.preset, sizes)[0] ?? null : null;
      if (!next) ({ blocked, blockedMessage } = blockedText(hasPinnedBlock && required >= effectiveLimit
        ? pinBudgetMessage : memoryBudgetWarning(budget, 'diagnostics.the_selected_summaries_and_prompt_cannot_fit_the')));
    }
  }
  else if (state.preset) {
    const config = state.preset;
    const minimum = minimumVerbatimTurns(config, snapshot.turns, snapshot.turnInstruction);
    let pinnedFloor: number | undefined;
    if (hasPinnedBlock && required >= effectiveLimit && request.budget.inputTokens > effectiveLimit) {
      // Even after every eligible whole batch, minimum tail, residual turns,
      // pending input and the pinned block must still fit together.
      const completed = verbatim.filter(turn => turn.complete).length;
      const batches = Math.floor(Math.max(0, completed - minimum) / config.batchSize);
      pinnedFloor = batches ? measureWithoutMemory(verbatim.slice(batches * config.batchSize)) : required;
    }
    ({ next, blocked, blockedMessage } = nextCompaction(snapshot.turns, state, config, request.budget.inputTokens, budget, required, sizes, pinnedFloor, minimum));
  }
  else if (request.budget.inputTokens > effectiveLimit) {
    ({ blocked, blockedMessage } = blockedText(hasPinnedBlock && required > effectiveLimit
      ? pinBudgetMessage : message("diagnostics.full_history_exceeds_the_input_limit_select_a")));
  }
  const reusable = next ? savedReplacement(snapshot, next)?.node : null;
  return { inputTokens: request.budget.inputTokens, method: request.budget.method, counting: request.budget.counting, targetInputTokens: snapshot.settings.targetInputTokens, effectiveLimit, limitKind: budget.kind, verbatimTurnIds: request.history!.verbatimTurnIds, next, ready: !blocked && !next, blocked, blockedMessage, stale, repairCount: repairQueue(snapshot.turns, state).length, ...(reusable ? { reusable: { id: reusable.id, revision: reusable.revision } } : {}) };
}

type SummarySource = { turn: number; user: string; assistant: string } | { level: number; text: string };

export function summarySourceSize(sources: ({ user: string; assistant: string } | { text: string })[]) {
  return sources.reduce((sum, item) => sum + ('text' in item
    ? countText(item.text) : countText(item.user) + countText(item.assistant)), 0);
}

export function requestedSummaryTokens(config: ContextPreset, level: number, tokens: number, existingText?: string): number {
  if (!config.summaryPercent) return config.summaryTokens;
  // A custom repair prompt may use the macro. Preserve the existing level of detail.
  if (existingText !== undefined) return Math.max(1, countText(modelText(existingText)));
  const percent = level === 1 ? config.summaryPercent.extraction : config.summaryPercent.promotion;
  return Math.max(1, Math.round(tokens * percent / 100));
}

export function summaryInstructions(snapshot: EngineSnapshot, config: ContextPreset, level: number, targetTokens: number, repairing = false) {
  const template = repairing ? config.repairPrompt : level === 1 ? config.extractionPrompt : config.promotionPrompt;
  const values: Record<string, string> = { target_tokens: String(targetTokens), level: String(level), user: snapshot.sources.persona?.name ?? 'You', char: snapshot.sources.character?.name ?? 'Character' };
  const prompt = config.summaryPercent && !repairing && !/{{\s*target_tokens\s*}}/i.test(template)
    ? template + '\n\nAim for roughly {{target_tokens}} tokens.' : template;
  return modelText(prompt.replace(/{{\s*(target_tokens|level|user|char)\s*}}/gi, (match, name: string) => values[name.toLowerCase()] ?? match));
}

export function summaryRequest(snapshot: EngineSnapshot, operation: ContextOperation, connection: NonNullable<EngineSnapshot['connection']>, replacements = new Map<string, SummaryRef | null>(), previousRequest: RequestPreview | null = null): { request: RequestPreview; prior: SummaryRef[]; targetTokens: number; sourceTokens: number } {
  const config = snapshot.context.preset;
  if (!config) throw new AppError(422, 'context_required', message("errors.select_a_context_preset_first"));
  const ids = new Set(operation.turnIds), turns = snapshot.turns.filter(turn => ids.has(turn.id));
  const inputs = operation.repair ? repairInputs(snapshot, operation, previousRequest) : null;
  const summaryInput = (ref: SummaryRef) => {
    const node = nodeFor(snapshot.context, ref);
    if (!node) throw new AppError(422, 'invalid_context', message('errors.a_source_summary_is_missing'));
    assertCleanSummaryInput(node);
    return { level: node.level, text: modelText(node.text) };
  };
  const repairing = inputs && !inputs.rebuilding;
  let source: SummarySource[] = [];
  if (!repairing) {
    source = operation.level === 1 ? snapshot.turns.flatMap((turn, index) => ids.has(turn.id)
      ? [{ turn: index + 1, user: modelText(turn.user.text), assistant: modelText(turn.assistant.text) }] : [])
      : operation.children.map(summaryInput);
  }
  const sourceTokens = summarySourceSize(source);
  const targetTokens = requestedSummaryTokens(config, operation.level, sourceTokens, repairing ? inputs.old.text : undefined);
  const instructions = summaryInstructions(snapshot, config, operation.level, targetTokens, !!repairing);
  if (inputs) {
    const payload = inputs.rebuilding ? {
      task: 'Reconstruct this memory from the complete current sources. The previous output was unusable and is deliberately unavailable. Return only the complete replacement. Incorporate the supplied clean editorial corrections, if any, and use earlier memory only to clarify references.',
      sources: source,
      earlier_memory: inputs.prior.map(summaryInput), corrections: inputs.corrections.map(summaryInput),
    } : {
      task: 'Apply only the necessary factual corrections from these input changes to the existing summary. Return the complete summary with all unaffected text preserved exactly. If no correction belongs in this memory, return the existing summary exactly. When a previous input is marked unusable_summary, its text is deliberately withheld: incorporate its replacement and correct affected conclusions; do not interpret withheld text as an unchanged input.',
      previous_summary: modelText(inputs.old.text), previously_manually_corrected: inputs.old.manual,
      coverage_unchanged: inputs.structureUnchanged, previous_inputs_available: inputs.known,
      changes: inputs.changes,
    };
    const messages: Message[] = [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(payload) }];
    const physicalInput = connection.contextWindow - connection.maxOutputTokens;
    const { contentTokens: messageTokens, ...measurement } = countInput(messages);
    if (measurement.inputTokens > physicalInput) throw new AppError(422, 'summary_window_exceeded', inputs.rebuilding
      ? message('refusals.reconstruction_too_large') : message("errors.the_existing_summary_repair_instructions_and_complete_input"));
    return { targetTokens, sourceTokens, prior: inputs.prior, request: {
      ...chatCompletionRequest(connection, messages), messageTokens,
      coverage: turns.map(sourceOf), ...(operation.level === 1 ? { summarySources: inputs.currentSources } : {}),
      budget: { ...measurement, targetInputTokens: physicalInput, reservedOutputTokens: connection.maxOutputTokens, contextWindow: connection.contextWindow },
    } };
  }
  const sourceMessage: Message = { role: 'user', content: JSON.stringify({ task: 'Summarize only the supplied sources.', sources: source }) };
  const messages: Message[] = [{ role: 'system', content: instructions }, sourceMessage];
  const physicalInput = connection.contextWindow - connection.maxOutputTokens;
  if (estimateInputTokens(messages) > physicalInput) throw new AppError(422, 'summary_window_exceeded', message("errors.this_fixed_source_batch_and_summary_instructions_do"));
  const first = snapshot.turns.findIndex(turn => turn.id === operation.turnIds[0]);
  const prior: SummaryRef[] = [];
  const byRef = new Map(snapshot.context.summaries.map(node => [refKey(node), node]));
  const latest = new Map(latestApproved(snapshot.context).map(node => [node.id, node]));
  const positions = new Map(snapshot.turns.map((turn, index) => [turn.id, index]));
  const position = (id: string | undefined) => positions.get(id ?? '') ?? -1;
  const currentRef = (ref: SummaryRef) => replacements.has(refKey(ref)) ? replacements.get(refKey(ref)) : latest.get(ref.id) ?? ref;
  const earlier = snapshot.context.selected.map(currentRef).filter((ref): ref is SummaryRef => Boolean(ref)).flatMap(ref => {
    const node = byRef.get(refKey(ref));
    return node?.turns.length && position(node.turns.at(-1)?.turnId) < first ? [node] : [];
  });
  const usedPriorTurns = new Set<string>();
  const priorNodes = earlier.filter(node => {
    if (node.turns.some(source => usedPriorTurns.has(source.turnId))) return false;
    node.turns.forEach(source => usedPriorTurns.add(source.turnId)); return true;
  }).sort((a, b) => position(a.turns[0].turnId) - position(b.turns[0].turnId)).slice(-3);
  // Bounded earlier context only. Never add later events to a summary's sources.
  for (const node of [...priorNodes].reverse()) {
    if (!node) continue;
    assertCleanSummaryInput(node);
    const candidate: Message = { role: 'system', content: earlierMemoryPrefix + modelText(node.text) };
    const insert = 1;
    const proposed = [...messages.slice(0, insert), candidate, ...messages.slice(insert)];
    if (estimateInputTokens(proposed) <= physicalInput) { messages.splice(insert, 0, candidate); prior.unshift({ id: node.id, revision: node.revision }); }
  }
  const { contentTokens: messageTokens, ...measurement } = countInput(messages);
  // Ordinary extraction can recover its baseline from the provider JSON. When
  // display images were excluded, retain the original source separately for repair.
  const filteredSources = operation.level === 1 && turns.some(turn => modelText(turn.user.text) !== turn.user.text || modelText(turn.assistant.text) !== turn.assistant.text);
  return { targetTokens, sourceTokens, prior, request: {
    ...chatCompletionRequest(connection, messages), messageTokens,
    coverage: turns.map(sourceOf), ...(filteredSources ? { summarySources: turns.map(turn => ({ turnId: turn.id, user: turn.user.text, assistant: turn.assistant.text })) } : {}),
    budget: { ...measurement, targetInputTokens: physicalInput, reservedOutputTokens: connection.maxOutputTokens, contextWindow: connection.contextWindow },
  } };
}
