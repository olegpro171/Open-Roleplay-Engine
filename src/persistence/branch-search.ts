import type Database from 'better-sqlite3';
import { representedSummaryKeys } from '../core/context-corrections.js';
import { AppError } from '../core/errors.js';
import {
  branchSearchPageSize, type BranchSearchBin, type BranchSearchHit, type BranchSearchPage,
  type SummarySpan, type BranchSearchQuery, type BranchSearchSource,
} from '../shared/branch-search.js';
import { refKey, type ContextState, type SummaryNode } from '../shared/context.js';
import { message } from '../shared/localization.js';
import { readApprovedSummaryText } from './context-store.js';
import type { turns } from './schema.js';
import { checkSelectedReply } from './store.js';

type MatchGroup = { source: BranchSearchSource; count: number };
type SummaryLocation = Omit<Extract<BranchSearchSource, { kind: 'summary' }>, 'latest' | 'status'>;
type Selection = Pick<ContextState, 'archivedTurnIds' | 'selected'>;
type SearchTurn = Pick<typeof turns.$inferSelect, 'id' | 'userRevision' | 'assistantRevision' | 'selectedVariantId'> & {
  user: string; assistant: string; complete: number; selected: string | null;
};

function compilePattern(query: BranchSearchQuery): RegExp {
  const flags = query.matchCase ? 'gu' : 'giu';
  const source = query.regex ? query.query : query.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const compile = (pattern: string) => {
    try { return new RegExp(pattern, flags); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new AppError(400, 'invalid_search_regex', message('search.invalid_regex'));
    }
  };
  // Validate the query before adding the boundary wrapper.
  const pattern = compile(source);
  if (!query.wholeWord) return pattern;
  // Unicode word constituents include combining marks and connectors such as underscores.
  const word = String.raw`[\p{L}\p{M}\p{N}\p{Pc}]`;
  return compile(`(?<!${word})(?:${source})(?!${word})`);
}

function* textMatches(text: string, pattern: RegExp) {
  // matchAll advances by a Unicode code point after an empty match. Only text
  // ranges that can be highlighted and selected become branch-search results.
  for (const match of text.matchAll(pattern)) {
    if (match[0].length) yield match;
  }
}

function matchCount(text: string, pattern: RegExp): number {
  let count = 0;
  for (const _match of textMatches(text, pattern)) count++;
  return count;
}

function sourceOrder(a: BranchSearchSource, b: BranchSearchSource): number {
  const turn = (a.firstTurn || Number.MAX_SAFE_INTEGER) - (b.firstTurn || Number.MAX_SAFE_INTEGER);
  if (a.kind === 'turn') return b.kind === 'turn' ? turn || Number(a.part === 'assistant') - Number(b.part === 'assistant') : -1;
  if (b.kind === 'turn') return 1;
  return a.level - b.level || turn || a.lastTurn - b.lastTurn || a.id.localeCompare(b.id) || b.revision - a.revision;
}

