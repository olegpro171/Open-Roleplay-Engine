import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compileFrom, compileKnowledge, contracts, readContracts, type ArticleSource } from '../src/server/knowledge/compiler.js';
import { compileCatalog, evaluateRelevance } from '../src/server/knowledge/editorial.js';
import { operatorIndex, publicIndex } from '../src/server/knowledge/index.js';
import { knowledgeReader } from '../src/server/knowledge/query.js';
import { buildSearch, searchLimit } from '../src/server/knowledge/search.js';

const documents = readContracts('.');
const group = { topic: 'memory', audience: 'shared', en: ['zigzag triangles', 'polychrome mosaics'] };
const sample = { topic: 'sample', audience: 'shared', en: ['zigzag', 'triangles'] };
const catalog = (data: unknown) => ({ path: 'approved.json', source: JSON.stringify(data) });

test('exact topic IDs stay discoverable even when tokenization would discard or split the name', () => {
  const compiled = compileKnowledge(documents, [
    { topic: 'how-to', audience: 'articles', source: '# One\n\nFirst body' },
    { topic: 'demo-workflow', audience: 'articles', source: '# Two\n\nSecond body' },
    { topic: 'alternate', audience: 'articles', source: '# Demo workflow\n\nOther body' },
  ]);
  const search = buildSearch(compiled.index);
  expect(search('HOW-TO')).toEqual(['how-to']);
  expect(search('demo-workflow').slice(0, 2)).toEqual(['demo-workflow', 'alternate']);
});

test('a technical topic accepts English phrases without an article and ranks an exact phrase above scattered matches', () => {
  const materials: ArticleSource[] = [
    { topic: 'sample', audience: 'articles', source: '# Example\n\nSample text.' },
    { topic: 'prose', audience: 'articles', source: '# Shapes\n\nZigzag triangles.' },
  ];
  const { index, guide } = compileKnowledge(documents, materials, [catalog({ phrases: [sample, group] })]);
  const read = knowledgeReader(index);
  for (const search of [buildSearch(index), buildSearch(guide)]) {
    expect(search('The ZIGZAG triangles!')).toEqual(['memory', 'sample', 'prose']);
    expect(search('more zigzag triangles here').slice(0, 3)).toEqual(['memory', 'sample', 'prose']);
    expect(search('The POLYCHROME mosaics?')).toEqual(['memory']);
    expect(search('polychromatic mosaic')).toEqual(['memory']);
    expect(search('ｚｉｇｚａｇ mosaics')[0]).toBe('memory');
    expect(search('?! why или')).toEqual([]);
  }
  expect(read({ search: 'polychrome mosaics' })).toEqual(read({ search: 'POLYCHROME MOSAICS' }));
  expect(read({ topic: 'memory' })).toMatchObject({ guide: undefined, agentInstructions: undefined });
  expect(JSON.stringify(read({ topic: 'memory' }))).not.toContain('polychrome mosaics');
});

test('one phrase can point to multiple topics, with stable ties and the same result limit as MCP', () => {
  const topics = Array.from({ length: searchLimit + 2 }, (_, i) => 'demo-' + String(i).padStart(2, '0'));
  const materials = topics.map(topic => ({ topic, audience: 'articles' as const, source: '# Synthetic\n\nBody' }));
  const phrases = topics.map(topic => ({ topic, audience: 'shared', en: ['synthetic hexagon'] })).reverse();
  const { index } = compileKnowledge(documents, materials, [catalog({ phrases })]);
  const search = 'synthetic hexagon';
  const expected = topics.slice(0, searchLimit);
  expect(buildSearch(index)(search)).toEqual(expected);
  expect(knowledgeReader(index)({ search })).toEqual({ results: expected.map(topic => ({ topic, title: 'Synthetic' })) });
});

