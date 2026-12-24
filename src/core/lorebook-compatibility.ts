import { diagnosticMessage, message, type MessageKey } from '../shared/localization.js';
import { requiresSecondaryMatch, type Lorebook, type LoreDiagnostic, type LoreEntry } from '../shared/lorebook.js';
import { AppError } from './errors.js';
import { importPositions } from './import-validation.js';
import { parseLoreDirectives } from './lorebook-directives.js';

type Json = Record<string, unknown>;
type Group = { code: string; key: MessageKey; positions: number[]; field?: string };

/** Summarize behavior changes ahead of optional metadata. Repeated defaults
 * in a large book must never hide a disabled entry or a placement conflict. */
export class CompatibilityNotices {
  private groups = new Map<string, Group>();
  private extras = new Map<string, LoreDiagnostic>();
  private omitted = 0;
  private positionCodes = new Set<string>();

  unknownPosition(index: number, position: unknown) {
    // Give examples for short numeric codes without echoing arbitrary input.
    if (typeof position !== 'string' || !/^\d{1,4}$/.test(position)) return;
    if (this.positionCodes.size < 4) this.positionCodes.add(JSON.stringify(position));
    this.entry(index, 'string_position', 'importErrors.positionCodes');
  }

  entry(index: number, code: string, key: MessageKey, field?: string) {
    const id = code + ' ' + (field ?? '');
    const group = this.groups.get(id) ?? { code, key, field, positions: [] };
    if (group.positions.at(-1) !== index + 1) group.positions.push(index + 1);
    this.groups.set(id, group);
  }

  extra(field: string) {
    if (this.extras.has(field)) return;
    if (this.extras.size >= 50 || field.length > 120) { this.omitted++; return; }
    const code = field.startsWith('extensions.') ? 'unsupported_extension' : 'unsupported_field';
    this.extras.set(field, { code, field, ...diagnosticMessage(message('importErrors.unsupportedLoreField', { field })) });
  }

  list(book?: Lorebook): LoreDiagnostic[] {
    const diagnostics: LoreDiagnostic[] = [];
    for (const { code, key, field, positions } of this.groups.values()) {
      const params = { count: positions.length, positions: importPositions(positions),
        ...(code === 'string_position' && { examples: [...this.positionCodes].join(', ') }) };
      const entryId = positions.length === 1 ? book?.entries[positions[0] - 1].id : undefined;
      diagnostics.push({ code, ...(field && { field }), ...(entryId && { entryId }), ...diagnosticMessage(message(key, params)) });
    }
    diagnostics.push(...this.extras.values());
    if (this.omitted) diagnostics.push({ code: 'more_compatibility_notices', ...diagnosticMessage(message('interface.additional_compatibility_notices_are_omitted_from_this_bounded', { omitted: String(this.omitted) })) });
    return diagnostics;
  }
}

const aliases = new Map([
  ['match_whole_words', 'matchWholeWords'], ['exclude_recursion', 'excludeRecursion'], ['prevent_recursion', 'preventRecursion'],
  ['delay_until_recursion', 'delayUntilRecursion'], ['group_override', 'groupOverride'], ['group_weight', 'groupWeight'],
  ['use_group_scoring', 'useGroupScoring'], ['display_index', 'displayIndex'], ['ignore_budget', 'ignoreBudget'],
  ['match_persona_description', 'matchPersonaDescription'], ['match_character_description', 'matchCharacterDescription'],
  ['match_character_personality', 'matchCharacterPersonality'], ['match_character_depth_prompt', 'matchCharacterDepthPrompt'],
  ['match_scenario', 'matchScenario'], ['match_creator_notes', 'matchCreatorNotes'],
]);

