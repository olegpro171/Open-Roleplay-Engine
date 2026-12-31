import { factTopic, type Knowledge, type Material } from './index.js';
import { buildSearch } from './search.js';

type Request = { search?: string; topic?: string; fact?: string; list?: 'topics' | 'facts' };

export function knowledgeReader(index: Knowledge) {
  const search = buildSearch(index);
  const facts = new Map(index.facts.map(fact => [fact.id, fact]));
  const technical = new Map(index.technical.map(item => [item.topic, item]));
  const articles = new Map(index.articles.map(item => [item.topic, item]));
  const operator = new Map(index.operator.map(item => [item.topic, item]));
  const all = new Set([...technical.keys(), ...articles.keys(), ...operator.keys()]);
  function heading(topic: string) {
    return { topic, title: articles.get(topic)?.title ?? technical.get(topic)?.title ?? operator.get(topic)?.title };
  }
  function text(item?: Material) {
    return item && { title: item.title, content: item.content };
  }

  return ({ topic, search: query, fact, list }: Request) => {
    if (query) return { results: search(query).map(heading) };
    if (list === 'topics') return { topics: [...all].map(heading) };
    if (list === 'facts') return { facts: index.facts.map(({ id, source }) => ({ id, source })) };
    if (fact) {
      const item = facts.get(fact);
      return item ? { topic: factTopic(fact), fact: item } : { code: 'unknown_fact' };
    }
    if (!topic || !all.has(topic)) return { code: 'unknown_topic' };
    const article = articles.get(topic);
    const notes = operator.get(topic);
    const selected = new Set([...(article?.uses ?? []), ...(notes?.uses ?? [])]);
    const references = new Set([topic, ...[...selected].map(factTopic)]);
    const actions = new Set(notes?.actions);
    const definitions = new Map<string, Knowledge['technical'][number]['definitions']>();
    for (const id of references) {
      const item = technical.get(id);
      if (item?.definitions) definitions.set(id, item.definitions);
      for (const action of item?.actions ?? []) actions.add(action);
    }
    for (const id of facts.keys()) if (factTopic(id) === topic) selected.add(id);
    // Follow no edges here. In particular, linked instructions cannot bring in
    // their own actions, text or downstream facts without an explicit request.
    return {
      ...heading(topic), guide: text(article), agentInstructions: text(notes),
      facts: [...selected].map(id => facts.get(id)),
      definitions: Object.fromEntries(definitions), actions: [...actions],
      relatedTopics: [...new Set([...(article?.related ?? []), ...references])].filter(id => id !== topic).map(heading),
      relatedInstructions: (notes?.related ?? []).map(id => ({ topic: id, title: operator.get(id)?.title })),
    };
  };
}
