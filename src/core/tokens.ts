import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import type { Message, RequestPreview, TokenCounting } from '../shared/contracts.js';

// One reference vocabulary for every model. Keep the cache bounded so repeated
// previews and preparation steps can reuse counts without retaining whole chats.
const cache = new Map<string, number>();
let characters = 0;

// Special-looking content remains literal text rather than injected framing.
const textTokens = (text: string) => encode(text, { disallowedSpecial: new Set<string>() });

export function countText(text: string): number {
  const saved = cache.get(text);
  if (saved !== undefined) { cache.delete(text); cache.set(text, saved); return saved; }
  const tokens = textTokens(text).length;
  if (text.length <= 100_000) {
    cache.set(text, tokens); characters += text.length;
    while (cache.size > 512 || characters > 2_000_000) {
      const oldest = cache.keys().next().value!;
      cache.delete(oldest); characters -= oldest.length;
    }
  }
  return tokens;
}

/** Even an appended character can change the last token of the old text. */
export function countTextPrefix(left: string, right: string): number {
  if (left === right) return countText(left);
  const a = textTokens(left), b = textTokens(right);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}

export const inputFramingTokens = 3;
export const messageFramingTokens = (role: Message['role']) => 3 + countText(role);

export function countNonblankText(text: string): number {
  return text.trim() ? countText(text) : 0;
}

// Read-only fallback for historical requests. Leave their original budget and body intact.
export function withRequestMessageTokens(request: RequestPreview): RequestPreview {
  const { messages } = request.body;
  if (request.messageTokens?.length === messages.length) return request;
  const known = new Set(request.layout?.map(entry => entry.messageIndex));
  if (messages.every((_, index) => known.has(index))) return request;
  return { ...request, messageTokens: messages.map(message => countText(message.content)) };
}

export function countInput(messages: Message[]) {
  const contentTokens = messages.map(message => countText(message.content));
  // Shared small allowance, deliberately independent of the endpoint's template.
  const framingTokens = inputFramingTokens + messages.reduce((sum, message) => sum + messageFramingTokens(message.role), 0);
  const counting: TokenCounting = {
    kind: 'reference', tokenizer: 'o200k_base', implementation: 'gpt-tokenizer@4.0.3',
    framing: 'estimated-recipe', fallbackReason: null,
    limitations: 'Shared reference estimate for all models. Endpoint tokenization, templates and hidden additions can change usage; no exact remote-limit guarantee.',
  };
  return {
    inputTokens: contentTokens.reduce((a, b) => a + b, 0) + framingTokens,
    contentTokens, method: 'o200k_base reference + shared framing estimate', counting, verified: false as const,
  };
}
