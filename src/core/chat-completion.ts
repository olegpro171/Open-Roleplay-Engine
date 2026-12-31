import { chatGPTResponsesUrl } from '../shared/chatgpt.js';
import { providerUrl } from '../shared/provider-endpoint.js';
import type { Connection, Message, RequestPreview } from '../shared/contracts.js';

export function chatCompletionRequest(connection: Connection, messages: Message[]): Pick<RequestPreview, 'endpoint' | 'body' | 'chatgptAccountId'> {
  if (connection.chatgptAccountId) return {
    endpoint: chatGPTResponsesUrl,
    chatgptAccountId: connection.chatgptAccountId,
    body: { model: connection.model, messages, stream: true, store: false,
      ...(connection.customParameters.reasoning_effort && { reasoning_effort: connection.customParameters.reasoning_effort }) },
  };
  return {
    endpoint: providerUrl(connection.endpoint, 'chat/completions'),
    body: {
      ...connection.customParameters,
      model: connection.model,
      messages,
      stream: true,
      max_tokens: connection.maxOutputTokens,
      stream_options: { include_usage: true },
    },
  };
}
