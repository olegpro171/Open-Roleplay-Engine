import type { Nodes } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { turnPictureKey } from '../shared/turn-pictures.js';
import { trimBoundaryNewlines } from '../shared/text.js';

const parser = unified().use(remarkParse).use(remarkGfm);
export const parseMarkdown = (text: string) => parser.parse(text);
const cache = new Map<string, string>();
let cachedCharacters = 0;

function imageOnlyLink(node: Nodes): boolean {
  if (node.type !== 'link' && node.type !== 'linkReference') return false;
  let hasImage = false;
  function imageOrSpacing(child: Nodes): boolean {
    switch (child.type) {
      case 'image': case 'imageReference': hasImage = true; return true;
      case 'text': return !child.value.trim();
      case 'break': return true;
      case 'emphasis': case 'strong': case 'delete': return child.children.every(imageOrSpacing);
      default: return false;
    }
  }
  return node.children.every(imageOrSpacing) && hasImage;
}

/** History omits blank parts but retains the exact spacing of every included part. */
export function historyText(text: string): string {
  const content = modelText(text);
  return content.trim() ? content : '';
}

/** Remove rendered Markdown images without reserializing or changing surrounding prose/code. */
export function modelText(text: string): string {
  if (!text.includes('![')) return text;
  const saved = cache.get(text);
  if (saved !== undefined) {
    cache.delete(text);
    cache.set(text, saved);
    return saved;
  }
  const tree = parseMarkdown(text);
  const imageLinks = new Set<Nodes>();
  const imageReferences = new Set<string>();
  const linkReferences = new Set<string>();
  function references(node: Nodes) {
    if (node.type === 'imageReference') imageReferences.add(node.identifier);
    if (imageOnlyLink(node)) imageLinks.add(node);
    // A reference destination used only to wrap an image is display-only too.
    if (node.type === 'linkReference') (imageLinks.has(node) ? imageReferences : linkReferences).add(node.identifier);
    if ('children' in node) node.children.forEach(references);
  }
  references(tree);
  let onlyAppendedPictures = true;
  const ranges: { start: number; end: number }[] = [];
  function visit(node: Nodes) {
    const image = node.type === 'image' || node.type === 'imageReference';
    const imageDefinition = node.type === 'definition' && imageReferences.has(node.identifier) && !linkReferences.has(node.identifier);
    if (image || imageLinks.has(node) || imageDefinition) {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        // An uploaded picture adds exactly one paragraph separator. Remove
        // that separator without trimming earlier imported blank lines.
        const appended = node.type === 'image' && turnPictureKey(node.url)
          && text.endsWith('\n\n', start) && (end === text.length || text.startsWith('\n\n', end));
        if (!appended) onlyAppendedPictures = false;
        ranges.push({ start: appended ? start - 2 : start, end });
      }
    } else if ('children' in node) node.children.forEach(visit);
  }
  visit(tree);
  const pieces: string[] = [];
  let cursor = 0;
  for (const range of ranges) {
    pieces.push(text.slice(cursor, range.start));
    cursor = range.end;
  }
  pieces.push(text.slice(cursor));
  const joined = pieces.join('');
  const stripped = onlyAppendedPictures ? joined : trimBoundaryNewlines(joined);
  const result = ranges.length && !stripped.trim() ? '' : stripped;
  // Repeated previews/preparation reuse bounded results rather than reparsing entire histories.
  if (text.length + result.length <= 100_000) {
    cache.set(text, result);
    cachedCharacters += text.length + result.length;
    while (cache.size > 256 || cachedCharacters > 1_000_000) {
      const oldest = cache.entries().next().value;
      if (!oldest) break;
      cache.delete(oldest[0]);
      cachedCharacters -= oldest[0].length + oldest[1].length;
    }
  }
  return result;
}
