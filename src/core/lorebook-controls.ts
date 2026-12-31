import { lorebookSchema, newLoreEntry, type Lorebook, type LoreEntry } from '../shared/lorebook.js';
import { boundedLoreLines, checkedLoreLines, parseLoreDirectives } from './lorebook-directives.js';

const fields = ['placement', 'depth', 'role', 'scanDepth'] as const;
type Control = typeof fields[number];
const controls = new Map<string, Control>([['position', 'placement'], ['depth', 'depth'], ['role', 'role'], ['scan_depth', 'scanDepth']]);

/**
 * A single unconditional V3 control becomes an ordinary editor field. A
 * fallback chain is a conditional program, not the result of evaluating it
 * against one particular chat. Keep those programs in the authored text.
 */
function simpleControls(content: string, id: string) {
  if (!content.includes('@@')) return null;
  const lines = boundedLoreLines(content);
  if (!lines) return null;
  const indexes = new Map<Control, number>();
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('@@@')) return null;
    const directive = /^@@\s*([a-z_]+)(?:\s|$)/.exec(trimmed);
    if (!directive) continue;
    const field = controls.get(directive[1]);
    if (!field) continue;
    if (indexes.has(field)) return null;
    indexes.set(field, index);
  }
  // A depth may become the fallback when a field anchor is absent in a chat.
  if (!indexes.size || (indexes.has('placement') && indexes.has('depth'))) return null;
  const parsed = parseLoreDirectives(content, id, () => true);
  const { position, depth, role, scanDepth } = parsed.values;
  const patch: Partial<Pick<LoreEntry, Control>> = {};
  if (position !== undefined) patch.placement = position;
  if (depth !== undefined) {
    patch.placement ??= 'history';
    patch.depth = depth;
  }
  if (role !== undefined) patch.role = role;
  if (scanDepth !== undefined) patch.scanDepth = scanDepth;
  const remove = new Set<number>();
  for (const [field, index] of indexes) {
    if (field === 'placement' ? position !== undefined : patch[field] !== undefined) remove.add(index);
  }
  if (!remove.size) return null;
  const remaining = lines.filter((_, index) => !remove.has(index));
  // Retain any other directives without changing control-adjacent whitespace
  // in the actual model text.
  const rest = remaining.join('\n');
  if (remaining.some(line => line.trimStart().startsWith('@@'))) {
    if (parseLoreDirectives(rest, id, () => true).text !== parsed.text) return null;
    return { patch, content: rest };
  }
  return { patch, content: parsed.text };
}

// An explicit setting replaces only chains controlling that setting. Leaving
// an orphan fallback behind could silently attach it to the preceding chain.
function replaceControls(content: string, changed: Set<Control>) {
  if (!changed.size || !content.includes('@@')) return content;
  if (changed.has('placement')) changed.add('depth');
  let skipChain = false;
  let removed = false;
  const lines = content.split(/\r\n|\n|\r/).filter(line => {
    const match = /^\s*(@{2,})\s*([a-z_]+)(?:\s|$)/.exec(line);
    if (!match) { skipChain = false; return true; }
    const field = controls.get(match[2]);
    const replace = field !== undefined && changed.has(field);
    if (match[1] === '@@') skipChain = replace;
    if (replace || skipChain) { removed = true; return false; }
    return true;
  });
  return removed ? lines.join('\n') : content;
}

export function normalizeLoreControls(entry: LoreEntry, previous?: LoreEntry): LoreEntry {
  // Imported unknown destinations stay quarantined until a placement is
  // chosen. An unrelated save must not re-enable a directive from the file.
  if (entry.placement === 'unplaced') return entry;
  const changed = new Set(fields.filter(field => previous && entry[field] !== previous[field]));
  if (previous && previous.content === entry.content && !changed.size) return entry;
  let next = entry;
  // Older saves could materialize a control but also leave the directive
  // in the text. Removing it must clear its stale mirror on the first edit.
  if (previous && previous.content !== entry.content) {
    const old = simpleControls(previous.content, entry.id);
    if (old) {
      const defaults = newLoreEntry(entry.id);
      next = { ...entry };
      for (const field of fields) {
        if (old.patch[field] !== undefined && old.patch[field] === previous[field] && !changed.has(field)) {
          Object.assign(next, { [field]: defaults[field] });
        }
      }
    }
  }
  const content = replaceControls(next.content, changed);
  if (content !== next.content) next = { ...next, content };
  const simple = simpleControls(content, entry.id);
  if (!simple) return next;
  return { ...next, ...simple.patch, content: simple.content };
}

/** The original book is an archive, never an editable overlay. */
export function markLoreEdits(previous: Lorebook | null, next: Lorebook): Lorebook {
  const oldEntries = new Map(previous?.entries.map(entry => [entry.id, entry]));
  const entries = next.entries.map(entry => {
    const old = oldEntries.get(entry.id);
    if (entry.content !== old?.content && entry.content.includes('@@')) checkedLoreLines(entry.content);
    const normalized = normalizeLoreControls(entry, old);
    return old?.source ? { ...normalized, source: old.source } : normalized;
  });
  return lorebookSchema.parse({ ...next, entries, ...(previous?.source && { source: previous.source }) });
}
