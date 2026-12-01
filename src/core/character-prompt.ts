import { characterFields, type Character, type CharacterField, type PromptBlock } from '../shared/library.js';
import { modelText } from './model-text.js';
import { countNonblankText } from './tokens.js';

function characterFieldText(card: Character, field: CharacterField): string {
  return field === 'examples' ? card.mes_example : card[field];
}

export function estimateCharacterTextTokens(card: Character): number {
  let tokens = 0;
  for (const field of characterFields) {
    tokens += countNonblankText(modelText(characterFieldText(card, field)));
  }
  return tokens;
}

/** One expansion defines both outgoing field messages and eligible lore anchors. */
export function characterParts(block: PromptBlock, card: Character | null | undefined, legacyDescription = ''): { field: CharacterField; text: string }[] {
  if (!block.enabled || block.kind !== 'marker') return [];
  const fields = block.marker === 'character'
    ? characterFields.filter(field => (block.fields ?? characterFields).includes(field))
    : characterFields.filter(field => field === block.marker);
  return fields.flatMap(field => {
    const text = card ? characterFieldText(card, field) : field === 'description' ? legacyDescription : '';
    return modelText(text).trim() ? [{ field, text }] : [];
  });
}
