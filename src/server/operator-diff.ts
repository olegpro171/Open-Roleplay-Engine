import { requestMessages, type WireMessage } from '../shared/chatgpt.js';
import { isDeepStrictEqual } from 'node:util';
import type { RequestPreview } from '../shared/contracts.js';
import type { LoreResolution } from '../shared/lorebook.js';
import { refKey } from '../shared/context.js';

// Retain a little context around a replacement. Offsets are UTF-16 lengths,
// matching the story editor. Never cut the middle of a surrogate pair.
export function textChanges(first: string, second: string, full = false) {
  const changed = first !== second;
  if (full) return { changed, first, second };
  if (!changed) return { changed };
  const size = Math.min(first.length, second.length);
  let start = 0, end = 0;
  while (start < size && first[start] === second[start]) start++;
  while (end < size - start && first[first.length - end - 1] === second[second.length - end - 1]) end++;
  start = Math.max(0, start - 48);
  end = Math.max(0, end - 48);
  if (start && /[\uDC00-\uDFFF]/u.test(first[start])) start--;
  if (end && /[\uDC00-\uDFFF]/u.test(first[first.length - end])) end--;
  return { changed, first: first.slice(start, first.length - end), second: second.slice(start, second.length - end),
    commonPrefix: start, commonSuffix: end };
}

export function propertyChanges(first: Record<string, unknown>, second: Record<string, unknown>, full: boolean) {
  const keys = new Set([...Object.keys(first), ...Object.keys(second)]);
  return Object.fromEntries([...keys].flatMap(key => {
    const a = Object.hasOwn(first, key) ? first[key] : undefined;
    const b = Object.hasOwn(second, key) ? second[key] : undefined;
    return !full && isDeepStrictEqual(a, b) ? [] : [[key, { first: a, second: b }]];
  }));
}

// Match unchanged messages in order. Advance each position at most once,
// even when long transcripts repeat the same message many times.
function anchors(first: WireMessage[], second: WireMessage[]) {
  const key = (m: WireMessage) => m.role + '/' + m.content;
  const positions = new Map<string, number[]>();
  for (let i = second.length - 1; i >= 0; i--) {
    const value = key(second[i]);
    const indices = positions.get(value) ?? [];
    indices.push(i);
    positions.set(value, indices);
  }
  const pairs: [number, number][] = [];
  let next = 0;
  first.forEach((item, index) => {
    const indices = positions.get(key(item));
    if (!indices) return;
    while (indices.length && indices[indices.length - 1] < next) indices.pop();
    const match = indices.pop();
    if (match !== undefined) {
      pairs.push([index, match]);
      next = match + 1;
    }
  });
  pairs.push([first.length, second.length]);
  return pairs;
}

export function promptChanges(a: RequestPreview, b: RequestPreview, full: boolean) {
  const first = requestMessages(a), second = requestMessages(b);
  const added = [], removed = [], modified = [];
  let i = 0, j = 0;
  for (const [endA, endB] of anchors(first, second)) {
    while (i < endA && j < endB) {
      modified.push({ firstIndex: i, secondIndex: j, firstRole: first[i].role, secondRole: second[j].role,
        text: textChanges(first[i].content, second[j].content, full) });
      i++; j++;
    }
    while (i < endA) { removed.push({ index: i, ...first[i] }); i++; }
    while (j < endB) { added.push({ index: j, ...second[j] }); j++; }
    i++; j++;
  }
  return { added, removed, modified, ...(full && { first, second }) };
}

function selectionChanges<T>(a: T[], b: T[], key: (item: T) => string) {
  const first = new Set(a.map(key)), second = new Set(b.map(key));
  return { removed: a.filter(item => !second.has(key(item))), added: b.filter(item => !first.has(key(item))) };
}

export function memoryChanges(a: RequestPreview, b: RequestPreview, full: boolean) {
  const layoutText = (req: RequestPreview) => req.layout?.filter(item => item.kind === 'memory')
    .map(item => req.body.messages[item.messageIndex]?.content).join('\n');
  const first = layoutText(a), second = layoutText(b);
  return {
    selected: a.context && b.context ? selectionChanges(a.context.selected, b.context.selected, refKey) : null,
    archived: a.context && b.context ? selectionChanges(a.context.archivedTurnIds, b.context.archivedTurnIds, id => id) : null,
    verbatim: a.history && b.history ? selectionChanges(a.history.verbatimTurnIds, b.history.verbatimTurnIds, id => id) : null,
    text: first !== undefined && second !== undefined ? textChanges(first, second, full) : null,
    ...(full && { first: a.context, second: b.context }),
  };
}

export function loreChanges(a: LoreResolution | null | undefined, b: LoreResolution | null | undefined, full: boolean) {
  if (a === undefined || b === undefined) return null;
  const first = a?.outcomes.filter(item => item.status === 'admitted') ?? [];
  const second = b?.outcomes.filter(item => item.status === 'admitted') ?? [];
  const byId = new Map(second.map(entry => [entry.id, entry]));
  const same = a?.book.id === b?.book.id;
  const modified = first.flatMap(item => {
    const next = byId.get(item.id);
    if (!same || !next || isDeepStrictEqual(item, next)) return [];
    return [{ id: item.id, name: item.name, changes: propertyChanges(item, next, full) }];
  });
  return { ...(same ? selectionChanges(first, second, entry => entry.id) : { removed: first, added: second }),
    modified, ...(full && { first, second }) };
}