function collectGroups(sqlite: Database.Database, chatId: string, query: BranchSearchQuery, pattern: RegExp) {
  const groups: MatchGroup[] = [];
  const row = sqlite.prepare<[string], { data: string }>('SELECT data FROM context_states WHERE chat_id = ?').get(chatId);
  const { archivedTurnIds = [], selected = [] }: Partial<Selection> = row ? JSON.parse(row.data) : {};
  const archived = new Set(archivedTurnIds);
  const needsTurns = query.query && query.scope !== 'summaries' && query.status !== 'retained';
  const ordinals = new Map<string, number>();
  const variants = (query.includeVariants || query.variantsOnly) && query.part !== 'user'
    ? sqlite.prepare<[string,string], { id: string; text: string; revision: number }>(`
        SELECT id,text,source_revision AS revision FROM response_variants
        WHERE turn_id=? AND id<>? ORDER BY rowid`) : null;
  if (needsTurns) {
    // SQLite yields one turn at a time. Never materialize the full transcript or variant history.
    const rows = sqlite.prepare<[string], SearchTurn>(`
      SELECT t.id, t.user_text AS user, t.assistant_text AS assistant, t.user_revision AS userRevision,
        t.assistant_revision AS assistantRevision, t.selected_variant_id AS selectedVariantId,
        t.complete, v.text AS selected
      FROM turns t LEFT JOIN response_variants v ON v.id = t.selected_variant_id AND v.turn_id = t.id
      WHERE t.chat_id = ? ORDER BY t.position
    `).iterate(chatId);
    for (const turn of rows) {
      const ordinal = ordinals.size + 1;
      ordinals.set(turn.id, ordinal);
      const status = archived.has(turn.id) ? 'archived' : 'active';
      if (query.status !== 'all' && query.status !== status) continue;
      if ((query.fromTurn && ordinal < query.fromTurn) || (query.toTurn && ordinal > query.toTurn)) continue;
      checkSelectedReply(Boolean(turn.complete), turn.assistant, turn.selected);
      for (const part of ['user', 'assistant'] as const) {
        if (query.variantsOnly || (query.part && part !== query.part)) continue;
        const count = matchCount(turn[part], pattern);
        if (count) groups.push({ count, source: {
          kind: 'turn', id: turn.id, part, partRevision: part === 'user' ? turn.userRevision : turn.assistantRevision,
          selectedVariantId: turn.selectedVariantId, status, firstTurn: ordinal, lastTurn: ordinal,
        } });
      }
      if (variants && turn.selectedVariantId) {
        for (const variant of variants.iterate(turn.id, turn.selectedVariantId)) {
          const count = matchCount(variant.text, pattern);
          if (count) groups.push({ count, source: {
            kind: 'turn', id: turn.id, part: 'assistant', partRevision: variant.revision,
            selectedVariantId: turn.selectedVariantId, variantId: variant.id, status, firstTurn: ordinal, lastTurn: ordinal,
          } });
        }
      }
    }
  } else {
    for (const { id } of sqlite.prepare<[string], { id: string }>('SELECT id FROM turns WHERE chat_id = ? ORDER BY position').iterate(chatId)) {
      ordinals.set(id, ordinals.size + 1);
    }
  }
  {
    const links = new Map<string, Pick<SummaryNode, 'children' | 'corrections'>>();
    const latest = new Map<string, number>();
    const summaries: { source: SummaryLocation; count: number }[] = [];
    const rows = sqlite.prepare<[string], { data: string }>('SELECT data FROM summaries WHERE chat_id = ? ORDER BY id, revision DESC').iterate(chatId);
    for (const row of rows) {
      const node: SummaryNode = JSON.parse(row.data);
      if (!node.approved) continue;
      const isLatest = !latest.has(node.id);
      if (isLatest) latest.set(node.id, node.revision);
      links.set(refKey(node), { children: node.children, corrections: node.corrections });

      // Retained imports can contain reordered or deleted source turns, even whole missing ranges.
      let first = Infinity, last = 0;
      let overlaps = !query.fromTurn && !query.toTurn;
      for (const { turnId } of node.turns) {
        const ordinal = ordinals.get(turnId);
        if (ordinal !== undefined) {
          first = Math.min(first, ordinal);
          last = Math.max(last, ordinal);
          if (ordinal >= (query.fromTurn ?? 1) && ordinal <= (query.toTurn ?? Infinity)) overlaps = true;
        }
      }
      const matches = query.query && query.scope !== 'turns' && (isLatest || query.includeHistorical)
        && (!query.level || query.level === node.level) && overlaps;
      summaries.push({ count: matches ? matchCount(node.text, pattern) : 0, source: {
        kind: 'summary', id: node.id, revision: node.revision, level: node.level,
        firstTurn: Number.isFinite(first) ? first : 0, lastTurn: last,
      } });
    }
    const directlySelected = new Set(selected.map(refKey));
    const represented = representedSummaryKeys(links, selected);
    for (const { count, source } of summaries) {
      const key = refKey(source);
      const status = directlySelected.has(key) ? 'active' : represented.has(key) ? 'archived' : 'retained';
      const visibleCount = query.status === 'all' || query.status === status ? count : 0;
      groups.push({ count: visibleCount, source: { ...source, status, latest: source.revision === latest.get(source.id) } });
    }
  }
  return { totalTurns: ordinals.size, groups: groups.sort((a, b) => sourceOrder(a.source, b.source)) };
}

