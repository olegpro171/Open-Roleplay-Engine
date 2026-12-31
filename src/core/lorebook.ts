import { compareInsertionOrder } from './lore-entry-order.js';
import { diagnosticMessage } from '../shared/localization.js';
import { message } from '../shared/localization.js';
import type { Message, Turn } from '../shared/contracts.js';
import type { PromptSources, Saved } from '../shared/library.js';
import { defaultAuthorNote, type AuthorNote } from '../shared/author-note.js';
import { atAuthorNote, requiresSecondaryMatch } from '../shared/lorebook.js';
import type { Lorebook, LoreDestination, LoreDiagnostic, LoreEntry, LoreEntryState, LoreOutcome, LorePlacement, LoreResolution, LoreScanMessage, LoreState } from '../shared/lorebook.js';
import { AppError } from './errors.js';
import { boundedLoreLines, parseLoreDirectives, type LoreDirectives } from './lorebook-directives.js';
import { inlineSettingsPrompt } from './inline-prompt.js';
import { characterParts } from './character-prompt.js';
import { replaceNameMacros } from './names.js';
import { countInput } from './tokens.js';
import { modelText } from './model-text.js';

export type LoreInput = {
  book: Saved<Lorebook>;
  turns: Turn[];
  sources: PromptSources;
  legacyDescription?: string;
  authorNote?: AuthorNote;
  state: LoreState;
  pressure?: boolean;
};
export type LoreTrigger = { key: string; turnId: string; role: 'user' | 'assistant' } | { key: string; entryId: string };
type MatchResult = { matched: boolean; invalid?: string; keyIndex?: number; textIndex?: number };
export type RegexMatcher = (patterns: string[], texts: string[], caseSensitive: boolean, trace?: boolean) => Promise<MatchResult>;

const MAX_RECURSION_ROUNDS = 32;
const MAX_SCAN_CHARACTERS = 20_000_000;
const MAX_REGEX_CHARACTER_CHECKS = 20_000_000;
const MAX_LITERAL_CHARACTER_CHECKS = 200_000_000;
const MAX_REGEX_TASKS = 4096;
const emptyMessageTokens = countInput([]).inputTokens;

/** Original nonblank parts only, in chronological role order, with a bounded backwards scan. */
export function loreScanMessages(turns: Turn[], depth: number): LoreScanMessage[] {
  const messages: LoreScanMessage[] = [];
  const limit = Math.min(1000, Math.max(0, Math.floor(depth)));
  for (let index = turns.length - 1; index >= 0 && messages.length < limit; index--) {
    const turn = turns[index];
    if (turn.complete && turn.assistant.text.trim() !== '') messages.push({ turnId: turn.id, partId: turn.assistant.id, revision: turn.assistant.revision, role: 'assistant', text: turn.assistant.text });
    if (messages.length < limit && turn.user.text.trim() !== '') messages.push({ turnId: turn.id, partId: turn.user.id, revision: turn.user.revision, role: 'user', text: turn.user.text });
  }
  return messages.reverse();
}

