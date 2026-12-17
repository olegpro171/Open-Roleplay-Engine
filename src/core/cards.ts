import { z } from 'zod';
import { diagnosticMessage, message, MessageError } from '../shared/localization.js';
import { cardInstructionFields, readCardInstruction, readCharacterDepthPrompt } from '../shared/card-instructions.js';
import { parseImported } from './import-validation.js';
import { readCharacterAlternateGreetings, characterSchema, libraryCharacterSchema, personaSchema, type Character, type LibraryCharacter, type Persona } from '../shared/library.js';
import type { Lorebook } from '../shared/lorebook.js';
import { exportLorebook } from './lorebook-formats.js';
import { AppError } from './errors.js';
import { maxSavedJsonDepth, withinJsonDepth } from './json-depth.js';

export function assertCharacterSourceDepth(source: unknown) {
  // The saved character places the entire imported object under its source field.
  if (!withinJsonDepth(source, maxSavedJsonDepth - 1)) {
    throw new AppError(400, 'character_metadata_depth', message('errors.character_metadata_depth'));
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new MessageError(message('importErrors.expected_a_card_json_object'));
  return value;
}
export function importCharacter(value: unknown): Character {
  const source = object(value);
  if (source.spec !== undefined && source.spec !== 'chara_card_v2' && source.spec !== 'chara_card_v3') throw new MessageError(message("importErrors.only_legacy_character_card_v2_and_v3_cards"));
  const data = source.spec === 'chara_card_v2' || source.spec === 'chara_card_v3' ? object(source.data) : source;
  const fields = Object.fromEntries(['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'].map(key => [key, data[key] ?? '']));
  if (data.alternate_greetings !== undefined) fields.alternate_greetings = data.alternate_greetings ?? [];
  return parseImported(characterSchema, { ...fields, source });
}

export function cardInstructionNotices(card: Character) {
  const invalid: string[] = cardInstructionFields.filter(field => !readCardInstruction(card, field).success);
  if (!readCharacterDepthPrompt(card).success) invalid.push('extensions.depth_prompt');
  return invalid.map(field => ({ code: 'invalid_card_instruction', field, ...diagnosticMessage(message('importErrors.invalidInstruction')) }));
}

export function exportCharacter(card: LibraryCharacter, linkedBook?: Lorebook | null): Record<string, unknown> {
  const original = card.source ?? {};
  const oldData = original.spec === 'chara_card_v2' || original.spec === 'chara_card_v3' ? object(original.data) : original;
  const { source: _source, lorebookId: _lorebookId, titleComment: _titleComment, speechColor: _speechColor, depth_prompt, ...fields } = libraryCharacterSchema.parse(card);
  const greetings = readCharacterAlternateGreetings(card);
  const result = { ...original, ...fields, spec: original.spec === 'chara_card_v3' ? 'chara_card_v3' : 'chara_card_v2', spec_version: original.spec === 'chara_card_v3' ? '3.0' : '2.0', data: {
    creator_notes: '', system_prompt: '', post_history_instructions: '', tags: [], creator: '', character_version: '', extensions: {},
    ...oldData, ...fields, ...(greetings.success ? { alternate_greetings: greetings.data } : {}),
  } };
  if (depth_prompt !== undefined) {
    // An explicit note replacement also repairs an invalid extension container.
    // Unrelated saves keep that original value because depth_prompt is absent.
    const preserved = oldData.extensions && typeof oldData.extensions === 'object' && !Array.isArray(oldData.extensions) ? object(oldData.extensions) : {};
    const oldNote = preserved.depth_prompt && typeof preserved.depth_prompt === 'object' && !Array.isArray(preserved.depth_prompt) ? object(preserved.depth_prompt) : {};
    result.data.extensions = { ...preserved, depth_prompt: { ...oldNote, ...depth_prompt } };
  }
  // An explicit relation, including None, supersedes the preserved import.
  // Absence exists only on older, not-yet-extracted cards.
  if (linkedBook !== undefined) {
    const output: Record<string, unknown> = result.data;
    if (linkedBook) {
      const exported = exportLorebook(linkedBook, original.spec === 'chara_card_v3' ? 'v3' : 'v2');
      output.character_book = original.spec === 'chara_card_v3' ? exported.data : exported;
    } else delete output.character_book;
    delete (result as Record<string, unknown>).character_book;
  }
  return result;
}

// Keep the external keys intact, including names shared with Object.prototype.
const personaMap = z.custom<Record<string, unknown>>(isObject, {
  params: { localized: message('validation.type', { expected: 'object' }) },
});
const personaMaps = z.object({ personas: personaMap, persona_descriptions: personaMap.default({}) });
const personaBackup = z.object({
  personas: z.array(z.object({
    name: personaSchema.shape.name,
    record: z.object({ description: personaSchema.shape.description.nullish() }).nullish(),
  }).transform(({ name, record }) => ({ name, description: record?.description ?? '' }))),
});

export function importPersonas(value: unknown): Persona[] {
  const data = object(value);
  if (data.personas !== undefined) {
    const { personas: names, persona_descriptions: descriptions } = parseImported(personaMaps, data);
    const entries = Object.entries(names);
    if (entries.length === 0 || entries.length > 1000) throw new MessageError(message("importErrors.import_between_1_and_1000_personas_at_a"));
    const personas = entries.map(([key, name]) => ({
      name, record: Object.hasOwn(descriptions, key) ? descriptions[key] : undefined,
    }));
    return parseImported(personaBackup, { personas }).personas;
  }
  const card = data.spec === 'chara_card_v2' || data.spec === 'chara_card_v3' ? object(data.data) : data;
  return [parseImported(personaSchema, { name: card.name, description: card.description ?? '' })];
}
export function exportPersona(persona: Persona) {
  return { personas: { 'roleplay-persona.png': persona.name }, persona_descriptions: { 'roleplay-persona.png': { description: persona.description, position: 0, depth: 2, role: 0 } }, default_persona: null };
}
