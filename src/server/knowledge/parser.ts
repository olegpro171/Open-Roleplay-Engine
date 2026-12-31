import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { trimBoundaryNewlines } from '../../shared/text.js';

const markdown = unified().use(remarkParse).use(remarkGfm);
export const topicId = /^[a-z][a-z0-9-]*$/;
export const factId = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

function fail(path: string, node: Nodes, reason: string): never {
  throw new Error(`${path}:${node.position?.start.line ?? 1}: ${reason}`);
}

type Range = { start: number; end: number };
function range(node: Nodes): Range {
  const start = node.position?.start.offset, end = node.position?.end.offset;
  if (start === undefined || end === undefined) throw new Error('Expected source positions from the Markdown parser.');
  return { start, end };
}

// Keep the original Markdown, including indentation, fenced code and GFM tables.
function without(source: string, removed: Range[], start = 0, end = source.length) {
  const parts: string[] = [];
  for (const item of removed) {
    parts.push(source.slice(start, item.start));
    start = item.end;
  }
  parts.push(source.slice(start, end));
  return trimBoundaryNewlines(parts.join(''));
}

function* walk(node: Nodes): Generator<Nodes> {
  yield node;
  if ('children' in node) for (const child of node.children) yield* walk(child);
}

function document(input: string, path: string) {
  // The Markdown parser skips a leading BOM when calculating source offsets.
  const source = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const tree = markdown.parse(source);
  const blocks = tree.children.map(node => {
    for (const part of walk(node)) {
      if (part.type !== 'html' && part.type !== 'text') continue;
      // Inspect the source before Markdown decodes escaped comment examples.
      const { start, end } = range(part);
      if (!/(?<!\\)<!--\s*ore\b/i.test(source.slice(start, end))) continue;
      if (part !== node || part.type !== 'html') fail(path, part, 'ORE directives must be standalone top-level comments.');
      const match = /^<!--[ \t]*ore:([a-z]+)(?:[ \t]+(.*?))?[ \t]*-->$/.exec(part.value.trim());
      if (!match || /<!--|-->/.test(match[2] ?? '')) fail(path, part, 'Malformed ORE directive. Use one comment per line.');
      return { node, directive: { name: match[1], value: match[2]?.trim() ?? '' } };
    }
    return { node };
  });
  return { source, tree, blocks };
}

function checkMarkup(path: string, node: Nodes) {
  if (node.type === 'html' || node.type === 'image' || node.type === 'imageReference') {
    fail(path, node, 'HTML and embedded images are not allowed in published content.');
  }
}

function hasText(node: Nodes) {
  return (node.type === 'text' || node.type === 'code' || node.type === 'inlineCode') && !!node.value.trim();
}

export function parseFacts(input: string, path: string) {
  const { source, blocks } = document(input, path);
  const facts: { id: string; content: string }[] = [];
  let open: { id: string; node: Nodes; removed: Range[]; hasBody: boolean } | undefined;
  for (const { node, directive } of blocks) {
    if (directive) {
      const { name, value } = directive;
      if (name === 'fact') {
        if (open) fail(path, node, 'Nested ore:fact directive.');
        if (!factId.test(value)) fail(path, node, 'Expected one dotted fact ID after ore:fact.');
        if (facts.some(fact => fact.id === value)) fail(path, node, `Duplicate fact ID ${value}.`);
        open = { id: value, node, removed: [], hasBody: false };
      } else if (name === 'end') {
        if (!open || value) fail(path, node, 'Expected ore:end without arguments after an open fact.');
        const content = without(source, open.removed, range(open.node).end, range(node).start);
        if (!open.hasBody) fail(path, open.node, `Empty fact ${open.id}.`);
        facts.push({ id: open.id, content });
        open = undefined;
      } else fail(path, node, `Unexpected ore:${name} in a technical document.`);
      continue;
    }
    if (!open) continue;
    for (const part of walk(node)) {
      checkMarkup(path, part);
      open.hasBody ||= hasText(part);
      // The original links are relative to a source document outside the shipped guide.
      if (part.type === 'definition') open.removed.push(range(part));
      if (part.type === 'link' || part.type === 'linkReference') {
        const { start, end } = range(part);
        const first = part.children[0], last = part.children.at(-1);
        if (first && last) open.removed.push({ start, end: range(first).start }, { start: range(last).end, end });
        else open.removed.push({ start, end });
      }
    }
  }
  if (open) fail(path, open.node, `Missing ore:end for ${open.id}.`);
  return facts;
}

function safeLink(url: string) {
  if (/^#[^\s]+$/.test(url)) return true;
  if (!/^https?:\/\/[^/]/i.test(url) || /[\s\\]/.test(url)) return false;
  const target = URL.parse(url);
  return target && !target.username && !target.password;
}

export function parseArticle(input: string, path: string, audience: 'articles' | 'operator') {
  const { source, tree, blocks } = document(input, path);
  const fields = { uses: new Set<string>(), actions: new Set<string>(), related: new Set<string>() };
  const removed: Range[] = [];
  let title = '';
  let hasBody = false;
  for (const { node, directive } of blocks) {
    if (directive) {
      const { name, value } = directive;
      if (name === 'keywords') {
        fail(path, node, 'ore:keywords has been retired. Owner-approved search phrases belong in docs/guide/search/approved.json.');
      }
      if (name !== 'uses' && name !== 'actions' && name !== 'related') {
        fail(path, node, `Unexpected ore:${name} in an article.`);
      }
      if (name === 'actions' && audience !== 'operator') fail(path, node, 'ore:actions is only allowed in operator instructions.');
      for (const item of value.split(/\s+/)) {
        if (!item || (name === 'uses' && !factId.test(item)) || (name === 'actions' && !/^[a-z][a-z0-9_]*$/.test(item))
          || (name === 'related' && !topicId.test(item))) fail(path, node, `Invalid value for ore:${name}.`);
        fields[name].add(item);
      }
      removed.push(range(node));
      continue;
    }
    if (node.type === 'heading' && node.depth === 1) {
      const first = node.children[0];
      if (title || node.children.length !== 1 || first.type !== 'text' || !first.value.trim() || first.value.includes('\n')) {
        fail(path, node, 'Expected a single plain-text H1 title.');
      }
      title = first.value.trim();
      removed.push(range(node));
      continue;
    }
    if (!title) fail(path, node, 'Expected an H1 title before the body.');
    for (const part of walk(node)) {
      checkMarkup(path, part);
      hasBody ||= hasText(part);
      if (part.type !== 'link' && part.type !== 'definition') continue;
      if (safeLink(part.url)) continue;
      if (!part.url.endsWith('.md') || !topicId.test(part.url.slice(0, -3))) {
        fail(path, part, 'Expected a same-directory topic-id.md link, local anchor or HTTP(S) URL.');
      }
      fields.related.add(part.url.slice(0, -3));
    }
  }
  if (!title || !hasBody) fail(path, tree, 'Expected an H1 title and a nonempty body.');
  return { title, content: without(source, removed), uses: [...fields.uses], actions: [...fields.actions], related: [...fields.related] };
}
