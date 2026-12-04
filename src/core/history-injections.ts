/** History contains the outgoing nonblank messages. Compute all depths before inserting notes. */
export function injectHistory<T>(history: T[], injections: { depth: number; entry: T }[]): T[] {
  if (!injections.length) return history;
  const insertions = new Map<number, T[]>();
  for (const { depth, entry } of injections) {
    const index = Math.max(0, history.length - depth);
    const group = insertions.get(index) ?? [];
    group.push(entry);
    insertions.set(index, group);
  }
  return history.flatMap((entry, index) => [...insertions.get(index) ?? [], entry]).concat(insertions.get(history.length) ?? []);
}
