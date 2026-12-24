import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { exportCharacter, importCharacter } from '../src/core/cards.js';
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
