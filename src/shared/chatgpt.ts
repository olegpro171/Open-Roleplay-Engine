import type { RequestBody, RequestPreview } from './contracts.js';

export const chatGPTEndpoint = 'https://api.openai.com/v1';
export const chatGPTResponsesUrl = chatGPTEndpoint + '/responses';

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
