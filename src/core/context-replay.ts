import { requestInputLimit } from '../shared/memory-mode.js';
import type { EngineSnapshot } from '../shared/contracts.js';
import { refKey, type ContextOperation, type ContextPlan, type ContextState, type SummaryNode, type SummaryRef } from '../shared/context.js';
import { hasPromptMarker } from '../shared/library.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import { AppError } from './errors.js';
import { latestApproved } from './context-corrections.js';
import { minimumTailDiagnostic, memoryBudgetWarning, rankedPromotions, staleSummaries } from './context.js';
import { operationKey, savedSummaries } from './context-reuse.js';
import { managedInputCosts, summarySeparator, summaryText } from './prompt.js';
import { refusalAffected } from './summary-refusals.js';
import { countText } from './tokens.js';
import { minimumVerbatimTurns } from './memory-tail.js';

type ReplayDecision = {
  next: ContextOperation | null;
  blocked?: LocalizedMessage;
  saved?: SummaryNode;
};

export type ReplayFrame = ReplayDecision & { snapshot: EngineSnapshot; plan: ContextPlan; maySupersede: boolean };

const reference = ({ id, revision }: SummaryRef): SummaryRef => ({ id, revision });
const turnIds = (node: SummaryNode) => node.turns.map(turn => turn.turnId);
const asOperation = (node: SummaryNode): ContextOperation => ({ level: node.level, turnIds: turnIds(node), children: node.children });

/** A run follows one working prefix, independently of when it can be selected. */
export class PreparationReplay {
  private readonly base: EngineSnapshot;
  private active: SummaryNode[] = [];
  private cutoff = 0;
  private joined = 0;
  private readonly byStart = new Map<number, SummaryNode[]>();
  private readonly exact = new Map<string, SummaryNode[]>();
  private readonly alternatives = new Map<string, number>();
  private readonly positions: Map<string, number>;
  private readonly sizes = new Map<string, number>();
  private readonly finalSizes = new Map<string, number>();
  private readonly layout = new Set<string>();
  private readonly costs;
  private readonly config;
  private readonly budget;
  private readonly lastCutoff;
  private readonly pinnedFloor;
  private readonly hasMessages;
  private readonly stale: SummaryRef[];
  private readonly obstruction?: LocalizedMessage;

