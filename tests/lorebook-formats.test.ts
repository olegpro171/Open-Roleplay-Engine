import { loreEntryLayout } from '../src/core/lorebook.js';
import { describe, expect, it } from 'vitest';
import { compareInsertionOrder, rankLoreEntry } from '../src/core/lore-entry-order.js';
import { exportCharacter } from '../src/core/cards.js';
import fixtures from './fixtures/lorebooks.json';
import { exportLorebook, importLorebook, loreCompatibility, markLoreEdits } from '../src/core/lorebook-formats.js';
import { newLorebook, newLoreEntry, type Lorebook } from '../src/shared/lorebook.js';

function ids() { let next = 0; return () => `local-${++next}`; }
function imported(value: unknown, format?: 'v2' | 'v3') { return importLorebook(value, ids(), format); }
function data(value: Record<string, unknown>): Record<string, unknown> {
  const result = value.data;
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Expected exported envelope data.');
  return Object.fromEntries(Object.entries(result));
}
function entries(value: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(value.entries)) throw new Error('Expected exported entry array.');
  return value.entries.map(entry => Object.fromEntries(Object.entries(entry)));
}
function first(book: Lorebook) {
  const entry = book.entries[0];
  if (!entry) throw new Error('Expected a fixture entry.');
  return entry;
}


function workingBook({ source: _archive, entries: items, ...settings }: Lorebook) {
  return { ...settings, entries: items.map(({ id: _id, externalId: _external, source: _origin, activationRevision: _revision, ...fields }) => fields) };
}

function expectRoundTrip(book: Lorebook) {
  for (const format of ['v2', 'world_info'] as const) {
    const output = exportLorebook(book, format);
    const restored = imported(output);
    expect(restored.format).toBe(format);
    expect(workingBook(restored.book)).toEqual(workingBook(book));
    expect(exportLorebook(restored.book, format)).toEqual(output);
  }
}

