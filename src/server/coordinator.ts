import { message } from '../shared/localization.js';
import { EventEmitter } from 'node:events';
import { AppError } from '../core/errors.js';
import { assembleRequest } from '../core/prompt.js';
import type { Store } from '../persistence/store.js';
import { ProviderResponseError, type Provider, type ProviderCompletion } from '../provider/openai.js';
import { captureResponse } from './response-inspection.js';
import { ContextCoordinator } from './context-coordinator.js';
import { LoreRegexPool } from './lore-regex.js';
import { resolveRequestLore } from './lore-resolution.js';
import type { RegenerationOptions } from '../shared/contracts.js';
import type { Change } from '../shared/changes.js';
import type { ComposerDraftReference } from '../shared/composer-draft.js';
import { defaultChatBehavior, type ChatBehavior } from '../shared/chat-behavior.js';

import { GuidanceCoordinator } from './guidance.js';

export class GenerationCoordinator {
  readonly events = new EventEmitter();
  private active = new Map<string, { controller: AbortController; task: Promise<void>; text: string; reasoning: string }>();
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
  changed(change: Change = { kind: 'all' }) { this.events.emit('changed', change); }
  reasoningText(id: string) { return this.active.get(id)?.reasoning ?? ''; }
  partialText(id: string) { return this.active.get(id)?.text ?? ''; }

  start(revision: number, requestId: string, text?: string, chatId = 'main', draft?: ComposerDraftReference, dismissSuggestionId?: string) {
    if (this.stopping) throw new AppError(503, 'server_stopping', message("errors.the_server_is_stopping_retry_after_it_restarts"));
    const result = this.store.begin(revision, requestId, text, chatId, draft, dismissSuggestionId);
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
  private dispatch(result: { id: string; fresh: boolean }, chatId: string) {
    if (result.fresh) {
      const operation = { controller: new AbortController(), task: Promise.resolve(), text: '', reasoning: '' };
      this.active.set(result.id, operation);
      operation.task = this.run(result.id, operation, chatId).finally(() => this.active.delete(result.id));
      this.changed({ kind: 'chat', chatId, detail: 'state' });
    }
    return { generationId: result.id };
  }
  private async run(id: string, operation: { controller: AbortController; text: string; reasoning: string }, chatId: string) {
    let updateTimer: ReturnType<typeof setTimeout> | undefined;
    const clearUpdateTimer = () => clearTimeout(updateTimer);
    operation.controller.signal.addEventListener('abort', clearUpdateTimer, { once: true });
    let drafting = false;
    let responseReceived = false;
    let apiKey: string | undefined;
    let completion: ProviderCompletion | void = undefined;
    let usage: import('../shared/contracts.js').TokenUsage | null = null;
    try {
      const behavior = this.behavior();
      const initial = this.store.generationSnapshot(id);
      drafting = initial.turnInstruction?.kind === 'impersonate';
      const loreResolution = await resolveRequestLore(initial, this.loreRegex, operation.controller.signal);
      if (this.stopping || operation.controller.signal.aborted) return;
      this.store.saveLoreOperation(chatId, id, loreResolution);
      await this.context.prepareForGeneration(chatId, id, operation.controller.signal, behavior);
      if (this.stopping || operation.controller.signal.aborted) return;
      const snapshot = this.store.generationSnapshot(id);
      if (!snapshot.connection) throw new AppError(422, 'connection_required', message("errors.save_a_connection_first"));
      const request = assembleRequest(snapshot.connection, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context,
        { lore: loreResolution, overshoot: behavior, turnInstruction: snapshot.turnInstruction });
      this.store.saveRequest(id, request);
      this.changed({ kind: 'chat', chatId, detail: 'state' });
      let lastCheckpoint = 0;
      const publish = () => {
        if (Date.now() - lastCheckpoint >= 250) {
          clearTimeout(updateTimer);
          updateTimer = undefined;
          this.store.checkpoint(id, operation.text, operation.reasoning);
          lastCheckpoint = Date.now();
          this.changed({ kind: 'chat', chatId, detail: 'stream' });
        } else if (!updateTimer) {
          updateTimer = setTimeout(() => {
            updateTimer = undefined;
            if (!operation.controller.signal.aborted && !this.stopping) this.changed({ kind: 'chat', chatId, detail: 'stream' });
          }, 250 - (Date.now() - lastCheckpoint));
        }
      };
      apiKey = this.store.apiKey(chatId);
      completion = await this.provider.stream(request, apiKey, operation.controller.signal, delta => {
        if (operation.controller.signal.aborted) return;
        operation.text += delta;
        publish();
      }, delta => {
        if (operation.controller.signal.aborted) return;
        operation.reasoning += delta;
        publish();
      });
      if (!this.stopping && !operation.controller.signal.aborted) {
        responseReceived = Boolean(operation.text.trim());
        usage = completion?.usage ?? null;
        this.store.finish(id, 'succeeded', operation.text, null, usage, operation.reasoning);
        this.changed({ kind: 'chat', chatId, detail: 'state' });
        if (drafting) return;
        // This is a separate ordinary memory job. Its Stop/failure/restart
        // outcome cannot change the response that was already committed.
        await this.context.prepareAfterGeneration(chatId, id, behavior);
        this.changed({ kind: 'chat', chatId, detail: 'state' });
      }
    } catch (error) {
      if (this.stopping || operation.controller.signal.aborted) return;
      let diagnostic = error instanceof AppError ? error.localized ?? error.message : message("diagnostics.the_model_request_failed_or_timed_out_check");
      if (drafting && error instanceof AppError && error.code === 'empty_response') diagnostic = message('impersonate.empty');
      const response = apiKey === undefined ? undefined
        : captureResponse(operation.text, apiKey, error instanceof ProviderResponseError ? error : completion);
      this.store.finish(id, 'failed', operation.text, diagnostic, response?.usage ?? usage, operation.reasoning,
        { responseReceived: responseReceived ? true : undefined, response });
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
    this.store.finish(id, 'cancelled', operation.text, diagnostic, null, operation.reasoning);
    operation.controller.abort();
    this.context.cancelForGeneration(id);
    this.changed({ kind: 'chat', chatId: generation.chatId, detail: 'state' });
  }
  async shutdown() {
    this.stopping = true;
    for (const [id, operation] of this.active) {
      this.store.checkpoint(id, operation.text, operation.reasoning);
      operation.controller.abort();
    }
    await this.guidance.shutdown();
    await this.context.shutdown();
    await this.loreRegex.close();
    await Promise.allSettled([...this.active.values()].map((operation) => operation.task));
    this.events.emit('shutdown');
  }
}
