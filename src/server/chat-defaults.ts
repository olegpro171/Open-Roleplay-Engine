import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import { chatDefaultCommandSchema, chatDefaultsSchema, chatDefaultsStatusSchema, initialChatDefaults, legacyChatPolicy, type ChatDefaultsStatus } from '../shared/chat-defaults.js';
import type { Store } from '../persistence/store.js';

const savedSchema = z.discriminatedUnion('version', [
  chatDefaultsStatusSchema.extend({
    version: z.union([z.literal(1), z.literal(2)]),
    settings: chatDefaultsSchema.required({ prompts: true, contexts: true }),
  }),
  chatDefaultsStatusSchema.extend({ version: z.literal(3) }),
]);

export class ChatDefaultsSettings {
  constructor(private file: string) {}

  initialize() {
    if (!existsSync(this.file)) this.persist(initialChatDefaults);
  }

  private pending = false;
  private get journal() { return this.file + '.pending-deletion'; }

  stageReplacement(kind: 'contexts' | 'prompts', replacement: string, requestId: string, fingerprint: string) {
    const current = this.status();
    const next = { revision: current.revision + 1, settings: { ...current.settings, [kind]: replacement } };
    this.write(this.journal, { requestId, fingerprint, next });
    this.pending = true;
  }

  // The SQLite receipt decides which side of an interrupted cross-file commit survived.
  recoverReplacement(store: Store, startup = false) {
    if (!this.pending && !(startup && existsSync(this.journal))) return;
    this.pending = true;
    const intent = z.object({ requestId: z.string().uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      next: chatDefaultsStatusSchema }).parse(JSON.parse(readFileSync(this.journal, 'utf8')));
    if (store.sqlite.prepare('SELECT 1 FROM lore_commands WHERE request_id = ? AND command = ?').get(intent.requestId, intent.fingerprint)) {
      this.persist(intent.next);
    }
    unlinkSync(this.journal);
    this.pending = false;
  }

  status(): ChatDefaultsStatus {
    try {
      const saved = savedSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      return { revision: saved.revision, settings: saved.settings };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return { revision: 0, settings: { connections: null, ...legacyChatPolicy } };
      }
      const failure = new AppError(500, 'chat_defaults_unavailable', message('errors.chat_defaults_unavailable'));
      failure.cause = error;
      throw failure;
    }
  }

  save(value: unknown, store: Store): ChatDefaultsStatus {
    this.recoverReplacement(store);
    const input = chatDefaultCommandSchema.parse(value);
    const current = this.status();
    if (input.revision !== current.revision || ('kind' in input && input.libraryRevision !== store.libraryRevision())) {
      throw new AppError(409, 'chat_defaults_conflict', message('errors.chat_defaults_conflict'));
    }
    const settings = { ...current.settings };
    if ('kind' in input) {
      if (input.id !== null && !store.libraries()[input.kind].some(item => item.id === input.id)) {
        throw new AppError(404, 'item_not_found', message('errors.library_item_not_found'));
      }
      if (settings[input.kind] === input.id) return current;
      settings[input.kind] = input.id;
    } else {
      if (settings.targetInputTokens === input.policy.targetInputTokens && settings.memoryMode === input.policy.memoryMode
        && settings.cacheInputLimit === input.policy.cacheInputLimit) return current;
      settings.cacheInputLimit = input.policy.cacheInputLimit;
      Object.assign(settings, input.policy);
    }
    const next = { revision: current.revision + 1, settings };
    this.persist(next);
    return next;
  }

  private persist(next: ChatDefaultsStatus) {
    const { settings } = next;
    const { memoryMode, targetInputTokens, ...bookmarks } = settings;
    // The original policy needs no new storage fields. Bookmark-only changes
    // should remain readable by an installation rolling back to version 1.
    const saveLegacy = settings.cacheInputLimit === undefined && memoryMode === legacyChatPolicy.memoryMode && targetInputTokens === legacyChatPolicy.targetInputTokens;
    const automatic = bookmarks.prompts === undefined || bookmarks.contexts === undefined;
    const saved = automatic ? { version: 3, ...next } : saveLegacy
      ? { version: 1, revision: next.revision, settings: bookmarks } : { version: 2, ...next };
    this.write(this.file, saved);
  }

  private write(file: string, saved: unknown) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      try {
        writeFileSync(temporary, JSON.stringify(saved), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
    } catch (error) {
      const failure = new AppError(500, 'chat_defaults_save_failed', message('errors.chat_defaults_save_failed'));
      failure.cause = error;
      throw failure;
    }
  }
}