describe('lorebook format import and roundtrip', () => {
  it.each(['v2', 'v3'] as const)('normalizes legacy %s strings and reports their effective placement', format => {
    const positions = ['1', '', '0', 'before_char', 'after_char'];
    const raw = { extensions: {}, entries: positions.map((position, i) => ({
      keys: ['tower'], enabled: true, content: 'Tower', insertion_order: i, position, extensions: {}, use_regex: false,
    })) };
    const source = format === 'v3' ? { spec: 'lorebook_v3', data: raw } : raw;
    const { book, diagnostics } = imported(source);
    expect(book.entries.map(e => e.placement)).toEqual(['after_char', 'after_char', 'after_char', 'before_char', 'after_char']);
    expect(diagnostics).toMatchObject([{ code: 'default_entry_position', localized: { params: { count: 3 } } }]);
    expect(loreCompatibility(book)).toEqual([]);
    expect(book.source?.raw).toEqual(source);
    const changed = markLoreEdits(book, { ...book, entries: book.entries.map((e, i) => i === 0
      ? { ...e, placement: 'before_char' } : { ...e, content: 'Edited' }) });
    expect(entries(exportLorebook(changed, 'v2')).map(e => e.position)).toEqual(['before_char', 'after_char', 'after_char', 'before_char', 'after_char']);
    expectRoundTrip(book);
    expectRoundTrip(changed);
  });

  it.each([
    ['v2', fixtures.v2], ['v3', fixtures.v3], ['world_info', fixtures.worldInfo],
  ] as const)('archives %s intact, exports only supported values, and keeps behavior in both projections', (format, source) => {
    const result = imported(source);
    expect(result.format).toBe(format);
    expect(result.book.source).toEqual({ raw: source, format });
    expect(result.book.entries.every(entry => entry.id.startsWith('local-'))).toBe(true);
    for (const target of ['world_info', 'v2'] as const) {
      const output = exportLorebook(result.book, target);
      expect(JSON.stringify(output)).not.toMatch(/foreign_book|foreign_entry|foreign_field|foreign_envelope|unknown_top_level|foreign-group|external-entry-id/);
      expect(imported(output).book.entries.map(entry => entry.externalId)).toEqual(result.book.entries.map((_, index) => index));
    }
    expectRoundTrip(result.book);
  });

  it('imports embedded standard V2 and V3 books and preserves raw embedded provenance', () => {
    const v2 = imported(fixtures.v2, 'v2');
    expect(v2.book.entries[0]).toMatchObject({ externalId: 41, name: 'The tower', selective: true, secondaryKeys: ['key'], useRegex: false });
    const v3 = imported(fixtures.v3.data, 'v3');
    expect(first(v3.book)).toMatchObject({ externalId: 'external-entry-id', useRegex: true, role: 'user', placement: 'history', depth: 1 });
    expect(v3.book.source?.raw).toEqual(fixtures.v3.data);
    expect(entries(exportLorebook(v3.book, 'v2'))[0]).toMatchObject({ content: 'The key bears a crescent.', extensions: { position: 4, depth: 1, role: 1 } });
    expectRoundTrip(v3.book);
  });

  it('gives every explicit import fresh local identities even for repeated external ids', () => {
    const createId = ids();
    const source = { ...fixtures.v2, entries: [fixtures.v2.entries[0], fixtures.v2.entries[0]] };
    const one = importLorebook(source, createId), two = importLorebook(source, createId);
    expect(one.book.entries.map(entry => entry.id)).toEqual(['local-1', 'local-2']);
    expect(two.book.entries.map(entry => entry.id)).toEqual(['local-3', 'local-4']);
    expect(one.book.entries.map(entry => entry.externalId)).toEqual([41, 41]);
    expect(entries(exportLorebook(one.book, 'v2')).map(entry => entry.id)).toEqual([0, 1]);
    expectRoundTrip(one.book);
    expect(() => importLorebook(source, () => 'same')).toThrow('Entry identities must be unique');
  });

  it('writes explicit defaults and preserves generated names on reorder', () => {
    const source = { entries: [
      { keys: [], content: 'One', enabled: true, insertion_order: 0 },
      { keys: [], content: 'Two', enabled: true, insertion_order: 1 },
    ] };
    const result = imported(source);
    expect(result.book).toMatchObject({ name: 'Imported lorebook', description: '', scanDepth: 4, tokenBudget: 2048, recursiveScanning: false });
    expect(result.book.entries.map(entry => entry.name)).toEqual(['Entry 1', 'Entry 2']);
    expect(exportLorebook(result.book, 'v2')).toMatchObject({ extensions: {}, entries: source.entries.map(entry => ({ ...entry, extensions: { position: 1 } })) });
    const reordered = markLoreEdits(result.book, { ...result.book, entries: [...result.book.entries].reverse() });
    expect(entries(exportLorebook(reordered, 'v2')).map(entry => entry.name)).toEqual(['Entry 2', 'Entry 1']);
    expectRoundTrip(reordered);
  });

  it('archives whitespace names but exports readable working names', () => {
    const source = { name: '  ', extensions: {}, entries: [{ ...fixtures.v2.entries[0], name: '' }] };
    const result = imported(source);
    expect(result.book.name).toBe('Imported lorebook');
    expect(first(result.book).name).toBe('Human-only fixture comment');
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
  });

  it('keeps metadata and working values isolated from subsequent caller mutations', () => {
    const source = structuredClone(fixtures.v2);
    const result = imported(source);
    source.extensions.foreign_book_setting.keep = false;
    source.entries[0].keys.push('changed');
    source.entries[0].extensions.foreign_entry_setting.push(9);
    expect(result.book.source?.raw).toEqual(fixtures.v2);
    expect(first(result.book).keys).toEqual(['башня', 'tower']);
    expectRoundTrip(result.book);
  });

  it('keeps unknown World Info-looking standard fields inactive without changing CRLF content', () => {
    const source = { ...fixtures.v2, entries: [{ ...fixtures.v2.entries[0], content: 'Line one\r\nLine two', role: 'user', scanDepth: 4 }] };
    const result = imported(source);
    expect(first(result.book)).toMatchObject({ role: null, scanDepth: null, content: 'Line one\r\nLine two' });
    expectRoundTrip(result.book);
  });

  it('accepts an explicitly empty book and exports new books as World Info', () => {
    const empty = imported(fixtures.emptyV3);
    expect(empty.book.entries).toEqual([]);
    expect(exportLorebook(empty.book).entries).toEqual({});
    const local = { ...newLorebook(), entries: [{ ...newLoreEntry('new-local'), name: 'New', keys: ['tower'], content: 'The tower.' }] };
    const output = exportLorebook(local);
    expect(output).toMatchObject({ name: 'New lorebook', scan_depth: 4, token_budget: 2048, recursive_scanning: false, entries: { 0: { uid: 0, useRegex: false, position: 1 } } });
    expectRoundTrip(local);
  });
});

