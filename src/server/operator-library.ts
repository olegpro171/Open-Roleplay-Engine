import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { connections, library } from '../persistence/schema.js';
import type { Store } from '../persistence/store.js';
import { contextPresetSchema } from '../shared/context.js';
import { connectionRecordSchema, revisionSchema } from '../shared/contracts.js';
import { removedParameterNamesSchema } from '../shared/connection-parameters.js';
import {
  libraryApiKeySchema, libraryCharacterSchema, libraryCommandSchema, libraryPersonaSchema, librarySaveRequestLimit, promptBlockSchema, promptSchema,
  readCharacterAlternateGreetings, type LibraryKind, type PromptBlock,
} from '../shared/library.js';
import { message } from '../shared/localization.js';
import { loreEntrySchema, lorebookSchema, newLoreEntry, type LoreEntry } from '../shared/lorebook.js';
import { memoryImpactTokenSchema } from '../shared/memory-cleanup.js';
import type { Action } from './operator-actions.js';

const libraryRevision = revisionSchema.describe('Library revision from list_library, the enclosing list/get result or the last successful edit.');
const identity = z.string().min(1).max(100);
const position = z.number().int().min(1).describe('One-based position in the resulting list.');
const page = {
  offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(25),
  detail: z.enum(['compact', 'full']).default('compact'),
};
const listItems = z.strictObject({ ...page, query: z.string().max(256).optional() });
const entryFields = loreEntrySchema.omit({ id: true, source: true, externalId: true, activationRevision: true }).partial();
const entryKey = z.strictObject({ entryId: identity });
const entryTarget = entryKey.extend({
  revision: z.string().regex(/^[a-f0-9]{64}$/).describe('Entry revision returned on the entry itself by get_lorebook_entry or list_lorebook_entries.'),
});
const createEntry = z.strictObject({ revision: libraryRevision, entry: entryFields });
const updateEntry = entryTarget.extend({ changes: entryFields });

const blockKey = z.strictObject({ blockId: identity });
const blockTarget = blockKey.extend({ revision: libraryRevision });
const textBlock = z.strictObject(promptBlockSchema.options[0].shape).omit({ id: true });
const markerBlock = z.strictObject(promptBlockSchema.options[1].shape).omit({ id: true });
const createBlock = z.strictObject({ revision: libraryRevision, position: position.optional(), block: z.discriminatedUnion('kind', [textBlock, markerBlock]) });
const updateBlock = blockTarget.extend({
  changes: z.union([textBlock.omit({ kind: true }).partial(), markerBlock.omit({ kind: true }).partial()]),
});
const moveBlock = blockTarget.extend({ position });
const greeting = z.strictObject({ revision: libraryRevision, text: libraryCharacterSchema.shape.first_mes });
const editGreeting = greeting.extend({ position });
const deleteGreeting = z.strictObject({ revision: libraryRevision, position });

const patchBase = { revision: libraryRevision };
// Zod applies a field's default even inside partial(). Only a full preset
// should fill in a missing repair prompt, never an unrelated edit.
const contextChanges = contextPresetSchema.extend({ repairPrompt: contextPresetSchema.shape.repairPrompt.removeDefault() }).partial();
const connectionChanges = z.strictObject({
  ...connectionRecordSchema.shape, maxOutputTokens: connectionRecordSchema.shape.maxOutputTokens.removeDefault(),
}).omit({ requestUsage: true }).partial().extend({
  pricing: connectionRecordSchema.shape.pricing.nullable(),
  modelWindowReport: connectionRecordSchema.shape.modelWindowReport.nullable(),
  reasoningReport: connectionRecordSchema.shape.reasoningReport.nullable(),
});
export const patchRecord = z.discriminatedUnion('kind', [
  z.strictObject({ ...patchBase, kind: z.literal('characters'), changes: libraryCharacterSchema.omit({ source: true, metadata: true, alternate_greetings: true }).partial() }),
  z.strictObject({ ...patchBase, kind: z.literal('personas'), changes: libraryPersonaSchema.partial() }),
  z.strictObject({ ...patchBase, kind: z.literal('prompts'), changes: z.strictObject(promptSchema.shape).omit({ blocks: true }).partial() }),
  z.strictObject({ ...patchBase, kind: z.literal('lorebooks'), changes: z.strictObject(lorebookSchema.shape).omit({ entries: true, source: true }).partial() }),
  z.strictObject({ ...patchBase, kind: z.literal('contexts'), changes: contextChanges, memoryImpactToken: memoryImpactTokenSchema.optional() }),
  z.strictObject({
    ...patchBase, kind: z.literal('connections'), changes: connectionChanges, apiKey: libraryApiKeySchema,
    removeCustomParameters: removedParameterNamesSchema.optional(),
  }).refine(patch => !patch.removeCustomParameters?.some(key => Object.hasOwn(patch.changes.customParameters ?? {}, key)), {
    path: ['removeCustomParameters'], message: 'A parameter cannot be set and removed in the same patch.',
  }),
]);

