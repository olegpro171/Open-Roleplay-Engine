import { expect, test } from 'vitest';
import { parseArticle, parseFacts } from '../src/server/knowledge/parser.js';

const begin = '<!-- ore:fact demo.one -->';
const end = '<!-- ore:end -->';
const example = [
  'Inline `<!-- ore:end -->` and `[example](../other.md)`.',
  'Literal &lt;!-- ore:end --&gt; and \\<!-- ore:end -->.',
  '',
  '```md',
  '<!-- ore:actions sample -->',
  '<!-- ore:keywords sample -->',
  '[example](../other.md)',
  '```',
].join('\n');

test('only marked contract blocks ship, retaining original Markdown and standalone link labels', () => {
  const input = [
    '\uFEFF# Unpublished',
    'Unpublished notes and [a link](internal.md).',
    begin,
    '',
    '## Demo',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| [*One*](../notes.md#one) | [Two][label] |',
    '',
    'See [three](https://example.org/three).',
    '',
    '[label]: ../src/private.ts',
    '',
    end,
    'Unpublished appendix.',
    '<!-- ore:fact demo.group.two -->',
    example,
    end,
  ].join('\n').replaceAll('\n', '\r\n');
  expect(parseFacts(input, 'contract.md')).toEqual([
    { id: 'demo.one', content: '## Demo\n\n| Name | Value |\n| --- | --- |\n| *One* | Two |\n\nSee three.' },
    { id: 'demo.group.two', content: example },
  ]);
  expect(parseFacts(example, 'unmarked.md')).toEqual([]);
});

test.each([
  [end, 1],
  ['<!-- ore:fact invalid -->', 1],
  ['<!-- ore:fact sample.a sample.b -->', 1],
  ['<!-- ore:fact demo.one', 1],
  ['<!-- ore:uses sample.a -->', 1],
  ['<!-- ore:unknown -->', 1],
  [`Unpublished\n${begin}\nMissing end`, 2],
  [`${begin}\n \n${end}`, 1],
  [`${begin}\n---\n${end}`, 1],
  [`${begin}\n\`\`\`\n\`\`\`\n${end}`, 1],
  [`${begin}\nBody\n<!-- ore:end extra -->`, 3],
  [`${begin}\nBody\n${begin}\n${end}`, 3],
  [`${begin}\nBody\n${end}\n${begin}\nDuplicate\n${end}`, 4],
  [`${begin}\nBody ${end}`, 2],
  [`> ${begin}`, 1],
  [`- ${begin}`, 1],
  [`${begin} ${end}`, 1],
  [`${begin}\n${end} trailing text`, 2],
  [`${begin}\n${example}`, 1],
] as const)('rejects ambiguous or unbalanced fact boundaries in %s', (input, line) => {
  expect(() => parseFacts(input, 'contract.md')).toThrow(`contract.md:${line}:`);
});

test('collects repeated article metadata and relative links in order without publishing directives', () => {
  const body = [
    '## Part 1',
    '',
    'Read [two](demo-two.md), [again](demo-two.md), [three][third] or [here](#part-1).',
    '',
    '[third]: demo-three.md',
    '',
    '[External](https://example.org/title) and <http://example.org>.',
    '',
    example,
  ].join('\n');
  const input = [
    '\uFEFF<!-- ore:uses demo.one demo.two -->',
    '# Example',
    '<!-- ore:related demo-one demo-two -->',
    '<!-- ore:uses demo.one demo.three -->',
    body,
    '<!-- ore:related demo-one -->',
  ].join('\n').replaceAll('\n', '\r\n');
  expect(parseArticle(input, 'sample.md', 'articles')).toEqual({
    title: 'Example', content: body, uses: ['demo.one', 'demo.two', 'demo.three'], actions: [],
    related: ['demo-one', 'demo-two', 'demo-three'],
  });
});

test.each(['articles', 'operator'] as const)('rejects legacy inline search phrases in %s', audience => {
  const input = '# Demo\nBody\n<!-- ore:keywords sample | example -->';
  expect(() => parseArticle(input, 'demo.md', audience)).toThrow(/demo.md:3:.*ore:keywords.*docs\/guide\/search\/approved\.json/);
});

test('operator materials support related instructions and actions independently of articles', () => {
  const content = '# Demo\n\n[Second](second.md)\n\n<!-- ore:related third -->';
  const input = content + '\n<!-- ore:actions inspect_lore analyze_prompt -->\n<!-- ore:actions inspect_lore -->';
  expect(parseArticle(input, 'demo.md', 'operator')).toEqual({
    title: 'Demo', content: '[Second](second.md)', uses: [], actions: ['inspect_lore', 'analyze_prompt'],
    related: ['second', 'third'],
  });
  expect(() => parseArticle(input, 'demo.md', 'articles')).toThrow('demo.md:6:');
  expect(parseArticle('# Demo\n\n    code', 'demo.md', 'articles').content).toBe('    code');
});

test.each([
  ['Body', 1],
  ['# **Title**\n\nBody', 1],
  ['# Title\n\n<!-- ore:related other -->', 1],
  ['# Title\n\n# Another title\n\nBody', 3],
  ['# Title\nBody\n<!-- ore:keywords a | | b -->', 3],
  ['# Title\nBody\n<!-- ore:related other.md -->', 3],
  ['# Title\nBody\n<!-- ore:uses missing -->', 3],
  ['# Title\nBody\n<!-- ore:actions -->', 3],
  ['# Title\nBody\n<!-- ore:actions one/two -->', 3],
  ['# Title\nBody\n<!-- ore:fact sample.a -->', 3],
  ['# Title\nBody\n<!-- ore:other abc -->', 3],
  ['# Title\nBody\n<!-- ore:uses\nsample.a -->', 3],
  ['# Title\nBody\n> <!-- ore:uses sample.a -->', 3],
  ['# Title\nBody <!-- ore:uses sample.a -->', 2],
] as const)('rejects malformed article structure in %s', (input, line) => {
  expect(() => parseArticle(input, 'article.md', 'operator')).toThrow(`article.md:${line}:`);
});

test.each([
  '<script>example()</script>',
  'Text <span>content</span>',
  '![image](https://example.org/demo.png)',
  '[example](../operator/demo.md)',
  '[example](/demo.md)',
  '[example](//example.org)',
  '[example](file:///example.md)',
  '[example](javascript&#x3a;example())',
  '[example](https://a:b@example.org)',
  '[example]: ../articles/demo.md',
  '> [example](../bad.md)',
])('rejects unsafe or out-of-scope article content %s', (input) => {
  expect(() => parseArticle(`# Demo\n\nBody\n\n${input}`, 'sample.md', 'articles')).toThrow('sample.md:5:');
});
