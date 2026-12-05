import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import { chatDefaultCommandSchema, chatDefaultPolicySchema, chatDefaultsSchema, chatDefaultsStatusSchema, defaultChatPolicy, initialChatDefaults, type ChatDefaultsStatus } from '../shared/chat-defaults.js';
import type { Store } from '../persistence/store.js';

const savedSchema = chatDefaultsStatusSchema.extend({ version: z.union([z.literal(1), z.literal(2)]) }).strict();

export class ChatDefaultsSettings {
  constructor(private file: string) {}

  status(): ChatDefaultsStatus {
    try {
      const saved = savedSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      return { revision: saved.revision, settings: saved.version === 1 ? { ...defaultChatPolicy, ...saved.settings } : saved.settings };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return structuredClone(initialChatDefaults);
      const failure = new AppError(500, 'chat_defaults_unavailable', message('errors.chat_defaults_unavailable'));
      failure.cause = error;
      throw failure;
    }
  }

  save(value: unknown, store: Store): ChatDefaultsStatus {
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
      if (settings.targetInputTokens === input.policy.targetInputTokens && settings.memoryMode === input.policy.memoryMode) return current;
      Object.assign(settings, input.policy);
    }
    const next = { revision: current.revision + 1, settings };
    const { memoryMode, targetInputTokens, ...bookmarks } = settings;
    // The original policy needs no new storage fields. Bookmark-only changes
    // should remain readable by an installation rolling back to version 1.
    const saveLegacy = memoryMode === defaultChatPolicy.memoryMode && targetInputTokens === defaultChatPolicy.targetInputTokens;
    const saved = saveLegacy ? { version: 1, revision: next.revision, settings: bookmarks } : { version: 2, ...next };
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      try {
        writeFileSync(temporary, JSON.stringify(saved), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, this.file);
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
    } catch (error) {
      const failure = new AppError(500, 'chat_defaults_save_failed', message('errors.chat_defaults_save_failed'));
      failure.cause = error;
      throw failure;
    }
    return next;
  }
}
