import { MessageError, message, diagnosticMessage, type MessageKey } from '../shared/localization.js';
import { z } from 'zod';
import { maxSavedJsonDepth } from './json-depth.js';
import { parseImported } from './import-validation.js';
import { normalizeLoreControls } from './lorebook-controls.js';
import { inspectEntryFields, CompatibilityNotices, looksDelimited, loreCompatibility } from './lorebook-compatibility.js';
import { oreBook, oreControls, restoreDecorators, tavernPlacement, tavernRoles } from './lorebook-exchange.js';
export { exportLorebook } from './lorebook-exchange.js';
export { markLoreEdits } from './lorebook-controls.js';
export { loreCompatibility } from './lorebook-compatibility.js';
import {
  LOREBOOK_ENTRY_LIMIT, LOREBOOK_FILE_LIMIT, lorebookSchema, newLoreEntry, loreRoleSchema,
  type Lorebook, type LoreDiagnostic, type LoreEntry, type LoreImportPreview, type LorePlacement,
} from '../shared/lorebook.js';

type Format = LoreImportPreview['format'];
type JsonObject = Record<string, unknown>;

const objectSchema = z.record(z.string(), z.unknown());
const keysSchema = z.array(z.string().max(2000)).max(64);
const externalIdSchema = z.union([z.string().max(2000), z.number().finite()]);
const depthSchema = z.number().int().min(0).max(1000);
// Limits may be decimal text in otherwise identical exports. Position and
// role codes and history injection depth keep their own strict typed rules.
function decimalLimit(value: unknown) {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}
const scanLimit = z.preprocess(decimalLimit, depthSchema);
const entryFields = {
  keys: keysSchema, content: z.string().max(100_000), extensions: objectSchema.default({}),
  enabled: z.boolean(), insertion_order: z.number().finite(), case_sensitive: z.boolean().optional(),
  name: z.string().max(200).optional(), priority: z.number().finite().optional(),
  id: externalIdSchema.optional(), comment: z.string().max(100_000).optional(),
  selective: z.boolean().optional(), secondary_keys: keysSchema.optional(), constant: z.boolean().optional(),
  position: z.unknown().optional(), use_regex: z.boolean().optional(),
};
// Passthrough metadata must never hide another format's activation or ordering fields.
// World Info explicitly supports both regex spellings, standard books only use use_regex.
const misplaced = z.never().optional();
const standardEntrySchema = z.object({
  ...entryFields, key: misplaced, keysecondary: misplaced, disable: misplaced,
  order: misplaced, uid: misplaced, caseSensitive: misplaced, useRegex: misplaced,
}).passthrough();
const bookFields = {
  name: z.string().optional(), description: z.string().max(100_000).optional(),
  scan_depth: scanLimit.optional(),
  token_budget: z.preprocess(decimalLimit, z.number().int().min(0).max(1_000_000)).optional(),
  recursive_scanning: z.boolean().optional(), extensions: objectSchema.default({}),
};
const standardEntries = z.object({ entries: z.array(standardEntrySchema).max(LOREBOOK_ENTRY_LIMIT) });