describe('edited lorebook export', () => {
  it('writes supported edits in a new object, with no imported plugin data', () => {
    const before = imported(fixtures.v2).book;
    const next = markLoreEdits(before, { ...before, name: 'Edited archive', scanDepth: 0, tokenBudget: 500, recursiveScanning: true,
      entries: [{ ...first(before), name: 'Edited entry', keys: ['new key'], secondaryKeys: ['secondary'], content: 'Edited prose', enabled: false,
        useRegex: true, caseSensitive: true, insertionOrder: -3, priority: 7, placement: 'before_char' }],
    });
    const output = exportLorebook(next, 'v2');
    expect(output).toMatchObject({ name: 'Edited archive', scan_depth: 0, token_budget: 500, recursive_scanning: true,
      entries: [{ id: 0, name: 'Edited entry', keys: ['new key'], secondary_keys: ['secondary'], content: 'Edited prose', enabled: false,
        use_regex: true, case_sensitive: true, insertion_order: -3, priority: 7, position: 'before_char', extensions: { position: 0, case_sensitive: true } }],
    });
    expect(next.source?.raw).toEqual(fixtures.v2);
    expect(output).not.toHaveProperty('unknown_top_level');
    expectRoundTrip(next);
  });

  it('exports explicit defaults even after reverting settings', () => {
    const before = imported({ entries: [{ keys: [], content: 'Prose', enabled: true, insertion_order: 0 }] }).book;
    const edited = markLoreEdits(before, { ...before, scanDepth: 2, entries: [{ ...first(before), caseSensitive: true }] });
    const restored = markLoreEdits(edited, { ...edited, scanDepth: 4, entries: [{ ...first(edited), caseSensitive: false }] });
    expect(exportLorebook(restored)).toMatchObject({ scan_depth: 4, entries: { 0: { caseSensitive: false } } });
    expect(exportLorebook(restored)).toEqual(exportLorebook(before));
    expect(restored.source).toEqual(before.source);
  });

  it('keeps the archive immutable when a client omits or replaces it', () => {
    const before = imported(fixtures.v2).book;
    const next: Lorebook = { ...before, source: undefined, name: 'Edited', entries: [{ ...first(before), source: { raw: { injected: 'no' } }, content: 'New content' }] };
    const marked = markLoreEdits(before, next);
    expect(marked.source?.raw).toEqual(fixtures.v2);
    expect(exportLorebook(marked)).toMatchObject({ entries: { 0: { content: 'New content' } } });
    expect(JSON.stringify(exportLorebook(marked))).not.toContain('injected');
  });

  it.each(['v2', 'world_info'] as const)('keeps local identities and activation revisions out of %s exports', format => {
    const book = imported(fixtures.v2).book;
    const output = exportLorebook({ ...book, entries: [{ ...first(book), activationRevision: 73 }] }, format);
    expect(JSON.stringify(output)).not.toContain('activationRevision');
    expect(JSON.stringify(output)).not.toContain(first(book).id);
    expect(JSON.stringify(output)).not.toContain('foreign_entry_setting');
  });

  it('keeps edits to role, depth, scan depth and field placements out of model prose', () => {
    const original = imported(fixtures.v3).book;
    const changed = markLoreEdits(original, { ...original, entries: [{ ...first(original), role: 'assistant', depth: 3, scanDepth: 2 }, original.entries[1]] });
    expect(first(changed).content).toBe('The key bears a crescent.');
    expect(exportLorebook(changed, 'v2')).toMatchObject({ entries: [
      { extensions: { position: 4, depth: 3, role: 2, scan_depth: 2 } }, { content: 'The city is called Lumen.' },
    ] });
    expectRoundTrip(changed);
    const field = markLoreEdits(changed, { ...changed, entries: [{ ...first(changed), role: null, placement: 'scenario' }] });
    expect(exportLorebook(field)).toMatchObject({ entries: { 0: { position: 1, extensions: { ore: { placement: 'scenario' } } } } });
    expectRoundTrip(field);
  });

  it('keeps conditional fallback chains in ORE while exposing only prose to SillyTavern', () => {
    const original = imported(fixtures.v3).book;
    const manualContent = '@@foreign x\n@@@role system\nThe edited prose';
    const edited = markLoreEdits(original, { ...original, entries: [{ ...first(original), content: manualContent }] });
    expect(first(edited).content).toBe(manualContent);
    expect(entries(exportLorebook(edited, 'v2'))[0].content).toBe('The edited prose');
    expectRoundTrip(edited);
    const clear = markLoreEdits(edited, { ...edited, entries: [{ ...first(edited), role: null }] });
    expect(first(clear).content).not.toContain('role');
    expectRoundTrip(clear);
  });

  it('normalizes authored controls in a new book and applies subsequent explicit edits', () => {
    const original = { ...newLorebook(), entries: [{ ...newLoreEntry('one'), content: '@@role user\n@@position scenario\nLocal prose' }] };
    expect(entries(exportLorebook(original, 'v2'))[0].content).toBe('Local prose');
    const changed = markLoreEdits(original, { ...original, entries: [{ ...first(original), role: 'assistant', placement: 'history', depth: 2 }] });
    expect(first(changed).content).toBe('Local prose');
    expect(first(changed)).toMatchObject({ role: 'assistant', placement: 'history', depth: 2 });
    expectRoundTrip(changed);
  });

  it('preserves fallback and duplicate control lines until a relevant setting changes', () => {
    const content = '@@foreign x\n@@@role assistant\n@@role user\n@@role system\nProse';
    const source = { ...fixtures.v2, entries: [{ ...fixtures.v2.entries[0], content }] };
    const before = imported(source).book;
    expect(first(before).role).toBeNull();
    expect(first(before).content).toBe(content);
    expectRoundTrip(before);
    const edited = markLoreEdits(before, { ...before, entries: [{ ...first(before), role: 'assistant' }] });
    expect(first(edited).content).toBe('@@foreign x\nProse');
    expectRoundTrip(edited);
  });

  it('allocates numeric map keys without collisions and archives arbitrary identities', () => {
    const before = imported(fixtures.worldInfo).book;
    const after = markLoreEdits(before, { ...before, entries: [{ ...first(before), content: 'Changed', enabled: false }] });
    expect(after.source?.raw).toEqual(fixtures.worldInfo);
    expect(exportLorebook(after)).toMatchObject({ entries: { 0: { uid: 0, content: 'Changed', disable: true } } });
    const duplicate = { ...first(before), id: 'duplicate-local', content: 'Independent copy' };
    const withDuplicate = { ...before, entries: [first(before), duplicate, { ...newLoreEntry('new'), content: 'New' }] };
    expect(exportLorebook(withDuplicate).entries).toMatchObject({ 0: { content: fixtures.worldInfo.entries['17'].content }, 1: { content: 'Independent copy' }, 2: { content: 'New' } });
    expectRoundTrip(withDuplicate);
  });
});
describe('meaningful compatibility notices', () => {
  function standardEntry(extra: Record<string, unknown> = {}) {
    return { keys: ['harbor'], content: 'Synthetic prose.', enabled: true, insertion_order: 25, extensions: {},
      priority: 30, selective: false, secondary_keys: [], position: 'after_char', ...extra };
  }

  it('omits default and redundant metadata across repeated standard entries', () => {
    const source = { extensions: {}, recursive_scanning: false, entries: Array.from({ length: 6 }, (_, index) => standardEntry({
      probability: 100, selectiveLogic: 0,
      extensions: { depth: 4, linked: false, weight: 30, addMemo: true, embedded: true,
        probability: 100, displayIndex: index, selectiveLogic: 0, useProbability: true,
        characterFilter: null, excludeRecursion: true },
    })) };
    const result = imported(source);
    expect(result.diagnostics).toEqual([]);
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
    expect(loreCompatibility(result.book)).toEqual([]);
  });

  it('omits inactive World Info defaults but retains unknown fields even when false', () => {
    const source = { recursive_scanning: false, entries: { a: { key: ['harbor'], content: 'Prose',
      probability: 100, useProbability: true, selectiveLogic: 0, sticky: 0, cooldown: 0,
      delay: 0, group: '', vectorized: false, matchWholeWords: false, excludeRecursion: true,
      preventRecursion: false, delayUntilRecursion: false, foreign_field: false } } };
    const result = imported(source);
    expect(result.diagnostics.map(item => item.field)).toEqual(['foreign_field']);
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
  });

  it.each([false, true])('reports nondefault probability only when enabled (extensions: %s)', extension => {
    const raw = { probability: 35, useProbability: false };
    const source = { extensions: {}, entries: [standardEntry(extension ? { extensions: raw } : raw)] };
    const result = imported(source);
    expect(result.diagnostics).toEqual([]);
    const active = imported({ entries: [standardEntry(extension
      ? { extensions: { ...raw, useProbability: true } } : { ...raw, useProbability: true })] });
    expect(active.diagnostics.some(item => item.field === (extension ? 'extensions.probability' : 'probability'))).toBe(true);
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
  });

  it('never revives archived controls after supported settings change', () => {
    const result = imported({ entries: [standardEntry({ selectiveLogic: 2,
      extensions: { excludeRecursion: true, depth: 4, weight: 30 } })] });
    expect(result.diagnostics).toEqual([]);
    expect(loreCompatibility({ ...result.book, entries: [{ ...first(result.book), selective: true, secondaryKeys: [] }] })).toEqual([]);
    const changed = { ...result.book, recursiveScanning: true,
      entries: [{ ...first(result.book), selective: true, secondaryKeys: ['fog'], priority: 40, placement: 'history' as const }] };
    expect(loreCompatibility(changed)).toEqual([]);
    expect(exportLorebook(changed)).not.toHaveProperty('entries.0.selectiveLogic');
    expectRoundTrip(changed);
  });

  it.each(['v2', 'v3', 'world_info'] as const)('reports simplified activation and retains the original enabled state in %s', format => {
    const settings = { probability: 45, useProbability: true, selectiveLogic: 2,
      sticky: 2, cooldown: 3, delay: 1, vectorized: true, matchWholeWords: true,
      group: 'weather', excludeRecursion: true, preventRecursion: true, delayUntilRecursion: 2 };
    const entry = format === 'world_info'
      ? { key: ['harbor'], keysecondary: ['fog'], selective: true, content: 'Prose', ...settings }
      : standardEntry({ selective: true, secondary_keys: ['fog'], use_regex: false, ...settings });
    const raw = { recursive_scanning: true, extensions: {}, entries: format === 'world_info' ? { a: entry } : [entry] };
    const source = format === 'v3' ? { spec: 'lorebook_v3', data: raw } : raw;
    const result = imported(source);
    expect(result.book.entries[0].enabled).toBe(true);
    for (const field of Object.keys(settings)) {
      expect(result.diagnostics.some(item => item.field === field), field).toBe(true);
    }
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
  });

  it('keeps malformed known values and unknown extensions visible', () => {
    const result = imported({ entries: [standardEntry({ probability: '100',
      extensions: { displayIndex: '0', embedded: 'true', depth: '4', characterFilter: {}, mystery: null } })] });
    expect(result.diagnostics.map(item => item.field).sort()).toEqual([
      'probability', 'extensions.displayIndex', 'extensions.embedded', 'extensions.depth',
      'extensions.characterFilter', 'extensions.mystery',
    ].sort());
  });
});