test('operator phrases stay private for technical, combined, and operator-only topics, even after serialization', () => {
  const materials: ArticleSource[] = [
    { topic: 'sample', audience: 'articles', source: '# Shared\n\nBody.' },
    { topic: 'sample', audience: 'operator', source: '# Supplement\n\nPrivate.' },
    { topic: 'internal', audience: 'operator', source: '# Internal\n\nPrivate.' },
  ];
  const phrases = [sample, group,
    { topic: 'sample', audience: 'operator', en: ['icosahedral'] },
    { topic: 'internal', audience: 'operator', en: ['octahedral'] },
    { topic: 'memory', audience: 'operator', en: ['pentagonal'] },
  ];
  const { guide, index } = compileKnowledge(documents, materials, [catalog({ phrases })]);
  const shared = buildSearch(publicIndex.parse(JSON.parse(JSON.stringify(guide))));
  const local = buildSearch(operatorIndex.parse(JSON.parse(JSON.stringify(index))));
  expect(JSON.stringify(guide)).not.toMatch(/icosahedral|octahedral|pentagonal|Supplement/);
  for (const [query, topic] of [['icosahedral', 'sample'], ['octahedral', 'internal'], ['pentagonal', 'memory']]) {
    expect(shared(query)).toEqual([]);
    expect(local(query)).toEqual([topic]);
  }
  expect(shared('zigzag')).toEqual(local('zigzag'));
  expect(shared('zigzag')).toContain('sample');
});

test('review is an opt-in, additive local preview, even when the review file is broken', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'ore-review-'));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const folder = join(root, 'docs/guide/search');
  mkdirSync(folder, { recursive: true });
  for (const file of contracts) copyFileSync(file, join(root, file));
  const pending = join(folder, 'review.json');
  const approved = join(folder, 'approved.json');
  const entry = { topic: 'memory', audience: 'shared', en: ['tetragonal'] };
  writeFileSync(pending, JSON.stringify({ phrases: [entry], checks: [{ query: 'tetragonal', topic: 'memory', top: 1 }] }));
  const initial = compileFrom(root);
  expect(initial.checks).toEqual([]);
  expect(initial.index.phrases).toEqual([]);
  expect(initial.guide.phrases).toEqual([]);
  writeFileSync(approved, JSON.stringify({ phrases: [group] }));
  const published = compileFrom(root);
  const preview = compileFrom(root, { review: true });
  expect(preview.checks).toHaveLength(1);
  for (const key of ['index', 'guide'] as const) {
    expect(JSON.stringify(published[key])).not.toContain('tetragonal');
    expect(buildSearch(published[key])('tetragonal')).toEqual([]);
    expect(buildSearch(preview[key])('tetragonal')).toEqual(['memory']);
    expect(buildSearch(preview[key])('polychrome mosaics')).toEqual(['memory']);
  }
  writeFileSync(pending, '{');
  expect(compileFrom(root)).toEqual(published);
  expect(() => compileFrom(root, { review: true })).toThrow('review.json');
  writeFileSync(approved, '{');
  expect(() => compileFrom(root)).toThrow('approved.json');
});

test('editorial expectations use the selected ranking without entering either artifact or blocking compilation', () => {
  const phrases = [{ ...group, audience: 'operator' }];
  const check = { topic: 'memory', query: 'tesseract zigzag triangles', top: 1 };
  const compiled = compileKnowledge(documents, [], [catalog({
    phrases, checks: [check, { ...check, index: 'guide' }, { ...check, topic: 'overview' }],
  })]);
  expect(JSON.stringify([compiled.index, compiled.guide])).not.toContain('tesseract');
  expect(evaluateRelevance(compiled)).toMatchObject([
    { index: 'mcp', passed: true, results: ['memory'] },
    { index: 'guide', passed: false, results: [] },
    { index: 'mcp', passed: false, results: ['memory'] },
  ]);
});

test.each([
  { phrases: [{ ...group, topic: 'unknown' }] },
  { phrases: [{ ...group, topic: 'internal' }] },
  { phrases: [{ ...group, audience: 'other' }] },
  { phrases: [{ ...group, en: ['  '] }] },
  { phrases: [{ ...group, en: ['???'] }] },
  { phrases: [{ ...group, en: ['the and of'] }] },
  { phrases: [{ ...group, en: [] }] },
  { phrases: [{ ...group, ru: ['пример'] }] },
  { phrases: [{ topic: 'memory', audience: 'shared', ru: ['пример'] }] },
  { phrases: [{ ...group, fr: ['extra'] }] },
  { phrases: [group, group] },
  { phrases: [], checks: [{ query: 'xyz', topic: 'internal', index: 'guide', top: 2 }] },
  { phrases: [], checks: [{ query: 'xyz', topic: 'missing', top: 1 }] },
  { phrases: [], checks: [{ query: 'xyz', topic: 'memory', top: searchLimit + 1 }] },
  { phrases: [], checks: [{ query: 'xyz', topic: 'memory', top: 0 }] },
])('rejects invalid catalog input %# with the file name', input => {
  expect(() => compileCatalog([catalog(input)], new Set(['memory']), new Set(['internal']))).toThrow('approved.json');
});