function action(method: Action['method'], input: z.ZodType): Action {
  return { method, input, path: '/operator/library/:id' };
}

export const libraryActions: Record<string, Record<string, Action>> = {
  ore_read: {
    list_lorebook_entries: action('GET', listItems), get_lorebook_entry: action('GET', entryKey),
    list_prompt_blocks: action('GET', listItems), get_prompt_block: action('GET', blockKey),
    list_alternate_greetings: action('GET', listItems),
  },
  ore_edit: {
    patch_record: action('PATCH', patchRecord),
    create_lorebook_entry: action('POST', createEntry), update_lorebook_entry: action('PATCH', updateEntry),
    create_prompt_block: action('POST', createBlock), update_prompt_block: action('PATCH', updateBlock), move_prompt_block: action('PATCH', moveBlock),
    append_alternate_greeting: action('POST', greeting), update_alternate_greeting: action('PATCH', editGreeting),
  },
  ore_delete: {
    delete_lorebook_entry: action('DELETE', entryTarget), delete_prompt_block: action('DELETE', blockTarget),
    delete_alternate_greeting: action('DELETE', deleteGreeting),
  },
};

function missing(): never {
  throw new AppError(404, 'item_not_found', message('errors.library_item_not_found'));
}

function recordData(store: Store, kind: LibraryKind, id: string) {
  if (kind === 'connections') return store.db.select({ settings: connections.settings }).from(connections)
    .where(eq(connections.id, id)).get()?.settings ?? missing();
  return store.db.select({ data: library.data }).from(library).where(and(eq(library.id, id), eq(library.kind, kind))).get()?.data ?? missing();
}

// The original whole-record command and the targeted delete actions have
// the same permission boundary. Greetings have positions, not stable IDs.
export function removesLibraryItems(store: Store, id: string, input: Record<string, unknown>) {
  if (input.kind !== 'characters' && input.kind !== 'lorebooks' && input.kind !== 'prompts') return false;
  const parsed = libraryCommandSchema.safeParse(input);
  if (!parsed.success) return false; // Rejected by the HTTP command parser.
  const next = parsed.data;
  function removed(before: {id: string}[], after: {id: string}[]) {
    const kept = new Set(after.map(item => item.id));
    return before.some(item => !kept.has(item.id));
  }
  if (next.kind === 'prompts') return removed(promptSchema.parse(recordData(store, next.kind, id)).blocks, next.data.blocks);
  if (next.kind === 'lorebooks') return removed(lorebookSchema.parse(recordData(store, next.kind, id)).entries, next.data.entries);
  if (next.kind === 'characters') {
    const card = libraryCharacterSchema.parse(recordData(store, next.kind, id));
    const old = readCharacterAlternateGreetings(card);
    const proposed = readCharacterAlternateGreetings({ ...next.data, source: next.data.source ?? card.source, alternate_greetings: next.data.alternate_greetings ?? card.alternate_greetings });
    return old.success && (!proposed.success || old.data.length > proposed.data.length);
  }
  return false;
}

// Activation revisions omit editorial changes. Hash every editable field plus
// the activation revision, excluding imported source bookkeeping that may be
// normalized by saving a different entry in the same book.
function entryView({ source: _source, activationRevision = 0, ...fields }: LoreEntry) {
  const entry = { ...fields, activationRevision };
  return { ...entry, revision: createHash('sha256').update(JSON.stringify(entry)).digest('hex') };
}

