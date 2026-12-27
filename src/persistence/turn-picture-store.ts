import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { turnPictureKeys } from '../core/turn-pictures.js';
import type { EditedPart } from '../shared/guidance.js';
import { trimBoundaryNewlines } from '../shared/text.js';
import { revisionSchema } from '../shared/contracts.js';
import { message } from '../shared/localization.js';
import type { AttachTurnPictures } from '../shared/turn-pictures.js';
import { datasetEpoch } from './backup-store.js';
import type { PreparedPicture } from './picture-data.js';
import { savePictureAsset } from './picture-store.js';
import type { Store } from './store.js';

const resultSchema = z.strictObject({ revision: revisionSchema, partRevision: revisionSchema, keys: z.array(z.uuid()).min(1) });
const prefix = (epoch: string) => `turn-pictures:${epoch}:`;
export function pictureReceipt(epoch: string, command: string, result: string) {
  return command.startsWith(prefix(epoch)) ? resultSchema.parse(JSON.parse(result)) : null;
}

export class TurnPictureStore {
  constructor(private readonly store: Store) {}
  private get db() { return this.store.sqlite; }

  private command(chat: string, turn: string, input: AttachTurnPictures, digests: string[]) {
    const payload = [chat, turn, input.revision, input.part, input.partRevision, input.variantId, digests];
    return prefix(datasetEpoch(this.db)) + createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  receipt(chat: string, turn: string, input: AttachTurnPictures, digests: string[]) {
    const saved = this.store.branchReceipt(input.requestId, this.command(chat, turn, input, digests));
    return saved === null ? null : resultSchema.parse(JSON.parse(saved));
  }

  checkTarget(chat: string, turn: string, input: AttachTurnPictures) {
    this.store.checkRevision(input.revision, chat);
    this.store.ensureIdle(chat);
    const row = this.db.prepare<[string, string], {
      user_revision: number; has_user_text: number; assistant_revision: number;
      selected_variant_id: string | null; complete: number;
    }>(`SELECT user_revision, user_text <> '' AS has_user_text, assistant_revision, selected_variant_id, complete
        FROM turns WHERE chat_id=? AND id=?`).get(chat, turn);
    if (!row) throw new AppError(404, 'turn_not_found', message('errors.turn_not_found'));
    const player = input.part === 'user';
    if (player && !row.has_user_text && !row.user_revision) throw new AppError(404, 'turn_not_found', message('errors.turn_not_found'));
    if (!player && (!row.complete || !row.selected_variant_id)) {
      throw new AppError(409, 'pending_response', message('errors.a_pending_response_cannot_be_completed_by_editing'));
    }
    if (input.variantId !== (player ? null : row.selected_variant_id)
        || input.partRevision !== (player ? row.user_revision : row.assistant_revision)) {
      throw new AppError(409, 'turn_edit_conflict', message('turn_pictures.stale'));
    }
  }

  attach(chat: string, turn: string, input: AttachTurnPictures, pictures: PreparedPicture[]) {
    const digests = pictures.map(picture => picture.digest);
    return this.db.transaction(() => {
      const previous = this.receipt(chat, turn, input, digests);
      if (previous) return previous;
      this.checkTarget(chat, turn, input);
      const keys = pictures.map(() => randomUUID());
      const { revision, partRevision } = this.store.editPart(input.revision, turn, input.part, { appendPictures: keys }, chat, input.partRevision);
      const insert = this.db.prepare('INSERT INTO turn_picture_refs(turn_id,variant_id,key,asset_id) VALUES (?,?,?,?)');
      pictures.forEach((picture, index) => insert.run(turn, input.variantId, keys[index], savePictureAsset(this.db, picture)));
      const result = resultSchema.parse({ revision, partRevision, keys });
      this.db.prepare('INSERT INTO branch_commands(id,command,result) VALUES (?,?,?)')
        .run(input.requestId, this.command(chat, turn, input, digests), JSON.stringify(result));
      return result;
    }).immediate();
  }

  list(chat: string, turn: string) {
    if (!this.db.prepare('SELECT 1 FROM turns WHERE chat_id=? AND id=?').get(chat, turn)) {
      throw new AppError(404, 'turn_not_found', message('errors.turn_not_found'));
    }
    return this.db.prepare<[string], { variantId: string | null; key: string }>(
      'SELECT variant_id AS variantId, key FROM turn_picture_refs WHERE turn_id=? ORDER BY rowid').all(turn);
  }

  preview(chat: string, turn: string, variant: string | null, key: string) {
    const row = this.db.prepare<[string, string, string | null, string], { preview: Buffer }>(
      `SELECT a.preview FROM turn_picture_refs r JOIN turns t ON r.turn_id=t.id
       JOIN picture_assets a ON a.id=r.asset_id WHERE t.chat_id=? AND r.turn_id=? AND r.variant_id IS ? AND r.key=?`)
      .get(chat, turn, variant, key);
    if (!row) throw new AppError(404, 'picture_not_found', message('errors.this_picture_is_no_longer_available_refresh_the'));
    return row.preview;
  }

  removesPictures(chat: string, turnId: string, part: EditedPart, text: string) {
    const refs = this.db.prepare<[string, string, EditedPart], { key: string }>(`
      SELECT p.key FROM turn_picture_refs p JOIN turns t ON t.id=p.turn_id
      WHERE t.chat_id=? AND t.id=? AND p.variant_id IS CASE WHEN ?='assistant' THEN t.selected_variant_id ELSE NULL END
    `).all(chat, turnId, part);
    if (!refs.length) return false;
    const retained = turnPictureKeys(trimBoundaryNewlines(text));
    return refs.some(ref => !retained.has(ref.key));
  }

  /** Only the upload command can bind new keys. Unlinked imported text stays inert. */
  reconcile(turn: string, variant: string | null, before: string, after: string) {
    if (!this.db.inTransaction) throw new Error('Picture edits require a transaction.');
    const previous = turnPictureKeys(before);
    const retained = turnPictureKeys(after);
    for (const key of retained) {
      if (!previous.has(key)) throw new AppError(422, 'turn_picture_missing', message('turn_pictures.missing'));
    }
    if (previous.size === retained.size) return;
    const remove = this.db.prepare('DELETE FROM turn_picture_refs WHERE turn_id=? AND variant_id IS ? AND key=?');
    for (const key of previous) if (!retained.has(key)) remove.run(turn, variant, key);
    this.store.pictures.cleanup();
  }

  copyContinuation(turn: string, source: string, destination: string, text: string) {
    if (!this.db.inTransaction) throw new Error('Picture copies require a transaction.');
    const keys = turnPictureKeys(text);
    if (!keys.size) return;
    const copy = this.db.prepare(`INSERT INTO turn_picture_refs(turn_id,variant_id,key,asset_id)
      SELECT turn_id,?,key,asset_id FROM turn_picture_refs WHERE turn_id=? AND variant_id=? AND key=?`);
    for (const key of keys) copy.run(destination, turn, source, key);
  }
}
