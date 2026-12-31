import { randomUUID } from 'node:crypto';

const pageSize = 24_000;
const snapshotLimit = 4;
const characterLimit = 8 * 1024 * 1024;

export function textResult(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError };
}

function page(cursor: string, text: string, offset: number) {
  let end = Math.min(text.length, offset + pageSize);
  // Offsets are UTF-16 units. Clients may encode each chunk independently.
  if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end--;
  const chunk = text.slice(offset, end);
  return textResult({ cursor, offset, chunk, nextOffset: end < text.length ? end : null });
}

// Each bridge owns its snapshots. Reading another page never reruns the
// command. A single result larger than the cache budget can still be paged.
export function operatorPages(epoch: () => string) {
  const snapshots = new Map<string, string>();
  let dataset = epoch();
  function refresh() {
    const current = epoch();
    if (current !== dataset) {
      snapshots.clear();
      dataset = current;
    }
  }
  function result(value: unknown) {
    const text = JSON.stringify(value);
    if (text.length <= pageSize) return { content: [{ type: 'text' as const, text }], isError: false };
    refresh();
    let total = text.length;
    for (const cached of snapshots.values()) total += cached.length;
    for (const [id, cached] of snapshots) {
      if (snapshots.size < snapshotLimit && total <= characterLimit) break;
      snapshots.delete(id);
      total -= cached.length;
    }
    const cursor = randomUUID();
    snapshots.set(cursor, text);
    return page(cursor, text, 0);
  }
  function more(cursor: string, offset: number) {
    refresh();
    const text = snapshots.get(cursor);
    if (!text || offset >= text.length) return textResult({ code: 'expired_cursor' }, true);
    return page(cursor, text, offset);
  }
  return { result, more };
}
