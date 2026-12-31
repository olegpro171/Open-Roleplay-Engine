import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { searchBranch } from '../persistence/branch-search.js';
import { storyRows } from '../persistence/operator-branch.js';
import type { Store } from '../persistence/store.js';
import { filteredSearchSchema, type BranchSearchPage } from '../shared/branch-search.js';
import { generationIdentitySchema as identity } from '../shared/contracts.js';
import { cardInstructionFields, readCardInstruction, readCharacterDepthPrompt } from '../shared/card-instructions.js';
import { readCharacterAlternateGreetings } from '../shared/library.js';
import { recordsByKind } from '../persistence/library-reads.js';
import { message } from '../shared/localization.js';
import type { BranchRegexSearch } from './branch-search-work.js';

const nearby = z.number().int().min(0).max(10).default(0);
export const operatorSearch = filteredSearchSchema.safeExtend({
  detail: z.enum(['compact', 'full']).default('compact'),
  contextBefore: nearby, contextAfter: nearby,
  branches: z.array(identity).max(12).optional().describe('Additional branches of the same chat. Offset applies per branch.'),
}).refine(q => !(q.variantsOnly && q.part === 'user'), 'Alternative responses are assistant messages.');

function surrounding(store: Store, chatId: string, page: BranchSearchPage, before: number, after: number) {
  if (!before && !after) return undefined;
  // Overlapping result windows share the same saved prose. For a summary
  // return context outside its coverage, never expand an entire archive.
  const ordinals = new Set<number>();
  for (const hit of page.hits) {
    if (!hit.firstTurn) continue;
    for (let n = Math.max(1, hit.firstTurn - before); n < hit.firstTurn; n++) ordinals.add(n);
    if (hit.kind === 'turn') ordinals.add(hit.firstTurn);
    for (let n = hit.lastTurn + 1; n <= Math.min(page.totalTurns, hit.lastTurn + after); n++) ordinals.add(n);
  }
  // Fetch each contiguous window once, with the same selection checks as Story.
  const ranges: { start: number; end: number }[] = [];
  for (const ordinal of [...ordinals].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last.end + 1 === ordinal) last.end = ordinal;
    else ranges.push({ start: ordinal, end: ordinal });
  }
  return ranges.flatMap(({ start, end }) => storyRows(store, chatId, start - 1, end - start + 1)
    .map(({ id, user, assistant }, index) => ({ ordinal: start + index, id, user, assistant })));
}

export async function searchStories(store: Store, regex: BranchRegexSearch, chatId: string, input: unknown, signal: AbortSignal) {
  const { branches, detail, contextBefore, contextAfter, ...options } = operatorSearch.parse(input);
  const ids = [...new Set([chatId, ...branches ?? []])];
  const group = store.sqlite.prepare<[string], { groupId: string }>('SELECT group_id AS groupId FROM chats WHERE id=?');
  const owner = group.get(chatId)?.groupId;
  if (ids.some(id => id !== chatId && (!owner || group.get(id)?.groupId !== owner))) {
    throw new AppError(404, 'branch_not_found', message('errors.chat_not_found'));
  }
  const scope = options.scope === 'all' && (options.part || options.variantsOnly) ? 'turns'
    : options.scope === 'all' && options.level ? 'summaries' : options.scope;
  const results = [];
  for (const id of ids) {
    const query = { ...options, scope, revision: id === chatId ? options.revision : undefined };
    const page = query.regex && query.query ? await regex.read(store.sqlite, id, query, signal) : searchBranch(store.sqlite, id, query);
    store.checkRevision(page.revision, id);
    const { map, summarySpans, ...compact } = page;
    results.push({ chatId: id, ...compact, ...(detail === 'full' && { map, summarySpans }),
      context: surrounding(store, id, page, contextBefore, contextAfter) });
  }
  for (const result of results) store.checkRevision(result.revision, result.chatId);
  return branches ? { branches: results } : results[0];
}

export const librarySearch = z.strictObject({
  query: z.string().min(1).max(256), matchCase: z.boolean().default(false),
  kind: z.enum(['characters', 'lorebooks']).optional(), id: identity.optional(),
  offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(20),
});
export function searchLibrary(store: Store, input: unknown) {
  const { query, kind, id, matchCase, offset, limit } = librarySearch.parse(input);
  const snapshot = recordsByKind(store.db, kind ? [kind] : ['characters', 'lorebooks'], id);
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'u' : 'iu');
  const hits: { kind: string; id: string; name: string; entryId?: string; position?: number; field: string; excerpt: string }[] = [];
  let total = 0;
  function check(kind: string, id: string, name: string, field: string, text?: string, entryId?: string, position?: number) {
    if (!text) return;
    const match = pattern.exec(text);
    if (!match || total++ < offset || hits.length === limit) return;
    hits.push({ kind, id, name, entryId, position, field, excerpt: text.slice(Math.max(0, match.index - 65), match.index + match[0].length + 85) });
  }
  for (const card of snapshot.characters) {
    for (const field of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'] as const) {
      check('characters', card.id, card.name, field, card[field]);
    }
    for (const field of cardInstructionFields) {
      const instruction = readCardInstruction(card, field);
      if (instruction.success) check('characters', card.id, card.name, field, instruction.data);
    }
    const greetings = readCharacterAlternateGreetings(card);
    if (greetings.success) greetings.data.forEach((text, index) =>
      check('characters', card.id, card.name, 'alternate_greetings.' + index, text, undefined, index + 1));
    const depth = readCharacterDepthPrompt(card);
    if (depth.success) check('characters', card.id, card.name, 'depth_prompt', depth.data.prompt);
  }
  for (const book of snapshot.lorebooks) {
    for (const field of ['name', 'description'] as const) check('lorebooks', book.id, book.name, field, book[field]);
    for (const entry of book.entries) {
      for (const field of ['name', 'comment', 'content'] as const) check('lorebooks', book.id, entry.name, field, entry[field], entry.id);
      for (const field of ['keys', 'secondaryKeys'] as const) {
        entry[field].forEach((key, index) => check('lorebooks', book.id, entry.name, field + '.' + index, key, entry.id));
      }
    }
  }
  return { revision: store.libraryRevision(), total, offset, hits };
}
