import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { englishMessages } from '../../shared/localization-en.js';
import { russianMessages } from '../../shared/localization-ru.js';
import { operatorGroups } from '../operator-actions.js';
import { technicalTopics } from './catalog.js';
import { applicationDefinitions } from './definitions.js';
import { compileCatalog, type CatalogSource } from './editorial.js';
import { factTopic, materialPath, operatorIndex, publicIndex, type Audience, type Knowledge } from './index.js';
import { parseArticle, parseFacts, topicId } from './parser.js';

export const contracts = ['CONCEPTS.md', 'docs/COMPATIBILITY.md', 'docs/CONTEXT.md', 'docs/DATA.md', 'docs/RELEASES.md'];
const audiences = ['articles', 'operator'] as const;
export type ArticleSource = { topic: string; audience: Audience; source: string };
export type Contract = { path: string; source: string };

function read(root: string, path: string) {
  const file = join(root, path);
  if (!lstatSync(file).isFile()) throw new Error(`${path}: expected a regular file`);
  return readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
}

export function readContracts(root: string): Contract[] {
  if (!lstatSync(join(root, 'docs')).isDirectory()) throw new Error('Expected a docs directory');
  return contracts.map(path => ({ path, source: read(root, path) }));
}

function directory(root: string, path: string) {
  if (!lstatSync(join(root, path)).isDirectory()) throw new Error(`${path}: expected a directory`);
  return readdirSync(join(root, path)).filter(name => !name.startsWith('.')).sort();
}

// Only published roots are eligible. Never follow links into other projects, data or drafts.
export function readMaterials(root: string) {
  const articles: ArticleSource[] = [];
  const guide = 'docs/guide';
  if (!existsSync(join(root, guide))) return articles;
  const paths = directory(root, guide);
  for (const audience of audiences) {
    if (!paths.includes(audience)) continue;
    const folder = `${guide}/${audience}`;
    for (const file of directory(root, folder)) {
      const topic = file.slice(0, -3);
      if (!file.endsWith('.md') || !topicId.test(topic)) throw new Error(`${folder}/${file}: invalid article filename`);
      articles.push({ topic, audience, source: read(root, `${folder}/${file}`) });
    }
  }
  return articles;
}

export function extractFacts(documents: Contract[]) {
  const facts = new Map<string, Knowledge['facts'][number]>();
  for (const { path, source } of documents) {
    for (const fact of parseFacts(source, path)) {
      const previous = facts.get(fact.id);
      if (previous) throw new Error(`${path}: duplicate fact ${fact.id} (also in ${previous.source})`);
      if (!Object.hasOwn(technicalTopics, factTopic(fact.id))) throw new Error(`${path}: unknown technical topic for ${fact.id}`);
      facts.set(fact.id, { ...fact, source: path });
    }
  }
  return facts;
}

function validateLinks(index: Knowledge, audience: Audience) {
  const items = index[audience];
  const topics = new Set(items.map(item => item.topic));
  for (const item of items) {
    const path = materialPath(audience, item);
    for (const id of item.related) {
      // Resolve a single edge within the same audience. Cycles are legitimate navigation.
      if (!topics.has(id)) throw new Error(`${path}: missing ${audience} target ${id}`);
    }
  }
}

export function compileKnowledge(documents: Contract[], materials: ArticleSource[], catalogs: CatalogSource[] = []) {
  const warnings: string[] = [];
  const facts = extractFacts(documents);
  const actions = new Set(Object.values(operatorGroups).flatMap(group => Object.keys(group.actions)));
  function validateActions(names: string[], source: string) {
    for (const name of names) if (!actions.has(name)) throw new Error(`${source}: unknown MCP action ${name}`);
  }
  const definitions = new Map(Object.entries(applicationDefinitions()));
  for (const topic of definitions.keys()) {
    if (!Object.hasOwn(technicalTopics, topic)) throw new Error(`Unlinked application definitions: ${topic}`);
  }
  const factTopics = new Set([...facts.keys()].map(factTopic));
  const covered = new Set<string>();
  const technical = Object.entries(technicalTopics).map(([topic, metadata]) => {
    if (!topicId.test(topic) || !factTopics.has(topic)) throw new Error(`Missing facts for technical topic: ${topic}`);
    validateActions(metadata.actions, topic);
    for (const action of metadata.actions) covered.add(action);
    const labels = (metadata.labels ?? []).flatMap(key => [englishMessages[key], russianMessages[key]]);
    return { topic, ...metadata, labels, definitions: definitions.get(topic) };
  });
  for (const name of actions) if (!covered.has(name)) warnings.push(`No technical topic for MCP action ${name}`);

  const articles: Knowledge['articles'] = [], operator: Knowledge['operator'] = [];
  const seen = new Set<string>();
  const missingFacts: string[] = [];
  for (const { audience, topic, source } of materials) {
    const path = materialPath(audience, { topic });
    if (seen.has(path)) throw new Error(`Duplicate material: ${path}`);
    seen.add(path);
    const { actions: names, ...article } = parseArticle(source, path, audience);
    for (const id of article.uses) if (!facts.has(id)) missingFacts.push(`${path}: missing fact ${id}`);
    validateActions(names, path);
    const row = { topic, ...article };
    if (audience === 'articles') articles.push(row);
    else operator.push({ ...row, actions: names });
  }
  if (missingFacts.length) throw new Error(missingFacts.join('\n'));

  // Produce separate artifacts before indexing, including separate search terms and link targets.
  const phrases = compileCatalog(catalogs, new Set([...technical, ...articles].map(item => item.topic)),
    new Set(operator.map(item => item.topic)));
  const shared = { format: 2, facts: [...facts.values()], articles };
  const guide = publicIndex.parse({ ...shared, technical: technical.map(({ actions: _, ...entry }) => entry), phrases: phrases.shared });
  const index = operatorIndex.parse({ ...shared, technical, operator, phrases: phrases.operator });
  for (const audience of audiences) validateLinks(index, audience);
  return { guide, index, warnings, checks: phrases.checks };
}

export function compileFrom(root: string, options: { review?: boolean } = {}) {
  const contracts = readContracts(root);
  const materials = readMaterials(root);
  const catalogs: CatalogSource[] = [];
  const folder = 'docs/guide/search';
  if (existsSync(join(root, folder))) {
    const names = directory(root, folder);
    for (const name of names) {
      if (name === 'review.json' && !options.review) continue;
      if (name !== 'approved.json' && name !== 'review.json') throw new Error(`${folder}/${name}: unexpected search file`);
      const path = `${folder}/${name}`;
      catalogs.push({ path, source: read(root, path) });
    }
  }
  return compileKnowledge(contracts, materials, catalogs);
}
