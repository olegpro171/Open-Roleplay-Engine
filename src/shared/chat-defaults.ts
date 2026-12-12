import { z } from 'zod';
import { chatSettingsSchema, revisionSchema } from './contracts.js';
import { memoryModeSchema } from './memory-mode.js';
import type { LibrarySnapshot } from './library.js';
import { standardPresetIds, standardPresetLocale } from './standard-preset-ids.js';

export const chatDefaultKindSchema = z.enum(['prompts', 'connections', 'contexts']);
export type ChatDefaultKind = z.infer<typeof chatDefaultKindSchema>;
const identity = z.string().min(1).max(100).nullable();
export const defaultChatInputTarget = 32_000;
export const chatDefaultPolicySchema = z.object({
  targetInputTokens: chatSettingsSchema.shape.targetInputTokens,
  memoryMode: memoryModeSchema, cacheInputLimit: chatSettingsSchema.shape.cacheInputLimit,
}).strict();
export type ChatDefaultPolicy = z.infer<typeof chatDefaultPolicySchema>;
export const defaultChatPolicy: ChatDefaultPolicy = { targetInputTokens: defaultChatInputTarget, memoryMode: 'maximum' };
export const legacyChatPolicy: ChatDefaultPolicy = { targetInputTokens: defaultChatInputTarget, memoryMode: 'target' };

// Legacy files and responses omit policy fields. Keep their saved bookmarks and
// supply the original creation behavior until the policy is edited.
export const chatDefaultsSchema = z.object({
  prompts: identity.optional(), connections: identity, contexts: identity.optional(),
  targetInputTokens: chatDefaultPolicySchema.shape.targetInputTokens.default(legacyChatPolicy.targetInputTokens),
  memoryMode: memoryModeSchema.default(legacyChatPolicy.memoryMode), cacheInputLimit: chatSettingsSchema.shape.cacheInputLimit,
}).strict();
export const chatDefaultsStatusSchema = z.object({ revision: revisionSchema, settings: chatDefaultsSchema }).strict();
export const chatDefaultCommandSchema = z.union([
  z.object({ revision: revisionSchema, libraryRevision: revisionSchema, kind: chatDefaultKindSchema, id: identity }).strict(),
  z.object({ revision: revisionSchema, policy: chatDefaultPolicySchema }).strict(),
]);
export type ChatDefaultsStatus = z.infer<typeof chatDefaultsStatusSchema>;
export const initialChatDefaults: ChatDefaultsStatus = {
  revision: 0, settings: { connections: null, ...defaultChatPolicy },
};

type DefaultLibrary = { [K in ChatDefaultKind]: Pick<LibrarySnapshot[K][number], 'id'>[] }
  & { builtinPresets?: Readonly<Record<string, unknown>> };

/** Unbookmarked prompts follow the interface. Clearing a memory bookmark explicitly selects no memory. */
export function resolveChatDefaults(settings: ChatDefaultsStatus['settings'], library: DefaultLibrary, interfaceLocale = 'ru') {
  const presets = standardPresetIds[standardPresetLocale(interfaceLocale)];
  const present = (kind: ChatDefaultKind, id: string | null | undefined) => library[kind].find(item => item.id === id)?.id ?? null;
  const builtin = (kind: 'prompts' | 'contexts') => library.builtinPresets && Object.hasOwn(library.builtinPresets, presets[kind])
    ? present(kind, presets[kind]) : null;
  return {
    targetInputTokens: settings.targetInputTokens,
    memoryMode: settings.memoryMode, cacheInputLimit: settings.cacheInputLimit,
    promptId: present('prompts', settings.prompts) ?? builtin('prompts'),
    connectionId: present('connections', settings.connections) ?? library.connections[0]?.id ?? null,
    contextPresetId: settings.contexts === undefined ? builtin('contexts') : present('contexts', settings.contexts),
  };
}

export function roleplayConnectionId(selection: string | null | undefined): string | null {
  return selection === undefined ? 'main' : selection;
}
