import { describe, expect, it } from 'vitest';
import { exportLorebook, importCharacterLorebook, importLorebook, markLoreEdits } from '../src/core/lorebook-formats.js';
import { resolveLore } from '../src/core/lorebook.js';
import { assembleRequest } from '../src/core/prompt.js';
import { compactPrompt } from './support/compact-prompt.js';
import { randomUUID } from 'node:crypto';
import type { Lorebook } from '../src/shared/lorebook.js';
import type { AuthorNote } from '../src/shared/author-note.js';

const basic = { keys: [], content: 'Lore', constant: true, enabled: true, insertion_order: 0 };
const raw = (entries: object[]) => ({ entries: entries.map(entry => ({ ...basic, ...entry })) });
const read = (source: unknown) => importLorebook(source, randomUUID);
const connection = { name: 'Mock', endpoint: 'http://localhost/v1', model: 'mock', contextWindow: 8192, maxOutputTokens: 100, customParameters: {} };

async function run(input: Lorebook, authorNote?: AuthorNote, history = true) {
  const book = { ...input, id: 'book', revision: 1 };
  const sources = {
    lorebook: book, prompt: { ...compactPrompt, id: 'p', revision: 0, blocks: compactPrompt.blocks.filter(b => history || b.id !== 'messages') },
    character: { id: 'c', revision: 0, name: 'Keeper', description: 'Guard', personality: '', scenario: '', mes_example: '', first_mes: '' }, persona: null,
  };
  const turns = Array.from({ length: 4 }, (_, n) => ({
    id: 't' + n, position: n, complete: n !== 3, user: { id: 'u' + n, revision: 0, text: 'user-' + n },
    assistant: { id: 'a' + n, revision: 0, text: n === 3 ? '' : 'reply-' + n },
  }));
  const inputState = { book, sources, turns, authorNote, state: { entries: {}, epoch: 0 } };
  const lore = await resolveLore(inputState, async () => { throw new Error('Unexpected regex'); });
  const request = assembleRequest(connection, { title: 'Test', targetInputTokens: 7000, character: '', persona: '', instructions: '', authorNote },
    turns, sources, undefined, { lore });
  return { lore, messages: request.body.messages };
}