  constructor(snapshot: EngineSnapshot, savedLayout: ContextState = snapshot.context, start: 'originals' | 'committed' | 'prepare' = 'prepare',
    private optionalSteps = 0) {
    this.base = { ...snapshot };
    const { connection, context, settings, sources, turns } = snapshot;
    if (!hasPromptMarker(sources.prompt, 'summary')) throw new AppError(422, 'summaries_disabled', message('errors.summaries_are_disabled_enable_a_summary_marker_in'));
    if (!connection) throw new AppError(422, 'connection_required', message('errors.select_a_roleplay_connection_to_measure_the_complete'));
    if (!context.preset) throw new AppError(422, 'context_required', message('errors.select_a_context_preset_first'));
    this.config = context.preset;
    this.hasMessages = hasPromptMarker(sources.prompt, 'messages');
    this.positions = new Map(turns.map((turn, index) => [turn.id, index + 1]));
    this.costs = managedInputCosts(connection, settings, turns, sources, snapshot.loreResolution, snapshot.turnInstruction);
    this.budget = requestInputLimit(this.costs.budget);
    const minimum = minimumVerbatimTurns(this.config, turns, snapshot.turnInstruction);
    this.lastCutoff = this.hasMessages ? Math.max(0, turns.filter(turn => turn.complete).length - minimum) : context.archivedTurnIds.length;

    // Preserve the active layout unless a larger protected tail requires replay from originals.
    if (start === 'prepare') start = this.costs.budget.memoryMode === 'cache' && context.archivedTurnIds.length <= this.lastCutoff
      ? 'committed' : 'originals';

    const nodes = new Map(context.summaries.map(node => [refKey(node), node]));
    const layoutNodes = savedLayout === context ? nodes : new Map(savedLayout.summaries.map(node => [refKey(node), node]));
    // An older batch size remains eligible on the established coverage layout.
    // Prior-context references do not establish coverage boundaries.
    const rememberLayout = (ref: SummaryRef) => {
      if (this.layout.has(refKey(ref))) return;
      this.layout.add(refKey(ref));
      layoutNodes.get(refKey(ref))?.children.forEach(rememberLayout);
    };
    savedLayout.selected.forEach(rememberLayout);
    const stale = staleSummaries(turns, context), refused = refusalAffected(context);
    this.stale = context.selected.filter(ref => stale.has(refKey(ref)));
    const selected = context.selected.flatMap(ref => {
      const node = nodes.get(refKey(ref));
      return node?.approved ? [node] : [];
    });
    const coverage = selected.flatMap(turnIds);
    if (context.selected.some(ref => refused.has(refKey(ref)))) this.obstruction = message('refusals.resolve_before_using_memory');
    else if (this.stale.length || selected.length !== context.selected.length || coverage.length !== context.archivedTurnIds.length
      || coverage.some((id, i) => id !== turns[i]?.id || id !== context.archivedTurnIds[i])) {
      this.obstruction = message('diagnostics.selected_memory_is_out_of_date_generate_a');
    }
    if (start === 'committed' && context.archivedTurnIds.length > this.lastCutoff && !this.obstruction) {
      this.obstruction = minimumTailDiagnostic;
    }
    if (!this.hasMessages || start === 'committed') {
      this.active = selected;
      this.cutoff = context.archivedTurnIds.length;
      this.joined = selected.reduce((total, node) => total + this.size(node), 0);
    }

    for (const node of latestApproved(context)) {
      for (const source of node.turns) {
        const key = this.alternativeKey(node.level, source.turnId);
        this.alternatives.set(key, (this.alternatives.get(key) ?? 0) + 1);
      }
    }
    const available = savedSummaries(turns, context).filter(node => this.end(node) <= this.lastCutoff);
    for (const node of available) {
      const start = this.start(node);
      const byStart = this.byStart.get(start) ?? [];
      byStart.push(node);
      this.byStart.set(start, byStart);
      const key = operationKey(asOperation(node));
      const exact = this.exact.get(key) ?? [];
      exact.push(node);
      this.exact.set(key, exact);
    }

    const variableBatches = available.some(node => node.level === 1 && this.layout.has(refKey(node)) && node.turns.length !== this.config.batchSize);
    const residual = this.hasMessages && !variableBatches ? Math.max(0, this.lastCutoff - this.cutoff) % this.config.batchSize : 0;
    this.pinnedFloor = this.costs.tailInput[this.lastCutoff - residual];
  }

  private start(node: SummaryNode) { return (this.positions.get(node.turns[0]?.turnId) ?? 0) - 1; }
  private end(node: SummaryNode) { return this.start(node) + node.turns.length; }
  private alternativeKey(level: number, turnId: string) { return `${level}:${turnId}`; }

  private size(node: SummaryNode): number {
    const key = refKey(node);
    const known = this.sizes.get(key);
    if (known !== undefined) return known;
    const text = summaryText(node, this.positions);
    // Each next "[Memory" header starts a new o200k pre-token after the
    // separator. Count the separator with the preceding summary.
    const joined = countText(text + summarySeparator);
    this.sizes.set(key, joined);
    this.finalSizes.set(key, countText(text));
    return joined;
  }

  private measure(cutoff: number, joined: number, last?: SummaryNode): number {
    const tail = this.costs.tailInput[cutoff];
    if (!last) return tail;
    const withoutLast = joined - this.size(last);
    return tail + this.costs.summaryFrame + withoutLast + (this.finalSizes.get(refKey(last)) ?? 0);
  }

  private promotionLocation(operation: ContextOperation): number {
    return this.active.findIndex(node => refKey(node) === refKey(operation.children[0]));
  }

