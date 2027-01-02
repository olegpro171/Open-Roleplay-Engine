import { characterMetadataSchema } from './character-metadata.js';
import { memoryModeSchema } from './memory-mode.js';
import { localeSchema, message, type LocalizedMessage } from './localization.js';
import { pictureMutationSchema, type CharacterPicture } from './pictures.js';
import { tagIdsSchema, type Tag, type CharacterTag } from './tags.js';
import { z } from 'zod';
import { factoryPrompt } from './default-prompt.js';
import { chatSettingsSchema, connectionRecordSchema, revisionSchema, type ConnectionRecord } from './contracts.js';
import { contextPresetSchema, type ContextPreset } from './context.js';
import { lorebookSchema, type Lorebook, type LoreDiagnostic } from './lorebook.js';
import { cardInstructionTextSchema, characterDepthPromptSchema } from './card-instructions.js';
import { speechColorSchema } from './appearance.js';
import { branchNameSchema } from './branches.js';
import { memoryImpactTokenSchema } from './memory-cleanup.js';

const name = z.string().trim().min(1).max(100);
const text = z.string().max(100_000);
const titleComment = z.string().trim().max(200).refine(value => !/[\r\n]/.test(value), 'Use a single line.').optional();
// Omission preserves existing metadata; null explicitly clears a saved color.
const speechColor = speechColorSchema.nullable().optional();
export const maxAlternateGreetings = 1000;
const alternateGreetingsSchema = z.array(text).max(maxAlternateGreetings);
export const personaSchema = z.object({ name, description: text }).strict();
export const libraryPersonaSchema = personaSchema.extend({ titleComment, speechColor });
export const characterSchema = z.object({
  name, description: text, personality: text, scenario: text, first_mes: text, mes_example: text,
  alternate_greetings: alternateGreetingsSchema.optional(),
  system_prompt: cardInstructionTextSchema.optional(),
  post_history_instructions: cardInstructionTextSchema.optional(),
  depth_prompt: characterDepthPromptSchema.optional(),
  source: z.record(z.string(), z.unknown()).optional(),
  lorebookId: z.string().min(1).max(100).nullable().optional(),
}).strict();
// Local library metadata is deliberately absent from prompt-bearing Character.
export const libraryCharacterSchema = characterSchema.extend({
  titleComment, speechColor, metadata: characterMetadataSchema.optional(),
});
export type LibraryCharacter = z.infer<typeof libraryCharacterSchema>;
export function characterLabel(character: { name: string; titleComment?: string }): string {
  return character.titleComment ? `${character.name} — ${character.titleComment}` : character.name;
}
export const personaLabel = characterLabel;
export const characterFields = ['name', 'description', 'personality', 'scenario', 'examples'] as const;
export type CharacterField = typeof characterFields[number];
export const markers = ['character', 'persona', ...characterFields, 'messages', 'summary', 'pinned_messages', 'card_system_prompt', 'card_post_history_instructions'] as const;
export function markerLabel(marker: typeof markers[number]): string {
  if (marker === 'pinned_messages') return 'Pinned messages';
  if (marker === 'card_system_prompt') return 'Card system prompt';
  if (marker === 'card_post_history_instructions') return 'Card post-history instructions';
  return marker[0].toUpperCase() + marker.slice(1);
}
const blockBase = { id: z.string().min(1).max(100), name, enabled: z.boolean(), impersonate: z.boolean().optional() };
export const singlePromptMarkers: ReadonlySet<typeof markers[number]> = new Set(['messages', 'summary', 'card_system_prompt', 'card_post_history_instructions', 'pinned_messages']);
export const promptBlockSchema = z.discriminatedUnion('kind', [
  z.object({ ...blockBase, kind: z.literal('text'), role: z.enum(['system', 'user', 'assistant']), text }).strict(),
  z.object({ ...blockBase, kind: z.literal('marker'), role: z.enum(['system', 'user', 'assistant']), marker: z.enum(markers), fields: z.array(z.enum(characterFields)).max(characterFields.length).optional(), fallback: text.optional(), allowDepthPrompt: z.boolean().optional() }).strict().superRefine((block, ctx) => {
    if (block.fields !== undefined && block.marker !== 'character') ctx.addIssue({ code: 'custom', path: ['fields'], message: 'Only Character supports a field selection.' });
    if (block.fields && new Set(block.fields).size !== block.fields.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: 'Character fields must be unique.' });
    if (block.fallback !== undefined && block.marker !== 'card_system_prompt' && block.marker !== 'card_post_history_instructions') ctx.addIssue({ code: 'custom', path: ['fallback'], message: 'Only card instruction markers support fallback text.' });
    if (block.allowDepthPrompt !== undefined && block.marker !== 'messages') ctx.addIssue({ code: 'custom', path: ['allowDepthPrompt'], message: 'Only Messages permits character depth injection.' });
  }),
]);
export const promptSchema = z.strictObject({
  name, blocks: z.array(promptBlockSchema).max(100),
  continuationInstruction: text.optional(), openingInstruction: text.optional(), impersonateInstruction: text.optional(),
  regenerationInstructions: z.strictObject({ before: text.optional(), after: text.optional(), guidance: text.optional() }).optional(),
  includeImpersonateInstruction: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (new Set(value.blocks.map(b => b.id)).size !== value.blocks.length) ctx.addIssue({ code: 'custom', message: 'Block identities must be unique.' });
  for (const marker of singlePromptMarkers) {
    if (value.blocks.filter(b => b.enabled && b.kind === 'marker' && b.marker === marker).length > 1) ctx.addIssue({ code: 'custom', message: `Use at most one enabled ${markerLabel(marker)} marker.` });
  }
});
export type Persona = z.infer<typeof personaSchema>;
export type LibraryPersona = z.infer<typeof libraryPersonaSchema>;
export type Character = z.infer<typeof characterSchema>;
/** Older imports retain this field only inside their original card metadata. */
export function readCharacterAlternateGreetings(card: Pick<Character, 'alternate_greetings' | 'source'>) {
  if (card.alternate_greetings !== undefined) return alternateGreetingsSchema.safeParse(card.alternate_greetings);
  const source = card.source;
  const data = source?.spec === 'chara_card_v2' || source?.spec === 'chara_card_v3' ? source.data : source;
  const value = data && typeof data === 'object' && 'alternate_greetings' in data ? data.alternate_greetings : [];
  return alternateGreetingsSchema.safeParse(value ?? []);
}
export type PromptPreset = z.infer<typeof promptSchema>;
export type PromptBlock = z.infer<typeof promptBlockSchema>;