describe('SillyTavern placements and normalization', () => {
  it('accepts the first complete 134-entry record, preserving every key and destination', () => {
    const positions = [...Array<number>(123).fill(1), ...Array<number>(8).fill(2), 3];
    positions.splice(34, 0, 4);
    positions.splice(57, 0, 4);
    const source = raw(positions.map((position, i) => ({
      position, extensions: { position, depth: 4, role: 0 }, keys: ['key-' + i], constant: position === 4, content: 'Lore ' + (i + 1),
    })));
    const { book } = read(source);
    expect(book.entries.map(e => e.placement)).toEqual(positions.map(p => ['before_char', 'after_char', 'before_note', 'after_note', 'history'][p]));
    expect(book.entries.map(e => e.keys)).toEqual(source.entries.map(e => e.keys));
    expect(book.entries[34]).toMatchObject({ depth: 4, role: 'system' });
    expect(book.source?.raw).toEqual(source);
  });

  it.each(['Handwritten', ''])('uses the note role and depth even with note text %j', async prompt => {
    const source = raw([4, 3, 2, 4].map((position, i) => ({
      position: 'after_char', extensions: { position, depth: 4, role: 0 }, content: 'Lore ' + i,
    })));
    const note = { prompt, depth: 4, role: 'assistant' as const };
    const { book } = read(source);
    const { messages, lore } = await run(book, note);
    const start = messages.findIndex(m => m.content === 'user-1');
    expect(messages.slice(start, -3)).toEqual([
      { role: 'user', content: 'user-1' }, { role: 'system', content: 'Lore 0' }, { role: 'system', content: 'Lore 3' },
      { role: 'assistant', content: 'Lore 2' }, ...(prompt ? [{ role: 'assistant', content: prompt }] : []),
      { role: 'assistant', content: 'Lore 1' }, { role: 'assistant', content: 'reply-1' },
    ]);
    expect(lore.outcomes.map(o => o.reason)).toEqual(Array(4).fill('constant'));
    const unavailable = await run(book, note, false);
    expect(unavailable.lore.outcomes.every(o => o.reason === 'unavailable_destination')).toBe(true);
    expect(unavailable.lore.tokens).toBe(0);
    expect(unavailable.lore.stateDelta).toEqual({});
    const empty = await run(book);
    expect(empty.messages.slice(-2)).toEqual([{ role: 'system', content: 'Lore 2' }, { role: 'system', content: 'Lore 1' }]);
    for (const format of ['v2', 'world_info'] as const) {
      const out = exportLorebook(book, format);
      const again = read(out);
      expect((await run(again.book, note)).messages).toEqual(messages);
      expect(exportLorebook(again.book, format)).toEqual(out);
    }
  });

  it('distinguishes typed zeroes, explicit overrides and uncertain strings without guessing depth', async () => {
    const source = { name: 'N'.repeat(109), token_budget: '4096', ...raw([
      { position: 0 }, { position: '0' }, { position: 'after_char', extensions: { position: 0 } },
      { position: 'before_char', extensions: { position: 1 } }, { position: '10', extensions: { depth: 10 } },
      { position: 'in_chat', extensions: { position: 4, role: 2, depth: 0 } }, { position: 'other', enabled: false },
      { position: 'before_char', extensions: { position: 97 } }, { position: 4 }, { position: '4' },
    ]) };
    const { book, diagnostics } = read(source);
    expect(book.tokenBudget).toBe(4096);
    expect(book.entries.map(e => e.placement)).toEqual(['after_char', 'after_char', 'before_char', 'after_char', 'unplaced',
      'history', 'unplaced', 'unplaced', 'history', 'unplaced']);
    expect(book.entries[5]).toMatchObject({ role: 'assistant', depth: 0 });
    expect(book.entries[8].depth).toBe(4);
    expect(book.entries.filter(e => e.placement === 'unplaced').every(e => !e.enabled)).toBe(true);
    expect(book.source?.raw).toEqual(source);
    expect(diagnostics.map(d => d.code)).toEqual(expect.arrayContaining(['numeric_zero', 'default_entry_position', 'unsupported_position', 'position_conflict']));
    expect(read({ entries: { x: { content: 'test', position: 0 } } }).book.entries[0].placement).toBe('before_char');
    const again = read(exportLorebook(book)).book;
    expect(again.entries.map(e => e.placement)).toEqual(book.entries.map(e => e.placement));
    expect((await run(again)).messages).toEqual((await run(book)).messages);
    expect((await run(again)).lore.outcomes[4].reason).toBe('disabled');
  });

  it('explains advanced numeric placements that SillyTavern only reads from extensions in arrays', () => {
    const { book, diagnostics } = read(raw([1, 2, 3, 4].map(position => ({ position }))));
    expect(book.entries.map(e => e.placement)).toEqual(['after_char', 'before_note', 'after_note', 'history']);
    expect(diagnostics.find(d => d.code === 'bare_numeric_placement')?.localized?.params).toMatchObject({ positions: '2–4' });
    for (const format of ['v2', 'world_info'] as const) {
      const normalized = read(exportLorebook(book, format));
      expect(normalized.diagnostics).toEqual([]);
      expect(normalized.book.entries.map(e => e.placement)).toEqual(book.entries.map(e => e.placement));
    }
  });

  it('normalizes simple directives once and synchronizes external controls on edits', async () => {
    const input = raw([{ content: '@@depth 3\n@@role assistant\n@@scan_depth 1\nFacts', position: 'after_char', extensions: { position: 4, depth: 2, role: 1 } }]);
    const { book } = read(input);
    expect(book.entries[0]).toMatchObject({ content: 'Facts', depth: 3, role: 'assistant', scanDepth: 1, placement: 'history' });
    const edited = markLoreEdits(book, { ...book, entries: [{ ...book.entries[0], role: 'user', depth: 1, scanDepth: 4 }] });
    const output = exportLorebook(edited, 'v2');
    expect(output).toMatchObject({ entries: [{ content: 'Facts', position: 'after_char', extensions: { position: 4, depth: 1, role: 1, scan_depth: 4 } }] });
    expect((await run(read(output).book)).messages).toEqual((await run(edited)).messages);
    const legacy = { ...book, entries: [{ ...book.entries[0], content: input.entries[0].content }] };
    const removed = markLoreEdits(legacy, { ...legacy, entries: [{ ...legacy.entries[0], content: 'Facts' }] });
    expect(removed.entries[0]).toMatchObject({ placement: 'after_char', depth: 0, role: null, scanDepth: null });
    expect((await run(removed)).messages).toEqual((await run(read(exportLorebook(removed)).book)).messages);
  });

  it.each(['v2', 'world_info'] as const)('round-trips a renamed linked book, cleared names and conditional controls through %s', format => {
    const { book } = read(raw([{ content: '\n@@activate', comment: 'Comment' }, { content: '@@activate\n', name: 'Title' }]));
    const edited = { ...book, name: 'New title', entries: book.entries.map((entry, i) => ({ ...entry, name: i ? '  ' : '' })) };
    const output = exportLorebook(edited, format);
    const result = importCharacterLorebook(output, 'Keeper', randomUUID, 'v2');
    expect(result.book.name).toBe('New title');
    expect(result.book.entries).toMatchObject([{ content: '\n@@activate', name: '' }, { content: '@@activate\n', name: '  ' }]);
    expect(result.diagnostics.filter(d => d.code === 'unsupported_extension')).toEqual([]);
    expect(exportLorebook(result.book, format)).toEqual(output);
  });

  it.each(['v2', 'v3'] as const)('reads unambiguous World Info maps and legacy arrays inside a %s card', format => {
    const entry = { key: ['key'], content: 'Lore', position: 0, disable: true };
    for (const entries of [{ a: entry }, [entry]]) {
      const result = importCharacterLorebook({ entries }, 'Keeper', randomUUID, format);
      expect(result.format).toBe('world_info');
      expect(result.book.entries[0]).toMatchObject({ enabled: false, placement: 'before_char', keys: ['key'] });
      expect(result.diagnostics.map(d => d.code)).toContain('embedded_world_info');
    }
  });

  it('distinguishes malformed history settings from valid defaults and never executes an unknown placement', () => {
    const bad = [{ role: '2' }, { role: 3 }, { depth: '4' }, { depth: -1 }, { depth: 1001 }, { depth: false }];
    const entries = [...bad, { role: 0, depth: 0 }, { role: 1, depth: 1000 }, { role: 'assistant' }, {}];
    for (const source of [raw(entries.map(settings => ({ extensions: { ...settings, position: 4 } }))),
      { entries: entries.map((settings, uid) => ({ ...settings, uid, content: 'Lore', position: 4 })) }]) {
      const { book, diagnostics } = read(source);
      expect(book.entries.slice(0, bad.length).every(item => !item.enabled && item.placement === 'unplaced')).toBe(true);
      expect(book.entries.slice(bad.length)).toMatchObject([
        { depth: 0, role: 'system' }, { depth: 1000, role: 'user' }, { depth: 4, role: 'assistant' }, { depth: 4, role: 'system' },
      ]);
      expect(diagnostics.find(d => d.code === 'invalid_history')?.localized?.params).toMatchObject({ positions: '1–6' });
    }
    const malformed = read(raw([{ position: '10', content: '@@depth 1\nLore' }, { extensions: { position: '0' } }]));
    expect(malformed.book.entries.every(e => !e.enabled && e.placement === 'unplaced')).toBe(true);
    expect(malformed.diagnostics.some(d => d.message.includes('"10"'))).toBe(true);
  });

  it.each(['v2', 'v3'] as const)('uses the SillyTavern array default for null history depth in %s and preserves explicit zero', async format => {
    const source = raw([null, 0, '0'].map((depth, i) => ({
      content: 'Depth ' + i, extensions: { position: 4, depth, role: null },
    })));
    const { book, diagnostics } = importLorebook(source, randomUUID, format);
    expect(book.entries).toMatchObject([
      { placement: 'history', depth: 4, role: 'system', enabled: true },
      { placement: 'history', depth: 0, role: 'system', enabled: true },
      { placement: 'unplaced', enabled: false },
    ]);
    expect(diagnostics.find(d => d.code === 'invalid_history')?.localized?.params).toMatchObject({ positions: '3' });
    const { messages } = await run(book);
    expect(messages.at(-1)).toEqual({ role: 'system', content: 'Depth 1' });
    expect(messages.findIndex(m => m.content === 'Depth 0')).toBe(messages.findIndex(m => m.content === 'reply-1') - 1);
    expect(book.source?.raw).toEqual(source);
    expect((await run(read(exportLorebook(book)).book)).messages).toEqual(messages);
  });

  it('keeps an invalid direct World Info history depth separate from unset array extensions', () => {
    const { book, diagnostics } = read({ entries: { a: { position: 4, content: 'Unknown depth', depth: null } } });
    expect(book.entries[0]).toMatchObject({ placement: 'unplaced', enabled: false });
    expect(diagnostics.map(d => d.code)).toContain('invalid_history');
  });

  it('does not treat ordinary SillyTavern keys as regexes or ignore the secondary filter without a display index', () => {
    const extensions = { position: 1, useProbability: false, selectiveLogic: 0, match_whole_words: null, scan_depth: null };
    const entry = { extensions, use_regex: true, keys: ['a.b'], secondary_keys: ['key'], constant: false, selective: true };
    const { book, diagnostics } = read(raw([entry, { ...entry, keys: [], constant: true }, { ...entry, extensions: { position: 1 } }]));
    expect(book.entries.map(e => e.useRegex)).toEqual([false, false, true]);
    expect(diagnostics.map(d => d.code)).toContain('tavern_literal');
  });

  it('reports activation that changes under explicit regex precedence, including literal secondary patterns', () => {
    const base = { use_regex: true, keys: ['key'], secondary_keys: ['other'], selective: true, constant: false };
    const { book, diagnostics } = read(raw([base, { ...base, selective: false, constant: true },
      { ...base, selective: false }, { ...base, use_regex: false, secondary_keys: ['/other/i'] }]));
    expect(book.entries.every(e => e.enabled)).toBe(true);
    expect(diagnostics.find(d => d.code === 'regex_activation')?.localized?.params).toMatchObject({ positions: '1–2' });
    expect(diagnostics.find(d => d.code === 'literal_regex_text')?.localized?.params).toMatchObject({ positions: '4' });
    const copy = read(exportLorebook(book));
    expect(copy.diagnostics.map(d => d.code)).toEqual(diagnostics.map(d => d.code));
  });

  it('reads decimal scan settings from strings without coercing position, role or insertion depth', () => {
    const value = { scan_depth: '40', token_budget: '4096', ...raw([
      { position: '0', extensions: { scan_depth: '0' } },
      { extensions: { position: 4, depth: '4', role: 0, scan_depth: '1000' } },
    ]) };
    const { book, diagnostics } = read(value);
    expect(book).toMatchObject({ scanDepth: 40, tokenBudget: 4096, entries: [
      { placement: 'after_char', scanDepth: 0 }, { placement: 'unplaced', enabled: false, scanDepth: 1000 },
    ] });
    expect(book.source?.raw).toEqual(value);
    expect(diagnostics.map(d => d.code)).toEqual(expect.arrayContaining(['default_entry_position', 'invalid_history']));
    expect(exportLorebook(book)).toMatchObject({ scan_depth: 40, token_budget: 4096, entries: { 0: { scanDepth: 0 }, 1: { scanDepth: 1000 } } });
    expect(read({ entries: { a: { key: [], content: 'Scan', scanDepth: '004' } } }).book.entries[0].scanDepth).toBe(4);
  });

  it.each(['', ' 1', '1 ', '1.0', '+1', '-0', '0x10', '1e3', '1001', true])('rejects an ambiguous scan depth %j', scan_depth => {
    expect(() => read({ entries: [], scan_depth })).toThrow();
    expect(() => read({ entries: { a: { content: 'Scan', scanDepth: scan_depth } } })).toThrow();
    const { diagnostics } = read(raw([{ extensions: { scan_depth } }]));
    expect(diagnostics.map(d => d.code)).toContain('invalid_scan_depth');
  });

  it('never shows a guessed destination from a disabled imported control', async () => {
    const { book } = read(raw([{ position: '10', content: '@@depth 1\nLore' }]));
    const { lore, messages } = await run(book);
    expect(lore.outcomes[0]).toMatchObject({ reason: 'disabled', destination: null });
    expect(messages.some(message => message.content === 'Lore')).toBe(false);
  });

  it.each(['', ' 1', '1 ', '1.0', '+1', '-0', '0x10', '1e3', '1000001', true])('rejects an ambiguous token budget %j', token_budget => {
    expect(() => read({ entries: [], token_budget })).toThrow();
  });
});
