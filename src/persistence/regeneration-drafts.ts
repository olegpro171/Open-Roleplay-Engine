import { desc, eq, sql } from 'drizzle-orm';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import type { RegenerationDraft, RegenerationDraftSave } from '../shared/regeneration-draft.js';
import { chats, regenerationDrafts, turns } from './schema.js';
import type { Store } from './store.js';

export class RegenerationDraftStore {
  constructor(private store: Store) {}

  read(chatId: string): RegenerationDraft {
    const row = this.store.db.select({
      revision: regenerationDrafts.revision, targetRevision: regenerationDrafts.targetRevision, text: regenerationDrafts.text,
    }).from(chats).leftJoin(regenerationDrafts, eq(chats.id, regenerationDrafts.chatId)).where(eq(chats.id, chatId)).get();
    if (!row) throw new AppError(404, 'chat_not_found', message('errors.chat_not_found'));
    const latest = this.store.db.select({ id: turns.id, complete: turns.complete }).from(turns)
      .where(eq(turns.chatId, chatId)).orderBy(desc(turns.position)).limit(1).get();
    return {
      turnId: latest?.complete ? latest.id : null,
      revision: row.revision ?? 0, targetRevision: row.targetRevision ?? 0, text: row.text ?? '',
    };
  }

  save(chatId: string, input: RegenerationDraftSave) {
    return this.store.sqlite.transaction(() => {
      const current = this.read(chatId);
      const sameTarget = current.turnId === input.turnId && input.baseRevision >= current.targetRevision;
      const alreadySaved = input.baseRevision <= current.revision && input.text === current.text;
      if (!sameTarget || (!alreadySaved && current.revision !== input.baseRevision)) {
        throw new AppError(409, 'regeneration_draft_changed', message('regenerate.draft_changed'));
      }
      if (alreadySaved) return { draft: current, changed: false };
      const values = { revision: current.revision + 1, text: input.text };
      this.store.db.insert(regenerationDrafts).values({ chatId, targetRevision: current.targetRevision, ...values })
        .onConflictDoUpdate({ target: regenerationDrafts.chatId, set: values }).run();
      return { draft: { ...current, ...values }, changed: true };
    })();
  }

  // Commit with the turn change, even if no text has reached the server yet.
  // After Send then Delete the same turn ID can be latest again, but its old saves must stay obsolete.
  resetTarget(chatId: string) {
    const next = sql`${regenerationDrafts.revision} + 1`;
    this.store.db.insert(regenerationDrafts).values({ chatId, revision: 1, targetRevision: 1, text: '' })
      .onConflictDoUpdate({ target: regenerationDrafts.chatId, set: { revision: next, targetRevision: next, text: '' } }).run();
  }
}
