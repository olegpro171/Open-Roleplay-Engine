import { cachePlan } from '../core/cache-plan.js';
import { cacheOrigin, readCacheEvidence } from '../persistence/cache-evidence.js';
import type { CacheForecast } from '../shared/cache-forecast.js';
import { requestInputLimit } from '../shared/memory-mode.js';
import { minimumVerbatimTurns } from '../core/memory-tail.js';
import { roleplayConnectionId } from '../shared/chat-defaults.js';
import { randomUUID } from 'node:crypto';
import { message, type LocalizedMessage } from '../shared/localization.js';
import { defaultChatBehavior, type ChatBehavior } from '../shared/chat-behavior.js';
import type { EngineSnapshot } from '../shared/contracts.js';
import { assembleRequest } from '../core/prompt.js';
import { fitsInputTarget } from '../core/input-target.js';
import { setImmediate as yieldForCommands, setTimeout as delay } from 'node:timers/promises';
import { AppError } from '../core/errors.js';
import { contextPlan, summaryRequest } from '../core/context-plan.js';
import { replayChangesSelection, PreparationReplay, type ReplayFrame } from '../core/context-replay.js';
import { belowMinimumTail, minimumTailDiagnostic, nextRepair } from '../core/context.js';
import { generateSummary, RefusedSummaryError } from './summarizer.js';
import { RecordedStream } from './response-inspection.js';
import { recordFailure } from './operation-failure.js';
import { attemptRecorder } from '../persistence/request-history.js';
import type { Store } from '../persistence/store.js';
import type { Provider } from '../provider/openai.js';
import type { ContextJob, PreparationDeletionPreview, RepairAction, SummaryRetry, SummaryNode, SummaryPhase, ContextJobProgress } from '../shared/context.js';
import { hasPromptMarker } from '../shared/library.js';
import type { LoreRegexPool } from './lore-regex.js';
import { resolveRequestLore } from './lore-resolution.js';
import type { LoreResolution } from '../shared/lorebook.js';

type ActivePreparation = {
  controller: AbortController; task: Promise<void>; generationId: string | null; stream: RecordedStream;
  replay?: PreparationReplay;
  inFlight?: ReplayFrame;
  recordingFailure: boolean;
};

const afterReplyId = (generationId: string) => `after:${generationId}`;