describe('World Info compatibility', () => {
  it('maps the supported subset and diagnoses unsupported activation settings without executing them', () => {
    const result = imported(fixtures.worldInfo);
    expect(first(result.book)).toMatchObject({ externalId: 17, keys: ['harbor'], secondaryKeys: ['fog'], name: 'The harbor', selective: true, enabled: true, insertionOrder: 100, placement: 'before_char' });
    for (const field of ['probability', 'useProbability', 'group', 'sticky', 'cooldown', 'foreign_field']) expect(result.diagnostics.some(diagnostic => diagnostic.field === field)).toBe(true);
    expect(loreCompatibility(result.book)).toEqual([]);
    expectRoundTrip(result.book);
  });

  it('accepts unambiguous legacy arrays and exports a World Info map', () => {
    const source = { entries: [{ uid: 'foreign', key: ['tower'], content: 'Legacy content', disable: false, order: 7 }] };
    const result = imported(source);
    expect(result.format).toBe('world_info');
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
    expect(first(result.book)).toMatchObject({ externalId: 'foreign', insertionOrder: 7, enabled: true });
  });

  it('keeps regex punctuation literal unless an explicit typed setting enables regex', () => {
    const source = { entries: { a: { key: ['/tower.*/i'], content: 'Literal.' }, b: { key: ['/tower.*/i'], content: 'Regex.', useRegex: true } } };
    const result = imported(source);
    expect(result.book.entries.map(entry => entry.useRegex)).toEqual([false, true]);
    expect(result.diagnostics.filter(diagnostic => diagnostic.code === 'literal_regex_text')).toHaveLength(1);
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
  });

  it('disables unknown World Info placements until corrected', () => {
    const source = { entries: { a: { key: [], content: 'Prose', position: 7, selective: true, keysecondary: ['fog'], selectiveLogic: 2, delay: 3, vectorized: true, matchWholeWords: true } } };
    const result = imported(source);
    expect(first(result.book)).toMatchObject({ placement: 'unplaced', enabled: false });
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'unsupported_position' }), expect.objectContaining({ code: 'unsupported_selective_logic' })]));
    expect(() => markLoreEdits(result.book, { ...result.book, entries: [{ ...first(result.book), enabled: true }] })).toThrow('placement');
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
    const changed = markLoreEdits(result.book, { ...result.book, entries: [{ ...first(result.book), placement: 'before_char' }] });
    expect(exportLorebook(changed)).toMatchObject({ entries: { 0: { position: 0, disable: true } } });
  });

  it('maps explicit World Info depth, role and scan settings and keeps nullable defaults', () => {
    const source = { entries: { a: { key: [], content: 'Prose', position: 4, depth: 5, role: 2, scanDepth: 0, caseSensitive: true }, b: { key: [], content: 'Other', role: null, scanDepth: null, caseSensitive: null } } };
    const result = imported(source);
    expect(first(result.book)).toMatchObject({ placement: 'history', depth: 5, role: 'assistant', scanDepth: 0, caseSensitive: true });
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
    const converted = imported(exportLorebook(result.book, 'v2'));
    expect(first(converted.book)).toMatchObject({ placement: 'history', depth: 5, role: 'assistant', scanDepth: 0 });
  });

  it.each(['v2', 'world_info'] as const)('preserves World Info controls when converting edited prose to %s', format => {
    const raw = { key: ['bell'], content: 'The bell is brass.', role: 2, position: 4, depth: 1, scanDepth: 0 };
    const original = imported({ entries: { bell: raw } }).book;
    const content = 'The bell is silver.';
    const edited = markLoreEdits(original, { ...original, entries: [{ ...first(original), content }] });
    expect(exportLorebook(edited)).toMatchObject({ entries: { 0: { ...raw, content } } });
    const converted = first(imported(exportLorebook(edited, format)).book);
    expect(converted).toMatchObject({ role: 'assistant', placement: 'history', depth: 1, scanDepth: 0 });
    expect(converted.content).toContain(content);

    const override = '@@role user\n@@depth 3\n@@foreign x\nThe bell is silent.';
    const changed = markLoreEdits(edited, { ...edited, entries: [{ ...first(edited), content: override }] });
    const next = first(imported(exportLorebook(changed, format)).book);
    expect(next).toMatchObject({ role: 'user', placement: 'history', depth: 3, scanDepth: 0 });
    expect(next.content).toBe('@@foreign x\nThe bell is silent.');
  });

  it('keeps conditional field and depth controls together when a missing field can reveal the depth', () => {
    const source = { entries: { a: { key: [], content: '@@position scenario\n@@role user\n@@scan_depth 2\n@@depth 3\nProse', position: 0, role: 2, scanDepth: 4, depth: 5 } } };
    const result = imported(source);
    expect(first(result.book)).toMatchObject({ placement: 'before_char', content: source.entries.a.content });
    const layout = (fieldAvailable: boolean) => loreEntryLayout(first(result.book), (placement, depth, role) =>
      placement === 'scenario' && !fieldAvailable ? null : { placement, role: role ?? 'system', depth: depth ?? 0 });
    expect(layout(true).destination).toMatchObject({ placement: 'scenario', role: 'user' });
    expect(layout(false).destination).toMatchObject({ placement: 'history', role: 'user', depth: 3 });
    expect(layout(false).parsed.values.scanDepth).toBe(2);
    expect(result.book.source?.raw).toEqual(source);
    expectRoundTrip(result.book);
  });

  it('ignores malformed legacy archives without crashing compatibility rendering or exports', () => {
    const malformed: Lorebook = { ...newLorebook(), source: { format: 'v3', raw: { spec: 'lorebook_v3', data: null } },
      entries: [{ ...newLoreEntry('one'), source: { raw: { extensions: [] } } }],
    };
    expect(loreCompatibility(malformed)).toEqual([]);
    expectRoundTrip(malformed);
  });

  it('never exports a control list that reimport would discard', () => {
    const makeBook = (count: number): Lorebook => ({ ...newLorebook(), entries: [
      { ...newLoreEntry('guard'), content: '@@dont_activate\n'.repeat(count) + 'Secret.' },
    ] });
    expectRoundTrip(makeBook(256));
    for (const format of ['v2', 'world_info'] as const) {
      expect(() => exportLorebook(makeBook(257), format)).toThrow(expect.objectContaining({ code: 'lore_directive_limit' }));
    }
  });

  it('keeps recognized but damaged ORE controls from turning guarded prose into active lore', () => {
    const decorators = Array.from({ length: 257 }, (_, index) => [index, '@@dont_activate']);
    for (const ore of [{ version: 1, decorators }, { version: 1, decorators: [[0, 'not a directive']] }, { version: 1, placement: 'unknown' }]) {
      const source = { entries: { a: { content: 'Secret.', constant: true, position: 1, extensions: { ore } } } };
      const { book, diagnostics } = imported(source);
      expect(first(book)).toMatchObject({ content: 'Secret.', placement: 'unplaced', enabled: false });
      expect(diagnostics.map(d => d.code)).toContain('invalid_controls');
      expect(book.source?.raw).toEqual(source);
    }
  });

  it('retains supported ORE controls when another tool adds a field to the extension', () => {
    const ore = { version: 1, decorators: [[0, '@@dont_activate']], editorHint: true };
    const { book, diagnostics } = imported({ entries: { a: { content: 'Guarded.', constant: true, position: 1, extensions: { ore } } } });
    expect(first(book)).toMatchObject({ enabled: true, content: '@@dont_activate\nGuarded.' });
    expect(diagnostics.map(d => d.code)).toContain('unsupported_extension');
    expect(JSON.stringify(exportLorebook(book))).not.toContain('editorHint');
    expectRoundTrip(book);
  });

  it('bounds compatibility diagnostics for large metadata while preserving all source fields', () => {
    const extras = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`foreign_${index}`, index]));
    const source = { entries: [], ...extras };
    const result = imported(source);
    expect(result.diagnostics).toHaveLength(51);
    expect(result.diagnostics[50]).toMatchObject({ code: 'more_compatibility_notices' });
    expect(result.book.source?.raw).toMatchObject(extras);
    expect(exportLorebook(result.book)).not.toHaveProperty('foreign_0');
  });
});

