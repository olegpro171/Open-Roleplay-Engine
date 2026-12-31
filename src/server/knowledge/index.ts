import { z } from 'zod';

export const searchQuery = z.string().trim().min(1).max(500);

const strings = z.array(z.string());
const material = z.strictObject({
  topic: z.string(), title: z.string(), content: z.string(), uses: strings, related: strings,
});
const technical = z.strictObject({
  topic: z.string(), title: z.string(), labels: strings,
  definitions: z.record(z.string(), z.json()).optional(),
});
export const publicIndex = z.strictObject({
  format: z.literal(2),
  technical: z.array(technical),
  facts: z.array(z.strictObject({ id: z.string(), source: z.string(), content: z.string() })).min(1),
  articles: z.array(material),
  phrases: z.array(z.strictObject({ topic: z.string(), terms: strings })),
});
export const operatorIndex = publicIndex.extend({
  technical: z.array(technical.extend({ actions: strings })),
  operator: z.array(material.extend({ actions: strings })),
});
export type PublicKnowledge = z.infer<typeof publicIndex>;
export type Knowledge = z.infer<typeof operatorIndex>;
export type Material = Knowledge['articles'][number];
export type Audience = 'articles' | 'operator';
export function materialPath(audience: Audience, { topic }: Pick<Material, 'topic'>) {
  return `docs/guide/${audience}/${topic}.md`;
}

export function factTopic(id: string) {
  return id.split('.')[0];
}