export class ContextCoordinator {
  private active = new Map<string, ActivePreparation>();
  private phases = new Map<string, SummaryPhase>();
  private retrying = new Set<string>();
  private deletionReviews = new Map<string, { token: string; preview: Omit<PreparationDeletionPreview, 'token'>; replay?: ReplayFrame; resume: () => void }>();
  private stopping = false;
  private preflights = new Set<AbortController>();
  constructor(private store: Store, private provider: Provider, private changed: (chatId: string) => void, private loreRegex: LoreRegexPool) {}
  liveProgress(id: string): Pick<ContextJobProgress, 'phase' | 'retrying' | 'deletionReviewToken'> {
    const review = this.deletionReviews.get(id);
    if (review) return { deletionReviewToken: review.token };
    return this.retrying.has(id) ? { retrying: true } : { phase: this.phases.get(id) };
  }
  deletionPreview(id: string): PreparationDeletionPreview {
    const review = this.deletionReviews.get(id);
    if (!review || this.store.contexts.job(id).status !== 'running') throw new AppError(409, 'memory_impact_changed', message('memory.cleanup_changed'));
    return { token: review.token, ...review.preview };
  }
  confirmDeletion(id: string, token: string) {
    const review = this.deletionReviews.get(id);
    if (this.stopping || !review || review.token !== token) throw new AppError(409, 'memory_impact_changed', message('memory.cleanup_changed'));
    this.store.contexts.confirmPreparationDeletion(id, review.preview, review.replay);
    this.deletionReviews.delete(id);
    review.resume();
  }
  private async waitForDeletionReview(job: ContextJob, preview: Omit<PreparationDeletionPreview, 'token'>, signal: AbortSignal, replay?: ReplayFrame) {
    if (signal.aborted || this.stopping) return;
    const token = randomUUID();
    let abort: (() => void) | undefined;
    try {
      await new Promise<void>(resolve => {
        abort = resolve;
        signal.addEventListener('abort', abort, { once: true });
        this.deletionReviews.set(job.id, { token, preview, replay, resume: resolve });
        this.changed(job.chatId);
      });
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
      this.deletionReviews.delete(job.id);
    }
  }
  progress(id: string): ContextJobProgress {
    const { status, working } = this.store.contexts.job(id);
    return { status, ...(status === 'running' ? this.liveProgress(id) : {}), ...(working ? { working } : {}) };
  }
  hasActiveWork() { return this.active.size > 0 || this.preflights.size > 0; }
  async startResolved(chatId: string, revision: number, requestId: string, mode: Exclude<ContextJob['mode'], 'refresh'>, retry?: SummaryRetry) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    const existing = this.store.contexts.commandJob(chatId, requestId, mode, retry);
    if (existing) return { jobId: existing.id };
    this.store.checkRevision(revision, chatId);
    const lore = await this.resolveLore(chatId);
    return this.start(chatId, revision, requestId, mode, lore, retry);
  }
  start(chatId: string, revision: number, requestId: string, mode: Exclude<ContextJob['mode'], 'refresh'>, lore?: LoreResolution | null, retry?: SummaryRetry) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    const { job, fresh } = this.store.contexts.begin(chatId, revision, requestId, mode, null, lore, retry);
    if (fresh) void this.dispatch(job);
    return { jobId: job.id };
  }
  repairAction(id: string, revision: number, requestId: string, action: RepairAction, text?: string) {
    if (action === 'close') this.active.get(id)?.stream.flush();
    const result = this.store.contexts.repairAction(id, revision, requestId, action, text);
    if (result.fresh && action === 'close') this.active.get(id)?.controller.abort();
    if (result.fresh && result.job.status === 'running') void this.dispatch(result.job);
    this.changed(result.job.chatId);
    return { jobId: id };
  }
  private async resolveLore(chatId: string) {
    const controller = new AbortController();
    this.preflights.add(controller);
    try {
      const lore = await resolveRequestLore(this.store.engineSnapshot(chatId), this.loreRegex, controller.signal);
      if (this.stopping || controller.signal.aborted) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
      return lore;
    } finally { this.preflights.delete(controller); }
  }
  async repairActionResolved(id: string, revision: number, requestId: string, action: RepairAction, text?: string) {
    if (action !== 'regenerate' || this.store.contexts.job(id).repairCommands?.[requestId]) return this.repairAction(id, revision, requestId, action, text);
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    const job = this.store.contexts.job(id);
    this.store.checkRevision(revision, job.chatId);
    const lore = await this.resolveLore(job.chatId);
    const result = this.store.contexts.repairAction(id, revision, requestId, action, text, lore);
    if (result.fresh && result.job.status === 'running') void this.dispatch(result.job);
    this.changed(result.job.chatId);
    return { jobId: id };
  }
  private dispatch({ id, chatId, generationId }: ContextJob, options: {
    parentSignal?: AbortSignal; forecast?: CacheForecast; failure?: string | LocalizedMessage;
  } = {}): Promise<void> {
    const { parentSignal, forecast, failure } = options;
    const controller = new AbortController();
    const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
    const stream = new RecordedStream();
    const operation: ActivePreparation = { controller, task: Promise.resolve(), generationId, stream, recordingFailure: Boolean(failure) };
    operation.task = Promise.resolve().then(() => failure
      ? this.fail(id, operation, signal, failure)
      : this.run(id, chatId, signal, operation, forecast))
      .finally(() => {
        if (this.active.get(id) !== operation) return;
        this.active.delete(id);
        this.phases.delete(id);
        this.changed(chatId);
      });
    this.active.set(id, operation);
    this.changed(chatId);
    return operation.task;
  }
  prepareHandoff(id: string, generationId: string, sourceRevision: number) {
    const operation = this.active.get(id);
    if (!operation || operation.recordingFailure || operation.generationId || operation.controller.signal.aborted) {
      throw new AppError(409, 'inactive_context_job', message("errors.this_memory_operation_is_no_longer_active"));
    }
    // Only change live ownership once Send's transaction has committed.
    return async () => {
      operation.generationId = generationId;
      // Send advanced the branch revision without changing the completed history.
      // Keep the exact paid step, including any retry wait, on that same history.
      operation.replay?.updateRevisions({ sourceRevision });
      if (operation.inFlight) operation.inFlight.snapshot.revision = sourceRevision;
      // Replan a paused review so approval still requires the current revision.
      const review = this.deletionReviews.get(id);
      if (review) {
        this.deletionReviews.delete(id);
        review.resume();
      }
      await operation.task;
      this.requirePrepared(id);
    };
  }
  private savedLayout(snapshot: EngineSnapshot, generationId?: string | null) {
    return generationId && this.store.generation(generationId)?.kind === 'regeneration'
      ? this.store.contexts.savedState(snapshot.id) : snapshot.context;
  }

  forecast(snapshot: EngineSnapshot, generationId?: string | null): CacheForecast | undefined {
    if (snapshot.settings.memoryMode !== 'cache' || !snapshot.connection || !snapshot.context.preset
      || !hasPromptMarker(snapshot.sources.prompt, 'summary')) return;
    const id = snapshot.context.preset.connectionId;
    let memory: EngineSnapshot['connection'] = snapshot.connection;
    if (id) {
      try { memory = this.store.connection(id); }
      catch (error) {
        if (!(error instanceof AppError) || error.code !== 'missing_connection') throw error;
        memory = null;
      }
    }
    return cachePlan(snapshot, memory, readCacheEvidence(this.store.sqlite, snapshot, memory), this.savedLayout(snapshot, generationId));
  }

  private async needsMaximumPreparation(snapshot: EngineSnapshot, generationId?: string, signal?: AbortSignal) {
    const replay = new PreparationReplay(snapshot, this.savedLayout(snapshot, generationId));
    for (let reused = 1; replay.advanceSaved(); reused++) {
      if (reused % 32 === 0) await yieldForCommands();
      if (signal?.aborted || this.stopping) return false;
    }
    const frame = replay.next();
    return !frame.plan.ready || replayChangesSelection(frame, snapshot.context);
  }

  async prepareForGeneration(chatId: string, generationId: string, signal: AbortSignal, behavior: ChatBehavior) {
    if (signal.aborted || this.stopping) return;
    const snapshot = { ...this.store.generationSnapshot(generationId), loreResolution: this.store.loreOperation(generationId) };
    if (!snapshot.connection || !hasPromptMarker(snapshot.sources.prompt, 'summary') || !snapshot.context.preset) return;
    // Target mode only triggers on target pressure. Final assembly always checks physical capacity.
    const request = assembleRequest(snapshot.connection, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context,
      { validateLimits: false, lore: snapshot.loreResolution, turnInstruction: snapshot.turnInstruction });
    let forecast: CacheForecast | undefined;
    if (request.budget.memoryMode === 'cache') {
      forecast = this.forecast(snapshot, generationId);
      if (forecast && !forecast.chosen && request.budget.inputTokens <= requestInputLimit(request.budget).limit) return forecast;
    } else if (request.budget.memoryMode === 'maximum') {
      if (!await this.needsMaximumPreparation(snapshot, generationId, signal) || signal.aborted || this.stopping) return;
    } else if (fitsInputTarget(request.budget.inputTokens, snapshot.settings.targetInputTokens, behavior)) {
      if (hasPromptMarker(snapshot.sources.prompt, 'messages') && belowMinimumTail(snapshot.turns, snapshot.context, minimumVerbatimTurns(snapshot.context.preset, snapshot.turns, snapshot.turnInstruction))) {
        throw new AppError(422, 'context_blocked', minimumTailDiagnostic);
      }
      return;
    }
    const retry = behavior.autoRetryMemory ? { maxRetries: behavior.memoryMaxRetries } : undefined;
    const { job, fresh } = this.store.contexts.begin(chatId, snapshot.revision, generationId, 'prepare', generationId, undefined, retry);
    if (fresh) await this.dispatch(job, { parentSignal: signal, forecast });
    this.requirePrepared(job.id);
    return forecast;
  }
  private requirePrepared(id: string) {
    const completed = this.store.contexts.job(id);
    if (completed.status !== 'succeeded') throw new AppError(422, 'context_failed', completed.errorMessage ?? completed.error ?? message('memory.preparation_did_not_finish'));
  }
  afterReplyJob(chatId: string, generationId: string) {
    // A later Send can take ownership of this job. Its original request
    // identity still identifies the reply that triggered it.
    return this.store.sqlite.prepare<[string, string], { jobId: string; status: string }>(`
      SELECT id AS jobId, json_extract(data,'$.status') AS status FROM context_jobs
      WHERE chat_id=? AND request_id=?`).get(chatId, afterReplyId(generationId));
  }
  async prepareAfterGeneration(chatId: string, generationId: string, behavior: ChatBehavior) {
    const snapshot = this.store.engineSnapshot(chatId);
    if (this.stopping || snapshot.settings.memoryMode === 'cache' || !snapshot.connection || !snapshot.context.preset || !hasPromptMarker(snapshot.sources.prompt, 'summary')) return;
    let lore: LoreResolution | null = null;
    let failure: string | LocalizedMessage | undefined;
    try {
      if (snapshot.sources.lorebook) lore = await this.resolveLore(chatId);
      const request = assembleRequest(snapshot.connection, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context, { validateLimits: false, allowStale: true, lore });
      if (request.budget.memoryMode === 'maximum') {
        if (!await this.needsMaximumPreparation({ ...snapshot, loreResolution: lore })) return;
      } else if (request.budget.inputTokens <= snapshot.settings.targetInputTokens) return;
    } catch (error) {
      failure = error instanceof AppError ? error.localized ?? error.message : message('diagnostics.memory_preparation_failed_check_the_connection_and_retry');
    }
    if (this.stopping) return;
    // Lore resolution can yield. A newer command owns the chat if it changed
    // in that interval; its own Send/completion checks will govern preparation.
    if (!this.postResponseStillCurrent(snapshot, generationId)) return;
    const retry = behavior.autoRetryMemory ? { maxRetries: behavior.memoryMaxRetries } : undefined;
    const { job, fresh } = this.store.contexts.begin(chatId, snapshot.revision, afterReplyId(generationId), 'prepare', null, lore, retry, true);
    if (fresh) void this.dispatch(job, { failure });
  }
  private postResponseStillCurrent(snapshot: EngineSnapshot, generationId: string): boolean {
    if (this.store.generation(generationId)?.status !== 'succeeded') return false;
    try {
      this.store.checkRevision(snapshot.revision, snapshot.id);
      this.store.ensureIdle(snapshot.id);
      return true;
    } catch (error) {
      if (error instanceof AppError && ['revision_conflict', 'generation_running', 'context_running'].includes(error.code)) return false;
      throw error;
    }
  }
  private async run(id: string, chatId: string, signal: AbortSignal, active: ActivePreparation, forecast?: CacheForecast) {
    const { stream } = active;
    let reusedCount = 0;
    let consideredReuseCount = 0;
    try {
      while (!signal.aborted && !this.stopping) {
        let job = this.store.contexts.job(id);
        if (job.status !== 'running') return;
        let committed = this.store.contexts.operationSnapshot(id);
        if (job.mode === 'prepare' && !active.replay) {
          forecast ??= this.forecast(committed, job.generationId);
          active.replay = new PreparationReplay(committed, this.savedLayout(committed, job.generationId), 'prepare', forecast?.chosen);
          this.store.contexts.trackPlan(id, active.replay.next().plan);
          this.changed(chatId);
        }
        const replay = active.replay;
        let unreported = 0;
        while (replay?.advanceSaved()) {
          reusedCount++;
          if (++unreported % 32 === 0) {
            await yieldForCommands();
            if (signal.aborted || this.stopping) break;
            if (active.generationId !== job.generationId) job = this.store.contexts.job(id);
          }
        }
        if (signal.aborted || this.stopping) break;
        let frame = replay?.next();
        // Publish consecutive saved steps together before waiting on a provider or a review.
        // A fitting replay is published by finish, including runs with no selection change.
        if (replay && frame && !frame.plan.ready && reusedCount !== consideredReuseCount) {
          consideredReuseCount = reusedCount;
          const revisions = this.store.contexts.activateReusedProgress(id, frame, reusedCount);
          if (revisions) {
            replay.updateRevisions(revisions);
            frame = replay.next();
            job = this.store.contexts.job(id);
            committed = this.store.contexts.operationSnapshot(id);
            this.changed(chatId);
          }
        }
        const snapshot = frame?.snapshot ?? committed;
        const plan = frame?.plan ?? contextPlan(snapshot);
        const replacements = new Map();
        const repairing = job.mode === 'repair';
        const operation = repairing ? nextRepair(snapshot.turns, snapshot.context, replacements) : plan.next;
        if (!repairing) {
          this.store.contexts.trackPlan(id, plan, replay ? reusedCount : undefined);
          const deletion = this.store.contexts.previewPreparationDeletion(job, committed, plan, frame);
          if (deletion) {
            await this.waitForDeletionReview(job, deletion, signal, frame);
            active.replay = undefined;
            forecast = undefined;
            reusedCount = 0;
            consideredReuseCount = 0;
            continue;
          }
          if (plan.blocked) throw new AppError(422, 'context_blocked', plan.blockedMessage ?? plan.blocked);
        }
        if (!operation) {
          this.store.contexts.finish(id, 'succeeded', null, frame ? { frame, reusedCount } : undefined);
          this.changed(chatId);
          return;
        }
        if (replay && frame?.saved) {
          replay.advance(frame, frame.saved);
          reusedCount++;
          await yieldForCommands();
          continue;
        }
        if (repairing && this.store.contexts.revalidateRepair(id)) { this.changed(chatId); await yieldForCommands(); continue; }
        if (job.mode === 'step' && plan.reusable && this.store.contexts.reuseNext(id)) {
          this.changed(chatId);
          this.store.contexts.finish(id, 'succeeded');
          this.changed(chatId);
          return;
        }
        const connectionId = job.config.connectionId ?? roleplayConnectionId(snapshot.settings.connectionId);
        if (operation.turnIds.length && !connectionId) throw new AppError(422, 'summary_connection_required', message("errors.select_a_roleplay_connection_to_measure_the_complete"));
        const connection = operation.turnIds.length && connectionId ? this.store.connection(connectionId) : null;
        const prepared = connection ? summaryRequest(snapshot, operation, connection, replacements, operation.repair ? this.store.contexts.sourceRequest(job.chatId, operation.repair) : null) : { request: null, prior: [] };
        if (connectionId && prepared.request) prepared.request.cacheOrigin = cacheOrigin(this.store.sqlite, chatId, job.id, connectionId);
        const maxRetries = !repairing && job.retry ? job.retry.maxRetries || defaultChatBehavior.memoryMaxRetries : 0;
        let retries = 0;
        let saved: SummaryNode | undefined;
        active.inFlight = frame;
        while (!signal.aborted && !this.stopping) {
          const step = this.store.contexts.beginStep(id, operation, prepared.request, plan.inputTokens, frame, retries + 1);
          if (prepared.request) this.phases.set(id, 'connecting');
          this.changed(chatId);
          if (signal.aborted || this.stopping) break;
          let text: string;
          try {
            text = prepared.request && connectionId ? await generateSummary(this.provider, prepared.request, this.store.keyForGeneration(connectionId, prepared.request), signal, phase => {
              if (this.phases.get(id) === phase) return;
              this.phases.set(id, phase);
              this.changed(chatId);
            }, attemptRecorder(this.store.sqlite, 'memory', chatId, step.id, {
              connectionId, request: prepared.request, kind: repairing ? 'repair' : operation.level === 1 ? 'summary' : 'promotion',
              sourceTokens: repairing ? undefined : prepared.sourceTokens,
            }), stream) : '';
          } catch (error) {
            // Retry only provider/output failures. Planning and commit failures need user action.
            if (signal.aborted || this.stopping || !(error instanceof AppError) || error.status !== 502) throw error;
            this.store.contexts.failAttempt(step, error.localized ?? error.message,
              repairing && error instanceof RefusedSummaryError ? error.rejectedText : undefined);
            if (retries >= maxRetries) throw error;
            retries++;
            this.phases.delete(id);
            this.retrying.add(id);
            this.changed(chatId);
            try { await delay(1000, undefined, { signal }); }
            finally { this.retrying.delete(id); }
            continue;
          }
          if (signal.aborted || this.stopping) break;
          const result = this.store.contexts.completeStep(step, text, prepared.prior, frame);
          saved = result.node;
          if (replay && frame) {
            replay.advance(frame, saved);
            replay.updateRevisions(result);
            if (forecast && replay.hasOptionalSteps) {
              // Only re-evaluate the unspent part of the recommendation.
              // A smaller-than-expected result may already be sufficient.
              const revised = this.forecast(replay.next().snapshot, job.generationId);
              replay.reduceOptionalSteps(revised?.chosen ?? 0);
            }
          }
          this.phases.delete(id);
          break;
        }
        active.inFlight = undefined;
        if (!saved) break;
        this.changed(chatId);
        if (repairing) {
          if (saved.approved) { await yieldForCommands(); continue; }
          this.store.contexts.finish(id, 'awaiting_review'); this.changed(chatId); return;
        }
        if (job.mode === 'step') { this.store.contexts.finish(id, 'succeeded'); this.changed(chatId); return; }
        await yieldForCommands();
      }
      // Stop and Cancel reply persist cancellation before aborting the task.
    } catch (error) {
      if (!signal.aborted && !this.stopping) {
        await this.fail(id, active, signal, error instanceof AppError ? error.localized ?? error.message : message("diagnostics.memory_preparation_failed_check_the_connection_and_retry"));
      }
    }
  }
  private fail(id: string, active: ActivePreparation, signal: AbortSignal, diagnostic: string | LocalizedMessage) {
    active.recordingFailure = true;
    this.phases.delete(id);
    return recordFailure(signal, () => {
      if (this.active.get(id) === active) this.store.contexts.finish(id, 'failed', diagnostic);
    });
  }
  cancel(id: string) {
    const operation = this.active.get(id), job = this.store.contexts.job(id);
    if (!operation || job.status !== 'running') throw new AppError(409, 'inactive_context_job', message("errors.this_memory_operation_is_no_longer_running"));
    if (job.generationId) throw new AppError(409, 'response_owns_preparation', message("errors.cancel_the_running_response_to_stop_its_memory"));
    operation.stream.flush();
    this.store.contexts.finish(id, 'cancelled', message("interface.preparation_stopped_previously_saved_replacements_remain_selected_resume"));
    operation.controller.abort();
    this.changed(job.chatId);
  }
  cancellationForGeneration(generationId: string) {
    for (const [id, operation] of this.active) {
      if (operation.generationId !== generationId) continue;
      const job = this.store.contexts.job(id);
      if (job.generationId !== generationId || job.status !== 'running') continue;
      operation.stream.flush();
      return {
        finish: () => this.store.contexts.finish(id, 'cancelled', message("interface.the_owning_response_was_cancelled_committed_memory_remains")),
        abort: () => operation.controller.abort(),
      };
    }
  }
  async shutdown() {
    this.stopping = true;
    for (const controller of this.preflights) controller.abort();
    for (const operation of this.active.values()) {
      operation.stream.flush();
      operation.controller.abort();
    }
    await Promise.allSettled([...this.active.values()].map(operation => operation.task));
  }
}