describe('lorebook boundary validation', () => {
  it('rejects malformed nested standard input before creating entries', () => {
    let calls = 0;
    expect(() => importLorebook(fixtures.malformedV3, () => `${++calls}`)).toThrow();
    expect(calls).toBe(0);
  });

  it.each([
    { keys: 'wrong' }, { secondary_keys: 'comma,separated' }, { enabled: 'true' }, { content: 123 },
    { insertion_order: '1' }, { extensions: [] }, { use_regex: 'false' }, { case_sensitive: null },
    { selective: 1 }, { constant: null }, { priority: 'high' },
  ])('rejects malformed standard entry fields: %j', invalid => {
    expect(() => imported({ ...fixtures.v2, entries: [{ ...fixtures.v2.entries[0], ...invalid }] })).toThrow();
  });

  it.each(['keys', 'content', 'enabled', 'insertion_order'] as const)('requires standard entry %s', field => {
    const entry: Record<string, unknown> = { ...fixtures.v2.entries[0] };
    delete entry[field];
    expect(() => imported({ ...fixtures.v2, entries: [entry] })).toThrow();
  });

  it('fills omitted V3 fields while rejecting malformed supplied values and preserving explicit regex', () => {
    const entry = { keys: ['gate'], content: 'Gate', enabled: true, insertion_order: 0 };
    const v3 = (extra: Record<string, unknown>) => ({ spec: 'lorebook_v3', data: { entries: [{ ...entry, ...extra }, fixtures.v3.data.entries[0]] } });
    const result = imported(v3({}));
    expect(result.book.entries.map(e => e.useRegex)).toEqual([false, true]);
    expect(exportLorebook(result.book, 'v2')).toMatchObject({ extensions: {}, entries: [
      { ...entry, use_regex: false, extensions: { position: 1 } }, { use_regex: true, extensions: { position: 4 } },
    ] });
    expectRoundTrip(result.book);
    expect(imported({ spec: 'lorebook_v3', data: { entries: [] } }).book.entries).toEqual([]);
    for (const invalid of [{ use_regex: null }, { use_regex: 'false' }, { extensions: null }, { extensions: [] }]) {
      expect(() => imported(v3(invalid))).toThrow();
    }
    expect(() => imported({ spec: 'lorebook_v3', data: { entries: [], extensions: null } })).toThrow();
    expect(first(imported({ ...fixtures.v2, entries: [{ ...fixtures.v2.entries[0], use_regex: true }] }).book).useRegex).toBe(true);
  });

  it.each([
    { name: 4 }, { description: false }, { scan_depth: -1 }, { scan_depth: 1.5 },
    { token_budget: -1 }, { token_budget: 1_000_001 }, { recursive_scanning: 'false' }, { extensions: null },
  ])('rejects invalid explicit standard book settings: %j', invalid => {
    expect(() => imported({ ...fixtures.v2, ...invalid })).toThrow();
  });

  it.each([
    null, [], {}, { spec: 'unknown', entries: [] }, { spec: 'lorebook_v3', data: [] },
    { ...fixtures.v3, entries: [] }, { entries: [], data: { entries: [] } },
    { entries: [{ keys: [], key: [], content: 'Mixed' }] },
    { entries: [{ ...fixtures.v2.entries[0] }, { key: [], content: 'Other', uid: 5 }] },
    { entries: [{ key: [], content: 'Legacy' }, { content: 'Ambiguous' }] },
  ])('rejects unsupported, ambiguous and conflicting shapes: %j', source => {
    expect(() => imported(source)).toThrow();
  });

  it.each([
    { key: 'comma,separated' }, { disable: 'false' }, { useRegex: 'true' }, { useRegex: true, use_regex: false },
    { uid: 1, id: 2 }, { probability: 101 }, { sticky: -1 }, { scanDepth: -1 },
    { selectiveLogic: 5 }, { content: null }, { order: '50' },
  ])('rejects invalid typed World Info values: %j', invalid => {
    expect(() => imported({ entries: { a: { key: [], content: 'Prose', ...invalid } } })).toThrow();
  });

  it('enforces entry limits and UTF-8 byte size before allocating identities', () => {
    let calls = 0;
    const createId = () => `${++calls}`;
    expect(() => importLorebook({ entries: Array.from({ length: 2001 }, () => fixtures.v2.entries[0]) }, createId)).toThrow();
    expect(() => importLorebook({ entries: [], foreign: 'я'.repeat(2_500_000) }, createId)).toThrow('5 MB');
    expect(calls).toBe(0);
    expect(importLorebook({ entries: Array.from({ length: 2000 }, () => ({ keys: [], content: '', enabled: true, insertion_order: 0 })) }, createId).book.entries).toHaveLength(2000);
  });

  it('roundtrips a representative content-heavy book just below the source size limit', () => {
    const source = { extensions: {}, entries: Array.from({ length: 49 }, (_, index) => ({ keys: [`key-${index}`], content: 'x'.repeat(100_000), enabled: true, insertion_order: index, extensions: {} })) };
    expect(new TextEncoder().encode(JSON.stringify(source)).byteLength).toBeLessThan(5_000_000);
    expectRoundTrip(imported(source).book);
  });

  it('rejects non-JSON values, circular metadata and excessive nesting', () => {
    const circular: Record<string, unknown> = { entries: [] }; circular.self = circular;
    expect(() => imported(circular)).toThrow('non-circular');
    expect(() => imported({ entries: [], number: Number.NaN })).toThrow('valid JSON');
    expect(() => imported({ entries: [], value: undefined })).toThrow('valid JSON');
    expect(() => imported({ entries: [], date: new Date() })).toThrow('plain JSON');
    let nested: Record<string, unknown> = {};
    for (let i = 0; i < 101; i++) nested = { child: nested };
    expect(() => imported({ entries: [], nested })).toThrow('nesting depth');
  });
});