const worldEntrySchema = z.object({
  keys: misplaced, secondary_keys: misplaced, enabled: misplaced, insertion_order: misplaced, case_sensitive: misplaced,
  content: z.string().max(100_000), key: keysSchema.optional(), keysecondary: keysSchema.optional(),
  uid: externalIdSchema.optional(), id: externalIdSchema.optional(), name: z.string().max(200).optional(),
  comment: z.string().max(100_000).optional(), constant: z.boolean().optional(),
  selective: z.boolean().optional(), disable: z.boolean().optional(), order: z.number().finite().optional(),
  priority: z.number().finite().optional(), position: z.unknown().optional(),
  caseSensitive: z.boolean().nullable().optional(), scanDepth: scanLimit.nullable().optional(),
  depth: z.unknown().optional(), role: z.unknown().optional(),
  use_regex: z.boolean().optional(), useRegex: z.boolean().optional(),
  selectiveLogic: z.number().int().min(0).max(3).nullish(),
  // Some exporters write null for unset, inactive metadata.
  probability: z.number().min(0).max(100).nullish(), useProbability: z.boolean().nullish(),
  group: z.string().max(100_000).nullish(), groupOverride: z.boolean().nullish(),
  groupWeight: z.number().finite().nullish(), useGroupScoring: z.boolean().nullish(),
  sticky: depthSchema.nullish(), cooldown: depthSchema.nullish(), delay: depthSchema.nullish(),
  vectorized: z.boolean().nullish(), matchWholeWords: z.boolean().nullish(),
  excludeRecursion: z.boolean().nullish(), preventRecursion: z.boolean().nullish(),
  delayUntilRecursion: z.union([z.boolean(), depthSchema]).nullish(),
  extensions: objectSchema.optional(),
}).passthrough().superRefine((entry, ctx) => {
  for (const [first, second] of [['use_regex', 'useRegex'], ['uid', 'id']] as const) {
    if (entry[first] !== undefined && entry[second] !== undefined && entry[first] !== entry[second]) {
      const localized = message('importErrors.conflicting_lorebook_fields_and', { first, second });
      ctx.addIssue({ code: 'custom', message: localized.fallback, params: { localized } });
    }
  }
});
const bookSettings = z.object(bookFields);
const worldEntries = z.object({ entries: z.array(worldEntrySchema) });

function object(value: unknown, key: MessageKey = 'importErrors.lorebook_object'): JsonObject {
  const result = objectSchema.safeParse(value);
  if (!result.success) throw new MessageError(message(key));
  return result.data;
}

function copyJson(value: unknown): JsonObject {
  const source = object(value);
  const pending: { value: unknown; depth: number }[] = [{ value: source, depth: 0 }];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    // The archive lives under source.raw in the backed-up library record.
    if (current.depth > maxSavedJsonDepth - 2) throw new MessageError(message("importErrors.lorebook_metadata_exceeds_the_maximum_nesting_depth_of"));
    const item = current.value;
    if (item === null || typeof item === 'string' || typeof item === 'boolean') continue;
    if (typeof item === 'number' && Number.isFinite(item)) continue;
    if (typeof item !== 'object') throw new MessageError(message("importErrors.lorebooks_must_contain_only_valid_json_values"));
    if (seen.has(item)) continue;
    seen.add(item);
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      throw new MessageError(message("importErrors.lorebooks_must_contain_only_plain_json_objects"));
    }
    for (const child of Object.values(item)) pending.push({ value: child, depth: current.depth + 1 });
  }
  let serialized: string;
  try { serialized = JSON.stringify(source); }
  catch { throw new MessageError(message("importErrors.lorebooks_must_contain_valid_non_circular_json")); }
  if (new TextEncoder().encode(serialized).byteLength > LOREBOOK_FILE_LIMIT) throw new MessageError(message("importErrors.lorebook_files_must_be_at_most_5_mb"));
  return object(JSON.parse(serialized));
}

function present(source: JsonObject, field: string) { return Object.hasOwn(source, field); }
function label(value: string | undefined, fallback: string, max: number) { return value?.trim() ? value.trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : fallback; }
function entryName(raw: JsonObject, keys: string[], index: number, normalized: boolean) {
  if (normalized && typeof raw.name === 'string') return raw.name;
  for (const value of [raw.name, raw.comment, keys[0]]) if (typeof value === 'string' && value.trim()) return label(value, '', 200);
  return `Entry ${index + 1}`;
}

const standardKnown = new Set(Object.keys(entryFields));
const worldKnown = new Set(['content', 'key', 'keysecondary', 'uid', 'id', 'name', 'comment', 'constant', 'selective', 'disable',
  'order', 'priority', 'position', 'caseSensitive', 'scanDepth', 'depth', 'role', 'use_regex', 'useRegex', 'extensions']);
const extensionFields = new Set(['position', 'depth', 'role', 'case_sensitive', 'scan_depth', 'ore']);
const worldExtensions = new Set(['ore']);

function worldEntryPairs(entries: unknown): [string | undefined, unknown][] {
  if (Array.isArray(entries)) return entries.map(entry => [undefined, entry]);
  if (!entries || typeof entries !== 'object') throw new MessageError(message('importErrors.lorebook_entries'));
  // Validate even map keys named "__proto__" before any record projection.
  return Object.entries(entries);
}

