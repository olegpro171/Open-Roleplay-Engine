import { AppError } from '../core/errors.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import type { RequestPreview } from '../shared/contracts.js';
import { ProviderResponseError, type Provider, type ProviderCompletion } from '../provider/openai.js';
import { responseTextLimit, type ResponseCheckpoint, type SavedResponse } from '../shared/request-response.js';

export function captureResponse(text: string, apiKey: string, outcome?: ProviderCompletion | ProviderResponseError | void): SavedResponse {
  const details = outcome instanceof ProviderResponseError ? outcome.details : {
    ...outcome?.details, finishReason: outcome?.finishReason, usage: outcome?.usage,
  };
  text = redactResponseText(text, apiKey);
  const truncated = text.length > responseTextLimit;
  const excerpt = text.slice(0, responseTextLimit).replace(/[\uD800-\uDBFF]$/, '');
  return {
    ...details, ...(details.providerCode === apiKey ? { providerCode: undefined } : {}),
    ...(excerpt.trim() ? { text: excerpt } : {}), ...(truncated ? { truncated: true } : {}),
  };
}

function redactResponseText(text: string, apiKey: string) {
  if (!apiKey) return text;
  const escaped = JSON.stringify(apiKey).slice(1, -1);
  if (escaped !== apiKey) text = text.replaceAll(escaped, '…');
  return text.replaceAll(apiKey, '…');
}

export type ResponseRecorder = (checkpoint: ResponseCheckpoint) => void;

/** One in-flight provider exchange. Owners flush before cancellation or shutdown. */
export class RecordedStream {
  text = '';
  reasoning = '';
  private pending?: () => void;

  flush() {
    this.pending?.();
    this.pending = undefined;
  }

  async read(provider: Provider, request: RequestPreview, apiKey: string, signal: AbortSignal,
    save?: ResponseRecorder, changed?: (field: 'text' | 'reasoning') => void) {
    signal.throwIfAborted();
    this.text = '';
    this.reasoning = '';
    let checkpointAt = 0;
    const record = (completed: boolean, outcome?: ProviderCompletion | ProviderResponseError | void, diagnostic?: LocalizedMessage) => {
      try {
        save?.({ response: captureResponse(this.text, apiKey, outcome), reasoning: redactResponseText(this.reasoning, apiKey),
          text: this.text, completed, diagnostic });
      } catch {
        // A local write failure must never enter Memory's provider retry loop.
        throw new AppError(500, 'request_recording_failed', message('inspector.recording_failed'));
      }
    };
    const checkpoint = () => record(false);
    const append = (field: 'text' | 'reasoning', delta: string) => {
      if (signal.aborted || !delta) return;
      this[field] += delta;
      this.pending = checkpoint;
      if (Date.now() >= checkpointAt) {
        this.flush();
        checkpointAt = Date.now() + 250;
      }
      changed?.(field);
    };
    let completion: ProviderCompletion | void;
    try {
      completion = await provider.stream(request, apiKey, signal, delta => append('text', delta), delta => append('reasoning', delta));
    } catch (error) {
      if (error instanceof AppError && error.code === 'request_recording_failed') throw error;
      if (!signal.aborted) {
        const failure = error instanceof ProviderResponseError ? error : undefined;
        record(false, failure, (error instanceof AppError ? error.localized : undefined) ?? message('diagnostics.the_model_request_failed_or_timed_out_check'));
      }
      throw error;
    } finally {
      this.pending = undefined;
    }
    if (!signal.aborted) record(Boolean(completion || this.text.trim()), completion);
    return { text: this.text, completion };
  }
}
