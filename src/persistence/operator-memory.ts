import { and, eq, inArray } from 'drizzle-orm';
import { staleSummarySources } from '../core/context.js';
import { latestApproved, summaryDependencies } from '../core/context-corrections.js';
import { retainedTurnSources } from '../core/context-repair.js';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import { refKey, type SummaryNode, type SummaryRef } from '../shared/context.js';
import { responseVariants, turns } from './schema.js';
import { checkSelectedReply, type Store } from './store.js';

type Node = Omit<SummaryNode, 'text'>;
const ref = ({ id, revision }: SummaryRef) => ({ id, revision });
type Page = { offset: number; limit: number };

function page<T>(rows: T[], { offset, limit }: Page) {
  return { total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null, items: rows.slice(offset, offset + limit) };
}

function coverage(node: Node, ordinals: Map<string, number>) {
  let fromTurn = Infinity, toTurn = 0, missing = 0;
  for (const turn of node.turns) {
    const ordinal = ordinals.get(turn.turnId);
    if (ordinal === undefined) { missing++; continue; }
    fromTurn = Math.min(fromTurn, ordinal);
    toTurn = Math.max(toTurn, ordinal);
  }
  return { fromTurn: toTurn ? fromTurn : null, toTurn: toTurn || null, count: node.turns.length, ...(missing && { missing }) };
}

// One read transaction captures both source revisions and approved summary
// metadata. Historical text is fetched only for the requested rows.
export function operatorMemory(store: Store, chatId: string) {
  const { selected, revision, archivedTurnIds } = store.contexts.savedSelection(chatId);
  const summaries = store.contexts.summaryMetadata(chatId);
  const nodes = new Map(summaries.filter(node => node.approved).map(node => [refKey(node), node]));
  const latest = new Map(latestApproved({ summaries }).map(node => [node.id, node]));
  const selectedKeys = new Set(selected.map(refKey));
  const sources = store.readTurnSources(chatId);
  const ordinals = new Map(sources.map((turn, i) => [turn.turnId, i + 1]));
  const stale = staleSummarySources(sources, { summaries });
  const status = {
    totalTurns: sources.length, memoryRevision: revision, selectedCount: selected.length,
    archivedCount: archivedTurnIds.filter(id => ordinals.has(id)).length,
    staleCount: selected.filter(item => stale.has(refKey(item))).length,
  };
  function find(id: string, version?: number) {
    const node = version === undefined ? latest.get(id) : nodes.get(refKey({ id, revision: version }));
    if (!node) throw new AppError(404, 'summary_revision_not_found', message('summary_inspection.revision_not_found'));
    return node;
  }
  const text = (node: SummaryRef) => store.contexts.approvedSummaryText(chatId, node);
  const describe = (node: Node) => ({
    ...ref(node), level: node.level, coverage: coverage(node, ordinals), manual: node.manual,
    selected: selectedKeys.has(refKey(node)), latest: latest.get(node.id) === node, stale: stale.has(refKey(node)),
    createdAt: node.createdAt,
  });
  function list(query: Page & { fromTurn?: number; toTurn?: number; level?: number; selectedOnly?: boolean; includeHistorical: boolean; fields?: string[] }) {
    const selectedOnly = query.selectedOnly ?? !query.includeHistorical;
    const all = selectedOnly ? selected.map(item => find(item.id, item.revision))
      : query.includeHistorical ? [...nodes.values()] : [...latest.values()];
    const matches = all.filter(node => {
      if (query.level && query.level !== node.level) return false;
      if (!query.fromTurn && !query.toTurn) return true;
      return node.turns.some(source => {
        const ordinal = ordinals.get(source.turnId);
        return ordinal !== undefined && ordinal >= (query.fromTurn ?? 1) && ordinal <= (query.toTurn ?? Infinity);
      });
    }).map(describe);
    if (!selectedOnly) matches.sort((a, b) => (a.coverage.fromTurn ?? Infinity) - (b.coverage.fromTurn ?? Infinity)
      || a.level - b.level || a.id.localeCompare(b.id) || b.revision - a.revision);
    const { items, ...cursor } = page(matches, query);
    const fields = query.fields;
    return { ...cursor, summaries: items.map(item => {
      if (!fields) return { ...item, text: text(item) };
      const values = { ...item, ...(fields.includes('text') && { text: text(item) }) };
      return Object.fromEntries(Object.entries(values).filter(([key]) => fields.includes(key)));
    }) };
  }
  function versions(id: string, query: Page) {
    find(id);
    const { items, ...cursor } = page([...nodes.values()].filter(item => item.id === id).sort((a, b) => b.revision - a.revision), query);
    return { ...cursor, versions: items.map(describe) };
  }
  function dependencies(node: Node, query: Page) {
    const reverse = new Map<string, Node[]>();
    for (const dependent of nodes.values()) {
      for (const source of summaryDependencies(dependent)) {
        const key = refKey(source);
        const uses = reverse.get(key) ?? [];
        uses.push(dependent);
        reverse.set(key, uses);
      }
    }
    const queue = [{ node, distance: 0 }], visited = new Set([refKey(node)]);
    for (const current of queue) {
      for (const dependent of reverse.get(refKey(current.node)) ?? []) {
        if (visited.has(refKey(dependent))) continue;
        visited.add(refKey(dependent));
        queue.push({ node: dependent, distance: current.distance + 1 });
      }
    }
    const { items, ...cursor } = page(queue.slice(1), query);
    return {
      ...cursor, summary: ref(node), children: node.children, prior: node.prior, corrections: node.corrections ?? [],
      consumers: items.map(item => ({ ...describe(item.node), distance: item.distance })),
    };
  }
  function inputs(node: Node, query: Page) {
    const source = (item: SummaryRef) => ({ ...describe(find(item.id, item.revision)), text: text(item) });
    const memory = { prior: node.prior.map(source), corrections: (node.corrections ?? []).map(source) };
    if (node.level !== 1) {
      const { items, ...cursor } = page(node.children, query);
      return { ...cursor, ...memory, summary: ref(node), children: items.map(source) };
    }
    const { items, ...cursor } = page(node.turns, query);
    const original = retainedTurnSources(store.contexts.sourceRequest(chatId, node));
    const saved = new Map(original?.map(item => [item.turnId, item]));
    const current = store.db.select({ id: turns.id, user: turns.userText, assistant: turns.assistantText, selected: responseVariants.text, complete: turns.complete })
      .from(turns).leftJoin(responseVariants, and(eq(turns.selectedVariantId, responseVariants.id), eq(turns.id, responseVariants.turnId)))
      .where(and(eq(turns.chatId, chatId), inArray(turns.id, items.map(turn => turn.turnId)))).all();
    const byTurn = new Map(current.map(item => [item.id, item]));
    return { ...cursor, ...memory, summary: ref(node), turns: items.map(item => {
      const now = byTurn.get(item.turnId);
      if (now) checkSelectedReply(now.complete, now.assistant, now.selected);
      const before = saved.get(item.turnId);
      return {
        ...item, ordinal: ordinals.get(item.turnId) ?? null,
        retained: before ? { user: before.user, assistant: before.assistant } : null,
        ...(now && before && now.user === before.user && now.assistant === before.assistant
          ? { currentMatches: true } : { current: now ? { user: now.user, assistant: now.assistant } : null }),
      };
    }) };
  }
  return { status, list, find, describe, text, versions, dependencies, inputs };
}