function standardPlacement(position: unknown, extension: unknown, notices: CompatibilityNotices, index: number): LorePlacement {
  if (extension != null) {
    const placement = tavernPlacement(extension);
    if (!placement) return 'unplaced';
    // after_char is the V2 compatibility slot for ST-only placements.
    if (position !== undefined && position !== extension && position !== placement
        && !(position === 'after_char' && placement !== 'before_char')
        && !(position === 'in_chat' && placement === 'history')) {
      notices.entry(index, 'position_conflict', 'importErrors.positionConflict');
    }
    return placement;
  }
  if (position === 0) {
    notices.entry(index, 'numeric_zero', 'importErrors.numericZero');
    return 'after_char';
  }
  if (position === '' || position === '0' || position === '1') {
    notices.entry(index, 'default_entry_position', 'importErrors.entryPosition');
    return 'after_char';
  }
  if (position === undefined || position === 'after_char') return 'after_char';
  if (position === 'before_char') return 'before_char';
  const placement = tavernPlacement(position);
  if (placement && placement !== 'after_char') notices.entry(index, 'bare_numeric_placement', 'importErrors.barePosition');
  return placement ?? 'unplaced';
}

function readRole(role: unknown) {
  return typeof role === 'number' ? tavernRoles[role] : loreRoleSchema.safeParse(role).data;
}

function adaptEntry(input: LoreEntry, raw: JsonObject, world: boolean, recursive: boolean, index: number, notices: CompatibilityNotices): LoreEntry {
  const extensions = objectSchema.parse(raw.extensions ?? {});
  const controls = world ? raw : extensions;
  const entry = { ...input };
  entry.placement = world ? raw.position === undefined ? 'after_char' : tavernPlacement(raw.position) ?? 'unplaced'
    : standardPlacement(raw.position, extensions.position, notices, index);
  if (entry.placement === 'unplaced') notices.unknownPosition(index, controls.position ?? raw.position);
  const depth = depthSchema.safeParse(controls.depth);
  // SillyTavern's array converter defaults a null extension to depth 4.
  // A direct World Info null survives conversion and has no numeric depth.
  const invalidDepth = !depth.success && (world ? controls.depth !== undefined : controls.depth != null);
  const role = readRole(controls.role);
  if (entry.placement === 'history' && (invalidDepth || (controls.role != null && !role))) {
    entry.placement = 'unplaced';
    notices.entry(index, 'invalid_history', 'importErrors.invalidHistory');
  }
  if (invalidDepth) notices.extra(world ? 'depth' : 'extensions.depth');
  entry.depth = depth.success ? depth.data : entry.placement === 'history' ? 4 : 0;
  entry.role = entry.placement === 'history' ? role ?? 'system' : null;
  if (entry.placement !== 'history' && controls.role != null && controls.role !== 0 && controls.role !== 'system') {
    notices.entry(index, 'inactive_role', 'importErrors.inactiveRole');
  }
  if (!world) {
    if (extensions.case_sensitive != null) {
      if (typeof extensions.case_sensitive === 'boolean') {
        entry.caseSensitive = extensions.case_sensitive;
        if (raw.case_sensitive !== undefined && raw.case_sensitive !== entry.caseSensitive) {
          notices.entry(index, 'case_conflict', 'importErrors.caseConflict');
        }
      } else notices.extra('extensions.case_sensitive');
    }
    if (extensions.scan_depth != null) {
      const scan = scanLimit.safeParse(extensions.scan_depth);
      if (scan.success) entry.scanDepth = scan.data;
      else notices.entry(index, 'invalid_scan_depth', 'importErrors.simplifiedActivation', 'extensions.scan_depth');
    }
    // ST's World Info converter writes use_regex:true even for literal keys.
    // Only recognize its explicit export signature. Never infer regex from punctuation alone.
    if (entry.useRegex && typeof extensions.position === 'number'
      && (typeof extensions.display_index === 'number' || ('match_whole_words' in extensions && 'scan_depth' in extensions))
      && 'selectiveLogic' in extensions && 'useProbability' in extensions
      && (entry.constant || !entry.keys.length || entry.keys.some(key => !looksDelimited(key)))) {
      entry.useRegex = false;
      notices.entry(index, 'tavern_literal', 'importErrors.tavernLiteral');
    }
  }
  if (extensions.ore !== undefined) {
    const rawOre = objectSchema.safeParse(extensions.ore);
    const ore = oreControls.safeParse(rawOre.data);
    if (!ore.success) {
      // A malformed guard from our own format must not expose its prose.
      // Unrelated extensions with this name remain inert metadata.
      if (rawOre.data?.version === oreControls.shape.version.value) {
        notices.entry(index, 'invalid_controls', 'importErrors.invalidControls');
        entry.placement = 'unplaced';
      } else notices.extra('extensions.ore');
    } else {
      if (Object.keys(rawOre.data ?? {}).some(key => !present(oreControls.shape, key))) notices.extra('extensions.ore');
      const { placement, decorators, role: oreRole } = ore.data;
      // A changed ST position supersedes a formerly necessary fallback.
      if (placement && entry.placement === 'after_char') entry.placement = placement;
      if (oreRole !== undefined && (entry.placement !== 'history' || (oreRole === null && entry.role === 'system'))) entry.role = oreRole;
      const restored = restoreDecorators(entry.content, ore.data);
      if (restored === null) {
        notices.entry(index, 'invalid_controls', 'importErrors.invalidControls');
        entry.placement = 'unplaced';
      } else if (decorators?.length) {
        notices.entry(index, 'ore_controls', 'importErrors.oreControls');
        entry.content = restored;
      }
    }
  }
  inspectEntryFields(notices, index, entry, raw, world ? worldKnown : standardKnown, recursive);
  inspectEntryFields(notices, index, entry, extensions, world ? worldExtensions : extensionFields, recursive, 'extensions.');
  const result = normalizeLoreControls(entry);
  if (result.placement === 'unplaced') result.enabled = false;
  return result;
}

