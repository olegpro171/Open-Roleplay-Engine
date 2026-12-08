import { and, eq, sql } from 'drizzle-orm';
import { representedSummaryKeys } from '../core/context-corrections.js';
import { AppError } from '../core/errors.js';
import {
  branchSearchPageSize, type BranchSearchBin, type BranchSearchHit, type BranchSearchPage,
  type SummarySpan, type BranchSearchQuery, type BranchSearchSource,
} from '../shared/branch-search.js';
import { refKey, type ContextState, type SummaryNode } from '../shared/context.js';
import { message } from '../shared/localization.js';
import { chats, turns } from './schema.js';
import { checkSelectedReply, type Store } from './store.js';

type MatchGroup = { source: BranchSearchSource; count: number };
type SummaryLocation = Omit<Extract<BranchSearchSource, { kind: 'summary' }>, 'latest' | 'status'>;
type Selection = Pick<ContextState, 'archivedTurnIds' | 'selected'>;
type SearchTurn = Pick<typeof turns.$inferSelect, 'id' | 'userRevision' | 'assistantRevision' | 'selectedVariantId'> & {
  user: string; assistant: string; complete: number; selected: string | null;
};

function matchCount(text: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.test(text)) count++;
  return count;
}

function sourceOrder(a: BranchSearchSource, b: BranchSearchSource): number {
  const turn = (a.firstTurn || Number.MAX_SAFE_INTEGER) - (b.firstTurn || Number.MAX_SAFE_INTEGER);
  if (a.kind === 'turn') return b.kind === 'turn' ? turn || Number(a.part === 'assistant') - Number(b.part === 'assistant') : -1;
  if (b.kind === 'turn') return 1;
  return a.level - b.level || turn || a.lastTurn - b.lastTurn || a.id.localeCompare(b.id) || b.revision - a.revision;
}

function collectGroups(store: Store, chatId: string, query: BranchSearchQuery, pattern: RegExp) {
  const groups: MatchGroup[] = [];
  const row = store.sqlite.prepare<[string], { data: string }>('SELECT data FROM context_states WHERE chat_id = ?').get(chatId);
  const { archivedTurnIds = [], selected = [] }: Partial<Selection> = row ? JSON.parse(row.data) : {};
  const archived = new Set(archivedTurnIds);
  const needsTurns = query.query && query.scope !== 'summaries' && query.status !== 'retained';
  const ordinals = new Map<string, number>();
  if (needsTurns) {
    // SQLite yields one turn at a time. Never materialize the full transcript or variant history.
    const rows = store.sqlite.prepare<[string], SearchTurn>(`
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
      checkSelectedReply(Boolean(turn.complete), turn.assistant, turn.selected);
      for (const part of ['user', 'assistant'] as const) {
        const count = matchCount(turn[part], pattern);
        if (count) groups.push({ count, source: {
          kind: 'turn', id: turn.id, part, partRevision: part === 'user' ? turn.userRevision : turn.assistantRevision,
          selectedVariantId: turn.selectedVariantId, status, firstTurn: ordinal, lastTurn: ordinal,
        } });
      }
    }
  } else {
    for (const { id } of store.sqlite.prepare<[string], { id: string }>('SELECT id FROM turns WHERE chat_id = ? ORDER BY position').iterate(chatId)) {
      ordinals.set(id, ordinals.size + 1);
    }
  }
  {
    const links = new Map<string, Pick<SummaryNode, 'children' | 'corrections'>>();
    const latest = new Map<string, number>();
    const summaries: { source: SummaryLocation; count: number }[] = [];
    const rows = store.sqlite.prepare<[string], { data: string }>('SELECT data FROM summaries WHERE chat_id = ? ORDER BY id, revision DESC').iterate(chatId);
    for (const row of rows) {
      const node: SummaryNode = JSON.parse(row.data);
      if (!node.approved) continue;
      const isLatest = !latest.has(node.id);
      if (isLatest) latest.set(node.id, node.revision);
      links.set(refKey(node), { children: node.children, corrections: node.corrections });
      const count = query.query && query.scope !== 'turns' && (isLatest || query.includeHistorical) ? matchCount(node.text, pattern) : 0;
      // Retained imports can contain reordered or deleted source turns, even whole missing ranges.
      let first = Infinity, last = 0;
      for (const { turnId } of node.turns) {
        const ordinal = ordinals.get(turnId);
        if (ordinal !== undefined) {
          first = Math.min(first, ordinal);
          last = Math.max(last, ordinal);
        }
      }
      summaries.push({ count, source: {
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
    last.last = turn;
    last.count += count;
  }
  else bin.runs.push({ first: turn, last: turn, firstResult, count });
}

function addHits(hits: BranchSearchHit[], source: BranchSearchSource, text: string, pattern: RegExp, skip: number) {
  pattern.lastIndex = 0;
  for (let i = 0; i < skip; i++) pattern.test(text);
  let match: RegExpExecArray | null;
  while (hits.length < branchSearchPageSize && (match = pattern.exec(text)) !== null) {
    const start = match.index, end = pattern.lastIndex;
    // Keep an astral character intact when cropping the surrounding excerpt.
    let left = Math.max(0, start - 65), right = Math.min(text.length, end + 85);
    if (left > 0 && /[\uDC00-\uDFFF]/u.test(text[left])) left--;
    if (right < text.length && /[\uDC00-\uDFFF]/u.test(text[right])) right++;
    hits.push({ ...source, start, end, before: (left ? '…' : '') + text.slice(left, start),
      match: match[0], after: text.slice(end, right) + (right < text.length ? '…' : '') });
  }
}

/** Search the same saved branch revision for both the overview and its page of excerpts. */
export function searchBranch(store: Store, chatId: string, query: BranchSearchQuery): BranchSearchPage {
  return store.sqlite.transaction(() => {
    const chat = store.db.select({ revision: chats.revision }).from(chats).where(eq(chats.id, chatId)).get();
    if (!chat) throw new AppError(404, 'chat_not_found', message('errors.chat_not_found'));
    if (query.revision !== undefined) store.checkRevision(query.revision, chatId);
    const escaped = query.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, query.matchCase ? 'gu' : 'giu');
    const { totalTurns, groups } = collectGroups(store, chatId, query, pattern);
    const total = groups.reduce((sum, group) => sum + group.count, 0);
    const finalPage = Math.max(0, Math.floor((total - 1) / branchSearchPageSize)) * branchSearchPageSize;
    const offset = query.offset < total ? query.offset : finalPage;
    const bins = new Map<string, BranchSearchBin>();
    const slotCount = Math.min(totalTurns, query.mapBins);
    const hits: BranchSearchHit[] = [];
    const readTurn = store.db.select({ user: turns.userText, assistant: turns.assistantText }).from(turns)
      .where(and(eq(turns.chatId, chatId), eq(turns.id, sql.placeholder('id')))).prepare();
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
        const text = source.kind === 'summary' ? store.contexts.approvedSummaryText(chatId, source) : readTurn.get({ id: source.id })![source.part];
        addHits(hits, source, text, pattern, Math.max(0, offset - index));
      }
      index += group.count;
    }
    return { revision: chat.revision, totalTurns, total, offset, hits, map: [...bins.values()], summarySpans: [...spans.values()] };
  })();
}