function addMapBins(bins: Map<string, BranchSearchBin>, group: MatchGroup, firstResult: number, slotCount: number, totalTurns: number) {
  const { source, count } = group;
  const turn = source.firstTurn;
  const slot = Math.floor((turn - 1) * slotCount / totalTurns);
  const key = String(slot);
  const bin = bins.get(key);
  if (!bin) {
    bins.set(key, { slotFirstTurn: Math.ceil(slot * totalTurns / slotCount) + 1,
      slotLastTurn: Math.ceil((slot + 1) * totalTurns / slotCount), firstTurn: turn, lastTurn: turn,
      count, firstResult, runs: [{ first: turn, last: turn, firstResult, count }] });
    return;
  }
  bin.count += count;
  bin.lastTurn = turn;
  const last = bin.runs[bin.runs.length - 1];
  if (turn <= last.last + 1) {
    if (turn > last.last) (last.nextResults ??= []).push(firstResult);
    last.last = turn;
    last.count += count;
  }
  else bin.runs.push({ first: turn, last: turn, firstResult, count });
}

function addHits(hits: BranchSearchHit[], source: BranchSearchSource, text: string, pattern: RegExp, skip: number) {
  for (const match of textMatches(text, pattern)) {
    if (skip > 0) { skip--; continue; }
    const start = match.index, end = start + match[0].length;
    // Keep an astral character intact when cropping the surrounding excerpt.
    let left = Math.max(0, start - 65), right = Math.min(text.length, end + 85);
    if (left > 0 && /[\uDC00-\uDFFF]/u.test(text[left])) left--;
    if (right < text.length && /[\uDC00-\uDFFF]/u.test(text[right])) right++;
    hits.push({ ...source, start, end, before: (left ? '…' : '') + text.slice(left, start),
      match: match[0], after: text.slice(end, right) + (right < text.length ? '…' : '') });
    if (hits.length >= branchSearchPageSize) break;
  }
}

/** Search the same saved branch revision for both the overview and its page of excerpts. */
export function searchBranch(sqlite: Database.Database, chatId: string, query: BranchSearchQuery): BranchSearchPage {
  return sqlite.transaction(() => {
    const chat = sqlite.prepare<[string], { revision: number }>('SELECT revision FROM chats WHERE id = ?').get(chatId);
    if (!chat) throw new AppError(404, 'chat_not_found', message('errors.chat_not_found'));
    if (query.revision !== undefined && chat.revision !== query.revision) {
      throw new AppError(409, 'revision_conflict', message('errors.the_chat_changed_on_another_device_review_the'));
    }
    const pattern = compilePattern(query);
    const { totalTurns, groups } = collectGroups(sqlite, chatId, query, pattern);
    const total = groups.reduce((sum, group) => sum + group.count, 0);
    const finalPage = Math.max(0, Math.floor((total - 1) / branchSearchPageSize)) * branchSearchPageSize;
    const offset = query.offset < total ? query.offset : finalPage;
    const bins = new Map<string, BranchSearchBin>();
    const slotCount = Math.min(totalTurns, query.mapBins);
    const hits: BranchSearchHit[] = [];
    const readTurn = sqlite.prepare<[string, string], Pick<SearchTurn, 'user' | 'assistant'>>(
      'SELECT user_text AS user, assistant_text AS assistant FROM turns WHERE chat_id = ? AND id = ?');
    const readVariant = sqlite.prepare<[string, string], { text: string }>('SELECT text FROM response_variants WHERE turn_id = ? AND id = ?');
    const spans = new Map<string, SummarySpan>();
    let index = 0;
    for (const group of groups) {
      const { source } = group;
      if (source.kind === 'summary') {
        // Revisions of the same identity and coverage share a box and a result destination.
        const { id, level, firstTurn, lastTurn } = source;
        const key = JSON.stringify([id, level, firstTurn, lastTurn]);
        const span = spans.get(key) ?? { id, level, firstTurn, lastTurn, firstResult: index, count: 0 };
        if (!span.count) span.firstResult = index;
        span.count += group.count;
        spans.set(key, span);
      } else addMapBins(bins, group, index, slotCount, totalTurns);
      if (!group.count) continue;
      if (index + group.count > offset && hits.length < branchSearchPageSize) {
        const { source } = group;
        // A matched turn is still present in this same SQLite read transaction.
        const text = source.kind === 'summary' ? readApprovedSummaryText(sqlite, chatId, source)
          : source.variantId ? readVariant.get(source.id, source.variantId)!.text : readTurn.get(chatId, source.id)![source.part];
        addHits(hits, source, text, pattern, Math.max(0, offset - index));
      }
      index += group.count;
    }
    return { revision: chat.revision, totalTurns, total, offset, hits, map: [...bins.values()], summarySpans: [...spans.values()] };
  })();
}