function normalizeBook(raw: JsonObject, format: Format, createId: () => string, notices: CompatibilityNotices, characterName?: string): Lorebook {
  const world = format === 'world_info';
  const settings = parseImported(bookSettings, raw);
  const normalized = oreBook.safeParse(settings.extensions.ore).success;
  for (const field of Object.keys(settings.extensions)) if (field !== 'ore' || !normalized) notices.extra('extensions.' + field);
  const recursive = settings.recursive_scanning ?? false;
  const pairs = world ? worldEntryPairs(raw.entries) : [];
  if (pairs.length > LOREBOOK_ENTRY_LIMIT) throw new MessageError(message("importErrors.lorebooks_may_contain_at_most_2000_entries"));
  const entries = world
    ? parseImported(worldEntries, { entries: pairs.map(([, value]) => value) }).entries.map((data, index) => {
      const externalId = data.uid ?? data.id;
      return adaptEntry({
        ...newLoreEntry(createId()), name: entryName(data, data.key ?? [], index, normalized), comment: data.comment ?? '',
        keys: data.key ?? [], secondaryKeys: data.keysecondary ?? [], content: data.content, enabled: !data.disable,
        constant: data.constant ?? false, selective: data.selective ?? false, useRegex: data.use_regex ?? data.useRegex ?? false,
        caseSensitive: data.caseSensitive ?? false, insertionOrder: data.order ?? 0, priority: data.priority ?? 0,
        scanDepth: data.scanDepth ?? null, ...(externalId === undefined ? {} : { externalId }),
      }, data, true, recursive, index, notices);
    })
    : parseImported(standardEntries, raw).entries.map((entry, index) => adaptEntry({
      ...newLoreEntry(createId()), name: entryName(entry, entry.keys, index, normalized), comment: entry.comment ?? '',
      keys: entry.keys, secondaryKeys: entry.secondary_keys ?? [], content: entry.content, enabled: entry.enabled,
      constant: entry.constant ?? false, selective: entry.selective ?? false, useRegex: entry.use_regex ?? false,
      caseSensitive: entry.case_sensitive ?? false, insertionOrder: entry.insertion_order, priority: entry.priority ?? 0,
      ...(entry.id === undefined ? {} : { externalId: entry.id }),
    }, entry, false, recursive, index, notices));
  const name = characterName && !normalized
    ? message('defaults.character_lorebook', { name: label(characterName, '', 89) }).fallback
    : label(settings.name, 'Imported lorebook', 100);
  return {
    name, description: settings.description ?? '',
    scanDepth: settings.scan_depth ?? 4, tokenBudget: settings.token_budget ?? 2048, recursiveScanning: recursive, entries,
  };
}

