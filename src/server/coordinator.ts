import { cacheOrigin } from '../persistence/cache-evidence.js';
import { storyKind } from '../core/cache-evidence.js';
import { message } from '../shared/localization.js';
import { EventEmitter } from 'node:events';
import { AppError } from '../core/errors.js';
import { assembleRequest } from '../core/prompt.js';
import type { Store } from '../persistence/store.js';
import { ProviderResponseError, type Provider } from '../provider/openai.js';
import { attemptRecorder } from '../persistence/request-history.js';
import { RecordedStream } from './response-inspection.js';
import { recordFailure } from './operation-failure.js';
import { ContextCoordinator } from './context-coordinator.js';
import { LoreRegexPool } from './lore-regex.js';
import { resolveRequestLore } from './lore-resolution.js';
import type { RegenerationOptions } from '../shared/contracts.js';
import type { Change } from '../shared/changes.js';
import type { ComposerDraftReference } from '../shared/composer-draft.js';
import { defaultChatBehavior, type ChatBehavior } from '../shared/chat-behavior.js';

import { GuidanceCoordinator } from './guidance.js';

type PreparationHandoff = { behavior: ChatBehavior; join: () => Promise<void> };

export class GenerationCoordinator {
  readonly events = new EventEmitter();
  private readonly checkingMemory = new Set<string>();
  private active = new Map<string, { controller: AbortController; task: Promise<void>; stream: RecordedStream }>();
  private stopping = false;
  readonly guidance: GuidanceCoordinator;
  readonly context: ContextCoordinator;
  readonly loreRegex = new LoreRegexPool();
  constructor(private store: Store, private provider: Provider, private behavior: () => ChatBehavior = () => defaultChatBehavior) {
    store.recoverInterrupted();
    this.guidance = new GuidanceCoordinator(store, provider, chatId => this.changed({ kind: 'chat', chatId, detail: 'state' }));
    this.context = new ContextCoordinator(store, provider, chatId => this.changed({ kind: 'chat', chatId, detail: 'state' }), this.loreRegex);
    this.events.setMaxListeners(100);
  }
  hasActiveWork() { return this.guidance.hasActiveWork() || this.active.size > 0 || this.context.hasActiveWork(); }
  followUp(chatId: string, generationId: string) {
    return this.context.afterReplyJob(chatId, generationId)
      ?? (this.checkingMemory.has(generationId) ? { status: 'checking' } : undefined);
  }
  changed(change: Change = { kind: 'all' }) { this.events.emit('changed', change); }
  reasoningText(id: string) { return this.active.get(id)?.stream.reasoning ?? ''; }
  partialText(id: string) { return this.active.get(id)?.stream.text ?? ''; }
  liveGeneration(id: string) {
    const reasoning = this.reasoningText(id);
    return {
      phase: this.active.get(id)?.stream.phase, partialText: this.partialText(id),
      reasoningText: reasoning.slice(-2000), reasoningLength: reasoning.length,
    };
  }

