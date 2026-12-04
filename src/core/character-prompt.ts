import { characterFields, type Character, type CharacterField, type PromptBlock, type PromptSources } from '../shared/library.js';
import { modelText } from './model-text.js';
import { replaceNameMacros } from './names.js';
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

type CharacterPart = { field: CharacterField; text: string };

/** Lore anchors and outgoing fields must agree after macro and image processing. */
export function characterParts(block: PromptBlock, sources?: PromptSources, legacyDescription = ''): CharacterPart[] {
  if (!block.enabled || block.kind !== 'marker') return [];
  const card = sources?.character;
  const fields = block.marker === 'character'
    ? characterFields.filter(field => (block.fields ?? characterFields).includes(field))
    : characterFields.filter(field => field === block.marker);
  return fields.flatMap(field => {
    const raw = card ? characterFieldText(card, field) : field === 'description' ? legacyDescription : '';
    const text = modelText(field === 'name' ? raw : replaceNameMacros(raw, sources?.persona?.name ?? 'You', card?.name ?? 'Character'));
    return text.trim() ? [{ field, text }] : [];
  });
}

// Model-facing labels are independent of the interface language and editable marker names.
function profileText(label: string, name: string, body: string): string {
  const heading = name.trim() ? `${label}: ${name}` : `${label}:`;
  if (body.trim()) return `${heading}\n${body}`;
  return name.trim() ? heading : '';
}

const sectionLabels = { personality: 'Personality', scenario: 'Scenario', examples: 'Example dialogue' };

export function characterProfile(parts: CharacterPart[]): string {
  let name = '';
  const sections: string[] = [];
  for (const { field, text } of parts) {
    if (field === 'name') name = text;
    else if (field === 'description') sections.push(text);
    else sections.push(`${sectionLabels[field]}:\n${text}`);
  }
  return profileText('Character profile', name, sections.join('\n\n'));
}

export function personaProfile(name: string, resolvedDescription: string): string {
  return profileText('Player persona', modelText(name), resolvedDescription);
}
