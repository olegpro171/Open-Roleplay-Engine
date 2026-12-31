import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { analyzeCharacter, exportCharacter, importCharacter } from '../src/core/cards.js';
import { assembleRequest } from '../src/core/prompt.js';
import { Store } from '../src/persistence/store.js';
import { defaultPrompt } from '../src/shared/library.js';

const connection = { name: 'Mock', endpoint: 'http://localhost/v1', model: 'mock', contextWindow: 8192, maxOutputTokens: 100, customParameters: {} };
const settings = { title: 'Story', character: '', instructions: '', persona: '', targetInputTokens: 7000 };
function messages(card: ReturnType<typeof importCharacter>) {
  return assembleRequest(connection, settings, [], {
    character: { ...card, id: 'c', revision: 0 }, persona: null, prompt: { ...defaultPrompt, id: 'p', revision: 0 }, lorebook: null,
  }).body.messages;
}

describe('normalized character interchange', () => {
  it('converts only the five V1 name-bearing fields, then resolves names once', () => {
    const line = '<bot> meets <USER> and <Bot>.';
    const source = { name: 'Keeper {{user}}', description: line, personality: line, scenario: line, first_mes: line, mes_example: line,
      system_prompt: line, alternate_greetings: [line], creatorcomment: 'Attribution' };
    const { card, notices } = analyzeCharacter(source);
    for (const field of ['description', 'personality', 'scenario', 'first_mes', 'mes_example'] as const) {
      expect(card[field]).toBe('{{char}} meets {{user}} and {{char}}.');
    }
    expect(card.source).toEqual(source);
    expect(card.metadata?.creator_notes).toBe('Attribution');
    expect(card.alternate_greetings).toEqual([line]);
    expect(card.system_prompt).toBe(line);
    expect(notices.map(d => d.code)).toContain('legacy_name_macros');
    expect(messages(card).some(m => m.content.includes('Keeper {{user}} meets You and Keeper {{user}}.'))).toBe(true);
    expect(messages(importCharacter(exportCharacter(card)))).toEqual(messages(card));
    expect(importCharacter({ spec: 'chara_card_v2', data: source }).first_mes).toBe(line);
  });

  it.each(['legacy', 'chara_card_v2', 'chara_card_v3'])('normalizes a single %s greeting without splitting authored text', spec => {
    const alternative = 'Hello, {{user}}!\nStay awhile.';
    const data = { name: 'Keeper', first_mes: 'First', alternate_greetings: alternative };
    const source = spec === 'legacy' ? data : { spec, data };
    const store = new Store(':memory:');
    try {
      const review = store.previewCard(source);
      expect(review.diagnostics.map(d => d.code)).toContain('single_alternate_greeting');
      const result = store.importCard(review.revision, randomUUID(), source);
      expect(result.diagnostics).toEqual(review.diagnostics);
      const { id, revision: _revision, ...card } = store.libraries().characters[0];
      expect(card.source).toEqual(source);
      expect(card.alternate_greetings).toEqual([alternative]);
      expect(exportCharacter(card).data).toMatchObject({ alternate_greetings: [alternative] });
      const chatId = store.createChat({ title: 'Story', targetInputTokens: 7000, connectionId: null, promptId: 'default',
        contextPresetId: null, characterId: id, personaId: null, lorebookId: null });
      const records = store.snapshot(chatId).turns;
      expect(records).toHaveLength(1);
      expect(records[0].assistant.text).toBe('First');
      expect(records[0].variants?.map(v => v.text)).toEqual(['First', 'Hello, You!\nStay awhile.']);
      expect(() => importCharacter({ ...data, alternate_greetings: [alternative, true] })).toThrow();
    } finally { store.close(); }
  });

  it('opens a card whose depth prompt contains only a depth, without injecting a message', () => {
    const base = { name: 'Keeper', description: 'Greets {{user}}.' };
    const imported = importCharacter({ spec: 'chara_card_v2', data: { ...base, extensions: { depth_prompt: { depth: 0 } } } });
    expect(messages(imported)).toEqual(messages(importCharacter(base)));
    expect(imported.depth_prompt).toEqual({ prompt: '', depth: 0, role: 'system' });
    expect(imported.source).toMatchObject({ data: { extensions: { depth_prompt: { depth: 0 } } } });
  });

  it.each(['legacy', 'chara_card_v2', 'chara_card_v3'])('uses current fields and inert attribution, never arbitrary %s extensions', spec => {
    const data = {
      name: 'Keeper', description: 'Story', creator: 'Author', creator_notes: 'A note', character_version: '2.4',
      tags: ['North', 'a,b', 'North'], alternate_greetings: ['', 'Hi', 'Hi'], first_mes: 'Hello', mes_example: 'A',
      system_prompt: 'Welcome {{char}}', post_history_instructions: 'Continue', group_only_greetings: ['Group'], nickname: 'Short',
      extensions: { plugin: { body: 'private extension' }, depth_prompt: { depth: 3, role: 'assistant', prompt: 'Aside', flags: 'secret' } },
    };
    const raw = spec === 'legacy' ? data : { spec, data, name: 'Stale name', custom: 'private root' };
    const card = importCharacter(raw);
    const edited = { ...card, description: 'Edited', titleComment: 'Local', system_prompt: '', alternate_greetings: [] };
    const output = exportCharacter(edited, null);
    expect(output).toMatchObject({ spec: 'chara_card_v2', spec_version: '2.0', data: {
      name: 'Keeper', description: 'Edited', creator: 'Author', character_version: '2.4', tags: data.tags,
      creator_notes: 'A note', nickname: 'Short', group_only_greetings: ['Group'], system_prompt: '', alternate_greetings: [],
      extensions: { depth_prompt: { depth: 3, role: 'assistant', prompt: 'Aside' } },
    } });
    expect(JSON.stringify(output)).not.toMatch(/private|secret|Stale name|Local/);
    expect(exportCharacter({ ...edited, source: undefined }, null)).toEqual(output);
    const again = importCharacter(output);
    expect(messages(again)).toEqual(messages(edited));
    expect(exportCharacter(again)).toEqual(output);
    expect(card.source).toEqual(raw);
  });

  it('separates unsupported card envelopes from malformed embedded books before committing', () => {
    const store = new Store(':memory:');
    try {
      const revision = store.libraryRevision();
      const card = { spec: 'unrecognized', data: { name: 'Keeper' } };
      const book = { spec: 'chara_card_v2', data: { name: 'Keeper', character_book: { spec: 'other' } } };
      for (const [input, code] of [[card, 'invalid_card'], [book, 'invalid_lorebook']] as const) {
        expect(() => store.previewCard(input)).toThrow(expect.objectContaining({ code }));
        expect(() => store.importCard(revision, randomUUID(), input)).toThrow(expect.objectContaining({ code }));
      }
      expect(store.libraryRevision()).toBe(revision);
    } finally { store.close(); }
  });

  it('reports conflicting compatibility copies and external references without linking unrelated data', () => {
    const source = { spec: 'chara_card_v2', name: 'Old', first_mes: 'Old opening', data: {
      name: 'Current', first_mes: 'New opening', creator_notes: '', creatorcomment: 'Obsolete', extensions: { world: 'Named world' },
    } };
    const { card, notices } = analyzeCharacter(source);
    expect(notices.map(d => d.code)).toEqual(expect.arrayContaining(['external_world', 'card_field_conflict']));
    expect(exportCharacter(card)).toMatchObject({ data: { name: 'Current', first_mes: 'New opening', creator_notes: '' } });
    expect(JSON.stringify(exportCharacter(card))).not.toMatch(/Named world|Old opening|Obsolete/);
  });

  it.each(['alternate_greetings', 'tags', 'group_only_greetings', 'extensions'])('reports conflicting root %s without merging or warning about equal copies', field => {
    const root = field === 'extensions' ? { depth_prompt: { prompt: 'Other note' } } : ['Other text'];
    const data = { name: 'Keeper', [field]: structuredClone(root) };
    const source = { spec: 'chara_card_v3', [field]: root, data };
    expect(analyzeCharacter(source).notices).toEqual([]);
    const { card, notices } = analyzeCharacter({ ...source, data: { name: 'Keeper' } });
    expect(notices.map(d => d.code)).toContain('card_field_conflict');
    expect(JSON.stringify(exportCharacter(card))).not.toContain('Other');
    expect(card.source?.[field]).toEqual(root);
  });

  it('exports corrected fields from a legacy save even when the archived envelope is unreadable', () => {
    const saved = { name: 'Keeper', description: 'Repaired', first_mes: '', mes_example: '', personality: '', scenario: '',
      source: { spec: 'chara_card_v2', data: null, creator: 'Ignored root' } };
    expect(() => exportCharacter(saved)).toThrow(expect.objectContaining({ code: 'invalid_card_export' }));
    const corrected = { ...saved, system_prompt: '', post_history_instructions: '', depth_prompt: { prompt: '', depth: 2, role: 'system' as const } };
    const output = exportCharacter(corrected);
    expect(output.data).toMatchObject({ name: 'Keeper', description: 'Repaired', creator: '' });
    expect(exportCharacter(importCharacter(output))).toEqual(output);
    expect(() => importCharacter(saved.source)).toThrow();
  });

  it('reports a root-only legacy book on a modern card and respects an explicit nested null', () => {
    const store = new Store(':memory:');
    try {
      const source = { spec: 'chara_card_v2', data: { name: 'Keeper' }, character_book: { entries: [] } };
      const result = store.importCard(store.libraryRevision(), randomUUID(), source);
      expect(result.books).toHaveLength(1);
      expect(result.diagnostics.map(d => d.code)).toContain('root_character_book');
      const ignored = store.previewCard({ ...source, data: { ...source.data, character_book: null } });
      expect(ignored.book).toBeNull();
      expect(ignored.diagnostics.map(d => d.code)).toContain('ignored_root_character_book');
    } finally { store.close(); }
  });
});
