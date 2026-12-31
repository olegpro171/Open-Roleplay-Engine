import { reasoningEffortSchema } from './connection-parameters.js';
import type { DiscoveredModel, RequestBody, RequestPreview } from './contracts.js';

export const chatGPTEndpoint = 'https://api.openai.com/v1';
export const chatGPTResponsesUrl = chatGPTEndpoint + '/responses';

// The catalog may omit capabilities. Use documented constraints for known
// Responses models, without guessing the limits of future model families.
export function chatGPTReasoningEfforts(model: string, reported?: readonly string[]) {
  const id = model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const minimumLow = ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'].includes(id);
  return reasoningEffortSchema.options.filter(effort => {
    if (reported && !reported.includes(effort)) return false;
    if (effort === 'none') return !minimumLow && id !== 'gpt-6-astra';
    if (effort === 'minimal') return !minimumLow && id !== 'gpt-6.1-terra' && id !== 'gpt-6-luna';
    return true;
  });
}

export function reasoningReport(accountId: string | undefined, model: DiscoveredModel) {
  return accountId && model.reasoningEfforts
    ? { accountId, model: model.id, efforts: model.reasoningEfforts } : undefined;
}

export type ChatGPTAccounts = {
  accounts: { id: string; label: string; signedIn: boolean }[];
  state: 'idle' | 'pending' | 'complete' | 'failed';
  accountId?: string;
  attemptId?: string;
};
export type ChatGPTStart = { url: string; attemptId: string };

// The retained request uses ORE's role names for memory replay and cache
// matching. This lossless mapping is part of the saved request format. Never
// derive historical parameters from the current Connection or account.
function planParameters({ model, reasoning_effort }: RequestBody) {
  return {
    model,
    stream: true as const,
    store: false as const,
    ...(reasoning_effort && { reasoning: { effort: reasoning_effort } }),
  };
}

function planInput({ messages }: RequestBody) {
  return messages.map(({ role, content }) => ({ role: role === 'system' ? 'developer' as const : role, content }));
}

export function chatGPTBody(body: RequestBody) {
  return { ...planParameters(body), input: planInput(body) };
}

export type WireMessage = { role: 'developer' | 'assistant' | 'user' | 'system'; content: string };
export function requestMessages(request: RequestPreview): WireMessage[] {
  return request.chatgptAccountId ? planInput(request.body) : request.body.messages;
}

export function requestWireBody(request: RequestPreview) {
  return request.chatgptAccountId ? chatGPTBody(request.body) : request.body;
}

export function requestParameters(request: RequestPreview) {
  if (request.chatgptAccountId) return planParameters(request.body);
  const { messages, ...parameters } = request.body;
  return parameters;
}
