import { z } from 'zod';
import { tagLimits } from './tags.js';

// Inert author-supplied fields. Local organization and image references never
// enter the exchange format, and none of these values are prompt sources.
export const characterMetadataSchema = z.strictObject({
  creator: z.string(),
  creator_notes: z.string(),
  character_version: z.string(),
  tags: z.array(z.string()).max(tagLimits.metadataEntries),
  nickname: z.string().optional(),
  group_only_greetings: z.array(z.string()).optional(),
  creator_notes_multilingual: z.record(z.string(), z.string()).optional(),
});
export type CharacterMetadata = z.infer<typeof characterMetadataSchema>;

export function modernCharacter(source: Record<string, unknown>) {
  return source.spec === 'chara_card_v2' || source.spec === 'chara_card_v3';
}

export function embeddedCharacterBook(source: Record<string, unknown>) {
  const nested = source.data;
  const useNested = modernCharacter(source) && nested !== null && typeof nested === 'object' && !Array.isArray(nested);
  const hasNestedBook = useNested && Object.hasOwn(nested, 'character_book');
  const book: unknown = hasNestedBook ? Reflect.get(nested, 'character_book') : source.character_book;
  return { book, rootOnly: useNested && !hasNestedBook && source.character_book != null,
    ignoredRoot: hasNestedBook && source.character_book != null };
}