export function impersonateBlockIds(blocks: readonly PromptBlock[]): Set<string> {
  const selected = new Set<string>();
  const single = new Map<typeof markers[number], PromptBlock>();
  for (const block of blocks) {
    const defaultOn = block.enabled && block.kind === 'marker' && block.marker !== 'card_system_prompt' && block.marker !== 'card_post_history_instructions';
    if (!(block.impersonate ?? defaultOn)) continue;
    if (block.kind === 'marker' && singlePromptMarkers.has(block.marker)) {
      // An explicit choice takes precedence over a newly enabled Main prompt default.
      // Older presets can carry multiple overrides once disabled blocks become eligible.
      const previous = single.get(block.marker);
      if (previous && (previous.impersonate || !block.impersonate)) continue;
      if (previous) selected.delete(previous.id);
      single.set(block.marker, block);
    }
    selected.add(block.id);
  }
  return selected;
}

export const libraryKindSchema = z.enum(['connections', 'prompts', 'contexts', 'lorebooks', 'characters', 'personas']);
export type LibraryKind = z.infer<typeof libraryKindSchema>;
export type ExchangeReview = { format: 'chara_card_v2' | 'world_info'; value: Record<string, unknown>; diagnostics: LoreDiagnostic[] };
export type Saved<T> = T & { id: string; revision: number };
export type PromptSources = { prompt: Saved<PromptPreset> | null; character: Saved<Character> | null; persona: Saved<Persona> | null; lorebook?: Saved<Lorebook> | null };
export type LibraryDates = { createdAt: string | null; updatedAt: string | null };
export type ChatSummary = LibraryDates & { lastMessageAt: string | null; id: string; groupId?: string; branchName?: string | null; title: string; characterId: string | null; revision: number; turnCount: number; running: boolean };
export type UnchangedLibrary = { unchanged: true; revision: number; chats: ChatSummary[] };
export type LibrarySnapshot = {
  builtinPresets?: Record<string, { modified: boolean; updateAvailable: boolean }>;
  builtinPresetCatalog?: string;
  dates: Record<string, LibraryDates>;
  characterPictures: CharacterPicture[];
  tags: Tag[]; characterTags: CharacterTag[];
  revision: number; personas: Saved<LibraryPersona>[]; characters: Saved<LibraryCharacter>[]; prompts: Saved<PromptPreset>[];
  promptTextTokens?: Record<string, number>;
  participantTextTokens?: Record<string, number>;
  connections: (Saved<ConnectionRecord> & { hasApiKey: boolean })[]; chats: ChatSummary[];
  contexts: Saved<ContextPreset>[];
  lorebooks: Saved<Lorebook>[];
  lorebookUses?: { bookId: string; characters: { id: string; name: string; titleComment?: string }[]; chats: { id: string; title: string }[] }[];
};
export const defaultInstructions = 'Write the next response in this roleplay. Stay consistent with the established story.';
export const defaultPrompt: PromptPreset = factoryPrompt;

