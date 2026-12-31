import { sql } from 'drizzle-orm';
import { blob, foreignKey, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { ChatSettings, ConnectionRecord, Generation, GenerationStatus, RequestPreview, TokenUsage } from '../shared/contracts.js';
import type { LibraryCharacter, Persona, PromptPreset } from '../shared/library.js';
import type { ContextPreset } from '../shared/context.js';
import type { Lorebook } from '../shared/lorebook.js';
import type { ComposerEdit } from '../shared/composer-draft.js';

const libraryDates = () => ({
  createdAt: text('created_at').$defaultFn(() => new Date().toISOString()),
  updatedAt: text('updated_at'),
});

export const chatGroups = sqliteTable('chat_groups', {
  id: text('id').primaryKey(),
  settings: text('settings', { mode: 'json' }).$type<Omit<ChatSettings, 'authorNote'>>().notNull(),
});
export const chats = sqliteTable('chats', {
  id: text('id').primaryKey(), revision: integer('revision').notNull(),
  ...libraryDates(),
  settings: text('settings', { mode: 'json' }).$type<Pick<ChatSettings, 'authorNote'>>().notNull(),
  groupId: text('group_id').references(() => chatGroups.id, { onDelete: 'cascade' }),
  branchName: text('branch_name'),
}, table => [index('chats_group').on(table.groupId)]);
export const composerDrafts = sqliteTable('composer_drafts', {
  chatId: text('chat_id').primaryKey().notNull().references(() => chats.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  sentRevision: integer('sent_revision').notNull(),
  text: text('text').notNull(),
  edit: text('edit', { mode: 'json' }).$type<ComposerEdit>(),
});
export const regenerationDrafts = sqliteTable('regeneration_drafts', {
  chatId: text('chat_id').primaryKey().notNull().references(() => chats.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  targetRevision: integer('target_revision').notNull(),
  text: text('text').notNull(),
});
export const connections = sqliteTable('connections', {
  ...libraryDates(),
  id: text('id').primaryKey(), settings: text('settings', { mode: 'json' }).$type<ConnectionRecord>().notNull(),
  revision: integer('revision').notNull().default(0),
});
export const library = sqliteTable('library', {
  ...libraryDates(),
  id: text('id').primaryKey(), kind: text('kind').notNull(), revision: integer('revision').notNull(),
  data: text('data', { mode: 'json' }).$type<LibraryCharacter | Persona | PromptPreset | ContextPreset | Lorebook>().notNull(),
});
// Server-only tables; never spread their records into an API response.
export const credentials = sqliteTable('credentials', { id: text('id').primaryKey(), apiKey: text('api_key').notNull() });
export const owners = sqliteTable('owners', {
  id: text('id').primaryKey(), salt: text('salt').notNull(), hash: text('hash').notNull(),
});
export const sessions = sqliteTable('sessions', { hash: text('hash').primaryKey(), expiresAt: integer('expires_at').notNull() });
export const turns = sqliteTable('turns', {
  messageAt: text('message_at').$defaultFn(() => new Date().toISOString()),
  chatId: text('chat_id').notNull(),
  id: text('id').primaryKey(), position: integer('position').notNull(),
  complete: integer('complete', { mode: 'boolean' }).notNull(),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  userId: text('user_id').notNull(), userRevision: integer('user_revision').notNull(), userText: text('user_text').notNull(),
  assistantId: text('assistant_id').notNull(), assistantRevision: integer('assistant_revision').notNull(), assistantText: text('assistant_text').notNull(),
  selectedVariantId: text('selected_variant_id'),
}, table => [
  index('turn_message_date').on(table.chatId, table.messageAt),
  index('turns_pinned').on(table.chatId, table.position).where(sql`${table.pinned} = 1`),
]);
export const responseVariants = sqliteTable('response_variants', {
  id: text('id').primaryKey(), turnId: text('turn_id').notNull().references(() => turns.id, { onDelete: 'cascade' }),
  text: text('text').notNull(), sourceRevision: integer('source_revision').notNull(),
  generationId: text('generation_id').references(() => generations.id, { onDelete: 'set null' }), createdAt: text('created_at').notNull(),
}, table => [
  index('response_variants_turn').on(table.turnId),
  index('response_variants_generation').on(table.generationId),
  uniqueIndex('response_variants_owner').on(table.id, table.turnId),
]);
export const generations = sqliteTable('generations', {
  chatId: text('chat_id').notNull(),
  id: text('id').primaryKey(), requestId: text('request_id').notNull(), command: text('command').notNull(),
  turnId: text('turn_id'), suggestionSession: text('suggestion_session'), status: text('status').$type<GenerationStatus>().notNull(),
  sourceRevision: integer('source_revision').notNull(),
  kind: text('kind').$type<'response' | 'regeneration'>().notNull().default('response'),
  continuationVariantId: text('continuation_variant_id'),
  contextSelection: text('context_selection', { mode: 'json' }).$type<Pick<import('../shared/context.js').ContextState, 'revision' | 'selected' | 'archivedTurnIds'> | null>(),
  request: text('request', { mode: 'json' }).$type<RequestPreview | null>(),
  usage: text('usage', { mode: 'json' }).$type<TokenUsage | null>(),
  partialText: text('partial_text').notNull(), reasoningText: text('reasoning_text').notNull().default(''), error: text('error'),
  errorMessage: text('error_message', { mode: 'json' }).$type<import('../shared/localization.js').LocalizedMessage | null>(),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, table => [
  index('generations_turn').on(table.turnId),
  index('generation_request_history').on(table.chatId, sql`coalesce(json_extract(${table.request}, '$.recordedAt'), ${table.createdAt})`),
]);
export const composerSuggestionSessions = sqliteTable('composer_suggestion_sessions', {
  chatId: text('chat_id').primaryKey(), generationId: text('generation_id').notNull(),
}, table => [index('suggestion_sessions_generation').on(table.generationId)]);
export const generationKind = sql<NonNullable<Generation['kind']>>`CASE WHEN ${generations.suggestionSession} IS NOT NULL THEN 'impersonate' WHEN ${generations.continuationVariantId} IS NOT NULL THEN 'continuation' ELSE ${generations.kind} END`;

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(), name: text('name').notNull(),
  canonicalKey: text('canonical_key').notNull(), revision: integer('revision').notNull().default(0),
}, table => [uniqueIndex('tags_canonical_key').on(table.canonicalKey)]);
export const characterTags = sqliteTable('character_tags', {
  characterId: text('character_id').notNull().references(() => library.id, { onDelete: 'cascade' }),
  tagId: text('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
}, table => [primaryKey({ columns: [table.characterId, table.tagId] }), index('character_tags_by_tag').on(table.tagId, table.characterId)]);

export const pictureAssets = sqliteTable('picture_assets', {
  id: text('id').primaryKey(), digest: text('digest').notNull(), mime: text('mime').notNull(),
  width: integer('width').notNull(), height: integer('height').notNull(), orientation: integer('orientation').notNull(), firstFrame: integer('first_frame', { mode: 'boolean' }).notNull(),
  original: blob('original', { mode: 'buffer' }).notNull(), preview: blob('preview', { mode: 'buffer' }).notNull(), renditionVersion: integer('rendition_version').notNull(),
}, table => [index('picture_assets_digest').on(table.digest)]);
export const turnPictureRefs = sqliteTable('turn_picture_refs', {
  turnId: text('turn_id').notNull().references(() => turns.id, { onDelete: 'cascade' }),
  variantId: text('variant_id'),
  key: text('key').notNull(),
  assetId: text('asset_id').notNull().references(() => pictureAssets.id),
}, table => [
  foreignKey({ columns: [table.variantId, table.turnId], foreignColumns: [responseVariants.id, responseVariants.turnId] }).onDelete('cascade'),
  uniqueIndex('turn_picture_owner').on(table.turnId, table.variantId, table.key),
  uniqueIndex('turn_picture_player').on(table.turnId, table.key).where(sql`${table.variantId} IS NULL`),
  index('turn_picture_asset').on(table.assetId),
]);
export const characterPictures = sqliteTable('character_pictures', {
  characterId: text('character_id').primaryKey().references(() => library.id, { onDelete: 'cascade' }),
  assetId: text('asset_id').notNull().references(() => pictureAssets.id), key: text('key').notNull(), revision: integer('revision').notNull(),
  crop: text('crop', { mode: 'json' }).$type<import('../shared/pictures.js').PictureCrop>().notNull(), thumbnail: blob('thumbnail', { mode: 'buffer' }).notNull(),
}, table => [index('character_pictures_asset').on(table.assetId), uniqueIndex('character_picture_key').on(table.key)]);
