import { factTopic, materialPath, type Knowledge } from './index.js';

export function factImpact(index: Knowledge, previous: Map<string, string>) {
  const current = new Map(index.facts.map(fact => [fact.id, fact.content]));
  const changes = [];
  for (const id of new Set([...previous.keys(), ...current.keys()])) {
    if (previous.get(id) === current.get(id)) continue;
    const affected: string[] = [];
    for (const audience of ['articles', 'operator'] as const) {
      for (const material of index[audience]) {
        if (material.topic === factTopic(id) || material.uses.includes(id)) {
          affected.push(materialPath(audience, material));
        }
      }
    }
    changes.push({ id, change: !current.has(id) ? 'removed' : !previous.has(id) ? 'added' : 'changed', affected });
  }
  return changes;
}