function effect(key: string, raw: Json, entry: LoreEntry, recursive: boolean): 'ignored' | 'simplified' | 'extra' {
  const value = raw[key];
  switch (aliases.get(key) ?? key) {
    case 'probability': return value === 100 || raw.useProbability === false || value === null ? 'ignored' : 'simplified';
    case 'useProbability':
      if (value === true && raw.probability != null && raw.probability !== 100) return 'simplified';
      return value === false || value === true || value === null ? 'ignored' : 'extra';
    case 'selectiveLogic': return !requiresSecondaryMatch(entry) || value === 0 || value === null ? 'ignored' : 'simplified';
    case 'excludeRecursion':
    case 'preventRecursion': return !recursive || value === false || value === null ? 'ignored' : 'simplified';
    case 'delayUntilRecursion':
    case 'sticky':
    case 'cooldown':
    case 'delay': return value === 0 || value === false || value === null ? 'ignored' : 'simplified';
    case 'vectorized':
    case 'matchWholeWords':
    case 'matchPersonaDescription':
    case 'matchCharacterDescription':
    case 'matchCharacterPersonality':
    case 'matchCharacterDepthPrompt':
    case 'matchScenario':
    case 'matchCreatorNotes':
    case 'ignoreBudget': return value === false || value === null ? 'ignored' : 'simplified';
    case 'group': return value === '' || value === null ? 'ignored' : 'simplified';
    case 'groupOverride':
    case 'groupWeight':
    case 'useGroupScoring': return raw.group ? 'simplified' : 'ignored';
    case 'characterFilter': return value === null ? 'ignored' : 'simplified';
    case 'triggers': return Array.isArray(value) && !value.length ? 'ignored' : 'simplified';
    case 'depth': return typeof value === 'number' && entry.placement !== 'history' ? 'ignored' : 'extra';
    case 'linked': return value === false ? 'ignored' : 'extra';
    case 'weight': return value === entry.priority ? 'ignored' : 'extra';
    case 'embedded':
    case 'addMemo': return typeof value === 'boolean' ? 'ignored' : 'extra';
    case 'displayIndex': return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? 'ignored' : 'extra';
    case 'automation_id':
    case 'automationId':
    case 'outlet_name':
    case 'outletName': return value === '' ? 'ignored' : 'extra';
    default: return 'extra';
  }
}

export function inspectEntryFields(notices: CompatibilityNotices, index: number, entry: LoreEntry, raw: Json, known: Set<string>, recursive: boolean, prefix = '') {
  for (const key of Object.keys(raw)) {
    if (known.has(key)) continue;
    const field = prefix + key;
    const result = effect(key, raw, entry, recursive);
    if (result === 'extra') notices.extra(field);
    if (result === 'simplified') notices.entry(index, key === 'selectiveLogic' ? 'unsupported_selective_logic' : 'simplified_activation',
      'importErrors.simplifiedActivation', field);
  }
}

// SillyTavern recognizes per-key slash syntax. ORE applies one explicit
// matching mode to the entry and never executes patterns to classify them.
export function looksDelimited(key: string) {
  return /^\/.*\/[a-z]*$/s.test(key);
}

export function hasDelimitedKeys(entry: LoreEntry) {
  return entry.keys.some(looksDelimited) || entry.secondaryKeys.some(looksDelimited);
}

/** Current policy only. Archived import metadata has no effect on requests. */
export function loreCompatibility(book: Lorebook, importing = false): LoreDiagnostic[] {
  const notices = new CompatibilityNotices();
  for (const [index, entry] of book.entries.entries()) {
    if (entry.placement === 'unplaced') notices.entry(index, 'unsupported_position', 'importErrors.unplaced');
    if (entry.useRegex && (entry.constant || (entry.selective && entry.secondaryKeys.length))) {
      notices.entry(index, 'regex_activation', 'importErrors.regexActivation');
    }
    if (!entry.useRegex && hasDelimitedKeys(entry)) {
      notices.entry(index, 'literal_regex_text', 'importErrors.literalPattern');
    }
    if (entry.content.includes('@@')) {
      try {
        const parsed = parseLoreDirectives(entry.content, entry.id, () => true);
        if (parsed.diagnostics.length) notices.entry(index, 'unsupported_decorator', 'importErrors.ignoredDirective');
      } catch (error) {
        // A previously saved book must still open for correction.
        if (importing || !(error instanceof AppError) || error.code !== 'lore_directive_limit') throw error;
        notices.entry(index, 'lore_directive_limit', 'errors.a_lore_entry_exceeds_the_256_directive_safety');
      }
    }
  }
  return notices.list(book);
}
