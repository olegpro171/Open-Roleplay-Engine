import { z } from 'zod';
import { searchQuery, type Knowledge, type PublicKnowledge } from './index.js';
import { topicId } from './parser.js';
import { buildSearch, searchLimit, words } from './search.js';

const phrase = searchQuery.refine(value => words(value).length > 0, 'No searchable words');
const topic = z.string().regex(topicId);
const catalog = z.strictObject({
  phrases: z.array(z.strictObject({
    topic, audience: z.enum(['shared', 'operator']),
    en: z.array(phrase).optional(), ru: z.array(phrase).optional(),
  }).refine(row => row.en?.length || row.ru?.length, 'Supply at least one English or Russian phrase')),
  checks: z.array(z.strictObject({
    query: searchQuery, topic, top: z.number().int().min(1).max(searchLimit), index: z.enum(['mcp', 'guide']).default('mcp'),
  })).default([]),
});

type Check = z.infer<typeof catalog>['checks'][number];
export type CatalogSource = { path: string; source: string };

function parseCatalog({ path, source }: CatalogSource) {
  try {
    return catalog.parse(JSON.parse(source.replace(/^\uFEFF/, '')));
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : error}`);
  }
}

// Validate against actual content before filtering. A shared binding must never
// reveal an operator-only topic, even when no public articles exist.
export function compileCatalog(sources: CatalogSource[], sharedTopics: Set<string>, operatorTopics: Set<string>) {
  const shared: PublicKnowledge['phrases'] = [];
  const operator: Knowledge['phrases'] = [];
  const checks: Check[] = [];
  for (const file of sources) {
    const data = parseCatalog(file);
    const seen = new Set<string>();
    function requireTopic(id: string, scope: 'guide' | 'mcp') {
      if (!sharedTopics.has(id) && !(scope === 'mcp' && operatorTopics.has(id))) {
        throw new Error(`${file.path}: unknown ${scope} topic ${id}`);
      }
    }
    for (const { topic, audience, en = [], ru = [] } of data.phrases) {
      requireTopic(topic, audience === 'shared' ? 'guide' : 'mcp');
      const key = `${audience}/${topic}`;
      if (seen.has(key)) throw new Error(`${file.path}: duplicate phrase group ${key}`);
      seen.add(key);
      const row = { topic, terms: [...en, ...ru] };
      if (audience === 'shared') shared.push(row);
      operator.push(row);
    }
    for (const check of data.checks) {
      requireTopic(check.topic, check.index);
      checks.push(check);
    }
  }
  return { shared, operator, checks };
}

// Relevance is an editorial decision. Run these expectations only on request.
export function evaluateRelevance({ index, guide, checks }: { index: Knowledge; guide: PublicKnowledge; checks: Check[] }) {
  const search = { mcp: buildSearch(index), guide: buildSearch(guide) };
  return checks.map(check => {
    const results = search[check.index](check.query);
    return { ...check, results, passed: results.slice(0, check.top).includes(check.topic) };
  });
}
