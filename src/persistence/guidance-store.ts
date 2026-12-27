import { createHash } from 'node:crypto';
import { z } from 'zod';
import { modelText } from '../core/model-text.js';
import { turnPictureKeys } from '../core/turn-pictures.js';
import { trimBoundaryNewlines } from '../shared/text.js';
import { AppError } from '../core/errors.js';
import { message, type LocalizedMessage } from '../shared/localization.js';
import { guideTextSchema, guidanceOutcomeSchema, guideVersionSchema, type EditedPart, type TurnEditCommand, type GuidanceOutcome } from '../shared/guidance.js';
import type { RequestPreview, TokenUsage } from '../shared/contracts.js';
import type { Store } from './store.js';

export function skippedEditReceipt(row: { command: string; result: string }) {
  if (!row.command.startsWith('turn-edit:')) return null;
  const [chatId] = z.tuple([z.string(), z.string()]).parse(JSON.parse(row.command.slice('turn-edit:'.length)));
  return { chatId, acceptedRevision: z.coerce.number().int().nonnegative().parse(row.result), guidanceStarted: false, guidanceId: null };
}

export class GuidanceStore {
  constructor(private store: Store) {}
  private get db() { return this.store.sqlite; }
  private latest(chat: string) {
    return z.object({ version: z.number(), text: guideTextSchema, session: z.string().nullable() }).parse(
      this.db.prepare('SELECT version,text,session FROM guidance_versions WHERE chat_id=? ORDER BY version DESC LIMIT 1').get(chat)
      ?? { version: 0, text: '', session: null });
  }
  text(chat: string) { return this.latest(chat).text; }
  history(chat: string, before: number) {
    return z.array(guideVersionSchema).parse(this.db.prepare(`SELECT version,kind,source,updated_at AS updatedAt
      FROM guidance_versions WHERE chat_id=? AND version<? ORDER BY version DESC LIMIT 40`).all(chat, before));
  }
  private versionText(chat: string, version: number) {
    if (version === 0) return '';
    const value = this.db.prepare('SELECT text FROM guidance_versions WHERE chat_id=? AND version=?').pluck().get(chat, version);
    if (value === undefined) throw new AppError(404, 'guide_missing', message('guidance.missing'));
    return guideTextSchema.parse(value);
  }
  compare(chat: string, version: number) {
    return { previous: this.versionText(chat, Math.max(0, version - 1)), text: this.versionText(chat, version) };
  }
  /** The caller owns a branch write transaction. Consecutive autosaves share one manual entry. */
  private append(chat: string, text: string, kind: 'manual'|'edit'|'restore', source: number | null, session: string | null) {
    const current = this.latest(chat);
    const date = new Date().toISOString();
    if (session && session === current.session) {
      this.db.prepare('UPDATE guidance_versions SET text=?,updated_at=? WHERE chat_id=? AND version=?').run(text, date, chat, current.version);
      return current.version;
    }
    const version = current.version + 1;
    this.db.prepare('INSERT INTO guidance_versions(chat_id,version,text,kind,source,session,updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(chat, version, text, kind, source, session, date);
    return version;
  }
  manual(chat: string, text: string, session: string) {
    this.append(chat, text, 'manual', null, session);
  }
  restore(chat: string, expected: number, version: number) {
    return this.db.transaction(() => {
      this.store.checkRevision(expected, chat);
      this.store.ensureIdle(chat);
      this.append(chat, this.versionText(chat, version), 'restore', version, null);
      return { revision: this.store.bumpRevision(chat) };
    })();
  }
  outcome(chat: string): GuidanceOutcome | undefined {
    // Test dismissal after selecting the latest attempt so older notices never resurface.
    const row = this.db.prepare(`SELECT id, status, result_version AS resultVersion FROM (
      SELECT id, status, result_version, notice_dismissed FROM guidance_operations
      WHERE chat_id=? ORDER BY rowid DESC LIMIT 1
    ) WHERE notice_dismissed=0`).get(chat);
    return row === undefined ? undefined : guidanceOutcomeSchema.parse(row);
  }
  dismissUpdate(chat: string, id: string) {
    return this.db.prepare(`UPDATE guidance_operations SET notice_dismissed=1
      WHERE chat_id=? AND id=? AND status='updated' AND notice_dismissed=0`).run(chat, id).changes > 0;
  }
  running(chat?: string) {
    return Boolean(chat ? this.db.prepare("SELECT 1 FROM guidance_operations WHERE status='running' AND chat_id=?").get(chat)
      : this.db.prepare("SELECT 1 FROM guidance_operations WHERE status='running'").get());
  }
  editReceipt(chat: string, requestId: string) {
    const operation = this.db.prepare<[string, string], { acceptedRevision: number }>(
      'SELECT source_revision AS acceptedRevision FROM guidance_operations WHERE chat_id=? AND id=?').get(chat, requestId);
    if (operation) return { ...operation, guidanceStarted: true, guidanceId: requestId };
    const row = this.db.prepare<[string], { command: string; result: string }>(
      'SELECT command, result FROM branch_commands WHERE id=?').get(requestId);
    const receipt = row && skippedEditReceipt(row);
    return receipt?.chatId === chat ? receipt : null;
  }
  editTurn(chat: string, turnId: string, part: EditedPart, input: TurnEditCommand, allowLearning = true, allowDelete = true) {
    // Keep existing assistant command receipts replayable across the change to automatic learning.
    const command = [turnId, input.revision, input.text];
    if (part === 'user') command.push(part);
    if (input.skipGuidance) command.push('skip-guidance');
    if (input.partRevision !== undefined) command.push('part-revision', input.partRevision);
    const fingerprint = createHash('sha256').update(JSON.stringify(command)).digest('hex');
    return this.db.transaction(() => {
      const prior = this.db.prepare('SELECT fingerprint FROM guidance_operations WHERE chat_id=? AND id=?').pluck().get(chat, input.requestId);
      if (prior !== undefined) {
        if (prior !== fingerprint) throw new AppError(409, 'request_id_conflict', message('errors.that_request_identity_was_already_used_for_a'));
        return null;
      }
      // Edits without a learning attempt need their own receipt, without creating a guidance notice.
      const receipt = 'turn-edit:' + JSON.stringify([chat, fingerprint]);
      if (this.store.branchReceipt(input.requestId, receipt) !== null) return null;
      if (!allowDelete && this.store.turnPictures.removesPictures(chat, turnId, part, input.text)) {
        throw new AppError(403, 'permission_denied', message('turn_pictures.permission'));
      }
      const saved = this.store.editPart(input.revision, turnId, part, input.text, chat, input.partRevision);
      const unchanged = saved.original === saved.text;
      const learn = !unchanged && allowLearning && !input.skipGuidance && this.store.authorNote(chat).settings.automaticGuidanceEnabled;
      // Picture-only edits advance source revisions but offer no new prose to learn from.
      if (!learn || (turnPictureKeys(saved.original).size > 0
          && trimBoundaryNewlines(modelText(saved.original)) === trimBoundaryNewlines(modelText(saved.text)))) {
        this.db.prepare('INSERT INTO branch_commands (id,command,result) VALUES (?,?,?)')
          .run(input.requestId, receipt, String(saved.revision));
        return unchanged ? null : { revision: saved.revision };
      }
      const guide = this.latest(chat);
      const ordinal = z.number().int().positive().parse(this.db.prepare(
        'SELECT COUNT(*) FROM turns WHERE chat_id=? AND position<=?').pluck().get(chat, saved.position));
      this.db.prepare(`INSERT INTO guidance_operations(chat_id,id,fingerprint,turn_id,ordinal,source_revision,guide_version,status)
        VALUES (?,?,?,?,?,?,?,'running')`).run(chat, input.requestId, fingerprint, turnId, ordinal, saved.revision, guide.version);
      return { revision: saved.revision, learning: { before: saved.original, after: saved.text, guide: guide.text } };
    })();
  }
  recordRequest(chat: string, id: string, request: RequestPreview) {
    this.db.prepare("UPDATE guidance_operations SET request=? WHERE chat_id=? AND id=? AND status='running'").run(JSON.stringify({ ...request, recordedAt: new Date().toISOString() }),chat,id);
  }
  finish(chat: string, id: string, status: 'failed' | 'cancelled' | 'interrupted' | 'succeeded', next: string | null = null, usage?: TokenUsage, requestError?: LocalizedMessage) {
    return this.db.transaction(() => {
      const row = z.object({ source_revision: z.number(), guide_version: z.number(), ordinal: z.number(), revision: z.number() }).optional().parse(
        this.db.prepare(`SELECT op.source_revision,op.guide_version,op.ordinal,c.revision FROM guidance_operations op
          JOIN chats c ON c.id=op.chat_id WHERE op.chat_id=? AND op.id=? AND op.status='running'`).get(chat,id));
      if (!row) return false;
      let outcome: GuidanceOutcome['status'] = status === 'succeeded' ? 'unchanged' : status;
      let version: number | null = null;
      if (status === 'succeeded') {
        const current = this.latest(chat);
        if (row.revision !== row.source_revision || current.version !== row.guide_version) outcome = 'stale';
        else if (next !== null && next !== current.text) {
          version = this.append(chat, guideTextSchema.parse(next), 'edit', row.ordinal, null);
          outcome = 'updated';
        }
      }
      const diagnostic = requestError ? JSON.stringify(requestError) : null;
      this.db.prepare(`UPDATE guidance_operations SET status=@outcome,result_version=@version,usage=COALESCE(@usage,usage),
        request=CASE WHEN @diagnostic IS NULL THEN request ELSE json_insert(request,'$.requestError',json(@diagnostic)) END
        WHERE chat_id=@chat AND id=@id`)
        .run({ outcome, version, usage: usage ? JSON.stringify(usage) : null, diagnostic, chat, id });
      this.store.bumpRevision(chat);
      return true;
    })();
  }
  recover() {
    const running = z.array(z.object({ chat_id: z.string(), id: z.string() })).parse(
      this.db.prepare("SELECT chat_id,id FROM guidance_operations WHERE status='running'").all());
    for (const row of running) this.finish(row.chat_id,row.id,'interrupted');
  }
}
