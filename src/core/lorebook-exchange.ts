import { z } from 'zod';
import { lorebookSchema, loreRoleSchema, type Lorebook, type LoreEntry, type LorePlacement } from '../shared/lorebook.js';
import { normalizeLoreControls } from './lorebook-controls.js';
import { checkedLoreLines, loreDirectiveLimit } from './lorebook-directives.js';

export const tavernPositions = ['before_char', 'after_char', 'before_note', 'after_note', 'history'] as const;
export const tavernRoles = ['system', 'user', 'assistant'] as const;
export function tavernPlacement(value: unknown): LorePlacement | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? tavernPositions[value] : undefined;
}

// This marker distinguishes working names (including a deliberately blank
// entry name) from the optional labels that foreign files use as defaults.
export const oreBook = z.strictObject({ version: z.literal(1) });

// This extension contains only ORE controls that lack an equivalent ST field.
// No second copy of editable prose, keys, enabled state or ST settings.
export const oreControls = z.object({
  version: z.literal(1),
  placement: z.enum(['before_desc', 'after_desc', 'personality', 'scenario', 'unplaced']).optional(),
  role: loreRoleSchema.nullable().optional(),
  blankLine: z.literal(true).optional(),
  decorators: z.array(z.tuple([
    z.number().int().min(0).max(100_000),
    z.string().max(100_000).regex(/^[^\S\r\n]*@@[^\r\n]*$/),
  ])).max(loreDirectiveLimit).optional(),
});
type OreControls = z.infer<typeof oreControls>;

export function restoreDecorators(content: string, { decorators, blankLine }: OreControls) {
  if (!decorators?.length) return content;
  const lines = content || blankLine ? content.split(/\r\n|\n|\r/) : [];
  let prior = -1;
  let length = content.length;
  for (const [position, text] of decorators) {
    length += text.length + (lines.length ? 1 : 0);
    if (length > 100_000 || position <= prior || position > lines.length) return null;
    lines.splice(position, 0, text);
    prior = position;
  }
  return lines.join('\n');
}

function splitDecorators(content: string) {
  const decorators: NonNullable<OreControls['decorators']> = [];
  if (!content.includes('@@')) return { content, decorators };
  const prose: string[] = [];
  for (const [index, line] of checkedLoreLines(content).entries()) {
    if (line.trimStart().startsWith('@@')) decorators.push([index, line]);
    else prose.push(line);
  }
  return { content: decorators.length ? prose.join('\n') : content, decorators, blankLine: prose.length === 1 && !prose[0] };
}

function externalEntry(item: LoreEntry, uid: number, embedded: boolean) {
  const entry = normalizeLoreControls(item);
  const { content, decorators, blankLine } = splitDecorators(entry.content);
  const ore: OreControls = { version: 1 };
  if (decorators.length) ore.decorators = decorators;
  if (blankLine) ore.blankLine = true;
  if (entry.placement !== 'before_char' && entry.placement !== 'after_char' && entry.placement !== 'history'
    && entry.placement !== 'before_note' && entry.placement !== 'after_note') ore.placement = entry.placement;
  if (entry.placement === 'history' ? entry.role === null : entry.role !== null) ore.role = entry.role;
  const controls = Object.keys(ore).length > 1 ? { ore } : {};
  const position = tavernPositions.findIndex(placement => placement === entry.placement);
  const role = tavernRoles.findIndex(role => role === entry.role);
  const placement = {
    position: position === -1 ? 1 : position,
    depth: entry.depth, role: entry.placement === 'history' && role !== -1 ? role : 0,
  };
  const common = {
    name: entry.name, comment: entry.comment, content, constant: entry.constant, selective: entry.selective, priority: entry.priority,
  };
  if (embedded) return {
    ...common, id: uid, keys: entry.keys, secondary_keys: entry.secondaryKeys, enabled: entry.enabled, insertion_order: entry.insertionOrder,
    position: position === 0 ? 'before_char' : 'after_char', case_sensitive: entry.caseSensitive, use_regex: entry.useRegex,
    extensions: { ...controls, ...placement, scan_depth: entry.scanDepth, case_sensitive: entry.caseSensitive, match_whole_words: false },
  };
  return {
    ...common, uid, key: entry.keys, keysecondary: entry.secondaryKeys, disable: !entry.enabled, order: entry.insertionOrder,
    ...placement, scanDepth: entry.scanDepth, caseSensitive: entry.caseSensitive, matchWholeWords: false, useRegex: entry.useRegex,
    extensions: controls,
  };
}

/** SillyTavern keys its entry map by uid. Dense numeric ids preserve source
 * order even for ties, duplicate external ids and arbitrary legacy map keys. */
export function exportLorebook(input: Lorebook, format: 'world_info' | 'v2' = 'world_info'): Record<string, unknown> {
  const book = lorebookSchema.parse(input);
  const embedded = format === 'v2';
  const entries = book.entries.map((entry, index) => externalEntry(entry, index, embedded));
  return {
    name: book.name, description: book.description, scan_depth: book.scanDepth, token_budget: book.tokenBudget,
    recursive_scanning: book.recursiveScanning, extensions: { ore: { version: 1 } },
    entries: embedded ? entries : Object.fromEntries(entries.map((entry, index) => [index, entry])),
  };
}