/** Parse without mutations or I/O. External identities never become local entry identities. */
export function importLorebook(value: unknown, createId: () => string, embeddedFormat?: 'v2' | 'v3', characterName?: string): LoreImportPreview {
  const raw = copyJson(value);
  let data = raw;
  let format: Format;
  if (present(raw, 'spec')) {
    if (raw.spec !== 'lorebook_v3') throw new MessageError(message("importErrors.unsupported_lorebook_specification_expected_lorebook_v3"));
    if (present(raw, 'entries')) throw new MessageError(message("importErrors.ambiguous_lorebook_both_envelope_and_root_entries_are"));
    if (embeddedFormat === 'v2') throw new MessageError(message("importErrors.a_v3_envelope_cannot_be_imported_as_an"));
    data = object(raw.data, 'importErrors.lorebook_v3_data');
    format = 'v3';
  } else if (Array.isArray(raw.entries)) {
    const styles = new Set(raw.entries.map(value => {
      const entry = object(value, 'importErrors.lorebook_entry_object');
      const standard = present(entry, 'keys') || present(entry, 'insertion_order') || present(entry, 'enabled');
      const legacy = present(entry, 'key') || present(entry, 'uid') || present(entry, 'disable') || present(entry, 'order');
      return standard ? 'v2' : legacy ? 'world_info' : 'unknown';
    }));
    if (styles.has('v2') && styles.has('world_info')) throw new MessageError(message("importErrors.ambiguous_lorebook_mixes_standard_and_world_info_entries"));
    if (styles.has('world_info') && styles.has('unknown')) throw new MessageError(message("importErrors.legacy_world_info_array_entries_must_identify_their"));
    format = styles.has('world_info') ? 'world_info' : embeddedFormat ?? 'v2';
  } else {
    format = 'world_info';
  }
  if (present(raw, 'data') && objectSchema.safeParse(raw.data).success && present(object(raw.data), 'entries') && !present(raw, 'spec')) {
    throw new MessageError(message("importErrors.ambiguous_lorebook_contains_both_nested_and_root_book"));
  }
  const notices = new CompatibilityNotices();
  const parsed = normalizeBook(data, format, createId, notices, characterName);
  const book = lorebookSchema.parse({ ...parsed, source: { raw, format } });
  const diagnostics: LoreDiagnostic[] = [...loreCompatibility(book, true)];
  if (embeddedFormat && format === 'world_info') {
    diagnostics.push({ code: 'embedded_world_info', ...diagnosticMessage(message('importErrors.embeddedWorldInfo')) });
  }
  if (typeof data.name === 'string' && data.name.trim().length > 100) {
    diagnostics.push({ code: 'long_book_name', ...diagnosticMessage(message('importErrors.bookName')) });
  }
  if (format === 'v3') {
    if (!present(data, 'extensions')) diagnostics.push({ code: 'default_book_extensions', ...diagnosticMessage(message('importErrors.bookExtensions')) });
    const entries = z.array(objectSchema).parse(data.entries);
    const missing = (field: string) => entries.filter(entry => !present(entry, field)).length;
    const extensions = missing('extensions'), regex = missing('use_regex');
    if (extensions) diagnostics.push({ code: 'default_entry_extensions', ...diagnosticMessage(message('importErrors.entryExtensions', { count: extensions })) });
    if (regex) diagnostics.push({ code: 'default_literal_keys', ...diagnosticMessage(message('importErrors.literalKeys', { count: regex })) });
  }
  for (const field of Object.keys(data)) if (field !== 'entries' && !present(bookFields, field)) notices.extra(field);
  if (raw !== data) for (const field of Object.keys(raw)) if (field !== 'spec' && field !== 'data') notices.extra(field);
  return { format, book, diagnostics: [...diagnostics, ...notices.list(book)] };
}

export function importCharacterLorebook(value: unknown, characterName: string, createId: () => string, format: 'v2' | 'v3'): LoreImportPreview {
  return importLorebook(value, createId, format, characterName);
}
