import { chatGPTReasoningEfforts } from '../shared/chatgpt.js';
import { providerBaseUrl, providerUrl, type ProviderResource } from '../shared/provider-endpoint.js';
import { standardPresets } from '../shared/standard-presets.js';
import { builtinCatalogToken, builtinMetadata, builtinStatuses, initializeBuiltinPresets, insertBuiltin, markInstalled, presetDigest } from './builtin-presets.js';
import { inspectorHistory } from './request-history.js';
import type { InspectorHistoryPage } from '../shared/request-history.js';
import { message } from '../shared/localization.js';
import { PictureStore } from './picture-store.js';
import { TurnPictureStore } from './turn-picture-store.js';
import { appendTurnPictures } from '../core/turn-pictures.js';
import type { PictureImportIntent } from '../shared/pictures.js';
import type { PreparedPicture } from './picture-data.js';
import type { CharacterSaveCommand, ImportBranch, ImportChat, LibraryView, WorkspaceLibrary } from '../shared/library.js';
import { defaultChatInputTarget, resolveChatDefaults, roleplayConnectionId, type ChatDefaultsStatus } from '../shared/chat-defaults.js';
import { libraryDeletionResultSchema, presetBookmarkChange, type LibraryDeletionChoice, type LibraryDeletionCommand, type LibraryDeletionReview } from '../shared/library-deletion.js';
import { hasLibraryDependencies, libraryItemLabels, resolveLibraryDependencies, selectionKeys } from './library-dependencies.js';
import { datasetEpoch } from './backup-store.js';
import { branchDeletionEffects, branchMemoryCounts, checkStoryDeletionReview, deletedVersions, deletionReview } from './deletion-review.js';
import { lorebookUses, publicConnections, publicRecords, workspaceLibrary } from './library-reads.js';
import { clearConnectionCache } from './cache-events.js';
import Database from 'better-sqlite3';
import databaseOwner from '#database-owner';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, asc, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { restoreUncoveredArchiveSuffixes } from './archive-upgrade.js';
import { upgradeSingleBranches } from './branch-upgrade.js';
import { recordFailedUpgrade, retrySnapshot, savePreUpgradeSnapshot } from './schema-backup.js';
import { databaseSchemaVersion } from '../shared/build-info.js';
import { AppError } from '../core/errors.js';
import { parseImport } from '../core/import-validation.js';
import { outcomeMessage, type LocalizedMessage } from '../shared/localization.js';
import { replaceNameMacros } from '../core/prompt.js';
import { connectionRecordSchema, connectionSettings, savedRegenerateCommandSchema, savedImpersonateCommandSchema, type ChatSettings, type ChatSnapshot, type EngineSnapshot, type GenerationPage, type NumberedGenerationPage, type Connection, type ConnectionRecord, type Generation, type GenerationStatus, type RequestPreview, type RegenerationOptions, type ResponseVariant, type TokenUsage, type Turn } from '../shared/contracts.js';
import { impersonationView } from '../core/impersonation.js';
import { regenerationView } from '../core/regeneration.js';
import { isOpeningTurn, requireOpeningMessages } from '../core/opening.js';
import { assertRefusalSelection } from '../core/summary-refusals.js';
import { hasPromptMarker } from '../shared/library.js';
import { readCharacterAlternateGreetings, characterLabel, characterSchema, libraryCharacterSchema, libraryPersonaSchema, personaSchema, defaultPrompt, defaultInstructions, editSelectionsSchema, selectionsSchema, type Character, type LibraryCharacter, type LibraryPersona, type ChatSummary, type ImportedTurn, type LibraryKind, type LibrarySnapshot, type Persona, type PromptPreset, type Saved, type UnchangedLibrary, type PromptSources } from '../shared/library.js';
import { lorebookSchema, loreDiagnosticSchema, loreImportSummary, type ExtractionReview, type Lorebook, type LoreDiagnostic, type LoreImportPreview, type LoreResolution, type LoreState } from '../shared/lorebook.js';
import { importCharacterLorebook, importLorebook, loreCompatibility, markLoreEdits } from '../core/lorebook-formats.js';
import { assertCharacterSourceDepth, analyzeCharacter, readEmbeddedBook } from '../core/cards.js';
import { characterCardLimits } from '../shared/character-card-limits.js';
import { sameLoreSemantics, unchangedLoreEntries } from '../core/lorebook.js';
import * as schema from './schema.js';
import * as legacyLibrarySchema from './legacy-library-schema.js';
import { appendContinuation, trimBoundaryNewlines } from '../shared/text.js';
import { manualResultSchema, manualVariantId, type ManualCommand } from '../shared/manual-turns.js';
import { continuationTarget } from '../core/continuation.js';
import { transcriptPartLimit } from '../shared/library.js';
import { canJoinPreparation, contextPresetSchema, defaultContextPreset, defaultRepairPrompt, type ContextPreset } from '../shared/context.js';
import { legacyContextPreset, upgradedContextPrompts } from './context-prompt-upgrade.js';
import { ContextStore } from './context-store.js';
import { RegenerationDraftStore } from './regeneration-drafts.js';
import { ComposerDraftStore } from './composer-drafts.js';
import { sameComposerEdit, type ComposerDraftReference, type ComposerDraftSave } from '../shared/composer-draft.js';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { legacyLorePrompt, legacyRoleplayPrompt } from './legacy-prompt.js';
import { TagStore } from './tag-store.js';
import { readEmbeddedTags } from '../core/tags.js';
import { characterImportResultSchema, tagPolicySchema, type TagPolicy, type CharacterImportReview } from '../shared/tags.js';
import { upgradePrompt } from '../core/prompt-upgrade.js';
import { cardInstructionFields, readCardInstruction, readCharacterDepthPrompt } from '../shared/card-instructions.js';
import { GuidanceStore } from './guidance-store.js';
import { OperatorRequests } from './operator-requests.js';
import { authorNoteSettingsSchema, authorNoteSchema, defaultAuthorNote, type AuthorNoteStatus } from '../shared/author-note.js';
import { contextAtFork } from '../core/branch-context.js';
import { copyBranchContent } from './branch-copy.js';
import type { ChatDeletion, CopyBranch } from '../shared/branches.js';
import type { ContextState } from '../shared/context.js';
import { tokenTailTurns } from '../core/memory-tail.js';
import { changedMemoryShape, resizedMemoryLayout, shortenedMemoryLayout } from '../core/memory-layout.js';
import { assertMemoryImpact, memoryCleanupImpact, type MemoryLayoutReview } from './memory-layout-review.js';

const initialSettings: ChatSettings = {
  title: 'A new story', instructions: defaultInstructions,
  character: '', persona: '', targetInputTokens: defaultChatInputTarget,
  connectionId: null, promptId: 'default', characterId: null, personaId: null,
  contextPresetId: null,
  lorebookId: null,
};

export const defaultMigrationsDirectory = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../migrations/' : '../../../migrations/', import.meta.url));

function checkedDatabaseVersion(db: Database.Database, allowCreation: boolean): number {
  const version: unknown = db.pragma('user_version', { simple: true });
  if (typeof version !== 'number' || version < 0 || version > databaseSchemaVersion) {
    throw new Error(`Unsupported database schema ${String(version)}. This ORE supports up to ${databaseSchemaVersion}. Use the newer application; the database was not downgraded.`);
  }
  if (version === 0) {
    if (allowCreation && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) return 0;
  } else {
    const identity = readFileSync(resolve(defaultMigrationsDirectory, '../scripts/release/database-identity.sql'), 'utf8');
    if (db.prepare(identity).pluck().get() === 1) return version;
  }
  throw new Error('This file is not a recognized ORE database. Choose the SQLite file containing your ORE chats.');
}

function checkCharacterRecordSize(card: LibraryCharacter) {
  if (Buffer.byteLength(JSON.stringify(card)) > characterCardLimits.recordBytes) {
    throw new AppError(400, 'character_record_too_large', message('errors.character_record_too_large'));
  }
}

function retainGuidanceSetting(next: boolean | undefined, previous: boolean | undefined) {
  const automaticGuidanceEnabled = next ?? previous;
  // Older clients omit the setting and must not change the saved preference.
  return automaticGuidanceEnabled === undefined ? {} : { automaticGuidanceEnabled };
}

export function checkSelectedReply(complete: boolean, text: string, selected: string | null | undefined) {
  if (complete && selected !== text) throw new AppError(500, 'invalid_response_variant', message('errors.the_saved_response_selection_is_inconsistent_the_transcript'));
}

function changedKeyEndpoint() {
  return new AppError(422, 'saved_key_endpoint_changed', message('errors.enter_an_api_key_for_the_changed_endpoint'));
}

export class Store {
  readonly sqlite: Database.Database;
  readonly db;
  readonly guidance: GuidanceStore;
  readonly operatorRequests: OperatorRequests;
  readonly contexts: ContextStore;
  readonly drafts: ComposerDraftStore;
  readonly regenerationDrafts: RegenerationDraftStore;
  readonly tags: TagStore;
  readonly pictures: PictureStore;
  readonly turnPictures: TurnPictureStore;
  private readonly ownerToken: string;

