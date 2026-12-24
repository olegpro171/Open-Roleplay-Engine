import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { exportCharacter, exportPersona } from '../core/cards.js';
import { exportLorebook, tavernPositions } from '../core/lorebook-exchange.js';
import { normalizeLoreControls } from '../core/lorebook-controls.js';
import { CompatibilityNotices, hasDelimitedKeys } from '../core/lorebook-compatibility.js';
import { characterCardLimits } from '../shared/character-card-limits.js';
import { embeddedCharacterBook } from '../shared/character-metadata.js';
import type { ExchangeReview, LibrarySnapshot, Saved } from '../shared/library.js';
import { diagnosticMessage, message, type MessageKey } from '../shared/localization.js';
import { atAuthorNote, LOREBOOK_FILE_LIMIT, type Lorebook, type LoreDiagnostic } from '../shared/lorebook.js';

export const exportKind = z.enum(['personas', 'characters', 'prompts', 'contexts', 'lorebooks']);
export const exportOptions = z.strictObject({
  review: z.boolean().optional().describe('For characters and lorebooks, return {format, diagnostics, value}. Save only value as JSON. Omit for the plain export.'),
});
export const exportQuery = exportOptions.extend({
  review: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
});

function record<T>(items: Saved<T>[], id: string) {
  const item = items.find(item => item.id === id);
  if (!item) throw new AppError(404, 'item_not_found', message('errors.library_item_not_found'));
  const { id: _id, revision: _revision, ...data } = item;
  return data;
}

function reviewExport(format: ExchangeReview['format'], value: Record<string, unknown>, book: Lorebook | null, archive: boolean, picture = false): ExchangeReview {
  const diagnostics: LoreDiagnostic[] = [];
  const add = (code: string, key: MessageKey) => diagnostics.push({ code, ...diagnosticMessage(message(key)) });
  if (archive || book?.source) add('archive_omitted', 'exchange.archive');
  if (picture) add('picture_omitted', 'exchange.picture');
  if (format === 'chara_card_v2' && Buffer.byteLength(JSON.stringify(value)) > characterCardLimits.jsonBytes) {
    add('export_card_size', 'exchange.cardSize');
  }
  if (book) {
    const raw = format === 'world_info' ? value : embeddedCharacterBook(value).book;
    if (Buffer.byteLength(JSON.stringify(raw)) > LOREBOOK_FILE_LIMIT) add('export_book_size', 'exchange.bookSize');
    if (book.entries.length) add('world_settings', 'exchange.worldSettings');
    const notices = new CompatibilityNotices();
    for (const [index, saved] of book.entries.entries()) {
      const entry = normalizeLoreControls(saved);
      if (entry.placement === 'unplaced') notices.entry(index, 'export_unplaced', 'exchange.unplaced');
      else if (!tavernPositions.some(position => position === entry.placement)) notices.entry(index, 'export_placement', 'exchange.placement');
      if (!atAuthorNote(entry.placement) && entry.placement !== 'history' && entry.role && entry.role !== 'system') {
        notices.entry(index, 'export_role', 'exchange.role');
      }
      if (/^\s*@@/m.test(entry.content)) notices.entry(index, 'export_directives', 'exchange.directives');
      if (entry.useRegex || hasDelimitedKeys(entry)) {
        notices.entry(index, 'export_regex', 'exchange.regex');
      }
    }
    diagnostics.push(...notices.list());
  }
  return { format, value, diagnostics };
}

/** Capture the linked book and its character from the same library revision.
 * A review wraps the exact download, so accepting it never re-reads a newer edit. */
export function libraryExport(library: LibrarySnapshot, kind: z.infer<typeof exportKind>, id: string, review: boolean) {
  if (kind === 'characters') {
    const card = record(library.characters, id);
    const book = card.lorebookId ? record(library.lorebooks, card.lorebookId) : null;
    const value = exportCharacter(card, book);
    return review ? reviewExport('chara_card_v2', value, book, Boolean(card.source), library.characterPictures.some(p => p.characterId === id)) : value;
  }
  if (kind === 'lorebooks') {
    const book = record(library.lorebooks, id);
    const value = exportLorebook(book);
    return review ? reviewExport('world_info', value, book, false) : value;
  }
  if (kind === 'personas') return exportPersona(record(library.personas, id));
  return kind === 'prompts' ? record(library.prompts, id) : record(library.contexts, id);
}