/** Versioned 64-bit noncryptographic identity over explicit semantic data, bounded by schema limits. */
function fingerprint(book: Lorebook, entry: LoreEntry, scanOverride: number | undefined): string {
  const serialized = JSON.stringify([
    'ore-lore-semantics-v1',
    entry.activationRevision ?? 0,
    scanOverride ?? entry.scanDepth ?? book.scanDepth, book.tokenBudget, book.recursiveScanning,
    entry.keys, entry.secondaryKeys, entry.content, entry.enabled, entry.constant, entry.selective,
    entry.useRegex, entry.caseSensitive, entry.insertionOrder, entry.priority, entry.placement,
    entry.role, entry.depth,
  ]);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < serialized.length; index++) {
    const code = serialized.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x5bd1e995);
    second ^= second >>> 13;
  }
  return `ore-lore-semantics-v1:${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}
function directiveScanDepth(entry: LoreEntry) {
  return entry.content.includes('@@') ? parseLoreDirectives(entry.content, entry.id, () => true).values.scanDepth : undefined;
}
export function semanticFingerprint(book: Lorebook, entry: LoreEntry): string {
  return fingerprint(book, entry, directiveScanDepth(entry));
}
export const loreEntryFingerprint = semanticFingerprint;

export function sameLoreSemantics(before: Lorebook, old: LoreEntry, after: Lorebook, entry: LoreEntry) {
  // Different prose or directives already invalidate the counters. Do not
  // require a broken legacy control list to parse before it can be repaired.
  if (old.content !== entry.content) return false;
  // Both versions have the same control lines. An unchanged over-limit
  // sibling can stay intact while the editor repairs the book one entry at a time.
  const override = old.content.includes('@@') && boundedLoreLines(old.content) ? directiveScanDepth(old) : undefined;
  return fingerprint(before, old, override) === fingerprint(after, entry, override);
}

/** Only semantic equivalence may retain prior-match state across a shared book edit/import. */
export function unchangedLoreEntries(before: Lorebook, after: Lorebook): Set<string> {
  const previous = new Map(before.entries.map(entry => [entry.id,entry]));
  return new Set(after.entries.filter(entry => {
    const old = previous.get(entry.id);
    return old && sameLoreSemantics(before, old, after, entry);
  }).map(entry => entry.id));
}


function normalizeLiteral(text: string, caseSensitive: boolean): string {
  const normalized = text.normalize('NFC');
  return caseSensitive ? normalized : normalized.toLowerCase();
}

function literalMatch(keys: string[], normalizedTexts: string[], caseSensitive: boolean): MatchResult {
  for (const [keyIndex, key] of keys.entries()) {
    if (!key.trim()) continue;
    const needle = normalizeLiteral(key, caseSensitive);
    const textIndex = normalizedTexts.findIndex(text => text.includes(needle));
    if (textIndex !== -1) return { matched: true, keyIndex, textIndex };
  }
  return { matched: false };
}

type DestinationResolver = (placement: LorePlacement, depth?: number, role?: Message['role'] | null) => LoreDestination | null;
export function loreDestinationResolver(sources: PromptSources, legacyDescription = '', authorNote = defaultAuthorNote): DestinationResolver {
  const blocks = (sources.prompt ?? inlineSettingsPrompt('')).blocks.filter(block => block.enabled);
  const characterBlocks = blocks.flatMap(block => {
    const parts = characterParts(block, sources, legacyDescription);
    return parts.length ? [{ block, parts }] : [];
  });
  const messages = blocks.find(block => block.kind === 'marker' && block.marker === 'messages');
  return (placement, depth = 0, role) => {
    if (placement === 'unplaced') return null;
    if (atAuthorNote(placement)) {
      return messages ? { anchorId: messages.id, placement, role: authorNote.role, depth: authorNote.depth } : null;
    }
    if (placement === 'history') {
      return messages ? { anchorId: messages.id, placement, role: role ?? 'system', depth } : null;
    }
    const field = placement === 'before_desc' || placement === 'after_desc' ? 'description' : placement;
    let anchor;
    if (placement === 'before_char') anchor = characterBlocks[0];
    else if (placement === 'after_char') anchor = characterBlocks.at(-1);
    else anchor = characterBlocks.find(value => value.parts.some(part => part.field === field));
    return anchor ? { anchorId: anchor.block.id, placement, role: role ?? 'system', depth } : null;
  };
}

export function loreEntryLayout(entry: LoreEntry, destination: DestinationResolver) {
  const parsed = parseLoreDirectives(entry.content, entry.id, (placement, depth) => destination(placement, depth, entry.role) !== null);
  if (entry.placement === 'unplaced') return { parsed, placement: entry.placement, destination: null };
  const directives = parsed.values;
  const placement = directives.position ?? (directives.depth !== undefined ? 'history' : entry.placement);
  const resolved = parsed.unavailablePlacement ? null : destination(placement, directives.depth ?? entry.depth, directives.role ?? entry.role);
  return { parsed, placement, destination: resolved };
}

type PreparedEntry = {
  entry: LoreEntry;
  sourceIndex: number;
  fingerprint: string;
  matches: number;
  text: string;
  directives: LoreDirectives;
  destination: LoreDestination | null;
  scanDepth: number;
  keys: string[];
  secondaryKeys: string[];
  additionalKeys: string[][];
  excludeKeys: string[];
  outcome: LoreOutcome;
  terminal: boolean;
};

function admissionOrder(left: PreparedEntry, right: PreparedEntry): number {
  const leftConstant = left.entry.constant && !left.entry.useRegex;
  const rightConstant = right.entry.constant && !right.entry.useRegex;
  return right.entry.priority - left.entry.priority || Number(rightConstant) - Number(leftConstant) || compareInsertionOrder(left.entry, right.entry) || left.sourceIndex - right.sourceIndex;
}

function excludedReason(entry: PreparedEntry, assistantCount: number, pressure: boolean): string | null {
  if (!entry.entry.enabled) return 'disabled';
  if (modelText(entry.text).trim() === '') return 'empty_content';
  if (!entry.destination) return 'unavailable_destination';
  if (pressure && entry.directives.ignoreOnPressure) return 'pressure';
  if (entry.directives.dontAfterMatch && entry.matches >= 2) return 'dont_activate_after_match';
  if (entry.directives.activate) return null;
  if (entry.directives.dontActivate) return 'dont_activate';
  if (entry.directives.keepAfterMatch && entry.matches >= 2) return null;
  if (entry.directives.after !== undefined && assistantCount < entry.directives.after) return 'activate_only_after';
  if (entry.directives.every !== undefined && assistantCount % entry.directives.every !== 0) return 'activate_only_every';
  return null;
}

/** Pure request-local activation. Only the caller may commit its proposed admitted-entry delta. */
export async function resolveLore(input: LoreInput, matchRegex: RegexMatcher, trace?: Map<string, LoreTrigger>): Promise<LoreResolution> {
  const { book, sources, turns, state } = input;
  let assistantCount = 0;
  for (const turn of turns) {
    if (turn.complete && turn.assistant.text.trim() !== '') assistantCount++;
  }
  const destination = loreDestinationResolver(sources, input.legacyDescription, input.authorNote);
  const diagnostics: LoreDiagnostic[] = [];
  const resolveNames = (text: string) => replaceNameMacros(text, sources.persona?.name ?? 'You', sources.character?.name ?? 'Character');
  const prepared: PreparedEntry[] = book.entries.map((entry, sourceIndex) => {
    const layout = loreEntryLayout(entry, destination);
    const { parsed } = layout;
    diagnostics.push(...parsed.diagnostics);
    const directives = parsed.values;
    const fingerprint = semanticFingerprint(book, entry);
    const saved = Object.hasOwn(state.entries, entry.id) ? state.entries[entry.id] : undefined;
    const matches = saved?.fingerprint === fingerprint ? saved.matches : 0;
    const text = resolveNames(parsed.text);
    const keys = entry.keys.map(resolveNames);
    const secondaryKeys = entry.secondaryKeys.map(resolveNames);
    const additionalKeys = directives.additionalKeys.map(group => group.map(resolveNames));
    const excludeKeys = (directives.excludeKeys ?? []).map(resolveNames);
    const unknownMacros = new Set<string>();
    for (const value of [parsed.text, ...entry.keys, ...entry.secondaryKeys, ...directives.additionalKeys.flat(), ...(directives.excludeKeys ?? [])]) {
      for (const macro of value.matchAll(/{{([^{}]*)}}/g)) if (!/^\s*(char|user)\s*$/i.test(macro[1])) unknownMacros.add(macro[0]);
    }
    if (unknownMacros.size) diagnostics.push({ code: 'unsupported_macro', entryId: entry.id, ...diagnosticMessage(message("diagnostics.literal_macros", { count: unknownMacros.size })) });
    const { placement, destination: resolvedDestination } = layout;
    if (!resolvedDestination && entry.enabled) diagnostics.push({ code: 'unavailable_destination', entryId: entry.id, ...diagnosticMessage(message("interface.lore_destination_requires_its_enabled_nonempty_character_field", { placement: String(placement) })) });
    if (directives.position && directives.depth !== undefined) diagnostics.push({ code: 'position_overrides_depth', entryId: entry.id, ...diagnosticMessage(message("interface.position_takes_precedence_over_depth")) });
    const outcome: LoreOutcome = { id: entry.id, name: entry.name, status: 'excluded', reason: 'no_match', text, destination: resolvedDestination, tokens: 0, fingerprint };
    return { entry, sourceIndex, fingerprint, matches, text, directives, destination: resolvedDestination, scanDepth: directives.scanDepth ?? entry.scanDepth ?? book.scanDepth, keys, secondaryKeys, additionalKeys, excludeKeys, outcome, terminal: false };
  });
  const pressure = input.pressure === true;
  const admitted: PreparedEntry[] = [];
  let usedTokens = 0;
  const stateBefore: Record<string, LoreEntryState> = Object.fromEntries(Object.entries(state.entries).map(([id, value]) => [id, { ...value }]));
  const stateDelta = new Map<string, LoreEntryState>();
  for (const entry of prepared) {
    const reason = excludedReason(entry, assistantCount, pressure);
    if (reason) {
      entry.outcome.reason = reason;
      entry.terminal = true;
    }
  }
  const scanDepth = prepared.reduce((depth, entry) => {
    const forced = entry.directives.activate || entry.directives.keepAfterMatch && entry.matches >= 2;
    const needsScan = !entry.entry.constant || entry.entry.useRegex || entry.additionalKeys.length > 0 || entry.excludeKeys.length > 0;
    return entry.terminal || forced || !needsScan ? depth : Math.max(depth, entry.scanDepth);
  }, 0);
  const scan = loreScanMessages(turns, scanDepth);
  const scanTexts = scan.map(message => message.text);
  if (scanTexts.reduce((total, text) => total + text.length, 0) > MAX_SCAN_CHARACTERS) throw new AppError(422, 'lore_scan_limit', message("errors.the_lore_scan_exceeds_the_20_million_character"));
  const normalizedScan = scanTexts.map(text => normalizeLiteral(text, true));
  const foldedScan = normalizedScan.map(text => text.toLowerCase());
  let literalCharacterChecks = 0;
  const matchesLiteral = (keys: string[], normalizedTexts: string[], caseSensitive: boolean) => {
    literalCharacterChecks += keys.length * normalizedTexts.reduce((total, text) => total + text.length, 0);
    if (literalCharacterChecks > MAX_LITERAL_CHARACTER_CHECKS) throw new AppError(422, 'lore_match_work_limit', message("errors.the_lore_keyword_scan_exceeds_its_bounded_work"));
    return literalMatch(keys, normalizedTexts, caseSensitive);
  };
  let regexCharacterChecks = 0;
  let regexTasks = 0;
  const matchesKeys = async (entry: PreparedEntry, keys: string[], texts: string[], normalizedTexts: string[]): Promise<MatchResult | null> => {
    if (!entry.entry.useRegex) return matchesLiteral(keys, normalizedTexts, entry.entry.caseSensitive);
    regexTasks++;
    regexCharacterChecks += keys.length * texts.reduce((total, text) => total + text.length, 0) + keys.reduce((total, key) => total + key.length, 0);
    if (regexTasks > MAX_REGEX_TASKS || regexCharacterChecks > MAX_REGEX_CHARACTER_CHECKS) throw new AppError(422, 'lore_regex_work_limit', message("errors.the_lore_regex_scan_exceeds_its_bounded_work"));
    const result = await matchRegex(keys, texts, entry.entry.caseSensitive, Boolean(trace && keys === entry.keys));
    if (result.invalid) {
      entry.outcome.reason = 'invalid_regex';
      entry.terminal = true;
      diagnostics.push({ code: 'invalid_regex', entryId: entry.entry.id, ...diagnosticMessage(message("interface.an_activation_pattern_is_invalid", { invalid: String(result.invalid) })) });
      return null;
    }
    return result;
  };
  for (let round = 0; ; round++) {
    const recursiveTexts = admitted.map(entry => entry.text);
    const normalizedRecursive = recursiveTexts.map(text => normalizeLiteral(text, true));
    const foldedRecursive = normalizedRecursive.map(text => text.toLowerCase());
    const candidates: PreparedEntry[] = [];
    for (const entry of prepared) {
      if (entry.terminal || entry.outcome.status === 'admitted') continue;
      const forced = entry.directives.activate || entry.directives.keepAfterMatch && entry.matches >= 2;
      let reason = forced ? entry.directives.activate ? 'activate' : 'keep_activate_after_match' : entry.entry.constant && !entry.entry.useRegex ? 'constant' : 'keyword';
      if (!forced) {
        const original = entry.scanDepth === 0 ? [] : scanTexts.slice(-entry.scanDepth);
        const originalNormalized = entry.scanDepth === 0 ? [] : (entry.entry.caseSensitive ? normalizedScan : foldedScan).slice(-entry.scanDepth);
        const texts = book.recursiveScanning ? [...original, ...recursiveTexts] : original;
        const normalizedTexts = book.recursiveScanning ? [...originalNormalized, ...(entry.entry.caseSensitive ? normalizedRecursive : foldedRecursive)] : originalNormalized;
        if (!entry.entry.constant || entry.entry.useRegex) {
          const primary = await matchesKeys(entry, entry.keys, texts, normalizedTexts);
          if (primary === null) continue;
          if (!primary.matched) { entry.outcome.reason = 'no_match'; continue; }
          // Surface the first primary match without retaining scan text or
          // changing the historical request format. Later conditions may veto it.
          if (trace && primary.keyIndex !== undefined && primary.textIndex !== undefined) {
            const key = entry.keys[primary.keyIndex];
            const index = primary.textIndex;
            if (index < original.length) {
              const { turnId, role } = scan[scan.length - original.length + index];
              trace.set(entry.entry.id, { key, turnId, role });
            } else {
              trace.set(entry.entry.id, { key, entryId: admitted[index - original.length].entry.id });
            }
          }
          if (round > 0) reason = 'recursive_keyword';
          if (requiresSecondaryMatch(entry.entry) && !matchesLiteral(entry.secondaryKeys, normalizedTexts, entry.entry.caseSensitive).matched) {
            entry.outcome.reason = 'secondary_condition';
            continue;
          }
        }
        let additionalMatch = true;
        for (const keys of entry.additionalKeys) {
          const matching = await matchesKeys(entry, keys, texts, normalizedTexts);
          if (!matching?.matched) { additionalMatch = false; break; }
        }
        if (!additionalMatch) { if (!entry.terminal) entry.outcome.reason = 'additional_keys'; continue; }
        if (!entry.entry.useRegex && matchesLiteral(entry.excludeKeys, normalizedTexts, entry.entry.caseSensitive).matched) { entry.outcome.reason = 'exclude_keys'; continue; }
      }
      entry.outcome.reason = reason;
      if (!entry.destination) throw new AppError(500, 'lore_destination_invariant', message("errors.an_eligible_lore_entry_lost_its_destination"));
      entry.outcome.tokens = countInput([{ role: entry.destination.role, content: modelText(entry.text) }]).inputTokens - emptyMessageTokens;
      candidates.push(entry);
    }
    let added = 0;
    for (const entry of candidates.sort(admissionOrder)) {
      if (usedTokens + entry.outcome.tokens > book.tokenBudget) {
        entry.outcome.reason = 'cap';
        entry.terminal = true;
        continue;
      }
      if (round >= MAX_RECURSION_ROUNDS) throw new AppError(422, 'lore_recursion_limit', message("errors.lore_activation_exceeds_the_32_round_safety_limit"));
      entry.outcome.status = 'admitted';
      usedTokens += entry.outcome.tokens;
      admitted.push(entry);
      stateDelta.set(entry.entry.id, { fingerprint: entry.fingerprint, matches: Math.min(Number.MAX_SAFE_INTEGER, entry.matches + 1) });
      added++;
    }
    if (!book.recursiveScanning || added === 0) break;
  }
  return {
    version: 'ore-lore-v1', book: { id: book.id, revision: book.revision, name: book.name }, epoch: state.epoch,
    settings: { scanDepth: book.scanDepth, tokenBudget: book.tokenBudget, recursiveScanning: book.recursiveScanning },
    scan: scan.map(({ text: _text, ...message }) => message), assistantCount,
    outcomes: prepared.sort((left, right) => compareInsertionOrder(left.entry, right.entry) || left.sourceIndex - right.sourceIndex).map(entry => entry.outcome.status === 'admitted' ? entry.outcome : { ...entry.outcome, text: '' }),
    diagnostics, tokens: usedTokens, pressure, stateBefore, stateDelta: Object.fromEntries(stateDelta),
  };
}
