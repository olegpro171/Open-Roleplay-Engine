import { ProviderResponseError, type ProviderCompletion } from '../provider/openai.js';
import { responseTextLimit, type SavedResponse } from '../shared/request-response.js';

export function captureResponse(text: string, apiKey: string, outcome?: ProviderCompletion | ProviderResponseError | void): SavedResponse {
  const details = outcome instanceof ProviderResponseError ? outcome.details : {
    ...outcome?.details, finishReason: outcome?.finishReason, usage: outcome?.usage,
  };
  // Match credentials before taking the excerpt, including a key crossing its
  // boundary. Utility output can also contain the JSON-escaped spelling.
  if (apiKey) {
    const escaped = JSON.stringify(apiKey).slice(1, -1);
    if (escaped !== apiKey) text = text.replaceAll(escaped, '…');
    text = text.replaceAll(apiKey, '…');
  }
  const truncated = text.length > responseTextLimit;
  const excerpt = text.slice(0, responseTextLimit).replace(/[\uD800-\uDBFF]$/, '');
  return {
    ...details, ...(details.providerCode === apiKey ? { providerCode: undefined } : {}),
    ...(excerpt.trim() ? { text: excerpt } : {}), ...(truncated ? { truncated: true } : {}),
  };
}