  constructor(filename: string, migrationsDirectory = defaultMigrationsDirectory, options: { mustExist?: boolean } = {}) {
    const existing = filename !== ':memory:' && (options.mustExist || existsSync(filename));
    if (filename !== ':memory:' && !options.mustExist) mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    if (existing) {
      const readOnly = new Database(filename, { readonly: true, fileMustExist: true });
      try { checkedDatabaseVersion(readOnly, false); } finally { readOnly.close(); }
    }
    this.sqlite = new Database(filename, { fileMustExist: existing });
    let storedVersion: number;
    try {
      // A file can be replaced between preflight and writable open.
      storedVersion = checkedDatabaseVersion(this.sqlite, !existing);
      if (filename !== ':memory:') chmodSync(filename, 0o600);
    } catch (error) {
      this.sqlite.close();
      throw error;
    }
    this.sqlite.pragma('journal_mode = WAL');
    this.sqlite.pragma('foreign_keys = ON');
    this.sqlite.pragma('busy_timeout = 5000');
    let version = storedVersion;
    const newDatabase = version === 0;
    if (version === 0) {
      this.sqlite.transaction(() => {
        this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0001_initial.sql'), 'utf8'));
        this.sqlite.pragma('user_version = 1');
      })();
      version = 1;
    }
    this.ownerToken = databaseOwner.createOwnerToken(filename !== ':memory:');
    this.db = drizzle(this.sqlite, { schema });
    let upgrade: ReturnType<typeof savePreUpgradeSnapshot> | undefined;
    try {
      // Query the OS outside the write transaction, then compare the recorded
      // claim again in case another opener won the race.
      const ownerQuery = this.sqlite.prepare<[], { process_id: number; token: string }>('SELECT process_id, token FROM runtime_owner WHERE id = 1');
      const observed = ownerQuery.get();
      const occupied = () => Object.assign(new Error('Another server is already using this database. Stop it before starting another.'), { code: 'ORE_DATABASE_OWNED' });
      if (observed && databaseOwner.ownerIsAlive(observed)) throw occupied();
      const upgrading = !newDatabase && version < databaseSchemaVersion && filename !== ':memory:';
      const retry = this.sqlite.transaction(() => {
        const owner = ownerQuery.get();
        if (owner && (owner.process_id !== observed?.process_id || owner.token !== observed.token)) throw occupied();
        const pending = upgrading ? retrySnapshot(filename, owner?.token) : undefined;
        this.sqlite.prepare('INSERT INTO runtime_owner (id, process_id, token) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET process_id = excluded.process_id, token = excluded.token').run(process.pid, this.ownerToken);
        return pending;
      }).immediate();
      if (upgrading) {
        upgrade = savePreUpgradeSnapshot(this.sqlite, filename, version, this.ownerToken, retry);
      }
      const migrationSchema = { ...schema, ...legacyLibrarySchema };
      const migrationDb = drizzle(this.sqlite, { schema: migrationSchema });
      if (version === 1) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0002_libraries.sql'), 'utf8'));
          migrationDb.insert(migrationSchema.library).values({ id: 'default', kind: 'prompts', revision: 0, data: newDatabase ? defaultPrompt : legacyRoleplayPrompt }).run();
          const chat = migrationDb.select().from(migrationSchema.chats).where(eq(migrationSchema.chats.id, 'main')).get();
          if (chat) {
            const settings = { ...chat.settings, connectionId: migrationDb.select().from(migrationSchema.connections).get()?.id ?? null, promptId: 'migrated-prompt', characterId: null as string | null, personaId: null as string | null };
            migrationDb.insert(migrationSchema.library).values({ id: settings.promptId, kind: 'prompts', revision: 0, data: { name: 'Saved prompt', blocks: legacyRoleplayPrompt.blocks.map(b => b.kind === 'text' ? { ...b, text: chat.settings.instructions } : b) } }).run();
            if (settings.character !== '') {
              settings.characterId = 'migrated-character';
              migrationDb.insert(migrationSchema.library).values({ id: settings.characterId, kind: 'characters', revision: 0, data: { name: 'Character', description: settings.character, personality: '', scenario: '', first_mes: '', mes_example: '' } }).run();
            }
            if (settings.persona !== '') {
              settings.personaId = 'migrated-persona';
              migrationDb.insert(migrationSchema.library).values({ id: settings.personaId, kind: 'personas', revision: 0, data: { name: 'You', description: settings.persona } }).run();
            }
            migrationDb.update(migrationSchema.chats).set({ settings }).where(eq(migrationSchema.chats.id, 'main')).run();
          }
          this.sqlite.pragma('user_version = 2');
        })();
        version = 2;
      }
      if (version === 2) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0003_context.sql'), 'utf8'));
          migrationDb.insert(migrationSchema.library).values({ id: 'default-context', kind: 'contexts', revision: 0, data: newDatabase ? defaultContextPreset : legacyContextPreset }).run();
          this.sqlite.prepare('UPDATE library_state SET revision = revision + 1 WHERE id = 1').run();
          this.sqlite.pragma('user_version = 3');
        })();
        version = 3;
      }
      if (version === 3) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0004_token_usage.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 4');
        })();
        version = 4;
      }
      if (version === 4) {
        this.sqlite.transaction(() => {
          const builtIn = migrationDb.select().from(migrationSchema.library).where(and(eq(migrationSchema.library.id, 'default'), eq(migrationSchema.library.kind, 'prompts'))).get();
          const previousDefault = { ...legacyLorePrompt, blocks: legacyLorePrompt.blocks.filter(block => block.id !== 'summary' && !block.marker?.startsWith('lore_')) };
          // Upgrade only the exact old factory preset. Edited defaults and all
          // user presets keep their deliberate marker choices.
          if (builtIn && isDeepStrictEqual(builtIn.data, previousDefault)) {
            this.sqlite.prepare('UPDATE library SET data = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify({ ...legacyLorePrompt, blocks: legacyLorePrompt.blocks.filter(block => !block.marker?.startsWith('lore_')) }), 'default');
            for (const chat of migrationDb.select().from(migrationSchema.chats).all()) if (chat.settings.promptId === 'default') this.bumpRevision(chat.id);
            this.sqlite.prepare('UPDATE library_state SET revision = revision + 1 WHERE id = 1').run();
          }
          this.sqlite.pragma('user_version = 5');
        })();
        version = 5;
      }
      if (version === 5) {
        this.sqlite.transaction(() => {
          const changedIds = new Set<string>();
          for (const preset of migrationDb.select().from(migrationSchema.library).where(eq(migrationSchema.library.kind, 'contexts')).all()) {
            const changes = upgradedContextPrompts(contextPresetSchema.parse(preset.data));
            if (!Object.keys(changes).length) continue;
            migrationDb.update(migrationSchema.library).set({ data: { ...preset.data, ...changes }, revision: preset.revision + 1 }).where(eq(migrationSchema.library.id, preset.id)).run();
            changedIds.add(preset.id);
          }
          if (changedIds.size) {
            for (const chat of migrationDb.select().from(migrationSchema.chats).all()) {
              if (chat.settings.contextPresetId && changedIds.has(chat.settings.contextPresetId)) this.bumpRevision(chat.id);
            }
            this.sqlite.prepare('UPDATE library_state SET revision = revision + 1 WHERE id = 1').run();
          }
          this.sqlite.pragma('user_version = 6');
        })();
        version = 6;
      }
      if (version === 6) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0007_lorebooks.sql'), 'utf8'));
          const builtIn = migrationDb.select().from(migrationSchema.library).where(and(eq(migrationSchema.library.id, 'default'), eq(migrationSchema.library.kind, 'prompts'))).get();
          const previousDefault = { ...legacyLorePrompt, blocks: legacyLorePrompt.blocks.filter(block => !block.marker?.startsWith('lore_')) };
          if (builtIn && isDeepStrictEqual(builtIn.data, previousDefault)) {
            this.sqlite.prepare('UPDATE library SET data = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(legacyLorePrompt), 'default');
            for (const chat of migrationDb.select().from(migrationSchema.chats).all()) if (chat.settings.promptId === 'default') this.bumpRevision(chat.id);
            this.bumpLibrary();
          }
          this.sqlite.pragma('user_version = 7');
        })();
        version = 7;
      }
      if (version === 7) {
        this.sqlite.transaction(() => {
          const changedIds = new Set<string>();
          for (const preset of migrationDb.select().from(migrationSchema.library).where(eq(migrationSchema.library.kind, 'prompts')).all()) {
            const data = upgradePrompt(preset.data);
            if (isDeepStrictEqual(data, preset.data)) continue;
            migrationDb.update(migrationSchema.library).set({ data, revision: preset.revision + 1 }).where(eq(migrationSchema.library.id, preset.id)).run();
            changedIds.add(preset.id);
          }
          for (const chat of migrationDb.select().from(migrationSchema.chats).all()) {
            // A selected book now authorizes automatic insertion even in a
            // preset that previously omitted all lore controls.
            if (changedIds.has(chat.settings.promptId ?? '') || chat.settings.lorebookId) this.bumpRevision(chat.id);
          }
          if (changedIds.size) this.bumpLibrary();
          this.sqlite.pragma('user_version = 8');
        })();
        version = 8;
      }
      if (version === 8) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0009_tags.sql'), 'utf8'));
          this.bumpLibrary();
          this.sqlite.pragma('user_version = 9');
        })();
        version = 9;
      }
      if (version === 9) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0010_pictures.sql'), 'utf8'));
          this.bumpLibrary();
          this.sqlite.pragma('user_version = 10');
        })();
        version = 10;
      }
      if (version === 10) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0011_response_variants.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 11');
        })();
        version = 11;
      }
      if (version === 11) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0012_reasoning.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 12');
        })();
        version = 12;
      }
      if (version === 12) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0013_data_management.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 13');
        })();
        version = 13;
      }
      if (version === 13) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0014_library_sorting.sql'), 'utf8'));
          this.bumpLibrary();
          this.sqlite.pragma('user_version = 14');
        })();
        version = 14;
      }
      if (version === 14) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0015_localized_outcomes.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 15');
        })();
        version = 15;
      }
      if (version === 15) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0016_chat_branches.sql'), 'utf8'));
          upgradeSingleBranches(this.sqlite);
          this.sqlite.pragma('user_version = 16');
        })();
        version = 16;
      }
      if (version === 16) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0017_pinned_turns.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 17');
        })();
        version = 17;
      }
      if (version === 17) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0018_large_card_pictures.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 18');
        })();
        version = 18;
      }
      if (version === 18) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0019_continuation.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 19');
        })();
        version = 19;
      }
      if (version === 19) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0020_composer_drafts.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 20');
        })();
        version = 20;
      }
      if (version === 20) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0021_impersonation.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 21');
        })();
        version = 21;
      }
      if (version === 21) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0022_automatic_guidance.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 22');
        })();
        version = 22;
      }
      if (version === 22) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0023_builtin_presets.sql'), 'utf8'));
          if (initializeBuiltinPresets(this.sqlite, newDatabase ? 'fresh' : 'upgrade')) this.bumpLibrary();
          this.sqlite.pragma('user_version = 23');
        })();
        version = 23;
      }
      if (version === 23) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0024_guidance_notice_dismissal.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 24');
        })();
        version = 24;
      }
      if (version === 24) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0025_request_reasoning.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 25');
        })();
        version = 25;
      }
      if (version === 25) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0026_cache_events.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 26');
        })();
        version = 26;
      }
      if (version === 26) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0027_cache_resets.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 27');
        })();
        version = 27;
      }
      if (version === 27) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0028_regeneration_drafts.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 28');
        })();
        version = 28;
      }
      if (version === 28) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0029_history_indexes.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 29');
        })();
        version = 29;
      }
      if (version === 29) {
        this.sqlite.transaction(() => {
          restoreUncoveredArchiveSuffixes(this.sqlite);
          this.sqlite.pragma('user_version = 30');
        })();
        version = 30;
      }
      if (version === 30) {
        this.sqlite.transaction(() => {
          this.sqlite.exec(readFileSync(resolve(migrationsDirectory, '0031_turn_pictures.sql'), 'utf8'));
          this.sqlite.pragma('user_version = 31');
        })();
        version = 31;
      }
      this.guidance = new GuidanceStore(this);
      this.operatorRequests = new OperatorRequests(this);
      if (version !== databaseSchemaVersion) throw new Error('Unsupported database schema version.');
      this.pictures = new PictureStore(this.sqlite, () => this.bumpLibrary());
      this.turnPictures = new TurnPictureStore(this);
      this.contexts = new ContextStore(this);
      this.regenerationDrafts = new RegenerationDraftStore(this);
      this.drafts = new ComposerDraftStore(this.db, this.sqlite, id => this.chat(id).revision);
      this.tags = new TagStore(this.sqlite, expected => this.checkLibrary(expected), () => this.bumpLibrary());
      if (newDatabase) this.db.update(schema.library).set({ createdAt: new Date().toISOString() }).run();
    } catch (error) {
      try {
        const dataVersion = upgrade && this.sqlite.pragma('data_version', { simple: true });
        this.sqlite.prepare('DELETE FROM runtime_owner WHERE token = ?').run(this.ownerToken);
        if (upgrade) recordFailedUpgrade(this.sqlite, filename, upgrade, dataVersion);
      } catch (cleanupError) { console.warn('Upgrade retry bookkeeping failed.', cleanupError); }
      finally { this.sqlite.close(); }
      throw error;
    }
  }

  private insertChat(id: string, settings: ChatSettings) {
    const { authorNote, ...shared } = settings;
    this.db.insert(schema.chatGroups).values({ id, settings: shared }).run();
    this.db.insert(schema.chats).values({ id, groupId: id, revision: 0, settings: { authorNote } }).run();
  }
  private chatRecords() {
    return this.db.select({ row: schema.chats, group: schema.chatGroups }).from(schema.chats)
      .innerJoin(schema.chatGroups, eq(schema.chats.groupId, schema.chatGroups.id));
  }
  private readChatRecord(record: { row: typeof schema.chats.$inferSelect; group: typeof schema.chatGroups.$inferSelect }) {
    return { ...record.row, groupId: record.group.id, settings: { ...record.group.settings, authorNote: record.row.settings.authorNote } };
  }
  private chat(chatId: string) {
    const row = this.chatRecords().where(eq(schema.chats.id, chatId)).get();
    if (!row) throw new AppError(404, 'chat_not_found', message("errors.chat_not_found"));
    return this.readChatRecord(row);
  }
  private chats() {
    return this.chatRecords().all().map(row => this.readChatRecord(row));
  }
  private siblingIds(groupId: string) {
    return this.db.select({ id: schema.chats.id }).from(schema.chats).where(eq(schema.chats.groupId, groupId)).all().map(row => row.id);
  }
  private saveSharedSettings(chatId: string, settings: ChatSettings, memoryImpactToken?: string) {
    const previous = this.chat(chatId);
    const siblings = this.siblingIds(previous.groupId);
    for (const id of siblings) {
      this.ensureIdle(id);
      if (settings.contextPresetId === null && this.contexts.selectionCheckpoint(id).archivedCount) {
        throw new AppError(409, 'restore_context_first', message("errors.clear_memory_in_memory_before_disabling_the_context"));
      }
    }
    const review = this.selectionMemoryReview(previous, settings.contextPresetId);
    assertMemoryImpact(review.impact, memoryImpactToken);
    this.applyMemoryLayoutReviews(review.branches);
    const { authorNote, ...shared } = settings;
    // The guide is projected into the note for prompt assembly. History owns its saved text.
    const note = authorNote && authorNoteSettingsSchema.parse({ prompt: authorNote.prompt, role: authorNote.role, depth: authorNote.depth,
      ...retainGuidanceSetting(authorNote.automaticGuidanceEnabled, previous.settings.authorNote?.automaticGuidanceEnabled) });
    this.writeSharedChatSelections(previous.groupId, previous.settings, shared, siblings);
    this.db.update(schema.chats).set({ settings: { authorNote: note } }).where(eq(schema.chats.id, chatId)).run();
  }
  private writeSharedChatSelections(groupId: string, previous: ChatSettings, settings: Omit<ChatSettings, 'authorNote'>, branches: string[]) {
    this.db.update(schema.chatGroups).set({ settings }).where(eq(schema.chatGroups.id, groupId)).run();
    if (settings.characterId !== previous.characterId || settings.personaId !== previous.personaId) {
      for (const id of branches) this.resetLoreEpoch(id);
    }
    this.touchSharedChat(groupId);
  }
  private touchSharedChat(groupId: string) {
    this.db.update(schema.chats).set({ updatedAt: new Date().toISOString(), revision: sql`${schema.chats.revision} + 1` })
      .where(eq(schema.chats.groupId, groupId)).run();
  }
  private selected<T>(id: string | null | undefined, kind: LibraryKind): Saved<T> | null {
    if (!id) return null;
    const row = this.db.select().from(schema.library).where(and(eq(schema.library.id, id), eq(schema.library.kind, kind))).get();
    if (!row) throw new AppError(422, 'missing_selection', message("errors.a_selected_library_item_no_longer_exists"));
    // Organizational metadata must never enter PromptSources or source revisions.
    const data = kind === 'characters' ? this.promptCharacter(libraryCharacterSchema.parse(row.data))
      : kind === 'personas' ? this.promptPersona(libraryPersonaSchema.parse(row.data)) : row.data;
    return { ...data, id: row.id, revision: row.revision } as unknown as Saved<T>;
  }
  private promptCharacter(card: LibraryCharacter): Character {
    const { titleComment: _titleComment, speechColor: _speechColor, metadata: _metadata, ...fields } = card;
    // Only older, partially materialized records still need the compatibility readers.
    if (fields.alternate_greetings !== undefined && fields.depth_prompt && cardInstructionFields.every(key => fields[key] !== undefined)) {
      delete fields.source;
    }
    return characterSchema.parse(fields);
  }
  private promptPersona(persona: LibraryPersona): Persona {
    const { titleComment: _titleComment, speechColor: _speechColor, ...fields } = persona;
    return personaSchema.parse(fields);
  }
  private comparableCharacter(card: LibraryCharacter): Character {
    const fields = this.promptCharacter(card);
    const greetings = readCharacterAlternateGreetings(fields);
    // Exposing preserved greetings in the editor does not itself change content.
    const result = greetings.success ? { ...fields, alternate_greetings: greetings.data } : fields;
    for (const field of cardInstructionFields) {
      const value = readCardInstruction(fields, field);
      if (value.success) result[field] = value.data;
    }
    const note = readCharacterDepthPrompt(fields);
    if (note.success) result.depth_prompt = note.data;
    return this.promptCharacter(result);
  }
  chatHeader(chatId = 'main') {
    const chat = this.chat(chatId);
    const guidance = this.guidance.text(chatId);
    const connectionId = roleplayConnectionId(chat.settings.connectionId);
    const record = connectionId ? this.db.select().from(schema.connections).where(eq(schema.connections.id, connectionId)).get() : undefined;
    const connection = record ? connectionSettings(record.settings) : null;
    const hasApiKey = Boolean(connectionId && this.db.select().from(schema.credentials).where(eq(schema.credentials.id, connectionId)).get()?.apiKey);
    return {
      id: chatId, groupId: chat.groupId, branchName: chat.branchName, revision: chat.revision,
      settings: { ...chat.settings, ...(guidance && { authorNote: { ...(chat.settings.authorNote ?? defaultAuthorNote), guidance } }), lorebookId: chat.settings.lorebookId ?? null }, connection, hasApiKey,
      sources: {
        prompt: this.selected<PromptPreset>(chat.settings.promptId, 'prompts'),
        character: this.selected<Character>(chat.settings.characterId, 'characters'),
        persona: this.selected<Persona>(chat.settings.personaId, 'personas'),
        lorebook: this.selected<Lorebook>(chat.settings.lorebookId, 'lorebooks'),
      },
    };
  }
  summaryFileBranch(chatId: string) {
    const { createdAt, settings, branchName } = this.chat(chatId);
    return { createdAt, branchName, contextPresetId: settings.contextPresetId };
  }
  readTurnSources(chatId: string) {
    return this.db.select({ turnId: schema.turns.id, userRevision: schema.turns.userRevision,
      assistantRevision: sql<number>`coalesce(${schema.responseVariants.sourceRevision}, ${schema.turns.assistantRevision})`, complete: schema.turns.complete,
    }).from(schema.turns).leftJoin(schema.responseVariants, eq(schema.responseVariants.id, schema.turns.selectedVariantId))
      .where(eq(schema.turns.chatId, chatId)).orderBy(asc(schema.turns.position)).all();
  }
  readTurns(chatId: string, range?: { first: number; last: number }): Turn[] {
    const condition = and(eq(schema.turns.chatId, chatId), range ? gte(schema.turns.position, range.first) : undefined, range ? lte(schema.turns.position, range.last) : undefined);
    const variants = new Map<string, ResponseVariant[]>();
    const savedVariants = this.db.select({ id: schema.responseVariants.id, turnId: schema.responseVariants.turnId, text: schema.responseVariants.text,
      sourceRevision: schema.responseVariants.sourceRevision, generationId: schema.responseVariants.generationId, createdAt: schema.responseVariants.createdAt })
      .from(schema.responseVariants).innerJoin(schema.turns, eq(schema.turns.id, schema.responseVariants.turnId)).where(condition).orderBy(asc(sql`${schema.responseVariants}.rowid`)).all();
    for (const { turnId, ...variant } of savedVariants) {
      const group = variants.get(turnId);
      if (group) group.push(variant);
      else variants.set(turnId, [variant]);
    }
    return this.db.select().from(schema.turns).where(condition).orderBy(asc(schema.turns.position)).all().map(row => {
      const responses = variants.get(row.id) ?? [];
      const selected = responses.find(variant => variant.id === row.selectedVariantId);
      checkSelectedReply(row.complete, row.assistantText, selected?.text);
      return {
        id: row.id, position: row.position, complete: row.complete,
        ...(row.pinned ? { pinned: true } : {}),
        user: { id: row.userId, revision: row.userRevision, text: row.userText },
        assistant: { id: row.assistantId, revision: row.assistantRevision, text: row.assistantText,
          ...(selected ? { variantId: selected.id, sourceRevision: selected.sourceRevision } : {}) },
        variants: responses,
      };
    });
  }
  engineSnapshot(chatId = 'main'): EngineSnapshot {
    const header = this.chatHeader(chatId);
    const turns = this.readTurns(chatId);
    return { ...header, turns, loreState: this.loreState(chatId, header.settings.lorebookId), context: this.contexts.snapshot(chatId, header.settings.contextPresetId ?? null) };
  }
  // Retained for explicit legacy inspection. Runtime engine and UI tools use
  // engineSnapshot so old requests never participate in current calculations.
  snapshot(chatId = 'main'): ChatSnapshot {
    const generations: Generation[] = this.db.select({
      id: schema.generations.id, turnId: schema.generations.turnId, status: schema.generations.status,
      sourceRevision: schema.generations.sourceRevision, kind: schema.generationKind,
      request: schema.generations.request, usage: schema.generations.usage, partialText: schema.generations.partialText,
      reasoningText: sql<string>`substr(${schema.generations.reasoningText}, -2000)`,
      error: schema.generations.error, errorMessage: schema.generations.errorMessage, createdAt: schema.generations.createdAt, updatedAt: schema.generations.updatedAt,
    }).from(schema.generations).where(eq(schema.generations.chatId, chatId)).orderBy(desc(sql`rowid`)).all().map(row => ({
      id: row.id, turnId: row.turnId, status: row.status, sourceRevision: row.sourceRevision, kind: row.kind,
      request: row.request, usage: row.usage, partialText: row.partialText, reasoningText: row.reasoningText, error: row.error, errorMessage: row.errorMessage, createdAt: row.createdAt, updatedAt: row.updatedAt,
    }));
    return { ...this.engineSnapshot(chatId), generations };
  }
  requestHistory(chatId: string, input: { page: number; limit: number; selected?: string }): InspectorHistoryPage {
    this.chat(chatId);
    return inspectorHistory(this.sqlite, chatId, input);
  }
  numberedGenerationPage(chatId: string, input: { page: number; selected?: string; limit: number }): NumberedGenerationPage {
    return this.sqlite.transaction(() => {
      const byChat = eq(schema.generations.chatId, chatId);
      const count = this.db.select({ total: sql<number>`count(*)` }).from(schema.generations).where(byChat).get()!.total;
      const totalPages = Math.max(1, Math.ceil(count / input.limit));
      const page = Math.min(input.page, totalPages);
      // Resolve the boundary using the chat index before projecting any descriptors.
      const before = page === 1 ? undefined : this.db.select({ id: schema.generations.id }).from(schema.generations)
        .where(byChat).orderBy(desc(sql`rowid`)).limit(1).offset((page - 1) * input.limit - 1).get()!.id;
      return { ...this.generationPage(chatId, { limit: input.limit, selected: input.selected, before }), page, totalPages };
    })();
  }
  generationPage(chatId: string, input: { before?: string; selected?: string; limit: number }): GenerationPage {
    this.chat(chatId);
    let boundary: number | undefined;
    if (input.before) {
      const row = this.db.select({ rowid: sql<number>`rowid` }).from(schema.generations)
        .where(and(eq(schema.generations.chatId, chatId), eq(schema.generations.id, input.before))).get();
      if (!row) throw new AppError(404, 'generation_not_found', message('errors.saved_response_request_not_found'));
      boundary = row.rowid;
    }
    const descriptors = () => this.db.select({
      id: schema.generations.id, turnId: schema.generations.turnId, status: schema.generations.status,
      // Story numbers surviving turns in position order. Gaps remain after deletion.
      turnOrdinal: sql<number | null>`(SELECT nullif(count(*), 0) FROM turns AS prior
        WHERE prior.chat_id = ${chatId} AND prior.position <=
          (SELECT target.position FROM turns AS target WHERE target.id = generations.turn_id AND target.chat_id = ${chatId}))`,
      sourceRevision: schema.generations.sourceRevision, kind: schema.generationKind,
      requestAvailable: sql<number>`${schema.generations.request} IS NOT NULL`, usage: schema.generations.usage,
      error: schema.generations.error, errorMessage: schema.generations.errorMessage,
      createdAt: schema.generations.createdAt, updatedAt: schema.generations.updatedAt,
    }).from(schema.generations);
    const rows = descriptors().where(and(eq(schema.generations.chatId, chatId), boundary === undefined ? undefined : sql`rowid < ${boundary}`))
      .orderBy(desc(sql`rowid`)).limit(input.limit + 1).all();
    const descriptor = (row: typeof rows[number]) => ({ ...row, requestAvailable: Boolean(row.requestAvailable) });
    const items = rows.slice(0, input.limit).map(descriptor);
    let selected: GenerationPage['selected'];
    if (input.selected) {
      selected = items.find(item => item.id === input.selected);
      if (!selected) {
        const row = descriptors().where(and(eq(schema.generations.chatId, chatId), eq(schema.generations.id, input.selected))).get();
        selected = row ? descriptor(row) : null;
      }
    }
    return { items, nextBefore: rows.length > input.limit ? items.at(-1)?.id ?? null : null, ...(input.selected ? { selected } : {}) };
  }
  promptSources(chatId: string, input: ReturnType<typeof editSelectionsSchema.parse>): PromptSources {
    return {
      prompt: this.selected<PromptPreset>(input.promptId ?? this.chat(chatId).settings.promptId, 'prompts'),
      character: this.selected<Character>(input.characterId, 'characters'),
      persona: this.selected<Persona>(input.personaId, 'personas'),
      lorebook: this.selected<Lorebook>(input.lorebookId, 'lorebooks'),
    };
  }
  checkRevision(expected: number, chatId = 'main') {
    if (this.chat(chatId).revision !== expected) throw new AppError(409, 'revision_conflict', message("errors.the_chat_changed_on_another_device_review_the"));
  }
  generationRunning(chatId?: string) {
    const condition = chatId ? and(eq(schema.generations.status, 'running'), eq(schema.generations.chatId, chatId)) : eq(schema.generations.status, 'running');
    return Boolean(this.db.select({ id: schema.generations.id }).from(schema.generations).where(condition).get());
  }
  ensureIdle(chatId?: string) {
    this.checkOperationOwner(chatId, false);
  }
  private checkOperationOwner(chatId: string | undefined, submitting: boolean) {
    if (this.generationRunning(chatId)) throw new AppError(409, 'generation_running', message("errors.cancel_or_wait_for_the_current_response_before"));
    if (this.guidance.running(chatId)) throw new AppError(409, 'guidance_running', message('guidance.running'));
    const jobId = this.contexts.runningId(chatId);
    if (!jobId) return;
    if (submitting && chatId) {
      const job = this.contexts.job(jobId);
      if (canJoinPreparation(job)) {
        this.checkRevision(job.sourceRevision, chatId);
        return job;
      }
    }
    throw new AppError(409, 'context_running', message("errors.stop_or_wait_for_memory_preparation_before_editing"));
  }
  bumpRevision(chatId = 'main') {
    const row = this.db.select({ revision: schema.chats.revision }).from(schema.chats).where(eq(schema.chats.id, chatId)).get();
    if (!row) throw new AppError(404, 'chat_not_found', message("errors.chat_not_found"));
    const revision = row.revision + 1;
    this.db.update(schema.chats).set({ revision }).where(eq(schema.chats.id, chatId)).run();
    return revision;
  }
  libraryRevision() { return (this.sqlite.prepare('SELECT revision FROM library_state WHERE id = 1').get() as { revision: number }).revision; }
  private checkLibrary(expected: number) {
    if (this.libraryRevision() !== expected) throw new AppError(409, 'revision_conflict', message("errors.the_library_changed_on_another_device_reopen_the"));
    this.ensureIdle();
  }
  private bumpLibrary() { this.sqlite.prepare('UPDATE library_state SET revision = revision + 1 WHERE id = 1').run(); }
  private bumpAffected(kind: LibraryKind, id: string, exceptGroup?: string) {
    const key = selectionKeys[kind];
    for (const chat of this.chats()) {
      if (chat.groupId === exceptGroup) continue;
      const usesConnection = kind === 'connections'
        && (roleplayConnectionId(chat.settings.connectionId) === id || this.contextPreset(chat.settings.contextPresetId)?.connectionId === id);
      if (chat.settings[key] === id || usesConnection) this.bumpRevision(chat.id);
    }
  }
  private layoutReview(chat: ReturnType<Store['chat']>, before: ContextState, cleanup: MemoryLayoutReview['cleanup']): MemoryLayoutReview {
    return { id: chat.id, title: chat.settings.title, branchName: chat.branchName, revision: chat.revision, before, cleanup };
  }
  memoryTurnMembership(chatId: string) {
    return this.db.select({ id: schema.turns.id, complete: schema.turns.complete })
      .from(schema.turns).where(eq(schema.turns.chatId, chatId)).orderBy(asc(schema.turns.position)).all();
  }
  private shapeLayoutReview(chatId: string, next: ContextPreset) {
    const before = this.contexts.savedState(chatId);
    const turns = before.summaries.length ? this.memoryTurnMembership(chatId) : [];
    return { before, cleanup: resizedMemoryLayout(before, turns, next) };
  }
  private shapeLayoutReviews(chats: ReturnType<Store['chats']>, next: ContextPreset) {
    return chats.map(chat => {
      this.ensureIdle(chat.id);
      this.contexts.ensureLayoutReviewClosed(chat.id);
      const { before, cleanup } = this.shapeLayoutReview(chat.id, next);
      return this.layoutReview(chat, before, cleanup);
    });
  }
  private describeMemoryImpact(branches: MemoryLayoutReview[], command: unknown) {
    if (!branches.length) return { branches, impact: null };
    const turnIds = this.sqlite.prepare('SELECT id FROM turns WHERE chat_id = ? ORDER BY position');
    const ordinals = new Map<string, Map<string, number>>();
    const impact = memoryCleanupImpact(branches, command, (chatId, turnId) => {
      let branch = ordinals.get(chatId);
      if (!branch) {
        const rows = turnIds.all(chatId) as { id: string }[];
        branch = new Map(rows.map(({ id }, index) => [id, index + 1]));
        ordinals.set(chatId, branch);
      }
      return branch.get(turnId) ?? null;
    });
    return { branches, impact };
  }
  private applyMemoryLayoutReviews(branches: MemoryLayoutReview[]) {
    for (const { id, before, cleanup } of branches) {
      if (cleanup.deletedIds.size || cleanup.after.archivedTurnIds.length !== before.archivedTurnIds.length || cleanup.after.selected.length !== before.selected.length) {
        this.contexts.applyLayoutCleanup(id, cleanup);
      }
    }
  }
  private presetMemoryReview(revision: number, previous: Saved<ContextPreset> | null, next: ContextPreset) {
    const branches = previous && changedMemoryShape(previous, next)
      ? this.shapeLayoutReviews(this.chats().filter(chat => chat.settings.contextPresetId === previous.id), next) : [];
    return this.describeMemoryImpact(branches, ['preset', revision, previous?.id, next.batchSize, next.promotionGroup]);
  }
  contextPresetMemoryImpact(revision: number, presetId: string, next: ContextPreset) {
    return this.sqlite.transaction(() => {
      this.checkLibrary(revision);
      return this.presetMemoryReview(revision, this.contextPreset(presetId), next).impact;
    })();
  }
  private selectionMemoryReview(chat: ReturnType<Store['chat']>, presetId: string | null | undefined) {
    if (presetId === chat.settings.contextPresetId) return { branches: [], impact: null };
    const previous = this.contextPreset(chat.settings.contextPresetId);
    const next = this.contextPreset(presetId);
    const branches = next && changedMemoryShape(previous, next)
      ? this.shapeLayoutReviews(this.chats().filter(branch => branch.groupId === chat.groupId), next) : [];
    return this.describeMemoryImpact(branches, ['selection', chat.groupId, previous?.id, previous?.revision, next?.id, next?.revision]);
  }
  contextSelectionMemoryImpact(revision: number, chatId: string, presetId: string | null) {
    return this.sqlite.transaction(() => {
      this.checkRevision(revision, chatId);
      return this.selectionMemoryReview(this.chat(chatId), presetId).impact;
    })();
  }
  private chatSummaries(): ChatSummary[] {
    return this.chats().map(chat => ({ id: chat.id, groupId: chat.groupId, branchName: chat.branchName, title: chat.settings.title, characterId: chat.settings.characterId ?? null, revision: chat.revision,
      createdAt: chat.createdAt, updatedAt: chat.updatedAt,
      lastMessageAt: this.db.select({ date: sql<string | null>`max(${schema.turns.messageAt})` }).from(schema.turns).where(eq(schema.turns.chatId, chat.id)).get()?.date ?? null,
      turnCount: (this.sqlite.prepare('SELECT count(*) AS n FROM turns WHERE chat_id = ?').get(chat.id) as { n: number }).n,
      running: this.guidance.running(chat.id) || this.generationRunning(chat.id) || this.contexts.running(chat.id),
    }));
  }
  libraryUpdate(knownRevision?: number): (LibrarySnapshot & Required<Pick<LibrarySnapshot, 'lorebookUses'>>) | UnchangedLibrary;
  libraryUpdate(knownRevision: number | undefined, includeLorebookUses: boolean): LibrarySnapshot | UnchangedLibrary;
  libraryUpdate(knownRevision: number | undefined, includeLorebookUses: boolean, view: LibraryView | undefined): LibrarySnapshot | WorkspaceLibrary | UnchangedLibrary;
  libraryUpdate(knownRevision?: number, includeLorebookUses = true, view?: LibraryView): LibrarySnapshot | WorkspaceLibrary | UnchangedLibrary {
    const revision = this.libraryRevision();
    if (knownRevision === revision) return { unchanged: true, revision, chats: this.chatSummaries() };
    return view ? workspaceLibrary(this, view, revision, this.chatSummaries()) : this.libraries(includeLorebookUses);
  }
  libraries(): LibrarySnapshot & Required<Pick<LibrarySnapshot, 'lorebookUses'>>;
  libraries(includeLorebookUses: boolean): LibrarySnapshot;
  libraries(includeLorebookUses = true): LibrarySnapshot {
    const rows = this.db.select().from(schema.library).all();
    const records = publicRecords(rows);
    return {
      builtinPresets: builtinStatuses(this.sqlite, rows), builtinPresetCatalog: builtinCatalogToken,
      characterPictures: this.pictures.list(),
      tags: this.tags.catalog(), characterTags: this.tags.links(),
      dates: Object.fromEntries([
        ...rows.map(row => [row.id, { createdAt: row.createdAt, updatedAt: row.updatedAt }]),
        ...this.db.select().from(schema.connections).all().map(row => [row.id, { createdAt: row.createdAt, updatedAt: row.updatedAt }]),
      ]),
      revision: this.libraryRevision(), ...records,
      ...(includeLorebookUses ? { lorebookUses: lorebookUses(this.db, records.lorebooks, records.characters) } : {}),
      connections: publicConnections(this.db),
      chats: this.chatSummaries(),
    };
  }
  applyBuiltinPresets(revision: number, catalog: string, selection?: { id: string; confirmModified: boolean } | { id: string; legacyReset: true }) {
    this.sqlite.transaction(() => {
      this.checkLibrary(revision);
      if (catalog !== builtinCatalogToken) throw new AppError(409, 'catalog_changed', message('builtin.catalog_changed'));
      const entries = selection ? standardPresets.filter(entry => entry.id === selection.id) : standardPresets;
      if (!entries.length) throw new AppError(404, 'item_not_found', message('errors.library_item_not_found'));
      let changed = false;
      for (const entry of entries) {
        const meta = builtinMetadata(this.sqlite, entry.id);
        const row = this.db.select().from(schema.library).where(eq(schema.library.id, entry.id)).get();
        const isUnowned = row && (!meta || row.kind !== entry.kind);
        const connection = this.db.select({ id: schema.connections.id }).from(schema.connections).where(eq(schema.connections.id, entry.id)).get();
        if (isUnowned || connection) {
          throw new AppError(409, 'builtin_collision', message('builtin.collision'));
        }
        const digest = row && presetDigest(row.data);
        if (selection && !row) throw new AppError(404, 'item_not_found', message('errors.library_item_not_found'));
        // Older reset endpoints predate catalog review and only identified the v1 RU payload.
        if (selection && 'legacyReset' in selection && entry.version !== 1) {
          throw new AppError(409, 'catalog_changed', message('builtin.catalog_changed'));
        }
        if (selection && 'confirmModified' in selection) {
          if (meta?.installed_version == null) throw new AppError(404, 'item_not_found', message('errors.library_item_not_found'));
          if (meta.installed_version >= entry.version) throw new AppError(409, 'catalog_changed', message('builtin.catalog_changed'));
          if (!selection.confirmModified && digest !== meta.baseline) throw new AppError(409, 'confirm_modified', message('builtin.confirm_modified'));
        }
        if (!row) {
          insertBuiltin(this.sqlite, entry);
          changed = true;
          continue;
        }
        if (digest !== presetDigest(entry.data)) {
          const affected = resolveLibraryDependencies(this.db, entry.kind, entry.id).chats.flatMap(chat => chat.branches);
          for (const branch of affected) this.contexts.ensureLayoutReviewClosed(branch.id);
          // Catalog replacement, like a backup overwrite, affects future requests.
          // Preserve every saved summary and the branch's committed coverage.
          this.updateLibraryRecord(entry.id, entry.data, row.revision + 1);
          for (const branch of affected) this.bumpRevision(branch.id);
        } else if (meta?.installed_version === entry.version && meta.baseline === digest) continue;
        markInstalled(this.sqlite, entry);
        changed = true;
      }
      if (changed) this.bumpLibrary();
    }).immediate();
  }
  importContextPreset(revision: number, preset: ContextPreset) {
    return this.sqlite.transaction(() => {
      const connectionId = preset.connectionId;
      const usedChatConnection = connectionId !== null
        && !this.db.select({ id: schema.connections.id }).from(schema.connections).where(eq(schema.connections.id, connectionId)).get();
      const id = this.saveLibrary(revision, 'contexts', usedChatConnection ? { ...preset, connectionId: null } : preset);
      return { id, usedChatConnection };
    })();
  }
  private updateLibraryRecord(id: string, data: typeof schema.library.$inferInsert['data'] | SQL, revision?: number) {
    this.db.update(schema.library).set({ data, revision, updatedAt: new Date().toISOString() })
      .where(eq(schema.library.id, id)).run();
  }
  // Both callers hold a write transaction covering the profile, credential and revisions.
  private saveConnection(id: string, old: typeof schema.connections.$inferSelect | undefined, settings: ConnectionRecord, apiKey?: string) {
    if ((settings.chatgptAccountId && apiKey) || (old && Boolean(old.settings.chatgptAccountId) !== Boolean(settings.chatgptAccountId))) {
      throw new AppError(422, 'invalid_connection', message('chatgpt.invalid_settings'));
    }
    const revision = (old?.revision ?? -1) + 1;
    if (old) {
      const endpointChanged = providerBaseUrl(old.settings.endpoint) !== providerBaseUrl(settings.endpoint);
      const previousKey = endpointChanged || apiKey !== undefined ? this.connectionApiKey(id) : '';
      if (endpointChanged && apiKey === undefined && previousKey) throw changedKeyEndpoint();
      if (endpointChanged || old.settings.chatgptAccountId !== settings.chatgptAccountId || old.settings.model !== settings.model || (apiKey !== undefined && apiKey !== previousKey)) {
        clearConnectionCache(this.sqlite, id, revision, randomUUID());
      }
    }
    this.db.insert(schema.connections).values({ id, settings, revision }).onConflictDoUpdate({
      target: schema.connections.id, set: { updatedAt: new Date().toISOString(), settings, revision },
    }).run();
    if (!settings.chatgptAccountId && apiKey !== undefined) this.db.insert(schema.credentials).values({ id, apiKey })
      .onConflictDoUpdate({ target: schema.credentials.id, set: { apiKey } }).run();
  }
  saveLibrary(expected: number, kind: LibraryKind, data: LibraryCharacter | LibraryPersona | PromptPreset | ContextPreset | ConnectionRecord | Lorebook, id?: string, apiKey?: string, tagIds?: string[], memoryImpactToken?: string) {
    if (kind === 'prompts') data = upgradePrompt(data);
    return this.sqlite.transaction(() => {
      this.checkLibrary(expected);
      const identity = id ?? randomUUID();
      if (kind === 'connections') {
        const old = this.db.select().from(schema.connections).where(eq(schema.connections.id, identity)).get();
        if (id && !old) throw new AppError(404, 'item_not_found', message("errors.connection_not_found"));
        const settings = connectionRecordSchema.strip().parse(data);
        this.saveConnection(identity, old, settings, apiKey);
      } else {
        const old = this.db.select().from(schema.library).where(and(eq(schema.library.id, identity), eq(schema.library.kind, kind))).get();
        if (id && !old) throw new AppError(404, 'item_not_found', message("errors.library_item_not_found"));
        if (kind === 'prompts' && old && !Object.hasOwn(data, 'impersonateInstruction')) {
          const previous = z.object({ impersonateInstruction: z.string().optional() }).parse(old.data);
          if (previous.impersonateInstruction !== undefined) data = { ...data, impersonateInstruction: previous.impersonateInstruction };
        }
        if (kind === 'contexts') {
          // HTTP commands validate strictly. Trusted callers can pass the saved
          // preset including its identity and revision, which live in columns.
          const next = contextPresetSchema.strip().parse(data);
          if (next.connectionId) this.connection(next.connectionId);
          const review = this.presetMemoryReview(expected, old ? this.contextPreset(identity) : null, next);
          assertMemoryImpact(review.impact, memoryImpactToken);
          this.applyMemoryLayoutReviews(review.branches);
          data = next;
        }
        if (kind === 'lorebooks') {
          const book = lorebookSchema.parse(data);
          const previous = old ? lorebookSchema.parse(old.data) : null;
          const edited = markLoreEdits(previous, book);
          const previousEntries = new Map(previous?.entries.map(entry => [entry.id, entry]));
          data = { ...edited, entries: edited.entries.map(entry => {
            const before = previousEntries.get(entry.id);
            const sameEpoch = { ...entry, activationRevision: before?.activationRevision ?? 0 };
            const changed = previous && before && !sameLoreSemantics(previous, before, edited, sameEpoch);
            return { ...sameEpoch, id: previous ? entry.id : randomUUID(), activationRevision: (before?.activationRevision ?? 0) + Number(Boolean(changed)) };
          }) };
          if (old) {
            const retained = previous ? unchangedLoreEntries(previous, data) : new Set<string>();
            const states = this.sqlite.prepare('SELECT chat_id, data FROM lore_states WHERE book_id = ?').all(identity) as { chat_id: string; data: string }[];
            for (const state of states) {
              const entries = JSON.parse(state.data) as LoreState['entries'];
              this.sqlite.prepare('UPDATE lore_states SET data = ? WHERE chat_id = ? AND book_id = ?').run(JSON.stringify(Object.fromEntries(Object.entries(entries).filter(([entryId]) => retained.has(entryId)))), state.chat_id, identity);
            }
          }
        }
        if (kind === 'characters') {
          const card = libraryCharacterSchema.parse(data), previous = old ? libraryCharacterSchema.parse(old.data) : null;
          const lorebookId = card.lorebookId === undefined ? previous?.lorebookId : card.lorebookId;
          this.selected(lorebookId, 'lorebooks');
          // Older clients and internal card-only writes preserve local metadata.
          const titleComment = card.titleComment ?? previous?.titleComment ?? '';
          const speechColor = card.speechColor === undefined ? previous?.speechColor : card.speechColor;
          const alternate_greetings = card.alternate_greetings ?? previous?.alternate_greetings;
          const instructions: Pick<Character, 'system_prompt' | 'post_history_instructions' | 'depth_prompt'> = {};
          for (const field of cardInstructionFields) {
            const value = card[field] ?? previous?.[field];
            if (value !== undefined) instructions[field] = value;
          }
          const depthPrompt = card.depth_prompt ?? previous?.depth_prompt;
          if (depthPrompt !== undefined) instructions.depth_prompt = depthPrompt;
          // A compact client can edit the visible fields without reading or
          // resubmitting the original import and its unsupported extensions.
          const source = previous?.source ?? card.source;
          const metadata = previous?.metadata ?? card.metadata;
          const updated: LibraryCharacter = { ...this.promptCharacter(card), ...(source && { source }), ...(metadata && { metadata }), ...instructions, ...(alternate_greetings !== undefined ? { alternate_greetings } : {}), ...(lorebookId !== undefined ? { lorebookId } : {}), ...(titleComment ? { titleComment } : {}), ...(speechColor ? { speechColor } : {}) };
          checkCharacterRecordSize(updated);
          data = updated;
          if (previous && previous.name !== card.name) for (const chat of this.chats()) if (chat.settings.characterId === identity) this.resetLoreEpoch(chat.id);
          if (old && previous && isDeepStrictEqual(this.comparableCharacter(previous), this.comparableCharacter(updated))) {
            const metadataChanged = !isDeepStrictEqual(old.data, data);
            if (metadataChanged) this.updateLibraryRecord(identity, data);
            const tagsChanged = tagIds !== undefined && this.tags.replaceInTransaction(identity, tagIds);
            if (metadataChanged || tagsChanged) {
              if (!metadataChanged) this.db.update(schema.library).set({ updatedAt: new Date().toISOString() }).where(eq(schema.library.id, identity)).run();
              this.bumpLibrary();
            }
            return identity;
          }
        }
        if (kind === 'personas') {
          const persona = libraryPersonaSchema.parse(data);
          const previous = old ? libraryPersonaSchema.parse(old.data) : null;
          const titleComment = persona.titleComment ?? previous?.titleComment ?? '';
          const speechColor = persona.speechColor === undefined ? previous?.speechColor : persona.speechColor;
          const updated: LibraryPersona = { ...this.promptPersona(persona), ...(titleComment ? { titleComment } : {}), ...(speechColor ? { speechColor } : {}) };
          data = updated;
          if (previous && previous.name !== updated.name) for (const chat of this.chats()) if (chat.settings.personaId === identity) this.resetLoreEpoch(chat.id);
          if (old && previous && isDeepStrictEqual(this.promptPersona(previous), this.promptPersona(updated))) {
            if (!isDeepStrictEqual(old.data, updated)) {
              this.updateLibraryRecord(identity, updated);
              this.bumpLibrary();
            }
            return identity;
          }
        }
        const saved = data as LibraryCharacter | LibraryPersona | PromptPreset | ContextPreset | Lorebook;
        if (old) this.updateLibraryRecord(identity, saved, old.revision + 1);
        else this.db.insert(schema.library).values({ id: identity, kind, revision: 0, data: saved }).run();
      }
      if (kind === 'characters' && tagIds !== undefined) this.tags.replaceInTransaction(identity, tagIds);
      this.bumpLibrary(); this.bumpAffected(kind, identity); return identity;
    })();
  }
  private characterSaveFingerprint(input: CharacterSaveCommand, id?: string) {
    const picture = input.picture?.mode === 'replace' ? { mode: 'replace', digest: createHash('sha256').update(Buffer.from(input.picture.base64, 'base64')).digest('hex'), crop: input.picture.crop } : input.picture;
    return { kind: 'character-save-v1', id: id ?? null, data: input.data, tagIds: input.tagIds, picture, expectedPicture: input.expectedPicture };
  }
  replayCharacterSave(input: CharacterSaveCommand, id?: string) {
    if (!input.requestId) {
      if (input.picture) throw new AppError(400, 'missing_command', message("errors.picture_saves_require_a_command_identity"));
      return { found: false as const };
    }
    return this.recordedLibraryCommand(input.requestId, this.libraryCommandFingerprint(this.characterSaveFingerprint(input, id)), value => z.object({ id: z.string() }).parse(value));
  }
  checkCharacterSave(input: CharacterSaveCommand, id?: string) {
    this.checkLibrary(input.revision);
    if (id) this.selected<Character>(id, 'characters');
    if (input.picture) {
      if (input.expectedPicture === undefined) throw new AppError(400, 'missing_picture_precondition', message("errors.picture_saves_require_the_reviewed_picture_identity"));
      this.pictures.check(id, input.expectedPicture);
    }
  }
  saveCharacter(input: CharacterSaveCommand, id?: string, prepared?: PreparedPicture) {
    const replay = this.replayCharacterSave(input, id);
    if (replay.found) return replay.result;
    if (input.picture && input.picture.mode !== 'remove') {
      if (!prepared || !isDeepStrictEqual(prepared.crop, input.picture.crop) || (input.picture.mode === 'replace' && prepared.digest !== createHash('sha256').update(Buffer.from(input.picture.base64, 'base64')).digest('hex'))) throw new Error('Prepared picture does not match the save command.');
    }
    const execute = () => {
      this.checkCharacterSave(input, id);
      const identity = this.saveLibrary(input.revision, 'characters', input.data, id, undefined, input.tagIds);
      const pictureChanged = this.pictures.apply(identity, input.picture, prepared);
      if (id && pictureChanged) this.db.update(schema.library).set({ updatedAt: new Date().toISOString() }).where(eq(schema.library.id, identity)).run();
      return { id: identity };
    };
    return input.requestId ? this.loreCommand(input.revision, input.requestId, this.characterSaveFingerprint(input, id), value => z.object({ id: z.string() }).parse(value), execute) : this.sqlite.transaction(execute)();
  }
  importLibrary(expected: number, kind: 'characters' | 'personas', items: (Character | Persona)[]) {
    return this.sqlite.transaction(() => {
      this.checkLibrary(expected);
      return items.map(data => this.saveLibrary(this.libraryRevision(), kind, data));
    })();
  }
  private recordedLibraryCommand<T>(requestId: string, fingerprint: string, parse: (value: unknown) => T, legacyFingerprint?: string | string[], conflict = message('errors.this_import_identity_was_already_used_for_a')): { found: false } | { found: true; result: T } {
    const existing = this.sqlite.prepare('SELECT command, result FROM lore_commands WHERE request_id = ?').get(requestId) as { command: string; result: string } | undefined;
    if (!existing) return { found: false };
    if (existing.command !== fingerprint && !(Array.isArray(legacyFingerprint) ? legacyFingerprint : [legacyFingerprint]).includes(existing.command)) throw new AppError(409, 'request_id_conflict', conflict);
    return { found: true, result: parse(JSON.parse(existing.result)) };
  }
  private libraryCommandFingerprint(command: unknown) {
    return createHash('sha256').update(JSON.stringify(command)).digest('hex');
  }
  private loreCommand<T>(expected: number, requestId: string, command: unknown, parse: (value: unknown) => T, execute: () => T, legacyCommand?: unknown): T {
    const fingerprint = this.libraryCommandFingerprint(command);
    const legacyFingerprint = legacyCommand === undefined ? undefined : this.libraryCommandFingerprint(legacyCommand);
    return this.sqlite.transaction(() => {
      const existing = this.recordedLibraryCommand(requestId, fingerprint, parse, legacyFingerprint);
      if (existing.found) return existing.result;
      this.checkLibrary(expected);
      const result = execute();
      this.sqlite.prepare('INSERT INTO lore_commands (request_id, command, result) VALUES (?, ?, ?)').run(requestId, fingerprint, JSON.stringify(result));
      return result;
    })();
  }
  importBook(expected: number, requestId: string, value: unknown) {
    const preview = parseImport('lorebook', () => importLorebook(value, randomUUID));
    const resultSchema = z.object({ id: z.string(), diagnostics: z.array(loreDiagnosticSchema) });
    return this.loreCommand(expected, requestId, { kind: 'lorebook', value }, value => resultSchema.parse(value), () => {
      const id = this.saveLibrary(this.libraryRevision(), 'lorebooks', preview.book);
      return { id, diagnostics: this.savedLoreDiagnostics(preview, id) };
    });
  }
  private savedLoreDiagnostics(preview: LoreImportPreview, bookId: string) {
    const saved = this.selected<Lorebook>(bookId, 'lorebooks');
    const identities = new Map(preview.book.entries.map((entry, index) => [entry.id, saved?.entries[index]?.id]));
    return preview.diagnostics.map(diagnostic => diagnostic.entryId ? { ...diagnostic, entryId: identities.get(diagnostic.entryId) ?? diagnostic.entryId } : diagnostic);
  }
  private analyzeCard(value: unknown) {
    assertCharacterSourceDepth(value);
    const { card, embedded, notices } = parseImport('card', () => analyzeCharacter(value));
    checkCharacterRecordSize(card);
    const raw = card.source ?? {};
    const book = embedded == null ? null : parseImport('lorebook', () => importCharacterLorebook(embedded, card.name, randomUUID, raw.spec === 'chara_card_v3' ? 'v3' : 'v2'));
    return { card, book, tags: readEmbeddedTags(raw), notices };
  }
  previewCard(value: unknown, fileNotices: LoreDiagnostic[] = []): CharacterImportReview {
    const { card, book, tags, notices } = this.analyzeCard(value);
    return { revision: this.libraryRevision(), name: card.name, description: card.description,
      book: book ? loreImportSummary(book) : null,
      diagnostics: [...fileNotices, ...notices, ...(book?.diagnostics ?? [])], tags: this.tags.review(tags) };
  }
  replayCard(requestId: string, value: unknown, policy: TagPolicy, artwork?: PictureImportIntent) {
    // Most commands are new. Avoid serializing large source metadata for legacy
    // fingerprint variants unless there is a receipt to compare against.
    if (!this.sqlite.prepare('SELECT 1 FROM lore_commands WHERE request_id = ?').get(requestId)) return { found: false } as const;
    const command = artwork ? { kind: 'character-picture-v1', value, tagPolicy: policy, artwork } : { kind: 'character', value, tagPolicy: policy };
    const legacy = [{ kind: 'character', value, tagPolicy: policy }, ...(policy === 'none' ? [{ kind: 'character', value }] : [])];
    return this.recordedLibraryCommand(requestId, this.libraryCommandFingerprint(command), value => characterImportResultSchema.parse(value), legacy.map(value => this.libraryCommandFingerprint(value)));
  }
  importCard(expected: number, requestId: string, value: unknown, policyInput: TagPolicy = 'none', artwork?: PictureImportIntent, prepared?: PreparedPicture, fileNotices: LoreDiagnostic[] = []) {
    const policy = tagPolicySchema.parse(policyInput);
    // Replay precedes analysis and revision checks, so historical success remains
    // available after deletion, catalog growth or stricter parser limits.
    const command = artwork ? { kind: 'character-picture-v1', value, tagPolicy: policy, artwork } : { kind: 'character', value, tagPolicy: policy };
    const parseResult = (value: unknown) => characterImportResultSchema.parse(value);
    const recorded = this.replayCard(requestId, value, policy, artwork);
    if (recorded.found) return recorded.result;
    // Card/book analysis is read-only and stays outside the write transaction.
    const { card, book: preview, tags, notices } = this.analyzeCard(value);
    return this.loreCommand(expected, requestId, command, parseResult, () => {
      const bookId = preview ? this.saveLibrary(this.libraryRevision(), 'lorebooks', preview.book) : null;
      const resolved = this.tags.resolveInTransaction(tags, policy);
      const id = this.saveLibrary(this.libraryRevision(), 'characters', { ...card, lorebookId: bookId }, undefined, undefined, resolved.ids);
      if (artwork?.mode === 'retain' && artwork.digest) {
        if (!prepared || prepared.digest !== artwork.digest) throw new Error('Imported artwork must be prepared before commit.');
        this.pictures.apply(id, { mode: 'replace', crop: prepared.crop }, prepared);
      }
      return { ...(artwork ? { picture: { saved: artwork.mode === 'retain' && Boolean(artwork.digest) } } : {}), ids: [id], books: preview && bookId ? [{ id: bookId, name: preview.book.name, entries: preview.book.entries.length }] : [],
        diagnostics: [...fileNotices, ...notices, ...(preview && bookId ? this.savedLoreDiagnostics(preview, bookId) : [])], tags: resolved.report };
    });
  }
  duplicateConnection(expected: number, connectionId: string) {
    return this.sqlite.transaction(() => {
      this.checkLibrary(expected);
      const original = this.db.select().from(schema.connections).where(eq(schema.connections.id, connectionId)).get();
      if (!original) throw new AppError(404, 'connection_not_found', message("errors.connection_not_found"));
      const apiKey = this.connectionApiKey(connectionId);
      return this.saveLibrary(expected, 'connections', {
        ...original.settings, name: `${original.settings.name.slice(0, 90)} copy`,
      }, undefined, apiKey);
    })();
  }
  duplicateCharacter(expected: number, characterId: string) {
    return this.sqlite.transaction(() => {
      this.checkLibrary(expected);
      const original = this.db.select().from(schema.library).where(and(eq(schema.library.id, characterId), eq(schema.library.kind, 'characters'))).get();
      if (!original) throw new AppError(404, 'character_not_found', message("errors.character_not_found"));
      const data = libraryCharacterSchema.parse(original.data);
      const id = this.saveLibrary(expected, 'characters', { ...data, name: `${data.name.slice(0, 90)} copy` }, undefined, undefined, this.tags.assigned(characterId));
      this.pictures.duplicate(characterId, id);
      return id;
    })();
  }
  private planExtraction(characterId: string) {
    const row = this.db.select().from(schema.library).where(and(eq(schema.library.id, characterId), eq(schema.library.kind, 'characters'))).get();
    if (!row) throw new AppError(404, 'item_not_found', message('errors.character_not_found'));
    const card = libraryCharacterSchema.parse(row.data);
    if (card.lorebookId) {
      const linked = this.selected<Lorebook>(card.lorebookId, 'lorebooks');
      return { linkedBookId: card.lorebookId, diagnostics: linked ? loreCompatibility(linked) : [] };
    }
    const raw = card.source ?? {};
    const notices: LoreDiagnostic[] = [];
    const book = readEmbeddedBook(raw, notices);
    if (book == null) throw new AppError(422, 'no_embedded_book', message('errors.this_character_has_no_preserved_embedded_lorebook'));
    const preview = parseImport('lorebook', () => importCharacterLorebook(book, card.name, randomUUID, raw.spec === 'chara_card_v3' ? 'v3' : 'v2'));
    return { linkedBookId: null, card, preview: { ...preview, diagnostics: [...notices, ...preview.diagnostics] } };
  }
  previewExtraction(characterId: string): ExtractionReview {
    const plan = this.planExtraction(characterId);
    const revision = this.libraryRevision();
    if (plan.linkedBookId !== null) return { revision, linkedBookId: plan.linkedBookId, book: null, diagnostics: plan.diagnostics };
    return { revision, linkedBookId: null, book: loreImportSummary(plan.preview), diagnostics: plan.preview.diagnostics };
  }
  extractBook(expected: number, requestId: string, characterId: string) {
    const resultSchema = z.object({ bookId: z.string(), diagnostics: z.array(loreDiagnosticSchema) });
    return this.loreCommand(expected, requestId, { kind: 'extract', characterId }, value => resultSchema.parse(value), () => {
      const plan = this.planExtraction(characterId);
      if (plan.linkedBookId !== null) return { bookId: plan.linkedBookId, diagnostics: plan.diagnostics };
      const { card, preview } = plan;
      const bookId = this.saveLibrary(this.libraryRevision(), 'lorebooks', preview.book);
      this.saveLibrary(this.libraryRevision(), 'characters', { ...card, lorebookId: bookId }, characterId);
      return { bookId, diagnostics: this.savedLoreDiagnostics(preview, bookId) };
    });
  }
  loreState(chatId: string, bookId?: string | null): LoreState {
    const epoch = (this.sqlite.prepare('SELECT epoch FROM lore_epochs WHERE chat_id = ?').get(chatId) as { epoch: number } | undefined)?.epoch ?? 0;
    const row = bookId ? this.sqlite.prepare('SELECT epoch, data FROM lore_states WHERE chat_id = ? AND book_id = ?').get(chatId, bookId) as { epoch: number; data: string } | undefined : undefined;
    const entries = row?.epoch === epoch ? z.record(z.string(), z.object({ fingerprint: z.string(), matches: z.number().int().nonnegative() })).parse(JSON.parse(row.data)) : {};
    return { epoch, entries };
  }
  private resetLoreEpoch(chatId: string) {
    this.sqlite.prepare('INSERT INTO lore_epochs (chat_id, epoch) VALUES (?, 1) ON CONFLICT(chat_id) DO UPDATE SET epoch = epoch + 1').run(chatId);
    this.sqlite.prepare('DELETE FROM lore_states WHERE chat_id = ?').run(chatId);
  }
  private assertLoreCurrent(chatId: string, resolution: LoreResolution) {
    const settings = this.chat(chatId).settings;
    const book = this.selected<Lorebook>(settings.lorebookId, 'lorebooks');
    if (!book || book.id !== resolution.book.id || book.revision !== resolution.book.revision || this.loreState(chatId, book.id).epoch !== resolution.epoch) throw new AppError(409, 'stale_lore', message("errors.the_lorebook_selection_or_activation_state_changed_retry"));
  }
  saveLoreOperation(chatId: string, operationId: string, resolution: LoreResolution | null) {
    if (!resolution) return;
    this.sqlite.transaction(() => {
      this.assertLoreCurrent(chatId, resolution);
      this.sqlite.prepare('INSERT INTO lore_operations (operation_id, chat_id, resolution) VALUES (?, ?, ?) ON CONFLICT(operation_id) DO NOTHING').run(operationId, chatId, JSON.stringify(resolution));
    })();
  }
  loreOperation(operationId: string): LoreResolution | null {
    const row = this.sqlite.prepare('SELECT resolution FROM lore_operations WHERE operation_id = ?').get(operationId) as { resolution: string } | undefined;
    // This table contains only resolver results captured by saveLoreOperation.
    return row ? JSON.parse(row.resolution) as LoreResolution : null;
  }
  replaceLoreOperation(chatId: string, operationId: string, resolution: LoreResolution | null) {
    if (resolution) this.assertLoreCurrent(chatId, resolution);
    this.sqlite.prepare('DELETE FROM lore_operations WHERE operation_id = ? AND chat_id = ?').run(operationId, chatId);
    this.saveLoreOperation(chatId, operationId, resolution);
  }
  private commitLoreState(chatId: string, resolution: LoreResolution) {
    this.assertLoreCurrent(chatId, resolution);
    const state = this.loreState(chatId, resolution.book.id);
    if (JSON.stringify(state.entries) !== JSON.stringify(resolution.stateBefore)) throw new AppError(409, 'stale_lore_state', message("errors.lore_activation_state_changed_before_the_response_completed"));
    this.sqlite.prepare('INSERT INTO lore_states (chat_id, book_id, epoch, data) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id, book_id) DO UPDATE SET epoch = excluded.epoch, data = excluded.data').run(chatId, resolution.book.id, resolution.epoch, JSON.stringify({ ...state.entries, ...resolution.stateDelta }));
  }
  private checkDeletableLibraryItem(kind: LibraryKind, id: string) {
    const target = libraryItemLabels(this.db, kind, id)[0];
    if (!target) throw new AppError(404, 'item_not_found', message(kind === 'connections' ? 'errors.connection_not_found' : 'errors.library_item_not_found'));
    return target;
  }
  private removeLibraryItem(kind: LibraryKind, id: string) {
    if (kind === 'connections') this.db.delete(schema.credentials).where(eq(schema.credentials.id, id)).run();
    const deleted = kind === 'connections'
      ? this.db.delete(schema.connections).where(eq(schema.connections.id, id)).run()
      : this.db.delete(schema.library).where(and(eq(schema.library.id, id), eq(schema.library.kind, kind))).run();
    if (kind === 'prompts' || kind === 'contexts') {
      this.sqlite.prepare('UPDATE builtin_presets SET installed_version = NULL, baseline = NULL WHERE id = ?').run(id);
    }
    if (deleted.changes !== 1) throw new Error('Library deletion did not remove its target.');
  }
  private finishLibraryDeletion() {
    this.pictures.cleanup();
    this.bumpLibrary();
  }
  deleteLibrary(expected: number, kind: LibraryKind, id: string, defaults?: () => ChatDefaultsStatus['settings']) {
    this.sqlite.transaction(() => {
      this.checkLibrary(expected);
      this.checkDeletableLibraryItem(kind, id);
      const dependencies = resolveLibraryDependencies(this.db, kind, id);
      if (kind === 'contexts' || kind === 'prompts') {
        if (defaults?.()[kind] === id) throw new AppError(409, 'item_in_use', message('library_delete.preset_default'));
        if (dependencies.chats.length) throw new AppError(409, 'item_in_use', message('library_delete.preset_in_use'));
      }
      if (kind === 'lorebooks' && hasLibraryDependencies(dependencies)) {
        const uses = [...dependencies.characters.map(card => `character “${card.name}”`),
          ...dependencies.chats.map(chat => `chat “${chat.name}”`)];
        throw new AppError(409, 'item_in_use', message('errors.this_lorebook_is_used_by_choose_none_or', { value: uses.join(', ') }));
      }
      if (hasLibraryDependencies(dependencies)) {
        throw new AppError(409, 'item_in_use', message(dependencies.contexts.length && !dependencies.chats.some(chat => chat.direct)
          ? 'errors.a_context_preset_uses_this_summarization_connection_change' : 'errors.select_a_different_item_in_the_chats_using'));
      }
      this.removeLibraryItem(kind, id);
      this.finishLibraryDeletion();
    })();
  }
  newChatDefaults(settings: ChatDefaultsStatus['settings'], interfaceLocale?: string) {
    return resolveChatDefaults(settings, this.chatDefaultItems(), interfaceLocale);
  }
  private chatDefaultItems() {
    const installed = this.sqlite.prepare('SELECT id FROM builtin_presets WHERE installed_version IS NOT NULL').pluck().all();
    return {
      builtinPresets: Object.fromEntries(z.array(z.string()).parse(installed).map(id => [id, true])),
      connections: libraryItemLabels(this.db, 'connections'),
      prompts: libraryItemLabels(this.db, 'prompts'),
      contexts: libraryItemLabels(this.db, 'contexts'),
    };
  }
  private deletionBookmark(kind: LibraryKind, id: string, defaults: () => ChatDefaultsStatus['settings'], interfaceLocale?: string) {
    if (kind !== 'connections' && kind !== 'prompts' && kind !== 'contexts') return null;
    const settings = defaults();
    if (settings[kind] !== id) return null;
    const items = this.chatDefaultItems();
    items[kind] = items[kind].filter(item => item.id !== id);
    const { connectionId, promptId, contextPresetId } = resolveChatDefaults(settings, items, interfaceLocale);
    const fallbackId = kind === 'connections' ? connectionId : kind === 'prompts' ? promptId : contextPresetId;
    const fallback = items[kind].find(item => item.id === fallbackId);
    return { fallback: fallback ? { id: fallback.id, name: fallback.name } : null };
  }
  private characterDeletionLorebook(characterId: string) {
    const row = this.db.select({
      lorebookId: sql<string | null>`json_extract(${schema.library.data}, '$.lorebookId')`,
    }).from(schema.library).where(eq(schema.library.id, characterId)).get();
    if (!row?.lorebookId) return undefined;
    const book = libraryItemLabels(this.db, 'lorebooks', row.lorebookId)[0];
    if (!book) return undefined;
    const uses = resolveLibraryDependencies(this.db, 'lorebooks', book.id);
    const inUse = uses.chats.length > 0 || uses.characters.some(character => character.id !== characterId);
    return { book, inUse };
  }
  private resolveLibraryDeletion(kind: LibraryKind, id: string, choice: LibraryDeletionChoice, settings: () => ChatDefaultsStatus['settings'], includeReplacements: boolean, coordinatingWork: boolean, interfaceLocale?: string) {
    const target = this.checkDeletableLibraryItem(kind, id);
    const dependencies = resolveLibraryDependencies(this.db, kind, id);
    const labels = dependencies.chats.flatMap(chat => chat.branches.map(({ id, branchName }) => ({
      id, branchName, name: chat.name,
    })));
    const blockers: LibraryDeletionReview['blockers'] = [];
    const actionBlockers: LibraryDeletionReview['action']['blockers'] = [];
    const linkedLorebook = kind === 'characters' ? this.characterDeletionLorebook(id) : undefined;
    if (choice.deleteLorebookId && (choice.deleteLorebookId !== linkedLorebook?.book.id || linkedLorebook.inUse)) {
      actionBlockers.push({ reason: 'lorebook_unavailable', branches: [] });
    }
    if (coordinatingWork || this.guidance.running() || this.generationRunning() || this.contexts.running()) {
      blockers.push({ reason: 'busy', branches: labels.filter(branch => this.guidance.running(branch.id) || this.generationRunning(branch.id) || this.contexts.running(branch.id)) });
    }
    const repairs = labels.filter(branch => this.contexts.hasOpenLayoutReview(branch.id));
    if (repairs.length) blockers.push({ reason: 'repair', branches: repairs });

    const builtin = builtinMetadata(this.sqlite, id);
    const preset = kind === 'prompts' || kind === 'contexts';
    const bookmark = this.deletionBookmark(kind, id, settings, interfaceLocale);
    const needsChoice = hasLibraryDependencies(dependencies) || Boolean(preset && bookmark);
    const replacementId = choice.mode === 'replace' ? choice.replacementId : null;
    const replacement = replacementId && replacementId !== id ? libraryItemLabels(this.db, kind, replacementId)[0] : undefined;
    if (choice.mode === 'replace' ? !replacement || !needsChoice : preset && needsChoice) {
      actionBlockers.push({ reason: 'replacement', branches: [] });
    }
    const memory = kind === 'contexts' ? labels.map(branch => ({ ...branch, ...this.contexts.selectionCheckpoint(branch.id) })) : [];
    const previous = kind === 'contexts' ? this.contextPreset(id) : null;
    const next = kind === 'contexts' && replacement ? this.contextPreset(replacement.id) : null;
    const layout = next && changedMemoryShape(previous, next) ? memory.map(branch => {
      const { before, cleanup } = this.shapeLayoutReview(branch.id, next);
      const altersCoverage = !isDeepStrictEqual(before.selected, cleanup.after.selected)
        || !isDeepStrictEqual(before.archivedTurnIds, cleanup.after.archivedTurnIds);
      return { id: branch.id, deletedIds: [...cleanup.deletedIds].sort(), altersCoverage };
    }) : [];
    if (kind === 'contexts' && choice.mode === 'clear') {
      const excluded = new Set(memory.filter(branch => branch.archivedCount > 0).map(branch => branch.id));
      if (excluded.size) actionBlockers.push({ reason: 'excluded', branches: labels.filter(branch => excluded.has(branch.id)) });
    }
    const layoutChanges = new Set(layout.filter(branch => branch.deletedIds.length || branch.altersCoverage).map(branch => branch.id));
    if (layoutChanges.size) actionBlockers.push({ reason: 'layout', branches: labels.filter(branch => layoutChanges.has(branch.id)) });

    const version = this.libraryCommandFingerprint([
      'library-deletion-v1', datasetEpoch(this.sqlite), kind, target, dependencies, memory, bookmark,
      ...(linkedLorebook ? [linkedLorebook] : []),
      ...(builtin ? [builtinCatalogToken, this.libraryRevision()] : []),
    ]);
    const token = this.libraryCommandFingerprint([version, choice, replacement, layout, actionBlockers]);
    const named = ({ id, name }: { id: string; name: string }) => ({ id, name });
    const review: LibraryDeletionReview = {
      target: named(target), version, bookmark, blockers,
      ...(linkedLorebook && { linkedLorebook: { ...named(linkedLorebook.book), inUse: linkedLorebook.inUse } }),
      dependencies: {
        chats: dependencies.chats.map(({ id, name, direct, branches, memoryPreset }) => ({ id, name, direct, ...(preset && { branches: branches.map(branch => ({ id: branch.id, branchName: branch.branchName, name })) }), memoryPreset: memoryPreset && named(memoryPreset) })),
        characters: dependencies.characters.map(named), contexts: dependencies.contexts.map(named),
      },
      replacements: includeReplacements && needsChoice
        ? libraryItemLabels(this.db, kind).filter(item => item.id !== id).map(named) : [],
      action: { choice, token, blockers: actionBlockers },
    };
    return { review, dependencies, replacementId };
  }
  reviewLibraryDeletion(kind: LibraryKind, id: string, choice: LibraryDeletionChoice, settings: () => ChatDefaultsStatus['settings'], coordinatingWork = false, interfaceLocale?: string) {
    return this.sqlite.transaction(() => this.resolveLibraryDeletion(kind, id, choice, settings, true, coordinatingWork, interfaceLocale).review)();
  }
  commitLibraryDeletion(id: string, command: LibraryDeletionCommand, settings: () => ChatDefaultsStatus['settings'], hasCoordinatingWork: () => boolean = () => false, stageBookmark?: (kind: 'contexts' | 'prompts', replacement: string, fingerprint: string) => void) {
    const transaction = { phase: 'receipt' as 'receipt' | 'mutation' | 'commit' };
    try {
      return this.sqlite.transaction(() => {
        const { kind, requestId, token, choice } = command;
        const fingerprint = this.libraryCommandFingerprint(['library-deletion-v1', datasetEpoch(this.sqlite), kind, id, token, choice]);
        const recorded = this.recordedLibraryCommand(requestId, fingerprint, libraryDeletionResultSchema.parse, undefined,
          message('errors.that_request_identity_was_already_used_for_a'));
        if (recorded.found) return { result: recorded.result, affectedBranches: [] };
        transaction.phase = 'mutation';
        const { review, dependencies, replacementId } = this.resolveLibraryDeletion(kind, id, choice, settings, false, hasCoordinatingWork(), command.interfaceLocale);
        if (review.action.token !== token) throw new AppError(409, 'library_deletion_stale', message('library_delete.stale'));
        const blocker = [...review.blockers, ...review.action.blockers][0];
        if (blocker) throw new AppError(409, 'library_deletion_blocked', message(`library_delete.${blocker.reason}`));
        const move = presetBookmarkChange(kind, review);
        if (move) {
          if (!stageBookmark) throw new Error('Missing bookmark transaction participant');
          stageBookmark(move.kind, move.to, fingerprint);
        }
        this.applyLibraryDeletionSelections(kind, dependencies, replacementId);
        if (hasLibraryDependencies(resolveLibraryDependencies(this.db, kind, id))) {
          throw new AppError(409, 'library_deletion_stale', message('library_delete.stale'));
        }
        this.removeLibraryItem(kind, id);
        if (choice.deleteLorebookId) {
          if (hasLibraryDependencies(resolveLibraryDependencies(this.db, 'lorebooks', choice.deleteLorebookId))) {
            throw new AppError(409, 'library_deletion_stale', message('library_delete.stale'));
          }
          this.removeLibraryItem('lorebooks', choice.deleteLorebookId);
        }
        this.finishLibraryDeletion();
        const result = { ok: true } as const;
        this.sqlite.prepare('INSERT INTO lore_commands (request_id, command, result) VALUES (?, ?, ?)').run(requestId, fingerprint, JSON.stringify(result));
        transaction.phase = 'commit';
        return { result, affectedBranches: dependencies.chats.flatMap(chat => chat.branches.map(branch => branch.id)) };
      }).immediate();
    } catch (error) {
      // A failed receipt lookup or an error from COMMIT cannot establish that
      // this command never committed. Preserve the client's exact retry.
      if (transaction.phase !== 'mutation' || error instanceof AppError && error.status < 500) throw error;
      const failure = new AppError(500, 'library_deletion_rolled_back', message('library_delete.rollback'));
      failure.cause = error;
      throw failure;
    }
  }
  private applyLibraryDeletionSelections(kind: LibraryKind, dependencies: ReturnType<typeof resolveLibraryDependencies>, replacementId: string | null) {
    for (const { id, direct, branches } of dependencies.chats) {
      if (!direct) {
        this.touchSharedChat(id);
        continue;
      }
      const group = this.db.select().from(schema.chatGroups).where(eq(schema.chatGroups.id, id)).get();
      if (!group) throw new AppError(409, 'library_deletion_stale', message('library_delete.stale'));
      const settings = { ...group.settings, [selectionKeys[kind]]: replacementId };
      this.writeSharedChatSelections(id, group.settings, settings, branches.map(branch => branch.id));
    }
    for (const { id, revision } of dependencies.contexts) {
      this.updateLibraryRecord(id, sql`json_set(${schema.library.data}, '$.connectionId', ${replacementId})`, revision + 1);
    }
    for (const { id } of dependencies.characters) {
      // The default is local metadata. Existing chat selections and Character
      // content revisions stay authoritative.
      this.updateLibraryRecord(id, sql`json_set(${schema.library.data}, '$.lorebookId', ${replacementId})`);
    }
  }
  private validateSelections(settings: ReturnType<typeof editSelectionsSchema.parse>) {
    if (settings.connectionId && !this.db.select().from(schema.connections).where(eq(schema.connections.id, settings.connectionId)).get()) throw new AppError(422, 'missing_connection', message("errors.selected_connection_not_found"));
    this.selected(settings.promptId, 'prompts'); this.selected(settings.characterId, 'characters'); this.selected(settings.personaId, 'personas');
    this.contextPreset(settings.contextPresetId);
    this.selected(settings.lorebookId, 'lorebooks');
  }
  private insertNewChat(input: ReturnType<typeof selectionsSchema.parse>) {
    this.validateSelections(input);
    const card = this.selected<Character>(input.characterId, 'characters');
    const lorebookId = input.lorebookId === undefined ? card?.lorebookId ?? null : input.lorebookId;
    this.selected(lorebookId, 'lorebooks');
    const id = randomUUID();
    this.insertChat(id, { ...initialSettings, ...input, lorebookId });
    return { id, card };
  }
  createChat(input: ReturnType<typeof selectionsSchema.parse>) {
    return this.sqlite.transaction(() => {
      const { id, card } = this.insertNewChat(input);
      const persona = this.selected<Persona>(input.personaId, 'personas');
      const alternateGreetings = readCharacterAlternateGreetings(card ?? {});
      if (!alternateGreetings.success) throw new AppError(422, 'invalid_alternate_greetings', message("errors.this_character_has_invalid_preserved_alternate_greetings_open"));
      const greetings = card ? [card.first_mes, ...alternateGreetings.data]
        .map(text => trimBoundaryNewlines(replaceNameMacros(text, persona?.name ?? 'You', card.name)))
        .filter(text => text.trim().length > 0) : [];
      const [greeting, ...alternatives] = greetings;
      if (greeting !== undefined) this.insertTurn(id, 1, { user: '', assistant: greeting, complete: true }, alternatives);
      this.bumpLibrary(); return id;
    })();
  }
  updateChat(expected: number, chatId: string, input: ReturnType<typeof editSelectionsSchema.parse>, memoryImpactToken?: string) {
    this.sqlite.transaction(() => {
      this.checkRevision(expected, chatId); this.ensureIdle(chatId); this.validateSelections(input);
      const previous = this.chat(chatId).settings;
      const promptId = input.promptId ?? previous.promptId;
      // Preserve inline content still supplying an effective source. Unlinking a
      // library participant must not bring back their obsolete inline description.
      const settings = { ...previous, ...input, promptId,
        cacheInputLimit: input.memoryMode === undefined ? input.cacheInputLimit ?? previous.cacheInputLimit : input.cacheInputLimit,
        connectionId: input.connectionId === undefined ? previous.connectionId : input.connectionId,
        instructions: promptId ? '' : previous.instructions,
        character: !input.characterId && !previous.characterId ? previous.character : '',
        persona: !input.personaId && !previous.personaId ? previous.persona : '',
      };
      this.saveSharedSettings(chatId, settings, memoryImpactToken);
      // Lorebook usage labels and links are cached with the library revision.
      if (settings.title !== previous.title || settings.lorebookId !== previous.lorebookId) this.bumpLibrary();
    })();
  }
  authorNote(chatId: string): AuthorNoteStatus {
    const chat = this.chat(chatId);
    const guidance = this.guidance.text(chatId);
    return { revision: chat.revision, settings: { ...(chat.settings.authorNote ?? defaultAuthorNote), ...(guidance && { guidance }) } };
  }
  saveAuthorNote(chatId: string, input: AuthorNoteStatus, session?: string): AuthorNoteStatus {
    const { guidance, automaticGuidanceEnabled, ...handwritten } = authorNoteSchema.parse(input.settings);
    return this.sqlite.transaction(() => {
      this.checkRevision(input.revision, chatId);
      this.ensureIdle(chatId);
      const chat = this.chat(chatId);
      const previous = chat.settings.authorNote ?? defaultAuthorNote;
      const note = { ...handwritten, ...retainGuidanceSetting(automaticGuidanceEnabled, previous.automaticGuidanceEnabled) };
      const changedGuide = guidance !== undefined && guidance !== this.guidance.text(chatId);
      if (changedGuide) this.guidance.manual(chatId, guidance, session ?? randomUUID());
      if (!changedGuide && isDeepStrictEqual(previous, note)) return this.authorNote(chatId);
      this.db.update(schema.chats).set({ settings: { authorNote: note }, updatedAt: new Date().toISOString() })
        .where(eq(schema.chats.id, chatId)).run();
      this.bumpRevision(chatId);
      return this.authorNote(chatId);
    })();
  }
  private chatDeletionTarget(chatId: string, expected: number, branches: ChatDeletion['branches'], operation: 'review' | 'delete') {
    this.checkRevision(expected, chatId);
    this.ensureIdle(chatId);
    const { groupId, settings } = this.chat(chatId);
    const siblings = this.db.select({ id: schema.chats.id, revision: schema.chats.revision, branchName: schema.chats.branchName })
      .from(schema.chats).where(eq(schema.chats.groupId, groupId)).orderBy(asc(schema.chats.id)).all();
    // The read can discover membership. A multi-branch delete must still
    // explicitly name every branch, independently of the review token.
    if (branches !== undefined || (operation === 'delete' && siblings.length > 1)) {
      const revisions = new Map(branches?.map(branch => [branch.id, branch.revision]));
      if (branches?.length !== siblings.length || siblings.some(({ id, revision }) => revisions.get(id) !== revision)) {
        throw new AppError(409, 'branch_list_changed', message('branches.delete_stale'));
      }
    }
    for (const { id } of siblings) if (id !== chatId) this.ensureIdle(id);
    return { chatId, groupId, title: settings.title, revision: expected, branches: siblings };
  }
  private chatReview(target: ReturnType<Store['chatDeletionTarget']>) {
    return deletionReview(this.sqlite, 'delete_chat', {
      ...target, branches: target.branches.map(branch => ({
        ...branch, ...branchDeletionEffects(this.sqlite, branch.id), memory: branchMemoryCounts(this.sqlite, branch.id),
      })),
    });
  }
  reviewChatDeletion(chatId: string, input: ChatDeletion) {
    return this.sqlite.transaction(() => this.chatReview(this.chatDeletionTarget(chatId, input.revision, input.branches, 'review')))();
  }
  deleteChat(expected: number, chatId: string, branches?: ChatDeletion['branches'], token?: string) {
    return this.sqlite.transaction(() => {
      const target = this.chatDeletionTarget(chatId, expected, branches, 'delete');
      checkStoryDeletionReview(this.chatReview(target), token);
      this.db.delete(schema.chatGroups).where(eq(schema.chatGroups.id, target.groupId)).run();
      this.pictures.cleanup();
      this.bumpLibrary();
      return { deletedChatId: target.groupId, deletedBranchIds: target.branches.map(branch => branch.id) };
    }).immediate();
  }
  private checkBranchIdle(chatId: string) {
    this.ensureIdle(chatId);
    if (this.sqlite.prepare("SELECT 1 FROM context_jobs WHERE chat_id = ? AND json_extract(data, '$.status') = 'awaiting_review'").get(chatId)) {
      throw new AppError(409, 'repair_awaits_review', message('errors.approve_or_discard_the_existing_repair_candidate_before'));
    }
  }
  forkSource(chatId: string, input: CopyBranch): { snapshot: EngineSnapshot; earlier: boolean } {
    this.checkRevision(input.revision, chatId);
    this.checkBranchIdle(chatId);
    const snapshot = this.engineSnapshot(chatId);
    if (!input.through) return { snapshot, earlier: false };
    const position = snapshot.turns.findIndex(turn => turn.id === input.through && turn.complete);
    if (position < 0) throw new AppError(409, 'fork_turn_unavailable', message('branches.turn_unavailable'));
    if (position === snapshot.turns.length - 1) return { snapshot, earlier: false };
    const turns = snapshot.turns.slice(0, position + 1);
    return { earlier: true, snapshot: { ...snapshot, turns, context: contextAtFork(snapshot.context, turns), loreState: { epoch: 0, entries: {} } } };
  }
  private branchCommand(chatId: string, input: CopyBranch) {
    return JSON.stringify({ chatId, name: input.name, through: input.through ?? null });
  }
  branchReceipt(requestId: string, fingerprint: string) {
    const row = this.sqlite.prepare('SELECT command, result FROM branch_commands WHERE id = ?').get(requestId);
    if (row === undefined) return null;
    const record = z.object({ command: z.string(), result: z.string() }).parse(row);
    if (record.command !== fingerprint) throw new AppError(409, 'request_id_conflict', message('errors.that_request_identity_was_already_used_for_a'));
    return record.result;
  }
  copiedBranch(chatId: string, input: CopyBranch) {
    return this.branchReceipt(input.requestId, this.branchCommand(chatId, input));
  }
  commitBranch(chatId: string, input: CopyBranch, source: ReturnType<Store['forkSource']>, state: ContextState) {
    return this.sqlite.transaction(() => {
      const existing = this.copiedBranch(chatId, input);
      if (existing) return existing;
      this.checkRevision(input.revision, chatId);
      this.checkBranchIdle(chatId);
      const chat = this.chat(chatId);
      const id = randomUUID();
      this.db.insert(schema.chats).values({ id, groupId: chat.groupId, branchName: input.name,
        revision: chat.revision, settings: { authorNote: chat.settings.authorNote } }).run();
      copyBranchContent(this.sqlite, source.snapshot, id, state, source.earlier);
      this.sqlite.prepare('INSERT INTO branch_commands VALUES (?, ?, ?)').run(input.requestId, this.branchCommand(chatId, input), id);
      this.bumpLibrary();
      return id;
    })();
  }
  renameBranch(chatId: string, revision: number, name: string) {
    this.sqlite.transaction(() => {
      this.checkRevision(revision, chatId);
      this.ensureIdle(chatId);
      this.db.update(schema.chats).set({ branchName: name }).where(eq(schema.chats.id, chatId)).run();
      this.bumpRevision(chatId);
      this.bumpLibrary();
    })();
  }
  private branchDeletionTarget(chatId: string, revision: number) {
    this.checkRevision(revision, chatId);
    this.checkBranchIdle(chatId);
    const { groupId, settings, branchName } = this.chat(chatId);
    const remainingBranchId = this.siblingIds(groupId).find(id => id !== chatId);
    if (!remainingBranchId) throw new AppError(409, 'last_branch', message('branches.last_branch'));
    return { groupId, title: settings.title, branchName, deletedBranchId: chatId, revision, remainingBranchId };
  }
  private branchReview(target: ReturnType<Store['branchDeletionTarget']>) {
    const chatId = target.deletedBranchId;
    const nodes = this.contexts.summaryMetadata(chatId);
    return deletionReview(this.sqlite, 'delete_branch', {
      ...target, ...branchDeletionEffects(this.sqlite, chatId),
      memory: { summaryCount: new Set(nodes.map(node => node.id)).size, ...deletedVersions(nodes) },
    });
  }
  reviewBranchDeletion(chatId: string, revision: number) {
    return this.sqlite.transaction(() => this.branchReview(this.branchDeletionTarget(chatId, revision)))();
  }
  deleteBranch(chatId: string, revision: number, token?: string) {
    return this.sqlite.transaction(() => {
      const target = this.branchDeletionTarget(chatId, revision);
      checkStoryDeletionReview(this.branchReview(target), token);
      this.db.delete(schema.chats).where(eq(schema.chats.id, chatId)).run();
      this.pictures.cleanup();
      this.bumpLibrary();
      return target.remainingBranchId;
    }).immediate();
  }
  private insertTurn(chatId: string, position: number, turn: ImportedTurn, alternatives: string[] = []) {
    const id = randomUUID(), variantId = turn.complete ? `original-${id}` : null;
    this.db.insert(schema.turns).values({ id, chatId, position, complete: turn.complete,
      userId: randomUUID(), userRevision: 0, userText: turn.user, assistantId: randomUUID(), assistantRevision: alternatives.length, assistantText: turn.assistant, selectedVariantId: variantId }).run();
    if (variantId) {
      const revisions = new Map<string, number>();
      // Reserve distinct content revisions before any edit/selection can advance
      // the assistant revision. Equal greetings may share a content baseline.
      for (const [index, text] of [turn.assistant, ...alternatives].entries()) {
        const sourceRevision = revisions.get(text) ?? index;
        revisions.set(text, sourceRevision);
        this.db.insert(schema.responseVariants).values({ id: index === 0 ? variantId : randomUUID(), turnId: id, text, sourceRevision, generationId: null, createdAt: '' }).run();
      }
    }
    return id;
  }
  importChat(input: ImportChat, resolveSettings: () => ReturnType<typeof selectionsSchema.parse>) {
    return this.commitTranscriptImport(input, ['chat', input.title, input.characterId, input.personaId, ...(input.interfaceLocale ? [input.interfaceLocale] : [])],
      () => this.insertNewChat(resolveSettings()).id);
  }
  importBranch(groupId: string, input: ImportBranch) {
    return this.commitTranscriptImport(input, ['branch', groupId, input.name], () => {
      const group = this.db.select({ id: schema.chatGroups.id }).from(schema.chatGroups).where(eq(schema.chatGroups.id, groupId)).get();
      if (!group) throw new AppError(404, 'chat_not_found', message('errors.chat_not_found'));
      // The branch uses the group's live settings. No source branch state or
      // revision participates, so adding it can coexist with sibling work.
      const id = randomUUID();
      this.db.insert(schema.chats).values({ id, groupId, branchName: input.name, revision: 0, settings: {} }).run();
      return id;
    });
  }
  private commitTranscriptImport({ requestId, turns }: ImportChat | ImportBranch, destination: (string | null)[], create: () => string) {
    const digest = createHash('sha256');
    for (const { user, assistant, complete } of turns) digest.update(JSON.stringify([user, assistant, complete])).update('\n');
    const fingerprint = `transcript:${createHash('sha256').update(JSON.stringify([...destination, digest.digest('hex')])).digest('hex')}`;
    return this.sqlite.transaction(() => {
      const existing = this.branchReceipt(requestId, fingerprint);
      if (existing) {
        this.chat(existing);
        return { id: existing, created: false };
      }
      const id = create();
      turns.forEach((turn, i) => this.insertTurn(id, i + 1, turn));
      this.sqlite.prepare('INSERT INTO branch_commands VALUES (?, ?, ?)').run(requestId, fingerprint, id);
      this.bumpLibrary();
      return { id, created: true };
    })();
  }
  saveSettings(expected: number, connection: Connection, settings: ChatSettings, apiKey?: string, chatId = 'main', memoryImpactToken?: string) {
    this.sqlite.transaction(() => {
      this.checkRevision(expected, chatId); this.ensureIdle();
      this.selected(settings.promptId, 'prompts'); this.selected(settings.characterId, 'characters'); this.selected(settings.personaId, 'personas');
      this.contextPreset(settings.contextPresetId);
      this.selected(settings.lorebookId, 'lorebooks');
      const { groupId, settings: previous } = this.chat(chatId);
      const connectionId = settings.connectionId ?? 'main';
      const old = this.db.select().from(schema.connections).where(eq(schema.connections.id, connectionId)).get();
      const settingsToSave: ConnectionRecord = connectionSettings(connection);
      if (old && old.settings.endpoint === connection.endpoint && old.settings.model === connection.model
        && old.settings.chatgptAccountId === connection.chatgptAccountId) {
        settingsToSave.modelWindowReport = old.settings.modelWindowReport;
        settingsToSave.reasoningReport = old.settings.reasoningReport;
      }
      this.saveConnection(connectionId, old, settingsToSave, apiKey);
      this.saveSharedSettings(chatId, { ...settings, memoryMode: settings.memoryMode ?? previous.memoryMode,
        cacheInputLimit: settings.memoryMode === undefined ? settings.cacheInputLimit ?? previous.cacheInputLimit : settings.cacheInputLimit, authorNote: settings.authorNote ?? previous.authorNote, connectionId,
        lorebookId: settings.lorebookId === undefined ? previous.lorebookId ?? null : settings.lorebookId,
        contextPresetId: settings.contextPresetId === undefined ? previous.contextPresetId ?? null : settings.contextPresetId }, memoryImpactToken);
      this.bumpAffected('connections', connectionId, groupId);
      this.bumpLibrary();
    })();
  }
  dismissSuggestion(chatId: string, generationId: string) {
    // Compare the exact attempt so a delayed close cannot hide an active retry.
    return this.sqlite.prepare(`DELETE FROM composer_suggestion_sessions WHERE chat_id = ? AND generation_id = ?
      AND EXISTS (SELECT 1 FROM generations WHERE id = generation_id AND chat_id = composer_suggestion_sessions.chat_id AND status != 'running')`)
      .run(chatId, generationId).changes > 0;
  }
  private hasSavedSuggestion(chatId: string, sessionId: string) {
    return Boolean(this.db.select({ id: schema.generations.id }).from(schema.generations).where(and(
      eq(schema.generations.chatId, chatId), eq(schema.generations.suggestionSession, sessionId),
      eq(schema.generations.status, 'succeeded'),
    )).get());
  }
  saveComposerDraft(chatId: string, input: ComposerDraftSave, mode: 'autosave' | 'replace' = 'autosave') {
    const dismiss = input.dismissSuggestionId;
    if (!dismiss) return { ...this.drafts.save(chatId, input, mode), suggestionDismissed: false };
    return this.sqlite.transaction(() => {
      const result = this.drafts.save(chatId, input);
      if (!sameComposerEdit(result.draft.edit, input.edit) || result.draft.text !== input.text) {
        throw new AppError(409, 'draft_changed', message('impersonate.draft_changed'));
      }
      return { ...result, suggestionDismissed: this.dismissSuggestion(chatId, dismiss) };
    })();
  }
  begin(expected: number, requestId: string, text?: string, chatId = 'main', draft?: ComposerDraftReference, dismissSuggestionId?: string): {
    id: string; fresh: boolean; preparation?: { id: string; sourceRevision: number };
  } {
    if (text === undefined) return this.beginResponse(expected, requestId, chatId, { kind: 'retry' });
    const input = trimBoundaryNewlines(text);
    if (!input.trim()) throw new AppError(400, 'blank_input', message("errors.write_a_turn_before_sending_it"));
    return this.beginResponse(expected, requestId, chatId, { kind: 'submit', text: input, draft, dismissSuggestionId });
  }
  beginOpening(expected: number, requestId: string, chatId: string) {
    return this.beginResponse(expected, requestId, chatId, { kind: 'opening' });
  }
  beginImpersonation(expected: number, requestId: string, chatId: string, sessionId: string, draft: string) {
    return this.beginResponse(expected, requestId, chatId, { kind: 'impersonate', sessionId, draft });
  }
  private beginResponse(expected: number, requestId: string, chatId: string, input: { kind: 'submit'; text: string; draft?: ComposerDraftReference; dismissSuggestionId?: string } | { kind: 'retry' } | { kind: 'opening' } | { kind: 'impersonate'; sessionId: string; draft: string }) {
    return this.sqlite.transaction(() => {
      const command = JSON.stringify(input);
      const existing = this.db.select().from(schema.generations).where(eq(schema.generations.requestId, requestId)).get();
      if (existing) {
        if (existing.command !== command || existing.chatId !== chatId) throw new AppError(409, 'request_id_conflict', message("errors.that_request_identity_was_already_used_for_a"));
        return { id: existing.id, fresh: false };
      }
      this.checkRevision(expected, chatId);
      const preparation = this.checkOperationOwner(chatId, input.kind === 'submit');
      const snapshot = this.engineSnapshot(chatId);
      if (!snapshot.connection) throw new AppError(422, 'connection_required', message("errors.save_a_connection_before_sending_a_turn"));
      const prompt = input.kind === 'impersonate' ? impersonationView(snapshot, input.draft).sources.prompt : snapshot.sources.prompt;
      if (hasPromptMarker(prompt, 'summary')) assertRefusalSelection(snapshot.context);
      const turn = snapshot.turns.at(-1);
      let turnId: string | null;
      if (input.kind === 'impersonate') {
        if (turn && !turn.complete) throw new AppError(409, 'pending_turn', message("errors.resolve_or_delete_the_pending_turn_before_submitting"));
        const previous = this.db.select({ id: schema.generations.id, status: schema.generations.status }).from(schema.generations)
          .where(and(eq(schema.generations.chatId, chatId), eq(schema.generations.suggestionSession, input.sessionId)))
          .orderBy(desc(sql`rowid`)).limit(1).get();
        // A fresh retry may only extend the open session. Exact request replays
        // returned above and cannot restore its pointer after dismissal.
        if (previous) {
          const live = this.db.select({ id: schema.composerSuggestionSessions.generationId }).from(schema.composerSuggestionSessions)
            .where(eq(schema.composerSuggestionSessions.chatId, chatId)).get();
          if (live?.id !== previous.id || (previous.status === 'cancelled' && !this.hasSavedSuggestion(chatId, input.sessionId))) {
            throw new AppError(409, 'suggestion_closed', message('impersonate.closed'));
          }
        }
        turnId = null;
      } else if (input.kind === 'opening') {
        if (turn) throw new AppError(409, 'chat_not_empty', message('opening.empty_chat_required'));
        requireOpeningMessages(snapshot.sources.prompt);
        turnId = this.insertTurn(chatId, 1, { user: '', assistant: '', complete: false });
      } else if (input.kind === 'submit') {
        if (turn && !turn.complete) throw new AppError(409, 'pending_turn', message("errors.resolve_or_delete_the_pending_turn_before_submitting"));
        turnId = this.insertTurn(chatId, (turn?.position ?? 0) + 1, { user: input.text, assistant: '', complete: false });
      } else {
        if (!turn || turn.complete) throw new AppError(409, 'no_pending_turn', message("errors.there_is_no_pending_turn_to_retry"));
        if (isOpeningTurn(snapshot.turns)) requireOpeningMessages(snapshot.sources.prompt);
        turnId = turn.id;
      }
      const id = randomUUID(), now = new Date().toISOString();
      const sourceRevision = this.bumpRevision(chatId);
      this.db.insert(schema.generations).values({ id, chatId, requestId, command, turnId, suggestionSession: input.kind === 'impersonate' ? input.sessionId : null, status: 'running', sourceRevision, request: null, partialText: '', error: null, createdAt: now, updatedAt: now }).run();
      if (preparation) this.contexts.attachToSend(preparation, id, sourceRevision);
      if (input.kind === 'impersonate') {
        this.sqlite.prepare(`INSERT INTO composer_suggestion_sessions (chat_id, generation_id) VALUES (?, ?)
          ON CONFLICT(chat_id) DO UPDATE SET generation_id = excluded.generation_id`).run(chatId, id);
      }
      if (input.kind === 'submit') {
        if (turn) this.regenerationDrafts.resetTarget(chatId);
        if (input.draft) this.drafts.submitted(chatId, input.draft);
        if (input.dismissSuggestionId) this.dismissSuggestion(chatId, input.dismissSuggestionId);
      }
      return { id, fresh: true, ...(preparation ? { preparation: { id: preparation.id, sourceRevision } } : {}) };
    })();
  }
  generation(id: string) { return this.db.select().from(schema.generations).where(eq(schema.generations.id, id)).get(); }
  beginCompletedResponse(expected: number, requestId: string, turnId: string, chatId: string, kind: 'regeneration' | 'continuation', options: RegenerationOptions = {}) {
    return this.sqlite.transaction(() => {
      const regenerating = kind === 'regeneration';
      const command = JSON.stringify({ kind: regenerating ? 'regenerate' : 'continue', turnId, ...(options.guidance?.trim() ? { guidance: options.guidance } : {}),
        // Omitted means enabled, including commands saved before this preference existed.
        ...(options.includePreviousSwipes === false ? { includePreviousSwipes: false } : {}) });
      const existing = this.db.select().from(schema.generations).where(eq(schema.generations.requestId, requestId)).get();
      if (existing) {
        if (existing.command !== command || existing.chatId !== chatId) throw new AppError(409, 'request_id_conflict', message("errors.that_request_identity_was_already_used_for_a"));
        return { id: existing.id, fresh: false };
      }
      this.checkRevision(expected, chatId);
      this.ensureIdle(chatId);
      const snapshot = this.engineSnapshot(chatId);
      if (hasPromptMarker(snapshot.sources.prompt, 'summary')) assertRefusalSelection(snapshot.context);
      const target = snapshot.turns.at(-1);
      if (regenerating && (!target?.complete || target.id !== turnId)) throw new AppError(409, 'latest_turn_only', message("errors.only_the_latest_completed_turn_can_be_regenerated"));
      if (!snapshot.connection) throw new AppError(422, 'connection_required', message(regenerating
        ? "errors.select_a_connection_before_regenerating_a_response" : 'continue.connection_required'));
      if (regenerating && isOpeningTurn(snapshot.turns)) requireOpeningMessages(snapshot.sources.prompt);
      const context = regenerating ? regenerationView(snapshot, options).context : null;
      const continuationVariantId = regenerating ? null : continuationTarget(snapshot, turnId).variantId;
      const id = randomUUID(), now = new Date().toISOString();
      this.db.insert(schema.generations).values({ id, chatId, requestId, command, turnId, kind: regenerating ? 'regeneration' : 'response', status: 'running',
        continuationVariantId, sourceRevision: this.bumpRevision(chatId),
        contextSelection: context && { revision: context.revision, selected: context.selected, archivedTurnIds: context.archivedTurnIds },
        request: null, partialText: '', error: null, createdAt: now, updatedAt: now }).run();
      return { id, fresh: true };
    })();
  }
  beginRegeneration(expected: number, requestId: string, turnId: string, chatId: string, options?: RegenerationOptions) {
    return this.beginCompletedResponse(expected, requestId, turnId, chatId, 'regeneration', options);
  }
  generationSnapshot(id: string): EngineSnapshot {
    const generation = this.generation(id);
    if (!generation) throw new AppError(404, 'generation_not_found', message("errors.response_attempt_not_found"));
    const snapshot = this.engineSnapshot(generation.chatId);
    if (generation.turnId === null) {
      const { draft } = savedImpersonateCommandSchema.parse(JSON.parse(generation.command));
      return impersonationView(snapshot, draft);
    }
    if (generation.continuationVariantId !== null) {
      const target = continuationTarget(snapshot, generation.turnId);
      if (target.variantId !== generation.continuationVariantId) throw new AppError(409, 'stale_result', message('continue.target_changed'));
      return { ...snapshot, turnInstruction: { kind: 'continuation', turnId: target.id } };
    }
    const target = snapshot.turns.at(-1);
    const view: EngineSnapshot = target?.id === generation.turnId && isOpeningTurn(snapshot.turns)
      ? { ...snapshot, turnInstruction: { kind: 'opening' } } : snapshot;
    if (generation.kind !== 'regeneration') return view;
    if (target?.id !== generation.turnId || !generation.contextSelection) throw new AppError(409, 'stale_result', message("errors.the_regeneration_endpoint_is_no_longer_available"));
    const options = savedRegenerateCommandSchema.parse(JSON.parse(generation.command));
    return regenerationView({ ...view, context: { ...view.context, ...generation.contextSelection } }, options);
  }
  saveGenerationContext(id: string, state: Pick<ChatSnapshot['context'], 'revision' | 'selected' | 'archivedTurnIds'>) {
    const generation = this.generation(id);
    if (!generation || generation.kind !== 'regeneration' || generation.status !== 'running') throw new AppError(409, 'inactive_generation', message("errors.this_regeneration_is_no_longer_active"));
    this.checkRevision(generation.sourceRevision, generation.chatId);
    this.db.update(schema.generations).set({ contextSelection: { revision: state.revision, selected: state.selected, archivedTurnIds: state.archivedTurnIds } }).where(eq(schema.generations.id, id)).run();
  }
  setTurnPin(chatId: string, turnId: string, expected: number, pinned: boolean) {
    return this.sqlite.transaction(() => {
      this.checkRevision(expected, chatId);
      this.checkBranchIdle(chatId);
      const condition = and(eq(schema.turns.id, turnId), eq(schema.turns.chatId, chatId));
      const turn = this.db.select({ complete: schema.turns.complete, pinned: schema.turns.pinned }).from(schema.turns).where(condition).get();
      if (!turn?.complete) throw new AppError(409, 'pin_unavailable', message('pins.turn_unavailable'));
      if (turn.pinned === pinned) return expected;
      this.db.update(schema.turns).set({ pinned }).where(condition).run();
      return this.bumpRevision(chatId);
    })();
  }

  pinCount(chatId: string): number {
    return this.db.select({ count: sql<number>`count(*)` }).from(schema.turns)
      .where(and(eq(schema.turns.chatId, chatId), sql`${schema.turns.pinned} = 1`)).get()?.count ?? 0;
  }

  // An unselected manual reply reserves its own memory source without changing
  // the active message revision. Never reuse that source for different text.
  private nextReplyRevision(turn: { id: string; assistantRevision: number }) {
    const highest = this.db.select({ value: sql<number | null>`max(${schema.responseVariants.sourceRevision})` })
      .from(schema.responseVariants).where(eq(schema.responseVariants.turnId, turn.id)).get();
    return Math.max(turn.assistantRevision, highest?.value ?? 0) + 1;
  }

  private appendVariant(turn: { id: string; assistantRevision: number }, variant: Omit<ResponseVariant, 'sourceRevision'>, select: boolean) {
    const revision = this.nextReplyRevision(turn);
    const equivalent = this.db.select({ sourceRevision: schema.responseVariants.sourceRevision })
      .from(schema.responseVariants).where(and(eq(schema.responseVariants.turnId, turn.id), eq(schema.responseVariants.text, variant.text))).get();
    this.db.insert(schema.responseVariants).values({ ...variant, turnId: turn.id, sourceRevision: equivalent?.sourceRevision ?? revision }).run();
    if (select) this.db.update(schema.turns).set({ messageAt: new Date().toISOString(), assistantText: variant.text,
      assistantRevision: revision, complete: true, selectedVariantId: variant.id }).where(eq(schema.turns.id, turn.id)).run();
  }

  writeManual(chatId: string, input: ManualCommand) {
    const command = 'manual:' + createHash('sha256').update(JSON.stringify([chatId, input])).digest('hex');
    return this.sqlite.transaction(() => {
      const receipt = this.branchReceipt(input.requestId, command);
      if (receipt) return manualResultSchema.parse(JSON.parse(receipt));
      this.checkRevision(input.revision, chatId);
      this.checkBranchIdle(chatId);
      let turn: { id: string; assistantRevision: number };
      if ('turnId' in input) {
        const target = this.db.select().from(schema.turns).where(and(eq(schema.turns.chatId, chatId), eq(schema.turns.id, input.turnId))).get();
        if (!target?.complete) throw new AppError(409, 'variant_unavailable', message('manual.completed_required'));
        turn = target;
        if (input.select) this.resetLoreEpoch(chatId);
      } else {
        const latest = this.db.select().from(schema.turns).where(eq(schema.turns.chatId, chatId)).orderBy(desc(schema.turns.position)).get();
        if ('pendingTurnId' in input) {
          if (!latest || latest.complete || latest.id !== input.pendingTurnId) {
            throw new AppError(409, 'no_pending_turn', message('errors.there_is_no_pending_turn_to_retry'));
          }
          turn = latest;
        } else {
          if (latest && !latest.complete) throw new AppError(409, 'pending_turn', message('errors.resolve_or_delete_the_pending_turn_before_submitting'));
          if (latest) this.regenerationDrafts.resetTarget(chatId);
          const id = this.insertTurn(chatId, (latest?.position ?? 0) + 1,
            { user: trimBoundaryNewlines(input.user ?? ''), assistant: '', complete: false });
          turn = { id, assistantRevision: 0 };
        }
      }
      const variantId = manualVariantId(randomUUID());
      const selected = 'select' in input ? input.select : true;
      const text = trimBoundaryNewlines('text' in input ? input.text : input.assistant);
      this.appendVariant(turn, { id: variantId, text, generationId: null, createdAt: new Date().toISOString() }, selected);
      const result = { revision: this.bumpRevision(chatId), turnId: turn.id, variantId, selected };
      this.sqlite.prepare('INSERT INTO branch_commands VALUES (?, ?, ?)').run(input.requestId, command, JSON.stringify(result));
      return result;
    })();
  }

  selectVariant(expected: number, turnId: string, variantId: string, chatId: string) {
    this.sqlite.transaction(() => {
      this.checkRevision(expected, chatId);
      this.ensureIdle(chatId);
      const turn = this.db.select().from(schema.turns).where(and(eq(schema.turns.id, turnId), eq(schema.turns.chatId, chatId))).get();
      const variant = this.db.select().from(schema.responseVariants).where(and(eq(schema.responseVariants.id, variantId), eq(schema.responseVariants.turnId, turnId))).get();
      if (!turn?.complete || !variant) throw new AppError(404, 'variant_not_found', message("errors.this_saved_response_is_not_available_for_the"));
      if (turn.selectedVariantId === variant.id) return;
      this.db.update(schema.turns).set({ selectedVariantId: variant.id, assistantText: variant.text, assistantRevision: turn.assistantRevision + 1 }).where(eq(schema.turns.id, turnId)).run();
      this.resetLoreEpoch(chatId);
      this.bumpRevision(chatId);
    })();
  }
  apiKey(chatId = 'main'): string {
    const id = this.chat(chatId).settings.connectionId ?? 'main';
    return this.db.select().from(schema.credentials).where(eq(schema.credentials.id, id)).get()?.apiKey ?? '';
  }
  private connectionCredential(id: string) {
    const row = this.db.select({ settings: schema.connections.settings, apiKey: schema.credentials.apiKey })
      .from(schema.connections).leftJoin(schema.credentials, eq(schema.credentials.id, schema.connections.id))
      .where(eq(schema.connections.id, id)).get();
    if (!row) throw new AppError(404, 'connection_not_found', message('errors.connection_not_found'));
    return row;
  }
  connectionApiKey(id: string): string {
    return this.connectionCredential(id).apiKey ?? '';
  }
  keyForGeneration(id: string, request: RequestPreview): string {
    if (!request.chatgptAccountId) return this.keyForProviderRequest(id, request.endpoint, 'chat/completions');
    // OAuth authorization is resolved only at dispatch and never stored in SQLite.
    const { settings } = this.connectionCredential(id);
    if (settings.chatgptAccountId !== request.chatgptAccountId || settings.model !== request.body.model) {
      throw new AppError(409, 'connection_changed', message('chatgpt.invalid_settings'));
    }
    const effort = request.body.reasoning_effort;
    if (effort && !chatGPTReasoningEfforts(settings.model, settings.reasoningReport?.efforts).includes(effort)) {
      throw new AppError(409, 'invalid_connection', message('chatgpt.reasoning_unsupported'));
    }
    return '';
  }
  keyForProviderRequest(id: string, url: string, resource: ProviderResource): string {
    const { settings, apiKey } = this.connectionCredential(id);
    if (apiKey && providerUrl(settings.endpoint, resource) !== url) throw changedKeyEndpoint();
    return apiKey ?? '';
  }
  connection(id: string): Connection {
    const row = this.db.select().from(schema.connections).where(eq(schema.connections.id, id)).get();
    if (!row) throw new AppError(422, 'missing_connection', message("errors.the_summarization_connection_is_missing"));
    return connectionSettings(row.settings);
  }
  contextPreset(id: string | null | undefined) {
    const preset = this.selected<ContextPreset>(id, 'contexts');
    return preset ? { ...preset, repairPrompt: preset.repairPrompt ?? defaultRepairPrompt } : null;
  }
  saveRequest(id: string, request: RequestPreview) {
    this.sqlite.transaction(() => {
      const generation = this.generation(id);
      if (!generation || generation.status !== 'running') throw new AppError(409, 'inactive_generation', message("errors.the_response_is_no_longer_active"));
      this.checkRevision(generation.sourceRevision, generation.chatId);
      if (request.lore) this.assertLoreCurrent(generation.chatId, request.lore);
      this.db.update(schema.generations).set({ request }).where(eq(schema.generations.id, id)).run();
    })();
  }
  checkpoint(id: string, partialText: string, reasoningText?: string) {
    if (this.generation(id)?.status !== 'running') return false;
    this.db.update(schema.generations).set({ partialText, ...(reasoningText !== undefined ? { reasoningText } : {}), updatedAt: new Date().toISOString() }).where(eq(schema.generations.id, id)).run(); return true;
  }
  finish(id: string, status: Exclude<GenerationStatus, 'running' | 'interrupted'>, text: string, error: string | LocalizedMessage | null = null, usage: TokenUsage | null = null, reasoningText?: string) {
    const outcome = outcomeMessage(error);
    return this.sqlite.transaction(() => {
      const generation = this.generation(id);
      if (!generation || generation.status !== 'running') return false;
      const continuation = generation.continuationVariantId !== null;
      if (status === 'succeeded' && generation.turnId === null) {
        this.checkRevision(generation.sourceRevision, generation.chatId);
        text = trimBoundaryNewlines(text);
        if (!text.trim()) throw new AppError(502, 'empty_response', message('impersonate.empty'));
        if (text.length > transcriptPartLimit) throw new AppError(422, 'suggestion_length', message('impersonate.too_long', { limit: transcriptPartLimit }));
      } else if (status === 'succeeded' && generation.turnId !== null) {
        const regeneration = generation.kind === 'regeneration';
        text = trimBoundaryNewlines(text);
        if (!text.trim()) throw new AppError(502, 'empty_response', message(continuation ? 'continue.empty_response' : regeneration
          ? "errors.the_model_returned_no_text_the_selected_response" : "errors.the_model_returned_no_text_the_turn_remains"));
        this.checkRevision(generation.sourceRevision, generation.chatId);
        const turn = this.db.select().from(schema.turns).where(eq(schema.turns.id, generation.turnId)).get();
        if (!turn || turn.chatId !== generation.chatId || turn.complete !== (regeneration || continuation)) {
          throw new AppError(409, 'stale_result', message("errors.the_turn_is_no_longer_awaiting_this_response"));
        }
        if (continuation && turn.selectedVariantId !== generation.continuationVariantId) throw new AppError(409, 'stale_result', message('continue.target_changed'));
        const reply = continuation ? appendContinuation(turn.assistantText, text) : text;
        if (continuation && reply.length > transcriptPartLimit) throw new AppError(422, 'continuation_too_long', message('continue.reply_too_long', { limit: transcriptPartLimit }));
        if (regeneration) {
          if (generation.request?.lore) this.assertLoreCurrent(generation.chatId, generation.request.lore);
          this.resetLoreEpoch(generation.chatId);
          if (generation.request?.lore) {
            const resolution = generation.request.lore;
            this.sqlite.prepare('INSERT INTO lore_states (chat_id, book_id, epoch, data) VALUES (?, ?, ?, ?)').run(generation.chatId, resolution.book.id, this.loreState(generation.chatId).epoch, JSON.stringify(resolution.stateDelta));
          }
        } else if (generation.request?.lore) this.commitLoreState(generation.chatId, generation.request.lore);
        const variantId = turn.selectedVariantId ? randomUUID() : `original-${turn.id}`;
        this.appendVariant(turn, { id: variantId, text: reply, generationId: id, createdAt: generation.createdAt }, true);
        if (generation.continuationVariantId !== null) {
          this.turnPictures.copyContinuation(turn.id, generation.continuationVariantId, variantId, reply);
        }
      }
      const discardOutput = status === 'cancelled' && (continuation || generation.turnId === null);
      this.db.update(schema.generations).set({
        status, partialText: discardOutput ? '' : text,
        ...(discardOutput && generation.request ? { request: { ...generation.request, response: undefined } } : {}),
        reasoningText: discardOutput ? '' : (reasoningText ?? generation.reasoningText),
        // Cancellation can discard unfinished prose while the provider's usage remains final.
        usage: usage ?? generation.usage,
        error: outcome.error, errorMessage: outcome.errorMessage ?? null, updatedAt: new Date().toISOString(),
      }).where(eq(schema.generations.id, id)).run();
      if (status === 'cancelled' && generation.suggestionSession !== null && !this.hasSavedSuggestion(generation.chatId, generation.suggestionSession)) {
        this.dismissSuggestion(generation.chatId, id);
      }
      this.bumpRevision(generation.chatId); return true;
    })();
  }
  recoverInterrupted() {
    this.sqlite.transaction(() => {
      const running = this.db.select().from(schema.generations).where(eq(schema.generations.status, 'running')).all();
      for (const [kind, key] of [['response', 'outcome.generationInterrupted'], ['regeneration', 'outcome.regenerationInterrupted'], ['continuation', 'continue.interrupted'], ['impersonate', 'impersonate.interrupted']] as const) {
        const diagnostic = message(key);
        this.db.update(schema.generations).set({ status: 'interrupted', error: diagnostic.fallback, errorMessage: diagnostic, updatedAt: new Date().toISOString() })
          .where(and(eq(schema.generations.status, 'running'), eq(schema.generationKind, kind))).run();
      }
      for (const id of new Set(running.map(g => g.chatId))) this.bumpRevision(id);
      this.guidance.recover();
      this.contexts.recover();
    })();
  }
  editPart(expected: number, turnId: string, part: 'user' | 'assistant', submitted: string | { appendPictures: string[] }, chatId = 'main', partRevision?: number) {
    return this.sqlite.transaction(() => {
      // Older clients still supply only the branch revision. A message revision
      // protects this message independently of settings and the rest of the chat.
      if (partRevision === undefined) this.checkRevision(expected, chatId);
      this.ensureIdle(chatId);
      const turn = this.db.select().from(schema.turns).where(and(eq(schema.turns.id, turnId), eq(schema.turns.chatId, chatId))).get();
      if (!turn) throw new AppError(404, 'turn_not_found', message("errors.turn_not_found"));
      if (partRevision !== undefined && partRevision !== (part === 'user' ? turn.userRevision : turn.assistantRevision)) {
        throw new AppError(409, 'turn_edit_conflict', message('errors.turn_edit_conflict'));
      }
      if (part === 'assistant' && !turn.complete) throw new AppError(409, 'pending_response', message("errors.a_pending_response_cannot_be_completed_by_editing"));
      const original = part === 'assistant' ? turn.assistantText : turn.userText;
      // Imported turns can already have boundary lines. Appending a picture preserves them.
      const text = typeof submitted !== 'string' ? appendTurnPictures(original, submitted.appendPictures)
        : submitted === original ? original : trimBoundaryNewlines(submitted);
      const currentRevision = part === 'user' ? turn.userRevision : turn.assistantRevision;
      if (text === original) return { revision: this.chat(chatId).revision, partRevision: currentRevision, text, original, position: turn.position };
      if (typeof submitted === 'string') {
        this.turnPictures.reconcile(turn.id, part === 'user' ? null : turn.selectedVariantId, original, text);
      }
      const revision = part === 'user' ? turn.userRevision + 1 : this.nextReplyRevision(turn);
      if (part === 'user') {
        this.db.update(schema.turns).set({ userText: text, userRevision: revision }).where(eq(schema.turns.id, turnId)).run();
      } else {
        this.db.update(schema.turns).set({ assistantText: text, assistantRevision: revision }).where(eq(schema.turns.id, turnId)).run();
        if (turn.selectedVariantId) this.db.update(schema.responseVariants).set({ text, sourceRevision: revision }).where(eq(schema.responseVariants.id, turn.selectedVariantId)).run();
      }
      this.resetLoreEpoch(chatId);
      return { revision: this.bumpRevision(chatId), partRevision: revision, text, original, position: turn.position };
    })();
  }
  private turnDeletionMemoryReview(turnId: string, chatId: string) {
    const turn = this.db.select({ id: schema.turns.id, position: schema.turns.position }).from(schema.turns).where(and(eq(schema.turns.id, turnId), eq(schema.turns.chatId, chatId))).get();
    if (!turn) throw new AppError(404, 'turn_not_found', message('errors.turn_not_found'));
    const latest = this.db.select({ id: schema.turns.id }).from(schema.turns).where(eq(schema.turns.chatId, chatId)).orderBy(desc(schema.turns.position)).get();
    const branches: MemoryLayoutReview[] = [];
    if (turn.id === latest?.id) {
      this.contexts.ensureLayoutReviewClosed(chatId);
      const before = this.contexts.savedState(chatId);
      if (before.summaries.length || before.archivedTurnIds.length) {
        const chat = this.chat(chatId);
        const turns = this.memoryTurnMembership(chatId);
        const preset = this.contextPreset(chat.settings.contextPresetId);
        const minTail = preset?.minTailTokens === undefined ? preset?.minTail ?? 0 : tokenTailTurns(
          this.sqlite.prepare<[string, number], { user: string; assistant: string }>(
            'SELECT user_text AS user, assistant_text AS assistant FROM turns WHERE chat_id = ? AND complete = 1 AND position < ? ORDER BY position DESC',
          ).iterate(chatId, turn.position), preset.minTailTokens);
        branches.push(this.layoutReview(chat, before, shortenedMemoryLayout(before, turns, minTail)));
      }
    }
    return { ...this.describeMemoryImpact(branches, ['delete-turn', chatId, turnId]), deletingLatest: turn.id === latest?.id };
  }
  turnDeletionMemoryImpact(expected: number, turnId: string, chatId = 'main') {
    return this.sqlite.transaction(() => {
      this.checkRevision(expected, chatId); this.ensureIdle(chatId);
      return this.turnDeletionMemoryReview(turnId, chatId).impact;
    })();
  }
  deleteTurn(expected: number, turnId: string, chatId = 'main', memoryImpactToken?: string) {
    this.sqlite.transaction(() => {
      this.checkRevision(expected, chatId); this.ensureIdle(chatId);
      const review = this.turnDeletionMemoryReview(turnId, chatId);
      assertMemoryImpact(review.impact, memoryImpactToken);
      this.applyMemoryLayoutReviews(review.branches);
      if (review.deletingLatest) this.regenerationDrafts.resetTarget(chatId);
      this.sqlite.prepare('DELETE FROM lore_operations WHERE chat_id = ? AND operation_id IN (SELECT id FROM generations WHERE chat_id = ? AND turn_id = ?)').run(chatId, chatId, turnId);
      if (!this.db.delete(schema.turns).where(and(eq(schema.turns.id, turnId), eq(schema.turns.chatId, chatId))).run().changes) throw new AppError(404, 'turn_not_found', message("errors.turn_not_found"));
      this.pictures.cleanup();
      this.resetLoreEpoch(chatId);
      this.bumpRevision(chatId);
    })();
  }
  close() {
    if (!this.sqlite.open) return;
    this.sqlite.prepare('DELETE FROM runtime_owner WHERE id = 1 AND token = ?').run(this.ownerToken); this.sqlite.close();
  }
}
