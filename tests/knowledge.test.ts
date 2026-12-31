import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { technicalTopics } from '../src/server/knowledge/catalog.js';
import { compileKnowledge, extractFacts, readContracts, readMaterials, type ArticleSource } from '../src/server/knowledge/compiler.js';
import { factImpact } from '../src/server/knowledge/impact.js';
import { knowledgeReader } from '../src/server/knowledge/query.js';
import { buildSearch } from '../src/server/knowledge/search.js';
import { newLorebook } from '../src/shared/lorebook.js';
import { markers } from '../src/shared/library.js';
import { russianMessages } from '../src/shared/localization-ru.js';
import { operatorGroups } from '../src/server/operator-actions.js';

const documents = readContracts('.');
const technical = compileKnowledge(documents, []);
const read = knowledgeReader(technical.index);
const search = buildSearch(technical.index);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ore-knowledge-'));
  roots.push(root);
  function add(path: string, content: string) {
    const file = join(root, 'docs/guide', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return { root, add };
}

test('the real contracts are usable without any guide, with factory values and live action names', () => {
  expect(technical.warnings).toEqual([]);
  expect(technical.index.operator).toEqual([]);
  expect(technical.guide.articles).toEqual([]);
  expect(JSON.stringify(technical.guide)).not.toMatch(/ore:fact|ore:end|Open decisions and scope/);
  const book = newLorebook();
  expect(read({ topic: 'lorebooks' })).toMatchObject({
    actions: expect.arrayContaining(['inspect_lore', 'preview_lorebook_extraction', 'export_record']),
    definitions: { lorebooks: { defaults: { tokenBudget: book.tokenBudget, scanDepth: book.scanDepth },
      worldInfoPositions: { 0: 'before_char', 1: 'after_char', 2: 'before_note', 3: 'after_note', 4: 'history' },
      worldInfoHistoryRoles: { 0: 'system', 1: 'user', 2: 'assistant' },
    } },
    facts: expect.arrayContaining([expect.objectContaining({ id: 'lorebooks.scan' })]),
  });
  expect(read({ topic: 'prompts' })).toMatchObject({ definitions: { prompts: { markers } } });
  expect(new Set(technical.index.technical.flatMap(item => item.actions)))
    .toEqual(new Set(Object.values(operatorGroups).flatMap(group => Object.keys(group.actions))));
  for (const { id, content } of technical.index.facts) {
    expect(read({ fact: id })).toMatchObject({ fact: { id, content } });
  }
  expect(read({ topic: 'constructor' })).toEqual({ code: 'unknown_topic' });
  expect(read({ fact: '../../AGENTS.md' })).toEqual({ code: 'unknown_fact' });
});

test('technical search indexes IDs, actions and shipped feature labels without editorial phrases', () => {
  expect(search('lorebooks')[0]).toBe('lorebooks');
  expect(search('lorebooks.scan')[0]).toBe('lorebooks');
  expect(search('create_lorebook_entry')[0]).toBe('lorebooks');
  const label = russianMessages['labels.library.lorebooks'];
  expect(buildSearch(technical.guide)(label)[0]).toBe('lorebooks');
  const pins = russianMessages['pins.title'];
  expect(search(pins.replaceAll('ё', 'е').toUpperCase())[0]).toBe('pins');
  expect(search('закреплёнными ходами')[0]).toBe('pins');
  expect(search('ｐｉｎｓ ' + pins)[0]).toBe('pins');
  expect(read({ search: label })).toEqual({
    results: expect.arrayContaining([{ topic: 'lorebooks', title: technicalTopics.lorebooks.title }]),
  });
});

test('compiles one edition per audience and resolves cyclic edges one hop at a time', () => {
  const { root, add } = fixture();
  add('AGENTS.md', 'Private authoring metadata');
  add('AUTHORING.md', 'Private authoring metadata');
  expect(readMaterials(root)).toEqual([]);
  add('articles/demonstration.md', '# Sample article\n\n<!-- ore:uses lorebooks.scan prompts.sources -->\nPolychrome shapes. [Second](other.md)');
  add('articles/other.md', '# Other article\n\n<!-- ore:related demonstration -->\nSecond article body');
  add('operator/demonstration.md', '# Private title\n\n<!-- ore:related subtask -->\n<!-- ore:uses pins.budget -->\n<!-- ore:actions list_chats -->\nPrivate body');
  add('operator/subtask.md', '# Synthetic target\n\n<!-- ore:related demonstration -->\n<!-- ore:actions manage_certificate -->\nXylographic sample');
  const { index, guide, warnings } = compileKnowledge(documents, readMaterials(root));
  expect(warnings).toEqual([]);
  const lookup = knowledgeReader(index);
  const answer = lookup({ topic: 'demonstration' });
  expect(answer).toMatchObject({
    title: 'Sample article',
    guide: { title: 'Sample article', content: expect.stringContaining('Polychrome shapes') },
    agentInstructions: { title: 'Private title', content: 'Private body' },
    actions: expect.arrayContaining(['list_chats', 'inspect_lore', 'analyze_prompt', 'pin_turn']),
    facts: [{ id: 'lorebooks.scan' }, { id: 'prompts.sources' }, { id: 'pins.budget' }],
    relatedTopics: expect.arrayContaining([expect.objectContaining({ topic: 'other' })]),
    relatedInstructions: [{ topic: 'subtask', title: 'Synthetic target' }],
  });
  expect(JSON.stringify(answer)).not.toMatch(/Xylographic|Second article body|manage_certificate/);
  expect(lookup({ topic: 'subtask' })).toMatchObject({
    agentInstructions: { content: 'Xylographic sample' },
    relatedInstructions: [{ topic: 'demonstration', title: 'Private title' }],
  });
  expect(JSON.stringify(guide)).not.toMatch(/subtask|Private title|Private body|Xylographic|manage_certificate|Private authoring/);
  expect(JSON.stringify(index)).not.toMatch(/Private authoring/);
  const publicSearch = buildSearch(guide);
  expect(publicSearch('xylographic')).toEqual([]);
  expect(publicSearch('polychrome')).toEqual(['demonstration']);
  expect(lookup({ search: 'xylographic' })).toEqual({ results: [{ topic: 'subtask', title: 'Synthetic target' }] });
  expect(lookup({ search: 'polychrome' })).toEqual({ results: [{ topic: 'demonstration', title: 'Sample article' }] });

  const previous = new Map(index.facts.map(item => [item.id, item.content]));
  previous.set('lorebooks.scan', 'Previous prose');
  previous.set('pins.budget', 'Previous budget');
  expect(factImpact(index, previous)).toEqual([
    { id: 'lorebooks.scan', change: 'changed', affected: ['docs/guide/articles/demonstration.md'] },
    { id: 'pins.budget', change: 'changed', affected: ['docs/guide/operator/demonstration.md'] },
  ]);
});

test('bad references, including links to a different audience, block publication', () => {
  const sample: ArticleSource = { audience: 'operator', topic: 'sample', source: '# Test\n\nX\n' };
  const publicOnly: ArticleSource = { ...sample, topic: 'public', audience: 'articles' };
  const attempt = (marker: string) => () => compileKnowledge(documents, [
    { ...sample, source: sample.source + marker }, publicOnly,
  ]);
  expect(attempt('<!-- ore:actions stale_action -->')).toThrow(/sample.md.*stale_action/);
  expect(attempt('<!-- ore:uses lorebooks.retired -->')).toThrow(/sample.md.*lorebooks.retired/);
  expect(attempt('<!-- ore:related public -->')).toThrow(/missing operator target public/);
  expect(attempt('[broken](missing.md)')).toThrow(/missing operator target missing/);
  expect(() => compileKnowledge(documents, [sample, { ...publicOnly, source: publicOnly.source + '<!-- ore:related sample -->' }]))
    .toThrow(/missing articles target sample/);
  expect(() => extractFacts([documents[0], { path: 'second.md', source: documents[0].source }])).toThrow(/duplicate fact/);
  expect(() => compileKnowledge(documents, [sample, sample])).toThrow(/Duplicate material.*operator\/sample\.md/);
});

test.each(['articles/Invalid.md', 'articles/ru/example.md', 'operator/en/example.md'])('rejects invalid names and language folders in %s', path => {
  const { root, add } = fixture();
  add(path, '# Example\n\nBody');
  expect(() => readMaterials(root)).toThrow('docs/guide/' + path.split('/').slice(0, 2).join('/'));
});