function blockView(block: PromptBlock, index: number, full: boolean) {
  return { position: index + 1, ...(full ? block : {
    id: block.id, kind: block.kind, name: block.name, role: block.role, enabled: block.enabled,
    impersonate: block.impersonate, ...(block.kind === 'marker' && { marker: block.marker }),
  }) };
}

function list<T, U>(items: T[], input: z.infer<typeof listItems>, searchable: (item: T) => string[], view: (item: T, index: number, full: boolean) => U) {
  const query = input.query?.toLowerCase();
  const page: U[] = [];
  let total = 0;
  items.forEach((item, index) => {
    if (query && !searchable(item).some(text => text.toLowerCase().includes(query))) return;
    if (total++ >= input.offset && page.length < input.limit) page.push(view(item, index, input.detail === 'full'));
  });
  const next = input.offset + page.length;
  return { total, nextOffset: next < total ? next : null, items: page };
}

type Arguments = { id?: string; input: Record<string, unknown> };

export function executeLibrary(store: Store, name: string, args: Arguments) {
  if (!Object.values(libraryActions).some(group => Object.hasOwn(group, name))) missing();
  const id = identity.parse(args.id);
  const input = args.input;
  // Revision checks, read-modify-write and returning the committed identities
  // share one SQLite snapshot, including edits made via the web interface.
  return store.sqlite.transaction(() => {
    const revision = store.libraryRevision();
    const info = { id, revision };
    function save(kind: LibraryKind, expected: number, data: unknown, extra?: { apiKey?: string; memoryImpactToken?: string }) {
      const command = libraryCommandSchema.parse({ kind, revision: expected, data, ...extra });
      // A sequence of small patches must still leave an editable record.
      // Character saves have a separate record bound enforced in the store.
      if (kind !== 'characters' && Buffer.byteLength(JSON.stringify(command)) > librarySaveRequestLimit) {
        throw new AppError(413, 'request_failed', message('errors.request_could_not_be_completed'));
      }
      store.saveLibrary(expected, command.kind, command.data, id, command.kind === 'connections' ? command.apiKey : undefined,
        undefined, command.kind === 'contexts' ? command.memoryImpactToken : undefined);
      const table = kind === 'connections' ? connections : library;
      const row = store.db.select({ revision: table.revision }).from(table).where(eq(table.id, id)).get() ?? missing();
      const current = store.libraryRevision();
      return { id, revision: current, libraryRevision: current, recordRevision: row.revision };
    }

    if (name === 'patch_record') {
      const patch = patchRecord.parse(input);
      const saved = recordData(store, patch.kind, id);
      if (patch.kind === 'prompts') {
        const prompt = promptSchema.parse(saved);
        const changes = patch.changes;
        return save(patch.kind, patch.revision, {
          ...prompt, ...changes,
          ...(changes.regenerationInstructions && {
            regenerationInstructions: { ...prompt.regenerationInstructions, ...changes.regenerationInstructions },
          }),
        });
      }
      if (patch.kind === 'connections') {
        const current = connectionRecordSchema.parse(saved);
        const customParameters = { ...current.customParameters, ...patch.changes.customParameters };
        for (const key of patch.removeCustomParameters ?? []) delete customParameters[key];
        const data = { ...current, ...patch.changes, customParameters };
        if ('reasoningReport' in data && (!data.reasoningReport || data.reasoningReport.accountId !== data.chatgptAccountId
          || data.reasoningReport.model !== data.model)) delete data.reasoningReport;
        if ('pricing' in data && data.pricing === null) delete data.pricing;
        if ('modelWindowReport' in data && data.modelWindowReport === null) delete data.modelWindowReport;
        return save(patch.kind, patch.revision, data, { apiKey: patch.apiKey });
      }
      return save(patch.kind, patch.revision, { ...saved, ...patch.changes },
        patch.kind === 'contexts' ? { memoryImpactToken: patch.memoryImpactToken } : undefined);
    }

    if (name === 'list_lorebook_entries' || name.endsWith('_lorebook_entry')) {
      const book = () => lorebookSchema.parse(recordData(store, 'lorebooks', id));
      const current = book();
      const find = (entryId: string) => current.entries.find(item => item.id === entryId) ?? missing();
      if (name === 'list_lorebook_entries') {
        const { items, ...page } = list(current.entries, listItems.parse(input),
          entry => [entry.name, entry.comment, entry.content, ...entry.keys, ...entry.secondaryKeys],
          (entry, _index, full) => {
            const view = entryView(entry);
            const { id, name, enabled, placement, revision } = view;
            return full ? view : { id, name, enabled, placement, revision };
          });
        return { ...info, ...page, entries: items };
      }
      if (name === 'get_lorebook_entry') return { ...info, entry: entryView(find(entryKey.parse(input).entryId)) };
      let entryId: string;
      let expected = revision;
      if (name === 'create_lorebook_entry') {
        const command = createEntry.parse(input);
        entryId = randomUUID();
        current.entries.push({ ...newLoreEntry(entryId), ...command.entry });
        expected = command.revision;
      } else {
        const target = (name === 'update_lorebook_entry' ? updateEntry : entryTarget).parse(input);
        entryId = target.entryId;
        const item = find(entryId);
        if (entryView(item).revision !== target.revision) {
          throw new AppError(409, 'revision_conflict', message('errors.the_library_changed_on_another_device_reopen_the'));
        }
        if ('changes' in target) Object.assign(item, target.changes);
        else if (name === 'delete_lorebook_entry') current.entries.splice(current.entries.indexOf(item), 1);
        else missing();
      }
      const result = save('lorebooks', expected, current);
      const saved = book().entries.find(item => item.id === entryId);
      return { ...result, entryId, entryRevision: saved ? entryView(saved).revision : null };
    }

    if (name.endsWith('_prompt_block') || name === 'list_prompt_blocks') {
      const preset = promptSchema.parse(recordData(store, 'prompts', id));
      const blocks = preset.blocks;
      if (name === 'list_prompt_blocks') {
        const { items, ...page } = list(blocks, listItems.parse(input),
          block => [block.name, block.kind === 'text' ? block.text : block.marker], blockView);
        return { ...info, ...page, blocks: items };
      }
      const add = name === 'create_prompt_block' ? createBlock.parse(input) : null;
      const blockId = add ? randomUUID() : identity.parse(input.blockId);
      const index = blocks.findIndex(item => item.id === blockId);
      if (!add && index < 0) missing();
      if (name === 'get_prompt_block') {
        blockKey.parse(input);
        return { ...info, block: blockView(blocks[index], index, true) };
      }
      function insert(block: PromptBlock, at = blocks.length + 1) {
        blocks.splice(position.max(blocks.length + 1).parse(at) - 1, 0, block);
      }
      if (add) insert(promptBlockSchema.parse({ ...add.block, id: blockId }), add.position);
      else if (name === 'update_prompt_block') Object.assign(blocks[index], updateBlock.parse(input).changes);
      else if (name === 'move_prompt_block') insert(blocks.splice(index, 1)[0], moveBlock.parse(input).position);
      else if (name === 'delete_prompt_block') {
        blockTarget.parse(input);
        blocks.splice(index, 1);
      } else missing();
      const result = save('prompts', libraryRevision.parse(input.revision), preset);
      return { ...result, blockId, position: blocks.findIndex(item => item.id === blockId) + 1 || null };
    }

    const card = libraryCharacterSchema.parse(recordData(store, 'characters', id));
    const alternate = readCharacterAlternateGreetings(card);
    if (!alternate.success) throw alternate.error;
    const greetings = alternate.data;
    if (name === 'list_alternate_greetings') {
      const { items, ...page } = list(greetings, listItems.parse(input), text => [text],
        (text, index, full) => ({ position: index + 1, text: full ? text : text.slice(0, 160), length: text.length }));
      return { ...info, ...page, greetings: items };
    }
    const add = name === 'append_alternate_greeting';
    const command = (add ? greeting : name === 'delete_alternate_greeting' ? deleteGreeting : editGreeting).parse(input);
    const at = add ? greetings.length + 1 : position.max(greetings.length).parse(input.position);
    if (name === 'delete_alternate_greeting') greetings.splice(at - 1, 1);
    else greetings[at - 1] = greeting.shape.text.parse(input.text);
    return { ...save('characters', command.revision, { ...card, alternate_greetings: greetings }), position: at };
  })();
}
