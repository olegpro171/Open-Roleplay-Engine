import type { Nodes, Root } from 'mdast';

export type SearchRange = { start: number; end: number };

// Use source offsets so two identical phrases in a message remain distinct.
export function remarkSearchMatch(range: SearchRange) {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    const { start, end } = range;
    const properties = { className: ['story-search-match'], tabIndex: -1 };
    function highlight(children: Nodes[]): boolean {
      for (const [index, node] of children.entries()) {
        const from = node.position?.start.offset;
        const to = node.position?.end.offset;
        if (from === undefined || to === undefined || start < from || end > to) continue;
        if ('children' in node && highlight(node.children)) return true;
        if (node.type !== 'text' || node.value !== source.slice(from, to)) continue;
        children.splice(index, 1,
          { type: 'text', value: source.slice(from, start) },
          { type: 'emphasis', data: { hName: 'mark', hProperties: properties }, children: [{ type: 'text', value: source.slice(start, end) }] },
          { type: 'text', value: source.slice(end, to) });
        return true;
      }
      return false;
    }
    if (highlight(tree.children)) return;

    // A literal match can include hidden Markdown, such as a link destination.
    // Show the affected blocks as escaped source so this occurrence is visible.
    const first = tree.children.findIndex(node => (node.position?.end.offset ?? 0) > start);
    const index = first < 0 ? tree.children.length : first;
    let next = index;
    while (next < tree.children.length && (tree.children[next].position?.start.offset ?? end) < end) next++;
    const from = next > index ? Math.min(start, tree.children[index].position?.start.offset ?? start) : start;
    const to = next > index ? Math.max(end, tree.children[next - 1].position?.end.offset ?? end) : end;
    tree.children.splice(index, next - index, { type: 'paragraph', children: [], data: {
      hProperties: { className: ['search-source-block'] },
      hChildren: [
        { type: 'text', value: source.slice(from, start) },
        { type: 'element', tagName: 'mark', properties, children: [{ type: 'text', value: source.slice(start, end) }] },
        { type: 'text', value: source.slice(end, to) },
      ],
    } });
  };
}
