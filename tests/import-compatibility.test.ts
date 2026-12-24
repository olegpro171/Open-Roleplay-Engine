import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { exportCharacter, importCharacter, importPersonas } from '../src/core/cards.js';
import { exportLorebook, importLorebook } from '../src/core/lorebook-formats.js';
import { resolveLore } from '../src/core/lorebook.js';
import { assembleRequest } from '../src/core/prompt.js';
import { Store } from '../src/persistence/store.js';
import { defaultPrompt, readCharacterAlternateGreetings } from '../src/shared/library.js';

const entry = { keys: ['a.b'], content: 'The hidden passage.', enabled: true, insertion_order: 1 };
const book = { entries: Array.from({ length: 7 }, (_, id) => ({ ...entry, id })) };
const card = { spec: 'chara_card_v3', data: { name: 'Keeper', description: 'A guardian.', character_book: book } };

describe('foreign library imports', () => {
  it('previews, commits and replays a sparse V3 book, retaining source and exporting explicit defaults', () => {
    const store = new Store(':memory:');
    try {
      const before = store.libraries(), requestId = randomUUID();
      const preview = store.previewCard(card);
      expect(preview.book?.entries).toBe(7);
      expect(preview.diagnostics).toHaveLength(3);
      expect(preview.diagnostics.filter(d => d.localized?.params?.count === 7)).toHaveLength(2);
      expect(store.libraries()).toEqual(before);
      const result = store.importCard(before.revision, requestId, card);
      expect(result.diagnostics).toEqual(preview.diagnostics);
      expect(store.importCard(before.revision, requestId, card)).toEqual(result);
      const saved = store.libraries();
      expect(saved.characters).toMatchObject([{ source: card, lorebookId: result.books[0].id }]);
      expect(saved.lorebooks).toMatchObject([{ source: { raw: book, format: 'v3' } }]);
      const { id: _id, revision: _revision, ...character } = saved.characters[0];
      const { id, revision, ...linked } = saved.lorebooks[0];
      const updated = { ...linked, entries: linked.entries.map((e, i) => i === 3 ? { ...e, enabled: false } : e) };
      const output = exportCharacter(character, updated);
      expect(output).toMatchObject({ data: { character_book: { extensions: {}, entries: book.entries.map((e, i) => ({
        ...e, enabled: i !== 3, extensions: {}, use_regex: false,
      })) } } });
      expect(store.previewCard(output).diagnostics).toEqual([]);
      expect(store.libraries().lorebooks[0]).toMatchObject({ id, revision, source: { raw: book } });
    } finally { store.close(); }
  });

  it('extracts the same defaults from an older saved character only once', () => {
    const store = new Store(':memory:');
    try {
      const id = store.saveLibrary(store.libraryRevision(), 'characters', importCharacter(card));
      const result = store.extractBook(store.libraryRevision(), randomUUID(), id);
      expect(store.extractBook(store.libraryRevision(), randomUUID(), id).bookId).toBe(result.bookId);
      expect(store.libraries().lorebooks).toMatchObject([{ id: result.bookId, source: { raw: book } }]);
    } finally { store.close(); }
  });

  it.each(['legacy', 'chara_card_v2', 'chara_card_v3'])('accepts null alternatives on %s cards without losing the original', spec => {
    const data = { name: 'Keeper', first_mes: 'Welcome', alternate_greetings: null };
    const source = spec === 'legacy' ? data : { spec, data };
    const imported = importCharacter(source);
    expect(imported).toMatchObject({ first_mes: 'Welcome', alternate_greetings: [], source });
    expect(readCharacterAlternateGreetings({ source })).toEqual({ success: true, data: [] });
    expect(exportCharacter(imported).data).toMatchObject({ alternate_greetings: [] });
    expect(() => importCharacter({ ...data, alternate_greetings: [null] })).toThrow();
  });

  it('accepts a missing descriptions map, handles sparse maps and rejects malformed records', () => {
    const personas = { a: 'Player', b: 'Visitor' };
    expect(importPersonas({ personas })).toEqual([{ name: 'Player', description: '' }, { name: 'Visitor', description: '' }]);
    expect(importPersonas({ personas, persona_descriptions: { b: { description: 'Hello' } } })[1].description).toBe('Hello');
    expect(importPersonas({ personas: { ['__proto__']: 'First', constructor: 'Next' } })).toEqual([
      { name: 'First', description: '' }, { name: 'Next', description: '' },
    ]);
    for (const persona_descriptions of [null, false, [], { a: false }, { a: { description: 1 } }]) {
      expect(() => importPersonas({ personas, persona_descriptions })).toThrow();
    }
  });

  it('warns about malformed preserved instructions without altering or activating them', () => {
    const store = new Store(':memory:');
    try {
      const source = { name: 'Keeper', system_prompt: null, extensions: { depth_prompt: { prompt: 'Note', depth: -1 } } };
      const preview = store.previewCard(source);
      expect(preview.diagnostics.map(d => d.field)).toEqual(['system_prompt', 'extensions.depth_prompt']);
      const result = store.importCard(preview.revision, randomUUID(), source);
      expect(result.diagnostics).toEqual(preview.diagnostics);
      const saved = store.libraries().characters[0];
      expect(saved.source).toEqual(source);
      expect(saved).toMatchObject({ system_prompt: '', depth_prompt: { prompt: '' } });
      const { id: _id, revision: _revision, ...editable } = saved;
      expect(JSON.stringify(exportCharacter(editable))).not.toContain('Note');
    } finally { store.close(); }
  });

  it.each(['v2', 'v3'] as const)('rejects conflicting and misplaced activation fields on %s entries', format => {
    for (const extra of [{ disable: true }, { key: ['different'] }, { keysecondary: [] }, { order: 2 }, { caseSensitive: true }, { useRegex: true }]) {
      const value = { extensions: {}, entries: [{ ...entry, extensions: {}, use_regex: false, ...extra }] };
      expect(() => importLorebook(value, randomUUID, format)).toThrow();
      expect(() => importLorebook(format === 'v3' ? { spec: 'lorebook_v3', data: value } : value, randomUUID)).toThrow();
    }
  });

  it('never enables a disabled standard entry via World Info defaults', () => {
    const store = new Store(':memory:');
    try {
      const before = store.libraries();
      for (const extra of [{ enabled: false }, { keys: ['gate'] }, { secondary_keys: [] }, { insertion_order: 0 }, { case_sensitive: true }]) {
        const item = { key: [], constant: true, content: 'Secret', ...extra };
        for (const entries of [{ a: item }, [item]]) {
          expect(() => store.importBook(before.revision, randomUUID(), { entries })).toThrow();
        }
      }
      expect(store.libraries()).toEqual(before);
    } finally { store.close(); }
  });

  it('keeps World Info map keys that overlap with object properties and validates every record', () => {
    const item = { key: ['gate'], content: 'Gate' };
    const entries = { ['__proto__']: item, constructor: item };
    const imported = importLorebook({ entries }, randomUUID);
    expect(imported.book.source?.raw.entries).toEqual(entries);
    expect(imported.book.entries.map(entry => entry.content)).toEqual(['Gate', 'Gate']);
    expect(exportLorebook(imported.book).entries).toMatchObject({ 0: { uid: 0, content: 'Gate' }, 1: { uid: 1, content: 'Gate' } });
    expect(() => importLorebook({ entries: { ...entries, ['__proto__']: { ...item, enabled: false } } }, randomUUID)).toThrow();
  });

  it('archives null inactive World Info defaults without warning or copying them', () => {
    const extras = { sticky: null, cooldown: null, delay: null, group: null, probability: null, useProbability: null };
    const value = { entries: { a: { content: 'Test', key: ['test'], ...extras } } };
    const imported = importLorebook(value, randomUUID);
    expect(imported.diagnostics).toEqual([]);
    expect(imported.book.source?.raw).toEqual(value);
    const output = exportLorebook(imported.book);
    for (const field of Object.keys(extras)) expect(output).not.toHaveProperty(['entries', '0', field]);
    expect(() => importLorebook({ entries: { a: { content: 'Test', disable: null } } }, randomUUID)).toThrow();
  });

  it('sends only matching literal, enabled lore when regex flags are absent', async () => {
    const raw = { entries: [entry, { ...entry, enabled: false, constant: true, content: 'Secret' }] };
    const lorebook = { ...importLorebook(raw, randomUUID, 'v3').book, id: 'book', revision: 1 };
    const sources = { lorebook, character: { ...importCharacter(card), id: 'card', revision: 1 }, persona: null, prompt: { ...defaultPrompt, id: 'p', revision: 1 } };
    for (const text of ['axb', 'a.b']) {
      const turns = [{ id: 't', position: 0, complete: false, user: { id: 'u', revision: 1, text }, assistant: { id: 'a', revision: 1, text: '' } }];
      const lore = await resolveLore({ book: lorebook, sources, turns, state: { epoch: 0, entries: {} } }, async () => { throw new Error('Unexpected regex'); });
      const request = assembleRequest({ name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'test', contextWindow: 100000, maxOutputTokens: 100, customParameters: {} },
        { title: 'Story', instructions: '', character: '', persona: '', targetInputTokens: 64000 }, turns, sources, undefined, { lore });
      const contents = request.body.messages.map(m => m.content);
      expect(contents.includes(entry.content)).toBe(text === 'a.b');
      expect(contents).not.toContain('Secret');
    }
  });
});
