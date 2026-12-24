import { factTopic, type Knowledge, type PublicKnowledge } from './index.js';

export const searchLimit = 10;

const stop = new Set(('а в во и на по от с за о к из как что где для ли почему при или у я мне мой моя ' +
  'the a an and or on of in for my i is it how why to does do can with ore').split(' '));

export function words(text: string) {
  const tokens = text.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.filter(word => !stop.has(word));
}

// Index word prefixes for Russian endings and English inflections. Give exact
// matches and multi-word task descriptions more weight than incidental prose.
function fields() {
  const full = new Map<string, number>(), prefixes = new Map<string, number>();
  const phrases = new Set<string>();
  function add(text: string, weight: number, phrase = false) {
    const tokens = words(text);
    if (phrase && tokens.length > 1) phrases.add(tokens.join(' '));
    for (const token of tokens) {
      full.set(token, Math.max(full.get(token) ?? 0, weight));
      if (token.length >= 5) {
        const prefix = token.slice(0, 5);
        prefixes.set(prefix, Math.max(prefixes.get(prefix) ?? 0, weight));
      }
    }
  }
  function score(tokens: string[]) {
    let matches = 0, total = 0;
    const query = tokens.join(' ');
    for (const token of new Set(tokens)) {
      const weight = Math.max(full.get(token) ?? 0, (prefixes.get(token.slice(0, 5)) ?? 0) * 0.65);
      if (weight) matches++;
      total += weight;
    }
    if (!matches) return 0;
    const exact = phrases.has(query);
    const contains = !exact && [...phrases].some(phrase => (' ' + query + ' ').includes(' ' + phrase + ' '));
    return total + matches * 2 + (exact ? 50 : contains ? 20 : 0);
  }
  return { add, score };
}

export function buildSearch(index: Knowledge | PublicKnowledge) {
  const entries = new Map<string, ReturnType<typeof fields>>();
  function get(topic: string) {
    let entry = entries.get(topic);
    if (!entry) {
      entry = fields();
      entry.add(topic, 15);
      entries.set(topic, entry);
    }
    return entry;
  }
  for (const item of index.technical) {
    const entry = get(item.topic);
    entry.add(item.title, 9, true);
    for (const label of item.labels) entry.add(label, 9, true);
    if ('actions' in item) for (const action of item.actions) entry.add(action, 4, true);
  }
  for (const { id, content } of index.facts) {
    const entry = get(factTopic(id));
    entry.add(id, 5, true);
    entry.add(content, 1);
  }
  if ('operator' in index) {
    for (const item of index.operator) {
      for (const action of item.actions) get(item.topic).add(action, 4, true);
    }
  }
  for (const item of [...index.articles, ...('operator' in index ? index.operator : [])]) {
    const entry = get(item.topic);
    entry.add(item.title, 14, true);
    entry.add(item.content, 2);
    for (const id of item.uses) entry.add(id, 4);
  }
  for (const { topic, terms } of index.phrases) {
    const entry = get(topic);
    for (const term of terms) entry.add(term, 12, true);
  }
  return (query: string) => {
    // Preserve literal topic IDs even if every part is a stop word.
    const id = query.trim().toLowerCase();
    const tokens = words(query);
    return [...entries].map(([topic, entry]) => ({ topic, score: topic === id ? Infinity : entry.score(tokens) }))
      .filter(row => row.score > 0)
      .sort((a, b) => b.score - a.score || a.topic.localeCompare(b.topic, 'en'))
      .slice(0, searchLimit)
      .map(row => row.topic);
  };
}