  start(revision: number, requestId: string, text?: string, chatId = 'main', draft?: ComposerDraftReference, dismissSuggestionId?: string) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    // Validate the handoff before committing the pending turn and consuming the
    // draft. Exact command replays need neither a live job nor current settings.
    const result = this.store.sqlite.transaction(() => {
      const { id, fresh, preparation } = this.store.begin(revision, requestId, text, chatId, draft, dismissSuggestionId);
      const handoff = preparation && {
        behavior: this.behavior(),
        join: this.context.prepareHandoff(preparation.id, id, preparation.sourceRevision),
      };
      return { id, fresh, handoff };
    })();
    const response = this.dispatch(result, chatId);
    if (!draft) return response;
    const saved = this.store.drafts.read(chatId);
    if (result.fresh) this.changed({ kind: 'draft', chatId, revision: saved.revision });
    return { ...response, draft: saved };
  }
  regenerate(revision: number, requestId: string, turnId: string, chatId: string, options?: RegenerationOptions) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    return this.dispatch(this.store.beginRegeneration(revision, requestId, turnId, chatId, options), chatId);
  }
  impersonate(revision: number, requestId: string, chatId: string, sessionId: string, draft: string) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    return this.dispatch(this.store.beginImpersonation(revision, requestId, chatId, sessionId, draft), chatId);
  }
  generateOpening(revision: number, requestId: string, chatId: string) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    return this.dispatch(this.store.beginOpening(revision, requestId, chatId), chatId);
  }
  continueResponse(revision: number, requestId: string, turnId: string, chatId: string) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    return this.dispatch(this.store.beginCompletedResponse(revision, requestId, turnId, chatId, 'continuation'), chatId);
  }
  private dispatch(result: { id: string; fresh: boolean; handoff?: PreparationHandoff }, chatId: string) {
    if (result.fresh) {
      const operation = { controller: new AbortController(), task: Promise.resolve(), stream: new RecordedStream() };
      this.active.set(result.id, operation);
      operation.task = this.run(result.id, operation, chatId, result.handoff).finally(() => this.active.delete(result.id));
      this.changed({ kind: 'chat', chatId, detail: 'state' });
    }
    return { generationId: result.id };
  }
  private async run(id: string, operation: { controller: AbortController; stream: RecordedStream }, chatId: string,
    handoff?: PreparationHandoff) {
    let updateTimer: ReturnType<typeof setTimeout> | undefined;
    const clearUpdateTimer = () => clearTimeout(updateTimer);
    operation.controller.signal.addEventListener('abort', clearUpdateTimer, { once: true });
    let drafting = false;
    let usage: import('../shared/contracts.js').TokenUsage | null = null;
    try {
      const behavior = handoff?.behavior ?? this.behavior();
      if (handoff) {
        await handoff.join();
        if (this.stopping || operation.controller.signal.aborted) return;
      }
      const initial = this.store.generationSnapshot(id);
      drafting = initial.turnInstruction?.kind === 'impersonate';
      const loreResolution = await resolveRequestLore(initial, this.loreRegex, operation.controller.signal);
      if (this.stopping || operation.controller.signal.aborted) return;
      this.store.saveLoreOperation(chatId, id, loreResolution);
      const forecast = await this.context.prepareForGeneration(chatId, id, operation.controller.signal, behavior);
      if (this.stopping || operation.controller.signal.aborted) return;
      const snapshot = this.store.generationSnapshot(id);
      if (!snapshot.connection) throw new AppError(422, 'connection_required', message("errors.save_a_connection_first"));
      const request = assembleRequest(snapshot.connection, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context,
        { lore: loreResolution, overshoot: behavior, turnInstruction: snapshot.turnInstruction });
      // Other modes can also contribute branch-local prefixes after a switch.
      request.cacheOrigin = cacheOrigin(this.store.sqlite, chatId, id);
      if (forecast) request.cacheForecast = forecast;
      this.store.saveRequest(id, { ...request, recordedAt: new Date().toISOString() });
      this.changed({ kind: 'chat', chatId, detail: 'state' });
      let lastPublished = 0;
      const publish = () => {
        if (Date.now() - lastPublished >= 250) {
          clearTimeout(updateTimer);
          updateTimer = undefined;
          lastPublished = Date.now();
          this.changed({ kind: 'chat', chatId, detail: 'stream' });
        } else if (!updateTimer) {
          updateTimer = setTimeout(() => {
            updateTimer = undefined;
            if (!operation.controller.signal.aborted && !this.stopping) this.changed({ kind: 'chat', chatId, detail: 'stream' });
          }, 250 - (Date.now() - lastPublished));
        }
      };
      const { completion } = await operation.stream.read(this.provider, request, this.store.keyForGeneration(snapshot.settings.connectionId ?? 'main', request), operation.controller.signal,
        attemptRecorder(this.store.sqlite, 'generation', chatId, id, {
          connectionId: snapshot.settings.connectionId ?? 'main', kind: storyKind(snapshot.turnInstruction), request,
        }), publish);
      if (!this.stopping && !operation.controller.signal.aborted) {
        usage = completion?.usage ?? null;
        this.store.finish(id, 'succeeded', operation.stream.text, null, usage);
        if (drafting) return this.changed({ kind: 'chat', chatId, detail: 'state' });
        // Even if the next Send takes ownership, this job cannot change
        // the response that was already committed.
        this.checkingMemory.add(id);
        try {
          this.changed({ kind: 'chat', chatId, detail: 'state' });
          await this.context.prepareAfterGeneration(chatId, id, behavior);
        } finally {
          this.checkingMemory.delete(id);
          this.changed({ kind: 'chat', chatId, detail: 'state' });
        }
      }
    } catch (error) {
      if (this.stopping || operation.controller.signal.aborted) return;
      let diagnostic = error instanceof AppError ? error.localized ?? error.message : message("diagnostics.the_model_request_failed_or_timed_out_check");
      if (drafting && error instanceof AppError && error.code === 'empty_response') {
        diagnostic = (error instanceof ProviderResponseError ? error.compatibleDiagnostic : undefined) ?? message('impersonate.empty');
      }
      const finalUsage = error instanceof ProviderResponseError ? error.details.usage ?? null : usage;
      await recordFailure(operation.controller.signal, () => this.store.finish(id, 'failed', operation.stream.text, diagnostic, finalUsage));
      this.changed({ kind: 'chat', chatId, detail: 'state' });
    } finally {
      clearUpdateTimer();
      operation.controller.signal.removeEventListener('abort', clearUpdateTimer);
    }
  }
  cancel(id: string) {
    const operation = this.active.get(id);
    const generation = this.store.generation(id);
    if (!operation || generation?.status !== 'running') throw new AppError(409, 'inactive_generation', message("errors.this_response_is_no_longer_active"));
    const diagnostic = generation.suggestionSession !== null ? message('impersonate.cancelled') : generation.continuationVariantId !== null ? null : message(generation.kind === 'regeneration'
      ? "diagnostics.regeneration_cancelled_the_selected_response_was_kept" : "app.response_cancelled_generate_response_before_next_turn");
    operation.stream.flush();
    const preparation = this.context.cancellationForGeneration(id);
    // A failed write must leave both owners live and cancellation retryable.
    this.store.sqlite.transaction(() => {
      this.store.finish(id, 'cancelled', operation.stream.text, diagnostic);
      preparation?.finish();
    })();
    operation.controller.abort();
    preparation?.abort();
    this.changed({ kind: 'chat', chatId: generation.chatId, detail: 'state' });
  }
  async shutdown() {
    this.stopping = true;
    for (const operation of this.active.values()) {
      operation.stream.flush();
      operation.controller.abort();
    }
    await Promise.all([this.guidance.shutdown(), this.context.shutdown()]);
    await this.loreRegex.close();
    await Promise.allSettled([...this.active.values()].map((operation) => operation.task));
    this.events.emit('shutdown');
  }
}