export function hasPromptMarker(prompt: { blocks: readonly { enabled: boolean; kind: 'text' | 'marker'; marker?: typeof markers[number] }[] } | null | undefined,
  marker: typeof markers[number]): boolean {
  return (prompt ?? defaultPrompt).blocks.some(block => block.enabled && block.kind === 'marker' && block.marker === marker);
}

/** Reusable presets have no chat-specific sources or turn counts. */
export function promptWarningMessages(prompt: PromptPreset): LocalizedMessage[] {
  const warnings: LocalizedMessage[] = [];
  if (!hasPromptMarker(prompt, 'summary')) warnings.push(message('warnings.noSummary'));
  if (!hasPromptMarker(prompt, 'messages')) warnings.push(message('warnings.noMessages'));
  if (!hasPromptMarker(prompt, 'persona')) warnings.push(message('warnings.noPersona'));
  const characterEnabled = prompt.blocks.some(block => block.enabled && block.kind === 'marker' && (
    block.marker === 'character' ? (block.fields ?? characterFields).length > 0 : characterFields.some(field => field === block.marker)
  ));
  if (!characterEnabled) warnings.push(message('warnings.noCharacter'));
  return warnings;
}
export function promptWarnings(prompt: PromptPreset): string[] { return promptWarningMessages(prompt).map(value => value.fallback); }

export const selectionsSchema = z.object({
  memoryMode: memoryModeSchema.optional(), cacheInputLimit: chatSettingsSchema.shape.cacheInputLimit,
  title: name, targetInputTokens: chatSettingsSchema.shape.targetInputTokens,
  connectionId: z.string().min(1).max(100).nullable(), promptId: z.string().min(1).max(100),
  characterId: z.string().min(1).max(100).nullable(), personaId: z.string().min(1).max(100).nullable(),
  contextPresetId: z.string().min(1).max(100).nullable().optional(),
  lorebookId: z.string().min(1).max(100).nullable().optional(),
}).strict();
// Existing stories can still use their inline instructions. Omission keeps the saved selection.
export const editSelectionsSchema = selectionsSchema.partial({ promptId: true, connectionId: true });
// Omitted selections use current server defaults; explicit selections remain authoritative.
export const createChatSchema = selectionsSchema.partial({ connectionId: true, promptId: true, targetInputTokens: true })
  .extend({ interfaceLocale: localeSchema.optional() });
