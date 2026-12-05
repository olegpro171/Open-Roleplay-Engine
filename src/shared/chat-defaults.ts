import { z } from 'zod';
import { chatSettingsSchema, revisionSchema } from './contracts.js';
import { memoryModeSchema } from './memory-mode.js';
import type { LibrarySnapshot } from './library.js';

export const chatDefaultKindSchema = z.enum(['prompts', 'connections', 'contexts']);
export type ChatDefaultKind = z.infer<typeof chatDefaultKindSchema>;
const identity = z.string().min(1).max(100).nullable();
export const defaultChatInputTarget = 32_000;
export const chatDefaultPolicySchema = z.object({
  targetInputTokens: chatSettingsSchema.shape.targetInputTokens,
  memoryMode: memoryModeSchema,
}).strict();
export type ChatDefaultPolicy = z.infer<typeof chatDefaultPolicySchema>;
export const defaultChatPolicy: ChatDefaultPolicy = { targetInputTokens: defaultChatInputTarget, memoryMode: 'target' };

// Legacy files and responses omit policy fields. Keep their saved bookmarks and
// supply the original creation behavior until the policy is edited.
export const chatDefaultsSchema = z.object({
  prompts: identity, connections: identity, contexts: identity,
  targetInputTokens: chatDefaultPolicySchema.shape.targetInputTokens.default(defaultChatPolicy.targetInputTokens),
  memoryMode: memoryModeSchema.default(defaultChatPolicy.memoryMode),
}).strict();
export const chatDefaultsStatusSchema = z.object({ revision: revisionSchema, settings: chatDefaultsSchema }).strict();
export const chatDefaultCommandSchema = z.union([
  z.object({ revision: revisionSchema, libraryRevision: revisionSchema, kind: chatDefaultKindSchema, id: identity }).strict(),
  z.object({ revision: revisionSchema, policy: chatDefaultPolicySchema }).strict(),
]);
export type ChatDefaultsStatus = z.infer<typeof chatDefaultsStatusSchema>;
export const initialChatDefaults: ChatDefaultsStatus = {
  revision: 0, settings: { prompts: 'default', connections: null, contexts: 'default-context', ...defaultChatPolicy },
};

/** Deleted selections fall back to the original new-chat behavior. */
export function resolveChatDefaults(settings: ChatDefaultsStatus['settings'], library: { [K in ChatDefaultKind]: Pick<LibrarySnapshot[K][number], 'id'>[] }) {
  const selected = (kind: ChatDefaultKind) => library[kind].find(item => item.id === settings[kind])?.id;
  return {
    targetInputTokens: settings.targetInputTokens,
    memoryMode: settings.memoryMode,
    promptId: selected('prompts') ?? 'default',
    connectionId: selected('connections') ?? library.connections[0]?.id ?? null,
    contextPresetId: selected('contexts') ?? null,
  };
}

export function roleplayConnectionId(selection: string | null | undefined): string | null {
  return selection === undefined ? 'main' : selection;
}
