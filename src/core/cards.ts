import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { diagnosticMessage, message, MessageError } from '../shared/localization.js';
import { cardInstructionFields, readCardInstruction, readCharacterDepthPrompt } from '../shared/card-instructions.js';
import { parseImported } from './import-validation.js';
import { readCharacterAlternateGreetings, libraryCharacterSchema, personaSchema, type LibraryCharacter, type Persona } from '../shared/library.js';
import { characterMetadataSchema, embeddedCharacterBook, modernCharacter, type CharacterMetadata } from '../shared/character-metadata.js';
import type { Lorebook, LoreDiagnostic } from '../shared/lorebook.js';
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

const basicFields = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'] as const;
const knownData = new Set<string>([...basicFields, ...cardInstructionFields, 'alternate_greetings', 'extensions', 'character_book', ...Object.keys(characterMetadataSchema.shape)]);

function attribution(data: Record<string, unknown>, invalid: string[]): CharacterMetadata {
  const fields = characterMetadataSchema.shape;
  function text(key: 'creator' | 'creator_notes' | 'character_version') {
    const value = key === 'creator_notes' && data[key] === undefined ? data.creatorcomment : data[key];
    if (typeof value === 'string') return value;
    if (value != null) invalid.push(key);
    return '';
  }
  const result: CharacterMetadata = {
    creator: text('creator'), character_version: text('character_version'), creator_notes: text('creator_notes'),
    tags: Array.isArray(data.tags) ? data.tags.filter((item): item is string => typeof item === 'string') : [],
  };
  for (const key of ['nickname', 'group_only_greetings', 'creator_notes_multilingual'] as const) {
    if (data[key] == null) continue;
    const parsed = fields[key].safeParse(data[key]);
    if (parsed.success) Object.assign(result, { [key]: parsed.data });
    else invalid.push(key);
  }
  return result;
}

export function readEmbeddedBook(source: Record<string, unknown>, notices: LoreDiagnostic[]) {
  const embedded = embeddedCharacterBook(source);
  if (embedded.rootOnly) notices.push({ code: 'root_character_book', ...diagnosticMessage(message('importErrors.rootBook')) });
  if (embedded.ignoredRoot) notices.push({ code: 'ignored_root_character_book', ...diagnosticMessage(message('importErrors.ignoredRootBook')) });
  return embedded.book;
}