export const librarySaveRequestLimit = 30_000_000;
export const libraryApiKeySchema = z.string().max(10_000).refine(v => !/[\r\n]/.test(v)).optional();
export const libraryCommandSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('personas'), revision: revisionSchema, data: libraryPersonaSchema }).strict(),
  z.object({ kind: z.literal('characters'), revision: revisionSchema, data: libraryCharacterSchema, tagIds: tagIdsSchema.optional(), requestId: z.string().uuid().optional(), expectedPicture: z.string().uuid().nullable().optional(), picture: pictureMutationSchema.optional() }).strict(),
  z.object({ kind: z.literal('prompts'), revision: revisionSchema, data: promptSchema }).strict(),
  z.object({ kind: z.literal('contexts'), revision: revisionSchema, data: contextPresetSchema, memoryImpactToken: memoryImpactTokenSchema.optional() }).strict(),
  z.object({ kind: z.literal('lorebooks'), revision: revisionSchema, data: lorebookSchema }).strict(),
  z.object({ kind: z.literal('connections'), revision: revisionSchema, data: connectionRecordSchema, apiKey: libraryApiKeySchema }).strict(),
]);
export const transcriptFileLimit = 128_000_000;
export const transcriptEntryLimit = 50_000;
export const transcriptPartLimit = 100_000;
export const transcriptTextLimit = 20_000_000;
export const transcriptRequestLimit = 25_000_000;
// Reserve room for the request fields: a title and two IDs of up to 100
// UTF-16 units each can take 1,800 bytes even with six-byte JSON escapes.
export const transcriptTurnsByteLimit = transcriptRequestLimit - 2_000;
export const transcriptText = z.string().max(transcriptPartLimit)
  .refine(value => !/[\uD800-\uDFFF]/u.test(value), 'Transcript text contains an invalid Unicode character.');
const importedTurnSchema = z.object({ user: transcriptText, assistant: transcriptText, complete: z.boolean() }).strict();
export const importedTurnsSchema = z.array(importedTurnSchema).min(1).max(transcriptEntryLimit).superRefine((turns, ctx) => {
  if (turns.some((turn, i) => !turn.complete && (i !== turns.length - 1 || turn.assistant !== ''))) ctx.addIssue({ code: 'custom', message: 'Only the final turn may await an assistant response.' });
  if (turns.reduce((n, turn) => n + turn.user.length + turn.assistant.length, 0) > transcriptTextLimit) {
    ctx.addIssue({ code: 'custom', message: 'The active transcript exceeds the 20 million character import limit.' });
    return;
  }
  const encoder = new TextEncoder();
  let bytes = 2 + turns.length - 1; // Array brackets and commas.
  for (const turn of turns) {
    bytes += encoder.encode(JSON.stringify(turn)).length;
    if (bytes > transcriptTurnsByteLimit) {
      ctx.addIssue({ code: 'custom', message: 'The transcript exceeds the serialized import limit.' });
      break;
    }
  }
});
export type ImportedTurn = z.infer<typeof importedTurnSchema>;
const transcriptCommand = { requestId: z.string().uuid(), turns: importedTurnsSchema };
export const importChatSchema = selectionsSchema.pick({ title: true, characterId: true, personaId: true })
  .extend({ characterId: selectionsSchema.shape.characterId.default(null), personaId: selectionsSchema.shape.personaId.default(null),
    interfaceLocale: localeSchema.optional(), ...transcriptCommand });
export const importBranchSchema = z.object({ name: branchNameSchema, ...transcriptCommand }).strict();
export const transcriptImportResultSchema = z.object({ id: z.string().uuid() }).strict();
export type ImportChat = z.infer<typeof importChatSchema>;
export type ImportBranch = z.infer<typeof importBranchSchema>;

export type CharacterSaveCommand = Extract<z.infer<typeof libraryCommandSchema>, { kind: 'characters' }>;

// Browser views share a revision and a compact directory. Only the active
// library category supplies records that may be edited or duplicated.
export const libraryViewSchema = libraryKindSchema.or(z.enum(['index', 'participants']));
export type LibraryView = z.infer<typeof libraryViewSchema>;
type DirectoryEntry = Saved<{ name: string }>;
type ParticipantEntry = Saved<Pick<LibraryPersona, 'name' | 'titleComment' | 'speechColor'> & { description?: string }>;
export type WorkspaceLibrary = Omit<LibrarySnapshot, LibraryKind | 'lorebookUses'> & {
  view: LibraryView;
  records: Partial<Pick<LibrarySnapshot, LibraryKind>>;
  characters: ParticipantEntry[];
  personas: ParticipantEntry[];
  lorebooks: DirectoryEntry[];
  contexts: (DirectoryEntry & Pick<ContextPreset, 'connectionId'>)[];
  prompts: (DirectoryEntry & { blockCount: number; summariesEnabled?: boolean })[];
  connections: (DirectoryEntry & Pick<ConnectionRecord, 'model' | 'contextWindow' | 'maxOutputTokens'> & { chatgpt: boolean; hasPricing: boolean })[];
};