describe('edited lore entry order', () => {
  it.each(['v2', 'world_info'] as const)('encodes reordering tied entries in %s and linked Character export', format => {
    const source = { ...fixtures.worldInfo, entries: {
      '17': { ...fixtures.worldInfo.entries['17'], uid: 17, order: -2, content: 'First' },
      '23': { ...fixtures.worldInfo.entries['17'], uid: 23, order: -2, content: 'Second' },
      '42': { ...fixtures.worldInfo.entries['17'], uid: 42, order: 9.5, content: 'Third' },
    } };
    const before = imported(source).book;
    const desired = [before.entries[0], before.entries[2], before.entries[1]];
    const ranks = rankLoreEntry(desired, 1);
    const next = markLoreEdits(before, { ...before, entries: before.entries.map(entry => ({
      ...entry, insertionOrder: ranks.get(entry.id) ?? entry.insertionOrder,
    })) });
    const check = (book: Lorebook) => {
      const ordered = [...book.entries].sort(compareInsertionOrder);
      expect(ordered.map(entry => entry.content)).toEqual(['First', 'Third', 'Second']);
      expect(ordered.map(entry => entry.externalId)).toEqual([0, 2, 1]);
      expect(JSON.stringify(book.source?.raw)).not.toContain('foreign_field');
    };
    const output = exportLorebook(next, format);
    check(imported(output).book);
    if (format === 'world_info') expect(output.entries).toMatchObject({ 0: { uid: 0 }, 1: { uid: 1 }, 2: { uid: 2 } });
    const card = exportCharacter({ name: 'Lore character', description: '', personality: '', scenario: '', first_mes: '', mes_example: '' }, next);
    const embedded = data(card).character_book;
    check(imported(embedded, 'v2').book);
  });

  it('preserves unaffected ranks and redistributes finite ranks when adjacent values have no midpoint', () => {
    const entries = [-12, 1, 1 + Number.EPSILON, Number.MAX_VALUE].map((insertionOrder, index) => ({
      ...newLoreEntry(String(index)), insertionOrder,
    }));
    const easy = rankLoreEntry([entries[0], entries[3], entries[1], entries[2]], 1);
    expect([...easy.keys()]).toEqual(['3']);
    expect(easy.get('3')).toBeGreaterThan(-12);
    expect(easy.get('3')).toBeLessThan(1);
    const adjacent = [entries[0], entries[1], entries[3], entries[2]];
    const ranks = rankLoreEntry(adjacent, 2);
    const values = adjacent.map(entry => ranks.get(entry.id) ?? entry.insertionOrder);
    expect(values.every(Number.isFinite)).toBe(true);
    expect(values.every((value, index) => index === 0 || value > values[index - 1])).toBe(true);
    expect(values[0]).toBe(-12);
  });
});