  private replacementInput(operation: ContextOperation, node: SummaryNode): number {
    if (operation.level === 1) return this.measure(this.end(node), this.joined + this.size(node), node);
    const start = this.promotionLocation(operation);
    const end = start + operation.children.length;
    const replaced = this.active.slice(start, end).reduce((total, child) => total + this.size(child), 0);
    return this.measure(this.cutoff, this.joined - replaced + this.size(node), end === this.active.length ? node : this.active.at(-1));
  }

  private matchesChildren(parent: SummaryNode, start: number, level: number): boolean {
    const last = this.active[start + parent.children.length - 1];
    return parent.level === level + 1 && parent.children.length >= 2 && last !== undefined && this.end(last) === this.end(parent) && parent.children.every((ref, offset) => {
      const child = this.active[start + offset];
      return child?.level === level && refKey(child) === refKey(ref);
    });
  }

  private promotions(input: number) {
    const groupSizes = new Map<number, number>();
    for (const [index, first] of this.active.entries()) {
      if (index > 0 && this.active[index - 1].level === first.level) continue;
      for (const parent of this.byStart.get(this.start(first)) ?? []) {
        if (!this.layout.has(refKey(parent)) || !this.matchesChildren(parent, index, first.level)) continue;
        const retained = this.active.slice(index + parent.children.length, index + parent.children.length + this.config.retainedPerLevel);
        if (retained.length < this.config.retainedPerLevel || retained.some(node => node.level !== first.level)
          || this.replacementInput(asOperation(parent), parent) >= input) continue;
        groupSizes.set(first.level, parent.children.length);
        break;
      }
    }
    return rankedPromotions(this.active, this.config, this.sizes, groupSizes);
  }

  private maySupersede({ next, saved }: ReplayDecision): boolean {
    // Replaying an already accepted boundary is not a new supersession.
    return Boolean(next && !(saved && this.layout.has(refKey(saved))) && next.turnIds.some(id =>
      (this.alternatives.get(this.alternativeKey(next.level, id)) ?? 0) > Number(Boolean(saved))));
  }

  next(): ReplayFrame {
    const decision = this.decide();
    const { next, blocked, saved } = decision;
    const { context, settings, turns } = this.base;
    const inputTokens = this.measure(this.cutoff, this.joined, this.active.at(-1));
    const plan: ContextPlan = {
      inputTokens, targetInputTokens: this.costs.budget.memoryMode === 'maximum' || this.costs.budget.memoryMode === 'cache' ? this.budget.limit : settings.targetInputTokens,
      effectiveLimit: this.budget.limit, limitKind: this.budget.kind,
      method: this.costs.budget.method, counting: this.costs.budget.counting,
      verbatimTurnIds: this.hasMessages ? turns.slice(this.cutoff).map(turn => turn.id) : [],
      next, ready: !blocked && !next, blocked: blocked?.fallback ?? null, blockedMessage: blocked, stale: this.stale,
      ...(saved ? { reusable: reference(saved) } : {}),
    };
    const snapshot = { ...this.base, context: { ...context,
      selected: this.active.map(reference), archivedTurnIds: turns.slice(0, this.cutoff).map(turn => turn.id) } };
    return { ...decision, snapshot, plan, maySupersede: this.maySupersede(decision) };
  }

  advanceSaved(): boolean {
    const decision = this.decide();
    if (!decision.saved || this.maySupersede(decision)) return false;
    this.advance(decision, decision.saved);
    return true;
  }