export function analyzeCharacter(value: unknown) {
  const source = object(value);
  if (source.spec !== undefined && !modernCharacter(source)) throw new MessageError(message("importErrors.only_legacy_character_card_v2_and_v3_cards"));
  const data = modernCharacter(source) ? object(source.data) : source;
  const notices: LoreDiagnostic[] = [];
  let convertedNames = false;
  const fields = Object.fromEntries(basicFields.map(key => {
    const value = data[key] ?? '';
    if (source !== data || key === 'name' || typeof value !== 'string') return [key, value];
    // V1 defines angle-bracket aliases only in these five fields. Convert
    // the spelling here, never substitute an actual participant at import.
    const converted = value.replace(/<bot>/gi, '{{char}}').replace(/<user>/gi, '{{user}}');
    if (converted !== value) convertedNames = true;
    return [key, converted];
  }));
  if (convertedNames) notices.push({ code: 'legacy_name_macros', ...diagnosticMessage(message('importErrors.legacyMacros', { botAlias: '<BOT>', userAlias: '<USER>' })) });
  let greetings = data.alternate_greetings ?? [];
  if (typeof greetings === 'string') {
    greetings = [greetings];
    notices.push({ code: 'single_alternate_greeting', ...diagnosticMessage(message('importErrors.singleGreeting')) });
  }
  const invalid: string[] = [];
  const metadata = attribution(data, invalid);
  const base = parseImported(libraryCharacterSchema, { ...fields, alternate_greetings: greetings, metadata, source });
  const card = { ...base };
  for (const field of cardInstructionFields) {
    const instruction = readCardInstruction(base, field);
    card[field] = instruction.success ? instruction.data : '';
    if (!instruction.success) invalid.push(field);
  }
  const note = readCharacterDepthPrompt(base);
  card.depth_prompt = note.success ? note.data : { prompt: '', depth: 2, role: 'system' };
  if (!note.success) invalid.push('extensions.depth_prompt');
  for (const field of invalid) {
    notices.push({ code: 'invalid_card_field', field, ...diagnosticMessage(message('importErrors.inactiveCardField', { field })) });
  }
  const embedded = readEmbeddedBook(source, notices);
  if (embedded == null && isObject(data.extensions) && typeof data.extensions.world === 'string' && data.extensions.world.trim()) {
    notices.push({ code: 'external_world', ...diagnosticMessage(message('importErrors.externalWorld')) });
  }
  // Root compatibility copies may include arrays and nested controls. The
  // book has its own precedence and notices, including an explicit null.
  const conflicts = source === data ? [] : [...knownData].filter(key =>
    key !== 'character_book' && source[key] != null && !isDeepStrictEqual(source[key], data[key]));
  if (conflicts.length) {
    notices.push({ code: 'card_field_conflict', field: conflicts.join(', '), ...diagnosticMessage(message('importErrors.cardFieldConflict')) });
  }
  if (modernCharacter(source) && source.spec_version != null && source.spec_version !== (source.spec === 'chara_card_v3' ? '3.0' : '2.0')) {
    notices.push({ code: 'card_version', ...diagnosticMessage(message('importErrors.cardVersion')) });
  }
  const extra = Object.keys(data).some(key => !knownData.has(key) && !(key === 'creatorcomment' && data.creator_notes === undefined))
    || (source !== data && Object.keys(source).some(key => !knownData.has(key) && !['spec', 'spec_version', 'data'].includes(key)))
    || (isObject(data.extensions) && (Object.keys(data.extensions).some(key => key !== 'depth_prompt')
      || (isObject(data.extensions.depth_prompt) && Object.keys(data.extensions.depth_prompt).some(key => !['prompt', 'depth', 'role'].includes(key)))));
  if (extra) notices.push({ code: 'unsupported_card_fields', ...diagnosticMessage(message('importErrors.cardExtras')) });
  const hasOtherMacros = (text: string, allowOriginal = false) => {
    if (/<(?:user|bot)>/i.test(text)) return true;
    for (const match of text.matchAll(/{{([^{}]*)}}/g)) {
      const key = match[1].trim().toLowerCase();
      if (key !== 'char' && key !== 'user' && !(allowOriginal && key === 'original')) return true;
    }
    return false;
  };
  if ([...basicFields.map(key => card[key]), ...(card.alternate_greetings ?? []), card.depth_prompt.prompt].some(text => hasOtherMacros(text))
    || cardInstructionFields.some(field => hasOtherMacros(card[field] ?? '', true))) {
    notices.push({ code: 'unsupported_card_macros', ...diagnosticMessage(message('importErrors.cardMacros')) });
  }
  return { card, embedded, notices };
}

export function importCharacter(value: unknown): LibraryCharacter {
  return analyzeCharacter(value).card;
}

// Saved records predating normalization can still hold instructions and
// attribution only in the archive. Never merge arbitrary keys into the export.
export function exportCharacter(input: LibraryCharacter, linkedBook?: Lorebook | null): Record<string, unknown> {
  const card = libraryCharacterSchema.parse(input);
  const greetings = readCharacterAlternateGreetings(card);
  const system = readCardInstruction(card, 'system_prompt');
  const post = readCardInstruction(card, 'post_history_instructions');
  const note = readCharacterDepthPrompt(card);
  if (!greetings.success || !system.success || !post.success || !note.success) {
    throw new AppError(422, 'invalid_card_export', message('errors.invalidCardExport'));
  }
  const source = card.source ?? {};
  const archived = modernCharacter(source) ? source.data : source;
  const metadata = card.metadata ?? attribution(isObject(archived) ? archived : {}, []);
  const fields = Object.fromEntries(basicFields.map(key => [key, card[key]]));
  return {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
      ...fields, ...metadata, alternate_greetings: greetings.data,
      system_prompt: system.data, post_history_instructions: post.data,
      extensions: { depth_prompt: note.data },
      ...(linkedBook && { character_book: exportLorebook(linkedBook, 'v2') }),
    },
  };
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