  private decide(): ReplayDecision {
    if (this.obstruction) return { next: null, blocked: this.obstruction };
    const input = this.measure(this.cutoff, this.joined, this.active.at(-1));
    const { limit } = this.budget;
    const maximum = this.costs.budget.memoryMode === 'maximum';
    const optional = this.costs.budget.memoryMode === 'cache' && this.optionalSteps > 0;
    if (!maximum && !optional && input <= limit) return { next: null };
    const required = this.costs.tailInput[this.cutoff];
    const { config, lastCutoff, cutoff } = this;
    if (!maximum && input > limit && this.costs.hasPins && this.pinnedFloor >= limit) return { next: null, blocked: message('pins.required_budget') };

    if (this.hasMessages && cutoff < lastCutoff) {
      const leaves = this.byStart.get(cutoff) ?? [];
      const eligible = (node: SummaryNode) => node.level === 1 && this.replacementInput(asOperation(node), node) < input;
      const saved = leaves.find(node => this.layout.has(refKey(node)) && eligible(node))
        ?? leaves.find(node => node.turns.length === config.batchSize && eligible(node));
      if (saved) return { next: asOperation(saved), saved };
      if (cutoff + config.batchSize <= lastCutoff) {
        const batch = this.base.turns.slice(cutoff, cutoff + config.batchSize);
        return { next: { level: 1, turnIds: batch.map(turn => turn.id), children: [] } };
      }
    }
    if (optional && input <= limit && required >= limit) return { next: null };
    if (!maximum && required >= limit) {
      if (this.costs.hasPins) return { next: null, blocked: message('pins.required_budget') };
      return { next: null, blocked: memoryBudgetWarning(this.budget, required > limit
        ? 'diagnostics.the_required_verbatim_tail_pending_input_and_prompt'
        : 'diagnostics.no_input_capacity_remains_for_summaries_covering_archived') };
    }
    const next = this.promotions(input)[0];
    if (!next) {
      if (optional && input <= limit) return { next: null };
      if (maximum) return { next: null, blocked: input > limit ? message('memory.compact_over_capacity', { excess: input - limit }) : undefined };
      return { next: null, blocked: memoryBudgetWarning(this.budget, this.hasMessages ? 'diagnostics.no_complete_promotion_group_satisfies_the_retained_summary'
        : 'diagnostics.the_selected_summaries_and_prompt_cannot_fit_the') };
    }
    const parents = this.exact.get(operationKey(next)) ?? [];
    const shrinks = (node: SummaryNode) => this.replacementInput(next, node) < input;
    const saved = parents.find(node => this.layout.has(refKey(node)) && shrinks(node)) ?? parents.find(shrinks);
    return { next, saved };
  }

  get hasOptionalSteps() { return this.optionalSteps > 0; }
  reduceOptionalSteps(steps: number) { this.optionalSteps = Math.min(this.optionalSteps, steps); }

  advance(frame: ReplayDecision, node: SummaryNode) {
    if (this.optionalSteps > 0) this.optionalSteps--;
    const operation = frame.next;
    if (!operation) throw new Error('Cannot advance a finished memory replay');
    if (operation.level === 1) {
      this.active.push(node);
      this.cutoff += node.turns.length;
      this.joined += this.size(node);
    } else {
      const removed = this.active.splice(this.promotionLocation(operation), operation.children.length, node);
      this.joined += this.size(node) - removed.reduce((total, child) => total + this.size(child), 0);
    }
    if (!frame.saved) {
      this.base.context = { ...this.base.context, summaries: [...this.base.context.summaries, node] };
      for (const source of node.turns) {
        const key = this.alternativeKey(node.level, source.turnId);
        this.alternatives.set(key, (this.alternatives.get(key) ?? 0) + 1);
      }
    }
  }

  updateRevisions({ sourceRevision, selectionRevision }: { sourceRevision: number; selectionRevision?: number }) {
    this.base.revision = sourceRevision;
    if (selectionRevision !== undefined) this.base.context = { ...this.base.context, revision: selectionRevision };
  }
}

export function replayChangesSelection(frame: ReplayFrame, committed: ContextState): boolean {
  const selected = frame.snapshot.context.selected;
  return selected.length !== committed.selected.length || selected.some((ref, i) => refKey(ref) !== refKey(committed.selected[i]));
}

/** Inspect through uninterrupted saved reuse, with no selection or job writes. */
export function inspectPreparation(snapshot: EngineSnapshot, optionalSteps = 0): ReplayFrame {
  const replay = new PreparationReplay(snapshot, snapshot.context, 'prepare', optionalSteps);
  while (replay.advanceSaved()) { /* Saved operations only move the working prefix forward. */ }
  return replay.next();
}
